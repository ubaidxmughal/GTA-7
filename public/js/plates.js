// [plates] Pakistani number plates (realistic + desi-funny), the player's custom plate and truck-art backs.
//
// API (used by vehicles.js / traffic.js / remote.js / main.js / ui.js):
//   attachPlates(v)            front + rear plate meshes (+ truck art) on a vehicle view from makeVehicle()
//   setPlateSeed(v, seed)      deterministic traffic plate (+ truck-art variant) from an integer seed
//   setPlate(v, {t, s})        custom plate (player / remote player); t = text, s = style
//   mountPlateEditor(host, profile, onChange)   garage UI: text box + style picker + live preview
//   drawPlate(canvas, text, style)              render a plate into a canvas (UI preview)
// Plates are placed by ray-casting at the front / rear centre of each model, so they sit on the real bumper or tailgate
// whatever model it is (procedural or GLB). Traffic plates come from ONE shared 2048x1024 atlas (64 registrations,
// one material): cheap, and crisp enough to read in the chase view. Custom plates get their own 512x256 texture.
import * as THREE from 'three';
import { bend } from './bend.js';
import { PLATE_STYLES, PLATE_STYLE_NAMES, PLATE_MAX, DEFAULT_PLATE, plateFor, sanitizePlate, sanitizePlateText } from './plateText.js';

export { PLATE_STYLES, PLATE_STYLE_NAMES, PLATE_MAX, DEFAULT_PLATE, sanitizePlate };

// ---------------------------------------------------------------- drawing
const STYLE = {
  punjab: { bg: '#f3f3ec', fg: '#16161a', band: '#1b7a3c', bandFg: '#ffffff', name: 'PUNJAB' },
  ict: { bg: '#f3f3ec', fg: '#16161a', band: '#0d5a2b', bandFg: '#f2d35c', name: 'ISLAMABAD' },
  sindh: { bg: '#f1c40f', fg: '#141414', band: '#141414', bandFg: '#f1c40f', name: 'SINDH' },
  kp: { bg: '#f3f3ec', fg: '#16161a', band: '#1f4e8c', bandFg: '#ffffff', name: 'KHYBER PAKHTUNKHWA' },
  fancy: { bg: '#121214', fg: '#e9c46a', band: '#e9c46a', bandFg: '#121214', name: 'PAKISTAN' },
};
const FONT = '"Arial Narrow", "Helvetica Neue", Arial, sans-serif';

