// Realistic roadside vegetation for the M-2: safeda (eucalyptus) and poplar rows, shisham, neem, kikar (acacia),
// chir pine and wild-olive scrub on the Salt Range, and the pink/white/red oleander hedge in the median.
//
// Every species is grown procedurally from a seed: tapered, crooked branches wrapped in real bark photos, plus
// alpha-tested leaf cards whose textures are composed at startup from real CC0 leaf scans (public/assets/vegetation).
// Trees are instanced: near trees are full 3D (one draw call per species variant), far trees are camera-facing
// impostors baked from those same 3D trees at startup (one draw call for all), cross-faded with a dither.
// A GLB from models.js (hasGlb/glbAsset: tree_eucalyptus, tree_shisham, tree_acacia, tree_poplar, tree_pine, bush)
// replaces a species when present.
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { bend } from './bend.js';
import * as models from './models.js';
import { hash3, mulberry32 } from './rng.js';

const TOUCH = typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches;
const DIR = '/assets/vegetation/';
const CARD = TOUCH ? 128 : 256; // px of one twig card (each species texture holds 2×2 cards)
const CELL = TOUCH ? 128 : 256; // px of one impostor layer
const LAYERS = 32;
const NEAR = TOUCH ? 80 : 150; // m: full 3D inside, impostors beyond
const NEAR_HEDGE = TOUCH ? 45 : 85;
const FADE = 16; // m of dithered cross-fade between the two
const VARIANTS = TOUCH ? 2 : 3;
const DENS = TOUCH ? 0.65 : 1; // leaf-card density
const TREE_Y = -0.3; // the ground plane sits at -0.35
const HEDGE_Y = 0.27; // top of the median kerb box

// leaf scans: file + bounding boxes of each leaf (petiole at the bottom), found offline from the opacity maps
const LEAVES = {
  narrow: { file: 'leaf_narrow.webp', rects: [[881, 45, 100, 418], [335, 51, 94, 392], [509, 57, 96, 388], [701, 57, 94, 374], [191, 81, 82, 330], [41, 139, 78, 284]] },
  ovate: { file: 'leaf_ovate.webp', rects: [[397, 1, 232, 332], [45, 5, 256, 334], [735, 5, 240, 330], [733, 345, 236, 336], [51, 351, 238, 324], [395, 359, 238, 322], [49, 689, 238, 326], [389, 689, 244, 330], [731, 691, 238, 328]] },
  deltoid: { file: 'leaf_deltoid.webp', rects: [[109, 41, 244, 460], [381, 43, 258, 466], [659, 59, 274, 422], [125, 539, 242, 446], [421, 551, 226, 432], [687, 559, 240, 420]] },
  pinnate: { file: 'leaf_pinnate.webp', rects: [[119, 61, 126, 412], [391, 67, 200, 418], [753, 91, 176, 376], [739, 577, 192, 400], [99, 585, 182, 382], [493, 585, 144, 374]] },
};
const BARKS = ['bark_bluegum', 'bark_brown_02', 'bark_willow', 'pine_bark', 'bark_platanus'];

// ---------------------------------------------------------------- species
// Lengths in metres. levels[0] is the trunk; each further level branches off the previous one:
//   n children between `from`..`to` along the parent, `ang` (rad) away from it, `len` × parent length (× (1 - lenT·t)),
//   radius `r` × parent radius there, `up` = tropism (+ up / − droop), `wobble` = crookedness.
// scan: leaf scan used for the twig cards. leaf: cards on branches of level ≥ `level` (and the outer part of the level below if `prev`), `density` per metre,
//   `size` m, card direction blends the branch with down (`droop`) / up (`rise`) plus `spread` randomness.
const SPECIES = {
  euc: {
    h: 19, glb: ['tree_eucalyptus'], bark: 'bark_bluegum', barkCol: [184, 176, 160, 1.35], scan: 'narrow', tint: [0.38, 0.43, 0.34], sat: 0.3,
    lean: 0.09, sway: 0.45,
    levels: [
      { len: 18.5, r: 0.24, tip: 0.16, segs: 9, wobble: 0.05 },
      { n: [6, 9], from: 0.48, to: 0.97, ang: [0.3, 0.7], len: [0.2, 0.34], lenT: 0.55, r: 0.5, segs: 5, wobble: 0.3, up: 0.05 },
      { n: [3, 4], from: 0.3, to: 1.0, ang: [0.6, 1.2], len: [0.4, 0.65], r: 0.5, segs: 4, wobble: 0.35, up: -0.7 },
    ],
    leaf: { level: 2, prev: true, from: 0.12, density: 2.3, size: [1.6, 2.3], droop: 0.6, rise: 0, spread: 0.35, fold: 0.45 },
  },
  shisham: {
    h: 12, glb: ['tree_shisham'], bark: 'bark_brown_02', barkCol: [104, 92, 80, 1.1], scan: 'ovate', tint: [0.3, 0.4, 0.18], sat: 0.7,
    lean: 0.22, sway: 0.3,
    levels: [
      { len: 3.6, r: 0.3, tip: 0.62, segs: 4, wobble: 0.22 },
      { n: [3, 4], from: 0.82, to: 1.0, ang: [0.35, 0.8], len: [1.9, 2.5], r: 0.72, segs: 6, wobble: 0.4, up: 0.08 },
      { n: [4, 6], from: 0.28, to: 1.0, ang: [0.55, 1.05], len: [0.34, 0.5], lenT: 0.3, r: 0.5, segs: 4, wobble: 0.4, up: 0.12 },
    ],
    leaf: { level: 2, prev: true, from: 0.12, density: 3.0, size: [1.6, 2.2], droop: 0.12, rise: 0.12, spread: 0.65, fold: 0.35 },
  },
  neem: {
    h: 11, glb: ['tree_neem'], bark: 'bark_brown_02', barkCol: [86, 76, 68, 1.1], scan: 'narrow', tint: [0.23, 0.33, 0.14], sat: 0.6,
    lean: 0.1, sway: 0.25,
    levels: [
      { len: 3.0, r: 0.28, tip: 0.65, segs: 3, wobble: 0.12 },
      { n: [4, 6], from: 0.72, to: 1.0, ang: [0.45, 0.95], len: [1.9, 2.4], r: 0.7, segs: 5, wobble: 0.3, up: 0.12 },
      { n: [5, 7], from: 0.2, to: 1.0, ang: [0.5, 1.1], len: [0.34, 0.52], lenT: 0.3, r: 0.5, segs: 3, wobble: 0.3, up: 0.1 },
    ],
    leaf: { level: 2, prev: true, from: 0.08, density: 3.6, size: [1.6, 2.2], droop: 0.06, rise: 0.12, spread: 0.75, fold: 0.3 },
  },
  kikar: {
    h: 7, glb: ['tree_acacia'], bark: 'bark_willow', barkCol: [66, 57, 52, 1.2], scan: 'pinnate', tint: [0.27, 0.33, 0.17], sat: 0.5,
    lean: 0.3, sway: 0.18,
    levels: [
      { len: 2.3, r: 0.2, tip: 0.7, segs: 3, wobble: 0.3 },
      { n: [3, 5], from: 0.7, to: 1.0, ang: [0.85, 1.2], len: [1.9, 2.6], r: 0.7, segs: 5, wobble: 0.35, up: 0.18 },
      { n: [5, 7], from: 0.25, to: 1.0, ang: [0.7, 1.3], len: [0.35, 0.55], r: 0.5, segs: 3, wobble: 0.3, up: 0.2 },
    ],
    leaf: { level: 2, prev: true, from: 0.2, density: 4.2, size: [1.4, 1.9], droop: 0, rise: 0.75, spread: 0.25, fold: 0.15 },
  },
  poplar: {
    h: 20, glb: ['tree_poplar'], bark: 'bark_platanus', barkCol: [170, 168, 158, 1.2], scan: 'deltoid', tint: [0.3, 0.41, 0.18], sat: 0.65,
    lean: 0.04, sway: 0.5,
    levels: [
      { len: 20, r: 0.2, tip: 0.08, segs: 10, wobble: 0.03 },
      { n: [20, 26], from: 0.2, to: 0.98, ang: [0.3, 0.55], len: [0.1, 0.16], lenT: 0.65, r: 0.35, segs: 3, wobble: 0.2, up: 0.3 },
      { n: [2, 3], from: 0.35, to: 1.0, ang: [0.4, 0.8], len: [0.4, 0.6], r: 0.5, segs: 2, wobble: 0.3, up: 0.2 },
    ],
    leaf: { level: 2, prev: true, from: 0.05, density: 5.2, size: [1.2, 1.6], droop: 0, rise: 0.4, spread: 0.5, fold: 0.3 },
  },
  pine: {
    h: 16, glb: ['tree_pine'], bark: 'pine_bark', barkCol: [122, 84, 64, 1.25], scan: null, tint: [0.36, 0.44, 0.2], sat: 1,
    lean: 0.12, sway: 0.35,
    levels: [
      { len: 16.5, r: 0.3, tip: 0.12, segs: 9, wobble: 0.06 },
      { n: [11, 15], from: 0.42, to: 0.97, ang: [1.05, 1.4], len: [0.13, 0.22], lenT: 0.55, r: 0.33, segs: 4, wobble: 0.25, up: 0.4 },
      { n: [3, 5], from: 0.3, to: 1.0, ang: [0.5, 1.0], len: [0.3, 0.5], r: 0.5, segs: 2, wobble: 0.3, up: 0.35 },
    ],
    leaf: { level: 2, prev: true, from: 0.2, density: 5.0, size: [1.4, 2.0], droop: 0, rise: 0.45, spread: 0.4, fold: 0.2 },
  },
  olive: {
    h: 3.5, glb: ['bush', 'tree_olive'], bark: 'bark_willow', barkCol: [118, 112, 102, 1.0], scan: 'narrow', tint: [0.42, 0.46, 0.34], sat: 0.32,
    stems: [2, 4], stemSpread: [0.12, 0.45], sway: 0.12,
    levels: [
      { len: 2.3, r: 0.09, tip: 0.5, segs: 3, wobble: 0.35 },
      { n: [3, 5], from: 0.35, to: 1.0, ang: [0.4, 0.9], len: [0.55, 0.85], r: 0.6, segs: 3, wobble: 0.35, up: 0.15 },
    ],
    leaf: { level: 1, prev: true, from: 0.1, density: 5.5, size: [0.9, 1.25], droop: 0, rise: 0.2, spread: 0.7, fold: 0.3 },
  },
  oleander: {
    h: 1.9, glb: ['bush_oleander', 'oleander'], bark: 'bark_brown_02', barkCol: [92, 88, 66, 0.9], scan: 'narrow', tint: [0.19, 0.31, 0.13], sat: 0.7,
    stems: [8, 11], stemSpread: [0.12, 0.85], sway: 0.06, variants: 3, vw: [0.55, 0.25, 0.2], near: NEAR_HEDGE,
    levels: [
      { len: 1.75, r: 0.022, tip: 0.5, segs: 3, wobble: 0.3, up: 0.1 },
      { n: [1, 2], from: 0.45, to: 0.85, ang: [0.3, 0.6], len: [0.35, 0.5], r: 0.7, segs: 2, wobble: 0.3, up: 0.2 },
    ],
    leaf: { level: 0, from: 0.06, density: 8, size: [0.55, 0.8], droop: 0, rise: 0.35, spread: 0.65, fold: 0.35, flowers: true },
  },
};
const KINDS = Object.keys(SPECIES);

