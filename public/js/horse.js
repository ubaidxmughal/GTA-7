// [horse] Rideable horse: the animated GLB horse + a real rider (shalwar kameez), gait blending by ground speed,
// saddle / blanket / reins / plume, first-person rider's-eye camera helper, hoof + neigh + whip sounds.
//
// makeHorseView(color, makeShadow) returns a view with the same shape as vehicles.js makeVehicle():
//   { root, pivot, model, shadow, w, l, h, isHorse, riderPivot, tick(dt, speed, st), resetRider(), eye(out), ... }
// view.tick() is called every frame by player.js (local player) and remote.js (other players).
import * as THREE from 'three';
import { solveLimb } from './cockpitdriver.js'; // [horse] stirrup IK
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import { clone as cloneSkinned } from 'three/addons/utils/SkeletonUtils.js';
import { bend } from './bend.js';
import { glbAsset } from './models.js';

const sstep = (a, b, x) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

// ---------------------------------------------------------------- local person loader
// [horse] local person loader - replace with people.js on merge (createPerson({ kind, clip, seed }) with update(dt))
const PERSON_FILES = { man_kurta: 'man_kurta.glb', man_sk_white: 'man_sk_white.glb', man_sk_maroon: 'man_sk_maroon.glb' };
const RIDERS = Object.keys(PERSON_FILES);
const PEOPLE = new Map(); // kind → { gltf, promise }
const personMats = new Map();
let _loader = null;
export function loadPerson(kind) {
  let e = PEOPLE.get(kind);
  if (e) return e.promise;
  _loader ||= new GLTFLoader().setMeshoptDecoder(MeshoptDecoder);
  e = { gltf: null };
  e.promise = _loader.loadAsync('/models/people/' + PERSON_FILES[kind]).then((g) => (e.gltf = g)).catch((err) => {
    console.warn('[horse] rider model failed:', err?.message || err);
    return null;
  });
  PEOPLE.set(kind, e);
  return e.promise;
}
export function createPerson({ kind = 'man_kurta', clip = 'ride', seed = 0 } = {}) {
  const e = PEOPLE.get(kind);
  if (!e?.gltf) return null;
  const root = cloneSkinned(e.gltf.scene);
  const group = new THREE.Group();
  group.add(root);
  root.traverse((o) => {
    if (!o.isMesh) return;
    o.frustumCulled = false;
    o.castShadow = o.receiveShadow = false;
    const mats = Array.isArray(o.material) ? o.material : [o.material];
    const out = mats.map((m) => {
      let n = personMats.get(m.uuid);
      if (!n) {
        n = bend(m.clone(), null, 'hperson');
        n.userData.bendKey = 'hperson';
        if (n.transmission > 0) n.transmission = 0;
        personMats.set(m.uuid, n);
      }
      return n;
    });
    o.material = Array.isArray(o.material) ? out : out[0];
  });
  const mixer = new THREE.AnimationMixer(root);
  const c = e.gltf.animations.find((a) => a.name === clip) || e.gltf.animations[0];
  let action = null;
  if (c) {
    action = mixer.clipAction(c);
    action.play();
    action.time = (seed % 1) * c.duration;
  }
  group.userData.action = action;
  group.userData.root = root;
  group.update = (dt) => mixer.update(dt);
  return group;
}
export const riderKindFor = (color) => {
  let h = 0;
  for (const ch of String(color)) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return RIDERS[h % RIDERS.length];
};

// ---------------------------------------------------------------- materials (each with its own bend key)
const MAT = {};
function mat(name, params, key) {
  return (MAT[name] ||= bend(new THREE.MeshStandardMaterial(params), null, key));
}
const leather = () => mat('leather', { color: 0x4a2a17, roughness: 0.62, metalness: 0.05 }, 'hleather');
const strap = () => mat('strap', { color: 0x3a2312, roughness: 0.7, metalness: 0.05 }, 'hleather');
const brass = () => mat('brass', { color: 0xc9a24a, roughness: 0.3, metalness: 0.9 }, 'hbrass');
const clothMats = new Map();
const cloth = (hex) => {
  let m = clothMats.get(hex);
  if (!m) clothMats.set(hex, (m = bend(new THREE.MeshStandardMaterial({ color: hex, roughness: 0.9, metalness: 0 }), null, 'hcloth')));
  return m;
};

