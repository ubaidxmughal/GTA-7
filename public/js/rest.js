// [rest] Real service areas: exit lane + slip road, petrol station (canopy, pumps, shop, price totem), food stalls, mosque,
// parking with parked cars, streetlights, people, pump-bay stop -> refuel / chai / workshop UI, tow when the tank is dry,
// and the Faisal Mosque landmark near the Islamabad end. Built from /models/places/*.glb (+ /models/people/*.glb).
// All materials go through bend() (curved world). Client-local and cosmetic: nothing here touches the shared traffic sim.
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import { clone as cloneSkinned } from 'three/addons/utils/SkeletonUtils.js';
import * as CFG from './config.js';
import { bend } from './bend.js';
import { makeVehicle } from './vehicles.js';
import { fmtRs } from './tuning.js';
import { FUEL_GRADES, gradesFor } from './fuel.js';
import { SERVICE_AREAS_LIST, PIECES, X0, U_MIN, U_MAX, paved, areaAt, CANOPY_V, CANOPY_U, BAY_DX, PARK } from './restlayout.js';

const loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder);
const glbCache = new Map();
const EMISSIVE = []; // { m, base } materials that glow at night (canopy tubes, signs)
let NIGHT_K = 0.35; // current emissive factor (setNight)

function prepScene(scene, key) {
  scene.traverse((o) => {
    if (!o.isMesh) return;
    o.frustumCulled = false;
    const mats = Array.isArray(o.material) ? o.material : [o.material];
    for (const m of mats) {
      if (m.userData.restDone) continue;
      m.userData.restDone = true;
      bend(m, null, key);
      if (m.emissive && m.emissiveIntensity > 0 && m.emissive.r + m.emissive.g + m.emissive.b > 0.05) {
        EMISSIVE.push({ m, base: m.emissiveIntensity });
        m.emissiveIntensity *= NIGHT_K;
      }
    }
  });
}
function loadGlb(file, key = 'restglb') {
  let p = glbCache.get(file);
  if (!p) {
    p = loader.loadAsync('/models/' + file).then((g) => {
      prepScene(g.scene, key);
      return g;
    });
    glbCache.set(file, p);
  }
  return p;
}
const place = async (file) => (await loadGlb(file)).scene.clone(true);

// ------------------------------------------------------------------ [rest] local person loader - replace with people.js on merge
const PERSON_FILES = {
  attendant: ['man_sk_maroon', 'man_sk_brown', 'man_sk_beard'],
  vendor: ['man_sk_white'],
  elder: ['old_man_walking'],
  woman: ['woman_hijab', 'woman_office', 'woman_alina'],
  alina: ['woman_alina'],
  man: ['man_sk_beard', 'man_sk_brown'],
  sitter: ['man_sk_sitting', 'man_sk_beard'],
};
async function createPerson({ kind = 'man', clip = 'stand_idle', seed = 0 } = {}) {
  const files = PERSON_FILES[kind] || PERSON_FILES.man;
  const g = await loadGlb('people/' + files[seed % files.length] + '.glb', 'restpeople');
  const root = new THREE.Group();
  const model = cloneSkinned(g.scene);
  root.add(model);
  const mixer = new THREE.AnimationMixer(model);
  const actions = {};
  for (const c of g.animations) actions[c.name] = mixer.clipAction(c);
  let cur = null;
  root.clip = '';
  root.play = (name, fade = 0.25, scale = 1) => {
    const a = actions[name];
    if (!a) return;
    a.timeScale = scale;
    if (cur === a) return;
    a.reset().play();
    if (cur) cur.crossFadeTo(a, fade, false);
    cur = a;
    root.clip = name;
  };
  root.update = (dt) => mixer.update(dt);
  root.play(clip, 0);
  mixer.update(((seed * 0.37) % 1) * 2);
  return root;
}

// [park] cats (Sketchfab CC-BY): the black one sits and licks its paw (its own clip), the calico stands. Normalised at
// load: real height, feet on y = 0, facing -Z like the people.
const CAT_DEFS = { black: { file: 'places/park/cat_black.glb', height: 0.3, yaw: Math.PI / 2 }, calico: { file: 'places/park/cat_calico.glb', height: 0.3, yaw: (5 * Math.PI) / 4 } };
async function createCat(kind = 'black', seed = 0) {
  const d = CAT_DEFS[kind];
  const g = await loadGlb(d.file, 'restcat');
  const model = cloneSkinned(g.scene);
  const inner = new THREE.Group(), root = new THREE.Group();
  inner.add(model);
  root.add(inner);
  model.rotation.y += d.yaw;
  const mixer = g.animations.length ? new THREE.AnimationMixer(model) : null;
  if (mixer) mixer.clipAction(g.animations[0]).play(), mixer.setTime(((seed * 0.61) % 1) * g.animations[0].duration);
  inner.updateMatrixWorld(true);
  const box = new THREE.Box3();
  model.traverse((o) => {
    if (o.isSkinnedMesh) {
      o.computeBoundingBox();
      box.union(o.boundingBox.clone().applyMatrix4(o.matrixWorld));
    } else if (o.isMesh) box.expandByObject(o, true);
    if (o.isMesh) o.frustumCulled = false;
  });
  const k = d.height / Math.max(1e-6, box.max.y - box.min.y);
  inner.scale.setScalar(k);
  const c = box.getCenter(new THREE.Vector3());
  inner.position.set(-c.x * k, -box.min.y * k, -c.z * k);
  root.update = (dt) => mixer?.update(dt * 0.8);
  return root;
}

// ------------------------------------------------------------------ small helpers
const sm = (t) => ((t = Math.max(0, Math.min(1, t))), t * t * (3 - 2 * t));
function rng(seed) {
  let s = seed >>> 0;
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296);
}
function canvasTex(w, h, draw, repeat) {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  draw(c.getContext('2d'), w, h);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 8;
  if (repeat) t.wrapS = t.wrapT = THREE.RepeatWrapping;
  return t;
}
let asphaltMat = null;
function getAsphalt() {
  if (asphaltMat) return asphaltMat;
  const tex = canvasTex(256, 256, (g, W, H) => {
    g.fillStyle = '#58585b';
    g.fillRect(0, 0, W, H);
    const r = rng(11);
    for (let i = 0; i < 5000; i++) {
      const v = 70 + ((r() * 40) | 0);
      g.fillStyle = `rgba(${v},${v},${v + 2},${0.25 + r() * 0.4})`;
      g.fillRect(r() * W, r() * H, 1 + r() * 2, 1 + r() * 2);
    }
  }, true);
  asphaltMat = bend(new THREE.MeshLambertMaterial({ map: tex, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 }), null, 'restroad');
  return asphaltMat;
}
let lineMat = null;
const getLine = () => (lineMat ||= bend(new THREE.MeshLambertMaterial({ color: 0xd8d8d0, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4 }), null, 'restline'));
let kerbMat = null;
const getKerb = () => (kerbMat ||= bend(new THREE.MeshLambertMaterial({ color: 0x8c8a84, side: THREE.DoubleSide }), null, 'restkerb'));
// [shops] food-court materials (shared); glass and fascias glow at night through EMISSIVE
const courtMats = {};
function getCourtMat(k) {
  if (courtMats[k]) return courtMats[k];
  const spec = {
    wall: { color: 0xe8e0d0, roughness: 0.9 },
    trim: { color: 0x8c8f94, roughness: 0.5, metalness: 0.4 },
    roof: { color: 0xd9d4c8, roughness: 0.85 },
    paving: { color: 0xb8b0a2, roughness: 0.95 },
    glass: { color: 0x1d2a36, roughness: 0.08, metalness: 0.6, emissive: 0xffd9a0, emissiveIntensity: 0.6 },
    door: { color: 0x3a3f45, roughness: 0.4, metalness: 0.5 },
    chair: { color: 0x9a3b1f, roughness: 0.7 },
  }[k];
  const m = bend(new THREE.MeshStandardMaterial({ ...spec, side: k === 'glass' ? THREE.DoubleSide : THREE.FrontSide }), null, 'court_' + k);
  if (spec.emissive) {
    EMISSIVE.push({ m, base: m.emissiveIntensity });
    m.emissiveIntensity *= NIGHT_K;
  }
  return (courtMats[k] = m);
}
const umbMats = {};
const getUmbrellaMat = (col) => (umbMats[col] ||= bend(new THREE.MeshLambertMaterial({ color: col === '#ffffff' ? 0xd4202c : col, side: THREE.DoubleSide }), null, 'court_umb'));
const fasciaMats = {};
function getFasciaMat(key, st) {
  if (fasciaMats[key]) return fasciaMats[key];
  const tex = canvasTex(1024, 140, (g, W, H) => {
    g.fillStyle = st.bg;
    g.fillRect(0, 0, W, H);
    g.fillStyle = st.fg;
    g.textBaseline = 'middle';
    g.textAlign = 'left';
    g.font = `bold 84px ${SIGN_FONT}`;
    g.fillText(st.name, 40, H / 2 + 4);
    g.textAlign = 'right';
    g.font = `normal 54px ${URDU_FONT}`;
    g.fillText(st.ur || '', W - 40, H / 2);
  });
  const m = bend(new THREE.MeshStandardMaterial({ map: tex, emissiveMap: tex, emissive: 0xffffff, emissiveIntensity: 0.9, roughness: 0.6 }), null, 'court_fascia');
  EMISSIVE.push({ m, base: m.emissiveIntensity });
  m.emissiveIntensity *= NIGHT_K;
  return (fasciaMats[key] = m);
}
let metalMat = null;
const getMetal = () => (metalMat ||= bend(new THREE.MeshLambertMaterial({ color: 0x9aa0a4 }), null, 'restmetal'));
let woodMat = null;
const getWood = () => (woodMat ||= bend(new THREE.MeshLambertMaterial({ color: 0x7a5a3a }), null, 'restwood'));

