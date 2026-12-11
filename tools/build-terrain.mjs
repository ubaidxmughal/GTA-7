#!/usr/bin/env node
// Builds public/assets/road/m2_terrain.bin: real terrain (DEM) along the M-2, in road-relative coordinates.
//
//   node tools/build-terrain.mjs --tiles <tile-cache-dir> [--out public/assets/road/m2_terrain.bin] [--plot <dir>]
//
// Source: AWS Terrain Tiles (Mapzen "Terrarium" PNG encoding, no key),
//   https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png   h = R*256 + G + B/256 - 32768 (m)
// Only tiles within ~33 km of the route are fetched (zoom 12 near the road, zoom 11 further out) and cached.
//
// Grid: rows every STEP_KM of real road distance s (from the Ravi Toll Plaza booths, extended a little before the
// start and well past the Islamabad end so the Margalla Hills are there ahead of the finish), columns at real
// lateral offsets d (metres, left of the northbound driver negative), finely spaced near the road and widening
// geometrically out to ~30 km. Each cell is the DEM averaged over its footprint (anti-aliased, no spiky noise).
// The lateral lines are drawn from progressively smoothed copies of the route (smoothing grows with |d|), so the
// coordinate system never folds over itself on the inside of bends, even at the Salt Range serpentines.
//
// Output (little-endian):
//   'M2TR' | u32 headerBytes | header JSON (utf8, space-padded to 4 bytes) |
//   int16 elev[rows*cols]   absolute elevation, ELEV_Q m units (row-major, row = s)
//   int16 ref[rows*L]       road reference elevation smoothed at header.refSigmaKm[L] (same units)
// The runtime (public/js/terrain.js) turns this into heights relative to the road.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const arg = (k, def) => {
  const i = process.argv.indexOf('--' + k);
  return i > 0 ? process.argv[i + 1] : def;
};
const TILE_DIR = arg('tiles');
if (!TILE_DIR) {
  console.error('usage: node tools/build-terrain.mjs --tiles <cache-dir> [--out file] [--plot dir]');
  process.exit(1);
}
const OUT = path.resolve(arg('out', path.join(ROOT, 'public/assets/road/m2_terrain.bin')));
const PLOT = arg('plot');
const PROFILE = path.join(ROOT, 'public/assets/road/m2_profile.json');

// ---------------------------------------------------------------- grid parameters
const STEP_KM = 0.125; // along-road row spacing (real km)
const PRE_KM = 5; // rows before the Ravi Toll Plaza
const POST_KM = 42; // rows past the Islamabad Toll Plaza (synthetic extension turning toward Zero Point / Margallas)
const N_SIDE = 64; // columns per side (plus the centre column)
const D0 = 75; // first lateral spacing (m)
const D_MAX = 30000; // outermost column (m)
const ELEV_Q = 0.25; // int16 unit (m)
const REF_SIGMA_KM = [0, 1, 2.5, 6]; // road reference elevation smoothing levels
const PATH_SIGMA_KM = [0, 0.25, 0.5, 1, 2, 4, 8, 16, 24]; // smoothed centre lines
const PATH_SIGMA_PER_D = 1.6; // lateral line at offset d uses the centre line smoothed by sigma = 0.8 |d|
const EXT_TARGET = [33.6938, 73.0479]; // Zero Point, Islamabad (direction of the road beyond the toll plaza)
const EXT_TURN_KM = 4;
const Z_NEAR = 12, Z_FAR = 11, NEAR_D = 11000; // DEM zoom by |d|
const URL = (z, x, y) => `https://s3.amazonaws.com/elevation-tiles-prod/terrarium/${z}/${x}/${y}.png`;

// lateral columns: spacing D0 * g^k, g solved so the outermost column lands on D_MAX
function lateralOffsets() {
  let lo = 1.0001, hi = 1.3;
  const total = (g) => (D0 * (Math.pow(g, N_SIDE) - 1)) / (g - 1);
  for (let it = 0; it < 60; it++) {
    const m = (lo + hi) / 2;
    if (total(m) > D_MAX) hi = m;
    else lo = m;
  }
  const g = (lo + hi) / 2, side = [];
  let d = 0, sp = D0;
  for (let k = 0; k < N_SIDE; k++) {
    d += sp;
    sp *= g;
    side.push(Math.round(d * 10) / 10);
  }
  return [...side.map((v) => -v).reverse(), 0, ...side];
}