// ---------------------------------------------------------------- the view
const SEAT = new THREE.Vector3(0, 1.42, 0.3); // saddle contact point in horse model space (metres)
const H = 2.25, HW = 0.84, HL = 2.5; // visual height; collision box (rider's knees included) and length
const _a = new THREE.Vector3(), _b = new THREE.Vector3(), _q = new THREE.Quaternion(), _up = new THREE.Vector3(0, 1, 0);
const _legT = new THREE.Vector3(), _legP = new THREE.Vector3(), _legO = new THREE.Vector3(); // [horse] stirrup IK

export function makeHorseView(color, makeShadow) {
  const root = new THREE.Group();
  root.userData.fxCast = true; // [render]
  const pivot = new THREE.Group();
  const model = new THREE.Group();
  pivot.position.y = H / 2;
  model.position.y = -H / 2;
  root.add(pivot);
  pivot.add(model);
  const view = { type: 'horse', isHorse: true, root, pivot, model, w: HW, l: HL, h: H, beacons: null, body: null, detail: null, lights: null, glb: null, color };
  view.shadow = makeShadow(1.0, 2.9);
  root.add(view.shadow);

  const asset = glbAsset('horse');
  const cfg = asset?.cfg;
  const clipOf = (g) => cfg?.gaits.find((x) => x.gait === g);
  const horse = asset ? asset.scene : fallbackHorse();
  model.add(horse);

  // animation: idle / walk / run actions blended by speed
  let mixer = null, aIdle = null, aWalk = null, aRun = null, walkV = 1.4, runV = 4.6, walkDur = 1.37, runDur = 0.67;
  if (asset) {
    mixer = new THREE.AnimationMixer(horse);
    if (cfg.idle) aIdle = mixer.clipAction(cfg.idle);
    const w = clipOf('walk'), r = clipOf('run');
    if (w) (aWalk = mixer.clipAction(w.clip)), (walkV = w.speed), (walkDur = w.clip.duration);
    if (r) (aRun = mixer.clipAction(r.clip)), (runV = r.speed), (runDur = r.clip.duration);
    for (const a of [aIdle, aWalk, aRun]) {
      if (!a) continue;
      a.play();
      a.setEffectiveWeight(a === aIdle ? 1 : 0);
    }
    horse.updateMatrixWorld(true);
  }
  const bone = (n) => horse.getObjectByName(n);
  const bSpine = bone('Spine2_04'), bHead = bone('Head_010'), bMouth = bone('Mouth_020');

  // seat: follows the back; carries the saddle and the rider
  const seat = new THREE.Group();
  seat.position.copy(SEAT);
  model.add(seat);
  const restSpine = new THREE.Vector3();
  if (bSpine) {
    root.updateWorldMatrix(true, true);
    model.worldToLocal(bSpine.getWorldPosition(restSpine));
  }
  const tack = new THREE.Group();
  seat.add(tack);
  buildSaddle(tack, color);
  const riderPivot = new THREE.Group();
  seat.add(riderPivot);
  view.riderPivot = riderPivot;
  view.seat = seat;
  view.resetRider = () => {
    if (riderPivot.parent !== seat) seat.add(riderPivot);
    riderPivot.position.set(0, 0, 0);
    riderPivot.rotation.set(0, 0, 0);
  };

  // reins: two thin cylinders from the bit to the rider's hands (placed every frame once the rider is there)
  const reinGeo = new THREE.CylinderGeometry(0.011, 0.011, 1, 5).translate(0, 0.5, 0);
  const reins = [0, 1].map(() => {
    const m = new THREE.Mesh(reinGeo, strap());
    m.frustumCulled = false;
    m.visible = false;
    model.add(m);
    return m;
  });

  // head tack (bridle) + plume
  const headDeco = new THREE.Group();
  view.headDeco = headDeco;
  if (bHead) {
    bHead.add(headDeco);
    const ws = new THREE.Vector3();
    root.updateWorldMatrix(true, true);
    bHead.getWorldScale(ws);
    headDeco.scale.setScalar(1 / Math.max(ws.x, 1e-4)); // headDeco units = metres
    view.headScale = ws.x;
  }

  // rider
  let person = null, hands = [], legs = [], headBone = null, riderKind = riderKindFor(color);
  const attachRider = () => {
    if (person) return;
    const p = createPerson({ kind: riderKind, clip: 'ride', seed: Math.random() });
    if (!p) return;
    person = p;
    riderPivot.add(p);
    const r = p.userData.root;
    hands = [r.getObjectByName('LeftHand'), r.getObjectByName('RightHand')];
    legs = ['Left', 'Right'].map((side) => [r.getObjectByName(side + 'UpLeg'), r.getObjectByName(side + 'Leg'), r.getObjectByName(side + 'Foot')]); // [horse] stirrup IK
    headBone = r.getObjectByName('Head');
    view.person = p;
    view.riderHead = headBone;
    if (fpv) view.setFpv(true);
    for (const m of reins) m.visible = !!(hands[0] && hands[1] && bMouth);
  };
  loadPerson(riderKind).then(attachRider);

  // ---- per-frame state
  let v = 0, cyc = 0, beat = 0, time = 0, pitch = 0, lastAcc = 0, fpv = false;
  view.gait = 'STAND';
  view.steps = 0; // footfalls this frame (audio reads it)
  view.stepVol = 0;
  view.cycleHz = 0;

  view.setFpv = (on) => {
    fpv = on;
    if (headBone) headBone.scale.setScalar(on ? 0.001 : 1);
    // first person only: sit a little higher and further back so the hands show above the neck's crest
    if (person) person.position.set(0, on ? 0.11 : 0, on ? 0.1 : 0);
  };

  // st: { lean, nitroOn, crashed, accel }
  view.tick = (dt, speed, st = {}) => {
    if (dt <= 0) dt = 1e-4;
    time += dt;
    attachRider();
    v += (speed - v) * Math.min(1, dt * 12);
    const crashed = !!st.crashed;
    const sv = crashed ? 0 : v;
    const moving = sstep(0.2, 0.9, sv);
    const runW = sstep(2.6, 4.4, sv);
    const walkW = moving * (1 - runW);
    const idleW = 1 - moving;
    const wts = Math.min(2, Math.max(0.5, sv / walkV));
    const rts = Math.min(1.75, Math.max(0.65, sv / runV));
    let hz = 0;
    if (mixer) {
      aIdle?.setEffectiveWeight(idleW);
      aWalk?.setEffectiveWeight(walkW);
      aRun?.setEffectiveWeight(runW);
      if (aWalk) aWalk.timeScale = wts;
      if (aRun) aRun.timeScale = rts;
      mixer.update(dt);
      hz = walkW * (wts / walkDur) + runW * (rts / runDur);
      hz = moving > 0.01 ? hz / (walkW + runW + 1e-6) : 0;
    }
    view.cycleHz = hz;
    // footfalls: walk = 4 beats/cycle, canter/gallop ≈ 3
    const per = runW > 0.5 ? 3 : 4;
    const b0 = Math.floor(beat);
    beat += dt * hz * per;
    view.steps = moving > 0.3 && !crashed ? Math.floor(beat) - b0 : 0;
    view.stepVol = Math.min(1, 0.35 + sv / 16);
    cyc += dt * hz * Math.PI * 2;
    view.gait = sv < 0.5 ? 'STAND' : sv < 2.4 ? 'WALK' : sv < 5.5 ? 'TROT' : sv < 11 ? 'CANTER' : 'GALLOP';
    const g = runW;
    // body bounce + pitch with the stride; head-up when whipped
    const acc = (st.accel ?? 0) * 0.5 + lastAcc * 0.5;
    lastAcc = acc;
    const pt = Math.max(-0.05, Math.min(0.06, acc * 0.006)) + (st.nitroOn ? 0.03 : 0);
    pitch += (pt - pitch) * Math.min(1, dt * 4);
    pivot.rotation.x += pitch - Math.sin(cyc * 1.0 + 0.6) * 0.016 * g;
    model.position.y = -H / 2 + Math.abs(Math.sin(cyc * 0.5)) * 0.03 * g;

    // seat follows the spine
    if (bSpine) {
      bSpine.updateWorldMatrix(true, false);
      bSpine.getWorldPosition(_a);
      model.worldToLocal(_a);
      _a.sub(restSpine);
      seat.position.set(SEAT.x + _a.x * 0.6, SEAT.y + _a.y * 0.9, SEAT.z + _a.z * 0.5);
    }
    // rider: forward lean at speed, sways with the turn, bob matched to the stride
    if (person) {
      const act = person.userData.action;
      if (act) act.timeScale = moving > 0.05 ? Math.min(2.4, Math.max(0.5, hz * 1.0)) : 0.6;
      const lean = (st.lean || 0);
      if (!riderPivot.userData.thrown && riderPivot.parent === seat) {
        riderPivot.rotation.set(-(0.06 + 0.2 * g + (st.nitroOn ? 0.12 : 0)) + Math.sin(cyc + 1.4) * 0.03 * g, 0, lean * 0.6);
        riderPivot.position.y = Math.abs(Math.sin(cyc * 0.5 + 0.9)) * 0.045 * (walkW * 0.5 + g);
      }
      person.update(dt);
      // [horse] real riding seat: feet in the stirrups, knees bent forward and out around the barrel, heels down.
      // The 'ride' clip leaves the legs hanging straight beside the horse; IK puts each ankle over its stirrup iron
      // (seat frame: irons at x = +-0.325, y = -0.6; ankle ~7 cm above, a little behind) and the knee towards the
      // pole. Rising trot / gallop: the irons stay with the saddle while the rider bobs, so the knees flex.
      if (!riderPivot.userData.thrown && riderPivot.parent === seat) {
        seat.updateWorldMatrix(true, false);
        for (let i = 0; i < 2; i++) {
          const [up, lo, ft] = legs[i] || [];
          if (!up || !lo || !ft) continue;
          const sx = i ? 1 : -1; // rider's left leg = -x (he faces -z)
          seat.localToWorld(_legT.set(sx * 0.37, -0.56, 0.02));
          seat.localToWorld(_legP.set(sx * 1.0, -0.15, -0.75)).sub(seat.localToWorld(_legO.set(0, 0, 0)));
          solveLimb(up, lo, ft, _legT, _legP);
        }
      }
      if (fpv && headBone) headBone.scale.setScalar(0.001);
      // reins
      if (reins[0].visible && bMouth) {
        bMouth.updateWorldMatrix(true, false);
        bMouth.getWorldPosition(_a);
        model.worldToLocal(_a);
        for (let i = 0; i < 2; i++) {
          const hnd = hands[i];
          hnd.updateWorldMatrix(true, false);
          hnd.getWorldPosition(_b);
          model.worldToLocal(_b);
          const from = _a.clone();
          from.x += (i ? 1 : -1) * 0.05;
          from.y += 0.02;
          const d = _b.clone().sub(from);
          const len = Math.max(0.05, d.length());
          const m = reins[i];
          m.position.copy(from);
          m.scale.set(1, len, 1);
          m.quaternion.setFromUnitVectors(_up, d.normalize());
        }
      }
    }
  };

  // eye position of the rider (world), for the first-person camera; falls back to a fixed point above the saddle
  view.eye = (out) => {
    seat.updateWorldMatrix(true, false);
    if (headBone && person) {
      headBone.updateWorldMatrix(true, false);
      headBone.getWorldPosition(out);
      return out;
    }
    return out.set(0, 1.05, -0.1).applyMatrix4(seat.matrixWorld);
  };

  // garage looks (plume, bridle, blanket trim) — see applyHorseLooks
  view.looks = { tack, headDeco, bHead, color };
  return view;
}

