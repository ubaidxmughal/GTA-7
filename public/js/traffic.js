// Realistic, deterministic traffic.
//  • Every AI vehicle is simulated with IDM car-following (keeps distance, brakes, brake lights)
//    and MOBIL lane changing (indicators, overtakes on the right, keeps left, trucks stay left).
//  • Cars join from on-ramps and leave at interchanges. Wrecks become obstacles: traffic queues
//    behind them and squeezes past in the free lanes.
//  • The sim uses only + - * / and sqrt on a fixed 20 Hz step, seeded identically for every
//    player, so all clients compute the SAME traffic. Late crash messages are handled by
//    rewinding to a snapshot and replaying.
//  • Donkey carts / tangas on the hard shoulder, stray dogs crossing, and oncoming traffic are
//    closed-form (also deterministic).
import { setPlateSeed } from './plates.js'; // [plates]
import { hash3 } from './rng.js';
import { KM, LANE_X, ONC_X, LANE_SPEED, MEDIAN_HALF, RAIL_X, PLACES, SALT_LIMIT } from './config.js';
import { MODELS, makeVehicle, makeCart, makeDog, DOG_COLORS, paintVehicle, charVehicle } from './vehicles.js';
import * as THREE from 'three';
import { bend } from './bend.js';
import { seatVehicle, seatCart, unseatVehicle } from './people.js'; // [people]
import { resetDamage, crumpleWreck } from './damage.js'; // [damage]
import { dmgfx } from './damagefx.js'; // [damage]
import { simulateWreck, sampleWreck } from './crashsim.js'; // [damage]
import { rollWheels } from './wheels.js'; // [wheels]
const _P = {}; // [damage]
const _E = new THREE.Euler(); // [damage]

export const DT = 0.05;
const STEP_MS = 50;
const B = 45;
const KEEP_LEFT = 0.25, THRESH = 0.3, BSAFE = 3.0;
const LC_CLEAR = 0.7; // [traffic] lane-change progress after which a car no longer blocks the lane it left
const WRECK_LIFE = 55;
const DENSITY = { light: 0.2, normal: 0.33, heavy: 0.5 };
const EMPTY = [];

// width, length, desired speed range (m/s), max accel, time headway, highest lane allowed
const SPEC = {
  mehran: { w: 1.4, l: 3.3, v: [21, 28], a: 1.3, T: 1.4, max: 2 },
  alto: { w: 1.48, l: 3.4, v: [22, 29], a: 1.4, T: 1.4, max: 2 },
  cultus: { w: 1.6, l: 3.7, v: [23, 30], a: 1.5, T: 1.3, max: 2 },
  corolla: { w: 1.78, l: 4.6, v: [25, 33], a: 1.8, T: 1.2, max: 2 },
  civic: { w: 1.8, l: 4.65, v: [27, 36], a: 2.0, T: 1.1, max: 2 },
  city: { w: 1.7, l: 4.45, v: [25, 32], a: 1.7, T: 1.2, max: 2 },
  police: { w: 1.78, l: 4.6, v: [30, 34], a: 2.0, T: 1.3, max: 2 },
  fortuner: { w: 1.86, l: 4.8, v: [27, 34], a: 1.8, T: 1.2, max: 2 },
  landcruiser: { w: 1.98, l: 4.98, v: [29, 37], a: 2.0, T: 1.1, max: 2 },
  hilux: { w: 1.84, l: 5.3, v: [22, 29], a: 1.4, T: 1.4, max: 1 },
  bolan: { w: 1.4, l: 3.35, v: [18, 24], a: 1.1, T: 1.5, max: 1 },
  hiace: { w: 1.7, l: 4.85, v: [22, 28], a: 1.3, T: 1.4, max: 1 },
  coach: { w: 2.5, l: 12, v: [24, 28], a: 1.0, T: 1.5, max: 1 },
  truck: { w: 2.5, l: 9.2, v: [16, 21], a: 0.7, T: 1.8, max: 1 },
  tanker: { w: 2.5, l: 10, v: [16, 20], a: 0.6, T: 1.9, max: 0 },
  tractor: { w: 2.3, l: 9.6, v: [7, 9], a: 0.6, T: 1.6, max: 0 },
};
const TYPES = Object.keys(SPEC);
const TI = Object.fromEntries(TYPES.map((t, i) => [t, i]));
const BIG = new Set(['truck', 'tanker', 'coach', 'tractor']);
const SALT_P0 = SALT_LIMIT.fromKm * KM, SALT_P1 = SALT_LIMIT.toKm * KM; // [road] P = game m along the route
const SALT_V_LIGHT = SALT_LIMIT.light / 3.6, SALT_V_HEAVY = SALT_LIMIT.heavy / 3.6;
const LANE_MIX = [
  [['truck', 16], ['tanker', 5], ['coach', 6], ['bolan', 8], ['mehran', 12], ['alto', 7], ['hiace', 7], ['hilux', 7], ['cultus', 5], ['tractor', 1.5]],
  [['corolla', 14], ['city', 10], ['civic', 7], ['mehran', 8], ['alto', 8], ['cultus', 8], ['hiace', 5], ['coach', 5], ['hilux', 6], ['fortuner', 6], ['police', 2], ['truck', 4]],
  [['civic', 14], ['corolla', 12], ['fortuner', 10], ['landcruiser', 8], ['city', 7], ['police', 2], ['cultus', 3]],
].map((list) => {
  const total = list.reduce((s, [, w]) => s + w, 0);
  let acc = 0;
  return list.map(([t, w]) => [t, (acc += w / total)]);
});
function pick(lane, r) {
  const list = LANE_MIX[lane];
  for (const [t, c] of list) if (r <= c) return t;
  return list[list.length - 1][0];
}
const laneX = (L) => (L === 3 ? -15.2 : LANE_X[L]);
const lerp = (a, b, t) => a + (b - a) * t;

export function dimsOf(type) {
  const s = SPEC[type];
  return s ? [s.w, s.l] : [1.8, 4.5];
}

