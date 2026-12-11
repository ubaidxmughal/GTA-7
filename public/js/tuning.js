// Stage-tune garage: per-vehicle performance upgrades (local player's physics only), visual mods
// (rims, window tint, lowered stance, rear spoiler, underglow, racing stripes) and the rupee economy.
//
// Visual mods never touch the geometry that traffic shares: a tuned car gets its own lowered / tinted
// copies of the body, detail and lamp geometries (attributes are shared where possible), plus small
// overlay meshes that reuse the existing bent materials. Real .glb models get what is feasible
// (spoiler, underglow, lowering, tint & rims by material name).
import { sanitizePlate } from './plateText.js'; // [plates]
import * as THREE from 'three';
import { PLAYER_VEHICLES } from './config.js';
import { GeoBuilder } from './geo.js';
import { bend } from './bend.js';
import { getModel, detailMat, lightsMat, bodyMat } from './vehicles.js';
import * as CARS from './cars.js';
import { applyHorseLooks } from './horse.js'; // [horse]

// ---------------------------------------------------------------- catalogue
export const START_MONEY = 60000;
// price scale per vehicle: a Mehran Stage 1 is pocket money, a Land Cruiser Stage 3 is not
export const PRICE_K = { cd70: 0.22, mehran: 0.35, corolla: 1, civic: 1.25, superbike: 1.6, landcruiser: 2.4, horse: 0.3 };

// Multipliers per level. A full build ≈ +19% top speed, ≈ +31% acceleration, ≈ +23% grip.
export const PERF = [
  {
    key: 'engine', name: 'Engine', ur: 'انجن',
    lv: ['Stock', 'Stage 1', 'Stage 2', 'Stage 3'],
    info: ['Factory tune', 'ECU remap, cold-air intake, free-flow exhaust', 'Cams, headers, bigger injectors', 'Forged internals, full race map'],
    bikeInfo: ['Factory tune', 'Re-jet / ECU flash, slip-on exhaust', 'Hot cams, full exhaust system', 'Full race engine build'],
    price: [25000, 65000, 150000], top: [1, 1.04, 1.08, 1.12], accel: [1, 1.1, 1.21, 1.34], // [damage] bigger, clearly felt stage steps
  },
  {
    key: 'turbo', name: 'Turbo', bikeName: 'Big-bore kit', ur: 'ٹربو', bikeUr: 'بگ بور',
    lv: ['None', 'Turbo kit', 'Big turbo'], bikeLv: ['Stock', 'Big-bore kit', 'Big-bore + head port'],
    info: ['Naturally aspirated', 'Low-boost turbo with intercooler', 'Bigger turbo, more boost'],
    bikeInfo: ['Stock cylinder', 'Larger bore and piston', 'Ported head, bigger valves'],
    price: [110000, 240000], top: [1, 1.03, 1.06], accel: [1, 1.05, 1.1],
  },
  {
    key: 'nitro', name: 'Nitrous', ur: 'نائٹرس',
    lv: ['Stock', '10 lb bottle', '15 lb wet kit', 'Twin bottles'],
    info: ['Small bottle', 'Bigger bottle, stronger shot', 'Longer, stronger boost', 'Longest, strongest boost'],
    price: [30000, 60000, 110000],
  },
  {
    key: 'tyres', name: 'Tyres', ur: 'ٹائر',
    lv: ['Stock', 'Sport', 'Semi-slick', 'Track'],
    info: ['Economy tyres', 'Sticky road tyres', 'Semi-slicks, more grip', 'Track compound'],
    price: [25000, 55000, 95000], grip: [1, 1.04, 1.08, 1.12], brake: [1, 1.03, 1.06, 1.08],
  },
  {
    key: 'brakes', name: 'Brakes', ur: 'بریک',
    lv: ['Stock', 'Sport pads', 'Big brake kit', 'Race calipers'],
    info: ['Factory brakes', 'Better pads and fluid', 'Bigger discs, 4-pot calipers', '6-pot race calipers'],
    price: [18000, 40000, 85000], brake: [1, 1.1, 1.2, 1.3],
  },
  {
    key: 'susp', name: 'Suspension', ur: 'سسپنشن',
    lv: ['Stock', 'Lowering springs', 'Coilovers', 'Race coilovers'], bikeLv: ['Stock', 'Stiffer springs', 'Adjustable shocks', 'Race forks & shock'],
    info: ['Factory ride height', 'Lower and firmer', 'Adjustable, sits lower', 'Slammed race setup'],
    bikeInfo: ['Factory setup', 'Less dive and wobble', 'Tuned damping', 'Full race suspension'],
    price: [22000, 55000, 105000], grip: [1, 1.025, 1.05, 1.07],
  },
  {
    key: 'weight', name: 'Weight reduction', ur: 'وزن',
    lv: ['Stock', 'Stripped interior', 'Carbon panels'], bikeLv: ['Stock', 'Lightweight parts', 'Carbon bodywork'],
    info: ['Full interior', 'Rear seats and sound deadening out', 'Carbon bonnet, boot and doors'],
    bikeInfo: ['Stock', 'Lithium battery, light exhaust', 'Carbon fairings and tank cover'],
    price: [28000, 75000], top: [1, 1.01, 1.02], accel: [1, 1.03, 1.06], grip: [1, 1.015, 1.03],
  },
];
export const PERF_BY = Object.fromEntries(PERF.map((u) => [u.key, u]));
const NOS = { drain: [0.22, 0.19, 0.165, 0.14], boost: [1.7, 1.8, 1.9, 2.0], top: [1.2, 1.22, 1.24, 1.26], regen: [0.012, 0.014, 0.016, 0.018] };

export const NEON = [0, 0x19ff7a, 0x2aa8ff, 0xff2d3d, 0xb04bff, 0xffb11a];
export const LOOKS = [
  { key: 'rims', name: 'Rims', ur: 'رِم', bike: true, opts: [['Stock', 0], ['Matte black', 12000], ['Chrome', 22000], ['Gold', 35000]] },
  { key: 'tint', name: 'Window tint', ur: 'کالے شیشے', opts: [['None', 0], ['Light', 3000], ['Dark', 5000], ['Limo', 8000]] },
  { key: 'spoiler', name: 'Rear spoiler', ur: 'سپائلر', opts: [['None', 0], ['Lip', 9000], ['GT wing', 30000]] },
  { key: 'glow', name: 'Underglow neon', ur: 'نیون', bike: true, opts: [['Off', 0], ['Green', 15000], ['Blue', 15000], ['Red', 15000], ['Purple', 15000], ['Amber', 15000]] },
  { key: 'stripes', name: 'Racing stripes', ur: 'دھاریاں', opts: [['None', 0], ['White', 7000], ['Black', 7000], ['Gold', 9000]] },
];
export const LOOKS_BY = Object.fromEntries(LOOKS.map((u) => [u.key, u]));

const isBike = (vk) => PLAYER_VEHICLES[vk]?.kind === 'bike';
const isHorse = (vk) => PLAYER_VEHICLES[vk]?.kind === 'horse'; // [horse]

