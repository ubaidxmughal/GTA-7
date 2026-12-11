// [cockpit] First-person view from the driver's seat (cars) or the rider's helmet (bikes).
// The player's exterior vehicle is hidden while this view is active; a procedural interior (dashboard, live gauges,
// steering wheel + hands, pillars, mirrors, seats; or handlebars + gloves + mirrors + speedo for bikes) is drawn in a
// second pass in the vehicle's own frame (so the near plane can sit a few cm from the eye with full float precision
// far down the route). The rear-view mirror is a low-res render of the world looking backwards (every other frame).
import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { clamp } from './config.js';
import { loadInteriorGlb, splitZones, makeInteriorMaterials, wheelGeometry, toFinal, rawLift, RAW_WHEEL } from './cockpitint.js'; // [cockpit2]
import { DriverRig } from './cockpitdriver.js'; // [cockpit2]
import { curveU, elevU } from './bend.js'; // [cockpit3]

// [cockpit3] Cars whose own modelled interior is used in first person (the real dashboard, seats and pillars of
// that car) instead of the generic interior. Model frame of the car (after the right-hand-drive mirroring):
// eye = driver's eye, wheel = steering-wheel centre, r = rim radius, tilt = wheel plane tilt from vertical (rad).
// The car's own (static, merged) wheel is cut out of the player's copy and replaced by a turning one.
export const OWN_COCKPIT = {
  corolla: { eye: [0.315, 1.16, 0.02], wheel: [0.315, 0.875, -0.535], r: 0.18, tilt: 0.42, cutR: 0.06, band: 0.11 }, // the rim sits ~8 cm behind the hub
  civic: { eye: [0.37, 1.2, 0.04], wheel: [0.37, 0.92, -0.53], r: 0.18, tilt: 0.42 },
  mehran: { eye: [0.31, 1.22, 0.06], wheel: [0.31, 0.98, -0.4], r: 0.19, tilt: 0.5 },
  landcruiser: { eye: [0.42, 1.48, -0.02], wheel: [0.42, 1.14, -0.57], r: 0.19, tilt: 0.42, trim: 0x2a2b2e }, // untextured grey cabin -> LC200 charcoal trim
};
const _c = new THREE.Vector3(), _d = new THREE.Vector3(), _n = new THREE.Vector3(), _mi = new THREE.Matrix4();

export const CAM_COCKPIT = 2; // S.camMode: 0 chase, 2 first-person, 1 hood/bumper
// C / CAM cycle: chase -> first-person -> hood -> chase
export function nextCamMode(m) {
  return m === 0 ? CAM_COCKPIT : m === CAM_COCKPIT ? 1 : 0;
}

const _m = new THREE.Matrix4(), _v = new THREE.Vector3(), _q = new THREE.Quaternion(), _e = new THREE.Euler(0, 0, 0, 'YXZ');
const _one = new THREE.Vector3(1, 1, 1), _a = new THREE.Vector3(), _b = new THREE.Vector3();
const gS = () => window.__m2?.S;

// ------------------------------------------------------------------ materials (car frame; no bend needed at cm range)
const std = (color, rough = 0.7, metal = 0, extra = {}) => new THREE.MeshStandardMaterial({ color, roughness: rough, metalness: metal, ...extra });
const M = {
  dash: std(0x232426, 0.78), dashTop: std(0x17181a, 0.9), trim: std(0x3a3b3e, 0.5, 0.2), seat: std(0x6c6656, 0.95), seatDark: std(0x3b3830, 0.95),
  roof: std(0x7d7a73, 0.98), door: std(0x2a2b2c, 0.8), carpet: std(0x25241f, 1), leather: std(0x0e0e0f, 0.55), chrome: std(0xc9ccd0, 0.18, 1),
  skin: std(0xb98562, 0.6), sleeve: std(0xe8e4d8, 0.9), glove: std(0x121212, 0.5), jacket: std(0x1c2a44, 0.7), plastic: std(0x101112, 0.45),
  mirrorBack: std(0x151617, 0.5), vent: std(0x0b0b0c, 0.5),
};
const rbox = (w, h, d, mat, x = 0, y = 0, z = 0, r = 0.012) => {
  const m = new THREE.Mesh(new RoundedBoxGeometry(w, h, d, 2, Math.min(r, w / 2.2, h / 2.2, d / 2.2)), mat);
  m.position.set(x, y, z);
  return m;
};
// thin box from point a to point b
function limb(a, b, t1, t2, mat) {
  const len = a.distanceTo(b);
  const m = new THREE.Mesh(new THREE.BoxGeometry(t1, t2, len), mat);
  m.position.copy(a).add(b).multiplyScalar(0.5);
  m.lookAt(b);
  return m;
}
const unitCyl = (r, mat) => {
  const g = new THREE.CylinderGeometry(r, r, 1, 14).rotateX(Math.PI / 2).translate(0, 0, 0.5);
  return new THREE.Mesh(g, mat);
};

