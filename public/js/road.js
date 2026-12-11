// [road] Real M-2 motorway furniture & geometry helpers: numbered km posts, rumble strips, road studs, chevrons,
// speed-zone signs, small profile bridges (canals / nullahs / rivers), Salt Range rock cuttings, toll-plaza lamps.
// Everything is cosmetic & client-local (the deterministic traffic sim is untouched). Called from World._buildChunk.
import * as THREE from 'three';
import { bend } from './bend.js';
import { KM, RAIL_X, LINE_X, RIVERS, PLACES, kmToZ, limitFor } from './config.js';
import { areaAt as restAreaAt } from './restlayout.js'; // [rest]

// hScale / vScale of the visual bend (1 = real curve radius / real grade). Tuned by eye at 1:10 compression.
export const ROAD_BEND = { h: 1.4, v: 1.5, grade: 1 / 4000 }; // grade term kept small: big values lifted the far road into the sky

const FONT = '"Segoe UI", "Helvetica Neue", Arial, sans-serif';
const hash = (n) => { const x = Math.sin(n * 127.1 + 311.7) * 43758.5453; return x - Math.floor(x); };
const noise1 = (t) => { const i = Math.floor(t), f = t - i, u = f * f * (3 - 2 * f); return hash(i) * (1 - u) + hash(i + 1) * u; };

