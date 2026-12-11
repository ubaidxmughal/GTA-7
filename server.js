// M2 Motorway Rush — static file server + multiplayer relay (WebSocket).
// Run: npm start  →  open http://localhost:3000 (friends on the same Wi-Fi use the LAN address printed below).
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';
import { sanitizePlate } from './public/js/plateText.js'; // [plates]

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT) || 3000;
const MAX_PLAYERS = 8;
const FINISH_GRACE_MS = 60_000; // after the first finisher, others get this long
const COUNTDOWN_MS = 6000;

const STATIC = [
  { prefix: '/vendor/three/', dir: path.join(ROOT, 'node_modules', 'three') },
  { prefix: '/', dir: path.join(ROOT, 'public') },
];
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.md': 'text/plain; charset=utf-8', // [integrate] credits files linked from the menu
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.glb': 'model/gltf-binary',
  '.m4a': 'audio/mp4', // [audio]
  '.gltf': 'model/gltf+json',
  '.bin': 'application/octet-stream',
  '.hdr': 'image/vnd.radiance',
  '.exr': 'image/x-exr',
};

function lanUrls() {
  const out = [];
  for (const list of Object.values(os.networkInterfaces())) {
    for (const a of list || []) {
      if (a.family === 'IPv4' && !a.internal) out.push(`http://${a.address}:${PORT}`);
    }
  }
  return out;
}

const server = http.createServer((req, res) => {
  let p;
  try {
    p = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
  } catch {
    res.writeHead(400);
    return res.end();
  }
  if (p === '/health') {
    res.writeHead(200, { 'Content-Type': 'text/plain' });
    return res.end('ok');
  }
  if (p.endsWith('/')) p += 'index.html';
  const mount = STATIC.find((s) => p.startsWith(s.prefix));
  const file = path.resolve(mount.dir, '.' + path.sep + p.slice(mount.prefix.length));
  if (!file.startsWith(mount.dir + path.sep)) {
    res.writeHead(403);
    return res.end();
  }
  fs.readFile(file, (err, data) => {
    if (err) {
      res.writeHead(404, { 'Content-Type': 'text/plain' });
      return res.end('Not found');
    }
    res.writeHead(200, {
      'Content-Type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream',
      'Cache-Control': 'no-cache',
    });
    res.end(data);
  });
});

// ---------------------------------------------------------------- multiplayer
const VEHICLES = new Set(['cd70', 'superbike', 'mehran', 'corolla', 'civic', 'landcruiser', 'horse']); // [horse]
const ROUTES = new Set(['sprint', 'half', 'salt', 'rest', 'full']);
const WEATHERS = new Set(['day', 'sunset', 'night', 'fog']);
const DENSITY = new Set(['light', 'normal', 'heavy']);
const COLOR_RE = /^#[0-9a-fA-F]{6}$/;
// garage tune shown to other players (visual mods + engine stage): whitelisted keys, small clamped integers
const TUNE_MAX = { e: 3, s: 3, r: 3, ti: 3, sp: 2, g: 5, st: 3 };
function cleanTune(t) {
  const out = {};
  if (!t || typeof t !== 'object' || Array.isArray(t)) return out;
  for (const [k, max] of Object.entries(TUNE_MAX)) {
    const v = Math.round(Number(t[k]));
    if (Number.isFinite(v) && v > 0) out[k] = Math.min(max, v);
  }
  if (t.pl !== undefined) {
    // [plates] custom number plate: charset / length / clean-words filter (shared rules in plateText.js)
    const pl = sanitizePlate({ t: t.pl, s: t.ps });
    out.pl = pl.t;
    out.ps = pl.s;
  }
  return out;
}

const rooms = new Map();
let nextId = 1;

const cleanName = (s) =>
  String(s ?? '')
    .replace(/[^\p{L}\p{N} _\-.]/gu, '')
    .trim()
    .slice(0, 16) || 'Driver';
const num = (v, d = 0) => (Number.isFinite(v) ? v : d);

function makeCode() {
  const A = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let c;
  do c = Array.from({ length: 4 }, () => A[Math.floor(Math.random() * A.length)]).join('');
  while (rooms.has(c));
  return c;
}

function send(ws, msg) {
  if (ws.readyState === 1) ws.send(typeof msg === 'string' ? msg : JSON.stringify(msg));
}
function broadcast(room, msg, exceptId) {
  const s = JSON.stringify(msg);
  for (const p of room.players.values()) if (p.id !== exceptId) send(p.ws, s);
}

function publicPlayer(p) {
  return { id: p.id, name: p.name, vehicle: p.vehicle, color: p.color, tune: p.tune, inRace: p.inRace, finished: p.finished };
}
function lobbyMsg(room) {
  return {
    t: 'lobby',
    code: room.code,
    hostId: room.hostId,
    phase: room.phase,
    settings: room.settings,
    players: [...room.players.values()].map(publicPlayer),
  };
}

