// The M-2 world: sky, road, rails, median, region scenery streamed in 1-km chunks, signs, weather.
import * as THREE from 'three';
import { HDRLoader } from 'three/addons/loaders/HDRLoader.js';
import { bend, PU, fogRotU, fogHorU, setFogHorizon, FOG_HORIZON_W } from './bend.js';
import { GeoBuilder } from './geo.js';
import { mulberry32 } from './rng.js';
import { makeVehicle } from './vehicles.js';
import { vegetation } from './trees.js';
import { roadChunk } from './road.js'; // [road]
import { buildBarriers } from './barriers.js'; // [wheels]
import { railGapExtra, blocked as restBlocked, treeSpots as restTreeSpots } from './restlayout.js'; // [rest]
import { bldInit, bldChunk, bldDisposed, bldUpdate, bldBlocked, bldBandBlocked } from './buildings.js'; // [buildings]
import { Terrain, GROUND_CUT_GLSL } from './terrain.js'; // real-DEM mountains (Salt Range, Potohar, Margalla)
import {
  KM, PLACES, RIVERS, SERVICE, POLICE_POSTS, WEATHER, limitFor, LINE_X, LANE_X, RAIL_X, ROAD_HALF, MEDIAN_HALF,
  regionAt, kmToZ, ROUTE_KM, // [road]
} from './config.js';

const C = {
  concrete: 0xb9b5ab, concreteDark: 0x8f8b82, concreteLight: 0xd2cfc6, galv: 0x9aa0a6, asphalt: 0x3c3c3f,
  glass: 0x1b2833, trunk: 0x5b4632, eucTrunk: 0xd8d0c0,
  leaf: [0x3c6b2b, 0x4f7d33, 0x2f5a25, 0x5b8a3a, 0x46752f],
  brick: [0xa4573a, 0xb5653f, 0x9a4f36, 0xc9a27a, 0xe2dccb, 0xd8c7a0],
  salt: [0x9c7b5b, 0xb08d6a, 0x8a6e55, 0xa38866, 0xb98a7a, 0x7d6450],
  pot: [0xa07850, 0x8f6a48, 0xb08860, 0x94704c],
};
const FONT = '"Segoe UI", "Helvetica Neue", Arial, sans-serif';
const URDU = '"Noto Nastaliq Urdu", "Jameel Noori Nastaleeq", "Urdu Typesetting", "Geeza Pro", "Noto Naskh Arabic", Tahoma, sans-serif';
const SLOGANS = [
  ['USE RIGHT LANE FOR OVERTAKING ONLY', 'اوورٹیکنگ کے لیے دائیں لین استعمال کریں'],
  ['FASTEN YOUR SEAT BELT', 'سیٹ بیلٹ باندھیں'],
  ['NO MOBILE PHONE WHILE DRIVING', 'دورانِ ڈرائیونگ موبائل فون استعمال نہ کریں'],
  ['KEEP SAFE DISTANCE', 'مناسب فاصلہ رکھیں'],
  ['TIRED? TAKE REST AT SERVICE AREA', 'تھکاوٹ ہو تو آرام کریں'],
  ['MOTORWAY POLICE HELPLINE 130', 'موٹروے پولیس ہیلپ لائن ۱۳۰'],
  ['LANE DISCIPLINE SAVES LIVES', 'لین کی پابندی کریں'],
  ['SPEED LIMIT 120 km/h', 'رفتار کی حد ۱۲۰ کلومیٹر'], // [road]
  ["DON'T USE MOBILE PHONE", 'موبائل فون استعمال نہ کریں'],
  ['HEAVY TRAFFIC KEEP LEFT', 'بھاری ٹریفک بائیں جانب رہیں'],
  ['USE SEAT BELT', 'سیٹ بیلٹ استعمال کریں'],
  ['IN FOG: SLOW DOWN, LOW BEAM ON', 'دھند میں رفتار کم رکھیں'],
];

// ---------------------------------------------------------------- real sky & ground (CC0, see public/assets/CREDITS.md)
const TOUCH = matchMedia('(pointer: coarse)').matches;
const SKY_DIR = 'assets/sky/';
const TEX_DIR = 'assets/textures/';
// Each weather shows a Poly Haven "puresky" HDRI, pre-baked (see CREDITS.md) into
//   <file>.jpg / <file>_m.jpg : the visible sky band (+90°..-4° elevation), ACES-tonemapped sRGB, 4096 / 2048 wide,
//                               already rotated so its sun sits at WEATHER[key].sunDir's azimuth
//   <file>_env.hdr            : 512x256 lighting HDR (same rotation, sun clamped, lower half = lit ground) → PMREM
// sunElev is the photo's real sun (moon) elevation: the directional light uses it so shadows/highlights match.
// Light values are derived from each HDRI's measured sky/sun irradiance and then tuned by eye.
const SKY = {
  day: {
    file: 'day', sunElev: 47.9, gain: 1, fogNear: 150, fogFar: 1000, exposure: 1.0,
    sun: 2.7, sunLight: 0xfff3dc, hemi: 1.25, hemiSky: 0xc4d4f2, hemiGround: 0x8a7a58, env: 0.9,
  },
  sunset: {
    file: 'sunset', sunElev: 4.6, gain: 1, fogNear: 110, fogFar: 850, exposure: 1.0,
    sun: 2.1, sunLight: 0xffa060, hemi: 0.72, hemiSky: 0xd2c4c8, hemiGround: 0x5e4a3a, env: 0.8,
  },
  night: {
    file: 'night', sunElev: 17.0, gain: 1, fogNear: 60, fogFar: 600, exposure: 1.2,
    sun: 0.4, sunLight: 0xa8bbee, hemi: 0.62, hemiSky: 0x5d6d9c, hemiGround: 0x121216, env: 1.0,
  },
  fog: {
    file: 'fog', sunElev: 40, gain: 1, fogNear: 6, fogFar: 165, exposure: 1.0,
    sun: 0.4, sunLight: 0xffffff, hemi: 1.55, hemiSky: 0xe6e8ea, hemiGround: 0x8a8a80, env: 0.9,
  },
};
const SKY_CROP = -4 * Math.PI / 180; // bottom of the baked sky band
const SKY_DRIFT = 0.05 / 360; // very slow sky rotation (turns per second); sun light & reflections follow it
// mean linear colour of each ground texture: detail = texture / mean, so tiling detail never shifts the base colour
const TEXM = {
  asphalt: [0.238, 0.222, 0.21], macro: [0.134, 0.123, 0.137], grass: [0.169, 0.121, 0.024], verge: [0.156, 0.118, 0.048],
  soil: [0.132, 0.099, 0.06], dirt: [0.206, 0.117, 0.055], concrete: [0.203, 0.148, 0.093], dry: [0.417, 0.295, 0.194],
};
const glv3 = (a) => `vec3(${a.map((v) => v.toFixed(4)).join(',')})`;
const glLum = (a) => (0.2126 * a[0] + 0.7152 * a[1] + 0.0722 * a[2]).toFixed(4);

const shade = (hex, f) => {
  const r = Math.min(255, ((hex >> 16) & 255) * f), g = Math.min(255, ((hex >> 8) & 255) * f), b = Math.min(255, (hex & 255) * f);
  return (r << 16) | (g << 8) | b;
};
const pickc = (r, arr) => arr[(r() * arr.length) | 0];

// ---------------------------------------------------------------- trees (realistic instanced species: trees.js)
// b.veg collects this chunk's trees (set up next to the median hedge in _buildChunk); a builder without it
// falls back to the old simple shapes. paint = lime-washed trunk base (roadside rows).
function treeRound(b, r, x, z, s = 1) {
  const k = r();
  if (b.veg) return b.veg.tree(k < 0.5 ? 'shisham' : k < 0.8 ? 'neem' : 'kikar', x, z, s);
  b.add('cyl6', x, 2.4 * s, z, 0.45 * s, 4.8 * s, 0.45 * s, C.trunk);
  b.add('ico', x, 5.8 * s, z, 5.5 * s, 4.4 * s, 5.5 * s, pickc(r, C.leaf), k * 6);
}
function treeEuc(b, r, x, z, paint = 0) {
  if (b.veg) return b.veg.tree('euc', x, z, 1, paint);
  b.add('cyl6', x, 7, z, 0.4, 14, 0.4, C.eucTrunk);
  b.add('ico', x, 14, z, 3.8, 9, 3.8, 0x6d8a4a, r() * 6);
}
function treePoplar(b, r, x, z, paint = 0) {
  if (b.veg) return b.veg.tree('poplar', x, z, 1, paint);
  treeEuc(b, r, x, z);
}
function treeAcacia(b, r, x, z) {
  if (b.veg) return b.veg.tree('kikar', x, z, 0.85 + r() * 0.35);
  b.add('cyl6', x, 2, z, 0.35, 4, 0.35, C.trunk);
  b.add('ico', x, 4.6, z, 6.5, 1.6, 6.5, 0x6b7a3a, r() * 6);
}
function treePine(b, r, x, z) {
  if (b.veg) return b.veg.tree('pine', x, z, 0.85 + r() * 0.3);
  b.add('cyl6', x, 2.4, z, 0.4, 4.8, 0.4, C.trunk);
  b.add('cone', x, 7, z, 4.3, 9, 4.3, 0x2d4f2a, r() * 6);
}
// Salt Range scrub: kikar / phulai, wild olive (kao) and the odd chir pine
function treeScrub(b, r, x, z) {
  const k = r();
  if (!b.veg) return treeAcacia(b, r, x, z);
  if (k < 0.42) b.veg.tree('olive', x, z, 0.75 + r() * 0.6);
  else if (k < 0.78) b.veg.tree('kikar', x, z, 0.75 + r() * 0.35);
  else b.veg.tree('pine', x, z, 0.75 + r() * 0.35);
}
// a planted line of trees along a field edge (safeda, shisham / neem, kikar) with a few gaps
function treeRow(b, r, x0, z0, x1, z1, gap, ok) {
  const n = Math.max(1, Math.floor(Math.hypot(x1 - x0, z1 - z0) / gap)), k = r();
  for (let j = 0; j <= n; j++) {
    const x = x0 + ((x1 - x0) * j) / n + (r() - 0.5) * 1.5, z = z0 + ((z1 - z0) * j) / n + (r() - 0.5) * 1.5;
    if (r() < 0.12 || !ok(z)) continue;
    if (k < 0.45) treeEuc(b, r, x, z);
    else if (k < 0.85) treeRound(b, r, x, z, 0.8 + r() * 0.4);
    else treeAcacia(b, r, x, z);
  }
}
// [water] shared river material: a dark silty base (the Chenab, Jhelum and Soan run green-brown with sediment), near-mirror
// gloss so the sky reflects with Fresnel, and two scrolling layers of procedural ripple normals.
let waterMat = null;
function waterNormalTex() {
  const N = 256, c = document.createElement('canvas');
  c.width = c.height = N;
  const g = c.getContext('2d'), img = g.createImageData(N, N);
  // sum of a few tileable sine waves -> height; normal from its gradient
  const waves = [];
  let seed = 7;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  for (let k = 0; k < 9; k++) waves.push({ kx: Math.round(1 + rnd() * 7) * (rnd() < 0.5 ? -1 : 1), ky: Math.round(1 + rnd() * 9), a: 0.6 / (1 + k * 0.5), ph: rnd() * 6.28 });
  const h = (x, y) => waves.reduce((sum, w) => sum + w.a * Math.sin(((w.kx * x + w.ky * y) / N) * Math.PI * 2 + w.ph), 0);
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    const dx = h(x + 1, y) - h(x - 1, y), dy = h(x, y + 1) - h(x, y - 1);
    const nx = -dx * 0.9, ny = -dy * 0.9, nz = 1, l = Math.hypot(nx, ny, nz), o = (y * N + x) * 4;
    img.data[o] = (nx / l * 0.5 + 0.5) * 255;
    img.data[o + 1] = (ny / l * 0.5 + 0.5) * 255;
    img.data[o + 2] = (nz / l * 0.5 + 0.5) * 255;
    img.data[o + 3] = 255;
  }
  g.putImageData(img, 0, 0);
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.anisotropy = 8;
  return t;
}
function getWaterMat() {
  if (waterMat) return waterMat;
  const n1 = waterNormalTex();
  n1.repeat.set(400, 30);
  waterMat = bend(new THREE.MeshStandardMaterial({ color: 0x2f3a30, roughness: 0.06, metalness: 0, normalMap: n1, normalScale: new THREE.Vector2(0.35, 0.35), envMapIntensity: 1.0 }), (sh) => {
    // a second, slower ripple layer at another scale and direction (breaks up the tiling); scrolls with time
    sh.uniforms.uWT = WATER_T;
    sh.fragmentShader = 'uniform float uWT;\n' + sh.fragmentShader.replace('#include <normal_fragment_maps>', `
      vec3 mapN = texture2D( normalMap, vNormalMapUv + vec2( uWT * 0.011, uWT * 0.023 ) ).xyz * 2.0 - 1.0;
      vec3 mapN2 = texture2D( normalMap, vNormalMapUv * 0.37 + vec2( -uWT * 0.007, uWT * 0.009 ) ).xyz * 2.0 - 1.0;
      mapN = normalize( vec3( ( mapN.xy + mapN2.xy ) * normalScale, mapN.z * mapN2.z ) );
      normal = normalize( tbn * mapN );`);
  }, 'water');
  return waterMat;
}
export const WATER_T = { value: 0 };
// [water] rivers run 7 m below the deck; the ground plane opens over each river span (RIVER_U: zStart, zEnd)
const RIVER_Y = -7;
const RIVER_N = 4;
export const RIVER_U = { value: Array.from({ length: RIVER_N }, (_, k) => {
  const rv = RIVERS[k];
  return rv ? new THREE.Vector2(kmToZ(rv.from) - 4, kmToZ(rv.to) + 4) : new THREE.Vector2(1e9, 1e9);
}) };
let bankMat = null;
const getBankMat = () => (bankMat ||= bend(new THREE.MeshLambertMaterial({ color: 0xb7a37c }), null, 'bank'));