// ---------------------------------------------------------------- Salt Range cuttings
let cutMat = null;
function getCutMat() {
  if (cutMat) return cutMat;
  const ld = new THREE.TextureLoader();
  const mk = (f, srgb) => {
    const t = ld.load('assets/textures/' + f);
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.anisotropy = 4;
    if (srgb) t.colorSpace = THREE.SRGBColorSpace;
    return t;
  };
  cutMat = bend(new THREE.MeshStandardMaterial({ map: mk('cliff_side.jpg', true), normalMap: mk('cliff_side_nor.jpg', false), color: 0xf0e4d8, roughness: 0.95, metalness: 0, side: THREE.DoubleSide, vertexColors: true }), null, 'cut'); // [buildings] vertexColors: strata bands
  return cutMat;
}
// real cuttings: the M-2 is cut through the Salt Range between ~208 and ~232 km and through the Potohar ridges
const cutAmount = (km, z) => {
  if (km < 207.5 || km > 232.5) return 0;
  const edge = Math.min(1, (km - 207.5) / 1.5, (232.5 - km) / 1.5);
  return Math.max(0, (noise1(z / 55 + 3.1) - 0.28) * 2.2) * edge;
};
// [buildings] benched, stepped rock cuttings like the real ones near Kallar Kahar: a scree apron, then 1-4 steep sandstone risers
// (differential erosion: harder layers stand out, red / buff / grey bands) separated by flat benches with scrub, boulders at the foot.
const n2 = (a, c) => {
  const ia = Math.floor(a), ic = Math.floor(c), fa = a - ia, fc = c - ic, ua = fa * fa * (3 - 2 * fa), uc = fc * fc * (3 - 2 * fc);
  const h = (p, q) => hash(p * 57.3 + q * 131.7 + 11.1);
  return (h(ia, ic) * (1 - ua) + h(ia + 1, ic) * ua) * (1 - uc) + (h(ia, ic + 1) * (1 - ua) + h(ia + 1, ic + 1) * ua) * uc;
};
const STRATA = [[1.0, 0.82, 0.74], [0.9, 0.88, 0.88], [1.1, 1.0, 0.84], [0.78, 0.6, 0.55], [0.98, 0.9, 0.78], [0.72, 0.7, 0.72], [1.15, 0.9, 0.8]];
// cross-section as strips [{ pts: [[out, y], ...] }]; `out` is the distance from the barrier-side edge outward
function cutProfile(H, z, seed) { // fixed topology (4 benches) so neighbouring columns always stitch; small cuts just get tiny steps
  const nb = 4, segs = [], k = Math.min(1, H / 11);
  let x = 0, y = 0;
  const w0 = 2.2 + n2(z * 0.05, seed) * 1.6;
  segs.push([[x, 0], [x + w0 * 0.5, 0.45], [x + w0, 1.3]]);
  x += w0; y = 1.3;
  for (let b = 0; b < nb; b++) {
    const y1 = 1.3 + ((H - 1.3) * (b + 1)) / nb, dy = y1 - y, bat = 0.12 + 0.2 * n2(z * 0.07 + 3, b + seed * 3), riser = [];
    for (let j = 0; j <= 3; j++) riser.push([x + bat * dy * (j / 3), y + (dy * j) / 3]);
    segs.push(riser);
    x += bat * dy; y = y1;
    const last = b === nb - 1, tw = last ? 8 + n2(z * 0.04, seed) * 3 : (0.5 + 2.6 * n2(z * 0.06 + 5, b + seed * 7)) * (0.35 + 0.65 * k);
    segs.push([[x, y], [x + tw * 0.5, y + 0.12 * k], [x + tw, y + (last ? 0.3 : 0.2) * k]]);
    x += tw; y += (last ? 0.3 : 0.2) * k;
  }
  segs.push([[x, y], [x + 0.2, -0.6]]); // back edge of the top bench (the real terrain stands behind)
  return segs;
}
function buildCuts(ch, b, i, z0, z1) {
  const P = [], U = [], C = [], I = [];
  const step = 2.5;
  for (const s of [-1, 1]) {
    const seed = s > 0 ? 17 : 0;
    let prev = null;
    for (let z = z0; z >= z1 - 0.01; z -= step) {
      const H = Math.min(20, cutAmount(i + (z0 - z) / KM, z + seed * 7) * 15);
      if (H < 1.5 || (s < 0 && restAreaAt(z, 60))) { prev = null; continue; } // [rest] no rock wall across a service area's slip roads
      const segs = cutProfile(H, z, seed + 1), col = [];
      const X0 = 20.5;
      const rows = segs.map((pts, si) => pts.map(([ox, y]) => {
        // erosion relief: noise in/out, hard layers standing proud, uneven benches
        const layer = Math.floor(y / 0.85 + n2(z * 0.03, 0.5) * 2), proud = hash(layer * 3.7 + seed) > 0.55 ? 0.32 : 0;
        const dx = (n2(z * 0.26 + seed, y * 0.7) - 0.5) * 1.5 + (si % 2 === 1 ? proud : 0), dy = si % 2 === 1 ? 0 : (n2(z * 0.4 + 9, ox * 0.5) - 0.5) * 0.3;
        const band = STRATA[Math.floor(hash(layer * 1.91 + seed * 5 + Math.floor(z / 40)) * STRATA.length)], shade = si === 0 ? 0.78 : 0.88 + 0.2 * n2(z * 0.3, y * 0.5);
        return { x: s * (X0 + ox + dx), y: Math.max(si === 0 && ox === 0 ? 0 : -0.6, y + dy), c: [band[0] * shade, band[1] * shade, band[2] * shade], v: y };
      }));
      if (prev) {
        for (let si = 0; si < rows.length; si++) {
          const a = prev[si], c = rows[si];
          for (let k = 0; k < c.length - 1; k++) {
            const n = P.length / 3, v0 = a[k].v / 8 + si * 0.37, v1 = a[k + 1].v / 8 + si * 0.37;
            for (const [q, zz, vv] of [[a[k], z + step, v0], [a[k + 1], z + step, v1], [c[k], z, v0], [c[k + 1], z, v1]]) { P.push(q.x, q.y, zz); C.push(q.c[0], q.c[1], q.c[2]); U.push(zz / 9, vv); }
            I.push(n, n + 2, n + 1, n + 1, n + 2, n + 3);
          }
        }
        // scrub on the benches, boulders in the scree at the foot
        if (((z / step) | 0) % 2 === 0) {
          const tops = rows.filter((_, si) => si > 0 && si % 2 === 0), t = tops[Math.floor(hash(z * 1.3) * tops.length)] || rows[rows.length - 2];
          const q = t[Math.floor(hash(z + 3) * t.length)];
          // real wild-olive scrub on the bench (trees.js); the old flat olive icosahedra read as green plastic lumps
          if (hash(z + 5) < 0.75) {
            if (b.veg) b.veg.tree('olive', q.x + s * (0.3 + hash(z) * 1.2), z, 0.3 + hash(z + 1) * 0.35, 0, q.y);
            else b.add('ico', q.x + s * (0.3 + hash(z) * 1.2), q.y + 0.1, z, 0.9 + hash(z + 1) * 1.5, 0.6 + hash(z + 2) * 0.8, 0.9 + hash(z + 3) * 1.5, hash(z + 4) < 0.5 ? 0x6b7340 : 0x7c7a45, hash(z));
          }
          const f = rows[0][Math.floor(hash(z + 8) * rows[0].length)];
          b.add('ico', f.x + s * hash(z + 9) * 1.4, f.y + 0.1, z + hash(z + 6) * 2, 0.5 + hash(z + 7) * 1.1, 0.4 + hash(z + 8) * 0.7, 0.5 + hash(z + 10) * 1.0, [0x9c8a76, 0xa7937c, 0x8a7a68, 0xb09a82][Math.floor(hash(z + 12) * 4)], hash(z + 2) * 6);
        }
      }
      prev = rows;
    }
  }
  if (!P.length) return;
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(P, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(U, 2));
  g.setAttribute('color', new THREE.Float32BufferAttribute(C, 3));
  g.setIndex(I);
  g.computeVertexNormals();
  ch.geos.push(g);
  const m = new THREE.Mesh(g, getCutMat());
  m.frustumCulled = false;
  ch.group.add(m);
}