function rr(c, x, y, w, h, r) {
  c.beginPath();
  c.moveTo(x + r, y);
  c.arcTo(x + w, y, x + w, y + h, r);
  c.arcTo(x + w, y + h, x, y + h, r);
  c.arcTo(x, y + h, x, y, r);
  c.arcTo(x, y, x + w, y, r);
  c.closePath();
}
function fit(c, str, maxW, maxH, weight = 'bold') {
  let size = maxH;
  c.font = `${weight} ${size}px ${FONT}`;
  const w = c.measureText(str).width;
  if (w > maxW) {
    size *= maxW / w;
    c.font = `${weight} ${size}px ${FONT}`;
  }
  return size;
}
// one plate into ctx at (x, y), size w x h (2:1)
function drawPlateAt(c, x, y, w, h, text, style) {
  const st = STYLE[style] || STYLE.punjab;
  const k = w / 256;
  c.save();
  c.translate(x, y);
  c.scale(k, k);
  const W = 256, H = h / k;
  c.fillStyle = '#0c0c0e';
  c.fillRect(0, 0, W, H);
  rr(c, 4, 4, W - 8, H - 8, 13);
  c.fillStyle = st.bg;
  c.fill();
  const g = c.createLinearGradient(0, 0, 0, H);
  g.addColorStop(0, 'rgba(255,255,255,0.10)');
  g.addColorStop(1, 'rgba(0,0,0,0.12)');
  c.fillStyle = g;
  c.fill();
  c.save();
  rr(c, 4, 4, W - 8, H - 8, 13);
  c.clip();
  // top band with the province
  c.fillStyle = st.band;
  c.fillRect(0, 4, W, 30);
  c.fillStyle = st.bandFg;
  c.textAlign = 'center';
  c.textBaseline = 'middle';
  c.letterSpacing = '3px';
  fit(c, st.name, W - 60, 17);
  c.fillText(st.name, W / 2, 20);
  c.letterSpacing = '0px';
  c.restore();
  // inner border line
  rr(c, 9, 9, W - 18, H - 18, 9);
  c.lineWidth = 2;
  c.strokeStyle = st.fg;
  c.globalAlpha = 0.55;
  c.stroke();
  c.globalAlpha = 1;
  // the number: one line, or two when it is long
  let lines = [text];
  if (text.length > 9 && text.includes(' ')) {
    const mid = text.length / 2;
    let best = -1;
    for (let i = 0; i < text.length; i++) if (text[i] === ' ' && (best < 0 || Math.abs(i - mid) < Math.abs(best - mid))) best = i;
    lines = [text.slice(0, best), text.slice(best + 1)];
  }
  c.textAlign = 'center';
  c.textBaseline = 'middle';
  const top = 38, bot = H - 14, availH = bot - top;
  c.fillStyle = st.fg;
  c.letterSpacing = lines.length > 1 ? '1px' : '3px';
  const lh = availH / lines.length;
  const sizes = lines.map((l) => fit(c, l, W - 38, Math.min(lines.length > 1 ? 40 : 66, lh * 1.0)));
  const size = Math.min(...sizes);
  lines.forEach((l, i) => {
    c.font = `bold ${size}px ${FONT}`;
    const cy = top + lh * (i + 0.5) + 2;
    c.fillStyle = style === 'fancy' ? 'rgba(0,0,0,0.6)' : 'rgba(255,255,255,0.55)';
    c.fillText(l, W / 2 + 1, cy + 1.5);
    c.fillStyle = st.fg;
    c.fillText(l, W / 2, cy);
  });
  c.letterSpacing = '0px';
  // two rivets
  c.fillStyle = style === 'fancy' ? '#8a8a90' : '#9a9a9a';
  for (const rx of [18, W - 18]) {
    c.beginPath();
    c.arc(rx, H - 15, 3.2, 0, 6.3);
    c.fill();
  }
  c.restore();
}
export function drawPlate(canvas, text, style) {
  const c = canvas.getContext('2d');
  c.clearRect(0, 0, canvas.width, canvas.height);
  drawPlateAt(c, 0, 0, canvas.width, canvas.height, text, style);
}

// ---------------------------------------------------------------- atlas (traffic) and custom textures
const COLS = 8, ROWS = 8, N = COLS * ROWS, CW = 256, CH = 128;
let atlas = null;
const slotGeo = [];
let atlasMat = null;
function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const texOf = (canvas) => {
  const t = new THREE.CanvasTexture(canvas);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 8;
  t.generateMipmaps = true;
  t.minFilter = THREE.LinearMipmapLinearFilter;
  return t;
};
const plateMat = (map, key) => {
  const m = new THREE.MeshStandardMaterial({ map, roughness: 0.85, metalness: 0, envMapIntensity: 0.25, emissive: 0x161616, emissiveMap: map });
  m.polygonOffset = true;
  m.polygonOffsetFactor = -2;
  m.polygonOffsetUnits = -2;
  return bend(m, null, key);
};
function ensureAtlas() {
  if (atlas) return;
  const cv = document.createElement('canvas');
  cv.width = COLS * CW;
  cv.height = ROWS * CH;
  const c = cv.getContext('2d');
  const r = rng(20240814);
  const seen = new Set();
  for (let i = 0; i < N; i++) {
    let p;
    do p = plateFor(r);
    while (seen.has(p.t) && seen.size < 60);
    seen.add(p.t);
    drawPlateAt(c, (i % COLS) * CW, Math.floor(i / COLS) * CH, CW, CH, p.t, p.s);
  }
  atlas = texOf(cv);
  atlasMat = plateMat(atlas, 'plateA');
  for (let i = 0; i < N; i++) {
    const g = new THREE.PlaneGeometry(1, 0.5);
    const u0 = (i % COLS) / COLS, v1 = 1 - Math.floor(i / COLS) / ROWS;
    const uv = g.attributes.uv;
    for (let k = 0; k < 4; k++) uv.setXY(k, u0 + uv.getX(k) / COLS, v1 - (1 - uv.getY(k)) / ROWS);
    slotGeo.push(g);
  }
}
const fullGeo = new THREE.PlaneGeometry(1, 0.5);
const custom = new Map(); // "STYLE|TEXT" → material (small LRU)
function customMat(p) {
  const key = p.s + '|' + p.t;
  let m = custom.get(key);
  if (m) {
    custom.delete(key);
    custom.set(key, m);
    return m;
  }
  const cv = document.createElement('canvas');
  cv.width = 512;
  cv.height = 256;
  drawPlate(cv, p.t, p.s);
  m = plateMat(texOf(cv), 'plateC');
  custom.set(key, m);
  if (custom.size > 12) {
    const [k0, m0] = custom.entries().next().value;
    custom.delete(k0);
    m0.map.dispose();
    m0.dispose();
  }
  return m;
}