// A wreck turns into a sim obstacle. Pure arithmetic → identical on every client.
export function wreckToEvent(w) {
  const k = 1.3;
  const [cw, cl] = dimsOf(w.type);
  const restX = w.x + w.vx / k;
  const p0 = -w.z, pR = -(w.z + w.vz / k);
  const lanes = [0, 1, 2].map((L) => Math.abs(LANE_X[L] - w.x) < cw / 2 + 1.5 || Math.abs(LANE_X[L] - restX) < cw / 2 + 1.5);
  return {
    id: w.id, by: w.by || 0, step: w.step, kill: w.kind === 'car' ? w.kill : -1, lanes,
    back: Math.min(p0, pR) - cl / 2, front: Math.max(p0, pR) + cl / 2, end: w.step + WRECK_LIFE * 20,
  };
}

// ====================================================================== simulation
class Sim {
  constructor(cap) {
    this.cap = cap;
    const F = () => new Float64Array(cap), I8 = () => new Int8Array(cap);
    this.P = F(); this.PP = F(); this.V = F(); this.ACC = F(); this.LCT = F(); this.COOL = F(); this.RS = F(); this.RX = F();
    this.LANE = I8(); this.FROM = I8(); this.ST = I8();
    this.TYPE = new Uint8Array(cap); this.COL = new Int32Array(cap);
    this.V0 = F(); this.A = F(); this.TH = F(); this.S0 = F(); this.SAB = F(); this.LEN = F(); this.WID = F(); this.POL = F();
    this.MAXL = I8();
    this.dyn = ['P', 'PP', 'V', 'ACC', 'LCT', 'COOL', 'RS', 'RX', 'LANE', 'FROM', 'ST'];
    this._moves = [];
    this.reset();
  }
  reset() {
    this.n = 0;
    this.step = 0;
    this.lists = [[], [], []];
    this.ramp = [];
    this.events = [];
    this.snaps = [];
    this._removed = null;
  }

  init({ seed, density, pStart, pEnd, wrap, ics }) {
    this.reset();
    this.seed = seed | 0;
    this.dens = DENSITY[density] ?? DENSITY.normal;
    this.pStart = pStart;
    this.pEnd = pEnd;
    this.wrap = !!wrap;
    this.ics = ics || [];
    for (let L = 0; L < 3; L++) {
      const k0 = Math.floor((pStart + 60) / B), k1 = Math.floor(pEnd / B);
      for (let k = k0; k <= k1; k++) {
        const cl = 0.55 + 0.9 * hash3(seed + 5, Math.floor(k / 12), L);
        if (hash3(seed, k, L) >= this.dens * cl) continue;
        const type = pick(L, hash3(seed + 17, k, L));
        const sp = SPEC[type];
        const p = k * B + hash3(seed + 31, k, L) * Math.max(0, B - sp.l - 7) + sp.l / 2;
        if (p < pStart + 60 || p > pEnd) continue;
        const i = this._spawn(type, hash3(seed + 47, k, L), hash3(seed + 61, k, L));
        if (i < 0) break;
        this.P[i] = this.PP[i] = p;
        this.LANE[i] = this.FROM[i] = L;
        this.ST[i] = 1;
        this.V[i] = Math.min(this.V0[i], LANE_SPEED[L]);
        this.lists[L].push(i);
      }
      this._sort(this.lists[L]);
    }
    this._snap();
  }

  _spawn(type, r1, r2) {
    if (this.n >= this.cap) return -1;
    const i = this.n++;
    const sp = SPEC[type];
    const cols = MODELS[type].colors;
    this.TYPE[i] = TI[type];
    this.COL[i] = cols[Math.floor(r1 * cols.length)];
    this.V0[i] = sp.v[0] + (sp.v[1] - sp.v[0]) * r2;
    this.A[i] = sp.a;
    this.TH[i] = sp.T;
    this.S0[i] = sp.l > 8 ? 3.5 : 2.5;
    this.SAB[i] = 2 * Math.sqrt(sp.a * 2.2);
    this.LEN[i] = sp.l;
    this.WID[i] = sp.w;
    this.MAXL[i] = sp.max;
    this.POL[i] = 0.1 + r1 * 0.5;
    this.LCT[i] = 1;
    this.COOL[i] = 0;
    this.ACC[i] = 0;
    this.RS[i] = 0;
    this.RX[i] = 0;
    return i;
  }

  _sort(list) {
    const P = this.P;
    for (let a = 1; a < list.length; a++) {
      const i = list[a], p = P[i];
      let b = a - 1;
      while (b >= 0 && (P[list[b]] < p || (P[list[b]] === p && list[b] > i))) {
        list[b + 1] = list[b];
        b--;
      }
      list[b + 1] = i;
    }
  }
  // first index in a lane list (sorted front→back) whose car is behind p
  _findPos(list, p) {
    let lo = 0, hi = list.length;
    while (lo < hi) {
      const m = (lo + hi) >> 1;
      if (this.P[list[m]] >= p) lo = m + 1;
      else hi = m;
    }
    return lo;
  }

  _idm(i, gap, vl) {
    // [road] Salt Range zone: 80 km/h for cars, 40 for heavy vehicles (same on every client: position + type only)
    let v0 = this.V0[i];
    const pz = this.P[i];
    if (pz > SALT_P0 && pz < SALT_P1) { const cap = BIG.has(TYPES[this.TYPE[i]]) ? SALT_V_HEAVY : SALT_V_LIGHT; if (cap < v0) v0 = cap; }
    const v = this.V[i], r = v / v0, r2 = r * r;
    const free = 1 - r2 * r2;
    if (gap === Infinity) return this.A[i] * free;
    const s = gap > 0.2 ? gap : 0.2;
    let ss = this.S0[i] + v * this.TH[i] + (v * (v - vl)) / this.SAB[i];
    if (ss < 0) ss = 0;
    const q = ss / s;
    const a = this.A[i] * (free - q * q);
    return a < -9 ? -9 : a;
  }

  _lead(L, l, i, obs) {
    const P = this.P;
    let g = Infinity, vl = 0;
    if (l >= 0) {
      g = P[l] - P[i] - (this.LEN[l] + this.LEN[i]) * 0.5;
      vl = this.V[l];
    }
    for (let k = 0; k < obs.length; k++) {
      const o = obs[k];
      if (!o.lanes[L] || o.back <= P[i]) continue;
      const og = o.back - P[i] - this.LEN[i] * 0.5;
      if (og < g) {
        g = og;
        vl = 0;
      }
    }
    this._g = g;
    this._vl = vl;
  }

