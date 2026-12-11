// The local player's vehicle: arcade-sim driving, gearbox, bike lean/wheelies, and crash physics.
import { seatVehicle, unseatVehicle } from './people.js'; // [people]
import * as THREE from 'three';
import { PLAYER_VEHICLES, PLAYER_MIN_X, PLAYER_MAX_X, RAIL_X, MEDIAN_HALF, clamp } from './config.js';
import { makeVehicle, makeRider } from './vehicles.js';
import { tunedSpec, applyLooks, showLooks } from './tuning.js';
import { RigidCar } from './crashsim.js'; // [damage]
import { applyBeam, flatTexture } from './headlight.js'; // [integrate]
import { rollWheels, steerAngle } from './wheels.js'; // [wheels]
import { BikeRider } from './bikerider.js'; // [bikes]

// [free] x where the player leaves / rejoins lane-mode driving at a service area (the hard shoulder edge is -16.5)
const FREE_ENTER_X = -21.5, FREE_EXIT_X = -20.5; // past the 4.2 m deceleration lane (x -16.5..-20.7)

const GEARS = { car: [0, 0.17, 0.32, 0.47, 0.62, 0.8, 1.02], bike: [0, 0.2, 0.38, 0.56, 0.76, 1.02] };

// Rider sits in a pivot at chest height so it tumbles naturally when thrown
export function createRiderPivot(view, sport, color) {
  const pivot = new THREE.Group();
  const model = makeRider(sport, color); // box rider: fallback until the rigged people have loaded
  model.position.y = -1.2;
  pivot.add(model);
  pivot.position.y = 1.2;
  view.model.add(pivot);
  // [bikes] real rigged rider with a helmet, hands on the grips and feet on the pegs (bikerider.js)
  const rider = new BikeRider(pivot, sport ? 'bike1000' : 'bike70', (view.type?.length || 0) * 97 + 13, color);
  rider.setBox(model);
  view.rider = rider;
  pivot.userData.rider = rider;
  view.tick = (dt, speed, st) => {
    const steer = st && st.vx != null ? clamp(st.vx / 5, -1, 1) : clamp(-(st?.lean || 0) * 2, -1, 1);
    rider.update(dt, steer, speed || 0);
  };
  return pivot;
}

export class Player {
  // tune: the garage upgrades for this vehicle (tuning.js) — changes physics and looks
  constructor(scene, key, color, tune) {
    this.scene = scene;
    this.key = PLAYER_VEHICLES[key] ? key : 'corolla';
    this.spec = tunedSpec(this.key, tune);
    this.color = color;
    this.isBike = this.spec.kind === 'bike';
    this.isHorse = this.spec.kind === 'horse'; // [horse]
    this.view = makeVehicle(this.spec.model, color, { hd: true }); // [cars] high-detail copy of the player's own car
    applyLooks(this.view, this.key, tune, color);
    scene.add(this.view.root);
    this.hw = this.view.w / 2;
    this.hl = this.view.l / 2;
    if (!this.isBike) seatVehicle(this.view, this.spec.model, 4242 + (this.view.type?.length || 0), { player: true, passengers: false }); // [people]
    if (this.isBike) this.riderPivot = createRiderPivot(this.view, this.spec.model === 'bike1000', color);
    else if (this.isHorse) this.riderPivot = this.view.riderPivot; // [horse]
    this.spot = new THREE.SpotLight(0xfff1d6, 0, 180, 0.42, 0.55, 1.0);
    this.spot.position.set(0, 1.0, -this.hl);
    this.spotTarget = new THREE.Object3D();
    this.spotTarget.position.set(0, 0, -40);
    this.view.root.add(this.spot, this.spotTarget);
    this.spot.target = this.spotTarget;
    if (this.isHorse) { // [horse] no headlight on a horse: soft overhead moon/ambient fill on horse + rider instead of a beam ahead
      this.spot.color.set(0xc8d4ff); this.spot.angle = 0.75; this.spot.penumbra = 1; this.spot.distance = 16;
      this.spot.position.set(0, 7.5, 2.5); this.spotTarget.position.set(0, 0, -1.5);
      this.spot.map = flatTexture(); // [integrate] same light setup as the headlight cookie (no shader recompiles)
    } else applyBeam(this.spot, this.spotTarget); // [integrate] dipped-beam pattern (headlight.js)
    this.events = [];
    this.crashes = 0;
    this.reset(-8.1, 0);
  }

