// [people] People library: real rigged men and women (shalwar kameez, kurta, hijab, saree, modern/office wear,
// police officer) used for drivers/passengers, cart drivers, riders, pedestrians and crowds.
//
// Conventions (public/models/people/*.glb, see manifest in the build notes): metres, +Y up, model faces -Z,
// 52 Mixamo joints, clips stand_idle / walk (in place, 1 m/s) / sit_drive / sit_passenger / sit_reins / ride / wave.
// Origin of standing clips = between the feet. Sit clips: origin on the floor under the hip joint (hip 0.47 m up).
// ride: origin = saddle contact point. NEVER call skeleton.pose() (it snaps back to the T-pose).
//
// ------------------------------------------------------------------ API
//   loadPeople('core' | 'all' | ['man_sk_white', ...])  → Promise. 'core' (~4.5 MB) is loaded at boot, 'all' later.
//   peopleReady()                                       → true once at least the core kinds are in
//   KINDS                                               → { id: { file, gender, w, roles:[…], stage } }
//   pickKind({ role: 'driver'|'passenger'|'rider'|'pedestrian'|'police', gender?, seed })  → kind id (deterministic)
//   createPerson({ kind, clip = 'stand_idle', seed = 0, scale?, phase? })
//        → THREE.Group (person.update(dt), person.play(clip, {fade}), person.release(), person.kind, person.info)
//          or null when that kind is not loaded yet. Skinned meshes are cloned with SkeletonUtils (geometry, materials
//          and clips are shared); `release()` puts the instance back in the pool and removes it from the scene.
//          Persons are managed by tick(): hidden beyond `cull` metres, mixers only run within `anim` metres.
//   seatVehicle(view, type, seed, opts)  / unseatVehicle(view)
//        → registers a vehicle view (from makeVehicle) to be filled with a driver (+ passengers) when the camera is
//          close; they are built lazily and removed again when far. opts: { player, passengers, driverKind }.
//   seatCart(view, 'donkey'|'tanga', seed)  → coachman (+ passenger on the tanga) holding the reins on a makeCart() view
//   placeSeated(person, parent, { x, y, z, yaw })       → parent a seated person (hip over the point, y = floor)
//   mountRider(animal, { kind, seed, saddle:[x,y,z], clip='ride' }) → person on an animal Object3D (origin at saddle)
//   spawnStanding(parent, { kind?, role?, clip?, x, y, z, yaw, seed }) → standing crowd member / attendant / officer
//   createOfficer({ seed, clip })  → police officer ('stand_idle' | 'wave' | 'sit_drive')
//   tick(camera, dt)             → call once per frame after the traffic update: LOD, culling, mixers
//   setCaps({ cull, anim, max })  → tune distances / counts (phones use lower defaults)
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import { clone as cloneSkinned } from 'three/addons/utils/SkeletonUtils.js';
import { bend } from './bend.js';
import { hash3 } from './rng.js';

const COARSE = typeof matchMedia !== 'undefined' && matchMedia('(pointer: coarse)').matches;
const CAP = { cull: COARSE ? 45 : 75, anim: COARSE ? 18 : 30, max: COARSE ? 14 : 40 };
export function setCaps(c) {
  Object.assign(CAP, c);
}

