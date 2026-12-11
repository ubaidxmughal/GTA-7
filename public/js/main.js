// M2 Motorway Rush — game orchestration: modes, race loop, collisions, scoring, camera, HUD, network.
import * as THREE from 'three';
import { LANE_X, PLACES, SERVICE, ROUTES, WEATHER, PLAYER_VEHICLES, PRE_TIME, clamp, kmToZ, zToKm, curveAt, roadBend, limitFor } from './config.js';
import { loadRoadProfile } from '../assets/road/roadProfile.js'; // [road]
import { ROAD_BEND } from './road.js'; // [road]
import { curveU, PU, setRoadElevation, updateElevCam, elevSlope } from './bend.js'; // [elev]
import { World, RIVER_U } from './world.js';
import { Grass } from './grass.js'; // [scenery]
import { RAIL_GAPS } from './restlayout.js'; // [scenery] no grass on service-area pavement
import { Traffic } from './traffic.js';
import { Effects, Glow } from './effects.js';
import { Sound, bindVolumeUI } from './audio.js'; // [audio] + bindVolumeUI
import { initInput, readInput } from './input.js';
import { Net } from './net.js';
import { Player, createRiderPivot } from './player.js';
import { HorseAudio, horseFpvCam } from './horse.js'; // [horse]
import { Remotes } from './remote.js';
import { makeVehicle, getModel } from './vehicles.js';
import { loadModels, loadHd, hdKey } from './models.js'; // [cars] + high-detail player cars
import * as UI from './ui.js';
import { initMenu } from './menu2.js'; // [menu2]
import * as Tune from './tuning.js';
import { Cockpit, nextCamMode, CAM_COCKPIT } from './cockpit.js'; // [cockpit]
import { setPlate } from './plates.js'; // [plates]
import { Police } from './police.js'; // [police]
import { Fuel } from './fuel.js'; // [rest]
import { Rest } from './rest.js'; // [rest]
import * as People from './people.js'; // [people]
import { Ambient } from './ambient.js'; // [people]
import { dmgfx, loadSavedDamage, saveDamage } from './damagefx.js'; // [damage]
import { EngineFx } from './enginefx.js'; // [damage]
import { crumpleWreck } from './damage.js'; // [damage]
import { PostFX, installShadowTagging } from './postfx.js'; // [render]
import { warmScene } from './warmup.js'; // [render]
import { BEAM } from './headlight.js'; // [integrate]
import { rollWheels } from './wheels.js'; // [wheels]

const { $ } = UI;
const TOUCH = matchMedia('(pointer: coarse)').matches;
const rnd = (a = 1) => (Math.random() * 2 - 1) * a;

// ------------------------------------------------------------------ renderer & scene
const canvas = $('game');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: !TOUCH, powerPreference: 'high-performance' });
let pixelRatio = Math.min(devicePixelRatio || 1, TOUCH ? 1.5 : 2);
renderer.setPixelRatio(pixelRatio);
renderer.toneMapping = THREE.ACESFilmicToneMapping;
const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(60, 1, 0.3, 4000);
scene.add(camera);

function resize() {
  renderer.setSize(innerWidth, innerHeight, false);
  camera.aspect = innerWidth / innerHeight;
  camera.updateProjectionMatrix();
}
addEventListener('resize', resize);
resize();

installShadowTagging(); // [render] lit meshes receive / vehicles cast sun shadows
const world = new World(scene, renderer);
const grass = new Grass(scene, { rivers: RIVER_U, rest: RAIL_GAPS, touch: TOUCH }); // [scenery] roadside grass
const fx = new PostFX(renderer, scene, camera, { touch: TOUCH }); // [render] AA, AO, bloom, grade, shadows
fx.bindSun(world.sun); // [render]
const traffic = new Traffic(scene);
const ambient = new Ambient(scene); // [people] villagers, horse riders, street dogs beyond the fence
const effects = new Effects(scene);
const glow = new Glow(scene, 4000);
const sound = new Sound();
bindVolumeUI(sound); // [audio] master volume slider + mute (remembered)
const net = new Net();
const remotes = new Remotes(scene, $('tags'));
const hud = new UI.Hud();
const cockpit = new Cockpit(scene, renderer, world); // [cockpit]

const SPOT = BEAM; // [integrate] dipped-beam headlight intensities (headlight.js); was { day: 0, sunset: 35, night: 140, fog: 60 }
const FINISH_INPUT = { throttle: 0, brake: 0.3, steer: 0, nitro: false, horn: false };
const EXHAUST = { truck: [1.05, 2.95, -2.5], tanker: [1.05, 2.95, -2.95], coach: [0.8, 0.45, 5.9], tractor: [0.5, 2.7, -3.9] };
const PREVIEW = { km: 105.9, x: -15.8 };

// ------------------------------------------------------------------ state
const profile = UI.loadProfile();
const S = {
  ui: 'menu',
  myId: 0, code: '', lan: [], lobby: null,
  race: null, route: null, inRace: false, epoch: 0, startZ: 0, endZ: 0,
  player: null, inp: null,
  finished: false, finishTime: 0, finishedIds: new Map(),
  score: 0, combo: 0, comboT: 0, closeCalls: 0, topSpeed: 0,
  slowmo: 0, trafficLag: 0, respawnT: 0, crashAng: 0, bumpT: 0, shoulderT: 0,
  camMode: 0, spec: null, watchOthers: false, camX: -8,
  lastBeep: 99, goShown: false, sendAcc: 0, lastPlace: null, hornWas: false, skidPrev: null, dogWarnT: 0,
  attract: false, attractT0: 0,
  weather: 'day', night: 0,
  wanted: { stars: 0, seen: false }, // [police]
  fuel: null, restHold: false, // [rest] S.fuel = { litres, capacity, enabled, grade }
  damage: 0, // [damage] player body health 0 pristine .. 1 wrecked (S.repairCar() is set by damagefx)
};
// [rest] fuel system + real service areas / pump stops
const fuel = new Fuel(S, profile);
const rest = new Rest(scene, world, { S, profile, save: () => UI.saveProfile(profile), refresh: () => garage.refresh(), toast: (t, k) => UI.toast(t, k), hud, sound });

// [police] Motorway Police (client-local wanted level; see police.js)
const police = new Police({
  scene, glow, effects, sound, hud, UI, traffic, S, camera, profile, // [police2] profile: plate on the challan
  crash: (o, impact, side) => {
    const p = S.player;
    if (!p || p.crashed) return;
    crash(p, o, { nx: Math.sign(p.x - o.x) || 1, nz: 0, depth: 0 }, impact, side);
  },
  payFine: (rs) => {
    const paid = Math.min(rs, Math.max(0, profile.money));
    profile.money = Math.round(profile.money - paid);
    UI.saveProfile(profile);
    garage.refresh();
    return paid;
  },
});
dmgfx.init(scene, effects, sound, S); // [damage]
const engFx = new EngineFx(sound, effects); // [damage]

// ------------------------------------------------------------------ weather / attract scene
function setWeather(key) {
  if (!WEATHER[key]) key = 'day';
  world.setWeather(key);
  fx.setWeather(key); // [render]
  S.weather = key;
  S.night = WEATHER[key].glow;
  Tune.setNight(S.night);
  if (S.player) S.player.spot.intensity = SPOT[key] * (S.player.isHorse ? 0.1 : 1); // [horse] fill, not a headlight [integrate] 0.1 of the beam value
  rest.setNight(S.night); // [rest]
}

let preview = null;
function makePreview() {
  removePreview();
  const spec = PLAYER_VEHICLES[profile.vehicle];
  const v = makeVehicle(spec.model, profile.color, { hd: true }); // [cars]
  if (!hdKey(spec.model)) loadHd(spec.model).then((ok) => ok && S.attract && PLAYER_VEHICLES[profile.vehicle]?.model === spec.model && makePreview()); // swap in the detailed car when it arrives
  Tune.applyLooks(v, profile.vehicle, Tune.tuneOf(profile), profile.color);
  setPlate(v, profile.plate); // [plates]
  if (spec.kind === 'bike') createRiderPivot(v, spec.model === 'bike1000', profile.color);
  else People.seatVehicle(v, spec.model, 31337, { passengers: false }); // [people]
  v.root.position.set(PREVIEW.x, 0, kmToZ(PREVIEW.km));
  v.root.rotation.y = -0.1;
  scene.add(v.root);
  preview = v;
}
function removePreview() {
  if (preview) People.unseatVehicle(preview), scene.remove(preview.root); // [people]
  preview = null;
}

function startAttract() {
  S.attract = true;
  S.attractT0 = performance.now();
  setWeather(S.lobby ? S.lobby.settings.weather : 'sunset');
  world.setRoute(null);
  traffic.configure({ seed: 7, density: 'normal', fromKm: PREVIEW.km - 3, toKm: PREVIEW.km + 9, wrap: true });
  makePreview();
  attractCam(0);
  world.update(camera, true);
}

function updateAttract(dt) {
  preview?.tick?.(dt, 0); // [horse] idle animation of the garage horse
  const t = (performance.now() - S.attractT0) / 1000;
  if (preview) rollWheels(preview, 0, dt, Math.sin(t * 0.45) * 0.42 * Math.min(1, t / 3)); // [wheels] parked: the front wheels turn lock to lock
  const [cx, cy] = curveAt(PREVIEW.km);
  curveU.value.set(cx, cy);
  traffic.update(t * 1000 + 60000, camera.position.z, kmToZ(PREVIEW.km));
  attractCam(t);
  sound.silence();
}

