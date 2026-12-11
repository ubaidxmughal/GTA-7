// [wheels] The real M-2 roadside steel and concrete, replacing the flat textured rail strips:
//   • galvanised W-beam guardrail (AASHTO M180 profile, 310 mm, top ≈ 0.76 m) on C-posts with blockouts every 4 m,
//     on both verges and both sides of the median, with post-top reflectors (white on the verges, amber in the median);
//   • end terminals where the rail opens: flared, turned-down (buried) leading ends that face the traffic, short flared
//     trailing ends — service areas (the rest-area entry stays open), interchange ramp mouths, the toll-plaza median;
//     the verge rail stops at bridge parapets;
//   • New-Jersey precast concrete barrier in the median over the river bridges;
//   • chain-link right-of-way fence with three strands of barbed wire on cranked posts beyond the verge (gaps at
//     service areas, interchanges, toll plazas, police posts, bridges and rock cuttings);
//   • km posts and mid-km delineator posts with reflectors.
// Long runs are camera-following strips like the road (world.js moves them in 36 m steps) with the openings cut in the
// shader; posts and reflectors are instanced: ~10 draw calls for all of it. Every material goes through bend().
import * as THREE from 'three';
import { bend } from './bend.js';
import { KM, RAIL_X, MEDIAN_HALF, PLACES, RIVERS, SERVICE, POLICE_POSTS, kmToZ } from './config.js';
import { SERVICE_AREAS_LIST, U_MIN, U_MAX, blocked as restBlocked } from './restlayout.js';

const TOUCH = typeof matchMedia !== 'undefined' && matchMedia('(pointer: coarse)').matches;
const LEN = 1500, SEG = 150, SNAP = 36, AHEAD = 500; // must match world.js (strip length, segments, step, offset)
const BEAM_Y = 0.6, BEAM_H = 0.31, BEAM_D = 0.083; // W-beam: centre height, profile height, depth
const POST_DZ = 4; // guardrail post spacing (divides SNAP: posts stay put when the strips step)
const FENCE_X = 21, FENCE_DZ = 3, FENCE_H = 1.8;
const MAXG = 8; // openings per run handled by the shader at a time (the nearest ones)
// runs: x of the face the traffic sees, f = side the traffic is on (+1: +x), dir = traffic direction along z
const RUNS = [
  { x: -RAIL_X, f: 1, dir: -1, verge: true }, // left verge (our carriageway)
  { x: -MEDIAN_HALF - 0.02, f: -1, dir: -1 }, // median, our side
  { x: MEDIAN_HALF + 0.02, f: 1, dir: 1 }, // median, oncoming side
  { x: RAIL_X, f: -1, dir: 1, verge: true }, // right verge (oncoming carriageway)
];
const runOf = (x) => (x < -10 ? 0 : x < 0 ? 1 : x < 10 ? 2 : 3);

// ---------------------------------------------------------------- textures (canvas, generated once)
function canvasTex(w, h, draw, srgb = true) {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  draw(c.getContext('2d'), w, h);
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.anisotropy = 4;
  if (srgb) t.colorSpace = THREE.SRGBColorSpace;
  return t;
}
let seed = 9;
const rnd = () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646;
// galvanised steel, 4 m of beam across u: zinc spangle, a lap splice with 8 bolts at u = 0, road grime low down
const galvTex = () =>
  canvasTex(512, 64, (g, W, H) => {
    g.fillStyle = '#b4b9bd';
    g.fillRect(0, 0, W, H);
    for (let i = 0; i < 900; i++) {
      const l = 150 + rnd() * 70;
      g.fillStyle = `rgba(${l},${l + 4},${l + 8},0.22)`;
      g.fillRect(rnd() * W, rnd() * H, 3 + rnd() * 9, 2 + rnd() * 5);
    }
    const gr = g.createLinearGradient(0, H, 0, 0);
    gr.addColorStop(0, 'rgba(70,62,50,0.32)');
    gr.addColorStop(0.35, 'rgba(70,62,50,0.0)');
    g.fillStyle = gr;
    g.fillRect(0, 0, W, H);
    g.fillStyle = 'rgba(40,40,40,0.55)';
    g.fillRect(0, 0, 2, H); // lap joint
    g.fillStyle = 'rgba(255,255,255,0.25)';
    g.fillRect(2, 0, 2, H);
    for (const u of [10, 22]) for (const v of [0.22, 0.4, 0.6, 0.78]) {
      g.fillStyle = '#5b5e60';
      g.beginPath();
      g.arc(u, v * H, 2.6, 0, 7);
      g.fill();
    }
    for (const v of [0.5]) {
      g.fillStyle = '#4f5254';
      g.beginPath();
      g.arc(W / 2, v * H, 3, 0, 7); // post bolt
      g.fill();
    }
  });