// [park] lawn and paver materials (canvas textures: mown grass with darker patches; grey-buff interlocking pavers)
let lawnMat = null, paverMat = null, hedgeMat = null;
function getLawn() {
  if (lawnMat) return lawnMat;
  const t = canvasTex(512, 512, (g, W, H) => {
    g.fillStyle = '#4f7a2c';
    g.fillRect(0, 0, W, H);
    const r = rng(11);
    for (let i = 0; i < 260; i++) {
      const x = r() * W, y = r() * H, R = 10 + r() * 40;
      const gr = g.createRadialGradient(x, y, 0, x, y, R);
      const c = r() < 0.5 ? '63,99,35' : r() < 0.7 ? '96,128,52' : '120,124,60';
      gr.addColorStop(0, `rgba(${c},0.45)`);
      gr.addColorStop(1, `rgba(${c},0)`);
      g.fillStyle = gr;
      g.fillRect(x - R, y - R, R * 2, R * 2);
    }
    for (let i = 0; i < 26000; i++) {
      const x = r() * W, y = r() * H, l = 2 + r() * 4;
      g.strokeStyle = `rgba(${(40 + r() * 70) | 0},${(80 + r() * 80) | 0},${(20 + r() * 40) | 0},0.55)`;
      g.beginPath();
      g.moveTo(x, y);
      g.lineTo(x + (r() - 0.5) * 2, y - l);
      g.stroke();
    }
  }, true);
  t.repeat.set(1, 1);
  return (lawnMat = bend(new THREE.MeshStandardMaterial({ map: t, roughness: 1 }), null, 'park_lawn'));
}
function getPaver() {
  if (paverMat) return paverMat;
  const t = canvasTex(256, 256, (g, W, H) => {
    g.fillStyle = '#8f8a80';
    g.fillRect(0, 0, W, H);
    const r = rng(5), n = 8, w = W / n;
    for (let j = 0; j < n * 2; j++)
      for (let i = 0; i < n; i++) {
        const x = i * w + (j % 2 ? w / 2 : 0), y = (j * w) / 2;
        const k = 150 + r() * 50;
        g.fillStyle = `rgb(${k | 0},${(k * 0.95) | 0},${(k * 0.86) | 0})`;
        g.fillRect(x + 1, y + 1, w - 2, w / 2 - 2);
        if (x + w > W) g.fillRect(x - W + 1, y + 1, w - 2, w / 2 - 2);
      }
  }, true);
  return (paverMat = bend(new THREE.MeshStandardMaterial({ map: t, roughness: 0.95 }), null, 'park_paver'));
}
const getHedge = () => (hedgeMat ||= bend(new THREE.MeshStandardMaterial({ color: 0x2f5a22, roughness: 1 }), null, 'park_hedge'));