// Keep trees off interchange bridges / embankments / slip roads, service areas, toll plazas and police posts
// (their footprints reach into neighbouring chunks, so every chunk checks all of them).
const CLEAR_IC = PLACES.filter((p) => p.type === 'ic').map((p) => kmToZ(p.km));
const CLEAR_TOLL = PLACES.filter((p) => p.type === 'toll').map((p) => kmToZ(p.km));
const CLEAR_SA = SERVICE.map((s) => kmToZ(s.km));
const CLEAR_PP = POLICE_POSTS.map((km) => kmToZ(km));
function treeClear(x, z, skipBld) { // [buildings] skipBld: the building layout itself asks without its own footprints
  const ax = Math.abs(x);
  for (const c of CLEAR_IC) {
    const dz = Math.abs(z - c);
    if ((dz < 16 && ax < 126) || (dz < 186 && ax > 12 && ax < 48)) return false; // bridge + embankments, slip roads
  }
  for (const c of CLEAR_SA) if (Math.abs(z - c) < 100 && ax < 116 && x > 0) return false; // [rest] left side: restBlocked
  if (restBlocked(x, z)) return false; // [rest]
  for (const c of CLEAR_TOLL) if (Math.abs(z - c) < 25 && ax < 52) return false;
  for (const c of CLEAR_PP) if (Math.abs(z - c) < 24 && x > -44 && x < -16) return false;
  return skipBld || !bldBlocked(x, z); // [buildings] trees keep out of houses, walls, kilns
}
// median hedge: none inside an overpass pier or across a toll plaza
const hedgeClear = (z) => !CLEAR_IC.some((c) => Math.abs(z - c) < 4.5) && !CLEAR_TOLL.some((c) => Math.abs(z - c) < 25);
function shrub(b, r, x, z, col) {
  const s = 0.8 + r() * 1.5;
  const rot = r() * 6;
  if (b.veg) return b.veg.tree('olive', x, z, 0.25 + s * 0.15); // real scrub instead of a flat green icosahedron
  b.add('ico', x, s * 0.3, z, s * 1.4, s, s * 1.4, col, rot);
}
const NOBOX = { add() {}, veg: null }; // [buildings] the old box houses draw nothing now (buildings.js builds real ones) but keep the random stream
function house(b, r, x, z, sc = 1, palette = C.brick) {
  const B = b.skipBoxes ? NOBOX : b; // [buildings]
  const w = (6 + r() * 5) * sc, d = (6 + r() * 5) * sc, h = (3 + r() * (r() < 0.3 ? 4 : 1.5)) * sc;
  const col = pickc(r, palette);
  B.add('box', x, h / 2, z, w, h, d, col);
  B.add('box', x, h + 0.25, z, w + 0.2, 0.5, d + 0.2, shade(col, 0.85));
  if (r() < 0.4) B.add('cyl', x + w * 0.25, h + 1.0, z, 1.1, 1.1, 1.1, 0x1a1a1a);
  B.add('box', x, 1.1, z + d / 2 + 0.03, 1.1, 2.2, 0.06, 0x4a3020);
  B.add('box', x + w * 0.3, 1.6, z + d / 2 + 0.03, 0.9, 0.8, 0.06, 0x2a3440);
}
function mosque(b, x, z, s = 1) {
  b.add('box', x, 2.6 * s, z, 9 * s, 5.2 * s, 9 * s, 0xf1efe6);
  b.add('dome', x, 5.2 * s, z, 6 * s, 5 * s, 6 * s, 0x3f8f5a);
  b.add('cone', x, 7.9 * s, z, 0.3 * s, 1.2 * s, 0.3 * s, 0xd4af37);
  for (const dx of [-1, 1]) {
    b.add('cyl6', x + dx * 4.6 * s, 8 * s, z + 4.6 * s, 1 * s, 16 * s, 1 * s, 0xf1efe6);
    b.add('cyl6', x + dx * 4.6 * s, 12 * s, z + 4.6 * s, 1.5 * s, 0.4 * s, 1.5 * s, 0xe0ddd0);
    b.add('cone', x + dx * 4.6 * s, 16.9 * s, z + 4.6 * s, 1.3 * s, 1.8 * s, 1.3 * s, 0x3f8f5a);
  }
}
function powerLine(b, x, z0, z1) {
  for (let z = z0 - 25; z > z1; z -= 50) {
    b.add('cyl6', x, 5, z, 0.32, 10, 0.32, 0xa8a49a);
    b.add('box', x, 9.5, z, 2.6, 0.16, 0.16, 0x6e6a62);
  }
  for (const dx of [-1.1, 0, 1.1]) b.add('box', x + dx, dx === 0 ? 9.2 : 9.45, (z0 + z1) / 2, 0.04, 0.04, z0 - z1, 0x222222);
}
function simpleCar(b, x, z, col, ry = 0) {
  b.add('box', x, 0.55, z, 1.75, 0.7, 4.3, col, ry);
  b.add('box', x, 1.1, z + 0.2 * Math.cos(ry), 1.5, 0.5, 2.2, C.glass, ry);
}

function roundRect(g, x, y, w, h, r) {
  g.beginPath();
  g.moveTo(x + r, y);
  g.arcTo(x + w, y, x + w, y + h, r);
  g.arcTo(x + w, y + h, x, y + h, r);
  g.arcTo(x, y + h, x, y, r);
  g.arcTo(x, y, x + w, y, r);
  g.closePath();
}
function fit(g, text, x, y, maxW, size, font, weight = 'bold', align = 'left') {
  g.textAlign = align;
  do {
    g.font = `${weight} ${size}px ${font}`;
    size -= 2;
  } while (g.measureText(text).width > maxW && size > 10);
  g.fillText(text, x, y);
}
function board(g, W, H, bg) {
  g.fillStyle = bg;
  g.fillRect(0, 0, W, H);
  g.strokeStyle = '#ffffff';
  g.lineWidth = Math.max(5, H * 0.03);
  const m = H * 0.05;
  roundRect(g, m, m, W - 2 * m, H - 2 * m, H * 0.06);
  g.stroke();
}

export class World {
  constructor(scene, renderer) {
    this.scene = scene;
    this.renderer = renderer;
    this.maxAniso = renderer.capabilities.getMaxAnisotropy();
    this.chunks = new Map();
    this.texCache = new Map();
    this.matCache = new Map();
    this.planeGeos = new Map();
    this.staticMat = bend(new THREE.MeshLambertMaterial({ vertexColors: true }));
    this.lampMat = bend(new THREE.MeshBasicMaterial({ vertexColors: true }));
    this.strips = [];
    this.routeGroup = new THREE.Group();
    scene.add(this.routeGroup);
    this.lastCi = null;
    bldInit(this, (x, z) => treeClear(x, z, true)); // [buildings]
    this._initSky();
    this._initLights();
    this._initGround();
    this._initRoad();
    this.setWeather('day');
  }

  // ---------------------------------------------------------------- textures
  _canvas(w, h, draw) {
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    draw(c.getContext('2d'), w, h);
    const t = new THREE.CanvasTexture(c);
    t.colorSpace = THREE.SRGBColorSpace;
    t.anisotropy = Math.min(8, this.maxAniso);
    return t;
  }
  _cached(key, w, h, draw) {
    let t = this.texCache.get(key);
    if (!t) this.texCache.set(key, (t = this._canvas(w, h, draw)));
    return t;
  }

  _fieldTex(kind) {
    return this._canvas(1024, 1024, (g, W, H) => {
      const r = mulberry32(kind === 'farm' ? 11 : 23);
      if (kind === 'farm') {
        g.fillStyle = '#857656'; // earthen bunds between fields
        g.fillRect(0, 0, W, H);
        // Punjab crop patchwork (wheat, berseem fodder, sugarcane, mustard, fallow & ploughed soil, stubble)
        const cols = ['#6d8c3a', '#56762e', '#47702a', '#5c6f2f', '#8a9a48', '#b5a33e', '#8b7a5a', '#7a6448', '#a39462', '#7f8a4a', '#9aa255', '#4f6a2c', '#66843a'];
        let y = 0;
        while (y < H) {
          const fh = Math.min(H - y, 60 + r() * 140);
          let x = 0;
          while (x < W) {
            const fw = Math.min(W - x, 50 + r() * 160);
            g.fillStyle = pickc(r, cols);
            g.fillRect(x + 2, y + 2, fw - 4, fh - 4);
            g.globalAlpha = 0.13;
            g.strokeStyle = '#26361a';
            g.lineWidth = 2;
            const vert = r() < 0.5;
            for (let k = 5; k < (vert ? fw : fh) - 3; k += 7) {
              g.beginPath();
              if (vert) { g.moveTo(x + k, y + 3); g.lineTo(x + k, y + fh - 3); }
              else { g.moveTo(x + 3, y + k); g.lineTo(x + fw - 3, y + k); }
              g.stroke();
            }
            g.globalAlpha = 1;
            x += fw;
          }
          y += fh;
        }
      } else {
        g.fillStyle = '#9a7f5c';
        g.fillRect(0, 0, W, H);
        const cols = ['#8a6e4e', '#a88d68', '#7f6a52', '#b39570', '#94785a', '#a07a5a'];
        for (let i = 0; i < 260; i++) {
          g.globalAlpha = 0.35 + r() * 0.4;
          g.fillStyle = pickc(r, cols);
          g.beginPath();
          g.ellipse(r() * W, r() * H, 20 + r() * 90, 12 + r() * 60, r() * 3, 0, Math.PI * 2);
          g.fill();
        }
        g.globalAlpha = 0.5;
        g.strokeStyle = '#6a5440';
        for (let i = 0; i < 40; i++) {
          g.lineWidth = 1 + r() * 3;
          g.beginPath();
          let x = r() * W, y = r() * H;
          g.moveTo(x, y);
          for (let k = 0; k < 8; k++) g.lineTo((x += (r() - 0.5) * 60), (y += (r() - 0.5) * 60));
          g.stroke();
        }
        g.globalAlpha = 0.8;
        for (let i = 0; i < 900; i++) {
          g.fillStyle = r() < 0.6 ? '#5d6a3a' : '#4a5530';
          g.beginPath();
          g.arc(r() * W, r() * H, 1.5 + r() * 3.5, 0, Math.PI * 2);
          g.fill();
        }
        g.globalAlpha = 1;
      }
      const img = g.getImageData(0, 0, W, H);
      const d = img.data;
      for (let i = 0; i < d.length; i += 4) {
        const n = (r() - 0.5) * 22;
        d[i] += n; d[i + 1] += n; d[i + 2] += n;
      }
      g.putImageData(img, 0, 0);
    });
  }

  // Road layout (lanes, markings, shoulders). The asphalt grain itself comes from the CC0 asphalt texture blended
  // in the road shader, so this canvas only carries the albedo layout; 2048 px across on desktop keeps lines crisp.
  _roadTex() {
    return this._canvas(TOUCH ? 1024 : 2048, 512, (g, W, H) => {
      const px = (x) => ((x + ROAD_HALF) / (ROAD_HALF * 2)) * W;
      const py = (m) => (m / 18) * H;
      const band = (x0, x1, color) => {
        g.fillStyle = color;
        g.fillRect(px(x0), 0, px(x1) - px(x0), H);
      };
      // [render] worn motorway asphalt: lane / shoulder tones only. Wheel paths, patches, sealed cracks and the
      // milled rumble strips are procedural in the road shader (world-space, so they never repeat every 18 m).
      band(-ROAD_HALF, ROAD_HALF, '#59595b');
      for (const s of [-1, 1]) {
        const o = (a, b, c) => band(Math.min(s * a, s * b), Math.max(s * a, s * b), c);
        o(RAIL_X, ROAD_HALF, '#8a7f6c');
        o(13.5, RAIL_X, '#615e5b');
        o(MEDIAN_HALF, 2.7, '#5f5f61');
      }
      band(-MEDIAN_HALF, MEDIAN_HALF, '#55803a');
      // gravel / dust creeping onto the outer edge of each shoulder
      for (const s of [-1, 1]) {
        const x0 = s * (RAIL_X - 1.3), x1 = s * (RAIL_X - 0.1);
        const gr = g.createLinearGradient(px(x0), 0, px(x1), 0);
        gr.addColorStop(0, 'rgba(150,138,114,0)');
        gr.addColorStop(1, 'rgba(150,138,114,0.55)');
        g.fillStyle = gr;
        g.fillRect(Math.min(px(x0), px(x1)), 0, Math.abs(px(x1) - px(x0)), H);
      }
      const line = (x, w, color, dashed) => {
        g.fillStyle = color;
        if (dashed) g.fillRect(px(x - w / 2), py(0), px(x + w / 2) - px(x - w / 2), py(6));
        else g.fillRect(px(x - w / 2), 0, px(x + w / 2) - px(x - w / 2), H);
      };
      for (const s of [-1, 1]) {
        line(s * 13.5, 0.2, '#efefe8', false);
        line(s * 2.7, 0.15, '#e8c02a', false);
        line(s * 9.9, 0.15, '#efefe8', true);
        line(s * 6.3, 0.15, '#efefe8', true);
      }
      // wear on the paint: tyre abrasion speckle (the asphalt shows through) and paler, slightly greyer edges
      const rr = mulberry32(77);
      const lineXs = [];
      for (const s of [-1, 1]) lineXs.push([s * 13.5, 0.2], [s * 2.7, 0.15], [s * 9.9, 0.15], [s * 6.3, 0.15]);
      for (let i = 0; i < (TOUCH ? 1800 : 5200); i++) {
        const [lx, lw] = lineXs[(rr() * lineXs.length) | 0];
        g.fillStyle = `rgba(88,88,90,${0.35 + rr() * 0.5})`;
        const w = (0.01 + rr() * 0.05) * (W / 37), h = (0.02 + rr() * 0.12) * (H / 18);
        g.fillRect(px(lx + (rr() - 0.5) * lw), rr() * H, w, h);
      }
    });
  }