// [horse] the same upgrade slots, as horse care: names, levels, info (prices come from PERF × PRICE_K.horse)
export const HORSE_UP = {
  engine: { name: 'Desi ghee feed', ur: 'دیسی گھی کی خوراک', lv: ['Plain hay', 'Chana & oats', 'Desi ghee mix', 'Badam & ghee'], info: ['Whatever is in the stable', 'Roasted chana, oats and jaggery', 'A spoonful of desi ghee in every bucket', 'Almonds, ghee and a prayer'] },
  turbo: { name: 'Hill training', ur: 'پہاڑی تربیت', lv: ['None', 'Weekend gallops', 'Salt Range runs'], info: ['Stable walks only', 'Gallops along the canal bank', 'Hill sprints in the Salt Range'] },
  nitro: { name: 'Stamina (whip)', ur: 'ہمت', lv: ['Stock', 'Fit', 'Marathon', 'Champion'], info: ['A short burst, then puffing', 'Whip lasts a bit longer', 'Endurance-horse lungs', 'Never runs out of breath'] },
  tyres: { name: 'Horseshoes', ur: 'نعل', lv: ['Plain iron', 'Studded', 'Tungsten tips', 'Racing plates'], info: ['Worn-out iron shoes', 'Studs bite the tarmac', 'Tungsten tips do not wear', 'Light racing plates, great grip'] },
  brakes: { name: 'Bit & reins', ur: 'لگام', lv: ['Rope halter', 'Snaffle bit', 'Pelham bit', 'Master reins'], info: ['Mostly a suggestion', 'Gentle, clear signals', 'Firm and precise', 'Stops on a rupee'] },
  susp: { name: 'Racing saddle', ur: 'زین', lv: ['Plain pad', 'Padded saddle', 'Endurance saddle', 'Race saddle'], info: ['A folded blanket', 'Comfortable and secure', 'Steady rider, steady horse', 'Deep seat, rock-solid balance'] },
  weight: { name: 'Light tack', ur: 'ہلکا سامان', lv: ['Stock', 'Light stirrups', 'Featherweight tack'], info: ['All the old tack', 'Aluminium stirrups', 'Every gram counts'] },
};
export const HORSE_LOOKS = {
  rims: { name: 'Bridle', ur: 'لگام سجاوٹ', opts: [['Plain', 0], ['Black leather', 12000], ['Red tassels', 22000], ['Gold jhoomar', 35000]] },
  spoiler: { name: 'Plume', ur: 'کلغی', opts: [['None', 0], ['Red & white', 9000], ['Golden', 30000]] },
  stripes: { name: 'Saddle-blanket trim', ur: 'شبراق', opts: [['None', 0], ['White', 7000], ['Black', 7000], ['Gold zari', 9000]] },
};
export const perfTitle = (vk, u) => (isHorse(vk) ? HORSE_UP[u.key] : null) || { name: (isBike(vk) && u.bikeName) || u.name, ur: (isBike(vk) && u.bikeUr) || u.ur };
export const lookDef = (vk, u) => (isHorse(vk) && HORSE_LOOKS[u.key]) || u;
const clampInt = (v, a, b) => {
  const n = Math.round(Number(v));
  return Number.isFinite(n) ? Math.min(b, Math.max(a, n)) : a;
};
const blank = () => ({ engine: 0, turbo: 0, nitro: 0, tyres: 0, brakes: 0, susp: 0, weight: 0, rims: 0, tint: 0, spoiler: 0, glow: 0, stripes: 0, own: [] });

function normTune(t, vk) {
  const o = blank();
  if (t && typeof t === 'object') {
    for (const u of PERF) o[u.key] = clampInt(t[u.key], 0, u.price.length);
    if (Array.isArray(t.own)) o.own = [...new Set(t.own.filter((s) => typeof s === 'string' && s.length < 16))].slice(0, 40);
    for (const u of LOOKS) {
      const id = clampInt(t[u.key], 0, u.opts.length - 1);
      o[u.key] = id && o.own.includes(u.key + id) && lookAvailable(vk, u.key) ? id : 0;
    }
  }
  return o;
}

// [dev] unlimited money for modifications (for now): the wallet is topped up and upgrades cost nothing.
// Set to false to bring prices back.
export const UNLIMITED_MONEY = true;

// Adds money + per-vehicle tune to a profile (old profiles get the starting balance).
export function initProfile(p) {
  if (UNLIMITED_MONEY) p.money = 99999999;
  if (!Number.isFinite(p.money) || p.money < 0) p.money = START_MONEY;
  p.money = Math.min(Math.round(p.money), 999999999);
  const src = p.tune && typeof p.tune === 'object' ? p.tune : {};
  p.tune = {};
  for (const k of Object.keys(PLAYER_VEHICLES)) p.tune[k] = normTune(src[k], k);
  p.plate = sanitizePlate(p.plate); // [plates] custom number plate { t, s }
  return p;
}
export const tuneOf = (p, vk = p.vehicle) => (p.tune && p.tune[vk]) || blank();
export const stageOf = (t) => (t ? t.engine | 0 : 0);

const roundPrice = (v) => (v < 10000 ? Math.round(v / 100) * 100 : Math.round(v / 500) * 500);
export const perfPrice = (vk, key, lvl) => roundPrice(PERF_BY[key].price[lvl - 1] * (PRICE_K[vk] ?? 1));
export const lookPrice = (vk, key, id) => roundPrice(LOOKS_BY[key].opts[id][1] * Math.max(0.5, Math.sqrt(PRICE_K[vk] ?? 1)));
export const perfLevelName = (vk, key, lvl) => {
  if (isHorse(vk)) return HORSE_UP[key].lv[lvl]; // [horse]
  const u = PERF_BY[key];
  return ((isBike(vk) && u.bikeLv) || u.lv)[lvl];
};
export const perfInfo = (vk, key, lvl) => {
  if (isHorse(vk)) return HORSE_UP[key].info[lvl]; // [horse]
  const u = PERF_BY[key];
  return ((isBike(vk) && u.bikeInfo) || u.info)[lvl];
};
export const lookAvailable = (vk, key) => (isHorse(vk) ? !!HORSE_LOOKS[key] : LOOKS_BY[key].bike || !isBike(vk)); // [horse]

// Buy the next level of a performance part (installed straight away).
export function buyPerf(p, vk, key) {
  const t = tuneOf(p, vk);
  const next = (t[key] | 0) + 1;
  if (next > PERF_BY[key].price.length) return { ok: false, why: 'max' };
  const cost = perfPrice(vk, key, next);
  if (!UNLIMITED_MONEY && p.money < cost) return { ok: false, why: 'money', cost };
  if (!UNLIMITED_MONEY) p.money -= cost;
  t[key] = next;
  return { ok: true, cost, level: next };
}
// Equip a visual option, buying it first if needed.
export function pickLook(p, vk, key, id) {
  const t = tuneOf(p, vk);
  if (!lookAvailable(vk, key)) return { ok: false, why: 'na' };
  if (id === 0 || t.own.includes(key + id)) {
    t[key] = id;
    return { ok: true, cost: 0 };
  }
  const cost = lookPrice(vk, key, id);
  if (!UNLIMITED_MONEY && p.money < cost) return { ok: false, why: 'money', cost };
  if (!UNLIMITED_MONEY) p.money -= cost;
  t.own.push(key + id);
  t[key] = id;
  return { ok: true, cost };
}

// ---------------------------------------------------------------- physics
// The player's spec with the tune applied (top/accel/brake in m/s and m/s², like config.js).
export function tunedSpec(vk, t) {
  const base = PLAYER_VEHICLES[vk] || PLAYER_VEHICLES.corolla;
  t = t || blank();
  let top = 1, accel = 1, grip = 1, brake = 1;
  for (const u of PERF) {
    const l = Math.min(u.price.length, Math.max(0, t[u.key] | 0));
    if (u.top) top *= u.top[l];
    if (u.accel) accel *= u.accel[l];
    if (u.grip) grip *= u.grip[l];
    if (u.brake) brake *= u.brake[l];
  }
  const n = Math.min(3, Math.max(0, t.nitro | 0));
  if (base.kind === 'horse') { // [horse] whip: a shorter, gentler burst than nitrous; stamina refills quickly
    return {
      ...base, top: base.top * top, accel: base.accel * accel, handling: base.handling * grip, brake: base.brake * brake,
      nitroDrain: [0.3, 0.26, 0.22, 0.18][n], nitroBoost: [1.45, 1.5, 1.55, 1.6][n], nitroTop: [1.14, 1.16, 1.18, 1.2][n], nitroRegen: [0.03, 0.035, 0.04, 0.045][n],
      stage: t.engine | 0, mul: { top, accel, grip, brake },
    };
  }
  return {
    ...base, top: base.top * top, accel: base.accel * accel, handling: base.handling * grip, brake: base.brake * brake,
    nitroDrain: NOS.drain[n], nitroBoost: NOS.boost[n], nitroTop: NOS.top[n], nitroRegen: NOS.regen[n],
    stage: t.engine | 0, mul: { top, accel, grip, brake },
  };
}
// nitro "power" for stat bars: boost × burn time
export const nitroPower = (s) => ((s.nitroBoost - 1) * 0.5 + (s.nitroTop - 1)) / s.nitroDrain;