// strip geometry of one paved piece (local to the area group: x = X0 - v, z = -u)
function ribbon(piece, step = 4) {
  const n = Math.max(1, Math.ceil((piece.u1 - piece.u0) / step));
  const pos = [], uv = [], idx = [];
  for (let i = 0; i <= n; i++) {
    const u = piece.u0 + ((piece.u1 - piece.u0) * i) / n;
    const [a, b] = piece.f(u);
    const xl = X0 - b, xr = X0 - a;
    pos.push(xl, 0.02, -u, xr, 0.02, -u);
    uv.push(xl / 8, -u / 8, xr / 8, -u / 8);
    if (i) {
      const k = (i - 1) * 2;
      idx.push(k, k + 2, k + 1, k + 1, k + 2, k + 3);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}
// a vertical skirt + thin white line along one edge (side: 'hi' = outer edge v-high, 'lo')
function edge(piece, side, step = 4, line = true) {
  const n = Math.max(1, Math.ceil((piece.u1 - piece.u0) / step));
  const sp = [], si = [], lp = [], li = [];
  for (let i = 0; i <= n; i++) {
    const u = piece.u0 + ((piece.u1 - piece.u0) * i) / n;
    const [a, b] = piece.f(u);
    if (b - a < 0.3) continue;
    const x = X0 - (side === 'hi' ? b : a);
    sp.push(x, 0.02, -u, x, -0.36, -u);
    const dx = side === 'hi' ? 0.45 : -0.45;
    lp.push(x + dx, 0.035, -u, x + dx + 0.16, 0.035, -u);
    if (i) {
      const k = sp.length / 3 - 4;
      if (k >= 0) {
        si.push(k, k + 1, k + 2, k + 1, k + 3, k + 2);
        const j = lp.length / 3 - 4;
        li.push(j, j + 1, j + 2, j + 1, j + 3, j + 2);
      }
    }
  }
  const mk = (p, ix) => {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(p, 3));
    g.setIndex(ix);
    g.computeVertexNormals();
    return g;
  };
  return { skirt: mk(sp, si), line: line ? mk(lp, li) : null };
}

function boardTex(lines, bg = '#0b5fa5', w = 1024, h = 320) {
  return canvasTex(w, h, (g, W, H) => {
    g.fillStyle = bg;
    g.fillRect(0, 0, W, H);
    g.strokeStyle = '#fff';
    g.lineWidth = 10;
    g.strokeRect(14, 14, W - 28, H - 28);
    g.fillStyle = '#fff';
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    lines.forEach((l, i) => {
      const y = H * ((i + 1) / (lines.length + 1));
      g.font = `${l.urdu ? 'normal' : 'bold'} ${l.size || 64}px ${l.urdu ? "'Noto Nastaliq Urdu','Geeza Pro',serif" : 'system-ui,Arial,sans-serif'}`;
      g.fillText(l.t, W / 2, y);
    });
  });
}
function signMesh(group, tex, x, y, z, w, h, ry = 0) {
  const m = new THREE.Mesh(new THREE.PlaneGeometry(w, h), bend(new THREE.MeshBasicMaterial({ map: tex, side: THREE.DoubleSide }), null, 'restsign'));
  m.position.set(x, y, z);
  m.rotation.y = ry;
  m.frustumCulled = false;
  group.add(m);
  return m;
}
function postSign(group, tex, x, z, w, h, ry = 0) {
  const bottom = 2.2;
  for (const dx of [-w * 0.35, w * 0.35]) {
    const p = new THREE.Mesh(new THREE.BoxGeometry(0.14, bottom + h * 0.9, 0.14), getMetal());
    p.position.set(x + dx * Math.cos(ry), (bottom + h * 0.9) / 2, z - dx * Math.sin(ry));
    p.frustumCulled = false;
    group.add(p);
  }
  return signMesh(group, tex, x, bottom + h / 2, z, w, h, ry);
}

// [signs] blue motorway service board: pictograms + name + distance (English and Urdu)
function drawIcon(g, kind, x, y, r) {
  g.save();
  g.translate(x, y);
  g.fillStyle = '#fff';
  g.fillRect(-r, -r, 2 * r, 2 * r);
  g.fillStyle = '#0b4f96';
  g.strokeStyle = '#0b4f96';
  g.lineWidth = r * 0.12;
  const k = r / 50;
  if (kind === 'fuel') { // pump body, window, hose and nozzle
    g.fillRect(-30 * k, -32 * k, 34 * k, 66 * k);
    g.fillStyle = '#fff';
    g.fillRect(-24 * k, -26 * k, 22 * k, 16 * k);
    g.beginPath(); g.moveTo(4 * k, -14 * k); g.lineTo(22 * k, -8 * k); g.lineTo(22 * k, 22 * k); g.lineTo(14 * k, 26 * k); g.stroke();
  } else if (kind === 'food') { // fork and knife
    g.fillRect(-20 * k, -34 * k, 6 * k, 68 * k);
    for (const dx of [-30, -22, -14, -6]) g.fillRect((dx + 2) * k, -34 * k, 3 * k, 20 * k);
    g.fillRect(-30 * k, -16 * k, 27 * k, 6 * k);
    g.beginPath(); g.moveTo(12 * k, 34 * k); g.lineTo(12 * k, -34 * k); g.quadraticCurveTo(30 * k, -20 * k, 24 * k, 4 * k); g.lineTo(18 * k, 4 * k); g.lineTo(18 * k, 34 * k); g.fill();
  } else if (kind === 'mosque') { // dome, crescent finial, two minarets
    g.beginPath(); g.arc(0, 4 * k, 20 * k, Math.PI, 0); g.fill();
    g.fillRect(-24 * k, 4 * k, 48 * k, 28 * k);
    g.fillRect(-36 * k, -26 * k, 7 * k, 58 * k);
    g.fillRect(29 * k, -26 * k, 7 * k, 58 * k);
    g.fillRect(-1.5 * k, -26 * k, 3 * k, 12 * k);
    g.beginPath(); g.arc(0, -30 * k, 5 * k, 0, Math.PI * 2); g.fill();
  } else if (kind === 'wc') { // man and woman
    for (const [dx, dress] of [[-16, false], [16, true]]) {
      g.beginPath(); g.arc(dx * k, -24 * k, 7 * k, 0, Math.PI * 2); g.fill();
      if (dress) { g.beginPath(); g.moveTo(dx * k, -14 * k); g.lineTo((dx + 13) * k, 14 * k); g.lineTo((dx - 13) * k, 14 * k); g.fill(); }
      else g.fillRect((dx - 8) * k, -14 * k, 16 * k, 28 * k);
      g.fillRect((dx - 6) * k, 14 * k, 5 * k, 20 * k);
      g.fillRect((dx + 1) * k, 14 * k, 5 * k, 20 * k);
    }
  }
  g.restore();
}
const SIGN_FONT = 'system-ui,"Segoe UI",Arial,sans-serif', URDU_FONT = "'Noto Nastaliq Urdu','Geeza Pro',serif";
function signFrame(g, W, H, bg = '#0b4f96') {
  g.fillStyle = bg;
  g.fillRect(0, 0, W, H);
  g.strokeStyle = '#fff';
  g.lineWidth = 12;
  g.strokeRect(16, 16, W - 32, H - 32);
}
function serviceBoardTex(name, ur, dist) {
  return canvasTex(1024, 566, (g, W, H) => {
    signFrame(g, W, H);
    const icons = ['fuel', 'food', 'mosque', 'wc'];
    icons.forEach((k, i) => drawIcon(g, k, W / 2 + (i - 1.5) * 150, 112, 58));
    g.fillStyle = '#fff';
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.font = `bold 64px ${SIGN_FONT}`;
    g.fillText('SERVICE AREA', W / 2, 232);
    g.font = `bold 52px ${SIGN_FONT}`;
    g.fillText(name.toUpperCase(), W / 2, 302);
    g.font = `normal 50px ${URDU_FONT}`;
    g.fillText(ur || 'سروس ایریا', W / 2, 382);
    g.font = `bold 92px ${SIGN_FONT}`;
    g.fillText(dist, W / 2, 482);
  });
}
function exitArrowTex() {
  return canvasTex(512, 380, (g, W, H) => {
    signFrame(g, W, H);
    g.save();
    g.translate(W / 2, 150);
    g.rotate(-Math.PI / 4); // up-left: the slip road leaves to the left
    g.fillStyle = '#fff';
    g.fillRect(-14, -10, 28, 110);
    g.beginPath(); g.moveTo(-50, -10); g.lineTo(50, -10); g.lineTo(0, -80); g.fill();
    g.restore();
    g.fillStyle = '#fff';
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.font = `bold 56px ${SIGN_FONT}`;
    g.fillText('SERVICE AREA', W / 2, 300);
  });
}
function nextAreaTex(nx, km) {
  return canvasTex(1024, 484, (g, W, H) => {
    signFrame(g, W, H);
    ['fuel', 'food', 'mosque', 'wc'].forEach((k, i) => drawIcon(g, k, 120 + i * 112, 110, 42));
    g.fillStyle = '#fff';
    g.textBaseline = 'middle';
    g.textAlign = 'left';
    g.font = `bold 50px ${SIGN_FONT}`;
    g.fillText('NEXT SERVICE AREA', 70, 230);
    g.font = `bold 58px ${SIGN_FONT}`;
    g.fillText(nx.name.replace(' Service Area', '').toUpperCase(), 70, 320);
    g.textAlign = 'right';
    g.font = `bold 84px ${SIGN_FONT}`;
    g.fillText(Math.round(km) + ' km', W - 70, 320);
    g.font = `normal 44px ${URDU_FONT}`;
    g.fillText(nx.ur || '', W - 70, 410);
  });
}

// radial light pool (additive) for night
let poolMat = null;
function getPool() {
  if (poolMat) return poolMat;
  const t = canvasTex(128, 128, (g, W) => {
    const gr = g.createRadialGradient(W / 2, W / 2, 0, W / 2, W / 2, W / 2);
    gr.addColorStop(0, 'rgba(255,200,120,1)');
    gr.addColorStop(0.5, 'rgba(255,170,80,0.35)');
    gr.addColorStop(1, 'rgba(255,150,60,0)');
    g.fillStyle = gr;
    g.fillRect(0, 0, W, W);
  });
  poolMat = bend(new THREE.MeshBasicMaterial({ map: t, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, opacity: 0 }), null, 'restpool');
  return poolMat;
}
// bay highlight (pulsing green pad + light beam)
let padMat = null, beamMat = null;
function bayMarker(group, x, z) {
  if (!padMat) {
    padMat = bend(new THREE.MeshBasicMaterial({ color: 0x20ff80, transparent: true, opacity: 0.35, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -6, polygonOffsetUnits: -6 }), null, 'restpad');
    const t = canvasTex(32, 128, (g, W, H) => {
      const gr = g.createLinearGradient(0, H, 0, 0);
      gr.addColorStop(0, 'rgba(255,255,255,0.9)');
      gr.addColorStop(1, 'rgba(255,255,255,0)');
      g.fillStyle = gr;
      g.fillRect(0, 0, W, H);
    });
    beamMat = bend(new THREE.MeshBasicMaterial({ map: t, color: 0x30ff90, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide, opacity: 0.5 }), null, 'restbeam');
  }
  const m = new THREE.Group();
  const pad = new THREE.Mesh(new THREE.PlaneGeometry(2.7, 5.4).rotateX(-Math.PI / 2), padMat);
  pad.position.y = 0.05;
  m.add(pad);
  for (const sx of [-1.35, 1.35]) {
    const e = new THREE.Mesh(new THREE.PlaneGeometry(0.12, 5.4).rotateX(-Math.PI / 2), padMat);
    e.position.set(sx, 0.06, 0);
    m.add(e);
  }
  for (const r of [0, Math.PI / 2]) {
    const b = new THREE.Mesh(new THREE.PlaneGeometry(2.2, 5.5), beamMat);
    b.position.y = 2.75;
    b.rotation.y = r;
    m.add(b);
  }
  m.position.set(x, 0, z);
  m.traverse((o) => (o.frustumCulled = false));
  group.add(m);
  return m;
}

// ------------------------------------------------------------------ the service area
const PARKED = ['corolla', 'mehran', 'civic', 'city', 'alto', 'cultus', 'fortuner', 'landcruiser', 'hilux', 'corolla', 'mehran', 'civic', 'bolan', 'cultus'];
const FAISAL_X = 190; // north-east of the Islamabad end: to the right of the northbound carriageway
const COLORS = [0xf2f2f2, 0xc0c4c8, 0x141414, 0xa31f2a, 0x2a4f8f, 0x6b6b6b, 0xe9e2cf, 0x1e5a3a, 0x7a2c2c];

class Area {
  constructor(rest, a, i) {
    this.rest = rest;
    this.a = a;
    this.i = i;
    this.z0 = CFG.kmToZ(a.km);
    this.group = new THREE.Group();
    this.group.position.set(0, 0, this.z0);
    this.group.visible = false;
    rest.scene.add(this.group);
    this.built = false;
    this.people = []; // { p: Person, ... }
    this.solids = []; // world-space rects {x0,x1,z0,z1}
    this.lamps = []; // glow points [x,y,z,size,r,g,b]
    this.pools = [];
    this.markers = [];
    this.actors = [];
    this.bays = [];
    this.peopleLoaded = false;
  }
  // local (u, v) -> world x / z
  X(v) { return X0 - v; }
  Z(u) { return this.z0 - u; }

  build() {
    this.built = true;
    const g = this.group;
    const r = rng(this.i * 7919 + 3);
    const asphalt = getAsphalt();
    // pavement pieces
    for (const p of PIECES) {
      if (p.hidden) continue;
      if (p.name === 'forecourt') {
        const [a, b] = p.f(0);
        const box = new THREE.Mesh(new THREE.BoxGeometry(b - a, 0.4, p.u1 - p.u0), asphalt);
        const uvs = box.geometry.attributes.uv;
        for (let k = 0; k < uvs.count; k++) uvs.setXY(k, uvs.getX(k) * (b - a) / 8, uvs.getY(k) * (p.u1 - p.u0) / 8);
        box.position.set(X0 - (a + b) / 2, -0.18, -(p.u0 + p.u1) / 2);
        box.frustumCulled = false;
        g.add(box);
        continue;
      }
      const m = new THREE.Mesh(ribbon(p), asphalt);
      m.frustumCulled = false;
      g.add(m);
      for (const side of ['hi', 'lo']) {
        if (side === 'lo' && !p.name.endsWith('slip')) continue;
        const e = edge(p, side, 4, side === 'hi' || p.name === 'entry-slip');
        const sk = new THREE.Mesh(e.skirt, getKerb());
        sk.frustumCulled = false;
        g.add(sk);
        if (e.line) {
          const ln = new THREE.Mesh(e.line, getLine());
          ln.frustumCulled = false;
          g.add(ln);
        }
      }
    }
    // signs
    this._signs();
    // free pump bays are highlighted; canopy B is occupied by parked cars
    const cx = this.X(CANOPY_V);
    const bayDefs = [
      { x: cx + BAY_DX, u: CANOPY_U[0], island: cx + 5.5, free: true, name: 'A1' },
      { x: cx - BAY_DX, u: CANOPY_U[0], island: cx - 5.5, free: true, name: 'A2' },
      { x: cx + BAY_DX, u: CANOPY_U[1], island: cx + 5.5, free: true, name: 'B1' }, // [rest] merge: kept free so a car at A1 can drive straight out
      { x: cx - BAY_DX, u: CANOPY_U[1], island: cx - 5.5, free: false, name: 'B2' },
    ];
    for (const b of bayDefs) {
      b.z = this.Z(b.u);
      this.bays.push(b);
      if (b.free) this.markers.push(bayMarker(g, b.x, -b.u));
      else {
        // an occupied bay: a parked car being filled
        const v = makeVehicle(PARKED[(this.i * 3 + this.bays.length) % PARKED.length], COLORS[(this.i * 2 + this.bays.length * 3) % COLORS.length]);
        v.root.position.set(b.x, 0, -b.u);
        g.add(v.root);
        this.solids.push({ x0: b.x - v.w / 2 - 0.15, x1: b.x + v.w / 2 + 0.15, z0: this.z0 - b.u - v.l / 2 - 0.2, z1: this.z0 - b.u + v.l / 2 + 0.2 });
      }
      // island kerb solid (cars cannot drive over the pump island)
      this.solids.push({ x0: b.island - 0.95, x1: b.island + 0.95, z0: this.z0 - b.u - 6.4, z1: this.z0 - b.u + 6.4, island: true });
    }
    // streetlights' glow points along the highway side of the forecourt and the parking
    for (let u = -36; u <= 116; u += 30) this.lamps.push([this.X(13.2) - 2.6, 10.1, -u + this.z0, 3.4, 1, 0.74, 0.4]);
    for (let u = 36; u <= 100; u += 32) this.lamps.push([this.X(56), 8.5, -u + this.z0, 3, 1, 0.74, 0.4]);
    for (const uu of CANOPY_U) for (const dx of [-4.5, 0, 4.5]) this.lamps.push([cx + dx, 5.2, this.z0 - uu, 3.6, 1, 0.9, 0.7]);
    // light pools
    const pm = getPool();
    const pool = (x, z, s) => {
      const m = new THREE.Mesh(new THREE.PlaneGeometry(s, s).rotateX(-Math.PI / 2), pm);
      m.position.set(x, 0.07, z - this.z0);
      m.frustumCulled = false;
      g.add(m);
    };
    for (const uu of CANOPY_U) pool(cx, this.z0 - uu, 26);
    for (let u = -36; u <= 116; u += 30) pool(this.X(13.2) - 3, this.z0 - u, 16);
    for (let u = 36; u <= 100; u += 32) pool(this.X(56), this.z0 - u, 15);
    this._models();
  }

  // [signs] real motorway sequence before every service area (distances in real km: 1 real km = 100 game m):
  // 2 km / 1 km / 500 m blue service boards with pictograms, an exit arrow at the slip road, and after the area a
  // "next service area" board. The exit lane opens at u = -300.
  _signs() {
    const g = this.group;
    const name = this.a.name.replace(' Service Area', '');
    const EXIT_U = -300;
    const board = (dist) => serviceBoardTex(name, this.a.ur || '', dist);
    postSign(g, board('2 km'), -22.5, -(EXIT_U - 200), 7.6, 4.2); // u = -500
    postSign(g, board('1 km'), -22.5, -(EXIT_U - 100), 7.6, 4.2); // u = -400
    postSign(g, board('500 m'), -22.5, -(EXIT_U - 50), 7.6, 4.2); // u = -350
    // exit gore: arrow up-left over the slip road
    postSign(g, exitArrowTex(), this.X(4.5), 90, 4.6, 3.4); // u = -90, in the grass gore between the carriageway and the slip road
    // after the area: distance to the next one (real km along the route)
    const i = SERVICE_AREAS_LIST.indexOf(this.a), nx = SERVICE_AREAS_LIST[i + 1];
    if (nx) postSign(g, nextAreaTex(nx, nx.km - this.a.km), -22.5, -420, 7.6, 3.6); // u = +420, after rejoining
  }

  async _models() {
    const g = this.group;
    const cx = this.X(CANOPY_V);
    const put = (obj, u, v, rotY = 0, scale = 1, solid = 0.4) => {
      obj.position.set(this.X(v), 0, -u);
      obj.rotation.y = rotY;
      obj.scale.setScalar(scale);
      g.add(obj);
      if (solid) {
        g.updateMatrixWorld(true);
        const b = new THREE.Box3().setFromObject(obj);
        this.solids.push({ x0: b.min.x - solid, x1: b.max.x + solid, z0: b.min.z - solid, z1: b.max.z + solid });
      }
      return obj;
    };
    const FACE_ROAD = -Math.PI / 2;
    try {
      const [canopy, shop, toilets, totem, mosque, stall, cart] = await Promise.all([
        place('places/petrol_canopy.glb'), place('places/petrol_shop.glb'), place('places/petrol_toilets.glb'), place('places/price_totem.glb'),
        place('places/mosque_village.glb'), place('places/food_stall.glb'), place('places/food_cart.glb'),
      ]);
      for (const uu of CANOPY_U) {
        const c = uu === CANOPY_U[0] ? canopy : canopy.clone(true);
        put(c, uu, CANOPY_V, 0, 1, 0);
        // pillars as solids (the islands are handled per bay)
      }
      put(shop, -4, 50, FACE_ROAD, 1.15);
      put(toilets, -30, 53, FACE_ROAD, 1, 0.3);
      put(totem, -58, 9.5, 0, 1.0, 0);
      put(mosque, 75, 76, FACE_ROAD, 1.1);
      const stallA = put(stall, 14, 41, FACE_ROAD, 1, 0.3);
      put(stall.clone(true), 22.5, 41, FACE_ROAD, 1, 0.3);
      put(cart, 6, 40, FACE_ROAD, 1, 0.3);
      void stallA;
      // streetlights
      const sl = await place('places/streetlight_motorway.glb');
      for (let u = -36; u <= 116; u += 30) put(u === -36 ? sl : sl.clone(true), u, 13.2, Math.PI / 2, 1, 0);
      const sl2 = await place('places/streetlight_motorway_double.glb');
      for (let u = 36; u <= 100; u += 32) put(sl2.clone(true), u, 56, 0, 1, 0);
      // charpai (rope bed) where the men sit
      for (const [u, v] of [[-18, 36], [-26, 36]]) {
        const bed = new THREE.Group();
        const top = new THREE.Mesh(new THREE.BoxGeometry(1.0, 0.06, 1.9), getWood());
        top.position.y = 0.36;
        bed.add(top);
        for (const [dx, dz] of [[-0.45, -0.85], [0.45, -0.85], [-0.45, 0.85], [0.45, 0.85]]) {
          const l = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.36, 0.08), getWood());
          l.position.set(dx, 0.18, dz);
          bed.add(l);
        }
        bed.position.set(this.X(v), 0, -u);
        bed.rotation.y = Math.PI / 2;
        bed.traverse((o) => (o.frustumCulled = false));
        g.add(bed);
      }
      this._foodCourt(); // [shops] real tenants
      await this._park(put); // [park] sitting park with benches, gazebo, picnic tables
      await this._parking(put);
    } catch (e) {
      console.warn('[rest] model load failed', e);
    }
  }

  // [shops] food court behind the forecourt: one long single-storey block, a shopfront per real tenant (config SHOPS),
  // a covered walkway with pillars, glass fronts lit at night, and tables with umbrellas on the plaza.
  _foodCourt() {
    const g = this.group;
    const list = CFG.SHOPS?.[this.a.name] || ['bakebite', 'tuck', 'chai'];
    const BAY = 13, V0 = 68, DEPTH = 12, H = 5.2;
    const len = list.length * BAY, u0 = -44, u1 = u0 + len;
    const add = (geo, mat, x, y, z, ry = 0) => {
      const m = new THREE.Mesh(geo, mat);
      m.position.set(x, y, z);
      m.rotation.y = ry;
      m.frustumCulled = false;
      g.add(m);
      return m;
    };
    const wall = getCourtMat('wall'), trim = getCourtMat('trim'), roofM = getCourtMat('roof');
    const uc = (u0 + u1) / 2, xBack = this.X(V0 + DEPTH / 2);
    // block: back + roof + side walls; the front is glass bays
    add(new THREE.BoxGeometry(DEPTH, H, len), wall, xBack, H / 2, -uc);
    add(new THREE.BoxGeometry(DEPTH + 4.2, 0.35, len + 1.2), roofM, this.X(V0 + DEPTH / 2 - 2.1), H + 0.15, -uc); // roof slab over the walkway
    add(new THREE.BoxGeometry(DEPTH + 4.2, 0.9, 0.3), trim, this.X(V0 + DEPTH / 2 - 2.1), H + 0.6, -u0 + 0.6); // parapet ends
    add(new THREE.BoxGeometry(DEPTH + 4.2, 0.9, 0.3), trim, this.X(V0 + DEPTH / 2 - 2.1), H + 0.6, -u1 - 0.6);
    add(new THREE.BoxGeometry(0.3, 0.9, len + 1.2), trim, this.X(V0 - 4.2), H + 0.6, -uc); // front parapet
    // walkway pillars + kerb
    for (let u = u0; u <= u1 + 0.01; u += BAY / 2) add(new THREE.BoxGeometry(0.35, H, 0.35), trim, this.X(V0 - 3.9), H / 2, -u);
    add(new THREE.BoxGeometry(4.2, 0.15, len + 1.2), getCourtMat('paving'), this.X(V0 - 2.1), 0.075, -uc);
    this.solids.push({ x0: this.X(V0 + DEPTH) - 0.3, x1: this.X(V0 - 4.2) + 0.3, z0: -u1 - 0.8, z1: -u0 + 0.8 }); // building + walkway
    const glass = getCourtMat('glass');
    list.forEach((key, k) => {
      const st = CFG.SHOP_STYLES[key];
      if (!st) return;
      const ub = u0 + k * BAY + BAY / 2, x = this.X(V0) + 0.08; // in front of the wall face (X(V0)): no z-fighting
      // fascia board facing the forecourt (+x)
      add(new THREE.PlaneGeometry(BAY - 1.4, 1.5), getFasciaMat(key, st), x + 0.04, H - 1.15, -ub, Math.PI / 2);
      // glass shopfront + door frame
      add(new THREE.PlaneGeometry(BAY - 1.6, 3.1), glass, x, 1.75, -ub, Math.PI / 2);
      add(new THREE.BoxGeometry(0.12, 3.2, 0.12), trim, x + 0.05, 1.6, -(ub - BAY / 2 + 0.7));
      add(new THREE.BoxGeometry(0.12, 2.4, 1.8), getCourtMat('door'), x + 0.04, 1.2, -ub, 0);
      // a few tables with umbrellas on the plaza in front
      for (const du of [-3.2, 3.2]) {
        const tx = this.X(V0 - 7.5), tz = -(ub + du);
        add(new THREE.CylinderGeometry(0.45, 0.45, 0.05, 12), trim, tx, 0.76, tz);
        add(new THREE.CylinderGeometry(0.04, 0.04, 2.3, 6), trim, tx, 1.15, tz);
        add(new THREE.ConeGeometry(1.5, 0.55, 8), getUmbrellaMat(st.bg), tx, 2.35, tz);
        for (const [cx, cz] of [[0.85, 0], [-0.85, 0], [0, 0.85], [0, -0.85]]) add(new THREE.BoxGeometry(0.42, 0.45, 0.42), getCourtMat('chair'), tx + cx, 0.23, tz + cz);
      }
    });
    // big roof sign
    add(new THREE.PlaneGeometry(14, 2.2), getFasciaMat('court', { name: 'FOOD COURT', ur: 'فوڈ کورٹ', bg: '#0b4f96', fg: '#ffffff' }), this.X(V0 - 4.2) + 0.2, H + 2.2, -uc, Math.PI / 2);
    add(new THREE.BoxGeometry(0.2, 1.4, 0.2), trim, this.X(V0 - 4.1), H + 0.9, -uc + 5);
    add(new THREE.BoxGeometry(0.2, 1.4, 0.2), trim, this.X(V0 - 4.1), H + 0.9, -uc - 5);
  }

  // [park] a sitting park between the entry slip road and the forecourt: mown lawn ringed by a low hedge, paver paths
  // (a spine from the forecourt plus a cross path) meeting at a round plaza with a wooden gazebo, park benches facing
  // the paths, picnic tables and shaded table-shelters on the lawn, globe lamps, bins and concrete planters.
  // Models: /models/places/park/*.glb (Sketchfab CC-BY, see CREDITS.md). Benches face +Z in their own frame.
  async _park(put) {
    const g = this.group;
    const P = PARK, uc = (P.u0 + P.u1) / 2, vc = (P.v0 + P.v1) / 2, LU = P.u1 - P.u0, LV = P.v1 - P.v0;
    const mesh = (geo, mat, v, y, u, ry = 0) => {
      const m = new THREE.Mesh(geo, mat);
      m.position.set(this.X(v), y, -u);
      m.rotation.y = ry;
      m.frustumCulled = false;
      g.add(m);
      return m;
    };
    // lawn (UVs in metres / 6)
    const lawnGeo = new THREE.BoxGeometry(LV, 0.12, LU);
    const uv = lawnGeo.attributes.uv;
    for (let k = 0; k < uv.count; k++) uv.setXY(k, (uv.getX(k) * LV) / 6, (uv.getY(k) * LU) / 6);
    mesh(lawnGeo, getLawn(), vc, -0.02, uc);
    // hedge round the lawn, open where the paths come in
    const SPINE_V = 57, CROSS_U = -93, PLAZA_R = 7.5, PW = 3;
    const hedgeRun = (u0, u1, v) => {
      // along u at fixed v, with gaps at the spine's end and the cross path
      const gaps = [[CROSS_U - PW / 2 - 0.4, CROSS_U + PW / 2 + 0.4]];
      let a = u0;
      for (const [g0, g1] of [...gaps, [u1, u1]]) {
        const b = Math.min(g0, u1);
        if (b - a > 0.5) mesh(new THREE.BoxGeometry(0.7, 0.75, b - a), getHedge(), v, 0.37, (a + b) / 2);
        a = g1;
      }
    };
    hedgeRun(P.u0 + 0.5, P.u1 - 0.5, P.v0 + 0.5);
    hedgeRun(P.u0 + 0.5, P.u1 - 0.5, P.v1 - 0.5);
    for (const [v0, v1] of [[P.v0 + 0.5, SPINE_V - PW / 2 - 0.4], [SPINE_V + PW / 2 + 0.4, P.v1 - 0.5]]) {
      mesh(new THREE.BoxGeometry(v1 - v0, 0.75, 0.7), getHedge(), (v0 + v1) / 2, 0.37, P.u1 - 0.5);
      mesh(new THREE.BoxGeometry(v1 - v0, 0.75, 0.7), getHedge(), (v0 + v1) / 2, 0.37, P.u0 + 0.5);
    }
    // paths: spine along u at SPINE_V (from the forecourt at u = -50 to the far hedge), cross path along v at CROSS_U
    const paver = getPaver();
    const path = (geoW, geoL, v, u, alongU) => {
      const geo = new THREE.BoxGeometry(alongU ? geoW : geoL, 0.1, alongU ? geoL : geoW);
      const a = geo.attributes.uv;
      for (let k = 0; k < a.count; k++) a.setXY(k, (a.getX(k) * (alongU ? geoW : geoL)) / 2.5, (a.getY(k) * (alongU ? geoL : geoW)) / 2.5);
      return mesh(geo, paver, v, 0.03, u);
    };
    path(PW, -50 - P.u0 + 0.5, SPINE_V, (P.u0 + -50) / 2, true);
    path(PW, LV - 1, P.v0 + LV / 2, CROSS_U, false);
    // round plaza
    const plaza = new THREE.CylinderGeometry(PLAZA_R, PLAZA_R, 0.1, 40);
    const pa = plaza.attributes.uv, pp = plaza.attributes.position;
    for (let k = 0; k < pa.count; k++) pa.setXY(k, pp.getX(k) / 2.5, pp.getZ(k) / 2.5);
    mesh(plaza, paver, SPINE_V, 0.045, CROSS_U);
    const ring = new THREE.Mesh(new THREE.TorusGeometry(PLAZA_R, 0.12, 6, 48).rotateX(Math.PI / 2), getCourtMat('paving'));
    ring.position.set(this.X(SPINE_V), 0.1, -CROSS_U);
    ring.frustumCulled = false;
    g.add(ring);

    const load = (f) => place('places/park/' + f + '.glb');
    const [bench, benchC, picnic, gazebo, shelter, bin, lamp, planter] = await Promise.all(
      ['bench_classic', 'bench_concrete', 'picnic_table', 'gazebo', 'park_shelter', 'park_bin', 'park_lamp', 'planter'].map(load),
    );
    const r = rng(this.i * 101 + 17);
    this.seats = []; // { x, z, ry } seat spots (group frame) for sitters (hips over the seat, facing out of the bench)
    // a bench at (u, v) whose front faces direction angle ry (0 = +Z in the group frame = toward smaller u)
    const addBench = (u, v, ry, concrete = false) => {
      const b = (concrete ? benchC : bench).clone(true);
      put(b, u, v, ry, 1, 0.1);
      if (!concrete) {
        const fx = Math.sin(ry), fz = Math.cos(ry), sx = Math.cos(ry), sz = -Math.sin(ry);
        for (const s of [-0.5, 0.5]) this.seats.push({ x: this.X(v) - fx * 0.06 + sx * s, z: -u - fz * 0.06 + sz * s, ry: ry + Math.PI }); // group frame
      }
      return b;
    };
    // benches along the spine, both sides, facing the path (path at +v side of the west row: face -x = ry -PI/2 ...)
    // group frame: +v is -x. A bench on the low-v side faces +v -> -x -> ry = -PI/2; on the high-v side ry = +PI/2.
    let k = 0;
    for (let u = P.u0 + 8; u < P.u1 - 4; u += 7.5) {
      if (Math.abs(u - CROSS_U) < PLAZA_R + 2) continue;
      addBench(u, SPINE_V - PW / 2 - 1.1, -Math.PI / 2, k % 3 === 2);
      addBench(u + 3.7, SPINE_V + PW / 2 + 1.1, Math.PI / 2, k % 3 === 1);
      if (k % 2 === 0) put(bin.clone(true), u + 1.4, SPINE_V - PW / 2 - 0.7, 0, 1, 0.05);
      k++;
    }
    // benches along the cross path, facing it (path along v at CROSS_U: low-u side faces -u -> +z -> ry = 0)
    for (let v = P.v0 + 5; v < P.v1 - 3; v += 7.5) {
      if (Math.abs(v - SPINE_V) < PLAZA_R + 2) continue;
      addBench(CROSS_U - PW / 2 - 1.1, v, Math.PI, false);
      addBench(CROSS_U + PW / 2 + 1.1, v + 3.7, 0, false);
    }
    // benches round the plaza, facing the gazebo
    for (let j = 0; j < 6; j++) {
      const a = (j / 6) * Math.PI * 2 + Math.PI / 6;
      const du = Math.cos(a) * (PLAZA_R - 1.0), dv = Math.sin(a) * (PLAZA_R - 1.0);
      // facing the centre: direction (-du, -dv) in (u, v); group frame x = -v, z = -u -> (dv, du)
      addBench(CROSS_U + du, SPINE_V + dv, Math.atan2(dv, du));
    }
    // gazebo in the middle of the plaza
    put(gazebo, CROSS_U, SPINE_V, Math.PI / 8, 0.85, 0.2);
    // picnic tables on the lawn (two clusters) and table-shelters
    for (const [u, v] of [[-118, 40], [-110, 37], [-116, 48], [-71, 40], [-64, 46]]) put(picnic.clone(true), u, v, r() * 0.6 - 0.3 + Math.PI / 2, 1, 0.1);
    for (const [u, v] of [[-115, 74], [-70, 76], [-104, 80]]) put(shelter.clone(true), u, v, Math.PI / 2, 1, 0.1);
    // lamps along the paths, planters at the entrances
    for (let u = P.u0 + 6; u < P.u1; u += 12) put(lamp.clone(true), u, SPINE_V + PW / 2 + 0.4, 0, 1, 0), this.lamps.push([this.X(SPINE_V + PW / 2 + 0.4), 3.3, this.z0 - u, 2.2, 1, 0.92, 0.75]);
    for (let v = P.v0 + 4; v < P.v1 - 2; v += 12) put(lamp.clone(true), CROSS_U - PW / 2 - 0.4, v, 0, 1, 0), this.lamps.push([this.X(v), 3.3, this.z0 - CROSS_U + PW / 2 + 0.4, 2.2, 1, 0.92, 0.75]);
    for (const [u, v, ry] of [[P.u1 - 2, SPINE_V - PW / 2 - 1.2, Math.PI / 2], [P.u1 - 2, SPINE_V + PW / 2 + 1.2, Math.PI / 2], [CROSS_U - PW / 2 - 1.2, P.v0 + 2, 0], [CROSS_U + PW / 2 + 1.2, P.v0 + 2, 0]])
      put(planter.clone(true), u, v, ry, 1, 0.05);
    // path from the forecourt edge: planters either side of the park gate
    put(planter.clone(true), -52, SPINE_V - PW / 2 - 1.2, Math.PI / 2, 1, 0.05);
    put(planter.clone(true), -52, SPINE_V + PW / 2 + 1.2, Math.PI / 2, 1, 0.05);
    this.park = { SPINE_V, CROSS_U, PW, PLAZA_R };
  }

  async _parking(put) {
    const g = this.group;
    // painted bays: two rows (nose-in to a central aisle) at u 30..98, v 36..60
    const pos = [], idx = [];
    const quad = (x0, z0, x1, z1) => {
      const k = pos.length / 3;
      pos.push(x0, 0.04, z0, x1, 0.04, z0, x1, 0.04, z1, x0, 0.04, z1);
      idx.push(k, k + 2, k + 1, k, k + 3, k + 2);
    };
    const rows = [{ v: 37.5, d: 5.2 }, { v: 59.5, d: -5.2 }];
    for (const row of rows) {
      const x0 = this.X(row.v), x1 = this.X(row.v + row.d);
      for (let u = 30; u <= 98.01; u += 2.7) quad(Math.min(x0, x1), -u - 0.05, Math.max(x0, x1), -u + 0.05);
      quad(Math.min(x0, x1) - 0.05, -98, Math.min(x0, x1) + 0.05, -30);
      quad(Math.max(x0, x1) - 0.05, -98, Math.max(x0, x1) + 0.05, -30);
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    geo.setIndex(idx);
    geo.computeVertexNormals();
    const ln = new THREE.Mesh(geo, getLine());
    ln.frustumCulled = false;
    g.add(ln);
    // parked real cars
    const r = rng(this.i * 31 + 5);
    let n = 0;
    for (const row of rows) {
      for (let u = 31.35; u < 97; u += 2.7) {
        if (r() < 0.42) continue;
        const v = makeVehicle(PARKED[(this.i + n++) % PARKED.length], COLORS[(r() * COLORS.length) | 0]);
        const vc = row.v + row.d * 0.5 - (row.d > 0 ? 0 : 0);
        v.root.position.set(this.X(vc), 0, -u);
        // nose toward the aisle: row at low v faces +v (= -x), row at high v faces -v
        v.root.rotation.y = (row.d > 0 ? Math.PI / 2 : -Math.PI / 2) + (r() - 0.5) * 0.05;
        g.add(v.root);
        this.solids.push({ x0: this.X(vc) - v.l / 2, x1: this.X(vc) + v.l / 2, z0: this.z0 - u - v.w / 2, z1: this.z0 - u + v.w / 2 });
      }
    }
  }

  // people (lazy: only when the player is near)
  async spawnPeople() {
    if (this.peopleLoaded) return;
    this.peopleLoaded = true;
    const g = this.group;
    const add = async (opts, x, z, rotY, extra = {}) => {
      const p = await createPerson(opts);
      p.position.set(x, 0, z);
      p.rotation.y = rotY;
      g.add(p);
      const o = { p, home: new THREE.Vector3(x, 0, z), rotY, ...extra };
      this.actors.push(o);
      return o;
    };
    try {
      // pump attendants at the free bays (A) and at the parked cars (B)
      for (const b of this.bays) {
        const side = Math.sign(b.island - b.x);
        const hx = b.island - side * 0.1;
        const a = await add({ kind: 'attendant', seed: this.i + this.bays.indexOf(b) }, hx, -b.u + (b.free ? -1.2 : 0.9), b.free ? 0 : (side > 0 ? Math.PI / 2 : -Math.PI / 2), { bay: b, mode: b.free ? 'wait' : 'fill', t: Math.random() * 3 });
        b.attendant = a;
        if (!b.free) a.p.rotation.y = side > 0 ? -Math.PI / 2 : Math.PI / 2; // facing the parked car
      }
      // vendors behind the food stalls
      await add({ kind: 'vendor', seed: 0 }, this.X(44.2), -14, -Math.PI / 2, { mode: 'idle' });
      await add({ kind: 'vendor', seed: 1 }, this.X(44.2), -22.5, -Math.PI / 2, { mode: 'idle' });
      // men on the charpai
      await add({ kind: 'sitter', seed: this.i, clip: 'sit_passenger' }, this.X(36), 18, Math.PI / 2, { mode: 'sit' });
      await add({ kind: 'sitter', seed: this.i + 1, clip: 'sit_passenger' }, this.X(36), 26, Math.PI / 2, { mode: 'sit' });
      // walkers: an elder, a family heading to the mosque, someone going to the toilets
      const W = (u, v) => [this.X(v), -u];
      const walk = (kind, seed, A, B, speed) => add({ kind, seed, clip: 'walk' }, A[0], A[1], 0, { mode: 'walk', a: A, b: B, speed, clip: 'walk' });
      await walk('elder', 0, W(8, 37.7), W(28, 37.7), 0.8);
      await walk('woman', this.i, W(34, 47.6), W(94, 47.6), 1.0);
      await walk('man', this.i + 1, W(36, 48.9), W(96, 48.9), 1.0);
      await walk('woman', this.i + 1, W(-14, 40), W(-34, 40), 0.9);
      await this._parkPeople(add, W);
    } catch (e) {
      console.warn('[rest] people failed', e);
    }
  }

  // [park] people on the benches, strollers on the paths (Alina among them) and cats
  async _parkPeople(add, W) {
    if (!this.park || !this.seats) return;
    const { SPINE_V, CROSS_U, PW } = this.park;
    const r = rng(this.i * 977 + 3);
    const kinds = ['sitter', 'woman', 'sitter', 'alina', 'elder', 'woman', 'sitter', 'man'];
    const free = [];
    let n = 0;
    const jobs = [];
    for (const seat of this.seats) {
      if (n < 12 && r() < 0.42) jobs.push(add({ kind: kinds[n % kinds.length], seed: this.i + n * 3, clip: 'sit_passenger' }, seat.x, seat.z, seat.ry, { mode: 'sit' })), n++;
      else free.push(seat);
    }
    await Promise.all(jobs);
    const P = PARK;
    const walk = (kind, seed, A, B, speed) => add({ kind, seed, clip: 'walk' }, A[0], A[1], 0, { mode: 'walk', a: A, b: B, speed, clip: 'walk' });
    await walk('alina', 0, W(-56, SPINE_V - 0.6), W(P.u0 + 3, SPINE_V - 0.6), 1.05);
    await walk('woman', this.i + 2, W(P.u0 + 6, SPINE_V + 0.7), W(-60, SPINE_V + 0.7), 0.95);
    await walk('man', this.i + 3, W(CROSS_U - 0.6, P.v0 + 3), W(CROSS_U - 0.6, P.v1 - 3), 1.1);
    await walk('elder', 1, W(CROSS_U + 0.7, P.v1 - 4), W(CROSS_U + 0.7, P.v0 + 4), 0.75);
    // cats: on empty bench seats, by the gazebo, on the lawn and near the food court
    this.cats = [];
    const cat = async (kind, x, y, z, ry) => {
      const c = await createCat(kind, this.cats.length + this.i);
      c.position.set(x, y, z);
      c.rotation.y = ry;
      this.group.add(c);
      this.cats.push(c);
    };
    for (let j = 0; j < 2 && j < free.length; j++) {
      const s0 = free[(j * 7 + this.i) % free.length];
      await cat('black', s0.x, 0.47, s0.z, s0.ry);
    }
    await cat('black', this.X(SPINE_V + 2.2), 0.05, -(CROSS_U + 5.5), 0.8);
    await cat('calico', this.X(SPINE_V - 5.5), 0.05, -(CROSS_U - 3), 2.2);
    await cat('calico', this.X(45.5), 0, -18, -1.2); // behind the food stalls, hoping for scraps
    await cat('black', this.X(62.5), 0, -(-20), 0.4); // on the food-court walkway
  }

  updatePeople(dt) {
    if (this.cats) for (const c of this.cats) c.update(dt);
    for (const o of this.actors) {
      const p = o.p;
      if (o.mode === 'walk') {
        if (!o.tgt) o.tgt = o.b;
        const dx = o.tgt[0] - p.position.x, dz = o.tgt[1] - p.position.z;
        const d = Math.hypot(dx, dz);
        if (d < 0.3) o.tgt = o.tgt === o.b ? o.a : o.b;
        else {
          const want = Math.atan2(-dx, -dz);
          let da = want - p.rotation.y;
          da = Math.atan2(Math.sin(da), Math.cos(da));
          p.rotation.y += da * Math.min(1, dt * 4);
          p.position.x += (dx / d) * o.speed * dt;
          p.position.z += (dz / d) * o.speed * dt;
        }
        p.play('walk', 0.2, o.speed);
      } else if (o.mode === 'wait' || o.mode === 'fill') {
        // idle by the pump; the player's attendant walks to the car while the UI is open
        const tgt = o.serve ? o.serve : o.home;
        const dx = tgt.x - p.position.x, dz = tgt.z - p.position.z;
        const d = Math.hypot(dx, dz);
        if (d > 0.12) {
          const want = Math.atan2(-dx, -dz);
          let da = want - p.rotation.y;
          da = Math.atan2(Math.sin(da), Math.cos(da));
          p.rotation.y += da * Math.min(1, dt * 5);
          const sp = 1.2;
          p.position.x += (dx / d) * Math.min(d, sp * dt);
          p.position.z += (dz / d) * Math.min(d, sp * dt);
          p.play('walk', 0.2, sp);
        } else if (o.serve) {
          p.rotation.y = o.serveYaw;
          p.play(o.wave > 0 ? 'wave' : 'stand_idle', 0.25);
        } else {
          p.play('stand_idle', 0.3);
          if (o.bay && !o.bay.free) p.rotation.y = o.bay.island > o.bay.x ? -Math.PI / 2 : Math.PI / 2;
        }
        if (o.wave > 0) o.wave -= dt;
      }
      p.update(dt);
    }
  }
}

