#!/usr/bin/env node
// Turn raw downloads (e.g. from fetch-sketchfab.mjs) into light, game-ready models in public/models/.
//
//   npm run models:optimize -- [rawDir] [key …] [--out public/models] [--tex 1024] [--no-compress] [--reset]
//
// For every <key>.glb, <key>.gltf or <key>/…/*.gltf in rawDir (default: models_raw):
//   spec/gloss → metal/rough, expensive material extensions dropped (glass transmission → plain see-through),
//   dedup, flatten + join (static models: fewer draw calls), weld, simplify to the triangle budget of its
//   category (cars 60k, buses/trucks 80k, animals 20k, trees 15k, anything else 30k), animation keyframes resampled,
//   textures resized to ≤1024 px (opaque PNGs → JPEG), prune, meshopt compression (the game decodes it).
// Then writes public/models/<key>.glb, adds/replaces the key in models.json (with rotateY / paint when it can
// tell which end is the front and which material is the body paint) and credits the author in CREDITS.md
// (from <rawDir>/models-meta.json, written by fetch-sketchfab.mjs).
//   --out DIR       where to write (default public/models)
//   --tex N         max texture size (default 1024)
//   --budget N      triangle budget instead of the category's
//   --no-compress   skip meshopt compression (bigger file, any glTF viewer opens it)
//   --reset         replace the models.json entry entirely instead of keeping your hand-set options
//   --no-lod        vehicles: skip the far-away copy <key>_lod.glb (≈5k triangles, 1–3 draw calls)
//   --all-clips     animals: keep every clip (by default only idle/walk/trot/run/gallop and models.json "clips" stay)
// models.json options it reads back: "drop": ["part or material name", …] leaves those parts out (badges, plates…)
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { Logger, NodeIO, getBounds } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { cloneDocument, compactPrimitive, dedup, flatten, join, meshopt, metalRough, prune, resample, weld, listTextureSlots, transformMesh } from '@gltf-transform/functions';
import { MeshoptDecoder, MeshoptEncoder, MeshoptSimplifier } from 'meshoptimizer';

const require = createRequire(import.meta.url); // CommonJS image codecs for the no-sharp fallback
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CARS = ['mehran', 'alto', 'cultus', 'corolla', 'civic', 'city', 'police', 'fortuner', 'landcruiser', 'hilux', 'bolan', 'hiace', 'bike70', 'bike1000'];
const BIG = ['coach', 'truck', 'tanker', 'tractor'];
const ANIMALS = ['dog', 'donkey', 'horse', 'cart_donkey', 'cart_tanga'];
const BUDGET = { car: 60000, big: 80000, animal: 20000, tree: 15000, other: 30000 };
const LOD_BUDGET = { car: 5000, big: 7000 }; // far copies (<key>_lod.glb)
const category = (k) => (CARS.includes(k) ? 'car' : BIG.includes(k) ? 'big' : ANIMALS.includes(k) ? 'animal' : /^tree/.test(k) ? 'tree' : 'other');
const PAINT_HINT = /paint|body|primary|(^|[^a-z])prim([^a-z]|$)|exterior|shell|boya|lack|carros/i;
const NOT_PAINT_SUB = /glass|window|wheel|chrome|light|lamp|interior|rubber|plastic|grill|rotor|brake|caliper|exhaust|engine|chass|under|pedal|plate|emblem|decal|badge|carbon|mirror|black|steer|license|licence/i;
const NOT_PAINT_WORDS = ['rim', 'rims', 'tire', 'tires', 'tyre', 'tyres', 'disc', 'disk', 'edge', 'dash', 'logo', 'trim', 'seat', 'seats', 'inter', 'int', 'matte'];
const notPaint = (name) => NOT_PAINT_SUB.test(name) || name.replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase().split(/[^a-z]+/).some((w) => NOT_PAINT_WORDS.includes(w));
const FRONT_RE = /head.?light|head.?lamp|front|grill|grille|bonnet|hood|windshield|windscreen|wiper|radiator/i;
const REAR_RE = /tail.?light|tail.?lamp|rear|brake.?light|trunk|boot|exhaust|muffler|tailgate|back.?light|reverse/i;
// brand badges / lettering modelled as their own parts (material names; node names only for small parts)
const LOGO_MAT = /logo|emblem|badge|insignia|lettering/i;
const LOGO_NODE = /logo|emblem|badge|insignia|lettering|brand|(^|[^a-z])text/i;
const DROP_EXT = ['KHR_materials_specular', 'KHR_materials_ior', 'KHR_materials_transmission', 'KHR_materials_volume', 'KHR_materials_sheen', 'KHR_materials_iridescence', 'KHR_materials_dispersion', 'KHR_materials_anisotropy', 'KHR_materials_diffuse_transmission', 'KHR_materials_variants'];

// ---- arguments
const argv = process.argv.slice(2);
const opt = (name, def) => {
  const i = argv.indexOf(name);
  if (i < 0) return def;
  const v = argv[i + 1];
  argv.splice(i, 2);
  return v;
};
const outDir = path.resolve(opt('--out', path.join(ROOT, 'public/models')));
const TEX = +opt('--tex', 1024);
const BUDGET_OVERRIDE = +opt('--budget', 0);
const flags = new Set(argv.filter((a) => a.startsWith('--')));
const rest = argv.filter((a) => !a.startsWith('--'));
const rawDir = path.resolve(rest.length && fs.existsSync(rest[0]) && fs.statSync(rest[0]).isDirectory() ? rest.shift() : 'models_raw');
const only = new Set(rest);
if (!fs.existsSync(rawDir)) die(`no folder ${rawDir} — download models first (npm run models:fetch) or pass the folder`);
fs.mkdirSync(outDir, { recursive: true });

let sharp = null;
try {
  sharp = (await import('sharp')).default;
} catch {
  console.log('(sharp not available — resizing textures in plain JavaScript)');
}
await MeshoptDecoder.ready;
await MeshoptEncoder.ready;
await MeshoptSimplifier.ready;
const io = new NodeIO().setLogger(new Logger(Logger.Verbosity.ERROR)).registerExtensions(ALL_EXTENSIONS).registerDependencies({ 'meshopt.decoder': MeshoptDecoder, 'meshopt.encoder': MeshoptEncoder });
const meta = readJSON(path.join(rawDir, 'models-meta.json')) || readJSON(path.join(rawDir, 'meta.json')) || {}; // key → { name, author, license, viewerUrl|url }


