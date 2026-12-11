// Optional real 3D models. Put .glb files in public/models/ and list them in public/models/models.json:
//   { "corolla": { "file": "corolla.glb" }, "mehran": { "file": "mehran.glb", "rotateY": 0, "paint": ["Body"] },
//     "dog": { "file": "dog.glb" }, "donkey": { "file": "donkey.glb", "height": 1.7 } }
// • Vehicle keys (mehran, corolla, coach, …) replace the built-in bodies: each model is turned to face forward,
//   scaled to the real size of that vehicle, set on the ground, and its paint material is recoloured per car.
// • Any other key (dog, donkey, horse, cart_donkey, cart_tanga, …) is a generic asset: glbAsset(key) returns a fresh
//   copy (own skeleton, so it animates on its own) and animator() plays its idle / walk / trot / run / gallop clips
//   at the speed it moves over the ground. Anything without a file keeps the built-in shapes.
// Meshopt-compressed files (tools/optimize-models.mjs) load too, and a vehicle's "lod" file (its far-away copy) is
// drawn instead of the full model beyond LOD_DIST.
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import { clone as cloneSkinned } from 'three/addons/utils/SkeletonUtils.js';
import { bend } from './bend.js';
import { pivotWheels, wheelRig } from './wheels.js'; // [wheels]

export const GLB = new Map(); // vehicle type → { template, size }
const ASSETS = new Map(); // other key → { template, animations, cfg }
const PAINT_RE = /paint|body|carpaint|car_paint|exterior|shell/i;
const NOT_PAINT_RE = /glass|window|tyre|tire|wheel|rim|chrome|light|lamp|interior|seat|black|rubber|plastic|grill/i;

// Real-world size of the generic assets, measured standing (idle pose): total height incl. head/ears, or length.
const ASSET_SIZE = {
  dog: { height: 0.82 }, // ≈0.6 m at the shoulder, a medium desi street dog
  donkey: { height: 1.7 }, // ≈1.2 m at the shoulder
  horse: { height: 2.25 }, // ≈1.6 m at the withers
  cart_donkey: { length: 2.4 }, // flat cart incl. shafts, without the donkey
  cart_tanga: { length: 3.2 },
};

const HD_CFG = new Map(); // base type -> { key, cfg }
const HD_LOAD = new Map(); // base type -> Promise<boolean>
let HD_DIMS = null;
/** [cars] load the high-detail copy of a vehicle type (the player's own car); resolves true when it is ready */
export function loadHd(type) {
  const e = HD_CFG.get(type);
  if (!e) return Promise.resolve(false);
  if (GLB.has(e.key)) return Promise.resolve(true);
  if (!HD_LOAD.has(type)) {
    const loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder);
    HD_LOAD.set(type, loader.loadAsync('/models/' + e.cfg.file).then((gltf) => {
      const dim = HD_DIMS?.(type);
      if (!dim?.l) return false;
      GLB.set(e.key, Object.assign(prepare(gltf.scene, e.cfg, dim, null), { mirror: !!e.cfg.mirror }));
      return true;
    }).catch((err) => {
      console.warn(`[models] high-detail ${type} failed:`, err?.message || err);
      return false;
    }));
  }
  return HD_LOAD.get(type);
}
export const hdKey = (type) => (HD_CFG.has(type) && GLB.has(HD_CFG.get(type).key) ? HD_CFG.get(type).key : null);

