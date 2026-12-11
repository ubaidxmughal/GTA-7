// [buildings] Where the roadside buildings stand. layoutChunk(i, ctx) is a pure function of the chunk index (+ terrain heights), so
// every client builds the same villages, towns, brick kilns, factories and dhabas. It returns
//   { pb: PB (procedural geometry), inst: [GLB instances], emit: [smoke emitters], blocks: [footprints], trees: [tree requests] }.
// Big sites (village, bazaar town, kiln, factory, dhaba) live on a 4-chunk block grid: at most one per side per block, so they never
// overlap; single compounds fill in between. Frame convention: local +z = the front of a building, world (sin ry, cos ry).
import * as THREE from 'three';
import { PB, TILE, col, VARIANTS } from './buildkit.js';
import { KM, PLACES, RIVERS, regionAt, kmToZ } from './config.js';
import { hash3, mulberry32 } from './rng.js';

const F = (cx, cz, ry) => { const s = Math.sin(ry), c = Math.cos(ry); return { ry, p: (lx, lz) => [cx + lx * c + lz * s, cz - lx * s + lz * c] }; };
const lin = (hex) => { const c = col(hex); return c.slice(); };
// plaster tile is ~warm off-white: a tint that turns it into the paint colour `hex`
const paint = (hex) => { const c = col(hex); return [Math.min(1.35, c[0] / 0.69), Math.min(1.35, c[1] / 0.65), Math.min(1.35, c[2] / 0.56)]; };
const PASTEL = [0xf2e6c8, 0xf4f1ea, 0xc9ddb5, 0xb7cfe0, 0xe8c2be, 0xebd27c, 0xcbbfa8, 0xf4f1ea, 0xe9dcc0, 0xa9c9a0];
const BRICK_T = [[1, 1, 1], [0.88, 0.84, 0.8], [1.12, 0.96, 0.9], [0.78, 0.74, 0.7], [1.0, 0.9, 0.82]];
const GATE = [0x1d6b3d, 0x1f4f8f, 0x7a1f26, 0x2c5a74, 0x6b6b70, 0x1d6b3d];
const WHITE = [1, 1, 1];
const CAP = paint(0xb8b2a4);

// ---------------------------------------------------------------- big-site table
const BLOCK = 4;
const icTowns = PLACES.filter((p) => p.type === 'ic').map((p) => ({ chunk: Math.floor(p.km + 1.4), name: p.name }));
const bigCache = new Map();
const rects = (arr) => arr;
function hasRiver(i) { return RIVERS.some((rv) => rv.from < i + 1.4 && rv.to > i - 0.4); }
function bigSitesOf(blk, ctx) {
  const key = blk + (ctx.terrainOn ? 'T' : 'F') + (ctx.roadOn ? 'R' : 'r');
  let out = bigCache.get(key);
  if (out) return out;
  out = [];
  const c0 = blk * BLOCK;
  if (c0 + 3 >= -2) for (const s of [-1, 1]) {
    const h = hash3(blk, s * 7 + 3, 91), h2 = hash3(blk, s * 5 + 1, 17), h3 = hash3(blk, s * 3 + 5, 29);
    const region = c0 + 2 < 0 ? 'suburb' : regionAt(c0 + 2.5);
    let type = null;
    if (region === 'suburb') type = h < 0.3 ? 'village' : h < 0.46 ? 'factory' : h < 0.56 ? 'bazaar' : h < 0.64 ? 'kiln' : null;
    else if (region === 'plains') type = h < 0.2 ? 'village' : h < 0.32 ? 'kiln' : h < 0.345 ? 'factory' : h < 0.41 ? 'dhaba' : h < 0.46 ? 'bazaar' : null;
    else if (region === 'salt') type = h < 0.09 ? 'village' : h < 0.12 ? 'dhaba' : null;
    else if (region === 'potohar') type = h < 0.13 ? 'village' : h < 0.17 ? 'dhaba' : h < 0.2 ? 'kiln' : null;
    else type = h < 0.18 ? 'village' : null;
    let anchor = c0 + (h2 < 0.5 ? 0 : 1), len = 0;
    const ic = icTowns.find((t) => Math.floor(t.chunk / BLOCK) === blk && hash3(t.chunk, 4, 4) < 0.5 === (s > 0));
    if (ic) { type = 'town'; anchor = c0 + (h2 < 0.5 ? 0 : 1); }
    if (!type) continue;
    if (hasRiver(anchor) || hasRiver(anchor + 1)) continue;
    const z0 = -anchor * KM;
    let site;
    if (type === 'village') site = { rx: 52, rz: 52, x: s * (70 + h3 * 90), z: z0 - 50 };
    else if (type === 'kiln') site = { rx: 56, rz: 44, x: s * (88 + h3 * 90), z: z0 - 50 };
    else if (type === 'factory') site = { rx: 40, rz: 36, x: s * (74 + h3 * 70), z: z0 - 50 };
    else if (type === 'dhaba') site = { rx: 17, rz: 14, x: s * (58 + h3 * 8), z: z0 - 28 - h * 40 };
    else { len = type === 'town' ? 150 + h3 * 60 : 70 + h3 * 40; site = { rx: 38, rz: len / 2 + 4, x: s * (74 + h3 * 14), z: z0 - 8 - len / 2 }; }
    Object.assign(site, { type, s, chunk: anchor, len, seed: blk * 31 + (s > 0 ? 7 : 3), big: type === 'town' && ic && /Sheikhupura|Bhera|Pindi|Kallar|Chakri/.test(ic.name) });
    // terrain / clear zones: the whole footprint must be usable
    if (!fits(ctx, site.x, site.z, type === 'dhaba' ? 8 : site.rx * 0.8, Math.min(site.rz, 60) * 0.8, type === 'dhaba' ? 1.2 : 3)) continue;
    out.push(site);
  }
  bigCache.set(key, out);
  if (bigCache.size > 200) bigCache.delete(bigCache.keys().next().value);
  return out;
}
const poleLane = (x) => Math.abs(x + 46) < 5 || Math.abs(x - 48) < 5;
function fits(ctx, x, z, rx, rz, maxD = 1.3) {
  if (Math.abs(x) - rx < 36) return false;
  let lo = 1e9, hi = -1e9;
  for (const [dx, dz] of [[0, 0], [rx, rz], [-rx, rz], [rx, -rz], [-rx, -rz], [rx, 0], [-rx, 0], [0, rz], [0, -rz]]) {
    const px = x + dx, pz = z + dz;
    if (!ctx.clear(px, pz) || poleLane(px) || ctx.wet(pz)) return false;
    const h = ctx.lift(px, pz);
    if (h < lo) lo = h;
    if (h > hi) hi = h;
  }
  return hi - lo <= maxD;
}
const overlaps = (a, b, m = 0) => Math.abs(a.x - b.x) < a.rx + b.rx + m && Math.abs(a.z - b.z) < a.rz + b.rz + m;

