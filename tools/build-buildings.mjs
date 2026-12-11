#!/usr/bin/env node
// [buildings] Turn the raw Sketchfab building downloads into the game-ready parts in public/models/buildings/.
//   node tools/build-buildings.mjs <rawDir> [outDir] [key ...]
// Every output GLB holds named nodes at the origin (centred in x/z, base at y = 0, metres, +Y up, front = -Z) and for each
// one a far copy named "<name>@lod" (about a fifth of the triangles). public/js/buildings.js reads the nodes by name.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Logger, NodeIO, getBounds } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { normals, dedup, flatten, meshopt, prune, transformMesh, weld, compactPrimitive } from '@gltf-transform/functions';
import { MeshoptEncoder, MeshoptDecoder, MeshoptSimplifier } from 'meshoptimizer';
import sharp from 'sharp';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
const rawDir = path.resolve(argv[0] || '.');
const outDir = path.resolve(argv[1] && !/^[a-z_]+$/.test(argv[1]) ? argv[1] : path.join(ROOT, 'public/models/buildings'));
const only = new Set(argv.slice(1).filter((a) => /^[a-z_]+$/.test(a)));
fs.mkdirSync(outDir, { recursive: true });
await MeshoptDecoder.ready; await MeshoptEncoder.ready; await MeshoptSimplifier.ready;
const io = new NodeIO().setLogger(new Logger(Logger.Verbosity.ERROR)).registerExtensions(ALL_EXTENSIONS).registerDependencies({ 'meshopt.decoder': MeshoptDecoder, 'meshopt.encoder': MeshoptEncoder });