// ======================================================================
async function optimize(key, file) {
  const t0 = Date.now();
  const cat = category(key);
  const budget = BUDGET_OVERRIDE || BUDGET[cat];
  let doc = await io.read(file);
  const root = doc.getRoot();
  if (root.listExtensionsUsed().some((e) => e.extensionName === 'KHR_draco_mesh_compression')) throw new Error('Draco-compressed input is not supported — export it again without Draco');
  const before = { tris: countTris(doc), bytes: fileSize(file), tex: root.listTextures().length };
  const animated = root.listAnimations().length > 0 || root.listSkins().length > 0;

  await doc.transform(metalRough());
  cheapMaterials(doc);
  const ground = dropGround(doc);
  const hand = readJSON(path.join(outDir, 'models.json'))?.[key] || {};
  const extras = [...(cat === 'car' || cat === 'big' ? dropLogosAndStrays(doc) : []), ...dropNamed(doc, hand.drop)];
  if (cat === 'car' || cat === 'big') extras.push(...dropIn(doc, hand.dropIn, !!process.env.DEBUG_BADGES));
  await doc.transform(dedup(), prune());
  if (!animated) {
    bakeSheared(doc);
    await doc.transform(flatten(), join());
  }
  await doc.transform(weld());

  // simplify to the budget: smallest error that gets there
  let tris = countTris(doc), simplified = '';
  if (tris > budget) {
    let best = null;
    // stop at 2% error even if still over budget: past that, cars visibly melt
    for (const error of [0.0005, 0.001, 0.002, 0.004, 0.007, 0.012, 0.02]) {
      best = cloneDocument(doc);
      simplifyDoc(best, Math.min(1, (budget / tris) * 0.97), error);
      simplified = `, simplified at ${(error * 100).toFixed(2)}% error`;
      if (countTris(best) <= budget * 1.03) break;
    }
    // still too heavy: let it collapse across UV/normal seams too (slight texture smearing on small parts)
    for (const error of [0.01, 0.02]) {
      if (countTris(best) <= budget * 1.03) break;
      best = cloneDocument(doc);
      simplifyDoc(best, Math.min(1, (budget / tris) * 0.97), error, true);
      simplified = `, simplified at ${(error * 100).toFixed(2)}% error across seams`;
    }
    if (countTris(best) > budget * 1.03) simplified += ' (over budget: more would ruin the shape)';
    doc = best;
  }
  const droppedClips = cat === 'animal' && !flags.has('--all-clips') ? dropUnusedClips(doc, key) : 0;
  if (doc.getRoot().listAnimations().length) await doc.transform(resample({ ready: MeshoptSimplifier.ready }));
  await doc.transform(prune(), dedup());
  const tex = await textures(doc);

  // which way is the front (cars), and which material is the paint
  const entry = {};
  const facing = cat === 'car' || cat === 'big' ? frontAxis(doc) : null;
  const turn = cat === 'car' || cat === 'big' ? bodyTurn(doc) : 0;
  if (facing) entry.rotateY = facing.rotateY;
  const paint = cat === 'car' || cat === 'big' ? paintGuess(doc) : null;
  if (paint?.set) entry.paint = paint.set;
  const clips = doc.getRoot().listAnimations().map((a) => `${a.getName() || '(unnamed)'} ${clipLength(a).toFixed(2)}s`);

  // far-away copy for vehicles: a few thousand triangles, one vertex-coloured material + the paint (2–3 draw calls)
  let lodInfo = '';
  if ((cat === 'car' || cat === 'big') && !flags.has('--no-lod')) {
    const paintNames = [].concat(readJSON(path.join(outDir, 'models.json'))?.[key]?.paint || entry.paint || []);
    const lod = await makeLod(doc, paintNames, LOD_BUDGET[cat]);
    const lodOut = path.join(outDir, key + '_lod.glb');
    await io.write(lodOut, lod);
    entry.lod = key + '_lod.glb';
    const calls = lod.getRoot().listMeshes().reduce((n, m) => n + m.listPrimitives().length, 0);
    lodInfo = `${(countTris(lod) / 1000).toFixed(1)}k triangles, ${calls} draw calls, ${mb(fileSize(lodOut))}`;
  }

  if (!flags.has('--no-compress')) await doc.transform(meshopt({ encoder: MeshoptEncoder, level: 'medium' }));
  const out = path.join(outDir, key + '.glb');
  await io.write(out, doc);
  const after = { tris: countTris(doc), bytes: fileSize(out) };

  updateModelsJson(key, entry);
  updateCredits(key);
  console.log(
    `${key} [${cat}] ${(before.tris / 1000).toFixed(1)}k → ${(after.tris / 1000).toFixed(1)}k triangles, ${mb(before.bytes)} → ${mb(after.bytes)}, ` +
      `${tex.count} textures${simplified} (max ${tex.max}px${tex.jpeg ? `, ${tex.jpeg} PNG→JPEG` : ''}) in ${((Date.now() - t0) / 1000).toFixed(1)}s → ${out.startsWith(ROOT) ? path.relative(ROOT, out) : out}`,
  );
  if (ground.length) console.log(`   removed ground/shadow plane: ${ground.join(', ')}`);
  if (extras.length) console.log(`   removed badges / floating parts: ${extras.join(', ')}`);
  if (Math.abs(turn) > 3 && Math.abs(turn) < 87)
    console.log(`   WARNING: the body is turned ${turn.toFixed(1)}° off the axes — the game would drive it crabwise and size it by the diagonal; set "rotateY": ${(180 - turn).toFixed(1)} (or ${(-turn).toFixed(1)} if it then drives backwards)`);
  if (facing) console.log(`   front: ${facing.why} → rotateY ${facing.rotateY}`);
  else if (cat === 'car' || cat === 'big') console.log('   front: not sure — the game assumes +Z (glTF default); check it drives forwards, else set rotateY 0/90/-90');
  if (paint) console.log(`   paint: ${paint.why}`);
  if (lodInfo) console.log(`   far LOD ${key}_lod.glb: ${lodInfo}`);
  if (clips.length) console.log(`   clips: ${clips.join(', ')}${droppedClips ? ` (${droppedClips} others dropped: turns, jumps, attacks… — --all-clips keeps them)` : ''}`);
}

