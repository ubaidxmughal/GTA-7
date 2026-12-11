// [rest] Service-area layout (pure data + maths, no three.js): where the exit lane, slip road, forecourt and
// entry/exit sit relative to a service area's km. Shared by world.js (tree clearing, rail gap), rest.js and fuel.js.
// Local frame of one service area: u = metres along the carriageway in the direction of travel from the area's km
// (world z = z0 - u), v = metres outward (to the left) from the hard shoulder edge (world x = X0 - v).
import * as THREE from 'three';
import * as CFG from './config.js';

// SERVICE_AREAS is the planned name after the road re-lay; the current config calls it SERVICE.
export const SERVICE_AREAS_LIST = (CFG.SERVICE_AREAS || CFG.SERVICE || []).slice().sort((a, b) => a.km - b.km);
export const X0 = -16.5;
export const LANE_W = 4.2;
const sm = (t) => {
  t = t < 0 ? 0 : t > 1 ? 1 : t;
  return t * t * (3 - 2 * t);
};

// paved pieces: f(u) -> [vlo, vhi]
export const PIECES = [
  { name: 'entry-lane', u0: -300, u1: -130, f: (u) => [0, LANE_W * sm((u + 300) / 50)] },
  { name: 'entry-slip', u0: -135, u1: -38, f: (u) => { const t = sm((u + 130) / 90), c = 2.1 + 20 * t, h = 2.1 + 1.5 * t; return [c - h, c + h]; } },
  { name: 'forecourt', u0: -50, u1: 104, f: () => [12, 62] },
  { name: 'yard', u0: 56, u1: 94, f: () => [60, 88] }, // mosque yard
  { name: 'plaza', u0: -50, u1: 58, f: () => [60, 84] }, // [shops] food-court plaza behind the forecourt
  { name: 'exit-slip', u0: 98, u1: 190, f: (u) => { const t = sm(1 - (u - 100) / 90), c = 2.1 + 20 * t, h = 2.1 + 1.5 * t; return [c - h, c + h]; } },
  { name: 'exit-lane', u0: 185, u1: 350, f: (u) => [0, LANE_W * (1 - sm((u - 300) / 50))] },
];
export const U_MIN = -310, U_MAX = 360;
// [park] the sitting park between the entry slip road and the forecourt's near end (lawn, paths, gazebo, benches)
export const PARK = { u0: -128, u1: -58, v0: 30, v1: 86 };
const PARK_TREES = new Set(); // "x,z" of the park's own trees (treeSpots): the only scenery allowed on the lawn
const treeKey = (x, z) => x.toFixed(2) + ',' + z.toFixed(2); // the whole thing; the rail on the left is open over this range

// pavement intervals in world x at a given u (merged), highway included
export function paved(u, hiwayLo, hiwayHi) {
  const list = [[hiwayLo, hiwayHi]];
  for (const p of PIECES) {
    if (u < p.u0 || u > p.u1) continue;
    const [a, b] = p.f(u);
    if (b - a < 0.05) continue;
    list.push([X0 - b, X0 - a]);
  }
  list.sort((p, q) => p[0] - q[0]);
  const out = [list[0].slice()];
  for (let i = 1; i < list.length; i++) {
    const last = out[out.length - 1];
    if (list[i][0] <= last[1] + 0.02) last[1] = Math.max(last[1], list[i][1]);
    else out.push(list[i].slice());
  }
  return out;
}

// the service area whose frame contains world z (with margin), or null
export function areaAt(z, margin = 0) {
  for (const a of SERVICE_AREAS_LIST) {
    const z0 = CFG.kmToZ(a.km);
    const u = z0 - z; // world z = z0 - u
    if (u > U_MIN - margin && u < U_MAX + margin) return { area: a, u, z0 };
  }
  return null;
}

// true when a tree / scenery object at world (x, z) would sit on the service area's pavement or the exit lane
export function blocked(x, z, pad = 3) {
  if (x > 4) return false;
  const h = areaAt(z, 20);
  if (!h) return false;
  const v = X0 - x;
  if (v < -pad) return false;
  if (h.u > PARK.u0 - pad && h.u < PARK.u1 + pad && v > PARK.v0 - pad && v < PARK.v1 + pad) return !PARK_TREES.has(treeKey(x, z)); // [park]
  for (const p of PIECES) {
    if (h.u < p.u0 - pad || h.u > p.u1 + pad) continue;
    const [a, b] = p.f(Math.max(p.u0, Math.min(p.u1, h.u)));
    if (v > a - pad && v < b + pad) return true;
  }
  // the buildings stand inside the forecourt piece; the verge in front of it stays open for planting
  return false;
}