// ---------------------------------------------------------------- textures
function kmPlate(world, km) {
  return world._cached('kmpost:' + km, 128, 96, (g, W, H) => {
    g.fillStyle = '#f4f4ee'; g.fillRect(0, 0, W, H);
    g.fillStyle = '#0b6b3a'; g.fillRect(0, 0, W, 30);
    g.fillStyle = '#fff'; g.font = `bold 22px ${FONT}`; g.textAlign = 'center'; g.textBaseline = 'middle';
    g.fillText('M-2', W / 2, 16);
    g.fillStyle = '#111'; g.font = `bold ${km >= 100 ? 50 : 58}px ${FONT}`;
    g.fillText(String(km), W / 2, 64);
  });
}
function chevronTex(world, right) {
  return world._cached('chev' + (right ? 'R' : 'L'), 128, 256, (g, W, H) => {
    g.fillStyle = '#111'; g.fillRect(0, 0, W, H);
    g.fillStyle = '#f2c200'; g.fillRect(8, 8, W - 16, H - 16);
    g.strokeStyle = '#111'; g.lineWidth = 22; g.lineJoin = 'miter';
    g.beginPath();
    const a = right ? 26 : W - 26, bx = right ? W - 30 : 30;
    g.moveTo(a, 50); g.lineTo(bx, H / 2); g.lineTo(a, H - 50);
    g.stroke();
  });
}

// ---------------------------------------------------------------- bridges from the real profile
// [integrate] darker, silty olive water (was river 0x3f6f80, stream 0x4b7a78, canal 0x4a7f8f, drain 0x4a5f55): under the
// real sun + sky light the old teal read as a bright cyan sheet; Punjab canals and nullahs are muddy green-brown
const WATER = { river: 0x34423c, stream: 0x38433a, canal: 0x34433d, drain: 0x343a30, valley: 0x6f7a55 };
function smallBridges(world, b, lb, ch, i, z0, z1) {
  const rp = world.road;
  if (!rp) return;
  for (const br of rp.data.bridges) {
    const mid = (br.fromKm + br.toKm) / 2;
    if (Math.floor(mid) !== i) continue;
    if (RIVERS.some((rv) => mid > rv.from - 0.2 && mid < rv.to + 0.2)) continue; // the big rivers have their own scene
    const zc = kmToZ(mid), len = Math.max(26, (br.toKm - br.fromKm) * KM);
    for (const s of [-1, 1]) {
      b.add('box', s * (RAIL_X + 0.3), 0.6, zc, 0.45, 1.2, len, 0xb9b5ab);
      b.add('box', s * (RAIL_X - 0.2), -0.7, zc, 0.5, 1.4, len, 0x8f8b82);
    }
    b.add('box', 0, -0.6, zc, 2 * RAIL_X, 0.4, len, 0x8f8b82); // deck underside
    const over = br.over;
    if (over === 'road' || over === 'rail') {
      b.add('plane', 0, -3.4, zc, 600, 1, over === 'rail' ? 6 : 12, over === 'rail' ? 0x5a5348 : 0x4a4a4d);
      continue;
    }
    // water / dry bed under the bridge (the ground is dug out below the deck)
    // [water] a real-width channel (the bridge span is wider than the water): canals ~10-20 m, streams / nullahs
    // narrower, dry beds sandy. Real water material, narrow sandy banks, 300 m either side of the road.
    const realKm = (br.toKm - br.fromKm) * 1000; // real span, m (game is 1:10 along the road, 1:1 across)
    const wet = over !== 'valley' && over !== 'drain';
    const ww = Math.min(len - 6, Math.max(6, (over === 'canal' ? 0.7 : 0.45) * realKm * 0.1 * 10));
    if (wet && world.waterMat) {
      const wm = new THREE.Mesh(new THREE.PlaneGeometry(600, ww).rotateX(-Math.PI / 2), world.waterMat());
      wm.position.set(0, -0.3, zc);
      wm.frustumCulled = false;
      ch.group.add(wm);
      ch.owned.push({ dispose: () => wm.geometry.dispose() });
    } else b.add('plane', 0, -0.3, zc, 600, 1, ww, wet ? WATER.canal : 0xa8987a);
    for (const dz of [-1, 1]) b.add('plane', 0, -0.28, zc + dz * (ww / 2 + 1.6), 600, 1, 3.2, 0x9c8c6c); // banks
    for (let z = zc - len / 2 + 4; z < zc + len / 2; z += 9) for (const s of [-1, 1]) b.add('box', s * 6, -1.65, z, 1.2, 1.6, 1.2, 0x8f8b82); // piers: tops (-0.85) stay under the deck underside (-0.8); they used to poke 0.5 m out of the lanes
  }
}

