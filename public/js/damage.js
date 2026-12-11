// [damage] Visible car damage: vertex dents with falloff (geometry cloned per vehicle on first hit only), crumpled
// panels, cracked -> shattered glass, scratched/darkened paint, detachable bumper/bonnet/doors (cut out of the joined
// GLB meshes by zone), engine-bay smoke, fire, a HUD indicator and garage repair pricing.
// Everything here is cosmetic / client-local; wreck looks are derived from the shared wreck event (id seeds the dice).
import * as THREE from 'three';
import { clamp } from './config.js';
import { seedRng } from './crashsim.js';

const _v = new THREE.Vector3(), _v2 = new THREE.Vector3(), _m4 = new THREE.Matrix4(), _inv = new THREE.Matrix4(), _n3 = new THREE.Matrix3();
const WHEEL_RE = /tyre|tire|wheel|rim|brake|disc|caliper/i;
const GLASS_RE = /glass|window|windshield|windscreen/i;
const matName = (m) => (Array.isArray(m) ? m[0]?.name : m?.name) || '';

// ------------------------------------------------------------------------------------------ crack textures
let CRACK = null;
function crackTextures() {
  if (CRACK) return CRACK;
  const mk = (level) => {
    const c = document.createElement('canvas');
    c.width = c.height = 256;
    const g = c.getContext('2d');
    const rng = seedRng('crack' + level);
    g.fillStyle = level === 1 ? 'rgba(150,170,182,0.22)' : 'rgba(185,200,210,0.5)';
    g.fillRect(0, 0, 256, 256);
    g.lineCap = 'round';
    const stars = level === 1 ? 5 : 10;
    for (let s = 0; s < stars; s++) {
      const cx = 40 + rng() * 176, cy = 40 + rng() * 176;
      const arms = level === 1 ? 9 : 14;
      for (let a = 0; a < arms; a++) {
        let ang = (a / arms) * Math.PI * 2 + rng() * 0.4, x = cx, y = cy;
        g.beginPath();
        g.moveTo(x, y);
        const len = (level === 1 ? 50 : 70) + rng() * 90;
        for (let d = 0; d < len; d += 9) {
          ang += (rng() - 0.5) * 0.5;
          x += Math.cos(ang) * 9;
          y += Math.sin(ang) * 9;
          g.lineTo(x, y);
        }
        g.strokeStyle = 'rgba(235,245,250,0.95)';
        g.lineWidth = 3;
        g.stroke();
      }
      for (let r = 12; r < (level === 1 ? 34 : 60); r += 11 + rng() * 6) {
        g.beginPath();
        for (let a = 0; a <= 12; a++) {
          const ang = (a / 12) * Math.PI * 2, rr = r * (0.85 + rng() * 0.3);
          a ? g.lineTo(cx + Math.cos(ang) * rr, cy + Math.sin(ang) * rr) : g.moveTo(cx + Math.cos(ang) * rr, cy + Math.sin(ang) * rr);
        }
        g.strokeStyle = 'rgba(225,238,246,0.75)';
        g.lineWidth = 2.2;
        g.stroke();
      }
      if (level === 2) {
        // missing chunks (see-through holes)
        g.globalCompositeOperation = 'destination-out';
        for (let h = 0; h < 5; h++) {
          g.beginPath();
          g.arc(cx + (rng() - 0.5) * 70, cy + (rng() - 0.5) * 70, 4 + rng() * 9, 0, 7);
          g.fill();
        }
        g.globalCompositeOperation = 'source-over';
      }
    }
    const t = new THREE.CanvasTexture(c);
    t.colorSpace = THREE.SRGBColorSpace;
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.anisotropy = 4;
    return t;
  };
  CRACK = [null, mk(1), mk(2)];
  return CRACK;
}

// ------------------------------------------------------------------------------------------ per-vehicle state
const hash2 = (x, y, z) => {
  const s = Math.sin(x * 127.1 + y * 311.7 + z * 74.7) * 43758.5453;
  return s - Math.floor(s);
};

