// Procedural car bodies shaped after the real cars on Pakistani roads.
// Each car = a lofted lower body (bumpers, hood, fenders, trunk) + a lofted greenhouse
// (windscreen, pillars, roof, side windows, rear glass), proper wheels in dark wheel wells,
// lamps shaped per model, grilles, plates, mirrors, door shut-lines and trim.
// Forward is -Z, origin at ground centre. b = body (paint colour), d = details (vertex colours + PBR), L = lamps (unlit).

export const GLASS = 0x3e464d, BLACK = 0x111111, TRIM = 0x1d1e20, CHROME = 0xdfe3e8, PLATE = 0xf5f5f0, PLATE_TXT = 0x1c2b1c;
export const TYRE = 0x151515, RIM = 0xbfc3c9, STEEL = 0x34373b, WELL = 0x070707, GRILLE = 0x0f1011;
export const HEAD = 0xf4f8ff, TAIL = 0xc8101a, AMBER = 0xff9418, REV = 0xf2f2f2, HOUSING = 0x2a2d31;
const W = 0xffffff;

// PBR (roughness, metalness) picked automatically from the colour constant
export const AUTO_PBR = new Map([
  [GLASS, [0.04, 0.88]], [HOUSING, [0.3, 0.6]], [CHROME, [0.1, 1]], [TYRE, [0.95, 0]], [RIM, [0.25, 0.9]], [STEEL, [0.5, 0.6]],
  [WELL, [1, 0]], [TRIM, [0.55, 0]], [BLACK, [0.5, 0]], [GRILLE, [0.4, 0.2]], [PLATE, [0.4, 0]],
]);

const lerp = (a, b, t) => a + (b - a) * t;

function sampler(st) {
  return (z) => {
    if (z <= st[0].z) return st[0];
    for (let i = 0; i < st.length - 1; i++) {
      const a = st[i], b = st[i + 1];
      if (z <= b.z) {
        const t = (z - a.z) / (b.z - a.z || 1);
        return { z, yb: lerp(a.yb, b.yb, t), yt: lerp(a.yt, b.yt, t), hw: lerp(a.hw, b.hw, t), crown: lerp(a.crown, b.crown, t) };
      }
    }
    return st[st.length - 1];
  };
}

// Emit a triangle oriented away from the reference point c
function otri(B, color, a, b, c, ref) {
  const e1x = b[0] - a[0], e1y = b[1] - a[1], e1z = b[2] - a[2];
  const e2x = c[0] - a[0], e2y = c[1] - a[1], e2z = c[2] - a[2];
  const nx = e1y * e2z - e1z * e2y, ny = e1z * e2x - e1x * e2z, nz = e1x * e2y - e1y * e2x;
  const area = Math.hypot(nx, ny, nz);
  if (area < 1e-7) return;
  const gx = (a[0] + b[0] + c[0]) / 3 - ref[0], gy = (a[1] + b[1] + c[1]) / 3 - ref[1], gz = (a[2] + b[2] + c[2]) / 3 - ref[2];
  if (nx * gx + ny * gy + nz * gz < 0) B.tri(a, c, b, color);
  else B.tri(a, b, c, color);
}
function oquad(B, color, p00, p01, p11, p10, ref) {
  otri(B, color, p00, p01, p11, ref);
  otri(B, color, p00, p11, p10, ref);
}

// rings: [{ z, pts: [[x, y], ...] }]; pick(i, k) → [builder, colour] for the face between ring i and i+1 on edge k
function loft(rings, closed, pick, ref, caps) {
  const n = rings[0].pts.length;
  const P = (r, k) => [r.pts[k][0], r.pts[k][1], r.z];
  for (let i = 0; i < rings.length - 1; i++) {
    const A = rings[i], Bn = rings[i + 1];
    for (let k = 0; k < (closed ? n : n - 1); k++) {
      const k1 = (k + 1) % n;
      const sel = pick(i, k);
      if (sel) oquad(sel[0], sel[1], P(A, k), P(A, k1), P(Bn, k1), P(Bn, k), ref);
    }
  }
  if (caps) {
    for (const [ri, sel] of caps) {
      const r = rings[ri];
      let cx = 0, cy = 0;
      for (const p of r.pts) {
        cx += p[0];
        cy += p[1];
      }
      const c = [cx / n, cy / n, r.z];
      for (let k = 0; k < n; k++) otri(sel[0], sel[1], c, P(r, k), P(r, (k + 1) % n), ref);
    }
  }
}