function attractCam(t) {
  const pz = kmToZ(PREVIEW.km);
  if (S.ui === 'tune' || S.ui === 'showroom') return tuneCam((performance.now() - (S.tuneT0 || 0)) / 1000, pz); // [menu2] showroom orbits the ride too
  // stand on the hard shoulder in front of the car; traffic streams past on the right
  const a = Math.sin(t * 0.1) * 0.5;
  const R = 8.6;
  camera.position.set(clamp(PREVIEW.x + Math.sin(a) * R + 1.2, -16.9, -13.9), 1.45 + Math.sin(t * 0.17) * 0.25, pz - Math.cos(a) * R);
  camera.lookAt(PREVIEW.x + 0.9, 0.9, pz + 2);
  camera.fov = 50;
  camera.filmOffset = innerWidth > 980 && S.ui !== 'results' ? -5.5 : 0;
  camera.updateProjectionMatrix();
}
// Stage Tune Garage: slow crane shot that swings from the front, over the roof, to the rear (spoiler, stripes)
function tuneCam(t, pz) {
  const ph = (1 - Math.cos(t * 0.16)) / 2; // 0 front … 1 rear
  const a = ph * Math.PI;
  const tall = innerHeight > innerWidth; // phone portrait: the shop covers the bottom, keep the car up top
  const R = tall ? 10.5 : 7.2;
  const side = Math.sin(a); // mid-swing: a drone-style pass high above the slow lane
  const h = 1.95 + side * (tall ? 5.6 : 4.2) + (tall ? 0.6 : 0);
  const cx = Math.min(PREVIEW.x + 1.6 + side * (tall ? 6.4 : 3.4), tall ? -8 : -11), cz = pz - Math.cos(a) * R;
  camera.position.set(cx, h, cz);
  let ly = 0.55;
  if (tall) {
    // aim below the car so it sits in the top third, above the shop panel
    const D = Math.hypot(cx - PREVIEW.x, cz - pz);
    ly = h - D * Math.tan(Math.atan2(h - 0.7, D) + 0.33);
  }
  camera.lookAt(PREVIEW.x + 0.2, ly, pz);
  camera.fov = tall ? 58 : 46;
  if (!tall && innerHeight <= 520) {
    // landscape phone: the shop is a narrow column on the left (style.css) → centre the car in the space right of it
    const pf = (Math.min(400, innerWidth * 0.52) + 24) / innerWidth;
    camera.filmOffset = -pf * camera.filmGauge * camera.aspect * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2));
  } else camera.filmOffset = !tall && innerWidth > 980 ? -6.5 : 0;
  camera.updateProjectionMatrix();
}

// ------------------------------------------------------------------ UI wiring
const garage = new UI.Garage(profile, (what) => {
  S.plate = profile.plate?.t; // [plates]
  if (S.lobby) net.send({ t: 'profile', name: profile.name, vehicle: profile.vehicle, color: profile.color, tune: Tune.netTune(profile) });
  if (what !== 'name' && S.attract) makePreview();
});
// Stage Tune Garage screen (opened from the garage in the menu or lobby)
garage.onShop = (open) => {
  if (open) {
    if (S.ui !== 'menu' && S.ui !== 'lobby') return;
    S.shopBack = S.ui;
    S.ui = 'tune';
    UI.screen('tune');
    garage.shop.show(true);
    S.tuneT0 = performance.now();
  } else if (S.ui === 'tune') {
    garage.shop.show(false);
    if (S.shopBack === 'lobby' && S.lobby) showLobby();
    else showMenu();
  }
};
S.plate = profile.plate?.t; // [plates] player plate text
UI.fillSettings((key, value) => net.send({ t: 'settings', [key]: value }));
// [menu2] game-style main menu, showroom and lobby cards
const menu = initMenu({ garage, profile, S, screen: UI.screen, showMenu: () => showMenu(), showLobby: () => showLobby() });

function setStatus(text) {
  $('menu-status').textContent = text;
}
function showMenu() {
  S.ui = 'menu';
  UI.screen('menu');
  garage.mount('garage-menu');
  garage.locked = false;
  menu?.refreshRide(); // [menu2]
}
function showLobby() {
  S.ui = 'lobby';
  UI.screen('lobby');
  garage.mount('garage-lobby');
  garage.locked = false;
  if (S.lobby) UI.renderLobby(S.lobby, S.myId);
  menu?.syncLobby(); // [menu2]
  if (!S.attract) startAttract();
  else if (S.lobby) setWeather(S.lobby.settings.weather);
}
function leaveToMenu() {
  net.close();
  S.lobby = null;
  S.myId = 0;
  if (S.race) endRaceLocal();
  showMenu();
  setWeather('sunset');
}

let connecting = false;
async function join(create, code) {
  sound.init();
  if (connecting) return;
  connecting = true;
  setStatus('Connecting…');
  const host = create ? '' : friendHost(); // [integrate] join a room on another computer's game server
  const ok = await net.connect(host);
  connecting = false;
  if (!ok) {
    if (!create) return setStatus(host ? `Could not reach ${host}. Same Wi-Fi? Is the game open there?` : 'Could not reach the game server.'); // [integrate]
    UI.toast('Server not reachable — starting a solo ride instead.');
    net.useLocal();
  }
  setStatus('');
  net.send({ t: 'join', create, room: code, name: profile.name, vehicle: profile.vehicle, color: profile.color, tune: Tune.netTune(profile) });
}
$('btn-create').onclick = () => join(true);
$('btn-join').onclick = () => {
  const code = $('join-code').value.trim().toUpperCase();
  if (!/^[A-Z0-9]{4}$/.test(code)) return setStatus('Enter the 4-character room code.');
  join(false, code);
};
$('join-code').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') $('btn-join').click();
});
$('btn-solo').onclick = () => {
  sound.init();
  net.useLocal();
  net.send({ t: 'join', create: true, name: profile.name, vehicle: profile.vehicle, color: profile.color, tune: Tune.netTune(profile) });
};
$('btn-leave').onclick = leaveToMenu;
$('btn-start').onclick = () => {
  sound.init();
  net.send({ t: 'start' });
};
$('btn-res-close').onclick = () => {
  endRaceLocal();
  showLobby();
};
$('btn-resume').onclick = () => togglePause();
$('btn-quit').onclick = () => leaveToMenu();
$('btn-cam').onclick = () => (S.camMode = nextCamMode(S.camMode)); // [cockpit] chase → first-person → hood
$('btn-mute').onclick = toggleMute;
$('btn-full').onclick = toggleFull;
$('spec-next').onclick = nextSpectate;
const roomParam = new URLSearchParams(location.search).get('room');
if (roomParam) $('join-code').value = roomParam.toUpperCase().slice(0, 4);
// [integrate] friend's address ('192.168.1.20:3000' or a pasted 'http://…' link); remembered; blank or this server = local
function friendHost() {
  const el = $('join-host');
  let h = (el?.value || '').trim().replace(/^[a-z]+:\/\//i, '').replace(/[/?#].*$/, '');
  if (h && !/:\d+$/.test(h)) h += ':3000';
  try { localStorage.setItem('m2-host', el?.value.trim() || ''); } catch {}
  return h && h !== location.host ? h : '';
}
try { const h = new URLSearchParams(location.search).get('host') || localStorage.getItem('m2-host'); if (h && $('join-host')) $('join-host').value = h; } catch {}

function toggleMute() {
  sound.init();
  sound.setMuted(!sound.muted);
  $('btn-mute').classList.toggle('off', sound.muted);
}
$('btn-mute').classList.toggle('off', sound.muted);
function toggleFull() {
  if (document.fullscreenElement) document.exitFullscreen?.();
  else document.documentElement.requestFullscreen?.().catch(() => {});
}
function togglePause() {
  if (S.ui === 'tune') return garage.onShop(false);
  if (S.ui === 'race') {
    S.ui = 'pause';
    UI.screen('pause');
  } else if (S.ui === 'pause') {
    S.ui = 'race';
    UI.screen(null);
  }
}

initInput((code) => {
  sound.init();
  if (code === 'KeyC') S.camMode = nextCamMode(S.camMode); // [cockpit]
  if (code === 'KeyB') { mirror.on = !mirror.on; localStorage.setItem('m2-mirror', mirror.on ? '1' : '0'); hud.popup(mirror.on ? 'Mirror on' : 'Mirror off'); } // [mirror]
  else if (code === 'KeyM') toggleMute();
  else if (code === 'KeyF') toggleFull();
  else if (code === 'Escape') togglePause();
  else if (code === 'Tab' || code === 'KeyV') nextSpectate();
  else if (code === 'KeyR') manualRespawn();
});
addEventListener('keydown', (e) => {
  if (e.code === 'Tab' && S.race) e.preventDefault();
});
addEventListener('pointerdown', () => sound.init());

// ------------------------------------------------------------------ network
net.on('welcome', (m) => {
  S.myId = m.id;
  S.code = m.code;
  S.lan = m.lan || [];
  if (m.race) {
    beginRace(m.race, m.wrecks, true);
    UI.toast('A race is in progress — watching until the next one.');
  } else showLobby();
});
net.on('lobby', (m) => {
  S.lobby = { ...m, lan: S.lan };
  if (S.race) remotes.sync(m.players, S.race.participants, S.myId);
  else if (S.attract && m.settings.weather !== S.weather) setWeather(m.settings.weather);
  UI.renderLobby(S.lobby, S.myId);
  menu?.syncLobby(); // [menu2]
});
net.on('race', (m) => beginRace(m.race, [], false));
net.on('snap', (m) => {
  if (!S.race) return;
  for (const a of m.p) if (a[0] !== S.myId) remotes.push(a);
});
net.on('wreck', (m) => onRemoteWreck(m.w));
net.on('fx', (m) => {
  if (!S.race || m.k !== 'horn') return;
  const d = Math.hypot(m.x - camera.position.x, m.z - camera.position.z);
  if (d < 160) sound.carHorn(1 - d / 160, clamp((m.x - camera.position.x) / 40, -1, 1), 1500 + 2700 * (1 - d / 160)); // [audio] pan + distance
});
net.on('finished', (m) => {
  S.finishedIds.set(m.id, m);
  if (m.id === S.myId) {
    hud.bigText(`${UI.ordinal(m.place)} PLACE`, `Finished in ${UI.fmtTime(m.time)}`, 'finish', 0);
  } else UI.toast(`${m.name} finished ${UI.ordinal(m.place)} — ${UI.fmtTime(m.time)}`);
});
net.on('results', (m) => {
  const earn = payRace(m.results);
  UI.renderResults(m.results, S.myId, earn, profile.money);
  police.renderResults(); // [police]
  S.ui = 'results';
  UI.screen('results');
  $('touch').classList.add('hidden');
});
net.on('joined', (m) => UI.toast(`${m.name} joined the room`));
net.on('left', (m) => UI.toast(`${m.name} left`));
net.on('error', (m) => {
  UI.toast(m.msg, 'bad');
  setStatus(m.msg);
});
net.on('disconnected', () => {
  UI.toast('Connection to the server was lost.', 'bad');
  leaveToMenu();
});

// rupees for the race just run (score, position, distance, close calls, minus repairs) → wallet
function payRace(results) {
  const me = results.find((r) => r.id === S.myId);
  const p = S.player;
  if (!me || !p || !S.race || !S.route || S.race.paid) return null;
  S.race.paid = true;
  const routeKm = S.route.to - S.route.from;
  const z = p.crashed ? p.crashPos.z : p.z;
  const earn = Tune.earnings({
    vk: p.key, routeKm, distKm: clamp(zToKm(z) - S.route.from, 0, routeKm), finished: !!me.finished, place: me.place,
    racers: results.length, score: S.score, closeCalls: S.closeCalls, crashes: p.crashes,
  });
  profile.money = Math.round(profile.money + earn.total);
  UI.saveProfile(profile);
  garage.refresh();
  return earn;
}

// ------------------------------------------------------------------ race lifecycle
function beginRace(race, wrecks, spectate) {
  cleanupRace();
  S.attract = false;
  removePreview();
  S.race = race;
  if (!spectate) sound.engineStart?.(); // [audio] starter motor sample, then the engine takes over
  S.route = ROUTES[race.route] || ROUTES.full;
  S.startZ = kmToZ(S.route.from);
  S.endZ = kmToZ(S.route.to);
  S.epoch = race.startAt - PRE_TIME * 1000;
  setWeather(race.weather);
  world.setRoute(S.route.from, S.route.to);
  traffic.configure({ seed: race.seed, density: race.traffic, fromKm: S.route.from, toKm: S.route.to });
  for (const w of wrecks || []) traffic.addWreck(w);
  S.inRace = !spectate && race.participants.includes(S.myId);
  Object.assign(S, {
    finished: false, finishTime: 0, score: 0, combo: 0, comboT: 0, closeCalls: 0, topSpeed: 0, slowmo: 0, trafficLag: 0,
    respawnT: 0, lastBeep: 99, goShown: false, lastPlace: null, sendAcc: 0, spec: null, watchOthers: false, skidPrev: null, inp: null,
  });
  S.finishedIds = new Map();
  if (S.inRace) {
    const idx = race.participants.indexOf(S.myId);
    const xs = [LANE_X[2], LANE_X[1], LANE_X[0], -15.2];
    S.player = new Player(scene, profile.vehicle, profile.color, Tune.tuneOf(profile));
    fx.parkSpot(false); // [render] the player's headlight replaces the stand-in light (keeps the light count constant)
    setPlate(S.player.view, profile.plate); // [plates]
    S.player.reset(xs[idx % 4], S.startZ + 7 + Math.floor(idx / 4) * 11);
    S.player.spot.intensity = SPOT[S.weather] * (S.player.isHorse ? 0.1 : 1); // [horse] fill, not a headlight [integrate] 0.1 of the beam value
    if (!S.player.isHorse) dmgfx.setPlayer(S.player, loadSavedDamage(profile, profile.vehicle)); // [damage] carried-over bodywork
    else { dmgfx.player = null; S.damage = 0; S.player.dmg = 0; } // [damage] [horse] no bodywork damage on the horse
    S.tuneTurbo = Tune.tuneOf(profile).turbo | 0; // [damage]
    S.camX = S.player.x;
    S.player.limitX = (x, z, hw) => rest.limitX(x, z, hw); // [rest]
    S.player.freeZone = (z) => rest.freeZone(z); // [free] real steering + reverse inside service areas
    S.player.slopeAt = elevSlope; // [elev] gravity on real grades
    S.player.onPave = (x, z) => rest.onPave(x, z); // [free]
    fuel.begin(profile.vehicle, S.route, Tune.stageOf(Tune.tuneOf(profile))); // [rest]
  } else fuel.end(); // [rest]
  rest.reset(); // [rest]
  if (S.lobby) remotes.sync(S.lobby.players, race.participants, S.myId);
  if (S.inRace) police.begin(S.route); // [police]
  S.ui = 'race';
  UI.screen(null);
  garage.locked = true;
  hud.show(true);
  hud.setRoute(S.route);
  $('touch').classList.toggle('hidden', !(TOUCH && S.inRace));
  if (spectate) hud.bigText('SPECTATING', 'You will join the next race', 'intro', 5);
  else hud.bigText(S.route.name, `${WEATHER[race.weather].name} · ${race.traffic} traffic`, 'intro', 0);
  updateCamera(0.016, true);
  world.update(camera, true);
}

function cleanupRace() {
  police.end(); // [police]
  fuel.end(); // [rest]
  rest.reset(); // [rest]
  if (S.player && !S.player.isHorse) { // [damage] bodywork carries over to the next race until repaired in the garage
    saveDamage(profile, S.player.key, S.player.dmg || 0);
    UI.saveProfile(profile);
    dmgfx.player = null;
    dmgfx.clearPieces();
  }
  if (S.player) S.player.dispose();
  S.player = null;
  fx.parkSpot(true); // [render]
  remotes.clear();
  S.race = null;
  S.inRace = false;
  S.spec = null;
  effects.skids.clear();
  sound.silence();
  hud.show(false);
  $('touch').classList.add('hidden');
}
function endRaceLocal() {
  cleanupRace();
  startAttract();
}

function finishRace(p, raceT) {
  S.finished = true;
  S.finishTime = raceT * 1000;
  net.send({ t: 'finish', stats: { crashes: p.crashes, closeCalls: S.closeCalls, topSpeed: S.topSpeed, score: Math.round(S.score) } });
  hud.bigText('FINISH!', UI.fmtTime(S.finishTime), 'finish', 0);
  hud.doFlash('rgba(255,255,255,0.5)');
  sound.fanfare();
}

// ------------------------------------------------------------------ main loop
let lastT = performance.now();
function frame(now) {
  requestAnimationFrame(frame);
  const rdt = Math.min(0.05, Math.max(0.0005, (now - lastT) / 1000));
  lastT = now;
  perf(rdt);
  const scale = S.slowmo > 0 ? 0.28 : 1;
  if (S.slowmo > 0) S.slowmo -= rdt;
  const dt = rdt * scale;
  if (S.race) updateRace(dt, rdt, scale);
  else updateAttract(dt);
  effects.update(dt);
  ambientEffects(dt);
  lights();
  hud.tick(rdt);
  world.update(camera);
  grass.update(camera.position.z, performance.now() / 1000); // [scenery]
  ambient.update(performance.now() / 1000, camera.position.z, rdt, world); // [people]
  People.tick(camera, rdt); // [people]
  remotes.tags(camera, innerWidth, innerHeight);
  PU.uScale.value = renderer.domElement.height / (2 * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)));
  world.skyU.uInvAces.value = fx.quality === 'min' ? 0 : 1; world.skyU.uExp.value = renderer.toneMappingExposure; // [render]
  updateElevCam(camera.position.z); // [elev]
  fx.render(rdt, renderer.toneMappingExposure); // [render] replaces renderer.render(scene, camera)
  world.skyU.uInvAces.value = 0; // [render] the cockpit mirror pass renders the sky the old (direct) way
  cockpit.render(renderer, scene, camera); // [cockpit] own vehicle + interior pass
  rearMirror(); // [mirror]
}