  _railTex() {
    return this._canvas(256, 128, (g, W, H) => {
      g.clearRect(0, 0, W, H);
      g.fillStyle = '#5d6166';
      g.fillRect(4, 22, 14, H - 22);
      g.fillStyle = '#b9bec4';
      g.fillRect(0, 6, W, 42);
      g.fillStyle = '#8e949a';
      g.fillRect(0, 20, W, 5);
      g.fillRect(0, 33, W, 5);
      g.fillStyle = '#d5d9de';
      g.fillRect(0, 8, W, 4);
    });
  }


  // ---------------------------------------------------------------- static parts
  // Sky dome: a real photographic sky (baked Poly Haven HDRI, loaded async per weather) over the old procedural
  // gradient, which stays as the fallback until the photo arrives (or if it fails). Below the horizon it shows the
  // per-direction horizon colour that bend.js also uses as fog colour, so distant ground melts into the sky.
  _initSky() {
    this.skyU = {
      uTop: { value: new THREE.Color() }, uHor: { value: new THREE.Color() }, uBot: { value: new THREE.Color() },
      uSunDir: { value: new THREE.Vector3(0, 1, 0) }, uSunCol: { value: new THREE.Color() },
      uStars: { value: 0 }, uSunSize: { value: 1 },
      uSkyMap: { value: null }, uMapMix: { value: 0 }, uGain: { value: 1 }, uRot: fogRotU, uFogHor: fogHorU,
      uInvAces: { value: 0 }, uExp: { value: 1 }, // [render] post-fx on: write ACES^-1(sky) so the composite's ACES returns the photo unchanged
    };
    const mat = new THREE.ShaderMaterial({
      uniforms: this.skyU,
      side: THREE.BackSide,
      depthWrite: false,
      vertexShader: `varying vec3 vDir;
        void main(){ vDir = normalize(position); vec4 p = projectionMatrix * modelViewMatrix * vec4(position,1.0); gl_Position = p.xyww; }`,
      fragmentShader: `uniform vec3 uTop, uHor, uBot, uSunCol, uSunDir; uniform float uStars, uSunSize, uMapMix, uGain, uRot;
        uniform sampler2D uSkyMap, uFogHor; varying vec3 vDir; uniform float uInvAces, uExp;
        // [render] inverse of three's ACES filmic fit (see postfx.js)
        vec3 acesInv(vec3 t, float ex) {
          const mat3 Mi = mat3(vec3(0.59719, 0.07600, 0.02840), vec3(0.35458, 0.90834, 0.13383), vec3(0.04823, 0.01566, 0.83777));
          const mat3 Mo = mat3(vec3(1.60475, -0.10208, -0.00327), vec3(-0.53108, 1.10813, -0.07276), vec3(-0.07367, -0.00605, 1.07602));
          vec3 y = inverse(Mo) * clamp(t, 0.0, 0.985);
          y = clamp(y, 0.0, 0.985);
          vec3 A = 0.983729 * y - 1.0, B = 0.432951 * y - 0.0245786, C = 0.238081 * y + 0.000090537;
          vec3 v = (-B - sqrt(max(B * B - 4.0 * A * C, 0.0))) / (2.0 * A);
          return max(inverse(Mi) * v, 0.0) * 0.6 / ex;
        }
        float h31(vec3 p){ p = fract(p*0.3183099 + 0.1); p *= 17.0; return fract(p.x*p.y*p.z*(p.x+p.y+p.z)); }
        void main(){
          vec3 d = normalize(vDir); float h = d.y;
          vec3 col = vec3(0.0);
          if (uMapMix < 0.999) { // procedural fallback (only while the photo is missing / fading in)
            col = h > 0.0 ? mix(uHor, uTop, pow(clamp(h,0.0,1.0), 0.45)) : mix(uHor, uBot, clamp(-h*6.0,0.0,1.0));
            float s = max(dot(d, normalize(uSunDir)), 0.0);
            col += uSunCol * (pow(s, 900.0/uSunSize)*3.0 + pow(s, 14.0)*0.35 + pow(s,3.0)*0.08);
            if (uStars > 0.0 && h > 0.02) { float r = h31(floor(d*420.0)); if (r > 0.9975) col += vec3(0.9)*uStars*(r-0.9975)*400.0*smoothstep(0.02,0.25,h); }
            #ifdef TONE_MAPPING
              col = toneMapping(col);
            #endif
          }
          if (uMapMix > 0.001) {
            // the photo is already display-referred (tonemapped when baked): no second tone mapping
            float u = atan(d.z, d.x) * 0.1591549 + 0.5 + uRot;
            float el = asin(clamp(h, -1.0, 1.0));
            vec3 sk = texture2D(uSkyMap, vec2(u, (el - (${SKY_CROP.toFixed(5)})) / (1.5707963 - (${SKY_CROP.toFixed(5)})))).rgb * uGain;
            if (h < 0.004) { // below the horizon: the same per-direction horizon colour the fog uses
              vec3 hz = sRGBTransferEOTF(vec4(texture2D(uFogHor, vec2(u, 0.5)).rgb, 1.0)).rgb;
              sk = mix(sk, hz, smoothstep(0.004, -0.012, h));
            }
            col = mix(col, sk, uMapMix);
          }
          if (uInvAces > 0.5) col = acesInv(col, uExp); // [render]
          gl_FragColor = vec4(col, 1.0);
          #include <colorspace_fragment>
        }`,
    });
    this.sky = new THREE.Mesh(new THREE.SphereGeometry(3000, 32, 16), mat);
    this.sky.frustumCulled = false;
    this.sky.renderOrder = -10;
    this.scene.add(this.sky);
    this.skyTok = 0;
    this.skyWant = this.skyReq = null; // weather whose photo is wanted / was last requested (see update())
    this.skyFade = 1;
    this.fogFrom = new Float32Array(FOG_HORIZON_W * 3);
    this.fogTo = new Float32Array(FOG_HORIZON_W * 3);
    this.fogBytes = new Uint8Array(FOG_HORIZON_W * 3);
    this.driftT0 = performance.now();
    this.sunBase = new THREE.Vector3(0, 1, 0);
  }

  // Load the photographic sky + lighting HDR for a weather (async; procedural sky & canvas env stay until then).
  _loadSky(key) {
    const sk = SKY[key] || SKY.day;
    const tok = ++this.skyTok;
    this.skyReq = key;
    this.skyFailed = false;
    this.skyLoaded = false;
    const fail = (what) => (e) => {
      console.warn(`[sky] could not load ${what} (${key}):`, e?.message || e?.type || e);
      if (tok !== this.skyTok) return;
      this.skyFailed = true; // the next explicit setWeather() retries; update() does not loop on it
      this.skyTok++; // ignore the other half of this load
      this.skyU.uSkyMap.value?.dispose();
      this.skyU.uSkyMap.value = null;
      this._flatSky(this.weather, this.weatherKey);
    };
    this.texLoader ||= new THREE.TextureLoader();
    this.texLoader.load(SKY_DIR + sk.file + (TOUCH ? '_m' : '') + '.jpg', (tex) => {
      if (tok !== this.skyTok) return tex.dispose();
      tex.colorSpace = THREE.SRGBColorSpace;
      tex.wrapS = THREE.RepeatWrapping;
      tex.wrapT = THREE.ClampToEdgeWrapping;
      tex.minFilter = THREE.LinearFilter; // magnified almost everywhere; no mip chain = no equirect seam, less memory
      tex.generateMipmaps = false;
      const old = this.skyU.uSkyMap.value;
      const swap = this.skyU.uMapMix.value > 0.999; // a photo is already showing: swap instantly, else fade in
      this.skyU.uSkyMap.value = tex;
      if (old) old.dispose();
      this._horizonFromSky(tex.image);
      this.skyU.uGain.value = sk.gain;
      this.skyFade = swap ? 1 : 0;
      if (swap) this._applyHorizon(1);
      this.skyLoaded = true;
    }, undefined, fail('sky image'));
    this.hdrLoader ||= new HDRLoader();
    this.hdrLoader.load(SKY_DIR + sk.file + '_env.hdr', (hdr) => {
      if (tok !== this.skyTok) return hdr.dispose();
      hdr.mapping = THREE.EquirectangularReflectionMapping;
      this.pmrem ||= new THREE.PMREMGenerator(this.renderer);
      const rt = this.pmrem.fromEquirectangular(hdr);
      hdr.dispose();
      if (this.envRT) this.envRT.dispose();
      this.envRT = rt;
      this.scene.environment = rt.texture;
      this.scene.environmentIntensity = sk.env;
    }, undefined, fail('lighting HDR'));
  }

  // Average the photo's horizon band (+0.3°..+1.5°) into 64 azimuth bins → fog colour per direction.
  _horizonFromSky(img) {
    const W = img.width, H = img.height;
    const row = (deg) => (1 - (deg * Math.PI / 180 - SKY_CROP) / (Math.PI / 2 - SKY_CROP)) * H;
    const y0 = Math.floor(row(1.5)), y1 = Math.max(y0 + 1, Math.ceil(row(0.3)));
    const c = document.createElement('canvas');
    c.width = W;
    c.height = y1 - y0;
    const g = c.getContext('2d', { willReadFrequently: true });
    g.drawImage(img, 0, y0, W, y1 - y0, 0, 0, W, y1 - y0);
    const d = g.getImageData(0, 0, W, y1 - y0).data;
    const N = FOG_HORIZON_W, lin = (v) => Math.pow(v / 255, 2.2);
    const acc = new Float32Array(N * 3), cnt = new Float32Array(N);
    for (let y = 0; y < y1 - y0; y++) for (let x = 0; x < W; x++) {
      const b = Math.min(N - 1, Math.floor((x / W) * N)), o = (y * W + x) * 4;
      acc[b * 3] += lin(d[o]); acc[b * 3 + 1] += lin(d[o + 1]); acc[b * 3 + 2] += lin(d[o + 2]);
      cnt[b]++;
    }
    // light circular blur so the fog colour changes smoothly with direction
    const avg = [0, 0, 0];
    for (let b = 0; b < N; b++) for (let k = 0; k < 3; k++) {
      let s = 0;
      for (const [db, w] of [[-2, 0.1], [-1, 0.2], [0, 0.4], [1, 0.2], [2, 0.1]]) {
        const bb = (b + db + N) % N;
        s += (acc[bb * 3 + k] / cnt[bb]) * w;
      }
      this.fogTo[b * 3 + k] = Math.pow(s, 1 / 2.2) * 255;
      avg[k] += s / N;
    }
    for (let i = 0; i < this.fogBytes.length; i++) this.fogFrom[i] = this.fogBytes[i];
    this.horizonAvg = avg.map((v) => Math.pow(v, 1 / 2.2));
  }

  _applyHorizon(t) {
    for (let i = 0; i < this.fogBytes.length; i++) this.fogBytes[i] = Math.round(this.fogFrom[i] + (this.fogTo[i] - this.fogFrom[i]) * t);
    setFogHorizon(this.fogBytes);
    if (this.horizonAvg) {
      const [r, g, b] = this.horizonAvg;
      const f = this.weather.fog, fr = ((f >> 16) & 255) / 255, fg = ((f >> 8) & 255) / 255, fb = (f & 255) / 255;
      const cr = fr + (r - fr) * t, cg = fg + (g - fg) * t, cb = fb + (b - fb) * t; // output (sRGB) space
      this.scene.fog.color.setRGB(cr, cg, cb, THREE.SRGBColorSpace);
      PU.fogColor.value.setRGB(cr, cg, cb, THREE.LinearSRGBColorSpace); // raw output-space values for point sprites
    }
  }

  _initLights() {
    this.hemi = new THREE.HemisphereLight(0xffffff, 0x444444, 1.5);
    this.sun = new THREE.DirectionalLight(0xffffff, 2);
    this.scene.add(this.hemi, this.sun);
  }

  // CC0 photo texture as a shared {value} uniform. Until the image arrives it holds a 1x1 texel of the texture's
  // mean colour, so shaders that divide by that mean see a neutral 1.0 (never a black flash).
  _photoTex(name, mean, srgb = true) {
    this.photoTex ||= new Map();
    let u = this.photoTex.get(name);
    if (u) return u;
    const enc = (v) => Math.round(255 * (v <= 0.0031308 ? v * 12.92 : 1.055 * Math.pow(v, 1 / 2.4) - 0.055));
    const ph = new THREE.DataTexture(new Uint8Array([...(mean || [0.5, 0.5, 0.5]).map(enc), 255]), 1, 1);
    ph.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
    ph.needsUpdate = true;
    u = { value: ph, ready: [] };
    this.photoTex.set(name, u);
    this.texLoader ||= new THREE.TextureLoader();
    this.texLoader.load(TEX_DIR + name + '.jpg', (t) => {
      t.wrapS = t.wrapT = THREE.RepeatWrapping;
      t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
      t.anisotropy = Math.min(4, this.maxAniso); // detail averages out at grazing angles anyway
      u.value = t;
      ph.dispose();
      for (const cb of u.ready) cb(t);
      u.ready = null;
    }, undefined, (e) => console.warn('[ground] texture failed:', name, e?.message || e));
    return u;
  }
  _whenTex(u, cb) {
    if (u.ready) u.ready.push(cb);
    else cb(u.value);
  }

