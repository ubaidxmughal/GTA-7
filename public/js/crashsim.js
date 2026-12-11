// [damage] Small rigid-body crash simulator: a car is a mass-bearing box with 8 contact corners, ground + side walls
// (penalty contacts with damping and Coulomb friction), full quaternion orientation and a box inertia tensor.
// Cars spin, roll, flip, go airborne and slide on their roof. Used for (a) the local player's crash (stepped live) and
// (b) traffic wrecks: simulated ONCE from the shared wreck event + seed, so every client gets the same tumble.
import * as THREE from 'three';
import { RAIL_X, MEDIAN_HALF } from './config.js';

const G = 9.81;
const H = 1 / 240; // fixed physics step
const _q = new THREE.Quaternion(), _r = new THREE.Vector3(), _vp = new THREE.Vector3(), _F = new THREE.Vector3(), _t = new THREE.Vector3(), _w = new THREE.Vector3();
const _m = new THREE.Matrix3();

export function seedRng(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) h = Math.imul(h ^ str.charCodeAt(i), 16777619);
  return () => {
    h = Math.imul(h ^ (h >>> 15), 2246822507);
    h = Math.imul(h ^ (h >>> 13), 3266489909);
    h ^= h >>> 16;
    return (h >>> 0) / 4294967296;
  };
}

export class RigidCar {
  // hw/hl/hh: half extents (m). centre of mass sits at the box centre (a car's is low, so it rolls less easily)
  constructor(hw, hl, hh, mass = 1400) {
    this.hw = hw; this.hl = hl; this.hh = hh; this.m = mass;
    this.p = new THREE.Vector3(0, hh, 0);
    this.q = new THREE.Quaternion();
    this.v = new THREE.Vector3();
    this.w = new THREE.Vector3(); // world angular velocity
    const w2 = (2 * hw) ** 2, l2 = (2 * hl) ** 2, h2 = (2 * hh) ** 2;
    this.Ib = new THREE.Vector3((mass / 12) * (h2 + l2), (mass / 12) * (w2 + l2) * 0.85, (mass / 12) * (w2 + h2));
    this.pts = [];
    for (const sx of [-1, 1]) for (const sy of [-1, 1]) for (const sz of [-1, 1]) this.pts.push(new THREE.Vector3(sx * hw, sy * hh, sz * hl));
    for (const sz of [-1, 0, 1]) this.pts.push(new THREE.Vector3(0, hh, sz * hl * 0.6)); // roof centre (so it never rests on the glass)
    this.minX = -RAIL_X + 0.7;
    this.maxX = -MEDIAN_HALF - 0.5;
    this.sleep = 0;
    this.asleep = false;
    this.events = [];
    this.lin = 0.0; // extra horizontal drag while grounded (1/s)
  }

  setYaw(yaw) {
    this.q.setFromEuler(new THREE.Euler(0, yaw, 0, 'YXZ'));
  }

  _invI(out, v) {
    // world-space I^-1 * v   (R diag(1/Ib) R^T v)
    _m.setFromMatrix4(new THREE.Matrix4().makeRotationFromQuaternion(this.q));
    const e = _m.elements; // column-major
    const lx = e[0] * v.x + e[1] * v.y + e[2] * v.z, ly = e[3] * v.x + e[4] * v.y + e[5] * v.z, lz = e[6] * v.x + e[7] * v.y + e[8] * v.z;
    const ax = lx / this.Ib.x, ay = ly / this.Ib.y, az = lz / this.Ib.z;
    return out.set(e[0] * ax + e[3] * ay + e[6] * az, e[1] * ax + e[4] * ay + e[7] * az, e[2] * ax + e[5] * ay + e[8] * az);
  }

