#!/usr/bin/env node
// Download the curated real 3D models (cars, animals) from Sketchfab into a raw folder, for optimize-models.mjs.
//
//   SKETCHFAB_TOKEN=<your API token> npm run models:fetch -- [rawDir] [key …] [--alt] [--force]
//
// • rawDir   where the downloads go (default: models_raw). Each model is saved as <key>.glb, or as <key>/ (unzipped
//            glTF) when Sketchfab has no .glb archive. Credits go to <rawDir>/models-meta.json.
// • key …    only these keys (default: all of them)
// • --alt    use the alternative pick for keys that have one
// • --force  download again even if the file is already there
//
// The token is read from the SKETCHFAB_TOKEN environment variable only (Sketchfab → Settings → Password & API).
// It is sent to api.sketchfab.com and nowhere else, and never written to disk or printed.
// Downloading needs a (free) Sketchfab account and the model's licence allowing downloads; you must credit CC-BY
// authors — optimize-models.mjs writes public/models/CREDITS.md from the metadata saved here.
import fs from 'node:fs';
import path from 'node:path';
import { unzipSync } from 'fflate';

// key → Sketchfab model uid (alt: a fallback pick)
export const MODELS = {
  mehran: { uid: 'adcc7ff83891422d9f3dcaf55debc073', note: 'Maruti 800, the Mehran’s Indian cousin' },
  alto: { uid: '0fda9e9048524ddba8f13e64de958f70' },
  cultus: { uid: '0c95b53e58f348b4b6f13735707c611e', note: 'Suzuki Swift' },
  corolla: { uid: '11fa3ac64ef64cc0a6208e54d792f2d3', note: 'Corolla Altis 2018' },
  civic: { uid: 'd5ca29a5d2f341b691118ffb5560b19b' },
  city: { uid: '75671276d4da476294202a5dc050a99e' },
  fortuner: { uid: '3d9701bc2610466198f2cea996bd0fdc' },
  landcruiser: { uid: '374e85a6e18743429f6d9c0e7bbffb3c' },
  hilux: { uid: '37c57ebdccbb448e96050f9a75dd0477' },
  bolan: { uid: '5c0007c0c6ed4d298b8c80646efa09d2' },
  hiace: { uid: 'a066fa74844c43878f7174d3ade85773' },
  coach: { uid: 'fda12812ab1147b79c1a6c7aa3adc5f8' },
  tractor: { uid: '278fc1e0516c401eba358d3aa2e55635' },
  // [bikes] player bikes (keys = the PLAYER_VEHICLES model names): CG/CD-style commuter and the Hayabusa heavy bike, CC-BY
  bike70: { uid: '94cbc0051ad6490b94a99ad4e047a9eb', note: 'red Honda CG/CD-style commuter (stands in for the CD-70)' },
  bike1000: { uid: '121f40c2c0974fb08823f3bd93c578fe', note: 'Suzuki Hayabusa (the "heavy bike 1000")' },
  // animals: realistic, rigged and animated, CC-BY (checked by their thumbnails)
  dog: { uid: '9abfce885a834399b2c3ccaed51cd474', note: 'animated Shiba Inu (5 clips)', alt: '1f56cfbab07e4fe49b5d9e521c82073a' /* realistic Labrador, idle only */ },
  donkey: { uid: '2b4086035df94d9e88fd0f18d34b3872', note: 'realistic animated donkey (117 clips)' },
  // the shipped horse (one 31 s take; models.json "clips" cuts idle / walk / canter out of it). alt: 28 named clips
  // (walk / trot / gallop), not tried in the game yet — drop the horse "clips" entry from models.json if you switch
  horse: { uid: '6d0f9c1ce82f41048a282b6c47a50684', note: 'realistic chestnut horse, 1 long clip', alt: 'a6f860e43e364619bccb174a1ac7d0c9' },
};

const API = 'https://api.sketchfab.com/v3/models/';
const args = process.argv.slice(2);
const flags = new Set(args.filter((a) => a.startsWith('--')));
const rest = args.filter((a) => !a.startsWith('--'));
const rawDir = path.resolve(rest[0] && !MODELS[rest[0]] ? rest.shift() : 'models_raw');
const keys = rest.length ? rest : Object.keys(MODELS);
const token = process.env.SKETCHFAB_TOKEN?.trim();

