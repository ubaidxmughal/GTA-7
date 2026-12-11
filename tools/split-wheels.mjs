#!/usr/bin/env node
// [wheels] Cut the wheels out of the game-ready vehicle models so the game can roll and steer them.
// Run AFTER tools/optimize-models.mjs and tools/debadge-models.mjs (it works on the finished files in public/models/).
//
//   node tools/split-wheels.mjs [key …] [--dir public/models] [--from DIR] [--force] [--dry]
//
// The optimiser flattens and joins every model (one primitive per material), so the wheels are merged into the body.
// This pass finds them again by shape, in the game's own frame (the models.json rotateY, as models.js applies it):
//   • tyres: connected pieces that are round seen from the side (height ≈ length), narrow, standing on the ground, out
//     at the sides; neighbouring tyres at one corner (twin rear tyres) are one wheel;
//   • every other piece lying wholly inside a wheel's cylinder (rim, spokes, hub cap, nuts, brake disc) joins it;
//     callipers (material named calip…/callip…, or a lone part off the axle) are cut out too but only steer;
//   • tyres fused into a one-piece scan (the decorated truck's rear axle): where the model also stands on the ground,
//     a cylinder of the found tyres' size is cut out triangle by triangle;
//   • see-through back faces inside a wheel (SketchUp's tinted copy of the tyre) are dropped;
//   • every wheel gets a joint "wheel_<axle><side>" (FL, FR, M1L …) at its centre (source axes, no rotation), extras
//     { wheel: { r, steer, axle, fixed } }; an axle that doesn't steer is one joint "wheel_<axle>" (both its wheels turn
//     about the shared axle line); callipers that steer hang on "wheelfix_<…>", the rear ones stay in the body;
//   • all wheel parts become ONE skinned mesh, a node per material named "wheels_<source part>" (tuning.js / damage.js
//     read part names), every vertex 100 % on one joint: a car costs about the draw calls it did before.
// The far copy (<key>_lod.glb) is left alone: its wheels stay merged. Files are marked (asset.extras.wheels) and skipped
// on a second run unless --force; --from reads the unsplit files from another folder (e.g. a backup) instead.
// Runtime: models.js + wheels.js (pivotWheels / wheelRig / rollWheels).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Logger, NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { compactPrimitive, dequantize, flatten, joinPrimitives, meshopt, prune, transformMesh } from '@gltf-transform/functions';
import { MeshoptDecoder, MeshoptEncoder } from 'meshoptimizer';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const VERSION = 1;
const VEHICLES = ['mehran', 'alto', 'cultus', 'corolla', 'civic', 'city', 'police', 'fortuner', 'landcruiser', 'hilux', 'bolan', 'hiace', 'coach', 'truck', 'tanker'];
const CALIPER = /calip|callip/i;

const argv = process.argv.slice(2);
const opt = (name, def) => {
  const i = argv.indexOf(name);
  if (i < 0) return def;
  const v = argv[i + 1];
  argv.splice(i, 2);
  return v;
};
const dir = path.resolve(ROOT, opt('--dir', 'public/models'));
const from = path.resolve(ROOT, opt('--from', dir));
const force = argv.includes('--force'), dry = argv.includes('--dry');
const keys = argv.filter((a) => !a.startsWith('--'));
await MeshoptDecoder.ready;
await MeshoptEncoder.ready;
const io = new NodeIO().setLogger(new Logger(Logger.Verbosity.ERROR)).registerExtensions(ALL_EXTENSIONS).registerDependencies({ 'meshopt.decoder': MeshoptDecoder, 'meshopt.encoder': MeshoptEncoder });
const list = JSON.parse(fs.readFileSync(path.join(dir, 'models.json'), 'utf8'));

for (const key of keys.length ? keys : VEHICLES) {
  const cfg = list[key];
  const src = cfg && cfg.file && path.join(from, cfg.file);
  if (!src || !fs.existsSync(src)) {
    if (keys.length) console.log(`${key}: no model`);
    continue;
  }
  try {
    await split(key, cfg, src, path.join(dir, cfg.file));
  } catch (e) {
    console.error(`${key}: FAILED — ${e.stack || e.message}`);
  }
}

