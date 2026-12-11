// World layout & game data. The road runs along -Z (Lahore at z=0 → Islamabad at z=-36,700).
// The route is compressed 1:10, so 1 real km = 100 game metres. Speeds are real.
export const KM = 100;

// Pakistan drives on the LEFT. Our carriageway is x < 0; the median is at x = 0.
// Lane 0 = slow lane (left, trucks), lane 2 = fast/overtaking lane (right, next to median).
export const LANE_X = [-11.7, -8.1, -4.5];
export const ONC_X = [11.7, 8.1, 4.5]; // oncoming carriageway (moving +Z)
export const LANE_SPEED = [19.5, 25, 30.5]; // m/s  ≈ 70 / 90 / 110 km/h
export const LINE_X = [-13.5, -9.9, -6.3, -2.7];
export const MEDIAN_HALF = 2.0;
export const SHOULDER_X = -16.5;
export const RAIL_X = 17.3;
export const ROAD_HALF = 18.5;
export const PLAYER_MIN_X = -RAIL_X + 0.12;
export const PLAYER_MAX_X = -MEDIAN_HALF - 0.1;
export const PRE_TIME = 6; // seconds of traffic motion before GO

// [road] Real M-2 distances: km along the northbound carriageway from the Ravi Toll Plaza booths (0) to the
// Islamabad Toll Plaza (336.8), from OpenStreetMap (assets/road/m2_profile.json, ODbL). Game z = -km * KM.
// `no` = the real interchange number. Everything placed from these lists follows automatically.
export const ROUTE_KM = 336.8; // [road]
export const PLACES = [
  { km: 0, name: 'Lahore — Ravi Toll Plaza', ur: 'راوی ٹول پلازہ', type: 'toll' },
  { km: 4.71, name: 'Faizpur', ur: 'فیض پور', type: 'ic', no: 3 },
  { km: 9.75, name: 'Kot Abdul Malik', ur: 'کوٹ عبد الملک', type: 'ic', no: 4 },
  { km: 14.07, name: 'Kala Shah Kaku', ur: 'کالا شاہ کاکو', type: 'ic', no: 5 },
  { km: 34.35, name: 'Sheikhupura', ur: 'شیخوپورہ', type: 'ic', no: 6 },
  { km: 39.95, name: 'Hiran Minar', ur: 'ہرن مینار', type: 'ic', no: 7 },
  { km: 69.4, name: 'Khanqah Dogran', ur: 'خانقاہ ڈوگراں', type: 'ic', no: 8 },
  { km: 86.41, name: 'Kot Sarwar Sukheki', ur: 'کوٹ سرور سُکھیکی', type: 'ic', no: 9 },
  { km: 103.02, name: 'Faisalabad / Multan M-4', ur: 'فیصل آباد ملتان', type: 'ic', no: 10 },
  { km: 106.64, name: 'Pindi Bhattian', ur: 'پنڈی بھٹیاں', type: 'ic', no: 11 },
  { km: 119.64, name: 'Chenab River', ur: 'دریائے چناب', type: 'river' },
  { km: 125.27, name: 'Sial Mor', ur: 'سیال موڑ', type: 'ic', no: 12 },
  { km: 150.35, name: 'Kot Momin', ur: 'کوٹ مومن', type: 'ic', no: 13 },
  { km: 164.59, name: 'Salam', ur: 'سالم', type: 'ic', no: 14 },
  { km: 186.26, name: 'Bhera', ur: 'بھیرہ', type: 'ic', no: 15 },
  { km: 188.46, name: 'Jhelum River', ur: 'دریائے جہلم', type: 'river' },
  { km: 201.25, name: 'Lilla', ur: 'للّہ', type: 'ic', no: 16 },
  { km: 210.1, name: 'Salt Range', ur: 'کوہستانِ نمک', type: 'region' },
  { km: 228.8, name: 'Kallar Kahar', ur: 'کلر کہار', type: 'ic', no: 17 },
  { km: 252.52, name: 'Balkasar', ur: 'بلکسر', type: 'ic', no: 18 },
  { km: 280.79, name: 'Neela Dullah', ur: 'نیلہ دُلہہ', type: 'ic', no: 19 },
  { km: 283.26, name: 'Soan River', ur: 'دریائے سواں', type: 'river' },
  { km: 300.61, name: 'Soan River', ur: 'دریائے سواں', type: 'river' },
  { km: 301.64, name: 'Chakri', ur: 'چکری', type: 'ic', no: 20 },
  { km: 330.62, name: 'Thalian', ur: 'ٹھلیاں', type: 'ic', no: 21 },
  { km: 336.8, name: 'Islamabad Toll Plaza', ur: 'اسلام آباد ٹول پلازہ', type: 'toll' },
];
// [road] real river bridge spans (from/to km); every other bridge (canals, nullahs, roads, rail) comes from the profile
export const RIVERS = [
  { name: 'Chenab', ur: 'دریائے چناب', from: 119.159, to: 120.125 },
  { name: 'Jhelum', ur: 'دریائے جہلم', from: 188.056, to: 188.872 },
  { name: 'Soan', ur: 'دریائے سواں', from: 283.033, to: 283.494 },
  { name: 'Soan', ur: 'دریائے سواں', from: 300.381, to: 300.835 },
];
// [road] Real service areas (both sides). realKm = OpenStreetMap position; km differs only where the real one sits
// inside an interchange's ramps (the game's 1:10 ramps are 4 km long), so it is moved just clear of them.
export const SERVICE = [
  { km: 79.6, realKm: 79.86, name: 'Sukheki Service Area', ur: 'سُکھیکی سروس ایریا' },
  { km: 122.3, realKm: 124.35, name: 'Sial Mor Service Area', ur: 'سیال موڑ سروس ایریا' },
  { km: 183.0, realKm: 184.86, name: 'Bhera Service Area', ur: 'بھیرہ سروس ایریا' },
  { km: 232.1, realKm: 229.08, name: 'Kallar Kahar Service Area', ur: 'کلر کہار سروس ایریا' },
  { km: 304.5, realKm: 303.04, name: 'Chakri Service Area', ur: 'چکری سروس ایریا' },
];
// The 5 real M-2 service areas (each has a northbound and a southbound side). Hiran Minar, Pindi Bhattian and
// Balkasar are interchanges, not service areas (Wikipedia M-2 article / FWO), so they were removed 2026-12.
// [shops] Food-court tenants per service area, from news / listings found 2026-12 (PFA raids 2025-26, foodies.pk,
// Tripadvisor; Wikipedia: rest areas run by FWO's "Bake & Bite"). Brand names are shown as plain text signs (no logos);
// swap them here for generic names before any commercial release. bg/fg = fascia colours.
export const SHOP_STYLES = {
  kfc: { name: 'KFC', ur: 'کے ایف سی', bg: '#c8102e', fg: '#ffffff' },
  hardees: { name: "Hardee's", ur: 'ہارڈیز', bg: '#ffffff', fg: '#d4202c' },
  mcd: { name: "McDonald's", ur: 'میکڈونلڈز', bg: '#da291c', fg: '#ffc72c' },
  bakebite: { name: 'Bake & Bite', ur: 'بیک اینڈ بائٹ', bg: '#2e5d34', fg: '#ffffff' },
  tuck: { name: 'Tuck Shop', ur: 'جنرل سٹور', bg: '#1d3f7a', fg: '#ffffff' },
  chai: { name: 'Chai Dhaba', ur: 'چائے ڈھابہ', bg: '#7a3b12', fg: '#ffd9a0' },
  sweets: { name: 'Sweets & Spice', ur: 'سویٹس اینڈ سپائس', bg: '#f2e6c8', fg: '#8a1c1c' },
  bheera: { name: 'Bheera di Than', ur: 'بھیرہ دی تھاں', bg: '#5a1a10', fg: '#ffd36a' },
};
export const SHOPS = {
  'Sukheki Service Area': ['kfc', 'hardees', 'bakebite', 'tuck', 'chai'],
  'Sial Mor Service Area': ['kfc', 'sweets', 'bakebite', 'tuck', 'chai'],
  'Bhera Service Area': ['mcd', 'kfc', 'hardees', 'bheera', 'bakebite', 'tuck'],
  'Kallar Kahar Service Area': ['kfc', 'bakebite', 'tuck', 'chai'],
  'Chakri Service Area': ['bakebite', 'tuck', 'chai'],
};
// [road] Salt Range descent zone: OpenStreetMap tags 40 km/h over km 209.02-218.76; on the road it is posted 80 for
// cars and 40 for heavy vehicles (trucks, tankers, buses, tractors).
export const SALT_LIMIT = { fromKm: 209.02, toKm: 218.76, light: 80, heavy: 40 };
/** posted limit (km/h) at real km for a light or heavy vehicle; base = the profile's limit (120 default) */
export function limitFor(km, heavy, base = 120) {
  if (km >= SALT_LIMIT.fromKm && km < SALT_LIMIT.toKm) return heavy ? SALT_LIMIT.heavy : SALT_LIMIT.light;
  return base;
}
// [road] Motorway Police posts on the northbound verge (208.9 = the real Salt Range check point); clear of ramps & bridges
export const POLICE_POSTS = [45, 112, 175, 208.9, 268, 320];