// [mirror] rear-view mirror strip at the top of the screen in the outside views (B toggles it; the cockpit view has
// its own real mirrors). A second, small render of the scene from just above the car's roof looking back, flipped
// left-right like a real mirror.
const mirror = { on: localStorage.getItem('m2-mirror') !== '0', cam: new THREE.PerspectiveCamera(32, 3.4, 0.5, 320), el: null, rt: null, q: null, qc: null, n: 0 };
function rearMirror() {
  const p = S.player;
  const show = mirror.on && p && !p.isBike && !p.isHorse && !p.crashed && !S.spec && S.camMode !== CAM_COCKPIT && !police.pull && !document.body.classList.contains('cine-on') && !rest.open && !!S.race;
  if (!mirror.el) {
    mirror.el = document.createElement('div');
    mirror.el.id = 'rear-mirror';
    mirror.el.style.cssText = 'position:fixed;left:50%;top:10px;transform:translateX(-50%);z-index:5;pointer-events:none;border:4px solid #15171a;top:36px;border-radius:12px;box-shadow:0 4px 16px rgba(0,0,0,.45), inset 0 0 0 1px rgba(255,255,255,.15);display:none';
    document.body.appendChild(mirror.el);
    mirror.rt = new THREE.WebGLRenderTarget(640, 188, { samples: 0 });
    // flipped left-right like a real mirror (UVs reversed; no negative scale, so no culling surprises)
    const g = new THREE.PlaneGeometry(2, 2), uv = g.attributes.uv;
    for (let k = 0; k < uv.count; k++) uv.setX(k, 1 - uv.getX(k));
    mirror.q = new THREE.Scene();
    mirror.q.add(new THREE.Mesh(g, new THREE.MeshBasicMaterial({ map: mirror.rt.texture, depthTest: false, depthWrite: false, toneMapped: false })));
    mirror.qc = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  }
  mirror.el.style.display = show ? 'block' : 'none';
  if (!show) return;
  const W = innerWidth, w = Math.round(Math.min(320, W * 0.2)), h = Math.round(w / 3.6), x = Math.round((W - w) / 2), y = 40;
  mirror.el.style.width = w + 'px';
  mirror.el.style.height = h + 'px';
  if (mirror.n++ % 2 === 0) { // the world behind, every other frame
    const c = mirror.cam, fx = -Math.sin(p.yaw), fz = -Math.cos(p.yaw), hgt = (p.view.h || 1.4) + 0.25;
    c.position.set(p.x, hgt, p.z);
    c.lookAt(p.x - fx * 40, hgt - 1.4, p.z - fz * 40);
    renderer.setRenderTarget(mirror.rt);
    renderer.clear();
    renderer.render(scene, c);
  }
  const cv = renderer.domElement.height / renderer.getPixelRatio();
  renderer.setRenderTarget(null);
  renderer.setScissorTest(true);
  renderer.setScissor(x, cv - y - h, w, h);
  renderer.setViewport(x, cv - y - h, w, h);
  const ac = renderer.autoClear;
  renderer.autoClear = false;
  renderer.render(mirror.q, mirror.qc);
  renderer.autoClear = ac;
  renderer.setScissorTest(false);
  renderer.setViewport(0, 0, W, cv);
}