  dispose() {
    unseatVehicle(this.view); // [people]
    this.scene.remove(this.view.root);
    if (this.riderPivot && this.riderPivot.parent) this.riderPivot.parent.remove(this.riderPivot);
    this.view.rider?.dispose(); // [bikes]
  }

  reset(x, z) {
    this.x = x;
    this.z = z;
    this.speed = 0;
    this.vx = 0;
    this.accel = 0;
    this.yaw = this.lean = this.pitch = 0;
    this.free = false; // [free] true = free driving (real steering, reverse) inside a service area
    this.sv = 0; // [free] signed speed in free mode (negative = reversing)
    this.crashed = false;
    this.rb = null; // [damage]
    showLooks(this.view, true);
    this.ghost = 0;
    this.nitro = 0.5;
    this.nitroOn = false;
    this.braking = false;
    this.scrape = 0;
    this.rumble = 0;
    this.onShoulder = false;
    this.gear = 1;
    this.rpm = 0.15;
    this._attachRider();
    this.apply();
  }

  update(dt, inp, cx) {
    this.events.length = 0;
    if (this.crashed) return this._crashUpdate(dt);
    if (this.ghost > 0) this.ghost -= dt;
    const s = this.spec;
    const nitroOn = inp.nitro && this.nitro > 0.02 && inp.throttle > 0 && this.speed > 5;
    this.nitro = nitroOn ? Math.max(0, this.nitro - dt * s.nitroDrain) : Math.min(1, this.nitro + dt * s.nitroRegen);
    this.nitroOn = nitroOn;
    // [damage] a battered car loses top speed, pick-up and tracks crooked
    const dm = this.dmg || 0, dmTop = 1 - 0.34 * Math.pow(dm, 1.3), dmAcc = 1 - 0.42 * dm;
    const top = s.top * dmTop * (nitroOn ? s.nitroTop : 1);
    // [free] service areas: leave lane-mode once off the carriageway, come back when rejoining it pointing forward
    const inArea = this.freeZone ? this.freeZone(this.z) : false;
    if (this.alwaysFree) { if (!this.free) this._enterFree(); } // [city] free roam: real steering everywhere
    else if (!this.free && inArea && this.x < FREE_ENTER_X) this._enterFree();
    else if (this.free && (!inArea || (this.x > FREE_EXIT_X && this.sv > 2 && Math.abs(this.yaw) < 0.3))) this._exitFree();
    if (this.free) return this._freeUpdate(dt, inp, top, nitroOn, dmAcc);
    const v = this.speed;
    let a = 0;
    if (inp.throttle > 0) a += s.accel * dmAcc * (nitroOn ? s.nitroBoost : 1) * Math.max(0, 1 - Math.pow(v / top, 2.2)) * inp.throttle;
    if (v > top) a -= (v - top) * 0.6;
    a -= 0.25 + v * v * 0.00012;
    if (this.slopeAt) a -= 9.81 * this.slopeAt(this.z) * (v > 0.3 || inp.throttle > 0 ? 1 : 0); // [elev] uphill slows, downhill pulls
    if (inp.brake > 0) a -= s.brake * inp.brake;
    this.speed = Math.max(0, v + a * dt);
    this.accel = a;

    const grip = s.handling;
    const latMax = (3.2 + Math.min(this.speed, 45) * 0.16) * grip;
    const tgt = inp.steer * latMax * Math.min(1, this.speed / 6);
    this.vx += (tgt - this.vx) * Math.min(1, dt * 7 * grip);
    if (dm > 0.25) this.vx += (this.dmgPull || 1) * (dm - 0.25) * Math.min(1, this.speed / 25) * 2.4 * dt; // [damage] bent steering pulls to one side
    this.x += (this.vx - cx * this.speed * this.speed * 2.2) * dt;
    this.z -= this.speed * dt;

    let minX = PLAYER_MIN_X + this.hw, maxX = PLAYER_MAX_X - this.hw;
    const rl = this.limitX && this.limitX(this.x, this.z, this.hw); // [rest] service-area slip roads widen the drivable x-range
    if (rl) (minX = rl[0]), (maxX = rl[1]);
    this.scrape = 0;
    if (this.x < minX) {
      this.x = minX;
      this.scrape = -1;
      if (this.vx < 0) this.vx *= -0.25;
    } else if (this.x > maxX) {
      this.x = maxX;
      this.scrape = 1;
      if (this.vx > 0) this.vx *= -0.25;
    }
    if (this.scrape) this.speed *= Math.exp(-dt * 0.8);
    this.rumble = Math.abs(this.x + 14.1) < 0.4 + this.hw ? 1 : 0;
    this.onShoulder = this.x < -13.6;

    this.yaw = -Math.atan2(this.vx, Math.max(this.speed, 4)) * 0.9;
    const leanT = this.isHorse ? clamp(-this.vx * 0.028, -0.14, 0.14) : this.isBike ? clamp(-this.vx * 0.075, -0.6, 0.6) : clamp(this.vx * 0.012, -0.06, 0.06);
    this.lean += (leanT - this.lean) * Math.min(1, dt * 8);
    let pitchT = 0;
    if (inp.brake > 0 && this.speed > 5) pitchT = this.isBike ? -0.04 : -0.025;
    else if (inp.throttle > 0 && a > 2) pitchT = this.isBike && nitroOn ? 0.16 : 0.015;
    this.pitch += (pitchT - this.pitch) * Math.min(1, dt * 5);
    this.braking = inp.brake > 0 && this.speed > 6;
    this.reversing = false;
    this._tail(dt, inp, dm);
  }

