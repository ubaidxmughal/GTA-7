// Accident & driving effects: sparks, fire, smoke, explosions, debris, glass, skid marks, light glows.
import * as THREE from 'three';
import { bend, pointMaterial } from './bend.js';

class Particles {
  constructor(scene, max, additive) {
    this.max = max;
    this.n = 0;
    this.pos = new Float32Array(max * 3);
    this.col = new Float32Array(max * 4);
    this.size = new Float32Array(max);
    this.vel = new Float32Array(max * 3);
    this.life = new Float32Array(max);
    this.age = new Float32Array(max);
    this.c0 = new Float32Array(max * 4);
    this.c1 = new Float32Array(max * 4);
    this.s0 = new Float32Array(max);
    this.s1 = new Float32Array(max);
    this.grav = new Float32Array(max);
    this.drag = new Float32Array(max);
    const g = new THREE.BufferGeometry();
    this.aPos = new THREE.BufferAttribute(this.pos, 3).setUsage(THREE.DynamicDrawUsage);
    this.aCol = new THREE.BufferAttribute(this.col, 4).setUsage(THREE.DynamicDrawUsage);
    this.aSize = new THREE.BufferAttribute(this.size, 1).setUsage(THREE.DynamicDrawUsage);
    g.setAttribute('position', this.aPos);
    g.setAttribute('acolor', this.aCol);
    g.setAttribute('asize', this.aSize);
    g.setDrawRange(0, 0);
    this.geo = g;
    this.points = new THREE.Points(g, pointMaterial(additive));
    this.points.frustumCulled = false;
    this.points.renderOrder = additive ? 3 : 2;
    scene.add(this.points);
  }

  emit(x, y, z, vx, vy, vz, life, s0, s1, c0, c1, grav = 0, drag = 0) {
    const i = this.n < this.max ? this.n++ : (Math.random() * this.max) | 0;
    this.pos[i * 3] = x; this.pos[i * 3 + 1] = y; this.pos[i * 3 + 2] = z;
    this.vel[i * 3] = vx; this.vel[i * 3 + 1] = vy; this.vel[i * 3 + 2] = vz;
    this.life[i] = life; this.age[i] = 0;
    this.s0[i] = s0; this.s1[i] = s1;
    for (let k = 0; k < 4; k++) {
      this.c0[i * 4 + k] = c0[k];
      this.c1[i * 4 + k] = c1[k];
    }
    this.grav[i] = grav;
    this.drag[i] = drag;
  }

  _copy(j, i) {
    for (let k = 0; k < 3; k++) {
      this.pos[i * 3 + k] = this.pos[j * 3 + k];
      this.vel[i * 3 + k] = this.vel[j * 3 + k];
    }
    for (let k = 0; k < 4; k++) {
      this.c0[i * 4 + k] = this.c0[j * 4 + k];
      this.c1[i * 4 + k] = this.c1[j * 4 + k];
    }
    this.life[i] = this.life[j]; this.age[i] = this.age[j];
    this.s0[i] = this.s0[j]; this.s1[i] = this.s1[j];
    this.grav[i] = this.grav[j]; this.drag[i] = this.drag[j];
  }

  update(dt) {
    for (let i = 0; i < this.n; ) {
      this.age[i] += dt;
      if (this.age[i] >= this.life[i]) {
        this.n--;
        if (i !== this.n) this._copy(this.n, i);
        continue;
      }
      const t = this.age[i] / this.life[i];
      const d = Math.exp(-this.drag[i] * dt);
      const i3 = i * 3;
      this.vel[i3] *= d;
      this.vel[i3 + 1] = this.vel[i3 + 1] * d + this.grav[i] * dt;
      this.vel[i3 + 2] *= d;
      this.pos[i3] += this.vel[i3] * dt;
      this.pos[i3 + 1] += this.vel[i3 + 1] * dt;
      this.pos[i3 + 2] += this.vel[i3 + 2] * dt;
      if (this.pos[i3 + 1] < 0.03 && this.grav[i] < 0) {
        this.pos[i3 + 1] = 0.03;
        this.vel[i3 + 1] *= -0.35;
        this.vel[i3] *= 0.6;
        this.vel[i3 + 2] *= 0.6;
      }
      this.size[i] = this.s0[i] + (this.s1[i] - this.s0[i]) * t;
      for (let k = 0; k < 4; k++) this.col[i * 4 + k] = this.c0[i * 4 + k] + (this.c1[i * 4 + k] - this.c0[i * 4 + k]) * t;
      i++;
    }
    this.aPos.needsUpdate = this.aCol.needsUpdate = this.aSize.needsUpdate = true;
    this.geo.setDrawRange(0, this.n);
  }
}