  // Ground: crop-patchwork layout (canvas, sampled twice at unrelated scales & blended by a macro mask so the
  // pattern never visibly repeats) × real CC0 detail — aerial grass on crops, ploughed soil on bare plots,
  // dusty roadside grass on the verges, aerial dirt in the Salt Range/Potohar. All tilings are in world metres.
  _initGround() {
    const farm = this._fieldTex('farm');
    const barren = this._fieldTex('barren');
    for (const t of [farm, barren]) {
      t.wrapS = t.wrapT = THREE.RepeatWrapping;
      t.repeat.set(10, 10);
    }
    const g = new THREE.PlaneGeometry(4000, 4000, 20, 200).rotateX(-Math.PI / 2);
    const mat = new THREE.MeshLambertMaterial({ map: farm, polygonOffset: true, polygonOffsetFactor: 2, polygonOffsetUnits: 2 });
    const U = {
      map2: { value: barren },
      tGrass: this._photoTex('grass_aerial', TEXM.grass),
      tVerge: this._photoTex('grass_ground', TEXM.verge),
      tDirt: this._photoTex('dirt_aerial', TEXM.dirt),
    };
    // soil & withered grass are only sampled under GROUND_HQ: phones don't download / upload them at all
    U.tSoil = TOUCH ? U.tGrass : this._photoTex('soil_field', TEXM.soil);
    U.tDry = TOUCH ? U.tVerge : this._photoTex('grass_dry', TEXM.dry);
    const L = (k) => glLum(TEXM[k]);
    bend(mat, (sh) => {
      Object.assign(sh.uniforms, U, { uTCut: this.terrain.groundCutU, uRiv: RIVER_U });
      sh.vertexShader = '#define BEND_WORLDZ\nvarying float vWorldZ;\n' + sh.vertexShader;
      sh.fragmentShader = 'uniform sampler2D map2, tGrass, tSoil, tVerge, tDirt, tDry;\nuniform vec3 uTCut;\nuniform vec2 uRiv[' + RIVER_N + '];\nvarying float vWorldZ;\n' + sh.fragmentShader.replace('#include <map_fragment>', `
        // vMapUv = metres/400 (plane snaps by 400 m, so these tilings stay continuous); wp = world metres
        vec2 wp = vec2( vMapUv.x * 400.0 - 2000.0, vWorldZ );
        float gX = abs( wp.x );
        ${GROUND_CUT_GLSL}
        for ( int k = 0; k < ${RIVER_N}; k++ ) if ( vWorldZ < uRiv[k].x && vWorldZ > uRiv[k].y && gX > ${(ROAD_HALF + 0.5).toFixed(1)} ) discard; // [water] the river below the bridge
        float gKm = -vWorldZ / ${KM.toFixed(1)};
        float gW = smoothstep(196.0, 206.0, gKm) * (1.0 - smoothstep(338.0, 350.0, gKm));
        float mac = dot( texture2D( tDirt, wp / 1500.0 ).rgb, vec3(0.2126, 0.7152, 0.0722) ) / ${L('dirt')};
        // verge beside the motorway: dusty roadside grass, ragged edge
        float vEdge = 30.0 + ( mac - 1.0 ) * 10.0 + sin( wp.y * 0.07 ) * 2.0;
        float vg = 1.0 - smoothstep( vEdge - 4.0, vEdge + 4.0, gX );
        // (branches are spatially coherent and their weights are ~0 at the switch, so no visible mip seams)
        vec3 gc = vec3( 0.0 );
        if ( vg < 0.999 ) {
          vec3 farmC = vec3( 0.0 ), barC = vec3( 0.0 );
          if ( gW < 0.999 ) {
            #ifdef GROUND_HQ
              vec3 lay = mix( texture2D( map, wp / 430.0 ).rgb, texture2D( map, wp.yx / 610.0 + 0.37 ).rgb, smoothstep( 0.8, 1.2, mac ) );
            #else
              vec3 lay = texture2D( map, wp / 430.0 ).rgb;
            #endif
            // crops get aerial-grass detail, bare plots ploughed-soil detail (luminance only: the layout gives the hue)
            float crop = smoothstep( -0.005, 0.03, lay.g - max( lay.r, lay.b ) * 0.92 );
            float dG = dot( texture2D( tGrass, vMapUv * 25.0 ).rgb, vec3(0.2126, 0.7152, 0.0722) ) / ${L('grass')};
            #ifdef GROUND_HQ
              float dS = dot( texture2D( tSoil, vMapUv * 100.0 ).rgb, vec3(0.2126, 0.7152, 0.0722) ) / ${L('soil')};
            #else
              float dS = dG;
            #endif
            farmC = lay * mix( 1.0, mix( dS, dG, crop ), 0.85 ) * mix( 0.9, 1.1, clamp( mac - 0.5, 0.0, 1.0 ) );
          }
          if ( gW > 0.001 ) {
            // Salt Range / Potohar: real aerial dirt (colour) tinted by the barren layout
            vec3 layB = texture2D( map2, wp / 470.0 ).rgb;
            vec3 dirt = texture2D( tDirt, vMapUv * 20.0 ).rgb / ${glv3(TEXM.dirt)};
            barC = layB * mix( vec3(1.0), dirt, 0.7 );
          }
          gc = mix( farmC, barC, gW );
        }
        if ( vg > 0.001 ) {
          vec3 verge = texture2D( tVerge, vMapUv * 160.0 ).rgb * vec3(1.05, 1.12, 1.0);
          #ifdef GROUND_HQ
            vec3 dry = texture2D( tDry, vMapUv * 200.0 ).rgb * 0.62;
            verge = mix( verge, dry, smoothstep( 0.75, 1.25, mac ) * 0.6 + gW * 0.4 );
          #endif
          gc = mix( gc, verge, vg );
        }
        diffuseColor.rgb *= gc;`);
      if (!TOUCH) sh.fragmentShader = '#define GROUND_HQ\n' + sh.fragmentShader;
    }, TOUCH ? 'groundT' : 'ground');
    this.ground = new THREE.Mesh(g, mat);
    this.ground.position.y = -0.35;
    this.ground.frustumCulled = false;
    this.scene.add(this.ground);
    // real terrain beyond the roadside corridor (replaces the old painted backdrop ridges); it reuses the ground's
    // textures and draws the ground's own colour on its flat parts, so the handover is invisible
    this.terrain = new Terrain(this.scene, {
      groundHQ: !TOUCH,
      groundCut: true,
      gameToReal: (g) => g, // [road] world is laid out on real M-2 km now: identity mapping
      textures: { dirt: U.tDirt, grass: U.tGrass, dry: U.tDry, soil: U.tSoil, farm, barren },
    });
    this.terrain.load().then(() => {
      // rebuild scenery chunks so trees / scrub / houses sit on the real slopes (heightAt)
      for (const ch of this.chunks.values()) this._disposeChunk(ch);
      this.chunks.clear();
      this.lastCi = null;
    }).catch((e) => console.warn('[terrain]', e.message));
  }