function prep(view) {
  if (view.dmg) return view.dmg;
  view.root.updateMatrixWorld(true);
  _inv.copy(view.model.matrixWorld).invert();
  const parts = [];
  const add = (mesh, kind) => {
    if (!mesh.geometry || !mesh.geometry.attributes.position) return;
    _m4.multiplyMatrices(_inv, mesh.matrixWorld);
    const toModel = _m4.clone();
    const lin = new THREE.Matrix3().setFromMatrix4(toModel).invert();
    mesh.userData.dmgOrig = { geometry: mesh.geometry, material: mesh.material };
    mesh.geometry = mesh.geometry.clone();
    const cl = (m) => {
      const c = m.clone();
      c.onBeforeCompile = m.onBeforeCompile; // clone() drops the curved-world bend shader
      c.customProgramCacheKey = m.customProgramCacheKey;
      return c;
    };
    mesh.material = Array.isArray(mesh.material) ? mesh.material.map(cl) : cl(mesh.material);
    parts.push({ mesh, kind, toModel, lin, scratch: mesh.userData.paint || kind === 'body' });
  };
  if (view.glb) {
    view.glb.obj.traverse((o) => {
      if (!o.isMesh) return;
      const n = matName(o.material) + ' ' + o.name;
      add(o, GLASS_RE.test(n) ? 'glass' : WHEEL_RE.test(n) ? 'wheel' : 'body');
    });
  } else {
    if (view.body) add(view.body, 'body');
    if (view.detail) add(view.detail, 'body');
  }
  const d = (view.dmg = { parts, wear: 0, crack: 0, hits: 0, base: new Map(), gone: new Set(), smokeT: 0, fire: false, uv: false });
  for (const p of parts) {
    const mats = Array.isArray(p.mesh.material) ? p.mesh.material : [p.mesh.material];
    for (const m of mats) if (m.color) d.base.set(m, m.color.clone());
  }
  return d;
}

// Push the vehicle's surface in at model-space point `at` along `dir` (unit, pointing into the car).
export function dent(view, at, dir, mag, seed = 0.5) {
  const d = prep(view);
  d.hits++;
  const R = 0.55 + mag * 0.7, depth = mag * 0.42;
  for (const p of d.parts) {
    if (p.kind === 'wheel') continue;
    const pos = p.mesh.geometry.attributes.position;
    let changed = false;
    for (let i = 0; i < pos.count; i++) {
      _v.fromBufferAttribute(pos, i).applyMatrix4(p.toModel); // (accessors: GLB positions may be normalized ints)
      const dx = _v.x - at.x, dy = (_v.y - at.y) * 1.25, dz = _v.z - at.z;
      const q = (dx * dx + dy * dy + dz * dz) / (R * R);
      if (q > 3.2) continue;
      const w = Math.exp(-q * 1.5);
      const n = 0.78 + 0.22 * Math.sin(_v.x * 5.3 + seed * 9) * Math.cos(_v.z * 4.1 + _v.y * 3.7 + seed * 5);
      const k = depth * w * (n + 0.16 * Math.sin(_v.x * 21 + _v.y * 17 + _v.z * 27 + seed * 11)) * (p.kind === 'glass' ? 0.6 : 1); // + crumple ridges
      // crumple: the surface also scrunches a little across the impact direction
      _v2.set(dir.x * k + Math.sin(_v.z * 6 + seed * 7) * k * 0.25, dir.y * k * 0.6 - w * mag * 0.04, dir.z * k + Math.cos(_v.x * 6 + seed * 3) * k * 0.25);
      _v2.applyMatrix3(p.lin);
      pos.setXYZ(i, pos.getX(i) + _v2.x, pos.getY(i) + _v2.y, pos.getZ(i) + _v2.z);
      changed = true;
    }
    if (changed) {
      pos.needsUpdate = true;
      if (p.mesh.geometry.attributes.normal) p.mesh.geometry.computeVertexNormals();
      p.mesh.geometry.computeBoundingSphere();
      p.mesh.geometry.computeBoundingBox();
    }
  }
  setWear(view, d.wear + mag * 0.35);
}

// scratched / darkened / dusty paint
export function setWear(view, wear) {
  const d = view.dmg || prep(view);
  d.wear = clamp(wear, 0, 1);
  const dark = new THREE.Color(0x2b2724), rust = new THREE.Color(0x4a3426);
  for (const p of d.parts) {
    if (!p.scratch) continue;
    const mats = Array.isArray(p.mesh.material) ? p.mesh.material : [p.mesh.material];
    for (const m of mats) {
      const b = d.base.get(m);
      if (!m.color || !b || m.transparent) continue;
      m.color.copy(b).lerp(dark, d.wear * 0.62).lerp(rust, d.wear * 0.15);
      if ('roughness' in m) m.roughness = Math.min(1, (m.roughness ?? 0.5) + d.wear * 0.02);
    }
  }
}