// ---------------------------------------------------------------- small props
function charpai(g, x, gy, z, ry, R) {
  const wood = lin(0x5a3a22);
  g.pb.box(x, gy + 0.36, z, 1.95, 0.07, 1.0, ry, TILE.plaster, wood.map((v) => v * 1.6), 1, { topTile: TILE.rope, topCl: WHITE });
  const f = F(x, z, ry);
  for (const [lx, lz] of [[-0.88, -0.42], [0.88, -0.42], [-0.88, 0.42], [0.88, 0.42]]) { const [px, pz] = f.p(lx, lz); g.pb.box(px, gy, pz, 0.08, 0.37, 0.08, ry, TILE.plaster, wood, 1); }
}
function waterTank(g, x, y, z, R) {
  const k = [0.05, 0.05, 0.055];
  g.pb.box(x, y, z, 1.3, 0.35, 1.3, 0, TILE.plaster, paint(0x9a9488), 1.2); // stand
  g.pb.cyl(x, y + 0.35, z, 0.58, 0.58, 1.05, 10, TILE.plaster, k, 1.2, true);
  g.pb.cyl(x, y + 1.4, z, 0.58, 0.18, 0.28, 10, TILE.plaster, k, 1.2, true);
}
function haystack(g, x, gy, z, R) {
  const s = 0.8 + R() * 0.6, c = lin(R() < 0.5 ? 0xc9b25f : 0xb59a4c);
  g.pb.ell(x, gy + 0.1, z, 1.7 * s, 1.9 * s, 1.7 * s, R() * 6, c, 9, 5);
}
function dungStack(g, x, gy, z, R) { g.pb.cyl(x, gy, z, 1.2, 1.0, 1.5, 9, TILE.plaster, lin(0x7a6446), 1.2, true); }
function animal(g, x, gy, z, yaw, R, buffalo = true) {
  const c = lin(buffalo ? 0x2a2a2c : (R() < 0.5 ? 0xc7b39a : 0x8a5a3a)), f = F(x, z, yaw);
  const b = f.p(0, 0), h = f.p(0, 0.95), lg = [[-0.28, -0.55], [0.28, -0.55], [-0.28, 0.55], [0.28, 0.55]];
  g.pb.ell(b[0], gy + 0.95, b[1], 0.45, 0.42, 0.9, yaw, c, 8, 5);
  g.pb.ell(h[0], gy + 1.12, h[1], 0.2, 0.22, 0.3, yaw, c, 7, 4);
  for (const [lx, lz] of lg) { const p = f.p(lx, lz); g.pb.box(p[0], gy, p[1], 0.14, 0.7, 0.14, yaw, TILE.plaster, c, 1, { noTop: true }); }
}
function tree(g, x, z, kind = 'neem', s = 1) { g.trees.push({ k: kind, x, z, s }); }
function house(g, gy, x, z, ry, vk, s, tint) {
  const v = VARIANTS[vk];
  g.inst.push({ v: vk, x, y: gy - 0.1, z, ry, sx: s, sy: s, sz: s, tint });
  return v.dim.map((d) => d * s);
}
const tintC = (hex, boost = 1) => { const c = new THREE.Color(hex); c.multiplyScalar(boost); return c; };
const CEMENT = [0xf0e8d2, 0xf4f1ea, 0xd7e6c2, 0xc3d8e8, 0xecc9c2, 0xf0d98a, 0xd8cdb8, 0xf4f1ea, 0xb9d4b0];
function pickHouse(R, region) {
  const k = R();
  if (region === 'suburb' || region === 'isb') return k < 0.8 ? ['c1', 'c3', 'c4', 'c6', 'c2', 'c5'][Math.floor(R() * 6)] : 'scan';
  if (region === 'plains') return k < 0.6 ? ['m1', 'm3', 'm4', 'm5', 'm6', 'm2'][Math.floor(R() * 6)] : k < 0.93 ? ['c1', 'c3', 'c4', 'c5', 'c6'][Math.floor(R() * 5)] : 'scan';
  return k < 0.75 ? ['m1', 'm3', 'm4', 'm5', 'm6', 'm2'][Math.floor(R() * 6)] : k < 0.9 ? ['c4', 'c5', 'c6'][Math.floor(R() * 3)] : 'scan';
}
function houseTint(vk, R) { // -> [instance tint, plaster tint for matching rooftop extras]
  if (vk[0] === 'm') { const b = 0.92 + R() * 0.3; return [new THREE.Color(b * 1.05, b * 0.98, b * 0.9), paint(0xb89a74)]; }
  if (vk === 'scan' || vk === 'old') return [new THREE.Color(1.05, 1.05, 1.05), paint(0xc9c3b4)];
  const hex = CEMENT[Math.floor(R() * CEMENT.length)];
  return [tintC(hex, 2.7), paint(hex)];
}