// ---------------------------------------------------------------- per-chunk entry point (called by World._buildChunk)
export function roadChunk(world, b, lb, ch, i, z0, z1) {
  const rp = world.road;
  // numbered km posts (both verges)
  if (i > 0) for (const s of [-1, 1]) world._signMesh(ch, kmPlate(world, i), s * (RAIL_X + 0.7), 1.28, z0 + (s > 0 ? -0.12 : 0.1), 0.42, 0.32, s > 0 ? Math.PI : 0);
  // rumble strips along the left shoulder edge + road studs (cat's eyes) on every lane line
  // [render] rumble strips are now milled grooves in the road shader (world.js _initRoad); the black boxes are gone
  for (let z = z0 - 3; z > z1; z -= 12) {
    // [integrate] studs dimmed (were 0xd62828 / 0xf2f2f2 / 0xf2a900) and lower: at night the unlit lamp material
    // bloomed them into floating white blocks; real cat's eyes are small retro-reflectors, not lamps
    // [integrate] flatter and a little smaller (real studs are ~10 cm, ~2 cm proud): near the camera they read as boxes
    lb.add('box', LINE_X[0], 0.024, z, 0.1, 0.022, 0.1, 0xa82020);
    lb.add('box', LINE_X[1], 0.024, z, 0.1, 0.022, 0.1, 0xb0b0b0);
    lb.add('box', LINE_X[2], 0.024, z, 0.1, 0.022, 0.1, 0xb0b0b0);
    lb.add('box', LINE_X[3], 0.024, z, 0.1, 0.022, 0.1, 0xb88000);
  }
  if (rp) {
    // chevron boards on sharp real curves
    for (let k = 0; k < 10; k++) {
      const km = i + k / 10, c = rp.curvAt(km);
      if (Math.abs(c) < 1 / 650 || k % 2) continue;
      const z = kmToZ(km), right = c > 0;
      b.add('box', -RAIL_X - 1.4, 0.9, z, 0.1, 1.8, 0.1, 0x9aa0a6);
      world._signMesh(ch, chevronTex(world, right), -RAIL_X - 1.4, 2.1, z + 0.08, 0.9, 1.7);
    }
    // speed-limit zone (Salt Range: 80 cars / 40 trucks & buses): a sign every km inside and at both ends
    const v0 = rp.speedAt(i + 0.2), v1 = rp.speedAt(i + 0.8);
    if (v0 !== 120 || v1 !== 120) {
      const km = i + 0.8;
      if (v1 === 120) {
        b.add('box', -RAIL_X - 1.3, 1.4, z0 - 20, 0.1, 2.8, 0.1, 0x9aa0a6);
        world._signMesh(ch, world._speedTex(120), -RAIL_X - 1.3, 3.2, z0 - 19.93, 1.5, 1.5, 0, false, true);
      } else {
        for (const dx of [-0.8, 0.8]) b.add('box', -RAIL_X - 1.3 + dx, 1.2, z0 - 20, 0.1, 2.4, 0.1, 0x9aa0a6);
        world._signMesh(ch, world._dualSpeedTex(limitFor(km, false, v1), limitFor(km, true, v1)), -RAIL_X - 1.3, 3.1, z0 - 19.93, 2.3, 1.53);
      }
    }
    smallBridges(world, b, lb, ch, i, z0, z1);
  }
  buildCuts(ch, b, i, z0, z1);
  // toll plaza: streetlights approaching the booths (lit at night), cones at the funnel
  for (const p of PLACES) {
    if (p.type !== 'toll' || Math.floor(p.km) !== i) continue;
    const z = kmToZ(p.km);
    for (const dz of [45, 75, -45, -75]) for (const s of [-1, 1]) world._lamp(b, lb, ch, s * 24, z + dz);
    for (let k = 0; k < 6; k++) for (const x of [-13.5, -6.3, 6.3, 13.5]) b.add('cone', x, 0.35, z + 14 + k * 4, 0.45, 0.7, 0.45, k % 2 ? 0xf2f2f2 : 0xe8601c);
  }
}
