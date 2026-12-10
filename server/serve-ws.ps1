param(
  [int]$Port = 8096
)

# Zero-dependency Windows PowerShell + .NET WebSocket Relay for local testing (matches multiplayer-server.js protocol)
Add-Type -Language CSharp -TypeDefinition @"
using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.Net;
using System.Net.WebSockets;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using System.Web.Script.Serialization;

public class ApexWsRelay {
  public class ClientInfo {
    public string Id;
    public WebSocket Ws;
    public string Name = "Racer";
    public string CarId = "gtr";
    public string Paint = "#00a8b5";
    public string RoomCode = null;
    public SemaphoreSlim SendLock = new SemaphoreSlim(1, 1);
  }

  public class RoomInfo {
    public string Code;
    public bool IsPublic;
    public string StageId;
    public string Status = "waiting";
    public string HostId;
    public List<ClientInfo> Clients = new List<ClientInfo>();
    public Timer BackfillTimer;
  }

  private static int _nextId = 1;
  private static readonly ConcurrentDictionary<string, RoomInfo> _rooms = new ConcurrentDictionary<string, RoomInfo>();
  private static readonly object _roomLock = new object();
  private static readonly Random _rng = new Random();
  private static readonly JavaScriptSerializer _json = new JavaScriptSerializer();

  private static string MakeCode() {
    const string chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
    while (true) {
      var sb = new StringBuilder(5);
      lock (_rng) {
        for (int i = 0; i < 5; i++) sb.Append(chars[_rng.Next(chars.Length)]);
      }
      string c = sb.ToString();
      if (!_rooms.ContainsKey(c)) return c;
    }
  }

  private static async Task SendJson(ClientInfo c, object obj) {
    if (c == null || c.Ws == null || c.Ws.State != WebSocketState.Open) return;
    byte[] bytes = Encoding.UTF8.GetBytes(_json.Serialize(obj));
    await c.SendLock.WaitAsync();
    try {
      if (c.Ws.State == WebSocketState.Open) {
        await c.Ws.SendAsync(new ArraySegment<byte>(bytes), WebSocketMessageType.Text, true, CancellationToken.None);
      }
    } catch {} finally { c.SendLock.Release(); }
  }

  private static void Broadcast(RoomInfo room, object obj, string excludeId = null) {
    List<ClientInfo> snap;
    lock (_roomLock) { snap = new List<ClientInfo>(room.Clients); }
    foreach (var c in snap) {
      if (excludeId != null && c.Id == excludeId) continue;
      var _ = SendJson(c, obj);
    }
  }

  private static Dictionary<string, object> SerializeRoom(RoomInfo room) {
    var players = new List<Dictionary<string, object>>();
    lock (_roomLock) {
      foreach (var c in room.Clients) {
        players.Add(new Dictionary<string, object> {
          {"id", c.Id}, {"name", c.Name}, {"carId", c.CarId}, {"paint", c.Paint}, {"isHost", c.Id == room.HostId}
        });
      }
    }
    return new Dictionary<string, object> {
      {"type", "room_state"},
      {"code", room.Code},
      {"isPublic", room.IsPublic},
      {"stageId", room.StageId},
      {"status", room.Status},
      {"hostId", room.HostId},
      {"maxPlayers", 4},
      {"players", players}
    };
  }

  private static void LaunchMatch(RoomInfo room) {
    Dictionary<string, object> payload = null;
    lock (_roomLock) {
      if (room == null || room.Status != "waiting" || room.Clients.Count == 0) return;
      if (room.BackfillTimer != null) { room.BackfillTimer.Dispose(); room.BackfillTimer = null; }
      room.Status = "racing";
      var humans = new List<Dictionary<string, object>>();
      foreach (var c in room.Clients) {
        humans.Add(new Dictionary<string, object> {
          {"id", c.Id}, {"isHuman", true}, {"isHost", c.Id == room.HostId},
          {"name", c.Name}, {"carId", c.CarId}, {"paint", c.Paint}
        });
      }
      payload = new Dictionary<string, object> {
        {"type", "match_start"},
        {"code", room.Code},
        {"stageId", room.StageId},
        {"hostId", room.HostId},
        {"humans", humans},
        {"maxPlayers", 4}
      };
    }
    Broadcast(room, payload);
  }

  private static void RemoveClient(ClientInfo client) {
    if (string.IsNullOrEmpty(client.RoomCode)) return;
    RoomInfo room;
    if (!_rooms.TryGetValue(client.RoomCode, out room)) { client.RoomCode = null; return; }
    client.RoomCode = null;

    bool empty = false;
    bool notifyWaiting = false;
    lock (_roomLock) {
      room.Clients.Remove(client);
      if (room.Clients.Count == 0) {
        empty = true;
        if (room.BackfillTimer != null) { room.BackfillTimer.Dispose(); room.BackfillTimer = null; }
      } else {
        if (room.HostId == client.Id) room.HostId = room.Clients[0].Id;
        notifyWaiting = (room.Status == "waiting");
      }
    }
    if (empty) {
      RoomInfo removed;
      _rooms.TryRemove(room.Code, out removed);
    } else {
      Broadcast(room, new Dictionary<string, object> {{"type", "peer_left"}, {"id", client.Id}});
      if (notifyWaiting) Broadcast(room, SerializeRoom(room));
    }
  }