// brick boundary wall (char-diwari) around a local rectangle with a gate in the front (+z) wall; returns the gate x
function compoundWalls(g, f, gy, W, D, R, o = {}) {
  const bt = BRICK_T[Math.floor(R() * BRICK_T.length)], painted = R() < 0.25, wt = painted ? paint(PASTEL[Math.floor(R() * PASTEL.length)]) : bt, tile = painted ? TILE.plaster : TILE.brick;
  const h = o.h || 1.9 + R() * 0.4, th = 0.3, gw = o.gw || 3.4, gx = (R() - 0.5) * W * 0.4;
  const seg = (a, b, c, d) => { const A = f.p(a, b), B = f.p(c, d), y = gy + ctxLift(g, (A[0] + B[0]) / 2, (A[1] + B[1]) / 2) - 0.1; g.pb.wall(A[0], A[1], B[0], B[1], y, h, th, tile, wt, TILE.plaster, CAP, 1.2); };
  seg(-W / 2, -D / 2, W / 2, -D / 2); // back
  seg(-W / 2, -D / 2, -W / 2, D / 2); seg(W / 2, -D / 2, W / 2, D / 2); // sides
  seg(-W / 2, D / 2, gx - gw / 2, D / 2); seg(gx + gw / 2, D / 2, W / 2, D / 2); // front, split by the gate
  for (const s of [-1, 1]) { const p = f.p(gx + s * (gw / 2 + 0.2), D / 2); g.pb.box(p[0], gy - 0.1, p[1], 0.6, h + 0.7, 0.6, f.ry, TILE.plaster, paint(0xd8d2c4), 1.2); g.pb.box(p[0], gy + h + 0.55, p[1], 0.72, 0.12, 0.72, f.ry, TILE.plaster, CAP, 1.2); }
  const gc = lin(GATE[Math.floor(R() * GATE.length)]), open = R() < 0.5;
  for (const s of [-1, 1]) { const p = f.p(gx + s * gw / 4 + (open ? s * 0.5 : 0), D / 2 + (open ? 0.9 : 0)); g.pb.box(p[0], gy + 0.08, p[1], gw / 2 - 0.1, 1.9, 0.07, f.ry + (open ? s * 1.25 : 0), TILE.plaster, gc.map((v) => v * 1.7), 1.2); }
  return gx;
}
const ctxLift = (g, x, z) => g.ctx.lift(x, z) - g.gy0;

