// [city] What makes DHA alive: the road graph (real junctions), traffic signals, roundabout islands, landmark signs
// for named places (restaurants, offices, universities, mosques...) and AI traffic that drives on the left.
import * as THREE from 'three';
import { bend } from '../bend.js';
import { makeVehicle } from '../vehicles.js';
import { seatVehicle, unseatVehicle } from '../people.js';

const KEY = (x, z) => Math.round(x) + ',' + Math.round(z);
const hash = (n) => { const x = Math.sin(n * 127.1 + 311.7) * 43758.5453; return x - Math.floor(x); };

// ---------------------------------------------------------------- road graph
// Every road piece is split at vertices it shares with another piece, so cars can turn at real junctions.
export function buildGraph(city) {
  const count = new Map();
  for (const r of city.roads) {
    if (r.c > 7) continue;
    const p = r.pts;
    for (let i = 0; i < p.length; i += 2) { const k = KEY(p[i], p[i + 1]); count.set(k, (count.get(k) || 0) + (i === 0 || i === p.length - 2 ? 1 : 2)); }
  }
  const edges = [], nodes = new Map();
  const node = (k, x, z) => { let n = nodes.get(k); if (!n) nodes.set(k, (n = { k, x, z, out: [], deg: 0, signal: null })); return n; };
  for (const r of city.roads) {
    if (r.c > 7) continue;
    const p = r.pts;
    let start = 0;
    for (let i = 2; i < p.length; i += 2) {
      const k = KEY(p[i], p[i + 1]);
      if (i === p.length - 2 || count.get(k) >= 3) {
        const pts = p.slice(start, i + 2);
        if (pts.length >= 4) {
          let len = 0;
          for (let j = 2; j < pts.length; j += 2) len += Math.hypot(pts[j] - pts[j - 2], pts[j + 1] - pts[j - 1]);
          const a = node(KEY(pts[0], pts[1]), pts[0], pts[1]), b = node(k, p[i], p[i + 1]);
          const e = { r, pts, len, a, b, cars: [[], []] };
          edges.push(e);
          a.out.push({ e, dir: 0 });
          a.deg++;
          b.deg++;
          if (!r.o) b.out.push({ e, dir: 1 });
        }
        start = i;
      }
    }
  }
  return { edges, nodes };
}
// position along an edge (dir 0: a->b, 1: b->a) at distance s: { x, z, dx, dz }
function along(e, dir, s) {
  const p = e.pts, n = p.length / 2;
  let d = dir ? e.len - s : s;
  d = Math.max(0, Math.min(e.len, d));
  for (let i = 1; i < n; i++) {
    const ax = p[i * 2 - 2], az = p[i * 2 - 1], bx = p[i * 2], bz = p[i * 2 + 1], L = Math.hypot(bx - ax, bz - az);
    if (d <= L || i === n - 1) {
      const t = L ? Math.min(1, d / L) : 0;
      const dx = (bx - ax) / (L || 1), dz = (bz - az) / (L || 1);
      return { x: ax + (bx - ax) * t, z: az + (bz - az) * t, dx: dir ? -dx : dx, dz: dir ? -dz : dz };
    }
    d -= L;
  }
  return { x: p[0], z: p[1], dx: 1, dz: 0 };
}