  // gearbox, rpm, pose, wheels: shared by lane mode and free mode
  _tail(dt, inp, dm) {
    const s = this.spec;
    const G = this.isBike ? GEARS.bike : GEARS.car;
    const f = this.speed / s.top;
    let g = 1;
    while (g < G.length - 1 && f > G[g]) g++;
    this.gear = g;
    this.rpm = this.speed < 0.5 ? (inp.throttle ? 0.45 : 0.15) : clamp(0.25 + (0.75 * (f - G[g - 1])) / (G[g] - G[g - 1]), 0.2, 1.05);
    this.apply();
    this.view.tick?.(dt, this.speed, this); // [horse] gait animation + rider
    rollWheels(this.view, this.free ? this.sv : this.speed, dt, steerAngle(inp.steer, this.speed), dm > 0.45 ? (this.dmgPull || 1) * Math.min(1, (dm - 0.45) * 2) : 0); // [wheels]
  }

  // [free] ------------------------------------------------------------ free driving in service areas
  _enterFree() {
    this.free = true;
    this.sv = this.speed;
    this.yaw = -Math.atan2(this.vx, Math.max(this.speed, 4));
  }
  _exitFree() {
    this.free = false;
    const sp = Math.max(0, this.sv);
    this.speed = sp * Math.cos(this.yaw);
    this.vx = -Math.sin(this.yaw) * sp;
    this.sv = 0;
  }
  // kinematic bicycle model: real heading, turning circle, reverse gear, kerbs and buildings stop you
  _freeUpdate(dt, inp, top, nitroOn, dmAcc) {
    const s = this.spec, dm = this.dmg || 0;
    let v = this.sv, a = 0;
    const REV_MAX = this.isHorse ? 2.5 : 5.5;
    const fwd = v > 0.3 || (v >= -0.3 && inp.throttle > 0);
    if (inp.throttle > 0) {
      if (v < -0.3) a += s.brake * inp.throttle; // throttle while reversing = brake first
      else a += s.accel * dmAcc * (nitroOn ? s.nitroBoost : 1) * Math.max(0, 1 - Math.pow(Math.max(0, v) / top, 2.2)) * inp.throttle;
    }
    // stopped: keep holding brake for half a second to engage reverse (never when the game holds the car: pump, police)
    this.revT = inp.brake > 0 && !inp.hold && v <= 0.3 ? (this.revT || 0) + dt : 0;
    if (inp.brake > 0) {
      if (v > 0.3) a -= s.brake * inp.brake;
      else if (this.revT > 0.5 || v < -0.3) a -= s.accel * 0.6 * inp.brake * Math.max(0, 1 - Math.pow(-v / REV_MAX, 2));
      else if (v > 0) a -= s.brake * inp.brake;
    }
    a -= Math.sign(v) * (0.25 + v * v * 0.00012);
    if (this.slopeAt) a -= 9.81 * this.slopeAt(this.z) * Math.cos(this.yaw); // [elev] (service areas are level: slope ~ road's)
    if (!inp.throttle && !inp.brake && Math.abs(v) < 0.4) (v = 0), (a = 0);
    v += a * dt;
    if (fwd && v < 0 && !(inp.brake > 0)) v = 0; // coasting never turns into reversing
    if (v < 0 && v > -0.3 && !(this.revT > 0.5)) v = 0; // braking to a stop stops (no creep back)
    this.accel = a;
    // steering: big lock at walking pace, little at speed (stable on the slip road)
    const wb = this.isBike || this.isHorse ? 1.4 : Math.max(2.2, this.hl * 1.25);
    const lock = (this.isHorse ? 0.9 : 0.62) / (1 + Math.abs(v) / 9);
    const delta = clamp(inp.steer, -1, 1) * lock;
    const oyaw = this.yaw, ox = this.x, oz = this.z;
    let yaw = oyaw - (v * Math.tan(delta) / wb) * dt;
    yaw = Math.atan2(Math.sin(yaw), Math.cos(yaw));
    const dx = -Math.sin(yaw) * v * dt, dz = -Math.cos(yaw) * v * dt;
    // stay on the pavement (kerbs / grass edges / buildings act as walls): full move, else slide along the
    // kerb on one axis, else turn on the spot without moving, else don't move at all
    this.scrape = 0;
    const tries = [[yaw, dx, dz], [yaw, dx, 0], [yaw, 0, dz], [oyaw, dx, dz], [oyaw, dx, 0], [oyaw, 0, dz], [yaw, 0, 0]];
    let ok = !this.onPave;
    if (!ok) {
      for (let i = 0; i < tries.length && !ok; i++) {
        const [ty, tx, tz] = tries[i];
        this.yaw = ty; this.x = ox + tx; this.z = oz + tz;
        ok = this._cornersOk();
        if (ok && i) { this.scrape = Math.sign(inp.steer) || 1; v *= 0.9; }
      }
    } else (this.yaw = yaw), (this.x = ox + dx), (this.z = oz + dz);
    if (!ok) { // wedged: stay put and bounce back a little
      this.yaw = oyaw; this.x = ox; this.z = oz;
      this.scrape = Math.sign(inp.steer) || 1;
      v *= -0.15;
    }
    this.sv = v;
    this.speed = Math.abs(v);
    this.vx = -Math.sin(this.yaw) * v;
    this.reversing = v < -0.3;
    this.rumble = 0;
    this.onShoulder = false;
    const leanT = this.isBike ? clamp(delta * v * 0.05, -0.5, 0.5) : this.isHorse ? clamp(delta * v * 0.02, -0.12, 0.12) : clamp(-delta * v * 0.004, -0.05, 0.05);
    this.lean += (leanT - this.lean) * Math.min(1, dt * 8);
    let pitchT = 0;
    if (inp.brake > 0 && v > 3) pitchT = this.isBike ? -0.04 : -0.025;
    else if (inp.throttle > 0 && a > 2) pitchT = 0.015;
    this.pitch += (pitchT - this.pitch) * Math.min(1, dt * 5);
    this.braking = (inp.brake > 0 && v > 0.3) || (inp.throttle > 0 && v < -0.3);
    this._tail(dt, inp, dm);
  }
  _cornersOk() {
    const c = Math.cos(this.yaw), sn = Math.sin(this.yaw), hw = this.hw * 0.92, hl = this.hl * 0.92;
    for (const [lx, lz] of [[-hw, -hl], [hw, -hl], [-hw, hl], [hw, hl]]) {
      const x = this.x + lx * c + lz * sn, z = this.z - lx * sn + lz * c;
      if (!this.onPave(x, z)) return false;
    }
    return true;
  }