// glass: 0 intact, 1 cracked, 2 heavily cracked/holed, 3 shattered (hidden)
export function setGlass(view, level, fx) {
  const d = view.dmg || prep(view);
  if (level <= d.crack) return;
  const from = d.crack;
  d.crack = level;
  const tex = crackTextures();
  for (const p of d.parts) {
    if (p.kind !== 'glass') continue;
    if (level >= 3) {
      p.mesh.visible = false;
      continue;
    }
    if (!d.uv) {
      // box-projected UVs for the crack decal (windows are flat panes)
      const g = p.mesh.geometry, pos = g.attributes.position, nor = g.attributes.normal;
      const uv = new Float32Array(pos.count * 2);
      for (let i = 0; i < pos.count; i++) {
        _v.fromBufferAttribute(pos, i).applyMatrix4(p.toModel);
        if (nor) _v2.fromBufferAttribute(nor, i).applyMatrix3(_n3.setFromMatrix4(p.toModel)).normalize();
        else _v2.set(0, 1, 0);
        const ax = Math.abs(_v2.x), az = Math.abs(_v2.z);
        if (ax > az && ax > 0.5) uv.set([_v.z * 0.75, _v.y * 1.3], i * 2);
        else uv.set([_v.x * 0.75, az > 0.5 ? _v.y * 1.3 : _v.z * 0.75], i * 2);
      }
      g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    }
    const mats = Array.isArray(p.mesh.material) ? p.mesh.material : [p.mesh.material];
    for (const m of mats) {
      m.map = tex[level];
      m.color.set(0xffffff);
      m.transparent = true;
      m.opacity = 1;
      m.depthWrite = false;
      m.needsUpdate = true;
    }
  }
  d.uv = true;
  if (fx && level > from) fx(level);
}

export const hasGlass = (view) => !!view.dmg?.parts.some((p) => p.kind === 'glass');

// ------------------------------------------------------------------------------------------ detachable panels
const ZONES = {
  hood: (p, w, l, h) => p.y > 0.3 * h && p.y < 0.66 * h && Math.abs(p.x) < 0.44 * w && p.z < -0.1 * l && p.z > -0.5 * l,
  bumperF: (p, w, l, h) => p.z < -0.42 * l && p.y < 0.34 * h,
  bumperR: (p, w, l, h) => p.z > 0.42 * l && p.y < 0.34 * h,
  doorL: (p, w, l, h) => p.x < -0.4 * w && p.z > -0.14 * l && p.z < 0.2 * l && p.y > 0.2 * h && p.y < 0.62 * h,
  doorR: (p, w, l, h) => p.x > 0.4 * w && p.z > -0.14 * l && p.z < 0.2 * l && p.y > 0.2 * h && p.y < 0.62 * h,
};
export const PART_NAMES = Object.keys(ZONES);

// Cut the triangles of a zone out of the vehicle meshes into a separate mesh. Returns the piece (scene-level) or null.
export function detachPart(view, name, scene) {
  const d = prep(view);
  if (d.gone.has(name)) return null;
  view.root.updateMatrixWorld(true);
  const zone = ZONES[name];
  const { w, l, h } = view;
  const geoms = [];
  for (const p of d.parts) {
    if (p.kind !== 'body') continue;
    const g = p.mesh.geometry;
    const pos = g.attributes.position;
    const idx = g.index ? g.index.array : null;
    const nT = (idx ? idx.length : pos.count) / 3;
    const keep = [], take = [];
    for (let t = 0; t < nT; t++) {
      const i0 = idx ? idx[t * 3] : t * 3, i1 = idx ? idx[t * 3 + 1] : t * 3 + 1, i2 = idx ? idx[t * 3 + 2] : t * 3 + 2;
      _v.set(0, 0, 0);
      for (const i of [i0, i1, i2]) _v.add(_v2.fromBufferAttribute(pos, i));
      _v.multiplyScalar(1 / 3).applyMatrix4(p.toModel);
      (zone(_v, w, l, h) ? take : keep).push(i0, i1, i2);
    }
    if (take.length < 9) continue;
    g.setIndex(keep);
    const pg = new THREE.BufferGeometry();
    for (const k of Object.keys(g.attributes)) pg.setAttribute(k, g.attributes[k]);
    pg.setIndex(take);
    geoms.push({ p, pg });
  }
  if (!geoms.length) return null;
  d.gone.add(name);
  const group = new THREE.Group();
  const c = new THREE.Vector3();
  for (const { p, pg } of geoms) {
    pg.computeBoundingBox();
    pg.boundingBox.getCenter(_v);
    c.add(p.mesh.localToWorld(_v.clone()));
    const m = new THREE.Mesh(pg, p.mesh.material);
    m.matrixAutoUpdate = false;
    m.matrix.copy(p.mesh.matrixWorld);
    m.frustumCulled = false;
    group.add(m);
  }
  c.multiplyScalar(1 / geoms.length);
  // pivot at the centroid: re-parent so rotation happens about it
  const piece = new THREE.Group();
  piece.position.copy(c);
  for (const m of group.children) {
    m.matrix.premultiply(_m4.makeTranslation(-c.x, -c.y, -c.z));
    piece.add(m);
  }
  scene.add(piece);
  piece.userData.size = name.startsWith('door') ? 0.5 : name === 'hood' ? 0.4 : 0.25;
  return piece;
}