// ---------------------------------------------------------------- compound: walled yard, house, roof tank, charpais, hand pump, animals, haystack
function compound(g, cx, cz, ry, W, D, R, region, opts = {}) {
  const gy = g.ctx.lift(cx, cz);
  g.gy0 = gy;
  const f = F(cx, cz, ry);
  const walled = opts.walled !== false;
  g.pb.plane(cx, gy + 0.025, cz, (walled ? W : W * 0.8) + 1, (walled ? D : D * 0.8) + 1, ry, TILE.plaster, [0.3, 0.22, 0.15], 5); // swept earth yard
  let gx = 0;
  if (walled) gx = compoundWalls(g, f, gy, W, D, R, opts);
  const vk = opts.house || pickHouse(R, region), s0 = 0.6 + R() * 0.22, dim = VARIANTS[vk].dim.map((d) => d * s0);
  let s = s0;
  if (dim[0] > W - 3) s = s0 * (W - 3) / dim[0];
  if (dim[2] > D * 0.62) s = Math.min(s, s0 * (D * 0.62) / dim[2]);
  const [hw, hh, hd] = VARIANTS[vk].dim.map((d) => d * s);
  const hz = -D / 2 + hd / 2 + 1.2, hx = (R() - 0.5) * (W - hw - 2) * 0.6, hp = f.p(hx, hz);
  const [ht, hp2] = houseTint(vk, R);
  house(g, gy, hp[0], hp[1], ry, vk, s, ht);
  if (hh > 6 && R() < 0.75) { const q = f.p(hx + (R() < 0.5 ? -1 : 1) * hw * 0.28, hz - hd * 0.22); g.pb.box(q[0], gy + hh - 0.1, q[1], 2.2, 2.3, 2.3, ry, TILE.plaster, hp2, 1.2, { topCl: paint(0x8f8a80) }); } // stair-head room (mumty) on the roof
  // rooftop: black water tank(s) (flat-roofed houses), the odd satellite-dish-free skyline
  if (vk !== 'scan' || true) { const nT = R() < 0.55 ? 1 + (R() < 0.3 ? 1 : 0) : 0; for (let k = 0; k < nT; k++) { const q = f.p(hx + (R() - 0.5) * hw * 0.5, hz + (R() - 0.5) * hd * 0.5); waterTank(g, q[0], gy + hh - 0.1, q[1], R); } }
  // yard
  const yardZ0 = hz + hd / 2 + 1, yardZ1 = D / 2 - 1.2;
  const rp = (zmin, zmax) => f.p((R() - 0.5) * (W - 3), zmin + R() * Math.max(0.1, zmax - zmin));
  const nC = R() < 0.6 ? 1 + (R() < 0.4 ? 1 : 0) : 0;
  for (let k = 0; k < nC; k++) { const q = rp(yardZ0, yardZ1 - 1); charpai(g, q[0], gy, q[1], ry + (R() < 0.5 ? 0 : Math.PI / 2) + (R() - 0.5) * 0.2, R); }
  if (R() < 0.5 && yardZ1 - yardZ0 > 2) { const q = f.p(gx + 3.4, D / 2 - 1.6); g.inst.push({ v: 'pump', x: q[0], y: gy, z: q[1], ry: R() * 6, sx: 1, sy: 1, sz: 1, tint: new THREE.Color(0.05, 0.16, 0.34) }); }
  if (R() < 0.7) { const q = rp(yardZ0, yardZ1); animal(g, q[0], gy, q[1], ry + R() * 6, R, R() < 0.7); if (R() < 0.5) { const q2 = rp(yardZ0, yardZ1); animal(g, q2[0], gy, q2[1], ry + R() * 6, R, R() < 0.6); } }
  if (R() < 0.45) { const q = f.p(W / 2 - 1.8, -D / 2 + 1.8); haystack(g, q[0], gy, q[1], R); }
  if (R() < 0.5) { const q = f.p(-W / 2 + 1.5, -D / 2 + 1.4 + R() * 2); dungStack(g, q[0], gy, q[1], R); if (R() < 0.6) { const q2 = f.p(-W / 2 + 1.5, -D / 2 + 3.4); dungStack(g, q2[0], gy, q2[1], R); } }
  if (R() < 0.55) { const q = f.p((R() < 0.5 ? -1 : 1) * (W / 2 - 2.2), D / 2 - 2.5 - R() * 3); tree(g, q[0], q[1], R() < 0.6 ? 'neem' : 'shisham', 0.8 + R() * 0.3); }
  // an open tin-roofed shed for the animals along one side wall
  if (R() < 0.35 && W > 15) { const q = f.p(W / 2 - 2.2, -D / 2 + 4.6); g.pb.shedRoof(q[0], gy + 2.2, q[1], 3.6, 4.0, 0.5, ry + Math.PI / 2, TILE.sheet, [0.8, 0.78, 0.74], 1.2); for (const [a, b] of [[-1.7, -1.8], [1.7, -1.8], [-1.7, 1.8], [1.7, 1.8]]) { const p = f.p(W / 2 - 2.2 + a, -D / 2 + 4.6 + b); g.pb.box(p[0], gy, p[1], 0.12, 2.3, 0.12, ry, TILE.plaster, lin(0x5a3a22), 1); } animal(g, q[0], gy, q[1], ry + 1.57, R, true); }
  const turned = Math.abs(Math.sin(ry)) > 0.5; // front toward +/-x: the width runs along z
  return { x: cx, z: cz, rx: turned ? D / 2 + 2.5 : W / 2 + 2.5, rz: turned ? W / 2 + 2.5 : D / 2 + 2.5 };
}

