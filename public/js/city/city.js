// [city] Free roam in Lahore DHA Phases 6, 7 and 8 (city.html). Reuses the motorway game's renderer pipeline (PostFX,
// sky / sun / reflections from World), real car models (high-detail player copies), free-driving physics, first-person
// cockpit, engine sound and people; the city itself is cityworld.js. Drive anywhere: buildings and lakes are solid.
import * as THREE from 'three';
import { PLAYER_VEHICLES } from '../config.js';
import { World } from '../world.js';
import { PostFX, installShadowTagging } from '../postfx.js';
import { loadModels, loadHd } from '../models.js';
import { getModel } from '../vehicles.js';
import { Player } from '../player.js';
import { Cockpit, nextCamMode, CAM_COCKPIT } from '../cockpit.js';
import { initInput, readInput } from '../input.js';
import { Sound } from '../audio.js';
import * as People from '../people.js';
import * as Tune from '../tuning.js';
import { setPlate } from '../plates.js';
import { CityWorld } from './cityworld.js';
import { buildGraph, Signals, roundabouts, landmarks, Traffic } from './citylife.js';

const $ = (id) => document.getElementById(id);
const TOUCH = matchMedia('(pointer: coarse)').matches;
const status = (t) => ($('city-status').textContent = t);

// ---------------------------------------------------------------- renderer, scene, sky
const canvas = $('game');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: !TOUCH, powerPreference: 'high-performance' });
renderer.setPixelRatio(Math.min(devicePixelRatio || 1, TOUCH ? 1.5 : 2));
renderer.toneMapping = THREE.ACESFilmicToneMapping;
const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(60, 1, 0.3, 6000);
scene.add(camera);
const resize = () => {
  renderer.setSize(innerWidth, innerHeight, false);
  camera.aspect = innerWidth / innerHeight;
  camera.updateProjectionMatrix();
};
addEventListener('resize', resize);
resize();
installShadowTagging();
const world = new World(scene, renderer);
world.hideMotorway();
const weather = new URLSearchParams(location.search).get('weather') || 'day';
world.setWeather(weather);
scene.fog && (scene.fog.near = 250, scene.fog.far = 2600); // a city is seen further than the motorway's haze
const fx = new PostFX(renderer, scene, camera, { touch: TOUCH });
fx.bindSun(world.sun);

// ---------------------------------------------------------------- profile (the same garage as the motorway game)
let profile;
try { profile = JSON.parse(localStorage.getItem('m2-profile')); } catch {}
if (!profile || !PLAYER_VEHICLES[profile.vehicle]) profile = { vehicle: 'corolla', color: '#d62828', name: 'Driver' };
profile = Tune.initProfile(profile);
if (PLAYER_VEHICLES[profile.vehicle].kind === 'horse') profile.vehicle = 'corolla'; // no horses in DHA traffic

const sound = new Sound();
const S = { camMode: 0, inp: null, camYaw: 0 };
window.__m2 = { S, camera, scene, THREE }; // cockpit.js reads S through this
let player = null, city = null, cockpit = null, graph = null, signals = null, marks = [], traffic = null;

(async () => {
  status('Loading cars…');
  await loadModels(getModel);
  const spec = PLAYER_VEHICLES[profile.vehicle];
  await loadHd(spec.model);
  People.loadPeople('core');
  status('Loading DHA Phases 6, 7 and 8…');
  const data = await (await fetch('/assets/city/dha.json')).json();
  status(`Building ${data.buildings.length.toLocaleString()} buildings and ${data.roads.length.toLocaleString()} roads…`);
  await new Promise((r) => setTimeout(r, 30));
  city = new CityWorld(scene, world, data, { touch: TOUCH });
  city.setNight(world.night ?? (weather === 'night' ? 1 : 0));
  status('Junctions, signals, landmarks and traffic…');
  await new Promise((r) => setTimeout(r, 20));
  graph = buildGraph(city);
  city.roundaboutCentres = roundabouts(scene, city, data.roundabouts || []);
  signals = new Signals(scene, graph, city, data.signals || []);
  marks = landmarks(scene, city);
  // the car
  player = new Player(scene, profile.vehicle, profile.color, Tune.tuneOf(profile));
  Tune.applyLooks?.(player.view, profile.vehicle, Tune.tuneOf(profile), profile.color);
  if (profile.plate) setPlate(player.view, profile.plate);
  player.alwaysFree = true;
  player.freeZone = () => true;
  player.onPave = (x, z) => city.drivable(x, z);
  // start on a main road in Phase 6, near the DHA Sports Club
  const club = city.pois.find((p) => /sports (club|complex)/i.test(p.n)) || { x: 0, z: 0 };
  const sp = city.spawnNear(club.x, club.z);
  spawn(sp);
  traffic = new Traffic(scene, graph, signals, { max: TOUCH ? 22 : 46 });
  cockpit = new Cockpit(scene, renderer, world);
  Object.assign(window.__m2, { city, player, cockpit, world, fx, graph, signals, marks, traffic });
  drawMapBase();
  $('city-load').remove();
  $('city-hud').classList.remove('hidden');
  toast('Free roam: DHA Lahore Phases 6, 7 and 8. Drive anywhere.');
})().catch((e) => {
  console.error(e);
  status('Could not load the map: ' + (e?.message || e));
});