// ---------------------------------------------------------------- tack
function buildSaddle(g, color) {
  const col = new THREE.Color(color || '#d62828');
  const blanket = cloth(col.clone().multiplyScalar(0.9).getHex());
  const rest = [];
  const add = (geo, m, x, y, z, rx = 0, rz = 0) => {
    const o = new THREE.Mesh(geo, m);
    o.position.set(x, y, z);
    o.rotation.set(rx, 0, rz);
    g.add(o);
    rest.push(o);
    return o;
  };
  // blanket: flat top + two draping flaps down the barrel
  add(new THREE.BoxGeometry(0.46, 0.025, 0.78), blanket, 0, -0.045, 0.02);
  for (const s of [-1, 1]) add(new THREE.BoxGeometry(0.03, 0.34, 0.74), blanket, s * 0.235, -0.2, 0.02, 0, s * 0.18);
  // saddle: seat, pommel (front, -Z), cantle (back), side flaps
  add(new THREE.BoxGeometry(0.34, 0.05, 0.5), leather(), 0, -0.01, 0.02);
  add(new THREE.BoxGeometry(0.1, 0.1, 0.09), leather(), 0, 0.04, -0.27, -0.25, 0);
  add(new THREE.BoxGeometry(0.34, 0.1, 0.07), leather(), 0, 0.035, 0.29, 0.2, 0);
  for (const s of [-1, 1]) add(new THREE.BoxGeometry(0.03, 0.22, 0.4), leather(), s * 0.2, -0.13, 0.0, 0, s * 0.15);
  // stirrup leathers (the rider's feet sit in the clip's own pose; these are cosmetic)
  for (const s of [-1, 1]) {
    add(new THREE.BoxGeometry(0.015, 0.56, 0.02), strap(), s * 0.33, -0.34, -0.01, 0, s * 0.26);
    add(new THREE.BoxGeometry(0.1, 0.012, 0.09), brass(), s * 0.37, -0.63, 0.0, 0, 0); // irons under the rider's feet (IK)
  }
  // girth strap
  add(new THREE.BoxGeometry(0.62, 0.04, 0.05), strap(), 0, -0.34, 0.02, 0, 0);
}