export async function loadModels(dimsOf, onProgress) {
  let list;
  try {
    const r = await fetch('/models/models.json', { cache: 'no-cache' });
    if (!r.ok) return 0;
    list = await r.json();
  } catch {
    return 0;
  }
  // [cars] high-detail player copies ("hd": true, "of": base key) are loaded on demand (loadHd), not at boot
  for (const [k, v] of Object.entries(list)) if (v && v.hd) HD_CFG.set(v.of || k.replace(/_hd$/, ''), { key: k, cfg: v });
  HD_DIMS = dimsOf;
  const entries = Object.entries(list).filter(([k, v]) => !k.startsWith('_') && v && !v.hd);
  if (!entries.length) return 0;
  const loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder);
  let done = 0;
  await Promise.all(
    entries.map(async ([key, cfg]) => {
      if (typeof cfg === 'string') cfg = { file: cfg };
      try {
        const gltf = await loader.loadAsync('/models/' + cfg.file);
        let dim = null;
        try {
          dim = dimsOf?.(key); // vehicle types have built-in dimensions; anything else throws / returns nothing
        } catch {}
        if (dim?.l && !cfg.asset) {
          // optional far copy (tools/optimize-models.mjs writes <key>_lod.glb): same frame, so it gets the same fit
          const lo = cfg.lod ? await loader.loadAsync('/models/' + cfg.lod).catch(() => null) : null;
          GLB.set(key, Object.assign(prepare(gltf.scene, cfg, dim, lo?.scene), { mirror: !!cfg.mirror })); // [rhd] mirror: left-hand-drive model -> RHD
        }
        else ASSETS.set(key, prepareAsset(gltf, cfg, key));
      } catch (e) {
        console.warn(`[models] could not load ${cfg.file} for "${key}":`, e?.message || e);
      }
      onProgress?.(++done, entries.length);
    }),
  );
  return GLB.size;
}

function prepare(scene, cfg, dim, loScene) {
  const inner = new THREE.Group();
  inner.add(scene);
  const yaw0 = scene.rotation.y;
  // our vehicles face -Z; glTF cars usually face +Z → turn 180° unless told otherwise
  let yaw = cfg.rotateY != null ? THREE.MathUtils.degToRad(cfg.rotateY) : Math.PI;
  scene.rotation.y += yaw;
  inner.updateMatrixWorld(true);
  // exact (per-vertex) bounds: the fast box of a rotated node's local box can be far too big
  let box = new THREE.Box3().setFromObject(inner, true);
  let size = box.getSize(new THREE.Vector3());
  if (cfg.rotateY == null && size.x > size.z * 1.15) {
    scene.rotation.y += Math.PI / 2; // long side along X → turn it to run along Z
    inner.updateMatrixWorld(true);
    box = new THREE.Box3().setFromObject(inner, true);
    size = box.getSize(new THREE.Vector3());
  }
  const s = cfg.scale ?? dim.l / Math.max(size.z, 1e-6);
  const skinned = pivotWheels(scene, s); // [wheels] wheel joints (rest pose = the source's, so the fit is unchanged)
  inner.scale.setScalar(s);
  inner.updateMatrixWorld(true);
  box = new THREE.Box3().setFromObject(inner, true);
  const c = box.getCenter(new THREE.Vector3());
  inner.position.set(-c.x, -box.min.y + (cfg.lift ?? 0), -c.z);

  const paintNames = cfg.paint ? [].concat(cfg.paint).map((p) => p.toLowerCase()) : null;
  // "paint" names match exactly when a material has that exact name, else as part of the name
  const allNames = new Set();
  scene.traverse((o) => o.isMesh && [].concat(o.material).forEach((m) => allNames.add((m.name || '').toLowerCase())));
  const exact = paintNames?.some((p) => allNames.has(p));
  const converted = new Map();
  let lo = null;
  if (loScene) {
    loScene.rotation.y += scene.rotation.y - yaw0;
    lo = new THREE.Group();
    lo.add(loScene);
    lo.scale.copy(inner.scale);
    lo.position.copy(inner.position);
  }
  const convert = (o) => {
    if (!o.isMesh) return;
    o.castShadow = o.receiveShadow = false;
    const mats = Array.isArray(o.material) ? o.material : [o.material];
    const out = mats.map((m) => {
      let n = converted.get(m);
      if (!n) {
        n = bend(cheap(m.clone()), null, 'glb');
        const name = (m.name || '').toLowerCase();
        n.userData.paint = paintNames ? paintNames.some((p) => (exact ? name === p : name.includes(p))) : PAINT_RE.test(name) && !NOT_PAINT_RE.test(name);
        converted.set(m, n);
      }
      return n;
    });
    o.material = Array.isArray(o.material) ? out : out[0];
    o.userData.paint = out.some((m) => m.userData.paint);
  };
  scene.traverse(convert);
  loScene?.traverse(convert);
  const template = new THREE.Group();
  template.add(inner);
  let far = null;
  if (lo) {
    far = new THREE.Group();
    far.add(lo);
  }
  return { template, far, size: box.getSize(new THREE.Vector3()), skinned };
}