// weathered precast concrete: speckle, rain streaks, a joint every 6 m (u spans 6 m)
const concreteTex = () =>
  canvasTex(256, 128, (g, W, H) => {
    g.fillStyle = '#b9b4aa';
    g.fillRect(0, 0, W, H);
    for (let i = 0; i < 2600; i++) {
      const l = 140 + rnd() * 80;
      g.fillStyle = `rgba(${l},${l - 4},${l - 12},0.35)`;
      g.fillRect(rnd() * W, rnd() * H, 1 + rnd() * 2, 1 + rnd() * 2);
    }
    for (let i = 0; i < 26; i++) {
      const x = rnd() * W, w = 2 + rnd() * 8, gr = g.createLinearGradient(0, 0, 0, H);
      gr.addColorStop(0, 'rgba(70,64,56,0.22)');
      gr.addColorStop(1, 'rgba(70,64,56,0)');
      g.fillStyle = gr;
      g.fillRect(x, 0, w, H * (0.3 + rnd() * 0.6));
    }
    const base = g.createLinearGradient(0, H, 0, H * 0.7);
    base.addColorStop(0, 'rgba(60,52,40,0.45)');
    base.addColorStop(1, 'rgba(60,52,40,0)');
    g.fillStyle = base;
    g.fillRect(0, 0, W, H);
    g.fillStyle = 'rgba(45,42,38,0.8)';
    g.fillRect(0, 0, 2, H);
  });
// chain-link (1.5 m × 1.5 m per tile, ~6 cm diamonds) above, a strand of barbed wire in the bottom eighth
const fenceTex = () =>
  canvasTex(256, 256, (g, W, H) => {
    g.clearRect(0, 0, W, H);
    const top = H * 0.875, n = 24, s = W / n;
    g.strokeStyle = 'rgba(205,210,214,1)';
    g.lineWidth = 1.6;
    g.beginPath();
    for (let k = -n; k <= n * 2; k++) {
      g.moveTo(k * s, 0);
      g.lineTo(k * s + top, top);
      g.moveTo(k * s, 0);
      g.lineTo(k * s - top, top);
    }
    g.stroke();
    g.fillStyle = 'rgba(190,195,198,1)';
    g.fillRect(0, 0, W, 3);
    g.fillRect(0, top - 3, W, 3); // top / bottom tension wires
    const y = top + (H - top) / 2;
    g.fillStyle = 'rgba(150,150,148,1)';
    g.fillRect(0, y - 1.5, W, 3);
    for (let x = 8; x < W; x += 32) {
      g.strokeStyle = 'rgba(150,150,148,1)';
      g.lineWidth = 1.4;
      g.beginPath();
      g.moveTo(x - 5, y - 6);
      g.lineTo(x + 5, y + 6);
      g.moveTo(x + 5, y - 6);
      g.lineTo(x - 5, y + 6);
      g.stroke();
    }
  });