function updateRace(dt, rdt, scale) {
  const p = S.player;
  const nowS = net.now();
  const raceT = (nowS - S.race.startAt) / 1000;
  countdown(raceT);
  const [cx, cy] = curveAt(zToKm(camera.position.z));
  curveU.value.set(cx, cy);

  if (p) {
    const raw = readInput(rdt);
    if (raceT < 0) {
      p.rpm += ((raw.throttle ? 0.95 : 0.16) - p.rpm) * Math.min(1, rdt * (raw.throttle ? 5 : 3));
      p.events.length = 0;
      S.inp = raw;
    } else {
      let inp = raw;
      if (S.finished) {
        inp = FINISH_INPUT;
        FINISH_INPUT.steer = clamp((-15.2 - p.x) * 0.25, -1, 1) * (p.speed > 3 ? 1 : 0);
      }
      if (police.holdInput) inp = police.holdInput; // [police] busted: the car is held
      inp = fuel.filter(inp); // [rest] no fuel = no throttle
      if (S.restHold) inp = { throttle: 0, brake: 1, steer: 0, nitro: false, horn: false, hold: true }; // [rest] stopped at the pump (hold: no reverse)
      p.update(dt, inp, cx);
      fuel.update(dt, p, inp, hud); // [rest]
      S.inp = inp;
    }
  }

  // traffic runs on the shared race clock; slow-motion borrows time and gives it back afterwards
  if (S.slowmo > 0) S.trafficLag += rdt * 1000 * (1 - scale);
  else if (S.trafficLag > 0 && (!p || !p.crashed || S.respawnT < 2.4)) S.trafficLag = Math.max(0, S.trafficLag - rdt * 450);
  const remoteEvents = remotes.update(nowS);
  for (const e of remotes.map.values()) { // [horse] other riders' hooves, by distance
    if (e.view.steps > 0 && e.visible && !e.crashed && p) {
      const d = Math.hypot(e.x - p.x, e.z - p.z);
      if (d < 60) horseAudio.clop(sound, 0.5 * e.view.stepVol * (1 - d / 60), 0, clamp((e.x - p.x) / 20, -1, 1));
    }
  }
  pickSpectate();
  const focusZ = S.spec ? S.spec.z : p ? (p.crashed ? p.crashPos.z : p.z) : S.startZ;
  traffic.update(nowS - S.epoch - S.trafficLag, camera.position.z, p ? (p.crashed ? p.crashPos.z : p.z) : focusZ);
  updateDogCine(dt, rdt); // [dogcine] after traffic: the struck dog is ours until it runs off

  const rr = rest.update(dt, p && raceT >= 0 ? p : null, camera); // [rest]
  S.restHold = !!(rr && rr.hold);
  if (S.bumpT > 0) S.bumpT -= dt;
  if (p && raceT >= 0) {
    if (!p.crashed) {
      if (!S.finished) {
        collide(p);
        if (!p.crashed) scoring(p, dt);
      }
      if (!p.crashed) {
        drivingFx(p, dt);
        if (!S.finished && p.z <= S.endZ) finishRace(p, raceT);
      }
    } else {
      crashFx(p);
      S.respawnT -= rdt;
      if (S.respawnT <= 0 && !S.finished) respawnAt(p, p.crashPos.z - 3, 18, true);
    }
    S.topSpeed = Math.max(S.topSpeed, p.speed * 3.6);
    police.update(dt, p, raceT); // [police]
  }

  if (p && S.inRace) {
    S.sendAcc += rdt;
    if (S.sendAcc >= 0.05) {
      S.sendAcc = 0;
      net.send({ t: 'st', s: [Math.round(nowS), ...p.state(S.finished)] });
    }
  }
  for (const e of remoteEvents) remoteCrashFx(e);
  dmgfx.update(dt, S, traffic, camera, S.night); // [damage]
  dmgfx.hud(!!p && !p.isHorse); // [damage] [horse]
  updateCamera(rdt, false);
  updateHud(p, raceT);
  updateRage(rdt); // [rage]
  S.dtAudio = rdt; // [damage]
  raceAudio(p, raceT);
}

function countdown(raceT) {
  if (raceT < 0) {
    const n = Math.ceil(-raceT);
    if (n <= 3 && n !== S.lastBeep) {
      S.lastBeep = n;
      sound.beep(false);
      hud.bigText(String(n), S.inRace ? 'Hold ↑ to rev the engine' : '', 'count', 0);
    }
  } else if (!S.goShown) {
    S.goShown = true;
    if (raceT < 2) {
      sound.beep(true);
      hud.bigText('GO!', 'Lahore → Islamabad · keep left, overtake right', 'go', 1.4);
    }
  }
}

// ------------------------------------------------------------------ collisions
// Oriented-box overlap on the ground plane. Returns the push direction for box A.
function obb(ax, az, ay, ahw, ahl, bx, bz, by, bhw, bhl) {
  const ca = Math.cos(ay), sa = Math.sin(ay), cb = Math.cos(by), sb = Math.sin(by);
  const dx = ax - bx, dz = az - bz;
  let best = Infinity, nx = 0, nz = 0;
  for (let k = 0; k < 4; k++) {
    const ux = k === 0 ? ca : k === 1 ? sa : k === 2 ? cb : sb;
    const uz = k === 0 ? -sa : k === 1 ? ca : k === 2 ? -sb : cb;
    const ra = ahw * Math.abs(ca * ux - sa * uz) + ahl * Math.abs(sa * ux + ca * uz);
    const rb = bhw * Math.abs(cb * ux - sb * uz) + bhl * Math.abs(sb * ux + cb * uz);
    const d = dx * ux + dz * uz;
    const o = ra + rb - Math.abs(d);
    if (o <= 0) return null;
    if (o < best) {
      best = o;
      const s = d < 0 ? -1 : 1;
      nx = ux * s;
      nz = uz * s;
    }
  }
  return { depth: best, nx, nz };
}

function collide(p) {
  if (p.ghost > 0) return;
  for (const o of traffic.near) {
    if (Math.abs(o.z - p.z) > p.hl + o.hl + 1 || Math.abs(o.x - p.x) > p.hw + o.hw + 1) continue;
    const hit = obb(p.x, p.z, p.yaw, p.hw, p.hl, o.x, o.z, o.yaw || 0, o.hw, o.hl);
    if (!hit) continue;
    const rvx = p.vx, rvz = -p.speed + (o.speed || 0);
    const side = Math.abs(hit.nx) > Math.abs(hit.nz);
    const impact = Math.max(0, -(rvx * hit.nx + rvz * hit.nz)) + (side ? Math.abs(rvz) * 0.12 : 0);
    if (o.kind === 'dog') {
      hitDog(p, o, impact);
      if (p.crashed) return;
      continue;
    }
    const limit = p.spec.bump * (o.kind === 'cart' ? 0.8 : 1);
    if (impact > limit) {
      crash(p, o, hit, impact, side);
      return;
    }
    bump(p, o, hit, impact, side);
  }
}

function hitDog(p, o, impact) {
  if (o._hit) return;
  o._hit = true;
  sound.bark(1);
  startDogCine(p, o); // [dogcine]
  if ((p.isBike || p.isHorse) && p.speed > 7) {
    crash(p, o, { nx: Math.sign(p.x - o.x) || 1, nz: 0, depth: 0 }, Math.max(impact, p.speed * 0.45), true);
  } else {
    p.speed *= 0.82;
    sound.bump(0.6);
    effects.shake = Math.max(effects.shake, 0.3);
    hud.warning('Stray dog! Slow down near villages.', 2);
  }
}

// [dogcine] hitting a stray dog: slow motion, letterbox, the dog is knocked tumbling through the air, lands, shakes it
// off and limps away to the verge (never hurt badly: a yelp, not gore). Two shots: low on the shoulder ahead as it
// flies, then over its shoulder as it gets up and runs. The dog's sim position takes over again afterwards.
let dogCine = null;
const DOG_CINE_T = 3.4; // real seconds
function startDogCine(p, o) {
  if (dogCine || !o.view) return;
  const s = Math.sign(o.x - p.x) || (Math.random() < 0.5 ? -1 : 1); // knocked away from the car's centre line
  const v = Math.max(6, p.speed);
  dogCine = {
    o, T: 0, s, landed: 0, up: false, x: o.x, y: 0.25, z: o.z,
    vx: s * (2.2 + v * 0.08), vy: Math.min(6.5, 2.6 + v * 0.12), vz: -v * 0.55,
    rx: 0, rz: 0, wx: (Math.random() * 2 - 1) * 9, wz: -s * (8 + v * 0.3), yaw: o.view.root.rotation.y,
    ix: o.x, iz: o.z, // impact point
  };
  S.slowmo = Math.max(S.slowmo, 1.6);
  hud.popup('STRAY DOG!', 'bad');
  if (!dogCine.el) {
    let el = document.getElementById('dogcine');
    if (!el) {
      el = document.createElement('div');
      el.id = 'dogcine';
      el.innerHTML = '<i></i><b></b>';
      el.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:29';
      for (const [k, side] of [['i', 'top'], ['b', 'bottom']]) el.querySelector(k).style.cssText = `position:absolute;left:0;right:0;${side}:0;height:0;background:#000;transition:height .35s ease;display:block`;
      document.body.appendChild(el);
    }
    dogCine.el = el;
  }
  requestAnimationFrame(() => { for (const b of dogCine?.el.children || []) b.style.height = '11vh'; });
  document.body.classList.add('cine-on');
}
function endDogCine() {
  if (!dogCine) return;
  for (const b of dogCine.el.children) b.style.height = '0';
  if (!police.pull) document.body.classList.remove('cine-on');
  dogCine = null;
}
function updateDogCine(dt, rdt) {
  const c = dogCine;
  if (!c) return;
  c.T += rdt;
  const o = c.o, view = o.view;
  const p = S.player;
  if (c.T > DOG_CINE_T || !traffic.dogs.has(o.k) || !p || S.spec || police.pull) return endDogCine();
  if (p.crashed) { // a bike / horse went down too: the crash camera takes over, just finish the dog's flight
    for (const b of c.el.children) b.style.height = '0';
  }
  const root = view.root;
  if (!c.landed) {
    c.vy -= 9.8 * dt;
    c.x += c.vx * dt; c.y += c.vy * dt; c.z += c.vz * dt;
    c.rx += c.wx * dt; c.rz += c.wz * dt;
    if (c.y <= 0 && c.vy < 0) {
      c.y = 0;
      if (Math.abs(c.vy) > 2.2) { c.vy = -c.vy * 0.28; c.wx *= 0.5; c.wz *= 0.5; } // one bounce
      else { c.landed = c.T; c.vy = 0; sound.bark(0.8); }
    }
  } else {
    // slide to a stop, roll back onto its feet, then trot off to the near verge
    const k = Math.min(1, dt * 5);
    c.vx -= c.vx * k; c.vz -= c.vz * k;
    c.x += c.vx * dt; c.z += c.vz * dt;
    const since = c.T - c.landed;
    if (since > 0.35) {
      c.rx += (Math.round(c.rx / (Math.PI * 2)) * Math.PI * 2 - c.rx) * Math.min(1, rdt * 6);
      c.rz += (Math.round(c.rz / (Math.PI * 2)) * Math.PI * 2 - c.rz) * Math.min(1, rdt * 6);
    }
    if (since > 0.75) {
      if (!c.up) { c.up = true; sound.bark(0.5); }
      const dir = c.s; // away across the shoulder
      c.x += dir * 3.4 * dt;
      c.z -= 1.2 * dt;
      c.yaw += ((dir > 0 ? -Math.PI / 2 : Math.PI / 2) - c.yaw) * Math.min(1, rdt * 5);
      view.anim?.speed(3.4);
      view.anim?.update(dt * 0.85); // a limp: a touch slower than the stride wants
      if (!view.anim) view.animate?.(c.T * 14, 0.8);
    } else view.anim?.speed(0);
  }
  root.position.set(c.x, c.y, c.z);
  root.rotation.set(c.rx, c.yaw, c.rz, 'YXZ');
}
// the two cinematic shots (fov returned); p = player
function dogCam(p) {
  const c = dogCine;
  if (!c || p.crashed) return 0;
  const T = c.T, hand = Math.sin(T * 2.1) * 0.03;
  if (T < 1.7) {
    // 1. low on the shoulder ahead of the impact, looking back: the car ploughs through, the dog tumbles across frame
    const k = Math.min(1, T / 1.7);
    camera.position.set(c.ix - c.s * 6.8 + hand, 1.0 + k * 0.3, c.iz - 14 + k * 2);
    camera.lookAt(c.x * 0.7 + p.x * 0.3, 0.8 + Math.max(0, c.y) * 0.6, c.z * 0.7 + p.z * 0.3);
    return 38;
  }
  // 2. over the dog: it finds its feet and runs off, your car pulling away behind
  camera.position.set(c.x - c.s * 2.6 + hand, 1.6, c.z + 3.6);
  camera.lookAt(c.x, 0.5, c.z - 1);
  return 46;
}