  apply() {
    const v = this.view;
    v.root.position.set(this.x, 0, this.z);
    v.root.rotation.set(0, this.yaw, 0);
    v.pivot.rotation.set(this.pitch, 0, this.lean);
    v.shadow.position.y = 0.035;
    v.root.visible = this.ghost > 0 ? Math.floor(this.ghost * 10) % 2 === 0 : true;
  }

  // side: which way the player is thrown (+1 → +x)
  crash(impact, side) {
    if (this.crashed) return;
    this.crashed = true;
    this.crashT = 0;
    this.crashes++;
    const v = this.speed;
    const k = Math.min(1.5, impact / 20 + 0.2);
    this.cp = new THREE.Vector3(this.x, this.view.h / 2, this.z);
    const yaw0 = this.yaw; // [damage]
    this.cv = new THREE.Vector3(this.vx * 0.6 + side * (2 + impact * 0.12), 2.5 + impact * 0.16 + Math.random() * 2, -v * 0.5);
    this.cr = new THREE.Vector3(this.pitch, this.yaw, this.lean);
    if (this.isHorse) {
      // [horse] the horse stumbles and rolls onto its side (cosmetic); the rider is thrown below
      this.cv.y = 2 + impact * 0.07;
      this.cv.multiplyScalar(0.8);
      this.cv.y = Math.max(this.cv.y, 2);
    }
    this.cw = new THREE.Vector3((Math.random() * 2 - 1) * 6 * k, (Math.random() * 2 - 1) * 5 * k, (Math.random() * 2 - 1 + side * 0.8) * 8 * k);
    if (this.isHorse) this.cw.set(0, this.cw.y * 0.15, (side || 1) * (4.5 + Math.random() * 2));
    if (this.isBike || this.isHorse) {
      if (this.isBike) this.cw.multiplyScalar(1.3);
      this.riderPivot.userData.thrown = true;
      this.scene.attach(this.riderPivot);
      this.rp = this.riderPivot.position;
      this.rr = new THREE.Vector3(this.riderPivot.rotation.x, this.riderPivot.rotation.y, this.riderPivot.rotation.z);
      this.rv = new THREE.Vector3(this.vx * 0.5 + side * 1.5, 4 + impact * 0.1, -v * 0.72);
      this.rw = new THREE.Vector3((Math.random() * 2 - 1) * 9, (Math.random() * 2 - 1) * 3, (Math.random() * 2 - 1) * 7);
    }
    if (!this.isBike && !this.isHorse) { // [damage] [horse] real rigid-body tumble for cars (crashsim.js)
      const rb = (this.rb = new RigidCar(this.hw * 0.96, this.hl * 0.96, this.view.h / 2, this.view.h > 2 ? 6000 : 1400));
      rb.lin = 0.9;
      rb.p.copy(this.cp);
      rb.setYaw(yaw0);
      const air = Math.min(1, Math.max(0, (impact - 8) / 24));
      rb.v.set(this.vx * 0.6 + side * (1.5 + impact * 0.1), 1.0 + air * (1.8 + Math.random() * 2.6), -v * (0.55 + 0.2 * Math.random()));
      rb.w.set((Math.random() - 0.5) * (1 + air * 4), (Math.random() - 0.5) * (3 + air * 5) + side * 0.8, -side * (1.2 + air * (3 + Math.random() * 5)) + (Math.random() - 0.5) * 2);
    }
    this.speed = 0;
    this.vx = 0;
    this.nitroOn = false;
    this.braking = false;
    showLooks(this.view, false);
  }