// Glass with physical transmission makes three.js render the whole scene again every frame: plain see-through instead
function cheap(m) {
  if (m.transmission > 0) {
    m.transmission = 0;
    m.transparent = true;
    m.opacity = Math.min(m.opacity, 0.35);
    m.depthWrite = false;
  }
  // [people] near-black tinted window glass: lighter so the occupants show through (still reads as tinted glass)
  if (m.transparent && m.opacity > 0.3 && m.opacity < 0.95 && m.color.r + m.color.g + m.color.b < 0.12 && !/lamp|light|lens|lamba|led/i.test(m.name || '')) m.opacity = 0.26;
  // [integrate] dark window glass at 0.26 let the sunlit cabin show through so clearly that cars (the Civic most)
  // looked roofless from the chase camera: a bit denser and glossy, so it reads as tinted glass with sky reflections
  if (m.transparent && m.opacity > 0.2 && m.opacity < 0.3 && m.color.r + m.color.g + m.color.b < 0.12 && !/lamp|light|lens|lamba|led|plate/i.test(m.name || '')) {
    m.opacity = 0.5;
    if ('roughness' in m) { m.roughness = Math.min(m.roughness, 0.08); m.metalness = 0; m.envMapIntensity = 1.6; }
  }
  return m;
}

// ---------------------------------------------------------------- generic (animated) assets
// clip names → gaits, by word (Armature|Walk_Cycle, horse_trot, RunFast, …); turns, attacks, transitions etc. are skipped
const GAIT_WORDS = { idle: ['idle', 'stand', 'breath', 'survey', 'wait', 'look'], walk: ['walk'], trot: ['trot', 'jog', 'pace'], run: ['run', 'canter', 'lope', 'sprint'], gallop: ['gallop'] };
const NOT_GAIT = ['attack', 'death', 'die', 'dead', 'hit', 'hurt', 'damage', 'jump', 'eat', 'graze', 'drink', 'sit', 'lie', 'lay', 'sleep', 'turn', 'left', 'right', 'back', 'swim', 'roll', 'shake', 'start', 'stop', 'to', 'bite', 'bark', 'howl', 'fall', 'rear', 'kick', 'strafe', 'crouch', 'sneak', 'limp', 'injur', 'pose', 'transition', 'pee', 'poop', 'dig'];
const words = (s) => s.replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase().split(/[^a-z]+/).filter(Boolean);
const hasWord = (ws, list) => ws.some((w) => list.some((l) => (l.length < 3 ? w === l : w.startsWith(l))));
// natural ground speed of each gait (m/s) for an animal 1 m tall; scaled by √height (dynamic similarity)
const GAIT_SPEED = { walk: 1.25, trot: 2.7, run: 4.6, gallop: 7.2 };