// ---------------------------------------------------------------- image loading (starts at import)
const IMG = {};
const loaded = Promise.all(
  [...Object.values(LEAVES).map((l) => l.file), ...BARKS.map((b) => b + '.jpg')].map(
    (f) => new Promise((res) => {
      const im = new Image();
      im.onload = () => ((IMG[f] = im), res());
      im.onerror = () => (console.warn('[trees] could not load ' + f), res());
      im.src = DIR + f;
    }),
  ),
);

// ---------------------------------------------------------------- twig-card textures (canvas, from real leaf scans)
const lum = (r, g, b) => 0.3 * r + 0.59 * g + 0.11 * b;

// Leaf atlas recoloured to the species: [normal, shaded (inner), pale (underside)] versions
function gradedLeaves(set, tint, sat) {
  const meta = LEAVES[set];
  const img = meta && IMG[meta.file];
  if (!img) return null;
  const k = Math.min(1, (CARD * 2) / Math.max(img.width, img.height));
  const w = Math.round(img.width * k), h = Math.round(img.height * k);
  const c0 = document.createElement('canvas');
  c0.width = w;
  c0.height = h;
  const g0 = c0.getContext('2d', { willReadFrequently: true });
  g0.drawImage(img, 0, 0, w, h);
  const src = g0.getImageData(0, 0, w, h).data;
  let sum = 0, n = 0;
  for (let i = 0; i < src.length; i += 4) if (src[i + 3] > 200) (sum += lum(src[i], src[i + 1], src[i + 2])), n++;
  const mL = sum / Math.max(n, 1) || 128;
  const shades = [[1, 1, 0], [0.6, 0.95, 0], [1.3, 0.45, 0.25]].map(([gain, sm, grey]) => {
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    const g = c.getContext('2d');
    const id = g.createImageData(w, h);
    const d = id.data;
    const s = sat * sm;
    for (let i = 0; i < src.length; i += 4) {
      const L = lum(src[i], src[i + 1], src[i + 2]);
      const f = (gain * 255) / mL;
      for (let ch = 0; ch < 3; ch++) {
        const v = (L + (src[i + ch] - L) * s) * f * tint[ch];
        d[i + ch] = v + (L * f * 0.62 - v) * grey;
      }
      d[i + 3] = src[i + 3];
    }
    g.putImageData(id, 0, 0);
    return c;
  });
  return { shades, rects: meta.rects.map((r) => r.map((v) => v * k)) };
}

// quadratic stem from (x0,y0) to (x1,y1) bowed sideways by `bow`; at(t) → point + direction angle (0 = up)
function stem(x0, y0, x1, y1, bow) {
  const mx = (x0 + x1) / 2 + (y1 - y0) * bow, my = (y0 + y1) / 2 - (x1 - x0) * bow;
  return {
    x0, y0, x1, y1, mx, my,
    at(t) {
      const u = 1 - t;
      const x = u * u * x0 + 2 * u * t * mx + t * t * x1, y = u * u * y0 + 2 * u * t * my + t * t * y1;
      const dx = 2 * u * (mx - x0) + 2 * t * (x1 - mx), dy = 2 * u * (my - y0) + 2 * t * (y1 - my);
      return { x, y, a: Math.atan2(dx, -dy) };
    },
  };
}
function drawStem(g, s, w, col) {
  g.strokeStyle = col;
  g.lineWidth = w;
  g.lineCap = 'round';
  g.beginPath();
  g.moveTo(s.x0, s.y0);
  g.quadraticCurveTo(s.mx, s.my, s.x1, s.y1);
  g.stroke();
}
// a branch from point p at angle a (canvas, 0 = up) of length len
const sprout = (p, a, len, bow = 0) => stem(p.x, p.y, p.x + Math.sin(a) * len, p.y - Math.cos(a) * len, bow);

class TwigPainter {
  constructor(g, A, rnd) {
    this.g = g;
    this.A = A;
    this.rnd = rnd;
    this.q = [];
  }
  // queue one leaf: petiole at (x,y), pointing at angle a, length len; shade 0 normal / 1 dark / 2 pale
  leaf(x, y, a, len, shade = 0) {
    this.q.push([x, y, a, len, shade, (this.rnd() * 97) | 0, this.rnd() < 0.5]);
  }
  shadeRnd(dark = 0.25, pale = 0.12) {
    const v = this.rnd();
    return v < dark ? 1 : v < dark + pale ? 2 : 0;
  }
  flush() {
    const { g, A } = this;
    if (!A) return;
    this.q.sort((a, b) => (a[4] === 1 ? -1 : 0) - (b[4] === 1 ? -1 : 0));
    for (const [x, y, a, len, shade, ri, flip] of this.q) {
      const r = A.rects[ri % A.rects.length];
      const sc = len / r[3];
      g.save();
      g.translate(x, y);
      g.rotate(a);
      if (flip) g.scale(-1, 1);
      g.drawImage(A.shades[shade], r[0], r[1], r[2], r[3], (-r[2] * sc) / 2, -r[3] * sc, r[2] * sc, r[3] * sc);
      g.restore();
    }
    this.q.length = 0;
  }
}