// stage 'core' loads first (~4.5 MB), the rest ('more') is fetched once the first race is running
export const KINDS = {
  man_sk_white: { file: 'man_sk_white.glb', gender: 'm', w: 1.6, stage: 'core', roles: ['driver', 'passenger', 'rider', 'pedestrian'] },
  man_sk_brown: { file: 'man_sk_brown.glb', gender: 'm', w: 1.5, stage: 'core', roles: ['driver', 'passenger', 'rider', 'pedestrian'] },
  man_sk_maroon: { file: 'man_sk_maroon.glb', gender: 'm', w: 0.8, stage: 'core', roles: ['driver', 'passenger', 'rider', 'pedestrian'] },
  man_sk_beard: { file: 'man_sk_beard.glb', gender: 'm', w: 1.0, stage: 'core', roles: ['driver', 'passenger', 'rider', 'pedestrian'] },
  man_sk_sitting: { file: 'man_sk_sitting.glb', gender: 'm', w: 1.0, stage: 'core', roles: ['driver', 'passenger', 'rider', 'pedestrian'] },
  woman_hijab: { file: 'woman_hijab.glb', gender: 'f', w: 1.4, stage: 'core', roles: ['passenger', 'pedestrian'] },
  woman_office: { file: 'woman_office.glb', gender: 'f', w: 1.0, stage: 'core', roles: ['driver', 'passenger', 'pedestrian'] },
  police_officer: { file: 'police_officer.glb', gender: 'm', w: 0, stage: 'core', roles: ['police'] },
  old_man_walking: { file: 'old_man_walking.glb', gender: 'm', w: 0.5, stage: 'core', roles: ['pedestrian'] },
  man_kurta: { file: 'man_kurta.glb', gender: 'm', w: 1.0, stage: 'more', roles: ['driver', 'passenger', 'rider', 'pedestrian'] },
  man_kurta2: { file: 'man_kurta2.glb', gender: 'm', w: 0.8, stage: 'more', roles: ['driver', 'passenger', 'rider', 'pedestrian'] },
  man_pattern: { file: 'man_pattern.glb', gender: 'm', w: 1.0, stage: 'more', roles: ['driver', 'passenger', 'rider', 'pedestrian'] },
  man_sitting: { file: 'man_sitting.glb', gender: 'm', w: 0.9, stage: 'more', roles: ['driver', 'passenger'] },
  woman_saree: { file: 'woman_saree.glb', gender: 'f', w: 0.8, stage: 'more', roles: ['passenger', 'pedestrian'] },
  woman_modern: { file: 'woman_modern.glb', gender: 'f', w: 1.0, stage: 'more', roles: ['driver', 'passenger', 'pedestrian'] },
  woman_alina: { file: 'woman_alina.glb', gender: 'f', w: 0.7, stage: 'more', roles: ['driver', 'passenger', 'pedestrian'] }, // [park]
};

const LOADED = new Map(); // kind → { template, clips: Map, info, pool: [] }
const LOADING = new Map();
let loader = null;
const skinMats = new Map();

function personMat(m) {
  let n = skinMats.get(m);
  if (!n) {
    n = m.clone();
    if (n.transmission > 0) n.transmission = 0;
    n.envMapIntensity = 0.5; // cloth and skin: less mirror-like than the car paint
    bend(n, null, 'pplskin'); // skinning runs before project_vertex, so the bend applies to the posed mesh
    skinMats.set(m, n);
  }
  return n;
}

async function loadKind(id) {
  if (LOADED.has(id)) return;
  if (LOADING.has(id)) return LOADING.get(id);
  const k = KINDS[id];
  if (!k) return;
  loader ||= new GLTFLoader().setMeshoptDecoder(MeshoptDecoder);
  const p = loader
    .loadAsync('/models/people/' + k.file)
    .then((gltf) => {
      const scene = gltf.scene;
      scene.traverse((o) => {
        if (!o.isMesh) return;
        o.castShadow = o.receiveShadow = false;
        o.material = Array.isArray(o.material) ? o.material.map(personMat) : personMat(o.material);
        if (o.isSkinnedMesh) {
          o.computeBoundingSphere();
          o.boundingSphere.radius = Math.max(o.boundingSphere.radius * 1.6, 1.2);
          o.frustumCulled = true;
        }
      });
      const clips = new Map(gltf.animations.map((c) => [c.name, c]));
      // shared default pose (stand_idle frame 0) so a person without a clip stands arms-down
      const m = new THREE.AnimationMixer(scene);
      const idle = clips.get('stand_idle');
      if (idle) m.clipAction(idle).play();
      m.update(0);
      LOADED.set(id, { template: scene, clips, info: k, pool: [] });
    })
    .catch((e) => console.warn(`[people] could not load ${k.file}:`, e?.message || e))
    .finally(() => LOADING.delete(id));
  LOADING.set(id, p);
  return p;
}

export function loadPeople(what = 'core') {
  const ids = Array.isArray(what) ? what : Object.keys(KINDS).filter((id) => what === 'all' || KINDS[id].stage === what);
  return Promise.all(ids.map(loadKind));
}
export const peopleReady = () => LOADED.size > 0;
export const loadedKinds = () => [...LOADED.keys()]; // [render] warm-up
export const hasKind = (id) => LOADED.has(id);