// Additive glow sprites rebuilt every frame (head/tail lights, cat-eyes, beacons, lamps)
export class Glow {
  constructor(scene, max = 2000) {
    this.max = max;
    this.n = 0;
    this.pos = new Float32Array(max * 3);
    this.col = new Float32Array(max * 4);
    this.size = new Float32Array(max);
    const g = new THREE.BufferGeometry();
    this.aPos = new THREE.BufferAttribute(this.pos, 3).setUsage(THREE.DynamicDrawUsage);
    this.aCol = new THREE.BufferAttribute(this.col, 4).setUsage(THREE.DynamicDrawUsage);
    this.aSize = new THREE.BufferAttribute(this.size, 1).setUsage(THREE.DynamicDrawUsage);
    g.setAttribute('position', this.aPos);
    g.setAttribute('acolor', this.aCol);
    g.setAttribute('asize', this.aSize);
    this.geo = g;
    this.points = new THREE.Points(g, pointMaterial(true));
    this.points.frustumCulled = false;
    this.points.renderOrder = 4;
    scene.add(this.points);
  }
  begin() {
    this.n = 0;
  }
  add(x, y, z, size, r, g, b, a) {
    if (this.n >= this.max || a <= 0.01) return;
    const i = this.n++;
    this.pos[i * 3] = x; this.pos[i * 3 + 1] = y; this.pos[i * 3 + 2] = z;
    this.col[i * 4] = r; this.col[i * 4 + 1] = g; this.col[i * 4 + 2] = b; this.col[i * 4 + 3] = a;
    this.size[i] = size;
  }
  end() {
    this.aPos.needsUpdate = this.aCol.needsUpdate = this.aSize.needsUpdate = true;
    this.geo.setDrawRange(0, this.n);
  }
}

const _m = new THREE.Matrix4(), _q = new THREE.Quaternion(), _e = new THREE.Euler(), _p = new THREE.Vector3(), _s = new THREE.Vector3(), _c = new THREE.Color();

class Debris {
  constructor(scene, max = 220) {
    this.max = max;
    this.items = [];
    this.mesh = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), bend(new THREE.MeshLambertMaterial({ color: 0xffffff })), max);
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.mesh.setColorAt(0, _c.set(0xffffff));
    this.mesh.count = 0;
    this.mesh.frustumCulled = false;
    scene.add(this.mesh);
  }
  spawn(x, y, z, vx, vy, vz, sx, sy, sz, color, life = 4) {
    if (this.items.length >= this.max) this.items.shift();
    this.items.push({
      p: new THREE.Vector3(x, y, z), v: new THREE.Vector3(vx, vy, vz),
      r: new THREE.Vector3(Math.random() * 6, Math.random() * 6, Math.random() * 6),
      w: new THREE.Vector3((Math.random() - 0.5) * 18, (Math.random() - 0.5) * 18, (Math.random() - 0.5) * 18),
      s: new THREE.Vector3(sx, sy, sz), color, life, age: 0,
    });
  }
  update(dt) {
    const it = this.items;
    for (let i = it.length - 1; i >= 0; i--) {
      const d = it[i];
      d.age += dt;
      if (d.age > d.life) {
        it.splice(i, 1);
        continue;
      }
      d.v.y -= 22 * dt;
      d.p.addScaledVector(d.v, dt);
      const ground = d.s.y * 0.5;
      if (d.p.y < ground) {
        d.p.y = ground;
        if (d.v.y < -2) d.v.y *= -0.35;
        else d.v.y = 0;
        d.v.x *= Math.exp(-4 * dt);
        d.v.z *= Math.exp(-4 * dt);
        d.w.multiplyScalar(Math.exp(-5 * dt));
      }
      d.r.addScaledVector(d.w, dt);
    }
    for (let i = 0; i < it.length; i++) {
      const d = it[i];
      const fade = Math.min(1, (d.life - d.age) / 0.6);
      _e.set(d.r.x, d.r.y, d.r.z);
      _q.setFromEuler(_e);
      _m.compose(d.p, _q, _s.copy(d.s).multiplyScalar(fade));
      this.mesh.setMatrixAt(i, _m);
      this.mesh.setColorAt(i, _c.set(d.color));
    }
    this.mesh.count = it.length;
    this.mesh.instanceMatrix.needsUpdate = true;
    if (this.mesh.instanceColor) this.mesh.instanceColor.needsUpdate = true;
  }
}