// ---------------------------------------------------------------- truck art
const ARTS = {}; // variant → material
const SLOGANS = [
  ['بری نظر والے تیرا منہ کالا', 'Buri nazar wale tera munh kala'],
  ['ماں کی دعا جنت کی ہوا', 'Maa ki dua jannat ki hawa'],
  ['دیکھ مگر پیار سے', 'Dekh magar pyar se'],
  ['ہارن اوکے پلیز', 'Horn OK please'],
  ['پپو یار تنگ نہ کر', 'Pappu yaar tang na kar'],
  ['چلتی کا نام گاڑی', 'Chalti ka naam gaari'],
  ['پاکستان زندہ باد', 'Pakistan zindabad'],
  ['سفر کی دعا', 'Safar ki dua'],
];
const PAL = [
  { bg: '#f1c232', a: '#d7263d', b: '#1b998b', c: '#2e86ab', d: '#fff2cc' },
  { bg: '#d7263d', a: '#f6ae2d', b: '#fff2cc', c: '#1b998b', d: '#2e4a9e' },
  { bg: '#1b998b', a: '#f6ae2d', b: '#d7263d', c: '#fff2cc', d: '#2e4a9e' },
  { bg: '#2e86ab', a: '#f6ae2d', b: '#d7263d', c: '#fff2cc', d: '#1b998b' },
  { bg: '#f46036', a: '#fff2cc', b: '#1b998b', c: '#2e4a9e', d: '#f6ae2d' },
  { bg: '#7b2cbf', a: '#f6ae2d', b: '#ff7aa2', c: '#fff2cc', d: '#1b998b' },
];
function flower(c, x, y, r, n, col1, col2, col3) {
  for (let i = 0; i < n; i++) {
    const a = (i / n) * Math.PI * 2;
    c.save();
    c.translate(x + Math.cos(a) * r * 0.62, y + Math.sin(a) * r * 0.62);
    c.rotate(a);
    c.fillStyle = col1;
    c.beginPath();
    c.ellipse(0, 0, r * 0.42, r * 0.25, 0, 0, 6.3);
    c.fill();
    c.fillStyle = col2;
    c.beginPath();
    c.ellipse(r * 0.04, 0, r * 0.26, r * 0.13, 0, 0, 6.3);
    c.fill();
    c.restore();
  }
  c.fillStyle = col3;
  c.beginPath();
  c.arc(x, y, r * 0.3, 0, 6.3);
  c.fill();
  c.fillStyle = col1;
  c.beginPath();
  c.arc(x, y, r * 0.14, 0, 6.3);
  c.fill();
}
function peacock(c, x, y, s, P, flip) {
  c.save();
  c.translate(x, y);
  c.scale(flip ? -s : s, s);
  // tail fan
  for (let i = -3; i <= 3; i++) {
    c.save();
    c.rotate(i * 0.3 - 0.2);
    c.fillStyle = i % 2 ? P.b : P.c;
    c.beginPath();
    c.ellipse(0, -92, 17, 56, 0, 0, 6.3);
    c.fill();
    c.fillStyle = P.a;
    c.beginPath();
    c.ellipse(0, -122, 9, 15, 0, 0, 6.3);
    c.fill();
    c.fillStyle = P.d;
    c.beginPath();
    c.arc(0, -122, 4, 0, 6.3);
    c.fill();
    c.restore();
  }
  // body, neck, head
  c.fillStyle = '#1a4fa0';
  c.beginPath();
  c.ellipse(0, 4, 24, 36, 0.2, 0, 6.3);
  c.fill();
  c.strokeStyle = '#1a4fa0';
  c.lineWidth = 11;
  c.lineCap = 'round';
  c.beginPath();
  c.moveTo(10, -12);
  c.quadraticCurveTo(46, -34, 34, -66);
  c.stroke();
  c.fillStyle = '#1a4fa0';
  c.beginPath();
  c.arc(36, -72, 10, 0, 6.3);
  c.fill();
  c.fillStyle = '#f6ae2d';
  c.beginPath();
  c.moveTo(44, -73);
  c.lineTo(58, -69);
  c.lineTo(44, -66);
  c.fill();
  c.strokeStyle = '#1a4fa0';
  c.lineWidth = 2;
  for (let k = 0; k < 3; k++) {
    c.beginPath();
    c.moveTo(34, -81);
    c.lineTo(28 + k * 6, -96);
    c.stroke();
    c.beginPath();
    c.arc(28 + k * 6, -97, 2.5, 0, 6.3);
    c.fillStyle = P.a;
    c.fill();
  }
  c.restore();
}
function chain(c, x0, x1, y, r, col) {
  c.strokeStyle = col;
  c.lineWidth = r * 0.32;
  for (let x = x0; x < x1; x += r * 1.5) {
    c.beginPath();
    c.ellipse(x, y, r * 0.95, r * 0.55, 0, 0, 6.3);
    c.stroke();
  }
}
function artCanvas(variant, kind) {
  const P = PAL[variant % PAL.length];
  const W = 1024, H = kind === 'coach' ? 400 : 700;
  const cv = document.createElement('canvas');
  cv.width = W;
  cv.height = H;
  const c = cv.getContext('2d');
  const r = rng(991 + variant * 77);
  c.fillStyle = P.bg;
  c.fillRect(0, 0, W, H);
  // framed borders: stripes, scallops, dots
  const frame = (inset, col, wid) => {
    c.strokeStyle = col;
    c.lineWidth = wid;
    c.strokeRect(inset, inset, W - inset * 2, H - inset * 2);
  };
  frame(10, P.d, 12);
  frame(30, P.a, 14);
  frame(50, P.c, 7);
  for (let x = 70; x < W - 60; x += 34) {
    for (const yy of [74, H - 74]) {
      c.fillStyle = (x / 34) % 2 ? P.b : P.d;
      c.beginPath();
      c.arc(x, yy, 9, 0, 6.3);
      c.fill();
    }
  }
  for (let y = 100; y < H - 90; y += 34) {
    for (const xx of [74, W - 74]) {
      c.fillStyle = (y / 34) % 2 ? P.b : P.d;
      c.beginPath();
      c.arc(xx, y, 9, 0, 6.3);
      c.fill();
    }
  }
  const sl = SLOGANS[(variant * 3 + 1) % SLOGANS.length];
  if (kind === 'coach') {
    flower(c, 150, H / 2, 70, 8, P.a, P.d, P.c);
    flower(c, W - 150, H / 2, 70, 8, P.a, P.d, P.c);
    chain(c, 250, W - 250, 110, 26, P.d);
    chain(c, 250, W - 250, H - 110, 26, P.d);
  } else {
    // arched medallion with a peacock pair, flowers and chains
    c.fillStyle = P.c;
    c.beginPath();
    c.moveTo(190, 330);
    c.arc(W / 2, 330, 322, Math.PI, 0);
    c.lineTo(W - 190, 330);
    c.closePath();
    c.fill();
    c.strokeStyle = P.d;
    c.lineWidth = 10;
    c.stroke();
    c.fillStyle = P.bg;
    c.beginPath();
    c.arc(W / 2, 330, 245, Math.PI, 0);
    c.lineTo(W / 2 + 245, 330);
    c.lineTo(W / 2 - 245, 330);
    c.fill();
    peacock(c, W / 2 - 120, 330, 1.05, P, false);
    peacock(c, W / 2 + 120, 330, 1.05, P, true);
    flower(c, W / 2, 170, 62, 10, P.a, P.d, P.b);
    for (const sx of [-1, 1]) {
      flower(c, W / 2 + sx * 400, 190, 62, 8, P.a, P.d, P.b);
      flower(c, W / 2 + sx * 400, 330, 46, 6, P.b, P.d, P.a);
    }
    chain(c, 110, W - 110, 372, 27, P.d);
    chain(c, 110, W - 110, 392, 27, P.a);
    // slogan banner
    c.fillStyle = P.a;
    rr(c, 90, 420, W - 180, 190, 34);
    c.fill();
    c.strokeStyle = P.d;
    c.lineWidth = 8;
    c.stroke();
  }
  // slogans: Urdu + Roman Urdu
  c.textAlign = 'center';
  c.textBaseline = 'middle';
  c.fillStyle = kind === 'coach' ? P.d : '#fff8e1';
  const base = kind === 'coach' ? [165, 258] : [478, 566];
  c.direction = 'rtl';
  c.font = `bold 70px "Noto Nastaliq Urdu", "Geeza Pro", "Noto Naskh Arabic", "Al Nile", Arial, sans-serif`;
  fit(c, sl[0], W - (kind === 'coach' ? 520 : 330), 78);
  c.fillText(sl[0], W / 2, base[0] + 4);
  c.direction = 'ltr';
  c.font = `bold 60px "Marker Felt", "Trebuchet MS", Arial, sans-serif`;
  fit(c, sl[1].toUpperCase(), W - (kind === 'coach' ? 520 : 330), 62);
  c.fillStyle = kind === 'coach' ? '#ffffff' : P.d;
  c.fillText(sl[1].toUpperCase(), W / 2, base[1]);
  if (kind !== 'coach') {
  }
  // sprinkle: small stars / dots for a hand-painted look
  for (let i = 0; i < 40; i++) {
    c.fillStyle = [P.d, P.b, P.a][i % 3];
    c.globalAlpha = 0.9;
    c.beginPath();
    c.arc(100 + r() * (W - 200), 95 + r() * 8 + (i % 2) * (H - 200), 3 + r() * 3, 0, 6.3);
    c.fill();
  }
  c.globalAlpha = 1;
  return cv;
}
function artMat(variant, kind) {
  const key = kind + variant;
  let m = ARTS[key];
  if (!m) {
    const t = texOf(artCanvas(variant, kind));
    m = new THREE.MeshStandardMaterial({ map: t, color: 0xb4b4b4, roughness: 0.8, metalness: 0, envMapIntensity: 0.3, emissive: 0x0c0c0c, emissiveMap: t });
    m.polygonOffset = true;
    m.polygonOffsetFactor = -2;
    m.polygonOffsetUnits = -2;
    bend(m, null, 'plateArt');
    ARTS[key] = m;
  }
  return m;
}