// ---------------------------------------------------------------- picking (deterministic)
export function pickKind({ role = 'pedestrian', gender, seed = 0 }) {
  let list = Object.entries(KINDS).filter(([id, k]) => k.roles.includes(role) && (!gender || k.gender === gender) && LOADED.has(id) && k.w > 0);
  if (!list.length) list = Object.entries(KINDS).filter(([id, k]) => LOADED.has(id) && k.roles.includes(role));
  if (!list.length) return null;
  const tot = list.reduce((s, [, k]) => s + k.w, 0);
  let r = (hash3(seed, 17, 3) % 1) * tot;
  for (const [id, k] of list) if ((r -= k.w) <= 0) return id;
  return list[list.length - 1][0];
}

// ---------------------------------------------------------------- persons
const live = new Set(); // every person currently in use (for tick)
const ANIM_ALL = ['stand_idle', 'walk', 'sit_drive', 'sit_passenger', 'sit_reins', 'ride', 'wave'];

export function createPerson({ kind, clip = 'stand_idle', seed = 0, scale, phase } = {}) {
  const L = LOADED.get(kind);
  if (!L) return null;
  let p = L.pool.pop();
  if (!p) {
    const model = cloneSkinned(L.template);
    p = new THREE.Group();
    p.add(model);
    p.name = 'person_' + kind;
    p.userData.person = true;
    p.userData.fxCast = true; // [render] casts sun shadows
    p.model = model;
    p.mixer = new THREE.AnimationMixer(model);
    p.actions = new Map();
    p.kind = kind;
    p.info = L.info;
    p.cur = null;
    p.update = function (dt) {
      this.mixer.update(dt);
    };
    p.play = function (name, { fade = 0.25, t0 } = {}) {
      const clipObj = L.clips.get(name);
      if (!clipObj) return this;
      let a = this.actions.get(name);
      if (!a) this.actions.set(name, (a = this.mixer.clipAction(clipObj)));
      if (this.cur === a) return this;
      a.reset();
      if (t0 != null) a.time = t0 * clipObj.duration;
      a.enabled = true;
      a.play();
      if (this.cur && fade > 0) this.cur.crossFadeTo(a, fade, false);
      else if (this.cur) this.cur.stop();
      this.cur = a;
      this.clip = name;
      this.mixer.update(0);
      return this;
    };
    p.release = function () {
      this.parent?.remove(this);
      live.delete(this);
      this.position.set(0, 0, 0);
      this.rotation.set(0, 0, 0);
      this.scale.setScalar(1);
      this.visible = true;
      this.cur = null;
      this.mixer.stopAllAction();
      this.userData.anim = true;
      L.pool.push(this);
    };
  }
  p.scale.setScalar(scale ?? 0.97 + hash3(seed, 5, 1) * 0.06);
  p.visible = true;
  p.userData.cull = p.userData.animRange = p.userData.hideNear = p.userData.seatRole = undefined;
  p.mixer.timeScale = 1;
  p.cur = null;
  p.mixer.stopAllAction();
  p.play(ANIM_ALL.includes(clip) || L.clips.has(clip) ? clip : 'stand_idle', { fade: 0, t0: phase ?? hash3(seed, 9, 2) });
  p.dist = 0;
  live.add(p);
  return p;
}

export function placeSeated(person, parent, { x = 0, y = 0, z = 0, yaw = 0 } = {}) {
  person.position.set(x, y, z);
  person.rotation.y = yaw;
  parent.add(person);
  return person;
}

export function mountRider(animal, { kind, seed = 0, saddle = [0, 0, 0], clip = 'ride', scale } = {}) {
  kind ||= pickKind({ role: 'rider', gender: 'm', seed });
  const p = kind && createPerson({ kind, clip, seed, scale });
  if (!p) return null;
  p.position.set(...saddle);
  animal.add(p);
  return p;
}

export function spawnStanding(parent, { kind, role = 'pedestrian', gender, clip = 'stand_idle', x = 0, y = 0, z = 0, yaw = 0, seed = 0, scale } = {}) {
  kind ||= pickKind({ role, gender, seed });
  const p = kind && createPerson({ kind, clip, seed, scale });
  if (!p) return null;
  p.position.set(x, y, z);
  p.rotation.y = yaw;
  parent.add(p);
  return p;
}

