// Unified Static HTTP + WebSocket Room Relay Server for APEX DRIVE 3D
// Deployable directly on Fly.io / Render / Railway / Node.js >= 18.
// Serves static game files over HTTP and handles 5-letter Room Codes + 20Hz state sync over WS/WSS.

const fs = require('fs');
const path = require('path');
const http = require('http');
const { WebSocketServer } = require('ws');

const PORT = Number(process.env.PORT || 8080);
const MAX_PLAYERS = 4;

const ROOT_DIR = path.resolve(__dirname, '..');
const STATIC_ROOT = fs.existsSync(path.join(ROOT_DIR, 'dist', 'index.html'))
  ? path.join(ROOT_DIR, 'dist')
  : ROOT_DIR;

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.glb': 'model/gltf-binary',
  '.gltf': 'model/gltf+json',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.wav': 'audio/wav',
  '.mp3': 'audio/mpeg',
};

const rooms = new Map(); // code -> { code, stageId, status, hostId, clients: Map }
let nextClientId = 1;

function makeCode(len = 5) {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let out = '';
  for (let i = 0; i < len; i++) out += chars[Math.floor(Math.random() * chars.length)];
  return rooms.has(out) ? makeCode(len) : out;
}

function safeSend(ws, payload) {
  if (ws && ws.readyState === 1) {
    ws.send(JSON.stringify(payload));
  }
}

function broadcastRoom(room, payload, excludeId = null) {
  const raw = JSON.stringify(payload);
  for (const [cid, c] of room.clients) {
    if (cid === excludeId) continue;
    if (c.ws && c.ws.readyState === 1) c.ws.send(raw);
  }
}

function serializeRoom(room) {
  const players = [];
  for (const c of room.clients.values()) {
    players.push({
      id: c.id,
      name: c.name,
      carId: c.carId,
      paint: c.paint,
      isHost: c.id === room.hostId,
    });
  }
  return {
    type: 'room_state',
    code: room.code,
    isPublic: false,
    stageId: room.stageId,
    status: room.status,
    hostId: room.hostId,
    maxPlayers: MAX_PLAYERS,
    players,
  };
}

function launchMatch(room) {
  if (!room || room.status !== 'waiting' || room.clients.size === 0) return;
  room.status = 'racing';
  const roster = [];
  for (const c of room.clients.values()) {
    roster.push({
      id: c.id,
      isHuman: true,
      isHost: c.id === room.hostId,
      name: c.name,
      carId: c.carId,
      paint: c.paint,
    });
  }
  broadcastRoom(room, {
    type: 'match_start',
    code: room.code,
    stageId: room.stageId,
    hostId: room.hostId,
    humans: roster,
    maxPlayers: MAX_PLAYERS,
  });
}

function removeClient(client) {
  if (!client.roomCode) return;
  const room = rooms.get(client.roomCode);
  client.roomCode = null;
  if (!room) return;

  room.clients.delete(client.id);
  broadcastRoom(room, { type: 'peer_left', id: client.id });

  if (room.clients.size === 0) {
    rooms.delete(room.code);
    return;
  }

  if (room.hostId === client.id) {
    room.hostId = room.clients.keys().next().value;
  }
  if (room.status === 'waiting') {
    broadcastRoom(room, serializeRoom(room));
  }
}

const server = http.createServer((req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  const rawUrl = (req.url || '/').split('?')[0];

  if (rawUrl === '/health') {
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ ok: true, rooms: rooms.size, staticRoot: path.basename(STATIC_ROOT) }));
    return;
  }

  let relPath;
  try {
    relPath = decodeURIComponent(rawUrl);
  } catch {
    res.writeHead(400);
    res.end('Bad Request');
    return;
  }
  if (relPath === '/' || relPath === '') relPath = '/index.html';

  const resolved = path.resolve(STATIC_ROOT, '.' + relPath);
  if (!resolved.startsWith(STATIC_ROOT)) {
    res.writeHead(403);
    res.end('Forbidden');
    return;
  }

  fs.stat(resolved, (err, stat) => {
    if (err || !stat.isFile()) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not Found');
      return;
    }
    const ext = path.extname(resolved).toLowerCase();
    const mime = MIME_TYPES[ext] || 'application/octet-stream';
    res.writeHead(200, {
      'Content-Type': mime,
      'Content-Length': stat.size,
      'Cache-Control': ext === '.html' ? 'no-cache' : 'public, max-age=300',
    });
    fs.createReadStream(resolved).pipe(res);
  });
});

const wss = new WebSocketServer({ server });

wss.on('connection', (ws) => {
  const client = {
    id: `p${nextClientId++}`,
    ws,
    name: 'Racer',
    carId: 'gtr',
    paint: '#00a8b5',
    roomCode: null,
  };

  safeSend(ws, { type: 'welcome', id: client.id });

  ws.on('message', (buf) => {
    let msg;
    try {
      msg = JSON.parse(buf.toString());
    } catch {
      return;
    }

    if (msg.type === 'create_room') {
      removeClient(client);
      client.name = String(msg.name || 'Racer').slice(0, 14);
      client.carId = String(msg.carId || 'gtr');
      client.paint = String(msg.paint || '#00a8b5');
      const stageId = String(msg.stageId || 'coastal');

      const code = makeCode();
      const room = {
        code,
        stageId,
        status: 'waiting',
        hostId: client.id,
        clients: new Map([[client.id, client]]),
      };
      rooms.set(code, room);
      client.roomCode = code;
      safeSend(ws, serializeRoom(room));
      return;
    }

    if (msg.type === 'join_room') {
      const code = String(msg.code || '').trim().toUpperCase();
      const room = rooms.get(code);
      if (!room) {
        safeSend(ws, { type: 'room_error', message: 'Room not found. Check the 5-letter code.' });
        return;
      }
      if (room.status !== 'waiting') {
        safeSend(ws, { type: 'room_error', message: 'Race already in progress.' });
        return;
      }
      if (room.clients.size >= MAX_PLAYERS) {
        safeSend(ws, { type: 'room_error', message: 'Room is full (4/4).' });
        return;
      }
      removeClient(client);
      client.name = String(msg.name || 'Racer').slice(0, 14);
      client.carId = String(msg.carId || 'gtr');
      client.paint = String(msg.paint || '#00a8b5');
      room.clients.set(client.id, client);
      client.roomCode = code;
      broadcastRoom(room, serializeRoom(room));
      return;
    }

    if (msg.type === 'start_match') {
      const room = rooms.get(client.roomCode);
      if (room && room.hostId === client.id) {
        launchMatch(room);
      }
      return;
    }

    if (msg.type === 'leave_room') {
      removeClient(client);
      return;
    }

    if (msg.type === 'state' || msg.type === 'player_finished') {
      const room = rooms.get(client.roomCode);
      if (!room) return;
      broadcastRoom(room, { ...msg, from: client.id }, client.id);
    }
  });

  ws.on('close', () => removeClient(client));
  ws.on('error', () => removeClient(client));
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`APEX DRIVE 3D HTTP + WS server listening on http://0.0.0.0:${PORT} (static: ${STATIC_ROOT})`);
});