// ---- materials: no transmission pass (expensive in three.js), no exotic layers
function cheapMaterials(doc) {
  for (const m of doc.getRoot().listMaterials()) {
    const tr = m.getExtension('KHR_materials_transmission');
    if (tr && tr.getTransmissionFactor() > 0) {
      const c = m.getBaseColorFactor();
      m.setAlphaMode('BLEND').setBaseColorFactor([c[0], c[1], c[2], Math.min(c[3], 0.35)]);
    }
  }
  for (const ext of doc.getRoot().listExtensionsUsed()) if (DROP_EXT.includes(ext.extensionName)) ext.dispose();
  // fully transparent leftovers (CAD edge overlays, helper shells) cost triangles and show nothing
  for (const mesh of doc.getRoot().listMeshes())
    for (const p of mesh.listPrimitives()) {
      const m = p.getMaterial();
      if (m && m.getAlphaMode() === 'BLEND' && m.getAlpha() < 0.02 && !m.getBaseColorTexture()) p.dispose();
    }
}

// Showroom floors and baked shadow planes: flat, at the very bottom and bigger than the model itself. They would make
// the game scale the car down to fit the plane, so they go.
function dropGround(doc) {
  const items = [];
  for (const node of doc.getRoot().listNodes()) {
    const mesh = node.getMesh();
    if (!mesh) continue;
    const b = getBounds(node);
    if (!isFinite(b.min[0])) continue;
    const names = [node.getName(), mesh.getName(), ...mesh.listPrimitives().map((p) => p.getMaterial()?.getName() || '')].join(' ');
    items.push({ node, b, names });
  }
  const removed = [];
  for (const it of items) {
    const [ex, h, ez] = [0, 1, 2].map((k) => it.b.max[k] - it.b.min[k]);
    if (h > 0.05 * Math.max(ex, ez)) continue; // not flat
    const rest = items.filter((o) => o !== it && !removed.includes(o.node.getName()));
    if (!rest.length) continue;
    const r = { min: [0, 1, 2].map((k) => Math.min(...rest.map((o) => o.b.min[k]))), max: [0, 1, 2].map((k) => Math.max(...rest.map((o) => o.b.max[k]))) };
    const rh = r.max[1] - r.min[1];
    const atBottom = it.b.max[1] <= r.min[1] + 0.12 * rh;
    const bigger = ex * ez > 1.5 * (r.max[0] - r.min[0]) * (r.max[2] - r.min[2]);
    const named = /ground|floor|plane|shadow|backdrop|stage|platform|studio|occlud/i.test(it.names);
    if (atBottom && (bigger || (named && ex * ez > 0.5 * (r.max[0] - r.min[0]) * (r.max[2] - r.min[2])))) {
      removed.push(it.node.getName() || it.names.trim());
      it.node.setMesh(null);
    }
  }
  return removed;
}