export function applyHorseLooks(view, t, color) {
  const L = view.looks;
  if (!L) return;
  const { headDeco } = L;
  for (const c of [...headDeco.children]) headDeco.remove(c);
  const ws = view.headScale || 1;
  void ws;
  // bridle (rims slot): 1 black leather · 2 red tassels · 3 gold jhoomar
  const bridle = t.rims | 0;
  if (bridle) {
    const m = bridle === 3 ? brass() : bridle === 2 ? cloth(0xb3121e) : strap();
    // bone units: head local (x sideways, y up, z forward) — scale already makes them metres
    const band = new THREE.Mesh(new THREE.BoxGeometry(0.2, 0.02, 0.02), m);
    band.position.set(0, 0.2, 0.07);
    headDeco.add(band);
    if (bridle >= 2) {
      for (const s of [-1, 1]) {
        const tas = new THREE.Mesh(new THREE.ConeGeometry(0.025, 0.1, 6), m);
        tas.position.set(s * 0.1, 0.15, 0.07);
        tas.rotation.x = Math.PI;
        headDeco.add(tas);
      }
    }
  }
  // plume (spoiler slot): 1 red-white feather · 2 golden
  const pl = t.spoiler | 0;
  if (pl) {
    const m = pl === 2 ? brass() : cloth(0xc01d2c);
    const stem = new THREE.Mesh(new THREE.CylinderGeometry(0.008, 0.012, 0.22, 5), strap());
    stem.position.set(0, 0.3, -0.02);
    stem.rotation.x = -0.25;
    const plume = new THREE.Mesh(new THREE.ConeGeometry(0.04, 0.26, 7), m);
    plume.position.set(0, 0.45, -0.07);
    plume.rotation.x = -0.25;
    const tip = new THREE.Mesh(new THREE.SphereGeometry(0.03, 8, 6), pl === 2 ? brass() : cloth(0xf2f2ee));
    tip.position.set(0, 0.59, -0.1);
    headDeco.add(stem, plume, tip);
  }
  // blanket trim (stripes slot): 1 white · 2 black · 3 gold zari
  const tr = t.stripes | 0;
  const tackG = L.tack;
  for (const c of [...tackG.children]) if (c.userData.trim) tackG.remove(c);
  if (tr) {
    const m = tr === 3 ? brass() : cloth(tr === 1 ? 0xeeeeea : 0x151515);
    for (const [x, y, z, sx, sy, sz] of [[0, -0.03, 0.4, 0.48, 0.012, 0.025], [0, -0.03, -0.37, 0.48, 0.012, 0.025], [0.239, -0.36, 0.02, 0.012, 0.03, 0.76], [-0.239, -0.36, 0.02, 0.012, 0.03, 0.76]]) {
      const o = new THREE.Mesh(new THREE.BoxGeometry(sx, sy, sz), m);
      o.position.set(x, y, z);
      o.userData.trim = true;
      tackG.add(o);
    }
  }
}

