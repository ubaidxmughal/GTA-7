// Motorway Police: a generic wanted-level mechanic (1-5 stars). Everything here is CLIENT-LOCAL and cosmetic as far as the
// shared deterministic traffic sim is concerned: police cars/roadblocks/helicopter are never part of the sim, other
// players do not see them, and the wanted level is per client (S.wanted = { stars, seen }).
import * as THREE from 'three';
import { sanitizePlate } from './plateText.js'; // [police2]
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import { clone as cloneSkinned } from 'three/addons/utils/SkeletonUtils.js';
import { bend } from './bend.js';
import { makeVehicle } from './vehicles.js';
import { rollWheels } from './wheels.js'; // [wheels]
import { LANE_X, LINE_X, POLICE_POSTS, PLACES, SERVICE, WEATHER, PLAYER_MIN_X, PLAYER_MAX_X, kmToZ, zToKm, clamp } from './config.js';

const $ = (id) => document.getElementById(id);
const rnd = (a, b) => a + Math.random() * (b - a);
const pick = (a) => a[Math.floor(Math.random() * a.length)];
const SETTING_KEY = 'm2-police';
export const policeEnabled = () => {
  try { return localStorage.getItem(SETTING_KEY) !== '0'; } catch { return true; }
};
export const setPoliceEnabled = (v) => {
  try { localStorage.setItem(SETTING_KEY, v ? '1' : '0'); } catch { /* private mode */ }
};

const VMAX = [0, 46, 52, 57, 61, 65]; // chaser top speed (m/s) per star; a stock Corolla tops out at 58
// [police2] fixed speed cameras (real km): on the left verge, clear of the radar posts, ramps and service areas;
// a 'SPEED CAMERA' board stands 0.5 km before each. Over the limit + 10 = flash, e-challan offence and a patrol.
export const SPEED_CAMS = [21, 57, 90, 138, 162, 198, 216, 260, 292, 316];
// [police2] challan amounts (Rs) by how far over the limit (NH&MP-style tiers)
const speedFine = (over) => (over > 40 ? 5000 : over > 20 ? 2500 : 1500);
const ROADBLOCKS = false; // a roadblock brings extra police cars: off (one police car only)
const NCARS = [0, 1, 1, 1, 1, 1]; // one police car at a time, whatever the wanted level
const ROLES = ['tail', 'flank', 'ram', 'block', 'tail'];
const GRACE = 8; // seconds after GO without any police reaction
const fmtRs = (n) => 'Rs ' + Math.round(n).toLocaleString('en-IN');

// default speed limit by km (the real limit profile can replace this: police.speedLimit = (km) => ...)
function defaultLimit(km) {
  for (const q of PLACES) if (q.type === 'toll' && Math.abs(q.km - km) < 0.5) return 40;
  for (const q of SERVICE) if (Math.abs(q.km - km) < 0.35) return 60;
  return 120;
}

// ------------------------------------------------------------------ materials (all through bend(), unique keys)
const M = {
  stripe: bend(new THREE.MeshStandardMaterial({ color: 0x1d4fa8, roughness: 0.45, metalness: 0.1, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 }), null, 'pol_stripe'),
  yellow: bend(new THREE.MeshStandardMaterial({ color: 0xf2c200, roughness: 0.45, metalness: 0.1, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 }), null, 'pol_stripe'),
  black: bend(new THREE.MeshStandardMaterial({ color: 0x141517, roughness: 0.5, metalness: 0.2 }), null, 'pol_black'),
  redOn: bend(new THREE.MeshBasicMaterial({ color: 0xff3030 }), null, 'pol_lamp'),
  redOff: bend(new THREE.MeshBasicMaterial({ color: 0x4a0c0c }), null, 'pol_lamp'),
  blueOn: bend(new THREE.MeshBasicMaterial({ color: 0x3a6bff }), null, 'pol_lamp'),
  blueOff: bend(new THREE.MeshBasicMaterial({ color: 0x0c1740 }), null, 'pol_lamp'),
  amber: bend(new THREE.MeshBasicMaterial({ color: 0xffa020 }), null, 'pol_lamp'),
  spikeBase: bend(new THREE.MeshStandardMaterial({ color: 0x25272a, roughness: 0.6, metalness: 0.5 }), null, 'pol_spike'),
  spike: bend(new THREE.MeshStandardMaterial({ color: 0xb9bec4, roughness: 0.35, metalness: 0.9 }), null, 'pol_spike'),
  heli: bend(new THREE.MeshStandardMaterial({ color: 0x1b2a44, roughness: 0.4, metalness: 0.3 }), null, 'pol_heli'),
  heliW: bend(new THREE.MeshStandardMaterial({ color: 0xe9ecef, roughness: 0.4, metalness: 0.2 }), null, 'pol_heli'),
  glassH: bend(new THREE.MeshStandardMaterial({ color: 0x0a1018, roughness: 0.1, metalness: 0.8 }), null, 'pol_heli'),
  rotor: bend(new THREE.MeshBasicMaterial({ color: 0x0a0a0a, transparent: true, opacity: 0.16, side: THREE.DoubleSide, depthWrite: false }), null, 'pol_rotor'),
  beam: bend(new THREE.MeshBasicMaterial({ color: 0xfff3d0, transparent: true, opacity: 0.1, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide }), null, 'pol_beam'),
};

function textTex(text, ur, w, h, bg, fg) {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const g = c.getContext('2d');
  g.fillStyle = bg;
  g.fillRect(0, 0, w, h);
  g.fillStyle = fg;
  g.textBaseline = 'middle';
  g.font = `800 ${Math.round(h * 0.56)}px "Helvetica Neue", Arial, sans-serif`;
  g.textAlign = 'left';
  g.fillText(text, w * 0.05, h * 0.54);
  if (ur) {
    g.textAlign = 'right';
    g.font = `700 ${Math.round(h * 0.62)}px "Noto Nastaliq Urdu", "Geeza Pro", "Al Nile", Arial, sans-serif`;
    g.fillText(ur, w * 0.95, h * 0.5);
  }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4;
  return t;
}
let _stripeTex = null, _plainTex = null;
const stripeMat = () => (_stripeTex ||= bend(new THREE.MeshStandardMaterial({ map: textTex('MOTORWAY POLICE', 'موٹروے پولیس', 1024, 80, '#1d4fa8', '#ffffff'), roughness: 0.45, metalness: 0.1, polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -3 }), null, 'pol_text'));
const rearMat = () => (_plainTex ||= bend(new THREE.MeshStandardMaterial({ map: textTex('POLICE', 'پولیس', 512, 80, '#1d4fa8', '#ffffff'), roughness: 0.45, metalness: 0.1, polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -3 }), null, 'pol_text'));

// ------------------------------------------------------------------ assets (loaded lazily, once)
const loader = new GLTFLoader();
loader.setMeshoptDecoder(MeshoptDecoder);
const cache = new Map();
const load = (url) => {
  if (!cache.has(url)) cache.set(url, loader.loadAsync(url).catch(() => null));
  return cache.get(url);
};
// normalised prop: origin on the ground in the middle, scaled to a real size. opts: { h } height or { len } longest side
async function loadProp(file, opts) {
  const g = await load('/models/places/' + file);
  if (!g) return null;
  const root = new THREE.Group();
  const inner = g.scene;
  inner.traverse((o) => {
    if (o.isMesh) {
      const ms = Array.isArray(o.material) ? o.material : [o.material];
      for (const m of ms) bend(m, null, 'polprop');
    }
  });
  const box = new THREE.Box3().setFromObject(inner);
  const size = box.getSize(new THREE.Vector3());
  const k = opts.h ? opts.h / size.y : opts.len / Math.max(size.x, size.z);
  inner.scale.setScalar(k);
  box.setFromObject(inner);
  const c = box.getCenter(new THREE.Vector3());
  inner.position.set(-c.x, -box.min.y, -c.z);
  root.add(inner);
  if (opts.alongX && size.z > size.x) {
    root.rotation.y = Math.PI / 2;
    const w = new THREE.Group();
    w.add(root);
    return w;
  }
  return root;
}

// [police] local person loader - replace with people.js on merge: createPerson({ kind, clip, seed }) -> Object3D with update(dt)
async function createPerson({ kind = 'police_officer', clip = 'stand_idle' } = {}) {
  const g = await load(`/models/people/${kind}.glb`);
  if (!g) return null;
  if (!g.__bent) {
    g.__bent = true;
    g.scene.traverse((o) => {
      if (o.isMesh) for (const m of Array.isArray(o.material) ? o.material : [o.material]) bend(m, null, 'polman');
      if (o.isMesh) o.frustumCulled = false;
    });
  }
  const obj = cloneSkinned(g.scene);
  const root = new THREE.Group();
  root.add(obj);
  const mixer = new THREE.AnimationMixer(obj);
  const actions = {};
  for (const a of g.animations) actions[a.name] = mixer.clipAction(a);
  let cur = null;
  root.play = (name) => {
    const a = actions[name] || actions.stand_idle || Object.values(actions)[0];
    if (!a || a === cur) return;
    a.reset().play();
    if (cur) a.crossFadeFrom(cur, 0.25, false);
    cur = a;
    root.clip = name;
  };
  root.mixer = mixer; // [cine] stride speed (timeScale) for the brisk walk
  root.play(clip);
  mixer.update(Math.random() * 2);
  root.update = (dt) => mixer.update(dt);
  root.hand = obj.getObjectByName('RightHand') || obj.getObjectByName('mixamorigRightHand');
  return root;
}