// Brand badges / lettering that are separate parts (no logos in the game), and parts floating apart from the vehicle
// (stray licence plates, helper objects). Logos painted into a texture stay — check the screenshots.
function dropLogosAndStrays(doc) {
  const removed = [];
  const sb = getBounds(doc.getRoot().listScenes()[0]);
  const diag = Math.hypot(...[0, 1, 2].map((k) => sb.max[k] - sb.min[k]));
  const items = [];
  for (const node of doc.getRoot().listNodes()) {
    const mesh = node.getMesh();
    if (!mesh) continue;
    for (const p of mesh.listPrimitives())
      if (LOGO_MAT.test(p.getMaterial()?.getName() || '')) {
        removed.push(p.getMaterial().getName());
        p.dispose();
      }
    const b = getBounds(node);
    if (!isFinite(b.min[0])) continue;
    const size = Math.hypot(...[0, 1, 2].map((k) => b.max[k] - b.min[k]));
    if (LOGO_NODE.test(node.getName() + ' ' + mesh.getName()) && size < 0.12 * diag) {
      removed.push(node.getName());
      node.setMesh(null);
      continue;
    }
    items.push({ node, b, tris: countMeshTris(mesh), vol: [0, 1, 2].reduce((v, k) => v * Math.max(b.max[k] - b.min[k], 1e-6), 1) });
  }
  // group parts whose boxes touch (within 1% of the size); keep the group holding the biggest part
  const tol = 0.01 * diag;
  const parent = items.map((_, i) => i);
  const find = (i) => (parent[i] === i ? i : (parent[i] = find(parent[i])));
  const touch = (a, b) => [0, 1, 2].every((k) => a.min[k] - tol <= b.max[k] && b.min[k] - tol <= a.max[k]);
  for (let i = 0; i < items.length; i++) for (let j = i + 1; j < items.length; j++) if (touch(items[i].b, items[j].b)) parent[find(i)] = find(j);
  const main = find(items.reduce((best, it, i) => (it.vol > items[best].vol ? i : best), 0));
  const strays = items.filter((_, i) => find(i) !== main);
  const total = items.reduce((n, it) => n + it.tris, 0);
  if (strays.length && strays.reduce((n, it) => n + it.tris, 0) < 0.15 * total)
    for (const it of strays) {
      removed.push(it.node.getName() || it.node.getMesh().getName());
      it.node.setMesh(null);
    }
  return removed;
}
// models.json "dropIn": [[x0, y0, z0, x1, y1, z1], …] — boxes as fractions (0–1) of the model's own bounding box (its raw
// axes, after floors / badges / strays are gone). Every separate piece of geometry lying wholly inside a box is left
// out: brand emblems and lettering merged into bigger parts (SketchUp exports merge everything by material).
// DEBUG_BADGES=1 lists the small pieces at both ends of the long axis with their boxes, to pick from.
function dropIn(doc, boxes, debug) {
  boxes = [].concat(boxes || []).filter((b) => Array.isArray(b) && b.length === 6);
  if (!boxes.length && !debug) return [];
  const sb = getBounds(doc.getRoot().listScenes()[0]);
  const ext = [0, 1, 2].map((k) => Math.max(sb.max[k] - sb.min[k], 1e-9));
  const nrm = (v, k) => (v - sb.min[k]) / ext[k];
  const long = ext[0] > ext[2] ? 0 : 2;
  const found = [];
  let removed = 0;
  for (const node of doc.getRoot().listNodes()) {
    let mesh = node.getMesh();
    if (!mesh) continue;
    const M = node.getWorldMatrix();
    for (const prim of mesh.listPrimitives()) {
      const pos = prim.getAttribute('POSITION');
      if (prim.getMode() !== 4 || !pos) continue;
      const idx = prim.getIndices(), n = pos.getCount(), cnt = idx ? idx.getCount() : n;
      // pieces: triangles joined through shared corners (by position, so hard-edged parts stay one piece)
      const W = new Float32Array(n * 3), seen = new Map(), rep = new Int32Array(n), t = [0, 0, 0];
      for (let i = 0; i < n; i++) {
        W.set(xf(M, pos.getElement(i, t)), i * 3);
        const k = `${W[i * 3].toFixed(5)},${W[i * 3 + 1].toFixed(5)},${W[i * 3 + 2].toFixed(5)}`;
        rep[i] = seen.get(k) ?? (seen.set(k, i), i);
      }
      const par = Int32Array.from({ length: n }, (_, i) => i);
      const find = (i) => {
        while (par[i] !== i) i = par[i] = par[par[i]];
        return i;
      };
      const v = (i) => rep[idx ? idx.getScalar(i) : i];
      for (let i = 0; i + 2 < cnt; i += 3) {
        const r = find(v(i));
        par[find(v(i + 1))] = r;
        par[find(v(i + 2))] = r;
      }
      const piece = new Map();
      for (let i = 0; i + 2 < cnt; i += 3) {
        const r = find(v(i));
        let o = piece.get(r);
        if (!o) piece.set(r, (o = { min: [1, 1, 1].map(() => Infinity), max: [1, 1, 1].map(() => -Infinity), tris: 0 }));
        o.tris++;
        for (let j = 0; j < 3; j++) for (let k = 0; k < 3; k++) {
          const c = nrm(W[v(i + j) * 3 + k], k);
          if (c < o.min[k]) o.min[k] = c;
          if (c > o.max[k]) o.max[k] = c;
        }
      }
      const drop = new Set();
      for (const [r, o] of piece) {
        if (boxes.some((b) => [0, 1, 2].every((k) => o.min[k] >= b[k] && o.max[k] <= b[k + 3]))) drop.add(r);
        else if (debug && boxes.some((b) => [0, 1, 2].every((k) => o.max[k] >= b[k] && o.min[k] <= b[k + 3])))
          console.log(`   · only partly in a dropIn box: ${o.tris} tris [${[...o.min, ...o.max].map((x) => +x.toFixed(3))}] ${prim.getMaterial()?.getName() || ''}`);
        else if (debug && [0, 1, 2].every((k) => (o.max[k] - o.min[k]) * ext[k] < 0.08 * ext[long]) && (o.min[long] < 0.06 || o.max[long] > 0.94))
          found.push({ ...o, mat: prim.getMaterial()?.getName() || '' });
      }
      if (!drop.size) continue;
      const keep = [];
      for (let i = 0; i + 2 < cnt; i += 3) if (!drop.has(find(v(i)))) keep.push(idx ? idx.getScalar(i) : i, idx ? idx.getScalar(i + 1) : i + 1, idx ? idx.getScalar(i + 2) : i + 2);
      removed += cnt / 3 - keep.length / 3;
      if (mesh.listParents().filter((p) => p.propertyType === 'Node').length > 1) node.setMesh((mesh = mesh.clone())); // only this copy
      const np = prim.clone();
      mesh.removePrimitive(prim);
      if (!keep.length) continue;
      np.setIndices(doc.createAccessor().setType('SCALAR').setArray(new Uint32Array(keep)).setBuffer(pos.getBuffer()));
      mesh.addPrimitive(np);
    }
  }
  if (debug) {
    // neighbouring pieces of one material as one group (letters of a word, rings of an emblem)
    const groups = [];
    for (const f of found.sort((a, b) => a.min[long] - b.min[long])) {
      const g = groups.find((g) => g.mat === f.mat && [0, 1, 2].every((k) => f.min[k] <= g.max[k] + 0.01 && f.max[k] >= g.min[k] - 0.01));
      if (!g) groups.push({ ...f, min: [...f.min], max: [...f.max], n: 1 });
      else {
        g.n++, (g.tris += f.tris);
        for (let k = 0; k < 3; k++) (g.min[k] = Math.min(g.min[k], f.min[k])), (g.max[k] = Math.max(g.max[k], f.max[k]));
      }
    }
    const r3 = (a) => a.map((x) => +x.toFixed(3));
    for (const g of groups.filter((g) => g.tris >= 12)) console.log(`   · ${g.n} piece(s) ${g.tris} tris  [${r3(g.min)}, ${r3(g.max)}]  ${g.mat}`);
  }
  return removed ? [`${removed} triangles in dropIn boxes`] : [];
}
// A node only holds translation / rotation / scale, so a part rotated under a non-uniformly scaled parent (common in
// 3ds exports) has a sheared world matrix that flatten() cannot keep: it would come out moved (the Bolan's rear door
// handle floated half a metre beside the van). Bake those parts into world space, on their own node at the root.
function bakeSheared(doc) {
  const scene = doc.getRoot().listScenes()[0];
  for (const node of doc.getRoot().listNodes()) {
    const mesh = node.getMesh();
    if (!mesh || !node.getParentNode() || !sheared(node.getWorldMatrix())) continue;
    const own = mesh.listParents().filter((p) => p.propertyType === 'Node').length > 1 ? mesh.clone() : mesh;
    transformMesh(own, node.getWorldMatrix());
    node.setMesh(null);
    scene.addChild(doc.createNode(node.getName()).setMesh(own));
  }
}
function sheared(m) {
  const col = [0, 4, 8].map((o) => [m[o], m[o + 1], m[o + 2]]);
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  return [[0, 1], [0, 2], [1, 2]].some(([i, j]) => Math.abs(dot(col[i], col[j])) > 1e-4 * Math.sqrt(dot(col[i], col[i]) * dot(col[j], col[j])));
}
// models.json "drop": ["numberplates", …] — parts to leave out (node, mesh or material name contains it)
function dropNamed(doc, names) {
  const want = [].concat(names || []).map((n) => String(n).toLowerCase());
  if (!want.length) return [];
  const hit = (s) => want.some((n) => (s || '').toLowerCase().includes(n));
  const removed = new Set();
  for (const node of doc.getRoot().listNodes()) {
    const mesh = node.getMesh();
    if (!mesh) continue;
    if (hit(node.getName()) || hit(mesh.getName())) {
      removed.add(node.getName() || mesh.getName());
      node.setMesh(null);
      continue;
    }
    for (const p of mesh.listPrimitives())
      if (hit(p.getMaterial()?.getName())) {
        removed.add(p.getMaterial().getName());
        p.dispose();
      }
  }
  return [...removed];
}
function countMeshTris(mesh) {
  let n = 0;
  for (const p of mesh.listPrimitives()) n += (p.getIndices()?.getCount() ?? p.getAttribute('POSITION')?.getCount() ?? 0) / 3;
  return n;
}