function spawn(sp) {
  player.reset(sp.x, sp.z);
  player._enterFree();
  player.yaw = sp.yaw;
  player.sv = player.speed = 0;
  S.camYaw = sp.yaw;
  player.apply();
}

// ---------------------------------------------------------------- input
initInput((code) => {
  sound.init();
  if (code === 'KeyC') S.camMode = nextCamMode(S.camMode);
  else if (code === 'KeyM') toggleMute();
  else if (code === 'KeyR' && player && city) spawn({ ...city.spawnNear(player.x, player.z) });
  else if (code === 'Escape') location.href = '/';
});
addEventListener('pointerdown', () => sound.init(), { once: true });
$('btn-cam').onclick = () => (S.camMode = nextCamMode(S.camMode));
const toggleMute = () => { sound.setMuted(!sound.muted); $('btn-mute').classList.toggle('off', !!sound.muted); };
$('btn-mute').onclick = toggleMute;

// ---------------------------------------------------------------- cameras
const _pitchQ = new THREE.Quaternion();
function chaseCam(p, rdt) {
  const h = p.view.h;
  const dist = p.isBike ? 4.6 : 5.2 + h * 1.1, height = p.isBike ? 2.0 : 1.75 + h * 0.8;
  let d = p.yaw - S.camYaw;
  d = Math.atan2(Math.sin(d), Math.cos(d));
  S.camYaw += d * (1 - Math.exp(-rdt * 3.4));
  const sx = Math.sin(S.camYaw), cz = Math.cos(S.camYaw), back = dist + Math.min(3, p.speed * 0.05);
  camera.position.set(p.x + sx * back, height, p.z + cz * back);
  camera.lookAt(p.x - sx * 12, h * 0.55, p.z - cz * 12);
  return 60 + Math.min(14, p.speed * 0.25);
}
function updateCamera(rdt) {
  const p = player;
  let fov = 60;
  if (S.camMode === CAM_COCKPIT && !p.isHorse) fov = cockpit.camera(camera, p, S.inp, rdt, false);
  else if (S.camMode === 1) {
    const fx_ = -Math.sin(p.yaw), fz = -Math.cos(p.yaw), y = Math.max(0.85, p.view.h * 0.62);
    camera.position.set(p.x + fx_ * (p.hl + 0.25), y, p.z + fz * (p.hl + 0.25));
    camera.lookAt(p.x + fx_ * 30, y - 0.25, p.z + fz * 30);
    fov = 66;
  } else fov = chaseCam(p, rdt);
  if (S.debugCam) fov = S.debugCam(camera, p) || fov; // dev hook (tests)
  People.PEOPLE_FLAGS.hidePlayerDriver = S.camMode !== 0;
  camera.fov += (fov - camera.fov) * Math.min(1, rdt * 3);
  camera.updateProjectionMatrix();
  void _pitchQ;
}

