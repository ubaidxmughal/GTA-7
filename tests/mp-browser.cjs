// Two real browsers: host creates a room, guest joins by code, host starts, both must reach the race. Run: node tests/mp-browser.cjs
const { chromium } = require('playwright');
const { spawn } = require('node:child_process');
const PORT = 3600 + Math.floor(Math.random() * 300);
const srv = spawn('node', ['server.js'], { env: { ...process.env, PORT: String(PORT) }, stdio: 'ignore' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
(async () => {
  await sleep(1200);
  const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
  const mk = async (n) => { const pg = await (await browser.newContext({ viewport: { width: 1000, height: 600 } })).newPage(); pg.errs = []; pg.on('pageerror', (e) => pg.errs.push(n + ' pageerror: ' + e.message)); pg.on('console', (m) => m.type() === 'error' && pg.errs.push(n + ' console: ' + m.text().slice(0, 160))); return pg; };
  const A = await mk('host'), B = await mk('guest');
  await A.goto(`http://localhost:${PORT}/`); await B.goto(`http://localhost:${PORT}/`);
  await A.fill('#name', 'Ali'); await A.click('#btn-create');
  await A.waitForFunction(() => /^[A-Z0-9]{4}$/.test(document.querySelector('#room-code')?.textContent.trim()), null, { timeout: 30000 });
  const code = (await A.textContent('#room-code')).trim(); console.log('room code', code);
  await B.fill('#name', 'Bilal'); await B.fill('#join-code', code); await B.click('#btn-join');
  await B.waitForFunction(() => /^[A-Z0-9]{4}$/.test(document.querySelector('#room-code')?.textContent.trim()), null, { timeout: 30000 });
  await A.waitForFunction(() => document.body.innerText.includes('Bilal'), null, { timeout: 10000 });
  console.log('lobby shows both players on host');
  await A.screenshot({ path: '/tmp/claude-0/s/109432286387/scratchpad/lobby.png' });
  await A.click('#btn-start'); await sleep(12000);
  for (const [n, p] of [['host', A], ['guest', B]]) console.log(n, 'lobby hidden:', await p.evaluate(() => !document.querySelector('#room-code')?.offsetParent), '| hud text:', (await p.evaluate(() => document.body.innerText)).replace(/\s+/g, ' ').slice(0, 90));
  await A.screenshot({ path: '/tmp/claude-0/s/109432286387/scratchpad/race.png' });
  console.log('errors:', [...A.errs, ...B.errs].slice(0, 10));
  await browser.close(); srv.kill();
})().catch((e) => { console.error('FAIL', e.message); srv.kill(); process.exit(1); });