// ---------------------------------------------------------------- Web Mercator helpers (metres at the equator)
const R_E = 6378137;
const toMerc = (lat, lon) => [R_E * (lon * Math.PI) / 180, R_E * Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360))];
const fromMerc = (x, y) => [(Math.atan(Math.sinh(y / R_E)) * 180) / Math.PI, ((x / R_E) * 180) / Math.PI];
// ground metres -> mercator metres at latitude lat
const mercScale = (lat) => 1 / Math.cos((lat * Math.PI) / 180);

// ---------------------------------------------------------------- minimal PNG decoder (8-bit gray/RGB/RGBA/palette)
function decodePNG(buf) {
  const sig = [137, 80, 78, 71, 13, 10, 26, 10];
  for (let i = 0; i < 8; i++) if (buf[i] !== sig[i]) throw new Error('not a PNG');
  let p = 8, w = 0, h = 0, depth = 0, ctype = 0, inter = 0, pal = null;
  const idat = [];
  while (p + 8 <= buf.length) {
    const len = buf.readUInt32BE(p), type = buf.toString('latin1', p + 4, p + 8);
    if (len > 50e6 || p + 12 + len > buf.length) throw new Error('bad chunk');
    const d = buf.subarray(p + 8, p + 8 + len);
    if (type === 'IHDR') {
      w = d.readUInt32BE(0); h = d.readUInt32BE(4); depth = d[8]; ctype = d[9]; inter = d[12];
    } else if (type === 'PLTE') pal = d;
    else if (type === 'IDAT') idat.push(d);
    else if (type === 'IEND') break;
    p += 12 + len;
  }
  if (w !== 256 || h !== 256 || depth !== 8 || inter !== 0) throw new Error(`unsupported PNG ${w}x${h} d${depth} i${inter}`);
  const bpp = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[ctype];
  if (!bpp) throw new Error('colour type ' + ctype);
  const raw = zlib.inflateSync(Buffer.concat(idat), { maxOutputLength: 4e6 });
  const stride = w * bpp, out = new Uint8Array(w * h * bpp);
  for (let y = 0; y < h; y++) {
    const f = raw[y * (stride + 1)], src = y * (stride + 1) + 1, o = y * stride;
    for (let x = 0; x < stride; x++) {
      const a = x >= bpp ? out[o + x - bpp] : 0, b = y ? out[o - stride + x] : 0, c = x >= bpp && y ? out[o - stride + x - bpp] : 0;
      let v = raw[src + x];
      if (f === 1) v += a;
      else if (f === 2) v += b;
      else if (f === 3) v += (a + b) >> 1;
      else if (f === 4) {
        const pp = a + b - c, pa = Math.abs(pp - a), pb = Math.abs(pp - b), pc = Math.abs(pp - c);
        v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      } else if (f !== 0) throw new Error('filter ' + f);
      out[o + x] = v & 255;
    }
  }
  const hgt = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) {
    let r, g, b;
    if (ctype === 3) { const k = out[i] * 3; r = pal[k]; g = pal[k + 1]; b = pal[k + 2]; }
    else if (ctype === 0 || ctype === 4) r = g = b = out[i * bpp];
    else { r = out[i * bpp]; g = out[i * bpp + 1]; b = out[i * bpp + 2]; }
    hgt[i] = r * 256 + g + b / 256 - 32768;
  }
  return hgt;
}

