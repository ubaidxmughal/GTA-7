// [buildings] Shared kit for the roadside buildings: the generated texture atlas (brick / plaster / corrugated sheet / rope weave /
// Urdu shop fronts), its tiling shader material, PB (procedural geometry builder) and the instanced-GLB variant table.
import * as THREE from 'three';
import { bend } from './bend.js';

const URDU = '"Noto Nastaliq Urdu", "Jameel Noori Nastaleeq", "Urdu Typesetting", "Geeza Pro", "Noto Naskh Arabic", Tahoma, sans-serif';
const TOUCH = typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches;

// ---------------------------------------------------------------- atlas (1024 x 1024): brick / plaster / sheet / rope tiles + 8 shop fronts
const AT = 1024;
const rect = (px, py, pw, ph) => [px / AT, 1 - (py + ph) / AT, pw / AT, ph / AT];
export const TILE = {
  brick: rect(0, 0, 256, 256), plaster: rect(256, 0, 256, 256), sheet: rect(512, 0, 256, 256), rope: rect(768, 0, 256, 256),
  fac: Array.from({ length: 8 }, (_, i) => rect((i % 4) * 256, 256 + Math.floor(i / 4) * 384, 256, 384)),
};
const hs = (n) => { const x = Math.sin(n * 127.1 + 311.7) * 43758.5453; return x - Math.floor(x); };
const SHOPS = [
  ['جنرل اسٹور', '#1e5aa8', '#ffffff', '#e8d9b0'], ['کریانہ اسٹور', '#0b6b3a', '#ffffff', '#d9e6c8'], ['ہوٹل', '#a3262a', '#fff4d6', '#f0cfa0'], ['موبائل شاپ', '#222a33', '#ffd84a', '#c9d5e0'],
  ['میڈیکل اسٹور', '#0b6b3a', '#ffffff', '#e9ecef'], ['بیکری', '#7a3b1e', '#ffe9b8', '#f2d3b0'], ['ٹائر شاپ', '#222222', '#ffd02a', '#cfd2d4'], ['فرنیچر ہاؤس', '#5a3a1e', '#ffffff', '#e3cfae'],
];
function paintAtlas(g) {
  g.fillStyle = '#888'; g.fillRect(0, 0, AT, AT);
  // --- brick: 14 courses x 5 bricks per 1.2 m, seamless
  {
    const x0 = 0, y0 = 0, rows = 14, rh = 256 / rows, bw = 256 / 5;
    g.fillStyle = '#a69d8d'; g.fillRect(x0, y0, 256, 256);
    for (let r = 0; r < rows; r++) for (let c = -1; c <= 5; c++) {
      const cc = ((c % 5) + 5) % 5, k = hs(r * 17 + cc * 5.3), burnt = hs(r * 3.1 + cc * 11.7) > 0.86;
      const L = 0.82 + k * 0.32 - (burnt ? 0.22 : 0);
      g.fillStyle = `rgb(${Math.round(152 * L)},${Math.round(76 * L)},${Math.round(56 * L)})`;
      const x = x0 + c * bw + (r % 2) * bw / 2, y = y0 + r * rh;
      g.fillRect(x + 1.2, y + 1.2, bw - 2.6, rh - 2.6);
    }
    for (let i = 0; i < 1400; i++) { g.fillStyle = `rgba(${hs(i) > 0.5 ? '255,235,210' : '40,20,10'},${0.05 + hs(i + 9) * 0.09})`; g.fillRect(x0 + hs(i * 1.7) * 256, y0 + hs(i * 2.3) * 256, 1 + hs(i * 3.1) * 3, 1 + hs(i * 4.1) * 2); }
  }
  // --- plaster: warm off-white with weather stains, seamless
  {
    const x0 = 256, y0 = 0;
    g.fillStyle = '#d9d3c6'; g.fillRect(x0, y0, 256, 256);
    for (let i = 0; i < 46; i++) {
      const bx = hs(i * 1.3) * 256, by = hs(i * 2.9) * 256, br = 18 + hs(i * 4.7) * 46, dark = hs(i * 7.1) > 0.5;
      for (const ox of [-256, 0, 256]) for (const oy of [-256, 0, 256]) {
        const gr = g.createRadialGradient(x0 + bx + ox, y0 + by + oy, 0, x0 + bx + ox, y0 + by + oy, br);
        gr.addColorStop(0, dark ? 'rgba(90,80,64,0.07)' : 'rgba(255,255,250,0.06)'); gr.addColorStop(1, 'rgba(0,0,0,0)');
        g.save(); g.beginPath(); g.rect(x0, y0, 256, 256); g.clip(); g.fillStyle = gr; g.fillRect(x0 + bx + ox - br, y0 + by + oy - br, br * 2, br * 2); g.restore();
      }
    }
    for (let i = 0; i < 20; i++) { // rain streaks
      const sx = hs(i * 5.5) * 256, sl = 40 + hs(i * 2.2) * 150, sy = hs(i * 9.9) * 100;
      const gr = g.createLinearGradient(0, y0 + sy, 0, y0 + sy + sl); gr.addColorStop(0, 'rgba(70,60,48,0.10)'); gr.addColorStop(1, 'rgba(70,60,48,0)');
      g.fillStyle = gr; g.fillRect(x0 + sx, y0 + sy, 2 + hs(i) * 5, sl);
    }
    for (let i = 0; i < 1800; i++) { g.fillStyle = `rgba(${hs(i) > 0.5 ? '255,255,250' : '70,60,50'},${0.02 + hs(i + 5) * 0.04})`; g.fillRect(x0 + hs(i * 1.9) * 256, y0 + hs(i * 3.3) * 256, 1 + hs(i * 5.1) * 2, 1 + hs(i * 6.1) * 2); }
  }
  // --- corrugated sheet: 8 ridges across 256 px, rusty streaks
  {
    const x0 = 512, y0 = 0;
    for (let x = 0; x < 256; x++) {
      const t = Math.sin((x / 32) * Math.PI * 2) * 0.5 + 0.5, L = 150 + t * 70;
      g.fillStyle = `rgb(${L * 0.97},${L},${L * 1.02})`; g.fillRect(x0 + x, y0, 1, 256);
    }
    for (let i = 0; i < 38; i++) {
      const sx = hs(i * 3.3) * 256, sl = 30 + hs(i * 6.1) * 200, sy = hs(i * 8.3) * 80, rust = hs(i * 2.1) > 0.45;
      const gr = g.createLinearGradient(0, y0 + sy, 0, y0 + sy + sl); gr.addColorStop(0, rust ? 'rgba(140,80,45,0.30)' : 'rgba(60,60,60,0.18)'); gr.addColorStop(1, 'rgba(0,0,0,0)');
      g.fillStyle = gr; g.fillRect(x0 + sx, y0 + sy, 3 + hs(i) * 9, sl);
    }
    for (let i = 0; i < 800; i++) { g.fillStyle = `rgba(${hs(i) > 0.5 ? '255,255,255' : '50,50,50'},${0.05 + hs(i + 4) * 0.08})`; g.fillRect(x0 + hs(i * 1.9) * 256, y0 + hs(i * 3.7) * 256, 1, 1 + hs(i * 5.3) * 3); }
  }
  // --- rope weave of a charpai (0.5 m tile)
  {
    const x0 = 768, y0 = 0;
    g.fillStyle = '#5b4630'; g.fillRect(x0, y0, 256, 256);
    for (let k = 0; k < 16; k++) {
      const cH = k % 5 === 2 ? '#7d2a24' : '#b99a6c', cV = k % 5 === 2 ? '#2a3d57' : '#a98a5e';
      g.fillStyle = cH; g.fillRect(x0, y0 + k * 16 + 1, 256, 13);
      g.fillStyle = 'rgba(0,0,0,0.25)'; for (let x = 0; x < 256; x += 8) g.fillRect(x0 + x, y0 + k * 16 + 1, 2, 13);
      g.fillStyle = cV; for (let x = (k % 2) * 8; x < 256; x += 16) g.fillRect(x0 + x, y0 + k * 16 + 1, 8, 13);
    }
  }
  // --- shop fronts (256 x 384): upper floor with windows, signboard (Urdu), rolled shutter / open shop
  for (let i = 0; i < 8; i++) {
    const x0 = (i % 4) * 256, y0 = 256 + Math.floor(i / 4) * 384, [name, board, ink, wall] = SHOPS[i];
    const R = (x, y, w, h, c) => { g.fillStyle = c; g.fillRect(x0 + x, y0 + y, w, h); };
    R(0, 0, 256, 384, wall);
    for (let k = 0; k < 400; k++) R(hs(k + i * 77) * 256, hs(k * 1.7 + i) * 384, 1 + hs(k) * 3, 1 + hs(k + 3) * 3, `rgba(${hs(k) > 0.5 ? '255,255,255' : '80,70,55'},0.06)`);
    R(0, 0, 256, 16, 'rgba(60,50,40,0.28)'); // parapet
    R(0, 190, 256, 14, 'rgba(255,255,255,0.35)'); R(0, 204, 256, 4, 'rgba(40,30,20,0.35)'); // floor slab
    for (const wx of [30, 150]) { // upper windows
      R(wx - 4, 40, 84, 108, '#f4f4ee'); R(wx, 46, 76, 96, '#2c3a47');
      const gr = g.createLinearGradient(0, y0 + 46, 0, y0 + 142); gr.addColorStop(0, 'rgba(160,190,215,0.55)'); gr.addColorStop(1, 'rgba(160,190,215,0.05)'); g.fillStyle = gr; g.fillRect(x0 + wx, y0 + 46, 76, 96);
      R(wx + 36, 46, 4, 96, '#f4f4ee'); R(wx, 92, 76, 4, '#f4f4ee');
      R(wx - 6, 148, 88, 8, '#e0dbd0'); // sill
    }
    if (i % 3 === 0) { R(112, 150, 40, 30, '#e8e8e6'); R(116, 154, 32, 5, '#b9b9b6'); R(116, 164, 32, 3, '#b9b9b6'); } // AC unit
    // signboard
    R(10, 214, 236, 54, '#2a2a2a'); R(14, 218, 228, 46, board);
    g.fillStyle = ink; g.textAlign = 'center'; g.textBaseline = 'middle';
    let fs = 40; g.font = `bold ${fs}px ${URDU}`;
    while (g.measureText(name).width > 212 && fs > 14) { fs -= 2; g.font = `bold ${fs}px ${URDU}`; }
    g.fillText(name, x0 + 128, y0 + 243);
    // shop opening: even i = rolled-down shutter, odd = open with goods
    if (i % 2 === 0) {
      R(14, 272, 228, 112, '#9aa0a4');
      for (let y = 272; y < 384; y += 7) R(14, y, 228, 2, 'rgba(40,45,50,0.45)');
      R(14, 272, 228, 6, 'rgba(0,0,0,0.3)'); R(100, 360, 56, 10, '#555');
    } else {
      R(14, 272, 228, 112, '#1c1815');
      for (let s = 0; s < 3; s++) { R(22, 296 + s * 26, 212, 3, '#7a6a52'); for (let k = 0; k < 9; k++) R(26 + k * 23, 280 + s * 26, 16, 16, ['#c8362b', '#e7b73a', '#2f7d4f', '#3d6fb4', '#e6e0d0', '#b5651d'][(k + s + i) % 6]); }
      R(14, 266, 228, 12, ['#b3262a', '#1f6b45', '#d98b1c'][i % 3]); for (let x = 14; x < 242; x += 24) R(x, 266, 12, 12, 'rgba(255,255,255,0.8)'); // awning stripes
    }
    R(0, 214, 10, 170, 'rgba(0,0,0,0.12)'); R(246, 214, 10, 170, 'rgba(0,0,0,0.12)');
  }
}