// ---------------------------------------------------------------- helpers
const mul = (m, [x, y, z]) => [m[0] * x + m[4] * y + m[8] * z + m[12], m[1] * x + m[5] * y + m[9] * z + m[13], m[2] * x + m[6] * y + m[10] * z + m[14]];
async function loadBaked(file) {
  const doc = await io.read(file);
  await doc.transform(flatten(), weld());
  for (const node of doc.getRoot().listNodes()) {
    const mesh = node.getMesh();
    if (!mesh) continue;
    const own = mesh.listParents().filter((p) => p.propertyType === 'Node').length > 1 ? mesh.clone() : mesh;
    transformMesh(own, node.getWorldMatrix());
    node.setMesh(null);
    node.setTranslation([0, 0, 0]).setRotation([0, 0, 0, 1]).setScale([1, 1, 1]);
    doc.getRoot().listScenes()[0].addChild(doc.createNode(node.getName() || mesh.getName()).setMesh(own));
  }
  return doc;
}
const meshNodes = (doc) => doc.getRoot().listNodes().filter((n) => n.getMesh() && !n.getParentNode()?.getMesh());
function meshBounds(mesh) {
  const mn = [Infinity, Infinity, Infinity], mx = [-Infinity, -Infinity, -Infinity], t = [0, 0, 0];
  for (const p of mesh.listPrimitives()) {
    const pos = p.getAttribute('POSITION'), idx = p.getIndices(), n = idx ? idx.getCount() : pos.getCount();
    for (let j = 0; j < n; j++) { pos.getElement(idx ? idx.getScalar(j) : j, t); for (let k = 0; k < 3; k++) { if (t[k] < mn[k]) mn[k] = t[k]; if (t[k] > mx[k]) mx[k] = t[k]; } }
  }
  return { min: mn, max: mx };
}
// move/scale/rotate a mesh's vertices (position + normal): s = [sx, sy, sz], ry in radians, then translate
function xformMesh(mesh, s, ry, tr) {
  const c = Math.cos(ry), sn = Math.sin(ry);
  for (const p of mesh.listPrimitives()) {
    const pos = p.getAttribute('POSITION'), nor = p.getAttribute('NORMAL'), t = [0, 0, 0];
    for (let i = 0; i < pos.getCount(); i++) {
      pos.getElement(i, t);
      const x = t[0] * s[0], y = t[1] * s[1], z = t[2] * s[2];
      pos.setElement(i, [x * c + z * sn + tr[0], y + tr[1], -x * sn + z * c + tr[2]]);
      if (nor) { nor.getElement(i, t); const nx = t[0] / s[0], ny = t[1] / s[1], nz = t[2] / s[2], l = Math.hypot(nx, ny, nz) || 1; nor.setElement(i, [(nx * c + nz * sn) / l, ny / l, (-nx * sn + nz * c) / l]); }
    }
  }
}
// centre x/z on the bounds' middle, base on y = 0, uniform scale, ry rotation
function ground(mesh, scale, ry = 0, sxz = 1) {
  const b = meshBounds(mesh);
  xformMesh(mesh, [1, 1, 1], 0, [-(b.min[0] + b.max[0]) / 2, -b.min[1], -(b.min[2] + b.max[2]) / 2]);
  xformMesh(mesh, [scale * sxz, scale, scale * sxz], ry, [0, 0, 0]);
}
// keep only triangles for which keep(centroid, prim) is true
function cropMesh(doc, mesh, keep) {
  for (const p of mesh.listPrimitives()) {
    const pos = p.getAttribute('POSITION'), idx = p.getIndices();
    const cnt = idx ? idx.getCount() : pos.getCount(), out = [], a = [0, 0, 0], b = [0, 0, 0], c = [0, 0, 0];
    for (let i = 0; i + 2 < cnt; i += 3) {
      const ia = idx ? idx.getScalar(i) : i, ib = idx ? idx.getScalar(i + 1) : i + 1, ic = idx ? idx.getScalar(i + 2) : i + 2;
      pos.getElement(ia, a); pos.getElement(ib, b); pos.getElement(ic, c);
      if (keep([(a[0] + b[0] + c[0]) / 3, (a[1] + b[1] + c[1]) / 3, (a[2] + b[2] + c[2]) / 3], [a, b, c])) out.push(ia, ib, ic);
    }
    p.setIndices(doc.createAccessor().setType('SCALAR').setArray(new Uint32Array(out)).setBuffer(pos.getBuffer()));
  }
}
// keep the biggest connected piece (welded by position) of a mesh
function keepLargest(doc, mesh) {
  for (const p of mesh.listPrimitives()) {
    const pos = p.getAttribute('POSITION'), idx = p.getIndices(), n = pos.getCount(), t = [0, 0, 0], seen = new Map(), rep = new Int32Array(n);
    for (let i = 0; i < n; i++) { pos.getElement(i, t); const k = t.map((v) => Math.round(v * 200)).join(','); rep[i] = seen.get(k) ?? (seen.set(k, i), i); }
    const par = Int32Array.from({ length: n }, (_, i) => i);
    const find = (i) => { while (par[i] !== i) i = par[i] = par[par[i]]; return i; };
    const cnt = idx.getCount();
    for (let i = 0; i + 2 < cnt; i += 3) { const r = find(rep[idx.getScalar(i)]); par[find(rep[idx.getScalar(i + 1)])] = r; par[find(rep[idx.getScalar(i + 2)])] = r; }
    const size = new Map();
    for (let i = 0; i + 2 < cnt; i += 3) { const r = find(rep[idx.getScalar(i)]); size.set(r, (size.get(r) || 0) + 1); }
    const best = [...size.entries()].sort((a, b) => b[1] - a[1])[0][0], out = [];
    for (let i = 0; i + 2 < cnt; i += 3) if (find(rep[idx.getScalar(i)]) === best) out.push(idx.getScalar(i), idx.getScalar(i + 1), idx.getScalar(i + 2));
    p.setIndices(doc.createAccessor().setType('SCALAR').setArray(new Uint32Array(out)).setBuffer(pos.getBuffer()));
  }
}
function simplifyMesh(doc, mesh, targetTris, error = 0.02, noAttr = false) {
  const total = mesh.listPrimitives().reduce((n, p) => n + (p.getIndices()?.getCount() || 0) / 3, 0);
  if (total <= targetTris) return;
  const ratio = targetTris / total;
  for (const prim of mesh.listPrimitives()) {
    const idx = prim.getIndices(), pos = prim.getAttribute('POSITION');
    if (!idx || idx.getCount() < 90) continue;
    const nor = noAttr ? null : prim.getAttribute('NORMAL'), uv = noAttr ? null : prim.getAttribute('TEXCOORD_0'), n = pos.getCount(), stride = (nor ? 3 : 0) + (uv ? 2 : 0);
    const P = new Float32Array(n * 3), A = new Float32Array(Math.max(1, n * stride)), t = [0, 0, 0];
    for (let i = 0; i < n; i++) { pos.getElement(i, t); P.set(t, i * 3); let o = i * stride; if (nor) A.set(nor.getElement(i, t), o), (o += 3); if (uv) A.set(uv.getElement(i, [0, 0]), o); }
    const weights = [...(nor ? [0.5, 0.5, 0.5] : []), ...(uv ? [0.25, 0.25] : [])];
    const target = Math.max(3, Math.floor((ratio * idx.getCount()) / 3) * 3);
    const [dst] = stride ? MeshoptSimplifier.simplifyWithAttributes(new Uint32Array(idx.getArray()), P, 3, A, stride, weights, null, target, error, ['Prune']) : MeshoptSimplifier.simplify(new Uint32Array(idx.getArray()), P, 3, target, error, ['Prune', 'Permissive']);
    if (dst.length < 3) { prim.dispose(); continue; }
    prim.setIndices(doc.createAccessor().setType('SCALAR').setArray(dst).setBuffer(idx.getBuffer()));
  }
}
// give every kept node a far copy "<name>@lod"
function addLods(doc, names, ratio, minTris = 60, noAttr = true, lodErr = 0.1) {
  const scene = doc.getRoot().listScenes()[0];
  for (const node of meshNodes(doc)) {
    const name = node.getName();
    if (name.endsWith('@lod') || (names && !names.includes(name))) continue;
    const lm = doc.createMesh(name + '@lod');
    for (const p of node.getMesh().listPrimitives()) lm.addPrimitive(p.clone()); // (Mesh.clone() would share the primitives)
    const total = lm.listPrimitives().reduce((n, p) => n + (p.getIndices()?.getCount() || 0) / 3, 0);
    for (const p of lm.listPrimitives()) { // detach from the shared accessors so simplifying leaves the near copy alone
      const idx = p.getIndices();
      if (idx) p.setIndices(doc.createAccessor().setType('SCALAR').setArray(new Uint32Array(idx.getArray())).setBuffer(idx.getBuffer()));
    }
    simplifyMesh(doc, lm, Math.max(minTris, total * ratio), lodErr, noAttr);
    scene.addChild(doc.createNode(name + '@lod').setMesh(lm));
  }
}
async function textures(doc, size, fn) {
  for (const t of doc.getRoot().listTextures()) {
    const img = t.getImage();
    if (!img) continue;
    let p = sharp(img).resize({ width: size, height: size, fit: 'inside' });
    if (fn) p = await fn(p, t);
    const { data } = await p.removeAlpha().jpeg({ quality: 84, mozjpeg: true }).toBuffer({ resolveWithObject: true });
    t.setImage(new Uint8Array(data)).setMimeType('image/jpeg');
    if (t.getURI()) t.setURI(t.getURI().replace(/\.\w+$/, '.jpg'));
  }
}
const countTris = (doc) => meshNodes(doc).reduce((n, node) => n + node.getMesh().listPrimitives().reduce((m, p) => m + (p.getIndices()?.getCount() || p.getAttribute('POSITION').getCount()) / 3, 0), 0);
async function save(doc, key, texSize, texFn) {
  for (const m of doc.getRoot().listMaterials()) { m.setDoubleSided(m.getName() === 'Base'); m.setMetallicFactor(0).setRoughnessFactor(Math.max(0.85, m.getRoughnessFactor())); m.setMetallicRoughnessTexture(null); m.setNormalTexture(null); }
  await doc.transform(dedup(), prune());
  await textures(doc, texSize, texFn);
  await doc.transform(prune(), meshopt({ encoder: MeshoptEncoder, level: 'medium' }));
  const out = path.join(outDir, key + '.glb');
  await io.write(out, doc);
  const nodes = meshNodes(doc).map((n) => `${n.getName()}(${Math.round(countTris({ getRoot: () => ({ listNodes: () => [n] }) }))})`);
  console.log(key, (fs.statSync(out).size / 1024).toFixed(0) + ' KB', nodes.join(' '));
}
function dropNodes(doc, keep) { for (const n of meshNodes(doc)) if (!keep(n.getName())) { n.setMesh(null); n.dispose(); } }
function dims(mesh) { const b = meshBounds(mesh); return b.max.map((v, k) => +(v - b.min[k]).toFixed(2)); }
const want = (k) => !only.size || only.has(k);