// ---------------------------------------------------------------- signals: junctions of main roads
export class Signals {
  constructor(scene, graph, city, mapped = []) {
    this.list = [];
    const rbCentres = city.roundaboutCentres || [];
    const nearRb = (x, z) => rbCentres.some((c) => Math.hypot(c[0] - x, c[1] - z) < 60);
    const mappedSet = mapped.map(([x, z]) => [x * 0.1, z * 0.1]);
    for (const n of graph.nodes.values()) {
      const main = n.out.filter((o) => o.e.r.c <= 3).length; // approaches on main roads
      const isMapped = mappedSet.some(([x, z]) => Math.hypot(x - n.x, z - n.z) < 25);
      if (!isMapped && (n.deg < 3 || main < 2 || nearRb(n.x, n.z))) continue;
      if (this.list.some((s) => Math.hypot(s.x - n.x, s.z - n.z) < 70)) continue;
      // approaches: direction from the junction out along each edge; axis A = the first approach's line
      const ap = n.out.map((o) => { const q = along(o.e, o.dir, 6); return { o, ax: q.x - n.x, az: q.z - n.z, w: o.e.r.w }; });
      if (!ap.length) continue;
      const a0 = Math.atan2(ap[0].az, ap[0].ax);
      for (const a of ap) { const d = Math.abs(Math.sin(Math.atan2(a.az, a.ax) - a0)); a.group = d < 0.7 ? 0 : 1; }
      const s = { x: n.x, z: n.z, ap, t: hash(n.x * 0.3 + n.z) * 30, state: [0, 0] };
      n.signal = s;
      this.list.push(s);
    }
    // instanced poles, heads and lamps (one head per approach, on the left of the arriving traffic)
    const heads = this.list.reduce((m, s) => m + s.ap.length, 0);
    const galv = bend(new THREE.MeshStandardMaterial({ color: 0x8e9399, roughness: 0.5, metalness: 0.6 }), null, 'sigpole');
    const dark = bend(new THREE.MeshStandardMaterial({ color: 0x1a1b1d, roughness: 0.6 }), null, 'sighead');
    this.pole = new THREE.InstancedMesh(new THREE.CylinderGeometry(0.08, 0.1, 4.2, 8).translate(0, 2.1, 0), galv, heads);
    this.head = new THREE.InstancedMesh(new THREE.BoxGeometry(0.36, 1.0, 0.3).translate(0, 3.7, 0), dark, heads);
    const lampMat = bend(new THREE.MeshBasicMaterial({ color: 0xffffff }), null, 'siglamp');
    const lampGeo = new THREE.SphereGeometry(0.11, 10, 8);
    this.lamps = [0, 1, 2].map((k) => {
      const m = new THREE.InstancedMesh(lampGeo.clone().translate(0, 4.0 - k * 0.3, -0.16), lampMat, heads);
      m.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(heads * 3), 3);
      return m;
    });
    const M = new THREE.Matrix4(), Q = new THREE.Quaternion(), Y = new THREE.Vector3(0, 1, 0), V = new THREE.Vector3(), ONE = new THREE.Vector3(1, 1, 1);
    let k = 0;
    for (const s of this.list) for (const a of s.ap) {
      const L = Math.hypot(a.ax, a.az) || 1, ux = a.ax / L, uz = a.az / L; // out from the junction along the approach
      // arriving cars travel d = -u; their left side is (dz, -dx) = (-uz, ux): the pole stands there, before the junction
      const off = a.w / 2 + 1.2;
      V.set(s.x + ux * (off + 2) - uz * off, 0, s.z + uz * (off + 2) + ux * off);
      Q.setFromAxisAngle(Y, Math.atan2(ux, uz)); // lamps face the arriving traffic (+u side)
      M.compose(V, Q, ONE);
      this.pole.setMatrixAt(k, M);
      this.head.setMatrixAt(k, M);
      for (const l of this.lamps) l.setMatrixAt(k, M);
      a.idx = k++;
    }
    for (const m of [this.pole, this.head, ...this.lamps]) {
      m.frustumCulled = false;
      scene.add(m);
    }
    this.colors = { red: [new THREE.Color(1.6, 0.1, 0.08), new THREE.Color(0.18, 0.02, 0.02)], amber: [new THREE.Color(1.6, 0.9, 0.1), new THREE.Color(0.18, 0.12, 0.02)], green: [new THREE.Color(0.15, 1.6, 0.5), new THREE.Color(0.02, 0.15, 0.06)] };
  }
  // cycle: group 0 green 14 s, amber 3 s, all red 1 s, group 1 green 14 s, amber 3 s, all red 1 s
  update(dt) {
    const C = this.colors;
    for (const s of this.list) {
      s.t = (s.t + dt) % 36;
      const t = s.t;
      s.state[0] = t < 14 ? 'green' : t < 17 ? 'amber' : 'red';
      s.state[1] = t >= 18 && t < 32 ? 'green' : t >= 32 && t < 35 ? 'amber' : 'red';
      for (const a of s.ap) {
        const st = s.state[a.group];
        this.lamps[0].setColorAt(a.idx, C.red[st === 'red' ? 0 : 1]);
        this.lamps[1].setColorAt(a.idx, C.amber[st === 'amber' ? 0 : 1]);
        this.lamps[2].setColorAt(a.idx, C.green[st === 'green' ? 0 : 1]);
      }
    }
    for (const l of this.lamps) l.instanceColor.needsUpdate = true;
  }
  /** may traffic arriving at node n along edge e enter? */
  go(n, e) {
    const s = n.signal;
    if (!s) return true;
    const a = s.ap.find((q) => q.o.e === e);
    return !a || s.state[a.group] === 'green';
  }
}

