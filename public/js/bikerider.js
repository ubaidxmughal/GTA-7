// [bikes] A real rigged rider on the motorbikes (replaces the box rider): seated with the 'ride' clip, hands on the
// grips and feet on the pegs by two-bone IK, a sporty tuck on the Hayabusa and an upright seat on the CD-70, the
// body leaning into turns, and a helmet (compulsory on the motorway). Falls back to the old box rider until the
// people models have loaded.
//
//   const r = new BikeRider(pivot, 'bike70' | 'bike1000', seed, color)  // pivot = createRiderPivot()'s group
//   r.update(dt, steer, speed)                                           // every frame (no-op while thrown)
import * as THREE from 'three';
import { createPerson, pickKind, peopleReady } from './people.js';
import { solveLimb } from './cockpitdriver.js';
import { bend } from './bend.js';

// rider fit per bike, in the bike's model frame (metres, +x right, -z forward, y up from the ground; measured on the
// Sketchfab models): seat = where the rider's backside sits, grip / peg = right-hand side (mirrored for the left),
// lean = forward lean of the upper body (rad), knee = how far out the knees go
export const BIKE_FIT = {
  bike70: { seat: [0, 0.87, 0.2], grip: [0.34, 1.06, -0.29], peg: [0.19, 0.33, 0.02], lean: 0.04, knee: 0.35 },
  bike1000: { seat: [0, 0.8, 0.24], grip: [0.29, 0.9, -0.46], peg: [0.2, 0.44, 0.3], lean: 0.85, knee: 0.55 },
};
const PIVOT_Y = 1.2; // createRiderPivot() puts the pivot at chest height (the crash code throws the pivot)

const _t = new THREE.Vector3(), _p = new THREE.Vector3(), _o = new THREE.Vector3(), _q = new THREE.Quaternion(), _wq = new THREE.Quaternion(), _pq = new THREE.Quaternion();
const _xAxis = new THREE.Vector3(1, 0, 0), _g = new THREE.Vector3();

let helmetGeo = null, visorGeo = null, chinGeo = null, rollGeo = null, padMat = null;
const helmetMats = new Map();
function helmetMat(hex) {
  let m = helmetMats.get(hex);
  if (!m) helmetMats.set(hex, (m = bend(new THREE.MeshStandardMaterial({ color: hex, roughness: 0.25, metalness: 0.1 }), null, 'helmet')));
  return m;
}
let visorMat = null;
function makeHelmet(hex) {
  // full-face helmet, sized to a real one (~26 cm wide, 30 cm front to back): shell, a dark visor across the eyes,
  // a chin bar under it and a padded neck roll. The face is at -z of the head bone (three.js sphere: phi 1.5pi = -z).
  helmetGeo ||= new THREE.SphereGeometry(0.128, 24, 18, 0, Math.PI * 2, 0, Math.PI * 0.78);
  visorGeo ||= new THREE.SphereGeometry(0.133, 20, 8, Math.PI * 1.5 - Math.PI * 0.3, Math.PI * 0.6, Math.PI * 0.4, Math.PI * 0.16);
  chinGeo ||= new THREE.SphereGeometry(0.131, 16, 6, Math.PI * 1.5 - Math.PI * 0.26, Math.PI * 0.52, Math.PI * 0.58, Math.PI * 0.18);
  rollGeo ||= new THREE.TorusGeometry(0.098, 0.022, 8, 20);
  visorMat ||= bend(new THREE.MeshStandardMaterial({ color: 0x15181c, roughness: 0.05, metalness: 0.6 }), null, 'helmet_visor');
  padMat ||= bend(new THREE.MeshStandardMaterial({ color: 0x1b1c1e, roughness: 0.85 }), null, 'helmet_visor');
  const g = new THREE.Group();
  const S = [1, 1.06, 1.14];
  const shell = new THREE.Mesh(helmetGeo, helmetMat(hex));
  const visor = new THREE.Mesh(visorGeo, visorMat);
  const chin = new THREE.Mesh(chinGeo, helmetMat(hex));
  for (const m of [shell, visor, chin]) m.scale.set(...S);
  const roll = new THREE.Mesh(rollGeo, padMat);
  roll.rotation.x = Math.PI / 2;
  roll.scale.set(1, 1.12, 1);
  roll.position.y = -0.088;
  g.add(shell, visor, chin, roll);
  return g;
}

// rotate a bone about a world axis by `angle` (keeps its children attached)
function turnBoneWorld(bone, axis, angle) {
  if (!bone) return;
  _q.setFromAxisAngle(axis, angle);
  bone.getWorldQuaternion(_wq).premultiply(_q);
  bone.parent.getWorldQuaternion(_pq).invert();
  bone.quaternion.copy(_pq.multiply(_wq));
  bone.updateMatrixWorld(true);
}