// simple stand-in if horse.glb is missing
function fallbackHorse() {
  const g = new THREE.Group();
  const m = mat('fb', { color: 0x7a4a2a, roughness: 0.9 }, 'hfallback');
  const box = (w, h, d, x, y, z) => {
    const o = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), m);
    o.position.set(x, y, z);
    g.add(o);
  };
  box(0.6, 0.7, 1.7, 0, 1.15, 0);
  box(0.25, 0.8, 0.3, 0, 1.7, -0.95);
  box(0.2, 0.25, 0.6, 0, 2.0, -1.3);
  for (const x of [-0.2, 0.2]) for (const z of [-0.65, 0.65]) box(0.12, 0.8, 0.12, x, 0.4, z);
  return g;
}

// ---------------------------------------------------------------- first-person camera
// camera at the rider's eyes (slightly ahead of the face), looking between the horse's ears.
const _eye = new THREE.Vector3();
export function horseFpvCam(camera, p, t) {
  const v = p.view;
  v.setFpv?.(true);
  v.eye(_eye);
  const yaw = p.yaw;
  const g = Math.min(1, v.cycleHz / 2.2);
  const bob = Math.sin(t * v.cycleHz * Math.PI * 2 * 0.5 + 0.4) * 0.018 * g;
  camera.position.set(_eye.x - Math.sin(yaw) * 0.05, _eye.y + 0.0 + bob, _eye.z - Math.cos(yaw) * 0.05);
  camera.rotation.order = 'YXZ';
  camera.rotation.set(-0.56 - 0.03 * g + bob * 0.6, yaw, p.lean * 0.5, 'YXZ');
  return 84 + Math.min(8, p.speed * 0.25) + (p.nitroOn ? 5 : 0);
}