class Skids {
  constructor(scene, max = 700) {
    this.max = max;
    this.i = 0;
    const mat = bend(new THREE.MeshBasicMaterial({ color: 0x0b0b0b, transparent: true, opacity: 0.55, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 }));
    this.mesh = new THREE.InstancedMesh(new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2), mat, max);
    this.mesh.count = 0;
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 1;
    scene.add(this.mesh);
  }
  add(x1, z1, x2, z2, w) {
    const dx = x2 - x1, dz = z2 - z1;
    const len = Math.hypot(dx, dz);
    if (len < 0.05 || len > 6) return;
    _q.setFromAxisAngle(_p.set(0, 1, 0), Math.atan2(dx, dz));
    _m.compose(_p.set((x1 + x2) / 2, 0.025, (z1 + z2) / 2), _q, _s.set(w, 1, len + 0.05));
    this.mesh.setMatrixAt(this.i, _m);
    this.i = (this.i + 1) % this.max;
    this.mesh.count = Math.min(this.mesh.count + 1, this.max);
    this.mesh.instanceMatrix.needsUpdate = true;
  }
  clear() {
    this.mesh.count = 0;
    this.i = 0;
  }
}

const SPARK0 = [1, 0.95, 0.7, 1], SPARK1 = [1, 0.35, 0.05, 0];
const FIRE0 = [1, 0.75, 0.25, 0.9], FIRE1 = [0.7, 0.12, 0.02, 0];
const SMOKE0 = [0.12, 0.12, 0.12, 0.65], SMOKE1 = [0.35, 0.35, 0.36, 0];
const GSMOKE0 = [0.85, 0.85, 0.85, 0.35], GSMOKE1 = [0.8, 0.8, 0.8, 0];
const DUST0 = [0.65, 0.55, 0.4, 0.45], DUST1 = [0.6, 0.52, 0.4, 0];
const NITRO0 = [0.55, 0.75, 1, 0.9], NITRO1 = [0.9, 0.25, 0.9, 0];
const rnd = (a = 1) => (Math.random() * 2 - 1) * a;

export class Effects {
  constructor(scene) {
    this.scene = scene;
    this.sparks = new Particles(scene, 1800, true);
    this.fire = new Particles(scene, 1200, true);
    this.smoke = new Particles(scene, 1400, false);
    this.debris = new Debris(scene);
    this.skids = new Skids(scene);
    this.shake = 0;
    this.rings = [];
    const ringMat = new THREE.MeshBasicMaterial({ color: 0xffb060, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide });
    for (let i = 0; i < 4; i++) {
      const m = new THREE.Mesh(new THREE.RingGeometry(0.85, 1, 48).rotateX(-Math.PI / 2), bend(ringMat.clone()));
      m.visible = false;
      m.frustumCulled = false;
      scene.add(m);
      this.rings.push({ m, t: 1 });
    }
    this.flash = new THREE.PointLight(0xffa050, 0, 90, 1.4);
    scene.add(this.flash);
    this.flashT = 0;
  }

  sparkBurst(x, y, z, n, vx = 0, vz = 0, spread = 6) {
    for (let i = 0; i < n; i++) {
      this.sparks.emit(x + rnd(0.3), y + rnd(0.2), z + rnd(0.3), vx + rnd(spread), Math.random() * spread * 0.9 + 1, vz + rnd(spread),
        0.25 + Math.random() * 0.55, 0.16 + Math.random() * 0.12, 0.05, SPARK0, SPARK1, -14, 1.2);
    }
  }
  scrape(x, y, z, vz) {
    for (let i = 0; i < 3; i++) this.sparks.emit(x, y + Math.random() * 0.5, z, rnd(1.5), Math.random() * 2.5, vz * 0.5 + rnd(3), 0.2 + Math.random() * 0.35, 0.14, 0.04, SPARK0, SPARK1, -12, 1);
  }
  smokePuff(x, y, z, size = 1, dark = true, vz = 0) {
    this.smoke.emit(x + rnd(0.4), y, z + rnd(0.4), rnd(0.6), 1.6 + Math.random() * 1.6, vz + rnd(0.6),
      2.2 + Math.random() * 2, size, size * 5.5, dark ? SMOKE0 : GSMOKE0, dark ? SMOKE1 : GSMOKE1, 0.3, 0.5);
  }
  firePuff(x, y, z, scale = 1) {
    this.fire.emit(x + rnd(0.5 * scale), y + Math.random() * 0.3, z + rnd(0.5 * scale), rnd(0.4), 2 + Math.random() * 2.5, rnd(0.4),
      0.45 + Math.random() * 0.5, 1.1 * scale, 2.2 * scale, FIRE0, FIRE1, 1.5, 0.8);
  }
  tireSmoke(x, z, vz = 0, amt = 1) {
    this.smoke.emit(x + rnd(0.15), 0.25, z, rnd(0.8), 0.5 + Math.random(), vz * 0.3, 0.8 + Math.random() * 0.8, 0.5 * amt, 3 * amt, GSMOKE0, GSMOKE1, 0.4, 1.2);
  }
  dust(x, z, vz = 0) {
    this.smoke.emit(x + rnd(0.3), 0.2, z, rnd(1.2), 0.6 + Math.random() * 1.2, vz * 0.4, 0.9 + Math.random() * 0.7, 0.6, 3.2, DUST0, DUST1, 0, 1);
  }
  nitro(x, y, z, vz) {
    this.fire.emit(x + rnd(0.05), y + rnd(0.05), z, rnd(0.3), rnd(0.3), vz + 6 + Math.random() * 3, 0.12 + Math.random() * 0.1, 0.35, 0.1, NITRO0, NITRO1, 0, 0);
  }