// ---------------------------------------------------------------- roundabout islands
export function roundabouts(scene, city, rings) {
  const centres = [];
  const grass = bend(new THREE.MeshLambertMaterial({ color: 0x6f9a4a }), null, 'rbgrass');
  const kerb = bend(new THREE.MeshLambertMaterial({ color: 0xd8d2c4 }), null, 'rbkerb');
  const g = new THREE.Group();
  for (const ring of rings) {
    const n = ring.length / 2;
    if (n < 4) continue;
    let cx = 0, cz = 0;
    for (let i = 0; i < n; i++) (cx += ring[i * 2] * 0.1), (cz += ring[i * 2 + 1] * 0.1);
    cx /= n; cz /= n;
    if (centres.some((c) => Math.hypot(c[0] - cx, c[1] - cz) < 15)) continue;
    let r = 1e9;
    for (let i = 0; i < n; i++) r = Math.min(r, Math.hypot(ring[i * 2] * 0.1 - cx, ring[i * 2 + 1] * 0.1 - cz));
    const road = (city.roads.find((q) => q.p === ring)?.w || 8) / 2;
    const R = r - road - 0.3;
    if (R < 2.5) continue;
    centres.push([cx, cz, R]);
    const isl = new THREE.Mesh(new THREE.CylinderGeometry(R, R, 0.35, 40).translate(0, 0.17, 0), grass);
    const rim = new THREE.Mesh(new THREE.TorusGeometry(R, 0.22, 6, 48).rotateX(Math.PI / 2).translate(0, 0.25, 0), kerb);
    isl.position.set(cx, 0, cz);
    rim.position.set(cx, 0, cz);
    g.add(isl, rim);
  }
  scene.add(g);
  return centres;
}