  // [traffic] closer leader among cars still leaving lane L (sets this._g / this._vl like _lead)
  _leadChg(L, i, chg) {
    const P = this.P;
    for (let k = 0; k < chg.length; k++) {
      const c = chg[k];
      if (c === i || this.FROM[c] !== L || P[c] <= P[i]) continue;
      const g = P[c] - P[i] - (this.LEN[c] + this.LEN[i]) * 0.5;
      if (g < this._g) (this._g = g), (this._vl = this.V[c]);
    }
  }

  // [traffic] a car joining from the shoulder still follows the cars queued on that shoulder ahead of it
  _leadRamp(i) {
    const P = this.P;
    for (const o of this.ramp) {
      if ((this.ST[o] !== 2 && this.ST[o] !== 4) || this.RS[o] < 150 || P[o] <= P[i]) continue;
      const g = P[o] - P[i] - (this.LEN[o] + this.LEN[i]) * 0.5;
      if (g < this._g) (this._g = g), (this._vl = this.V[o]);
    }
  }

  _mobil(i, L, obs) {
    const P = this.P, LEN = this.LEN;
    const aCur = this.ACC[i];
    let best = THRESH, to = -1;
    for (let d = -1; d <= 1; d += 2) {
      const L2 = L + d;
      if (L2 < 0 || L2 > 2 || L2 > this.MAXL[i]) continue;
      let blocked = false;
      for (let k = 0; k < obs.length; k++) {
        const o = obs[k];
        if (o.lanes[L2] && o.back < P[i] + LEN[i] / 2 + 3 && o.front > P[i] - LEN[i] / 2 - 3) blocked = true;
      }
      const chg = this._chg || EMPTY;
      for (let k = 0; k < chg.length && !blocked; k++) {
        const c = chg[k];
        if (this.FROM[c] === L2 && Math.abs(P[c] - P[i]) < (LEN[c] + LEN[i]) * 0.5 + 6) blocked = true; // still in that lane
        if (this.LANE[c] === L2 && Math.abs(P[c] - P[i]) < (LEN[c] + LEN[i]) * 0.5 + 6) blocked = true; // just moving into it
      }
      if (blocked) continue;
      const l2 = this.lists[L2];
      const k = this._findPos(l2, P[i]);
      const lead = k > 0 ? l2[k - 1] : -1, fol = k < l2.length ? l2[k] : -1;
      this._lead(L2, lead, i, obs);
      if (this._g < 3) continue;
      const aNew = this._idm(i, this._g, this._vl);
      let dF = 0;
      if (fol >= 0) {
        const gF = P[i] - P[fol] - (LEN[i] + LEN[fol]) * 0.5;
        if (gF < 3) continue;
        const aF = this._idm(fol, gF, this.V[i]);
        if (aF < -BSAFE) continue;
        dF = aF - this.ACC[fol];
      }
      const inc = aNew - aCur + this.POL[i] * dF + (d < 0 ? KEEP_LEFT : -0.05);
      if (inc > best) {
        best = inc;
        to = L2;
      }
    }
    return to;
  }

  _apply(ev) {
    const i = ev.kill;
    if (i < 0 || i >= this.n || !this.ST[i]) return;
    if (this.ST[i] === 1) {
      const l = this.lists[this.LANE[i]];
      const j = l.indexOf(i);
      if (j >= 0) l.splice(j, 1);
    } else {
      const j = this.ramp.indexOf(i);
      if (j >= 0) this.ramp.splice(j, 1);
    }
    this.ST[i] = 0;
  }

  stepOnce() {
    const s = this.step, P = this.P, V = this.V, LEN = this.LEN;
    if (this.events.length) for (const ev of this.events) if (ev.step === s) this._apply(ev);
    const obs = this.events.length ? this.events.filter((e) => s >= e.step && s < e.end) : EMPTY;

    // [traffic] cars part-way through a lane change still fill their old lane: the cars behind them there keep
    // following them until they are mostly across (before this the follower drove straight into them)
    const chg = this._chg || (this._chg = []);
    chg.length = 0;
    for (let L = 0; L < 3; L++) for (const i of this.lists[L]) if (this.LCT[i] < LC_CLEAR && this.FROM[i] !== L && this.FROM[i] < 3) chg.push(i);
    for (const i of this.ramp) if (this.ST[i] === 3 && this.RS[i] < 30) chg.push(i); // exiting: still across lane 0 (FROM = 0)
    for (let L = 0; L < 3; L++) {
      const list = this.lists[L];
      for (let j = 0; j < list.length; j++) {
        const i = list[j];
        this._lead(L, j > 0 ? list[j - 1] : -1, i, obs);
        if (chg.length) this._leadChg(L, i, chg);
        if (L === 0 && this.FROM[i] === 3 && this.LCT[i] < LC_CLEAR) this._leadRamp(i); // [traffic] still on the shoulder
        this.ACC[i] = this._idm(i, this._g, this._vl);
      }
    }

    const moves = this._moves;
    moves.length = 0;
    for (let L = 0; L < 3; L++) {
      const list = this.lists[L];
      for (let j = 0; j < list.length; j++) {
        const i = list[j];
        if ((i + s) % 20 !== 0 || this.LCT[i] < 1 || this.COOL[i] > 0) continue;
        const to = this._mobil(i, L, obs);
        if (to >= 0) moves.push(i, L, to);
      }
    }
    for (let m = 0; m < moves.length; m += 3) {
      const i = moves[m], L = moves[m + 1], to = moves[m + 2];
      const l2 = this.lists[to];
      const k = this._findPos(l2, P[i]);
      const room = 3 + V[i] * 0.35; // [traffic] at least ~a third of a second of gap either side
      if (k > 0 && P[l2[k - 1]] - P[i] - (LEN[l2[k - 1]] + LEN[i]) / 2 < room) continue;
      if (k < l2.length && P[i] - P[l2[k]] - (LEN[i] + LEN[l2[k]]) / 2 < 3 + V[l2[k]] * 0.35) continue;
      const l1 = this.lists[L];
      l1.splice(l1.indexOf(i), 1);
      l2.splice(k, 0, i);
      this.FROM[i] = L;
      this.LANE[i] = to;
      this.LCT[i] = 0;
      this.COOL[i] = 4;
    }

    for (let L = 0; L < 3; L++) {
      const list = this.lists[L];
      for (let j = 0; j < list.length; j++) {
        const i = list[j];
        this.PP[i] = P[i];
        let v = V[i] + this.ACC[i] * DT;
        if (v < 0) v = 0;
        P[i] += (V[i] + v) * 0.5 * DT;
        V[i] = v;
        if (this.LCT[i] < 1) {
          const t = this.LCT[i] + DT / 3;
          this.LCT[i] = t > 1 ? 1 : t;
        }
        if (this.COOL[i] > 0) this.COOL[i] -= DT;
      }
    }

    if (!this.wrap) this._ramps(s);

    for (let L = 0; L < 3; L++) {
      const list = this.lists[L];
      while (list.length && P[list[0]] > this.pEnd) {
        const i = list.shift();
        if (this.wrap) {
          const last = list.length ? P[list[list.length - 1]] - LEN[list[list.length - 1]] - 20 : this.pStart;
          P[i] = this.PP[i] = Math.min(this.pStart, last);
          list.push(i);
        } else this.ST[i] = 0;
      }
      this._sort(list);
    }
    this.step++;
    if (this.step % 10 === 0) this._snap();
  }

