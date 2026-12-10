// Client WebSocket networking layer for APEX DRIVE 3D
// Handles 5-letter Online Room Codes and ~22Hz player state sync.

export const DEFAULT_MULTIPLAYER_WS_URL = 'wss://nikhil-dtf-ea.fly.dev';

export function resolveMultiplayerWsUrl() {
  try {
    const params = new URLSearchParams(window.location.search);
    const qp = params.get('ws');
    if (qp) return qp;
    if (window.APEX_MULTIPLAYER_WS_URL) return window.APEX_MULTIPLAYER_WS_URL;
    const saved = localStorage.getItem('apex_drive_3d_ws_url_v1');
    if (saved) return saved;
  } catch {
    // ignore storage/url errors
  }
  const host = window.location.hostname;
  if (host === 'localhost' || host === '127.0.0.1') {
    return `ws://${host}:8096`;
  }
  if (host.endsWith('.fly.dev')) {
    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    return `${proto}//${window.location.host}`;
  }
  return DEFAULT_MULTIPLAYER_WS_URL;
}

export class MultiplayerClient {
  constructor() {
    this.ws = null;
    this.wsUrl = resolveMultiplayerWsUrl();
    this.connected = false;
    this.connecting = false;
    this.offlineMode = false;
    this.playerId = 'local';
    this.room = null;
    this.listeners = new Map();
    this._connectPromise = null;
    this._lastStateSentAt = 0;
    this._lastBotsSentAt = 0;
  }

  on(event, fn) {
    if (!this.listeners.has(event)) this.listeners.set(event, new Set());
    this.listeners.get(event).add(fn);
    return () => this.listeners.get(event)?.delete(fn);
  }

  _emit(event, data) {
    const set = this.listeners.get(event);
    if (!set) return;
    for (const fn of set) {
      try {
        fn(data);
      } catch (err) {
        console.warn('Multiplayer listener error:', err);
      }
    }
  }

  async connect(timeoutMs = 6000) {
    this.wsUrl = resolveMultiplayerWsUrl();
    if (this.connected && this.ws && this.ws.readyState === WebSocket.OPEN) return true;
    if (this._connectPromise) return this._connectPromise;

    const tryWs = (url, waitMs) =>
      new Promise((resolve) => {
        let settled = false;
        const done = (ok) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          resolve(ok ? ws : null);
        };
        let ws;
        try {
          ws = new WebSocket(url);
        } catch {
          done(false);
          return;
        }
        const timer = setTimeout(() => {
          try {
            if (ws.readyState !== WebSocket.OPEN) ws.close();
          } catch {
            // ignore
          }
          done(false);
        }, waitMs);
        ws.onopen = () => done(true);
        ws.onerror = () => done(false);
        ws.onclose = () => done(false);
      });

    this.connecting = true;
    this._emit('status', { online: false, connecting: true, text: 'CONNECTING TO ROOM RELAY...' });

    this._connectPromise = (async () => {
      let ws = this.wsUrl ? await tryWs(this.wsUrl, this.wsUrl.includes('localhost') ? 1400 : timeoutMs) : null;
      if (!ws && this.wsUrl && this.wsUrl.includes('localhost') && DEFAULT_MULTIPLAYER_WS_URL) {
        ws = await tryWs(DEFAULT_MULTIPLAYER_WS_URL, timeoutMs);
      }

      this.connecting = false;
      this._connectPromise = null;

      if (!ws) {
        this.connected = false;
        this.offlineMode = true;
        this._emit('status', { online: false, text: 'ROOM SERVER OFFLINE' });
        return false;
      }

      this.ws = ws;
      this.connected = true;
      this.offlineMode = false;
      this._emit('status', { online: true, text: 'ONLINE ROOM SERVER CONNECTED' });

      ws.onclose = () => {
        this.connected = false;
        this.room = null;
        this._emit('status', { online: false, text: 'DISCONNECTED FROM SERVER' });
        this._emit('disconnected');
      };

      ws.onmessage = (ev) => {
        let msg;
        try {
          msg = JSON.parse(ev.data);
        } catch {
          return;
        }
        this._handleMessage(msg);
      };

      return true;
    })();

    return this._connectPromise;
  }

  _handleMessage(msg) {
    if (!msg || !msg.type) return;
    switch (msg.type) {
      case 'welcome':
        this.playerId = msg.id || this.playerId;
        break;
      case 'room_state':
        this.room = msg;
        this._emit('room', msg);
        break;
      case 'match_start':
        this.room = { ...this.room, ...msg, status: 'racing' };
        this._emit('match_start', msg);
        break;
      case 'room_error':
        this._emit('error', msg.message || 'Room error');
        break;
      case 'peer_left':
        this._emit('peer_left', msg.id);
        break;
      case 'state':
        this._emit('peer_state', msg);
        break;
      case 'bots_state':
        this._emit('bots_state', msg);
        break;
      case 'player_finished':
        this._emit('player_finished', msg);
        break;
      default:
        break;
    }
  }

  _send(payload) {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return false;
    try {
      this.ws.send(JSON.stringify(payload));
      return true;
    } catch {
      return false;
    }
  }

  async createRoom({ stageId, carId, paint, name }) {
    const ok = await this.connect();
    if (!ok) {
      this._emit('error', 'No multiplayer server reachable. Run server/serve-ws.ps1 to host rooms.');
      return false;
    }
    return this._send({ type: 'create_room', stageId, carId, paint, name });
  }

  async joinRoom(code, { carId, paint, name }) {
    const cleanCode = String(code || '').trim().toUpperCase();
    if (cleanCode.length < 4) {
      this._emit('error', 'Enter a valid 5-letter room code.');
      return false;
    }
    const ok = await this.connect();
    if (!ok) {
      this._emit('error', 'No multiplayer server reachable to join that room.');
      return false;
    }
    return this._send({ type: 'join_room', code: cleanCode, carId, paint, name });
  }

  startMatch() {
    return this._send({ type: 'start_match' });
  }

  leaveRoom() {
    this.room = null;
    this._send({ type: 'leave_room' });
  }

  sendState(state) {
    const now = performance.now();
    if (now - this._lastStateSentAt < 45) return; // ~22 Hz
    this._lastStateSentAt = now;
    this._send({ type: 'state', ...state });
  }

  sendBotsState(bots) {
    const now = performance.now();
    if (now - this._lastBotsSentAt < 62) return; // ~16 Hz
    this._lastBotsSentAt = now;
    this._send({ type: 'bots_state', bots });
  }

  sendFinished(time, pos) {
    this._send({ type: 'player_finished', time, pos });
  }
}