// [police2] blue motorway board: camera pictogram + 'SPEED CAMERA' + Urdu
let _camBoard = null;
function camBoardTex() {
  if (_camBoard) return _camBoard;
  const c = document.createElement('canvas');
  c.width = 512;
  c.height = 372;
  const g = c.getContext('2d');
  g.fillStyle = '#0b4f96';
  g.fillRect(0, 0, 512, 372);
  g.strokeStyle = '#fff';
  g.lineWidth = 10;
  g.strokeRect(12, 12, 488, 348);
  g.fillStyle = '#fff';
  g.fillRect(186, 60, 140, 86); // camera body
  g.beginPath(); g.arc(256, 103, 30, 0, Math.PI * 2); g.fillStyle = '#0b4f96'; g.fill();
  g.beginPath(); g.arc(256, 103, 18, 0, Math.PI * 2); g.fillStyle = '#fff'; g.fill();
  g.fillRect(206, 44, 40, 18);
  g.fillStyle = '#fff';
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.font = 'bold 54px system-ui, Arial, sans-serif';
  g.fillText('SPEED CAMERA', 256, 214);
  g.font = "normal 44px 'Noto Nastaliq Urdu', 'Geeza Pro', serif";
  g.fillText('سپیڈ کیمرہ', 256, 296);
  _camBoard = new THREE.CanvasTexture(c);
  _camBoard.colorSpace = THREE.SRGBColorSpace;
  return _camBoard;
}

// ------------------------------------------------------------------ police car (real Corolla GLB + original livery)
function makeCar(opts = {}) {
  const v = makeVehicle('corolla', 0xf4f4f4);
  const { w, l, h } = v;
  const lv = new THREE.Group();
  const sideX = w / 2 + 0.004;
  for (const s of [-1, 1]) {
    const band = new THREE.Mesh(new THREE.PlaneGeometry(2.45, 0.2), stripeMat());
    band.position.set(s * sideX, h * 0.5, -0.05);
    band.rotation.y = s * Math.PI / 2;
    const line = new THREE.Mesh(new THREE.PlaneGeometry(2.45, 0.035), M.yellow);
    line.position.set(s * sideX, h * 0.5 - 0.14, -0.05);
    line.rotation.y = s * Math.PI / 2;
    lv.add(band, line);
  }
  const rear = new THREE.Mesh(new THREE.PlaneGeometry(0.95, 0.15), rearMat());
  rear.position.set(0, h * 0.5 + 0.02, l / 2 + 0.004);
  rear.rotation.y = Math.PI;
  lv.add(rear);
  // roof light bar
  const bar = new THREE.Group();
  bar.position.set(0, h + 0.0, -0.1);
  const base = new THREE.Mesh(new THREE.BoxGeometry(1.0, 0.06, 0.3), M.black);
  base.position.y = 0.03;
  const lensR = new THREE.Mesh(new THREE.BoxGeometry(0.46, 0.1, 0.26), M.redOn);
  const lensB = new THREE.Mesh(new THREE.BoxGeometry(0.46, 0.1, 0.26), M.blueOn);
  lensR.position.set(0.25, 0.1, 0);
  lensB.position.set(-0.25, 0.1, 0);
  bar.add(base, lensR, lensB);
  lv.add(bar);
  v.model.add(lv);
  const car = { view: v, root: v.root, hw: w / 2, hl: l / 2, lensR, lensB, bar, barY: h + 0.1, x: 0, z: 0, yaw: 0, vx: 0, speed: 0, role: 'tail', on: !!opts.on, ph: Math.random() * 6, ramCd: 0, vmax: 50, k: 0, side: 1, off: 0 };
  return car;
}

// ------------------------------------------------------------------ the Police system
export class Police {
  // deps: { scene, glow, effects, sound, hud, UI, traffic, S, profile, crash(car, impact, side), payFine(rs) -> paid }
  constructor(d) {
    this.d = d;
    this.S = d.S;
    this.enabled = policeEnabled();
    this.speedLimit = defaultLimit;
    this.group = new THREE.Group();
    d.scene.add(this.group);
    this.cars = [];
    this.posts = [];
    this.blocks = [];
    this.spikes = [];
    this.heli = null;
    this.running = false;
    this.holdInput = null;
    this.t = 0;
    this.resetState();
    this.mount();
    this.props = {};
    this._propsLoading = null;
  }

  resetState() {
    const S = this.S;
    S.wanted = S.wanted || { stars: 0, seen: false };
    S.wanted.stars = 0;
    S.wanted.seen = false;
    this.stars = 0;
    this.unseenT = 0;
    this.heatT = 0;
    this.chaseT = 0;
    this.bustT = 0;
    this.crashBustT = -1;
    this.patrolT = 25;
    this.blockT = 0;
    this.offences = [];
    this.holdUntil = 0;
    this.holdInput = null;
    this.tyres = 0;
    this.maxStars = 0;
    this.stat = { fines: 0, busts: 0, escapes: 0, maxStars: 0, list: [] };
    this.lastHit = -9;
    this.blinkT = 0;
    this.pull = null; // [police2] the pull-over sequence in progress
  }

  // ---------------------------------------------------------------- DOM: wanted badges, busted card, lobby toggle
  mount() {
    const left = $('hud-left');
    if (left && !$('wanted')) {
      const w = document.createElement('div');
      w.id = 'wanted';
      w.className = 'off';
      w.innerHTML = '<small>WANTED <span class="ur">مطلوب</span></small><div class="badges">' +
        Array.from({ length: 5 }, () => '<svg viewBox="0 0 24 28"><path d="M12 1 2 5v8c0 7 4.5 11.5 10 14 5.5-2.500 10-7 10-14V5z"/><path class="st" d="m12 8 1.700 3.600 3.900.4-2.900 2.600.9 3.800L12 16.400 8.400 18.400l.9-3.800-2.900-2.600 3.900-.4z"/></svg>').join('') +
        '</div><div class="note"></div>';
      left.appendChild(w);
      this.elW = w;
      this.elBadges = [...w.querySelectorAll('svg')];
      this.elNote = w.querySelector('.note');
    }
    if (!$('busted')) {
      const b = document.createElement('div');
      b.id = 'busted';
      b.className = 'hidden';
      document.body.appendChild(b);
    }
    // lobby toggle (per client)
    const host = $('host-note');
    if (host && !$('set-police')) {
      const row = document.createElement('label');
      row.className = 'police-toggle';
      row.innerHTML = 'Police (your game only) <button id="set-police" type="button"></button>';
      host.parentNode.insertBefore(row, host);
      const btn = row.querySelector('button');
      const sync = () => {
        btn.textContent = this.enabled ? 'On' : 'Off';
        btn.classList.toggle('on', this.enabled);
      };
      btn.addEventListener('click', () => {
        this.enabled = !this.enabled;
        setPoliceEnabled(this.enabled);
        sync();
      });
      sync();
      row.title = 'Motorway Police chase you for speeding and crashes. Only affects your own game.';
    }
  }

  say(en, ur, kind = '') {
    if (this.pull) return this.sub(en, ur, 'OFFICER'); // [cine] spoken line in the cutscene
    this.d.sound.radio();
    this.d.UI.toast(`RADIO  ${Math.random() < 0.35 && ur ? ur : en}`, kind || 'police');
  }

  // ---------------------------------------------------------------- race lifecycle
  begin(route) {
    this.end();
    this.resetState();
    this.route = route;
    this.running = this.enabled;
    if (!this.running) return;
    this.ensureProps();
    for (const km of POLICE_POSTS) {
      if (km < route.from + 0.15 || km > route.to - 0.3) continue;
      this.addPost(kmToZ(km));
    }
    this.cams = [];
    for (const km of SPEED_CAMS) if (km > route.from + 1 && km < route.to - 0.5) this.addCam(kmToZ(km)); // [police2]
  }