let atlasTex = null;
function atlas(maxAniso) {
  if (atlasTex) return atlasTex;
  const c = document.createElement('canvas');
  c.width = c.height = AT;
  paintAtlas(c.getContext('2d'));
  atlasTex = new THREE.CanvasTexture(c);
  atlasTex.colorSpace = THREE.SRGBColorSpace;
  atlasTex.wrapS = atlasTex.wrapT = THREE.ClampToEdgeWrapping;
  atlasTex.anisotropy = Math.min(8, maxAniso || 4);
  atlasTex.generateMipmaps = true;
  atlasTex.minFilter = THREE.LinearMipmapLinearFilter;
  return atlasTex;
}
export function atlasMaterial(maxAniso) {
  const m = new THREE.MeshStandardMaterial({ map: atlas(maxAniso), vertexColors: true, roughness: 0.93, metalness: 0 });
  bend(m, (sh) => {
    sh.vertexShader = 'attribute vec4 aTile;\nvarying vec4 vTile;\n' + sh.vertexShader.replace('#include <uv_vertex>', '#include <uv_vertex>\n  vTile = aTile;');
    sh.fragmentShader = 'varying vec4 vTile;\n' + sh.fragmentShader.replace('#include <map_fragment>', `
#ifdef USE_MAP
  vec2 bUv = vMapUv;
  vec2 bTuv = vTile.xy + clamp(fract(bUv), 0.004, 0.996) * vTile.zw;
  vec4 sampledDiffuseColor = textureGrad( map, bTuv, dFdx( bUv ) * vTile.zw, dFdy( bUv ) * vTile.zw );
  diffuseColor *= sampledDiffuseColor;
#endif`);
  }, 'bldAtlas');
  return m;
}