function bump(p, o, hit, impact, side) {
  p.x += hit.nx * (hit.depth + 0.02);
  if (side) {
    p.vx = hit.nx * (2 + impact * 0.5);
    p.speed *= 0.985;
  } else {
    p.z += hit.nz * (hit.depth + 0.02);
    if (hit.nz > 0) p.speed = Math.max(0, Math.min(p.speed, (o.speed || 0) - 1 - impact * 0.3));
    else p.speed = Math.max(p.speed, (o.speed || 0) + 1.5);
  }
  if (S.bumpT > 0) return;
  S.bumpT = 0.3;
  if (!p.isHorse) dmgfx.hit(p, o, hit, impact, false); // [damage]
  sound.bump(Math.min(1, 0.35 + impact / 8));
  effects.sparkBurst(p.x - hit.nx * p.hw, 0.5, p.z - hit.nz * p.hl, Math.round(8 + impact * 4), 0, -p.speed * 0.6, 3);
  effects.shake = Math.max(effects.shake, 0.12 + impact * 0.03);
  S.combo = 0;
  S.comboT = 0;
  hud.popup(o.kind === 'wreck' ? 'SCRAPED THE WRECK' : 'BUMP!', 'bad');
}

function crash(p, o, hit, impact, side) {
  const speed0 = p.speed, vx0 = p.vx;
  const sideSign = Math.sign(p.x - o.x) || 1;
  const czp = side ? (p.z + o.z) / 2 : hit.nz > 0 ? o.z + o.hl : o.z - o.hl;
  const cxp = side ? (p.x + o.x) / 2 : p.x;
  p.crash(impact, sideSign);
  police.onPlayerCrash(o); // [police]
  if (!p.isHorse) dmgfx.hit(p, o, hit, impact, true); // [damage]
  S.respawnT = 3.4;
  S.slowmo = 0.9;
  S.crashAng = 0;
  S.combo = 0;
  S.comboT = 0;
  S.skidPrev = null;
  effects.impact(cxp, 0.6, czp, impact, o.kind === 'dog' ? 0x888888 : o.color ?? 0x888888, vx0, -speed0 * 0.6);
  const pc = parseInt(profile.color.slice(1), 16);
  for (let i = 0; i < 6; i++) {
    effects.debris.spawn(cxp + rnd(0.5), 0.8, czp + rnd(0.5), vx0 * 0.5 + rnd(4), 3 + Math.random() * 5, -speed0 * 0.5 + rnd(4), 0.2 + Math.random() * 0.4, 0.05, 0.2 + Math.random() * 0.4, pc, 6);
  }
  sound.crash(Math.min(1.5, impact / 18));
  hud.doFlash();
  const what = { car: o.type ? o.type.toUpperCase() : 'CAR', cart: o.type === 'tanga' ? 'TANGA' : 'DONKEY CART', dog: 'STRAY DOG', wreck: 'WRECK' }[o.kind] || '';
  hud.bigText('CRASH!', `Hit a ${what.toLowerCase()} at ${Math.round(speed0 * 3.6)} km/h`, 'crash', 2.8);
  if (o.kind === 'car' || o.kind === 'cart') {
    const w = makeWreck(o, impact, hit, sideSign, side);
    const vis = traffic.addWreck(w);
    if (vis) net.send({ t: 'wreck', w });
    if (vis && o.kind === 'car' && impact > 14) chainWrecks(o, impact); // [damage]
    if (vis && w.fire) {
      effects.explosion(o.x, 0.5, o.z, o.big ? 1.4 : 1);
      sound.explosion(1);
    }
    if (o.kind === 'cart' && o.type === 'donkey') sound.bray(1);
  }
}

const r3 = (v) => Math.round(v * 1000) / 1000;
function makeWreck(o, impact, hit, sideSign, side) {
  if (o.kind === 'cart') {
    return { id: `${S.myId}-c${o.k}`, by: S.myId, kind: 'cart', step: traffic.step, kill: -1, k: o.k, type: o.type, color: 0, x: r3(o.x), z: r3(o.z), yaw: 0, vx: r3(-sideSign * 2), vz: r3(-impact * 0.4), spin: 0, flip: 0, fire: false };
  }
  const big = o.big;
  const rear = !side && hit.nz > 0;
  const vz = rear ? -(o.speed + impact * 0.45) : -o.speed * 0.75;
  const vx = -sideSign * (1.2 + impact * (big ? 0.05 : 0.12));
  let flip = 0;
  const r = Math.random();
  if (!big && impact > 22 && r < 0.65) flip = (Math.random() < 0.5 ? -1 : 1) * (impact > 32 && r < 0.3 ? Math.PI : Math.PI / 2);
  else if (big && impact > 34 && r < 0.5) flip = -sideSign * (Math.PI / 2);
  return {
    id: `${S.myId}-${o.i}-${traffic.step}`, by: S.myId, kind: 'car', step: traffic.step, kill: o.i, k: 0, type: o.type, color: o.color,
    x: r3(o.x), z: r3(o.z), yaw: r3(o.yaw || 0), vx: r3(vx), vz: r3(vz), spin: r3(rnd(0.5 + impact * 0.045)), flip: r3(flip), imp: r3(impact),
    fire: impact > 34 || (o.type === 'tanker' && impact > 15),
  };
}

// [damage] AI pile-up: cars close behind a heavy crash plough in too. They are normal shared wrecks (relayed like any other).
function chainWrecks(o, impact) {
  const cand = traffic.near.filter((k) => k !== o && k.kind === 'car' && k.i != null && k.z > o.z && k.z - o.z < 36 && Math.abs(k.x - o.x) < 5.6).sort((a, b) => a.z - b.z);
  const n = impact > 30 ? 3 : impact > 20 ? 2 : 1;
  for (const k of cand.slice(0, n)) {
    if (Math.random() < 0.2) continue;
    const w = makeWreck(k, impact * 0.55, { nx: 0, nz: -1, depth: 0 }, Math.sign(k.x - o.x) || 1, true);
    w.spin = r3(w.spin * 1.5);
    const vis = traffic.addWreck(w);
    if (vis) {
      net.send({ t: 'wreck', w });
      effects.impact(k.x, 0.6, k.z, 14, k.color ?? 0x888888, 0, -k.speed * 0.5);
      sound.crash(0.8, clamp(1 - Math.abs(k.z - camera.position.z) / 200, 0.2, 1));
    }
  }
}

function onRemoteWreck(w) {
  if (!S.race) return;
  const vis = traffic.addWreck(w);
  if (!vis) return;
  const d = Math.abs(w.z - camera.position.z);
  if (d > 350) return;
  const vol = clamp(1 - d / 350, 0, 1);
  const sh = effects.shake;
  effects.impact(w.x, 0.6, w.z, w.kind === 'cart' ? 16 : 26, w.kind === 'cart' ? 0x7a5230 : w.color, w.vx, w.vz);
  sound.crash(1, vol);
  if (w.fire) {
    effects.explosion(w.x, 0.5, w.z, 1);
    sound.explosion(vol);
  }
  effects.shake = sh + (effects.shake - sh) * vol;
}

function remoteCrashFx(ev) {
  const d = Math.abs(ev.z - camera.position.z);
  if (d > 300) return;
  const vol = clamp(1 - d / 300, 0, 1);
  const sh = effects.shake;
  effects.impact(ev.x, 0.6, ev.z, 18, parseInt(ev.e.color.slice(1), 16), 0, -10);
  if (ev.e.view) crumpleWreck(ev.e.view, 'r' + ev.e.id + Math.round(ev.z), 24, false); // [damage] remote player's crushed car
  sound.crash(0.8, vol);
  effects.shake = sh + (effects.shake - sh) * vol;
}

function respawnAt(p, z0, speed, patch) {
  let best = 1, bestC = -Infinity;
  for (let L = 0; L < 3; L++) {
    let c = 60;
    for (const o of traffic.near) {
      if (o.kind === 'dog' || Math.abs(o.x - LANE_X[L]) > o.hw + 1.4) continue;
      const dz = o.z - z0;
      const gap = Math.abs(dz) - o.hl - 2.5;
      c = Math.min(c, dz > 0 ? gap * 0.5 : gap);
    }
    if (c > bestC + 0.5) {
      bestC = c;
      best = L;
    }
  }
  p.respawn(LANE_X[best], z0, speed);
  if (patch && !p.isHorse) dmgfx.setLevel(p, Math.min(p.dmg || 0, 0.45)); // [damage] the tow crew patches the car up (worst panels stay bent)
  S.camX = p.x;
  S.respawnT = 0;
  hud.bigText('', '');
}
function manualRespawn() {
  const p = S.player;
  if (!p || p.crashed || S.finished || !S.race || net.now() < S.race.startAt) return;
  respawnAt(p, p.z, Math.max(p.speed, 15));
}