// [road] route ends come from the places above (real km)
const placeKm = (name) => PLACES.find((p) => p.name === name).km;
export const ROUTES = {
  sprint: { name: 'Sprint: Lahore → Sheikhupura', from: 0.4, to: placeKm('Sheikhupura'), mins: '~1.5 min' },
  half: { name: 'Lahore → Bhera', from: 0.4, to: placeKm('Bhera'), mins: '~6 min' },
  salt: { name: 'Salt Range: Lilla → Balkasar', from: placeKm('Lilla') + 1, to: placeKm('Balkasar'), mins: '~2 min' },
  rest: { name: 'Service Area: Sukheki park & food court', from: 78.4, to: placeKm('Bhera'), mins: '~4 min' },
  full: { name: 'Full M-2: Lahore → Islamabad', from: 0.4, to: ROUTE_KM - 0.4, mins: '~11 min' },
};

export const WEATHER = {
  day: {
    name: 'Clear Day', top: 0x3b78c9, hor: 0xc9dae6, bot: 0xa9b8c2, sunCol: 0xfff1d0, sunDir: [-0.45, 0.75, 0.48],
    sunSize: 1, fog: 0xc4d3de, near: 160, far: 1000, hemiSky: 0xdde9ff, hemiGround: 0x7a6a48, hemi: 1.5, sun: 2.4,
    sunLight: 0xfff0d8, glow: 0, stars: 0, headlights: false, mount: 0x8fa3b5, exposure: 1.0,
  },
  sunset: {
    name: 'Sunset', top: 0x2a3d6e, hor: 0xf29a5c, bot: 0x9a7a6a, sunCol: 0xffa050, sunDir: [-0.4, 0.07, -0.9],
    sunSize: 2.2, fog: 0xd89a76, near: 120, far: 850, hemiSky: 0xffc8a0, hemiGround: 0x5a4a3a, hemi: 1.15, sun: 2.0,
    sunLight: 0xffb070, glow: 0.55, stars: 0, headlights: true, mount: 0x7a5a6a, exposure: 1.0,
  },
  night: {
    name: 'Night', top: 0x03060f, hor: 0x141c30, bot: 0x0a0d16, sunCol: 0xc8d4ff, sunDir: [0.3, 0.45, -0.85],
    sunSize: 0.6, fog: 0x0c1220, near: 60, far: 600, hemiSky: 0x6a7aaa, hemiGround: 0x101018, hemi: 0.6, sun: 0.35,
    sunLight: 0xaabbee, glow: 1, stars: 1, headlights: true, mount: 0x1a2032, exposure: 1.2,
  },
  fog: {
    name: 'Winter Fog (Dhund)', top: 0xb9bdbf, hor: 0xc4c7c7, bot: 0xc4c7c7, sunCol: 0x000000, sunDir: [0, 0.5, -0.8],
    sunSize: 1, fog: 0xbfc2c2, near: 6, far: 165, hemiSky: 0xe6e8ea, hemiGround: 0x8a8a80, hemi: 1.55, sun: 0.4,
    sunLight: 0xffffff, glow: 0.85, stars: 0, headlights: true, mount: 0xc4c7c7, exposure: 1.0, noBackdrop: true,
  },
};