function lowRing(s) {
  const { hw, yb, yt, crown } = s;
  const c = Math.min(0.09, (yt - yb) * 0.2);
  const ys = yb + (yt - yb) * 0.62; // shoulder / character line
  return [
    [-hw * 0.92, yb], [-hw * 0.965, yb + c], [-hw, ys], [-hw * 0.985, yt - c * 1.2], [-hw * 0.955, yt - c * 0.35], [-hw * 0.86, yt + crown * 0.55], [0, yt + crown],
    [hw * 0.86, yt + crown * 0.55], [hw * 0.955, yt - c * 0.35], [hw * 0.985, yt - c * 1.2], [hw, ys], [hw * 0.965, yb + c], [hw * 0.92, yb],
  ];
}

// o: model description (see MODELS in vehicles.js for examples)
export function buildCar(o, b, d, L) {
  const { l, w, r } = o;
  const tw = o.tw || r * 0.62;
  const hw0 = w / 2;
  const Z = (f) => -l / 2 + f * l;
  const low = o.low.map(([f, yb, yt, hw, crown = 0]) => ({ z: Z(f), yb, yt, hw: hw * hw0, crown }));
  const at = sampler(low);
  const zMid = (low[0].z + low[low.length - 1].z) / 2;
  const paint = o.paintPillars ? null : null;

  // ---- lower body
  const rings = low.map((s) => ({ z: s.z, pts: lowRing(s) }));
  const refLow = [0, 0.55 * (o.h || 1.4) * 0.6, zMid];
  loft(rings, true, (i, k) => (k === 12 ? [d, BLACK] : [b, W]), refLow, [[0, [b, W]], [rings.length - 1, [b, W]]]);

  // ---- greenhouse
  const g = o.gh;
  const ghPts = g.pts.map(([f, y, hwT]) => ({ f, y, hwT }));
  const stations = [];
  const pillarSpans = (g.pillars || []).map(([f, wm]) => [f - wm / l / 2, f + wm / l / 2]);
  const ghAt = (f) => {
    for (let i = 0; i < ghPts.length - 1; i++) {
      const a = ghPts[i], c = ghPts[i + 1];
      if (f <= c.f) {
        const t = (f - a.f) / (c.f - a.f);
        return { y: lerp(a.y, c.y, t), hwT: lerp(a.hwT, c.hwT, t), seg: i };
      }
    }
    const e = ghPts[ghPts.length - 1];
    return { y: e.y, hwT: e.hwT, seg: ghPts.length - 2 };
  };
  const fs = new Set(ghPts.map((p) => p.f));
  for (const [a, c] of pillarSpans) {
    fs.add(a);
    fs.add(c);
  }
  const list = [...fs].sort((x, y) => x - y);
  const nSeg = ghPts.length - 1;
  for (const f of list) {
    const z = Z(f);
    const base = at(z);
    const q = ghAt(f);
    const yb = base.yt + base.crown * 0.3 - 0.004;
    const yTop = q.y > 0 ? q.y : yb;
    const hwB = base.hw * (g.hwB || 0.9);
    const hwT = Math.min(hwB, q.hwT * hw0);
    const pw = Math.min(0.1, hwT * 0.12);
    const crown = q.y > 0 ? (g.crown ?? 0.025) : 0;
    stations.push({
      f, z,
      pts: [[-hwB, yb], [-hwT, yTop], [-(hwT - pw), yTop + crown * 0.7], [hwT - pw, yTop + crown * 0.7], [hwT, yTop], [hwB, yb]],
    });
  }
  const pillarCol = g.bpillar === 'black' ? [d, BLACK] : [b, W];
  const rearSide = g.rear === 'hatch' ? [d, GLASS] : [b, W];
  const refGh = [0, (low[0].yt + (o.h || 1.4)) / 2 - 0.25, (Z(ghPts[0].f) + Z(ghPts[nSeg].f)) / 2];
  loft(stations, false, (i, k) => {
    const fm = (stations[i].f + stations[i + 1].f) / 2;
    const seg = ghAt(fm).seg;
    const inPillar = pillarSpans.some(([a, c]) => fm > a && fm < c);
    const side = k === 0 || k === 4;
    const strip = k === 1 || k === 3;
    if (seg === 0) return side ? [d, GLASS] : strip ? [b, W] : [d, GLASS]; // windscreen + A-pillars
    if (seg === nSeg - 1 && g.rear !== 'cab') {
      if (k === 2) return [d, GLASS];
      if (strip) return [b, W];
      return inPillar ? pillarCol : rearSide;
    }
    if (side) return inPillar ? pillarCol : seg === nSeg - 1 ? [b, W] : [d, GLASS];
    return [b, W];
  }, refGh, null);
  // window rubber / belt trim
  const zA = Z(ghPts[0].f), zD = Z(ghPts[nSeg].f);
  for (const s of [-1, 1]) {
    const s0 = at(zA + 0.25), s1 = at(zD - 0.15);
    const yb = (s0.yt + s1.yt) / 2;
    d.add('box', s * (at((zA + zD) / 2).hw * (g.hwB || 0.9) + 0.004), yb + 0.012, (zA + zD) / 2, 0.012, 0.025, zD - zA - 0.35, o.chromeBelt ? CHROME : TRIM);
  }

  // ---- helpers to stick parts on the surface
  const front = (y) => {
    for (let i = 0; i < low.length - 1; i++) {
      const a = low[i], c = low[i + 1];
      if (y <= a.yt) return { z: a.z, tilt: 0 };
      if (y <= c.yt) {
        const t = (y - a.yt) / (c.yt - a.yt);
        return { z: lerp(a.z, c.z, t), tilt: Math.atan2(c.z - a.z, c.yt - a.yt) };
      }
    }
    return { z: low[0].z, tilt: 0 };
  };
  const rear = (y) => {
    for (let i = low.length - 1; i > 0; i--) {
      const a = low[i], c = low[i - 1];
      if (y <= a.yt) return { z: a.z, tilt: 0 };
      if (y <= c.yt) {
        const t = (y - a.yt) / (c.yt - a.yt);
        return { z: lerp(a.z, c.z, t), tilt: Math.atan2(a.z - c.z, c.yt - a.yt) };
      }
    }
    return { z: low[low.length - 1].z, tilt: 0 };
  };
  // panel on the front/back face: centre x, y, width, height, colour, builder, protrusion
  const onFront = (B, x, y, wd, ht, col, out = 0.012, dep = 0.03) => {
    const f = front(y);
    const s = at(f.z + 0.05);
    const xx = Math.min(Math.abs(x), s.hw - wd / 2 - 0.01) * Math.sign(x || 1);
    B.add('box', xx, y, f.z - out + dep / 2, wd, ht, dep, col, 0, f.tilt);
    return f;
  };
  const onRear = (B, x, y, wd, ht, col, out = 0.012, dep = 0.03) => {
    const f = rear(y);
    const s = at(f.z - 0.05);
    const xx = Math.min(Math.abs(x), s.hw - wd / 2 - 0.01) * Math.sign(x || 1);
    B.add('box', xx, y, f.z + out - dep / 2, wd, ht, dep, col, 0, -f.tilt);
    return f;
  };
  // panel on the side surface at z
  const onSide = (B, s, z, y, len, ht, col, out = 0.006) => {
    const q = at(z);
    B.add('box', s * (q.hw + out), y, z, 0.012, ht, len, col);
  };

  // ---- wheels in dark wheel wells
  for (const az of o.axle) {
    const q = at(az);
    for (const s of [-1, 1]) {
      const xs = q.hw + 0.004;
      if (o.clad) d.add('arch', s * (xs + 0.012), r, az, 0.02, r * 2.55, r * 2.55, BLACK);
      d.add('arch', s * (xs + 0.014), r, az, 0.016, r * 2.28, r * 2.28, WELL);
      const xt = q.hw - tw / 2 + 0.018;
      d.add('cyl16', s * xt, r, az, r * 2, tw, r * 2, TYRE, 0, 0, Math.PI / 2);
      const xr = s * (xt + tw / 2 + 0.004);
      if (o.wheel === 'steel') {
        d.add('cyl16', xr, r, az, r * 1.28, 0.012, r * 1.28, STEEL, 0, 0, Math.PI / 2);
        d.add('cyl16', xr + s * 0.008, r, az, r * 0.62, 0.012, r * 0.62, CHROME, 0, 0, Math.PI / 2);
      } else {
        d.add('cyl16', xr, r, az, r * 1.36, 0.012, r * 1.36, RIM, 0, 0, Math.PI / 2);
        const n = o.spokes || 5;
        for (let k = 0; k < n; k++) {
          const a = (k / n) * Math.PI * 2 + 0.3;
          d.add('box', xr + s * 0.007, r + Math.sin(a) * r * 0.42, az + Math.cos(a) * r * 0.42, 0.01, r * 0.2, r * 0.34, GRILLE, 0, -a);
        }
        d.add('cyl16', xr + s * 0.009, r, az, r * 0.26, 0.012, r * 0.26, CHROME, 0, 0, Math.PI / 2);
      }
    }
  }

  // ---- bumpers, lamps, grille, plates
  const yb0 = low[0].yb, ybN = low[low.length - 1].yb;
  onFront(d, 0, yb0 + 0.05, w * 0.82, 0.1, o.chromeBumper ? CHROME : TRIM, 0.006);
  onRear(d, 0, ybN + 0.05, w * 0.82, 0.1, o.chromeBumper ? CHROME : TRIM, 0.006);
  const H = o.head;
  for (const s of [-1, 1]) {
    const x = s * H.xo * hw0;
    onFront(d, x, H.y, H.wd + 0.045, H.h + 0.045, o.headBezel ? CHROME : HOUSING, 0.006);
    const f = onFront(L, x, H.y, H.wd, H.h, HEAD, 0.012);
    onFront(d, x - s * H.wd * 0.22, H.y, H.wd * 0.3, H.h * 0.55, CHROME, 0.016, 0.01);
    if (H.wrap) {
      const q = at(f.z + 0.12);
      L.add('box', s * (q.hw - 0.04), H.y, f.z + 0.1, 0.06, H.h * 0.8, 0.2, HEAD, s * 0.55);
    }
    onFront(L, s * (H.xo * hw0 + H.wd / 2 + 0.03), H.y - H.h * 0.15, 0.05, H.h * 0.55, AMBER, 0.01);
    if (H.fog) onFront(L, s * hw0 * 0.72, yb0 + 0.17, 0.1, 0.06, HEAD, 0.01);
    const T = o.tail;
    const tx = s * T.xo * hw0;
    onRear(d, tx, T.y, T.wd + 0.04, T.h + 0.04, HOUSING, 0.006);
    const tf = onRear(L, tx, T.y, T.wd, T.h, TAIL, 0.012);
    onRear(L, tx - s * T.wd * 0.28, T.y - T.h * 0.18, T.wd * 0.3, T.h * 0.28, REV, 0.014);
    if (T.wrap) {
      const q = at(tf.z - 0.12);
      L.add('box', s * (q.hw - 0.03), T.y, tf.z - 0.09, 0.05, T.h * 0.85, 0.16, TAIL, -s * 0.5);
    }
    // mirrors
    const zm = zA + (o.mirrorZ ?? 0.32);
    const qm = at(zm);
    b.add('box', s * (qm.hw + 0.1), qm.yt + 0.1, zm, 0.12, 0.1, 0.07, W, s * 0.15);
    d.add('box', s * (qm.hw + 0.04), qm.yt + 0.06, zm, 0.08, 0.04, 0.05, TRIM);
    // door shut lines and handles
    for (const zf of o.doors || []) onSide(d, s, Z(zf), (at(Z(zf)).yb + at(Z(zf)).yt) / 2 + 0.03, 0.012, at(Z(zf)).yt - at(Z(zf)).yb - 0.14, BLACK, 0.003);
    for (const zf of o.handles || []) onSide(d, s, Z(zf), at(Z(zf)).yt - 0.12, 0.14, 0.035, o.chromeHandles ? CHROME : W === 0 ? TRIM : TRIM, 0.008);
    if (o.skirt) onSide(d, s, (o.axle[0] + o.axle[1]) / 2, at(0).yb + 0.06, o.axle[1] - o.axle[0] - r * 2.4, 0.1, BLACK, 0.01);
  }
  const G = o.grille;
  if (G) {
    onFront(d, 0, G.y, G.wd, G.h, G.col || GRILLE, 0.008);
    if (G.bars) for (let k = 0; k < G.bars; k++) onFront(d, 0, G.y - G.h / 2 + (G.h * (k + 0.5)) / G.bars, G.wd * 0.96, Math.min(0.025, G.h / G.bars / 2.5), CHROME, 0.012, 0.02);
    if (G.bar) onFront(d, 0, G.bar.y, G.bar.wd, G.bar.h, CHROME, 0.012);
  }
  if (o.intake) onFront(d, 0, o.intake.y, o.intake.wd, o.intake.h, GRILLE, 0.008);
  const fpY = o.plateF ?? yb0 + 0.2;
  onFront(d, 0, fpY, 0.52, 0.13, PLATE, 0.014, 0.012);
  onFront(d, 0, fpY, 0.36, 0.05, PLATE_TXT, 0.02, 0.012);
  const rpY = o.plateR ?? (ybN + low[low.length - 1].yt) / 2 + 0.02;
  onRear(d, 0, rpY, 0.52, 0.13, PLATE, 0.014, 0.012);
  onRear(d, 0, rpY, 0.36, 0.05, PLATE_TXT, 0.02, 0.012);
  // exhaust
  d.add('cyl16', -hw0 * 0.55, ybN + 0.04, low[low.length - 1].z + 0.02, 0.07, 0.1, 0.07, CHROME, 0, Math.PI / 2);

  const roofY = Math.max(...ghPts.map((p) => p.y));
  const zr0 = Z(ghPts[1].f), zr1 = Z(ghPts[nSeg - 1].f);
  if (o.rails) for (const s of [-1, 1]) {
    const x = s * ghAt((ghPts[1].f + ghPts[nSeg - 1].f) / 2).hwT * hw0 * 0.86;
    d.add('box', x, roofY + 0.06, (zr0 + zr1) / 2, 0.05, 0.04, zr1 - zr0 - 0.1, o.railCol || BLACK);
    for (const zz of [zr0 + 0.08, zr1 - 0.08]) d.add('box', x, roofY + 0.03, zz, 0.06, 0.06, 0.08, BLACK);
  }
  if (o.spoiler) {
    const q = at(low[low.length - 2].z);
    b.add('box', 0, q.yt + 0.035, low[low.length - 2].z - 0.02, q.hw * 1.6, 0.03, 0.12, W, 0, -0.15);
  }
  const out = { w, l, h: o.h || roofY + 0.05, roofY, roofZ: (zr0 + zr1) / 2, zr0, zr1, at, Z, onSide, onRear, onFront };
  if (o.extra) o.extra(b, d, L, out);
  return out;
}