export const createOfficer = ({ seed = 0, clip = 'stand_idle' } = {}) => createPerson({ kind: 'police_officer', clip, seed });

// ---------------------------------------------------------------- vehicle seating
// Per vehicle type: floor = height of the origin of a seated person above the ground (hip joint is 0.47 m above it),
// seats are [x, z] hip positions in the vehicle's frame (+x right, -z forward). Pakistan is right-hand drive: the
// driver sits at +x. Left-hand-drive imports are mirrored at load (models.json "mirror"), so every wheel is on the right.
const SEATS = {
  mehran: { floor: 0.14, s: 0.94, drv: [0.3, -0.05], pas: [-0.3, -0.05], rear: [[-0.3, 0.9], [0.3, 0.9]] },
  alto: { floor: 0.16, s: 0.95, drv: [0.3, -0.1], pas: [-0.3, -0.1], rear: [[-0.3, 0.85], [0.3, 0.85]] },
  cultus: { floor: 0.16, s: 0.96, drv: [0.33, -0.1], pas: [-0.33, -0.1], rear: [[-0.33, 0.9], [0.33, 0.9]] },
  corolla: { floor: 0.17, s: 0.98, drv: [0.36, -0.25], pas: [-0.36, -0.25], rear: [[-0.36, 0.75], [0.36, 0.75]] },
  civic: { floor: 0.15, s: 0.98, drv: [0.36, -0.05], pas: [-0.36, -0.05], rear: [[-0.36, 0.95], [0.36, 0.95]] },
  city: { floor: 0.17, s: 0.98, drv: [0.36, -0.05], pas: [-0.36, -0.05], rear: [[-0.36, 0.9], [0.36, 0.9]] },
  fortuner: { floor: 0.38, s: 1, drv: [0.38, -0.1], pas: [-0.38, -0.1], rear: [[-0.38, 0.85], [0.38, 0.85]] },
  landcruiser: { floor: 0.42, s: 1, drv: [0.4, -0.1], pas: [-0.4, -0.1], rear: [[-0.4, 0.85], [0.4, 0.85]] },
  hilux: { floor: 0.4, s: 1, drv: [0.38, -0.3], pas: [-0.38, -0.3], rear: [[-0.38, 0.5], [0.38, 0.5]] },
  bolan: { floor: 0.45, s: 0.95, drv: [0.3, -0.7], pas: [-0.3, -0.7], rear: [] },
  hiace: { floor: 0.5, s: 1, drv: [0.4, -1.2], pas: [-0.4, -1.2], rear: [[-0.4, 0.0], [0.4, 0.0], [-0.4, 1.1], [0.4, 1.1]] },
  police: { floor: 0.17, s: 0.98, drv: [0.36, -0.05], pas: [-0.36, -0.05], rear: [] },
  coach: { floor: 1.0, s: 1, drv: [0.55, -4.6], pas: null, rear: [] },
  truck: { floor: 1.0, s: 1, drv: [0.55, -3.9], pas: [-0.5, -3.9], rear: [] },
  tanker: { floor: 1.0, s: 1, drv: [0.55, -4.3], pas: [-0.5, -4.3], rear: [] },
  tractor: { floor: 1.14, s: 1, drv: [0, -2.0], pas: null, rear: [] },
};
export const SEAT_TABLE = SEATS;
// [people] merge: the real truck/tanker GLBs (orchestrator) have taller cabs than the procedural ones
const GLB_SEATS = {
  truck: { floor: 1.45, s: 1, drv: [0.5, -3.35], pas: [-0.5, -3.35], rear: [] },
  tanker: null, // GLB tanker is ~1.5 m wide (undersized cab): nobody fits, leave it empty
};