// ---------------------------------------------------------------- village: a lane with two rows of plots, mosque, a shop, trees
function village(g, site, R, region) {
  const gyC = g.ctx.lift(site.x, site.z), cx = site.x, cz = site.z, s = site.s;
  g.gy0 = gyC;
  // dirt lane along the road direction
  g.pb.plane(cx, gyC + 0.02, cz, 7, 100, 0, TILE.plaster, paint(0x9c8a6c).map((v) => v * 0.85), 4);
  const cols = [-1, 1], placed = [];
  let mosqueDone = false;
  for (const side of cols) {
    let z = cz - site.rz + 8 + R() * 6;
    while (z < cz + site.rz - 8) {
      const W = 11 + R() * 7, D = 12 + R() * 4, pz = z + W / 2, px = cx + side * (3.5 + D / 2 + 0.5 + R() * 1.2);
      z += W + 0.6 + R() * 1.8;
      if (!g.ctx.clear(px, pz) || g.ctx.wet(pz) || poleLane(px)) continue;
      const face = side < 0 ? Math.PI / 2 : -Math.PI / 2, k = R();
      if (!mosqueDone && side === -s && z > cz - 10 && R() < 0.7) { mosqueDone = true; mosque(g, px, pz, face, R); g.blocks.push({ x: px, z: pz, rx: 9, rz: 9 }); continue; }
      if (k < 0.1) { // shop on the lane: a one-storey bazaar front
        shopRow(g, [px, pz], face, 1, R, 'one'); continue;
      }
      if (k < 0.12) { // empty plot: trees, haystack, animals
        tree(g, px, pz, 'neem', 0.9 + R() * 0.3); tree(g, px + (R() - 0.5) * 6, pz + (R() - 0.5) * 9, 'shisham', 0.8 + R() * 0.3);
        haystack(g, px + 3, gyC, pz + 3, R); animal(g, px - 2, gyC, pz - 3, R() * 6, R, true); continue;
      }
      const o = compound(g, px, pz, face, W, D, R, region, { walled: k < 0.8 });
      placed.push(o);
    }
  }
  // a chowk: big tree + hand pump + charpais where the lane meets the village edge
  tree(g, cx + 1, cz - site.rz + 4, 'neem', 1.3);
  const q = [cx - 2.5, cz + site.rz * 0.25];
  g.inst.push({ v: 'pump', x: q[0], y: gyC, z: q[1], ry: 0, sx: 1.1, sy: 1.1, sz: 1.1, tint: new THREE.Color(0.05, 0.16, 0.34) });
  for (let k = 0; k < 4; k++) tree(g, cx + (R() - 0.5) * 100, cz + (R() < 0.5 ? -1 : 1) * (site.rz - 4 + R() * 10), R() < 0.5 ? 'shisham' : 'kikar', 0.8 + R() * 0.5);
  return placed;
}
function mosque(g, x, z, ry, R) {
  const gy = g.ctx.lift(x, z), s = 0.9 + R() * 0.15;
  g.inst.push({ v: 'mosque', x, y: gy, z, ry: ry + Math.PI, sx: s, sy: s, sz: s, tint: new THREE.Color(1, 1, 1) });
  const f = F(x, z, ry), c = f.p(0, 7.2);
  g.pb.wall(...f.p(-7, 6.4), ...f.p(7, 6.4), gy - 0.1, 1.4, 0.25, TILE.brick, WHITE, TILE.plaster, CAP, 1.2); // low wall around the forecourt
}

// shops: n contiguous shop fronts facing `ry` from centre c, width 5.6 each (tall = 1 storey or 2)
function shopRow(g, c, ry, n, R, kind) {
  const gy = g.ctx.lift(c[0], c[1]), f = F(c[0], c[1], ry), w = 5.6;
  for (let k = 0; k < n; k++) {
    const lx = (k - (n - 1) / 2) * w, two = kind === 'two' || (kind === 'mix' && R() < 0.6), h = two ? 8.4 : 3.8, d = 9 + R() * 3, fi = Math.floor(R() * 8);
    const p = f.p(lx, -d / 2 + 0.0), wallT = paint(PASTEL[Math.floor(R() * PASTEL.length)]);
    g.pb.box(p[0], gy - 0.1, p[1], w, h + 0.1, d, ry, TILE.plaster, wallT, 1.2, { frontTile: TILE.fac[fi], frontCl: [0.96 + R() * 0.08, 0.96 + R() * 0.08, 0.96 + R() * 0.08], frontFull: true, frontV: two ? 1 : 0.47, topTile: TILE.plaster, topCl: paint(0x8f8a80) });
    if (two && R() < 0.6) { const q = f.p(lx + (R() - 0.5) * 2, -d / 2 + 2 + R() * 3); waterTank(g, q[0], gy + h, q[1], R); }
    if (R() < 0.35) { const q = f.p(lx, 0.5); g.pb.box(q[0], gy + 3.55 + (two ? 0 : -0.8), q[1], w, 0.18, 1.6, ry, TILE.sheet, [0.55, 0.5, 0.46], 1.2, { noTop: false }); } // awning over the footpath
  }
  const turned = Math.abs(Math.sin(ry)) > 0.5;
  return { x: c[0] - (turned ? Math.sign(Math.sin(ry)) * 5 : 0), z: c[1], rx: turned ? 7 : n * w / 2 + 1, rz: turned ? n * w / 2 + 1 : 7 };
}