// axis-aligned box primitive: centre c, half-sizes h
function box(doc, c, h) {
  const P = [], N = [], I = [];
  for (let ax = 0; ax < 3; ax++) for (const sg of [1, -1]) {
    const u1 = (ax + 1) % 3, v1 = (ax + 2) % 3, base = P.length / 3;
    for (const [u, v] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
      const p = [0, 0, 0], nn = [0, 0, 0];
      p[ax] = c[ax] + sg * h[ax]; p[u1] = c[u1] + u * h[u1]; p[v1] = c[v1] + v * h[v1]; nn[ax] = sg;
      P.push(...p); N.push(...nn);
    }
    if (sg > 0) I.push(base, base + 1, base + 2, base, base + 2, base + 3); else I.push(base, base + 2, base + 1, base, base + 3, base + 2);
  }
  const buf = doc.getRoot().listBuffers()[0] || doc.createBuffer();
  const acc = (arr, type) => doc.createAccessor().setType(type).setArray(arr).setBuffer(buf);
  return doc.createPrimitive().setAttribute('POSITION', acc(new Float32Array(P), 'VEC3')).setAttribute('NORMAL', acc(new Float32Array(N), 'VEC3')).setIndices(acc(new Uint16Array(I), 'SCALAR'));
}

// ---------------------------------------------------------------- mud / concrete flat-roofed houses (12 variants, 1 draw call each, 2 shared textures)
if (want('mud_pack')) {
  const doc = await loadBaked(path.join(rawDir, 'house_mud_pack.glb'));
  const names = [];
  for (const n of meshNodes(doc)) {
    const m = n.getMesh(), kind = /Concrete/.test(n.getName()) ? 'c' : 'm', no = n.getName().match(/_(\d+)/)[1].replace(/^0+/, '');
    n.setName(kind + no);
    names.push(n.getName());
    console.log(n.getName(), dims(m));
    ground(m, 1.35); // the pack is about 5 m houses; Punjab houses run 7-10 m
  }
  addLods(doc, names, 0.3);
  await save(doc, 'mud_pack', 512);
}