// ---------------------------------------------------------------- HUD + minimap
const mapCv = $('city-map'), mapG = mapCv.getContext('2d');
let base = null, baseScale = 1, baseX0 = 0, baseZ0 = 0;
function drawMapBase() {
  const b = city.bounds, W = 2048;
  baseScale = W / Math.max(b.x1 - b.x0, b.z1 - b.z0);
  baseX0 = b.x0; baseZ0 = b.z0;
  base = document.createElement('canvas');
  base.width = base.height = W;
  const g = base.getContext('2d');
  g.fillStyle = '#2a2f27';
  g.fillRect(0, 0, W, W);
  const poly = (pts, fill) => {
    g.beginPath();
    for (let i = 0; i < pts.length; i += 2) g[i ? 'lineTo' : 'moveTo']((pts[i] - baseX0) * baseScale, (pts[i + 1] - baseZ0) * baseScale);
    g.closePath();
    g.fillStyle = fill;
    g.fill();
  };
  for (const a of city.areas) poly(a.pts, a.k === 'water' ? '#2f5f7a' : a.k === 'park' || a.k === 'wood' || a.k === 'pitch' ? '#3f6a37' : '#3a3d36');
  for (const bl of city.blds) poly(bl.pts, '#6a6a62');
  g.lineCap = g.lineJoin = 'round';
  for (const r of [...city.roads].sort((a, b) => b.c - a.c)) {
    if (r.c > 8) continue;
    g.beginPath();
    for (let i = 0; i < r.pts.length; i += 2) g[i ? 'lineTo' : 'moveTo']((r.pts[i] - baseX0) * baseScale, (r.pts[i + 1] - baseZ0) * baseScale);
    g.strokeStyle = r.c <= 2 ? '#f0c64a' : r.c <= 3 ? '#e8e2cf' : '#bdb8a8';
    g.lineWidth = Math.max(1, r.w * baseScale * (r.c <= 3 ? 1.6 : 1.2));
    g.stroke();
  }
}
const ICON = { restaurant: '#ff4d4d', fast_food: '#ff4d4d', cafe: '#ff9f43', dessert: '#ff9fd0', mall: '#f5c542', supermarket: '#f5c542', office: '#4da3ff', university: '#4cd964', college: '#4cd964', school: '#4cd964', hospital: '#ffffff', place_of_worship: '#2ecc71', fuel: '#ffd400' };
function drawMap() {
  if (!base) return;
  const W = mapCv.width, p = player, zoom = 2.2; // map px per base px
  mapG.save();
  mapG.clearRect(0, 0, W, W);
  mapG.beginPath();
  mapG.arc(W / 2, W / 2, W / 2, 0, Math.PI * 2);
  mapG.clip();
  mapG.translate(W / 2, W / 2);
  mapG.rotate(p.yaw); // heading up
  mapG.scale(zoom, zoom);
  mapG.translate(-(p.x - baseX0) * baseScale, -(p.z - baseZ0) * baseScale);
  mapG.drawImage(base, 0, 0);
  for (const m of marks) {
    const c = ICON[m.k];
    if (!c) continue;
    mapG.fillStyle = c;
    mapG.beginPath();
    mapG.arc((m.sx - baseX0) * baseScale, (m.sz - baseZ0) * baseScale, 3.2 / zoom * 2, 0, Math.PI * 2);
    mapG.fill();
  }
  mapG.fillStyle = '#fff';
  for (const c of traffic?.cars || []) mapG.fillRect((c.x - baseX0) * baseScale - 0.6, (c.z - baseZ0) * baseScale - 0.6, 1.2, 1.2);
  mapG.restore();
  mapG.fillStyle = '#ff3b30';
  mapG.beginPath();
  mapG.moveTo(W / 2, W / 2 - 9);
  mapG.lineTo(W / 2 + 6, W / 2 + 7);
  mapG.lineTo(W / 2 - 6, W / 2 + 7);
  mapG.closePath();
  mapG.fill();
}
let whereT = 0;
function hud(dt) {
  const p = player;
  $('h-speed').textContent = Math.round(p.speed * 3.6);
  $('h-gear').textContent = p.reversing ? 'R' : p.speed < 0.5 ? 'N' : String(p.gear);
  if ((whereT -= dt) <= 0) {
    whereT = 0.5;
    let near = null, nd = 70;
    for (const m of marks) { const d = Math.hypot(m.sx - p.x, m.sz - p.z); if (d < nd) (nd = d), (near = m); }
    $('cw-road').textContent = near ? near.n : city.roadNameAt(p.x, p.z) || 'DHA Lahore';
    $('cw-phase').textContent = 'DHA ' + city.phaseAt(p.x, p.z);
  }
  drawMap();
}
function toast(t) {
  const el = document.createElement('div');
  el.className = 'toast';
  el.textContent = t;
  $('toasts').appendChild(el);
  setTimeout(() => el.remove(), 4000);
}

// ---------------------------------------------------------------- loop
let last = performance.now();
function frame(now) {
  requestAnimationFrame(frame);
  const rdt = Math.min(0.05, Math.max(0.0005, (now - last) / 1000));
  last = now;
  if (player && city) {
    const inp = (S.inp = readInput(rdt));
    player.update(rdt, inp, 0);
    signals.update(rdt);
    traffic.update(rdt, player);
    const hitCar = traffic.hit(player); // bump: both stop, the player bounces back a little
    if (hitCar) {
      if (Math.abs(player.sv) > 3) sound.crash?.(Math.min(1, Math.abs(player.sv) / 20));
      player.x -= -Math.sin(player.yaw) * Math.sign(player.sv) * 0.4;
      player.z -= -Math.cos(player.yaw) * Math.sign(player.sv) * 0.4;
      player.sv *= -0.25;
      player.speed = Math.abs(player.sv);
      hitCar.v = 0;
    }
    updateCamera(rdt);
    hud(rdt);
    const kind = player.spec.model === 'bike70' ? 'bike70' : player.spec.model === 'bike1000' ? 'bike1000' : 'car';
    sound.engine(player.rpm, inp.throttle * 0.8, kind, true, player.spec.stage | 0, 0, player.spec.model);
    sound.road?.(player.speed, player.braking && player.speed > 12 ? 0.6 : 0, player.scrape ? 1 : 0, 0);
    sound.horn?.(!!inp.horn, kind);
  } else {
    camera.position.set(0, 400, 600);
    camera.lookAt(0, 0, 0);
  }
  world.updateSky(camera);
  People.tick(camera, rdt);
  fx.render(rdt, renderer.toneMappingExposure);
  cockpit?.render(renderer, scene, camera);
}
requestAnimationFrame(frame);