  _ramps(s) {
    const P = this.P, V = this.V, LEN = this.LEN;
    const l0 = this.lists[0];
    // exits: some slow-lane cars take the exit
    for (let m = 0; m < this.ics.length; m++) {
      const pe = this.ics[m] - 220;
      for (let j = l0.length - 1; j >= 0; j--) {
        const i = l0[j];
        if (this.PP[i] < pe && P[i] >= pe && this.LCT[i] >= 1 && hash3(this.seed + 101, i, m) < 0.25) {
          l0.splice(j, 1);
          this.ST[i] = 3;
          this.FROM[i] = 0; // [traffic] lane-0 followers keep it as their leader while it slides out
          this.RX[i] = pe;
          this.RS[i] = P[i] - pe;
          this.ramp.push(i);
        }
      }
    }
    // ramp vehicles: exiting (3), entering (2), waiting on shoulder to merge (4)
    for (let q = this.ramp.length - 1; q >= 0; q--) {
      const i = this.ramp[q];
      this.PP[i] = P[i];
      if (this.ST[i] === 3) {
        if (V[i] > 16) V[i] -= 1.5 * DT;
        P[i] += V[i] * DT;
        this.RS[i] = P[i] - this.RX[i];
        if (this.RS[i] > 200) {
          this.ST[i] = 0;
          this.ramp.splice(q, 1);
        }
        continue;
      }
      let cap = this.RS[i] > 420 ? 3 : this.V0[i] < 24 ? this.V0[i] : 24;
      // [traffic] queue behind the car ahead on the same slip road / shoulder (they used to drive through each other)
      let gA = Infinity, vA = 0;
      for (let q2 = 0; q2 < this.ramp.length; q2++) {
        const o = this.ramp[q2];
        if (o === i || P[o] <= P[i]) continue;
        const onShoulder = this.RS[i] >= 150;
        if (this.ST[o] === 3) { if (!onShoulder || this.RS[o] >= 40) continue; } // an exiting car crossing the shoulder ahead
        else if ((this.ST[o] !== 2 && this.ST[o] !== 4) || (this.RX[o] !== this.RX[i] && !(onShoulder && this.RS[o] >= 150))) continue;
        const g = P[o] - P[i] - (LEN[o] + LEN[i]) * 0.5;
        if (g < gA) (gA = g), (vA = V[o]);
      }
      if (this.RS[i] >= 150) for (const o of this.lists[0]) { // cars that just pulled out of the queue are still on the shoulder
        if (this.FROM[o] !== 3 || this.LCT[o] >= LC_CLEAR || P[o] <= P[i]) continue;
        const g = P[o] - P[i] - (LEN[o] + LEN[i]) * 0.5;
        if (g < gA) (gA = g), (vA = V[o]);
      }
      if (gA < Infinity) {
        const want = 3 + V[i] * 1.2;
        if (gA < want) cap = Math.min(cap, gA < 1.5 ? Math.min(vA, gA > 0.5 ? gA : 0) : vA + (gA - 1.5) * 0.5);
      }
      V[i] = V[i] < cap ? Math.min(cap, V[i] + 1.5 * DT) : Math.max(cap, V[i] - 6 * DT);
      if (gA < Infinity && gA - V[i] * DT < 0.3) V[i] = gA > 0.3 ? (gA - 0.3) / DT : 0;
      P[i] += V[i] * DT;
      this.RS[i] = P[i] - this.RX[i];
      if (this.RS[i] >= 160) {
        const k = this._findPos(l0, P[i]);
        const lead = k > 0 ? l0[k - 1] : -1, fol = k < l0.length ? l0[k] : -1;
        let ok = true;
        if (lead >= 0 && P[lead] - P[i] - (LEN[lead] + LEN[i]) / 2 < Math.max(8, V[i] * 0.7)) ok = false;
        if (ok && fol >= 0) {
          const gF = P[i] - P[fol] - (LEN[i] + LEN[fol]) / 2;
          if (gF < Math.max(8, V[fol] * 0.8) || this._idm(fol, gF, V[i]) < -BSAFE) ok = false;
        }
        if (ok) {
          l0.splice(k, 0, i);
          this.ST[i] = 1;
          this.LANE[i] = 0;
          this.FROM[i] = 3;
          this.LCT[i] = 0;
          this.COOL[i] = 3;
          this.ramp.splice(q, 1);
        } else this.ST[i] = 4;
      }
    }
    // entries from on-ramps
    for (let m = 0; m < this.ics.length; m++) {
      if ((s + m * 13) % 40 !== 0) continue;
      if (hash3(this.seed + 200, m, s) > this.dens * 1.6) continue;
      const type = pick(1, hash3(this.seed + 211, m, s));
      const i = this._spawn(type, hash3(this.seed + 223, m, s), hash3(this.seed + 227, m, s));
      if (i < 0) continue;
      const p = this.ics[m] + 20;
      this.ST[i] = 2;
      this.RX[i] = p;
      this.P[i] = this.PP[i] = p;
      this.V[i] = 14;
      this.LANE[i] = 0;
      this.FROM[i] = 3;
      this.ramp.push(i);
    }
  }