// ---------------------------------------------------------------- tiles
const tiles = new Map(); // 'z/x/y' -> Float32Array | null
async function fetchTile(z, x, y) {
  const file = path.join(TILE_DIR, `${z}_${x}_${y}.png`);
  if (!fs.existsSync(file)) {
    let buf = null;
    for (let a = 0; a < 4 && !buf; a++) {
      try {
        const r = await fetch(URL(z, x, y), { signal: AbortSignal.timeout(30000) });
        if (r.status === 404 || r.status === 403) break;
        if (!r.ok) throw new Error('HTTP ' + r.status);
        const ab = Buffer.from(await r.arrayBuffer());
        if (ab.length > 5e6) throw new Error('tile too large');
        buf = ab;
      } catch (e) {
        if (a === 3) console.warn('tile failed', z, x, y, e.message);
        await new Promise((res) => setTimeout(res, 800 * (a + 1)));
      }
    }
    if (!buf) return null;
    fs.writeFileSync(file, buf);
  }
  return decodePNG(fs.readFileSync(file));
}
async function loadTiles(keys) {
  const list = [...keys].filter((k) => !tiles.has(k));
  let done = 0, i = 0;
  const worker = async () => {
    while (i < list.length) {
      const k = list[i++];
      const [z, x, y] = k.split('/').map(Number);
      try { tiles.set(k, await fetchTile(z, x, y)); } catch (e) { console.warn('bad tile', k, e.message); tiles.set(k, null); }
      if (++done % 50 === 0) console.log(`  tiles ${done}/${list.length}`);
    }
  };
  await Promise.all(Array.from({ length: 8 }, worker));
}
const worldPx = (z) => 256 * Math.pow(2, z);
// mercator metres -> global pixel coords at zoom z (pixel centres at +0.5)
const mToPx = (mx, my, z) => [((mx / R_E + Math.PI) / (2 * Math.PI)) * worldPx(z) - 0.5, ((Math.PI - my / R_E) / (2 * Math.PI)) * worldPx(z) - 0.5];
// every tile a bilinear sample at this point touches (up to 4 near tile edges)
const tilesAt = (mx, my, z) => {
  const [px, py] = mToPx(mx, my, z), x0 = Math.floor(px), y0 = Math.floor(py), out = new Set();
  for (const gx of [x0, x0 + 1]) for (const gy of [y0, y0 + 1]) out.add(`${z}/${gx >> 8}/${gy >> 8}`);
  return out;
};
function pixel(z, gx, gy) {
  const t = tiles.get(`${z}/${gx >> 8}/${gy >> 8}`);
  return t ? t[(gy & 255) * 256 + (gx & 255)] : NaN;
}
function sampleDEM(mx, my, z) {
  const [px, py] = mToPx(mx, my, z);
  const x0 = Math.floor(px), y0 = Math.floor(py), fx = px - x0, fy = py - y0;
  const a = pixel(z, x0, y0), b = pixel(z, x0 + 1, y0), c = pixel(z, x0, y0 + 1), d = pixel(z, x0 + 1, y0 + 1);
  return (a * (1 - fx) + b * fx) * (1 - fy) + (c * (1 - fx) + d * fx) * fy;
}

// ---------------------------------------------------------------- route geometry
function gaussSmooth(arr, sigmaSamples) {
  if (sigmaSamples < 0.5) return Float64Array.from(arr);
  const n = arr.length, r = Math.ceil(sigmaSamples * 3), w = [];
  for (let k = -r; k <= r; k++) w.push(Math.exp(-(k * k) / (2 * sigmaSamples * sigmaSamples)));
  const out = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    let s = 0, ws = 0;
    for (let k = -r; k <= r; k++) {
      const j = i + k;
      // linear extrapolation beyond the ends keeps the smoothed line on the extended straight
      const v = j < 0 ? 2 * arr[0] - arr[Math.min(n - 1, -j)] : j >= n ? 2 * arr[n - 1] - arr[Math.max(0, 2 * (n - 1) - j)] : arr[j];
      s += v * w[k + r];
      ws += w[k + r];
    }
    out[i] = s / ws;
  }
  return out;
}