// ---------------------------------------------------------------- photo-scanned brick house (the roofless one: an unfinished house, common beside the road)
if (want('brick_scan')) {
  const doc = await loadBaked(path.join(rawDir, 'house_brick_scan.glb'));
  const n = meshNodes(doc)[0];
  n.setName('scan');
  keepLargest(doc, n.getMesh());
  const b = meshBounds(n.getMesh());
  console.log('scan raw', dims(n.getMesh()));
  // drop the ground the photogrammetry picked up around the walls
  cropMesh(doc, n.getMesh(), (c) => c[1] > b.min[1] + 0.075 * (b.max[1] - b.min[1]));
  keepLargest(doc, n.getMesh());
  simplifyMesh(doc, n.getMesh(), 14000, 0.003);
  const d = dims(n.getMesh());
  ground(n.getMesh(), 9 / Math.max(d[0], d[2]));
  cropMesh(doc, n.getMesh(), (c, v) => v.every((q) => q[1] > 0.22)); // the grass / dirt skirt the scan picked up around the walls
  keepLargest(doc, n.getMesh());
  xformMesh(n.getMesh(), [1, 1, 1], 0, [0, -0.2, 0]);
  console.log('scan out', dims(n.getMesh()));
  { const pos = n.getMesh().listPrimitives()[0].getAttribute('POSITION'), idx = n.getMesh().listPrimitives()[0].getIndices(), h = new Array(18).fill(0), t = [0, 0, 0]; for (let i = 0; i < idx.getCount(); i++) { pos.getElement(idx.getScalar(i), t); h[Math.min(17, Math.max(0, Math.floor(t[1] / 0.2)))]++; } console.log('y histogram', h.join(' ')); }
  { // the scan has no roof: a flat concrete slab with a parapet lip makes it a finished flat-roofed house
    const bb = meshBounds(n.getMesh()), top = 2.28, w = (bb.max[0] - bb.min[0]) / 2 + 0.12, l = (bb.max[2] - bb.min[2]) / 2 + 0.12;
    const mat = doc.createMaterial('roof').setBaseColorFactor([0.62, 0.6, 0.56, 1]).setRoughnessFactor(0.95);
    const slab = box(doc, [0, top + 0.1, 0], [w, 0.1, l]), lip = [[0, top + 0.3, l - 0.08, w, 0.12, 0.08], [0, top + 0.3, -l + 0.08, w, 0.12, 0.08], [w - 0.08, top + 0.3, 0, 0.08, 0.12, l], [-w + 0.08, top + 0.3, 0, 0.08, 0.12, l]];
    const prims = [slab, ...lip.map((q) => box(doc, [q[0], q[1], q[2]], [q[3], q[4], q[5]]))];
    const rm = doc.createMesh('scan_roof');
    for (const p of prims) rm.addPrimitive(p.setMaterial(mat));
    // merge the roof into the same mesh node? keep it as a second node of the same variant
    doc.getRoot().listScenes()[0].addChild(doc.createNode('scan_roof').setMesh(rm));
  }
  addLods(doc, ['scan', 'scan_roof'], 0.12, 400);
  await save(doc, 'brick_scan', 1024);
}