const TWIGS = {
  // drooping spray of long narrow leaves
  euc(P, S, rnd) {
    const main = stem(S * 0.5, S, S * (0.5 + (rnd() - 0.5) * 0.25), S * 0.05, (rnd() - 0.5) * 0.25);
    const stems = [main];
    for (const [t, sg] of [[0.3, -1], [0.5, 1], [0.68, -1]]) stems.push(sprout(main.at(t), main.at(t).a + sg * (0.45 + rnd() * 0.35), S * (0.32 + rnd() * 0.14), (rnd() - 0.5) * 0.3));
    for (const s of stems) drawStem(P.g, s, s === main ? S * 0.011 : S * 0.007, '#7b5a4a');
    for (const s of stems) {
      let side = 1;
      for (let t = 0.14; t <= 1.001; t += 0.1 + rnd() * 0.05) {
        const p = s.at(t);
        side = -side;
        const tip = t > 0.95;
        P.leaf(p.x, p.y, p.a + (tip ? 0 : side * (0.25 + rnd() * 0.45)), S * (0.3 + rnd() * 0.13) * (1 - t * 0.25), P.shadeRnd());
      }
    }
  },
  // shisham: zig-zag twig with pinnate leaves of 3-5 broad alternate leaflets
  shisham(P, S, rnd) {
    const main = stem(S * 0.5, S, S * (0.5 + (rnd() - 0.5) * 0.2), S * 0.18, (rnd() - 0.5) * 0.2);
    drawStem(P.g, main, S * 0.012, '#5e4a3a');
    const nodes = [0.22, 0.42, 0.62, 0.82, 1];
    nodes.forEach((t, i) => {
      const p = main.at(t);
      const a = t === 1 ? p.a : p.a + (i % 2 ? 1 : -1) * (0.55 + rnd() * 0.4);
      const r = sprout(p, a, S * (0.3 + rnd() * 0.1), (rnd() - 0.5) * 0.2);
      drawStem(P.g, r, S * 0.006, '#6a6a3a');
      const n = 3 + ((rnd() * 3) | 0);
      for (let k = 0; k < n; k++) {
        const tt = 0.3 + (0.62 * k) / n, q = r.at(tt);
        P.leaf(q.x, q.y, q.a + (k % 2 ? 1 : -1) * (0.7 + rnd() * 0.35), S * (0.13 + rnd() * 0.05), P.shadeRnd(0.2, 0.12));
      }
      const q = r.at(1);
      P.leaf(q.x, q.y, q.a, S * (0.15 + rnd() * 0.04), P.shadeRnd(0.2, 0.1));
    });
  },
  // neem: pinnate leaves of many narrow leaflets radiating from the twig tip
  neem(P, S, rnd) {
    const main = stem(S * 0.5, S, S * (0.5 + (rnd() - 0.5) * 0.15), S * 0.55, (rnd() - 0.5) * 0.2);
    drawStem(P.g, main, S * 0.013, '#5b4c40');
    const tip = main.at(1);
    const n = 6 + ((rnd() * 3) | 0);
    for (let k = 0; k < n; k++) {
      const a = tip.a - 1.35 + (2.7 * (k + 0.5)) / n + (rnd() - 0.5) * 0.2;
      const r = sprout(tip, a, S * (0.36 + rnd() * 0.1), (rnd() - 0.5) * 0.3);
      drawStem(P.g, r, S * 0.005, '#5f6b35');
      const m = 4 + ((rnd() * 3) | 0);
      for (let j = 0; j < m; j++) {
        const q = r.at(0.2 + (0.75 * j) / m);
        for (const sg of [-1, 1]) P.leaf(q.x, q.y, q.a + sg * (0.8 + rnd() * 0.35), S * (0.1 + rnd() * 0.035), P.shadeRnd(0.25, 0.08));
      }
      const q = r.at(1);
      P.leaf(q.x, q.y, q.a, S * 0.11, 0);
    }
  },
  // kikar: thin zig-zag twigs, fine pinnate sprigs, white thorns, sometimes yellow flower balls
  kikar(P, S, rnd, cell) {
    const g = P.g;
    const stems = [];
    for (let k = 0; k < 3; k++) stems.push(stem(S * 0.5, S, S * (0.5 + (k - 1) * (0.22 + rnd() * 0.1)), S * (0.08 + rnd() * 0.12), (rnd() - 0.5) * 0.3));
    for (const s of stems) drawStem(g, s, S * 0.008, '#3d302a');
    const balls = [];
    for (const s of stems) {
      for (let t = 0.12; t <= 1; t += 0.075 + rnd() * 0.03) {
        const p = s.at(t);
        g.strokeStyle = '#e9e3d6';
        g.lineWidth = Math.max(1, S * 0.004);
        g.beginPath();
        for (const sg of [-1, 1]) {
          g.moveTo(p.x, p.y);
          g.lineTo(p.x + Math.sin(p.a + sg * 1.1) * S * 0.035, p.y - Math.cos(p.a + sg * 1.1) * S * 0.035);
        }
        g.stroke();
        for (const sg of [-1, 1]) if (rnd() < 0.9) P.leaf(p.x, p.y, p.a + sg * (0.55 + rnd() * 0.5), S * (0.11 + rnd() * 0.05), P.shadeRnd(0.3, 0.05));
        if (cell === 3 && rnd() < 0.2) balls.push([p.x + (rnd() - 0.5) * S * 0.1, p.y - S * 0.04]);
      }
    }
    P.flush();
    for (const [x, y] of balls) {
      g.fillStyle = '#e8b81c';
      g.beginPath();
      g.arc(x, y, S * 0.02, 0, Math.PI * 2);
      g.fill();
      g.fillStyle = '#f6d64a';
      g.beginPath();
      g.arc(x - S * 0.005, y - S * 0.005, S * 0.012, 0, Math.PI * 2);
      g.fill();
    }
  },
  // poplar: heart/deltoid leaves on long stalks, pale undersides showing
  poplar(P, S, rnd) {
    const main = stem(S * 0.5, S, S * (0.5 + (rnd() - 0.5) * 0.2), S * 0.08, (rnd() - 0.5) * 0.15);
    const side = sprout(main.at(0.45), main.at(0.45).a + (rnd() < 0.5 ? -1 : 1) * (0.5 + rnd() * 0.3), S * 0.35, 0.1);
    for (const s of [main, side]) drawStem(P.g, s, S * 0.01, '#6b6a52');
    for (const s of [main, side]) {
      let sg = 1;
      for (let t = 0.15; t <= 1.001; t += 0.12 + rnd() * 0.06) {
        const p = s.at(t);
        sg = -sg;
        const a = p.a + sg * (0.5 + rnd() * 0.7);
        const pet = sprout(p, a, S * (0.05 + rnd() * 0.05));
        drawStem(P.g, pet, S * 0.004, '#8a8a50');
        const q = pet.at(1);
        P.leaf(q.x, q.y, a + (rnd() - 0.5) * 0.5, S * (0.2 + rnd() * 0.07), P.shadeRnd(0.22, 0.25));
      }
    }
  },
  // chir pine: brush-like tufts of long needles at the twig tips
  pine(P, S, rnd) {
    const g = P.g;
    const main = stem(S * 0.5, S, S * (0.5 + (rnd() - 0.5) * 0.15), S * 0.42, (rnd() - 0.5) * 0.2);
    const tips = [main.at(1)];
    const twigs = [main];
    for (const sg of [-1, 1]) {
      const p = main.at(0.35 + rnd() * 0.25);
      const s2 = sprout(p, p.a + sg * (0.55 + rnd() * 0.35), S * (0.2 + rnd() * 0.08), 0.1 * sg);
      twigs.push(s2);
      tips.push(s2.at(1));
    }
    for (const t of twigs) drawStem(g, t, t === main ? S * 0.024 : S * 0.016, '#6b4634');
    g.lineCap = 'round';
    const needles = [];
    for (const tip of tips) {
      const n = tip === tips[0] ? 110 : 75;
      for (let k = 0; k < n; k++) {
        const gs = (rnd() + rnd() + rnd() - 1.5) * 0.9; // ~gaussian spread around the twig direction
        const a = tip.a + gs;
        const L = S * (0.24 + rnd() * 0.17) * (tip === tips[0] ? 1 : 0.85);
        const back = L * (0.05 + rnd() * 0.25);
        const bx = tip.x - Math.sin(tip.a) * back, by = tip.y + Math.cos(tip.a) * back;
        needles.push([rnd(), bx, by, a, L]);
      }
    }
    needles.sort((a, b) => a[0] - b[0]); // dark (inner) needles first
    for (const [v, bx, by, a, L] of needles) {
      const ex = bx + Math.sin(a) * L, ey = by - Math.cos(a) * L;
      const sag = L * 0.12 * Math.abs(Math.sin(a));
      g.strokeStyle = `rgb(${(44 + v * 70) | 0},${(66 + v * 66) | 0},${(26 + v * 28) | 0})`;
      g.lineWidth = Math.max(1, S * 0.0075);
      g.beginPath();
      g.moveTo(bx, by);
      g.quadraticCurveTo(bx + Math.sin(a) * L * 0.55, by - Math.cos(a) * L * 0.55, ex, ey + sag);
      g.stroke();
    }
  },
  // wild olive: small narrow grey-green leaves in opposite pairs, silvery undersides
  olive(P, S, rnd) {
    const stems = [stem(S * 0.5, S, S * (0.38 + rnd() * 0.1), S * 0.08, 0.1), stem(S * 0.5, S, S * (0.62 + rnd() * 0.12), S * 0.15, -0.12)];
    for (const s of stems) drawStem(P.g, s, S * 0.008, '#6d6458');
    for (const s of stems) {
      for (let t = 0.15; t <= 1.001; t += 0.08 + rnd() * 0.03) {
        const p = s.at(t);
        for (const sg of [-1, 1]) P.leaf(p.x, p.y, p.a + sg * (0.35 + rnd() * 0.35), S * (0.13 + rnd() * 0.06), P.shadeRnd(0.2, 0.3));
      }
    }
  },
  // oleander: whorls of three long dark leaves; cells 1-3 carry pink / white / red flower clusters
  oleander(P, S, rnd, cell) {
    const g = P.g;
    const top = cell ? S * 0.3 : S * 0.08;
    const main = stem(S * 0.5, S, S * (0.5 + (rnd() - 0.5) * 0.12), top, (rnd() - 0.5) * 0.12);
    drawStem(g, main, S * 0.012, '#5f6a3a');
    for (const t of cell ? [0.25, 0.55, 0.85] : [0.2, 0.45, 0.7, 0.92]) {
      const p = main.at(t);
      for (const off of [-0.55, 0.5, (rnd() - 0.5) * 0.3]) P.leaf(p.x, p.y, p.a + off + (rnd() - 0.5) * 0.3, S * (0.34 + rnd() * 0.12) * (1 - t * 0.25), P.shadeRnd(0.3, 0.05));
    }
    if (!cell) return;
    P.flush();
    const pal = [null, ['#ea8cb8', '#f4a9ca', '#dc6aa0', '#b8457c'], ['#f8f5f0', '#efeae2', '#fdfbf7', '#d9cfc2'], ['#d23d62', '#e0577a', '#bf2f55', '#8f1f3d']][cell];
    const cx = main.x1, cy = main.y1 - S * 0.06;
    const fl = [];
    for (let k = 0; k < 8; k++) {
      const a = rnd() * Math.PI * 2, d = Math.sqrt(rnd()) * S * 0.17;
      fl.push([cx + Math.cos(a) * d, cy + Math.sin(a) * d * 0.75, S * (0.055 + rnd() * 0.02)]);
    }
    fl.sort((a, b) => a[1] - b[1]);
    for (let k = 0; k < 4; k++) {
      const x = cx + (rnd() - 0.5) * S * 0.3, y = cy + (rnd() - 0.5) * S * 0.2;
      g.fillStyle = pal[3];
      g.beginPath();
      g.ellipse(x, y, S * 0.012, S * 0.024, rnd() * 3, 0, Math.PI * 2);
      g.fill();
    }
    for (const [x, y, rf] of fl) {
      const rot = rnd() * Math.PI;
      for (let p = 0; p < 5; p++) {
        const a = rot + (p * Math.PI * 2) / 5;
        g.save();
        g.translate(x + Math.cos(a) * rf * 0.48, y + Math.sin(a) * rf * 0.48);
        g.rotate(a + 0.35);
        const gr = g.createRadialGradient(-rf * 0.3, 0, 0, 0, 0, rf * 0.6);
        gr.addColorStop(0, pal[2]);
        gr.addColorStop(1, pal[rnd() < 0.5 ? 0 : 1]);
        g.fillStyle = gr;
        g.beginPath();
        g.ellipse(0, 0, rf * 0.56, rf * 0.38, 0, 0, Math.PI * 2);
        g.fill();
        g.restore();
      }
      g.fillStyle = pal[3];
      g.beginPath();
      g.arc(x, y, rf * 0.14, 0, Math.PI * 2);
      g.fill();
    }
  },
};