  _body(p, v, r, w, dt, ground, settle) {
    v.y -= 24 * dt;
    p.addScaledVector(v, dt);
    r.addScaledVector(w, dt);
    let hit = 0;
    if (p.y < ground) {
      p.y = ground;
      if (v.y < -3) {
        hit = -v.y;
        v.y *= -0.3;
        w.multiplyScalar(0.7);
      } else v.y = 0;
      const fr = Math.exp(-2.6 * dt);
      v.x *= fr;
      v.z *= fr;
      w.multiplyScalar(Math.exp(-2.2 * dt));
      if (settle && v.length() < 4) {
        const q = Math.min(1, dt * 3);
        r.x += (Math.round(r.x / Math.PI) * Math.PI - r.x) * q;
        r.z += (Math.round(r.z / (Math.PI / 2)) * (Math.PI / 2) - r.z) * q;
      }
    }
    const minX = -RAIL_X + 0.6, maxX = -MEDIAN_HALF - 0.4;
    if (p.x < minX) {
      p.x = minX;
      v.x = Math.abs(v.x) * 0.4;
      hit = Math.max(hit, 3.5);
    } else if (p.x > maxX) {
      p.x = maxX;
      v.x = -Math.abs(v.x) * 0.4;
      hit = Math.max(hit, 3.5);
    }
    return hit;
  }