// ---------------------------------------------------------------- openings (cut in the shader, nearest MAXG per run)
const railGaps = { value: Array.from({ length: 4 * MAXG }, () => new THREE.Vector2(-1e9, 1e9)) };
const fenceGaps = { value: Array.from({ length: 4 * MAXG }, () => new THREE.Vector2(-1e9, 1e9)) };
const gapExtra = (U) => (sh) => {
  sh.uniforms.uGaps = U;
  sh.vertexShader = 'varying vec2 vGapW;\n' + sh.vertexShader.replace('#include <begin_vertex>', `#include <begin_vertex>
  #ifdef USE_INSTANCING
    vGapW = ( modelMatrix * instanceMatrix * vec4( transformed, 1.0 ) ).xz;
  #else
    vGapW = ( modelMatrix * vec4( transformed, 1.0 ) ).xz;
  #endif`);
  sh.fragmentShader = `uniform vec2 uGaps[${4 * MAXG}];\nvarying vec2 vGapW;\n` + sh.fragmentShader.replace('void main() {', `void main() {
  {
    int run = vGapW.x < -10.0 ? 0 : vGapW.x < 0.0 ? 1 : vGapW.x < 10.0 ? 2 : 3;
    for ( int i = 0; i < ${MAXG}; i++ ) { vec2 g = uGaps[ run * ${MAXG} + i ]; if ( vGapW.y < g.x && vGapW.y > g.y ) discard; }
  }`);
};