function startRace(room) {
  room.phase = 'countdown';
  room.wrecks = [];
  const startAt = Date.now() + COUNTDOWN_MS;
  room.race = {
    seed: (Math.random() * 1e9) | 0,
    route: room.settings.route,
    weather: room.settings.weather,
    traffic: room.settings.traffic,
    startAt,
    participants: [...room.players.keys()].sort((a, b) => a - b),
  };
  for (const p of room.players.values()) {
    p.inRace = true;
    p.finished = false;
    p.finishTime = null;
    p.stats = null;
    p.state = null;
  }
  clearTimeout(room.endTimer);
  room.endTimer = null;
  broadcast(room, { t: 'race', race: room.race });
  broadcast(room, lobbyMsg(room));
  setTimeout(() => {
    if (room.phase === 'countdown' && room.race && room.race.startAt === startAt) room.phase = 'racing';
  }, COUNTDOWN_MS);
}

function checkRaceEnd(room) {
  if (room.phase !== 'racing' && room.phase !== 'countdown') return;
  const racers = [...room.players.values()].filter((p) => p.inRace);
  if (racers.length === 0 || racers.every((p) => p.finished)) endRace(room);
}

function endRace(room) {
  if (!room.race) return;
  clearTimeout(room.endTimer);
  room.endTimer = null;
  room.phase = 'results';
  const racers = [...room.players.values()].filter((p) => p.inRace);
  racers.sort((a, b) => {
    if (a.finished && b.finished) return a.finishTime - b.finishTime;
    if (a.finished) return -1;
    if (b.finished) return 1;
    return num(a.state?.[3]) - num(b.state?.[3]); // more negative z = further along
  });
  const results = racers.map((p, i) => ({
    id: p.id,
    name: p.name,
    vehicle: p.vehicle,
    color: p.color,
    tune: p.tune,
    place: i + 1,
    finished: p.finished,
    time: p.finishTime,
    stats: p.stats,
  }));
  for (const p of room.players.values()) p.inRace = false;
  broadcast(room, { t: 'results', results });
  broadcast(room, lobbyMsg(room));
}

function leave(player) {
  const room = player.room;
  if (!room) return;
  room.players.delete(player.id);
  player.room = null;
  if (room.players.size === 0) {
    clearTimeout(room.endTimer);
    rooms.delete(room.code);
    return;
  }
  if (room.hostId === player.id) room.hostId = room.players.keys().next().value;
  broadcast(room, { t: 'left', id: player.id, name: player.name });
  broadcast(room, lobbyMsg(room));
  checkRaceEnd(room);
}

const wss = new WebSocketServer({ server, path: '/ws', maxPayload: 16 * 1024 });

wss.on('connection', (ws) => {
  const player = {
    id: nextId++,
    ws,
    room: null,
    name: 'Driver',
    vehicle: 'corolla',
    color: '#d62828',
    tune: {},
    inRace: false,
    finished: false,
    finishTime: null,
    state: null,
    stats: null,
    fxBudget: 0,
  };
  ws.isAlive = true;
  ws.on('pong', () => (ws.isAlive = true));
  ws.on('close', () => leave(player));
  ws.on('error', () => {});
  ws.on('message', (buf) => {
    let m;
    try {
      m = JSON.parse(buf);
    } catch {
      return;
    }
    if (!m || typeof m.t !== 'string') return;
    handle(player, m);
  });
});