// Far LOD: every part except the paint becomes one material coloured per vertex (its colour × its texture's average
// colour; glass darkened), joined into a single mesh and simplified hard. The paint keeps its name (recoloured per car).
async function makeLod(src, paintNames, budget) {
  let doc = cloneDocument(src);
  const flat = doc.createMaterial('lod_parts').setRoughnessFactor(0.6).setMetallicFactor(0.1);
  const means = new Map();
  for (const mesh of doc.getRoot().listMeshes())
    for (const p of mesh.listPrimitives()) {
      const m = p.getMaterial();
      for (const sem of p.listSemantics()) if (sem !== 'POSITION' && sem !== 'NORMAL') p.setAttribute(sem, null);
      if (m && paintNames.includes(m.getName())) {
        m.setBaseColorTexture(null).setMetallicRoughnessTexture(null).setNormalTexture(null).setOcclusionTexture(null).setEmissiveTexture(null);
        continue;
      }
      const c = m ? m.getBaseColorFactor().slice() : [0.8, 0.8, 0.8, 1];
      const tex = m?.getBaseColorTexture();
      if (tex) {
        if (!means.has(tex)) means.set(tex, await textureMean(tex));
        const mu = means.get(tex);
        if (mu) for (let k = 0; k < 3; k++) c[k] *= mu[k];
      }
      if (m?.getAlphaMode() === 'BLEND') for (let k = 0; k < 3; k++) c[k] = c[k] * c[3] + 0.02 * (1 - c[3]);
      const e = m?.getEmissiveFactor() || [0, 0, 0];
      const rgb = [0, 1, 2].map((k) => Math.min(1, c[k] + e[k] * 0.5));
      const pos = p.getAttribute('POSITION');
      const col = new Float32Array(pos.getCount() * 3);
      for (let i = 0; i < col.length; i += 3) col.set(rgb, i);
      p.setAttribute('COLOR_0', doc.createAccessor().setType('VEC3').setArray(col).setBuffer(pos.getBuffer()));
      p.setMaterial(flat);
    }
  await doc.transform(prune(), join({ keepNamed: false }), weld());
  const tris = countTris(doc);
  let best = doc;
  // keep part outlines where it can (no collapsing across colour borders), else force it down
  for (const [error, permissive] of [[0.01, false], [0.03, false], [0.06, false], [0.05, true]]) {
    if (tris <= budget) break;
    best = cloneDocument(doc);
    simplifyDoc(best, budget / tris, error, permissive);
    if (countTris(best) <= budget * 1.25) break;
  }
  doc = best;
  await doc.transform(prune());
  if (!flags.has('--no-compress')) await doc.transform(meshopt({ encoder: MeshoptEncoder, level: 'medium' }));
  return doc;
}
async function textureMean(tex) {
  if (!sharp || !tex.getImage()) return null;
  try {
    const { channels } = await sharp(tex.getImage()).stats();
    return channels.slice(0, 3).map((ch) => Math.pow(ch.mean / 255, 2.2)); // sRGB → linear
  } catch {
    return null;
  }
}

// ---- textures: ≤ TEX px; opaque PNG → JPEG
async function textures(doc) {
  let count = 0, max = 0, jpeg = 0;
  for (const t of doc.getRoot().listTextures()) {
    const img = t.getImage();
    const mime = t.getMimeType();
    if (!img || !/png|jpeg|webp/.test(mime)) continue;
    count++;
    const normal = listTextureSlots(t).some((s) => /normal/i.test(s));
    try {
      const r = sharp ? await viaSharp(img, mime, normal) : viaJs(img, mime, normal);
      if (r) {
        t.setImage(r.data).setMimeType(r.mime);
        if (r.mime !== mime) {
          jpeg++;
          if (t.getURI()) t.setURI(t.getURI().replace(/\.\w+$/, '.jpg'));
        }
        max = Math.max(max, r.w, r.h);
      } else max = Math.max(max, ...dims(img, mime));
    } catch (e) {
      console.warn(`   texture ${t.getName() || t.getURI()}: ${e.message} (kept as is)`);
    }
  }
  return { count, max, jpeg };
}
async function viaSharp(img, mime, normal) {
  const md = await sharp(img).metadata();
  const big = Math.max(md.width, md.height) > TEX;
  const opaque = !md.hasAlpha || (await sharp(img).stats()).isOpaque;
  const toJpeg = mime === 'image/png' && opaque;
  if (!big && !toJpeg) return null;
  let p = sharp(img);
  if (big) p = p.resize({ width: TEX, height: TEX, fit: 'inside' });
  if (toJpeg) p = p.removeAlpha().jpeg({ quality: normal ? 92 : 85, mozjpeg: true });
  else if (mime === 'image/webp') p = p.webp({ quality: 88 });
  else if (mime === 'image/jpeg') p = p.jpeg({ quality: 88, mozjpeg: true });
  else p = p.png({ compressionLevel: 9 });
  const { data, info } = await p.toBuffer({ resolveWithObject: true });
  if (!big && data.length >= img.length) return null;
  return { data: new Uint8Array(data), mime: toJpeg ? 'image/jpeg' : mime, w: info.width, h: info.height };
}
// plain-JS fallback (no native modules): PNG / JPEG only, halving with a 2×2 box filter
function viaJs(img, mime, normal) {
  if (mime === 'image/webp') return null;
  const jpegjs = require('jpeg-js'), { PNG } = require('pngjs');
  let { width: w, height: h, data } = mime === 'image/png' ? PNG.sync.read(Buffer.from(img)) : jpegjs.decode(img, { useTArray: true, formatAsRGBA: true, maxMemoryUsageInMB: 1024 });
  let opaque = true;
  for (let i = 3; i < data.length && opaque; i += 4) opaque = data[i] === 255;
  const big = Math.max(w, h) > TEX;
  const toJpeg = mime === 'image/png' && opaque;
  if (!big && !toJpeg) return null;
  while (Math.max(w, h) > TEX) {
    const w2 = Math.max(1, w >> 1), h2 = Math.max(1, h >> 1), d2 = new Uint8Array(w2 * h2 * 4);
    for (let y = 0; y < h2; y++)
      for (let x = 0; x < w2; x++)
        for (let c = 0; c < 4; c++) {
          const x0 = Math.min(w - 1, x * 2), x1 = Math.min(w - 1, x * 2 + 1), y0 = Math.min(h - 1, y * 2), y1 = Math.min(h - 1, y * 2 + 1);
          d2[(y * w2 + x) * 4 + c] = (data[(y0 * w + x0) * 4 + c] + data[(y0 * w + x1) * 4 + c] + data[(y1 * w + x0) * 4 + c] + data[(y1 * w + x1) * 4 + c] + 2) >> 2;
        }
    (w = w2), (h = h2), (data = d2);
  }
  let out;
  if (toJpeg || mime === 'image/jpeg') out = jpegjs.encode({ data, width: w, height: h }, normal ? 92 : 85).data;
  else {
    const png = new PNG({ width: w, height: h });
    png.data = Buffer.from(data);
    out = PNG.sync.write(png, { deflateLevel: 9 });
  }
  if (!big && out.length >= img.length) return null;
  return { data: new Uint8Array(out), mime: toJpeg ? 'image/jpeg' : mime, w, h };
}
function dims(img, mime) {
  const b = Buffer.from(img);
  if (mime === 'image/png') return [b.readUInt32BE(16), b.readUInt32BE(20)];
  return [0, 0];
}