  public static void Run(int port) {
    var listener = new HttpListener();
    listener.Prefixes.Add("http://localhost:" + port + "/");
    listener.Start();
    Console.WriteLine("APEX DRIVE 3D WebSocket Relay running on ws://localhost:" + port + "/");
    while (listener.IsListening) {
      var ctx = listener.GetContext();
      if (!ctx.Request.IsWebSocketRequest) {
        byte[] ok = Encoding.UTF8.GetBytes("APEX DRIVE 3D WebSocket Relay");
        ctx.Response.StatusCode = 200;
        ctx.Response.OutputStream.Write(ok, 0, ok.Length);
        ctx.Response.Close();
        continue;
      }
      Task.Run(async () => {
        ClientInfo client = null;
        try {
          var wsCtx = await ctx.AcceptWebSocketAsync(null);
          client = new ClientInfo { Id = "p" + Interlocked.Increment(ref _nextId), Ws = wsCtx.WebSocket };
          await SendJson(client, new Dictionary<string, object> {{"type", "welcome"}, {"id", client.Id}});

          var buffer = new byte[16384];
          while (client.Ws.State == WebSocketState.Open) {
            var seg = new ArraySegment<byte>(buffer);
            var sb = new StringBuilder();
            WebSocketReceiveResult res;
            do {
              res = await client.Ws.ReceiveAsync(seg, CancellationToken.None);
              if (res.MessageType == WebSocketMessageType.Close) {
                await client.Ws.CloseAsync(WebSocketCloseStatus.NormalClosure, "", CancellationToken.None);
                RemoveClient(client);
                return;
              }
              sb.Append(Encoding.UTF8.GetString(buffer, 0, res.Count));
            } while (!res.EndOfMessage);

            var msg = _json.Deserialize<Dictionary<string, object>>(sb.ToString());
            if (msg == null || !msg.ContainsKey("type")) continue;
            string t = Convert.ToString(msg["type"]);

            if (t == "create_room" || t == "quick_match") {
              RemoveClient(client);
              client.Name = msg.ContainsKey("name") ? Convert.ToString(msg["name"]) : "Racer";
              if (client.Name.Length > 14) client.Name = client.Name.Substring(0, 14);
              client.CarId = msg.ContainsKey("carId") ? Convert.ToString(msg["carId"]) : "gtr";
              client.Paint = msg.ContainsKey("paint") ? Convert.ToString(msg["paint"]) : "#00a8b5";
              string stageId = msg.ContainsKey("stageId") ? Convert.ToString(msg["stageId"]) : "coastal";

              RoomInfo joinedExisting = null;
              bool launchNow = false;
              if (t == "quick_match") {
                lock (_roomLock) {
                  foreach (var kv in _rooms) {
                    var r = kv.Value;
                    if (r.IsPublic && r.Status == "waiting" && r.StageId == stageId && r.Clients.Count < 4) {
                      r.Clients.Add(client);
                      client.RoomCode = r.Code;
                      joinedExisting = r;
                      launchNow = (r.Clients.Count >= 4);
                      break;
                    }
                  }
                }
              }
              if (joinedExisting != null) {
                Broadcast(joinedExisting, SerializeRoom(joinedExisting));
                if (launchNow) LaunchMatch(joinedExisting);
              } else {
                var room = new RoomInfo {
                  Code = MakeCode(),
                  IsPublic = (t == "quick_match"),
                  StageId = stageId,
                  HostId = client.Id
                };
                room.Clients.Add(client);
                _rooms[room.Code] = room;
                client.RoomCode = room.Code;
                await SendJson(client, SerializeRoom(room));
                if (room.IsPublic) {
                  room.BackfillTimer = new Timer(_ => LaunchMatch(room), null, 5000, Timeout.Infinite);
                }
              }
            } else if (t == "join_room") {
              string code = msg.ContainsKey("code") ? Convert.ToString(msg["code"]).Trim().ToUpperInvariant() : "";
              RoomInfo room;
              if (!_rooms.TryGetValue(code, out room)) {
                await SendJson(client, new Dictionary<string, object> {{"type", "room_error"}, {"message", "Room not found. Check the 5-letter code."}});
                continue;
              }
              string err = null;
              lock (_roomLock) {
                if (room.Status != "waiting") err = "Race already in progress.";
                else if (room.Clients.Count >= 4) err = "Room is full (4/4).";
              }
              if (err != null) {
                await SendJson(client, new Dictionary<string, object> {{"type", "room_error"}, {"message", err}});
                continue;
              }
              RemoveClient(client);
              client.Name = msg.ContainsKey("name") ? Convert.ToString(msg["name"]) : "Racer";
              if (client.Name.Length > 14) client.Name = client.Name.Substring(0, 14);
              client.CarId = msg.ContainsKey("carId") ? Convert.ToString(msg["carId"]) : "gtr";
              client.Paint = msg.ContainsKey("paint") ? Convert.ToString(msg["paint"]) : "#00a8b5";
              lock (_roomLock) {
                room.Clients.Add(client);
                client.RoomCode = code;
              }
              Broadcast(room, SerializeRoom(room));
            } else if (t == "start_match") {
              RoomInfo room;
              if (!string.IsNullOrEmpty(client.RoomCode) && _rooms.TryGetValue(client.RoomCode, out room) && room.HostId == client.Id) {
                LaunchMatch(room);
              }
            } else if (t == "leave_room") {
              RemoveClient(client);
            } else if (t == "state" || t == "bots_state" || t == "player_finished") {
              RoomInfo room;
              if (!string.IsNullOrEmpty(client.RoomCode) && _rooms.TryGetValue(client.RoomCode, out room)) {
                msg["from"] = client.Id;
                Broadcast(room, msg, client.Id);
              }
            }
          }
        } catch {} finally {
          if (client != null) RemoveClient(client);
        }
      });
    }
  }
}
"@ -ReferencedAssemblies System.dll, System.Web.Extensions.dll

[ApexWsRelay]::Run($Port)