// top/accel/brake in m/s and m/s²; bump = impact speed (m/s) above which a hit becomes a crash.
export const PLAYER_VEHICLES = {
  cd70: { name: 'CD-70', model: 'bike70', kind: 'bike', top: 36, accel: 6, brake: 13, handling: 1.2, bump: 4.5, tough: 1,
    blurb: '70cc legend. Slow, nimble, fits through any gap.' },
  superbike: { name: 'Heavy Bike 1000', model: 'bike1000', kind: 'bike', top: 79, accel: 13, brake: 18, handling: 1.08, bump: 5, tough: 1,
    blurb: 'Stupidly fast. One mistake and you fly.' },
  mehran: { name: 'Mehran', model: 'mehran', kind: 'car', top: 43, accel: 5.2, brake: 11, handling: 0.95, bump: 6.5, tough: 2,
    blurb: "The people's car. All heart, zero airbags." },
  corolla: { name: 'Corolla', model: 'corolla', kind: 'car', top: 58, accel: 7.8, brake: 15, handling: 0.95, bump: 7.5, tough: 3,
    blurb: 'Reliable all-rounder. Uncle approved.' },
  civic: { name: 'Civic', model: 'civic', kind: 'car', top: 67, accel: 9.2, brake: 16, handling: 1.0, bump: 7.5, tough: 3,
    blurb: 'Quick and sharp. The motorway favourite.' },
  landcruiser: { name: 'Land Cruiser', model: 'landcruiser', kind: 'car', top: 61, accel: 8.2, brake: 14, handling: 0.85, bump: 10.5, tough: 5,
    blurb: 'Heavy V8. Shrugs off small bumps.' },
};
// [horse] rideable horse: kind 'horse' (top 65 km/h, quick pick-up, nimble, fragile; 'nitro' = whip stamina)
PLAYER_VEHICLES.horse = { name: 'Horse', model: 'horse', kind: 'horse', top: 18, accel: 7.5, brake: 11, handling: 1.5, bump: 3.0, tough: 1,
  blurb: 'Yes, a real horse on the motorway. Fast off the mark, nimble, but fragile. Whip for a burst.' };