// ---------------------------------------------------------------- old brick shed (pitched roof, awning): godown / workshop
if (want('brick_old')) {
  const doc = await loadBaked(path.join(rawDir, 'house_brick_old.glb'));
  const ns = meshNodes(doc);
  for (const n of ns) console.log('old', n.getName(), dims(n.getMesh()), n.getMesh().listPrimitives().map((p) => p.getMaterial().getName()));
  // all parts share one frame: ground the group on the union bounds
  const all = ns.map((n) => meshBounds(n.getMesh()));
  const mn = [0, 1, 2].map((k) => Math.min(...all.map((b) => b.min[k]))), mx = [0, 1, 2].map((k) => Math.max(...all.map((b) => b.max[k])));
  const s = 8.5 / (mx[0] - mn[0]); // gable width 8.5 m
  for (const n of ns) xformMesh(n.getMesh(), [s, s, s], 0, [-(mn[0] + mx[0]) / 2 * s, -mn[1] * s, -(mn[2] + mx[2]) / 2 * s]);
  ns.forEach((n, i) => n.setName('old' + i));
  addLods(doc, null, 0.25, 300);
  await save(doc, 'brick_old', 1024);
}

// ---------------------------------------------------------------- dhaba tin-roof shelter
if (want('dhaba')) {
  const doc = await loadBaked(path.join(rawDir, 'dhaba.glb'));
  const n = meshNodes(doc)[0];
  n.setName('dhaba');
  const d = dims(n.getMesh());
  console.log('dhaba raw', d);
  simplifyMesh(doc, n.getMesh(), 3500, 0.03);
  ground(n.getMesh(), 13 / d[0]);
  console.log('dhaba out', dims(n.getMesh()));
  addLods(doc, ['dhaba'], 0.2, 300);
  // the shed is a cold blue-grey: warm it to galvanised / rusty corrugated sheet
  await save(doc, 'dhaba', 1024, async (p) => {
    // paint out the English "DHABA" sign in the texture (orange-red board), then warm the cold blue-grey
    const { data, info } = await p.raw().toBuffer({ resolveWithObject: true });
    const W = info.width, H = info.height, C = info.channels;
    let x0 = W, x1 = 0, y0 = H, y1 = 0; const xsA = [], ysA = [];
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { const o = (y * W + x) * C; if (data[o] > 215 && data[o + 1] < 120 && data[o + 2] < 80) { xsA.push(x); ysA.push(y); } }
    xsA.sort((a, b) => a - b); ysA.sort((a, b) => a - b);
    console.log('hits', xsA.length);
    if (xsA.length > 30) { x0 = xsA[Math.floor(xsA.length * 0.02)]; x1 = xsA[Math.floor(xsA.length * 0.98)]; y0 = ysA[Math.floor(ysA.length * 0.02)]; y1 = ysA[Math.floor(ysA.length * 0.98)]; }
    console.log('dhaba sign box', x0, y0, x1, y1);
    if (x1 > x0) { const pad = 10; let r = 0, g = 0, b = 0, n = 0; for (let x = Math.max(0, x0 - pad - 8); x < Math.min(W, x1 + pad + 8); x += 3) for (const y of [y0 - pad - 4, y1 + pad + 4]) if (y >= 0 && y < H) { const o = (y * W + x) * C; r += data[o]; g += data[o + 1]; b += data[o + 2]; n++; }
      for (let y = Math.max(0, y0 - pad); y <= Math.min(H - 1, y1 + pad); y++) for (let x = Math.max(0, x0 - pad); x <= Math.min(W - 1, x1 + pad); x++) { const o = (y * W + x) * C; data[o] = r / n; data[o + 1] = g / n; data[o + 2] = b / n; } }
    return sharp(data, { raw: { width: W, height: H, channels: C } }).modulate({ saturation: 0.35, brightness: 1.05 }).tint('#c9b8a6');
  });
}