// ---------------------------------------------------------------- bazaar town: a street with shop rows on both sides, houses behind, trees, poles
function town(g, site, R, region) {
  const cx = site.x, s = site.s, len = site.len, z0 = site.z + len / 2, gyC = g.ctx.lift(cx, site.z), face = s < 0 ? Math.PI / 2 : -Math.PI / 2;
  g.gy0 = gyC;
  // the bazaar road runs along the motorway; shops stand on its far side facing it, a paved forecourt with trees and poles in front
  const fx = cx - s * 6; // forecourt centre (towards the motorway)
  g.pb.plane(cx - s * 4, gyC + 0.03, site.z, 14, len + 10, 0, TILE.plaster, [0.2, 0.2, 0.21], 6); // asphalt
  g.pb.plane(cx - s * 4, gyC + 0.05, site.z, 0.2, len + 8, 0, TILE.plaster, [1, 0.95, 0.5], 6);
  let z = z0 - 3;
  while (z > site.z - len / 2 + 4) {
    const n = 1 + Math.floor(R() * 3), w = 5.6 * n, gap = R() < 0.1, px = cx + s * 4, pz = z - w / 2;
    if (!gap && g.ctx.clear(px, pz) && !g.ctx.wet(pz)) shopRow(g, [px, pz], face, n, R, site.big ? 'mix' : R() < 0.35 ? 'two' : 'mix');
    z -= w + (gap ? 7 : 0);
  }
  // second and third rows: houses behind the shops
  for (let row = 0; row < 2; row++) for (let zz = z0 - 8; zz > site.z - len / 2 + 6; zz -= 14 + R() * 6) {
    const bx = cx + s * (22 + row * 17 + R() * 5), bz = zz + (R() - 0.5) * 3;
    if (!g.ctx.clear(bx, bz) || g.ctx.wet(bz) || poleLane(bx) || R() < 0.12) continue;
    compound(g, bx, bz, face, 13 + R() * 4, 12 + R() * 3, R, region, { walled: R() < 0.4 });
  }
  for (let k = 0; k < 2; k++) { const oz = site.z + (R() - 0.5) * len * 0.8, ox = cx + s * (46 + R() * 8); if (g.ctx.clear(ox, oz) && !g.ctx.wet(oz) && !poleLane(ox)) { const sc = 0.95 + R() * 0.3; g.inst.push({ v: 'old', x: ox, y: g.ctx.lift(ox, oz) - 0.1, z: oz, ry: face + (R() < 0.5 ? 0 : Math.PI), sx: sc, sy: sc, sz: sc, tint: new THREE.Color(1.1, 1.1, 1.1) }); } }
  const mz = site.z + (R() - 0.5) * len * 0.5;
  if (g.ctx.clear(cx + s * 40, mz)) mosque(g, cx + s * 40, mz, face, R);
  for (let zz = z0 - 6; zz > site.z - len / 2 + 4; zz -= 13) if (R() < 0.7) tree(g, cx - s * 1.5 + (R() - 0.5), zz, 'neem', 0.8 + R() * 0.3);
  for (let zz = z0 - 8; zz > site.z - len / 2 + 4; zz -= 26) g.pb.box(cx - s * 3.2, gyC, zz, 0.28, 8, 0.28, 0, TILE.plaster, paint(0x8d8a82), 1);
  g.blocks.push({ x: cx, z: site.z, rx: site.rx, rz: len / 2 + 4 });
}

// ---------------------------------------------------------------- brick kiln: oval trench kiln, tall chimney, drying rows, brick stacks, huts
function kiln(g, site, R) {
  const cx = site.x, cz = site.z, gy = g.ctx.lift(cx, cz), ry = (site.s < 0 ? 1 : -1) * (R() < 0.5 ? 0 : Math.PI / 2), f = F(cx, cz, ry);
  g.gy0 = gy;
  const rx = 22, rz = 11, h = 3.4, top = TILE.brick, ash = [0.35, 0.33, 0.32];
  const p0 = f.p(0, 0);
  const swap = Math.abs(Math.sin(ry)) > 0.5;
  g.pb.ring(p0[0], gy - 0.1, p0[1], swap ? rz : rx, swap ? rx : rz, 8.5, h, 28, TILE.brick, [1, 0.9, 0.82], top, [0.62, 0.45, 0.4], 1.2);
  g.pb.plane(p0[0], gy + h - 0.1, p0[1], 2 * rx - 8, 4.4, ry, TILE.plaster, [0.12, 0.11, 0.11], 3); // dark fire trench
  g.inst.push({ v: 'kiln', x: p0[0], y: gy + h - 1.2, z: p0[1], ry: R() * 6, sx: 1, sy: 1.0 + R() * 0.12, sz: 1, tint: new THREE.Color(1, 0.96 + R() * 0.1, 0.92) });
  const topY = gy + h - 1.2 + 30.4 * 1.05;
  g.emit.push({ x: p0[0], y: topY, z: p0[1], kind: 'kiln' });
  // ash / coal heaps and huts at one end
  for (let k = 0; k < 3; k++) { const q = f.p(rx + 6 + k * 3, (R() - 0.5) * 8); g.pb.ell(q[0], gy - 0.6, q[1], 2 + R() * 1.4, 1.0 + R() * 0.6, 2 + R() * 1.4, R() * 6, [0.07, 0.065, 0.06], 8, 4); }
  for (let k = 0; k < 3; k++) { const q = f.p(-rx - 7, -10 + k * 7), mud = paint(0xb89a74); g.pb.box(q[0], gy - 0.1, q[1], 4.2, 2.5, 3.4, ry, TILE.plaster, mud, 1.2); g.pb.shedRoof(q[0], gy + 2.4, q[1], 4.8, 4.0, 0.4, ry + Math.PI, TILE.sheet, [0.7, 0.66, 0.6], 1.2); }
  // freshly moulded bricks drying on the ground (rows), and stacked fired bricks
  for (let r = 0; r < 3; r++) { const q = f.p(-6 + r * 13, rz + 22); g.pb.plane(q[0], gy + 0.03, q[1], 11, 32, ry, TILE.brick, [0.62, 0.45, 0.34], 0.45); }
  for (let r = 0; r < 14; r++) for (let c = 0; c < 4; c++) {
    if (R() < 0.12) continue;
    const q = f.p(-26 + r * 4.2 + (R() - 0.5) * 0.3, -rz - 9 - c * 3.8), fired = R() < 0.5, hh = 1.4 + R() * 0.9;
    g.pb.box(q[0], gy - 0.05, q[1], 3.4, hh, 1.7, ry, TILE.brick, fired ? [1.15, 0.78, 0.68] : [1.4, 1.12, 0.9], 0.55);
  }
  for (let k = 0; k < 4; k++) { const q = f.p(-18 + k * 12, rz + 3.5); g.pb.box(q[0], gy - 0.05, q[1], 7, 2.6, 2.6, ry, TILE.brick, [1.1, 0.8, 0.7], 0.55); }
  // a donkey cart's worth of clay pit: dark wet soil patch
  const cp = f.p(rx + 18, 12); g.pb.plane(cp[0], gy + 0.04, cp[1], 20, 14, ry, TILE.plaster, [0.28, 0.2, 0.15], 4);
  g.blocks.push({ x: cx, z: cz, rx: site.rx, rz: site.rz });
}

