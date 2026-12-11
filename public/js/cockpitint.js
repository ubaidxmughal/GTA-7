// [cockpit2] Realistic car interior built from the CC-BY "Car interior" GLB (Gerhald): the single clay mesh is
// re-oriented (forward -Z, right-hand drive, +x right), scaled, welded into connected islands and split into
// material zones (soft-touch dash, leather seats, fabric headliner, door cards, gloss console, silver trim,
// pillars), each with its own PBR material. The steering wheel is a separate piece that rotates with the steering.
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';

export const INT_URL = 'models/interior/car_interior.glb';
// raw GLB frame: forward = -x, up = +y, driver (left-hand drive) at +z. Wheel centre/axis measured offline.
export const RAW_WHEEL = { c: [-1.2778, 1.2388, 0.9318], axis: [0.9064, 0.4223, 0], r: 0.583 };
export const ZONES = ['dash', 'dashTop', 'seat', 'seatSide', 'door', 'roof', 'pillar', 'console', 'trim', 'carpet', 'glass'];

let cache = null;
export function loadInteriorGlb(url = INT_URL) {
  return (cache ||= new GLTFLoader().loadAsync(url).then((g) => {
    g.scene.updateMatrixWorld(true);
    let body = null, wheel = null;
    g.scene.traverse((o) => {
      if (!o.isMesh) return;
      const geo = o.geometry.clone();
      geo.applyMatrix4(o.matrixWorld);
      if (/weel/i.test(o.name)) wheel = geo;
      else body = geo;
    });
    return { body, wheel };
  }));
}

// connected components over welded positions → per-triangle component id
function components(geo) {
  const pos = geo.attributes.position, idx = geo.index.array, nT = idx.length / 3;
  const map = new Map(), vid = new Int32Array(pos.count);
  for (let i = 0; i < pos.count; i++) {
    const k = Math.round(pos.getX(i) * 500) + ',' + Math.round(pos.getY(i) * 500) + ',' + Math.round(pos.getZ(i) * 500);
    let v = map.get(k);
    if (v === undefined) map.set(k, (v = map.size));
    vid[i] = v;
  }
  const par = new Int32Array(map.size).map((_, i) => i);
  const f = (x) => { while (par[x] !== x) { par[x] = par[par[x]]; x = par[x]; } return x; };
  for (let t = 0; t < nT; t++) {
    const a = vid[idx[t * 3]], b = vid[idx[t * 3 + 1]], c = vid[idx[t * 3 + 2]];
    par[f(a)] = f(b);
    par[f(b)] = f(c);
  }
  const ids = new Map(), tri = new Int32Array(nT), sizes = [];
  for (let t = 0; t < nT; t++) {
    const r = f(vid[idx[t * 3]]);
    let id = ids.get(r);
    if (id === undefined) { ids.set(r, (id = ids.size)); sizes.push(0); }
    tri[t] = id;
    sizes[id]++;
  }
  return { tri, sizes };
}

// zone of one triangle in RAW coordinates (c = centroid, n = unit normal, big = island is the main shell, bx = island box)
export function classify(c, n, big, bx) {
  const [x, y, z] = c;
  if (n[0] > 0.93 && Math.abs(n[1]) < 0.3 && x > -2.1 && x < -1.7 && y > 1.0 && y < 1.62 && z > 0.3 && z < 1.55) return 'cluster';
  if (!big) {
    // the old rear-view mirror body + stalk (replaced by a live mirror), sun visors
    if (bx.minY > 1.85 && bx.minX > -1.6 && bx.maxX < -1.2 && Math.abs((bx.minZ + bx.maxZ) / 2) < 0.4) return 'mirrorBack';
    if (bx.minY > 1.85) return 'roof';
    const seat = Math.abs((bx.minZ + bx.maxZ) / 2) > 0.2 && bx.minX > -1.3 && bx.maxX < 1.0 && bx.minY < 1.5 && (bx.sx > 0.3 || bx.sy > 0.3);
    if (seat) return 'seat';
    return bx.sx + bx.sy + bx.sz < 0.9 ? 'trim' : 'console';
  }
  if (y > 1.75 && n[1] < -0.3) return 'roof';
  if (y > 1.55 && Math.abs(z) < 1.2 && n[1] < -0.2) return 'roof';
  if (x < -1.55 && y > 0.95 && n[1] > 0.45) return 'dashTop';
  if (x < -1.55 && y > 0.7) return 'dash';
  if (Math.abs(z) < 0.3 && y < 1.2 && x > -1.7 && x < 1.7) return 'console';
  if (y < 0.3) return 'carpet';
  if (y > 1.5 && Math.abs(z) > 0.9) return 'pillar';
  return 'door';
}