function prepareAsset(gltf, cfg, key) {
  const scene = gltf.scene;
  const def = ASSET_SIZE[key] || {};
  const turn = new THREE.Group();
  const inner = new THREE.Group();
  const template = new THREE.Group();
  turn.add(scene);
  inner.add(turn);
  template.add(inner);
  const clips = [...(gltf.animations || [])];
  nameAnimatedNodes(scene, clips); // tracks on unnamed nodes bind by uuid, which a clone doesn't keep
  // "clips": { "walk": "Take 001@3.1-4.47" } cuts a looping range (seconds) out of one long take
  for (const spec of Object.values(cfg.clips || {})) {
    const m = /^(.+)@([\d.]+)-([\d.]+)$/.exec(spec);
    const src = m && !clips.some((c) => c.name === spec) && clips.find((c) => c.name === m[1]);
    if (src && +m[3] > +m[2]) clips.push(subclip(src, +m[2], Math.min(+m[3], src.duration), spec));
  }
  template.updateMatrixWorld(true);
  const rootSpeed = new Map(clips.map((c) => [c, stripRootMotion(c, scene)])); // in-place cycles; remember their speed

  // pick the clips (models.json "clips": { "walk": "<clip name>" } overrides), then stand the model in its idle
  // (or walk) pose to measure it
  const pick = {};
  for (const gait of Object.keys(GAIT_WORDS)) {
    const forced = cfg.clips?.[gait] && clips.find((c) => c.name === cfg.clips[gait]);
    if (forced) {
      pick[gait] = forced;
      continue;
    }
    const named = clips.filter((c) => hasWord(words(c.name), GAIT_WORDS[gait]));
    const clean = named.filter((c) => !hasWord(words(c.name), NOT_GAIT));
    const list = clean.length ? clean : gait === 'idle' ? named : [];
    if (list.length) pick[gait] = list.sort((a, b) => a.name.length - b.name.length)[0];
  }
  if (!Object.keys(pick).length && clips.length) pick.walk = clips[0]; // one unnamed clip ("Take 001"): call it a walk
  const pose = pick.idle || pick.walk || pick.trot || pick.run || clips[0];
  if (pose) {
    const m = new THREE.AnimationMixer(scene);
    m.clipAction(pose).play();
    m.update(0); // leave the template in this pose (clones start from it, far animals keep it)
  }
  template.updateMatrixWorld(true);

  // face -Z: point the head (if the rig/mesh names one) forward, else assume glTF's +Z front like the cars
  let yaw = Math.PI;
  if (cfg.rotateY != null) yaw = THREE.MathUtils.degToRad(cfg.rotateY);
  else {
    const box0 = new THREE.Box3().setFromObject(scene, true);
    const head = findHead(scene);
    if (head) {
      const c = box0.getCenter(new THREE.Vector3());
      const h = head.getWorldPosition(new THREE.Vector3()).sub(c);
      const phi = Math.atan2(h.x, h.z); // angle from +Z towards +X
      yaw = Math.round((Math.PI - phi) / (Math.PI / 2)) * (Math.PI / 2);
    } else {
      const sz = box0.getSize(new THREE.Vector3());
      if (sz.x > sz.z * 1.15) yaw += Math.PI / 2;
    }
  }
  turn.rotation.y = yaw;
  template.updateMatrixWorld(true);
  let box = new THREE.Box3().setFromObject(inner, true);
  let size = box.getSize(new THREE.Vector3());
  const H = cfg.height ?? (cfg.length == null ? def.height : null);
  const L = cfg.length ?? def.length;
  const s = cfg.scale ?? (H ? H / Math.max(size.y, 1e-6) : L ? L / Math.max(size.z, 1e-6) : 1);
  inner.scale.setScalar(s);
  template.updateMatrixWorld(true);
  box = new THREE.Box3().setFromObject(inner, true);
  const c = box.getCenter(new THREE.Vector3());
  inner.position.set(-c.x, -box.min.y + (cfg.lift ?? 0), -c.z);
  template.updateMatrixWorld(true);
  size = box.getSize(new THREE.Vector3());

  const converted = new Map();
  scene.traverse((o) => {
    if (!o.isMesh) return;
    o.castShadow = o.receiveShadow = false;
    if (o.isSkinnedMesh) {
      // culling sphere from the standing pose, with room for swinging legs/heads (copied by every clone)
      o.computeBoundingSphere();
      o.boundingSphere.radius *= 1.5;
    }
    const bk = o.isSkinnedMesh ? 'glbskin' : 'glb';
    const mats = Array.isArray(o.material) ? o.material : [o.material];
    const out = mats.map((m) => {
      const id = m.uuid + bk;
      let n = converted.get(id);
      if (!n) {
        n = bend(cheap(m.clone()), null, bk); // skinning runs before project_vertex, so the bend applies to the posed mesh
        n.userData.bendKey = bk;
        converted.set(id, n);
      }
      return n;
    });
    o.material = Array.isArray(o.material) ? out : out[0];
  });

  const height = size.y;
  const gaits = ['walk', 'trot', 'run', 'gallop']
    .filter((g) => pick[g])
    .map((g) => {
      const clip = pick[g];
      const rs = rootSpeed.get(clip) * s;
      const speed = cfg.speeds?.[g] ?? cfg.speeds?.[clip.name] ?? (rs > 0.2 ? rs : GAIT_SPEED[g] * Math.sqrt(Math.max(height, 0.2)));
      return { gait: g, clip, speed };
    })
    .sort((a, b) => a.speed - b.speed);
  const legs = gaits.length ? null : findLegs(template, height);
  const info = { ...cfg, key, size, gaits, idle: pick.idle || null, legs };
  if (legs) console.info(`[models] ${key}: no walk/run clip, legs swung procedurally`);
  if (gaits.length || pick.idle)
    console.info(`[models] ${key}: ${[pick.idle && `idle "${pick.idle.name}"`, ...gaits.map((g) => `${g.gait} "${g.clip.name}" ${g.speed.toFixed(2)} m/s`)].filter(Boolean).join(', ')}`);
  return { template, animations: clips, cfg: info };
}