// ---------------------------------------------------------------- network (compact, visual only + stage badge)
const NET = [['e', 'engine', 3], ['s', 'susp', 3], ['r', 'rims', 3], ['ti', 'tint', 3], ['sp', 'spoiler', 2], ['g', 'glow', 5], ['st', 'stripes', 3]];
export function netTune(p, vk = p.vehicle) {
  const t = tuneOf(p, vk);
  const o = {};
  for (const [k, f] of NET) if (t[f]) o[k] = t[f] | 0;
  if (p.plate) (o.pl = p.plate.t), (o.ps = p.plate.s); // [plates] shown to other players
  return o;
}
export function fromNet(o) {
  const t = blank();
  if (o && typeof o === 'object') for (const [k, f, max] of NET) t[f] = clampInt(o[k], 0, max);
  return t;
}
export const tuneKey = (o) => NET.map(([k]) => (o && o[k]) | 0).join('');

// ---------------------------------------------------------------- economy
const PLACE_PAY = [15000, 9000, 6000, 4000, 3000, 2000, 1500, 1000];
const ord = (n) => n + (['th', 'st', 'nd', 'rd'][(n % 100 >> 3) ^ 1 && n % 10] || 'th');
// o: { vk, routeKm, distKm, finished, place, racers, score, closeCalls, crashes }
export function earnings(o) {
  const rf = Math.sqrt(Math.max(1, (o.routeKm || 32.6) / 32.6));
  const items = [];
  const add = (label, ur, amount, note = '') => {
    amount = Math.round(amount / 50) * 50;
    if (amount) items.push({ label, ur, amount, note });
  };
  const dist = Math.max(0, o.distKm || 0);
  add('Distance', 'فاصلہ', dist * 400, `${dist.toFixed(1)} km × Rs 400`);
  if (o.finished) {
    if (o.racers > 1) add(`${ord(o.place)} place`, 'پوزیشن', (PLACE_PAY[o.place - 1] ?? 1000) * rf);
    else add('Finish bonus', 'منزل', 8000 * rf);
  }
  add('Score', 'سکور', Math.max(0, o.score || 0) * 0.5, `${Math.round(o.score || 0).toLocaleString('en-US')} pts`);
  add('Close calls', 'بال بال بچے', (o.closeCalls || 0) * 350, `${o.closeCalls || 0} × Rs 350`);
  if (o.finished && !o.crashes) add('Clean ride bonus', 'صاف ڈرائیونگ', 5000 * rf);
  const gross = items.reduce((s, i) => s + i.amount, 0);
  if (false && o.crashes > 0) { // [damage] repairs are paid in the garage (persistent damage), not deducted twice
    const rep = Math.min(gross * 0.5, o.crashes * 2000 * Math.max(0.5, PRICE_K[o.vk] ?? 1));
    add(`Repairs`, 'مرمت', -rep, `${o.crashes} crash${o.crashes > 1 ? 'es' : ''}`);
  }
  return { items, total: Math.max(0, items.reduce((s, i) => s + i.amount, 0)) };
}

// Rupees with Pakistani (lakh) digit grouping: 150000 → "Rs 1,50,000"
export function fmtRs(n) {
  n = Math.round(n || 0);
  const s = String(Math.abs(n));
  let out = s.slice(-3), rest = s.slice(0, -3);
  while (rest.length > 2) {
    out = rest.slice(-2) + ',' + out;
    rest = rest.slice(0, -2);
  }
  if (rest) out = rest + ',' + out;
  return (n < 0 ? '−' : '') + 'Rs ' + out;
}

// ---------------------------------------------------------------- visuals: shared helpers
const lin = (hex) => {
  const c = new THREE.Color(hex);
  return [c.r, c.g, c.b];
};
const hexOr = (name, d) => (typeof CARS[name] === 'number' ? CARS[name] : d);
const C_GLASS = lin(hexOr('GLASS', 0x3e464d));
const C_TYRE = lin(hexOr('TYRE', 0x151515));
const WHEEL_COLS = [hexOr('TYRE', 0x151515), hexOr('RIM', 0xbfc3c9), hexOr('STEEL', 0x34373b), hexOr('CHROME', 0xdfe3e8), hexOr('GRILLE', 0x0f1011)].map(lin);
const sameCol = (a, i, c) => Math.abs(a[i] - c[0]) < 1e-4 && Math.abs(a[i + 1] - c[1]) < 1e-4 && Math.abs(a[i + 2] - c[2]) < 1e-4;

const DROP = [0, 0.018, 0.03, 0.042]; // ride height drop per suspension level (m)
const TINT = [null, 0x262c31, 0x15181b, 0x070809];
// aftermarket rims are bigger than stock (low-profile tyres); win = what shows between the spokes (brake disc)
const RIMS = [
  null,
  { col: 0x1d1f22, rough: 0.45, metal: 0.5, lip: 0xc6cad0, lipR: 0.14, lipM: 1, cap: 0x1d1f22, win: 0x75797f, n: 6, spoke: 0.2 }, // satin black, machined lip
  { col: 0xf3f6f9, rough: 0.04, metal: 1, lip: 0xf3f6f9, lipR: 0.04, lipM: 1, cap: 0xf3f6f9, win: 0x17181a, n: 10, spoke: 0.1 }, // chrome multi-spoke
  { col: 0xd3a43a, rough: 0.2, metal: 1, lip: 0xe7c46a, lipR: 0.12, lipM: 1, cap: 0xd3a43a, win: 0x1a1b1d, n: 5, spoke: 0.24 }, // gold 5-spoke
];
const STRIPES = [null, [0xf2f2ef, 0.32, 0], [0x121315, 0.35, 0.1], [0xd6ad48, 0.25, 0.7]];
const CARBON = 0x1b1c1f;

// wheel clusters from the tyre-coloured vertices of a procedural detail geometry
const wheelCache = new Map();
function wheels(type, bike) {
  if (wheelCache.has(type)) return wheelCache.get(type);
  const g = getModel(type).detail;
  const out = [];
  if (g && g.attributes.color) {
    const pos = g.attributes.position.array, col = g.attributes.color.array;
    const map = new Map();
    for (let i = 0; i < pos.length; i += 3) {
      if (!sameCol(col, i, C_TYRE)) continue;
      const x = pos[i], y = pos[i + 1], z = pos[i + 2];
      const s = bike ? 0 : x > 0 ? 1 : -1;
      const k = s * 2 + (z < 0 ? 0 : 1);
      let c = map.get(k);
      if (!c) map.set(k, (c = { s, x0: x, x1: x, y0: y, y1: y, z0: z, z1: z }));
      c.x0 = Math.min(c.x0, x); c.x1 = Math.max(c.x1, x);
      c.y0 = Math.min(c.y0, y); c.y1 = Math.max(c.y1, y);
      c.z0 = Math.min(c.z0, z); c.z1 = Math.max(c.z1, z);
    }
    for (const c of map.values()) out.push({ s: c.s, x0: c.x0, x1: c.x1, cy: (c.y0 + c.y1) / 2, cz: (c.z0 + c.z1) / 2, R: (c.y1 - c.y0) / 2 });
  }
  wheelCache.set(type, out);
  return out;
}