// ---------------------------------------------------------------- landmark signs
const KIND_STYLE = {
  restaurant: ['#b3121e', '#fff', 'RESTAURANT'], fast_food: ['#d4202c', '#ffd400', 'FAST FOOD'], cafe: ['#4a2c1a', '#f2d7a6', 'CAFÉ'],
  office: ['#0b4f96', '#fff', 'OFFICE'], university: ['#0b6b3a', '#fff', 'UNIVERSITY'], college: ['#0b6b3a', '#fff', 'COLLEGE'], school: ['#0b6b3a', '#fff', 'SCHOOL'],
  hospital: ['#ffffff', '#c8102e', 'HOSPITAL'], place_of_worship: ['#0b5d2a', '#fff', 'MASJID'], fuel: ['#f2c200', '#111', 'FUEL'],
  bank: ['#1d3f7a', '#fff', 'BANK'], dessert: ['#f5d6e0', '#7a1f45', 'DESSERTS'], mall: ['#111', '#f5c542', 'SHOPPING MALL'], supermarket: ['#e05a00', '#fff', 'SUPERMARKET'], police: ['#1d4fa8', '#fff', 'POLICE'],
};
export function landmarks(scene, city) {
  const out = [];
  const g = new THREE.Group();
  const post = bend(new THREE.MeshStandardMaterial({ color: 0x55585c, roughness: 0.5, metalness: 0.5 }), null, 'lmpost');
  for (const p of city.pois) {
    const st = KIND_STYLE[p.k];
    if (!st && p.k !== 'place') continue;
    const [bg, fg, label] = st || ['#2b2f33', '#fff', ''];
    // stand the sign at the edge of the nearest road, facing it
    const seg = city._onRoad(p.x, p.z, 60) || null;
    let x = p.x, z = p.z, yaw = 0;
    if (seg) {
      const dx = seg[2] - seg[0], dz = seg[3] - seg[1], L2 = dx * dx + dz * dz || 1;
      const t = Math.max(0, Math.min(1, ((p.x - seg[0]) * dx + (p.z - seg[1]) * dz) / L2));
      const qx = seg[0] + dx * t, qz = seg[1] + dz * t, ox = p.x - qx, oz = p.z - qz, ol = Math.hypot(ox, oz) || 1;
      x = qx + (ox / ol) * (seg[4] + 2.2);
      z = qz + (oz / ol) * (seg[4] + 2.2);
      yaw = Math.atan2(-ox, -oz); // board faces the road
      // keep neighbouring boards apart: slide along the road
      const L = Math.sqrt(L2), ux = dx / L, uz = dz / L;
      for (let k = 0; k < 12 && out.some((o) => Math.hypot(o.sx - x, o.sz - z) < 7); k++) (x += ux * 8), (z += uz * 8);
    }
    const cv = document.createElement('canvas');
    cv.width = 512;
    cv.height = 192;
    const c = cv.getContext('2d');
    c.fillStyle = bg;
    c.fillRect(0, 0, 512, 192);
    c.strokeStyle = fg;
    c.lineWidth = 6;
    c.strokeRect(8, 8, 496, 176);
    c.fillStyle = fg;
    c.textAlign = 'center';
    c.textBaseline = 'middle';
    let fs = 64;
    c.font = `bold ${fs}px system-ui, Arial, sans-serif`;
    while (c.measureText(p.n).width > 470 && fs > 22) c.font = `bold ${(fs -= 3)}px system-ui, Arial, sans-serif`;
    c.fillText(p.n, 256, label ? 82 : 96);
    if (label) {
      c.font = 'bold 30px system-ui, Arial, sans-serif';
      c.globalAlpha = 0.8;
      c.fillText(label + (p.a ? ' · approx. location' : ''), 256, 150);
      c.globalAlpha = 1;
    }
    const tex = new THREE.CanvasTexture(cv);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = 8;
    const mat = bend(new THREE.MeshStandardMaterial({ map: tex, emissiveMap: tex, emissive: 0xffffff, emissiveIntensity: 0.35, roughness: 0.5 }), null, 'lmboard');
    const s = new THREE.Group();
    const board = new THREE.Mesh(new THREE.PlaneGeometry(3.6, 1.35), mat);
    board.position.set(0, 3.0, 0.035);
    const back = new THREE.Mesh(new THREE.BoxGeometry(3.7, 1.45, 0.06), post); // plain back (no mirrored text)
    back.position.y = 3.0;
    s.add(back);
    const legs = [-1.5, 1.5].map((dx) => { const m = new THREE.Mesh(new THREE.BoxGeometry(0.12, 2.4, 0.12), post); m.position.set(dx, 1.2, -0.02); return m; });
    s.add(board, ...legs);
    s.position.set(x, 0, z);
    s.rotation.y = yaw;
    s.traverse((o) => (o.frustumCulled = false));
    g.add(s);
    out.push({ ...p, sx: x, sz: z, mat });
    if (p.k === 'place_of_worship') mosque(g, city, p);
  }
  scene.add(g);
  return out;
}
// a dome and two minarets on the mosque's own building (or a small mosque at the point)
function mosque(g, city, p) {
  let b = null, bd = 60;
  for (const q of city.blds) { const d = Math.hypot(q.cx - p.x, q.cz - p.z); if (d < bd) (bd = d), (b = q); }
  const x = b ? b.cx : p.x, z = b ? b.cz : p.z, h = b ? b.h : 6;
  const white = bend(new THREE.MeshStandardMaterial({ color: 0xf1efe8, roughness: 0.6 }), null, 'mosque');
  const green = bend(new THREE.MeshStandardMaterial({ color: 0x2f7a4a, roughness: 0.35, metalness: 0.2 }), null, 'mosquedome');
  const dome = new THREE.Mesh(new THREE.SphereGeometry(3.2, 24, 14, 0, Math.PI * 2, 0, Math.PI / 2), green);
  dome.position.set(x, h + 0.6, z);
  const drum = new THREE.Mesh(new THREE.CylinderGeometry(3.25, 3.25, 1.2, 24), white);
  drum.position.set(x, h + 0.1, z);
  g.add(dome, drum);
  for (const s of [-1, 1]) {
    const m = new THREE.Mesh(new THREE.CylinderGeometry(0.55, 0.7, h + 12, 12), white);
    m.position.set(x + s * 7, (h + 12) / 2, z + 5);
    const cap = new THREE.Mesh(new THREE.ConeGeometry(0.8, 2.2, 12), green);
    cap.position.set(x + s * 7, h + 13.1, z + 5);
    g.add(m, cap);
  }
}