async function split(key, cfg, src, out) {
  const doc = await io.read(src);
  const asset = doc.getRoot().getAsset();
  if (asset.extras?.wheels >= VERSION && !force) return console.log(`${key}: already split`);
  if (doc.getRoot().listNodes().some((n) => /^wheel_/.test(n.getName()))) return console.log(`${key}: already has wheel nodes (use --from with the unsplit file)`);
  const bytes0 = fs.statSync(src).size;
  // plain float data in one frame: bake every node into its mesh (the optimiser's quantisation lives on the nodes)
  await doc.transform(dequantize(), flatten());
  const scene = doc.getRoot().listScenes()[0];
  for (const node of doc.getRoot().listNodes()) {
    let mesh = node.getMesh();
    if (!mesh) continue;
    if (mesh.listParents().filter((p) => p.propertyType === 'Node').length > 1) node.setMesh((mesh = mesh.clone()));
    transformMesh(mesh, node.getWorldMatrix());
    node.setTranslation([0, 0, 0]).setRotation([0, 0, 0, 1]).setScale([1, 1, 1]);
  }

  // ---- every triangle's connected piece, in the game frame (car faces -Z, up +Y, right +X)
  const prims = [];
  for (const node of doc.getRoot().listNodes()) {
    const mesh = node.getMesh();
    if (mesh) for (const p of mesh.listPrimitives()) if (p.getMode() === 4 && p.getAttribute('POSITION')) prims.push({ node, mesh, p });
  }
  let lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  for (const { p } of prims) {
    const pos = p.getAttribute('POSITION'), t = [0, 0, 0];
    for (let i = 0; i < pos.getCount(); i++) {
      pos.getElement(i, t);
      for (let k = 0; k < 3; k++) (lo[k] = Math.min(lo[k], t[k])), (hi[k] = Math.max(hi[k], t[k]));
    }
  }
  const diag = Math.hypot(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]);
  // the turn models.js gives the scene (rotateY, else 180°, +90° when the long side runs along X)
  let yaw = cfg.rotateY != null ? (cfg.rotateY * Math.PI) / 180 : Math.PI;
  const toGame = (v, o) => {
    const c = Math.cos(yaw), s = Math.sin(yaw);
    o[0] = v[0] * c + v[2] * s;
    o[1] = v[1];
    o[2] = -v[0] * s + v[2] * c;
    return o;
  };
  const gameBox = () => {
    const a = [Infinity, Infinity, Infinity], b = [-Infinity, -Infinity, -Infinity], t = [0, 0, 0], g = [0, 0, 0];
    for (const { p } of prims) {
      const pos = p.getAttribute('POSITION');
      for (let i = 0; i < pos.getCount(); i++) {
        toGame(pos.getElement(i, t), g);
        for (let k = 0; k < 3; k++) (a[k] = Math.min(a[k], g[k])), (b[k] = Math.max(b[k], g[k]));
      }
    }
    return { a, b };
  };
  let box = gameBox();
  if (cfg.rotateY == null && box.b[0] - box.a[0] > (box.b[2] - box.a[2]) * 1.15) {
    yaw += Math.PI / 2;
    box = gameBox();
  }
  const L = box.b[2] - box.a[2], W = box.b[0] - box.a[0], ground = box.a[1], cx = (box.a[0] + box.b[0]) / 2;

  const pieces = []; // { pr, tris: [triangle numbers], min, max (game), vs: Float32Array of game-frame vertices }
  for (const pr of prims) {
    const { p } = pr;
    const pos = p.getAttribute('POSITION'), idx = p.getIndices();
    const n = pos.getCount(), cnt = idx ? idx.getCount() : n;
    const G = new Float32Array(n * 3), t = [0, 0, 0], g = [0, 0, 0];
    const q = diag * 1e-5, seen = new Map(), rep = new Int32Array(n);
    for (let i = 0; i < n; i++) {
      pos.getElement(i, t);
      toGame(t, g);
      G.set(g, i * 3);
      const k = `${Math.round(t[0] / q)},${Math.round(t[1] / q)},${Math.round(t[2] / q)}`;
      rep[i] = seen.get(k) ?? (seen.set(k, i), i);
    }
    const par = Int32Array.from({ length: n }, (_, i) => i);
    const find = (i) => {
      while (par[i] !== i) i = par[i] = par[par[i]];
      return i;
    };
    const vi = (i) => (idx ? idx.getScalar(i) : i);
    for (let i = 0; i + 2 < cnt; i += 3) {
      const r = find(rep[vi(i)]);
      par[find(rep[vi(i + 1)])] = r;
      par[find(rep[vi(i + 2)])] = r;
    }
    const byRoot = new Map();
    for (let tri = 0; tri < cnt / 3; tri++) {
      const r = find(rep[vi(tri * 3)]);
      let o = byRoot.get(r);
      if (!o) byRoot.set(r, (o = { pr, tris: [], verts: new Set(), min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity] }));
      o.tris.push(tri);
      for (let j = 0; j < 3; j++) {
        const v = vi(tri * 3 + j);
        o.verts.add(v);
        for (let k = 0; k < 3; k++) (o.min[k] = Math.min(o.min[k], G[v * 3 + k])), (o.max[k] = Math.max(o.max[k], G[v * 3 + k]));
      }
    }
    for (const o of byRoot.values()) {
      o.G = G;
      pieces.push(o);
    }
    pr.vi = vi;
    pr.cnt = cnt;
  }

  // ---- tyres: round from the side, narrow, on the ground, out at the sides
  const tyres = [];
  for (const o of pieces) {
    const ex = o.max[0] - o.min[0], ey = o.max[1] - o.min[1], ez = o.max[2] - o.min[2], D = Math.max(ey, ez);
    const x = (o.min[0] + o.max[0]) / 2 - cx;
    if (o.tris.length < 8 || D < 0.045 * L || D > 0.3 * L) continue;
    if (Math.abs(ey - ez) > 0.12 * D || ex > 0.85 * D || ex < 0.04 * D) continue;
    if (o.min[1] - ground > 0.06 * D || Math.abs(x) < 0.12 * W) continue;
    tyres.push({ o, D, x, cy: (o.min[1] + o.max[1]) / 2, cz: (o.min[2] + o.max[2]) / 2 });
  }
  // one wheel per corner: tyres sharing an axle line on one side (a tyre may be several pieces; twin tyres)
  tyres.sort((a, b) => b.D - a.D);
  const wheels = [];
  for (const t of tyres) {
    const w = wheels.find((w) => Math.sign(w.x) === Math.sign(t.x) && Math.hypot(w.cy - t.cy, w.cz - t.cz) < 0.3 * w.D && Math.abs(w.x - t.x) < 1.2 * w.D);
    if (w) {
      w.parts.push(t);
      for (let k = 0; k < 3; k++) (w.min[k] = Math.min(w.min[k], t.o.min[k])), (w.max[k] = Math.max(w.max[k], t.o.max[k]));
    } else wheels.push({ D: t.D, x: t.x, cy: t.cy, cz: t.cz, parts: [t], min: [...t.o.min], max: [...t.o.max] });
  }
  for (const w of wheels) {
    w.cy = (w.min[1] + w.max[1]) / 2;
    w.cz = (w.min[2] + w.max[2]) / 2;
    w.R = Math.max(w.max[1] - w.min[1], w.max[2] - w.min[2]) / 2;
    w.side = w.x < 0 ? 'L' : 'R';
    w.xin = Math.min(Math.abs(w.min[0] - cx), Math.abs(w.max[0] - cx));
    w.xout = Math.max(Math.abs(w.min[0] - cx), Math.abs(w.max[0] - cx));
  }
  // sanity: wheels come in left/right pairs on the same axle, at most 5 axles
  const paired = wheels.filter((w) => wheels.some((o) => o !== w && o.side !== w.side && Math.abs(o.cz - w.cz) < 0.35 * w.R * 2 && Math.abs(o.R - w.R) < 0.2 * w.R));
  // tyres fused into the body (one-piece scans): more axles where the model stands on the ground, same tyre size as the
  // ones found; cut out by triangle (everything within the tyre's cylinder)
  if (paired.length >= 2) {
    const R0 = Math.min(...paired.map((w) => w.R));
    for (const sgn of [-1, 1]) {
      const pts = [];
      for (const o of pieces) for (const v of o.verts) if (o.G[v * 3 + 1] - ground < 0.03 * R0 && Math.sign(o.G[v * 3] - cx) === sgn) pts.push([Math.abs(o.G[v * 3] - cx), o.G[v * 3 + 2]]);
      pts.sort((a, b) => a[1] - b[1]);
      const groups = [];
      for (const p of pts) {
        const g = groups[groups.length - 1];
        if (g && p[1] - g.z1 < 0.5 * R0) (g.z1 = p[1]), (g.x0 = Math.min(g.x0, p[0])), (g.x1 = Math.max(g.x1, p[0]));
        else groups.push({ z0: p[1], z1: p[1], x0: p[0], x1: p[0] });
      }
      for (const g of groups) {
        const zc = (g.z0 + g.z1) / 2;
        if (g.z1 - g.z0 > 1.6 * R0 || g.x1 - g.x0 < 0.2 * R0 || paired.some((w) => Math.sign(w.x) === sgn && Math.abs(w.cz - zc) < 1.5 * R0)) continue;
        const w = { fused: true, D: 2 * R0, R: R0, x: sgn * (g.x0 + g.x1) / 2, cy: ground + R0, cz: zc, side: sgn < 0 ? 'L' : 'R', xin: g.x0 - 0.1 * R0, xout: g.x1 + 0.05 * R0, parts: [] };
        wheels.push(w);
        paired.push(w);
      }
    }
  }
  if (paired.length < 4 || paired.length > 12) {
    console.log(`${key}: ${paired.length} paired wheels found (${wheels.length} tyre groups, ${tyres.length} tyre pieces) — left as it is`);
    for (const w of wheels) console.log(`   · ${w.side} z=${w.cz.toFixed(3)} y=${w.cy.toFixed(3)} R=${w.R.toFixed(3)} parts=${w.parts.length}`);
    return;
  }
  // axles from front (-Z) to back
  paired.sort((a, b) => a.cz - b.cz);
  const axles = [];
  for (const w of paired) {
    const a = axles.find((a) => Math.abs(a.z - w.cz) < 0.7 * w.R);
    if (a) a.w.push(w);
    else axles.push({ z: w.cz, w: [w] });
  }
  axles.forEach((a, i) => {
    const tag = i === 0 ? 'F' : axles.length === 2 || i === axles.length - 1 ? 'R' : 'M' + i;
    for (const w of a.w) {
      w.name = tag + w.side;
      w.steer = i === 0;
      w.axle = i;
      w.cg = [w.x < 0 ? cx - (w.xin + w.xout) / 2 : cx + (w.xin + w.xout) / 2, w.cy, w.cz];
      w.unit = w;
    }
    // an axle that doesn't steer turns as one piece: both its wheels on one node (half the draw calls), when they
    // really share the axle line (some sources have each wheel a little off)
    const [p, q] = a.w;
    if (i > 0 && a.w.length === 2 && p.side !== q.side && Math.abs(p.cz - q.cz) < 0.01 * p.R && Math.abs(p.cy - q.cy) < 0.01 * p.R && Math.abs(p.R - q.R) < 0.02 * p.R) {
      const u = { name: tag, steer: false, axle: i, R: Math.max(p.R, q.R), cg: [cx, (p.cy + q.cy) / 2, (p.cz + q.cz) / 2] };
      p.unit = q.unit = u;
    }
  });

  // ---- every piece inside a wheel's cylinder belongs to it
  const owner = new Map(); // piece → { w, fixed }
  for (const o of pieces) {
    const x0 = o.min[0] - cx, x1 = o.max[0] - cx;
    if (Math.sign(x0) !== Math.sign(x1) && Math.abs(x0) > 1e-9 && Math.abs(x1) > 1e-9) {
      for (const w of paired) if (w.fused) cutTris(o, w); // crosses the middle: only fused tyres come out of it
      continue;
    }
    for (const w of paired) {
      if (Math.sign(x0 + x1) !== Math.sign(w.x)) continue;
      const ax0 = Math.min(Math.abs(x0), Math.abs(x1)), ax1 = Math.max(Math.abs(x0), Math.abs(x1));
      if (ax0 < w.xin - 0.4 * w.R || ax1 > w.xout + 0.06 * w.R) continue;
      // whole piece within the tyre's radius around the axle
      let inside = true;
      if (!w.parts.some((t) => t.o === o)) for (const v of o.verts) { // (the tyres that found the wheel are in)
        const dy = o.G[v * 3 + 1] - w.cy, dz = o.G[v * 3 + 2] - w.cz;
        if (dy * dy + dz * dz > w.R * w.R * 1.04) {
          inside = false;
          break;
        }
      }
      if (!inside) {
        if (w.fused) cutTris(o, w);
        continue;
      }
      (w.pieces ||= []).push(o);
      break;
    }
  }
  // fused tyres: the triangles of a bigger piece that lie within the cylinder
  function cutTris(o, w) {
    const { vi } = o.pr;
    const ok = (v) => {
      const dy = o.G[v * 3 + 1] - w.cy, dz = o.G[v * 3 + 2] - w.cz, ax = Math.abs(o.G[v * 3] - cx);
      return dy * dy + dz * dz <= w.R * w.R * 1.17 && ax >= w.xin && ax <= w.xout; // (scanned tyres are not quite round)
    };
    const part = { pr: o.pr, G: o.G, tris: [], verts: new Set(), min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity], cut: true };
    for (const tri of o.tris) {
      const a = vi(tri * 3), b = vi(tri * 3 + 1), c = vi(tri * 3 + 2);
      if (!ok(a) || !ok(b) || !ok(c)) continue;
      part.tris.push(tri);
      for (const v of [a, b, c]) {
        part.verts.add(v);
        for (let k = 0; k < 3; k++) (part.min[k] = Math.min(part.min[k], o.G[v * 3 + k])), (part.max[k] = Math.max(part.max[k], o.G[v * 3 + k]));
      }
    }
    if (part.tris.length) (w.pieces ||= []).push(part);
  }
  // callipers don't turn with the wheel: named so, or a lone part off the axle (spokes, nuts and bolts come in sets of
  // equal pieces around it); on an axle that doesn't steer they simply stay in the body
  for (const w of paired)
    for (const o of w.pieces || []) {
      const mat = o.pr.p.getMaterial()?.getName() || '';
      const off = (q) => Math.hypot((q.min[1] + q.max[1]) / 2 - w.cy, (q.min[2] + q.max[2]) / 2 - w.cz);
      const lone = !w.pieces.some((q) => q !== o && Math.abs(q.tris.length - o.tris.length) <= 0.15 * o.tris.length && Math.abs(off(q) - off(o)) < 0.1 * w.R);
      const fixed = !o.cut && ((CALIPER.test(mat) && off(o) > 0.2 * w.R) || (lone && o.tris.length >= 16 && off(o) > 0.25 * w.R));
      // see-through "glass" inside a wheel is a SketchUp back face (the tyre drawn again, tinted-window material, on top
      // of itself): it made the tyres look like smoked glass, so it goes
      const m = o.pr.p.getMaterial();
      if (m && m.getAlphaMode() === 'BLEND' && m.getAlpha() < 0.9) owner.set(o, { w: w.unit, drop: true });
      else if (w.parts.some((t) => t.o === o) && m && !m.getBaseColorTexture() && lum(m) > 0.2) owner.set(o, { w: w.unit, rubber: true }); // a pale untextured tyre (same back-face mix-up): black rubber
      else if (!(fixed && !w.steer)) owner.set(o, { w: w.unit, fixed });
    }

  function lum(m) {
    const [r, g, b] = m.getBaseColorFactor();
    return 0.3 * r + 0.59 * g + 0.11 * b;
  }

  // ---- report
  const triTotal = pieces.reduce((n, o) => n + o.tris.length, 0);
  const wheelTris = [...owner.keys()].reduce((n, o) => n + o.tris.length, 0);
  const mats = new Set([...owner].filter(([, v]) => !v.fixed && !v.drop).map(([o]) => o.pr.p.getMaterial()));
  const dropped = [...owner].filter(([, v]) => v.drop).reduce((n, [o]) => n + o.tris.length, 0);
  console.log(`${key}: ${paired.length} wheels on ${axles.length} axles, R ${paired.map((w) => w.R.toFixed(3)).join('/')} (×scale), ${(wheelTris / 1000).toFixed(1)}k of ${(triTotal / 1000).toFixed(1)}k triangles, ${mats.size} wheel materials${[...owner.values()].some((v) => v.fixed) ? ', callipers steer only' : ''}${dropped ? `, ${dropped} see-through back-face triangles dropped` : ''}`);
  if (process.env.DEBUG_WHEELS) for (const [o, v] of owner) if (v.w === paired[0].unit) {
    const w = paired[0];
    console.log(`     piece ${o.tris.length} tris ${o.pr.p.getMaterial()?.getName()} off ${(Math.hypot((o.min[1] + o.max[1]) / 2 - w.cy, (o.min[2] + o.max[2]) / 2 - w.cz) / w.R).toFixed(2)}R x ${((Math.min(Math.abs(o.min[0] - cx), Math.abs(o.max[0] - cx)) - w.xin) / w.R).toFixed(2)}…${((Math.max(Math.abs(o.min[0] - cx), Math.abs(o.max[0] - cx)) - w.xin) / w.R).toFixed(2)}R size ${[0, 1, 2].map((k) => ((o.max[k] - o.min[k]) / w.R).toFixed(2)).join('×')}${v.fixed ? ' FIXED' : ''}`);
  }
  for (const w of new Set(paired.map((w) => w.unit))) {
    const n = [...owner].filter(([, v]) => v.w === w);
    console.log(`   · ${w.name} at ${w.cg.map((v) => v.toFixed(3)).join(', ')} R=${w.R.toFixed(3)}  ${n.length} pieces, ${n.reduce((s, [o]) => s + o.tris.length, 0)} tris`);
  }
  if (dry) return;

  // ---- cut: per primitive, the body keeps the rest. The wheel parts become ONE skinned mesh, a primitive per material
  // (so all wheels together cost what one wheel would): a joint per wheel (or per axle that doesn't steer) at its
  // centre, source axes, extras { wheel: { r, steer, axle, fixed } }; callipers on their own joint "wheelfix_…"
  // (steer, don't turn). Every vertex hangs 100 % on one joint, in the rest pose of the source.
  const fromGame = (g) => {
    // back to the source frame (inverse of toGame)
    const c = Math.cos(yaw), s = Math.sin(yaw);
    return [g[0] * c - g[2] * s, g[1], g[0] * s + g[2] * c];
  };
  let rubberMat = null;
  const joints = new Map(); // `${name}|${fixed}` → { node, index, centre }
  const jointFor = (w, fixed) => {
    const k = w.name + '|' + fixed;
    if (!joints.has(k)) {
      const centre = fromGame(w.cg);
      const node = doc.createNode((fixed ? 'wheelfix_' : 'wheel_') + w.name).setTranslation(centre).setExtras({ wheel: { r: +w.R.toFixed(5), steer: w.steer, axle: w.axle, fixed } });
      scene.addChild(node);
      joints.set(k, { node, index: joints.size, centre });
    }
    return joints.get(k);
  };
  const parts = []; // { prim, joint }
  for (const pr of prims) {
    const mine = [...owner.keys()].filter((o) => o.pr === pr).sort((a, b) => !!a.cut - !!b.cut); // whole pieces first
    if (!mine.length) continue;
    const { p, mesh, vi } = pr;
    const take = new Set();
    const groups = new Map(); // `${name}|${fixed}|${rubber}` → { w, fixed, rubber, idx: [] }
    for (const o of mine) {
      const { w, fixed, drop, rubber } = owner.get(o);
      if (drop) {
        for (const tri of o.tris) take.add(tri);
        continue;
      }
      const k = w.name + '|' + fixed + '|' + !!rubber;
      if (!groups.has(k)) groups.set(k, { w, fixed, rubber, idx: [] });
      const g = groups.get(k);
      for (const tri of o.tris) {
        if (take.has(tri)) continue;
        take.add(tri);
        g.idx.push(vi(tri * 3), vi(tri * 3 + 1), vi(tri * 3 + 2));
      }
    }
    for (const { w, fixed, rubber, idx } of groups.values()) {
      if (!idx.length) continue;
      const np = p.clone();
      if (rubber) np.setMaterial((rubberMat ||= doc.createMaterial('tyre_rubber').setBaseColorFactor([0.035, 0.035, 0.037, 1]).setRoughnessFactor(0.88).setMetallicFactor(0)));
      np.setIndices(doc.createAccessor().setType('SCALAR').setArray(new Uint32Array(idx)).setBuffer(p.getAttribute('POSITION').getBuffer()));
      compactPrimitive(np);
      parts.push({ prim: np, joint: jointFor(w, fixed), src: pr.node.getName() || mesh.getName() || '' });
    }
    const keep = [];
    for (let tri = 0; tri < pr.cnt / 3; tri++) if (!take.has(tri)) keep.push(vi(tri * 3), vi(tri * 3 + 1), vi(tri * 3 + 2));
    if (!keep.length) {
      mesh.removePrimitive(p);
      continue;
    }
    p.setIndices(doc.createAccessor().setType('SCALAR').setArray(new Uint32Array(keep)).setBuffer(p.getAttribute('POSITION').getBuffer()));
    compactPrimitive(p);
  }
  // skin weights, then one primitive per material (and attribute layout)
  const buf = doc.getRoot().listBuffers()[0];
  for (const { prim, joint } of parts) {
    const n = prim.getAttribute('POSITION').getCount();
    const J = new Uint8Array(n * 4), Wt = new Float32Array(n * 4);
    for (let i = 0; i < n; i++) (J[i * 4] = joint.index), (Wt[i * 4] = 1);
    prim.setAttribute('JOINTS_0', doc.createAccessor().setType('VEC4').setArray(J).setBuffer(buf));
    prim.setAttribute('WEIGHTS_0', doc.createAccessor().setType('VEC4').setArray(Wt).setBuffer(buf));
  }
  const byKey = new Map();
  for (const { prim, src } of parts) {
    const k = prim.getMaterial()?.getName() + '|' + prim.listSemantics().sort().join(',') + '|' + (prim.getMaterial() ? doc.getRoot().listMaterials().indexOf(prim.getMaterial()) : -1);
    if (!byKey.has(k)) byKey.set(k, { src, list: [] });
    byKey.get(k).list.push(prim);
  }
  const jl = [...joints.values()].sort((a, b) => a.index - b.index);
  const ibm = new Float32Array(jl.length * 16);
  jl.forEach((j, i) => ibm.set([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, -j.centre[0], -j.centre[1], -j.centre[2], 1], i * 16));
  const skin = doc.createSkin('wheels').setInverseBindMatrices(doc.createAccessor().setType('MAT4').setArray(ibm).setBuffer(buf));
  for (const j of jl) skin.addJoint(j.node);
  // a node per material (all sharing the skin), named "wheels_<source part>": the game reads part names (tuning.js
  // finds rims and tyres by them, damage.js keeps dents off the wheels)
  for (const { src, list } of byKey.values()) {
    const name = 'wheels_' + src;
    const mesh = doc.createMesh(name).addPrimitive(list.length > 1 ? joinPrimitives(list) : list[0]);
    scene.addChild(doc.createNode(name).setMesh(mesh).setSkin(skin));
  }
  for (const node of doc.getRoot().listNodes()) if (node.getMesh() && !node.getMesh().listPrimitives().length) node.setMesh(null);
  await doc.transform(prune(), meshopt({ encoder: MeshoptEncoder, level: 'medium' }));
  asset.extras = { ...(asset.extras || {}), wheels: VERSION };
  await io.write(out, doc);
  console.log(`   ${(bytes0 / 1048576).toFixed(2)} MB → ${(fs.statSync(out).size / 1048576).toFixed(2)} MB → ${path.relative(ROOT, out)}`);
}