export class BikeRider {
  constructor(pivot, key, seed = 0, color = 0xb01818) {
    this.pivot = pivot;
    this.fit = BIKE_FIT[key] || BIKE_FIT.bike70;
    this.seed = seed;
    this.helmetColor = typeof color === 'string' ? parseInt(color.replace('#', ''), 16) : color;
    this.person = null;
    this.box = null; // the old box rider, shown until the real one exists
    this.lean = 0;
  }
  setBox(obj) {
    this.box = obj;
  }
  _ensure() {
    if (this.person || !peopleReady()) return;
    const kind = pickKind({ role: 'rider', gender: 'm', seed: this.seed });
    const p = kind && createPerson({ kind, clip: 'ride', seed: this.seed });
    if (!p) return;
    p.userData.cull = 1e9; // people.tick() must not hide it (it belongs to the bike)
    p.userData.animRange = 0;
    const [sx, sy, sz] = this.fit.seat;
    p.position.set(sx, sy - PIVOT_Y, sz);
    this.pivot.add(p);
    const m = p.model || p;
    const find = (re) => { let b = null; m.traverse((o) => { if (!b && o.isBone && re.test(o.name)) b = o; }); return b; };
    const B = (n) => find(new RegExp('^(mixamorig:?)?' + n + '$', 'i'));
    this.bones = {
      hips: B('Hips'), spine: B('Spine'), spine1: B('Spine1'), neck: B('Neck'), head: B('Head'),
      arm: [B('LeftArm'), B('RightArm')], fore: [B('LeftForeArm'), B('RightForeArm')], hand: [B('LeftHand'), B('RightHand')],
      mid: [B('LeftHandMiddle1'), B('RightHandMiddle1')], // knuckles: the palm (not the wrist) goes on the grip
      up: [B('LeftUpLeg'), B('RightUpLeg')], leg: [B('LeftLeg'), B('RightLeg')], foot: [B('LeftFoot'), B('RightFoot')],
    };
    if (this.bones.head) {
      const h = makeHelmet(this.helmetColor);
      this.bones.head.add(h);
      this.bones.head.updateWorldMatrix(true, false);
      const ws = new THREE.Vector3();
      this.bones.head.getWorldScale(ws);
      h.scale.setScalar(1 / (ws.x || 1)); // the bone may be in cm
      h.position.set(0, 0.078 / (ws.x || 1), 0.008 / (ws.x || 1)); // centred on the skull (a touch behind the bone: the face is at -z)
      h.traverse((o) => (o.frustumCulled = false));
    }
    // the ride clip may not key the spine / neck / head: keep their clip pose and reset it every frame, or the
    // lean below accumulates frame after frame (the head span round)
    p.update(0);
    this.base = ['hips', 'spine', 'spine1', 'neck', 'head'].map((k) => [this.bones[k], this.bones[k]?.quaternion.clone()]);
    this.person = p;
    if (this.box) this.box.visible = false;
  }
  // steer: -1..1 (input), speed: m/s
  update(dt, steer = 0, speed = 0) {
    this._ensure();
    const p = this.person;
    if (!p) return;
    p.update(dt);
    for (const [b, q] of this.base) if (b && q) b.quaternion.copy(q); // reset before leaning (see _ensure)
    if (this.pivot.userData.thrown) return; // tumbling after a crash: the clip only
    const b = this.bones, f = this.fit;
    const par = this.pivot.parent; // the bike's model group (the IK targets are in its frame)
    if (!par) return;
    par.updateWorldMatrix(true, false);
    p.updateMatrixWorld(true);
    // upper body: lean forward (more when fast), into the turn a little; head stays level, eyes on the road
    const fast = Math.min(1, speed / 30);
    const lean = f.lean + 0.1 * fast;
    this.lean += (lean - this.lean) * Math.min(1, dt * 4);
    _xAxis.set(1, 0, 0).transformDirection(par.matrixWorld);
    turnBoneWorld(b.spine, _xAxis, -this.lean * 0.45);
    turnBoneWorld(b.spine1, _xAxis, -this.lean * 0.55);
    turnBoneWorld(b.neck, _xAxis, this.lean * 0.45);
    turnBoneWorld(b.head, _xAxis, this.lean * 0.4);
    // hands on the grips (the bars turn with the steering a little), elbows bent out and down
    const bar = steer * 0.08 * (1 - fast * 0.7);
    for (let i = 0; i < 2; i++) {
      const s = i ? 1 : -1; // rider's left = -x
      if (b.arm[i] && b.fore[i] && b.hand[i]) {
        // palm a little above the bar's centre line (the fingers wrap round under it)
        par.localToWorld(_t.set(s * f.grip[0], f.grip[1] + 0.025, f.grip[2] - s * bar));
        par.localToWorld(_p.set(s * 0.8, -0.6, 0.15)).sub(par.localToWorld(_o.set(0, 0, 0)));
        solveLimb(b.arm[i], b.fore[i], b.hand[i], _t, _p);
        if (b.mid[i]) {
          // the IK lands the wrist on the target: pull it back so the palm (3/4 of the way to the knuckles) is there
          b.hand[i].getWorldPosition(_o);
          b.mid[i].getWorldPosition(_g).sub(_o).multiplyScalar(0.75);
          _t.sub(_g);
          solveLimb(b.arm[i], b.fore[i], b.hand[i], _t, _p);
        }
      }
      // feet on the pegs, knees forward and gripping the tank
      if (b.up[i] && b.leg[i] && b.foot[i]) {
        par.localToWorld(_t.set(s * f.peg[0], f.peg[1] + 0.06, f.peg[2]));
        par.localToWorld(_p.set(s * f.knee, 0.1, -1)).sub(par.localToWorld(_o.set(0, 0, 0)));
        solveLimb(b.up[i], b.leg[i], b.foot[i], _t, _p);
      }
    }
  }
  dispose() {
    this.person?.release?.();
    this.person = null;
  }
}