  _snap() {
    const n = this.n;
    const s = { step: this.step, n, lists: this.lists.map((l) => l.slice()), ramp: this.ramp.slice() };
    for (const k of this.dyn) s[k] = this[k].slice(0, n);
    this.snaps.push(s);
    if (this.snaps.length > 40) this.snaps.shift();
  }
  _restore(s) {
    for (const k of this.dyn) this[k].set(s[k]);
    this.n = s.n;
    this.step = s.step;
    this.lists = s.lists.map((l) => l.slice());
    this.ramp = s.ramp.slice();
    this.snaps = this.snaps.filter((q) => q.step <= s.step);
  }

  addEvent(ev) {
    this._removed = null;
    if (this.events.some((e) => e.id === ev.id)) return false;
    const dup = ev.kill >= 0 ? this.events.find((e) => e.kill === ev.kill) : null;
    if (dup) {
      const wins = ev.step < dup.step || (ev.step === dup.step && ev.by < dup.by);
      if (!wins) return false;
      this.events.splice(this.events.indexOf(dup), 1);
      this._removed = dup;
    }
    this.events.push(ev);
    this.events.sort((a, b) => a.step - b.step || a.by - b.by || a.kill - b.kill);
    const from = Math.min(ev.step, dup ? dup.step : Infinity);
    if (from < this.step) {
      const target = this.step;
      let snap = null;
      for (let k = this.snaps.length - 1; k >= 0; k--) {
        if (this.snaps[k].step <= from) {
          snap = this.snaps[k];
          break;
        }
      }
      if (snap) {
        this._restore(snap);
        while (this.step < target) this.stepOnce();
      } else this._apply(ev);
    }
    return true;
  }
}

// ====================================================================== visuals
const CONE_GEO = new THREE.ConeGeometry(0.22, 0.75, 8).translate(0, 0.375, 0);
const CONE_MAT = bend(new THREE.MeshLambertMaterial({ color: 0xff6a00 }));
const CARTS = { donkey: { v: 3.0, w: 1.6, l: 4.4 }, tanga: { v: 4.5, w: 1.7, l: 5.2 } };
// real animated animals (models.js): only those this close ahead of the camera are re-posed every frame
const ANIM_RANGE = typeof matchMedia !== 'undefined' && matchMedia('(pointer: coarse)').matches ? 130 : 240;
const DOG_RUN = 18 / 4.4; // m/s, a dog's dash across three lanes (see _dogs)

export class Traffic {
  constructor(scene) {
    this.scene = scene;
    this.sim = new Sim(7000);
    this.views = new Map();
    this.onc = new Map();
    this.carts = new Map();
    this.dogs = new Map();
    this.wrecks = new Map();
    this.deadCarts = new Map();
    this.pool = {};
    this.cartPool = { donkey: [], tanga: [] };
    this.dogPool = [];
    this.near = [];
    this.exhaust = [];
    this.seed = 7;
    this.t = 0;
    this._seen = new Set();
  }

  get step() {
    return this.sim.step;
  }

  configure({ seed, density, fromKm, toKm, wrap }) {
    for (const a of this.views.values()) this._release(a);
    for (const a of this.onc.values()) this._release(a);
    for (const c of this.carts.values()) this._releaseCart(c);
    for (const d of this.dogs.values()) this._releaseDog(d);
    for (const w of this.wrecks.values()) this._removeWreckVis(w);
    this.views.clear();
    this.onc.clear();
    this.carts.clear();
    this.dogs.clear();
    this.wrecks.clear();
    this.deadCarts.clear();
    this.seed = seed | 0;
    this.wrap = !!wrap;
    this.pStart = fromKm * KM;
    const pEnd = toKm * KM + 400;
    const ics = PLACES.filter((p) => p.type === 'ic' && p.km * KM > this.pStart + 300 && p.km * KM < pEnd).map((p) => p.km * KM);
    this.sim.init({ seed: this.seed, density, pStart: wrap ? this.pStart - 300 : this.pStart, pEnd, wrap, ics });
  }

  // ---- views
  _getView(type, color, seed) {
    const pool = (this.pool[type] ||= []);
    const view = pool.pop() || makeVehicle(type, color);
    paintVehicle(view, color);
    setPlateSeed(view, seed ?? 0); // [plates]
    this.scene.add(view.root);
    return view;
  }
  _release(a) {
    unseatVehicle(a.view); // [people]
    resetDamage(a.view); // [damage]
    this.scene.remove(a.view.root);
    (this.pool[a.type] ||= []).push(a.view);
  }
  _releaseCart(c) {
    unseatVehicle(c.view); // [people]
    this.scene.remove(c.view.root);
    this.cartPool[c.type].push(c.view);
  }
  _releaseDog(d) {
    this.scene.remove(d.view.root);
    this.dogPool.push(d.view);
  }