// ------------------------------------------------------------------ Rest: manager + UI
export class Rest {
  // hooks: { S, profile, save(), refresh(), toast(text,kind), hud, sound, fuel }
  constructor(scene, world, hooks) {
    this.scene = scene;
    this.world = world;
    this.h = hooks;
    this.areas = SERVICE_AREAS_LIST.map((a, i) => new Area(this, a, i));
    this.faisal = null;
    this.faisalLoading = false;
    this.night = 0;
    this.dwell = 0;
    this.open = false;
    this.cool = 0;
    this.pump = null;
    this.owed = 0;
    this.pitT = 0;
    this.stopAt = 0;
    this.pulse = 0;
    // night: one warm point light follows the camera into the nearest service area (forecourt / canopy fill light)
    this.light = new THREE.PointLight(0xffd2a0, 0, 90, 1.5);
    this.light.position.set(-40, 6, 1e7);
    scene.add(this.light);
    this._mountUi();
    addEventListener('keydown', (e) => {
      if (!this.h.S.inRace) return;
      if (e.code === 'KeyE' && this.inBay && !this.open) this.openUi('fuel');
      else if ((e.code === 'Enter' || e.code === 'KeyE') && this.open && !this.pump) this.close();
    });
  }
  setNight(n) {
    this.night = n;
    const k = (NIGHT_K = 0.35 + 0.65 * n);
    for (const e of EMISSIVE) e.m.emissiveIntensity = e.base * k;
    getPool().opacity = Math.min(0.8, n * 0.9);
  }
  reset() {
    this.close(true);
    this.pump = null;
    this.stopAt = 0;
    for (const a of this.areas) {
      a.group.visible = false;
      for (const o of a.actors) if (o.serve) (o.serve = null), (o.wave = 0);
    }
  }