// ---------------------------------------------------------------- placement
// plate height above the ground (m) at the front / rear, plate width; art: truck / bus back panel (centre y, w, h)
const PLACE = {
  mehran: { fy: 0.42, ry: 0.66 }, alto: { fy: 0.42, ry: 0.66 }, cultus: { fy: 0.42, ry: 0.7 },
  corolla: { fy: 0.46, ry: 0.78 }, civic: { fy: 0.44, ry: 0.78 }, city: { fy: 0.44, ry: 0.78 },
  police: { fy: 0.46, ry: 0.78 }, fortuner: { fy: 0.5, ry: 0.95 }, landcruiser: { fy: 0.55, ry: 1.0 }, hilux: { fy: 0.5, ry: 0.8 },
  bolan: { fy: 0.42, ry: 0.78 }, hiace: { fy: 0.46, ry: 0.85 },
  coach: { fy: 0.55, ry: 0.7, w: 0.6, art: { y: 1.6, w: 2.1, h: 0.85 } },
  truck: { fy: 0.75, ry: 0.9, w: 0.62, art: { y: 2.05, w: 2.3, h: 1.62, z: 4.675 }, rz: 4.7 },
  tanker: { fy: 0.75, ry: 1.0, w: 0.62, rz: 4.75 },
  tractor: { fy: 0.6, ry: 0.7, w: 0.4 },
  bike70: { ry: 0.45, w: 0.24, bike: true }, bike1000: { ry: 0.5, w: 0.26, bike: true },
};
const placed = new Map(); // type → { front, rear, art }
const ray = new THREE.Raycaster();
function meshesOf(v) {
  const out = [];
  const root = v.glb ? v.glb.obj : v.model;
  const src = root.isLOD ? root.levels[0].object : root;
  src.traverse((o) => o.isMesh && o.visible && out.push(o));
  return out;
}
function probe(meshes, y, zStart, dir, x = 0) {
  ray.set(new THREE.Vector3(x, y, zStart), new THREE.Vector3(0, 0, dir));
  ray.far = 12;
  const hits = ray.intersectObjects(meshes, false);
  for (const h of hits) {
    const m = h.object.material;
    if (m && !Array.isArray(m) && m.transparent && m.opacity < 0.5) continue;
    return h;
  }
  return null;
}
function place(v) {
  const P = PLACE[v.type] || PLACE.corolla;
  v.root.updateMatrixWorld(true);
  const meshes = meshesOf(v);
  const box = new THREE.Box3().setFromObject(v.model);
  const out = {};
  for (const side of ['front', 'rear']) {
    if (P.bike && side === 'front') continue;
    const sign = side === 'rear' ? 1 : -1;
    const y0 = side === 'rear' ? P.ry : P.fy;
    const zEdge = sign > 0 ? box.max.z : box.min.z;
    // flat plate (no tilt) just clear of the highest point of the surface behind it, so no corner sinks into the body
    const n = new THREE.Vector3(0, 0, sign);
    let zz = null;
    for (const dy of [-0.1, -0.05, 0, 0.05, 0.1]) for (const dx of [-0.2, 0, 0.2]) {
      const h = probe(meshes, y0 + dy, zEdge + sign * 1.5, -sign, dx);
      if (h) zz = zz == null ? h.point.z : sign > 0 ? Math.max(zz, h.point.z) : Math.min(zz, h.point.z);
    }
    const pos = new THREE.Vector3(0, y0, zz ?? P[side === 'rear' ? 'rz' : 'fz'] ?? zEdge);
    pos.addScaledVector(n, 0.012);
    const q = new THREE.Quaternion();
    if (sign < 0) q.setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.PI);
    out[side] = { pos, quat: q };
  }
  // [plates] merge: the GLB truck carries its own painted Pakistani truck art; panel only on the procedural truck / coach
  if (P.art && !(v.glb && v.type === 'truck')) {
    let z = P.art.z;
    if (z == null) {
      z = -Infinity;
      for (const x of [-0.9, -0.45, 0, 0.45, 0.9]) for (const dy of [-0.4, -0.2, 0, 0.2, 0.4]) {
        const h = probe(meshes, P.art.y + dy, box.max.z + 1.5, -1, x);
        if (h) z = Math.max(z, h.point.z);
      }
      z = (Number.isFinite(z) ? z : box.max.z) + 0.02;
    }
    out.art = { y: P.art.y, z, w: P.art.w, h: P.art.h };
  }
  out.w = P.w ?? Math.min(0.54, Math.max(0.4, v.w * 0.29));
  return out;
}