for (const k of keys) if (!MODELS[k]) die(`unknown key "${k}" (known: ${Object.keys(MODELS).join(', ')})`);
if (!token) die('Set SKETCHFAB_TOKEN in the environment (your Sketchfab API token, from Settings → Password & API).');
fs.mkdirSync(rawDir, { recursive: true });
const metaFile = path.join(rawDir, 'models-meta.json');
const meta = fs.existsSync(metaFile) ? JSON.parse(fs.readFileSync(metaFile, 'utf8')) : {};

let ok = 0;
for (const key of keys) {
  const pick = MODELS[key];
  const uid = flags.has('--alt') && pick.alt ? pick.alt : pick.uid;
  const glbPath = path.join(rawDir, key + '.glb');
  const dirPath = path.join(rawDir, key);
  try {
    // metadata (public, no token)
    const info = await getJSON(API + uid);
    const prev = meta[key];
    meta[key] = {
      uid,
      name: info.name,
      author: info.user?.displayName || info.user?.username || 'unknown',
      authorUrl: info.user?.profileUrl,
      license: info.license?.label || 'unknown',
      viewerUrl: info.viewerUrl || `https://sketchfab.com/3d-models/${uid}`,
      animations: info.animationCount,
      faces: info.faceCount,
      file: prev?.uid === uid ? prev.file : undefined,
    };
    fs.writeFileSync(metaFile, JSON.stringify(meta, null, 2));
    if (!flags.has('--force') && meta[key].file && fs.existsSync(path.join(rawDir, meta[key].file))) {
      console.log(`${key}: already downloaded`);
      ok++;
      continue;
    }
    if (!/CC|public domain/i.test(meta[key].license)) console.warn(`${key}: licence is "${meta[key].license}" — check you may use it`);

    // download links (needs the token)
    const dl = await getJSON(API + uid + '/download', { Authorization: `Token ${token}` });
    if (dl.glb?.url) {
      const buf = await getBuffer(dl.glb.url); // signed link: no Authorization header
      fs.rmSync(dirPath, { recursive: true, force: true });
      fs.writeFileSync(glbPath, buf);
      meta[key].file = path.basename(glbPath);
      console.log(`${key}: ${meta[key].name} by ${meta[key].author} (${meta[key].license}) → ${path.basename(glbPath)} ${mb(buf.length)}`);
    } else if (dl.gltf?.url) {
      const zip = await getBuffer(dl.gltf.url);
      fs.rmSync(dirPath, { recursive: true, force: true });
      fs.rmSync(glbPath, { force: true });
      const files = unzipSync(new Uint8Array(zip));
      for (const [name, data] of Object.entries(files)) {
        if (name.endsWith('/')) continue;
        const out = path.resolve(dirPath, name);
        if (!out.startsWith(dirPath + path.sep)) continue; // no paths outside the folder
        fs.mkdirSync(path.dirname(out), { recursive: true });
        fs.writeFileSync(out, data);
      }
      meta[key].file = key + '/';
      console.log(`${key}: ${meta[key].name} by ${meta[key].author} (${meta[key].license}) → ${key}/ (glTF, ${mb(zip.length)} zip)`);
    } else throw new Error('no glb or gltf archive offered');
    fs.writeFileSync(metaFile, JSON.stringify(meta, null, 2));
    ok++;
  } catch (e) {
    console.error(`${key}: ${e.message}`);
    if (e.status === 401 || e.status === 403) die('Sketchfab refused the token (401/403). Check SKETCHFAB_TOKEN.');
  }
}
console.log(`\n${ok}/${keys.length} models in ${rawDir}. Next: npm run models:optimize -- ${path.relative(process.cwd(), rawDir) || '.'}`);

async function getJSON(url, headers = {}) {
  const r = await fetch(url, { headers: { Accept: 'application/json', ...headers } });
  if (!r.ok) {
    const e = new Error(`${new URL(url).pathname} → HTTP ${r.status}`);
    e.status = r.status;
    throw e;
  }
  return r.json();
}
async function getBuffer(url) {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`download → HTTP ${r.status}`);
  return Buffer.from(await r.arrayBuffer());
}
function mb(n) {
  return (n / 1048576).toFixed(1) + ' MB';
}
function die(msg) {
  console.error(msg);
  process.exit(1);
}