// ---------------------------------------------------------------- sound: hooves, neigh, whip crack
export class HorseAudio {
  constructor() {
    this.neighT = 12 + Math.random() * 10;
  }
  _t(s) {
    return s.ctx && !s.muted ? s.ctx.currentTime : null;
  }
  // one footfall. surface: 0 asphalt, 1 dirt shoulder, 2 rumble strip
  clop(s, vol = 1, surface = 0, pan = 0) {
    const c = s.ctx;
    if (!c || !s.noise || !s.master) return;
    if (s.sample?.('clop', vol, pan, surface)) return; // [sound] recorded hoof on asphalt
    const t0 = c.currentTime + 0.005;
    const out = c.createGain();
    out.gain.value = vol;
    let dest = out;
    if (c.createStereoPanner && pan) {
      const sp = c.createStereoPanner();
      sp.pan.value = pan;
      out.connect(sp).connect(s.master);
    } else out.connect(s.master);
    const rnd = 0.9 + Math.random() * 0.2;
    // hollow "tok": noise through a bandpass
    const n = c.createBufferSource();
    n.buffer = s.noise;
    const bp = c.createBiquadFilter();
    bp.type = surface === 1 ? 'lowpass' : 'bandpass';
    bp.frequency.value = (surface === 1 ? 600 : surface === 2 ? 1100 : 1700) * rnd;
    bp.Q.value = surface === 1 ? 0.7 : 1.5;
    const g = c.createGain();
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.exponentialRampToValueAtTime(surface === 1 ? 0.6 : 0.9, t0 + 0.003);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + (surface === 1 ? 0.11 : 0.075));
    n.connect(bp).connect(g).connect(dest);
    n.start(t0, Math.random() * 1.5, 0.14);
    // low body thump
    const o = c.createOscillator();
    o.type = 'sine';
    o.frequency.setValueAtTime(210 * rnd, t0);
    o.frequency.exponentialRampToValueAtTime(75, t0 + 0.07);
    const og = c.createGain();
    og.gain.setValueAtTime(0.0001, t0);
    og.gain.exponentialRampToValueAtTime(0.5, t0 + 0.004);
    og.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.09);
    o.connect(og).connect(dest);
    o.start(t0);
    o.stop(t0 + 0.12);
    // metal-on-asphalt click (the shoe)
    if (surface !== 1) {
      const n2 = c.createBufferSource();
      n2.buffer = s.noise;
      const hp = c.createBiquadFilter();
      hp.type = 'highpass';
      hp.frequency.value = 3800;
      const g2 = c.createGain();
      g2.gain.setValueAtTime(0.0001, t0);
      g2.gain.exponentialRampToValueAtTime(0.35, t0 + 0.001);
      g2.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.02);
      n2.connect(hp).connect(g2).connect(dest);
      n2.start(t0, Math.random(), 0.05);
    }
  }
  neigh(s, vol = 1) {
    const c = s.ctx;
    if (!c || !s.noise || !s.master) return;
    if (s.sample?.('neigh', vol)) return; // [sound] recorded whinny
    const t0 = c.currentTime + 0.02;
    const dur = 1.15;
    const o = c.createOscillator();
    o.type = 'sawtooth';
    const f = o.frequency;
    f.setValueAtTime(420, t0);
    f.exponentialRampToValueAtTime(1180, t0 + 0.16);
    f.setValueAtTime(1180, t0 + 0.16);
    f.linearRampToValueAtTime(880, t0 + 0.5);
    f.exponentialRampToValueAtTime(1000, t0 + 0.62);
    f.exponentialRampToValueAtTime(330, t0 + dur);
    const lfo = c.createOscillator();
    lfo.frequency.value = 26;
    const lg = c.createGain();
    lg.gain.value = 55;
    lfo.connect(lg).connect(f);
    const f1 = c.createBiquadFilter();
    f1.type = 'bandpass';
    f1.frequency.value = 900;
    f1.Q.value = 3;
    const f2 = c.createBiquadFilter();
    f2.type = 'bandpass';
    f2.frequency.value = 2500;
    f2.Q.value = 4;
    const g = c.createGain();
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.exponentialRampToValueAtTime(0.5 * vol, t0 + 0.06);
    g.gain.setValueAtTime(0.5 * vol, t0 + 0.55);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    const g2 = c.createGain();
    g2.gain.value = 0.55;
    o.connect(f1).connect(g);
    o.connect(f2).connect(g2).connect(g);
    // breathy noise
    const n = c.createBufferSource();
    n.buffer = s.noise;
    const nb = c.createBiquadFilter();
    nb.type = 'bandpass';
    nb.frequency.value = 1600;
    nb.Q.value = 0.8;
    const ng = c.createGain();
    ng.gain.value = 0.25;
    n.connect(nb).connect(ng).connect(g);
    g.connect(s.master);
    o.start(t0);
    lfo.start(t0);
    n.start(t0, Math.random(), dur);
    o.stop(t0 + dur + 0.05);
    lfo.stop(t0 + dur + 0.05);
  }
  whip(s, vol = 1) {
    const c = s.ctx;
    if (!c || !s.noise || !s.master) return;
    if (s.sample?.('whip', vol)) return; // [sound] recorded whip crack
    const t0 = c.currentTime + 0.01;
    const n = c.createBufferSource();
    n.buffer = s.noise;
    const hp = c.createBiquadFilter();
    hp.type = 'highpass';
    hp.frequency.setValueAtTime(1500, t0);
    hp.frequency.linearRampToValueAtTime(5000, t0 + 0.08);
    const g = c.createGain();
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.exponentialRampToValueAtTime(0.25 * vol, t0 + 0.06);
    g.gain.exponentialRampToValueAtTime(0.8 * vol, t0 + 0.075);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.16);
    n.connect(hp).connect(g).connect(s.master);
    n.start(t0, Math.random(), 0.2);
  }
  // called every frame for the local horse: footfalls, random neigh. surface: 0/1/2
  update(s, view, dt, surface, active) {
    if (!active || !s.ctx) return;
    if (view.steps > 0) for (let i = 0; i < Math.min(2, view.steps); i++) this.clop(s, 0.55 * view.stepVol, surface, (i ? 0.1 : -0.1));
    this.neighT -= dt;
    if (this.neighT <= 0) {
      this.neighT = 18 + Math.random() * 22;
      if (view.cycleHz > 0.3 || Math.random() < 0.5) this.neigh(s, 0.7);
    }
  }
}
