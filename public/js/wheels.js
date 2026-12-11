// [wheels] Rolling and steering wheels for the real (GLB) vehicles.
// tools/split-wheels.mjs cuts the wheels out of the joined model into ONE skinned mesh "wheels" (a primitive per
// material, so all wheels cost the draw calls of one): a joint per wheel at its centre, "wheel_<axle><side>" (FL, FR,
// M1L …), or "wheel_<axle>" for an axle that doesn't steer (both wheels on it turn together); callipers that steer
// hang on "wheelfix_…". Joint extras: { wheel: { r, steer, axle, fixed } } (r in model units).
// models.js calls pivotWheels() once per model and wheelRig() on each copy; the game calls
// rollWheels(view, speed, dt, steer) every frame (no allocations).
import * as THREE from 'three';

const TAU = Math.PI * 2;
const MAX_STEP = 0.3; // rad per frame: faster reads as slow or backwards spokes (strobing), so the turn is capped
const _e = new THREE.Euler(0, 0, 0, 'YZX'), _q = new THREE.Quaternion();
const UP = new THREE.Vector3(0, 1, 0);

// once per loaded model (models.js prepare): scene = the glTF scene after its turn is set, s = scale to metres.
// Returns whether the model has wheel joints (then copies need SkeletonUtils.clone).
export function pivotWheels(scene, s) {
  const yaw = scene.rotation.y;
  let n = 0;
  scene.traverse((o) => {
    const w = o.userData && o.userData.wheel;
    if (!w || !o.isBone) return;
    n++;
    o.userData.wheel = { r: Math.max(0.05, (w.r || 0.3) * s), steer: !!w.steer, fixed: !!w.fixed, axle: w.axle | 0, side: /L$/.test(o.name) ? -1 : /R$/.test(o.name) && w.steer ? 1 : 0, yaw };
  });
  if (!n) return false;
  // meshopt quantisation hides the wheels' real positions in the skin's bind matrices: bake the rest pose into
  // plain float positions and re-bind, so code that reads the geometry (tuning rims/stance, damage, plates) sees the
  // wheels where they are. Once per model; copies share the geometry.
  scene.updateMatrixWorld(true);
  const v = new THREE.Vector3();
  scene.traverse((o) => {
    if (!o.isSkinnedMesh || !o.skeleton.bones.some((b) => b.userData.wheel)) return;
    const g = o.geometry, n = g.attributes.position.count, out = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) o.getVertexPosition(i, v).toArray(out, i * 3);
    g.setAttribute('position', new THREE.BufferAttribute(out, 3));
    g.computeBoundingBox();
    g.computeBoundingSphere();
    o.skeleton.calculateInverses();
    o.bind(o.skeleton, o.matrixWorld);
    o.boundingSphere = null; // (recomputed on first use)
  });
  return true;
}

// per vehicle copy: its wheel joints and, if any, the LOD that switches to the far copy (whose wheels are merged)
export function wheelRig(near, lod) {
  const list = [];
  near.traverse((o) => {
    const w = o.isBone && o.userData && o.userData.wheel;
    if (!w) return;
    // the joints sit in the source's axes; the motion is in the car's (scene turned by yaw): q = Ry(-yaw)·M·Ry(yaw)
    const qb = new THREE.Quaternion().setFromAxisAngle(UP, w.yaw);
    list.push({ o, r: w.r, steer: w.steer, fixed: w.fixed, side: w.side, front: w.axle === 0, qa: qb.clone().invert(), qb, k: 1 });
  });
  if (!list.length) return null;
  const spin = list.filter((w) => !w.fixed);
  const r0 = Math.min(...(spin.length ? spin : list).map((w) => w.r));
  for (const w of list) w.k = r0 / w.r; // bigger wheels turn slower
  return { list, r0, lod: lod || null, a: 0, st: 0, v: 0, bent: 0, dirty: true };
}

// speed in m/s along the car's nose (null: coast down, e.g. tumbling after a crash); steer in radians (+ = left);
// bent: -1 … 1 crash damage, the front wheel on that side (−1 left, +1 right) leans in and toes out
export function rollWheels(view, speed, dt, steer = 0, bent = 0) {
  const R = view && view.wheels;
  if (!R || !R.list || !(dt > 0)) return; // (carts keep their own "wheels" mesh)
  if (speed == null) speed = R.v * Math.exp(-dt * 0.9);
  R.v = speed;
  const d = (speed * dt) / R.r0;
  if (d) R.a = (R.a + (d > 0 ? Math.min(d, MAX_STEP) : Math.max(d, -MAX_STEP))) % TAU;
  if (view.mirrored) (steer = -steer), (bent = -bent); // [rhd] the mirrored model's joints steer the other way
  R.st += (steer - R.st) * Math.min(1, dt * 9);
  if (Math.abs(R.st) < 1e-4) R.st = 0;
  if (R.lod && R.lod.getCurrentLevel() > 0 && !R.dirty && bent === R.bent) return; // far copy on screen
  R.bent = bent;
  R.dirty = false;
  for (let i = 0; i < R.list.length; i++) {
    const w = R.list[i];
    let st = w.steer ? R.st : 0, cam = 0;
    if (bent && w.front && w.side && Math.sign(bent) === w.side) {
      st -= w.side * Math.abs(bent) * 0.16; // toe out
      cam = w.side * Math.abs(bent) * 0.22; // the top leans in under the crushed arch
    }
    _e.set(w.fixed ? 0 : -R.a * w.k, st, cam);
    w.o.quaternion.copy(w.qa).multiply(_q.setFromEuler(_e)).multiply(w.qb);
  }
}

// visual front-wheel angle for a driver's steering input (-1 … 1, + = right) at a speed (m/s): full lock when
// parked, a few degrees at motorway speed
export function steerAngle(input, speed) {
  return -input * (0.07 + 0.43 / (1 + Math.max(0, speed) / 9));
}