  // [free] true when world z lies inside a service area (lanes, slip roads, forecourt): free driving is allowed there
  freeZone(z) {
    return !!areaAt(z, 0);
  }
  // [free] is (x, z) drivable: the carriageway, or a service area's lanes / slip roads / forecourt / yard
  onPave(x, z) {
    const lo0 = CFG.PLAYER_MIN_X, hi0 = CFG.PLAYER_MAX_X;
    const h = areaAt(z, 0);
    if (!h) return x >= lo0 && x <= hi0;
    for (const [a, b] of paved(h.u, lo0, hi0)) if (x >= a && x <= b) return true;
    return false;
  }

  // [limit] allowed x-interval for the player's centre at (x, z): null away from service areas
  limitX(x, z, hw) {
    const h = areaAt(z, 0);
    if (!h) return null;
    const lo0 = CFG.PLAYER_MIN_X, hi0 = CFG.PLAYER_MAX_X;
    const list = paved(h.u, lo0, hi0);
    let best = null, bd = Infinity;
    for (const [a, b] of list) {
      const A = a + hw, B = b - hw;
      if (B <= A) continue;
      const d = x < A ? A - x : x > B ? x - B : 0;
      if (d < bd) (bd = d), (best = [A, B]);
    }
    return best;
  }
  _solids(p) {
    for (const a of this.areas) {
      if (!a.built || Math.abs(p.z - a.z0) > 400) continue;
      for (const s of a.solids) {
        if (p.x + p.hw <= s.x0 || p.x - p.hw >= s.x1 || p.z + p.hl <= s.z0 || p.z - p.hl >= s.z1) continue;
        const px = Math.min(p.x + p.hw - s.x0, s.x1 - (p.x - p.hw));
        const pz = Math.min(p.z + p.hl - s.z0, s.z1 - (p.z - p.hl));
        if (p.free) { // [free] push out along the shallow axis and bounce the signed speed
          if (px < pz) p.x += p.x < (s.x0 + s.x1) / 2 ? -px : px;
          else p.z += p.z < (s.z0 + s.z1) / 2 ? -pz : pz;
          p.sv *= -0.15;
          p.speed = Math.abs(p.sv);
          p.scrape = 1;
          continue;
        }
        if (px < pz) {
          p.x += (p.x < (s.x0 + s.x1) / 2 ? -px : px);
          p.vx = 0;
          p.scrape = p.x < (s.x0 + s.x1) / 2 ? 1 : -1;
        } else {
          p.z += (p.z < (s.z0 + s.z1) / 2 ? -pz : pz);
          p.speed = Math.min(p.speed, 1.5);
        }
        p.speed *= 0.92;
      }
    }
  }