// ---------------------------------------------------------------- geometry
// W-beam profile: d(y) = depth behind the traffic face, two ridges at ±h/4 and the valley in the middle
const PROFILE = Array.from({ length: 17 }, (_, i) => {
  const y = -BEAM_H / 2 + (BEAM_H * i) / 16;
  const d = (BEAM_D / 2) * (1 + Math.cos((4 * Math.PI * y) / BEAM_H));
  const dd = (-(BEAM_D / 2) * 4 * Math.PI * Math.sin((4 * Math.PI * y) / BEAM_H)) / BEAM_H;
  return { y, d, dd };
});
// the four runs as one strip (local z from -LEN/2 to LEN/2), u = metres / 4 along, v across the profile
function beamStrip() {
  const P = [], N = [], UV = [], I = [];
  for (const r of RUNS) {
    const base = P.length / 3;
    for (let s = 0; s <= SEG; s++) {
      const z = -LEN / 2 + (LEN * s) / SEG;
      for (let k = 0; k < PROFILE.length; k++) {
        const p = PROFILE[k];
        P.push(r.x - r.f * p.d, BEAM_Y + p.y, z);
        const l = Math.hypot(1, p.dd);
        N.push(r.f / l, p.dd / l, 0);
        UV.push(z / POST_DZ, k / (PROFILE.length - 1));
      }
    }
    const n = PROFILE.length;
    for (let s = 0; s < SEG; s++)
      for (let k = 0; k < n - 1; k++) {
        const a = base + s * n + k, b = a + n;
        if (r.f > 0) I.push(a, a + 1, b, a + 1, b + 1, b); // front faces towards the traffic (normals above)
        else I.push(a, b, a + 1, a + 1, b, b + 1);
      }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(P, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(N, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(UV, 2));
  g.setIndex(I);
  return g;
}
// boxes merged into one geometry (no extra dependency): [cx, cy, cz, sx, sy, sz, rotZ?]
function boxes(list) {
  const geos = list.map(([x, y, z, sx, sy, sz, rz = 0]) => {
    const b = new THREE.BoxGeometry(sx, sy, sz);
    if (rz) b.rotateZ(rz);
    return b.translate(x, y, z);
  });
  const P = [], N = [], UV = [], I = [];
  for (const b of geos) {
    const o = P.length / 3;
    P.push(...b.attributes.position.array);
    N.push(...b.attributes.normal.array);
    UV.push(...b.attributes.uv.array);
    for (const i of b.index.array) I.push(i + o);
    b.dispose();
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(P, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(N, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(UV, 2));
  g.setIndex(I);
  return g;
}
// guardrail post for a run with the traffic on +x and the face at x = 0: blockout, C-post (web + flanges)
const POST_X = -BEAM_D - 0.15 - 0.045;
const POST_TOP = BEAM_Y + 0.12;
function postGeo() {
  return boxes([
    [-BEAM_D - 0.075, BEAM_Y, 0, 0.15, 0.2, 0.11], // blockout
    [POST_X + 0.04, POST_TOP / 2, 0, 0.012, POST_TOP, 0.15], // web
    [POST_X, POST_TOP / 2, 0.069, 0.08, POST_TOP, 0.012], // flanges
    [POST_X, POST_TOP / 2, -0.069, 0.08, POST_TOP, 0.012],
  ]);
}
// post-top reflector (both faces), on its post's centre line
const reflGeo = () => boxes([[0, 0, 0, 0.075, 0.13, 0.014]]);
// fence post (steel angle) with the barbed-wire arm cranked 45° away from the road (+x side here = outward)
function fencePostGeo() {
  return boxes([
    [0, FENCE_H / 2, 0, 0.05, FENCE_H, 0.05],
    [0.14, FENCE_H + 0.14, 0, 0.035, 0.42, 0.035, -Math.PI / 4],
  ]);
}
// chain-link panel + three barbed strands on the arms, both sides as one strip (u: 1.5 m tiles)
function fenceStrip() {
  const P = [], UV = [], I = [];
  const quad = (x0, y0, x1, y1, v0, v1) => {
    for (const s of [-1, 1]) {
      const o = P.length / 3;
      for (let k = 0; k <= SEG; k++) {
        const z = -LEN / 2 + (LEN * k) / SEG;
        P.push(s * x0, y0, z, s * x1, y1, z);
        UV.push(z / 1.5, v0, z / 1.5, v1);
      }
      for (let k = 0; k < SEG; k++) {
        const a = o + k * 2;
        I.push(a, a + 2, a + 1, a + 1, a + 2, a + 3);
      }
    }
  };
  quad(FENCE_X, 0.04, FENCE_X, FENCE_H, 0.125, 1);
  for (const t of [0.12, 0.25, 0.38]) {
    const x = FENCE_X + 0.07 + t * 0.7, y = FENCE_H + 0.07 + t * 0.7;
    quad(x, y - 0.025, x, y + 0.025, 0.02, 0.11);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(P, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(UV, 2));
  g.setIndex(I);
  g.computeVertexNormals();
  return g;
}
// end terminal for a run with the traffic on +x, face at x = 0, reaching into the opening along +z (dz = +1) or -z.
// lead: the end the traffic drives at — flares away 0.9 m and turns down into the ground over 12 m, on 2 posts.
// trail: the end the traffic leaves — a short flared fishtail.
function terminalGeo(lead, dz) {
  const L = lead ? 12 : 3.2, n = lead ? 14 : 6;
  const P = [], UV = [], I = [];
  const m = PROFILE.length;
  const at = (t) => ({ x: -(lead ? 0.9 : 0.45) * t * t, y: lead ? BEAM_Y - 0.5 * Math.pow(t, 1.5) : BEAM_Y, z: dz * L * t });
  for (let s = 0; s <= n; s++) {
    const c = at(s / n);
    for (let k = 0; k < m; k++) {
      P.push(c.x - PROFILE[k].d, c.y + PROFILE[k].y, c.z);
      UV.push((L * s) / n / POST_DZ, k / (m - 1));
    }
  }
  for (let s = 0; s < n; s++)
    for (let k = 0; k < m - 1; k++) {
      const a = s * m + k, b = a + m;
      if (dz > 0) I.push(a, b, a + 1, a + 1, b, b + 1);
      else I.push(a, a + 1, b, a + 1, b + 1, b);
    }
  let g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(P, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(UV, 2));
  g.setIndex(I);
  g = g.toNonIndexed();
  if (lead) {
    // two posts under the sloping beam
    const parts = [g];
    for (const t of [0.3, 0.6]) {
      const c = at(t), h = c.y + 0.08;
      parts.push(boxes([[c.x + POST_X + 0.04, h / 2, c.z, 0.012, h, 0.15], [c.x + POST_X, h / 2, c.z + 0.069, 0.08, h, 0.012], [c.x + POST_X, h / 2, c.z - 0.069, 0.08, h, 0.012]]).toNonIndexed());
    }
    const P2 = [], U2 = [];
    for (const q of parts) {
      P2.push(...q.attributes.position.array);
      U2.push(...q.attributes.uv.array);
    }
    g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(P2, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(U2, 2));
  }
  g.computeVertexNormals();
  return g;
}
// New-Jersey barrier (0.81 m, 0.61 m base, 0.15 m top) along the median centre from z0 down to z1, ends sloped
function jerseyGeo(z0, z1) {
  const prof = [[0.305, 0], [0.305, 0.075], [0.125, 0.33], [0.075, 0.81], [-0.075, 0.81], [-0.125, 0.33], [-0.305, 0.075], [-0.305, 0]];
  const len = z0 - z1, n = Math.max(2, Math.ceil(len / 6));
  const P = [], UV = [], I = [];
  for (let s = 0; s <= n; s++) {
    const z = z0 - (len * s) / n;
    let acc = 0;
    for (let k = 0; k < prof.length; k++) {
      if (k) acc += Math.hypot(prof[k][0] - prof[k - 1][0], prof[k][1] - prof[k - 1][1]);
      P.push(prof[k][0], prof[k][1], z);
      UV.push((z0 - z) / 6, acc / 2);
    }
  }
  const m = prof.length;
  for (let s = 0; s < n; s++)
    for (let k = 0; k < m - 1; k++) {
      const a = s * m + k, b = a + m;
      I.push(a, b, a + 1, a + 1, b, b + 1);
    }
  // end caps
  for (const s of [0, n]) {
    const o = s * m;
    for (let k = 1; k < m - 1; k++) s ? I.push(o, o + k + 1, o + k) : I.push(o, o + k, o + k + 1);
  }
  let g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(P, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(UV, 2));
  g.setIndex(I);
  g = g.toNonIndexed();
  g.computeVertexNormals();
  return g;
}
// km / delineator post: white post, black band, sloped cap (y from 0 to 1)
function kmPostGeo() {
  const g = boxes([[0, 0.5, 0, 0.13, 1, 0.13]]);
  const col = [], p = g.attributes.position.array;
  for (let i = 0; i < p.length; i += 3) {
    const band = p[i + 1] > 0.78 && p[i + 1] < 0.9;
    col.push(band ? 0.03 : 0.92, band ? 0.03 : 0.92, band ? 0.03 : 0.9);
  }
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  return g;
}

// ---------------------------------------------------------------- the openings, from the route data
const SNAP_PAD = 30;
function routeOpenings(world) {
  const rail = [[], [], [], []], fence = [[], [], [], []], term = [];
  const add = (arr, run, zMax, zMin, ends) => {
    arr[run].push([zMax, zMin]);
    if (ends) for (const [z, into] of [[zMax, -1], [zMin, 1]]) term.push({ run, z, into, lead: RUNS[run].dir === -into });
  };
  for (const a of SERVICE_AREAS_LIST) {
    const z0 = kmToZ(a.km);
    add(rail, 0, z0 - U_MIN, z0 - U_MAX, true); // our rest-area entry and exit lanes (rest.js / restlayout.js)
    add(fence, 0, z0 - U_MIN + 20, z0 - U_MAX - 20);
  }
  for (const s of SERVICE) {
    const z0 = kmToZ(s.km);
    add(rail, 3, z0 + 150, z0 - 150, true); // the other carriageway's service area (world.js _service)
    add(fence, 3, z0 + 125, z0 - 125);
  }
  for (const p of PLACES) {
    const c = kmToZ(p.km);
    if (p.type === 'ic')
      for (const run of [0, 3]) {
        // the slip roads meet the carriageway edge ~180 m either side of the bridge (world.js _overpass)
        add(rail, run, c + 196, c + 150, true);
        add(rail, run, c - 150, c - 196, true);
        add(fence, run, c + 205, c - 205);
      }
    if (p.type === 'toll') {
      for (const run of [1, 2]) add(rail, run, c + 32, c - 32, true); // the median opens at the booths
      for (const run of [0, 3]) add(fence, run, c + 60, c - 60);
    }
  }
  for (const km of POLICE_POSTS) add(fence, 0, kmToZ(km) + 26, kmToZ(km) - 26);
  for (const rv of RIVERS) {
    const zA = kmToZ(rv.from), zB = kmToZ(rv.to);
    for (const run of [0, 1, 2, 3]) add(rail, run, zA, zB); // bridge parapets at the verges; a New-Jersey wall in the median
    for (const run of [0, 3]) add(fence, run, zA + 20, zB - 20);
  }
  if (world.road)
    for (const br of world.road.data.bridges) {
      const mid = (br.fromKm + br.toKm) / 2;
      if (RIVERS.some((rv) => mid > rv.from - 0.2 && mid < rv.to + 0.2)) continue; // (road.js smallBridges)
      const zc = kmToZ(mid), len = Math.max(26, (br.toKm - br.fromKm) * KM);
      for (const run of [0, 3]) {
        add(rail, run, zc + len / 2 + 0.3, zc - len / 2 - 0.3);
        add(fence, run, zc + len / 2 + 10, zc - len / 2 - 10);
      }
    }
  // Salt Range rock cuttings stand where the fence would (keep in step with road.js cutAmount / buildCuts)
  for (const [run, sd] of [[0, 0], [3, 17]]) {
    let open = null;
    for (let km = 207.5; km <= 232.5; km += 0.025) {
      const z = kmToZ(km), cut = cutAmount(km, z + sd * 7) * 15 >= 1.2;
      if (cut && open === null) open = z + 4;
      if (!cut && open !== null) {
        add(fence, run, open, z - 4);
        open = null;
      }
    }
    if (open !== null) add(fence, run, open, kmToZ(232.5));
  }
  for (const a of [...rail, ...fence]) a.sort((p, q) => q[0] - p[0]);
  return { rail, fence, term };
}
const hash = (n) => {
  const x = Math.sin(n * 127.1 + 311.7) * 43758.5453;
  return x - Math.floor(x);
};
const noise1 = (t) => {
  const i = Math.floor(t), f = t - i, u = f * f * (3 - 2 * f);
  return hash(i) * (1 - u) + hash(i + 1) * u;
};
function cutAmount(km, z) {
  if (km < 207.5 || km > 232.5) return 0;
  const edge = Math.min(1, (km - 207.5) / 1.5, (232.5 - km) / 1.5);
  return Math.max(0, (noise1(z / 55 + 3.1) - 0.28) * 2.2) * edge;
}
// the nearest openings of each run into a uniform array
function fillGaps(U, lists, zHi, zLo) {
  for (let run = 0; run < 4; run++) {
    let k = 0;
    for (const [a, b] of lists[run]) {
      if (a < zLo || b > zHi) continue;
      if (k >= MAXG) break;
      U.value[run * MAXG + k++].set(a, b);
    }
    for (; k < MAXG; k++) U.value[run * MAXG + k].set(-1e9, 1e9);
  }
}

// ---------------------------------------------------------------- build
export function buildBarriers(world) {
  const scene = world.scene;
  const strips = [];
  const galvMap = galvTex();
  const galv = bend(new THREE.MeshStandardMaterial({ map: galvMap, color: 0xffffff, metalness: 0.72, roughness: 0.42, side: THREE.DoubleSide }), gapExtra(railGaps), 'wbeam');
  const galvT = bend(new THREE.MeshStandardMaterial({ map: galvMap, color: 0xffffff, metalness: 0.72, roughness: 0.42, side: THREE.DoubleSide }), null, 'wbeamT');
  const refl = bend(new THREE.MeshBasicMaterial({ color: 0xcccccc }), gapExtra(railGaps), 'refl');
  const reflW = bend(new THREE.MeshBasicMaterial({ color: 0xcccccc }), null, 'reflW');
  const fenceMat = bend(new THREE.MeshStandardMaterial({ map: fenceTex(), color: 0xd0d4d8, metalness: 0.55, roughness: 0.5, transparent: true, alphaTest: 0.04, depthWrite: false, side: THREE.DoubleSide }), gapExtra(fenceGaps), 'fence');
  const fencePostMat = bend(new THREE.MeshStandardMaterial({ map: galvMap, color: 0x9da2a6, metalness: 0.6, roughness: 0.5 }), gapExtra(fenceGaps), 'fencePost');
  const njMat = bend(new THREE.MeshStandardMaterial({ map: concreteTex(), color: 0xffffff, metalness: 0, roughness: 0.93 }), null, 'jersey');
  const kmMat = bend(new THREE.MeshStandardMaterial({ vertexColors: true, metalness: 0, roughness: 0.55 }), null, 'kmpost');
  const AMBER = new THREE.Color(1.0, 0.55, 0.06), WHITE = new THREE.Color(0.95, 0.95, 0.92);
  const strip = (m) => {
    m.frustumCulled = false;
    m.position.z = -AHEAD;
    scene.add(m);
    strips.push(m);
    return m;
  };

  // W-beam
  strip(new THREE.Mesh(beamStrip(), galv));
  // posts and reflectors: only from 250 m behind to 650 m ahead of the camera (they vanish into the beam further out)
  const zFrom = TOUCH ? AHEAD - 250 : AHEAD - 650, zTo = AHEAD + 250;
  const zs = [];
  for (let z = Math.ceil(zFrom / POST_DZ) * POST_DZ; z <= zTo; z += POST_DZ) zs.push(z);
  const posts = strip(new THREE.InstancedMesh(postGeo(), galv, zs.length * 4));
  const nRefl = RUNS.length * Math.ceil(zs.length / 3);
  const refls = strip(new THREE.InstancedMesh(reflGeo(), refl, nRefl));
  const M = new THREE.Matrix4(), Q = new THREE.Quaternion(), V = new THREE.Vector3(), S = new THREE.Vector3(1, 1, 1), S2 = new THREE.Vector3(), UP = new THREE.Vector3(0, 1, 0);
  let ip = 0, ir = 0;
  RUNS.forEach((r, ri) => {
    Q.setFromAxisAngle(UP, r.f > 0 ? 0 : Math.PI);
    zs.forEach((z, k) => {
      posts.setMatrixAt(ip++, M.compose(V.set(r.x, 0, z), Q, S));
      if (Math.round(z / POST_DZ) % 3 === 0) {
        refls.setMatrixAt(ir, M.compose(V.set(r.x + r.f * POST_X, POST_TOP + 0.06, z), Q, S));
        refls.setColorAt(ir++, ri === 1 || ri === 2 ? AMBER : WHITE);
      }
    });
  });
  refls.count = ir;
  // right-of-way fence
  strip(new THREE.Mesh(fenceStrip(), fenceMat)).renderOrder = 1;
  const fzs = [];
  for (let z = Math.ceil(zFrom / FENCE_DZ) * FENCE_DZ; z <= zTo; z += FENCE_DZ) fzs.push(z);
  const fposts = strip(new THREE.InstancedMesh(fencePostGeo(), fencePostMat, fzs.length * 2));
  let fi = 0;
  for (const s of [-1, 1]) {
    Q.setFromAxisAngle(UP, s > 0 ? 0 : Math.PI);
    for (const z of fzs) fposts.setMatrixAt(fi++, M.compose(V.set(s * FENCE_X, 0, z), Q, S));
  }

  // end terminals (4 shapes: lead/trail × into ±z for a +x run; runs on the other side turn them round), windowed
  const termShapes = [];
  for (const lead of [true, false])
    for (const dz of [1, -1]) {
      const m = new THREE.InstancedMesh(terminalGeo(lead, dz), galvT, 12);
      m.frustumCulled = false;
      m.count = 0;
      m.visible = false;
      scene.add(m);
      termShapes.push({ lead, dz, m });
    }
  // New-Jersey median barrier over the river bridges
  const jersey = RIVERS.map((rv) => {
    const zA = kmToZ(rv.from) + 6, zB = kmToZ(rv.to) - 6;
    const m = new THREE.Mesh(jerseyGeo(zA, zB), njMat);
    m.frustumCulled = false;
    m.visible = false;
    scene.add(m);
    return { m, zA, zB };
  });
  // km posts (every km, both verges, under the plates road.js hangs at 1.28 m) and mid-km delineators
  const kmPosts = new THREE.InstancedMesh(kmPostGeo(), kmMat, 64);
  const kmRefl = new THREE.InstancedMesh(reflGeo(), reflW, 64);
  for (const m of [kmPosts, kmRefl]) {
    m.frustumCulled = false;
    m.count = 0;
    scene.add(m);
  }

  let open = routeOpenings(world), haveRoad = !!world.road, lastSnap = null;
  const api = {
    strips,
    update(camZ) {
      const snap = Math.round(camZ / SNAP) * SNAP;
      if (!haveRoad && world.road) {
        open = routeOpenings(world); // small bridges come with the real road profile
        haveRoad = true;
        lastSnap = null;
      }
      if (snap === lastSnap) return;
      lastSnap = snap;
      const zHi = snap - AHEAD + LEN / 2 + SNAP_PAD, zLo = snap - AHEAD - LEN / 2 - SNAP_PAD;
      fillGaps(railGaps, open.rail, zHi, zLo);
      fillGaps(fenceGaps, open.fence, zHi, zLo);
      // terminals within ~1.3 km ahead and 300 m behind
      for (const t of termShapes) t.m.count = 0;
      for (const t of open.term) {
        if (t.z > camZ + 300 || t.z < camZ - 1300) continue;
        const r = RUNS[t.run], dz = t.into * r.f; // (a run facing -x is the +x shape turned round)
        const sh = termShapes.find((s) => s.lead === t.lead && s.dz === dz);
        if (sh.m.count >= 12) continue;
        Q.setFromAxisAngle(UP, r.f > 0 ? 0 : Math.PI);
        sh.m.setMatrixAt(sh.m.count++, M.compose(V.set(r.x, 0, t.z), Q, S));
      }
      for (const t of termShapes) {
        t.m.visible = t.m.count > 0;
        t.m.instanceMatrix.needsUpdate = true;
      }
      for (const j of jersey) j.m.visible = j.zB < camZ + 300 && j.zA > camZ - 1600;
      // km and delineator posts in the window
      let n = 0;
      const k0 = Math.floor(-(camZ + 250) / KM), k1 = Math.ceil(-(camZ - 1000) / KM);
      for (let k = Math.max(1, k0); k <= k1 && n < 60; k++)
        for (const [dzk, h] of [[0, 1.16], [-KM / 2, 1.0]])
          for (const s of [-1, 1]) {
            const z = -k * KM + dzk, x = s * (RAIL_X + 0.7);
            if (restBlocked(x, z, 0.5) || open.rail[s < 0 ? 0 : 3].some(([a, b]) => z < a + 2 && z > b - 2 && a - b < 60)) continue; // (not in a ramp mouth)
            Q.setFromAxisAngle(UP, 0);
            kmPosts.setMatrixAt(n, M.compose(V.set(x, 0, z), Q, S2.set(1, h, 1)));
            // reflector on the face the traffic of that side sees
            kmRefl.setMatrixAt(n, M.compose(V.set(x, h - 0.2, z - s * 0.072), Q, S));
            kmRefl.setColorAt(n, s < 0 ? WHITE : AMBER);
            n++;
          }
      kmPosts.count = kmRefl.count = n;
      kmPosts.instanceMatrix.needsUpdate = kmRefl.instanceMatrix.needsUpdate = true;
      if (kmRefl.instanceColor) kmRefl.instanceColor.needsUpdate = true;
    },
    // reflectors light up in headlights (night, fog, dusk); by day they are just coloured plastic
    setWeather(key) {
      const k = { day: 0.8, sunset: 1.05, fog: 1.25, night: 2.4 }[key] ?? 0.8;
      refl.color.setScalar(k);
      reflW.color.setScalar(k);
    },
  };
  if (world.weatherKey) api.setWeather(world.weatherKey);
  return api;
}