// ---------------------------------------------------------------- factory: shed with sawtooth / sheet roof, office block, stack, tank tower, wall
function factory(g, site, R) {
  const cx = site.x, cz = site.z, s = site.s, gy = g.ctx.lift(cx, cz), ry = s < 0 ? Math.PI / 2 : -Math.PI / 2, f = F(cx, cz, ry);
  g.gy0 = gy;
  const W = 62, D = 58, hf = 7 + R() * 2;
  compoundWalls(g, f, gy, W, D, R, { h: 2.6, gw: 8 });
  const shedC = f.p(0, -8);
  const wallT = paint(PASTEL[Math.floor(R() * PASTEL.length)]).map((v) => v * 0.92), saw = R() < 0.5;
  g.pb.box(shedC[0], gy - 0.1, shedC[1], 48, hf, 30, ry, TILE.sheet, [0.78, 0.82, 0.86], 1.0, { topTile: TILE.sheet, topCl: [0.7, 0.7, 0.7] });
  if (saw) g.pb.saw(shedC[0], gy + hf - 0.1, shedC[1], 48, 30, 2.4, 6, ry, TILE.sheet, [0.82, 0.78, 0.74], TILE.sheet, [0.5, 0.62, 0.7]);
  else g.pb.gable(shedC[0], gy + hf - 0.1, shedC[1], 48, 30, 3.2, ry, TILE.sheet, [0.85, 0.8, 0.76], 1.2, 0.4);
  // brick lower band
  g.pb.box(shedC[0], gy - 0.12, shedC[1], 48.2, 2.4, 30.2, ry, TILE.brick, BRICK_T[1], 1.2, { noTop: true });
  const off = f.p(-24, 16), oh = 8 + R() * 3;
  g.pb.box(off[0], gy - 0.1, off[1], 14, oh, 8, ry, TILE.plaster, paint(0xe6dfcd), 1.2, { topCl: paint(0x8f8a80) });
  for (let k = 0; k < 5; k++) { const w = f.p(-24 + (k - 2) * 2.6, 16 + 4.03); g.pb.box(w[0], gy + 2.4, w[1], 1.4, 1.4, 0.06, ry, TILE.plaster, [0.06, 0.09, 0.12], 1); g.pb.box(w[0], gy + 5.6, w[1], 1.4, 1.4, 0.06, ry, TILE.plaster, [0.06, 0.09, 0.12], 1); }
  const sk = f.p(26, -22), st = 'stack' + Math.floor(R() * 4);
  g.inst.push({ v: st, x: sk[0], y: gy - 0.2, z: sk[1], ry: 0, sx: 1, sy: 1, sz: 1, tint: new THREE.Color(1.2, 1.1, 1.0) });
  g.emit.push({ x: sk[0], y: gy + VARIANTS[st].dim[1] - 0.5, z: sk[1], kind: 'factory' });
  const tw = f.p(-26, -32); for (const [a, b] of [[-1.3, -1.3], [1.3, -1.3], [-1.3, 1.3], [1.3, 1.3]]) { const p = [tw[0] + a, tw[1] + b]; g.pb.box(p[0], gy, p[1], 0.25, 9, 0.25, 0, TILE.plaster, [0.6, 0.6, 0.6], 1); }
  g.pb.cyl(tw[0], gy + 9, tw[1], 2.5, 2.5, 3.2, 12, TILE.plaster, paint(0xb0aa9c), 1.2, true); g.pb.cyl(tw[0], gy + 12.2, tw[1], 2.5, 0.4, 1.2, 12, TILE.plaster, paint(0xb0aa9c), 1.2, true);
  const ap = f.p(0, 20); g.pb.plane(ap[0], gy + 0.03, ap[1], 56, 16, ry, TILE.plaster, [0.3, 0.3, 0.31], 4);
  g.blocks.push({ x: cx, z: cz, rx: site.rx, rz: site.rz });
}