function nameAnimatedNodes(scene, clips) {
  let n = 0;
  for (const clip of clips) {
    for (const track of clip.tracks) {
      const { nodeName } = THREE.PropertyBinding.parseTrackName(track.name);
      if (scene.getObjectByName(nodeName)) continue;
      const node = scene.getObjectByProperty('uuid', nodeName);
      if (!node) continue;
      if (!node.name) node.name = `glbnode_${n++}`;
      track.name = node.name + track.name.slice(nodeName.length);
    }
  }
}

// Clips that walk the animal forward (root motion) would drift and snap back every loop: remove the drift from
// the root bone so the cycle plays in place, and return the speed it walked at (scene units per second).
function stripRootMotion(clip, scene) {
  let speed = 0, size = 0;
  for (const track of clip.tracks) {
    const { nodeName, propertyName } = THREE.PropertyBinding.parseTrackName(track.name);
    if (propertyName !== 'position') continue;
    const node = scene.getObjectByName(nodeName);
    if (!node || !isRootOfRig(node)) continue;
    const t = track.times, v = track.values, n = t.length, T = t[n - 1] - t[0];
    if (n < 2 || T <= 0 || v.length !== n * 3) continue;
    const d = new THREE.Vector3(v[(n - 1) * 3] - v[0], v[(n - 1) * 3 + 1] - v[1], v[(n - 1) * 3 + 2] - v[2]);
    const w = d.clone().transformDirection(node.parent.matrixWorld).multiplyScalar(d.length() * node.parent.matrixWorld.getMaxScaleOnAxis());
    const horiz = Math.hypot(w.x, w.z);
    size ||= new THREE.Box3().setFromObject(scene).getSize(new THREE.Vector3()).length();
    if (horiz < size * 0.05) continue;
    for (let i = 0; i < n; i++) {
      const f = (t[i] - t[0]) / T;
      v[i * 3] -= d.x * f;
      v[i * 3 + 1] -= d.y * f;
      v[i * 3 + 2] -= d.z * f;
    }
    speed = Math.max(speed, horiz / T);
  }
  return speed;
}
// a [from, to] seconds range of a clip as its own clip, with exact (interpolated) keys at both ends so it loops
function subclip(clip, from, to, name) {
  const tracks = clip.tracks.map((tr) => {
    const times = [from, ...Array.from(tr.times).filter((t) => t > from + 1e-4 && t < to - 1e-4), to];
    const size = tr.getValueSize() / (tr.createInterpolant.isInterpolantFactoryMethodGLTFCubicSpline ? 3 : 1);
    const values = new Float32Array(times.length * size);
    const it = tr.createInterpolant(new Float32Array(size));
    times.forEach((t, i) => values.set(it.evaluate(t), i * size));
    const out = new tr.constructor(tr.name, times.map((t) => t - from), values);
    if (tr.getInterpolation() === THREE.InterpolateDiscrete) out.setInterpolation(THREE.InterpolateDiscrete);
    return out;
  });
  return new THREE.AnimationClip(name, to - from, tracks);
}