// ---- geometry helpers
// meshoptimizer's attribute-aware simplifier: keeps normals (shading) and UVs (texture seams) in mind, not only shape
function simplifyDoc(doc, ratio, error, permissive = false) {
  for (const mesh of doc.getRoot().listMeshes())
    for (const prim of mesh.listPrimitives()) {
      const idx = prim.getIndices(), pos = prim.getAttribute('POSITION');
      if (prim.getMode() !== 4 || !idx || !pos || idx.getCount() < 300) continue;
      const nor = prim.getAttribute('NORMAL'), uv = prim.getAttribute('TEXCOORD_0');
      const n = pos.getCount(), stride = (nor ? 3 : 0) + (uv ? 2 : 0);
      const P = new Float32Array(n * 3), A = new Float32Array(Math.max(1, n * stride)), t = [0, 0, 0];
      for (let i = 0; i < n; i++) {
        pos.getElement(i, t);
        P.set(t, i * 3);
        let o = i * stride;
        if (nor) A.set(nor.getElement(i, t), o), (o += 3);
        if (uv) A.set(uv.getElement(i, [0, 0]), o);
      }
      const weights = [...(nor ? [0.5, 0.5, 0.5] : []), ...(uv ? [0.25, 0.25] : [])];
      const target = Math.floor((ratio * idx.getCount()) / 3) * 3;
      const [dst] = stride
        ? MeshoptSimplifier.simplifyWithAttributes(new Uint32Array(idx.getArray()), P, 3, A, stride, weights, null, target, error, permissive ? ['Prune', 'Permissive'] : ['Prune'])
        : MeshoptSimplifier.simplify(new Uint32Array(idx.getArray()), P, 3, target, error, ['Prune']);
      if (dst.length < 3) {
        prim.dispose(); // a tiny part simplified away
        continue;
      }
      const out = doc.createAccessor().setType('SCALAR').setArray(dst).setBuffer(idx.getBuffer());
      prim.setIndices(out);
      if (!idx.listParents().some((p) => p !== doc.getRoot())) idx.dispose();
      compactPrimitive(prim);
      if (pos.getCount() <= 65534 || prim.getAttribute('POSITION').getCount() <= 65534) prim.getIndices().setArray(new Uint16Array(prim.getIndices().getArray()));
    }
}
function countTris(doc) {
  let n = 0;
  for (const node of doc.getRoot().listNodes()) {
    const mesh = node.getMesh();
    if (!mesh) continue;
    for (const p of mesh.listPrimitives()) {
      if (p.getMode() !== 4) continue;
      const idx = p.getIndices();
      n += (idx ? idx.getCount() : p.getAttribute('POSITION')?.getCount() || 0) / 3;
    }
  }
  return Math.round(n);
}
// every triangle in world space (for areas / where parts are), per primitive
function eachPrim(doc, fn) {
  for (const node of doc.getRoot().listNodes()) {
    const mesh = node.getMesh();
    if (!mesh) continue;
    const m = node.getWorldMatrix();
    for (const p of mesh.listPrimitives()) if (p.getMode() === 4 && p.getAttribute('POSITION')) fn(p, node, m);
  }
}
function xf(m, v) {
  const [x, y, z] = v;
  return [m[0] * x + m[4] * y + m[8] * z + m[12], m[1] * x + m[5] * y + m[9] * z + m[13], m[2] * x + m[6] * y + m[10] * z + m[14]];
}
function primTris(p, m, fn) {
  const pos = p.getAttribute('POSITION'), idx = p.getIndices();
  const n = idx ? idx.getCount() : pos.getCount();
  const a = [0, 0, 0], b = [0, 0, 0], c = [0, 0, 0];
  for (let i = 0; i + 2 < n; i += 3) {
    pos.getElement(idx ? idx.getScalar(i) : i, a);
    pos.getElement(idx ? idx.getScalar(i + 1) : i + 1, b);
    pos.getElement(idx ? idx.getScalar(i + 2) : i + 2, c);
    fn(xf(m, a), xf(m, b), xf(m, c));
  }
}
function triArea(a, b, c) {
  const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], v = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
  return 0.5 * Math.hypot(u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]);
}

