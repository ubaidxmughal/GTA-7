// [buildings] Real Punjab / Potohar roadside buildings: compounds with char-diwari walls, villages, bazaar towns, brick kilns,
// factories and dhabas. Real GLB houses / chimneys / mosque are drawn as InstancedMesh (one draw call per part variant,
// near + far LOD); everything procedural (walls, gates, shop fronts, kiln bodies, brick stacks, tanks, charpais...) is one
// textured mesh per chunk that samples a small generated atlas. All materials go through bend() (curved world) and the
// whole layout is a pure function of the chunk index (+ terrain), so it is identical on every client. Cosmetic only.
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import { bend } from './bend.js';
import { KM } from './config.js';
import { layoutChunk } from './buildlayout.js';
import { atlasMaterial, VARIANTS, FILES } from './buildkit.js';

const loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder);
// bake a mesh's node transform into float32 geometry (GLBs are meshopt-quantised: normalised int attributes + node scale)
function bake(mesh) {
  mesh.updateWorldMatrix(true, false);
  const src = mesh.geometry, g = new THREE.BufferGeometry(), n = src.attributes.position.count;
  const take = (name, size) => { const a = src.attributes[name]; if (!a) return null; const out = new Float32Array(n * size); for (let i = 0; i < n; i++) for (let k = 0; k < size; k++) out[i * size + k] = [a.getX, a.getY, a.getZ, a.getW][k].call(a, i); return out; };
  const P = take('position', 3), N = take('normal', 3), U = take('uv', 2);
  const m = mesh.matrixWorld, nm = new THREE.Matrix3().getNormalMatrix(m), v = new THREE.Vector3();
  for (let i = 0; i < n; i++) { v.fromArray(P, i * 3).applyMatrix4(m).toArray(P, i * 3); if (N) v.fromArray(N, i * 3).applyMatrix3(nm).normalize().toArray(N, i * 3); }
  g.setAttribute('position', new THREE.BufferAttribute(P, 3));
  if (N) g.setAttribute('normal', new THREE.BufferAttribute(N, 3));
  if (U) g.setAttribute('uv', new THREE.BufferAttribute(U, 2));
  if (src.index) g.setIndex(new THREE.BufferAttribute(new Uint32Array(src.index.array), 1));
  return g;
}

// ---------------------------------------------------------------- the manager
let MGR = null;
const matCache = new Map();
class Manager {
  constructor(world) {
    this.world = world;
    this.group = new THREE.Group();
    world.scene.add(this.group);
    this.atlasMat = atlasMaterial(world.maxAniso);
    this.assets = new Map(); // variant -> { parts: [{ geo, mat }], lod: [...] }
    this.meshes = new Map(); // "variant#lod#part" -> InstancedMesh
    this.loaded = 0;
    this.dirty = true;
    this.lastCi = null;
    this.ready = false;
    this.layouts = new Map();
    this._load();
  }
  async _load() {
    const res = await Promise.all(FILES.map((f) => loader.loadAsync('/models/buildings/' + f + '.glb').then((g) => [f, g]).catch((e) => { console.warn('[buildings]', f, e.message); return [f, null]; })));
    for (const [file, gltf] of res) {
      if (!gltf) continue;
      const nodes = new Map();
      gltf.scene.traverse((o) => { if (o.isMesh) nodes.set(o.name || o.parent?.name, o); });
      gltf.scene.updateMatrixWorld(true);
      for (const [vk, v] of Object.entries(VARIANTS)) {
        if (v.file !== file) continue;
        const get = (suffix) => v.nodes.map((nm) => nodes.get(nm + suffix)).filter(Boolean).map((o) => ({ geo: bake(o), mat: this._mat(o.material, file) }));
        const parts = get(''), lod = get('@lod');
        if (parts.length) this.assets.set(vk, { parts, lod: lod.length === parts.length ? lod : parts });
      }
    }
    this.ready = this.assets.size > 0;
    this.dirty = true;
  }
  _mat(m, file) {
    let k = matCache.get(m);
    if (k) return k;
    k = m.clone();
    k.map = m.map; k.roughness = 0.95; k.metalness = 0; k.envMapIntensity = 0.6;
    k.side = m.name === 'Base' ? THREE.DoubleSide : THREE.FrontSide;
    k.vertexColors = false;
    bend(k, null, 'bld' + file);
    matCache.set(m, k);
    return k;
  }
  _mesh(key, geo, mat, need) {
    let m = this.meshes.get(key);
    if (!m || m.instanceMatrix.count < need) {
      if (m) { this.group.remove(m); m.dispose(); }
      const cap = Math.max(32, Math.ceil(need * 1.5));
      m = new THREE.InstancedMesh(geo, mat, cap);
      m.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      m.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(cap * 3), 3).setUsage(THREE.DynamicDrawUsage);
      m.frustumCulled = false;
      m.count = 0;
      this.group.add(m);
      this.meshes.set(key, m);
    }
    return m;
  }
  // gather every chunk's instances into the InstancedMeshes (near chunks use the full model, far ones the lod copy)
  rebuild(chunks, ci) {
    const lists = new Map(); // key -> [inst, ...]
    for (const [k, ch] of chunks) {
      if (!ch.bld) continue;
      const far = k - ci > 3 || k - ci < -1;
      for (const o of ch.bld) {
        const a = this.assets.get(o.v);
        if (!a) continue;
        const arr = far ? a.lod : a.parts;
        for (let p = 0; p < arr.length; p++) {
          const key = o.v + (far ? '#l#' : '#h#') + p;
          let l = lists.get(key);
          if (!l) lists.set(key, (l = []));
          l.push(o);
        }
      }
    }
    for (const m of this.meshes.values()) m.count = 0;
    const M = new THREE.Matrix4(), q = new THREE.Quaternion(), pos = new THREE.Vector3(), sc = new THREE.Vector3(), Y = new THREE.Vector3(0, 1, 0);
    for (const [key, list] of lists) {
      const [v, lv, p] = key.split('#'), part = (lv === 'l' ? this.assets.get(v).lod : this.assets.get(v).parts)[+p];
      const mesh = this._mesh(key, part.geo, part.mat, list.length);
      for (let i = 0; i < list.length; i++) {
        const o = list[i];
        q.setFromAxisAngle(Y, o.ry);
        M.compose(pos.set(o.x, o.y, o.z), q, sc.set(o.sx, o.sy, o.sz));
        mesh.setMatrixAt(i, M);
        mesh.setColorAt(i, o.tint);
      }
      mesh.count = list.length;
      mesh.instanceMatrix.needsUpdate = true;
      mesh.instanceColor.needsUpdate = true;
    }
    for (const m of this.meshes.values()) m.visible = m.count > 0;
  }
  update(camZ, chunks) {
    if (!this.ready) return;
    const ci = Math.floor(-camZ / KM);
    if (this.dirty || ci !== this.lastCi) {
      this.lastCi = ci;
      this.dirty = false;
      this.rebuild(chunks, ci);
    }
  }
}