  // one contact against a plane with unit normal n and signed distance d (>0 = clear)
  _contact(r, d, nx, ny, nz, mu) {
    const pen = -d;
    _vp.crossVectors(this.w, r).add(this.v);
    const vn = _vp.x * nx + _vp.y * ny + _vp.z * nz;
    // spring-damper in acceleration units per contact (4 nominal contacts share the weight)
    let a = 2600 * pen - (vn < 0 ? 36 : 14) * vn;
    if (a < 0) a = 0;
    const Fn = (this.m / 4) * a;
    _F.set(nx, ny, nz).multiplyScalar(Fn);
    // friction
    const tx = _vp.x - vn * nx, ty = _vp.y - vn * ny, tz = _vp.z - vn * nz;
    const tl = Math.hypot(tx, ty, tz);
    if (tl > 1e-5) {
      const f = Math.min(mu * Fn, (this.m / 4) * 30 * tl); // saturating: stiction at low speed
      _F.x -= (tx / tl) * f; _F.y -= (ty / tl) * f; _F.z -= (tz / tl) * f;
    }
    this.v.addScaledVector(_F, H / this.m);
    _t.crossVectors(r, _F);
    this._invI(_w, _t);
    this.w.addScaledVector(_w, H);
    return { Fn, vn, tl };
  }

  step(dt, outEvents) {
    this.events.length = 0;
    if (this.asleep) return this.events;
    let n = Math.max(1, Math.round(dt / H));
    n = Math.min(n, 24);
    let maxFn = 0, scrape = 0, worstVn = 0, wx = 0, wz = 0;
    for (let i = 0; i < n; i++) {
      this.v.y -= G * H;
      this.p.addScaledVector(this.v, H);
      // integrate rotation
      const wl = this.w.length();
      if (wl > 1e-6) {
        _q.setFromAxisAngle(_r.copy(this.w).multiplyScalar(1 / wl), wl * H);
        this.q.premultiply(_q).normalize();
      }
      const grounded0 = this.p.y < this.hl + this.hh + 0.4;
      if (!grounded0) continue;
      for (const lp of this.pts) {
        _r.copy(lp).applyQuaternion(this.q);
        const wy = this.p.y + _r.y;
        const up = _r.y > 0 ? 1 : 0;
        const mu = lp.y > 0 ? 0.38 : 0.75; // sliding on the roof/side panels vs on tyres
        if (wy < 0) {
          const c = this._contact(_r, wy, 0, 1, 0, mu);
          if (c.Fn > maxFn) maxFn = c.Fn;
          if (c.vn < worstVn) worstVn = c.vn;
          if (lp.y > 0 || up) scrape = Math.max(scrape, c.tl);
          wx = this.p.x + _r.x; wz = this.p.z + _r.z;
        }
        const wxp = this.p.x + _r.x;
        if (wxp < this.minX) this._contact(_r, wxp - this.minX, 1, 0, 0, 0.25);
        else if (wxp > this.maxX) this._contact(_r, this.maxX - wxp, -1, 0, 0, 0.25);
      }
      if (this.p.y < this.hl + this.hh + 0.4 && this.p.y < 1.4) {
        // rolling drag when on the ground (tyres/panels dragging, gravel)
        const k = Math.exp(-this.lin * H);
        this.v.x *= k; this.v.z *= k;
        this.w.multiplyScalar(Math.exp(-0.55 * H));
      }
    }
    const sp = this.v.length();
    if (maxFn > 0 && worstVn < -2.5) this.events.push({ type: 'bounce', x: wx, y: 0.2, z: wz, s: -worstVn, v: sp });
    else if (scrape > 3 && this.p.y < 1.3) this.events.push({ type: 'slide', x: this.p.x, y: 0.1, z: this.p.z, v: scrape, roof: this._up() < 0.5 });
    if (sp < 0.12 && this.w.length() < 0.12 && this.p.y < this.hl + 0.1) {
      this.sleep += dt;
      if (this.sleep > 0.5) this.asleep = true;
    } else this.sleep = 0;
    return this.events;
  }

  _up() {
    return _r.set(0, 1, 0).applyQuaternion(this.q).y;
  }