// 2×2 twig cards for one species → DataTexture (transparent texels keep the leaf colour: no dark mip halos)
function twigTexture(kind, spec) {
  const S = CARD, W = S * 2;
  const c = document.createElement('canvas');
  c.width = c.height = W;
  const g = c.getContext('2d', { willReadFrequently: true });
  const A = spec.scan ? gradedLeaves(spec.scan, spec.tint, spec.sat) : null;
  const rnd = mulberry32(KINDS.indexOf(kind) * 7919 + 17);
  for (let cell = 0; cell < 4; cell++) {
    g.save();
    g.translate((cell % 2) * S, ((cell / 2) | 0) * S);
    g.beginPath();
    g.rect(0, 0, S, S);
    g.clip();
    const P = new TwigPainter(g, A, rnd);
    if (spec.scan && !A) {
      // scan missing: plain painted leaves
      P.A = null;
      P.leaf = (x, y, a, len) => {
        g.save();
        g.translate(x, y);
        g.rotate(a);
        g.fillStyle = `rgb(${spec.tint.map((v) => (v * 255 * (0.7 + rnd() * 0.5)) | 0).join(',')})`;
        g.beginPath();
        g.ellipse(0, -len / 2, len * 0.18, len / 2, 0, 0, Math.PI * 2);
        g.fill();
        g.restore();
      };
    }
    TWIGS[kind](P, S, rnd, cell);
    P.flush();
    g.restore();
  }
  const id = g.getImageData(0, 0, W, W);
  const d = id.data;
  let r = 0, gg = 0, b = 0, n = 0;
  for (let i = 0; i < d.length; i += 4) if (d[i + 3] > 128) (r += d[i]), (gg += d[i + 1]), (b += d[i + 2]), n++;
  n = Math.max(n, 1);
  const mean = [r / n, gg / n, b / n];
  for (let i = 0; i < d.length; i += 4) if (d[i + 3] < 24) (d[i] = mean[0]), (d[i + 1] = mean[1]), (d[i + 2] = mean[2]);
  const tex = new THREE.DataTexture(new Uint8Array(d.buffer), W, W, THREE.RGBAFormat);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.generateMipmaps = true;
  tex.anisotropy = 4;
  tex.needsUpdate = true;
  return { tex, mean: new THREE.Color().setRGB(mean[0] / 255, mean[1] / 255, mean[2] / 255, THREE.SRGBColorSpace) };
}

// bark photo recoloured to the species (mean colour col[0..2] sRGB, detail contrast col[3])
function barkTexture(name, col) {
  const img = IMG[name + '.jpg'];
  let t;
  if (img) {
    const c = document.createElement('canvas');
    c.width = img.width;
    c.height = img.height;
    const g = c.getContext('2d', { willReadFrequently: true });
    g.drawImage(img, 0, 0);
    const id = g.getImageData(0, 0, c.width, c.height), d = id.data;
    let sum = 0;
    for (let i = 0; i < d.length; i += 4) sum += lum(d[i], d[i + 1], d[i + 2]);
    const mL = sum / (d.length / 4) || 1;
    for (let i = 0; i < d.length; i += 4) {
      const L = lum(d[i], d[i + 1], d[i + 2]), k = Math.max(0, 1 + (L / mL - 1) * col[3]);
      for (let ch = 0; ch < 3; ch++) d[i + ch] = col[ch] * k + (d[i + ch] - L) * 0.25;
    }
    g.putImageData(id, 0, 0);
    t = new THREE.CanvasTexture(c);
  } else t = new THREE.DataTexture(new Uint8Array([...col.slice(0, 3), 255]), 1, 1);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4;
  t.needsUpdate = true;
  return t;
}

// ---------------------------------------------------------------- procedural tree geometry
const V3 = THREE.Vector3;
function basis(d) {
  const a = Math.abs(d.y) < 0.95 ? new V3(0, 1, 0) : new V3(1, 0, 0);
  const u = new V3().crossVectors(d, a).normalize();
  return [u, new V3().crossVectors(d, u).normalize()];
}
const rr = (rnd, [a, b]) => a + rnd() * (b - a);

function sampleBranch(b, t) {
  const f = Math.min(t, 0.9999) * (b.pts.length - 1), i = Math.floor(f), w = f - i;
  return { p: b.pts[i].clone().lerp(b.pts[i + 1], w), d: b.dirs[i + 1].clone(), r: b.rad[i] + (b.rad[i + 1] - b.rad[i]) * w };
}

function grow(spec, rnd) {
  const out = [];
  const branch = (level, start, dir, len, r0) => {
    const L = spec.levels[level];
    const segs = L.segs;
    const pts = [start.clone()], rad = [r0], dirs = [dir.clone()];
    const d = dir.clone(), p = start.clone();
    const rTip = r0 * (L.tip ?? 0.3);
    for (let i = 1; i <= segs; i++) {
      const t = i / segs;
      d.x += (rnd() - 0.5) * L.wobble;
      d.y += (rnd() - 0.5) * L.wobble * 0.4 + (L.up || 0) / segs;
      d.z += (rnd() - 0.5) * L.wobble;
      d.normalize();
      p.addScaledVector(d, len / segs);
      pts.push(p.clone());
      rad.push(r0 + (rTip - r0) * t);
      dirs.push(d.clone());
    }
    const b = { pts, rad, dirs, level, len };
    out.push(b);
    const C = spec.levels[level + 1];
    if (!C) return;
    const n = C.n[0] + Math.floor(rnd() * (C.n[1] - C.n[0] + 1));
    let az = rnd() * Math.PI * 2;
    for (let k = 0; k < n; k++) {
      const t = C.from + ((C.to - C.from) * (k + 0.5 + (rnd() - 0.5) * 0.7)) / n;
      const s = sampleBranch(b, t);
      az += 2.39996 + (rnd() - 0.5) * 0.7;
      const ang = rr(rnd, C.ang);
      const [u, w] = basis(s.d);
      const cd = s.d.clone().multiplyScalar(Math.cos(ang)).addScaledVector(u, Math.sin(ang) * Math.cos(az)).addScaledVector(w, Math.sin(ang) * Math.sin(az)).normalize();
      const cl = len * rr(rnd, C.len) * (1 - (C.lenT || 0) * t);
      branch(level + 1, s.p, cd, cl, Math.max(s.r * C.r, 0.008));
    }
  };
  const stems = spec.stems ? spec.stems[0] + Math.floor(rnd() * (spec.stems[1] - spec.stems[0] + 1)) : 1;
  for (let k = 0; k < stems; k++) {
    const az = rnd() * Math.PI * 2;
    const tilt = spec.stems ? rr(rnd, spec.stemSpread) : rnd() * (spec.lean || 0);
    const dir = new V3(Math.sin(tilt) * Math.cos(az), Math.cos(tilt), Math.sin(tilt) * Math.sin(az));
    const L0 = spec.levels[0];
    const off = spec.stems ? 0.06 : 0;
    branch(0, new V3(Math.cos(az) * off, 0, Math.sin(az) * off), dir, L0.len * (spec.stems ? 0.7 + rnd() * 0.45 : 0.9 + rnd() * 0.2), L0.r * (spec.stems ? 0.8 + rnd() * 0.4 : 1));
  }
  return out;
}

class Arrays {
  constructor() {
    this.p = [];
    this.n = [];
    this.uv = [];
    this.c = [];
    this.i = [];
  }
  get count() {
    return this.p.length / 3;
  }
  v(p, n, u, v, c) {
    this.p.push(p.x, p.y, p.z);
    this.n.push(n.x, n.y, n.z);
    this.uv.push(u, v);
    this.c.push(c, c, c);
  }
}

function tube(A, b, sides, shade) {
  const pts = b.pts.slice(), rad = b.rad.slice(), dirs = b.dirs.slice();
  if (b.level === 0) {
    // root flare + a stub below ground so trunks never float on uneven terrain
    pts.unshift(pts[0].clone().add(new V3(0, -1, 0)));
    rad.unshift(rad[0] * 1.3);
    dirs.unshift(new V3(0, 1, 0));
    rad[1] *= 1.3;
  }
  const n = pts.length;
  let [u] = basis(dirs[Math.min(1, n - 1)]);
  const base = A.count;
  const circ = Math.PI * 2 * rad[Math.min(1, n - 1)];
  let along = 0;
  const _n = new V3(), _p = new V3();
  for (let i = 0; i < n; i++) {
    if (i) along += pts[i].distanceTo(pts[i - 1]);
    const d = i === 0 ? dirs[Math.min(1, n - 1)] : i < n - 1 ? dirs[i].clone().add(dirs[i + 1]).normalize() : dirs[i];
    u = u.clone().addScaledVector(d, -u.dot(d));
    if (u.lengthSq() < 1e-6) [u] = basis(d);
    u.normalize();
    const w = new V3().crossVectors(d, u);
    const c = shade * (b.level === 0 && pts[i].y < 0.6 ? 0.88 : 1);
    for (let s = 0; s <= sides; s++) {
      const a = (s / sides) * Math.PI * 2;
      _n.copy(u).multiplyScalar(Math.cos(a)).addScaledVector(w, Math.sin(a));
      _p.copy(pts[i]).addScaledVector(_n, rad[i]);
      A.v(_p, _n, s / sides, along / Math.max(circ, 0.05), c);
    }
  }
  for (let i = 0; i < n - 1; i++) {
    for (let s = 0; s < sides; s++) {
      const a = base + i * (sides + 1) + s, b2 = a + sides + 1;
      A.i.push(a, a + 1, b2, a + 1, b2 + 1, b2);
    }
  }
}