// ---------------------------------------------------------------- brick-kiln chimney (the scan is dark stone: re-coloured to fired brick) and factory stacks
if (want('kiln')) {
  const doc = await loadBaked(path.join(rawDir, 'kiln_chimney.glb'));
  const ns = meshNodes(doc);
  // merge the five parts into the first mesh's node by keeping them as separate nodes under one name prefix
  const b0 = ns.map((n) => meshBounds(n.getMesh()));
  const mn = [0, 1, 2].map((k) => Math.min(...b0.map((b) => b.min[k]))), mx = [0, 1, 2].map((k) => Math.max(...b0.map((b) => b.max[k])));
  console.log('kiln raw', mx.map((v, k) => +(v - mn[k]).toFixed(2)), mn);
  // chimney axis: mean x/z of the upper shaft; the square base block + bracing flaps are cut off (anything low or far from the axis)
  const H = mx[1] - mn[1], y0 = mn[1] + 0.15 * H;
  let sx = 0, sz = 0, cnt = 0;
  const tt = [0, 0, 0];
  for (const n of ns) for (const p of n.getMesh().listPrimitives()) { const pos = p.getAttribute('POSITION'); for (let i = 0; i < pos.getCount(); i += 7) { pos.getElement(i, tt); if (tt[1] > mn[1] + 0.5 * H) { sx += tt[0]; sz += tt[2]; cnt++; } } }
  const cx = sx / cnt, cz = sz / cnt;
  const k = 34 / (H - 0.24 * H); // the kept shaft starts at about 24 % of the scan
  ns.forEach((n, i) => {
    cropMesh(doc, n.getMesh(), (c, v) => v.every((q) => q[1] > y0 && Math.hypot(q[0] - cx, q[2] - cz) < 0.66));
    xformMesh(n.getMesh(), [1, 1, 1], 0, [-cx, -y0, -cz]);
    xformMesh(n.getMesh(), [k * 1.05, k, k * 1.05], 0, [0, 0, 0]);
    n.setName('kiln' + i);
    simplifyMesh(doc, n.getMesh(), 1400, 0.06, true);
  });
  const lowY = Math.min(...ns.map((n) => meshBounds(n.getMesh()).min[1]));
  for (const n of ns) xformMesh(n.getMesh(), [1, 1, 1], 0, [0, -1.2 - lowY, 0]); // ragged bottom edge sinks into the ground
  console.log('kiln out tris', countTris(doc));
  addLods(doc, null, 0.12, 120);
  await save(doc, 'kiln_chimney', 512, async (p) => {
    const { data, info } = await p.greyscale().raw().toBuffer({ resolveWithObject: true });
    const out = Buffer.alloc(info.width * info.height * 3);
    for (let i = 0; i < data.length; i++) { // fired brick: dark mortar -> deep red-brown, light -> orange-red
      const l = Math.min(0.62, Math.max(0, (data[i] / 255 - 0.08) * 1.4));
      out[i * 3] = 105 + 175 * l; out[i * 3 + 1] = 45 + 90 * l; out[i * 3 + 2] = 32 + 60 * l;
    }
    return sharp(out, { raw: { width: info.width, height: info.height, channels: 3 } });
  });
}
// split a mesh into its connected pieces (welded by position); returns [{ tris: [[ia, ib, ic]...], prim }] biggest first
function components(mesh) {
  const out = [];
  for (const p of mesh.listPrimitives()) {
    const pos = p.getAttribute('POSITION'), idx = p.getIndices(), n = pos.getCount(), t = [0, 0, 0], seen = new Map(), rep = new Int32Array(n);
    for (let i = 0; i < n; i++) { pos.getElement(i, t); const k = t.map((v) => Math.round(v * 100)).join(','); rep[i] = seen.get(k) ?? (seen.set(k, i), i); }
    const par = Int32Array.from({ length: n }, (_, i) => i);
    const find = (i) => { while (par[i] !== i) i = par[i] = par[par[i]]; return i; };
    const cnt = idx.getCount();
    for (let i = 0; i + 2 < cnt; i += 3) { const r = find(rep[idx.getScalar(i)]); par[find(rep[idx.getScalar(i + 1)])] = r; par[find(rep[idx.getScalar(i + 2)])] = r; }
    const groups = new Map();
    for (let i = 0; i + 2 < cnt; i += 3) { const r = find(rep[idx.getScalar(i)]); if (!groups.has(r)) groups.set(r, []); groups.get(r).push([idx.getScalar(i), idx.getScalar(i + 1), idx.getScalar(i + 2)]); }
    for (const tris of groups.values()) out.push({ tris, prim: p });
  }
  return out.sort((a, b) => b.tris.length - a.tris.length);
}
// a standalone mesh holding only the given triangles of a primitive (own vertex copies)
function extract(doc, comp, name) {
  const p = comp.prim, remap = new Map(), pos = p.getAttribute('POSITION'), nor = p.getAttribute('NORMAL'), uv = p.getAttribute('TEXCOORD_0');
  const P = [], N = [], U = [], I = [], t = [0, 0, 0], t2 = [0, 0];
  for (const tri of comp.tris) for (const v of tri) {
    if (!remap.has(v)) { remap.set(v, P.length / 3); P.push(...pos.getElement(v, t)); if (nor) N.push(...nor.getElement(v, t)); if (uv) U.push(...uv.getElement(v, t2)); }
    I.push(remap.get(v));
  }
  const buf = doc.getRoot().listBuffers()[0], acc = (arr, type) => doc.createAccessor().setType(type).setArray(arr).setBuffer(buf);
  const np = doc.createPrimitive().setMaterial(p.getMaterial()).setAttribute('POSITION', acc(new Float32Array(P), 'VEC3')).setIndices(acc(new Uint32Array(I), 'SCALAR'));
  if (nor) np.setAttribute('NORMAL', acc(new Float32Array(N), 'VEC3'));
  if (uv) np.setAttribute('TEXCOORD_0', acc(new Float32Array(U), 'VEC2'));
  return doc.createMesh(name).addPrimitive(np);
}