// ---------------------------------------------------------------- public: attach / set
export function attachPlates(v) {
  if (v.plates || !v.model) return;
  try {
    ensureAtlas();
    // hide the foreign number plate baked into a model (tools/debadge-models.mjs names its material "licence_plate")
    if (v.glb) v.glb.obj.traverse((o) => {
      if (o.isMesh && [].concat(o.material).some((m) => /licen[sc]e_?plate|number_?plate/i.test(m?.name || '') || /licen[sc]e_?plate|number_?plate/i.test(o.name || ''))) o.visible = false;
    });
    let pl = placed.get(v.type);
    if (!pl) placed.set(v.type, (pl = place(v)));
    const group = new THREE.Group();
    group.name = 'plates';
    const mk = (side) => {
      if (!pl[side]) return null;
      const m = new THREE.Mesh(slotGeo[0], atlasMat);
      m.name = 'plate_' + side;
      m.position.copy(pl[side].pos);
      m.quaternion.copy(pl[side].quat);
      m.scale.setScalar(pl.w * 1.0);
      m.castShadow = m.receiveShadow = false;
      group.add(m);
      return m;
    };
    const plates = { front: mk('front'), rear: mk('rear'), art: null, group };
    if (pl.art) {
      const kind = v.type === 'coach' ? 'coach' : 'truck';
      const a = new THREE.Mesh(new THREE.PlaneGeometry(pl.art.w, pl.art.h), artMat(0, kind));
      a.name = 'truck_art';
      a.position.set(0, pl.art.y, pl.art.z);
      group.add(a);
      plates.art = a;
      plates.kind = kind;
    }
    v.model.add(group);
    v.plates = plates;
    setPlateSeed(v, 0);
  } catch (e) {
    console.warn('[plates] attach failed', e);
  }
}
const mix = (s) => {
  let x = (Math.imul((s | 0) ^ 0x9e3779b9, 2654435761) >>> 0) ^ 0x85ebca6b;
  x = Math.imul(x ^ (x >>> 15), 2246822519) >>> 0;
  return (x ^ (x >>> 13)) >>> 0;
};
export function setPlateSeed(v, seed) {
  const p = v.plates;
  if (!p) return;
  const h = mix(seed);
  const slot = h % N;
  for (const m of [p.front, p.rear]) {
    if (!m) continue;
    m.geometry = slotGeo[slot];
    m.material = atlasMat;
  }
  if (p.art) p.art.material = artMat((h >>> 8) % PAL.length, p.kind);
}
export function setPlate(v, plate) {
  const p = v.plates;
  if (!p) return;
  const pl = sanitizePlate(plate);
  const mat = customMat(pl);
  for (const m of [p.front, p.rear]) {
    if (!m) continue;
    m.geometry = fullGeo;
    m.material = mat;
  }
}

