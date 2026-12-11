// [cockpit2] The player's own arms in first-person: a real rigged person from people.js (sit_drive clip) whose head is
// hidden and whose arms are re-aimed every frame with a 2-bone IK so the hands stay on the rim of the steering wheel as
// it turns. The person lives in the cockpit's own scene (never in the world scene).
import * as THREE from 'three';
import { createPerson, pickKind, peopleReady, loadPeople } from './people.js';

const _p = new THREE.Vector3(), _a = new THREE.Vector3(), _b = new THREE.Vector3(), _c = new THREE.Vector3(), _u = new THREE.Vector3(), _perp = new THREE.Vector3();
const _q = new THREE.Quaternion(), _wq = new THREE.Quaternion(), _pq = new THREE.Quaternion();

const find = (root, re) => {
  let r = null;
  root.traverse((o) => { if (!r && o.isBone && re.test(o.name)) r = o; });
  return r;
};

function rotateBoneWorld(bone, from, to) {
  _q.setFromUnitVectors(from.clone().normalize(), to.clone().normalize());
  bone.getWorldQuaternion(_wq).premultiply(_q);
  bone.parent.getWorldQuaternion(_pq).invert();
  bone.quaternion.copy(_pq.multiply(_wq));
  bone.updateMatrixWorld(true);
}

// shoulder A, elbow B, wrist C → wrist at `target`; the elbow keeps bending the way the animation bends it
function solve(A, B, C, target, down) {
  A.updateWorldMatrix(true, true);
  const pa = A.getWorldPosition(_a).clone(), pb = B.getWorldPosition(_b).clone(), pc = C.getWorldPosition(_c).clone();
  const l1 = pa.distanceTo(pb), l2 = pb.distanceTo(pc);
  const to = _u.copy(target).sub(pa);
  let d = to.length();
  const dd = Math.min(Math.max(d, Math.abs(l1 - l2) + 0.01), (l1 + l2) * 0.995);
  const u = to.normalize();
  _perp.copy(pb).sub(pa);
  _perp.addScaledVector(u, -_perp.dot(u));
  if (_perp.lengthSq() < 1e-6) _perp.copy(down);
  _perp.normalize();
  const a = (l1 * l1 - l2 * l2 + dd * dd) / (2 * dd), h = Math.sqrt(Math.max(0, l1 * l1 - a * a));
  const elbow = pa.clone().addScaledVector(u, a).addScaledVector(_perp, h);
  rotateBoneWorld(A, pb.clone().sub(pa), elbow.clone().sub(pa));
  const pc2 = C.getWorldPosition(_c).clone(), pb2 = B.getWorldPosition(_b).clone();
  rotateBoneWorld(B, pc2.sub(pb2), pa.clone().addScaledVector(u, dd).sub(elbow));
}

// [horse] two-bone IK that always bends towards `pole` (world direction), e.g. a rider's knee forward and out
export function solveLimb(A, B, C, target, pole) {
  A.updateWorldMatrix(true, true);
  const pa = A.getWorldPosition(_a).clone(), pb = B.getWorldPosition(_b).clone(), pc = C.getWorldPosition(_c).clone();
  const l1 = pa.distanceTo(pb), l2 = pb.distanceTo(pc);
  const to = _u.copy(target).sub(pa);
  const d = to.length();
  const dd = Math.min(Math.max(d, Math.abs(l1 - l2) + 0.01), (l1 + l2) * 0.995);
  const u = to.normalize().clone();
  const perp = pole.clone().addScaledVector(u, -pole.dot(u));
  if (perp.lengthSq() < 1e-6) return;
  perp.normalize();
  const a = (l1 * l1 - l2 * l2 + dd * dd) / (2 * dd), h = Math.sqrt(Math.max(0, l1 * l1 - a * a));
  const knee = pa.clone().addScaledVector(u, a).addScaledVector(perp, h);
  rotateBoneWorld(A, pb.clone().sub(pa), knee.clone().sub(pa));
  const pc2 = C.getWorldPosition(_c).clone(), pb2 = B.getWorldPosition(_b).clone();
  rotateBoneWorld(B, pc2.sub(pb2), pa.clone().addScaledVector(u, dd).sub(knee));
}