// ---------------------------------------------------------------- hooks used by world.js
export function bldInit(world, clearFn) {
  MGR = new Manager(world);
  MGR.world = world;
  if (typeof window !== 'undefined') window.__bld = MGR; // test hook
  MGR.clearFn = clearFn;
  return MGR;
}
let bridgeIv = null;
function ctxFor(world) {
  const T = world.terrain && world.terrain.loaded ? world.terrain : null;
  if (!bridgeIv && world.road) bridgeIv = world.road.data.bridges.map((b) => [-b.toKm * KM - 26, -b.fromKm * KM + 26]); // canals / nullahs / rail + road crossings: nothing is built on them
  const iv = bridgeIv || [];
  return { terrainOn: !!T, roadOn: !!bridgeIv, lift: T ? (x, z) => T.heightAt(z, x) : () => 0, clear: MGR.clearFn, wet: (z) => { for (const b of iv) if (z >= b[0] && z <= b[1]) return true; return false; } };
}
// the layout of chunk i: { pb, inst, emit, blocks }, cached per terrain state
function layout(world, i) {
  const ctx = ctxFor(world), key = i + (ctx.terrainOn ? 'T' : 'F') + (ctx.roadOn ? 'R' : 'r');
  let L = MGR.layouts.get(key);
  if (!L) {
    L = layoutChunk(i, ctx);
    MGR.layouts.set(key, L);
    if (MGR.layouts.size > 80) MGR.layouts.delete(MGR.layouts.keys().next().value);
  }
  return L;
}
// trees / hedges ask: is (x, z) inside a building footprint of a nearby chunk?
export function bldBlocked(x, z) {
  if (!MGR) return false;
  const world = MGR.world, i = Math.floor(-z / KM);
  for (let k = i - 1; k <= i + 1; k++) for (const b of layout(world, k).blocks) if (Math.abs(x - b.x) < b.rx && Math.abs(z - b.z) < b.rz) return true;
  return false;
}
// called by World._buildChunk (right after roadChunk): adds this chunk's procedural mesh, instances and smoke emitters
export function bldChunk(world, ch, i, addTree) {
  if (!MGR) return;
  const L = layout(world, i);
  ch.bld = L.inst;
  if (addTree) for (const t of L.trees) addTree(t.k, t.x, t.z, t.s);
  for (const e of L.emit) ch.emitters.push({ ...e });
  if (!L.pb.empty) ch.group.add(L.pb.mesh(MGR.atlasMat, ch.geos));
  MGR.dirty = true;
}
// would a canal strip at world z cross a building footprint of this chunk's neighbourhood?
export function bldBandBlocked(z) {
  if (!MGR) return false;
  const i = Math.floor(-z / KM);
  for (let k = i - 1; k <= i + 1; k++) for (const b of layout(MGR.world, k).blocks) if (Math.abs(z - b.z) < b.rz + 11) return true;
  return false;
}
export function bldDisposed() { if (MGR) MGR.dirty = true; }
export function bldUpdate(camZ, chunks) { if (MGR) MGR.update(camZ, chunks); }