// Rigs with no walk/run clip (the dog has only idle/sit/roll): find the four legs (bone chains from the lowest bones
// up to where they join the body) so the animator can swing them itself. Paths are child indices, valid in clones.
function findLegs(template, height) {
  const bones = [];
  template.traverse((o) => o.isBone && bones.push(o));
  const pos = new Map(bones.map((b) => [b, b.getWorldPosition(new THREE.Vector3())]));
  const low = bones.filter((b) => pos.get(b).y < height * 0.12);
  // lowest bones (toe tips), joined per paw: toes whose common parent is still low are one foot
  const feet = [];
  for (const b of low.filter((b) => !low.some((o) => o !== b && isAncestor(b, o)))) {
    const i = feet.findIndex((f) => pos.get(lca(f, b))?.y < height * 0.25);
    if (i < 0) feet.push(b);
    else feet[i] = lca(feet[i], b);
  }
  if (feet.length !== 4) return null;
  const legs = feet.map((foot) => {
    let top = foot;
    while (top.parent?.isBone && feet.filter((f) => isAncestor(top.parent, f)).length === 1) top = top.parent;
    const chain = [];
    for (let b = foot; b !== top.parent; b = b.parent) chain.unshift(b);
    if (chain.length < 3) return null;
    const hTop = pos.get(chain[0]).y;
    let flex = chain[2];
    for (const b of chain.slice(2, -1)) if (Math.abs(pos.get(b).y - hTop * 0.45) < Math.abs(pos.get(flex).y - hTop * 0.45)) flex = b;
    const axis = (b) => new THREE.Vector3(1, 0, 0).applyQuaternion(b.parent.getWorldQuaternion(new THREE.Quaternion()).invert());
    return { bones: [chain[0], chain[1], flex].map((b) => ({ path: pathOf(template, b), axis: axis(b), q0: b.quaternion.clone() })), z: pos.get(chain[0]).z, x: pos.get(foot).x };
  });
  if (legs.includes(null)) return null;
  const zMid = legs.reduce((s, l) => s + l.z, 0) / 4;
  const xMid = legs.reduce((s, l) => s + l.x, 0) / 4;
  for (const l of legs) l.slot = (l.z < zMid ? 'F' : 'B') + (l.x < xMid ? 'L' : 'R'); // front is -Z
  return new Set(legs.map((l) => l.slot)).size === 4 ? legs : null;
}
const isAncestor = (a, b) => {
  for (let p = b.parent; p; p = p.parent) if (p === a) return true;
  return false;
};
const lca = (a, b) => {
  for (let p = a; p; p = p.parent) if (p === b || isAncestor(p, b)) return p;
  return null;
};
const pathOf = (root, o) => {
  const p = [];
  for (; o !== root; o = o.parent) p.unshift(o.parent.children.indexOf(o));
  return p;
};
const atPath = (root, p) => p.reduce((o, i) => o?.children[i], root);
// footfall phase (fraction of a stride) per leg: lateral walk, and a rotary gallop for running
const LEG_PHASE = { walk: { BL: 0, FL: 0.25, BR: 0.5, FR: 0.75 }, run: { BL: 0, BR: 0.12, FL: 0.45, FR: 0.57 } };

function isRootOfRig(node) {
  if (node.isBone) return !node.parent?.isBone;
  let bones = false;
  node.traverse((o) => (bones ||= o.isBone && o !== node));
  return bones;
}
function findHead(scene) {
  let best = null;
  scene.traverse((o) => {
    if (best?.isBone || !/head|nose|snout|muzzle|jaw/i.test(o.name) || /headlight|forehead|behead/i.test(o.name)) return;
    if (!best || o.isBone) best = o;
  });
  return best;
}

