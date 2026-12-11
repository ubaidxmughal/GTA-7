// [people] Ambient life beyond the fence: villagers walking and chatting, a street dog, men riding horses on the
// farm tracks. Cosmetic and client-local, deterministic per 100 m cell (same cells every race), never closer than
// RAIL_X + 7 m to the road centre line so nobody is ever on the carriageway.
import * as THREE from 'three';
import { RAIL_X } from './config.js';
import { hash3 } from './rng.js';
import { glbAsset, animator } from './models.js';
import { makeDog, DOG_COLORS } from './vehicles.js';
import { createPerson, pickKind, mountRider, hasKind, peopleReady } from './people.js';

const CELL = 100;
const AHEAD = 170, BEHIND = 40;
const COARSE = typeof matchMedia !== 'undefined' && matchMedia('(pointer: coarse)').matches;
const FAR = COARSE ? 90 : 130; // persons beyond this stay hidden (people.js tick)
const WALK = 1.25; // m/s, the walk clip plays at 1 m/s

export class Ambient {
  constructor(scene) {
    this.scene = scene;
    this.cells = new Map();
    this.seed = 91;
    this.horsePool = [];
    this._t = 0;
  }

  clear() {
    for (const k of [...this.cells.keys()]) this._drop(k);
  }

  _drop(k) {
    const e = this.cells.get(k);
    if (!e) return;
    for (const p of e.persons) p.release();
    if (e.horse) this.horsePool.push(e.horse);
    if (e.dog) e.dog.root.parent?.remove(e.dog.root);
    this.scene.remove(e.group);
    this.cells.delete(k);
  }

  // cell k covers route metres [k*100, k*100+100)
  _make(k) {
    const s = this.seed;
    const h = (n) => hash3(s, k, n);
    const r = h(1);
    if (r > 0.52) return null;
    const side = h(2) < 0.5 ? -1 : 1;
    const e = { k, persons: [], horse: null, dog: null, group: new THREE.Group(), side, v: 0, span: 0, p0: 0, ph: h(3), x: 0 };
    e.p0 = k * CELL + 8 + h(4) * 80;
    e.group.rotation.order = 'YXZ';
    const mk = (role, gender, clip, n, extra = {}) => {
      const kind = pickKind({ role, gender, seed: Math.floor(h(n) * 1e6) });
      const p = kind && createPerson({ kind, clip, seed: Math.floor(h(n + 50) * 1e6) });
      if (!p) return null;
      p.userData.cull = FAR;
      p.userData.animRange = FAR;
      return Object.assign(p, extra);
    };
    if (r < 0.26) {
      // villagers walking along the field edge
      e.x = side * (RAIL_X + 8 + h(5) * 26);
      e.v = WALK * (0.65 + h(6) * 0.3);
      e.span = 25 + h(7) * 45;
      const n = 1 + (h(8) < 0.45 ? 1 : 0) + (h(9) < 0.2 ? 1 : 0);
      for (let i = 0; i < n; i++) {
        const p = mk('pedestrian', i && h(10 + i) < 0.5 ? 'f' : 'm', 'walk', 20 + i);
        if (!p) continue;
        p.position.set(i * 1.1 * (i % 2 ? 1 : -1), 0, i * 0.7);
        p.mixer.timeScale = e.v;
        e.group.add(p);
        e.persons.push(p);
      }
      if (h(13) < 0.35) {
        e.dog = makeDog(DOG_COLORS[Math.floor(h(14) * DOG_COLORS.length)]);
        e.dog.root.position.set(1.4, 0, 1.6);
        e.group.add(e.dog.root);
      }
    } else if (r < 0.38) {
      // a few men chatting by the field
      e.x = side * (RAIL_X + 10 + h(5) * 30);
      e.v = 0;
      const n = 2 + (h(8) < 0.4 ? 1 : 0);
      for (let i = 0; i < n; i++) {
        const p = mk('pedestrian', 'm', 'stand_idle', 20 + i);
        if (!p) continue;
        const a = (i / n) * Math.PI * 2;
        p.position.set(Math.sin(a) * 0.9, 0, Math.cos(a) * 0.9);
        p.rotation.y = a + Math.PI; // facing the middle
        e.group.add(p);
        e.persons.push(p);
      }
    } else {
      // a man riding a horse along a farm track
      if (!hasKind('man_sk_white')) return null;
      const horse = this.horsePool.pop() || glbAsset('horse');
      if (!horse) return null;
      e.horse = horse;
      e.anim = horse.anim ||= animator(horse);
      e.x = side * (RAIL_X + 9 + h(5) * 14);
      e.v = 1.4;
      e.span = 60 + h(7) * 80;
      const rider = mountRider(horse.scene, { seed: Math.floor(h(30) * 1e6), saddle: [0, 1.5, 0.05], clip: 'ride' });
      if (rider) {
        rider.userData.cull = FAR;
        rider.userData.animRange = FAR;
        rider.mixer.timeScale = 0.55;
        e.persons.push(rider);
      }
      e.group.add(horse.scene);
    }
    this.scene.add(e.group);
    return e;
  }

  update(t, camZ, dt, world) {
    if (!peopleReady()) return;
    const pc = -camZ;
    const kLo = Math.floor((pc - BEHIND) / CELL), kHi = Math.floor((pc + AHEAD) / CELL);
    for (const k of [...this.cells.keys()]) if (k < kLo - 1 || k > kHi + 1) this._drop(k);
    for (let k = kLo; k <= kHi; k++) {
      if (this.cells.has(k)) continue;
      const e = this._make(k);
      this.cells.set(k, e || { group: new THREE.Group(), persons: [], empty: true });
    }
    const T = world?.terrain?.loaded ? world.terrain : null;
    for (const [, e] of this.cells) {
      if (e.empty) continue;
      let p = e.p0, yaw = 0;
      if (e.span) {
        const L = e.span, sct = (e.v * t + e.ph * 2 * L) % (2 * L);
        const u = sct < L ? sct : 2 * L - sct;
        p = e.p0 + u;
        yaw = sct < L ? 0 : Math.PI;
      } else yaw = (e.ph - 0.5) * 2;
      const z = -p;
      e.group.position.set(e.x, T ? T.heightAt(z, e.x) : 0, z);
      e.group.rotation.y = e.span ? yaw : 0;
      if (e.dog) e.dog.root.rotation.y = 0;
      const near = Math.abs(z - camZ) < 60;
      if (e.anim) {
        e.anim.speed(e.v);
        if (Math.abs(z - camZ) < FAR) e.anim.update(dt);
      }
      if (e.dog?.anim) {
        e.dog.anim.speed(0.47);
        if (near) e.dog.anim.update(dt);
      }
    }
  }
}