// ------------------------------------------------------------------ scoring & ambient reactions
function scoring(p, dt) {
  if (S.comboT > 0 && (S.comboT -= dt) <= 0) S.combo = 0;
  if (p.speed > 22 && !p.onShoulder) S.score += (p.speed - 20) * dt * 1.5;
  const ghost = p.ghost > 0;
  for (const o of traffic.near) {
    const rel = p.z - o.z;
    if (!ghost && o.kind !== 'dog' && o._pr > 0 && rel <= 0) {
      const gap = Math.abs(p.x - o.x) - p.hw - o.hw;
      const dv = p.speed - (o.speed || 0);
      if (gap < 3 && dv > 6) sound.whoosh(clamp(dv / 30, 0.25, 1) * (o.big ? 1 : 0.7));
      if (gap < 1.1 && p.speed > 22 && dv > 4) closeCall(p, o, gap);
    }
    o._pr = rel;
    if (o.kind === 'car' && !o._honk) {
      const behind = o.z - p.z - o.hl - p.hl;
      if (behind > 0 && behind < 20 && o.speed - p.speed > 4 && Math.abs(o.x - p.x) < 1.7) {
        o._honk = true;
        if (o.big) sound.truckHorn(0.8, clamp((o.x - p.x) / 12, -1, 1)); // [audio] pan
        else sound.carHorn(0.7, clamp((o.x - p.x) / 12, -1, 1));
        hud.warning(o.big ? 'Truck right behind you!' : 'Car behind — move over!');
      }
    } else if (o.kind === 'cart' && !o.dead && !o._bray && Math.abs(o.z - p.z) < 30) {
      o._bray = true;
      if (o.type === 'donkey' && Math.random() < 0.6) sound.bray(0.6);
    }
  }
  if (S.dogWarnT > 0) S.dogWarnT -= dt;
  for (const d of traffic.dogs.values()) {
    const ahead = p.z - d.z;
    if (d.running && !d._warned && ahead > 10 && ahead < 140 && d.x < 0) {
      d._warned = true;
      sound.bark(clamp(1 - ahead / 160, 0.3, 1));
      if (S.dogWarnT <= 0) {
        hud.warning('⚠ Stray dog crossing ahead!', 2);
        S.dogWarnT = 4;
      }
    }
  }
  if (p.onShoulder && p.speed > 12) {
    S.shoulderT -= dt;
    if (S.shoulderT <= 0) {
      S.shoulderT = 6;
      hud.warning('Hard shoulder — watch for carts!');
    }
  }
}

function closeCall(p, o, gap) {
  S.combo = S.comboT > 0 ? S.combo + 1 : 1;
  S.comboT = 3.5;
  S.closeCalls++;
  const pts = Math.round((60 + p.speed * 3) * S.combo * (gap < 0.5 ? 1.5 : 1));
  S.score += pts;
  p.nitro = Math.min(1, p.nitro + 0.08);
  hud.popup(`${gap < 0.5 ? 'INSANE ' : ''}CLOSE CALL${S.combo > 1 ? ' x' + S.combo : ''}  +${pts}`, 'good');
  if (o.big && Math.random() < 0.6) sound.truckHorn(0.9);
  else sound.bonus();
  roadRage(p, o);
}

// [rage] a cut-up driver leans on the horn and shouts out of the window (speech bubble above his car)
const RAGE = [
  ['Oye! Baap ki sarak hai?', 'اوئے! باپ کی سڑک ہے؟'], ['Kuttay ka bacha!', 'کتے کا بچہ!'], ['Andha hai kya?', 'اندھا ہے کیا؟'],
  ['Dimagh kharab hai tera?', 'دماغ خراب ہے تیرا؟'], ['Ullu ka pattha!', 'الو کا پٹھا!'], ['Licence kahan se liya?', 'لائسنس کہاں سے لیا؟'],
  ['Marwaye ga kya?', 'مروائے گا کیا؟'], ['Aaram se, jahil!', 'آرام سے، جاہل!'], ['Gaari hai ya jahaz?', 'گاڑی ہے یا جہاز؟'],
  ['Abay ruk, batata hoon!', 'ابے رک، بتاتا ہوں!'], ['Ghar pe koi intezar nahi kar raha?', 'گھر پہ کوئی انتظار نہیں کر رہا؟'],
];
const rage = { el: null, o: null, t: 0, next: 0, last: -1 };
function roadRage(p, o) {
  const now = performance.now() / 1000;
  if (now < rage.next || !o || o.kind === 'dog' || Math.random() > 0.75) return;
  rage.next = now + 3.5;
  let i = Math.floor(Math.random() * RAGE.length);
  if (i === rage.last) i = (i + 1) % RAGE.length;
  rage.last = i;
  if (!rage.el) {
    rage.el = document.createElement('div');
    rage.el.id = 'rage';
    rage.el.style.cssText = 'position:fixed;left:0;top:0;z-index:30;pointer-events:none;max-width:260px;padding:7px 12px 8px;border-radius:14px;background:#fff;color:#111;font:700 15px/1.25 system-ui,sans-serif;box-shadow:0 4px 14px rgba(0,0,0,.35);transform:translate(-50%,-100%);opacity:0;transition:opacity .15s';
    document.body.appendChild(rage.el);
  }
  rage.el.innerHTML = `${RAGE[i][0]}<div style="font:600 15px/1.4 'Noto Nastaliq Urdu',serif;direction:rtl;color:#333">${RAGE[i][1]}</div>`;
  rage.o = o;
  rage.t = 2.4;
  setTimeout(() => sound.carHorn?.(0.8, clamp((o.x - p.x) / 8, -1, 1)), 120);
}
const _rv = new THREE.Vector3();
function updateRage(dt) {
  if (!rage.el) return;
  rage.t -= dt;
  const o = rage.o;
  if (rage.t <= 0 || !o || document.body.classList.contains('cine-on')) { rage.el.style.opacity = 0; return; }
  _rv.set(o.x, (o.h || 1.5) + 0.6, o.z).project(camera);
  const vis = _rv.z < 1 && Math.abs(_rv.x) < 1.1 && Math.abs(_rv.y) < 1.1;
  rage.el.style.opacity = vis ? Math.min(1, rage.t * 3) : 0;
  rage.el.style.left = ((_rv.x + 1) / 2) * innerWidth + 'px';
  rage.el.style.top = ((1 - _rv.y) / 2) * innerHeight + 'px';
}

// ------------------------------------------------------------------ effects
function drivingFx(p, dt) {
  const vz = -p.speed;
  if (p.scrape) for (let i = 0; i < 2; i++) effects.scrape(p.x + p.scrape * p.hw, 0.45, p.z + rnd(p.hl * 0.6), vz);
  const skid = !p.isHorse && ((p.braking && p.speed > 14 && S.inp && S.inp.brake > 0.5) || (Math.abs(p.vx) > 7 && p.speed > 20));
  if (skid) {
    const wz = p.z + p.hl * 0.62;
    const pts = p.isBike ? [[p.x, wz]] : [[p.x - p.hw * 0.78, wz], [p.x + p.hw * 0.78, wz]];
    if (S.skidPrev && S.skidPrev.length === pts.length) {
      for (let i = 0; i < pts.length; i++) effects.skids.add(S.skidPrev[i][0], S.skidPrev[i][1], pts[i][0], pts[i][1], p.isBike ? 0.16 : 0.22);
    }
    S.skidPrev = pts;
    if (Math.random() < dt * 22) effects.tireSmoke(pts[0][0], wz, vz, 0.8);
  } else S.skidPrev = null;
  if ((p.onShoulder || p.rumble) && p.speed > 8 && Math.random() < dt * (p.onShoulder ? 30 : 8)) effects.dust(p.x + rnd(p.hw), p.z + p.hl, vz);
  if (p.nitroOn && p.isHorse) {
    if (Math.random() < dt * 40) effects.dust(p.x + rnd(0.3), p.z + p.hl, vz); // [horse] hoof dust while whipped
  } else if (p.nitroOn) {
    if (p.isBike) effects.nitro(p.x + 0.18, 0.55, p.z + p.hl, vz);
    else for (const sx of [-0.45, 0.45]) effects.nitro(p.x + sx, 0.33, p.z + p.hl + 0.05, vz);
  }
}

function crashFx(p) {
  for (const ev of p.events) {
    if (ev.type === 'bounce') {
      effects.sparkBurst(ev.x, 0.3, ev.z, Math.round(10 + ev.s * 2), 0, 0, 4);
      for (let i = 0; i < 3; i++) effects.dust(ev.x, ev.z, 0);
      sound.crash(Math.min(1, ev.s / 14), 0.7);
      effects.shake = Math.max(effects.shake, 0.3);
    } else if (ev.type === 'slide') {
      if (Math.random() < 0.6) effects.scrape(ev.x, 0.15, ev.z, -ev.v * 0.5);
      if (Math.random() < 0.3) effects.dust(ev.x, ev.z, 0);
    } else if (ev.type === 'thud') {
      sound.bump(0.8);
      for (let i = 0; i < 4; i++) effects.dust(ev.x, ev.z, 0);
    }
  }
}

function ambientEffects(dt) {
  const camZ = camera.position.z;
  for (const e of world.emittersNear(camZ)) {
    if (Math.random() < dt * (e.kind === 'kiln' ? 3 : 2)) effects.smokePuff(e.x + rnd(0.5), e.y, e.z + rnd(0.5), e.kind === 'kiln' ? 1.8 : 1.3, true);
  }
  for (const a of traffic.exhaust) {
    const off = EXHAUST[a.type];
    if (off && Math.random() < dt * 6) effects.smokePuff(a.x + off[0], off[1], a.z + off[2], 0.3, true, -a.speed * 0.7);
  }
  for (const w of traffic.wrecks.values()) {
    const ps = w.pose;
    if (!ps || Math.abs(ps.z - camZ) > 450) continue;
    const burning = w.fire && ps.dt < 35;
    if (burning && Math.random() < dt * 28) effects.firePuff(ps.x + rnd(w.cw * 0.35), ps.y + 0.7, ps.z + rnd(w.cl * 0.35), w.big ? 1.5 : 1);
    if (Math.random() < dt * (burning ? 9 : 3.5)) effects.smokePuff(ps.x + rnd(0.6), ps.y + 1.2, ps.z, w.big ? 1.4 : 1, true);
    if (ps.moving && ps.dt < 1.4 && Math.random() < dt * 40) effects.scrape(ps.x, 0.2, ps.z, 0);
  }
}