if (want('factory')) {
  const doc = await loadBaked(path.join(rawDir, 'factory_chimneys.glb'));
  const n0 = meshNodes(doc)[0];
  const comps = components(n0.getMesh()).slice(0, 4); // the four tallest-looking pieces by triangle count
  n0.setMesh(null);
  const scene = doc.getRoot().listScenes()[0], names = [];
  comps.forEach((c, i) => {
    const m = extract(doc, c, 'stack' + i), d = dims(m);
    console.log('stack', i, c.tris.length, d);
    ground(m, 1, 0);
    const h = d[1];
    xformMesh(m, [1, 1, 1], 0, [0, 0, 0]);
    scene.addChild(doc.createNode('stack' + i).setMesh(m));
    names.push('stack' + i);
  });
  // scale each stack to its own real height (30-45 m) and keep proportions
  const hs = [42, 36, 30, 26];
  meshNodes(doc).forEach((n, i) => { const d = dims(n.getMesh()); const k = hs[i] / d[1]; xformMesh(n.getMesh(), [k * 1.25, k, k * 1.25], 0, [0, -0.5, 0]); });
  addLods(doc, names, 0.15, 80);
  await save(doc, 'factory_stacks', 512, (p) => p.modulate({ brightness: 1.8, saturation: 0.6 }).linear(1, 18));
}