export const hasGlb = (key) => ASSETS.has(key) || GLB.has(key);

// A fresh copy of a generic asset: { scene, animations, cfg } (scene: ground-centred, facing -Z, real size), or null.
export function glbAsset(key) {
  const a = ASSETS.get(key);
  if (!a) return null;
  return { scene: cloneSkinned(a.template), animations: a.animations, cfg: a.cfg };
}

// Plays an asset's gaits by ground speed: idle when standing, otherwise the walk/trot/run/gallop clip whose natural
// speed is closest, time-scaled to the actual speed (so feet don't slide), cross-fading in step when it changes.
export function animator(asset, phase = Math.random()) {
  const { gaits, idle } = asset.cfg;
  if (!gaits.length && !idle) return null;
  const mixer = new THREE.AnimationMixer(asset.scene);
  const STAND = idle ? { gait: 'idle', clip: idle, speed: 0 } : { ...gaits[0], still: true };
  let cur = null, curG = null, vel = 0;
  const legSwing = asset.cfg.legs && legSwinger(asset, phase);
  const choose = (v) => {
    if (v < 0.25 || !gaits.length) return STAND;
    let best = gaits[0], be = Infinity;
    for (const g of gaits) {
      const e = Math.abs(Math.log(v / g.speed)) - (g === curG ? 0.15 : 0); // a little hysteresis
      if (e < be) (be = e), (best = g);
    }
    return best;
  };
  return {
    mixer,
    speed(v) {
      const g = choose(v);
      if (g !== curG) {
        const a = mixer.clipAction(g.clip);
        if (cur && a !== cur) {
          a.reset();
          a.time = g.speed && curG.speed ? (cur.time / curG.clip.duration) * g.clip.duration : 0; // keep the footfall phase
          a.play();
          cur.crossFadeTo(a, 0.3, false);
        } else if (!cur) {
          a.time = phase * g.clip.duration;
          a.play();
        }
        cur = a;
        curG = g;
      }
      cur.timeScale = g.still ? 0 : g.speed ? Math.min(asset.cfg.maxTimeScale ?? 2.5, Math.max(0.35, v / g.speed)) : 1; // [people]
      vel = v;
    },
    update(dt) {
      mixer.update(dt);
      legSwing?.(dt, vel);
    },
  };
}

// Procedural stride for rigs without locomotion clips (asset.cfg.legs): swing each leg about the body's sideways axis
// on top of the idle clip, with the lower joint folding as the paw comes forward. Eases in/out when starting/stopping.
function legSwinger(asset, phase) {
  const legs = asset.cfg.legs.map((l) => ({ slot: l.slot, bones: l.bones.map((b) => ({ ...b, o: atPath(asset.scene, b.path) })) }));
  if (legs.some((l) => l.bones.some((b) => !b.o))) return null;
  const H = Math.max(asset.cfg.size.y, 0.2);
  let amp = 0, cyc = phase, rest = true;
  const set = (b, angle) => b.o.quaternion.setFromAxisAngle(b.axis, angle).multiply(b.q0);
  return (dt, v) => {
    const target = v < 0.25 ? 0 : 1;
    amp = target > amp ? Math.min(1, amp + dt * 4) : Math.max(0, amp - dt * 4);
    if (!amp && rest) return; // idle clip has the legs
    rest = !amp;
    const run = v > 1.5 * Math.sqrt(H);
    cyc = (cyc + dt * 1.1 * Math.sqrt(Math.max(v, 0.6) / H)) % 1; // strides per second, dynamic similarity
    const A = (run ? 0.55 : 0.32) * amp, B = (run ? 0.9 : 0.5) * amp;
    for (const l of legs) {
      const p = (cyc + LEG_PHASE[run ? 'run' : 'walk'][l.slot]) * Math.PI * 2;
      const [hip, upper, flex] = l.bones;
      set(hip, Math.sin(p) * A * 0.5);
      set(upper, Math.sin(p) * A * 0.5);
      if (flex !== upper) set(flex, -Math.max(0, Math.cos(p)) * B);
    }
  };
}