// brake / tail / head light glows for player-driven vehicles
function vehicleGlow(x, z, yaw, hw, hl, bike, braking, night) {
  const s = Math.sin(yaw), c = Math.cos(yaw);
  const y = bike ? 0.92 : 0.82;
  for (const lx of bike ? [0] : [-hw * 0.72, hw * 0.72]) {
    const gx = x + lx * c + (hl + 0.04) * s, gz = z - lx * s + (hl + 0.04) * c;
    // [integrate] the chase camera sits ~6 m behind: 0.95 / 0.6 m halos read as big red blobs at night (bloom adds the rest)
    if (braking) glow.add(gx, y, gz, 0.62, 1, 0.07, 0.04, 0.9); // [render] smaller halos: real bloom now adds the glow
    else if (night > 0.01) glow.add(gx, y, gz, 0.36, 1, 0.12, 0.08, night * 0.8);
  }
  // [integrate] head-lamp halos only when the camera is ahead of the nose: from the chase camera they peeked over the
  // roof as two white blobs (the lamps are hidden by the body; the beam on the road shows the lights are on)
  if (night > 0.01 && (camera.position.x - x) * -s + (camera.position.z - z) * -c > hl) {
    for (const lx of bike ? [0] : [-hw * 0.7, hw * 0.7]) {
      glow.add(x + lx * c - (hl + 0.05) * s, bike ? 1.0 : 0.72, z - lx * s - (hl + 0.05) * c, 1.2, 1, 0.95, 0.82, night * 0.55); // [render]
    }
  }
}

function lights() {
  glow.begin();
  const night = S.night;
  traffic.glow(glow, night, traffic.t);
  world.glow(glow, night, camera.position.z, performance.now() / 1000);
  police.lights(glow, night); // [police]
  rest.glow(glow, night, camera.position.z); // [rest]
  const p = S.player;
  if (p && !p.crashed && p.view.root.visible && S.camMode !== CAM_COCKPIT && !p.isHorse) vehicleGlow(p.x, p.z, p.yaw, p.hw, p.hl, p.isBike, p.braking, night); // [cockpit] no own flare inside the car; [horse] no lights
  for (const e of remotes.map.values()) if (e.s && !e.crashed && e.visible && e.spec.kind !== 'horse') vehicleGlow(e.x, e.z, e.yaw, e.hw, e.hl, e.spec.kind === 'bike', e.braking, night);
  if (preview && !preview.isHorse && night > 0.01) vehicleGlow(PREVIEW.x, kmToZ(PREVIEW.km), -0.1, preview.w / 2, preview.l / 2, preview.l < 2.5, false, night);
  glow.end();
}

// ------------------------------------------------------------------ camera
function pickSpectate() {
  const want = S.race && (!S.player || (S.finished && S.watchOthers));
  if (!want) {
    S.spec = null;
    return;
  }
  if (!S.spec || !remotes.map.has(S.spec.id) || !S.spec.s) S.spec = remotes.leader();
}
function nextSpectate() {
  if (!S.race) return;
  if (S.player && !S.finished) return;
  S.watchOthers = true;
  const list = [...remotes.map.values()].filter((e) => e.s);
  if (!list.length) return;
  S.spec = list[(list.indexOf(S.spec) + 1) % list.length];
}

const _pitchQ = new THREE.Quaternion(), _xAxis = new THREE.Vector3(1, 0, 0); // [elev]
function updateCamera(rdt, snap) {
  const p = S.player;
  let fov = 60;
  if (S.spec) {
    const e = S.spec;
    if (e.crashed) orbitCam(e.x, e.s[2], e.z, rdt);
    else fov = chaseCam(e.x, e.z, e.yaw, e.speed, e.spec.kind === 'bike', e.view.h, e.nitro, rdt, snap, e.s[6] || 0, e.spec.kind === 'horse');
  } else if (p) {
    if (p.crashed) orbitCam(p.crashPos.x, p.crashPos.y, p.crashPos.z, rdt);
    else if (S.camMode === CAM_COCKPIT && !p.isHorse) fov = cockpit.camera(camera, p, S.inp, rdt, snap); // [cockpit] [horse] no car cockpit on a horse
    else if (S.camMode === 1 || (p.isHorse && S.camMode === CAM_COCKPIT)) fov = hoodCam(p); // [horse] any non-chase mode = rider's eye
    else if (p.free) { // [free] service area: the camera swings round behind the car's real heading
      p.view.setFpv?.(false);
      fov = freeChaseCam(p, rdt, snap);
    } else {
      p.view.setFpv?.(false); // [horse]
      S.camYaw = p.yaw; // [free]
      fov = chaseCam(p.x, p.z, p.yaw, p.speed, p.isBike, p.view.h, p.nitroOn, rdt, snap, p.lean, p.isHorse);
    }
  } else {
    camera.position.set(-5, 7, S.startZ + 24);
    camera.lookAt(-8, 1, S.startZ - 50);
  }
  if (rest.open && p && !p.crashed && !S.spec && rest.pitCam(camera, p)) fov = 50; // [rest] pit-stop camera
  if (p && !S.spec) { const cf = police.cineCam(camera, p); if (cf) fov = cf; } // [police2] [cine] pull-over cutscene
  if (p && !S.spec && !p.crashed && dogCine) { const cf = dogCam(p); if (cf) fov = cf; } // [dogcine]
  const sh = effects.shake;
  if (sh > 0.01) {
    camera.position.x += rnd(sh * 0.3);
    camera.position.y += rnd(sh * 0.22);
    camera.rotateZ(rnd(sh * 0.02));
  }
  // [elev] pitch the view with the real road grade (the world is lifted relative to the camera, the camera itself is not)
  if (!S.debugCam) {
    const sl = elevSlope(camera.position.z);
    S.camPitch = (S.camPitch ?? sl) + (sl - (S.camPitch ?? sl)) * (snap ? 1 : Math.min(1, rdt * 4));
    _pitchQ.setFromAxisAngle(_xAxis, Math.atan(S.camPitch));
    camera.quaternion.multiply(_pitchQ);
    S.camPitchQ = _pitchQ; // [elev] the cockpit pass removes it again (the cabin tilts with the car, not in front of you)
  }
  People.PEOPLE_FLAGS.hidePlayerDriver = !!p && !p.isHorse && !S.spec && S.camMode !== 0 && !p.crashed && !police.pull; // [people] [cine] always seen in the cutscene own driver hidden in first person / bumper view
  if (S.debugCam) fov = S.debugCam(camera, p) || fov; // dev hook: window.__m2.S.debugCam = (camera, player) => fov
  camera.fov += (fov - camera.fov) * (snap ? 1 : Math.min(1, rdt * 3));
  camera.filmOffset = 0;
  camera.updateProjectionMatrix();
}

function chaseCam(x, z, yaw, speed, bike, h, nitro, rdt, snap, lean, horse) {
  S.camX += (x - S.camX) * (snap ? 1 : 1 - Math.exp(-rdt * 7));
  if (horse) {
    // [horse] a little behind and above horse + rider, looking over their shoulder down the road
    camera.position.set(S.camX + Math.sin(yaw) * 0.8, 2.55, z + 5.0 + speed * 0.03);
    camera.lookAt(S.camX * 0.25 + x * 0.75, 1.55, z - 14);
    return 58 + Math.min(18, speed * 0.4) + (nitro ? 6 : 0);
  }
  const dist = (bike ? 4.4 : 4.6 + h * 1.1) + speed * 0.022;
  const height = bike ? 1.95 : 1.45 + h * 0.75;
  camera.position.set(S.camX + Math.sin(yaw) * 0.8, height, z + dist);
  camera.lookAt(S.camX * 0.25 + x * 0.75, bike ? 1.05 : h * 0.62, z - 14);
  if (bike) camera.rotateZ(lean * 0.35);
  return 58 + Math.min(20, speed * 0.28) + (nitro ? 7 : 0);
}
// [free] chase camera that follows the car's heading (turning round, reversing into a bay)
function freeChaseCam(p, rdt, snap) {
  const h = p.view.h;
  const dist = p.isHorse ? 5.2 : p.isBike ? 4.6 : 5.0 + h * 1.1;
  const height = p.isHorse ? 2.7 : p.isBike ? 2.0 : 1.7 + h * 0.8;
  let d = p.yaw - (S.camYaw ?? p.yaw);
  d = Math.atan2(Math.sin(d), Math.cos(d));
  S.camYaw = (S.camYaw ?? p.yaw) + d * (snap ? 1 : 1 - Math.exp(-rdt * 3.2));
  const sx = Math.sin(S.camYaw), cz = Math.cos(S.camYaw);
  S.camX = p.x;
  camera.position.set(p.x + sx * dist, height, p.z + cz * dist);
  camera.lookAt(p.x - sx * 12, h * 0.55, p.z - cz * 12);
  return 60;
}
function hoodCam(p) {
  if (p.isHorse) return horseFpvCam(camera, p, performance.now() / 1000); // [horse] rider's-eye view
  if (p.isBike) {
    camera.position.set(p.x, 1.42, p.z - 0.05);
    camera.lookAt(p.x, 1.05, p.z - 22);
    camera.rotateZ(p.lean * 0.8);
  } else {
    // bumper cam (follows the heading, so it also works when free driving in a service area)
    const y = Math.max(0.85, p.view.h * 0.62), fx = -Math.sin(p.yaw), fz = -Math.cos(p.yaw);
    camera.position.set(p.x + fx * (p.hl + 0.25), y, p.z + fz * (p.hl + 0.25));
    camera.lookAt(p.x + fx * 30, y - 0.25, p.z + fz * 30);
  }
  return 66 + Math.min(16, p.speed * 0.2) + (p.nitroOn ? 6 : 0);
}
function orbitCam(x, y, z, rdt) {
  S.crashAng += rdt * 0.45;
  const R = 9.5;
  camera.position.set(clamp(x - Math.sin(S.crashAng) * R, -26, 4), 3.6 + y * 0.4, z + Math.cos(S.crashAng) * R);
  camera.lookAt(x, 0.6 + y * 0.4, z);
}

