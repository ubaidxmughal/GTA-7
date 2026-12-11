// Builds "M-2 Motorway Rush.app" into desktop/dist/.
//   cd desktop && npm run build
// Stages main.mjs + a copy of the game (public/, server.js, runtime node_modules: three, ws) and packages it with
// @electron/packager (no asar, so the game server reads its files normally).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { packager } from '@electron/packager';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '..');
const STAGE = path.join(HERE, 'build', 'app');
const OUT = path.join(HERE, 'dist');

fs.rmSync(path.join(HERE, 'build'), { recursive: true, force: true });
fs.mkdirSync(path.join(STAGE, 'game', 'node_modules'), { recursive: true });

const copy = (from, to) => fs.cpSync(from, to, { recursive: true, filter: (p) => !/\.DS_Store$|\/dev-[^/]*\.html$/.test(p) });
fs.copyFileSync(path.join(HERE, 'main.mjs'), path.join(STAGE, 'main.mjs'));
fs.writeFileSync(path.join(STAGE, 'package.json'), JSON.stringify({ name: 'm2-motorway-rush', productName: 'M-2 Motorway Rush', version: '1.0.0', type: 'module', main: 'main.mjs' }, null, 2));
copy(path.join(REPO, 'public'), path.join(STAGE, 'game', 'public'));
fs.copyFileSync(path.join(REPO, 'server.js'), path.join(STAGE, 'game', 'server.js'));
fs.writeFileSync(path.join(STAGE, 'game', 'package.json'), JSON.stringify({ name: 'm2-motorway-rush-game', type: 'module' }));
for (const dep of ['three', 'ws']) copy(path.join(REPO, 'node_modules', dep), path.join(STAGE, 'game', 'node_modules', dep));

const icon = path.join(HERE, 'icon.icns');
const paths = await packager({
  dir: STAGE,
  out: OUT,
  name: 'M-2 Motorway Rush',
  appBundleId: 'local.m2motorwayrush',
  appCategoryType: 'public.app-category.racing-games',
  platform: 'darwin',
  arch: process.arch,
  asar: false,
  overwrite: true,
  prune: false,
  icon: fs.existsSync(icon) ? icon : undefined,
  // use the already-downloaded Electron zip (offline builds; no GitHub checksum fetch)
  electronZipDir: (() => {
    const c = path.join(process.env.HOME, 'Library/Caches/electron');
    for (const d of fs.existsSync(c) ? fs.readdirSync(c) : []) {
      const dir = path.join(c, d);
      if (fs.statSync(dir).isDirectory() && fs.readdirSync(dir).some((f) => /^electron-v.*-darwin-.*\.zip$/.test(f))) return dir;
    }
    return undefined;
  })(),
});
console.log('built:', paths.join(', '));