// ---------------------------------------------------------------- garage editor
export function mountPlateEditor(host, profile, onChange) {
  const cur = () => sanitizePlate(profile.plate || DEFAULT_PLATE);
  const root = document.createElement('div');
  root.className = 'plate-editor';
  const title = document.createElement('div');
  title.className = 'up-title';
  title.innerHTML = '<b>Number plate</b><span class="ur">نمبر پلیٹ</span>';
  const cv = document.createElement('canvas');
  cv.width = 512;
  cv.height = 256;
  cv.className = 'plate-prev';
  const input = document.createElement('input');
  input.type = 'text';
  input.maxLength = PLATE_MAX;
  input.autocomplete = 'off';
  input.spellcheck = false;
  input.placeholder = 'e.g. PAPA KI PARI';
  input.className = 'plate-input';
  input.value = cur().t;
  input.setAttribute('aria-label', 'Number plate text');
  const note = document.createElement('small');
  note.textContent = 'A-Z, 0-9, space and hyphen, up to 10 characters. Others see it too.';
  const chips = document.createElement('div');
  chips.className = 'chips';
  const btns = {};
  const draw = () => {
    const p = cur();
    drawPlate(cv, p.t, p.s);
    for (const [k, b] of Object.entries(btns)) b.classList.toggle('sel', k === p.s);
  };
  const commit = () => {
    const p = sanitizePlate({ t: input.value, s: cur().s });
    profile.plate = p;
    draw();
    onChange?.(p);
  };
  input.addEventListener('input', () => {
    const t = sanitizePlateText(input.value.toUpperCase());
    const pos = input.selectionStart;
    input.value = input.value.toUpperCase().replace(/[^A-Z0-9 \-]/g, '');
    input.setSelectionRange?.(pos, pos);
    profile.plate = sanitizePlate({ t: t || DEFAULT_PLATE.t, s: cur().s });
    draw();
    onChange?.(profile.plate);
  });
  input.addEventListener('blur', () => {
    input.value = cur().t;
  });
  for (const s of PLATE_STYLES) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'chip own';
    b.textContent = PLATE_STYLE_NAMES[s];
    b.addEventListener('click', () => {
      profile.plate = { t: cur().t, s };
      draw();
      onChange?.(profile.plate);
    });
    btns[s] = b;
    chips.appendChild(b);
  }
  const rand = document.createElement('button');
  rand.type = 'button';
  rand.className = 'chip own';
  rand.textContent = 'Surprise me';
  rand.addEventListener('click', () => {
    const r = rng((Math.random() * 1e9) | 0);
    const p = sanitizePlate(plateFor(r));
    profile.plate = p;
    input.value = p.t;
    draw();
    onChange?.(p);
  });
  chips.appendChild(rand);
  root.append(title, cv, input, chips, note);
  host.appendChild(root);
  draw();
  void commit;
  return root;
}

// ---------------------------------------------------------------- dev showroom hook (dev-plates.html)
export function devAttach(v, i, q) {
  attachPlates(v);
  if (q.get('plate')) setPlate(v, { t: q.get('plate'), s: q.get('style') || 'punjab' });
  else setPlateSeed(v, +(q.get('seed') ?? 0) + i * 5);
}