export const ZONE_DEBUG = { mirrorBack: 0xff00ff, cluster: 0xffffff, dash: 0x4488ff, dashTop: 0x2244aa, seat: 0xff8844, seatSide: 0xffaa66, door: 0x44cc44, roof: 0xdddd44, pillar: 0xcc44cc, console: 0x44cccc, trim: 0xff4444, carpet: 0x886644, glass: 0x888888 };

// Build per-zone geometries in the final frame (forward -Z, +x right, right-hand drive), in metres.
export function splitZones(body, S = { x: 0.37, y: 0.37, z: 0.34 }) {
  const pos = body.attributes.position, nor = body.attributes.normal, uv = body.attributes.uv, idx = body.index.array;
  const { tri, sizes } = components(body);
  const bigId = sizes.indexOf(Math.max(...sizes));
  // island boxes
  const boxes = sizes.map(() => ({ minX: 1e9, maxX: -1e9, minY: 1e9, maxY: -1e9, minZ: 1e9, maxZ: -1e9, sx: 0, sy: 0, sz: 0 }));
  for (let t = 0; t < tri.length; t++) {
    const b = boxes[tri[t]];
    for (let k = 0; k < 3; k++) {
      const v = idx[t * 3 + k];
      b.minX = Math.min(b.minX, pos.getX(v)); b.maxX = Math.max(b.maxX, pos.getX(v));
      b.minY = Math.min(b.minY, pos.getY(v)); b.maxY = Math.max(b.maxY, pos.getY(v));
      b.minZ = Math.min(b.minZ, pos.getZ(v)); b.maxZ = Math.max(b.maxZ, pos.getZ(v));
    }
  }
  for (const b of boxes) { b.sx = b.maxX - b.minX; b.sy = b.maxY - b.minY; b.sz = b.maxZ - b.minZ; }
  const buckets = {};
  const c = [0, 0, 0], n = [0, 0, 0];
  for (let t = 0; t < tri.length; t++) {
    const a = idx[t * 3], b = idx[t * 3 + 1], d = idx[t * 3 + 2];
    c[0] = (pos.getX(a) + pos.getX(b) + pos.getX(d)) / 3;
    c[1] = (pos.getY(a) + pos.getY(b) + pos.getY(d)) / 3;
    c[2] = (pos.getZ(a) + pos.getZ(b) + pos.getZ(d)) / 3;
    n[0] = (nor.getX(a) + nor.getX(b) + nor.getX(d)) / 3;
    n[1] = (nor.getY(a) + nor.getY(b) + nor.getY(d)) / 3;
    n[2] = (nor.getZ(a) + nor.getZ(b) + nor.getZ(d)) / 3;
    const z = classify(c, n, tri[t] === bigId, boxes[tri[t]]);
    (buckets[z] ||= []).push(a, b, d);
  }
  const out = {};
  for (const [zone, ids] of Object.entries(buckets)) {
    const m = new Map(), P = [], N = [], U = [], I = [];
    for (let i = 0; i < ids.length; i++) {
      const v = ids[i];
      let k = m.get(v);
      if (k === undefined) {
        k = P.length / 3;
        m.set(v, k);
        // raw → final: X = z, Y = y, Z = x (a mirror: LHD → RHD), then scale
        const rx = pos.getX(v), ry = pos.getY(v);
        const w = Math.min(1, Math.max(0, (-2.0 - rx) / 1.3)), drop = ry > 1.0 ? (S.dashDrop ?? 0.45) * w * w * (3 - 2 * w) : 0; // dash pad slopes down to the cowl
        const X = pos.getZ(v) * S.x, Y = (ry - drop + rawLift(ry, S)) * S.y, Z = rx * S.z;
        P.push(X, Y, Z);
        const nx = nor.getZ(v) / S.x, ny = nor.getY(v) / S.y, nz = nor.getX(v) / S.z, l = Math.hypot(nx, ny, nz) || 1;
        N.push(nx / l, ny / l, nz / l);
        const ax = Math.abs(nx), ay = Math.abs(ny), az = Math.abs(nz); // box-projected UVs: 1 unit = 0.4 m (fine grain / weave)
        if (ay >= ax && ay >= az) U.push(X * 2.5, Z * 2.5);
        else if (ax >= az) U.push(Z * 2.5, Y * 2.5);
        else U.push(X * 2.5, Y * 2.5);
        U[U.length - 2] *= 2; U[U.length - 1] *= 2;
      }
      I.push(k);
    }
    for (let i = 0; i < I.length; i += 3) { const t = I[i + 1]; I[i + 1] = I[i + 2]; I[i + 2] = t; } // mirror flips winding
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(P, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(N, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(U, 2));
    g.setIndex(I);
    out[zone] = g;
  }
  return out;
}

// the roof structure (header, visors, mirror) is lifted so a sedan has real headroom: smooth over raw y 1.55..2.05
export function rawLift(y, S) {
  const t = Math.min(1, Math.max(0, (y - 1.55) / 0.5));
  return (S.lift ?? 0.4) * t * t * (3 - 2 * t);
}
// raw point → final frame
export const toFinal = (p, S) => [p[2] * S.x, p[1] * S.y, p[0] * S.z];

// ------------------------------------------------------------------ procedural PBR textures (canvas, generated once)
function rng(seed) { let s = seed >>> 0; return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296); }
function normalFromHeight(h, n, strength) {
  const cv = document.createElement('canvas');
  cv.width = cv.height = n;
  const c = cv.getContext('2d'), im = c.createImageData(n, n);
  const H = (x, y) => h[((y + n) % n) * n + ((x + n) % n)];
  for (let y = 0; y < n; y++)
    for (let x = 0; x < n; x++) {
      const dx = (H(x + 1, y) - H(x - 1, y)) * strength, dy = (H(x, y + 1) - H(x, y - 1)) * strength, l = Math.hypot(dx, dy, 1);
      const i = (y * n + x) * 4;
      im.data[i] = (-dx / l * 0.5 + 0.5) * 255;
      im.data[i + 1] = (dy / l * 0.5 + 0.5) * 255;
      im.data[i + 2] = (1 / l * 0.5 + 0.5) * 255;
      im.data[i + 3] = 255;
    }
  c.putImageData(im, 0, 0);
  const t = new THREE.CanvasTexture(cv);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.anisotropy = 4;
  return t;
}
function heightMap(n, fn) {
  const h = new Float32Array(n * n);
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) h[y * n + x] = fn(x, y);
  return h;
}
function blur(h, n) {
  const o = new Float32Array(n * n);
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
    let s = 0;
    for (let j = -1; j <= 1; j++) for (let i = -1; i <= 1; i++) s += h[((y + j + n) % n) * n + ((x + i + n) % n)];
    o[y * n + x] = s / 9;
  }
  return o;
}
export function grainNormal(kind) {
  const n = 256, r = rng(kind === 'leather' ? 11 : kind === 'weave' ? 5 : 23);
  let h;
  if (kind === 'weave') h = heightMap(n, (x, y) => Math.sin((x / n) * Math.PI * 2 * 64) * Math.sin((y / n) * Math.PI * 2 * 64) * 0.25 + r() * 0.3);
  else if (kind === 'leather') {
    // pebbled grain: a jittered cell lattice, each cell a soft dome
    const cells = 38, pts = [];
    for (let j = 0; j < cells; j++) for (let i = 0; i < cells; i++) pts.push([(i + 0.2 + r() * 0.6) / cells, (j + 0.2 + r() * 0.6) / cells]);
    h = heightMap(n, (x, y) => {
      const u = x / n, v = y / n, ci = Math.floor(u * cells), cj = Math.floor(v * cells);
      let d = 9;
      for (let j = -1; j <= 1; j++) for (let i = -1; i <= 1; i++) {
        const p = pts[((cj + j + cells) % cells) * cells + ((ci + i + cells) % cells)];
        let du = Math.abs(p[0] + (ci + i < 0 ? -1 : ci + i >= cells ? 1 : 0) - u); let dv = Math.abs(p[1] + (cj + j < 0 ? -1 : cj + j >= cells ? 1 : 0) - v);
        d = Math.min(d, Math.hypot(du, dv) * cells);
      }
      return Math.min(1, d) * 0.9 + r() * 0.1;
    });
  } else h = blur(heightMap(n, () => r()), n); // soft-touch dash plastic: fine stipple
  return normalFromHeight(h, n, kind === 'leather' ? 3.2 : kind === 'weave' ? 2.4 : 2.0);
}
function noiseColour(hex, spread, size = 128) {
  const cv = document.createElement('canvas');
  cv.width = cv.height = size;
  const c = cv.getContext('2d'), col = new THREE.Color(hex), r = rng(99);
  const im = c.createImageData(size, size);
  for (let i = 0; i < size * size; i++) {
    const k = 1 + (r() - 0.5) * spread;
    im.data[i * 4] = Math.min(255, col.r * 255 * k);
    im.data[i * 4 + 1] = Math.min(255, col.g * 255 * k);
    im.data[i * 4 + 2] = Math.min(255, col.b * 255 * k);
    im.data[i * 4 + 3] = 255;
  }
  c.putImageData(im, 0, 0);
  const t = new THREE.CanvasTexture(cv);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

// Interior material set. `scheme` colours: dark dash + leather/fabric seats + light fabric headliner and pillars.
export function makeInteriorMaterials(scheme = {}) {
  const grain = grainNormal('dash'), leather = grainNormal('leather'), weave = grainNormal('weave');
  const sc = { dash: 0x1b1c1e, seat: 0x3d3a36, door: 0x2a2b2d, roof: 0xb7b3a6, pillar: 0x8d8a80, carpet: 0x1c1b19, ...scheme };
  const M = (o) => new THREE.MeshStandardMaterial(o);
  const m = {
    dash: M({ color: sc.dash, roughness: 0.78, normalMap: grain, normalScale: new THREE.Vector2(0.22, 0.22), envMapIntensity: 0.45 }),
    dashTop: M({ color: 0x131416, roughness: 0.88, normalMap: grain, normalScale: new THREE.Vector2(0.28, 0.28), envMapIntensity: 0.35 }),
    seat: M({ color: sc.seat, roughness: 0.62, normalMap: leather, normalScale: new THREE.Vector2(0.7, 0.7), envMapIntensity: 0.6 }),
    door: M({ color: sc.door, roughness: 0.66, normalMap: leather, normalScale: new THREE.Vector2(0.55, 0.55), envMapIntensity: 0.5 }),
    roof: M({ color: 0xffffff, map: noiseColour(sc.roof, 0.05), roughness: 1, normalMap: weave, normalScale: new THREE.Vector2(0.18, 0.18), envMapIntensity: 0.25, emissive: 0x6b685f, emissiveIntensity: 0.5 }),
    pillar: M({ color: 0xffffff, map: noiseColour(sc.pillar, 0.05), roughness: 1, normalMap: weave, normalScale: new THREE.Vector2(0.18, 0.18), envMapIntensity: 0.25, emissive: 0x5a574f, emissiveIntensity: 0.5 }),
    console: M({ color: 0x08090a, roughness: 0.22, metalness: 0.0, envMapIntensity: 0.9 }),
    trim: M({ color: 0x6d7178, roughness: 0.42, metalness: 0.85, envMapIntensity: 0.8 }),
    carpet: M({ color: sc.carpet, roughness: 1, normalMap: weave, normalScale: new THREE.Vector2(0.4, 0.4), envMapIntensity: 0.1 }),
    mirrorBack: M({ color: 0x111214, roughness: 0.5, envMapIntensity: 0.4 }),
    leatherWheel: M({ color: 0x0d0d0e, roughness: 0.52, normalMap: leather, normalScale: new THREE.Vector2(0.12, 0.12), envMapIntensity: 0.6 }),
  };
  m.seatSide = m.seat;
  return m;
}

// Steering wheel from the GLB: centred, uniformly scaled, in the final frame; box-projected grain UVs.
export function wheelGeometry(wheel, S, sw = 0.3) {
  const pos = wheel.attributes.position, nor = wheel.attributes.normal, idx = wheel.index.array;
  const c = RAW_WHEEL.c, P = [], N = [], U = [];
  for (let i = 0; i < pos.count; i++) {
    const X = (pos.getZ(i) - c[2]) * sw, Y = (pos.getY(i) - c[1]) * sw, Z = (pos.getX(i) - c[0]) * sw;
    P.push(X, Y, Z);
    N.push(nor.getZ(i), nor.getY(i), nor.getX(i));
    U.push((X + Z) * 7, (Y + Z * 0.5) * 7);
  }
  const I = Array.from(idx);
  for (let i = 0; i < I.length; i += 3) { const t = I[i + 1]; I[i + 1] = I[i + 2]; I[i + 2] = t; }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(P, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(N, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(U, 2));
  g.setIndex(I);
  return g;
}