// ------------------------------------------------------------------------------------------ reset (pooled views)
export function resetDamage(view) {
  const d = view.dmg;
  if (!d) return;
  for (const p of d.parts) {
    const o = p.mesh.userData.dmgOrig;
    if (!o) continue;
    p.mesh.geometry.dispose();
    const mats = Array.isArray(p.mesh.material) ? p.mesh.material : [p.mesh.material];
    for (const m of mats) m.dispose();
    p.mesh.geometry = o.geometry;
    p.mesh.material = o.material;
    p.mesh.visible = true;
    delete p.mesh.userData.dmgOrig;
  }
  view.dmg = null;
}

// ------------------------------------------------------------------------------------------ wreck look (deterministic)
// A wrecked car: crumpled front + a side, cracked/blown windows, panels hanging off. seed = wreck id.
export function crumpleWreck(view, seedStr, imp, fire) {
  const rng = seedRng('look' + seedStr);
  const mag = clamp(0.55 + imp / 45, 0.6, 1.3);
  const { w, l, h } = view;
  const front = rng() < 0.7;
  const zs = front ? -1 : 1;
  dent(view, new THREE.Vector3((rng() - 0.5) * w * 0.5, h * 0.4, zs * l * 0.5), new THREE.Vector3(0, -0.05, -zs).normalize(), mag, rng());
  const sx = rng() < 0.5 ? -1 : 1;
  dent(view, new THREE.Vector3(sx * w * 0.5, h * 0.45, (rng() - 0.5) * l * 0.5), new THREE.Vector3(-sx, 0, 0), mag * 0.8, rng());
  if (imp > 22) dent(view, new THREE.Vector3(0, h * 0.95, (rng() - 0.5) * l * 0.4), new THREE.Vector3(0, -1, 0), mag * 0.9, rng()); // roof crush
  setWear(view, 0.6 + rng() * 0.3);
  setGlass(view, imp > 20 ? 3 : 2);
  const pieces = [];
  return { pieces };
}

// ------------------------------------------------------------------------------------------ repair pricing / persistence
const REPAIR_BASE = 36000;
export const repairCost = (vk, dmg, priceK = 1) => (dmg < 0.01 ? 0 : Math.max(1000, Math.round((dmg * REPAIR_BASE * priceK) / 500) * 500));
export function loadSavedDamage(profile, vk) {
  const v = profile?.dmg?.[vk];
  return Number.isFinite(v) ? clamp(v, 0, 1) : 0;
}
export function saveDamage(profile, vk, v) {
  if (!profile) return;
  profile.dmg = profile.dmg && typeof profile.dmg === 'object' ? profile.dmg : {};
  profile.dmg[vk] = Math.round(clamp(v, 0, 1) * 1000) / 1000;
}

// Garage: a repair row under the tune list (called by the tune screen's render()).
export function renderRepair(profile, priceK, vk, saveFn, refresh) {
  const foot = document.querySelector('#tune .tune-foot');
  if (!foot) return;
  let row = document.getElementById('tune-repair');
  if (!row) {
    row = document.createElement('div');
    row.id = 'tune-repair';
    foot.parentNode.insertBefore(row, foot);
  }
  const dmg = loadSavedDamage(profile, vk);
  const cost = repairCost(vk, dmg, priceK);
  row.textContent = '';
  row.className = dmg < 0.01 ? 'ok' : '';
  const label = document.createElement('span');
  label.innerHTML = `<small>BODYWORK · <span class="ur">مرمت</span></small><b>${dmg < 0.01 ? 'Mint condition' : `${Math.round(dmg * 100)}% damaged`}</b>`;
  const bar = document.createElement('i');
  bar.className = 'bar';
  bar.innerHTML = `<u style="width:${Math.round(dmg * 100)}%"></u>`;
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.textContent = dmg < 0.01 ? 'No repairs needed' : `Repair · Rs ${cost.toLocaleString('en-US')}`;
  btn.disabled = dmg < 0.01 || profile.money < cost;
  if (dmg >= 0.01 && profile.money < cost) btn.title = 'Not enough rupees';
  btn.onclick = () => {
    if (profile.money < cost) return;
    profile.money -= cost;
    saveDamage(profile, vk, 0);
    saveFn?.(profile);
    refresh?.();
  };
  row.append(label, bar, btn);
}