// Front of a vehicle from part names (headlights, grille, bonnet… vs tail lights, boot, exhaust…), along its long axis.
function frontAxis(doc) {
  const box = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
  const groups = { f: [0, 0, 0, 0], r: [0, 0, 0, 0] };
  eachPrim(doc, (p, node, m) => {
    const names = [node.getName(), p.getMaterial()?.getName(), ...listParentNames(doc, node)].join(' ');
    const g = FRONT_RE.test(names) && !REAR_RE.test(names) ? groups.f : REAR_RE.test(names) && !FRONT_RE.test(names) ? groups.r : null;
    primTris(p, m, (a, b, c) => {
      for (const v of [a, b, c]) for (let k = 0; k < 3; k++) (box[k] = Math.min(box[k], v[k])), (box[k + 3] = Math.max(box[k + 3], v[k]));
      if (!g) return;
      const w = triArea(a, b, c);
      for (let k = 0; k < 3; k++) g[k] += ((a[k] + b[k] + c[k]) / 3) * w;
      g[3] += w;
    });
  });
  const ctr = [0, 1, 2].map((k) => (box[k] + box[k + 3]) / 2);
  const f = groups.f[3] > 0 ? groups.f.slice(0, 3).map((v) => v / groups.f[3]) : null;
  const r = groups.r[3] > 0 ? groups.r.slice(0, 3).map((v) => v / groups.r[3]) : null;
  if (!f && !r) return null;
  const d = [0, 1, 2].map((k) => (f ? f[k] : ctr[k]) - (r ? r[k] : ctr[k]));
  const longX = box[3] - box[0] > box[5] - box[2];
  const along = longX ? d[0] : d[2], len = longX ? box[3] - box[0] : box[5] - box[2];
  if (Math.abs(along) < len * 0.12) return null;
  const phi = Math.atan2(longX ? Math.sign(along) : 0, longX ? 0 : Math.sign(along));
  const rotateY = ((Math.round(((Math.PI - phi) * 180) / Math.PI) + 540) % 360) - 180;
  return { rotateY, why: `front faces ${along > 0 ? '+' : '-'}${longX ? 'X' : 'Z'} (from ${f ? 'front' : ''}${f && r ? ' and ' : ''}${r ? 'rear' : ''} part names)` };
}
// Angle (degrees, from +Z towards +X) of the long axis of the model seen from above: area-weighted spread of the
// triangles. ~0 or ~±90 for a normal export; the Bolan source sits at -44.
function bodyTurn(doc) {
  let w = 0, sx = 0, sz = 0, sxx = 0, szz = 0, sxz = 0;
  eachPrim(doc, (p, node, m) =>
    primTris(p, m, (a, b, c) => {
      const t = triArea(a, b, c), x = (a[0] + b[0] + c[0]) / 3, z = (a[2] + b[2] + c[2]) / 3;
      (w += t), (sx += t * x), (sz += t * z), (sxx += t * x * x), (szz += t * z * z), (sxz += t * x * z);
    }),
  );
  if (!w) return 0;
  const mx = sx / w, mz = sz / w;
  return (0.5 * Math.atan2(2 * (sxz / w - mx * mz), szz / w - mz * mz - (sxx / w - mx * mx)) * 180) / Math.PI;
}
function listParentNames(doc, node) {
  const out = [];
  for (let p = node.getParentNode?.(); p; p = p.getParentNode?.()) out.push(p.getName());
  return out;
}

// The body paint, written into models.json explicitly (the loader's name rule alone can catch brake rotors called
// "Vehicle_Exterior_rotor" or miss "primary"): materials named like paint, else the biggest plain-coloured one.
function paintGuess(doc) {
  const area = new Map();
  let total = 0;
  eachPrim(doc, (p, node, m) => {
    const mat = p.getMaterial();
    if (!mat) return;
    let a = 0;
    primTris(p, m, (x, y, z) => (a += triArea(x, y, z)));
    area.set(mat, (area.get(mat) || 0) + a);
    total += a;
  });
  const share = (m) => (area.get(m) || 0) / Math.max(total, 1e-9);
  if (process.env.DEBUG_PAINT) for (const m of doc.getRoot().listMaterials()) console.log('   ·', m.getName(), (share(m) * 100).toFixed(1) + '%', m.getAlphaMode(), m.getBaseColorFactor().map((v) => v.toFixed(2)).join(','), m.getBaseColorTexture() ? 'tex' : '', notPaint(m.getName()) ? 'NOT' : '');
  const lum = (m) => {
    const [r, g, b] = m.getBaseColorFactor();
    return 0.3 * r + 0.59 * g + 0.11 * b;
  };
  const cands = doc.getRoot().listMaterials().filter((m) => m.getName() && !notPaint(m.getName()) && m.getAlphaMode() !== 'BLEND' && share(m) > 0.01);
  const hinted = cands.filter((m) => PAINT_HINT.test(m.getName())).sort((a, b) => share(b) - share(a));
  let set = hinted.filter((m) => share(m) >= share(hinted[0]) * 0.25);
  let how = 'named like paint';
  if (!set.length) {
    const plain = cands.filter((m) => !m.getBaseColorTexture() && lum(m) > 0.04).sort((a, b) => share(b) - share(a));
    if (plain[0] && share(plain[0]) >= 0.2) (set = [plain[0]]), (how = 'largest plain-coloured surface');
  }
  if (!set.length) return { why: 'no clear body-paint material — every car of this type keeps the model’s own colour (set "paint" in models.json to change that)' };
  return { set: set.map((m) => m.getName()), why: set.map((m) => `"${m.getName()}" ${Math.round(share(m) * 100)}%`).join(', ') + ` (${how})` };
}
function clipLength(anim) {
  let t = 0;
  for (const s of anim.listSamplers()) t = Math.max(t, s.getInput()?.getMax([0])[0] || 0);
  return t;
}