// Top-down height map along a few lengthwise columns (for stripes and the spoiler anchor).
// srcs: [{ pos, index, glass(triIndex, vertexIndex) }] in model space.
const HM_X = [-0.21, -0.05, 0, 0.05, 0.21];
const HM_DZ = 0.04;
function heightMap(srcs, l, wScale) {
  const xs = HM_X.map((x) => x * wScale);
  const z0 = -l / 2 - 0.12, nz = Math.ceil((l + 0.24) / HM_DZ) + 1;
  const H = xs.map(() => new Float32Array(nz).fill(-9));
  const G = xs.map(() => new Uint8Array(nz));
  for (const s of srcs) {
    const p = s.pos, idx = s.index, n = idx ? idx.length : p.length / 3;
    for (let t = 0; t + 2 < n; t += 3) {
      const ia = idx ? idx[t] : t, ib = idx ? idx[t + 1] : t + 1, ic = idx ? idx[t + 2] : t + 2;
      const ax = p[ia * 3], ay = p[ia * 3 + 1], az = p[ia * 3 + 2];
      const bx = p[ib * 3], by = p[ib * 3 + 1], bz = p[ib * 3 + 2];
      const cx = p[ic * 3], cy = p[ic * 3 + 1], cz = p[ic * 3 + 2];
      const e1x = bx - ax, e1z = bz - az, e2x = cx - ax, e2z = cz - az;
      const det = e1x * e2z - e2x * e1z;
      if (Math.abs(det) < 1e-7) continue;
      const minx = Math.min(ax, bx, cx), maxx = Math.max(ax, bx, cx);
      const minz = Math.min(az, bz, cz), maxz = Math.max(az, bz, cz);
      let glass = -1;
      for (let k = 0; k < xs.length; k++) {
        const x = xs[k];
        if (x < minx || x > maxx) continue;
        const i0 = Math.max(0, Math.ceil((minz - z0) / HM_DZ)), i1 = Math.min(nz - 1, Math.floor((maxz - z0) / HM_DZ));
        for (let i = i0; i <= i1; i++) {
          const px = x - ax, pz = z0 + i * HM_DZ - az;
          const u = (px * e2z - e2x * pz) / det, w = (e1x * pz - px * e1z) / det;
          if (u < -1e-6 || w < -1e-6 || u + w > 1 + 1e-6) continue;
          const y = ay + u * (by - ay) + w * (cy - ay);
          if (y > H[k][i]) {
            if (glass < 0) glass = s.glass ? (s.glass(t / 3, ia) ? 1 : 0) : 0;
            H[k][i] = y;
            G[k][i] = glass;
          }
        }
      }
    }
  }
  return { xs, z0, nz, H, G, srcs };
}

const hmCache = new Map();
function procHeightMap(type) {
  if (hmCache.has(type)) return hmCache.get(type);
  const g = getModel(type);
  const srcs = [];
  if (g.body) srcs.push({ pos: g.body.attributes.position.array, index: g.body.index?.array });
  if (g.detail) {
    const col = g.detail.attributes.color?.array;
    srcs.push({ pos: g.detail.attributes.position.array, index: g.detail.index?.array, glass: col ? (t, ia) => sameCol(col, ia * 3, C_GLASS) : null });
  }
  const hm = heightMap(srcs, g.l, g.w / 1.78);
  hmCache.set(type, hm);
  return hm;
}