// Builds one variant: geometry with group 0 = bark, group 1 = leaf cards; plus its bounds
function buildTree(kind, spec, seed, variant) {
  const rnd = mulberry32(seed);
  const branches = grow(spec, rnd);
  const bark = new Arrays();
  const LF = spec.leaf;
  for (const b of branches) {
    if (b.rad[0] < 0.012 && b.level > 0 && kind !== 'oleander') continue; // twigs hidden by leaves
    const sides = b.level === 0 ? (TOUCH ? 6 : 8) : b.level === 1 ? (TOUCH ? 4 : 5) : 3;
    tube(bark, b, sides, b.level === 0 ? 1 : 0.92);
  }
  // ---- leaf cards
  const cards = [];
  const flowerCell = [1, 2, 3][variant % 3];
  for (const b of branches) {
    const tipLevel = b.level >= LF.level;
    if (!tipLevel && !(LF.prev && b.level === LF.level - 1)) continue;
    const from = tipLevel ? LF.from : 0.7;
    const n = Math.max(1, Math.round(b.len * (1 - from) * LF.density * DENS * (tipLevel ? 1 : 0.45)));
    for (let k = 0; k < n; k++) {
      const t = from + (1 - from) * Math.min(1, (k + 0.3 + rnd() * 0.7) / n);
      const s = sampleBranch(b, t);
      const up = s.d.clone().multiplyScalar(1 - LF.droop - LF.rise);
      up.y += LF.rise - LF.droop;
      up.x += (rnd() - 0.5) * 2 * LF.spread;
      up.y += (rnd() - 0.5) * 2 * LF.spread * 0.6;
      up.z += (rnd() - 0.5) * 2 * LF.spread;
      if (up.lengthSq() < 1e-4) up.set(0, 1, 0);
      up.normalize();
      const size = rr(rnd, LF.size) * (kind === 'oleander' ? 1 : 0.85 + 0.3 * (1 - t * 0.4));
      let cell = (rnd() * (kind === 'oleander' ? 1 : 4)) | 0;
      // sparse blooms: the real M-2 median oleander reads mostly green with scattered flower clusters
      if (LF.flowers && t > 0.9 && rnd() < 0.015) cell = flowerCell;
      cards.push({ p: s.p, up, size, cell });
    }
    if (LF.flowers && tipLevel && rnd() < 0.04) {
      const s = sampleBranch(b, 1);
      for (let k = 0; k < 1; k++) {
        const up = s.d.clone().add(new V3((rnd() - 0.5) * 0.8, 0.6, (rnd() - 0.5) * 0.8)).normalize();
        cards.push({ p: s.p.clone().addScaledVector(up, -0.15), up, size: rr(rnd, LF.size) * 0.9, cell: flowerCell });
      }
    }
  }
  // crown ellipsoid (for soft "volume" normals and ambient occlusion)
  const box = new THREE.Box3();
  for (const c of cards) box.expandByPoint(c.p.clone().addScaledVector(c.up, c.size * 0.5));
  const cc = box.getCenter(new V3()), ext = box.getSize(new V3()).multiplyScalar(0.5).max(new V3(0.3, 0.3, 0.3));
  const leaves = new Arrays();
  const inset = 0.004;
  const _side = new V3(), _nrm = new V3(), _o = new V3(), _q = new V3(), _e = new V3();
  for (const c of cards) {
    const [u0, w0] = basis(c.up);
    const az = rnd() * Math.PI * 2;
    _side.copy(u0).multiplyScalar(Math.cos(az)).addScaledVector(w0, Math.sin(az));
    _nrm.crossVectors(c.up, _side);
    // face the card outwards from the crown
    _o.copy(c.p).sub(cc);
    if (_nrm.dot(_o) < 0) _nrm.negate(), _side.negate();
    const f = LF.fold, hw = c.size / 2;
    const bc = c.p.clone().addScaledVector(c.up, -0.08 * c.size), tc = bc.clone().addScaledVector(c.up, c.size);
    const left = _side.clone().multiplyScalar(-Math.cos(f) * hw).addScaledVector(_nrm, Math.sin(f) * hw);
    const right = _side.clone().multiplyScalar(Math.cos(f) * hw).addScaledVector(_nrm, Math.sin(f) * hw);
    const cx = (c.cell % 2) * 0.5, cy = ((c.cell / 2) | 0) * 0.5;
    const ua = cx + inset, ub = cx + 0.5 - inset, um = cx + 0.25;
    const vb = cy + 0.5 - inset, vt = cy + inset; // DataTexture rows run top → bottom of the canvas
    const vary = 0.9 + rnd() * 0.18;
    const base = leaves.count;
    const corner = (p, u, v) => {
      _e.copy(p).sub(cc).divide(ext);
      const e = _e.length();
      _q.set(_e.x / ext.x, _e.y / ext.y, _e.z / ext.z).normalize().multiplyScalar(0.78).addScaledVector(_nrm, 0.22).normalize();
      const hb = THREE.MathUtils.clamp(_e.y * 0.5 + 0.5, 0, 1);
      const ao = (0.32 + 0.68 * THREE.MathUtils.smoothstep(e, 0.1, 1.05)) * (0.68 + 0.32 * hb) * vary;
      leaves.v(p, _q, u, v, ao);
    };
    corner(bc.clone().add(left), ua, vb);
    corner(bc, um, vb);
    corner(bc.clone().add(right), ub, vb);
    corner(tc.clone().add(left), ua, vt);
    corner(tc, um, vt);
    corner(tc.clone().add(right), ub, vt);
    leaves.i.push(base, base + 1, base + 4, base, base + 4, base + 3, base + 1, base + 2, base + 5, base + 1, base + 5, base + 4);
  }
  // bark inside the crown is shaded too
  for (let i = 0; i < bark.count; i++) {
    _e.set(bark.p[i * 3] - cc.x, bark.p[i * 3 + 1] - cc.y, bark.p[i * 3 + 2] - cc.z).divide(ext);
    const k = 0.55 + 0.45 * THREE.MathUtils.smoothstep(_e.length(), 0.2, 1.1);
    for (let ch = 0; ch < 3; ch++) bark.c[i * 3 + ch] *= k;
  }
  const geo = new THREE.BufferGeometry();
  const nb = bark.count;
  const cat = (a, b) => new Float32Array(a.concat(b));
  geo.setAttribute('position', new THREE.BufferAttribute(cat(bark.p, leaves.p), 3));
  geo.setAttribute('normal', new THREE.BufferAttribute(cat(bark.n, leaves.n), 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(cat(bark.uv, leaves.uv), 2));
  geo.setAttribute('color', new THREE.BufferAttribute(cat(bark.c, leaves.c), 3));
  const idx = bark.i.concat(leaves.i.map((i) => i + nb));
  geo.setIndex(nb + leaves.count > 65535 ? new THREE.Uint32BufferAttribute(idx, 1) : new THREE.Uint16BufferAttribute(idx, 1));
  geo.addGroup(0, bark.i.length, 0);
  geo.addGroup(bark.i.length, leaves.i.length, 1);
  return { ...finishBounds(geo), hc: cc.y, rc: Math.max(ext.x, ext.z) * 0.9 };
}

function finishBounds(geo) {
  const p = geo.attributes.position;
  let R = 0.3, H = 0.5;
  for (let i = 0; i < p.count; i++) {
    if (p.getY(i) < 0) continue;
    R = Math.max(R, Math.hypot(p.getX(i), p.getZ(i)));
    H = Math.max(H, p.getY(i));
  }
  geo.computeBoundingSphere();
  return { geo, R: R * 1.03, H: H * 1.02 };
}

// ---------------------------------------------------------------- GLB override (models.js, Track C)
function glbFor(kind) {
  try {
    if (typeof models.hasGlb !== 'function' || typeof models.glbAsset !== 'function') return null;
    for (const key of SPECIES[kind].glb || []) {
      if (!models.hasGlb(key)) continue;
      const a = models.glbAsset(key);
      if (a && a.scene) return a;
    }
  } catch (e) {
    console.warn('[trees] GLB lookup failed', e);
  }
  return null;
}

function extractRange(src, start, count) {
  const out = new THREE.BufferGeometry();
  const idx = src.index;
  for (const [name, size] of [['position', 3], ['normal', 3], ['uv', 2], ['color', 3]]) {
    const a = src.attributes[name];
    if (!a && name === 'normal') continue;
    const arr = new Float32Array(count * size);
    if (a) {
      for (let i = 0; i < count; i++) {
        const j = idx ? idx.getX(start + i) : start + i;
        arr[i * size] = a.getX(j);
        arr[i * size + 1] = a.getY(j);
        if (size === 3) arr[i * size + 2] = a.getZ(j);
      }
    } else if (name === 'color') arr.fill(1);
    out.setAttribute(name, new THREE.BufferAttribute(arr, size));
  }
  if (!out.attributes.normal) out.computeVertexNormals();
  return out;
}

// GLB scene → one geometry (a group per material) scaled to the species height, trunk at the origin
function glbVariant(asset, spec) {
  const root = asset.scene;
  root.updateMatrixWorld(true);
  const inv = root.matrixWorld.clone().invert();
  const byMat = new Map();
  root.traverse((o) => {
    if (!o.isMesh || !o.geometry?.attributes?.position) return;
    const m = new THREE.Matrix4().multiplyMatrices(inv, o.matrixWorld);
    const mats = Array.isArray(o.material) ? o.material : [o.material];
    const src = o.geometry;
    const total = src.index ? src.index.count : src.attributes.position.count;
    const groups = Array.isArray(o.material) && src.groups.length ? src.groups : [{ start: 0, count: total, materialIndex: 0 }];
    for (const gr of groups) {
      const mat = mats[gr.materialIndex ?? 0];
      if (!mat) continue;
      const g = extractRange(src, gr.start, Math.min(gr.count, total - gr.start)).applyMatrix4(m);
      if (!byMat.has(mat)) byMat.set(mat, []);
      byMat.get(mat).push(g);
    }
  });
  if (!byMat.size) return null;
  const mats = [...byMat.keys()];
  const geo = mergeGeometries(mats.map((m) => mergeGeometries(byMat.get(m), false)), true);
  if (!geo) return null;
  geo.computeBoundingBox();
  const bb = geo.boundingBox, size = bb.getSize(new V3());
  const cfg = asset.cfg || {};
  // models.js already applied an explicit models.json size (scale / height / length): keep it, don't apply it twice
  const s = cfg.scale != null || cfg.height != null || cfg.length != null ? 1 : spec.h / Math.max(size.y, 1e-3);
  const c = bb.getCenter(new V3());
  geo.translate(-c.x, -bb.min.y, -c.z).scale(s, s, s);
  const fb = finishBounds(geo);
  return { ...fb, mats, hc: fb.H * 0.62, rc: fb.R * 0.75 };
}

// ---------------------------------------------------------------- shaders
const U = { time: { value: 0 }, fade: { value: FADE } };

const BAYER = /* glsl */ `
float vegBayer(vec2 p) {
  ivec2 q = ivec2(mod(p, 4.0));
  const float m[16] = float[16](0.,8.,2.,10.,12.,4.,14.,6.,3.,11.,1.,9.,15.,7.,13.,5.);
  return (m[q.x + q.y * 4] + 0.5) / 16.0;
}`;
// wrapped diffuse (light bleeds round the crown) – leaves are never black on their shaded side
const LAMBERT_WRAP = THREE.ShaderChunk.lights_lambert_pars_fragment.replace(
  'float dotNL = saturate( dot( geometryNormal, directLight.direction ) );',
  'float dotNL = saturate( ( dot( geometryNormal, directLight.direction ) + uWrap ) / ( 1.0 + uWrap ) );',
);

// type: 'bark' | 'leaf' | 'glb'
function nearShader(type, kindU) {
  return (sh) => {
    Object.assign(sh.uniforms, { uTime: U.time, uFade: U.fade, uNear: kindU.near, uSway: kindU.sway, uWrap: { value: type === 'bark' ? 0.2 : 0.55 }, uTrans: { value: type === 'leaf' ? 0.55 : 0 }, uTexSize: { value: CARD * 2 } });
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', `#include <common>
uniform float uTime, uFade, uNear, uSway;
attribute float aPaint;
varying float vFade, vLocalY, vPaint;`)
      .replace('#include <begin_vertex>', `#include <begin_vertex>
vLocalY = transformed.y;
vPaint = aPaint;
vec3 vegIP = vec3(0.0);
#ifdef USE_INSTANCING
  vegIP = instanceMatrix[3].xyz;
#endif
vec3 vegW = (modelMatrix * vec4(vegIP, 1.0)).xyz;
vFade = 1.0 - smoothstep(uNear - uFade, uNear, length(vegW.xz - cameraPosition.xz));
float vegPh = dot(vegW.xz, vec2(0.11, 0.07));
float vegH = max(transformed.y, 0.0) / 20.0;
float vegS = (sin(uTime * 0.83 + vegPh) * 0.7 + sin(uTime * 1.91 + vegPh * 1.3) * 0.3) * vegH * vegH * uSway;
vec3 vegWind = vec3(vegS, 0.0, vegS * 0.35);
#ifdef USE_INSTANCING
  mat3 vegM = mat3(instanceMatrix);
  vegWind = (transpose(vegM) * vegWind) / dot(vegM[0], vegM[0]);
#endif
transformed += vegWind;
#ifdef VEG_LEAF
  transformed += objectNormal * sin(uTime * 4.7 + dot(position, vec3(2.1, 1.7, 2.9))) * 0.03 * min(vegH * 5.0, 1.0);
#endif`);
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', `#include <common>
uniform float uWrap, uTrans, uTexSize;
varying float vFade, vLocalY, vPaint;
${BAYER}`)
      .replace('void main() {', `void main() {
  if (vFade < vegBayer(gl_FragCoord.xy)) discard;`)
      .replace('#include <lights_lambert_pars_fragment>', LAMBERT_WRAP)
      .replace('#include <map_fragment>', `#include <map_fragment>
#ifdef VEG_BARK
  // lime-washed trunk base, as on Punjab roadside rows
  diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.78, 0.78, 0.74), vPaint * (1.0 - smoothstep(1.15, 1.3, vLocalY)) * 0.92);
#endif
#if defined(VEG_LEAF) && defined(USE_MAP)
  // keep alpha-tested foliage from thinning out in the small mip levels
  vec2 vegDx = dFdx(vMapUv * uTexSize), vegDy = dFdy(vMapUv * uTexSize);
  diffuseColor.a *= 1.0 + max(0.0, 0.5 * log2(max(dot(vegDx, vegDx), dot(vegDy, vegDy)))) * 0.3;
#endif`)
      .replace('#include <normal_fragment_begin>', `#include <normal_fragment_begin>
#ifdef VEG_LEAF
  normal = normalize(vNormal); // crown normal on both faces of a card
  nonPerturbedNormal = normal;
#endif`)
      .replace('#include <lights_fragment_end>', `#include <lights_fragment_end>
#if NUM_DIR_LIGHTS > 0
  // light shining through the leaves when the sun is behind them
  reflectedLight.directDiffuse += diffuseColor.rgb * directionalLights[0].color * uTrans * pow(saturate(dot(-geometryViewDir, directionalLights[0].direction)), 3.0);
#endif`);
  };
}