// ---- models.json & CREDITS.md
// Animals: the game only plays idle / walk / trot / run / gallop, and the other clips (turns, jumps, swimming,
// attacks …) can be most of the file. Keeps clips named in models.json "clips" too; keeps everything if none match.
const GAIT_WORDS = ['idle', 'stand', 'breath', 'walk', 'trot', 'jog', 'pace', 'run', 'canter', 'lope', 'sprint', 'gallop'];
const NOT_GAIT = ['attack', 'death', 'die', 'dead', 'hit', 'jump', 'eat', 'drink', 'sleep', 'turn', 'left', 'right', 'back', 'swim', 'fly', 'fall', 'strafe', 'up', 'down', 'offset', 'mask', 'neigh', 'hop', 'shake', 'look', 'land', 'roll', 'sit', 'play'];
function dropUnusedClips(doc, key) {
  const words = (s) => s.replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase().split(/[^a-z]+/).filter(Boolean);
  const has = (ws, list) => ws.some((w) => list.some((l) => (l.length < 3 ? w === l : w.startsWith(l))));
  const wanted = Object.values(readJSON(path.join(outDir, 'models.json'))?.[key]?.clips || {}).map((c) => String(c).replace(/@[\d.]+-[\d.]+$/, ''));
  const anims = doc.getRoot().listAnimations();
  const keep = anims.filter((a) => wanted.includes(a.getName()) || (has(words(a.getName()), GAIT_WORDS) && !has(words(a.getName()), NOT_GAIT)));
  if (!keep.length || keep.length === anims.length) return 0;
  const orphans = new Set();
  for (const a of anims) {
    if (keep.includes(a)) continue;
    for (const sm of a.listSamplers()) orphans.add(sm.getInput()).add(sm.getOutput());
    for (const x of [...a.listChannels(), ...a.listSamplers(), a]) x.dispose();
  }
  for (const acc of orphans) if (acc && acc.listParents().every((p) => p.propertyType === 'Root')) acc.dispose();
  return anims.length - keep.length;
}

function updateModelsJson(key, detected) {
  const f = path.join(outDir, 'models.json');
  const list = readJSON(f) || { _readme: 'See README.md in this folder.' };
  const old = flags.has('--reset') ? {} : typeof list[key] === 'object' && list[key] ? list[key] : {};
  const { file: _f, ...keep } = old;
  list[key] = { file: key + '.glb', ...detected, ...keep };
  const lines = Object.entries(list).map(([k, v]) => `  ${JSON.stringify(k)}: ${JSON.stringify(v).replace(/,"/g, ', "').replace(/":/g, '": ')}`);
  fs.writeFileSync(f, '{\n' + lines.join(',\n') + '\n}\n');
}
function updateCredits(key) {
  const f = path.join(outDir, 'CREDITS.md');
  const head = '# 3D model credits\n\nReal 3D models in this folder and their licences. Each was optimised for the game (simplified, textures resized, compressed) with tools/optimize-models.mjs.\n\n';
  let text = fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : head;
  const m = meta[key];
  const line = m
    ? `- \`${key}\` — “${m.name}” by ${m.authorUrl ? `[${m.author}](${m.authorUrl})` : m.author}, ${m.license}${licenseUrl(m.license) ? ` (${licenseUrl(m.license)})` : ''}. Source: ${m.viewerUrl || m.url || 'https://sketchfab.com/3d-models/' + m.uid}. Modified: simplified, textures resized, compressed.`
    : `- \`${key}\` — source and licence unknown: add the author, licence and link here.`;
  const lines = text.split('\n');
  const i = lines.findIndex((l) => l.startsWith(`- \`${key}\` `));
  if (i >= 0) lines[i] = line;
  else {
    while (lines.length && lines[lines.length - 1] === '') lines.pop();
    if (!lines[lines.length - 1]?.startsWith('- ')) lines.push(''); // blank line before the first entry
    lines.push(line, '');
  }
  fs.writeFileSync(f, lines.join('\n'));
}
function licenseUrl(label) {
  const L = {
    'CC Attribution': 'https://creativecommons.org/licenses/by/4.0/',
    'CC Attribution-ShareAlike': 'https://creativecommons.org/licenses/by-sa/4.0/',
    'CC Attribution-NonCommercial': 'https://creativecommons.org/licenses/by-nc/4.0/',
    'CC Attribution-NonCommercial-ShareAlike': 'https://creativecommons.org/licenses/by-nc-sa/4.0/',
    'CC0 Public Domain': 'https://creativecommons.org/publicdomain/zero/1.0/',
  };
  return L[label];
}

// ---- files
function findInputs(dir) {
  const out = new Map();
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isFile() && /\.(glb|gltf)$/i.test(e.name)) out.set(e.name.replace(/\.(glb|gltf)$/i, '').toLowerCase(), p);
    else if (e.isDirectory()) {
      const g = findFile(p, /\.(gltf|glb)$/i);
      if (g && !out.has(e.name.toLowerCase())) out.set(e.name.toLowerCase(), g);
    }
  }
  return [...out];
}
function findFile(dir, re, depth = 0) {
  const es = fs.readdirSync(dir, { withFileTypes: true });
  const hit = es.find((e) => e.isFile() && re.test(e.name));
  if (hit) return path.join(dir, hit.name);
  if (depth > 3) return null;
  for (const e of es) if (e.isDirectory()) {
    const r = findFile(path.join(dir, e.name), re, depth + 1);
    if (r) return r;
  }
  return null;
}
function fileSize(f) {
  if (/\.gltf$/i.test(f)) {
    let n = 0;
    const d = path.dirname(f);
    for (const e of fs.readdirSync(d, { recursive: true })) {
      const p = path.join(d, e);
      if (fs.statSync(p).isFile()) n += fs.statSync(p).size;
    }
    return n;
  }
  return fs.statSync(f).size;
}
function readJSON(f) {
  try {
    return JSON.parse(fs.readFileSync(f, 'utf8'));
  } catch {
    return null;
  }
}
function mb(n) {
  return (n / 1048576).toFixed(n < 1048576 ? 2 : 1) + ' MB';
}
function die(msg) {
  console.error(msg);
  process.exit(1);
}

// ---- run (last, so every constant above is initialised)
const inputs = findInputs(rawDir).filter(([k]) => !only.size || only.has(k));
if (!inputs.length) die(`nothing to do in ${rawDir}${only.size ? ' for ' + [...only].join(', ') : ''}`);
for (const [key, file] of inputs) {
  // "key": false in models.json switches a model off (checked and rejected); --reset brings it back
  if (readJSON(path.join(outDir, 'models.json'))?.[key] === false && !flags.has('--reset')) {
    console.log(`${key}: skipped ("${key}": false in models.json)`);
    continue;
  }
  try {
    await optimize(key, file);
  } catch (e) {
    console.error(`${key}: FAILED — ${e.stack || e.message}`);
  }
}