  // Generic impact: sparks, body panels in the car's colour, glass, smoke
  impact(x, y, z, strength, color = 0x888888, vx = 0, vz = 0) {
    const s = Math.min(1.6, strength / 25);
    this.sparkBurst(x, y, z, Math.round(25 + 60 * s), vx * 0.5, vz * 0.5, 5 + 6 * s);
    const nd = Math.round(4 + 10 * s);
    for (let i = 0; i < nd; i++) {
      const big = Math.random() < 0.35;
      this.debris.spawn(x + rnd(0.6), y + 0.4 + Math.random() * 0.4, z + rnd(0.6),
        vx * 0.6 + rnd(5 + 4 * s), 3 + Math.random() * (5 + 6 * s), vz * 0.6 + rnd(5 + 4 * s),
        big ? 0.4 + Math.random() * 0.5 : 0.15 + Math.random() * 0.2, 0.04 + Math.random() * 0.06, big ? 0.3 + Math.random() * 0.5 : 0.15 + Math.random() * 0.15,
        Math.random() < 0.6 ? color : 0x1d1d1d, 5 + Math.random() * 3);
    }
    for (let i = 0; i < Math.round(10 + 18 * s); i++) {
      this.debris.spawn(x + rnd(0.5), y + 0.7, z + rnd(0.5), vx * 0.5 + rnd(6), 2 + Math.random() * 6, vz * 0.5 + rnd(6),
        0.06 + Math.random() * 0.07, 0.015, 0.06 + Math.random() * 0.07, 0xbfe6ff, 3 + Math.random() * 2);
    }
    if (s > 0.4 && Math.random() < 0.6) this.debris.spawn(x, y + 0.5, z, vx * 0.7 + rnd(4), 4 + Math.random() * 3, vz * 0.7 + rnd(3), 0.25, 0.6, 0.6, 0x151515, 6);
    for (let i = 0; i < 6 + 10 * s; i++) this.smokePuff(x, y + 0.5, z, 0.8 + s, false, vz * 0.2);
    this.shake = Math.max(this.shake, 0.25 + s * 0.6);
  }

  explosion(x, y, z, big = 1) {
    for (let i = 0; i < 90 * big; i++) {
      const a = Math.random() * Math.PI * 2, el = Math.random() * 1.2, sp = 6 + Math.random() * 14 * big;
      this.fire.emit(x, y + 1, z, Math.cos(a) * Math.cos(el) * sp, Math.sin(el) * sp + 2, Math.sin(a) * Math.cos(el) * sp,
        0.5 + Math.random() * 0.7, 2.5 * big, 5 * big, [1, 0.85, 0.45, 1], [0.6, 0.1, 0.02, 0], 2, 3.2);
    }
    for (let i = 0; i < 40 * big; i++) this.smokePuff(x + rnd(3), y + 2 + Math.random() * 3, z + rnd(3), 2.5 * big, true);
    this.sparkBurst(x, y + 1, z, 120, 0, 0, 16);
    for (let i = 0; i < 14; i++) this.debris.spawn(x, y + 1, z, rnd(14), 6 + Math.random() * 12, rnd(14), 0.3 + Math.random() * 0.6, 0.06, 0.3 + Math.random() * 0.6, Math.random() < 0.5 ? 0x222222 : 0x555555, 6);
    const r = this.rings.find((q) => q.t >= 1) || this.rings[0];
    r.t = 0;
    r.m.position.set(x, 0.3, z);
    r.m.visible = true;
    r.big = big;
    this.flash.position.set(x, 4, z);
    this.flash.intensity = 4000 * big;
    this.flashT = 1;
    this.shake = Math.max(this.shake, 1.2 * big);
  }

  update(dt) {
    this.sparks.update(dt);
    this.fire.update(dt);
    this.smoke.update(dt);
    this.debris.update(dt);
    for (const r of this.rings) {
      if (r.t >= 1) continue;
      r.t = Math.min(1, r.t + dt / 0.7);
      const s = 1 + r.t * 30 * (r.big || 1);
      r.m.scale.set(s, 1, s);
      r.m.material.opacity = (1 - r.t) * 0.9;
      if (r.t >= 1) r.m.visible = false;
    }
    if (this.flashT > 0) {
      this.flashT = Math.max(0, this.flashT - dt * 1.8);
      this.flash.intensity *= Math.exp(-dt * 5);
      if (this.flashT === 0) this.flash.intensity = 0;
    }
    this.shake *= Math.exp(-dt * 4);
  }
}