async function main() {
  fs.mkdirSync(TILE_DIR, { recursive: true });
  const P = JSON.parse(fs.readFileSync(PROFILE, 'utf8'));
  const L = P.lengthKm;
  // path every 0.5 km (+ exact end point) in mercator metres
  const pk = [], px = [], py = [];
  P.path.lat.forEach((lat, i) => {
    const [x, y] = toMerc(lat, P.path.lon[i]);
    pk.push(i * P.path.stepKm); px.push(x); py.push(y);
  });
  if (pk[pk.length - 1] < L - 0.01) {
    const [x, y] = toMerc(P.end.lat, P.end.lon);
    pk.push(L); px.push(x); py.push(y);
  }
  const s0 = -PRE_KM, rows = Math.round((L + POST_KM + PRE_KM) / STEP_KM) + 1;
  const sAt = (i) => s0 + i * STEP_KM;
  // centre line at row resolution, ground-metre consistent: extend straight before/after with the end headings
  const cx = new Float64Array(rows), cy = new Float64Array(rows);
  const interp = (s) => {
    let j = Math.min(pk.length - 2, Math.max(0, Math.floor(s / P.path.stepKm)));
    while (j < pk.length - 2 && pk[j + 1] < s) j++;
    const t = (s - pk[j]) / (pk[j + 1] - pk[j]);
    return [px[j] + (px[j + 1] - px[j]) * t, py[j] + (py[j + 1] - py[j]) * t];
  };
  const dirOver = (a, b) => {
    const [xa, ya] = interp(a), [xb, yb] = interp(b), l = Math.hypot(xb - xa, yb - ya);
    return [(xb - xa) / l, (yb - ya) / l];
  };
  const dStart = dirOver(0, 1.5), dEnd = dirOver(L - 3, L);
  const [ex, ey] = interp(L), [sx, sy] = interp(0);
  // Past the Islamabad Toll Plaza the real road (Srinagar Highway) swings north-east towards Zero Point: follow it
  // (a smooth right turn over EXT_TURN_KM, then straight) so the Margalla Hills sit ahead of the finish as they do.
  const [tx, ty] = toMerc(...EXT_TARGET);
  const hEnd = Math.atan2(dEnd[0], dEnd[1]), hTgt = Math.atan2(tx - ex, ty - ey);
  const dH = ((hTgt - hEnd + 3 * Math.PI) % (2 * Math.PI)) - Math.PI;
  let qx = ex, qy = ey;
  for (let i = 0; i < rows; i++) {
    const s = sAt(i);
    if (s < 0) {
      const m = s * 1000 * mercScale(P.start.lat);
      cx[i] = sx + dStart[0] * m; cy[i] = sy + dStart[1] * m;
    } else if (s > L) {
      const sm = Math.max(0, s - STEP_KM / 2 - L) / EXT_TURN_KM, t = Math.min(1, sm), h = hEnd + dH * t * t * (3 - 2 * t);
      const m = Math.min(STEP_KM, s - L) * 1000 * mercScale(fromMerc(qx, qy)[0]);
      qx += Math.sin(h) * m; qy += Math.cos(h) * m;
      cx[i] = qx; cy[i] = qy;
    } else [cx[i], cy[i]] = interp(s);
  }
  console.log(`end heading ${(((hEnd * 180) / Math.PI + 360) % 360).toFixed(1)}°, extension turns to ${(((hTgt * 180) / Math.PI + 360) % 360).toFixed(1)}°`);
  // smoothed centre lines + unit right-normals
  const lines = PATH_SIGMA_KM.map((sig) => {
    const x = gaussSmooth(cx, sig / STEP_KM), y = gaussSmooth(cy, sig / STEP_KM);
    const nx = new Float64Array(rows), ny = new Float64Array(rows);
    for (let i = 0; i < rows; i++) {
      const a = Math.max(0, i - 1), b = Math.min(rows - 1, i + 1);
      // tangent over a few samples (raw line: ~250 m so single-segment kinks do not flip the normal)
      const k = Math.max(1, Math.round(Math.max(sig, 0.25) / STEP_KM));
      const a2 = Math.max(0, i - k), b2 = Math.min(rows - 1, i + k);
      let tx = x[b2] - x[a2], ty = y[b2] - y[a2];
      if (Math.hypot(tx, ty) < 1e-6) { tx = x[b] - x[a]; ty = y[b] - y[a]; }
      const l = Math.hypot(tx, ty);
      nx[i] = ty / l; ny[i] = -tx / l; // right of the direction of travel (north -> east)
    }
    return { sig, x, y, nx, ny };
  });
  const D = lateralOffsets(), cols = D.length;
  // position of grid node (row i, lateral d metres) in mercator metres + local ground->merc scale
  const node = (i, d) => {
    const sig = Math.min(PATH_SIGMA_KM[PATH_SIGMA_KM.length - 1], (PATH_SIGMA_PER_D * Math.abs(d)) / 1000);
    let k = 0;
    while (k < lines.length - 2 && lines[k + 1].sig < sig) k++;
    const A = lines[k], B = lines[k + 1], t = Math.min(1, Math.max(0, (sig - A.sig) / (B.sig - A.sig)));
    const x = A.x[i] + (B.x[i] - A.x[i]) * t, y = A.y[i] + (B.y[i] - A.y[i]) * t;
    let nx = A.nx[i] + (B.nx[i] - A.nx[i]) * t, ny = A.ny[i] + (B.ny[i] - A.ny[i]) * t;
    const nl = Math.hypot(nx, ny);
    nx /= nl; ny /= nl;
    const lat = fromMerc(x, y)[0], k2 = mercScale(lat);
    return [x + nx * d * k2, y + ny * d * k2, k2, nx, ny];
  };

  // fold check: lateral lines must not cross between neighbouring rows (orientation of every grid cell)
  let folds = 0, foldRows = new Set();
  {
    let prev = D.map((d) => node(0, d));
    for (let i = 1; i < rows; i++) {
      const cur = D.map((d) => node(i, d));
      for (let j = 0; j < cols - 1; j++) {
        if (Math.abs(D[j]) < 400 && Math.abs(D[j + 1]) < 400) continue; // inside the flattened corridor
        const [ax, ay] = prev[j], [bx, by] = prev[j + 1], [cx2, cy2] = cur[j];
        // cross product of (along-row, along-column) must keep the sign of the road's own cell (negative: right-handed)
        const cr = (bx - ax) * (cy2 - ay) - (by - ay) * (cx2 - ax);
        if (cr <= 0) { folds++; foldRows.add(Math.round(sAt(i))); }
      }
      prev = cur;
    }
  }
  console.log(`grid ${rows} rows x ${cols} cols, s ${s0}..${sAt(rows - 1).toFixed(2)} km, |d| <= ${D[cols - 1]} m; folded cells: ${folds}` + (folds ? ` near km ${[...foldRows].slice(0, 20).join(',')}` : ''));

  // which tiles: every stencil point of every cell
  const stencil = (i, j) => {
    const d = D[j];
    const dd = j === 0 || j === cols - 1 ? Math.abs(D[1] - D[0]) : Math.abs(D[j + 1] - D[j - 1]) / 2; // lateral footprint
    const z = Math.abs(d) <= NEAR_D ? Z_NEAR : Z_FAR;
    const pxM = (40075016 * Math.cos(32.5 * Math.PI / 180)) / worldPx(z); // ground metres per DEM pixel
    const nA = Math.max(2, Math.min(4, Math.round((STEP_KM * 1000) / pxM))), nL = Math.max(2, Math.min(24, Math.round(dd / pxM)));
    return { z, nA, nL, dd };
  };
  const need = new Set();
  for (let i = 0; i < rows; i += 2) {
    for (let j = 0; j < cols; j++) {
      const { z, dd } = stencil(i, j);
      for (const fa of [-0.5, 0.5]) for (const fl of [-0.5, 0, 0.5]) {
        const ii = Math.min(rows - 1, Math.max(0, i + fa * 2));
        const [x, y] = node(ii, D[j] + fl * dd);
        for (const k of tilesAt(x, y, z)) need.add(k);
      }
    }
  }
  console.log(`need ${need.size} tiles (z${Z_NEAR} within ${NEAR_D / 1000} km, z${Z_FAR} beyond)`);
  if (process.argv.includes('--dry')) return;
  await loadTiles(need);
  const missing = [...need].filter((k) => !tiles.get(k));
  if (missing.length) console.warn('missing tiles:', missing.length, missing.slice(0, 10));

  // ---- sample: average of an nA x nL stencil over each cell's footprint (row spacing x local column spacing)
  const elev = new Float32Array(rows * cols);
  let nan = 0;
  for (let i = 0; i < rows; i++) {
    for (let j = 0; j < cols; j++) {
      const { z, nA, nL, dd } = stencil(i, j);
      let sum = 0, n = 0;
      for (let a = 0; a < nA; a++) {
        const fi = i + ((a + 0.5) / nA - 0.5); // fractional row
        const i0 = Math.max(0, Math.min(rows - 2, Math.floor(fi))), ti = Math.min(1, Math.max(0, fi - i0));
        for (let l = 0; l < nL; l++) {
          const d = D[j] + ((l + 0.5) / nL - 0.5) * dd;
          const [x0, y0] = node(i0, d), [x1, y1] = node(i0 + 1, d);
          let h = sampleDEM(x0 + (x1 - x0) * ti, y0 + (y1 - y0) * ti, z);
          if (!Number.isFinite(h)) h = sampleDEM(x0 + (x1 - x0) * ti, y0 + (y1 - y0) * ti, z === Z_NEAR ? Z_FAR : Z_NEAR);
          if (Number.isFinite(h)) { sum += h; n++; }
        }
      }
      if (!n) nan++;
      elev[i * cols + j] = n ? sum / n : NaN;
    }
    if (i % 500 === 0) console.log(`  row ${i}/${rows}`);
  }
  // fill any hole from the nearest valid neighbour in the row
  if (nan) {
    console.warn('cells without data:', nan);
    for (let i = 0; i < rows; i++) for (let j = 0; j < cols; j++) {
      if (Number.isFinite(elev[i * cols + j])) continue;
      for (let k = 1; k < cols; k++) {
        const a = elev[i * cols + Math.max(0, j - k)], b = elev[i * cols + Math.min(cols - 1, j + k)];
        if (Number.isFinite(a) || Number.isFinite(b)) { elev[i * cols + j] = Number.isFinite(a) ? a : b; break; }
      }
    }
  }

  // ---- road reference elevation (profile, extended flat past both ends), smoothed per level
  const rStep = P.stepM / 1000;
  const roadElev = (s) => {
    const f = Math.min(Math.max(s / rStep, 0), P.elev.length - 1), k = Math.min(Math.floor(f), P.elev.length - 2), t = f - k;
    return P.elev[k] + (P.elev[k + 1] - P.elev[k]) * t;
  };
  const ref0 = Float64Array.from({ length: rows }, (_, i) => roadElev(sAt(i)));
  const refs = REF_SIGMA_KM.map((sig) => {
    // plain clamp at the ends (gaussSmooth extrapolates linearly, which would tilt a flat extension)
    const r = Math.ceil((sig / STEP_KM) * 3), sg = sig / STEP_KM, out = new Float64Array(rows);
    if (sig === 0) return ref0;
    for (let i = 0; i < rows; i++) {
      let s = 0, ws = 0;
      for (let k = -r; k <= r; k++) {
        const w = Math.exp(-(k * k) / (2 * sg * sg));
        s += ref0[Math.min(rows - 1, Math.max(0, i + k))] * w;
        ws += w;
      }
      out[i] = s / ws;
    }
    return out;
  });

  // ---- stats per region
  const relAt = (i, j) => elev[i * cols + j] - ref0[i];
  const stat = (a, b) => {
    let mn = 1e9, mx = -1e9;
    for (let i = 0; i < rows; i++) {
      const s = sAt(i);
      if (s < a || s >= b) continue;
      for (let j = 0; j < cols; j++) { const v = relAt(i, j); mn = Math.min(mn, v); mx = Math.max(mx, v); }
    }
    return `${a}-${b} km: rel ${mn.toFixed(0)}..${mx.toFixed(0)} m`;
  };
  for (const [a, b] of [[-5, 100], [100, 195], [195, 210], [210, 225], [225, 260], [260, 300], [300, 337], [337, 380]]) console.log('  ' + stat(a, b));

  // ---- write
  const header = {
    format: 'M2TR', version: 1,
    note: 'Real terrain along the M-2 in road-relative coordinates. elev = absolute DEM elevation (m) averaged over each cell; ref = road elevation (m) smoothed by refSigmaKm. Row i is real road km s0Km + i*stepKm (from the Ravi Toll Plaza booths, northbound; rows before 0 / after lengthKm extend the route straight on). Column j is real lateral metres dM[j] (negative = left of the northbound driver) measured along the route normal; for |d| the normals come from the route smoothed by sigma = sigmaPerD*|d| so lines never cross.',
    attribution: 'Elevation: Terrain Tiles (Mapzen / Linux Foundation, AWS Open Data); underlying sources incl. NASA SRTM (public domain) and others, see https://github.com/tilezen/joerd/blob/master/docs/attribution.md',
    source: 'https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png (Terrarium), zoom ' + Z_NEAR + ' within ' + NEAR_D / 1000 + ' km of the road, ' + Z_FAR + ' beyond',
    built: new Date().toISOString().slice(0, 10),
    lengthKm: L, s0Km: s0, stepKm: STEP_KM, rows, cols, dM: D, elevQ: ELEV_Q,
    refSigmaKm: REF_SIGMA_KM, refSigmaPerD: 0.25, pathSigmaPerD: PATH_SIGMA_PER_D,
    places: P.places.filter((p) => ['ic', 'toll', 'river', 'services'].includes(p.type)).map((p) => ({ km: p.km, name: p.name, type: p.type })),
    saltRange: P.saltRange,
  };
  let hj = Buffer.from(JSON.stringify(header), 'utf8');
  const pad = (4 - (hj.length % 4)) % 4;
  hj = Buffer.concat([hj, Buffer.alloc(pad, 0x20)]);
  const grid = new Int16Array(rows * cols);
  for (let k = 0; k < grid.length; k++) grid[k] = Math.max(-32768, Math.min(32767, Math.round(elev[k] / ELEV_Q)));
  const refQ = new Int16Array(rows * REF_SIGMA_KM.length);
  for (let i = 0; i < rows; i++) for (let l = 0; l < REF_SIGMA_KM.length; l++) refQ[i * REF_SIGMA_KM.length + l] = Math.round(refs[l][i] / ELEV_Q);
  const head = Buffer.alloc(8);
  head.write('M2TR', 0, 'latin1');
  head.writeUInt32LE(hj.length, 4);
  const out = Buffer.concat([head, hj, Buffer.from(grid.buffer), Buffer.from(refQ.buffer)]);
  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  fs.writeFileSync(OUT, out);
  console.log(`wrote ${OUT} (${(out.length / 1024).toFixed(0)} KB)`);

  if (PLOT) {
    fs.mkdirSync(PLOT, { recursive: true });
    // cross-sections + a downsampled relative-height map for the sanity plot page
    const xs = {};
    for (const km of [190, 205, 212, 214, 216, 218, 220, 222, 235, 250, 265, 283, 300, 320, 330, 336.8, 345, 355]) {
      const i = Math.round((km - s0) / STEP_KM);
      xs[km] = { d: D, elev: Array.from({ length: cols }, (_, j) => +elev[i * cols + j].toFixed(1)), road: +ref0[i].toFixed(1) };
    }
    const mapStep = 8, map = [];
    for (let i = 0; i < rows; i += mapStep) map.push(Array.from({ length: cols }, (_, j) => Math.round(relAt(i, j))));
    // node positions for a plan-view check (every 4 km, every 8th column)
    const plan = [];
    for (let i = 0; i < rows; i += 32) plan.push(D.filter((_, j) => j % 8 === 0).map((d) => fromMerc(...node(i, d).slice(0, 2)).map((v) => +v.toFixed(4))));
    fs.writeFileSync(path.join(PLOT, 'terrain-debug.json'), JSON.stringify({ s0, step: STEP_KM, mapStep, cols, D, xs, map, plan }));
    console.log('debug data ->', path.join(PLOT, 'terrain-debug.json'));
  }
}
main().catch((e) => {
  console.error(e);
  process.exit(1);
});