  update(tMs, camZ, focusZ) {
    this.camZ = camZ; // [damage]
    const sim = this.sim;
    const target = Math.max(0, Math.floor(tMs / STEP_MS));
    let budget = 900;
    while (sim.step < target && budget-- > 0) sim.stepOnce();
    const alpha = sim.step >= target ? Math.min(1, Math.max(0, tMs / STEP_MS - target)) : 1;
    const t = Math.max(0, (tMs - STEP_MS) / 1000);
    this.adt = Math.min(0.1, Math.max(0, t - (this._animT ?? t))); // animation step (follows slow-motion, never rewinds)
    this._animT = t;
    this.camZ = camZ;
    this.t = t;
    const zMin = camZ - 980, zMax = camZ + 130, pMin = -zMax, pMax = -zMin;
    this.near.length = 0;
    this.exhaust.length = 0;
    const seen = this._seen;
    seen.clear();
    const P = sim.P, PP = sim.PP;
    for (let i = 0; i < sim.n; i++) {
      const st = sim.ST[i];
      if (!st) continue;
      const p = PP[i] + (P[i] - PP[i]) * alpha;
      if (p < pMin || p > pMax) continue;
      const z = -p;
      let x, yaw = 0, ind = 0;
      if (st === 1) {
        const u = sim.LCT[i];
        const xf = laneX(sim.FROM[i]), xt = laneX(sim.LANE[i]);
        if (u < 1) {
          const e = u * u * (3 - 2 * u);
          x = xf + (xt - xf) * e;
          yaw = -Math.atan2(((xt - xf) * 6 * u * (1 - u)) / 3, Math.max(3, sim.V[i]));
          ind = Math.sign(xt - xf);
        } else x = xt;
      } else if (st === 3) {
        const rs = sim.RS[i];
        if (rs < 40) {
          x = lerp(LANE_X[0], -18.5, rs / 40);
          yaw = Math.atan(6.8 / 40);
        } else {
          x = lerp(-18.5, -40, Math.min(1, (rs - 40) / 160));
          yaw = Math.atan(21.5 / 160);
        }
        ind = -1;
      } else {
        const rs = sim.RS[i];
        if (rs < 160) {
          x = lerp(-40, -18.5, rs / 160);
          yaw = -Math.atan(21.5 / 160);
        } else x = -15.2;
        ind = 1;
      }
      let a = this.views.get(i);
      if (!a) {
        const type = TYPES[sim.TYPE[i]];
        const sp = SPEC[type];
        a = { kind: 'car', i, type, color: sim.COL[i], hw: sp.w / 2, hl: sp.l / 2, big: BIG.has(type), view: this._getView(type, sim.COL[i], this.seed * 7 + i), cc: undefined };
        this.views.set(i, a);
        seatVehicle(a.view, type, hash3(this.seed, i, 7) * 1e6, {}); // [people]
      }
      a.view.root.position.set(x, 0, z);
      a.view.root.rotation.y = yaw;
      a.x = x;
      a.z = z;
      a.yaw = yaw;
      a.speed = sim.V[i];
      // [wheels] roll at the sim speed, front wheels lead a lane change (only near the camera: far copies are merged)
      if (z > camZ - 70 && z < camZ + 30) rollWheels(a.view, sim.V[i], this.adt, st === 1 && sim.LCT[i] < 1 ? -(laneX(sim.LANE[i]) - laneX(sim.FROM[i])) * (1 - 2 * sim.LCT[i]) * 0.045 : 0);
      a.lane = sim.LANE[i];
      a.brake = st === 1 && (sim.ACC[i] < -0.9 || sim.V[i] < 0.5);
      a.ind = ind;
      seen.add(i);
      if (Math.abs(z - focusZ) < 45) this.near.push(a);
      if (a.big && st === 1 && sim.ACC[i] > 0.12 && Math.abs(z - camZ) < 220) this.exhaust.push(a);
    }
    for (const [i, a] of this.views) {
      if (!seen.has(i)) {
        this._release(a);
        this.views.delete(i);
      }
    }
    this._oncoming(t, zMin, zMax);
    this._carts(t, pMin, pMax, focusZ);
    this._dogs(t, pMin, pMax, focusZ);
    this._wrecks(t, focusZ);
  }

  // Oncoming carriageway (visual only — there's a median barrier)
  _oncoming(t, zMin, zMax) {
    const seen = this._seen;
    seen.clear();
    const s = this.seed + 1013;
    for (let lane = 0; lane < 3; lane++) {
      const v = LANE_SPEED[lane];
      for (let k = Math.floor((zMin - v * t) / B) - 1, kEnd = Math.floor((zMax - v * t) / B); k <= kEnd; k++) {
        if (hash3(s, k, lane) >= this.sim.dens * (0.55 + 0.9 * hash3(s + 5, Math.floor(k / 12), lane))) continue;
        const type = pick(lane, hash3(s + 17, k, lane));
        const sp = SPEC[type];
        const z = k * B + hash3(s + 31, k, lane) * Math.max(0, B - sp.l - 7) + sp.l / 2 + v * t;
        if (z < zMin || z > zMax) continue;
        const key = k * 4 + lane;
        let a = this.onc.get(key);
        if (!a) {
          const cols = MODELS[type].colors;
          const color = cols[Math.floor(hash3(s + 47, k, lane) * cols.length)];
          a = { kind: 'onc', type, color, hw: sp.w / 2, hl: sp.l / 2, big: BIG.has(type), view: this._getView(type, color, this.seed * 13 + ((this._oncN = (this._oncN | 0) + 1) | 0)) };
          a.view.root.rotation.y = Math.PI;
          this.onc.set(key, a);
          seatVehicle(a.view, type, hash3(s + 3, k, lane) * 1e6, {}); // [people]
        }
        a.x = ONC_X[lane];
        a.z = z;
        a.view.root.position.set(a.x, 0, z);
        if (z > this.camZ - 70 && z < this.camZ + 30) rollWheels(a.view, v, this.adt); // [wheels]
        seen.add(key);
      }
    }
    for (const [key, a] of this.onc) {
      if (!seen.has(key)) {
        this._release(a);
        this.onc.delete(key);
      }
    }
  }

  // Donkey carts & tangas plodding along the hard shoulder
  _carts(t, pMin, pMax, focusZ) {
    const seen = this._seen;
    seen.clear();
    const s = this.seed + 300, CB = 260;
    for (let k = Math.floor((pMin - 5 * t) / CB) - 1, kEnd = Math.floor(pMax / CB); k <= kEnd; k++) {
      if (hash3(s, k, 0) > 0.42) continue;
      const type = hash3(s, k, 1) < 0.62 ? 'donkey' : 'tanga';
      const c = CARTS[type];
      const u = k * CB + hash3(s, k, 2) * 200;
      if (!this.wrap && u < this.pStart + 80) continue;
      const dead = this.deadCarts.get(k);
      const p = dead ? -dead.z : u + c.v * t;
      if (p < pMin || p > pMax) continue;
      let a = this.carts.get(k);
      if (!a) {
        const view = this.cartPool[type].pop() || makeCart(type);
        this.scene.add(view.root);
        a = { kind: 'cart', k, type, hw: c.w / 2, hl: c.l / 2, view, big: false, color: 0x7a5230 };
        this.carts.set(k, a);
        seatCart(view, type, hash3(s, k, 11) * 1e6); // [people]
      }
      a.x = dead ? dead.x : -15.0;
      a.z = -p;
      a.yaw = dead ? 0.4 : 0;
      a.speed = dead ? 0 : c.v;
      a.dead = !!dead;
      if (dead) unseatVehicle(a.view); // [people]
      a.view.root.position.set(a.x, 0, a.z);
      a.view.root.rotation.set(0, a.yaw, dead ? 1.35 : 0);
      a.view.root.position.y = dead ? 0.5 : 0;
      for (const leg of a.view.legs) leg.visible = !dead;
      if (a.view.anim) this._animate(a.view.anim, a.z, dead ? 0 : c.v, !dead);
      else if (!dead) a.view.animate(t * c.v * 2.6 + k);
      if (a.view.wheels && !dead) a.view.wheels.rotation.x = -((c.v * t) / 0.75) % (Math.PI * 2); // roll forwards (-Z)
      seen.add(k);
      if (Math.abs(a.z - focusZ) < 45) this.near.push(a);
    }
    for (const [k, a] of this.carts) {
      if (!seen.has(k)) {
        this._releaseCart(a);
        this.carts.delete(k);
      }
    }
  }