// Sedan / hatchback / SUV / van definitions. Numbers are metres; f = fraction of length from the front bumper.
export const CAR_DEFS = {
  // Suzuki Mehran — tiny 1980s three-box sedan, flat hood, upright glass, steel wheels with small caps
  mehran: {
    l: 3.3, w: 1.4, h: 1.41, r: 0.265, tw: 0.15, axle: [-1.1, 1.07], wheel: 'steel', chromeBumper: false, headBezel: true,
    low: [[0, 0.26, 0.7, 0.93], [0.012, 0.21, 0.76, 0.985], [0.04, 0.19, 0.79, 1], [0.27, 0.19, 0.84, 1, 0.015], [0.8, 0.19, 0.86, 1, 0.01], [0.975, 0.21, 0.86, 0.99], [1, 0.27, 0.8, 0.94]],
    gh: { pts: [[0.27, 0, 0.92], [0.42, 1.39, 0.8], [0.7, 1.4, 0.8], [0.8, 0, 0.9]], pillars: [[0.565, 0.07]], rear: 'sedan', crown: 0.015 },
    head: { y: 0.63, h: 0.15, wd: 0.28, xo: 0.64 }, tail: { y: 0.67, h: 0.16, wd: 0.26, xo: 0.68 },
    grille: { y: 0.63, h: 0.13, wd: 0.4, bars: 3 }, doors: [0.3, 0.6], handles: [0.53], mirrorZ: 0.25,
  },
  // Suzuki Alto (new) — tall city hatchback
  alto: {
    l: 3.4, w: 1.48, h: 1.5, r: 0.27, tw: 0.16, axle: [-1.08, 1.12], wheel: 'steel',
    low: [[0, 0.27, 0.58, 0.88], [0.015, 0.22, 0.68, 0.97], [0.05, 0.2, 0.75, 1], [0.2, 0.2, 0.82, 1, 0.02], [0.3, 0.2, 0.88, 1], [0.93, 0.21, 0.92, 1], [0.985, 0.23, 0.92, 0.98], [1, 0.3, 0.86, 0.92]],
    gh: { pts: [[0.3, 0, 0.92], [0.47, 1.49, 0.82], [0.92, 1.47, 0.8], [0.985, 0, 0.9]], pillars: [[0.63, 0.07], [0.86, 0.12]], rear: 'hatch' },
    head: { y: 0.7, h: 0.14, wd: 0.32, xo: 0.62, wrap: true }, tail: { y: 0.86, h: 0.22, wd: 0.15, xo: 0.82, wrap: true },
    grille: { y: 0.66, h: 0.07, wd: 0.42 }, intake: { y: 0.4, wd: 0.6, h: 0.1 }, doors: [0.33, 0.63], handles: [0.56, 0.84], mirrorZ: 0.3,
  },
  // Suzuki Cultus — rounded family hatchback
  cultus: {
    l: 3.7, w: 1.6, h: 1.5, r: 0.29, tw: 0.17, axle: [-1.13, 1.27],
    low: [[0, 0.28, 0.6, 0.86], [0.02, 0.22, 0.72, 0.96], [0.06, 0.2, 0.79, 1], [0.3, 0.2, 0.9, 1, 0.03], [0.92, 0.22, 0.96, 1], [0.98, 0.25, 0.95, 0.97], [1, 0.32, 0.88, 0.9]],
    gh: { pts: [[0.3, 0, 0.92], [0.48, 1.48, 0.8], [0.86, 1.45, 0.78], [0.975, 0, 0.88]], pillars: [[0.645, 0.07]], rear: 'hatch' },
    head: { y: 0.74, h: 0.13, wd: 0.34, xo: 0.62, wrap: true }, tail: { y: 0.98, h: 0.18, wd: 0.2, xo: 0.78, wrap: true },
    grille: { y: 0.7, h: 0.08, wd: 0.46, bar: { y: 0.76, wd: 0.5, h: 0.03 } }, intake: { y: 0.42, wd: 0.7, h: 0.12 }, doors: [0.33, 0.64], handles: [0.56, 0.84],
  },
  // Toyota Corolla — the classic Pakistani family sedan
  corolla: {
    l: 4.6, w: 1.78, h: 1.47, r: 0.31, tw: 0.2, axle: [-1.37, 1.33], spokes: 5, chromeBelt: true, chromeHandles: true,
    low: [[0, 0.3, 0.6, 0.84], [0.015, 0.23, 0.72, 0.95], [0.05, 0.21, 0.8, 0.99], [0.16, 0.2, 0.86, 1, 0.02], [0.335, 0.2, 0.95, 1, 0.02], [0.8, 0.21, 1, 1], [0.95, 0.22, 1, 0.99], [0.985, 0.25, 0.97, 0.96], [1, 0.32, 0.78, 0.88]],
    gh: { pts: [[0.335, 0, 0.93], [0.5, 1.46, 0.78], [0.68, 1.46, 0.78], [0.805, 0, 0.9]], pillars: [[0.585, 0.08]], bpillar: 'black', rear: 'sedan' },
    head: { y: 0.76, h: 0.12, wd: 0.38, xo: 0.62, wrap: true, fog: true }, tail: { y: 0.88, h: 0.15, wd: 0.36, xo: 0.7, wrap: true },
    grille: { y: 0.76, h: 0.08, wd: 0.5, bar: { y: 0.77, wd: 0.55, h: 0.035 } }, intake: { y: 0.42, wd: 0.85, h: 0.17 }, doors: [0.355, 0.59, 0.78], handles: [0.52, 0.74],
  },
  // Honda Civic (10th gen) — low, sporty, long fastback roofline
  civic: {
    l: 4.65, w: 1.8, h: 1.42, r: 0.33, tw: 0.215, axle: [-1.42, 1.28], spokes: 10, spoiler: true,
    low: [[0, 0.3, 0.56, 0.84], [0.015, 0.22, 0.68, 0.95], [0.06, 0.2, 0.77, 0.99], [0.2, 0.2, 0.85, 1, 0.025], [0.345, 0.2, 0.92, 1, 0.02], [0.86, 0.22, 1, 1], [0.965, 0.24, 1, 0.98], [1, 0.33, 0.8, 0.88]],
    gh: { pts: [[0.345, 0, 0.93], [0.53, 1.41, 0.76], [0.63, 1.42, 0.76], [0.87, 0, 0.9]], pillars: [[0.6, 0.08]], bpillar: 'black', rear: 'sedan' },
    head: { y: 0.73, h: 0.09, wd: 0.42, xo: 0.6, wrap: true, fog: true }, tail: { y: 0.92, h: 0.1, wd: 0.42, xo: 0.66, wrap: true },
    grille: { y: 0.68, h: 0.1, wd: 0.56, bar: { y: 0.79, wd: 0.78, h: 0.04 } }, intake: { y: 0.4, wd: 0.95, h: 0.16 }, doors: [0.365, 0.6, 0.79], handles: [0.53, 0.75],
  },
  // Honda City — compact sedan
  city: {
    l: 4.45, w: 1.7, h: 1.48, r: 0.3, tw: 0.19, axle: [-1.27, 1.28], chromeHandles: true,
    low: [[0, 0.3, 0.62, 0.85], [0.015, 0.23, 0.73, 0.95], [0.05, 0.21, 0.8, 0.99], [0.32, 0.2, 0.94, 1, 0.02], [0.81, 0.21, 0.99, 1], [0.96, 0.22, 0.99, 0.99], [1, 0.32, 0.8, 0.9]],
    gh: { pts: [[0.32, 0, 0.93], [0.49, 1.47, 0.79], [0.67, 1.47, 0.79], [0.81, 0, 0.9]], pillars: [[0.575, 0.08]], bpillar: 'black', rear: 'sedan' },
    head: { y: 0.77, h: 0.12, wd: 0.36, xo: 0.62, wrap: true }, tail: { y: 0.88, h: 0.14, wd: 0.32, xo: 0.7, wrap: true },
    grille: { y: 0.76, h: 0.09, wd: 0.5, bar: { y: 0.8, wd: 0.6, h: 0.04 } }, intake: { y: 0.42, wd: 0.75, h: 0.14 }, doors: [0.34, 0.58, 0.77], handles: [0.51, 0.73],
  },
  // Toyota Fortuner — tall 7-seat SUV
  fortuner: {
    l: 4.8, w: 1.86, h: 1.84, r: 0.39, tw: 0.24, axle: [-1.4, 1.35], clad: true, skirt: true, rails: true, railCol: 0x9a9ea4, spokes: 6, chromeHandles: true,
    low: [[0, 0.4, 0.8, 0.88], [0.02, 0.36, 0.96, 0.96], [0.06, 0.34, 1.03, 1], [0.28, 0.34, 1.13, 1, 0.02], [0.965, 0.36, 1.17, 0.99], [1, 0.42, 1.08, 0.92]],
    gh: { pts: [[0.28, 0, 0.92], [0.41, 1.81, 0.82], [0.92, 1.8, 0.8], [0.985, 0, 0.9]], pillars: [[0.545, 0.08], [0.78, 0.07], [0.895, 0.1]], bpillar: 'black', rear: 'hatch' },
    head: { y: 0.95, h: 0.13, wd: 0.36, xo: 0.65, wrap: true, fog: true }, tail: { y: 1.04, h: 0.14, wd: 0.3, xo: 0.78, wrap: true },
    grille: { y: 0.88, h: 0.26, wd: 0.62, bars: 3 }, intake: { y: 0.55, wd: 0.8, h: 0.14 }, doors: [0.3, 0.55, 0.77], handles: [0.5, 0.72],
  },
  // Toyota Land Cruiser — big boxy V8 SUV with a huge chrome grille
  landcruiser: {
    l: 4.98, w: 1.98, h: 1.92, r: 0.41, tw: 0.25, axle: [-1.43, 1.42], rails: true, railCol: 0xb0b4ba, spokes: 6, chromeHandles: true, chromeBelt: true,
    low: [[0, 0.42, 0.86, 0.9], [0.02, 0.38, 1.02, 0.97], [0.05, 0.36, 1.1, 1], [0.29, 0.36, 1.2, 1, 0.02], [0.98, 0.38, 1.22, 0.99], [1, 0.44, 1.16, 0.94]],
    gh: { pts: [[0.29, 0, 0.93], [0.4, 1.9, 0.84], [0.95, 1.89, 0.83], [0.993, 0, 0.92]], pillars: [[0.55, 0.08], [0.79, 0.07], [0.92, 0.1]], bpillar: 'black', rear: 'hatch' },
    head: { y: 0.97, h: 0.17, wd: 0.36, xo: 0.68, wrap: true, fog: true }, tail: { y: 1.06, h: 0.2, wd: 0.2, xo: 0.82, wrap: true },
    grille: { y: 0.9, h: 0.34, wd: 0.66, col: CHROME, bars: 4 }, intake: { y: 0.57, wd: 0.9, h: 0.13 }, doors: [0.31, 0.56, 0.78], handles: [0.5, 0.73],
  },
  // Toyota Hilux (double cab) — pickup with a loaded bed
  hilux: {
    l: 5.3, w: 1.84, h: 1.8, r: 0.38, tw: 0.24, axle: [-1.6, 1.48], clad: true, spokes: 6, chromeHandles: true,
    low: [[0, 0.42, 0.8, 0.88], [0.02, 0.38, 0.96, 0.96], [0.06, 0.36, 1.03, 1], [0.26, 0.36, 1.12, 1, 0.02], [0.99, 0.38, 1.12, 1], [1, 0.48, 1.1, 0.98]],
    gh: { pts: [[0.26, 0, 0.92], [0.38, 1.8, 0.82], [0.575, 1.8, 0.82], [0.59, 0, 0.86]], pillars: [[0.47, 0.08]], bpillar: 'black', rear: 'cab' },
    head: { y: 0.94, h: 0.13, wd: 0.36, xo: 0.65, wrap: true }, tail: { y: 0.92, h: 0.32, wd: 0.12, xo: 0.86 },
    grille: { y: 0.88, h: 0.26, wd: 0.6, bars: 2, bar: { y: 1.0, wd: 0.64, h: 0.04 } }, intake: { y: 0.55, wd: 0.8, h: 0.14 }, doors: [0.28, 0.47, 0.6], handles: [0.43, 0.57],
    plateR: 0.62,
    extra(b, d, L, c) {
      // open bed: dark floor + inner walls + cargo
      const z0 = c.Z(0.6), z1 = c.Z(0.985), zc = (z0 + z1) / 2;
      d.add('box', 0, 1.125, zc, c.at(zc).hw * 1.72, 0.012, z1 - z0, TRIM);
      d.add('box', 0, 1.05, z0 + 0.03, c.at(zc).hw * 1.72, 0.14, 0.04, TRIM);
      d.add('box', -0.3, 1.3, zc - 0.25, 0.7, 0.42, 0.85, 0xc9b27c);
      d.add('box', 0.33, 1.25, zc + 0.45, 0.6, 0.32, 0.65, 0x3b5d8a);
    },
  },
  // Suzuki Bolan (Carry) — tiny box van, the workhorse of every city
  bolan: {
    l: 3.35, w: 1.4, h: 1.86, r: 0.25, tw: 0.15, axle: [-1.05, 0.85], wheel: 'steel',
    low: [[0, 0.26, 0.84, 0.95], [0.01, 0.24, 0.92, 0.99], [0.03, 0.23, 0.95, 1], [0.99, 0.24, 0.95, 1], [1, 0.28, 0.92, 0.97]],
    gh: { pts: [[0.025, 0, 0.96], [0.1, 1.84, 0.92], [0.985, 1.84, 0.92], [1, 0, 0.95]], pillars: [[0.27, 0.07], [0.52, 0.07], [0.76, 0.07]], rear: 'hatch', hwB: 0.97, crown: 0.01 },
    head: { y: 0.72, h: 0.13, wd: 0.24, xo: 0.72 }, tail: { y: 0.62, h: 0.24, wd: 0.12, xo: 0.86 },
    grille: { y: 0.72, h: 0.1, wd: 0.42, bars: 2 }, doors: [0.06, 0.28, 0.55], handles: [0.24], mirrorZ: 0.05, plateR: 0.45,
    extra(b, d) {
      d.add('box', 0, 1.9, 0.25, 1.2, 0.04, 2.2, BLACK);
      d.add('box', -0.15, 2.12, 0.1, 0.7, 0.4, 0.9, 0x7b4f2a);
      d.add('box', 0.3, 2.08, 0.7, 0.5, 0.32, 0.6, 0x2f5d8a);
    },
  },
  // Toyota Hiace — the white intercity passenger van
  hiace: {
    l: 4.85, w: 1.7, h: 2.02, r: 0.32, tw: 0.2, axle: [-1.3, 1.27],
    low: [[0, 0.32, 0.8, 0.92], [0.015, 0.28, 0.95, 0.98], [0.05, 0.26, 1.03, 1], [0.13, 0.26, 1.08, 1], [0.99, 0.28, 1.08, 1], [1, 0.34, 1.04, 0.97]],
    gh: { pts: [[0.13, 0, 0.95], [0.27, 2.0, 0.9], [0.985, 2.0, 0.9], [1, 0, 0.94]], pillars: [[0.36, 0.07], [0.55, 0.07], [0.74, 0.07], [0.9, 0.08]], rear: 'hatch', hwB: 0.96, crown: 0.015 },
    head: { y: 0.88, h: 0.15, wd: 0.3, xo: 0.66, wrap: true }, tail: { y: 0.78, h: 0.34, wd: 0.12, xo: 0.88 },
    grille: { y: 0.87, h: 0.12, wd: 0.42, bar: { y: 0.94, wd: 0.5, h: 0.03 } }, doors: [0.16, 0.36, 0.56], handles: [0.32, 0.6], mirrorZ: 0.08, plateR: 0.6,
  },
};