// ---------------------------------------------------------------- PB: procedural geometry (boxes, cylinders, roofs, spheres, quads) sampling atlas tiles
const _c = new THREE.Color();
export const col = (hex) => { _c.set(hex); return [_c.r, _c.g, _c.b]; };
export class PB {
  constructor() { this.P = []; this.N = []; this.U = []; this.T = []; this.C = []; this.I = []; }
  get empty() { return !this.P.length; }
  _vert(p, n, u, v, tile, c) { this.P.push(p[0], p[1], p[2]); this.N.push(n[0], n[1], n[2]); this.U.push(u, v); this.T.push(tile[0], tile[1], tile[2], tile[3]); this.C.push(c[0], c[1], c[2]); return this.P.length / 3 - 1; }
  // quad a,b,c,d counter-clockwise seen from outside; uv corners (u0,v0)-(u1,v1) (can exceed 1 to repeat)
  quad(a, b, c, d, tile, cl, u1 = 1, v1 = 1, u0 = 0, v0 = 0) {
    const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2], vx = d[0] - a[0], vy = d[1] - a[1], vz = d[2] - a[2];
    let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const l = Math.hypot(nx, ny, nz) || 1; nx /= l; ny /= l; nz /= l;
    const n = [nx, ny, nz], i = this._vert(a, n, u0, v0, tile, cl);
    this._vert(b, n, u1, v0, tile, cl); this._vert(c, n, u1, v1, tile, cl); this._vert(d, n, u0, v1, tile, cl);
    this.I.push(i, i + 1, i + 2, i, i + 2, i + 3);
  }
  // box with base y0 at (x,z) centre, local size sx (x) sy (up) sz (z), rotated ry; sides use tile/cl (uv per metres `per`), top topTile/topCl
  box(x, y0, z, sx, sy, sz, ry, tile, cl, per = 1.2, o = {}) {
    if (tile === TILE.plaster) per = Math.max(per, 2.4); // plaster is soft grain: a bigger tile hides the repeat
    const s = Math.sin(ry), c = Math.cos(ry), hx = sx / 2, hz = sz / 2;
    const P = (lx, lz, y) => [x + lx * c + lz * s, y, z - lx * s + lz * c], y1 = y0 + sy;
    const ox = o.uo || 0, tt = o.topTile || tile, tc = o.topCl || cl;
    // front (+z), back (-z), right (+x), left (-x): counter-clockwise from outside
    this.quad(P(-hx, hz, y0), P(hx, hz, y0), P(hx, hz, y1), P(-hx, hz, y1), o.frontTile || tile, o.frontCl || cl, o.frontFull ? 1 : sx / per, o.frontFull ? (o.frontV || 1) : sy / per, ox, o.frontV0 || 0);
    this.quad(P(hx, -hz, y0), P(-hx, -hz, y0), P(-hx, -hz, y1), P(hx, -hz, y1), tile, cl, sx / per, sy / per, ox, 0);
    this.quad(P(hx, hz, y0), P(hx, -hz, y0), P(hx, -hz, y1), P(hx, hz, y1), tile, cl, sz / per, sy / per, ox, 0);
    this.quad(P(-hx, -hz, y0), P(-hx, hz, y0), P(-hx, hz, y1), P(-hx, -hz, y1), tile, cl, sz / per, sy / per, ox, 0);
    if (!o.noTop) this.quad(P(-hx, hz, y1), P(hx, hz, y1), P(hx, -hz, y1), P(-hx, -hz, y1), tt, tc, sx / per, sz / per);
  }
  // wall segment from (x1,z1) to (x2,z2): brick faces + plaster cap
  wall(x1, z1, x2, z2, y0, h, th, tile, cl, capTile, capCl, per = 1.2) {
    const len = Math.hypot(x2 - x1, z2 - z1);
    if (len < 0.05) return;
    const ry = Math.atan2(-(z2 - z1), x2 - x1); // local +x along the wall
    this.box((x1 + x2) / 2, y0, (z1 + z2) / 2, len, h - 0.12, th, ry, tile, cl, per, { topTile: capTile, topCl: capCl, noTop: true });
    this.box((x1 + x2) / 2, y0 + h - 0.12, (z1 + z2) / 2, len + 0.04, 0.12, th + 0.1, ry, capTile, capCl, 1.2);
  }
  // vertical (tapered) cylinder; open sides + optional cap
  cyl(x, y0, z, r0, r1, h, seg, tile, cl, per = 1.2, cap = true, capTile = null, capCl = null) {
    const pts = [];
    for (let k = 0; k <= seg; k++) { const a = (k / seg) * Math.PI * 2, ca = Math.cos(a), sa = Math.sin(a); pts.push([ca, sa]); }
    const slope = (r0 - r1) / h;
    for (let k = 0; k < seg; k++) {
      const [c0, s0] = pts[k], [c1, s1] = pts[k + 1], u0 = (k / seg) * Math.PI * 2 * r0 / per, u1 = ((k + 1) / seg) * Math.PI * 2 * r0 / per;
      const n0 = norm3([c0, slope, s0]), n1 = norm3([c1, slope, s1]);
      const i = this._vert([x + c0 * r0, y0, z + s0 * r0], n0, u0, 0, tile, cl);
      this._vert([x + c1 * r0, y0, z + s1 * r0], n1, u1, 0, tile, cl);
      this._vert([x + c1 * r1, y0 + h, z + s1 * r1], n1, u1, h / per, tile, cl);
      this._vert([x + c0 * r1, y0 + h, z + s0 * r1], n0, u0, h / per, tile, cl);
      this.I.push(i, i + 2, i + 1, i, i + 3, i + 2);
    }
    if (cap && r1 > 0.01) {
      const ct = capTile || tile, cc = capCl || cl, i0 = this._vert([x, y0 + h, z], [0, 1, 0], 0.5, 0.5, ct, cc);
      for (let k = 0; k < seg; k++) { const [c0, s0] = pts[k], [c1, s1] = pts[k + 1]; const a = this._vert([x + c0 * r1, y0 + h, z + s0 * r1], [0, 1, 0], 0.5 + c0 * r1 / per, 0.5 + s0 * r1 / per, ct, cc), b = this._vert([x + c1 * r1, y0 + h, z + s1 * r1], [0, 1, 0], 0.5 + c1 * r1 / per, 0.5 + s1 * r1 / per, ct, cc); this.I.push(i0, b, a); }
    }
  }
  // oval ring wall (kiln): outer/inner ellipse radii, height, as a closed band with top
  ring(x, y0, z, rx, rz, th, h, seg, tile, cl, topTile, topCl, per = 1.2) {
    for (let k = 0; k < seg; k++) {
      const a0 = (k / seg) * Math.PI * 2, a1 = ((k + 1) / seg) * Math.PI * 2;
      const P = (a, rx_, rz_, y) => [x + Math.cos(a) * rx_, y, z + Math.sin(a) * rz_];
      const irx = rx - th, irz = rz - th, y1 = y0 + h, len = Math.hypot((Math.cos(a1) - Math.cos(a0)) * rx, (Math.sin(a1) - Math.sin(a0)) * rz) / per, u0 = k * len;
      this.quad(P(a1, rx, rz, y0), P(a0, rx, rz, y0), P(a0, rx, rz, y1), P(a1, rx, rz, y1), tile, cl, u0 + len, h / per, u0, 0); // outer, facing out
      this.quad(P(a0, irx, irz, y0), P(a1, irx, irz, y0), P(a1, irx, irz, y1), P(a0, irx, irz, y1), tile, cl, u0 + len, h / per, u0, 0); // inner
      this.quad(P(a0, irx, irz, y1), P(a1, irx, irz, y1), P(a1, rx, rz, y1), P(a0, rx, rz, y1), topTile, topCl, 1, 1);
    }
  }
  // flat horizontal polygon-ish plane at y (rect centred x,z size sx,sz rotated ry), tile repeated per metres
  plane(x, y, z, sx, sz, ry, tile, cl, per = 4) {
    const s = Math.sin(ry), c = Math.cos(ry), hx = sx / 2, hz = sz / 2, P = (lx, lz) => [x + lx * c + lz * s, y, z - lx * s + lz * c];
    this.quad(P(-hx, hz), P(hx, hz), P(hx, -hz), P(-hx, -hz), tile, cl, sx / per, sz / per);
  }
  // gable roof: eaves at yE over a rectangle (sx along local x, sz depth), ridge along x, rise
  gable(x, yE, z, sx, sz, rise, ry, tile, cl, per = 1.5, over = 0.3) {
    const s = Math.sin(ry), c = Math.cos(ry), hx = sx / 2 + over, hz = sz / 2 + over, P = (lx, ly, lz) => [x + lx * c + lz * s, ly, z - lx * s + lz * c], yR = yE + rise;
    const sl = Math.hypot(hz, rise);
    this.quad(P(-hx, yE, hz), P(hx, yE, hz), P(hx, yR, 0), P(-hx, yR, 0), tile, cl, sx / per, sl / per);
    this.quad(P(hx, yE, -hz), P(-hx, yE, -hz), P(-hx, yR, 0), P(hx, yR, 0), tile, cl, sx / per, sl / per);
  }
  // mono-pitch roof: high edge at -z side
  shedRoof(x, yLow, z, sx, sz, rise, ry, tile, cl, per = 1.5) {
    const s = Math.sin(ry), c = Math.cos(ry), hx = sx / 2, hz = sz / 2, P = (lx, ly, lz) => [x + lx * c + lz * s, ly, z - lx * s + lz * c];
    this.quad(P(-hx, yLow, hz), P(hx, yLow, hz), P(hx, yLow + rise, -hz), P(-hx, yLow + rise, -hz), tile, cl, sx / per, Math.hypot(sz, rise) / per);
    this.quad(P(hx, yLow + 0.04, hz), P(-hx, yLow + 0.04, hz), P(-hx, yLow + rise + 0.04, -hz), P(hx, yLow + rise + 0.04, -hz), tile, cl, sx / per, Math.hypot(sz, rise) / per); // underside
  }
  // sawtooth factory roof: n teeth along local x, each tooth sx/n wide; vertical glazed face on the high side
  saw(x, yE, z, sx, sz, rise, n, ry, tile, cl, glassTile, glassCl) {
    const s = Math.sin(ry), c = Math.cos(ry), P = (lx, ly, lz) => [x + lx * c + lz * s, ly, z - lx * s + lz * c], hz = sz / 2, w = sx / n;
    for (let k = 0; k < n; k++) {
      const x0 = -sx / 2 + k * w;
      this.quad(P(x0, yE, -hz), P(x0, yE, hz), P(x0 + w, yE + rise, hz), P(x0 + w, yE + rise, -hz), tile, cl, sz / 1.5, Math.hypot(w, rise) / 1.5);
      this.quad(P(x0 + w, yE, hz), P(x0 + w, yE, -hz), P(x0 + w, yE + rise, -hz), P(x0 + w, yE + rise, hz), glassTile, glassCl, 1, 1);
    }
  }
  // ellipsoid (animals, haystacks, domes): smooth normals, flat colour on the plaster tile
  ell(x, y, z, rx, ry_, rz, yaw, cl, seg = 10, rings = 6, tile = TILE.plaster) {
    const s = Math.sin(yaw), c = Math.cos(yaw), base = this.P.length / 3;
    for (let r = 0; r <= rings; r++) {
      const th = (r / rings) * Math.PI, st = Math.sin(th), ct = Math.cos(th);
      for (let k = 0; k <= seg; k++) {
        const ph = (k / seg) * Math.PI * 2, lx = st * Math.cos(ph), lz = st * Math.sin(ph), ly = ct;
        const px = lx * rx, pz = lz * rz, nrm = norm3([lx / rx, ly / ry_, lz / rz]);
        this._vert([x + px * c + pz * s, y + ly * ry_, z - px * s + pz * c], [nrm[0] * c + nrm[2] * s, nrm[1], -nrm[0] * s + nrm[2] * c], 0.5, 0.5, tile, cl);
      }
    }
    for (let r = 0; r < rings; r++) for (let k = 0; k < seg; k++) { const a = base + r * (seg + 1) + k, b = a + seg + 1; this.I.push(a, a + 1, b, a + 1, b + 1, b); }
  }
  mesh(material, geos) {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.P, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.N, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(this.U, 2));
    g.setAttribute('aTile', new THREE.Float32BufferAttribute(this.T, 4));
    g.setAttribute('color', new THREE.Float32BufferAttribute(this.C, 3));
    g.setIndex(this.P.length / 3 > 65535 ? new THREE.Uint32BufferAttribute(this.I, 1) : new THREE.Uint16BufferAttribute(this.I, 1));
    geos.push(g);
    const m = new THREE.Mesh(g, material);
    m.frustumCulled = false;
    return m;
  }
}
const norm3 = (v) => { const l = Math.hypot(v[0], v[1], v[2]) || 1; return [v[0] / l, v[1] / l, v[2] / l]; };