  // Stray dogs crossing the motorway (they wait in the median, then cross the other side)
  _dogs(t, pMin, pMax, focusZ) {
    const seen = this._seen;
    seen.clear();
    const s = this.seed + 400;
    for (let k = Math.floor(pMin / 100), kEnd = Math.floor(pMax / 100); k <= kEnd; k++) {
      if (hash3(s, k, 3) > 0.2) continue;
      if (!this.wrap && k * 100 < this.pStart + 400) continue;
      const z = -(k * 100 + 20 + hash3(s, k, 4) * 60);
      const period = 26 + hash3(s, k, 5) * 14;
      const ph = (t + hash3(s, k, 6) * period) % period;
      const half = period / 2;
      const back = ph >= half;
      const q = back ? ph - half : ph;
      let x, run = false;
      const RUN = 4.4;
      if (q < RUN) {
        x = -19.5 + (q / RUN) * 18;
        run = true;
      } else if (q < 7) x = -0.9 + Math.sin(q * 3) * 0.2;
      else if (q < 7 + RUN) {
        x = 1.5 + ((q - 7) / RUN) * 18;
        run = true;
      } else x = 21;
      if (back) x = -x;
      const dir = back ? -1 : 1;
      let a = this.dogs.get(k);
      if (!a) {
        const view = this.dogPool.pop() || makeDog(DOG_COLORS[Math.floor(hash3(s, k, 7) * DOG_COLORS.length)]);
        this.scene.add(view.root);
        a = { kind: 'dog', k, view, hw: 0.45, hl: 0.22, yaw: 0, speed: 0, big: false, type: 'dog', color: 0xc49a6c };
        this.dogs.set(k, a);
      }
      a.x = x;
      a.z = z + Math.sin(t * 0.7 + k) * 0.6;
      a.running = run;
      a.view.root.position.set(a.x, 0, a.z);
      if (a.view.anim) {
        // real dog: its own run / idle cycles; it looks around slowly while it waits in the median
        a.view.root.rotation.y = run ? -dir * Math.PI / 2 : -dir * Math.PI / 2 + Math.sin(t * 0.45 + k) * 0.6;
        this._animate(a.view.anim, a.z, run ? DOG_RUN : 0, true);
      } else {
        a.view.root.rotation.y = run ? -dir * Math.PI / 2 : -dir * Math.PI / 2 + Math.sin(t + k) * 0.8;
        a.view.root.position.y = run ? Math.abs(Math.sin(t * 14)) * 0.08 : 0;
        a.view.animate(t * 16, run ? 0.9 : 0.05);
      }
      seen.add(k);
      if (Math.abs(a.z - focusZ) < 45) this.near.push(a);
    }
    for (const [k, a] of this.dogs) {
      if (!seen.has(k)) {
        this._releaseDog(a);
        this.dogs.delete(k);
      }
    }
  }

  // gait follows ground speed; the mixer only runs for animals near the camera (far ones hold their pose)
  _animate(anim, z, v, live) {
    anim.speed(v);
    if (live && z < this.camZ + 15 && z > this.camZ - ANIM_RANGE) anim.update(this.adt);
  }

  // ---- wrecks
  // w: { id, by, kind:'car'|'cart', step, kill, k, type, color, x, z, yaw, vx, vz, spin, flip, fire }
  addWreck(w) {
    if (w.kind === 'cart') {
      if (this.deadCarts.has(w.k)) return null;
      this.deadCarts.set(w.k, { x: Math.max(-RAIL_X + 1.2, Math.min(-13, w.x + w.vx * 0.5)), z: w.z + w.vz * 0.4 });
      return { kind: 'cart' };
    }
    if (this.wrecks.has(w.id)) return null;
    const ev = wreckToEvent(w);
    const ok = this.sim.addEvent(ev);
    if (this.sim._removed) {
      const old = this.wrecks.get(this.sim._removed.id);
      if (old) this._removeWreckVis(old);
      this.wrecks.delete(this.sim._removed.id);
    }
    if (!ok) return null;
    const a = this.views.get(w.kill);
    if (a) {
      this._release(a);
      this.views.delete(w.kill);
    }
    const [cw, cl] = dimsOf(w.type);
    const view = makeVehicle(w.type, w.color);
    crumpleWreck(view, w.id, w.imp ?? (w.fire ? 36 : w.flip ? 30 : 18), w.fire); // [damage] dents + cracked glass; only burnt-out wrecks are charred
    if (w.fire) charVehicle(view, w.color);
    setPlateSeed(view, this.seed * 7 + (w.kill | 0)); // [plates]
    this.scene.add(view.root);
    const k = 1.3;
    const restZ = w.z + w.vz / k;
    const restX = Math.max(-RAIL_X + cw / 2, Math.min(-MEDIAN_HALF - cw / 2, w.x + w.vx / k));
    const police = makeVehicle('police', 0xf4f4f4);
    police.root.position.set(-15.2, 0, restZ + cl / 2 + 26);
    police.root.rotation.y = -0.08;
    police.beaconOn = 0;
    this.scene.add(police.root);
    const cones = new THREE.Group();
    for (let i = 0; i < 4; i++) {
      const m = new THREE.Mesh(CONE_GEO, CONE_MAT);
      m.position.set(restX + (i - 1.5) * 1.1, 0, restZ + cl / 2 + 6 + i * 2.5);
      cones.add(m);
    }
    this.scene.add(cones);
    const vis = {
      ...w, t0: w.step * DT, cw, cl, k, view, police, cones, big: BIG.has(w.type), pose: null,
      coll: { kind: 'wreck', type: w.type, color: w.color, hw: cw / 2, hl: cl / 2, x: w.x, z: w.z, yaw: w.yaw, speed: 0, big: BIG.has(w.type) },
    };
    // [damage] deterministic rigid-body tumble (same on every client), seeded by the shared wreck id
    vis.track = simulateWreck(w, view.w, view.l, view.h, restX, w.z + w.vz / k);
    vis.evI = 0;
    // [wheels] the wheels freewheel down from the crash speed; one front wheel is bent (seeded by the shared wreck id)
    if (view.wheels) view.wheels.v = Math.hypot(w.vx || 0, w.vz || 0);
    vis.bent = [...String(w.id)].reduce((h, c) => (h * 31 + c.charCodeAt(0)) | 0, 7) & 1 ? 1 : -1;
    this.wrecks.set(w.id, vis);
    this._poseWreck(vis, this.t);
    dmgfx.wreck(view, w, this.t - vis.t0); // [damage] panels torn off
    return vis;
  }