if (want('hand_pump')) {
  const doc = await loadBaked(path.join(rawDir, 'hand_pump.glb'));
  const ns = meshNodes(doc);
  for (const n of ns) console.log('pump', n.getName(), dims(n.getMesh()), n.getMesh().listPrimitives().map((p) => p.getMaterial().getName()));
  const all = ns.map((n) => meshBounds(n.getMesh()));
  const mn = [0, 1, 2].map((k) => Math.min(...all.map((b) => b.min[k]))), mx = [0, 1, 2].map((k) => Math.max(...all.map((b) => b.max[k])));
  const k = 1.5 / Math.max(mx[0] - mn[0], mx[1] - mn[1], mx[2] - mn[2]);
  ns.forEach((n, i) => { xformMesh(n.getMesh(), [k, k, k], 0, [-(mn[0] + mx[0]) / 2 * k, -mn[1] * k, -(mn[2] + mx[2]) / 2 * k]); n.setName('pump' + i); });
  addLods(doc, null, 0.5, 100);
  await save(doc, 'hand_pump', 512);
}

// the village mosque prepared for the service areas (29k triangles): a lighter near copy + a far copy for the roadside villages
if (want('mosque')) {
  const doc = await loadBaked(path.resolve(rawDir, '..', 'p3/buildings/work/public/models/places/mosque_village.glb'));
  await doc.transform(normals({ overwrite: true }), weld()); // the baked scale left the scan's normals empty
  const names = [];
  for (const n of meshNodes(doc)) { const m = n.getMesh(); n.setName(m.listPrimitives()[0].getMaterial().getName() === 'roof_slab' ? 'mosque_roof' : 'mosque'); simplifyMesh(doc, m, n.getName() === 'mosque' ? 10000 : 100, 0.2); names.push(n.getName()); }
  addLods(doc, names, 0.1, 200, true, 0.1);
  await save(doc, 'mosque', 1024);
}