// bay table (canopy A free bays, canopy B parked cars) in local (u, v) — see rest.js
export const CANOPY_V = 26;
export const CANOPY_U = [0, 19];
export const BAY_DX = 3.3; // car centre offset from the canopy centre line (islands at +-5.5)

// ---- the left rail is open over every service area's lane range (world.js feeds this to the rail material)
const MAX_GAPS = 16; // [rest] merge: the real route has 8 service areas (was hard-wired to 6)
export const RAIL_GAPS = { value: Array.from({ length: MAX_GAPS }, () => new THREE.Vector2(1e9, -1e9)) };
SERVICE_AREAS_LIST.slice(0, MAX_GAPS).forEach((a, i) => {
  const z0 = CFG.kmToZ(a.km);
  RAIL_GAPS.value[i].set(z0 - U_MIN, z0 - U_MAX); // (zMax, zMin)
});
export function railGapExtra(sh) {
  sh.uniforms.uRestGaps = RAIL_GAPS;
  sh.vertexShader = 'varying vec2 vRestW;\n' + sh.vertexShader.replace('#include <begin_vertex>', '#include <begin_vertex>\n vRestW = (modelMatrix * vec4(position, 1.0)).xz;');
  sh.fragmentShader =
    'uniform vec2 uRestGaps[' + MAX_GAPS + '];\nvarying vec2 vRestW;\n' +
    sh.fragmentShader.replace('void main() {', 'void main() {\n if (vRestW.x < -10.0) for (int i = 0; i < ' + MAX_GAPS + '; i++) if (vRestW.y < uRestGaps[i].x && vRestW.y > uRestGaps[i].y) discard;\n');
}

// ---- trees along the service area (planted by world.js through b.veg.tree): [kind, x, z, scale]
export function treeSpots(a) {
  const z0 = CFG.kmToZ(a.km);
  const out = [];
  let s = (Math.round(a.km * 10) + 7) >>> 0;
  const r = () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296);
  const kinds = ['shisham', 'neem', 'kikar', 'shisham'];
  const add = (u, v) => {
    const x = X0 - v, z = z0 - u;
    if (!blocked(x, z, 3.5)) out.push([kinds[(r() * 4) | 0], x, z, 0.9 + r() * 0.5]);
  };
  for (let u = -28; u < 118; u += 12 + r() * 6) add(u, 8 + r() * 2.5); // island between the highway and the forecourt
  for (let u = -40; u < 22; u += 10 + r() * 6) add(u, 67 + r() * 5); // behind the forecourt
  for (let u = 20; u < 114; u += 10 + r() * 6) add(u, 91 + r() * 6); // behind the parking
  for (let v = 28; v < 62; v += 14 + r() * 6) add(-58 + r() * 4, v); // before the forecourt's near end
  for (let v = 20; v < 62; v += 14 + r() * 6) add(116 + r() * 4, v);
  // [park] shade trees round the lawn and along the paths (planted even though blocked() keeps other scenery out)
  const addPark = (u, v, kind) => {
    const x = X0 - v, z = z0 - u;
    PARK_TREES.add(treeKey(x, z));
    out.push([kind || kinds[(r() * 4) | 0], x, z, 1.0 + r() * 0.45]);
  };
  for (let u = PARK.u0 + 4; u < PARK.u1 - 2; u += 9 + r() * 3) { addPark(u, PARK.v0 + 2.5); addPark(u, PARK.v1 - 2.5); }
  for (let v = PARK.v0 + 12; v < PARK.v1 - 8; v += 10 + r() * 3) addPark(PARK.u0 + 2.5, v);
  for (const [u, v] of [[-110, 45], [-104, 70], [-76, 44], [-80, 72], [-118, 62], [-70, 62]]) addPark(u + (r() - 0.5) * 2, v + (r() - 0.5) * 2, 'neem');
  for (let u = -280; u < -140; u += 22 + r() * 8) add(u, 8 + r() * 4);
  for (let u = 200; u < 330; u += 22 + r() * 8) add(u, 8 + r() * 4);
  return out;
}