  // per frame while racing. Returns { hold } when the player's input must be replaced by braking.
  update(dt, p, camera) {
    const S = this.h.S;
    this.pulse += dt;
    const camZ = camera.position.z;
    for (const a of this.areas) {
      const d = a.z0 - camZ; // >0: area is behind the camera's z... u of the camera
      const near = d > -900 && d < 400;
      if (near && !a.built) a.build();
      a.group.visible = a.built && d > -1100 && d < 500;
      if (a.built && d > -450 && d < 300 && !a.peopleLoaded) a.spawnPeople();
      if (a.group.visible && a.peopleLoaded) a.updatePeople(dt);
      if (a.group.visible) {
        const k = 0.65 + 0.35 * Math.sin(this.pulse * (S.fuel?.litres < (S.fuel?.capacity || 1) * 0.16 ? 6 : 3));
        for (const m of a.markers) m.visible = !this.open;
        if (padMat) padMat.opacity = 0.18 + 0.28 * k;
        if (beamMat) beamMat.opacity = 0.16 + 0.2 * k;
      }
    }
    this._faisal(camZ);
    {
      let best = null;
      for (const a of this.areas) if (a.built && a.group.visible && a.z0 - camZ > -160 && a.z0 - camZ < 200 && (!best || Math.abs(a.z0 - camZ) < Math.abs(best.z0 - camZ))) best = a;
      if (best && this.night > 0.02) {
        this.light.position.set(this.areas[0].X(24), 6.5, Math.max(best.z0 - 100, Math.min(best.z0 + 30, camZ - 10)));
        this.light.intensity = this.night * 110;
      } else this.light.intensity = 0;
    }
    if (!p || !S.inRace) return null;
    if (this.cool > 0) this.cool -= dt;
    if (S.finished && this.open) this.close(true);
    const h = areaAt(p.z, 0);
    this.inArea = h;
    if (h) {
      this._solids(p);
      p.onShoulder = false;
    }
    // bay detection
    this.inBay = null;
    if (h && !p.crashed && !S.finished) {
      const a = this.areas.find((q) => q.a === h.area);
      if (a && a.built) {
        for (const b of a.bays) {
          if (!b.free) continue;
          if (Math.abs(p.x - b.x) < 1.7 && Math.abs(p.z - b.z) < 3.4) this.inBay = { a, b };
        }
      }
    }
    const fuel = S.fuel;
    const stopped = p.speed < 1.4;
    if (this.inBay && stopped && !this.open && this.cool <= 0) {
      this.dwell += dt;
      if (this.dwell > 0.55) this.openUi('fuel');
    } else if (!this.inBay || !stopped) this.dwell = 0;
    if (this.inBay && !this.open && this.cool <= 0 && p.speed > 1.4) this.h.hud?.warning('Stop in the green bay to refuel', 0.3);
    if (this.inBay && !this.open && this.cool > 0 && stopped) this.h.hud?.warning('Press E to refuel again', 0.3);
    // out of fuel: stalled -> tow
    if (fuel?.enabled && fuel.litres <= 0.001 && p.speed < 0.6 && !p.crashed && !this.open && this.cool <= 0 && !this.inBay) {
      this.stall = (this.stall || 0) + dt;
      if (this.stall > 1.2) this.openUi('tow');
    } else this.stall = 0;
    // pumping
    if (this.pump && fuel) {
      const rate = Math.max(4, fuel.capacity / 9);
      let dL = Math.min(this.pump.left, rate * dt, fuel.capacity - fuel.litres);
      const price = this.pump.price;
      const afford = (this.h.profile.money - this.owed) / price;
      if (afford < dL) {
        dL = Math.max(0, afford);
        this.pump.left = 0;
        this.h.toast('Out of rupees: the pump stops.', 'bad');
        if (fuel.litres < 0.5) { fuel.litres += 3; this.h.toast("The attendant spots you 3 litres.", "good"); } // [rest] never strand a broke player at the pump
      }
      fuel.litres += dL;
      this.pump.left -= dL;
      this.owed += dL * price;
      const whole = Math.floor(this.owed);
      if (whole > 0) {
        this.h.profile.money -= whole;
        this.owed -= whole;
      }
      if (this.pump.left <= 0.001 || fuel.litres >= fuel.capacity - 0.001) {
        this.pump = null;
        this.h.save();
        const act = this.inBay?.b.attendant;
        if (act) act.wave = 1.6;
        this.h.sound?.bonus?.();
      }
      this._uiRefresh();
    }
    if (this.open) {
      this.pitT += dt;
      this._serve(this.inBay);
      if (this.pitEl) this.pitEl.textContent = 'Pit time ' + this._fmt(this.pitT);
    }
    return { hold: this.open && this.mode === 'fuel' };
  }
  _fmt(s) {
    return Math.floor(s / 60) + ':' + String(Math.floor(s % 60)).padStart(2, '0');
  }
  // send the bay's attendant to the car while the UI is open
  _serve(bay) {
    if (!bay) return;
    const o = bay.b.attendant;
    if (!o) return;
    const side = Math.sign(bay.b.island - bay.b.x);
    o.serve = new THREE.Vector3(bay.b.x + side * 1.45, 0, -bay.b.u + 1.5);
    o.serveYaw = side > 0 ? -Math.PI / 2 : Math.PI / 2;
    if (this.pump) o.wave = 0;
  }