// fixed mix: men drive (9 in 10), families ride along
function occupantsFor(type, seed, opts) {
  const S = SEATS[type];
  if (!S) return [];
  const r = (n) => hash3(seed, 31, n);
  const out = [];
  const gDrv = r(1) < 0.08 && S.floor < 0.5 ? 'f' : 'm';
  out.push({ seat: 'drv', role: 'driver', gender: gDrv, clip: 'sit_drive', seed: seed ^ 0x51 });
  if (opts?.passengers === false) return out;
  if (type === 'coach') {
    for (let i = 0; i < 6; i++) if (r(10 + i) < 0.7) out.push({ seat: 'rowL', row: i, role: 'passenger', gender: r(20 + i) < 0.4 ? 'f' : 'm', clip: 'sit_passenger', seed: seed + i * 7 });
    return out;
  }
  const family = r(2) < 0.4;
  if (S.pas && r(3) < (family ? 0.95 : 0.3)) out.push({ seat: 'pas', role: 'passenger', gender: gDrv === 'f' ? (r(4) < 0.7 ? 'm' : 'f') : r(4) < (family ? 0.75 : 0.25) ? 'f' : 'm', clip: 'sit_passenger', seed: seed ^ 0x77 });
  const nr = S.rear.length ? (family ? 1 + Math.floor(r(5) * Math.min(3, S.rear.length)) : r(6) < 0.12 ? 1 : 0) : 0;
  for (let i = 0; i < nr; i++) out.push({ seat: 'rear', idx: i, role: 'passenger', gender: r(40 + i) < 0.6 ? 'f' : 'm', clip: 'sit_passenger', seed: seed + 99 * (i + 1) });
  return out;
}

// [people] set by main.js: in the first-person / bumper views the player's own seated driver is hidden (the cockpit
// draws its own rigged arms); with right-hand drive he sits exactly where the cockpit camera is.
export const PEOPLE_FLAGS = { hidePlayerDriver: false };
const seated = new Map(); // view → { placements, parent, persons:[], built }

// Vehicle: driver + passengers by type. view = makeVehicle() result (view.model is in the vehicle's ground frame).
export function seatVehicle(view, type, seed, opts = {}) {
  const S = view?.glb && type in GLB_SEATS ? GLB_SEATS[type] : SEATS[type]; // [people] merge: GLB truck/tanker seats
  if (!view || !S) return;
  const pl = [];
  for (const o of occupantsFor(type, seed | 0, opts)) {
    let x, z, yaw = 0;
    if (o.seat === 'drv') [x, z] = S.drv;
    else if (o.seat === 'pas') [x, z] = S.pas;
    else if (o.seat === 'rear') [x, z] = S.rear[o.idx];
    else [x, z] = [-0.55, -3.0 + o.row * 1.7];
    pl.push({ ...o, x, y: S.floor, z, yaw, s: S.s });
  }
  seated.set(view, { placements: pl, parent: view.model || view.root, persons: [], built: false, driverHide: !!opts.player });
}
// Donkey cart / tanga: coachman holding the reins (+ a passenger on the tanga's back bench). view = makeCart() result.
export function seatCart(view, kind, seed) {
  const pl = [];
  if (kind === 'donkey') pl.push({ role: 'driver', gender: 'm', clip: 'sit_reins', seed, x: 0, y: 0.48, z: 0.12, yaw: 0, s: 1 });
  else {
    pl.push({ role: 'driver', gender: 'm', clip: 'sit_reins', seed, x: 0, y: 1.2, z: 0.45, yaw: 0, s: 1 });
    if (hash3(seed, 8, 8) < 0.7) pl.push({ role: 'passenger', gender: hash3(seed, 8, 9) < 0.6 ? 'f' : 'm', clip: 'sit_passenger', seed: seed + 5, x: 0.05, y: 1.2, z: 1.45, yaw: Math.PI, s: 1 });
  }
  seated.set(view, { placements: pl, parent: view.root, persons: [], built: false });
}
export function unseatVehicle(view) {
  const s = seated.get(view);
  if (!s) return;
  for (const p of s.persons) p.release();
  seated.delete(view);
}
// [people] headroom: a seated person's head top sits ~SEATED_TOP * scale above their origin. Cast a ray down through
// the seat to find the roof (cached per car type + seat) and lower / shrink the occupant so the head stays under it.
// Fixes heads poking through roofs (e.g. the player's Corolla: hip 0.64 m, roof 1.33 m inside).
const SEATED_TOP = 1.36, HEAD_GAP = 0.1, _ray = new THREE.Raycaster(), _rv = new THREE.Vector3(), _down = new THREE.Vector3(0, -1, 0);
const roofCache = new Map();
function roofAbove(view, parent, x, z, minY, people) {
  const key = (view.type || view.glbKey || '?') + (view.glb ? ':glb' : '') + ':' + (parent.uuid.slice(0, 0)) + (view.glb?.obj?.name || '') + ':' + x.toFixed(2) + ':' + z.toFixed(2);
  if (roofCache.has(key)) return roofCache.get(key);
  parent.updateMatrixWorld(true);
  const meshes = [];
  const skip = new Set(people);
  const collect = (o) => {
    if (skip.has(o)) return; // never the occupants themselves (their eyes / hair are plain meshes)
    if (o.isMesh && !o.isSkinnedMesh && o.visible) meshes.push(o);
    for (const c of o.children) collect(c);
  };
  collect(parent);
  _ray.set(parent.localToWorld(_rv.set(x, 4, z)), _down);
  let roof = null;
  for (const h of _ray.intersectObjects(meshes, false)) {
    const ly = parent.worldToLocal(h.point.clone()).y;
    if (ly > minY) { roof = ly; break; } // first surface above the head line = the roof (open beds / bikes: none)
  }
  roofCache.set(key, roof);
  return roof;
}
function fitHeadroom(view, s, o, p) {
  const roof = roofAbove(view, s.parent, o.x, o.z, o.y + 0.9, [...s.persons, p]);
  if (roof == null) return;
  const room = roof - HEAD_GAP;
  let y = o.y, sc = o.s || 1;
  if (y + SEATED_TOP * sc <= room) return;
  y = Math.max(o.y - 0.14, room - SEATED_TOP * sc); // sink into the cushion a little first (at most 12 cm)
  if (y + SEATED_TOP * sc > room) sc = Math.max(0.78, (room - y) / SEATED_TOP); // then a smaller person
  p.position.y = y;
  p.scale.multiplyScalar(sc / (o.s || 1));
}
function fill(view, s) {
  for (const o of s.placements) {
    const kind = o.kind || pickKind({ role: o.role, gender: o.gender, seed: o.seed });
    if (!kind) continue;
    const p = createPerson({ kind, clip: o.clip, seed: o.seed });
    if (!p) continue;
    p.scale.multiplyScalar(o.s || 1);
    placeSeated(p, s.parent, o);
    if (o.x != null && o.z != null) fitHeadroom(view, s, o, p); // [people] keep heads under the roof
    p.userData.seatRole = o.role;
    p.userData.hideNear = s.driverHide;
    s.persons.push(p);
  }
  s.built = true;
}