// ---------------------------------------------------------------- dhaba: tin shade over charpais, a hotel front behind, tandoor smoke, Urdu board
function dhaba(g, site, R) {
  const cx = site.x, cz = site.z, s = site.s, gy = g.ctx.lift(cx, cz), ry = s < 0 ? Math.PI / 2 : -Math.PI / 2, f = F(cx, cz, ry);
  g.gy0 = gy;
  g.pb.plane(cx, gy + 0.02, cz, 30, 26, ry, TILE.plaster, paint(0x8d7b5e).map((v) => v * 0.8), 5); // beaten earth forecourt
  const back = f.p(0, -4.2);
  g.pb.box(back[0], gy - 0.1, back[1], 5.6, 4.4, 4.6, ry, TILE.plaster, paint(0xe8dcc0), 1.2, { frontTile: TILE.fac[2], frontFull: true, frontV: 0.47, frontCl: WHITE });
  const kit = f.p(7, -3.4); g.pb.box(kit[0], gy - 0.1, kit[1], 5, 3.2, 4, ry, TILE.brick, BRICK_T[1], 1.2); // kitchen block
  const sh = f.p(0, 1.6);
  g.inst.push({ v: 'dhaba', x: sh[0], y: gy - 0.1, z: sh[1], ry, sx: 1.15, sy: 1.1, sz: 1.15, tint: new THREE.Color(1.15, 1.08, 1.0) });
  for (let k = 0; k < 8; k++) { const q = f.p(-8 + (k % 4) * 4.2 + (R() - 0.5) * 0.5, 1.6 + Math.floor(k / 4) * 3.4 + (R() - 0.5) * 0.4); charpai(g, q[0], gy, q[1], ry + (k % 2 ? 0 : 1.5708), R); }
  // roadside signboard on two posts: the hotel board from the shop-front atlas
  const sg = f.p(-9.5, 9.5);
  for (const dx of [-1.5, 1.5]) { const p = f.p(-9.5 + dx, 9.5); g.pb.box(p[0], gy, p[1], 0.14, 3.6, 0.14, ry, TILE.plaster, paint(0x9a9488), 1); }
  g.pb.box(sg[0], gy + 2.6, sg[1], 3.8, 1.0, 0.16, ry, TILE.plaster, paint(0x3a3a3a), 1, { frontTile: TILE.fac[2], frontFull: true, frontV: 0.44, frontV0: 0.30, frontCl: WHITE });
  for (const [lx, lz] of [[-13, -4], [13, 4], [-13, 6], [14, -6]]) { const q = f.p(lx, lz); tree(g, q[0], q[1], 'kikar', 0.8 + R() * 0.3); }
  const tp = f.p(8.8, -4.6); g.pb.cyl(tp[0], gy + 3.0, tp[1], 0.4, 0.3, 2.4, 8, TILE.brick, [1.0, 0.8, 0.7], 0.6, true);
  g.emit.push({ x: tp[0], y: gy + 5.6, z: tp[1], kind: 'factory' });
  g.blocks.push({ x: cx, z: cz, rx: 16, rz: 15 });
}

// ---------------------------------------------------------------- the chunk
export function layoutChunk(i, ctx) {
  const g = { pb: new PB(), inst: [], emit: [], blocks: [], trees: [], ctx, gy0: 0 };
  const z0 = -i * KM, region = i < 0 ? 'suburb' : regionAt(i + 0.5);
  if (hasRiver(i) || i < -2) return g;
  const blk = Math.floor(i / BLOCK), bigs = [-1, 0, 1].flatMap((d) => bigSitesOf(blk + d, ctx)), R = mulberry32(i * 6131 + 77);
  // inject helpers the site builders need
  const mine = bigs.filter((b) => b.chunk === i);
  for (const site of mine) {
    const SR = mulberry32(site.seed * 977 + 13);
    if (site.type === 'village') { village(g, site, SR, region); g.blocks.push({ x: site.x, z: site.z, rx: site.rx, rz: site.rz }); }
    else if (site.type === 'town' || site.type === 'bazaar') town(g, site, SR, region);
    else if (site.type === 'kiln') kiln(g, site, SR);
    else if (site.type === 'factory') factory(g, site, SR);
    else if (site.type === 'dhaba') dhaba(g, site, SR);
  }
  // single compounds in between
  const P = { suburb: 0.9, plains: 0.5, salt: 0.12, potohar: 0.3, isb: 0.34 }[region] ?? 0.2;
  for (const s of [-1, 1]) {
    for (let t = 0; t < 3; t++) {
      if (R() > P * (t === 0 ? 1 : 0.55)) continue;
      const W = 14 + R() * 8, D = 14 + R() * 6, x = s * ((region === 'suburb' ? 40 : 44) + R() * R() * (region === 'plains' ? 140 : 90)), z = z0 - 14 - R() * (KM - 28), ry = s < 0 ? Math.PI / 2 : -Math.PI / 2;
      const me = { x, z, rx: D / 2 + 3, rz: W / 2 + 3 };
      if (bigs.some((b) => overlaps(me, b)) || g.blocks.some((b) => overlaps(me, b, 1))) continue;
      if (!fits(ctx, x, z, D / 2 + 1, W / 2 + 1, 1.3)) continue;
      const bl = compound(g, x, z, ry, W, D, R, region, { walled: R() < 0.62 });
      g.blocks.push(bl);
    }
  }
  return g;
}
export function bigRects(i, ctx) { return bigSitesOf(Math.floor(i / BLOCK), ctx); }