  // pit-stop camera: front quarter view of the car with the attendant in frame
  pitCam(camera, p) {
    const b = this.inBay?.b;
    if (!b) return false;
    const side = Math.sign(b.island - b.x) || 1;
    const t = this.pitT;
    const ang = 0.35 + Math.sin(t * 0.25) * 0.15;
    const tall = innerHeight > innerWidth * 1.1;
    const k = tall ? 1.5 : 1;
    camera.position.set(p.x - side * (3.0 + Math.sin(ang) * 1.2) * k, 1.35, p.z - 4.6 * k);
    camera.lookAt(p.x + side * 0.5, tall ? -0.5 : 1.0, p.z + 0.4);
    return true;
  }

  // ---------------------------------------------------------------- UI
  _mountUi() {
    const st = document.createElement('style');
    st.textContent = `
#rest-ui{position:fixed;left:50%;bottom:14px;transform:translateX(-50%);width:min(440px,94vw);max-height:78vh;overflow:auto;z-index:6;
 background:rgba(6,24,15,.95);border:1px solid var(--line,#fff2);border-radius:16px;padding:14px 16px;color:var(--ink,#fff);
 box-shadow:0 14px 40px #0008;pointer-events:auto;font-variant-numeric:tabular-nums}
#rest-ui h3{margin:0 0 2px;font-size:18px} #rest-ui .sub{font-size:12px;color:var(--muted,#aab);margin-bottom:8px;display:flex;justify-content:space-between;gap:8px}
#rest-ui .tank{height:14px;background:#fff1;border-radius:7px;overflow:hidden;margin:6px 0 2px} #rest-ui .tank i{display:block;height:100%;background:linear-gradient(90deg,#18a058,#f5c542);width:0}
#rest-ui .row{display:flex;gap:8px;flex-wrap:wrap;margin:8px 0} #rest-ui .row button{flex:1 1 90px}
#rest-ui button{background:#fff1;border:1px solid #fff3;border-radius:10px;padding:9px 10px;font-weight:800;font-size:14px;color:inherit}
#rest-ui button.primary{background:#18a058;border-color:#4fe090} #rest-ui button:disabled{opacity:.4} #rest-ui button.on{outline:2px solid #f5c542}
#rest-ui small{display:block;font-weight:600;font-size:11px;color:var(--muted,#aab)}
#rest-ui .lbl{font-size:11px;letter-spacing:.1em;font-weight:800;color:var(--muted,#aab);margin-top:6px}
#rest-ui .wal{display:flex;justify-content:space-between;font-weight:800;margin-top:4px}
@media (min-width:900px) and (min-height:521px){#rest-ui{left:18px;top:178px;bottom:auto;transform:none;width:390px;max-height:calc(100vh - 200px)}}
@media (max-height:520px){#rest-ui{left:auto;right:10px;bottom:8px;top:58px;transform:none;width:min(330px,48vw);max-height:none;padding:10px 12px}
 #rest-ui h3{font-size:15px} #rest-ui button{padding:6px 8px;font-size:12px}}
@media (max-width:899px) and (min-height:521px){#rest-ui{bottom:8px;padding:10px 12px;max-height:50vh}}
`;
    document.head.appendChild(st);
    this.el = document.createElement('div');
    this.el.id = 'rest-ui';
    this.el.className = 'hidden';
    document.body.appendChild(this.el);
    this.el.addEventListener('click', (e) => {
      const b = e.target.closest('button');
      if (b && b.dataset.act) this._act(b.dataset.act, b.dataset.arg);
    });
  }
  openUi(mode) {
    const S = this.h.S;
    this.open = true;
    this.mode = mode;
    this.pitT = 0;
    this.grade = this.grade && gradesFor(S.player?.key).includes(this.grade) ? this.grade : gradesFor(S.player?.key)[0];
    this.el.classList.remove('hidden');
    document.getElementById('touch')?.classList.add('hidden');
    this._uiRender();
  }
  close(silent) {
    if (!this.open) return;
    const S = this.h.S;
    this.open = false;
    this.pump = null;
    this.cool = 2.5;
    this.el.classList.add('hidden');
    if (S.inRace && S.player) document.getElementById('touch')?.classList.toggle('hidden', !matchMedia('(pointer: coarse)').matches);
    if (!silent && this.mode === 'fuel') this.h.hud?.popup('PIT STOP ' + this._fmt(this.pitT), 'good');
    for (const a of this.areas) for (const o of a.actors) if (o.serve) (o.serve = null), (o.wave = 0);
    if (!silent) this.h.save();
  }
  _price() {
    return FUEL_GRADES[this.grade]?.price || 265;
  }
  _uiRender() {
    const S = this.h.S, f = S.fuel, p = S.player;
    if (!p) return;
    const money = this.h.profile.money;
    const area = this.inArea?.area || this.lastArea || SERVICE_AREAS_LIST[0];
    this.lastArea = area;
    if (this.mode === 'tow') {
      const fee = this.towFee();
      this.el.innerHTML = `<h3>Out of fuel</h3><div class="sub"><span>Engine dead. Call the motorway helpline (130)?</span></div>
<div class="row"><button class="primary" data-act="tow">Tow to the next service area<small>${fee ? fmtRs(fee) : 'Free this time'}</small></button><button data-act="close">Stay here</button></div>
<div class="wal"><span>Wallet</span><span>${fmtRs(money)}</span></div>`;
      return;
    }
    let h = `<h3>${area.name}</h3><div class="sub"><span>${area.ur || ''}</span><span id="rest-pit">Pit time 0:00</span></div>`;
    if (f?.enabled) {
      const grades = gradesFor(p.key);
      h += `<div class="lbl">FUEL · <span id="rest-lit"></span></div><div class="tank"><i id="rest-tank"></i></div>`;
      h += `<div class="row">${grades.map((g) => `<button data-act="grade" data-arg="${g}" class="${g === this.grade ? 'on' : ''}">${FUEL_GRADES[g].name}<small>Rs ${FUEL_GRADES[g].price.toFixed(2)} / L${g === 'hioctane' ? ' · 7% thriftier' : ''}</small></button>`).join('')}</div>`;
      h += `<div class="row"><button data-act="lit" data-arg="10" id="rb10">+10 L<small></small></button><button data-act="lit" data-arg="half" id="rbh">Half tank<small></small></button><button class="primary" data-act="lit" data-arg="full" id="rbf">Fill up<small></small></button></div>`;
    }
    h += `<div class="lbl">KIOSK &amp; WORKSHOP</div><div class="row"><button data-act="chai" id="rbc">Chai<small>Rs 60 · nitro +30%</small></button><button data-act="samosa" id="rbs">Samosa plate<small>Rs 120 · +250 score</small></button>`;
    if (typeof S.damage === 'number' && S.damage > 0.02) h += `<button data-act="repair" id="rbr">Repair<small>${fmtRs(this.repairPrice())}</small></button>`;
    h += `</div><div class="wal"><span>Wallet</span><b id="rest-wal"></b></div><div class="row"><button class="primary" data-act="close">Back to the motorway<small>Merge from the exit lane</small></button></div>`;
    this.el.innerHTML = h;
    this.pitEl = this.el.querySelector('#rest-pit');
    this._uiRefresh();
  }
  repairPrice() {
    const d = this.h.S.damage || 0;
    return Math.max(500, Math.round((d * 18000) / 100) * 100);
  }
  towFee() {
    return Math.min(3500, this.h.profile.money > 200 ? 3500 : 0);
  }
  _uiRefresh() {
    if (!this.open || this.mode !== 'fuel') return;
    const S = this.h.S, f = S.fuel, money = this.h.profile.money - Math.floor(this.owed);
    const q = (id) => this.el.querySelector(id);
    if (f?.enabled) {
      q('#rest-tank').style.width = ((f.litres / f.capacity) * 100).toFixed(1) + '%';
      q('#rest-lit').textContent = `${f.litres.toFixed(1)} / ${Math.round(f.capacity)} L`;
      const price = this._price(), room = f.capacity - f.litres;
      const set = (id, l) => {
        const b = q(id);
        if (!b) return;
        const lit = Math.min(l, room);
        b.querySelector('small').textContent = `${lit.toFixed(0)} L · ${fmtRs(lit * price)}`;
        b.disabled = !!this.pump || room < 0.3 || money < price;
      };
      set('#rb10', 10);
      set('#rbh', f.capacity / 2);
      set('#rbf', room);
    }
    q('#rest-wal').textContent = fmtRs(money);
    for (const [id, cost] of [['#rbc', 60], ['#rbs', 120]]) {
      const b = q(id);
      if (b) b.disabled = money < cost;
    }
    const r = q('#rbr');
    if (r) r.disabled = money < this.repairPrice();
  }
  _act(act, arg) {
    const S = this.h.S, f = S.fuel, p = S.player;
    const money = () => this.h.profile.money;
    const pay = (n) => {
      this.h.profile.money = Math.max(0, Math.round(money() - n));
      this.h.save();
      this.h.refresh?.();
      this.h.sound?.bonus?.();
    };
    if (act === 'close') this.close();
    else if (act === 'grade') {
      this.grade = arg;
      this._uiRender();
    } else if (act === 'lit' && f && !this.pump) {
      const room = f.capacity - f.litres;
      const want = arg === 'full' ? room : arg === 'half' ? Math.min(room, f.capacity / 2) : Math.min(room, 10);
      f.grade = this.grade;
      this.pump = { left: want, price: this._price() };
    } else if (act === 'chai' && money() >= 60 && p) {
      pay(60);
      p.nitro = Math.min(1, p.nitro + 0.3);
      this.h.hud?.popup('CHAI: NITRO +30%', 'good');
      this._uiRefresh();
    } else if (act === 'samosa' && money() >= 120) {
      pay(120);
      S.score += 250;
      this.h.hud?.popup('SAMOSA  +250', 'good');
      this._uiRefresh();
    } else if (act === 'repair') {
      const c = this.repairPrice();
      if (money() >= c) {
        pay(c);
        S.repairCar?.();
        this.h.hud?.popup('REPAIRED', 'good');
        this._uiRender();
      }
    } else if (act === 'tow') this.tow();
  }