// ---- .glb analysis (once per model type): which meshes are wheels, glass, rims; where the wheels are
const GLASS_RE = /glass|window|windshield|windscreen/i;
const MIRROR_RE = /mirror|reflect|chrome/i;
const LAMP_RE = /light|lamp|lens|indicator|signal/i;
const TYRE_RE = /tyre|tire/i;
const BRAKE_RE = /calip|callip|brake|disc|rotor|drum/i;
const RIM_RE = /(^|[^a-z])(rims?|alloys?|spokes?)([^a-z]|$)/i;
const WHEEL_RE = /(^|[^a-z])(rims?|alloys?|spokes?|wheels?|hubs?|hubcaps?|brakes?|discs?|rotors?|lugs?)([^a-z]|$)|tyre|tire|calipers?|callipers?/i;
const matsOf = (o) => (Array.isArray(o.material) ? o.material : [o.material]);
const words = (s) => s.replace(/([a-z])([A-Z])/g, '$1 $2'); // "FrontWheelRim" → "Front Wheel Rim" (but "primary" stays one word)
const glbMeshes = (obj) => {
  const out = [];
  obj.traverse((o) => o.isMesh && o.geometry?.attributes?.position && out.push(o));
  return out;
};
// geometry sharing the original attributes, triangles re-ordered into group 0 (keep) and group 1 (pred true)
function splitGeo(src, pred) {
  if (src.groups?.length > 1) return null;
  const idx = src.index ? src.index.array : null;
  const n = idx ? idx.length : src.attributes.position.count;
  const A = [], B = [];
  for (let t = 0; t + 2 < n; t += 3) {
    const a = idx ? idx[t] : t, b = idx ? idx[t + 1] : t + 1, c = idx ? idx[t + 2] : t + 2;
    (pred(a, b, c) ? B : A).push(a, b, c);
  }
  if (!B.length || !A.length) return B.length ? 'all' : null;
  const g = new THREE.BufferGeometry();
  for (const [name, attr] of Object.entries(src.attributes)) g.setAttribute(name, attr);
  const Arr = src.attributes.position.count > 65535 ? Uint32Array : Uint16Array;
  g.setIndex(new THREE.BufferAttribute(Arr.from([...A, ...B]), 1));
  g.addGroup(0, A.length, 0);
  g.addGroup(A.length, B.length, 1);
  if (!src.boundingSphere) src.computeBoundingSphere();
  g.boundingSphere = src.boundingSphere.clone();
  if (src.boundingBox) g.boundingBox = src.boundingBox.clone();
  return g;
}
// per corner (±x, ±z) bounds of the vertices of some analysed meshes
function corners(recs) {
  const Q = [0, 1, 2, 3].map(() => ({ n: 0, x0: Infinity, x1: -Infinity, y0: Infinity, y1: -Infinity, z0: Infinity, z1: -Infinity }));
  for (const r of recs) {
    const P = r.pos;
    for (let i = 0; i < P.length; i += 3) {
      const x = P[i], y = P[i + 1], z = P[i + 2];
      const q = Q[(x >= 0 ? 1 : 0) + (z >= 0 ? 2 : 0)], ax = Math.abs(x);
      q.n++;
      if (ax < q.x0) q.x0 = ax;
      if (ax > q.x1) q.x1 = ax;
      if (y < q.y0) q.y0 = y;
      if (y > q.y1) q.y1 = y;
      if (z < q.z0) q.z0 = z;
      if (z > q.z1) q.z1 = z;
    }
  }
  return Q;
}
const glbInfoCache = new Map();
function glbInfo(v) {
  const key = 'glb:' + v.type;
  let info = glbInfoCache.get(key);
  if (info) return info;
  v.root.updateMatrixWorld(true);
  const inv = new THREE.Matrix4().copy(v.model.matrixWorld).invert();
  const M = new THREE.Matrix4(), p = new THREE.Vector3();
  const recs = glbMeshes(v.glb.obj).map((o) => {
    M.multiplyMatrices(inv, o.matrixWorld);
    const a = o.geometry.attributes.position;
    const pos = new Float32Array(a.count * 3);
    let minY = Infinity, maxY = -Infinity;
    for (let i = 0; i < a.count; i++) {
      p.fromBufferAttribute(a, i).applyMatrix4(M);
      pos[i * 3] = p.x; pos[i * 3 + 1] = p.y; pos[i * 3 + 2] = p.z;
      if (p.y < minY) minY = p.y;
      if (p.y > maxY) maxY = p.y;
    }
    const mats = matsOf({ material: o.userData.baseMat || o.material });
    const names = mats.map((m) => words(`${m?.name || ''} ${o.name || ''}`));
    const all = names.join(' | ');
    return { o, pos, index: o.geometry.index?.array, groups: o.geometry.groups || [], minY, maxY, names, paint: !!o.userData.paint, tyre: TYRE_RE.test(all), rim: RIM_RE.test(all) && !TYRE_RE.test(all), wheel: WHEEL_RE.test(all) };
  });
  // unnamed parts ("Material3_30"): wheel-shaped meshes are four round clusters, one per corner, near the road
  const byShape = !recs.some((r) => r.tyre || r.rim);
  if (byShape) {
    for (const r of recs) {
      if (r.paint) continue;
      const q = corners([r]);
      const ok = q.every((c) => {
        const ey = c.y1 - c.y0, ez = c.z1 - c.z0, R = Math.max(ey, ez) / 2;
        return c.n > 8 && R > 0.17 && R < 0.55 && Math.abs(ey - ez) < 0.15 * Math.max(ey, ez) && c.x1 - c.x0 < 0.45 && c.y0 < 0.25;
      });
      if (!ok) continue;
      r.wheel = true;
      if (r.minY < 0.04) r.tyre = true;
      else r.rim = true;
    }
  }
  const hasTyre = recs.some((r) => r.tyre);
  // no separate tyre meshes and the "rim" reaches the road → it is rim + tyre in one mesh (split it by radius)
  for (const r of recs) r.rimTyre = !hasTyre && r.rim && r.minY < 0.04;
  // wheel cylinders, one per corner, from the tyres (or the rim+tyre meshes, or the rims)
  let src = recs.filter((r) => r.tyre);
  if (!src.length) src = recs.filter((r) => r.rimTyre);
  const grounded = src.length > 0; // we know where the tyres are → the body can be lowered around them
  if (!src.length) src = recs.filter((r) => r.rim);
  const Q = corners(src);
  const wheels = Q.filter((q) => q.n > 8).map((q, i) => ({ cy: (q.y0 + q.y1) / 2, cz: (q.z0 + q.z1) / 2, r: Math.max(q.y1 - q.y0, q.z1 - q.z0) / 2, xin: q.x0, xout: q.x1 }))
    .filter((w) => w.r > 0.12 && w.r < 0.7);
  const wheelAt = (x, y, z, k) => {
    for (const w of wheels) {
      const ax = Math.abs(x);
      if (ax < w.xin - 0.15 || ax > w.xout + 0.03) continue;
      const dy = y - w.cy, dz = z - w.cz;
      if (dy * dy + dz * dz <= w.r * w.r * k * k) return true;
    }
    return false;
  };
  const wr = wheels.length ? Math.max(...wheels.map((w) => w.r)) : 0;
  const rimR = (r) => Math.max(0, ...corners([r]).filter((c) => c.n > 8).map((c) => Math.max(c.y1 - c.y0, c.z1 - c.z0) / 2));
  const hubMode = wr > 0 && Math.max(0, ...recs.filter((r) => r.rim && !r.rimTyre).map((r) => rimR(r) / wr)) < 0.5;
  const hubAt = (x, y, z) => wheels.some((w) => {
    const ax = Math.abs(x);
    if (ax < (w.xin + w.xout) / 2 - 0.02 || ax > w.xout + 0.03) return false;
    const dy = y - w.cy, dz = z - w.cz;
    return dy * dy + dz * dz <= w.r * w.r * 0.36;
  });
  // unnamed models often keep the bright spoke faces in a trim mesh shared with door handles, grille bars …:
  // recolour that mesh's triangles that sit on the outer face of a wheel, inside the rim
  const faceMode = byShape && !hubMode && wheels.length > 0;
  const faceR = grounded ? 0.8 : 1.02; // wheel radius = tyre (grounded) or rim
  const faceAt = (x, y, z) => wheels.some((w) => {
    const ax = Math.abs(x);
    if (ax < (w.xin + w.xout) / 2 - 0.02 || ax > w.xout + 0.03) return false;
    const dy = y - w.cy, dz = z - w.cz;
    return dy * dy + dz * dz <= w.r * w.r * faceR * faceR;
  });
  const thr = v.h * 0.6; // windows sit above this, lamps below
  for (const r of recs) {
    const P = r.pos;
    // part of a wheel assembly (lug nuts, discs, callipers …) if it sits inside the wheel cylinders
    let inside = 0;
    if (!r.wheel && wheels.length) for (let i = 0; i < P.length; i += 3) if (wheelAt(P[i], P[i + 1], P[i + 2], 1.04)) inside++;
    r.part = r.wheel || (wheels.length && inside >= (P.length / 3) * 0.85) ? 'wheel' : 'body';
    // glass: whole mesh, or (a window + lamp glass mesh) only the triangles above the waistline
    r.glassM = r.names.map((n) => GLASS_RE.test(n) && !MIRROR_RE.test(n) && !LAMP_RE.test(n));
    r.glassSplit = null;
    if (!r.paint && r.names.length === 1 && GLASS_RE.test(r.names[0]) && !MIRROR_RE.test(r.names[0]) && LAMP_RE.test(r.names[0]) && r.maxY - r.minY > v.h * 0.35) {
      const g = splitGeo(r.o.geometry, (a, b, c) => (P[a * 3 + 1] + P[b * 3 + 1] + P[c * 3 + 1]) / 3 > thr);
      if (g === 'all') r.glassM = [true];
      else r.glassSplit = g;
    }
    // rims: when the model has no proper rim mesh (only a hub cap, or rim + tyre in one mesh), recolour
    // whatever sits on the outer face of the wheel inside 60 % of the tyre radius
    r.rimSplit = null;
    const hubby = hubMode && !r.paint && r.names.length === 1 && !r.glassM[0] && !r.glassSplit && !BRAKE_RE.test(r.names[0]) && !(r.rim && !r.rimTyre);
    if (hubby) {
      const g = splitGeo(r.o.geometry, (a, b, c) => hubAt((P[a * 3] + P[b * 3] + P[c * 3]) / 3, (P[a * 3 + 1] + P[b * 3 + 1] + P[c * 3 + 1]) / 3, (P[a * 3 + 2] + P[b * 3 + 2] + P[c * 3 + 2]) / 3));
      if (g === 'all') r.rim = !r.rimTyre;
      else r.rimSplit = g;
    } else if (faceMode && !r.paint && !r.wheel && r.names.length === 1 && !r.glassM[0] && !r.glassSplit && !BRAKE_RE.test(r.names[0])) {
      const onFace = (a, b, c) => faceAt((P[a * 3] + P[b * 3] + P[c * 3]) / 3, (P[a * 3 + 1] + P[b * 3 + 1] + P[c * 3 + 1]) / 3, (P[a * 3 + 2] + P[b * 3 + 2] + P[c * 3 + 2]) / 3);
      const idx = r.index, n = idx ? idx.length : P.length / 3;
      let k = 0;
      for (let t = 0; t + 2 < n; t += 3) if (onFace(idx ? idx[t] : t, idx ? idx[t + 1] : t + 1, idx ? idx[t + 2] : t + 2)) k++;
      // only meshes that are largely wheel face (a few stray triangles of a big black-plastics mesh are not)
      if (k >= 12 && k >= (n / 3) * 0.25) {
        const g = splitGeo(r.o.geometry, onFace);
        if (g === 'all') r.rim = true;
        else r.rimSplit = g;
      }
    }
    delete r.o;
  }
  info = { recs, wheels, thr, grounded };
  glbInfoCache.set(key, info);
  return info;
}
function glbHeightMap(v) {
  const key = 'glb:' + v.type;
  if (hmCache.has(key)) return hmCache.get(key);
  const { recs, thr } = glbInfo(v);
  const srcs = recs.map((r) => {
    let glass = null;
    if (r.glassSplit) glass = (t, ia) => r.pos[ia * 3 + 1] > thr;
    else if (r.glassM.length > 1 && r.groups.length) {
      if (r.glassM.some(Boolean)) glass = (t) => {
        const iv = t * 3;
        for (const gr of r.groups) if (iv >= gr.start && iv < gr.start + gr.count) return r.glassM[gr.materialIndex | 0];
        return false;
      };
    } else if (r.glassM[0]) glass = () => true;
    return { pos: r.pos, index: r.index, glass };
  });
  const hm = heightMap(srcs, v.l, v.w / 1.78);
  hmCache.set(key, hm);
  return hm;
}