  _crashUpdate(dt) {
    this.crashT += dt;
    const ground = this.isBike ? 0.3 : this.isHorse ? 0.45 : this.view.h * 0.42;
    let hit;
    if (this.rb) { // [damage] rigid-body crash
      for (const ev of this.rb.step(Math.min(dt, 0.05))) this.events.push(ev);
      this.cp.copy(this.rb.p);
      this.cv.copy(this.rb.v);
      const e = this.rb.euler();
      this.cr.set(e.x, e.y, e.z);
      hit = 0;
    } else hit = this._body(this.cp, this.cv, this.cr, this.cw, dt, ground, true);
    if (this.rb) { /* events already queued by the rigid body */ } else if (hit > 3) this.events.push({ type: 'bounce', x: this.cp.x, y: 0.2, z: this.cp.z, s: hit, v: this.cv.length() });
    else if (this.cp.y <= ground + 0.01 && this.cv.length() > 4) this.events.push({ type: 'slide', x: this.cp.x, y: 0.1, z: this.cp.z, v: this.cv.length() });
    const v = this.view;
    v.root.position.set(this.cp.x, this.cp.y - v.h / 2, this.cp.z);
    v.root.rotation.set(0, this.cr.y, 0);
    v.pivot.rotation.set(this.cr.x, 0, this.cr.z);
    v.shadow.position.y = 0.035 - (this.cp.y - v.h / 2);
    v.root.visible = true;
    this.view.tick?.(dt, 0, { crashed: true }); // [horse]
    rollWheels(this.view, null, dt, 0, this.dmg > 0.45 ? this.dmgPull || 1 : 0); // [wheels] freewheeling while it tumbles
    if (this.isBike || this.isHorse) {
      const h2 = this._body(this.rp, this.rv, this.rr, this.rw, dt, 0.3, false);
      if (h2 > 3) this.events.push({ type: 'thud', x: this.rp.x, y: 0.3, z: this.rp.z, s: h2 });
      if (this.rp.y <= 0.31) {
        const q = Math.min(1, dt * 2);
        this.rr.x += (-Math.PI / 2 - this.rr.x) * q * 0.3;
      }
      this.riderPivot.rotation.set(this.rr.x, this.rr.y, this.rr.z);
    }
  }

  get crashPos() {
    return this.cp;
  }

  respawn(x, z, speed) {
    this.crashed = false;
    this.x = x;
    this.z = z;
    this.speed = speed;
    this.vx = 0;
    this.yaw = this.lean = this.pitch = 0;
    this.ghost = 2.5;
    this.rb = null; // [damage]
    showLooks(this.view, true);
    this._attachRider();
    this.apply();
  }

  _attachRider() {
    if (!this.riderPivot) return;
    if (this.isHorse) {
      this.riderPivot.userData.thrown = false;
      return this.view.resetRider(); // [horse]
    }
    if (this.riderPivot.parent !== this.view.model) this.view.model.add(this.riderPivot);
    this.riderPivot.position.set(0, 1.2, 0);
    this.riderPivot.rotation.set(0, 0, 0);
  }

  // [x, y, z, yaw, pitch, roll, speed, flags, rx, ry, rz, rrx, rrz]
  state(finished) {
    const flags = (this.crashed ? 1 : 0) | (this.nitroOn ? 2 : 0) | (this.braking ? 4 : 0) | (this.ghost > 0 ? 8 : 0) | (finished ? 16 : 0);
    if (this.crashed) {
      const r = this.riderPivot ? [this.rp.x, this.rp.y, this.rp.z, this.rr.x, this.rr.z] : [0, 0, 0, 0, 0];
      return [this.cp.x, this.cp.y, this.cp.z, this.cr.y, this.cr.x, this.cr.z, 0, flags, ...r];
    }
    return [this.x, 0, this.z, this.yaw, this.pitch, this.lean, this.speed, flags, 0, 0, 0, 0, 0];
  }
}