// ------------------------------------------------------------------ HUD & audio
let lastNitro = -1;
function updateHud(p, raceT) {
  const subject = S.spec || p;
  const speed = subject ? subject.speed || 0 : 0;
  hud.set('spd', hud.hSpeed, String(Math.round(speed * 3.6)));
  hud.set('gear', hud.hGear, p && !S.spec ? (p.isHorse ? p.view.gait : p.reversing && !p.isHorse ? 'R' : p.speed < 0.5 ? 'N' : String(p.gear)) : ''); // [horse] gait name, [free] R when reversing
  if (p && p.isHorse !== S.horseHud) {
    S.horseHud = p.isHorse; // [horse] the nitro bar is the horse's whip stamina
    hud.hNitro.parentNode.nextElementSibling.textContent = p.isHorse ? 'STAMINA · Shift = whip' : 'NITRO · Shift';
    const tb = document.querySelector('[data-touch="nitro"]');
    if (tb) tb.textContent = p.isHorse ? 'WHIP' : 'NITRO';
  }
  const nv = p ? Math.round(p.nitro * 200) / 2 : 0;
  if (nv !== lastNitro) {
    lastNitro = nv;
    hud.hNitro.style.width = nv + '%';
    hud.hNitro.parentNode.classList.toggle('full', nv > 98);
  }
  hud.set('time', hud.hTime, UI.fmtTime(S.finished ? S.finishTime : Math.max(0, raceT * 1000)));
  hud.set('score', hud.hScore, Math.round(S.score).toLocaleString());
  hud.set('combo', hud.hCombo, S.combo > 1 ? `COMBO x${S.combo}` : '');

  const racers = [];
  if (p) racers.push({ id: S.myId, z: p.crashed ? p.crashPos.z : p.z, color: profile.color, me: true });
  for (const e of remotes.map.values()) if (e.s) racers.push({ id: e.id, z: e.z, color: e.color, me: false });
  const fin = (id) => S.finishedIds.get(id)?.place || (id === S.myId && S.finished ? 0.5 : 0);
  racers.sort((a, b) => {
    const fa = fin(a.id), fb = fin(b.id);
    if (fa && fb) return fa - fb;
    if (fa || fb) return fa ? -1 : 1;
    return a.z - b.z;
  });
  const span = S.endZ - S.startZ;
  for (const r of racers) r.frac = (r.z - S.startZ) / span;
  hud.dotsUpdate(racers);
  const mine = racers.findIndex((r) => r.me);
  hud.set('pos', hud.hPos, mine >= 0 ? `${mine + 1}/${racers.length}` : `—/${racers.length}`);
  const z = subject ? subject.z ?? S.startZ : S.startZ;
  const frac = clamp((z - S.startZ) / span, 0, 1);
  hud.progFill.style.width = (frac * 100).toFixed(2) + '%';

  const km = zToKm(z);
  let next = null;
  for (const q of [...PLACES, ...SERVICE]) if (q.km > km + 0.05 && q.km <= S.route.to + 0.6 && (!next || q.km < next.km)) next = q;
  hud.set('km', hud.progKm, `KM ${Math.max(0, km).toFixed(1)}` + (next ? `  ·  ${next.name.split(' — ')[0]} in ${(next.km - km).toFixed(1)} km` : ''));
  for (const q of [...PLACES, ...SERVICE]) {
    if (Math.abs(q.km - km) < 0.6 && S.lastPlace !== q.name) {
      S.lastPlace = q.name;
      hud.banner(q.type === 'ic' && !q.name.includes('Interchange') ? `${q.name} Interchange` : q.name, q.ur);
    }
  }
  fuel.hudUpdate(km); // [rest]
  hud.vignette.style.opacity = (clamp((speed - 28) / 40, 0, 0.55) + (subject && (subject.nitroOn || subject.nitro === true) ? 0.3 : 0)).toFixed(2);
  const specOn = !!S.spec;
  hud.specBar.classList.toggle('hidden', !(S.race && (!p || S.finished) && remotes.map.size));
  hud.set('spec', hud.specName, specOn ? S.spec.name : S.finished ? 'your car' : '—');
}

// [horse] hooves, neigh and whip crack (no engine)
const horseAudio = new HorseAudio();
let whipWas = false;
function horseAudioTick(p) {
  sound.engine(0, 0, 'car', false);
  sound.horn(false);
  if (p.crashed) {
    sound.road(0, 0, 0, 0);
    return;
  }
  sound.road(p.speed * 0.6, 0, 0, 0);
  horseAudio.update(sound, p.view, 0.016, p.onShoulder ? 1 : p.rumble ? 2 : 0, true);
  if (p.nitroOn && !whipWas) horseAudio.whip(sound, 1);
  whipWas = p.nitroOn;
  const horn = !!(S.inp && S.inp.horn);
  if (horn && !S.hornWas) {
    horseAudio.neigh(sound, 1);
    net.send({ t: 'fx', k: 'horn', x: p.x, z: p.z });
  }
  S.hornWas = horn;
}
function raceAudio(p, raceT) {
  audioWorld(p); // [audio]
  if (!p || S.ui === 'results') {
    sound.engine(0, 0, 'car', false);
    sound.road(0, 0, 0, 0);
    sound.horn(false);
    return;
  }
  if (p.isHorse) return horseAudioTick(p); // [horse]
  const kind = p.spec.model === 'bike70' ? 'bike70' : p.spec.model === 'bike1000' ? 'bike1000' : 'car';
  if (p.crashed) {
    if (kind === 'car') engFx.update(0.016, { stage: 0, turbo: 0, throttle: 0, rpm: 0, speed: 0, gear: 1, crashed: true, x: p.x, z: p.z, hl: p.hl }); // [damage]
    sound.engine(0.1, 0, kind, false);
    sound.road(0, 0, p.events.some((e) => e.type === 'slide') ? 0.8 : 0, 0);
    sound.horn(false);
    return;
  }
  const thr = S.inp ? S.inp.throttle : 0;
  sound.engine(p.rpm, raceT < 0 ? thr : thr * (p.nitroOn ? 1 : 0.8), kind, true, p.spec.stage | 0, p.dmg || 0, p.spec.model); // [damage] [audio] model -> engine character
  if (kind === 'car') engFx.update(S.dtAudio || 0.016, { stage: p.spec.stage | 0, turbo: S.tuneTurbo | 0, throttle: thr, rpm: p.rpm, speed: p.speed, gear: p.gear, nitroOn: p.nitroOn, crashed: false, x: p.x, z: p.z, hl: p.hl }); // [damage]
  const screech = (p.braking && p.speed > 14 ? 0.8 : 0) + clamp((Math.abs(p.vx) - 6) / 6, 0, 0.6);
  sound.road(p.speed, Math.min(1, screech), p.scrape ? 1 : 0, p.onShoulder ? 1 : p.rumble ? 0.6 : 0);
  const horn = !!(S.inp && S.inp.horn);
  sound.horn(horn, kind);
  if (horn && !S.hornWas) net.send({ t: 'fx', k: 'horn', x: p.x, z: p.z });
  S.hornWas = horn;
}

// [audio] ambience (weather), cabin muffling in first-person, Doppler voices for the nearest traffic + other players
function audioWorld(p) {
  const racing = !!p && S.ui !== 'results' && !S.attract;
  sound.setScene(S.weather, racing && !p.crashed ? p.speed : 0, racing);
  sound.setCabin(racing && S.camMode === CAM_COCKPIT ? 1 : 0);
  if (!racing || p.isHorse || p.crashed) return sound.trafficVoices(null);
  const list = [];
  for (const o of traffic.near) if (o.kind === 'car' && o.speed > 2) list.push({ id: 'c' + o.i, x: o.x, z: o.z, speed: o.speed, model: o.type, big: o.big });
  for (const e of remotes.map.values()) if (e.s && Math.abs(e.z - p.z) < 80) list.push({ id: 'r' + e.id, x: e.x, z: e.z, speed: e.speed || 0, model: e.spec?.model, big: false });
  sound.trafficVoices(list, { x: p.x, z: p.z, speed: p.speed });
}

// adaptive resolution: drop the pixel ratio if the frame rate is poor
let perfAcc = 0, perfN = 0;
function perf(rdt) {
  perfAcc += rdt;
  perfN++;
  if (perfAcc < 4) return;
  const fps = perfN / perfAcc;
  perfAcc = perfN = 0;
  if (fps < 42 && pixelRatio > 1) {
    pixelRatio = Math.max(1, pixelRatio - 0.25);
    renderer.setPixelRatio(pixelRatio);
    resize();
  } else if (!document.hidden && S.race && fx.slow(fps)) perfAcc = perfN = 0; // [render] then drop AO/MSAA, then the whole pipeline
}

// ------------------------------------------------------------------ boot
showMenu();
(async () => {
  // real .glb car models listed in /models/models.json (optional) must be ready before any car is built
  const n = await loadModels(getModel, (i, total) => setStatus(`Loading 3D car models… ${i}/${total}`));
  const done = n ? `${n} real 3D car model${n > 1 ? 's' : ''} loaded.` : '';
  setStatus(done);
  // the menu panel has no room for a permanent status line on 720 px screens: clear the success note after a while
  if (done) setTimeout(() => $('menu-status').textContent === done && setStatus(''), 4000);
  // [road] real M-2 profile (horizontal curves, climbs, bridges, speed zones); falls back to the old fake curve
  try {
    const rp = await loadRoadProfile('assets/road/m2_profile.json');
    world.road = rp;
    { const dl = police.speedLimit; police.speedLimit = (km) => Math.min(dl(km), limitFor(km, false, rp.speedAt(km) || 120)); } // [police] real posted limits (toll/service-area limits kept); light-vehicle limit in the Salt Range
    // [elev] real road height (SRTM) lifts the world in the bend shader; the old fake vertical parabola is switched off
    setRoadElevation(Float32Array.from(rp.data.elev), (rp.data.stepM / 1000) * 100);
    roadBend.fn = (km) => [rp.bendAt(km, ROAD_BEND.h, 0)[0], 0];
  } catch (e) { console.warn('[road] profile unavailable, using the fallback curve', e.message); }
  const coreP = People.loadPeople('core'); // [people] background, ~4.5 MB core then the rest
  coreP.then(() => setTimeout(() => People.loadPeople('more').then(() => warmScene({ scene, camera, renderer, fx, kinds: People.loadedKinds(), vehicles: false })), 3000)); // [render] + warm the late people
  startAttract();
  requestAnimationFrame(frame);
  coreP.then(() => warmScene({ scene, camera, renderer, fx, kinds: People.loadedKinds() }).then(() => { fx.warmed = true; })); // [render] compile every shader the race will need while the menu shows
})();
window.__m2 = { S, net, traffic, world, camera, effects, beginRace, remotes, cockpit, police }; // [cockpit] + cockpit, [police] + police
window.__m2.fx = fx; // [render]
window.__m2.ambient = ambient; // [people] test hook
Object.assign(window.__m2, { dmgfx, engFx, sound, THREE, profile, scene, rest, fuel }); // [damage] test hooks (+ scene, rest, fuel)