// Where a spoiler goes: the trailing edge of the boot lid (sedans) or the rear edge of the roof (hatch/SUV).
function spoilerAnchor(hm) {
  const k = 2; // x = 0 column
  const H = hm.H[k], G = hm.G[k];
  let gi = -1, maxH = 0;
  for (let i = 0; i < hm.nz; i++) {
    if (G[i]) gi = i;
    maxH = Math.max(maxH, H[i]);
  }
  const z = (i) => hm.z0 + i * HM_DZ;
  if (gi >= 0) {
    let tMax = -1, n = 0;
    for (let i = gi + 1; i < hm.nz; i++) if (H[i] > 0.3) {
      tMax = Math.max(tMax, H[i]);
      n++;
    }
    // a real boot: a deck clearly below the roof (not an SUV's bumper step)
    if (n * HM_DZ > 0.28 && tMax > 0.45 && tMax > maxH * 0.55 && tMax < maxH * 0.86) {
      for (let i = hm.nz - 1; i > gi; i--) if (H[i] >= tMax - 0.06) return { z: z(i), y: H[i], kind: 'boot' };
    }
    let gs = gi;
    while (gs > 0 && G[gs - 1]) gs--;
    if (gs > 0 && H[gs - 1] > maxH * 0.85) return { z: z(gs - 1), y: H[gs - 1], kind: 'roof' };
  }
  // fall back to the rear edge of the roof
  for (let i = hm.nz - 1; i >= 0; i--) if (H[i] > maxH * 0.92) return { z: z(i), y: H[i], kind: 'roof' };
  return null;
}

function upTri(d, a, b, c, col) {
  const ny = (b[2] - a[2]) * (c[0] - a[0]) - (b[0] - a[0]) * (c[2] - a[2]);
  if (ny < 0) d.tri(a, c, b, col);
  else d.tri(a, b, c, col);
}
function addStripes(d, hm, style, drop) {
  const [col, rough, metal] = STRIPES[style];
  d.mat(rough, metal);
  const { xs, z0, nz, H, G } = hm;
  const lift = 0.008 - drop;
  const ok = (k, j) => H[k][j] > 0.35 && !G[k][j];
  for (const [a, b] of [[0, 1], [3, 4]]) {
    for (let i = 1; i < nz - 2; i++) {
      if (!ok(a, i) || !ok(b, i) || !ok(a, i + 1) || !ok(b, i + 1)) continue;
      // only on near-horizontal panels (bonnet, roof, boot) — not down the nose, grille or tail
      if (Math.abs(H[a][i + 1] - H[a][i]) > 0.03 || Math.abs(H[b][i + 1] - H[b][i]) > 0.03 || Math.abs(H[a][i] - H[b][i]) > 0.06) continue;
      const za = z0 + i * HM_DZ, zb = za + HM_DZ;
      const p00 = [xs[a], H[a][i] + lift, za], p10 = [xs[b], H[b][i] + lift, za];
      const p11 = [xs[b], H[b][i + 1] + lift, zb], p01 = [xs[a], H[a][i + 1] + lift, zb];
      upTri(d, p00, p11, p10, col);
      upTri(d, p00, p01, p11, col);
    }
  }
}

// flat quad in a wheel plane, facing outwards (+x for s > 0)
function sideQuad(d, s, a, b, c, e, col) {
  const nx = (b[1] - a[1]) * (c[2] - a[2]) - (b[2] - a[2]) * (c[1] - a[1]);
  if (nx * s < 0) {
    d.tri(a, c, b, col);
    d.tri(a, e, c, col);
  } else {
    d.tri(a, b, c, col);
    d.tri(a, c, e, col);
  }
}
function addRims(d, list, style, bike) {
  const S = RIMS[style];
  for (const c of list) {
    for (const s of bike ? [-1, 1] : [c.s]) {
      const xo = s > 0 ? c.x1 : c.x0;
      const rr = c.R * (bike ? 0.76 : 0.79);
      const X = xo + s * 0.02;
      const rot = [0, 0, Math.PI / 2];
      d.mat(S.lipR, S.lipM).add('cyl16', X - s * 0.002, c.cy, c.cz, rr * 2.04, 0.01, rr * 2.04, S.lip, ...rot);
      d.mat(S.rough, S.metal).add('cyl16', X, c.cy, c.cz, rr * 1.86, 0.01, rr * 1.86, S.col, ...rot);
      // tapered windows between the spokes (flat trapezoids just proud of the rim face)
      const n = S.n, r0 = rr * 0.3, r1 = rr * 0.84;
      const w0 = Math.max(rr * 0.01, (Math.PI * r0) / n - S.spoke * rr * 0.5), w1 = (Math.PI * r1) / n - S.spoke * rr * 0.5;
      const xw = X + s * 0.0055;
      d.mat(0.5, 0.7);
      for (let i = 0; i < n; i++) {
        const a = (i / n) * Math.PI * 2 + 0.25;
        const uy = Math.sin(a), uz = Math.cos(a), ty = uz, tz = -uy;
        const P = (r, w) => [xw, c.cy + uy * r + ty * w, c.cz + uz * r + tz * w];
        sideQuad(d, s, P(r0, -w0), P(r1, -w1), P(r1, w1), P(r0, w0), S.win);
      }
      d.mat(S.rough, S.metal).add('cyl16', X + s * 0.008, c.cy, c.cz, rr * 0.36, 0.01, rr * 0.36, S.cap, ...rot);
      d.mat(0.2, 1).add('cyl16', X + s * 0.011, c.cy, c.cz, rr * 0.12, 0.006, rr * 0.12, 0xd9dde2, ...rot);
    }
  }
}

function addWing(d, a, w, drop) {
  const roof = a.kind === 'roof';
  const lift = roof ? 0.07 : 0.22;
  const y = a.y - drop;
  const span = w * (roof ? 0.84 : 0.9);
  d.mat(0.35, 0.4);
  for (const s of [-1, 1]) d.add('box', s * w * 0.27, y + lift / 2, a.z - 0.07, 0.03, lift + 0.02, 0.08, CARBON);
  d.add('box', 0, y + lift + 0.012, a.z - 0.04, span, 0.026, 0.27, CARBON, 0, -0.06);
  d.add('box', 0, y + lift + 0.03, a.z + 0.075, span, 0.012, 0.05, CARBON, 0, 0.35); // gurney flap
  for (const s of [-1, 1]) d.add('box', s * span / 2, y + lift + 0.01, a.z - 0.03, 0.012, 0.13, 0.32, CARBON);
}

// highest non-glass surface across the car at one z (model space): the boot lid's camber for the lip
function crossSection(srcs, z, xs) {
  const H = new Float32Array(xs.length).fill(-9);
  for (const s of srcs) {
    const p = s.pos, idx = s.index, n = idx ? idx.length : p.length / 3;
    for (let t = 0; t + 2 < n; t += 3) {
      const ia = idx ? idx[t] : t, ib = idx ? idx[t + 1] : t + 1, ic = idx ? idx[t + 2] : t + 2;
      const az = p[ia * 3 + 2], bz = p[ib * 3 + 2], cz = p[ic * 3 + 2];
      if (z < Math.min(az, bz, cz) || z > Math.max(az, bz, cz)) continue;
      const ax = p[ia * 3], bx = p[ib * 3], cx = p[ic * 3];
      const e1x = bx - ax, e1z = bz - az, e2x = cx - ax, e2z = cz - az;
      const det = e1x * e2z - e2x * e1z;
      if (Math.abs(det) < 1e-7) continue;
      const minx = Math.min(ax, bx, cx), maxx = Math.max(ax, bx, cx);
      let glass = -1;
      for (let k = 0; k < xs.length; k++) {
        const x = xs[k];
        if (x < minx || x > maxx) continue;
        const px = x - ax, pz = z - az;
        const u = (px * e2z - e2x * pz) / det, v = (e1x * pz - px * e1z) / det;
        if (u < -1e-6 || v < -1e-6 || u + v > 1 + 1e-6) continue;
        const y = p[ia * 3 + 1] + u * (p[ib * 3 + 1] - p[ia * 3 + 1]) + v * (p[ic * 3 + 1] - p[ia * 3 + 1]);
        if (y <= H[k]) continue;
        if (glass < 0) glass = s.glass && s.glass(t / 3, ia) ? 1 : 0;
        if (!glass) H[k] = y;
      }
    }
  }
  return H;
}

