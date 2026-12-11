// M-2 Motorway Rush — native Mac app (Electron).
// Starts the game's own server (static files + multiplayer WebSocket) inside the app, then opens it in a window.
// In a packaged app the game lives in ./game next to this file; in dev (`npm run dev`) it is the repo one level up.
import { app, BrowserWindow, Menu, shell } from 'electron';
import net from 'node:net';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const GAME_DIR = fs.existsSync(path.join(HERE, 'game', 'server.js')) ? path.join(HERE, 'game') : path.resolve(HERE, '..');

// Full GPU speed: no blocklist, no throttling when the window is in the background during a multiplayer race.
app.commandLine.appendSwitch('ignore-gpu-blocklist');
app.commandLine.appendSwitch('enable-gpu-rasterization');
app.commandLine.appendSwitch('disable-background-timer-throttling');
app.commandLine.appendSwitch('disable-renderer-backgrounding');
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');

// Prefer 3000 so friends on the same Wi-Fi can join with the usual address. [integrate] If it is taken (for example the
// browser version is running), fall back to a FIXED list of ports, not a random one: the window's origin includes the
// port, and the garage wallet / tune / plate live in that origin's localStorage, so a random port lost them every launch.
const tryPort = (p) => new Promise((resolve) => {
  const s = net.createServer();
  s.once('error', () => resolve(false));
  s.listen(p, '0.0.0.0', () => s.close(() => resolve(true)));
});
async function freePort(preferred) {
  for (const p of [preferred, 30030, 30031, 30032, 30033, 30034]) if (await tryPort(p)) return p;
  return new Promise((resolve) => { const s2 = net.createServer(); s2.listen(0, () => { const p = s2.address().port; s2.close(() => resolve(p)); }); });
}

let win = null;

async function start() {
  const port = process.env.M2_PORT ? Number(process.env.M2_PORT) : await freePort(3000); // M2_PORT: fixed port for testing
  process.env.PORT = String(port);
  await import(pathToFileURL(path.join(GAME_DIR, 'server.js')).href);

  win = new BrowserWindow({
    width: 1600,
    height: 900,
    minWidth: 960,
    minHeight: 540,
    title: 'M-2 Motorway Rush',
    backgroundColor: '#0b140f',
    show: false,
    autoHideMenuBar: true,
    webPreferences: { backgroundThrottling: false, contextIsolation: true, sandbox: true },
  });
  if (!process.env.M2_HIDDEN) win.once('ready-to-show', () => win.show()); // [integrate] M2_HIDDEN=1: automated tests run the app without a window on screen
  // links to credits / Sketchfab etc. open in the real browser, not inside the game window
  win.webContents.setWindowOpenHandler(({ url }) => { shell.openExternal(url); return { action: 'deny' }; });
  win.on('closed', () => { win = null; });

  // the server binds 0.0.0.0; the window always talks to it locally
  const url = `http://127.0.0.1:${port}/`;
  for (let i = 0; i < 50; i++) {
    try { await win.loadURL(url); return; } catch { await new Promise((r) => setTimeout(r, 100)); }
  }
}

const template = [
  { role: 'appMenu' },
  { label: 'View', submenu: [{ role: 'togglefullscreen', accelerator: 'Ctrl+Cmd+F' }, { role: 'reload', accelerator: 'Cmd+R' }, { type: 'separator' }, { role: 'resetZoom' }] },
  { role: 'windowMenu' },
];

app.whenReady().then(() => {
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
  start().catch((e) => { console.error('[m2] failed to start', e); app.quit(); });
});
app.on('window-all-closed', () => app.quit());