export class DriverRig {
  constructor(parent) {
    this.parent = parent;
    this.person = null;
    this.tried = false;
    this.bones = null;
    this.eye = new THREE.Vector3();
    this.hint = new THREE.Vector3(0, -1, 0.2);
    this._pole = new THREE.Vector3();
  }
  // seed → deterministic man; `eye` = camera position in the parent's frame
  ensure(seed, eye, kind) {
    if (this.person || !peopleReady()) {
      if (!this.tried && !peopleReady()) { this.tried = true; loadPeople('core'); }
      return !!this.person;
    }
    const k = kind || pickKind({ role: 'driver', gender: 'm', seed });
    const p = k && createPerson({ kind: k, clip: 'sit_drive', seed, scale: 0.98 });
    if (!p) return false;
    p.userData.cull = 1e9; // people.tick() must not hide / animate it (we drive it ourselves)
    p.userData.animRange = 0;
    this.person = p;
    this.parent.add(p);
    const m = p.model;
    this.bones = {
      head: find(m, /^(mixamorig:?)?Head$/i), neck: find(m, /^(mixamorig:?)?Neck$/i),
      arm: [find(m, /^(mixamorig:?)?LeftArm$/i), find(m, /^(mixamorig:?)?RightArm$/i)],
      fore: [find(m, /^(mixamorig:?)?LeftForeArm$/i), find(m, /^(mixamorig:?)?RightForeArm$/i)],
      hand: [find(m, /^(mixamorig:?)?LeftHand$/i), find(m, /^(mixamorig:?)?RightHand$/i)],
    };
    p.update(0);
    this.setEye(eye);
    return true;
  }
  // put the person so the head joint sits just behind / below the camera
  setEye(eye) {
    const p = this.person;
    if (!p) return;
    this.eye.copy(eye);
    p.position.set(0, 0, 0);
    p.updateMatrixWorld(true);
    const h = this.bones.head?.getWorldPosition(_p);
    if (h) p.position.set(eye.x - h.x, eye.y - 0.1 - h.y, eye.z + 0.085 - h.z);
    p.updateMatrixWorld(true);
  }
  // wheel: { centre, axis (towards the driver), radius }, angle: wheel rotation about the axis (rad)
  update(dt, wheel, angle) {
    const p = this.person;
    if (!p) return;
    p.update(dt);
    const b = this.bones;
    if (b.head) b.head.scale.setScalar(0.01);
    p.updateMatrixWorld(true);
    const n = wheel.axis, e1 = _u.set(1, 0, 0), e2 = _perp.crossVectors(n, e1).normalize();
    const c1 = e1.clone(), c2 = e2.clone();
    for (let i = 0; i < 2; i++) {
      if (!b.arm[i] || !b.fore[i] || !b.hand[i]) continue;
      // left hand ~9-10 o'clock, right ~2-3 o'clock; they follow the rim through part of the turn (real drivers
      // shuffle rather than cross their arms)
      const phi = (i === 0 ? Math.PI * (1 - 0.12) : Math.PI * 0.12) + angle * 0.75;
      const t = new THREE.Vector3().copy(wheel.centre).addScaledVector(c1, Math.cos(phi) * wheel.radius).addScaledVector(c2, Math.sin(phi) * wheel.radius);
      // elbows always bend out and down (a pose-derived bend direction flipped mid-turn and the arms flailed)
      const side = i === 0 ? -1 : 1;
      this._pole.set(side * 0.9, -1, 0.25);
      if (this.parent) this._pole.transformDirection(this.parent.matrixWorld);
      solveLimb(b.arm[i], b.fore[i], b.hand[i], t.addScaledVector(n, 0.015), this._pole);
    }
  }
  // explicit wrist targets (group frame): [left, right] - e.g. motorbike grips
  updateTargets(dt, targets) {
    const p = this.person;
    if (!p) return;
    p.update(dt);
    const b = this.bones;
    if (b.head) b.head.scale.setScalar(0.01);
    p.updateMatrixWorld(true);
    for (let i = 0; i < 2; i++) if (b.arm[i] && b.fore[i] && b.hand[i]) solve(b.arm[i], b.fore[i], b.hand[i], targets[i], this.hint);
  }
  dispose() {
    this.person?.release?.();
    this.person = null;
  }
}