// Multiply an asset's own colours/textures by a tint (stray dogs come in many coats); null restores the original.
const tintCache = new Map();
export function tintGlb(obj, color) {
  const c = color == null ? null : new THREE.Color(color);
  const tint = (m) => {
    const key = m.uuid + '|' + color;
    let t = tintCache.get(key);
    if (!t) {
      t = m.clone();
      t.color = m.color.clone().multiply(c);
      bend(t, null, m.userData.bendKey || 'glb');
      tintCache.set(key, t);
    }
    return t;
  };
  obj.traverse((o) => {
    if (!o.isMesh) return;
    const base = (o.userData.baseMat ??= o.material);
    o.material = !c ? base : Array.isArray(base) ? base.map(tint) : tint(base);
  });
}

// ---- per-car paint for GLB models
const paintCache = new Map();
// [cars] real car paint = coloured base coat under a glossy clear coat. Phones keep the cheaper standard material.
const PAINT_PHYS = typeof matchMedia === 'undefined' || !matchMedia('(pointer: coarse)').matches;
function carPaint(base, color) {
  if (!PAINT_PHYS || !base.isMeshStandardMaterial) return base.clone();
  const m = new THREE.MeshPhysicalMaterial();
  THREE.MeshStandardMaterial.prototype.copy.call(m, base); // keep the model's normal / AO maps, side, name…
  // keep the model's own base coat (its metalness / roughness already read as that car's paint) and add the
  // lacquer: a thin, sharp clear-coat reflection over it
  m.clearcoat = 0.6;
  m.clearcoatRoughness = 0.06;
  return m;
}
function paintMat(base, color) {
  const key = base.uuid + '|' + color;
  let m = paintCache.get(key);
  if (!m) {
    m = carPaint(base, color);
    m.color = new THREE.Color(color);
    if (m.map) m.map = null; // a baked paint texture would fight the new colour
    m.vertexColors = false; // …and so would vertex colours (some models tint the body with them)
    if (m.specularColor) m.specularColor.setRGB(1, 1, 1); // and a tinted specular layer (KHR_materials_specular)
    bend(m, null, 'glb');
    paintCache.set(key, m);
  }
  return m;
}
const charMat = bend(new THREE.MeshStandardMaterial({ color: 0x2a221c, roughness: 0.95, metalness: 0.1 }), null, 'glbchar');

// beyond this the far copy (if any) is drawn: ~5k triangles and 1–3 draw calls instead of ~60k and dozens
const LOD_DIST = typeof matchMedia !== 'undefined' && matchMedia('(pointer: coarse)').matches ? 28 : 50;
export function glbInstance(type) {
  const g = GLB.get(type);
  if (!g) return null;
  let obj = g.skinned ? cloneSkinned(g.template) : g.template.clone(true); // [wheels] own joints per copy
  const near = obj; // [wheels]
  if (g.far) {
    const lod = new THREE.LOD();
    lod.addLevel(obj, 0);
    lod.addLevel(g.far.clone(true), LOD_DIST, 0.1);
    obj = lod;
  }
  const wheels = wheelRig(near, g.far ? obj : null); // [wheels]
  const paints = [];
  obj.traverse((o) => {
    if (o.isMesh) {
      o.userData.baseMat = o.material;
      if (o.userData.paint) paints.push(o);
    }
  });
  return { obj, paints, wheels, mirror: !!g.mirror }; // [rhd]
}

export function paintGlb(paints, color) {
  for (const o of paints) {
    const base = o.userData.baseMat;
    o.material = Array.isArray(base) ? base.map((m) => (m.userData.paint ? paintMat(m, color) : m)) : paintMat(base, color);
  }
}

export function charGlb(obj) {
  obj.traverse((o) => {
    if (o.isMesh) o.material = Array.isArray(o.material) ? o.material.map(() => charMat) : charMat;
  });
}