// far impostors: camera-facing quads sampling the baked albedo / normal texture arrays
function impShader(alb, nor) {
  return (sh) => {
    Object.assign(sh.uniforms, { uTime: U.time, uFade: U.fade, uImpAlb: { value: alb }, uImpNor: { value: nor }, uWrap: { value: 0.55 }, uTrans: { value: 0.4 }, uTexSize: { value: CELL } });
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', `#include <common>
uniform float uFade;
attribute vec2 aImp; // layer, near distance
varying vec2 vImpUv;
varying float vImpLayer, vFade;
varying vec3 vImpT, vImpB;`)
      .replace('#include <beginnormal_vertex>', `
vec3 impC = (modelMatrix * vec4(instanceMatrix[3].xyz, 1.0)).xyz;
vec2 impF = cameraPosition.xz - impC.xz;
float impD = length(impF);
impF /= max(impD, 1e-3);
vec3 impRight = vec3(impF.y, 0.0, -impF.x);
vec3 objectNormal = vec3(impF.x, 0.0, impF.y);
vImpUv = uv;
vImpLayer = aImp.x;
vFade = smoothstep(aImp.y - uFade, aImp.y, impD);
vImpT = normalize(mat3(viewMatrix) * impRight);
vImpB = normalize(mat3(viewMatrix) * vec3(0.0, 1.0, 0.0));`)
      .replace('#include <begin_vertex>', 'vec3 transformed = vec3(position.x * impRight.x, position.y, position.x * impRight.z);');
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', `#include <common>
uniform highp sampler2DArray uImpAlb, uImpNor;
uniform float uWrap, uTrans, uTexSize;
varying vec2 vImpUv;
varying float vImpLayer, vFade;
varying vec3 vImpT, vImpB;
${BAYER}`)
      .replace('void main() {', `void main() {
  if (vFade <= 1.0 - vegBayer(gl_FragCoord.xy)) discard;`)
      .replace('#include <lights_lambert_pars_fragment>', LAMBERT_WRAP)
      .replace('#include <map_fragment>', `
vec4 impA = texture(uImpAlb, vec3(vImpUv, vImpLayer));
vec2 impDx = dFdx(vImpUv * uTexSize), impDy = dFdy(vImpUv * uTexSize);
impA.a *= 1.0 + max(0.0, 0.5 * log2(max(dot(impDx, impDx), dot(impDy, impDy)))) * 0.35;
diffuseColor *= impA;`)
      .replace('#include <normal_fragment_maps>', `
vec3 impN = texture(uImpNor, vec3(vImpUv, vImpLayer)).xyz * 2.0 - 1.0;
normal = normalize(normalize(vImpT) * impN.x + normalize(vImpB) * impN.y + normal * max(impN.z, 0.05));`)
      .replace('#include <lights_fragment_end>', `#include <lights_fragment_end>
#if NUM_DIR_LIGHTS > 0
  reflectedLight.directDiffuse += diffuseColor.rgb * directionalLights[0].color * uTrans * pow(saturate(dot(-geometryViewDir, directionalLights[0].direction)), 3.0);
#endif`);
  };
}

// soft contact shadows on the ground: an instanced decal per tree, pushed away from the sun by the crown height
const SUN_OFF = { value: new THREE.Vector2() };
function shadowMaterial() {
  const c = document.createElement('canvas');
  c.width = c.height = 64;
  const g = c.getContext('2d');
  g.fillStyle = '#000';
  g.fillRect(0, 0, 64, 64);
  const gr = g.createRadialGradient(32, 32, 0, 32, 32, 32);
  gr.addColorStop(0, '#fff');
  gr.addColorStop(0.45, '#c8c8c8');
  gr.addColorStop(1, '#000');
  g.fillStyle = gr;
  g.fillRect(0, 0, 64, 64);
  // fog: true only to get the fog uniforms; the fog fades the decal out (below) instead of tinting it
  const mat = new THREE.MeshBasicMaterial({
    color: 0x000000, alphaMap: new THREE.CanvasTexture(c), transparent: true, opacity: 0.4, depthWrite: false, fog: true,
    polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
  });
  return bend(mat, (sh) => {
    sh.uniforms.uSunOff = SUN_OFF;
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nuniform vec2 uSunOff;\nvarying float vShFade;')
      .replace('#include <begin_vertex>', `
vec3 transformed = vec3(position);
float shR = length(instanceMatrix[0].xyz), shH = length(instanceMatrix[1].xyz);
vec2 shOff = uSunOff * shH;
float shL = length(shOff);
vec2 shD = shL > 1e-3 ? shOff / shL : vec2(0.0);
transformed.xz += shD * dot(transformed.xz, shD) * (shL / shR) * 0.6 + shOff / shR;
vec3 shW = (modelMatrix * vec4(instanceMatrix[3].xyz, 1.0)).xyz;
vShFade = 1.0 - smoothstep(110.0, 300.0, length(shW.xz - cameraPosition.xz));`);
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying float vShFade;')
      .replace('#include <alphamap_fragment>', '#include <alphamap_fragment>\n  diffuseColor.a *= vShFade;')
      // a shadow vanishes into fog together with its tree (no dark blobs floating in fog), and stays pure black
      .replace('#include <premultiplied_alpha_fragment>', `
#ifdef USE_FOG
  #ifdef FOG_EXP2
    gl_FragColor.a *= exp( - fogDensity * fogDensity * vFogDepth * vFogDepth );
  #else
    gl_FragColor.a *= 1.0 - smoothstep( fogNear, fogFar, vFogDepth );
  #endif
#endif
gl_FragColor.rgb = vec3( 0.0 );
#include <premultiplied_alpha_fragment>`);
  }, 'veg_shadow');
}

// unlit bake: albedo (mode 0) or view-space normal (mode 1) of the 3D tree into an impostor layer
function bakeMaterial(map, color, alphaTest) {
  return new THREE.ShaderMaterial({
    uniforms: { map: { value: map }, tint: { value: new THREE.Color(color ?? 0xffffff) }, mode: { value: 0 }, cut: { value: alphaTest || 0 } },
    side: THREE.DoubleSide,
    vertexShader: /* glsl */ `
      attribute vec3 color;
      varying vec2 vUv; varying vec3 vN; varying vec3 vC;
      void main() { vUv = uv; vC = color; vN = normalize(normalMatrix * normal); gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
    fragmentShader: /* glsl */ `
      uniform sampler2D map; uniform vec3 tint; uniform float mode, cut;
      varying vec2 vUv; varying vec3 vN; varying vec3 vC;
      void main() {
        vec4 t = texture2D(map, vUv);
        if (cut > 0.0 && t.a < cut) discard;
        gl_FragColor = mode < 0.5 ? vec4(t.rgb * tint * vC, 1.0) : vec4(normalize(vN) * 0.5 + 0.5, 1.0);
      }`,
  });
}
const WHITE = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1);
WHITE.needsUpdate = true;

// ---------------------------------------------------------------- the system
const _dir = new V3();
const STRIDE = 11; // x y z yaw scale r g b paint kind variantHash

class Vegetation {
  constructor(scene, renderer) {
    this.scene = scene;
    this.renderer = renderer;
    this.group = new THREE.Group();
    this.group.name = 'vegetation';
    scene.add(this.group);
    this.chunks = new Set();
    this.dirty = true;
    this.E = new Float32Array(0);
    this.n = 0;
    this.kinds = {}; // kind → state
    this.queue = []; // build jobs, one per frame
    this.ready = false;
    this.lastCam = new V3(1e9, 0, 0);
    this.lastGlbCheck = 0;
    this.nextLayer = 0;
    loaded.then(() => (this.ready = true));

    const mk = (cs) => {
      const rt = new THREE.WebGLArrayRenderTarget(CELL, CELL, LAYERS, { depthBuffer: true });
      const t = rt.texture;
      t.colorSpace = cs;
      t.generateMipmaps = true;
      t.minFilter = THREE.LinearMipmapLinearFilter;
      t.magFilter = THREE.LinearFilter;
      return rt;
    };
    this.rtAlb = mk(THREE.SRGBColorSpace);
    this.rtNor = mk(THREE.NoColorSpace);
    const quad = new THREE.PlaneGeometry(1, 1).translate(0, 0.5, 0);
    this.impMat = bend(new THREE.MeshLambertMaterial({ alphaTest: 0.5, alphaToCoverage: !TOUCH }), impShader(this.rtAlb.texture, this.rtNor.texture), 'veg_imp');
    this.far = this._instanced(quad, this.impMat, 4096, true);
    this.shadowGeo = new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2);
    this.shadow = this._instanced(this.shadowGeo, shadowMaterial(), 4096);
    this.shadow.renderOrder = -1;

    const prev = scene.onBeforeRender;
    scene.onBeforeRender = (r, s, cam, rt) => {
      prev.call(scene, r, s, cam, rt);
      this.sync(cam);
    };
    window.__m2veg = this; // debugging handle
  }

  _instanced(geo, mat, cap, imp = false) {
    const m = new THREE.InstancedMesh(geo, mat, cap);
    m.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    m.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(cap * 3), 3).setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute(imp ? 'aImp' : 'aPaint', new THREE.InstancedBufferAttribute(new Float32Array(cap * (imp ? 2 : 1)), imp ? 2 : 1).setUsage(THREE.DynamicDrawUsage));
    m.count = 0;
    m.visible = false;
    m.frustumCulled = false;
    m.matrixAutoUpdate = false;
    this.group.add(m);
    return m;
  }

  // per-chunk collector; the chunk's owned list disposes it with the chunk
  collector(ch) {
    const list = [];
    const entry = { list };
    this.chunks.add(entry);
    this.dirty = true;
    ch.owned.push({ dispose: () => (this.chunks.delete(entry), (this.dirty = true)) });
    return {
      tree: (kind, x, z, s = 1, paint = 0, dy = 0) => this._add(list, kind, x, TREE_Y + dy, z, s, paint), // dy: terrain height
      hedge: (x, z, s = 1) => this._add(list, 'oleander', x, HEDGE_Y, z, s, 0),
    };
  }

  _add(list, kind, x, y, z, s, paint, vh) {
    const ki = KINDS.indexOf(kind);
    if (ki < 0) return;
    const X = Math.round(x * 16), Z = Math.round(z * 16);
    const h = (k) => hash3(X, Z, ki * 16 + k);
    const b = 0.86 + 0.2 * h(4);
    list.push(x, y, z, h(1) * Math.PI * 2, s * (0.86 + 0.28 * h(2)), b * (1 + (h(5) - 0.5) * 0.1), b, b * (1 + (h(6) - 0.5) * 0.16), paint, ki, vh ?? h(3));
    this.dirty = true;
  }

  // debugging: every species × variant in a row along +x
  debugLineup(x0, z0, gap = 14) {
    const list = [];
    this.chunks.add({ list });
    let x = x0;
    for (const kind of KINDS) {
      const spec = SPECIES[kind], n = spec.variants ?? VARIANTS;
      let acc = 0;
      for (let v = 0; v < n; v++) {
        const w = spec.vw ? spec.vw[v] : 1 / n;
        this._add(list, kind, x, kind === 'oleander' ? 0 : TREE_Y, z0, 1, v === 0 ? 1 : 0, acc + w / 2);
        acc += w;
        x += kind === 'oleander' ? 3 : gap;
      }
      x += gap * 0.5;
    }
    return x;
  }

  // ---- building species (spread over frames)
  _want(kind) {
    if (this.kinds[kind]) return;
    const spec = SPECIES[kind];
    const K = (this.kinds[kind] = { kind, spec, ready: false, variants: [], u: { near: { value: spec.near ?? NEAR }, sway: { value: spec.sway ?? 0.25 } } });
    this._plan(K);
  }

  _plan(K) {
    const { kind, spec } = K;
    const glb = K.noGlb ? null : glbFor(kind);
    K.glb = !!glb;
    const nv = glb ? 1 : spec.variants ?? VARIANTS;
    const vs = [];
    if (glb) {
      this.queue.push(() => {
        let v = null;
        try {
          v = glbVariant(glb, spec);
        } catch (e) {
          console.warn('[trees] GLB for ' + kind + ' unusable', e);
        }
        if (!v) return;
        K.prevBake = K.bakeMats;
        K.mats = v.mats.map((m) => {
          const n = m.clone();
          if (n.transparent && (n.map || n.alphaMap)) (n.transparent = false), (n.alphaTest = n.alphaTest || 0.5), (n.depthWrite = true);
          if (n.alphaTest > 0 && !TOUCH) n.alphaToCoverage = true;
          return bend(n, nearShader('glb', K.u), 'veg_glb');
        });
        K.bakeMats = v.mats.map((m) => bakeMaterial(m.map || WHITE, m.color, m.alphaTest || (m.transparent && m.map ? 0.5 : 0)));
        K.mean = new THREE.Color(0x4a5a30);
        vs.push(v);
      });
    } else {
      this.queue.push(() => {
        const tw = twigTexture(kind, spec);
        const barkTex = barkTexture(spec.bark, spec.barkCol);
        const bark = bend(new THREE.MeshLambertMaterial({ map: barkTex, vertexColors: true }), nearShader('bark', K.u), 'veg_bark');
        bark.defines = { VEG_BARK: '' };
        const leaf = bend(new THREE.MeshLambertMaterial({ map: tw.tex, vertexColors: true, alphaTest: 0.42, side: THREE.DoubleSide, alphaToCoverage: !TOUCH }), nearShader('leaf', K.u), 'veg_leaf');
        leaf.defines = { VEG_LEAF: '' };
        bark.userData.vegOwnMap = leaf.userData.vegOwnMap = true; // these textures belong to this system
        K.prevBake = K.bakeMats;
        K.mats = [bark, leaf];
        K.bakeMats = [bakeMaterial(barkTex, 0xffffff, 0), bakeMaterial(tw.tex, 0xffffff, 0.42)];
        K.mean = tw.mean;
      });
      for (let v = 0; v < nv; v++) this.queue.push(() => vs.push(buildTree(kind, spec, KINDS.indexOf(kind) * 1009 + v * 7 + 3, v)));
    }
    this.queue.push(() => {
      if (!vs.length) {
        // GLB failed → stay / go procedural
        K.noGlb = true;
        K.glb = false;
        if (!K.ready) this._plan(K);
        return;
      }
      const old = K.variants, oldMats = K.liveMats;
      K.liveMats = K.mats;
      K.variants = vs.map((v, i) => {
        const layer = old[i]?.layer ?? (this.nextLayer < LAYERS ? this.nextLayer++ : -1);
        if (layer >= 0) this._bake(K, v, layer);
        return { ...v, layer, mesh: this._instanced(v.geo, K.mats, 64), cap: 64, list: [] };
      });
      for (const v of old) (this.group.remove(v.mesh), v.mesh.dispose(), v.geo.dispose());
      if (oldMats && oldMats !== K.mats) for (const m of oldMats) {
        if (m.userData.vegOwnMap) m.map?.dispose(); // GLB materials share their maps with models.js: never those
        m.dispose();
      }
      if (K.prevBake && K.prevBake !== K.bakeMats) for (const m of K.prevBake) m.dispose();
      K.prevBake = null;
      K.ready = true;
      this.dirty = true;
    });
  }

  _bake(K, v, layer) {
    const r = this.renderer;
    const prevRT = r.getRenderTarget(), prevCol = r.getClearColor(new THREE.Color()), prevA = r.getClearAlpha();
    const scene = new THREE.Scene();
    scene.add(new THREE.Mesh(v.geo, K.bakeMats));
    const cam = new THREE.OrthographicCamera(-v.R, v.R, v.H, 0, 0.1, v.R * 2 + 20);
    cam.position.set(0, 0, v.R + 10);
    cam.updateMatrixWorld();
    for (const [rt, mode, col] of [[this.rtAlb, 0, K.mean], [this.rtNor, 1, new THREE.Color(0.5, 0.5, 1)]]) {
      for (const m of K.bakeMats) m.uniforms.mode.value = mode;
      r.setClearColor(col, 0);
      r.setRenderTarget(rt, layer);
      r.clear();
      r.render(scene, cam);
    }
    r.setRenderTarget(prevRT);
    r.setClearColor(prevCol, prevA);
  }

  _variant(K, h) {
    const n = K.variants.length;
    const w = !K.glb && K.spec.vw;
    if (w && w.length === n) {
      for (let i = 0; i < n; i++) if ((h -= w[i]) < 0) return i;
      return n - 1;
    }
    return Math.min(n - 1, (h * n) | 0);
  }

  // ---- per frame: gather instances, pick near (3D) trees, fill the impostor buffer
  sync(cam) {
    U.time.value = performance.now() / 1000;
    if (!this.ready) return;
    const t0 = performance.now();
    while (this.queue.length && performance.now() - t0 < 8) this.queue.shift()();
    if (!this.queue.length) {
      for (const k of KINDS) if (!this.kinds[k]) {
        this._want(k); // build the rest in the background
        break;
      }
      if (t0 - this.lastGlbCheck > 2000) {
        this.lastGlbCheck = t0;
        // (noGlb: that species' GLB already proved unusable — don't rebuild it every 2 s)
        for (const K of Object.values(this.kinds)) if (K.ready && !K.glb && !K.noGlb && glbFor(K.kind)) this._plan(K);
      }
    }
    if (this.dirty) this._gather();
    this._sun();
    const cx = cam.position.x, cz = cam.position.z;
    if (!this.dirty && Math.abs(cx - this.lastCam.x) + Math.abs(cz - this.lastCam.z) < 0.5) return;
    this.dirty = false;
    this.lastCam.copy(cam.position);
    cam.getWorldDirection(_dir);
    const fl = Math.hypot(_dir.x, _dir.z) || 1, fx = _dir.x / fl, fz = _dir.z / fl;
    const E = this.E;
    for (const K of Object.values(this.kinds)) for (const v of K.variants) v.list.length = 0;
    for (let i = 0; i < this.n; i++) {
      const o = i * STRIDE;
      const K = this.kinds[KINDS[E[o + 9]]];
      if (!K || !K.ready) continue;
      const dx = E[o] - cx, dz = E[o + 2] - cz, d2 = dx * dx + dz * dz, nr = K.u.near.value;
      if (d2 > nr * nr) continue;
      if (dx * fx + dz * fz < -15 && d2 > 625) continue; // well behind the camera
      K.variants[this._variant(K, E[o + 10])].list.push(d2, o);
    }
    for (const K of Object.values(this.kinds)) for (const v of K.variants) this._fillNear(v);
  }

  _gather() {
    let n = 0;
    for (const c of this.chunks) n += c.list.length;
    if (this.E.length < n) this.E = new Float32Array(n * 1.5);
    let o = 0;
    for (const c of this.chunks) this.E.set(c.list, o), (o += c.list.length);
    this.n = n / STRIDE;
    for (let i = 0; i < this.n; i++) this._want(KINDS[this.E[i * STRIDE + 9]]);
    // impostors: every instance of every ready species
    let far = this.far;
    let cnt = 0;
    const E = this.E;
    for (let i = 0; i < this.n; i++) {
      const K = this.kinds[KINDS[E[i * STRIDE + 9]]];
      if (K && K.ready) cnt++;
    }
    if (cnt > far.instanceMatrix.count) {
      this.group.remove(far);
      far.dispose();
      far = this.far = this._instanced(far.geometry, this.impMat, Math.ceil(cnt * 1.5), true);
    }
    const M = far.instanceMatrix.array, C = far.instanceColor.array, A = far.geometry.attributes.aImp.array;
    let k = 0;
    for (let i = 0; i < this.n; i++) {
      const o = i * STRIDE;
      const K = this.kinds[KINDS[E[o + 9]]];
      if (!K || !K.ready) continue;
      const v = K.variants[this._variant(K, E[o + 10])];
      if (v.layer < 0) continue;
      const s = E[o + 4], w = v.R * 2 * s, hgt = v.H * s;
      M.set([w, 0, 0, 0, 0, hgt, 0, 0, 0, 0, w, 0, E[o], E[o + 1], E[o + 2], 1], k * 16);
      C[k * 3] = E[o + 5];
      C[k * 3 + 1] = E[o + 6];
      C[k * 3 + 2] = E[o + 7];
      A[k * 2] = v.layer;
      A[k * 2 + 1] = K.u.near.value;
      k++;
    }
    far.count = k;
    far.visible = k > 0;
    far.instanceMatrix.needsUpdate = true;
    far.instanceColor.needsUpdate = true;
    far.geometry.attributes.aImp.needsUpdate = true;
    // contact shadows (trees only, not the hedge)
    let sh = this.shadow;
    if (cnt > sh.instanceMatrix.count) {
      this.group.remove(sh);
      sh.dispose();
      sh = this.shadow = this._instanced(this.shadowGeo, sh.material, Math.ceil(cnt * 1.5));
      sh.renderOrder = -1;
    }
    const S = sh.instanceMatrix.array;
    let j = 0;
    for (let i = 0; i < this.n; i++) {
      const o = i * STRIDE;
      const K = this.kinds[KINDS[E[o + 9]]];
      if (!K || !K.ready || K.kind === 'oleander') continue;
      const v = K.variants[this._variant(K, E[o + 10])], s = E[o + 4], rc = v.rc * s * 1.15;
      S.set([rc, 0, 0, 0, 0, v.hc * s, 0, 0, 0, 0, rc, 0, E[o], E[o + 1] - 0.03, E[o + 2], 1], j * 16);
      j++;
    }
    sh.count = j;
    sh.visible = j > 0;
    sh.instanceMatrix.needsUpdate = true;
  }

  // sun direction & strength for the contact shadows (follows weather / sky drift)
  _sun() {
    if (!this.sunLight || !this.sunLight.parent) {
      this.sunLight = null;
      this.scene.traverse((o) => {
        if (o.isDirectionalLight && (!this.sunLight || o.intensity > this.sunLight.intensity)) this.sunLight = o;
      });
    }
    const L = this.sunLight;
    if (!L) return;
    _dir.copy(L.position).sub(L.target.position).normalize();
    const k = 1 / Math.max(_dir.y, 0.2);
    SUN_OFF.value.set(-_dir.x * k, -_dir.z * k);
    if (SUN_OFF.value.length() > 0.9) SUN_OFF.value.setLength(0.9);
    // a little crown occlusion always, plus the sun-cast part when the sun is strong
    this.shadow.material.opacity = 0.26 + 0.3 * THREE.MathUtils.clamp((L.intensity - 0.5) / 1.8, 0, 1) * THREE.MathUtils.smoothstep(_dir.y, 0.02, 0.2);
  }

  _fillNear(v) {
    const L = v.list, n = L.length / 2;
    let mesh = v.mesh;
    if (n > v.cap) {
      v.cap = Math.ceil(n * 1.5);
      this.group.remove(mesh);
      mesh.dispose();
      mesh = v.mesh = this._instanced(v.geo, mesh.material, v.cap);
    }
    // nearest first (less overdraw)
    const order = [];
    for (let i = 0; i < n; i++) order.push(i);
    order.sort((a, b) => L[a * 2] - L[b * 2]);
    const M = mesh.instanceMatrix.array, C = mesh.instanceColor.array, P = v.geo.attributes.aPaint.array, E = this.E;
    for (let j = 0; j < n; j++) {
      const o = L[order[j] * 2 + 1];
      const s = E[o + 4], c = Math.cos(E[o + 3]) * s, sn = Math.sin(E[o + 3]) * s;
      M.set([c, 0, -sn, 0, 0, s, 0, 0, sn, 0, c, 0, E[o], E[o + 1], E[o + 2], 1], j * 16);
      C[j * 3] = E[o + 5];
      C[j * 3 + 1] = E[o + 6];
      C[j * 3 + 2] = E[o + 7];
      P[j] = E[o + 8];
    }
    mesh.count = n;
    mesh.visible = n > 0;
    if (n) {
      mesh.instanceMatrix.clearUpdateRanges();
      mesh.instanceMatrix.addUpdateRange(0, n * 16);
      mesh.instanceMatrix.needsUpdate = true;
      mesh.instanceColor.clearUpdateRanges();
      mesh.instanceColor.addUpdateRange(0, n * 3);
      mesh.instanceColor.needsUpdate = true;
      v.geo.attributes.aPaint.needsUpdate = true;
    }
  }
}

const SYSTEMS = new WeakMap();
// World chunk hook: returns { tree(kind, x, z, scale, paint), hedge(x, z, scale) } for this chunk
export function vegetation(world, ch) {
  let sys = SYSTEMS.get(world);
  if (!sys) SYSTEMS.set(world, (sys = new Vegetation(world.scene, world.renderer)));
  return sys.collector(ch);
}
export const TREE_KINDS = KINDS;