function lipGeo(a, w, drop, hm) {
  const b = new GeoBuilder();
  const y = a.y - drop;
  if (a.kind === 'roof') {
    b.add('box', 0, y + 0.012, a.z + 0.06, w * 0.7, 0.03, 0.2, 0xffffff, 0, 0.12);
    for (const s of [-1, 1]) b.add('box', s * w * 0.34, y + 0.0, a.z + 0.07, 0.03, 0.05, 0.18, 0xffffff, 0, 0.12);
    return b.build();
  }
  // ducktail: a wedge that kicks up at the trailing edge of the boot lid, following the lid's camber and
  // ending before its rounded shoulders (a flat blade would float over the corners and stick out sideways)
  const N = 24, half = w * 0.42;
  const xs = Array.from({ length: N + 1 }, (_, i) => -half + (2 * half * i) / N);
  const ys = hm && hm.srcs ? crossSection(hm.srcs, a.z - 0.05, xs) : null;
  const yc = ys ? ys[N / 2] : -9;
  if (!ys || yc < a.y - 0.08) {
    b.add('box', 0, y + 0.028, a.z - 0.06, w * 0.62, 0.04, 0.16, 0xffffff, 0, -0.36);
    return b.build();
  }
  // the lid: from the centre outwards while the surface stays within 5 cm of the centre height
  let i0 = N / 2, i1 = N / 2;
  while (i0 > 0 && ys[i0 - 1] > yc - 0.05) i0--;
  while (i1 < N && ys[i1 + 1] > yc - 0.05) i1++;
  i0 = Math.min(N / 2 - 1, i0 + 1); // keep clear of the shoulder
  i1 = Math.max(N / 2 + 1, i1 - 1);
  for (let i = i0; i < i1; i++) {
    const xa = xs[i], xb = xs[i + 1], ya = ys[i] - drop, yb = ys[i + 1] - drop;
    const roll = Math.atan2(yb - ya, xb - xa);
    b.add('box', (xa + xb) / 2, (ya + yb) / 2 + 0.026, a.z - 0.06, (xb - xa) / Math.cos(roll) + 0.012, 0.04, 0.16, 0xffffff, 0, -0.36, roll);
  }
  return b.build();
}

// ---------------------------------------------------------------- visuals: per-vehicle geometry variants
const attrCache = new Map();
function cachedAttr(key, make) {
  let a = attrCache.get(key);
  if (!a) attrCache.set(key, (a = make()));
  return a;
}
function withAttrs(src, swap) {
  const g = new THREE.BufferGeometry();
  for (const [name, attr] of Object.entries(src.attributes)) g.setAttribute(name, swap[name] || attr);
  if (src.index) g.setIndex(src.index);
  g.computeBoundingSphere();
  return g;
}
function droppedAll(key, src, drop) {
  return cachedAttr(key, () => {
    const a = src.attributes.position.array.slice();
    for (let i = 1; i < a.length; i += 3) a[i] -= drop;
    return new THREE.BufferAttribute(a, 3);
  });
}
// detail: everything moves down except the wheels themselves (so tyres tuck into the arches)
function droppedDetail(type, src, drop, bike) {
  return cachedAttr(`${type}|dpos|${drop}`, () => {
    const a = src.attributes.position.array.slice();
    const col = src.attributes.color.array;
    const list = wheels(type, bike);
    for (let i = 0; i < a.length; i += 3) {
      let wheel = false;
      if (WHEEL_COLS.some((c) => sameCol(col, i, c))) {
        for (const c of list) {
          const dy = a[i + 1] - c.cy, dz = a[i + 2] - c.cz;
          if (dy * dy + dz * dz <= (c.R + 0.006) ** 2 && a[i] >= c.x0 - 0.02 && a[i] <= c.x1 + 0.02) {
            wheel = true;
            break;
          }
        }
      }
      if (!wheel) a[i + 1] -= drop;
    }
    return new THREE.BufferAttribute(a, 3);
  });
}
function tintedColor(type, src, tint) {
  return cachedAttr(`${type}|tint|${tint}`, () => {
    const a = src.attributes.color.array.slice();
    const t = lin(TINT[tint]);
    for (let i = 0; i < a.length; i += 3) if (sameCol(a, i, C_GLASS)) a.set(t, i);
    return new THREE.BufferAttribute(a, 3);
  });
}
// tinted film: darker, less mirror-like glass (dielectric reflections instead of metallic)
function tintedPbr(type, src) {
  return cachedAttr(`${type}|tpbr`, () => {
    const a = src.attributes.pbr.array.slice();
    const col = src.attributes.color.array;
    for (let i = 0, j = 0; i < col.length; i += 3, j += 2) if (sameCol(col, i, C_GLASS)) {
      a[j] = 0.06;
      a[j + 1] = 0.35;
    }
    return new THREE.BufferAttribute(a, 2);
  });
}

const geoCache = new Map();
function variantGeo(type, drop, tint, bike) {
  const key = `${type}|${drop}|${tint}`;
  let v = geoCache.get(key);
  if (v) return v;
  const g = getModel(type);
  v = { body: g.body, detail: g.detail, lights: g.lights };
  if (drop) {
    if (g.body) v.body = withAttrs(g.body, { position: droppedAll(`${type}|bpos|${drop}`, g.body, drop) });
    if (g.lights) v.lights = withAttrs(g.lights, { position: droppedAll(`${type}|lpos|${drop}`, g.lights, drop) });
  }
  if (g.detail && g.detail.attributes.color && (drop || tint)) {
    const swap = {};
    if (drop) swap.position = droppedDetail(type, g.detail, drop, bike);
    if (tint) {
      swap.color = tintedColor(type, g.detail, tint);
      if (g.detail.attributes.pbr) swap.pbr = tintedPbr(type, g.detail);
    }
    v.detail = withAttrs(g.detail, swap);
  }
  geoCache.set(key, v);
  return v;
}

// rims + stripes + GT wing, merged into one detail-material mesh per combination
const overlayCache = new Map();
function overlayGeo(type, t, drop, bike, hmFn, anchorFn, w) {
  const wing = !bike && t.spoiler === 2;
  const stripes = !bike && t.stripes ? t.stripes : 0;
  const rims = t.rims | 0;
  if (!wing && !stripes && !rims) return null;
  const key = `${type}|${rims}|${stripes}|${wing ? 1 : 0}|${drop}`;
  if (overlayCache.has(key)) return overlayCache.get(key);
  const d = new GeoBuilder(true);
  if (rims && RIMS[rims]) addRims(d, wheels(type, bike), rims, bike);
  if (stripes && STRIPES[stripes]) addStripes(d, hmFn(), stripes, drop);
  if (wing) {
    const a = anchorFn();
    if (a) addWing(d, a, w, drop);
  }
  const g = d.empty ? null : d.build();
  overlayCache.set(key, g);
  return g;
}

// ---------------------------------------------------------------- underglow
let _glowTex = null;
function glowTex() {
  if (_glowTex) return _glowTex;
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const g = c.getContext('2d');
  const grd = g.createRadialGradient(64, 64, 6, 64, 64, 64);
  grd.addColorStop(0, 'rgba(255,255,255,1)');
  grd.addColorStop(0.45, 'rgba(255,255,255,0.7)');
  grd.addColorStop(0.75, 'rgba(255,255,255,0.22)');
  grd.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = grd;
  g.fillRect(0, 0, 128, 128);
  _glowTex = new THREE.CanvasTexture(c);
  _glowTex.colorSpace = THREE.SRGBColorSpace;
  return _glowTex;
}
const GLOW_GEO = new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2);
const glowMats = new Map();
let glowNight = 0.55;
const glowOpacity = () => 0.42 + 0.58 * glowNight;
function glowMat(hex) {
  let m = glowMats.get(hex);
  if (!m) {
    m = bend(new THREE.MeshBasicMaterial({ map: glowTex(), color: hex, transparent: true, opacity: glowOpacity(), blending: THREE.AdditiveBlending, depthWrite: false, fog: false }), null, 'uglow');
    glowMats.set(hex, m);
  }
  return m;
}
// 0 = bright day … 1 = night (WEATHER[...].glow)
export function setNight(n) {
  glowNight = Math.max(0, Math.min(1, n || 0));
  for (const m of glowMats.values()) m.opacity = glowOpacity();
}
const tubeCache = new Map();
function neonTubes(prefix, type, hex, drop, bike, view) {
  const key = `${prefix}${type}|${hex}|${drop}`;
  if (tubeCache.has(key)) return tubeCache.get(key);
  const b = new GeoBuilder();
  if (bike) {
    for (const s of [-1, 1]) b.add('box', s * 0.11, 0.27, 0.02, 0.025, 0.025, 0.55, hex);
  } else {
    const g = getModel(type);
    let yb = 0.2;
    if (g.body) {
      if (!g.body.boundingBox) g.body.computeBoundingBox();
      yb = g.body.boundingBox.min.y;
    }
    const wl = wheels(type, false);
    const zs = wl.map((c) => c.cz);
    const R = wl.length ? Math.max(...wl.map((c) => c.R)) : 0.32;
    const zf = wl.length ? Math.min(...zs) + R * 1.2 : -view.l * 0.25;
    const zr = wl.length ? Math.max(...zs) - R * 1.2 : view.l * 0.25;
    for (const s of [-1, 1]) b.add('box', s * (view.w / 2 - 0.12), yb - 0.012 - drop, (zf + zr) / 2, 0.03, 0.022, Math.max(0.3, zr - zf), hex);
    b.add('box', 0, yb - 0.012 - drop, zf - 0.05, view.w * 0.6, 0.022, 0.03, hex);
    b.add('box', 0, yb - 0.012 - drop, zr + 0.05, view.w * 0.6, 0.022, 0.03, hex);
  }
  const geo = b.build();
  tubeCache.set(key, geo);
  return geo;
}