export const PLAYER_COLORS = ['#d62828', '#1d4ed8', '#0f9d58', '#f59e0b', '#7c3aed', '#f5f5f5', '#1f2937', '#ec4899'];

export const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
export const lerp = (a, b, t) => a + (b - a) * t;
export const smooth = (a, b, x) => {
  const t = clamp((x - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};
export const kmToZ = (km) => -km * KM;
export const zToKm = (z) => -z / KM;

export function regionAt(km) { // [road] real km: Salt Range from the Lilla foothills, Potohar plateau, Islamabad from Thalian
  if (km < 22) return 'suburb';
  if (km < 203) return 'plains';
  if (km < 250) return 'salt';
  if (km < 326) return 'potohar';
  return 'isb';
}
const band = (km, a, b, e) => smooth(a - e, a + e, km) * (1 - smooth(b - e, b + e, km));

// Road curvature (fake "curved world"): x/y offset grows with distance², giving bends and hills.
export const roadBend = { fn: null }; // [road] set by main.js once the real M-2 profile is loaded (km -> [cx, cy])
export function curveAt(km) {
  if (roadBend.fn) return roadBend.fn(km); // [road] real horizontal curves + climbs
  const salt = band(km, 200, 262, 6);
  const pot = band(km, 262, 345, 8);
  const ampX = 0.00006 + salt * 0.00016 + pot * 0.00008;
  const ampY = 0.000012 + salt * 0.00006 + pot * 0.00003;
  const calm = smooth(0, 3, km) * (1 - smooth(ROUTE_KM - 3, ROUTE_KM, km)); // straight at the toll plazas
  return [
    calm * ampX * (Math.sin(km * 0.31 + 0.7) * 0.65 + Math.sin(km * 0.83 + 2.1) * 0.35),
    calm * ampY * (Math.sin(km * 0.47 + 1.9) * 0.6 + Math.sin(km * 1.13) * 0.4),
  ];
}

// How "mountainous" the horizon is at this km (0..1)
export function backdropAt(km) {
  return Math.max(band(km, 196, 262, 8), band(km, 262, 345, 8) * 0.55, smooth(ROUTE_KM - 29, ROUTE_KM - 15, km) * 0.95);
}

export function placeNear(km, range = 0.6) {
  return PLACES.find((p) => Math.abs(p.km - km) < range) || null;
}