  _initRoad() {
    const LEN = 1500, SEG = 150;
    const tex = this._roadTex();
    tex.wrapT = THREE.RepeatWrapping;
    tex.repeat.set(1, LEN / 18);
    tex.anisotropy = this.maxAniso;
    // Road surface: canvas layout × CC0 asphalt at two scales (4 m, 12 m rotated) × aerial-asphalt macro variation
    // (36 m / 108 m). Every period divides the 36 m strip snap, so nothing jumps. Desktop: Blinn-Phong for the
    // broad sun glare on asphalt at low sun (much cheaper than PBR + IBL on ~40% of the screen); phones: Lambert.
    const RU = {
      tAsph: this._photoTex('asphalt_diff', TEXM.asphalt),
      tAMac: this._photoTex('asphalt_macro', TEXM.macro),
    };
    const W2 = (ROAD_HALF * 2).toFixed(2);
    const roadMat = TOUCH
      ? new THREE.MeshLambertMaterial({ map: tex })
      : new THREE.MeshPhongMaterial({ map: tex, specular: 0x2a2a2a, shininess: 7 });
    bend(roadMat, (sh) => {
      Object.assign(sh.uniforms, RU);
      sh.vertexShader = '#define BEND_WORLDZ\nvarying float vWorldZ;\n' + sh.vertexShader; // [render] world z for non-repeating wear
      sh.fragmentShader = 'uniform sampler2D tAsph, tAMac;\nvarying float vWorldZ;\nfloat h11( float n ) { return fract( sin( n * 127.1 + 311.7 ) * 43758.5453 ); }\nfloat h21( vec2 p ) { return fract( sin( dot( p, vec2( 127.1, 311.7 ) ) ) * 43758.5453 ); }\nfloat vnoise1( float x ) { float i = floor( x ), f = fract( x ); f = f * f * ( 3.0 - 2.0 * f ); return mix( h11( i ), h11( i + 1.0 ), f ); }\n' + sh.fragmentShader.replace('#include <map_fragment>', `
        vec4 sampledDiffuseColor = texture2D( map, vMapUv );
        vec2 rM = vec2( vMapUv.x * ${W2}, vMapUv.y * 18.0 ); // metres across / along the strip
        vec3 det = texture2D( tAsph, rM / 4.0 ).rgb / ${glv3(TEXM.asphalt)};
        // macro: heavily mip-biased so only broad tonal patches remain (no repeating crack lines)
        float mac = dot( texture2D( tAMac, rM / 36.0, 3.0 ).rgb, vec3(0.2126, 0.7152, 0.0722) ) / ${glLum(TEXM.macro)};
        #ifdef ROAD_HQ
          det = mix( det, texture2D( tAsph, rM.yx / 12.0 + vec2(0.37, 0.11) ).rgb / ${glv3(TEXM.asphalt)}, 0.4 );
          mac *= dot( texture2D( tAMac, rM.yx / 108.0 + vec2(0.5, 0.2), 3.0 ).rgb, vec3(0.2126, 0.7152, 0.0722) ) / ${glLum(TEXM.macro)};
        #endif
        det = mix( vec3(1.0), det, 0.32 ) * mix( 1.0, mac, 0.25 );
        // paint keeps a little grain (worn, real) but much less than bare asphalt
        float paint = smoothstep( 0.28, 0.5, dot( sampledDiffuseColor.rgb, vec3(0.333) ) );
        det = mix( det, mix( vec3(1.0), det, 0.4 ), paint );
        { // [render] procedural worn-motorway detail in world space: wheel paths, repair patches, sealed cracks, milled rumble strips
          float wz = vWorldZ, wx = rM.x - ${ROAD_HALF.toFixed(2)}, aw = abs( wx );
          float fwz = fwidth( wz );
          float far = 1.0 - smoothstep( 0.12, 0.45, fwz ); // fade fine detail by pixel footprint (no shimmer at distance)
          float pm = smoothstep( 2.05, 2.3, aw ) * ( 1.0 - smoothstep( 16.6, 17.2, aw ) );
          float surf = 1.0;
          // wheel paths: soft, broken-up polishing (two tracks per lane), never a uniform stripe
          float lane = floor( ( aw - 2.7 ) / 3.6 );
          float lc = 2.7 + ( lane + 0.5 ) * 3.6;
          float inLane = step( 2.7, aw ) * step( aw, 13.5 );
          float dpath = abs( abs( aw - lc ) - 0.8 );
          float wn = 0.5 + 0.5 * vnoise1( wz * 0.045 + lane * 7.0 + sign( wx ) * 3.0 ) * ( 0.6 + 0.4 * vnoise1( wz * 0.4 + 11.0 ) );
          surf *= 1.0 - inLane * ( 0.075 * exp( -dpath * dpath / 0.16 ) * wn + 0.03 * exp( -( aw - lc ) * ( aw - lc ) / 0.05 ) );
          // old repair patches (one per lane every so often): darker, sharp, with a sealant outline
          {
            float cell = 23.0, id = floor( wz / cell ), pz = wz - id * cell;
            float h0 = h21( vec2( lane + ( wx > 0.0 ? 9.0 : 0.0 ), id ) );
            float h1 = h21( vec2( id * 1.3, lane + 4.0 + ( wx > 0.0 ? 9.0 : 0.0 ) ) );
            float h2 = h21( vec2( lane * 2.1, id * 0.7 + 5.0 ) );
            float z0 = 1.5 + h1 * 12.0, len = 2.2 + h2 * 5.5;
            float ed = min( min( pz - z0, z0 + len - pz ), 1.72 - abs( aw - lc ) );
            // rare (1 lane-cell in 16), soft-edged and only slightly darker: at 1 in 5 with hard outlines they read as boxes
            float inside = inLane * step( h0, 0.06 ) * smoothstep( -0.05, 0.25, ed + 0.12 * vnoise1( wz * 0.9 + wx * 1.7 ) );
            float border = inside * ( 1.0 - smoothstep( 0.0, 0.05, ed ) );
            surf *= mix( 1.0, 0.95 - 0.02 * h1, inside ) * ( 1.0 - 0.06 * border );
          }
          // hairline sealed cracks (two layers with different cell sizes)
          float crk = 0.0;
          for ( int k = 0; k < 2; k++ ) {
            float cell = k == 0 ? 17.0 : 29.0, sd = k == 0 ? 0.0 : 31.0;
            float id = floor( wz / cell );
            float a1 = h11( id * 1.7 + sd ), a2 = h11( id * 3.1 + sd + 7.0 ), a3 = h11( id * 5.3 + sd + 3.0 );
            float zc = ( id + 0.15 + 0.7 * a2 ) * cell;
            float xc = ( a3 * 2.0 - 1.0 ) * 12.0, hl = 2.5 + a1 * 9.0;
            float d = wz - zc - ( a2 - 0.5 ) * 0.3 * ( wx - xc ) - 0.1 * sin( wx * 1.4 + a3 * 20.0 );
            float w = 0.014 + 0.012 * a2;
            crk = max( crk, step( a1, 0.6 ) * ( 1.0 - smoothstep( hl * 0.7, hl, abs( wx - xc ) ) ) * ( 1.0 - smoothstep( w * 0.5, w + fwz, abs( d ) ) ) );
          }
          surf *= 1.0 - 0.45 * crk * far;
          // milled rumble strips outside the left edge line: grooves with a lit lip, 0.5 m pitch
          {
            float inR = smoothstep( -15.65, -15.5, wx ) * ( 1.0 - smoothstep( -14.3, -14.15, wx ) );
            float ph = fract( wz / 0.5 );
            float groove = smoothstep( 0.0, 0.05, ph ) * ( 1.0 - smoothstep( 0.2, 0.26, ph ) );
            float lip = smoothstep( 0.24, 0.3, ph ) * ( 1.0 - smoothstep( 0.3, 0.38, ph ) );
            float rp = 1.0 - 0.3 * groove + 0.1 * lip;
            surf *= mix( 1.0, mix( 0.9, rp, far ), inR );
            // pale milled aggregate showing at the groove edges
            det += inR * lip * far * 0.05;
          }
          surf = mix( 1.0, surf, pm * ( 1.0 - paint * 0.7 ) );
          det *= surf;
        }
        diffuseColor *= vec4( sampledDiffuseColor.rgb * det, sampledDiffuseColor.a );`).replace('#include <opaque_fragment>', `
        // rough sky sheen: Fresnel-weighted reflection of the sky's horizon colour in this direction (the same
        // per-azimuth strip the fog uses) — distant asphalt picks up the sky like real roads, at ~1 texture tap
        {
          vec3 vd = normalize( vFogDirW );
          float fres = pow( 1.0 - clamp( -vd.y, 0.0, 1.0 ), 5.0 );
          vec3 hz = texture2D( uFogHor, vec2( atan( vd.z, vd.x ) * 0.1591549 + 0.5 + uFogRot, 0.5 ) ).rgb;
          outgoingLight += pow( hz, vec3( 2.2 ) ) * fres * 0.55 * ( 1.0 - 0.6 * paint );
        }
        #include <opaque_fragment>`);
      if (!TOUCH) sh.fragmentShader = '#define ROAD_HQ\n' + sh.fragmentShader;
    }, TOUCH ? 'roadT' : 'road');
    const road = new THREE.Mesh(new THREE.PlaneGeometry(ROAD_HALF * 2, LEN, 1, SEG).rotateX(-Math.PI / 2), roadMat);
    // median: real grass (3 m tiles); kerbs: worn concrete normalised to light-grey kerb concrete
    const medMat = new THREE.MeshLambertMaterial({ color: 0x5a7d3c });
    this._whenTex(this._photoTex('grass_ground', TEXM.verge), (t) => {
      medMat.map = t.clone();
      medMat.map.repeat.set((MEDIAN_HALF * 2 - 0.1) / 3, LEN / 3);
      medMat.color.setRGB(0.95, 1.2, 0.9);
      medMat.needsUpdate = true;
    });
    const median = new THREE.Mesh(new THREE.BoxGeometry(MEDIAN_HALF * 2 - 0.1, 0.3, LEN, 1, 1, SEG), bend(medMat, null, 'med'));
    median.position.y = 0.15;
    const curbMat = bend(new THREE.MeshLambertMaterial({ color: 0xd8d4c8 }), null, 'curb');
    this._whenTex(this._photoTex('concrete', TEXM.concrete), (t) => {
      curbMat.map = t.clone();
      curbMat.map.repeat.set(LEN / 1.5, 1);
      const k = new THREE.Color(0xd8d4c8);
      curbMat.color.setRGB(k.r / TEXM.concrete[0], k.g / TEXM.concrete[1], k.b / TEXM.concrete[2]);
      curbMat.needsUpdate = true;
    });
    const curbs = [-1, 1].map((s) => {
      const m = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.32, LEN, 1, 1, SEG), curbMat);
      m.position.set(s * (MEDIAN_HALF - 0.05), 0.16, 0);
      return m;
    });
    // [wheels] real W-beam guardrails, end terminals, Jersey barrier, ROW fence, km posts (barriers.js) replace the flat rail strips
    this.barriers = buildBarriers(this);
    this.strips.push(...this.barriers.strips);
    for (const m of [road, median, ...curbs]) {
      m.frustumCulled = false;
      this.scene.add(m);
      this.strips.push(m);
    }
  }


  setWeather(key) {
    if (!WEATHER[key]) key = 'day';
    const w = WEATHER[key];
    const sk = SKY[key];
    this.weather = w;
    this.weatherKey = key;
    // sun/moon: azimuth from config, elevation from the sky photo so light and visible sun agree
    const az = Math.atan2(w.sunDir[2], w.sunDir[0]), el = (sk.sunElev * Math.PI) / 180;
    this.sunBase.set(Math.cos(el) * Math.cos(az), Math.sin(el), Math.cos(el) * Math.sin(az));
    const u = this.skyU;
    u.uTop.value.set(w.top);
    u.uHor.value.set(w.hor);
    u.uBot.value.set(w.bot);
    u.uSunCol.value.set(w.sunCol);
    u.uSunDir.value.copy(this.sunBase);
    u.uStars.value = w.stars;
    u.uSunSize.value = w.sunSize;
    this.scene.fog = new THREE.Fog(w.fog, sk.fogNear, sk.fogFar);
    this.barriers?.setWeather(key); // [wheels] reflectors in headlights
    this.hemi.color.set(sk.hemiSky);
    this.hemi.groundColor.set(sk.hemiGround);
    this.hemi.intensity = sk.hemi;
    this.sun.color.set(sk.sunLight);
    this.sun.intensity = sk.sun;
    this.sun.position.copy(this.sunBase).multiplyScalar(100);
    this.terrain.setWeather(key);
    this.renderer.toneMappingExposure = sk.exposure;
    PU.fogColor.value.setHex(w.fog, THREE.LinearSRGBColorSpace);
    PU.fogNear.value = sk.fogNear;
    PU.fogFar.value = sk.fogFar;
    PU.uLight.value = { day: 1, sunset: 0.75, night: 0.28, fog: 0.95 }[key] ?? 1;
    this.driftT0 = performance.now();
    if (!u.uSkyMap.value) {
      // nothing photographic on screen yet: procedural sky + flat fog + canvas reflections until the photo loads
      this._flatSky(w, key);
    } else {
      this.fogFrom.set(this.fogBytes); // keep showing the previous photo until the new one arrives, then swap
      // same weather again (race start, lobby refresh): keep the photo + lighting, just restore its horizon colours
      if (key === this.skyReq && this.skyLoaded) this._applyHorizon(this.skyFade);
    }
    // The photo is requested on the next update(): back-to-back calls (constructor 'day' → attract 'sunset') cost
    // one download, and the same weather is not re-downloaded / re-uploaded / re-PMREM'd at every race start.
    if (this.skyFailed && key === this.skyReq) this.skyReq = null; // an explicit set retries a failed load
    this.skyWant = key;
  }

  _flatSky(w, key) {
    this.skyU.uMapMix.value = 0;
    // fog / point-sprite fog / ridge colours may still hold a photo's horizon (load failed after it showed)
    this.scene.fog.color.set(w.fog);
    PU.fogColor.value.setHex(w.fog, THREE.LinearSRGBColorSpace);
    const f = w.fog;
    this.fogBytes.set([...Array(FOG_HORIZON_W)].flatMap(() => [(f >> 16) & 255, (f >> 8) & 255, f & 255]));
    setFogHorizon(this.fogBytes);
    this._environment(w, key);
  }

  // Reflection environment for car paint, glass and chrome (sky above, road & fields below, the sun)
  _environment(w, key) {
    const c = document.createElement('canvas');
    c.width = 512;
    c.height = 256;
    const g = c.getContext('2d');
    const hex = (n) => '#' + n.toString(16).padStart(6, '0');
    const sky = g.createLinearGradient(0, 0, 0, 128);
    sky.addColorStop(0, hex(w.top));
    sky.addColorStop(0.8, hex(w.hor));
    sky.addColorStop(1, hex(w.hor));
    g.fillStyle = sky;
    g.fillRect(0, 0, 512, 128);
    const night = key === 'night';
    const ground = g.createLinearGradient(0, 128, 0, 256);
    ground.addColorStop(0, hex(w.fog));
    ground.addColorStop(0.06, night ? '#0b0d10' : key === 'fog' ? '#8e918f' : '#6b6a55');
    ground.addColorStop(0.35, night ? '#08090b' : '#3d3d3b');
    ground.addColorStop(1, night ? '#050506' : '#2c2c2b');
    g.fillStyle = ground;
    g.fillRect(0, 128, 512, 128);
    if (w.sunSize && key !== 'fog') {
      const d = new THREE.Vector3(...w.sunDir).normalize();
      const u = Math.atan2(d.z, d.x) / (Math.PI * 2) + 0.5, v = Math.asin(d.y) / Math.PI + 0.5;
      const x = u * 512, y = (1 - v) * 256;
      const rad = night ? 6 : 26 * w.sunSize;
      const sun = g.createRadialGradient(x, y, 0, x, y, rad);
      sun.addColorStop(0, '#ffffff');
      sun.addColorStop(0.25, hex(w.sunCol));
      sun.addColorStop(1, 'rgba(255,255,255,0)');
      g.fillStyle = sun;
      g.fillRect(x - rad, y - rad, rad * 2, rad * 2);
    }
    const tex = new THREE.CanvasTexture(c);
    tex.mapping = THREE.EquirectangularReflectionMapping;
    tex.colorSpace = THREE.SRGBColorSpace;
    this.pmrem ||= new THREE.PMREMGenerator(this.renderer);
    const rt = this.pmrem.fromEquirectangular(tex);
    tex.dispose();
    if (this.envRT) this.envRT.dispose();
    this.envRT = rt;
    this.scene.environment = rt.texture;
    this.scene.environmentIntensity = night ? 0.6 : 0.85;
  }

  // ---------------------------------------------------------------- signs
  _plane(w, h) {
    const k = w + 'x' + h;
    let g = this.planeGeos.get(k);
    if (!g) this.planeGeos.set(k, (g = new THREE.PlaneGeometry(w, h)));
    return g;
  }
  _signMesh(ch, tex, x, y, z, w, h, ry = 0, owned = false, alpha = false) {
    let mat = !owned && this.matCache.get(tex);
    if (!mat) {
      mat = bend(new THREE.MeshBasicMaterial({ map: tex, alphaTest: alpha ? 0.5 : 0, transparent: false }), null, alpha ? 'a' : '');
      if (owned) ch.owned.push(mat, tex);
      else this.matCache.set(tex, mat);
    }
    const m = new THREE.Mesh(this._plane(w, h), mat);
    m.position.set(x, y, z);
    m.rotation.y = ry;
    m.frustumCulled = false;
    ch.group.add(m);
    return m;
  }

  _distanceTex(rows, color = '#0b6b3a') {
    return this._canvas(1024, 320, (g, W, H) => {
      board(g, W, H, color);
      g.fillStyle = '#ffffff';
      g.textBaseline = 'middle';
      g.fillStyle = '#ffffff';
      roundRect(g, 34, 34, 96, 96, 10);
      g.fill();
      g.fillStyle = color;
      fit(g, 'M-2', 82, 84, 84, 40, FONT, 'bold', 'center');
      rows.forEach((row, i) => {
        const y = H * (rows.length === 1 ? 0.5 : 0.32 + i * 0.38);
        g.fillStyle = '#ffffff';
        fit(g, row[0], 150, y, 430, 62, FONT, 'bold', 'left');
        if (row[1]) fit(g, row[1], 790, y + 4, 200, 50, URDU, 'normal', 'right');
        if (row[2]) fit(g, row[2], W - 40, y, 190, 62, FONT, 'bold', 'right');
      });
    });
  }

  _gantry(b, ch, z, tex, w = 11.5, h = 3.4) {
    const xl = -RAIL_X - 1.0, xr = -MEDIAN_HALF + 0.6;
    const cx = (xl + xr) / 2, span = xr - xl;
    for (const x of [xl, xr]) b.add('box', x, 4.7, z, 0.4, 9.4, 0.4, C.galv);
    b.add('box', cx, 7.4, z, span, 0.25, 0.25, C.galv);
    b.add('box', cx, 9.0, z, span, 0.25, 0.25, C.galv);
    b.add('box', cx, 8.2, z - 0.15, w + 0.25, h + 0.25, 0.12, C.galv);
    this._signMesh(ch, tex, cx, 8.2, z - 0.07, w, h, 0, true);
    // rear of the gantry on the other carriageway
    for (const x of [-xl, -xr]) b.add('box', x, 4.7, z - 3, 0.4, 9.4, 0.4, C.galv);
    b.add('box', -cx, 8.2, z - 3, span, 0.3, 0.3, C.galv);
    b.add('box', -cx, 8.2, z - 3.1, w + 0.25, h + 0.25, 0.12, 0x6e747a);
  }

  _roadSign(b, ch, z, tex, w = 4.2, h = 2.2, owned = false, x = -RAIL_X - 1.6) {
    const bottom = 2.0;
    for (const dx of [-w * 0.32, w * 0.32]) b.add('box', x + dx, (bottom + h * 0.8) / 2, z, 0.12, bottom + h * 0.8, 0.12, C.galv);
    b.add('box', x, bottom + h / 2, z - 0.06, w + 0.1, h + 0.1, 0.06, C.galv);
    this._signMesh(ch, tex, x, bottom + h / 2, z - 0.02, w, h, 0, owned);
  }

  _sloganTex(en, ur, bg = '#1d4f91') {
    return this._cached('slogan:' + en, 768, 400, (g, W, H) => {
      board(g, W, H, bg);
      g.fillStyle = '#fff';
      g.textBaseline = 'middle';
      fit(g, en, W / 2, H * 0.34, W - 80, 54, FONT, 'bold', 'center');
      fit(g, ur, W / 2, H * 0.7, W - 80, 60, URDU, 'normal', 'center');
    });
  }

  // [road] Salt Range split limit: two roundels on one white board, cars (light) left, trucks & buses (heavy) right
  _dualSpeedTex(light, heavy) {
    return this._cached('speed2_' + light + '_' + heavy, 512, 340, (g, W, H) => {
      g.fillStyle = '#f4f4f0';
      g.fillRect(0, 0, W, H);
      g.strokeStyle = '#111';
      g.lineWidth = 8;
      g.strokeRect(6, 6, W - 12, H - 12);
      const ring = (cx, v) => {
        g.fillStyle = '#fff';
        g.beginPath(); g.arc(cx, 132, 104, 0, Math.PI * 2); g.fill();
        g.strokeStyle = '#d0141e'; g.lineWidth = 22;
        g.beginPath(); g.arc(cx, 132, 92, 0, Math.PI * 2); g.stroke();
        g.fillStyle = '#111'; g.textBaseline = 'middle';
        fit(g, String(v), cx, 136, 130, 92, FONT, 'bold', 'center');
      };
      ring(W * 0.26, light);
      ring(W * 0.74, heavy);
      g.fillStyle = '#111';
      g.textBaseline = 'middle';
      fit(g, 'CARS', W * 0.26, 286, 200, 44, FONT, 'bold', 'center');
      fit(g, 'TRUCKS · BUSES', W * 0.74, 286, 230, 38, FONT, 'bold', 'center');
    });
  }

  _speedTex(v = 120) { // [road] limit from the real profile
    return this._cached('speed' + v, 256, 256, (g, W, H) => {
      g.clearRect(0, 0, W, H);
      g.fillStyle = '#fff';
      g.beginPath();
      g.arc(W / 2, H / 2, W * 0.48, 0, Math.PI * 2);
      g.fill();
      g.strokeStyle = '#d0141e';
      g.lineWidth = W * 0.1;
      g.beginPath();
      g.arc(W / 2, H / 2, W * 0.41, 0, Math.PI * 2);
      g.stroke();
      g.fillStyle = '#111';
      g.textBaseline = 'middle';
      fit(g, String(v), W / 2, H / 2 + 4, W * 0.62, 100, FONT, 'bold', 'center');
    });
  }

  // ---------------------------------------------------------------- big structures
  _lamp(b, lb, ch, x, z) {
    const s = Math.sign(x) || 1;
    b.add('cyl6', x, 5, z, 0.22, 10, 0.22, C.galv);
    b.add('box', x - s * 1.2, 9.9, z, 2.4, 0.12, 0.12, C.galv);
    lb.add('box', x - s * 2.2, 9.78, z, 0.7, 0.14, 0.35, 0xfff0c0);
    ch.lamps.push(x - s * 2.2, 9.6, z);
  }

  _overpass(b, lb, ch, place, z) {
    b.add('box', 0, 7.1, z, 240, 1.3, 12, C.concrete);
    b.add('box', 0, 6.4, z, 240, 0.15, 11.6, C.concreteDark);
    for (const dz of [-5.85, 5.85]) b.add('box', 0, 7.95, z + dz, 240, 0.9, 0.3, C.concreteLight);
    for (const x of [0, -21, 21]) b.add('box', x, 3.2, z, x === 0 ? 1.4 : 1.6, 6.5, 7, C.concrete);
    for (const s of [-1, 1]) b.taper(s * 82, 3.6, z, 75, 7.2, 22, 75, 4, 4, 0x8d8a63);
    for (const [cx, cz, ry] of [[-29.25, z + 100, 0.133], [-29.25, z - 100, -0.133], [29.25, z - 100, 0.133], [29.25, z + 100, -0.133]]) {
      b.add('plane', cx, -0.04, cz, 7.5, 1, 162, C.asphalt, ry);
    }
    for (const zz of [z + 70, z + 30, z - 30, z - 70]) {
      this._lamp(b, lb, ch, -24, zz);
      this._lamp(b, lb, ch, 24, zz);
    }
    const tex = this._canvas(1024, 96, (g, W, H) => {
      g.fillStyle = '#0b6b3a';
      g.fillRect(0, 0, W, H);
      g.fillStyle = '#fff';
      g.textBaseline = 'middle';
      fit(g, place.name.toUpperCase() + ' INTERCHANGE', 24, H / 2, W * 0.66, 56, FONT, 'bold', 'left');
      fit(g, place.ur, W - 24, H / 2 + 3, W * 0.3, 54, URDU, 'normal', 'right');
    });
    this._signMesh(ch, tex, -9.85, 7.1, z + 6.06, 16, 1.5, 0, true);
  }

  _toll(b, lb, ch, z, title, ur) {
    b.add('box', 0, 7.6, z, 92, 0.9, 22, 0xf1f1f1);
    for (const dz of [-11.05, 11.05]) b.add('box', 0, 7.6, z + dz, 92, 1.4, 0.2, 0x0b6b3a);
    for (const x of [-44, -30, -16.6, 0, 16.6, 30, 44]) for (const dz of [-8, 8]) b.add('box', x, 3.6, z + dz, 0.8, 7.2, 0.8, C.concrete);
    for (const x of [-13.5, -9.9, -6.3, 13.5, 9.9, 6.3]) {
      b.add('box', x, 0.12, z, 1.6, 0.24, 9, 0xe2c63a);
      b.add('box', x, 1.45, z, 1.2, 2.7, 4.6, 0xe8e8e8);
      b.add('box', x, 1.75, z, 1.25, 0.9, 3.8, C.glass);
      b.add('box', x, 2.9, z, 1.3, 0.22, 4.8, 0x0b6b3a);
      b.add('box', x - Math.sign(x) * 1.5, 1.05, z - Math.sign(x) * 2.6, 2.2, 0.1, 0.1, 0xd62828);
    }
    for (let x = -40; x <= 40; x += 8) for (const dz of [-6, 0, 6]) {
      lb.add('box', x, 7.12, z + dz, 1.4, 0.05, 0.5, 0xfff6e0);
      if (dz === 0) ch.lamps.push(x, 7.0, z);
    }
    const tex = this._canvas(2048, 96, (g, W, H) => {
      g.fillStyle = '#0b6b3a';
      g.fillRect(0, 0, W, H);
      g.fillStyle = '#fff';
      g.textBaseline = 'middle';
      fit(g, title, 30, H / 2, W * 0.7, 62, FONT, 'bold', 'left');
      fit(g, ur, W - 30, H / 2 + 3, W * 0.25, 58, URDU, 'normal', 'right');
    });
    this._signMesh(ch, tex, 0, 7.6, z + 11.17, 60, 1.35, 0, true);
  }

  _service(b, lb, ch, sa, z) {
    for (const [tk, tx, tz, ts] of restTreeSpots(sa)) b.veg.tree(tk, tx, tz, ts); // [rest] trees round the real service area (rest.js)
    for (const s of [1]) { // [rest] the left-hand (our) side is built by rest.js
      b.add('plane', s * 55.5, -0.06, z, 73, 1, 190, 0x56565a);
      b.add('box', s * 100, 4.2, z, 24, 8.4, 70, 0xefe6d2);
      b.add('box', s * 100, 8.7, z, 25, 0.8, 71, 0x1f7a4d);
      b.add('box', s * 87.95, 3.2, z, 0.1, 3.4, 60, C.glass);
      const fz = z - s * 62;
      b.add('box', s * 45, 6.3, fz, 22, 0.9, 26, 0xf7f7f7);
      b.add('box', s * 45, 6.3, fz, 22.2, 0.4, 26.2, 0xc8102e);
      for (const dx of [-8, 8]) for (const dz of [-9, 9]) b.add('box', s * 45 + dx, 3, fz + dz, 0.5, 6, 0.5, 0xe0e0e0);
      for (let k = 0; k < 3; k++) b.add('box', s * 45, 0.9, fz - 8 + k * 8, 0.8, 1.8, 0.6, k === 1 ? 0x1f7a4d : 0xc8102e);
      lb.add('box', s * 45, 5.83, fz, 18, 0.04, 22, 0xfff8e8);
      ch.lamps.push(s * 45, 5.6, fz);
      mosque(b, s * 92, z + s * 62, 1.05);
      b.add('box', s * 30, 8, z + 40, 0.18, 16, 0.18, C.galv);
      b.add('box', s * 30, 14.6, z + 40 - 0.6, 0.06, 2.4, 1.1, 0xffffff);
      b.add('box', s * 30, 14.6, z + 40 - 2.35, 0.06, 2.4, 2.4, 0x01411c);
      const r = mulberry32((z | 0) + s * 7);
      for (let k = 0; k < 14; k++) {
        simpleCar(b, s * (34 + (k % 7) * 5.5), z + 8 + Math.floor(k / 7) * 9, pickc(r, [0xf2f2f2, 0xc0c4c8, 0x141414, 0xa31f2a, 0x2a4f8f, 0x6b6b6b]));
      }
      for (const zz of [z + 70, z + 20, z - 30]) this._lamp(b, lb, ch, s * 24, zz);
      const tex = this._cached('sa:' + sa.name, 1024, 160, (g, W, H) => {
        g.fillStyle = '#1f7a4d';
        g.fillRect(0, 0, W, H);
        g.fillStyle = '#fff';
        g.textBaseline = 'middle';
        fit(g, sa.name.toUpperCase(), W * 0.04, H / 2, W * 0.62, 64, FONT, 'bold', 'left');
        fit(g, sa.ur, W * 0.96, H / 2 + 4, W * 0.3, 60, URDU, 'normal', 'right');
      });
      this._signMesh(ch, tex, s * 87.8, 9.6, z, 26, 4, -s * Math.PI / 2);
    }
    this._gantry(b, ch, z + 5.5 * KM, this._distanceTex([[sa.name.replace(' Service Area', '').toUpperCase() + ' SERVICE AREA', sa.ur, '5 km'], ['FUEL • FOOD • MASJID • REST', 'پٹرول • کھانا • مسجد', '']], '#1d4f91'));
  }

  _policePost(b, lb, ch, z) {
    const x = -34;
    b.add('plane', -27, -0.05, z, 16, 1, 40, 0x56565a);
    b.add('box', x, 2, z, 10, 4, 7, 0xf1f1f1);
    b.add('box', x, 4.2, z, 10.4, 0.4, 7.4, 0x1f4fa8);
    b.add('box', x + 5.03, 1.8, z, 0.06, 1.4, 4, C.glass);
    b.add('box', x - 2, 6, z - 3, 0.15, 12, 0.15, C.galv);
    const car = makeVehicle('police', 0xf4f4f4);
    car.root.position.set(-24, 0, z + 6);
    car.root.rotation.y = 0.3;
    ch.group.add(car.root);
    ch.beacons.push(-24 + car.beacons[0][0], car.beacons[0][1], z + 6 + car.beacons[0][2]);
    const tex = this._sloganTex('MOTORWAY POLICE — HELPLINE 130', 'موٹروے پولیس', '#1f4fa8');
    this._roadSign(b, ch, z + 40, tex);
  }

  _river(b, lb, r, ch, rv, z0, z1) {
    const zNear = Math.min(z0, kmToZ(rv.from)), zFar = Math.max(z1, kmToZ(rv.to));
    const len = zNear - zFar;
    if (len <= 0) return;
    const zc = (zNear + zFar) / 2;
    // [water] real water surface (own mesh): silty green-brown, sky reflections, moving ripples
    const wm = new THREE.Mesh(new THREE.PlaneGeometry(4000, len, 1, 1).rotateX(-Math.PI / 2), getWaterMat());
    wm.position.set(0, RIVER_Y, zc);
    wm.frustumCulled = false;
    wm.receiveShadow = true;
    ch.group.add(wm);
    ch.owned.push({ dispose: () => wm.geometry.dispose() });
    const zs = kmToZ(rv.from), ze = kmToZ(rv.to);
    // sandy embankments sloping from the fields down to the water at both ends of the span
    const bankMat = getBankMat();
    for (const [zb, dir] of [[zs, -1], [ze, 1]]) {
      if (zb > z0 + 30 || zb < z1 - 30) continue;
      const bank = new THREE.Mesh(new THREE.PlaneGeometry(4000, 26, 1, 1), bankMat);
      bank.rotation.x = -Math.PI / 2 + dir * Math.atan2(-RIVER_Y, 26);
      bank.position.set(0, RIVER_Y / 2 - 0.2, zb + dir * 13);
      bank.frustumCulled = false;
      ch.group.add(bank);
      ch.owned.push({ dispose: () => bank.geometry.dispose() });
    }
    // sandbars (river islands) in the low-water channel
    for (let k = 0; k < 3; k++) {
      const x = (r() < 0.5 ? -1 : 1) * (60 + r() * 600);
      b.add('plane', x, RIVER_Y + 0.12, zc + (r() - 0.5) * len * 0.6, 40 + r() * 120, 1, 6 + r() * 14, 0xcfbf98);
    }
    // the bridge: parapets, a deep concrete deck slab with edge beams, and piers with caps standing in the water
    for (const s of [-1, 1]) {
      b.add('box', s * (RAIL_X + 0.3), 0.6, zc, 0.45, 1.2, len, C.concrete);
      b.add('box', s * (ROAD_HALF + 0.3), -0.75, zc, 0.6, 1.5, len, C.concrete);
    }
    b.add('box', 0, -1.15, zc, 2 * ROAD_HALF + 0.6, 2.1, len, C.concreteDark); // deck girders
    const pierH = -RIVER_Y - 2.2 + 1.5;
    for (let z = zNear - 18; z > zFar + 10; z -= 36) {
      for (const x of [-11.5, -4.5, 4.5, 11.5]) b.add('cyl6', x, RIVER_Y + pierH / 2 - 1.5, z, 1.5, pierH, 1.5, C.concrete);
      b.add('box', 0, -2.55, z, 2 * ROAD_HALF - 2, 0.9, 2.2, C.concreteDark); // pier cap
    }
    for (let z = zNear - 15; z > zFar; z -= 40) for (const s of [-1, 1]) this._lamp(b, lb, ch, s * (RAIL_X + 0.5), z);
    for (let k = 0; k < 3; k++) {
      const x = (r() < 0.5 ? -1 : 1) * (50 + r() * 400), z = zc + (r() - 0.5) * len * 0.7, ry = r() * 3;
      b.add('box', x, -0.02, z, 2, 0.5, 7, 0x6b4a2b, ry);
      b.add('box', x, 0.45, z, 1.6, 0.6, 2, 0x8a6a3b, ry);
    }
    if (zs <= z0 && zs > z1) {
      const tex = this._sloganTex((rv.name + ' River').toUpperCase(), rv.ur, '#1d4f91');
      this._roadSign(b, ch, zs + 60, tex);
    }
  }

  // ---------------------------------------------------------------- chunks
  _buildChunk(i) {
    const r = mulberry32(i * 9781 + 13);
    const b = new GeoBuilder();
    const lb = new GeoBuilder();
    const ch = { i, group: new THREE.Group(), owned: [], lamps: [], beacons: [], emitters: [], geos: [] };
    const z0 = -i * KM, z1 = -(i + 1) * KM, zm = (z0 + z1) / 2;
    const region = i < 0 ? 'suburb' : regionAt(i + 0.5);
    const river = RIVERS.find((rv) => rv.from < i + 1 && rv.to > i);
    const inRiver = (z) => RIVERS.some((rv) => -z / KM > rv.from - 0.1 && -z / KM < rv.to + 0.1);
    const zr = () => z0 - r() * KM;

    // oleander hedge in the median (instanced pink / white / red flowering bushes, trees.js);
    // b.veg also collects every tree of this chunk and is released with it
    const veg = vegetation(this, ch);
    b.skipBoxes = true; // [buildings] the old box houses / kiln / factory are replaced by buildings.js
    // real terrain: lift scenery onto the slopes (heightAt is 0 inside the flat roadside corridor)
    const T = this.terrain && this.terrain.loaded ? this.terrain : null;
    const lift = T ? (x, z) => T.heightAt(z, x) : () => 0;
    if (T) {
      const add = b.add.bind(b);
      b.add = (t, x, y, z, ...rest) => add(t, x, y + lift(x, z), z, ...rest);
    }
    { const add2 = b.add.bind(b); b.add = (t, x, y, z, ...rest) => (restBlocked(x, z, 0) ? undefined : add2(t, x, y, z, ...rest)); } // [rest] nothing on the service-area pavement
    const inRiverSpan = (z) => RIVERS.some((rv) => -z / KM > rv.from - 0.12 && -z / KM < rv.to + 0.12); // [water] no trees in the river
    b.veg = { hedge: veg.hedge, tree: (kind, x, z, s, paint, dy) => !inRiverSpan(z) && treeClear(x, z) && veg.tree(kind, x, z, s, paint, (dy || 0) + lift(x, z)) };
    for (let z = z0 - 1 - r() * 1.5; z > z1; z -= 1.6 + r() * 0.7) {
      if (inRiver(z)) continue;
      const hx = (r() - 0.5) * 0.3, hs = 0.85 + r() * 0.3; // drawn even when skipped: the rest of the layout stays put
      if (hedgeClear(z)) b.veg.hedge(hx, z, hs);
    }
    // km posts: barriers.js (with reflectors) [wheels]
    roadChunk(this, b, lb, ch, i, z0, z1); // [road] km numbers, rumble strips, studs, chevrons, bridges, cuttings
    if (river) this._river(b, lb, r, ch, river, z0, z1);
    bldChunk(this, ch, i, (k, x, z, s) => veg.tree(k, x, z, s, 0, lift(x, z))); // [buildings] real compounds, villages, towns, kilns, factories, dhabas

    const ok = (z) => !inRiver(z);
    const sides = [-1, 1];
    if (region === 'suburb') {
      for (const s of sides) {
        for (let n = 4 + ((r() * 6) | 0); n > 0; n--) house(b, r, s * (35 + r() * 160), zr(), 1 + r() * 0.4);
        for (let n = 3 + ((r() * 4) | 0); n > 0; n--) treeRound(b, r, s * (22 + r() * 120), zr());
        if (r() < 0.35) {
          const x = s * (70 + r() * 150), z = zr();
          if (!b.skipBoxes) { // [buildings]
            b.add('box', x, 4.5, z, 30, 9, 45, 0xb9b9b4);
            b.add('box', x, 9.2, z, 31, 0.6, 46, 0x5a7fa8);
            b.add('cyl', x + 10, 11, z + 15, 1.6, 22, 1.6, 0x8a8a8a);
            ch.emitters.push({ x: x + 10, y: 22.5, z: z + 15, kind: 'factory' });
          }
        }
        if (r() < 0.3) {
          const x = s * (27 + r() * 10), z = zr();
          for (const dz of [-2.5, 2.5]) b.add('box', x, 4, z + dz, 0.3, 8, 0.3, C.galv);
          b.add('box', x, 8.5, z, 0.3, 4, 8, pickc(r, [0xe63946, 0x2a9d8f, 0xf4a261, 0x264653, 0x1d4ed8]), 0);
          b.add('box', x + s * 0.02, 8.5, z, 0.3, 1.2, 7, 0xffffff);
        }
      }
      powerLine(b, -46, z0, z1);
    } else if (region === 'plains') {
      for (const s of sides) {
        if (r() < 0.4) {
          // planted roadside row: safeda (eucalyptus) or poplar, some with lime-washed trunks
          const rowX = s * (24 + r() * 8), poplar = r() < 0.3, paint = r() < 0.4 ? 1 : 0;
          for (let z = z0 - r() * 8; z > z1; z -= (poplar ? 6 : 9) + r() * 6) if (ok(z)) (poplar ? treePoplar : treeEuc)(b, r, rowX + (r() - 0.5) * (poplar ? 0.6 : 2), z, paint);
        } else {
          for (let n = 3 + ((r() * 5) | 0); n > 0; n--) {
            const z = zr();
            if (ok(z)) treeRound(b, r, s * (22 + r() * 30), z);
          }
        }
        for (let n = 6 + ((r() * 10) | 0); n > 0; n--) {
          const z = zr();
          if (ok(z)) treeRound(b, r, s * (60 + r() * 520), z, 0.8 + r() * 0.6);
        }
        // field-edge tree lines along and across the road (own random stream so the rest of the layout is unchanged)
        const rr = mulberry32(i * 7919 + (s > 0 ? 101 : 202));
        if (rr() < 0.45) {
          const x = s * (60 + rr() * 260);
          treeRow(b, rr, x, z0 - rr() * 10, x, z1, 9 + rr() * 5, ok);
        }
        if (rr() < 0.35) {
          const z = z0 - rr() * KM, xa = s * (40 + rr() * 40);
          treeRow(b, rr, xa, z, xa + s * (90 + rr() * 200), z, 9 + rr() * 5, ok);
        }
      }
      if (!river && i % 4 !== 1) powerLine(b, -46, z0, z1);
      if (!river && r() < 0.24) this._village(b, r, z0);
      if (!river && r() < 0.13) {
        const s = r() < 0.5 ? -1 : 1, x = s * (80 + r() * 300), z = zr();
        if (!b.skipBoxes) { // [buildings]
          b.add('cyl', x, 1.3, z, 34, 2.6, 22, 0x8e4b32);
          b.add('cyl', x, 2.65, z, 30, 0.1, 18, 0x5b3a2a);
          b.add('chim', x, 14, z, 2.6, 28, 2.6, 0x7a3b28);
          for (let k = 0; k < 6; k++) b.add('box', x + s * (22 + k * 3.2), 1, z - 8 + (k % 2) * 5, 2.6, 2, 4, 0xa3523a);
          ch.emitters.push({ x, y: 28.5, z, kind: 'kiln' });
        }
      }
      if (!river && r() < 0.12) {
        const cz = z0 - 30 - r() * 40;
        if (!bldBandBlocked(cz)) { // [buildings] no canal across a building site
        b.add('plane', 0, -0.25, cz, 3000, 1, 9, 0x4a7f8f);
        for (const dz of [-6.5, 6.5]) b.add('plane', 0, -0.29, cz + dz, 3000, 1, 4, 0x8a7a55);
        for (let x = -260; x <= 260; x += 16) {
          if (Math.abs(x) < 26) continue;
          treeEuc(b, r, x + (r() - 0.5) * 4, cz - 10);
          if (r() < 0.7) treeEuc(b, r, x + (r() - 0.5) * 4, cz + 10);
        }
        }
      }
      if (!river && r() < 0.2) {
        // poplar plantation: a block of close rows standing in a field
        const s = r() < 0.5 ? -1 : 1, x0 = s * (45 + r() * 220), zc = zr(), rows = 3 + ((r() * 4) | 0), half = 12 + r() * 18;
        for (let k = 0; k < rows; k++) for (let z = zc + half; z > zc - half; z -= 4 + r()) treePoplar(b, r, x0 + s * k * 5 + (r() - 0.5) * 0.6, z);
      }
    } else if (region === 'salt') {
      // (the big Salt Range hills are real terrain now: terrain.js)
      for (let n = 4 + ((r() * 5) | 0); n > 0; n--) { r(); r(); r(); r(); r(); r(); r(); r(); } // keep the rng stream (layout below unchanged)
      if (r() < 0.42) {
        for (const s of sides) {
          for (let z = z0 - 5; z > z1; z -= 10) {
            const h = 4 + r() * 8;
            // old box "cuttings" walled off the real terrain: args still evaluated so the rng stream / layout stay put
            ((..._a) => 0)('box', s * (22.5 + r() * 1.5), h / 2 - 0.3, z, 4 + r() * 2, h, 10.5, pickc(r, C.salt), (r() - 0.5) * 0.15);
          }
        }
      }
      for (let n = 0; n < 10; n++) {
        const s = r() < 0.5 ? -1 : 1;
        b.add('ico', s * (21 + r() * 45), 0.3, zr(), 1 + r() * 2.5, 0.8 + r() * 1.5, 1 + r() * 2.5, pickc(r, C.salt), r() * 6);
      }
      for (let n = 0; n < 9; n++) shrub(b, r, (r() < 0.5 ? -1 : 1) * (21 + r() * 120), zr(), 0x6b7340);
      for (let n = 0; n < 7; n++) treeScrub(b, r, (r() < 0.5 ? -1 : 1) * (25 + r() * 200), zr());
    } else if (region === 'potohar') {
      // (Potohar relief is real terrain now: terrain.js)
      for (let n = 5 + ((r() * 5) | 0); n > 0; n--) { r(); r(); r(); r(); r(); r(); r(); r(); } // keep the rng stream
      for (let n = 0; n < 7; n++) treeAcacia(b, r, (r() < 0.5 ? -1 : 1) * (24 + r() * 260), zr());
      for (let n = 0; n < 10; n++) shrub(b, r, (r() < 0.5 ? -1 : 1) * (21 + r() * 150), zr(), 0x66703c);
      if (r() < 0.15) this._village(b, r, z0, 0.9);
      if (i % 3 === 0) powerLine(b, 48, z0, z1);
    } else {
      for (const s of sides) {
        for (let n = 5 + ((r() * 5) | 0); n > 0; n--) {
          const x = s * (22 + r() * 80), z = zr();
          if (r() < 0.5) treePine(b, r, x, z);
          else treeRound(b, r, x, z, 1.1);
        }
        for (let n = 8; n > 0; n--) treePine(b, r, s * (100 + r() * 450), zr());
        if (r() < 0.45) house(b, r, s * (60 + r() * 200), zr(), 1.4, [0xf2efe8, 0xe6e1d6, 0xd9d4c5]);
      }
      powerLine(b, -46, z0, z1);
    }

    // ---- motorway furniture & landmarks
    for (const p of PLACES) {
      if (Math.floor(p.km) === i) {
        const z = kmToZ(p.km);
        if (p.type === 'ic') this._overpass(b, lb, ch, p, z);
        if (p.type === 'toll') {
          this._toll(b, lb, ch, z, p.km === 0 ? 'RAVI TOLL PLAZA — LAHORE-ISLAMABAD MOTORWAY M-2' : 'ISLAMABAD TOLL PLAZA — M-2', p.ur);
        }
        if (p.type === 'region') this._roadSign(b, ch, z, this._sloganTex('SALT RANGE — STEEP GRADIENT, USE LOWER GEAR', 'کوہستانِ نمک — نچلا گیئر استعمال کریں', '#7a4b1e'), 5, 2.6);
      }
      if (p.type === 'ic' && Math.floor(p.km - 2) === i) {
        const tex = this._distanceTex([[p.name.toUpperCase(), p.ur, '2 km'], ['EXIT ⇖  ' + p.name.toUpperCase(), '', '']]);
        this._gantry(b, ch, kmToZ(p.km - 2), tex);
      }
      if (p.type === 'ic' && Math.floor(p.km - 0.4) === i) {
        const tex = this._cached('exit:' + p.name, 512, 256, (g, W, H) => {
          board(g, W, H, '#0b6b3a');
          g.fillStyle = '#f6d32d';
          roundRect(g, 26, 26, 150, 70, 8);
          g.fill();
          g.fillStyle = '#111';
          g.textBaseline = 'middle';
          fit(g, 'EXIT', 101, 62, 130, 48, FONT, 'bold', 'center');
          g.fillStyle = '#fff';
          fit(g, p.name.toUpperCase(), W / 2, 140, W - 60, 52, FONT, 'bold', 'center');
          fit(g, p.ur, W / 2, 200, W - 60, 46, URDU, 'normal', 'center');
        });
        this._roadSign(b, ch, kmToZ(p.km - 0.4), tex, 3.6, 1.8);
      }
    }
    for (const sa of SERVICE) if (Math.floor(sa.km) === i) this._service(b, lb, ch, sa, kmToZ(sa.km));
    for (const pp of POLICE_POSTS) if (Math.floor(pp) === i) this._policePost(b, lb, ch, kmToZ(pp));
    const nearPlace = (d) => PLACES.some((p) => Math.abs(p.km - i) < d) || SERVICE.some((s) => Math.abs(s.km - i) < d + 1);
    if (i > 0 && i % 25 === 12 && !nearPlace(3)) {
      const next = PLACES.find((p) => (p.type === 'ic' || p.type === 'toll') && p.km > i + 1);
      const rows = [];
      if (next && next.km < ROUTE_KM) rows.push([next.name.toUpperCase(), next.ur, Math.round(next.km - i) + ' km']);
      rows.push(['ISLAMABAD', 'اسلام آباد', Math.round(ROUTE_KM - i) + ' km']);
      this._gantry(b, ch, z0 - 50, this._distanceTex(rows));
    }
    if (i > 0 && i % 9 === 4 && !nearPlace(1.5)) {
      const sl = SLOGANS[(i / 9) % SLOGANS.length | 0];
      this._roadSign(b, ch, zm, this._sloganTex(sl[0], sl[1], i % 2 ? '#1d4f91' : '#0b6b3a'));
    }
    if (i > 0 && i % 15 === 7 && !nearPlace(1)) {
      const x = -RAIL_X - 1.3;
      b.add('box', x, 1.4, z0 - 30, 0.1, 2.8, 0.1, C.galv);
      const lim = this.road?.speedAt(i + 0.3) ?? 120;
      if (lim < 120 && limitFor(i + 0.3, false, lim) !== limitFor(i + 0.3, true, lim)) this._signMesh(ch, this._dualSpeedTex(limitFor(i + 0.3, false, lim), limitFor(i + 0.3, true, lim)), x, 3.2, z0 - 29.93, 2.3, 1.53); // [road] split limit
      else this._signMesh(ch, this._speedTex(lim), x, 3.2, z0 - 29.93, 1.5, 1.5, 0, false, true);
    }

    if (!b.empty) {
      const g = b.build();
      ch.geos.push(g);
      const m = new THREE.Mesh(g, this.staticMat);
      m.frustumCulled = false;
      ch.group.add(m);
    }
    if (!lb.empty) {
      const g = lb.build();
      ch.geos.push(g);
      const m = new THREE.Mesh(g, this.lampMat);
      m.frustumCulled = false;
      ch.group.add(m);
    }
    this.scene.add(ch.group);
    return ch;
  }

  _village(b, r, z0, sc = 1) {
    b = NOBOX; // [buildings] the old box village draws nothing (buildings.js has real villages); the random stream is kept
    const s = r() < 0.5 ? -1 : 1;
    const cx = s * (70 + r() * 230), cz = z0 - 15 - r() * (KM - 30);
    const n = 5 + ((r() * 9) | 0);
    for (let k = 0; k < n; k++) house(b, r, cx + (r() - 0.5) * 60, cz + (r() - 0.5) * 60, sc);
    if (r() < 0.7) mosque(b, cx + (r() - 0.5) * 30, cz + (r() - 0.5) * 30, 0.8 + r() * 0.3);
    for (let k = 0; k < 6; k++) treeRound(b, r, cx + (r() - 0.5) * 90, cz + (r() - 0.5) * 80);
    for (let k = 0; k < 3; k++) b.add('cone', cx + (r() - 0.5) * 70, 1.6, cz + (r() - 0.5) * 70, 3.4, 3.2, 3.4, 0xcdb46a);
  }

  _disposeChunk(ch) {
    bldDisposed(); // [buildings]
    this.scene.remove(ch.group);
    for (const g of ch.geos) g.dispose();
    for (const o of ch.owned) o.dispose();
  }

  _chunks(camZ, force) {
    const ci = Math.floor(-camZ / KM);
    const lo = Math.max(-4, ci - 2), hi = ci + 11;
    for (const [k, ch] of this.chunks) {
      if (k < lo || k > hi) {
        this._disposeChunk(ch);
        this.chunks.delete(k);
      }
    }
    const jump = this.lastCi === null || Math.abs(ci - this.lastCi) > 3;
    let budget = force || jump ? 6 : 1;
    for (let d = 0; d <= hi - lo && budget > 0; d++) {
      for (const k of d === 0 ? [ci] : [ci + d, ci - d]) {
        if (k < lo || k > hi || this.chunks.has(k)) continue;
        this.chunks.set(k, this._buildChunk(k));
        if (--budget <= 0) break;
      }
    }
    this.lastCi = ci;
  }

  // Start / finish lines for a race
  setRoute(fromKm, toKm) {
    for (const o of [...this.routeGroup.children]) {
      this.routeGroup.remove(o);
      o.traverse((m) => {
        if (m.geometry) m.geometry.dispose();
        if (m.material) {
          m.material.map?.dispose();
          m.material.dispose();
        }
      });
    }
    if (fromKm == null) return;
    const checker = this._cached('checker', 256, 32, (g, W, H) => {
      for (let x = 0; x < W; x += 16) for (let y = 0; y < H; y += 16) {
        g.fillStyle = ((x + y) / 16) % 2 ? '#111' : '#fff';
        g.fillRect(x, y, 16, 16);
      }
    });
    const mk = (z, label, sub) => {
      const lineTex = checker.clone();
      lineTex.needsUpdate = true;
      const line = new THREE.Mesh(new THREE.PlaneGeometry(14.6, 1.6).rotateX(-Math.PI / 2), bend(new THREE.MeshBasicMaterial({ map: lineTex, polygonOffset: true, polygonOffsetFactor: -1 })));
      line.position.set(-9.35, 0.02, z);
      this.routeGroup.add(line);
      const tex = this._canvas(1024, 192, (g, W, H) => {
        for (let x = 0; x < W; x += 32) for (let y = 0; y < 32; y += 16) {
          g.fillStyle = ((x / 32 + y / 16) | 0) % 2 ? '#111' : '#fff';
          g.fillRect(x, y, 32, 16);
          g.fillRect(x, H - 32 + y, 32, 16);
        }
        g.fillStyle = label === 'FINISH' ? '#c8102e' : '#01411c';
        g.fillRect(0, 32, W, H - 64);
        g.fillStyle = '#fff';
        g.textBaseline = 'middle';
        fit(g, label, W * 0.3, H / 2, W * 0.5, 96, FONT, '900', 'center');
        fit(g, sub, W * 0.78, H / 2 + 4, W * 0.4, 60, URDU, 'normal', 'center');
      });
      const banner = new THREE.Mesh(new THREE.PlaneGeometry(15.5, 2.9), bend(new THREE.MeshBasicMaterial({ map: tex })));
      banner.position.set(-9.85, 8.4, z);
      this.routeGroup.add(banner);
      const post = new THREE.Mesh(new THREE.BoxGeometry(0.45, 9.8, 0.45), bend(new THREE.MeshLambertMaterial({ color: 0xc8c8c8 })));
      for (const x of [-RAIL_X - 1.0, -MEDIAN_HALF + 0.6]) {
        const p = post.clone();
        p.position.set(x, 4.9, z);
        this.routeGroup.add(p);
      }
    };
    mk(kmToZ(fromKm), 'START', 'آغاز');
    mk(kmToZ(toKm), 'FINISH', 'اختتام');
    this.routeGroup.traverse((m) => (m.frustumCulled = false));
  }

  waterMat() { return getWaterMat(); } // [water] shared with road.js (canals)

  // [city] sky, sun and reflections only (the free-roam city reuses them without the motorway scenery)
  updateSky(cam) {
    WATER_T.value = (performance.now() / 1000) % 3600;
    this.sky.position.copy(cam.position);
    if (this.skyWant !== this.skyReq) this._loadSky(this.skyWant);
    if (this.skyFade < 1 && this.skyU.uSkyMap.value) {
      this.skyFade = Math.min(1, this.skyFade + 1 / 30);
      this.skyU.uMapMix.value = this.skyFade;
      this._applyHorizon(this.skyFade);
    }
    const rot = (((performance.now() - this.driftT0) / 1000) * SKY_DRIFT) % 1;
    fogRotU.value = rot;
    this.sun.position.copy(this.sunBase).applyAxisAngle(THREE.Object3D.DEFAULT_UP, rot * Math.PI * 2).multiplyScalar(100);
    this.scene.environmentRotation.y = rot * Math.PI * 2;
  }
  // [city] hide the motorway's own road, ground, verges and terrain
  hideMotorway() {
    for (const m of this.strips) m.visible = false;
    if (this.ground) this.ground.visible = false;
    if (this.terrain?.group) this.terrain.group.visible = false;
    this.routeGroup.visible = false;
  }

  update(cam, force = false) {
    const camZ = cam.position.z;
    WATER_T.value = (performance.now() / 1000) % 3600; // [water] ripple clock
    for (const m of this.strips) m.position.z = Math.round(camZ / 36) * 36 - 500;
    this.barriers?.update(camZ); // [wheels] openings, terminals, km posts near the camera
    this.ground.position.z = Math.round(camZ / 400) * 400;
    this.sky.position.copy(cam.position);
    if (this.skyWant !== this.skyReq) this._loadSky(this.skyWant);
    if (this.skyFade < 1 && this.skyU.uSkyMap.value) {
      this.skyFade = Math.min(1, this.skyFade + 1 / 30);
      this.skyU.uMapMix.value = this.skyFade;
      this._applyHorizon(this.skyFade);
    }
    // very slow cloud drift: the whole sky turns; sun light and reflections turn with it so they stay matched
    const rot = (((performance.now() - this.driftT0) / 1000) * SKY_DRIFT) % 1;
    fogRotU.value = rot;
    this.sun.position.copy(this.sunBase).applyAxisAngle(THREE.Object3D.DEFAULT_UP, rot * Math.PI * 2).multiplyScalar(100);
    this.scene.environmentRotation.y = rot * Math.PI * 2;
    this._chunks(camZ, force);
    bldUpdate(camZ, this.chunks); // [buildings] instanced houses / chimneys / mosques
    this.terrain.update(cam, force);
  }

  // Lamp, cat-eye and beacon glows
  glow(glow, strength, camZ, t) {
    if (strength > 0.01) {
      for (const ch of this.chunks.values()) {
        const L = ch.lamps;
        for (let i = 0; i < L.length; i += 3) {
          if (L[i + 2] > camZ + 50 || L[i + 2] < camZ - 900) continue;
          glow.add(L[i], L[i + 1], L[i + 2], 3.2, 1, 0.72, 0.38, strength * 0.9);
        }
      }
      const z0 = Math.floor(camZ / 18) * 18;
      for (let k = 0; k < 18; k++) {
        const z = z0 - k * 18;
        const f = strength * (1 - k / 18) * 0.9;
        glow.add(LINE_X[0] + 0.1, 0.05, z, 0.22, 1, 0.25, 0.15, f);
        glow.add(LINE_X[1], 0.05, z, 0.22, 1, 1, 0.9, f);
        glow.add(LINE_X[2], 0.05, z, 0.22, 1, 1, 0.9, f);
        glow.add(LINE_X[3] + 0.1, 0.05, z, 0.22, 1, 0.7, 0.1, f);
      }
    }
    const on = Math.floor(t * 5) % 2;
    for (const ch of this.chunks.values()) {
      const B = ch.beacons;
      for (let i = 0; i < B.length; i += 3) glow.add(B[i] + (on ? 0.5 : -0.5), B[i + 1], B[i + 2], 1.8, on ? 0.2 : 1, on ? 0.4 : 0.15, on ? 1 : 0.1, 0.6 + strength * 0.4);
    }
  }

  emittersNear(camZ) {
    const out = [];
    for (const ch of this.chunks.values()) for (const e of ch.emitters) if (e.z < camZ + 50 && e.z > camZ - 700) out.push(e);
    return out;
  }
}