// ---------------------------------------------------------------- AI traffic (drives on the left)
const TYPES = ['mehran', 'alto', 'cultus', 'corolla', 'civic', 'city', 'corolla', 'civic', 'fortuner', 'landcruiser', 'hilux', 'city', 'alto'];
const COLORS = [0xf2f2f2, 0xf2f2f2, 0xc0c4c8, 0x141414, 0x5a5f66, 0x8a1c1c, 0x1d3f7a, 0xd9d4c8, 0xf2f2f2, 0x2a2a2a];
const SPEED = [22, 16, 15, 12, 9, 9, 6, 5]; // m/s by road class
export class Traffic {
  constructor(scene, graph, signals, { max = 46 } = {}) {
    this.scene = scene;
    this.g = graph;
    this.sig = signals;
    this.max = max;
    this.cars = [];
    this.seed = 1;
    this.edges = graph.edges.filter((e) => e.r.c <= 7 && e.len > 12);
  }
  _rnd() { return hash((this.seed += 1.37)); }
  _spawn(px, pz) {
    // a random edge 120-450 m from the player
    for (let tries = 0; tries < 40; tries++) {
      const e = this.edges[Math.floor(this._rnd() * this.edges.length)];
      const m = along(e, 0, e.len / 2), d = Math.hypot(m.x - px, m.z - pz);
      if (d < 120 || d > 450) continue;
      const dir = e.r.o ? 0 : this._rnd() < 0.5 ? 0 : 1;
      const type = TYPES[Math.floor(this._rnd() * TYPES.length)];
      const view = makeVehicle(type, COLORS[Math.floor(this._rnd() * COLORS.length)]);
      this.scene.add(view.root);
      seatVehicle(view, type, Math.floor(this._rnd() * 1e6));
      const car = { e, dir, s: e.len * 0.5, v: 0, vmax: (SPEED[e.r.c] || 9) * (0.85 + this._rnd() * 0.3), view, hl: view.l / 2, hw: view.w / 2, x: m.x, z: m.z, yaw: 0, wait: 0 };
      e.cars[dir].push(car);
      this.cars.push(car);
      return;
    }
  }
  _lane(e) { const w = e.r.w; return e.r.o ? w * 0.18 : e.r.median ? 1.3 + (w / 2 - 1.3) / 2 : w / 4; }
  update(dt, player) {
    const px = player.x, pz = player.z;
    while (this.cars.length < this.max) { const n = this.cars.length; this._spawn(px, pz); if (this.cars.length === n) break; }
    for (const c of this.cars) {
      const e = c.e, list = e.cars[c.dir];
      // the car ahead on the same edge and direction
      let gap = 1e9;
      for (const o of list) if (o !== c && o.s > c.s) gap = Math.min(gap, o.s - c.s - o.hl - c.hl);
      // the end of the edge: red light / the player in front
      const end = c.dir ? e.a : e.b;
      const toEnd = e.len - c.s;
      if (end.signal && !this.sig.go(end, e)) gap = Math.min(gap, toEnd - 4);
      const ahead = { x: c.x - Math.sin(c.yaw) * 8, z: c.z - Math.cos(c.yaw) * 8 };
      if (Math.hypot(ahead.x - px, ahead.z - pz) < 6) gap = Math.min(gap, 2);
      const want = gap < 3 ? 0 : Math.min(c.vmax, Math.max(0, (gap - 3) * 0.9));
      c.v += Math.max(-7 * dt, Math.min(2.4 * dt, want - c.v));
      c.s += c.v * dt;
      if (c.s >= e.len) this._next(c);
      const q = along(c.e, c.dir, c.s), lane = this._lane(c.e);
      const tx = q.x + q.dz * lane, tz = q.z - q.dx * lane; // left of travel: (dz, -dx)
      const yawT = Math.atan2(-q.dx, -q.dz);
      let dy = yawT - c.yaw;
      dy = Math.atan2(Math.sin(dy), Math.cos(dy));
      c.yaw += dy * Math.min(1, dt * 6);
      c.x += (tx - c.x) * Math.min(1, dt * 5);
      c.z += (tz - c.z) * Math.min(1, dt * 5);
      c.view.root.position.set(c.x, 0, c.z);
      c.view.root.rotation.y = c.yaw;
      c.far = Math.hypot(c.x - px, c.z - pz) > 620;
    }
    // recycle cars far behind
    for (const c of this.cars.filter((c) => c.far)) this._remove(c);
  }
  _next(c) {
    const e = c.e, end = c.dir ? e.a : e.b;
    const opts = end.out.filter((o) => o.e !== e && o.e.r.c <= 7);
    const list = e.cars[c.dir];
    list.splice(list.indexOf(c), 1);
    if (!opts.length) { c.far = true; c.s = e.len; list.push(c); return; }
    // prefer roads of a similar class (main roads continue), avoid sharp U-turns
    const o = opts[Math.floor(this._rnd() * opts.length)];
    c.s = 0;
    c.e = o.e;
    c.dir = o.dir;
    c.vmax = (SPEED[o.e.r.c] || 9) * (0.85 + this._rnd() * 0.3);
    o.e.cars[o.dir].push(c);
  }
  _remove(c) {
    const l = c.e.cars[c.dir];
    const i = l.indexOf(c);
    if (i >= 0) l.splice(i, 1);
    this.cars.splice(this.cars.indexOf(c), 1);
    unseatVehicle(c.view);
    this.scene.remove(c.view.root);
  }
  /** does the player's box (x, z, yaw, hw, hl) hit a car? returns the car */
  hit(p) {
    for (const c of this.cars) {
      const dx = c.x - p.x, dz = c.z - p.z;
      if (dx * dx + dz * dz > 49) continue;
      if (obb(p.x, p.z, p.yaw, p.hw, p.hl, c.x, c.z, c.yaw, c.hw, c.hl)) return c;
    }
    return null;
  }
}
function obb(ax, az, ay, ahw, ahl, bx, bz, by, bhw, bhl) {
  const axes = [[Math.cos(ay), -Math.sin(ay)], [Math.sin(ay), Math.cos(ay)], [Math.cos(by), -Math.sin(by)], [Math.sin(by), Math.cos(by)]];
  const dx = bx - ax, dz = bz - az;
  for (const [ux, uz] of axes) {
    const ra = ahw * Math.abs(Math.cos(ay) * ux - Math.sin(ay) * uz) + ahl * Math.abs(Math.sin(ay) * ux + Math.cos(ay) * uz);
    const rb = bhw * Math.abs(Math.cos(by) * ux - Math.sin(by) * uz) + bhl * Math.abs(Math.sin(by) * ux + Math.cos(by) * uz);
    if (Math.abs(dx * ux + dz * uz) > ra + rb) return false;
  }
  return true;
}