// ------------------------------------------------------------------ gauge canvas (backlit instrument cluster)
const ICE = '#dce8ff', AMBER = '#ff7a22';
function bezel(c, cx, cy, r) {
  let g = c.createRadialGradient(cx, cy, r * 0.9, cx, cy, r * 1.04);
  g.addColorStop(0, '#6c7077');
  g.addColorStop(0.5, '#cfd3d8');
  g.addColorStop(1, '#2a2c30');
  c.beginPath();
  c.arc(cx, cy, r * 1.04, 0, 7);
  c.fillStyle = g;
  c.fill();
  g = c.createRadialGradient(cx - r * 0.2, cy - r * 0.3, r * 0.1, cx, cy, r);
  g.addColorStop(0, '#15181d');
  g.addColorStop(1, '#050608');
  c.beginPath();
  c.arc(cx, cy, r * 0.93, 0, 7);
  c.fillStyle = g;
  c.fill();
}
function drawDial(c, cx, cy, r, v, max, step, unit, red, every, sweep = 270, fmt = (n) => String(n)) {
  bezel(c, cx, cy, r);
  const a0 = (90 + (360 - sweep) / 2) * Math.PI / 180;
  const ang = (f) => a0 + f * sweep * Math.PI / 180;
  const n = Math.round(max / step);
  c.textAlign = 'center';
  c.textBaseline = 'middle';
  for (let i = 0; i <= n; i++) {
    const a = ang((i * step) / max), big = i % every === 0, inRed = red && i * step >= red;
    c.strokeStyle = inRed ? '#ff4a3a' : ICE;
    c.lineWidth = big ? r * 0.032 : r * 0.016;
    c.beginPath();
    c.moveTo(cx + Math.cos(a) * r * (big ? 0.76 : 0.82), cy + Math.sin(a) * r * (big ? 0.76 : 0.82));
    c.lineTo(cx + Math.cos(a) * r * 0.9, cy + Math.sin(a) * r * 0.9);
    c.stroke();
    if (big) {
      c.fillStyle = inRed ? '#ff5a4a' : ICE;
      c.font = `600 ${Math.round(r * 0.15)}px "Helvetica Neue", Arial, sans-serif`;
      c.fillText(fmt(Math.round(i * step)), cx + Math.cos(a) * r * 0.6, cy + Math.sin(a) * r * 0.6);
    }
  }
  c.fillStyle = '#8fa0b8';
  c.font = `${Math.round(r * 0.1)}px "Helvetica Neue", Arial, sans-serif`;
  c.fillText(unit, cx, cy + r * 0.5);
  // needle: soft shadow + lit pointer + hub
  const a = ang(clamp(v / max, 0, 1));
  c.save();
  c.translate(cx, cy);
  c.rotate(a);
  c.shadowColor = 'rgba(255,90,30,0.9)';
  c.shadowBlur = r * 0.06;
  c.fillStyle = AMBER;
  c.beginPath();
  c.moveTo(-r * 0.16, -r * 0.022);
  c.lineTo(r * 0.86, -r * 0.008);
  c.lineTo(r * 0.86, r * 0.008);
  c.lineTo(-r * 0.16, r * 0.022);
  c.fill();
  c.restore();
  let g = c.createRadialGradient(cx - r * 0.02, cy - r * 0.02, 1, cx, cy, r * 0.1);
  g.addColorStop(0, '#d9dde2');
  g.addColorStop(1, '#2b2e33');
  c.fillStyle = g;
  c.beginPath();
  c.arc(cx, cy, r * 0.09, 0, 7);
  c.fill();
}
function bar(c, x, y, w, h, f, label, warn) {
  c.fillStyle = '#8fa0b8';
  c.font = `${Math.round(h * 1.15)}px "Helvetica Neue", Arial, sans-serif`;
  c.textAlign = 'left';
  c.textBaseline = 'middle';
  c.fillText(label, x, y - h * 1.1);
  const n = 8, gap = w * 0.02, sw = (w - gap * (n - 1)) / n;
  for (let i = 0; i < n; i++) {
    const on = (i + 0.5) / n <= f;
    c.fillStyle = on ? (warn && i < 2 ? '#ff4a3a' : ICE) : '#1b2028';
    c.fillRect(x + i * (sw + gap), y, sw, h);
  }
}
class Gauges {
  constructor(bike, aspect = 2.5) {
    this.bike = bike;
    this.cv = document.createElement('canvas');
    this.cv.width = bike ? 512 : 1024;
    this.cv.height = Math.round(this.cv.width / (bike ? 1.5 : aspect));
    this.c = this.cv.getContext('2d');
    this.tex = new THREE.CanvasTexture(this.cv);
    this.tex.colorSpace = THREE.SRGBColorSpace;
    this.tex.anisotropy = 4;
    this.mat = new THREE.MeshStandardMaterial({ color: 0x000000, emissive: 0xffffff, emissiveMap: this.tex, emissiveIntensity: 1, roughness: 0.12, metalness: 0, envMapIntensity: 0.5 });
    this.k = 0;
    this.odo = 18420 + Math.random() * 60000;
  }
  draw(p, S, night, dt = 0.033) {
    const c = this.c, w = this.cv.width, h = this.cv.height;
    c.fillStyle = '#040506';
    c.fillRect(0, 0, w, h);
    const kmh = Math.abs(p.speed) * 3.6;
    this.odo += (Math.abs(p.speed) * dt * 2) / 1000;
    const fuel = S?.fuel?.capacity ? S.fuel.litres / S.fuel.capacity : 1;
    const rpm = (p.rpm ?? 0.2) * 8;
    if (this.bike) {
      drawDial(c, w * 0.34, h * 0.56, h * 0.44, kmh, 240, 20, 'km/h', 200, 2);
      drawDial(c, w * 0.78, h * 0.6, h * 0.31, rpm, 10, 1, 'x1000', 8, 2);
      bar(c, w * 0.6, h * 0.12, w * 0.3, h * 0.05, fuel, 'FUEL', fuel < 0.12);
    } else {
      const R = h * 0.43;
      drawDial(c, w * 0.17, h * 0.5, R, kmh, 220, 20, 'km/h', 0, 2);
      drawDial(c, w * 0.83, h * 0.5, R, rpm, 8, 1, 'x1000', 6.2, 1);
      // centre display
      c.fillStyle = '#080b10';
      c.fillRect(w * 0.34, h * 0.14, w * 0.32, h * 0.72);
      c.strokeStyle = '#1d2530';
      c.lineWidth = 2;
      c.strokeRect(w * 0.34, h * 0.14, w * 0.32, h * 0.72);
      c.fillStyle = '#eef4ff';
      c.font = `600 ${Math.round(h * 0.26)}px "Helvetica Neue", Arial, sans-serif`;
      c.textAlign = 'center';
      c.textBaseline = 'middle';
      c.fillText(String(Math.round(kmh)), w * 0.5, h * 0.4);
      c.fillStyle = '#8fa0b8';
      c.font = `${Math.round(h * 0.07)}px "Helvetica Neue", Arial, sans-serif`;
      c.fillText('km/h', w * 0.5, h * 0.55);
      c.fillStyle = AMBER;
      c.font = `600 ${Math.round(h * 0.09)}px "Helvetica Neue", Arial, sans-serif`;
      c.fillText(p.speed < -0.5 ? 'R' : 'D' + Math.max(1, Math.min(6, p.gear || 1)), w * 0.5, h * 0.2);
      bar(c, w * 0.365, h * 0.7, w * 0.27, h * 0.045, fuel, 'FUEL', fuel < 0.12);
      c.fillStyle = '#8fa0b8';
      c.font = `${Math.round(h * 0.06)}px "Helvetica Neue", Arial, sans-serif`;
      c.fillText(Math.round(this.odo) + ' km', w * 0.5, h * 0.81);
      // tell-tales
      if (fuel < 0.12) { c.fillStyle = '#ffb020'; c.font = `${Math.round(h * 0.1)}px sans-serif`; c.fillText('⛽', w * 0.4, h * 0.92); }
      c.fillStyle = '#1d6b2d';
      c.beginPath();
      c.arc(w * 0.6, h * 0.92, h * 0.018, 0, 7);
      c.fill();
    }
    this.mat.emissiveIntensity = night ? 0.85 : 1.15;
    this.tex.needsUpdate = true;
  }
}