// ---------------------------------------------------------------- GLB variants (instanced)
export const FILES = ['mud_pack', 'brick_scan', 'brick_old', 'dhaba', 'kiln_chimney', 'factory_stacks', 'hand_pump', 'mosque'];
// variant key -> glb file + node names (each node has "<name>@lod"). dim = footprint [w, h, d] metres at scale 1 (layout code needs it before the GLB has loaded)
export const VARIANTS = {
  c1: { file: 'mud_pack', nodes: ['c1'], dim: [10.9, 9.1, 11.5] }, c2: { file: 'mud_pack', nodes: ['c2'], dim: [5.7, 8.8, 12.9] }, c3: { file: 'mud_pack', nodes: ['c3'], dim: [10.9, 8.9, 11.5] },
  c4: { file: 'mud_pack', nodes: ['c4'], dim: [10.9, 4.5, 11.5] }, c5: { file: 'mud_pack', nodes: ['c5'], dim: [7.6, 4.5, 10.5] }, c6: { file: 'mud_pack', nodes: ['c6'], dim: [5.75, 4.8, 11.5] },
  m1: { file: 'mud_pack', nodes: ['m1'], dim: [10.9, 8.9, 11.5] }, m2: { file: 'mud_pack', nodes: ['m2'], dim: [5.7, 8.8, 12.9] }, m3: { file: 'mud_pack', nodes: ['m3'], dim: [10.9, 4.5, 11.5] },
  m4: { file: 'mud_pack', nodes: ['m4'], dim: [7.6, 4.5, 10.5] }, m5: { file: 'mud_pack', nodes: ['m5'], dim: [5.75, 4.8, 11.5] }, m6: { file: 'mud_pack', nodes: ['m6'], dim: [10.9, 9.1, 11.5] },
  scan: { file: 'brick_scan', nodes: ['scan', 'scan_roof'], dim: [8.2, 2.8, 8.9] },
  old: { file: 'brick_old', nodes: ['old0', 'old1', 'old2'], dim: [8.5, 11.5, 14.9] },
  dhaba: { file: 'dhaba', nodes: ['dhaba'], dim: [13, 4, 6.7] },
  kiln: { file: 'kiln_chimney', nodes: ['kiln0', 'kiln1', 'kiln2', 'kiln3', 'kiln4'], dim: [6.2, 31, 6.2] },
  stack0: { file: 'factory_stacks', nodes: ['stack0'], dim: [3.2, 41, 3.2] }, stack1: { file: 'factory_stacks', nodes: ['stack1'], dim: [4.5, 36, 4.5] }, stack2: { file: 'factory_stacks', nodes: ['stack2'], dim: [2.9, 30, 2.9] }, stack3: { file: 'factory_stacks', nodes: ['stack3'], dim: [4, 26, 4] },
  pump: { file: 'hand_pump', nodes: ['pump0', 'pump1'], dim: [0.4, 0.85, 1.5] },
  mosque: { file: 'mosque', nodes: ['mosque', 'mosque_roof'], dim: [10.9, 9, 10.5] },
};