// ---------------------------------------------------------------- .glb models (best effort)
const glbMatCache = new Map();
function glbMat(base, kind, id) {
  const key = base.uuid + '|' + kind + id;
  let m = glbMatCache.get(key);
  if (!m) {
    m = base.clone();
    if (kind === 't') {
      m.color = new THREE.Color(TINT[id]);
      if (m.transparent) m.opacity = Math.min(1, Math.max(m.opacity, 0.55 + id * 0.13));
      if ('metalness' in m) m.metalness = Math.min(m.metalness ?? 0, 0.4);
      if ('roughness' in m) m.roughness = 0.06;
    } else {
      const S = RIMS[id];
      m.color = new THREE.Color(S.col);
      if (m.map) m.map = null;
      if ('metalness' in m) m.metalness = S.metal;
      if ('roughness' in m) m.roughness = S.rough;
    }
    bend(m, null, 'glb');
    glbMatCache.set(key, m);
  }
  return m;
}
// returns how far the body really dropped (overlays follow it)
function glbLooks(v, t, drop) {
  const tint = TINT[t.tint | 0] ? t.tint | 0 : 0, rims = RIMS[t.rims | 0] ? t.rims | 0 : 0;
  // nothing to change on the model itself (spoiler, stripes and neon are overlays): skip the one-off mesh analysis
  if (!tint && !rims && !drop) return 0;
  const obj = v.glb.obj;
  const info = glbInfo(v);
  const meshes = glbMeshes(obj);
  if (meshes.length !== info.recs.length) return 0; // not the model we measured — leave it stock
  meshes.forEach((o, i) => {
    const r = info.recs[i];
    if (r.paint) return;
    if (tint && r.glassSplit) {
      o.geometry = r.glassSplit;
      o.material = [o.material, glbMat(o.material, 't', tint)];
    } else if (tint && r.glassM.some(Boolean)) {
      o.material = Array.isArray(o.material) ? o.material.map((m, k) => (r.glassM[k] ? glbMat(m, 't', tint) : m)) : glbMat(o.material, 't', tint);
    } else if (rims && r.rimSplit) {
      o.geometry = r.rimSplit;
      o.material = [o.material, glbMat(o.material, 'r', rims)];
    } else if (rims && r.rim && !r.rimTyre) {
      o.material = Array.isArray(o.material) ? o.material.map((m) => glbMat(m, 'r', rims)) : glbMat(o.material, 'r', rims);
    }
  });
  if (!drop) return 0;
  const want = new Map(meshes.map((o, i) => [o, info.recs[i].part === 'body' ? -drop : 0]));
  if (info.grounded && info.wheels.length && info.recs.some((r) => r.part === 'wheel') && info.recs.some((r) => r.part === 'body')) {
    // lower the body, keep the wheels on the road (children inherit their parent's shift, so only correct the difference)
    v.root.updateMatrixWorld(true);
    const a = new THREE.Vector3(), b = new THREE.Vector3();
    const shift = (node, inherited) => {
      let cur = inherited;
      if (want.has(node)) {
        const need = want.get(node) - inherited;
        if (Math.abs(need) > 1e-6 && node.parent) {
          a.set(0, 0, 0);
          b.set(0, need, 0);
          v.model.localToWorld(a);
          v.model.localToWorld(b);
          node.parent.worldToLocal(a);
          node.parent.worldToLocal(b);
          node.position.add(b.sub(a));
        }
        cur = want.get(node);
      }
      for (const c of node.children) shift(c, cur);
    };
    shift(obj, 0);
    return drop;
  }
  // wheels and body are one mesh: lower it a little (tyres sink a few mm into the road)
  obj.position.y -= drop * 0.6;
  return drop * 0.6;
}

// ---------------------------------------------------------------- public: apply / show
// v: a view from makeVehicle(); vk: player vehicle key (cd70 … landcruiser); t: tune (tuneOf / fromNet)
export function applyLooks(v, vk, t, color) {
  if (!v || !t) return;
  if (v.isHorse) return applyHorseLooks(v, t, color); // [horse]
  try {
    _applyLooks(v, vk, t, color);
  } catch (e) {
    // a broken mod must never take the car (or the race) down with it
    v.tuneFx = v.tuneFx || { glow: null };
  }
}
function _applyLooks(v, vk, t, color) {
  const bike = isBike(vk);
  const fx = (v.tuneFx = { glow: null, drop: 0 });
  let drop = bike ? 0 : DROP[t.susp | 0] || 0;
  const tint = bike ? 0 : t.tint | 0;
  let hmFn;
  if (v.glb) {
    hmFn = () => glbHeightMap(v);
    if (!bike && (t.spoiler || t.stripes)) hmFn(); // measure before lowering moves the meshes
    drop = glbLooks(v, t, drop);
  } else {
    hmFn = () => procHeightMap(v.type);
    if (drop || tint) {
      const g = variantGeo(v.type, drop, tint, bike);
      if (v.body && g.body) v.body.geometry = g.body;
      if (v.detail && g.detail) v.detail.geometry = g.detail;
      if (v.lights && g.lights) v.lights.geometry = g.lights;
    }
  }
  fx.drop = drop;
  const anchorFn = () => spoilerAnchor(hmFn());
  const over = v.glb ? overlayGeo('glb:' + v.type, { ...t, rims: 0 }, drop, bike, hmFn, anchorFn, v.w) : overlayGeo(v.type, t, drop, bike, hmFn, anchorFn, v.w);
  if (over) v.model.add(new THREE.Mesh(over, detailMat));
  if (!bike && t.spoiler === 1) {
    const key = `${v.glb ? 'glb:' : ''}${v.type}|lip|${drop}`;
    let g = overlayCache.get(key);
    if (g === undefined) {
      const a = anchorFn();
      g = a ? lipGeo(a, v.w, drop, hmFn()) : null;
      overlayCache.set(key, g);
    }
    if (g) v.model.add(new THREE.Mesh(g, bodyMat(color)));
  }
  const hex = NEON[t.glow | 0];
  if (hex) {
    const plane = new THREE.Mesh(GLOW_GEO, glowMat(hex));
    plane.scale.set(v.w * (bike ? 2.6 : 1.75), 1, v.l * (bike ? 1.2 : 1.22));
    plane.position.y = 0.045;
    plane.renderOrder = 2;
    v.root.add(plane);
    const tubes = new THREE.Mesh(neonTubes(v.glb ? 'glb:' : '', v.type, hex, drop, bike, v), lightsMat);
    v.model.add(tubes);
    fx.glow = plane;
  }
}
// hide the ground glow while the car is tumbling through a crash
export function showLooks(v, on) {
  const g = v && v.tuneFx && v.tuneFx.glow;
  if (g && g.visible !== on) g.visible = on;
}