function handle(p, m) {
  const room = p.room;
  switch (m.t) {
    case 'ping':
      return send(p.ws, { t: 'pong', c: m.c, s: Date.now() });

    case 'join': {
      if (room) leave(p);
      p.name = cleanName(m.name);
      if (VEHICLES.has(m.vehicle)) p.vehicle = m.vehicle;
      if (COLOR_RE.test(m.color)) p.color = m.color;
      p.tune = cleanTune(m.tune);
      let r;
      if (m.create) {
        r = {
          code: makeCode(),
          players: new Map(),
          hostId: p.id,
          phase: 'lobby',
          settings: { route: 'full', weather: 'day', traffic: 'normal' },
          race: null,
          wrecks: [],
          endTimer: null,
        };
        rooms.set(r.code, r);
      } else {
        r = rooms.get(String(m.room || '').toUpperCase().trim());
        if (!r) return send(p.ws, { t: 'error', msg: 'Room not found. Check the code.' });
        if (r.players.size >= MAX_PLAYERS) return send(p.ws, { t: 'error', msg: 'Room is full (8 players).' });
      }
      r.players.set(p.id, p);
      p.room = r;
      p.inRace = false;
      p.finished = false;
      send(p.ws, {
        t: 'welcome',
        id: p.id,
        code: r.code,
        lan: lanUrls(),
        serverNow: Date.now(),
        race: r.phase === 'countdown' || r.phase === 'racing' ? r.race : null,
        wrecks: r.phase === 'countdown' || r.phase === 'racing' ? r.wrecks : [],
      });
      broadcast(r, lobbyMsg(r));
      broadcast(r, { t: 'joined', id: p.id, name: p.name }, p.id);
      return;
    }

    case 'profile':
      if (!room) return;
      if (m.name !== undefined) p.name = cleanName(m.name);
      if (VEHICLES.has(m.vehicle) && !p.inRace) p.vehicle = m.vehicle;
      if (COLOR_RE.test(m.color) && !p.inRace) p.color = m.color;
      if (m.tune !== undefined && !p.inRace) p.tune = cleanTune(m.tune);
      return broadcast(room, lobbyMsg(room));

    case 'settings':
      if (!room || room.hostId !== p.id) return;
      if (ROUTES.has(m.route)) room.settings.route = m.route;
      if (WEATHERS.has(m.weather)) room.settings.weather = m.weather;
      if (DENSITY.has(m.traffic)) room.settings.traffic = m.traffic;
      return broadcast(room, lobbyMsg(room));

    case 'start':
      if (!room || room.hostId !== p.id) return;
      if (room.phase === 'countdown' || room.phase === 'racing') return;
      return startRace(room);

    case 'st': {
      if (!room || !p.inRace || !Array.isArray(m.s) || m.s.length > 16) return;
      p.state = m.s.map((v) => (Number.isFinite(v) ? Math.round(v * 100) / 100 : 0));
      return;
    }

    case 'wreck': {
      if (!room || !p.inRace || !m.w || typeof m.w !== 'object') return;
      const w = m.w;
      const clean = {
        id: String(w.id || '').slice(0, 40),
        kind: w.kind === 'cart' ? 'cart' : 'car',
        step: Math.max(0, Math.floor(num(w.step))),
        kill: Math.floor(num(w.kill, -1)),
        k: Math.floor(num(w.k)),
        type: String(w.type || '').slice(0, 16),
        color: num(w.color),
        x: num(w.x),
        z: num(w.z),
        yaw: num(w.yaw),
        vx: num(w.vx),
        vz: num(w.vz),
        spin: num(w.spin),
        flip: num(w.flip),
        imp: Math.max(0, Math.min(80, num(w.imp, 18))), // [damage] impact strength (drives the shared tumble)
        fire: !!w.fire,
        by: p.id,
      };
      room.wrecks.push(clean);
      if (room.wrecks.length > 80) room.wrecks.shift();
      return broadcast(room, { t: 'wreck', w: clean }, p.id);
    }

    case 'fx': {
      if (!room) return;
      const now = Date.now();
      if (now < p.fxBudget) return; // simple rate limit
      p.fxBudget = now + 120;
      return broadcast(
        room,
        { t: 'fx', id: p.id, k: String(m.k || '').slice(0, 12), x: num(m.x), z: num(m.z), s: num(m.s) },
        p.id,
      );
    }

    case 'finish': {
      if (!room || room.phase !== 'racing' || !p.inRace || p.finished) return;
      p.finished = true;
      p.finishTime = Date.now() - room.race.startAt;
      const s = m.stats || {};
      p.stats = {
        crashes: num(s.crashes),
        closeCalls: num(s.closeCalls),
        topSpeed: num(s.topSpeed),
        score: num(s.score),
      };
      const place = [...room.players.values()].filter((q) => q.finished).length;
      broadcast(room, { t: 'finished', id: p.id, name: p.name, time: p.finishTime, place });
      broadcast(room, lobbyMsg(room));
      if (!room.endTimer) room.endTimer = setTimeout(() => endRace(room), FINISH_GRACE_MS);
      return checkRaceEnd(room);
    }

    case 'chat': {
      if (!room) return;
      const text = String(m.text || '').slice(0, 60);
      if (text) broadcast(room, { t: 'chat', id: p.id, name: p.name, text });
      return;
    }
  }
}

// 20 Hz state snapshots to every room
setInterval(() => {
  for (const room of rooms.values()) {
    const list = [];
    for (const p of room.players.values()) if (p.inRace && p.state) list.push([p.id, ...p.state]);
    if (list.length) broadcast(room, { t: 'snap', p: list });
  }
}, 50);

// drop dead sockets
setInterval(() => {
  for (const ws of wss.clients) {
    if (!ws.isAlive) {
      ws.terminate();
      continue;
    }
    ws.isAlive = false;
    try {
      ws.ping();
    } catch {}
  }
}, 15_000);

server.listen(PORT, '0.0.0.0', () => {
  console.log('\n  M2 MOTORWAY RUSH server is running');
  console.log(`  This computer:   http://localhost:${PORT}`);
  for (const u of lanUrls()) console.log(`  Same Wi-Fi:      ${u}`);
  console.log('\n  Press Ctrl+C to stop.\n');
});
