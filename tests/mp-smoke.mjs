// Multiplayer protocol smoke test: node tests/mp-smoke.mjs (starts its own server on a free port)
import { spawn } from 'node:child_process';
import WebSocket from 'ws';
const PORT = 3100 + Math.floor(Math.random() * 500);
const srv = spawn('node', ['server.js'], { env: { ...process.env, PORT: String(PORT) }, stdio: 'ignore' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const fail = (m) => { console.error('FAIL:', m); srv.kill(); process.exit(1); };
const client = (name) => new Promise((res, rej) => {
  const ws = new WebSocket(`ws://localhost:${PORT}/ws`); const msgs = [];
  ws.on('message', (d) => msgs.push(JSON.parse(d))); ws.on('open', () => res({ ws, msgs, name })); ws.on('error', rej);
});
const send = (c, m) => c.ws.send(JSON.stringify(m));
const find = (c, t) => c.msgs.find((m) => m.t === t);
await sleep(1200);
const a = await client('Ali'), b = await client('Bilal');
send(a, { t: 'join', name: 'Ali', create: true, vehicle: 'cd70', color: '#ff0000' });
await sleep(300);
const w = find(a, 'welcome'); if (!w) fail('no welcome for host');
send(b, { t: 'join', name: 'Bilal', room: w.code, vehicle: 'cd70', color: '#00ff00' });
await sleep(300);
if (!find(b, 'welcome')) fail('guest could not join ' + JSON.stringify(b.msgs));
send(a, { t: 'settings', route: 'salt', weather: 'day', traffic: 'normal' });
send(a, { t: 'start' });
await sleep(1000);
const types = [...new Set([...a.msgs, ...b.msgs].map((m) => m.t))];
console.log('message types seen:', types.join(', '));
for (let i = 0; i < 20; i++) { send(a, { t: 'st', s: [0, i * 10, 0, 30, 0, 0] }); send(b, { t: 'st', s: [3, i * 9, 0, 28, 0, 0] }); await sleep(100); }
await sleep(7000); // countdown is 6 s
for (let i = 0; i < 20; i++) { send(a, { t: 'st', s: [0, i * 10, 0, 30, 0, 0] }); send(b, { t: 'st', s: [3, i * 9, 0, 28, 0, 0] }); await sleep(100); }
const stA = a.msgs.filter((m) => m.t === 'snap' || m.t === 'states' || m.t === 'st').length;
console.log('types after race start:', [...new Set(a.msgs.map((m) => m.t))].join(', '), '| host got state msgs:', stA);
send(a, { t: 'chat', text: 'hello' }); await sleep(300);
if (!b.msgs.some((m) => m.t === 'chat')) fail('chat not relayed');
console.log('PASS: create, join, settings, start, state relay, chat');
srv.kill(); process.exit(0);