  // YXZ euler matching the game's root(Ry) * pivot(Rx Rz) convention
  euler(out = new THREE.Euler()) {
    return out.setFromQuaternion(this.q, 'YXZ');
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Traffic wreck track: deterministic from the shared wreck event (id seeds the dice). Returns sampled poses at 60 Hz.
// The sim is nudged to land at the same rest position the shared traffic sim assumes (restX/restZ), so the
// obstacle the cars brake for is where the wreck visibly ends up.
const STEP60 = 1 / 60;
export function simulateWreck(w, cw, cl, ch, restX, restZ) {
  const rng = seedRng(String(w.id));
  const imp = w.imp != null ? w.imp : w.flip ? 30 : w.fire ? 36 : 16;
  const body = new RigidCar(cw / 2, cl / 2, ch / 2, ch > 2 ? 9000 : 1400);
  body.lin = 1.25;
  body.p.set(w.x, ch / 2 + 0.05, w.z);
  body.setYaw(w.yaw || 0);
  const big = ch > 2.2; // buses/trucks: heavy, they slew and topple rather than cartwheel
  const air = Math.max(0, Math.min(1, (imp - 14) / 26)) * (big ? 0.2 : 1);
  body.v.set(w.vx, air * (2.5 + rng() * 4.5) + 0.4, w.vz);
  const roll = Math.sign(w.flip || (rng() < 0.5 ? -1 : 1)) * (Math.abs(w.flip || 0) * 1.5 + air * (2 + rng() * 5)) * (big ? 0.4 : 1);
  body.w.set((rng() - 0.5) * air * 3, w.spin * 1.2, 0); // pitch, yaw
  // roll about the car's long axis (local Z axis in world)
  const lz = new THREE.Vector3(0, 0, 1).applyQuaternion(body.q);
  body.w.addScaledVector(lz, roll);
  const samples = [];
  const events = [];
  const tMax = 7;
  let t = 0, prev = 0;
  while (t < tMax) {
    const ev = body.step(STEP60);
    t += STEP60;
    const e = body.euler();
    samples.push(body.p.x, body.p.y, body.p.z, body.q.x, body.q.y, body.q.z, body.q.w);
    for (const x of ev) if (t - prev > 0.12 || x.type === 'bounce') {
      events.push({ t, ...x });
      prev = t;
    }
    if (body.asleep) break;
  }
  const n = samples.length / 7;
  // settle onto the nearest stable face (flat / side / roof) over the last 0.5 s and land on the shared rest spot
  const endQ = new THREE.Quaternion(samples[(n - 1) * 7 + 3], samples[(n - 1) * 7 + 4], samples[(n - 1) * 7 + 5], samples[(n - 1) * 7 + 6]);
  const dx = restX - samples[(n - 1) * 7], dz = restZ - samples[(n - 1) * 7 + 2];
  return { samples, n, dur: n * STEP60, events, ox: dx, oz: dz, endQ, hh: ch / 2, hw: cw / 2, imp, air: air > 0.35 };
}

// pose at time t (s since the crash): writes {x,y,z, q}
const _qa = new THREE.Quaternion(), _qb = new THREE.Quaternion();
export function sampleWreck(tr, t, out) {
  const f = Math.max(0, t / STEP60);
  const i = Math.min(tr.n - 1, Math.floor(f)), j = Math.min(tr.n - 1, i + 1), a = Math.min(1, f - i);
  const S = tr.samples;
  const I = i * 7, J = j * 7;
  out.x = S[I] + (S[J] - S[I]) * a;
  out.y = S[I + 1] + (S[J + 1] - S[I + 1]) * a;
  out.z = S[I + 2] + (S[J + 2] - S[I + 2]) * a;
  _qa.set(S[I + 3], S[I + 4], S[I + 5], S[I + 6]);
  _qb.set(S[J + 3], S[J + 4], S[J + 5], S[J + 6]);
  out.q = (out.q || new THREE.Quaternion()).copy(_qa).slerp(_qb, a);
  // blend the horizontal offset in so the wreck ends where the shared sim expects it
  const s = Math.min(1, t / Math.max(0.5, tr.dur));
  const k = s * s * (3 - 2 * s);
  out.x += tr.ox * k;
  out.z += tr.oz * k;
  out.moving = t < tr.dur;
  return out;
}