  // out of fuel: tow to the next service area ahead (or the nearest), put the car in the first free bay
  tow() {
    const S = this.h.S, p = S.player, f = S.fuel;
    if (!p) return;
    const fee = this.towFee();
    this.h.profile.money = Math.max(0, this.h.profile.money - fee);
    this.h.save();
    this.h.refresh?.();
    const km = CFG.zToKm(p.z);
    const route = S.route;
    const ahead = SERVICE_AREAS_LIST.find((a) => a.km > km + 0.1 && (!route || a.km <= route.to));
    const pick = ahead || SERVICE_AREAS_LIST.slice().sort((a, b) => Math.abs(a.km - km) - Math.abs(b.km - km))[0];
    this.close(true);
    if (!pick) {
      if (f) f.litres = Math.min(f.capacity, 8);
      return;
    }
    const a = this.areas[SERVICE_AREAS_LIST.indexOf(pick)];
    if (!a.built) a.build();
    const bay = a.bays.find((b) => b.free);
    if (ahead) p.respawn(bay.x, bay.z, 0);
    else p.respawn(this.areas[0].X(2), a.z0 - 192, 8);
    p.yaw = 0;
    if (f) f.litres = Math.max(f.litres, 0.01);
    S.camX = p.x;
    this.cool = 0;
    this.dwell = 0.5;
    this.h.toast(`Towed to ${pick.name}.`);
    if (f && this.h.profile.money < 5 * 265) f.litres = Math.max(f.litres, Math.min(f.capacity, 6)); // the tow driver spots you a few litres
  }

  // ---------------------------------------------------------------- Faisal Mosque landmark (north-east of the Islamabad end)
  _faisal(camZ) {
    const tolls = CFG.PLACES.filter((q) => q.type === 'toll');
    const end = tolls.length ? tolls[tolls.length - 1].km : 367;
    const z = CFG.kmToZ(end + 4.0);
    const near = camZ - z < 2400 && camZ - z > -600;
    if (near && !this.faisal && !this.faisalLoading) {
      this.faisalLoading = true;
      place('places/faisal_mosque.glb').then((m) => {
        const grp = new THREE.Group();
        grp.add(m);
        m.scale.setScalar(1.1);
        grp.rotation.y = Math.PI / 2 + 0.4; // front toward the carriageway, slightly angled
        grp.position.set(FAISAL_X, 0, z);
        this.scene.add(grp);
        this.faisal = grp;
      }).catch((e) => console.warn('[rest] faisal', e));
    }
    if (this.faisal) {
      this.faisal.visible = near;
      const T = this.world?.terrain;
      if (T?.loaded && !this._fy) {
        this._fy = true;
        this.faisal.position.y = Math.max(0, T.heightAt(z, FAISAL_X));
      }
    }
  }

  // night glow points (called from main.lights())
  glow(glow, night, camZ) {
    if (night < 0.02) return;
    for (const a of this.areas) {
      if (!a.built || !a.group.visible || a.z0 - camZ > 300 || a.z0 - camZ < -700) continue;
      for (const L of a.lamps) if (L[2] < camZ + 40 && L[2] > camZ - 600) glow.add(L[0], L[1], L[2], L[3], L[4], L[5], L[6], night * 0.9);
    }
  }
}