  // [police2] a fixed speed camera on the left verge: galvanised pole, arm, camera housing with a flash lens,
  // plus a blue 'SPEED CAMERA' warning board 0.5 km (50 game m) before it
  addCam(z) {
    const g = new THREE.Group();
    const galv = M.galv || (M.galv = bend(new THREE.MeshStandardMaterial({ color: 0x9aa0a6, roughness: 0.45, metalness: 0.6 }), null, 'pol_galv'));
    const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.09, 0.11, 5.6, 10), galv);
    pole.position.set(-18.6, 2.8, z);
    const arm = new THREE.Mesh(new THREE.BoxGeometry(1.6, 0.1, 0.1), galv);
    arm.position.set(-17.9, 5.5, z);
    const box = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.34, 0.62), M.camBody || (M.camBody = bend(new THREE.MeshStandardMaterial({ color: 0xe8e8e2, roughness: 0.4 }), null, 'pol_cam')));
    box.position.set(-17.2, 5.2, z - 0.1);
    box.rotation.y = -0.12;
    const hood = new THREE.Mesh(new THREE.BoxGeometry(0.46, 0.05, 0.3), M.black);
    hood.position.set(-17.2, 5.39, z - 0.42);
    const flashMat = bend(new THREE.MeshBasicMaterial({ color: 0x3a3a3a }), null, 'pol_flash');
    const lens = new THREE.Mesh(new THREE.BoxGeometry(0.3, 0.2, 0.02), flashMat);
    lens.position.set(-17.18, 5.2, z - 0.42);
    g.add(pole, arm, box, hood, lens);
    // warning board
    const tex = camBoardTex();
    const board = new THREE.Mesh(new THREE.PlaneGeometry(2.2, 1.6), bend(new THREE.MeshBasicMaterial({ map: tex }), null, 'pol_board'));
    board.position.set(-19.2, 2.9, z + 50);
    const post = new THREE.Mesh(new THREE.BoxGeometry(0.1, 2.3, 0.1), galv);
    post.position.set(-19.2, 1.15, z + 50.05);
    g.add(board, post);
    g.traverse((o) => (o.frustumCulled = false));
    this.group.add(g);
    this.cams.push({ z, g, flashMat, fired: false, flashT: 0, vis: true });
  }

  // [police2] passing a camera: over the limit + 10 km/h -> flash, offence, and the nearest patrol is sent
  camCheck(dt, p, km) {
    for (const c of this.cams || []) {
      const dz = c.z - p.z;
      const vis = dz < 900 && dz > -300;
      if (c.vis !== vis) c.g.visible = c.vis = vis;
      if (c.flashT > 0) {
        c.flashT -= dt;
        c.flashMat.color.setHex(c.flashT > 0 ? 0xffffff : 0x3a3a3a);
      }
      if (c.fired || dz < -2 || dz > 2.5 || p.crashed) continue;
      c.fired = true;
      const kmh = p.speed * 3.6, lim = this.speedLimit(km), over = kmh - lim;
      if (over <= 10 || this.t < GRACE || this.pull) continue;
      c.flashT = 0.18;
      this.d.hud.doFlash('rgba(255,255,255,0.85)');
      this.d.sound.camera?.();
      this.d.hud.popup(`SPEED CAMERA: ${Math.round(kmh)} in ${lim}`, 'bad');
      this.offence('speed', `Overspeeding ${Math.round(kmh)} km/h in a ${lim} zone (camera)`, `تیز رفتاری ${Math.round(kmh)}`, speedFine(over));
      this.raise(over > 45 ? 2 : 1, `Camera at km ${Math.round(km)}: ${Math.round(kmh)} in a ${lim}. Nearest unit, stop that vehicle.`);
    }
  }

  async ensureProps() {
    if (this._propsLoading) return this._propsLoading;
    this._propsLoading = (async () => {
      const [cone, jersey, panel, lamp] = await Promise.all([
        loadProp('traffic_cone.glb', { h: 0.72 }), loadProp('jersey_barrier.glb', { len: 3.2, alongX: true }),
        loadProp('barricade_panel.glb', { len: 1.7 }), loadProp('barricade_lamp.glb', { h: 1.0 }),
      ]);
      this.props = { cone, jersey, panel, lamp };
    })();
    return this._propsLoading;
  }

  end() {
    for (const c of this.cars) this.group.remove(c.root);
    this.cars.length = 0;
    for (const p of this.posts) this.group.remove(p.grp);
    this.posts.length = 0;
    for (const b of this.blocks) this.group.remove(b.grp);
    this.blocks.length = 0;
    for (const c of this.cams || []) this.group.remove(c.g); // [police2]
    this.cams = [];
    if (this.pull?.officer) this.group.remove(this.pull.officer);
    this.pull = null;
    if (this.cineEl) this.cine(false); // [cine]
    this.spikes.length = 0;
    if (this.heli) this.group.remove(this.heli.grp);
    this.heli = null;
    this.restoreTyres();
    this.holdInput = null;
    this.running = false;
    if (this.elW) this.elW.className = 'off';
    $('busted')?.classList.add('hidden');
    this.d.sound.siren(0, 0);
    this.d.sound.heli(0, 0);
  }

  // ---------------------------------------------------------------- radar posts
  async addPost(z) {
    const post = { z, fired: false, warned: false, car: makeCar(), grp: new THREE.Group(), officer: null, vis: true };
    const c = post.car;
    c.x = -15.8;
    c.z = z + 3;
    c.yaw = 0.18;
    c.root.position.set(c.x, 0, c.z);
    c.root.rotation.y = c.yaw;
    post.grp.add(c.root);
    this.group.add(post.grp);
    this.posts.push(post);
    const o = await createPerson({ kind: 'police_officer' });
    if (o && this.posts.includes(post)) {
      o.position.set(-14.3, 0, z - 4.5);
      o.rotation.y = -Math.PI / 2 - 0.35;
      post.officer = o;
      post.grp.add(o);
      if (o.hand) {
        const gun = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.1, 0.24), M.black);
        gun.position.set(0, 0.02, -0.12);
        const eye = new THREE.Mesh(new THREE.BoxGeometry(0.04, 0.04, 0.02), M.amber);
        eye.position.set(0, 0.03, -0.25);
        o.hand.add(gun, eye);
        gun.scale.setScalar(1 / (o.hand.getWorldScale(new THREE.Vector3()).x || 1));
      }
    }
  }

  // ---------------------------------------------------------------- wanted level
  raise(n, why) {
    const was = this.stars;
    if (n <= was) {
      this.unseenT = 0;
      return;
    }
    this.stars = Math.min(5, n);
    this.S.wanted.stars = this.stars;
    this.maxStars = Math.max(this.maxStars, this.stars);
    this.heatT = 0;
    this.unseenT = 0;
    this.blinkT = 0;
    this.d.hud.popup(`WANTED LEVEL ${this.stars}`, 'bad');
    this.d.hud.doFlash('rgba(40,80,255,0.35)');
    if (was === 0) {
      this.chaseT = 0;
      this.say('Control, speeding vehicle on the M-2. All units, pursuit!', 'کنٹرول، ایم ٹو پر تیز رفتار گاڑی۔ تمام یونٹ تعاقب کریں!');
    } else if (ROADBLOCKS && this.stars >= 4 && was < 4) this.say('Suspect is not stopping. Set up a roadblock ahead!', 'ملزم نہیں رک رہا۔ آگے ناکہ لگاؤ!');
    else if (this.stars === 3) this.say('Unit 7: Box him in. Gently, he is someone\'s uncle.', 'یونٹ 7: اسے گھیر لو، آرام سے۔');
    else this.say(why || 'Unit 4: Sir, please pull over. Your chai is getting cold.', 'جناب، گاڑی روکیں، چائے ٹھنڈی ہو رہی ہے۔');
    if (this.stars === 5 && !this.heli) this.spawnHeli();
  }

  offence(key, en, ur, rs) {
    const o = this.offences.find((x) => x.key === key);
    if (o) o.rs = Math.max(o.rs, rs);
    else this.offences.push({ key, en, ur, rs });
  }

  clear(why) {
    const was = this.stars;
    this.stars = 0;
    this.S.wanted.stars = 0;
    this.S.wanted.seen = false;
    this.offences.length = 0;
    this.unseenT = this.chaseT = this.heatT = this.bustT = 0;
    for (const c of this.cars) if (c.role !== 'post') c.role = 'leave';
    for (const b of this.blocks) b.done = true;
    if (this.heli) this.heli.leave = true;
    if (was && why === 'escape') {
      this.stat.escapes++;
      this.d.hud.bigText('ESCAPED!', 'You lost the Motorway Police', 'finish', 2.4);
      this.say('Lost visual on the suspect. Resume patrol.', 'ملزم نظروں سے اوجھل۔ گشت دوبارہ شروع کریں۔');
      this.d.sound.bonus?.();
    }
  }

  // ---------------------------------------------------------------- spawning
  spawnChaser(p, role, k) {
    const c = makeCar({ on: true });
    c.role = role;
    c.k = k;
    c.side = Math.random() < 0.5 ? -1 : 1;
    c.vmax = VMAX[this.stars] + rnd(-2, 2);
    c.chase = true;
    c.on = true;
    const ahead = role === 'block';
    c.z = ahead ? p.z - 260 : p.z + rnd(90, 140);
    c.x = LANE_X[Math.floor(Math.random() * 3)];
    c.speed = ahead ? Math.max(20, p.speed * 0.8) : Math.max(p.speed, 30) + 4;
    c.root.position.set(c.x, 0, c.z);
    this.group.add(c.root);
    this.cars.push(c);
    return c;
  }

  spawnHeli() {
    const g = new THREE.Group();
    const body = new THREE.Mesh(new THREE.SphereGeometry(1, 14, 10), M.heli);
    body.scale.set(1.1, 1.05, 2.3);
    const stripe = new THREE.Mesh(new THREE.BoxGeometry(2.25, 0.18, 3.2), M.heliW);
    stripe.position.set(0, -0.1, 0.2);
    const glass = new THREE.Mesh(new THREE.SphereGeometry(0.85, 12, 8), M.glassH);
    glass.scale.set(1.12, 0.9, 1.4);
    glass.position.set(0, 0.25, -1.15);
    const boom = new THREE.Mesh(new THREE.CylinderGeometry(0.16, 0.3, 4.6, 8), M.heli);
    boom.rotation.x = Math.PI / 2;
    boom.position.set(0, 0.35, 4.3);
    const fin = new THREE.Mesh(new THREE.BoxGeometry(0.1, 1.2, 0.9), M.heli);
    fin.position.set(0, 0.85, 6.4);
    const mast = new THREE.Mesh(new THREE.CylinderGeometry(0.1, 0.1, 0.5, 6), M.black);
    mast.position.y = 1.15;
    const rotor = new THREE.Group();
    rotor.position.y = 1.4;
    for (let i = 0; i < 2; i++) {
      const bl = new THREE.Mesh(new THREE.BoxGeometry(9.6, 0.04, 0.3), M.black);
      bl.rotation.y = (i * Math.PI) / 2;
      rotor.add(bl);
    }
    const disc = new THREE.Mesh(new THREE.CircleGeometry(4.8, 24), M.rotor);
    disc.rotation.x = -Math.PI / 2;
    rotor.add(disc);
    const tail = new THREE.Mesh(new THREE.BoxGeometry(0.05, 1.5, 0.12), M.black);
    tail.position.set(0.25, 0.85, 6.4);
    const lamp = new THREE.Mesh(new THREE.CylinderGeometry(0.22, 0.3, 0.3, 8), M.black);
    lamp.position.set(0, -1.05, -1.2);
    const beam = new THREE.Mesh(new THREE.ConeGeometry(1, 1, 16, 1, true), M.beam);
    beam.geometry.translate(0, -0.5, 0); // apex at origin, opens downwards
    beam.frustumCulled = false;
    g.add(body, stripe, glass, boom, fin, mast, rotor, tail, lamp);
    this.group.add(g, beam);
    this.heli = { grp: g, rotor, beam, tail, x: -8, z: this.S.player ? this.S.player.z - 30 : 0, y: 22, leave: false, t: 0, hz: 0 };
    this.heli.beamGrp = beam;
    this.say('Air unit overhead. We have eyes on him.', 'ہیلی کاپٹر سر پر ہے، ملزم نظر میں ہے۔');
  }

  async spawnRoadblock(p) {
    await this.ensureProps();
    if (!this.running) return;
    const z = p.z - 700;
    if (z < (this.S.endZ ?? -1e9) + 120) return;
    const grp = new THREE.Group();
    const gap = Math.floor(Math.random() * 3);
    const b = { z, grp, cars: [], solids: [], done: false, gap, officers: [] };
    const addProp = (prop, x, zz, yaw = 0, s = 1) => {
      if (!prop) return null;
      const o = prop.clone(true);
      o.position.set(x, 0, zz);
      o.rotation.y = yaw;
      o.scale.setScalar(s);
      grp.add(o);
      return o;
    };
    for (let L = 0; L < 3; L++) {
      if (L === gap) continue;
      const c = makeCar({ on: true });
      c.x = LANE_X[L] + (L === 0 ? -0.3 : 0.3);
      c.z = z;
      c.yaw = L === 0 ? 0.62 : -0.62;
      c.root.position.set(c.x, 0, c.z);
      c.root.rotation.y = c.yaw;
      c.static = true;
      c.role = 'block-static';
      c.hw2 = 1.55; // angled footprint
      c.hl2 = 1.95;
      grp.add(c.root);
      b.cars.push(c);
      // a jersey barrier in front of each blocked lane
      addProp(this.props.jersey, LANE_X[L], z + 4.8, 0);
      b.solids.push({ x: LANE_X[L], z: z + 4.8, hw: 1.7, hl: 0.5 });
    }
    // cones funnelling the traffic into the open lane
    const gx = LANE_X[gap];
    for (let i = 0; i < 9; i++) {
      for (const s of [-1, 1]) addProp(this.props.cone, gx + s * (1.9 + i * 0.05), z + 6 + i * 4.2, 0, 1);
    }
    addProp(this.props.panel, LANE_X[Math.min(2, gap + 1) === gap ? 0 : Math.min(2, gap + 1)] + 0, z + 16, 0, 1.1);
    addProp(this.props.lamp, gx - 2.2, z + 12, 0, 1);
    addProp(this.props.lamp, gx + 2.2, z + 12, 0, 1);
    // spike strip in the open lane
    const sp = new THREE.Group();
    const bs = new THREE.Mesh(new THREE.BoxGeometry(3.4, 0.04, 0.5), M.spikeBase);
    bs.position.y = 0.03;
    sp.add(bs);
    const sg = new THREE.ConeGeometry(0.035, 0.12, 5);
    for (let i = 0; i < 28; i++) for (let j = 0; j < 2; j++) {
      const s = new THREE.Mesh(sg, M.spike);
      s.position.set(-1.6 + i * 0.12, 0.1, -0.1 + j * 0.2);
      sp.add(s);
    }
    sp.position.set(gx, 0, z + 2.5);
    grp.add(sp);
    const strip = { x: gx, z: z + 2.5, hw: 1.7, hl: 0.45, hit: false, block: b };
    this.spikes.push(strip);
    b.strip = strip;
    // officers on the shoulder side and the median side
    for (const [x, zz] of [[-14.2, z + 1], [-2.9, z - 1]]) {
      createPerson({ kind: 'police_officer' }).then((o) => {
        if (!o || b.done) return;
        o.position.set(x, 0, zz);
        o.rotation.y = x < -8 ? -Math.PI / 2 : Math.PI / 2;
        grp.add(o);
        b.officers.push(o);
      });
    }
    this.group.add(grp);
    this.blocks.push(b);
    this.say('Roadblock is up. Spike strip deployed in the open lane.', 'ناکہ لگ گیا ہے، کھلی لین میں کیلوں والی پٹی بچھا دی گئی ہے۔');
    this.d.hud.warning('ROADBLOCK AHEAD', 3);
  }

  // ---------------------------------------------------------------- tyres
  burst(p) {
    if (this.tyres) return;
    this.tyres = 1;
    this.tyreOrig = { h: p.spec.handling, t: p.spec.top, a: p.spec.accel };
    p.spec.handling *= 0.55;
    p.spec.top *= 0.72;
    p.spec.accel *= 0.7;
    this.d.sound.hiss(1);
    this.d.hud.popup('TYRES BURST!', 'bad');
    this.d.effects.shake = Math.max(this.d.effects.shake, 0.5);
    this.d.effects.sparkBurst(p.x, 0.15, p.z, 24, 0, -p.speed * 0.4, 3);
    this.d.hud.warning('Spike strip! Handling is wrecked', 3);
    this.say('Spikes got him! Left rear and right front.', 'کیل لگ گئے! اب یہ زیادہ دور نہیں جائے گا۔');
  }
  restoreTyres() {
    const p = this.S.player;
    if (this.tyres && p && this.tyreOrig) {
      p.spec.handling = this.tyreOrig.h;
      p.spec.top = this.tyreOrig.t;
      p.spec.accel = this.tyreOrig.a;
    }
    this.tyres = 0;
  }

  // ---------------------------------------------------------------- hooks from main.js
  // the player crashed into something (called by main.js crash())
  onPlayerCrash(o) {
    if (!this.running || this.t < GRACE) return;
    if (o && (o.kind === 'dog')) return;
    if (this.stars > 0) {
      this.crashBustT = 0.9;
    } else if (o && (o.kind === 'car' || o.kind === 'cart' || o.kind === 'wreck')) {
      this.offence('reckless', 'Reckless driving', 'لاپرواہ ڈرائیونگ', 5000);
      this.raise(2, 'Control: reckless driver, vehicle down on the motorway. Units respond.');
    }
  }

  hitPolice(p, c) {
    if (this.t - this.lastHit < 4) return;
    this.lastHit = this.t;
    this.offence('police', 'Collision with a police vehicle', 'پولیس گاڑی سے ٹکراؤ', 8000);
    this.raise(Math.max(3, this.stars + 1), 'Suspect struck a patrol car! Escalating.');
    if (this.stars > 0) this.heatT = 0;
  }

  // ---------------------------------------------------------------- per-frame
  update(dt, p, raceT) {
    if (!this.running || !p) return;
    this.t += dt;
    const S = this.S, d = this.d;
    const km = zToKm(p.z);
    if (S.finished && this.stars) this.clear('finish');
    const camZ = d.camera.position.z;
    this.camZ = camZ;
    this.camCheck(dt, p, km); // [police2]
    if (this.pull) this.stepPull(dt, p); // [police2]
    // radar posts
    for (const post of this.posts) {
      const dz = post.z - p.z; // >0 : still ahead of the player (z decreases forward)
      const vis = dz < 900 && dz > -300;
      if (post.vis !== vis) post.grp.visible = post.vis = vis;
      if (vis && post.officer) post.officer.update(dt);
      if (!post.warned && dz < 650 && dz > 0) {
        post.warned = true;
        if (p.speed * 3.6 > this.speedLimit(km) + 5) d.hud.warning('Police radar ahead. Keep to the limit.', 3);
      }
      if (!post.fired && dz < 0 && dz > -40) {
        post.fired = true;
        this.radar(p, post, km, raceT);
      }
    }
    // patrols (cars that cruise and notice speeding)
    if (this.stars === 0 && this.t > GRACE) {
      this.patrolT -= dt;
      if (this.patrolT <= 0 && !this.cars.some((c) => c.role === 'patrol' || c.chase)) {
        this.patrolT = rnd(35, 70);
        const c = makeCar();
        c.role = 'patrol';
        c.z = p.z - rnd(380, 520);
        c.x = LANE_X[Math.random() < 0.7 ? 0 : 1];
        c.speed = c.vmax = rnd(26, 29);
        if (c.z > (S.endZ ?? -1e9) + 200) {
          c.root.position.set(c.x, 0, c.z);
          this.group.add(c.root);
          this.cars.push(c);
        }
      }
    }
    const over = p.speed * 3.6 - this.speedLimit(km);
    // chase management
    if (this.stars > 0) this.chase(dt, p, raceT);
    // step all cars
    for (const c of this.cars) this.stepCar(c, dt, p);
    // patrol notices speeding player within sight
    if (this.stars === 0 && this.t > GRACE && over > 20 && !p.crashed) {
      for (const c of this.cars) {
        if (c.role !== 'patrol') continue;
        const dist = Math.abs(c.z - p.z);
        if (dist < this.sight() * 0.5 && Math.abs(c.x - p.x) < 14) {
          this.offence('speed', `Overspeeding ${Math.round(p.speed * 3.6)} km/h`, 'تیز رفتاری', 2500 + Math.max(0, over - 20) * 60);
          this.raise(over > 55 ? 2 : 1, 'Unit 2: Overspeeding Corolla spotted. Lights and sirens!');
          c.role = 'tail';
          c.chase = true;
          c.on = true;
          c.vmax = VMAX[Math.max(1, this.stars)];
          break;
        }
      }
    }
    // contact with player, spike strips, roadblock solids
    this.contacts(dt, p);
    // roadblocks
    for (const b of this.blocks) {
      if (!b.done && p.z < b.z - 40) b.done = true;
      if (b.done && (b.z > p.z + 300 || p.z < b.z - 120)) {
        this.group.remove(b.grp);
        for (const s of b.strip ? [b.strip] : []) this.spikes.splice(this.spikes.indexOf(s), 1);
        b.gone = true;
      } else for (const o of b.officers) o.update(dt);
    }
    this.blocks = this.blocks.filter((b) => !b.gone);
    if (ROADBLOCKS && this.stars >= 4 && !p.crashed && this.t > this.blockT && !this.blocks.some((b) => !b.done && b.z < p.z)) {
      this.blockT = this.t + 30;
      this.spawnRoadblock(p);
    }
    this.hideTrafficInBlocks();
    // bust conditions
    this.bust(dt, p);
    // heli
    if (this.heli) this.stepHeli(dt, p);
    // tyres wear off after the heat is gone
    if (this.tyres && this.stars === 0) {
      this.tyres += dt;
      if (this.tyres > 7) {
        this.restoreTyres();
        d.UI.toast('Spare tyres fitted. Good as new.');
      }
    }
    if (this.tyres && !p.crashed) p.vx += Math.sin(this.t * 7.3) * dt * 7 * Math.min(1, p.speed / 25);
    // blink + clean-up of cars that left
    this.cars = this.cars.filter((c) => {
      const gone = c.gone || (c.role === 'leave' && (c.speed < 0.5 && c.leaveT > 5 || c.z > p.z + 350)) || (c.role === 'patrol' && (c.z > p.z + 500 || c.z < p.z - 1100));
      if (gone) this.group.remove(c.root);
      else rollWheels(c.view, c.speed || 0, dt, Math.max(-0.45, Math.min(0.45, (c.yaw || 0) * 2.2))); // [wheels]
      return !gone;
    });
    this.updateHud(dt);
    this.updateAudio(p);
    this.sirenT = (this.sirenT || 0) + dt;
  }

  sight() {
    const w = WEATHER[this.S.weather] || WEATHER.day;
    return clamp(w.far * 0.4, 45, 190);
  }

  radar(p, post, km, raceT) {
    const kmh = p.speed * 3.6, lim = this.speedLimit(km), over = kmh - lim;
    const d = this.d;
    if (over > 12 && !p.crashed && this.t > GRACE) {
      d.hud.popup(`RADAR: ${Math.round(kmh)} in ${lim}`, 'bad');
      d.hud.doFlash('rgba(255,255,255,0.7)');
      this.offence('speed', `Overspeeding ${Math.round(kmh)} km/h in a ${lim} zone`, `تیز رفتاری ${Math.round(kmh)}`, speedFine(over));
      this.raise(over > 45 ? 2 : 1, `Radar post: ${Math.round(kmh)} km/h in a ${lim} zone. Unit, go go go!`);
      if (post.officer) post.officer.play('wave');
      // the post car pulls out and joins the chase (only if no unit is already on you: one police car at a time)
      if (post.car && !this.cars.some((c) => c.chase && c.role !== 'leave')) {
        this.group.remove(post.car.root);
        this.group.add(post.car.root);
        const c = post.car;
        post.grp.remove(c.root);
        c.root.position.set(c.x, 0, c.z);
        c.role = 'tail';
        c.k = 1;
        c.chase = true;
        c.on = true;
        c.vmax = VMAX[this.stars];
        c.speed = 0;
        this.cars.push(c);
        post.car = null;
      }
    } else if (post.officer && !p.crashed) {
      post.officer.play('wave');
      if (over < 5) d.hud.popup('Thank you, sir!', 'good');
    }
  }

  chase(dt, p, raceT) {
    const S = this.S;
    this.chaseT += dt;
    this.heatT += dt;
    // heat: a long chase slowly adds stars (up to 3 by time alone)
    if (this.heatT > 28 && this.stars < 3 && S.wanted.seen) {
      this.heatT = 0;
      this.offence('evade', 'Failing to stop for police', 'پولیس کے اشارے پر نہ رکنا', 4000);
      this.raise(this.stars + 1);
    }
    // keep enough chasers
    const want = NCARS[this.stars];
    let have = this.cars.filter((c) => c.chase && c.role !== 'leave').length;
    const used = new Set(this.cars.filter((c) => c.chase && c.role !== 'leave').map((c) => c.k));
    if (have < want && this.t > (this._spawnAt || 0)) {
      this._spawnAt = this.t + 1.2;
      let k = 0;
      while (used.has(k)) k++;
      this.spawnChaser(p, ROLES[k % ROLES.length] || 'tail', k);
    }
    // sight: any chaser close enough
    const sight = this.sight() * (this.heli ? 3 : 1);
    let seen = false;
    for (const c of this.cars) if (c.chase && c.role !== 'leave' && Math.abs(c.z - p.z) < sight) seen = true;
    if (this.heli && !this.heli.leave) seen = true;
    S.wanted.seen = seen;
    if (seen) this.unseenT = 0;
    else {
      this.unseenT += dt;
      const need = 8 + this.stars * 1.5;
      if (this.unseenT > need - 3.5) this.blinkT = this.unseenT;
      if (this.unseenT > need) this.clear('escape');
    }
  }

  trafficLimit(c) {
    let lim = 1e9, push = 0;
    for (const a of this.d.traffic.views.values()) {
      const dz = c.z - a.z; // >0 : a is ahead
      const dx = Math.abs(a.x - c.x);
      if (dz > 0 && dz < 40 && dx < a.hw + c.hw + 0.4) lim = Math.min(lim, a.speed + Math.max(0, dz - a.hl - c.hl - 5) * 0.7);
      if (Math.abs(dz) < c.hl + a.hl + 3.5 && dx < a.hw + c.hw + 0.5) push += Math.sign(c.x - a.x || 1) * 2.6;
    }
    return { lim, push };
  }

  stepCar(c, dt, p) {
    const hw = c.hw;
    let tz = p.z, tx = p.x, want = c.speed;
    const S = this.S;
    c.ramCd -= dt;
    c.leaveT = (c.leaveT || 0) + (c.role === 'leave' ? dt : 0);
    switch (c.role) {
      case 'patrol':
        want = c.vmax;
        tx = c.x;
        break;
      case 'leave':
        want = 0;
        tx = -15.4;
        break;
      case 'block-static':
      case 'pull': // [police2] driven by stepPull
        return;
      case 'block': {
        const gap = p.z - c.z; // >0 when ahead of the player
        tx = p.x * 0.85 + c.x * 0.15;
        want = gap > 52 ? p.speed * 0.92 : Math.max(9, p.speed * 0.9 - (52 - gap) * 0.8);
        if (gap < -4) {
          c.role = 'tail';
          c.vmax += 2;
        }
        break;
      }
      case 'flank':
      case 'ram': {
        const ram = this.stars >= 3 && c.role === 'ram';
        const along = Math.abs(c.z - p.z) < 5;
        const off = ram && along ? p.hw + hw - 0.12 : p.hw + hw + 2.3;
        c.side = p.x + c.side * off > PLAYER_MAX_X - 0.5 ? -1 : p.x + c.side * off < PLAYER_MIN_X + 0.5 ? 1 : c.side;
        tx = p.x + c.side * off;
        tz = p.z + 0.5;
        want = p.speed + clamp((c.z - tz) * 0.6, -14, 24);
        break;
      }
      default: {
        // tail: sit just behind the bumper, in the player's lane
        // (the chase camera sits ~7 m behind the player, so the first tail rides close enough to be seen)
        tz = p.z + 6.5 + c.k * 8;
        want = p.speed + clamp((c.z - tz) * 0.55, -14, 24);
        tx = p.x + (c.k % 2 ? -1 : 1) * 1.7;
      }
    }
    const tr = this.trafficLimit(c);
    if (c.role !== 'ram' || Math.abs(c.z - p.z) > 12) want = Math.min(want, tr.lim);
    tx += tr.push;
    if (c.role === 'tail' && c.chase && !c.vmax) c.vmax = VMAX[Math.max(1, this.stars)];
    want = clamp(want, 0, c.role === 'patrol' ? c.vmax : c.vmax || 60);
    c.speed += clamp(want - c.speed, -15 * dt, 10 * dt);
    c.z -= c.speed * dt;
    const vxT = clamp((tx - c.x) * 1.8, -5.5, 5.5);
    c.vx += (vxT - c.vx) * Math.min(1, dt * 6);
    c.x = clamp(c.x + c.vx * dt, -16.2 + hw, PLAYER_MAX_X + 0.4 - hw);
    c.yaw = -Math.atan2(c.vx, Math.max(c.speed, 5)) * 0.9;
    c.root.position.set(c.x, 0, c.z);
    c.root.rotation.y = c.yaw;
    c.root.visible = Math.abs(c.z - this.camZ) < 900;
    c.view.pivot.rotation.z = clamp(c.vx * 0.01, -0.05, 0.05);
  }

  // AABB-ish contacts between the player and police cars / roadblock pieces / spike strips
  contacts(dt, p) {
    if (p.crashed || (p.ghost || 0) > 0 || this.pull) return; // [police2] no knocks during the pull-over
    const d = this.d;
    const all = [...this.cars];
    for (const b of this.blocks) for (const c of b.cars) all.push(c);
    for (const c of all) {
      if (c.role === 'patrol' && Math.abs(c.z - p.z) > 12) continue;
      const hw2 = c.hw2 || c.hw, hl2 = c.hl2 || c.hl;
      const ox = p.hw + hw2 - Math.abs(p.x - c.x), oz = p.hl + hl2 - Math.abs(p.z - c.z);
      if (ox <= 0 || oz <= 0) continue;
      const side = ox < oz * 1.1;
      const rel = c.static ? p.speed : Math.max(0, p.speed - c.speed);
      const dirX = Math.sign(p.x - c.x) || 1;
      if (side) {
        p.x += dirX * (ox + 0.02) * 0.6;
        c.x -= c.static ? 0 : dirX * (ox + 0.02) * 0.4;
        p.vx = dirX * (2.5 + this.stars * 1.2);
        c.vx = -dirX * 3;
        if (c.ramCd <= 0) {
          c.ramCd = 0.9;
          this.contactFx(p, c, 0.5 + this.stars * 0.12);
          p.speed *= 0.97;
          if (c.role === 'ram' || c.role === 'flank') this.rams = (this.rams || 0) + 1;
          if (c.chase && this.t - (this.rmT || -9) > 1.6) {
            this.rmT = this.t;
            this.d.hud.popup('RAMMED!', 'bad');
          }
          if (c.static) this.hitPolice(p, c);
        }
        if (c.static && p.speed > p.spec.bump * 0.9) return this.crashInto(p, c, p.speed * 0.8, dirX);
      } else {
        const front = p.z > c.z; // player is behind the police car
        if (front) {
          // player runs into the rear of a police car
          p.z += (oz + 0.02);
          const impact = rel;
          if (c.ramCd <= 0) {
            c.ramCd = 0.9;
            this.contactFx(p, c, 0.4 + rel / 14);
            this.hitPolice(p, c);
          }
          if (impact > p.spec.bump * 0.85 || (c.static && p.speed > p.spec.bump * 0.55)) return this.crashInto(p, c, Math.max(impact, p.speed * 0.6), dirX);
          p.speed = Math.max(0, Math.min(p.speed, c.speed - 0.5));
        } else {
          // a police car hits the player from behind (a love tap)
          p.z -= (oz + 0.02);
          p.speed = Math.max(p.speed, c.speed * 0.98);
          if (c.ramCd <= 0) {
            c.ramCd = 0.9;
            this.contactFx(p, c, 0.3 + this.stars * 0.1);
          }
        }
      }
    }
    // spike strips
    for (const s of this.spikes) {
      if (s.hit) continue;
      if (Math.abs(p.z - s.z) < s.hl + 0.9 && Math.abs(p.x - s.x) < s.hw + p.hw * 0.3) {
        s.hit = true;
        this.burst(p);
      }
    }
    for (const b of this.blocks) {
      for (const o of b.solids) {
        if (Math.abs(p.x - o.x) < p.hw + o.hw && Math.abs(p.z - o.z) < p.hl + o.hl) {
          if (p.speed > 9) return this.crashInto(p, { x: o.x, z: o.z, hw: o.hw, hl: o.hl }, p.speed * 0.7, Math.sign(p.x - o.x) || 1);
          p.z = o.z + o.hl + p.hl + 0.05;
          p.speed = 0;
        }
      }
    }
  }

  contactFx(p, c, k) {
    const d = this.d;
    d.sound.bump(Math.min(1, 0.5 + k * 0.4));
    d.effects.sparkBurst((p.x + c.x) / 2, 0.5, (p.z + c.z) / 2, Math.round(10 + k * 16), 0, -p.speed * 0.5, 3);
    d.effects.shake = Math.max(d.effects.shake, 0.25 + k * 0.3);
    this.S.combo = 0;
  }

  crashInto(p, c, impact, side) {
    this.d.crash({ kind: 'police', x: c.x, z: c.z, hw: c.hw || 1, hl: c.hl || 2, color: 0xf4f4f4, type: 'police' }, impact, side);
  }

  hideTrafficInBlocks() {
    for (const b of this.blocks) {
      for (const a of this.d.traffic.views.values()) {
        if (Math.abs(a.z - b.z - 4) < 9) a.view.root.visible = false;
      }
    }
  }

  bust(dt, p) {
    if (this.stars === 0 || this.t < this.holdUntil || p.crashed || this.pull) this._choice(false);
    if (this.stars === 0 || this.t < this.holdUntil) return;
    if (p.crashed) {
      if (this.crashBustT > 0 && (this.crashBustT -= dt) <= 0) this.busted('Wrecked while wanted');
      return;
    }
    this.crashBustT = -1;
    if (this.pull) return;
    // [police2] a chaser close behind (within ~45 m) and the player slowing below ~80 km/h: they pull you over
    // (stop on the hard shoulder). Waiting until they were 16 m away let them rear-end a braking player.
    // [choice] a chaser close behind: the player decides. P (or the button) = pull over; keep driving = run for it.
    // Coming to a stop by yourself also counts as pulling over. Nothing takes the wheel until the player chooses.
    let near = false;
    for (const c of this.cars) if (c.chase && c.role !== 'leave' && c.z - p.z > -6 && c.z - p.z < 45) near = true;
    this._choice(near);
    if (near) {
      this.nearT = (this.nearT || 0) + dt;
      if (this.wantPull || p.speed < 1.5) this.bustT += dt;
      else this.bustT = 0;
      if (this.wantPull || this.bustT > 1) {
        this.wantPull = false;
        this.nearT = 0;
        this._choice(false);
        return this.startPull(p);
      }
      // told to stop and still running after 7 s: that is fleeing
      if (this.nearT > 7 && p.speed > 22 && !this.fledOnce) {
        this.fledOnce = true;
        this.say('Suspect is not stopping. In pursuit!', 'ملزم گاڑی نہیں روک رہا، تعاقب جاری ہے!');
        this.raise(this.stars + 1, 'Refused to stop');
      }
    } else {
      this.nearT = Math.max(0, (this.nearT || 0) - dt * 2);
      if (this.nearT === 0) this.fledOnce = false;
      this.bustT = 0;
      this.wantPull = false;
    }
  }

  // [choice] no on-screen box: a one-line HUD hint while a patrol is behind; P pulls over, driving on = running
  _choice(show) {
    if (!this._pKey) {
      this._pKey = true;
      addEventListener('keydown', (e) => e.code === 'KeyP' && this._near && (this.wantPull = true));
    }
    this._near = !!show && !this.pull;
    if (this._near) this.d.hud.warning('POLICE: PRESS P TO PULL OVER', 0.4);
  }


  // [police2] ---------------------------------------------------------------- pull-over sequence
  // stop: the player's car is steered onto the hard shoulder and braked, the patrol car pulls in 9 m behind
  // walk: the officer gets out at the driver's door and walks to the player's window (right-hand drive)
  // write: he writes the e-challan (the card fills in line by line), hands it over; the fine is paid
  // back: he walks back, the patrol leaves, control returns
  startPull(p) {
    let car = null, best = 1e9;
    for (const c of this.cars) if (c.chase && c.role !== 'leave' && Math.abs(c.z - p.z) < best) (best = Math.abs(c.z - p.z)), (car = c);
    if (!car) return this.busted('Stopped by police');
    for (const c of this.cars) if (c !== car && c.chase) c.role = 'leave';
    for (const b of this.blocks) b.done = true;
    if (this.heli) this.heli.leave = true;
    car.role = 'pull';
    this.pull = { phase: 'stop', t: 0, car, officer: null, tx: -14.9 + p.hw * 0, how: 'Stopped by police', lines: 0 };
    this.cine(true);
    this.sub('Pull over on the left. Engine off, papers ready.', 'بائیں طرف گاڑی روکیں۔ کاغذات تیار رکھیں۔', 'LOUDSPEAKER');
    createPerson({ kind: 'police_officer', clip: 'walk' }).then((o) => {
      if (!o || !this.pull) return;
      o.visible = false;
      this.pull.officer = o;
      this.group.add(o);
    });
  }

  stepPull(dt, p) {
    const P = this.pull, c = P.car, o = P.officer;
    P.t += dt;
    const tx = -16.5 + p.hw + 0.35; // car's centre on the hard shoulder
    // the player's car: steer to the shoulder and stop
    if (P.phase === 'stop') {
      const dx = tx - p.x;
      this.holdInput = { throttle: p.speed < 3 && Math.abs(dx) > 0.6 ? 0.35 : 0, brake: p.speed > 3 || Math.abs(dx) < 0.6 ? 1 : 0, steer: clamp(dx * 0.8, -1, 1), nitro: false, horn: false, hold: true };
      if ((p.speed < 0.3 && Math.abs(dx) < 0.7) || P.t > 9) {
        P.phase = 'walk';
        P.t = 0;
        P.stopZ = p.z;
      }
    } else this.holdInput = { throttle: 0, brake: 1, steer: 0, nitro: false, horn: false, hold: true };
    // the patrol car: glide in behind, lights on
    const cz = (P.stopZ ?? p.z) + p.hl + c.hl + 1.6, cx = tx;
    c.speed = P.phase === 'stop' ? Math.max(0, p.speed) : 0;
    c.z += (cz - c.z) * Math.min(1, dt * (P.phase === 'stop' ? 1.6 : 3));
    c.x += (cx - c.x) * Math.min(1, dt * 1.8);
    c.yaw *= Math.exp(-dt * 3);
    c.root.position.set(c.x, 0, c.z);
    c.root.rotation.y = c.yaw;
    c.on = true;
    if (!o) return;
    const door = new THREE.Vector3(c.x + c.hw + 0.45, 0, c.z - 0.3); // patrol Corolla is right-hand drive
    const win = new THREE.Vector3(p.x + p.hw + 0.8, 0, p.z - 0.15); // the player's driver window
    const walkTo = (to, speed) => {
      const d = to.clone().sub(o.position);
      d.y = 0;
      const len = d.length();
      if (len < 0.05) return true;
      const step = Math.min(len, speed * dt);
      o.position.addScaledVector(d.normalize(), step);
      o.rotation.y = Math.atan2(-d.x, -d.z); // the people models face -z
      return len - step < 0.05;
    };
    o.update(dt);
    if (P.phase === 'walk') {
      if (!o.visible) {
        o.position.copy(door);
        o.rotation.y = Math.PI; // stepping out, facing back along the car
        o.visible = true;
        o.play('stand_idle', 0);
        P.walkT = 0;
      }
      P.walkT += dt;
      if (P.walkT < 0.6) { // [cine] out of the car: a beat by the door, then a brisk walk
        if (P.walkT > 0.2) o.rotation.y += (Math.atan2(-(win.x - o.position.x), -(win.z - o.position.z)) - o.rotation.y) * Math.min(1, dt * 4);
      } else {
        if (o.clip !== 'walk') { o.play('walk', { fade: 0.2 }); o.mixer.timeScale = 1.45; } // stride matches 1.9 m/s
        if (walkTo(win, 1.9)) {
          o.mixer.timeScale = 1;
          P.phase = 'write';
          P.t = 0;
          o.play('wave', 0.25); // salute at the window
          o.rotation.y = Math.PI / 2; // facing the driver's window (-x; the people models face -z)
          this.sub('Assalam-o-Alaikum, sir. Licence and registration, please.', 'السلام علیکم جناب۔ لائسنس اور رجسٹریشن دکھائیں۔', 'OFFICER');
        }
      }
    } else if (P.phase === 'write') {
      const T0 = 2.6; // greeting and salute first, then the book comes out
      if (P.t > 1.3 && o.clip === 'wave') o.play('stand_idle', 0.4);
      if (P.t > T0 && !P.offs) {
        this.showChallan(true);
        this.sub(`You were driving dangerously, sir. I have to write you a challan.`, 'آپ خطرناک ڈرائیونگ کر رہے تھے۔ چالان کرنا پڑے گا۔', 'OFFICER');
      }
      // writing: one line of the challan appears every 0.9 s
      const lines = P.offs ? Math.floor((P.t - T0) / 0.9) : 0;
      if (P.offs && lines !== P.lines) {
        P.lines = lines;
        this.showChallan(false, lines);
      }
      if (P.offs && P.t > T0 + 0.9 * (P.offs.length + 3)) {
        P.phase = 'back';
        P.t = 0;
        o.play('walk', { fade: 0.2 });
        o.mixer.timeScale = 1.45;
        this.finishChallan();
        this.sub('Drive carefully. Allah hafiz.', 'احتیاط سے چلائیں۔ اللہ حافظ۔', 'OFFICER');
      }
    } else if (P.phase === 'back') {
      if (!P.endT && (walkTo(door, 1.9) || P.t > 5)) P.endT = P.t; // [cine] back at his car: fade out
      if (P.endT) this.cineFade(Math.min(1, (P.t - P.endT) / 0.8));
      if (P.endT && P.t - P.endT > 0.9) {
        this.cine(false);
        this.group.remove(o);
        this.pull = null;
        this.holdInput = null;
        this.holdUntil = this.t + 4;
        c.role = 'leave';
        $('busted')?.classList.add('hidden');
      }
    }
  }

  // [police2] the e-challan card: filled in line by line while the officer writes
  showChallan(first, lines = 0) {
    const P = this.pull, d = this.d, S = this.S;
    if (first) {
      const stars = this.stars;
      const offs = this.offences.length ? [...this.offences] : [{ key: 'gen', en: 'Reckless driving', ur: 'لاپرواہ ڈرائیونگ', rs: 3000 }];
      if (stars > 1) offs.push({ key: 'lvl', en: 'Failing to stop for police', ur: 'پولیس کے اشارے پر نہ رکنا', rs: (stars - 1) * 1500 });
      P.offs = offs;
      P.total = Math.round(offs.reduce((s2, o) => s2 + o.rs, 0) / 50) * 50;
      P.no = 'M2-' + String(Math.floor(100000 + Math.random() * 899999));
      P.plate = sanitizePlate(d.profile?.plate).t; // the player's own number plate
    }
    const el = $('busted');
    const row = (i, html) => (i < lines ? html : '');
    el.innerHTML = `<div class="card challan"><div class="band"><b>NATIONAL HIGHWAYS &amp; MOTORWAY POLICE</b><span class="ur">نیشنل ہائی ویز اینڈ موٹروے پولیس</span></div>
      <h2>E-CHALLAN <span class="ur">چالان</span></h2><div class="sub">No. ${P.no} · M-2 · km ${Math.round(zToKm(S.player?.z || 0))}</div>
      <ul>${row(0, `<li><span>Vehicle <i class="ur">گاڑی</i></span><b>${P.plate}</b></li>`)}${P.offs.map((o, i) => row(i + 1, `<li><span>${o.en} <i class="ur">${o.ur}</i></span><b>${fmtRs(o.rs)}</b></li>`)).join('')}</ul>
      ${lines > P.offs.length ? `<div class="tot"><span>FINE</span><b>${fmtRs(P.total)}</b></div>` : '<div class="sub writing">✍ writing…</div>'}</div>`;
    el.classList.add('challanMode');
    el.classList.remove('hidden');
  }

  finishChallan() {
    const P = this.pull, d = this.d, S = this.S;
    const paid = d.payFine(P.total);
    this.stat.busts++;
    this.stat.fines += paid;
    this.stat.maxStars = Math.max(this.stat.maxStars, this.maxStars);
    this.stat.list.push({ no: P.no, total: paid, stars: this.stars, how: P.how });
    const card = $('busted').querySelector('.card');
    if (card) card.insertAdjacentHTML('beforeend', `<div class="sub">${paid < P.total ? 'Wallet ran dry, the rest was waived. ' : ''}Paid from your wallet.</div><div class="stamp">PAID</div>`);
    d.UI.toast(`Challan ${P.no}: ${fmtRs(paid)} paid`, 'bad');
    this.stars = 0;
    S.wanted.stars = 0;
    S.wanted.seen = false;
    this.offences.length = 0;
    this.unseenT = this.chaseT = this.heatT = this.bustT = 0;
    this.maxStars = 0;
  }

  // [cine] ---------------------------------------------------------------- the pull-over as a film
  // letterbox, no HUD, subtitles, a fade in and out, and a shot list driven by the sequence's phase and time
  cine(on) {
    let el = this.cineEl;
    if (!el) {
      el = this.cineEl = document.createElement('div');
      el.id = 'cine';
      el.innerHTML = '<div class="bar top"></div><div class="bar bot"></div><div class="fade"></div><div class="sub"></div>';
      document.body.appendChild(el);
    }
    document.body.classList.toggle('cine-on', on);
    el.querySelector('.sub').classList.remove('show');
    this.cineFade(on ? 1 : 0);
    if (on) requestAnimationFrame(() => requestAnimationFrame(() => this.cineFade(0, 0.9)));
  }
  cineFade(k, secs = 0) {
    const f = this.cineEl?.querySelector('.fade');
    if (!f) return;
    f.style.transition = secs ? `opacity ${secs}s ease` : 'none';
    f.style.opacity = k;
  }
  sub(en, ur, who = '') {
    const el = this.cineEl?.querySelector('.sub');
    if (!el) return;
    this.d.sound.radio?.();
    el.innerHTML = `${who ? `<i>${who}</i>` : ''}<span>${en}</span>${ur ? `<span class="ur">${ur}</span>` : ''}`;
    el.classList.add('show');
    clearTimeout(this.subT);
    this.subT = setTimeout(() => el.classList.remove('show'), 4200);
  }

  // shots (world frame: forward is -z, the hard shoulder is -x, the player's driver sits at +x)
  cineCam(camera, p) {
    const P = this.pull;
    if (!P || !p) return false;
    const o = P.officer, c = P.car, t = P.t;
    const now = performance.now() / 1000;
    const hand = (k) => [Math.sin(now * 1.3) * 0.035 * k + Math.sin(now * 3.1) * 0.012 * k, Math.sin(now * 1.7 + 1) * 0.025 * k];
    const set = (x, y, z, lx, ly, lz, fov, shake = 1) => {
      const [hx, hy] = hand(shake);
      camera.position.set(x + hx, y + hy, z);
      camera.lookAt(lx, ly, lz);
      return fov;
    };
    const ease = (u) => (u = Math.max(0, Math.min(1, u)), u * u * (3 - 2 * u));
    let fov;
    if (P.phase === 'stop') {
      // 1. tracking from the shoulder ahead, low, looking back: the patrol's lights filling the frame behind you
      const k = ease(t / 5);
      fov = set(p.x - 2.6 - k * 0.6, 0.75 + k * 0.25, p.z - 8.5 + k * 2, p.x + 0.4, 0.95, p.z + 7, 42, 1.2);
    } else if (P.phase === 'walk' && o) {
      const wt = P.walkT || 0;
      if (wt < 1.4) {
        // 2. low in front of the patrol car's right wing: he steps out by the door, light bar flashing above him
        const k = ease(wt / 1.4);
        fov = set(c.x + 2.4 - k * 0.5, 0.55 + k * 0.2, c.z - 4.6 + k * 0.8, o.position.x, 1.35, o.position.z, 38, 0.8);
      } else {
        // 3. tracking shot: the camera walks backwards in front of him along your car
        fov = set(o.position.x + 2.1, 1.45, o.position.z - 2.6, o.position.x - 0.3, 1.3, o.position.z + 0.6, 44, 1.6);
      }
    } else if (P.phase === 'write' && o) {
      if (t < 2.6) {
        // 4. the salute, seen from your seat: low, looking up at him through the window
        fov = set(p.x + p.hw - 0.25, 1.12, p.z + 0.55, o.position.x, 1.5, o.position.z - 0.1, 50, 0.5);
      } else if (t < 6.2) {
        // 5. over his shoulder into your window, slow push in
        const k = ease((t - 2.6) / 3.6);
        fov = set(o.position.x + 0.85 - k * 0.3, 1.78 - k * 0.1, o.position.z + 1.5 - k * 0.5, p.x + 0.25, 1.05, p.z - 0.35, 40, 0.7);
      } else {
        // 6. profile from the front, closing on the book in his hands
        const k = ease((t - 6.2) / 4);
        fov = set(o.position.x + 1.9 - k * 0.7, 1.45, o.position.z - 3.2 + k * 1.2, o.position.x - 0.1, 1.3, o.position.z, 36, 0.8);
      }
    } else if (P.phase === 'back' && o) {
      // 7. wide from ahead on the shoulder: both cars, lights, him walking back; slow crane up
      const k = ease(t / 6);
      fov = set(p.x - 3.4, 1.6 + k * 1.6, p.z - 13 - k * 2, (p.x + c.x) / 2 + 0.6, 1, (p.z + c.z) / 2, 40, 0.6);
    } else return false;
    return fov;
  }


  busted(how) {
    const d = this.d, S = this.S;
    const stars = this.stars;
    this.stat.busts++;
    this.stat.maxStars = Math.max(this.stat.maxStars, this.maxStars);
    const offs = this.offences.length ? [...this.offences] : [{ key: 'gen', en: 'Reckless driving', ur: 'لاپرواہ ڈرائیونگ', rs: 3000 }];
    offs.push({ key: 'lvl', en: `Wanted level ${stars} surcharge`, ur: 'اضافی جرمانہ', rs: stars * 1500 });
    const total = Math.round(offs.reduce((s, o) => s + o.rs, 0) / 50) * 50;
    const paid = d.payFine(total);
    const no = 'M2-' + String(Math.floor(100000 + Math.random() * 899999));
    this.stat.fines += paid;
    this.stat.list.push({ no, total: paid, stars, how });
    this.holdUntil = this.t + 4.6;
    this.holdInput = { throttle: 0, brake: 1, steer: 0, nitro: false, horn: false };
    this.restoreTyres();
    this.cardT = 4.4;
    const el = $('busted');
    el.classList.remove('challanMode');
    el.innerHTML = `<div class="card"><div class="band"><b>MOTORWAY POLICE</b><span class="ur">موٹروے پولیس</span></div>
      <h2>BUSTED <span class="ur">گرفتار</span></h2><div class="sub">${how} · E-Challan ${no}</div>
      <ul>${offs.map((o) => `<li><span>${o.en} <i class="ur">${o.ur}</i></span><b>${fmtRs(o.rs)}</b></li>`).join('')}</ul>
      <div class="tot"><span>FINE</span><b>${fmtRs(paid)}</b></div>
      <div class="sub">${paid < total ? 'Wallet ran dry, the rest was waived. ' : ''}Paid from your wallet. Drive safe!</div><div class="stamp">PAID</div></div>`;
    el.classList.remove('hidden');
    S.wanted.seen = false;
    d.hud.doFlash('rgba(30,70,255,0.5)');
    d.UI.toast(`Challan ${no}: ${fmtRs(paid)} paid`, 'bad');
    this.say('Suspect in custody. Chai for everyone.', 'ملزم پکڑا گیا، سب کے لیے چائے۔');
    this.stars = 0;
    S.wanted.stars = 0;
    this.offences.length = 0;
    for (const c of this.cars) if (c.chase) c.role = 'leave';
    for (const b of this.blocks) b.done = true;
    if (this.heli) this.heli.leave = true;
    this.unseenT = this.chaseT = this.heatT = this.bustT = 0;
    this.crashBustT = -1;
    this.maxStars = 0;
    setTimeout(() => {
      el.classList.add('hidden');
      this.holdInput = null;
    }, 4600);
  }

  stepHeli(dt, p) {
    const h = this.heli;
    h.t += dt;
    const tz = p.z - 42 + Math.sin(h.t * 0.4) * 8, tx = p.x * 0.5 - 6 + Math.sin(h.t * 0.23) * 6;
    if (h.leave) {
      h.y += dt * 9;
      h.z += dt * 10;
      if (h.y > 140) {
        this.group.remove(h.grp, h.beam);
        this.heli = null;
        return;
      }
    } else {
      h.z += (tz - h.z) * Math.min(1, dt * (Math.abs(tz - h.z) > 60 ? 6 : 2.2));
      h.x += (tx - h.x) * Math.min(1, dt * 1.6);
      h.y += (19 - h.y) * Math.min(1, dt);
    }
    h.grp.position.set(h.x, h.y, h.z);
    h.grp.rotation.set(0.12, 0, Math.sin(h.t * 0.5) * 0.06);
    h.rotor.rotation.y += dt * 38;
    // searchlight: from the nose lamp to a spot a little ahead of the player on the road
    const tgt = new THREE.Vector3(p.x, 0.1, p.z - 6);
    const from = new THREE.Vector3(h.x, h.y - 1.1, h.z - 1.2);
    const dir = tgt.clone().sub(from);
    const len = dir.length();
    h.beam.position.copy(from);
    h.beam.scale.set(len * 0.07, len, len * 0.07);
    h.beam.quaternion.setFromUnitVectors(new THREE.Vector3(0, -1, 0), dir.normalize());
    h.tgt = tgt;
    h.rotor.children[2].visible = true;
  }

  hasHeli() { return !!this.heli; }

  // ---------------------------------------------------------------- visuals: light bars (+ glow) called from main lights()
  lights(glow, night) {
    if (!this.running) return;
    const t = this.t;
    const flash = (c, ph) => {
      const pat = Math.floor((t * 7 + ph) % 8); // double flash red / double flash blue
      const r = pat === 0 || pat === 2, b = pat === 4 || pat === 6;
      c.lensR.material = r ? M.redOn : M.redOff;
      c.lensB.material = b ? M.blueOn : M.blueOff;
      return [r, b];
    };
    const emit = (c, r, b) => {
      const y = c.barY + 0.15;
      if (r) glow.add(c.x + 0.25 * Math.cos(c.yaw), y, c.z, 3.4 + night * 2.2, 1, 0.12, 0.1, 0.8);
      if (b) glow.add(c.x - 0.25 * Math.cos(c.yaw), y, c.z, 3.4 + night * 2.2, 0.15, 0.3, 1, 0.8);
      if (night > 0.3 && (r || b)) glow.add(c.x, 0.4, c.z, 14, r ? 0.9 : 0.1, r ? 0.1 : 0.2, r ? 0.1 : 1, 0.22 * night);
    };
    for (const c of this.cars) {
      if (!c.root.visible) continue;
      if (c.on || c.chase) {
        const [r, b] = flash(c, c.ph);
        emit(c, r, b);
      } else {
        c.lensR.material = M.redOff;
        c.lensB.material = M.blueOff;
      }
    }
    for (const post of this.posts) {
      if (post.car && post.vis) {
        const [r, b] = flash(post.car, post.car.ph);
        emit(post.car, r, b);
      }
    }
    for (const bl of this.blocks) for (const c of bl.cars) {
      const [r, b] = flash(c, c.ph);
      emit(c, r, b);
    }
    for (const bl of this.blocks) {
      if (bl.done) continue;
      glow.add(LANE_X[bl.gap] - 2.2, 1.1, bl.z + 12, 1.6, 1, 0.6, 0.1, 0.5 + 0.4 * Math.sin(t * 6));
      glow.add(LANE_X[bl.gap] + 2.2, 1.1, bl.z + 12, 1.6, 1, 0.6, 0.1, 0.5 - 0.4 * Math.sin(t * 6));
    }
    const h = this.heli;
    if (h) {
      M.beam.opacity = 0.03 + 0.11 * clamp((night + (this.S.weather === 'fog' ? 0.5 : 0)) * 1.2, 0, 1);
      glow.add(h.x, h.y - 1.1, h.z - 1.2, 6, 1, 0.97, 0.85, 0.9);
      if (h.tgt) glow.add(h.tgt.x, 0.4, h.tgt.z, 16, 1, 0.95, 0.8, 0.35);
      glow.add(h.x, h.y + 1.8, h.z + 6.4, 1.2, 1, 0.1, 0.1, Math.sin(t * 5) > 0 ? 0.9 : 0.1);
    }
  }

  updateAudio(p) {
    const s = this.d.sound;
    let near = 1e9;
    for (const c of this.cars) if (c.chase && c.role !== 'leave') near = Math.min(near, Math.hypot(c.z - p.z, (c.x - p.x) * 0.5));
    for (const b of this.blocks) if (!b.done) near = Math.min(near, Math.abs(b.z - p.z));
    const vol = this.stars > 0 || near < 600 ? clamp(1 - near / 420, 0, 1) : 0;
    s.siren(vol, this.t, this.stars >= 4 ? 1 : 0);
    const h = this.heli;
    s.heli(h ? clamp(1 - Math.abs(h.z - p.z) / 260, 0.15, 1) : 0, this.t);
  }

  updateHud(dt) {
    const w = this.elW;
    if (!w) return;
    const S = this.S;
    w.classList.toggle('off', this.stars === 0 && !(this.t < this.holdUntil));
    w.classList.toggle('seen', S.wanted.seen);
    w.classList.toggle('lost', this.stars > 0 && !S.wanted.seen);
    this.elBadges.forEach((b, i) => b.classList.toggle('on', i < this.stars));
    this.elNote.textContent = this.stars === 0 ? '' : S.wanted.seen ? 'SEEN' : `LOSING THEM ${Math.max(0, Math.ceil(8 + this.stars * 1.5 - this.unseenT))}`;
  }

  // results screen: challans and escapes
  renderResults() {
    let box = $('res-police');
    if (!box) {
      box = document.createElement('div');
      box.id = 'res-police';
      const anchor = $('res-earn');
      anchor.parentNode.insertBefore(box, anchor.nextSibling);
    }
    const s = this.stat;
    if (!this.enabled || (!s.busts && !s.escapes)) {
      box.className = 'hidden';
      return;
    }
    box.className = 'res-police';
    box.innerHTML = `<h4>Motorway Police <span class="ur">موٹروے پولیس</span></h4>` +
      s.list.map((c) => `<div class="row"><span>Challan ${c.no} · ${c.stars}-star chase · ${c.how}</span><b>- ${fmtRs(c.total)}</b></div>`).join('') +
      (s.escapes ? `<div class="row"><span>Escaped the police ${s.escapes} time${s.escapes > 1 ? 's' : ''}</span><b>respect</b></div>` : '') +
      (s.fines ? `<div class="row tot"><span>Total fines (already paid from your wallet)</span><b>- ${fmtRs(s.fines)}</b></div>` : '');
  }
}