// plane (w x h) whose UVs window the shared mirror render target [u0,u1]x[v0,v1], flipped left-right like a real mirror
function mirrorGeo(w, h, u0, u1, v0, v1) {
  const g = new THREE.PlaneGeometry(w, h);
  const uv = g.attributes.uv;
  for (let i = 0; i < uv.count; i++) uv.setXY(i, u1 - uv.getX(i) * (u1 - u0), v0 + uv.getY(i) * (v1 - v0));
  return g;
}
// windscreen: faint green sun-band at the top, dust / grime thickest at the bottom and edges, a few wiper arcs
function dustTexture() {
  const cv = document.createElement('canvas');
  cv.width = 512;
  cv.height = 256;
  const c = cv.getContext('2d');
  let s = 4242;
  const r = () => ((s = (s * 16807) % 2147483647) / 2147483647);
  c.fillStyle = 'rgba(210,225,230,0.16)';
  c.fillRect(0, 0, 512, 256);
  let g = c.createLinearGradient(0, 0, 0, 256);
  g.addColorStop(0, 'rgba(40,90,80,0.55)');
  g.addColorStop(0.16, 'rgba(40,90,80,0.2)');
  g.addColorStop(0.24, 'rgba(40,90,80,0)');
  c.fillStyle = g;
  c.fillRect(0, 0, 512, 256);
  for (let i = 0; i < 2600; i++) {
    const x = r() * 512, y = r() * 256, ex = Math.min(x, 512 - x) / 256, ey = (256 - y) / 256, k = Math.max(0, 1 - ex * 2.4) * 0.7 + ey * ey * 0.8;
    if (r() > k) continue;
    c.fillStyle = `rgba(${150 + r() * 40},${140 + r() * 30},${120 + r() * 30},${0.05 + r() * 0.16})`;
    c.beginPath();
    c.arc(x, y, 0.6 + r() * 1.8, 0, 7);
    c.fill();
  }
  g = c.createLinearGradient(0, 120, 0, 256);
  g.addColorStop(0, 'rgba(160,150,130,0)');
  g.addColorStop(1, 'rgba(160,150,130,0.35)');
  c.fillStyle = g;
  c.fillRect(0, 120, 512, 136);
  const t = new THREE.CanvasTexture(cv);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

function crackTexture() {
  const cv = document.createElement('canvas');
  cv.width = cv.height = 512;
  const c = cv.getContext('2d');
  c.strokeStyle = 'rgba(235,245,255,0.85)';
  c.lineCap = 'round';
  let s = 7;
  const rnd = () => ((s = (s * 16807) % 2147483647) / 2147483647);
  const ox = 330, oy = 200;
  for (let i = 0; i < 16; i++) {
    let x = ox, y = oy, a = (i / 16) * 6.283 + rnd() * 0.3;
    c.lineWidth = 1 + rnd() * 1.6;
    c.beginPath();
    c.moveTo(x, y);
    const n = 6 + Math.floor(rnd() * 8);
    for (let j = 0; j < n; j++) {
      a += (rnd() - 0.5) * 0.7;
      const l = 14 + rnd() * 50;
      x += Math.cos(a) * l;
      y += Math.sin(a) * l;
      c.lineTo(x, y);
    }
    c.stroke();
  }
  c.lineWidth = 1;
  for (let r = 24; r < 150; r += 30) {
    c.beginPath();
    c.arc(ox, oy, r, 0, 7);
    c.stroke();
  }
  const t = new THREE.CanvasTexture(cv);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

// [cockpit3] remove the triangles of a steering wheel (rim disc + hub + column) from a model, in its own copy only:
// centre c / axis n in the frame of `frame` (the car's model group); r = rim radius incl. margin
function cutDisc(root, frame, c, n, r, band = 0.055) {
  root.updateMatrixWorld(true);
  frame.updateMatrixWorld(true);
  const toFrame = new THREE.Matrix4(), p = new THREE.Vector3(), q = new THREE.Vector3(), w = new THREE.Vector3();
  const inv = new THREE.Matrix4().copy(frame.matrixWorld).invert();
  const inside = (pt) => {
    const d = q.copy(pt).sub(c), a = d.dot(n), rad = Math.sqrt(Math.max(0, d.lengthSq() - a * a));
    return (Math.abs(a) < band && rad < r) || (a < band && a > -0.32 && rad < 0.07); // rim/spokes, hub + column
  };
  let total = 0;
  root.traverse((o) => {
    if (!o.isMesh || o.isSkinnedMesh) return;
    const g0 = o.geometry, pos = g0.attributes.position;
    if (!pos) return;
    toFrame.multiplyMatrices(inv, o.matrixWorld);
    const idx = g0.index ? g0.index.array : null, n3 = idx ? idx.length : pos.count;
    const keep = [];
    let cut = 0;
    for (let t = 0; t < n3; t += 3) {
      const ia = idx ? idx[t] : t, ib = idx ? idx[t + 1] : t + 1, ic = idx ? idx[t + 2] : t + 2;
      w.set(0, 0, 0);
      for (const k of [ia, ib, ic]) w.add(p.fromBufferAttribute(pos, k).applyMatrix4(toFrame));
      w.multiplyScalar(1 / 3);
      if (inside(w)) { cut++; continue; }
      keep.push(ia, ib, ic);
    }
    if (!cut) return;
    total += cut;
    const g1 = g0.clone(); // own copy: traffic cars share the template geometry
    g1.setIndex(keep);
    o.geometry = g1;
  });
  return total;
}

export class Cockpit {
  constructor(scene, renderer, world) {
    this.scene = scene;
    this.renderer = renderer;
    this.world = world;
    this.player = null;
    this.used = false; // camera() ran this frame
    this.iscene = new THREE.Scene();
    this.iroot = new THREE.Group();
    this.iscene.add(this.iroot);
    this.hemi = new THREE.HemisphereLight();
    this.sun = new THREE.DirectionalLight();
    this.fill = new THREE.AmbientLight(0xaab4c8, 0.18);
    this.iscene.add(this.hemi, this.sun, this.fill);
    this.icam = new THREE.PerspectiveCamera(60, 1, 0.03, 40);
    this.rt = new THREE.WebGLRenderTarget(512, 160, { samples: 0 }); // [cockpit2] one wide rear view; rear-view + side mirrors window it (UVs flipped in mirrorGeo)
    this.rt.texture.colorSpace = THREE.SRGBColorSpace;
    this.rt.texture.anisotropy = 4;
    loadInteriorGlb().catch(() => {}); // warm the cache
    this.mcam = new THREE.PerspectiveCamera(24, 512 / 160, 0.4, 320);
    this.frame = 0;
    this.t = 0;
    this.look = 0;
    this.keys = new Set();
    this.debug = null; // tests: { eye: [x,y,z], yaw, pitch, fov }
    this.crack = null;
    addEventListener('keydown', (e) => { if (e.code === 'KeyQ' || e.code === 'KeyE') this.keys.add(e.code); });
    addEventListener('keyup', (e) => this.keys.delete(e.code));
    addEventListener('blur', () => this.keys.clear());
  }

  // ---------------------------------------------------------------- build
  _setup(p) {
    if (this.group) {
      this.group.parent?.remove(this.group); // [cockpit3] (own mode keeps it in the car's model group)
      this.group.traverse((o) => o.geometry?.dispose());
    }
    this.driver?.dispose();
    this.driver = null;
    if (this.gauges) { this.gauges.tex.dispose(); this.gauges.mat.dispose(); } // [cockpit2] review: free the old cluster canvas texture on respawn / new race
    this.hoodMat?.dispose?.(); // [cockpit2]
    this.player = p;
    this.token = (this.token || 0) + 1;
    const v = p.view;
    this.bike = p.isBike;
    this.spin?.parent?.remove(this.spin); // [cockpit3]
    this.spin = this.bars = this.wheelSpin = this.cluster = null;
    if (this.glassSwap) for (const [o, tint] of this.glassSwap) o.material = tint;
    this.glassSwap = null;
    this.own = null; // [cockpit3]
    this.arms = [];
    this.grips = [];
    this.mirrors = [];
    const g = (this.group = new THREE.Group());
    this.iroot.add(g);
    const W = v.w, L = v.l, H = v.h;
    const tall = /fortuner|landcruiser|hilux|bolan|coach|truck/.test(p.spec.model || p.key);
    if (this.bike) {
      this.gauges = new Gauges(true);
      const sport = p.spec.model === 'bike1000';
      this.eye = new THREE.Vector3(0, sport ? 1.2 : 1.32, sport ? 0.05 : 0.0);
      this._buildBike(g, v, sport, p);
      g.position.copy(this.eye);
    } else if (OWN_COCKPIT[p.spec.model] && v.glb) {
      this._buildOwn(g, p, OWN_COCKPIT[p.spec.model]); // [cockpit3] the car's real interior
    } else {
      this._buildCar(g, p, W, L, H, tall);
    }
    this.cl = new THREE.PointLight(0x9cc4ff, 0, 1.4, 1.5);
    this.cl.position.set(0, -0.1, -0.5);
    g.add(this.cl);
    if (!this.bike) this.cl.position.copy(this.eye).add(_v.set(0, -0.15, -0.45));
  }

  // [cockpit3] first person in the car's own interior
  _buildOwn(g, p, cfg) {
    const v = p.view;
    this.own = cfg;
    this.gauges = null;
    this.eye = new THREE.Vector3(...cfg.eye);
    const c = new THREE.Vector3(...cfg.wheel);
    const n = new THREE.Vector3(0, Math.sin(cfg.tilt), Math.cos(cfg.tilt)).normalize(); // wheel axis, towards the driver
    // the group lives in the car's model frame (so it moves with the body), drawn only in the interior pass
    this.iroot.remove(g);
    v.model.add(g);
    // cut the model's own static steering wheel (rim disc + hub + column) out of the player's copy
    this.cutCount = cutDisc(v.glb.obj.isLOD ? v.glb.obj.levels[0].object : v.glb.obj, v.model, c, n, cfg.r + (cfg.cutR ?? 0.035), cfg.band);
    // windows: the game darkens car glass so cabins don't look empty from outside; from inside that tint dims
    // the whole view. The player's copy gets clear glass (own materials: traffic keeps the tinted ones).
    const near = v.glb.obj.isLOD ? v.glb.obj.levels[0].object : v.glb.obj;
    const clear = new Map();
    this.glassSwap = []; // [mesh, tinted material(s), clear material(s)]: clear only while in first person
    near.traverse((o) => {
      if (!o.isMesh) return;
      const mats = Array.isArray(o.material) ? o.material : [o.material];
      let any = false;
      const out = mats.map((m) => {
        if (!m) return m;
        // [cockpit3] untextured light-grey cabin surfaces (some models have no interior textures) get the trim colour
        if (cfg.trim != null && !m.transparent && !m.map && !(m.metalness > 0.5) && !m.userData?.paint && m.color && m.color.getHSL({}).l > 0.45 && m.color.getHSL({}).s < 0.15) {
          any = true;
          if (!clear.has(m)) { const c2 = m.clone(); c2.color.setHex(cfg.trim); c2.roughness = Math.max(c2.roughness ?? 0.6, 0.6); clear.set(m, c2); }
          return clear.get(m);
        }
        if (!m.transparent || m.opacity >= 0.9 || /lamp|light|lens|led|plate/i.test(m.name || '')) return m;
        any = true;
        if (!clear.has(m)) { const c2 = m.clone(); c2.opacity = Math.min(m.opacity, 0.14); clear.set(m, c2); }
        return clear.get(m);
      });
      if (any) this.glassSwap.push([o, o.material, Array.isArray(o.material) ? out : out[0]]);
    });
    // a turning wheel in its place: leather rim, three spokes, hub with the horn pad
    this.mats ||= makeInteriorMaterials();
    const sg = (this.spin = new THREE.Group());
    sg.position.copy(c);
    sg.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), n);
    this.spinBase = sg.quaternion.clone();
    const leather = this.mats.leatherWheel || M.leather;
    sg.add(new THREE.Mesh(new THREE.TorusGeometry(cfg.r, 0.016, 10, 40), leather));
    for (const a of [Math.PI / 2 + 0.2, Math.PI / 2 - 0.2 + Math.PI, -Math.PI / 2]) {
      const sp = new THREE.Mesh(new THREE.BoxGeometry(cfg.r * 0.95, 0.03, 0.014), M.plastic);
      sp.position.set(Math.cos(a) * cfg.r * 0.5, Math.sin(a) * cfg.r * 0.5, -0.01);
      sp.rotation.z = a;
      sg.add(sp);
    }
    const hub = new THREE.Mesh(new THREE.CylinderGeometry(0.055, 0.06, 0.05, 20), M.plastic);
    hub.rotation.x = Math.PI / 2;
    hub.position.z = -0.015;
    sg.add(hub);
    const col = new THREE.Mesh(new THREE.CylinderGeometry(0.028, 0.034, 0.26, 12), M.plastic);
    col.rotation.x = Math.PI / 2;
    col.position.z = -0.16;
    sg.add(col);
    sg.traverse((o) => { o.castShadow = false; o.frustumCulled = false; });
    v.model.add(sg); // visible from outside too (it replaced the model's own wheel)
    this.wheelAxis = n;
    this.wheelLocal = c;
    this.wheelWorld = new THREE.Vector3();
    this.wheelR = cfg.r;
    // windscreen cracks when the car is badly damaged
    const cr = new THREE.Mesh(new THREE.PlaneGeometry(1.2, 0.6), new THREE.MeshBasicMaterial({ map: (this.crack ||= crackTexture()), transparent: true, opacity: 0, depthWrite: false, fog: false }));
    cr.position.set(0, this.eye.y + 0.08, c.z - 0.25);
    cr.rotation.x = -0.9;
    cr.visible = false;
    g.add(cr);
    this.crackMesh = cr;
  }

  _buildCar(g, p, W, L, H, tall) {
    // fit: the interior GLB is scaled to this car's cabin; the driver's eye sits behind the GLB steering wheel
    const fl = tall ? 0.42 : 0.2; // carpet height above the ground
    const Sy = clamp((H - 0.07 - fl) / 2.4, 0.4, 0.62), Sz = tall ? 0.42 : 0.38, Sx = clamp((W - 0.14) / 4.4, 0.3, 0.46);
    const S = (this.fit = { x: Sx, y: Sy, z: Sz, dashDrop: 0.45, lift: 0.4 });
    const wc = toFinal(RAW_WHEEL.c, S); // wheel centre in interior frame
    wc[1] -= 0.06;
    const eyeZ = L * 0.03;
    const igz = eyeZ - 0.52 - wc[2]; // interior frame → car frame (z)
    const ig = (this.ig = new THREE.Group());
    ig.position.set(0, fl, igz);
    g.add(ig);
    this.eye = new THREE.Vector3(wc[0], fl + wc[1] + 0.4, eyeZ); // eye 42 cm above the (lowered) wheel hub
    const raw = (x, y, z) => new THREE.Vector3(z * Sx, fl + (y + rawLift(y, S)) * Sy, igz + x * Sz); // raw GLB point → car frame
    // live dials need the cluster's shape: gauges are created once the GLB (and so the aspect) is known
    this.gauges = new Gauges(false, 1.85); // canvas aspect ~ the GLB cluster glass (never resized after the first upload)
    this.mats ||= makeInteriorMaterials();
    this.hoodMat = new THREE.MeshPhysicalMaterial({ color: p.color ?? 0xcccccc, roughness: 0.35, metalness: 0.2, clearcoat: 1, clearcoatRoughness: 0.08, envMapIntensity: 1.1, emissive: p.color ?? 0xcccccc, emissiveIntensity: 0.22 });
    // hood + wipers
    this._buildHood(g, W, L, raw(-3.3, 1.58 - 0.45 + 0.3, 0), fl, Sy);
    // windscreen glass (tint band + dusty edges), cracks overlay
    const base = raw(-3.3, 1.0, 0), top = raw(-1.02, 2.22, 0);
    const wsLen = Math.hypot(top.y - base.y, top.z - base.z), ww = W - 0.3;
    this.glassMat = new THREE.MeshStandardMaterial({ color: 0xffffff, map: (this.dust ||= dustTexture()), roughness: 0.04, metalness: 0, transparent: true, opacity: 0.2, depthWrite: false, envMapIntensity: 1.6 });
    const ws = new THREE.Mesh(new THREE.PlaneGeometry(ww, wsLen), this.glassMat);
    ws.position.copy(base).add(top).multiplyScalar(0.5);
    ws.rotation.x = Math.atan2(top.z - base.z, top.y - base.y);
    ws.renderOrder = 5;
    g.add(ws);
    const cr = new THREE.Mesh(
      new THREE.PlaneGeometry(ww, wsLen),
      new THREE.MeshBasicMaterial({ map: (this.crack ||= crackTexture()), transparent: true, opacity: 0, depthWrite: false, fog: false })
    );
    cr.position.copy(ws.position);
    cr.position.z += 0.004;
    cr.rotation.copy(ws.rotation);
    cr.visible = false;
    g.add(cr);
    this.crackMesh = cr;
    // rear-view mirror face (over the GLB mirror housing) + side mirrors, all fed by the shared mirror render target
    const rvc = raw(-1.296, 1.985, 0);
    const rvw = 0.54 * Sx, rvh = 0.15 * Sy;
    const rv = new THREE.Mesh(mirrorGeo(rvw, rvh, 0.3, 0.7, 0.2, 0.8), new THREE.MeshBasicMaterial({ map: this.rt.texture }));
    rv.position.copy(rvc);
    rv.position.z += 0.004;
    rv.rotation.set(0.0, 0.0, 0);
    g.add(rv);
    this.rvMirror = rv;
    for (const s of [-1, 1]) {
      const mx = s * (W / 2 + 0.01), my = fl + 1.32 * Sy + 0.12, mz = raw(-2.25, 0, 0).z;
      const m = new THREE.Group();
      m.position.set(mx, my, mz);
      const dxz = this.eye.x - mx, dzz = this.eye.z - mz;
      m.rotation.y = 0.5 * Math.atan2(dxz, dzz);
      const shell = new THREE.Mesh(new RoundedBoxGeometry(0.2, 0.125, 0.085, 3, 0.04), this.hoodMat);
      shell.position.z = -0.045;
      m.add(shell);
      const rim = new THREE.Mesh(new RoundedBoxGeometry(0.2, 0.125, 0.012, 2, 0.04), M.plastic);
      rim.position.z = 0.0;
      m.add(rim);
      const u0 = s < 0 ? 0.7 : 0.02;
      const face = new THREE.Mesh(mirrorGeo(0.185, 0.108, u0, u0 + 0.28, 0.2, 0.8), new THREE.MeshBasicMaterial({ map: this.rt.texture }));
      face.position.z = 0.008;
      m.add(face);
      const arm = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.035, 0.07), M.plastic);
      arm.position.set(-s * 0.13, -0.05, -0.04);
      m.add(arm);
      g.add(m);
      this.mirrors.push(m);
    }
    // the interior GLB + steering wheel + the player's arms (async)
    const token = this.token;
    this.pending = loadInteriorGlb().then(({ body, wheel }) => {
      if (token !== this.token) return;
      const zones = splitZones(body, S);
      for (const [name, geo] of Object.entries(zones)) {
        let mat = this.mats[name];
        if (name === 'cluster') {
          geo.computeBoundingBox();
          const bb = geo.boundingBox, pos = geo.attributes.position, uv = geo.attributes.uv;
          for (let i = 0; i < pos.count; i++) uv.setXY(i, (pos.getX(i) - bb.min.x) / (bb.max.x - bb.min.x), (pos.getY(i) - bb.min.y) / (bb.max.y - bb.min.y));
          mat = this.gauges.mat;
        }
        if (!mat) continue;
        const mesh = new THREE.Mesh(geo, mat);
        mesh.matrixAutoUpdate = false;
        ig.add(mesh);
        if (name === 'cluster') this.cluster = mesh;
      }
      // steering wheel: rotates about its own axis
      const wheelMesh = new THREE.Mesh(wheelGeometry(wheel, S), this.mats.leatherWheel);
      const sg = (this.spin = new THREE.Group());
      sg.position.set(...wc);
      sg.add(wheelMesh);
      ig.add(sg);
      this.wheelAxis = new THREE.Vector3(0, 0.4223, 0.9064).normalize();
      this.wheelWorld = new THREE.Vector3(...wc).add(ig.position);
      this.wheelR = 0.175;
    });
  }

  _buildHood(g, W, L, cowl, fl, Sy) {
    // a crowned, body-coloured bonnet that starts under the dash lip and runs to the nose, falling away gently
    const nose = -L / 2 + 0.03, z0 = cowl.z + 0.2, len = z0 - nose, w0 = W * 0.86;
    const geo = new THREE.PlaneGeometry(1, 1, 22, 26);
    geo.rotateX(-Math.PI / 2);
    const P = geo.attributes.position;
    for (let i = 0; i < P.count; i++) {
      const u = P.getX(i) + 0.5, t = 1 - (P.getZ(i) + 0.5); // u: 0..1 across, t: 0 at cowl .. 1 at nose
      const hw = (w0 * (1 - 0.2 * t)) / 2, x = (u - 0.5) * 2 * hw, ax = Math.abs(x) / hw;
      const y = cowl.y + 0.015 - 0.12 * t + 0.03 * (1 - ax * ax) - 0.07 * Math.pow(ax, 5) - Math.max(0, t - 0.92) * 0.9 + 0.018 * Math.exp(-Math.pow((ax - 0.0) * 9, 2)) * (1 - t);
      P.setXYZ(i, x, y, z0 - t * len);
    }
    geo.computeVertexNormals();
    const hood = new THREE.Mesh(geo, this.hoodMat);
    g.add(hood);
    this.hoodMesh = hood;
    // wiper blades parked at the base of the screen
    for (const s of [-1, 1]) {
      const b = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.008, 0.016), M.plastic);
      b.position.set(s * 0.24 + 0.05, cowl.y + 0.03, cowl.z + 0.02 - 0.02);
      b.rotation.y = -s * 0.04;
      g.add(b);
    }
  }

  _buildBike(g, v, sport, p) {
    const barY = sport ? -0.36 : -0.25, barZ = sport ? -0.55 : -0.46, bw = sport ? 0.5 : 0.74; // [cockpit2] bars a little higher/nearer so the rider's hands show
    const bars = (this.bars = new THREE.Group());
    bars.position.set(0, barY, barZ);
    const tube = new THREE.Mesh(new THREE.CylinderGeometry(0.0115, 0.0115, bw, 12), M.chrome);
    tube.rotation.z = Math.PI / 2;
    bars.add(tube);
    // fork crown / clamp + headlamp shell
    bars.add(rbox(0.16, 0.035, 0.07, M.dash, 0, -0.03, 0.0, 0.01));
    const lamp = new THREE.Mesh(new THREE.SphereGeometry(0.15, 18, 12, 0, 6.3, 0, 1.4), std(p.color ?? 0xcccccc, 0.3, 0.6));
    lamp.scale.set(0.95, 0.75, 1.1);
    lamp.position.set(0, -0.09, -0.2);
    bars.add(lamp);
    // speedo pod
    const pod = new THREE.Group();
    pod.position.set(0, 0.07, -0.08);
    pod.rotation.x = -0.75;
    pod.add(rbox(0.25, 0.14, 0.05, M.dashTop, 0, 0, 0, 0.02));
    const face = new THREE.Mesh(new THREE.PlaneGeometry(0.225, 0.15), this.gauges.mat);
    face.position.z = 0.027;
    pod.add(face);
    bars.add(pod);
    this.arms = [];
    for (const s of [-1, 1]) {
      const grip = new THREE.Mesh(new THREE.CylinderGeometry(0.0175, 0.0175, 0.13, 12), M.leather);
      grip.rotation.z = Math.PI / 2;
      grip.position.set(s * (bw / 2 - 0.05), 0, 0);
      bars.add(grip);
      const lever = limb(new THREE.Vector3(s * (bw / 2 - 0.1), 0.02, -0.01), new THREE.Vector3(s * (bw / 2 - 0.02), 0.012, -0.12), 0.012, 0.01, M.chrome);
      bars.add(lever);
      // [cockpit2] grip anchor: the rider's hands (real rigged person, IK) hold here
      const gp = new THREE.Object3D();
      gp.position.set(s * (bw / 2 - 0.05), 0.005, 0);
      bars.add(gp);
      this.grips.push(gp);
      // mirror
      const mir = new THREE.Group();
      mir.position.set(s * (bw / 2 + 0.01), 0.0, 0.0);
      mir.add(limb(new THREE.Vector3(0, 0, 0), new THREE.Vector3(s * 0.06, 0.2, 0.02), 0.014, 0.014, M.dash));
      const head = new THREE.Group();
      head.position.set(s * 0.07, 0.25, 0.03);
      head.rotation.set(-0.15, -s * 0.45, 0);
      const shell = new THREE.Mesh(new THREE.SphereGeometry(0.055, 16, 12), M.dash);
      shell.scale.set(1.5, 1.1, 0.35);
      head.add(shell);
      const f = new THREE.Mesh(mirrorGeo(0.105, 0.075, 0.15, 0.85, 0.1, 0.9), new THREE.MeshBasicMaterial({ map: this.rt.texture }));
      f.position.z = 0.021;
      head.add(f);
      mir.add(head);
      bars.add(mir);
    }
    g.add(bars);
    // tank
    const tank = new THREE.Mesh(new THREE.SphereGeometry(0.5, 24, 16), std(p.color ?? 0xcccccc, 0.3, 0.55));
    tank.scale.set(sport ? 0.3 : 0.26, sport ? 0.2 : 0.16, sport ? 0.55 : 0.42);
    tank.position.set(0, sport ? -0.52 : -0.46, sport ? -0.22 : -0.15);
    g.add(tank);
    this.hoodMat = tank.material;
  }

  // ---------------------------------------------------------------- per-frame camera
  camera(camera, p, inp, rdt, snap) {
    if (p !== this.player) this._setup(p);
    this.used = true;
    const v = p.view;
    v.pivot.visible = false;
    v.root.updateMatrixWorld(true);
    this.t += rdt;
    this.dt = rdt; // [cockpit2]
    const d = this.debug;
    const sp = Math.abs(p.speed), amp = clamp(sp / 28, 0, 1);
    const rough = (p.rumble ? 2.4 : 1) * (p.onShoulder ? 1.8 : 1) * (p.scrape ? 2.5 : 1);
    const t = this.t;
    const bob = (Math.sin(t * 11.3) * 0.0016 + Math.sin(t * 29.7) * 0.0009 + Math.sin(t * 47.1) * 0.0006) * amp * rough;
    const sway = (Math.sin(t * 5.1) * 0.0012) * amp;
    // look: into turns + optional Q/E glance
    const glance = (this.keys.has('KeyE') ? -1 : 0) + (this.keys.has('KeyQ') ? 1 : 0);
    this.look += ((glance * 1.1) - this.look) * Math.min(1, rdt * 7);
    const yawT = -(inp?.steer || 0) * 0.07 * Math.min(1, sp / 8) + this.look;
    this.yawS = (this.yawS || 0) + (yawT - (this.yawS || 0)) * Math.min(1, rdt * 6);
    const eye = d?.eye ? _a.fromArray(d.eye) : _a.copy(this.eye);
    eye.x += -p.vx * 0.004 + sway;
    eye.y += bob;
    const pitchB = -0.05 + (p.accel ? clamp(-p.accel * 0.0015, -0.02, 0.02) : 0);
    _e.set(d?.pitch ?? pitchB + bob * 2, d?.yaw ?? this.yawS, (this.bike ? 0 : -(inp?.steer || 0) * 0.01) + sway * 2);
    _q.setFromEuler(_e);
    _m.compose(eye, _q, _one);
    _m.premultiply(v.model.matrixWorld);
    _m.decompose(camera.position, camera.quaternion, _b);
    const port = camera.aspect < 1;
    return d?.fov ?? ((port ? 80 : 66) + Math.min(8, sp * 0.1) + (p.nitroOn ? 7 : 0));
  }

  // after the world pass: mirror, then draw the player's cockpit over it
  render(renderer, scene, camera) {
    const p = this.player;
    const on = this.used && p && p.view && this.group;
    this.used = false;
    if (!on) {
      if (p && p.view && !p.view.pivot.visible) p.view.pivot.visible = true;
      if (this.own && this.group) this.group.visible = false; // [cockpit3] the cockpit arms live in the car: not in chase view
      if (this.glassSwap) for (const [o, tint] of this.glassSwap) o.material = tint; // tinted glass from outside
      return;
    }
    if (this.group) this.group.visible = true;
    if (this.own && this.glassSwap) for (const [o, , clr] of this.glassSwap) o.material = clr; // clear glass from inside
    const v = p.view, model = v.model;
    v.root.updateMatrixWorld(true);
    const S = gS();
    const night = (S?.night || 0) > 0.5;
    this.frame++;
    this.fill.intensity = night ? 0.25 : 0.18;
    this.cl.intensity = night ? 0.9 : 0;
    if (this.mats) { this.mats.roof.emissiveIntensity = this.mats.pillar.emissiveIntensity = night ? 0.04 : 0.5; } // [cockpit2] fake bounce light only by day
    // rear-view mirror: the world looking backwards, every other frame
    if (this.frame % 3 === 0) {
      _m.compose(_v.set(this.bike ? 0 : -this.eye.x * 0 + 0, this.eye.y + 0.05, this.eye.z + (this.bike ? 0.6 : 0.5)), _q.setFromEuler(_e.set(0.0, Math.PI, 0)), _one);
      _m.premultiply(model.matrixWorld);
      _m.decompose(this.mcam.position, this.mcam.quaternion, _b);
      this.mcam.fov = this.bike ? 26 : 24;
      this.mcam.updateProjectionMatrix();
      this.mcam.updateMatrixWorld(true);
      const prev = renderer.getRenderTarget();
      const ac0 = renderer.autoClear;
      renderer.autoClear = true;
      renderer.setRenderTarget(this.rt);
      renderer.render(scene, this.mcam);
      renderer.setRenderTarget(prev);
      renderer.autoClear = ac0;
    }
    // animate: gauges, wheel, arms, damage
    if (this.gauges && this.frame % 2 === 1) this.gauges.draw(p, S, night, 0.033);
    const steer = clamp((p.view && S?.inp?.steer) || 0, -1, 1);
    this.wang = (this.wang || 0) + (-steer * 1.1 - (this.wang || 0)) * Math.min(1, (this.dt || 0.016) * 14); // [cockpit2] eased wheel angle
    if (this.spin && this.wheelAxis) {
      if (this.own) this.spin.quaternion.setFromAxisAngle(this.wheelAxis, this.wang).multiply(this.spinBase); // [cockpit3] tilt kept
      else this.spin.quaternion.setFromAxisAngle(this.wheelAxis, this.wang);
    }
    if (this.bars) this.bars.rotation.y = -steer * 0.28;
    this.group.updateMatrixWorld(true);
    // [cockpit3] own interior: the pivot (car body + interior + this group) is drawn in the interior pass, in the
    // car root's frame; the world bend and road lift are switched off for it (they are relative to the camera)
    let ownPar = null, ownVis = false, cx0 = 0, cy0 = 0, ek0 = 0;
    if (this.own) {
      ownPar = v.pivot.parent;
      ownVis = v.pivot.visible;
      this.iroot.add(v.pivot);
      v.pivot.visible = true;
      this.iroot.updateMatrixWorld(true);
      this.wheelWorld.copy(this.wheelLocal).applyMatrix4(model.matrixWorld);
      this.wheelAxisW = (this.wheelAxisW || new THREE.Vector3()).copy(this.wheelAxis).transformDirection(model.matrixWorld);
      cx0 = curveU.value.x; cy0 = curveU.value.y; ek0 = elevU.uElevK.value;
      curveU.value.set(0, 0);
      elevU.uElevK.value = 0;
    }
    if (!this.bike && this.wheelWorld) {
      // the player's own arms (real rigged person, sit_drive), hands kept on the rim of the turning wheel
      this.driver ||= new DriverRig(this.group);
      if (!this.driver.person) this.driver.ensure(4242 + (p.spec.model || '').length, this.eye);
      this.driver.update(this.dt || 0.016, { centre: this.wheelWorld, axis: this.own ? this.wheelAxisW : this.wheelAxis, radius: this.wheelR }, this.wang);
    }
    const gi = _m.copy(this.group.matrixWorld).invert();
    if (this.bike && this.grips.length === 2) {
      this.driver ||= new DriverRig(this.group);
      if (!this.driver.person) this.driver.ensure(777 + this.grips.length, this.eye);
      this.driver.updateTargets(this.dt || 0.016, this.grips.map((o) => o.getWorldPosition(new THREE.Vector3())));
    }
    for (const a of this.arms) {
      a.hand.getWorldPosition(_v);
      _v.applyMatrix4(gi);
      a.arm.position.copy(a.elbow);
      a.arm.lookAt(_v);
      const len = a.elbow.distanceTo(_v);
      a.arm.scale.set(1, 1, len);
    }
    const dmg = clamp(S?.damage ?? 0, 0, 1);
    if (this.crackMesh) {
      this.crackMesh.visible = dmg > 0.45;
      this.crackMesh.material.opacity = clamp((dmg - 0.45) * 2.2, 0, 0.9);
    }
    // interior camera = main camera expressed in the model frame (own interior: the root's frame, where the pivot now is)
    _m.copy(this.own ? v.root.matrixWorld : model.matrixWorld).invert().multiply(camera.matrixWorld);
    const ic = this.icam;
    _m.decompose(ic.position, ic.quaternion, ic.scale);
    if (S?.camPitchQ) ic.quaternion.multiply(_q.copy(S.camPitchQ).invert()); // [elev] the cabin tilts with the car: no grade pitch inside
    ic.fov = camera.fov;
    ic.aspect = camera.aspect;
    ic.filmOffset = camera.filmOffset;
    ic.updateProjectionMatrix();
    this._syncLights(model);
    const ac = renderer.autoClear;
    renderer.autoClear = false;
    renderer.clearDepth();
    renderer.render(this.iscene, ic);
    renderer.autoClear = ac;
    if (this.own) { // [cockpit3] put the car back in the world
      ownPar.add(v.pivot);
      v.pivot.visible = ownVis;
      curveU.value.set(cx0, cy0);
      elevU.uElevK.value = ek0;
    }
  }

  _syncLights(model) {
    const w = this.world, is = this.iscene, s = this.scene;
    is.fog = s.fog;
    is.environment = s.environment;
    is.environmentIntensity = (s.environmentIntensity ?? 1) * 0.7;
    is.environmentRotation.copy(s.environmentRotation);
    this.hemi.color.copy(w.hemi.color);
    this.hemi.groundColor.copy(w.hemi.groundColor);
    this.hemi.intensity = w.hemi.intensity * 0.8;
    this.sun.color.copy(w.sun.color);
    this.sun.intensity = w.sun.intensity;
    model.getWorldQuaternion(_q).invert();
    this.sun.position.copy(w.sun.position).applyQuaternion(_q);
  }
}