  _poseWreck(w, t) {
    const dt = Math.max(0, t - w.t0);
    if (w.track) { // [damage] rigid-body pose
      const P = sampleWreck(w.track, dt, _P), e = _E.setFromQuaternion(P.q, 'YXZ'), v = w.view;
      v.root.position.set(P.x, P.y - v.h / 2, P.z);
      v.root.rotation.set(0, e.y, 0);
      v.pivot.rotation.set(e.x, 0, e.z);
      v.shadow.position.y = 0.035 - v.root.position.y;
      w.pose = { x: P.x, y: v.root.position.y, z: P.z, yaw: e.y, dt, moving: P.moving && dt < 2.5 };
      w.coll.x = P.x;
      w.coll.z = P.z;
      w.coll.yaw = e.y;
      const ev = w.track.events;
      while (w.evI < ev.length && ev[w.evI].t <= dt) {
        const x = ev[w.evI++];
        if (dt - x.t < 0.4) dmgfx.crashEvent(x, this.camZ ?? P.z);
      }
      return;
    }
    const f = (1 - Math.exp(-w.k * dt)) / w.k;
    const fp = Math.min(1, dt / 0.9);
    const ease = 1 - (1 - fp) * (1 - fp);
    const x = Math.max(-RAIL_X + w.cw / 2, Math.min(-MEDIAN_HALF - w.cw / 2, w.x + w.vx * f));
    const z = w.z + w.vz * f;
    const yaw = w.yaw + w.spin * f;
    const y = w.flip ? Math.sin(Math.PI * fp) * 1.6 : 0;
    w.pose = { x, y, z, yaw, dt, moving: dt < 2.5 };
    w.view.root.position.set(x, y, z);
    w.view.root.rotation.y = yaw;
    w.view.pivot.rotation.z = w.flip * ease;
    w.view.shadow.position.y = 0.035 - y;
    w.coll.x = x;
    w.coll.z = z;
    w.coll.yaw = yaw;
  }

  _wrecks(t, focusZ) {
    for (const [id, w] of this.wrecks) {
      if (t - w.t0 > WRECK_LIFE || t < w.t0 - 5) {
        this._removeWreckVis(w);
        this.wrecks.delete(id);
        continue;
      }
      this._poseWreck(w, t);
      rollWheels(w.view, w.pose.moving ? null : 0, this.adt, 0, w.bent); // [wheels]
      w.police.beaconOn = Math.floor(t * 5) % 2;
      if (Math.abs(w.pose.z - focusZ) < 45) this.near.push(w.coll);
    }
  }

  _removeWreckVis(w) {
    resetDamage(w.view); // [damage]
    this.scene.remove(w.view.root);
    this.scene.remove(w.cones);
    this.scene.remove(w.police.root);
  }

  // Brake lights, indicators, tail/head lights at night, police beacons
  glow(glow, night, t) {
    const blink = Math.floor(t * 3) % 2 === 0;
    const beacon = Math.floor(t * 5) % 2;
    for (const a of this.views.values()) {
      const hw = a.hw * 0.72, y = a.big ? 1.05 : 0.85, zb = a.z + a.hl + 0.05;
      if (a.brake) {
        glow.add(a.x - hw, y, zb, 0.95, 1, 0.07, 0.04, 0.9); // [render] smaller halos: real bloom now adds the glow
        glow.add(a.x + hw, y, zb, 0.95, 1, 0.07, 0.04, 0.9);
      } else if (night > 0.01) {
        glow.add(a.x - hw, y, zb, 0.6, 1, 0.12, 0.08, night * 0.8);
        glow.add(a.x + hw, y, zb, 0.6, 1, 0.12, 0.08, night * 0.8);
      }
      if (a.ind && blink) {
        const sx = a.x + a.ind * (a.hw + 0.02);
        glow.add(sx, y, zb, 1.0, 1, 0.55, 0.05, 1);
        glow.add(sx, y - 0.05, a.z - a.hl - 0.05, 0.8, 1, 0.55, 0.05, 0.9);
      }
      if (a.view.beacons) {
        const b = a.view.beacons[beacon];
        glow.add(a.x + b[0], b[1], a.z + b[2], 1.6, beacon ? 0.2 : 1, beacon ? 0.4 : 0.15, beacon ? 1 : 0.1, 0.5 + night * 0.5);
      }
    }
    if (night > 0.01) {
      for (const a of this.onc.values()) {
        const hw = a.hw * 0.7, y = a.big ? 1.2 : 0.8;
        glow.add(a.x - hw, y, a.z + a.hl + 0.1, 1.5, 1, 0.95, 0.8, night * 0.8);
        glow.add(a.x + hw, y, a.z + a.hl + 0.1, 1.5, 1, 0.95, 0.8, night * 0.8);
      }
      for (const c of this.carts.values()) if (!c.dead) glow.add(c.x - 0.6, 0.8, c.z + c.hl, 0.5, 1, 0.5, 0.15, night * 0.8);
    }
    for (const w of this.wrecks.values()) {
      const p = w.police.root.position;
      const b = w.police.beacons[w.police.beaconOn];
      glow.add(p.x + b[0], b[1], p.z + b[2], 2.2, w.police.beaconOn ? 0.2 : 1, w.police.beaconOn ? 0.4 : 0.15, w.police.beaconOn ? 1 : 0.1, 0.6 + night * 0.4);
    }
  }
}