// ---------------------------------------------------------------- per-frame
const _v = new THREE.Vector3();
let _acc = 0;
export function tick(camera, dt = 0.016) {
  const cx = camera.position.x, cz = camera.position.z;
  // seat / unseat vehicles by distance (a few times a second is plenty)
  _acc += dt;
  if (_acc > 0.15 && LOADED.size) {
    _acc = 0;
    let count = 0;
    const near = [];
    for (const [view, s] of seated) {
      const p = view.root.position;
      const d = Math.hypot(p.x - cx, p.z - cz);
      near.push([d, view, s]);
    }
    near.sort((a, b) => a[0] - b[0]);
    for (const [d, view, s] of near) {
      const want = d < CAP.cull && count < CAP.max;
      if (want) {
        if (!s.built) fill(view, s);
        count += s.persons.length;
      } else if (s.built) {
        for (const p of s.persons) p.release();
        s.persons.length = 0;
        s.built = false;
      }
    }
  }
  for (const p of live) {
    const e = p.matrixWorld.elements;
    const d = Math.hypot(e[12] - cx, e[14] - cz);
    p.dist = d;
    const dy = e[13] - camera.position.y;
    const hide = d > (p.userData.cull || CAP.cull) || (p.userData.seatRole === 'driver' && p.userData.hideNear && (PEOPLE_FLAGS.hidePlayerDriver || (d < 0.9 && Math.abs(dy) < 1)));
    if (p.visible === hide) p.visible = !hide;
    if (!hide && d < (p.userData.animRange ?? CAP.anim)) p.update(dt); // animRange 0 = driven by its owner (cockpit arms, bike rider): `||` re-ran the clip over their IK
  }
}
