// Vehicles. Forward is -Z, origin at ground centre.
// Each model = body (paint, tinted per car colour) + detail (vertex colours + per-vertex PBR) + lights (unlit).
// Cars, SUVs, pickups and vans are shaped bodies from cars.js; trucks, buses, tractors and bikes are built here.
import { attachPlates } from './plates.js'; // [plates]
import * as THREE from 'three';
import { GeoBuilder } from './geo.js';
import { bend } from './bend.js';
import { glbInstance, paintGlb, charGlb, glbAsset, animator, tintGlb, hdKey } from './models.js';
import { buildCar, CAR_DEFS, AUTO_PBR, GLASS, BLACK, CHROME, PLATE, HEAD, TAIL, AMBER, TYRE, STEEL, RIM } from './cars.js';
import { makeHorseView } from './horse.js'; // [horse]

const DARK = 0x2b2b2e, HUB = RIM;
const W = 0xffffff; // body parts (tinted by material colour)

function wheel(d, x, z, r, w) {
  const s = Math.sign(x) || 1;
  d.add('cyl16', x, r, z, r * 2, w, r * 2, TYRE, 0, 0, Math.PI / 2);
  d.add('cyl16', x + s * (w / 2 + 0.004), r, z, r * 1.25, 0.014, r * 1.25, STEEL, 0, 0, Math.PI / 2);
  d.add('cyl16', x + s * (w / 2 + 0.012), r, z, r * 0.5, 0.014, r * 0.5, CHROME, 0, 0, Math.PI / 2);
}
function bumpers(d, l, w, y) {
  d.add('box', 0, y, -l / 2 - 0.03, w * 0.98, 0.22, 0.1, DARK);
  d.add('box', 0, y, l / 2 + 0.03, w * 0.98, 0.22, 0.1, DARK);
  d.add('box', 0, y + 0.02, -l / 2 - 0.09, 0.46, 0.12, 0.02, PLATE);
  d.add('box', 0, y + 0.2, l / 2 + 0.01, 0.46, 0.12, 0.02, PLATE);
}

function coach(b, d, L) {
  const l = 12, w = 2.5, h = 3.55, y0 = 0.45, r = 0.52;
  d.taper(0, (y0 + h) / 2, 0, w, h - y0, l, w * 0.97, 0.3, 0.05, 0xf3f3f3);
  for (const s of [-1, 1]) {
    b.add('box', s * (w / 2 + 0.008), 1.05, 0, 0.02, 0.4, l * 0.97, W);
    b.add('box', s * (w / 2 + 0.006), 1.42, 0, 0.02, 0.1, l * 0.97, W);
    d.add('box', s * (w / 2 + 0.004), 2.3, 0.3, 0.02, 1.05, l * 0.86, GLASS);
    d.add('box', s * 1.38, 2.75, -l / 2 - 0.35, 0.08, 0.55, 0.08, BLACK);
    L.add('box', s * 0.85, 0.85, -l / 2 - 0.005, 0.4, 0.16, 0.03, HEAD);
    L.add('box', s * 1.05, 1.0, l / 2 + 0.005, 0.18, 0.5, 0.03, TAIL);
    for (const z of [-l / 2 + 2.4, l / 2 - 3.3, l / 2 - 2.1]) wheel(d, s * (w / 2 - 0.25), z, r, 0.32);
  }
  d.add('box', 0, 2.3, -l / 2 + 0.15, w * 0.9, 1.5, 0.04, GLASS, 0, 0.06);
  d.add('box', 0, 2.75, l / 2 + 0.01, w * 0.85, 0.7, 0.02, GLASS);
  b.add('box', 0, 1.0, -l / 2 - 0.01, w * 0.95, 0.4, 0.02, W);
  d.add('box', 0, h + 0.06, 1, w * 0.6, 0.12, 3, 0xdadada);
  bumpers(d, l, w, 0.5);
  return { w, l, h };
}

// Pakistani "phool patti" decorated truck
const ART = [0xd7263d, 0x1b998b, 0xf6ae2d, 0x2e86ab, 0xf46036, 0x7b2cbf];
// [people] A lorry cab with window openings (instead of a solid box): lower body, roof, back wall, pillars, side glass,
// a steering wheel on the right (Pakistan drives on the left, lorries are right-hand drive).
function hollowCab(d, zc, depth, w, col, wheelX, wheelZ) {
  const wc = w * 0.96, f = zc - depth / 2, r = zc + depth / 2;
  d.add('box', 0, 1.3, zc, wc, 0.8, depth, col); // lower body
  d.add('box', 0, 2.52, zc, wc, 0.16, depth, col); // roof
  d.add('box', 0, 2.0, r - 0.05, wc, 1.0, 0.1, col); // back wall
  for (const s of [-1, 1]) {
    d.add('box', s * (wc / 2 - 0.06), 2.1, f + 0.08, 0.12, 0.8, 0.14, col); // A pillars
    d.add('box', s * (wc / 2 - 0.05), 2.1, r - 0.1, 0.1, 0.8, 0.14, col); // rear pillars
    d.add('box', s * (wc / 2 - 0.01), 2.1, zc, 0.02, 0.7, depth - 0.4, GLASS);
  }
  d.add('box', 0, 1.78, f + 0.05, wc, 0.2, 0.1, col); // dash
  d.add('cyl', wheelX, 1.72, wheelZ - 0.3, 0.42, 0.04, 0.42, BLACK, 0, 0.9);
}
function truck(b, d, L) {
  const l = 9.2, w = 2.5, h = 3.95;
  d.add('box', 0, 0.8, 0.3, w * 0.7, 0.3, l - 0.4, 0x1b1b1b);
  hollowCab(d, -3.6, 2.0, w, 0xe8c547, 0.55, -3.9); // [people] window openings: the driver and helper show
  d.add('box', 0, 1.15, -4.62, w * 0.97, 0.42, 0.06, 0xd7263d);
  d.add('box', 0, 1.48, -4.62, w * 0.97, 0.16, 0.06, 0x1b998b);
  d.add('box', 0, 2.15, -4.61, w * 0.86, 0.75, 0.04, GLASS);
  // the crown ("taj") above the windscreen
  d.add('box', 0, 3.1, -4.35, w * 0.98, 1.0, 0.5, 0xd7263d);
  d.add('box', 0, 3.1, -4.61, w * 0.9, 0.78, 0.04, 0x2e86ab);
  d.add('box', 0, 3.1, -4.635, w * 0.55, 0.45, 0.04, 0xf6ae2d);
  d.add('box', 0, 3.1, -4.65, w * 0.25, 0.22, 0.03, 0x1b998b);
  for (let i = -2; i <= 2; i++) d.add('cone4', i * 0.48, 3.78, -4.35, 0.32, 0.38, 0.32, ART[(i + 5) % ART.length], Math.PI / 4);
  d.add('box', 0, 0.75, -4.7, w, 0.25, 0.15, CHROME);
  d.add('cyl', 1.05, 2.9, -2.5, 0.14, 1.9, 0.14, DARK);
  for (let i = 0; i < 11; i++) d.add('box', -w / 2 + 0.12 + i * 0.226, 0.48, -4.76, 0.035, 0.32, 0.035, 0xd4d4d4);
  // cargo body with painted panels
  b.add('box', 0, 2.05, 1.05, w, 1.9, 7.1, W);
  for (const s of [-1, 1]) {
    for (let k = 0; k < 5; k++) d.add('box', s * (w / 2 + 0.01), 2.05, -1.9 + k * 1.42 + 0.55, 0.02, 1.15, 1.05, ART[(k + (s > 0 ? 2 : 0)) % ART.length]);
    d.add('box', s * (w / 2 + 0.015), 1.2, 1.05, 0.02, 0.12, 7.1, 0x7a4a1e);
    d.add('box', s * (w / 2 + 0.015), 2.92, 1.05, 0.02, 0.12, 7.1, 0x7a4a1e);
    d.add('box', s * 1.0, 0.55, 4.55, 0.45, 0.6, 0.04, BLACK); // mud flaps
    L.add('box', s * 0.85, 1.2, -4.66, 0.3, 0.18, 0.03, HEAD);
    L.add('box', s * 1.0, 1.05, 4.66, 0.25, 0.18, 0.03, TAIL);
    for (const z of [-3.5, 2.3, 3.45]) wheel(d, s * (w / 2 - 0.3), z, 0.55, 0.34);
  }
  d.add('box', 0, 3.35, 1.1, w * 0.92, 0.7, 6.8, 0x3a5a40); // overloaded tarp
  d.add('box', 0, 3.78, 1.1, w * 0.74, 0.3, 6.2, 0x3a5a40);
  d.add('box', 0, 2.05, 4.61, w * 0.95, 1.7, 0.03, 0xf6ae2d);
  d.add('box', 0, 2.05, 4.63, w * 0.6, 0.9, 0.02, 0xd7263d);
  d.add('box', 0, 2.05, 4.645, w * 0.3, 0.45, 0.02, 0x2e86ab);
  for (let i = 0; i < 9; i++) L.add('box', -1.0 + i * 0.25, 3.62, -4.64, 0.09, 0.09, 0.03, [0xff3040, 0x30ff70, 0x40a0ff, 0xffb020][i % 4]);
  return { w, l, h };
}

function tanker(b, d, L) {
  const l = 10, w = 2.5, h = 3.5;
  d.add('box', 0, 0.8, 0.3, w * 0.7, 0.3, l - 0.4, 0x1b1b1b);
  hollowCab(d, -4.0, 1.9, w, 0xe9e9e9, 0.55, -4.3); // [people]
  d.add('box', 0, 1.2, -4.97, w * 0.97, 0.35, 0.06, 0xe06a1b);
  d.add('box', 0, 2.15, -4.96, w * 0.86, 0.75, 0.04, GLASS);
  d.add('box', 0, 0.75, -5.05, w, 0.25, 0.15, CHROME);
  d.add('cyl', 1.05, 2.9, -2.95, 0.14, 1.9, 0.14, DARK);
  b.add('cyl', 0, 2.2, 1.0, 2.4, 7.4, 2.4, W, 0, Math.PI / 2, 0);
  for (const z of [-1.6, 1.0, 3.6]) d.add('cyl', 0, 2.2, z, 2.44, 0.25, 2.44, 0xd7263d, 0, Math.PI / 2, 0);
  d.add('box', 0, 3.45, 1.0, 0.6, 0.08, 7, 0x777777);
  d.add('box', 0, 1.6, 4.72, 0.7, 0.45, 0.03, 0xff8a00);
  for (const s of [-1, 1]) {
    L.add('box', s * 0.85, 1.2, -5.01, 0.3, 0.18, 0.03, HEAD);
    L.add('box', s * 1.0, 1.0, 4.76, 0.25, 0.18, 0.03, TAIL);
    for (const z of [-3.9, 2.4, 3.6]) wheel(d, s * (w / 2 - 0.3), z, 0.55, 0.34);
  }
  return { w, l, h };
}


// Tractor + trolley loaded with sugarcane
function tractor(b, d, L) {
  const SKIN = 0xa8724c;
  b.add('box', 0, 1.2, -3.95, 0.86, 0.75, 1.5, W);
  b.add('box', 0, 0.85, -3.2, 0.7, 0.4, 2.6, W);
  d.add('box', 0, 1.2, -4.72, 0.8, 0.6, 0.06, 0x222222);
  d.add('cyl', 0.25, 2.0, -4.2, 0.1, 1.3, 0.1, DARK);
  for (const s of [-1, 1]) {
    b.add('box', s * 0.95, 1.55, -2.2, 0.55, 0.08, 1.45, W);
    d.add('cyl', s * 0.95, 0.75, -2.2, 1.5, 0.42, 1.5, TYRE, 0, 0, Math.PI / 2);
    d.add('cyl6', s * 0.97, 0.75, -2.2, 0.8, 0.44, 0.8, 0xd4a017, 0, 0, Math.PI / 2);
    d.add('cyl', s * 0.62, 0.38, -4.2, 0.76, 0.2, 0.76, TYRE, 0, 0, Math.PI / 2);
    d.add('cyl6', s * 1.07, 0.5, 1.2, 1.0, 0.25, 1.0, TYRE, 0, 0, Math.PI / 2);
    d.add('cyl6', s * 1.07, 0.5, 2.4, 1.0, 0.25, 1.0, TYRE, 0, 0, Math.PI / 2);
    d.add('box', s * 1.08, 1.4, 1.75, 0.06, 0.6, 6, 0x2e6fb0);
    L.add('box', s * 0.9, 1.0, 4.78, 0.15, 0.1, 0.03, TAIL);
    L.add('box', s * 0.32, 1.25, -4.74, 0.14, 0.12, 0.03, HEAD);
  }
  d.add('box', 0, 1.45, -2.0, 0.5, 0.12, 0.5, BLACK);
  d.add('cyl', 0, 1.95, -2.55, 0.4, 0.04, 0.4, BLACK, 0, 0.9);
  d.add('box', 0, 0.8, -1.3, 0.1, 0.1, 0.6, DARK);
  d.add('box', 0, 1.05, 1.75, 2.2, 0.15, 6, 0x6b4a2b);
  d.add('box', 0, 1.4, 4.73, 2.2, 0.6, 0.06, 0x2e6fb0);
  d.add('box', 0, 2.3, 1.75, 2.3, 1.9, 6.4, 0x7a8a3a);
  d.add('box', 0, 3.3, 1.75, 2.0, 0.3, 6.2, 0x5f7f2e);
  for (let k = 0; k < 7; k++) d.add('box', -0.9 + k * 0.3, 1.7 + (k % 3) * 0.45, 5.1, 0.07, 0.07, 0.9, 0x9a8a4a);
  return { w: 2.3, l: 9.6, h: 3.45 };
}

function bike(sport) {
  return (b, d, L) => {
    const r = 0.31, tw = sport ? 0.19 : 0.1;
    for (const z of [-0.68, 0.68]) {
      d.add('cyl', 0, r, z, r * 2, tw, r * 2, TYRE, 0, 0, Math.PI / 2);
      d.add('cyl6', 0, r, z, r * 0.9, tw + 0.02, r * 0.9, sport ? 0x333333 : HUB, 0, 0, Math.PI / 2);
    }
    d.add('box', 0, 0.45, 0.02, 0.26, 0.3, 0.5, 0x4a4a4a); // engine
    d.add('box', 0, 0.62, -0.05, 0.08, 0.08, 1.1, DARK); // frame
    for (const s of [-1, 1]) d.add('box', s * 0.07, 0.66, -0.58, 0.04, 0.7, 0.04, CHROME, 0, 0.35);
    d.add('box', 0, 0.86, 0.24, 0.26, 0.1, 0.55, BLACK); // seat
    d.add('cyl', 0.17, 0.4, 0.38, 0.08, 0.7, 0.08, CHROME, 0, Math.PI / 2 - 0.12, 0); // exhaust
    b.add('box', 0, r * 2 + 0.04, -0.68, 0.14, 0.04, 0.45, W);
    b.add('box', 0, r * 2 + 0.06, 0.7, 0.14, 0.04, 0.4, W);
    L.add('box', 0, 0.84, 0.66, 0.12, 0.06, 0.04, TAIL);
    if (sport) {
      b.taper(0, 0.86, -0.42, 0.42, 0.42, 0.7, 0.28, 0.32, 0.05, W); // fairing + tank
      b.taper(0, 0.95, 0.62, 0.26, 0.2, 0.42, 0.12, 0.05, 0.25, W); // tail
      d.add('box', 0, 1.1, -0.66, 0.3, 0.22, 0.04, GLASS, 0, 0.6);
      d.add('box', 0, 0.98, -0.42, 0.5, 0.035, 0.035, BLACK);
      L.add('box', 0, 0.86, -0.78, 0.22, 0.1, 0.04, HEAD);
      return { w: 0.7, l: 2.05, h: 1.15 };
    }
    b.add('box', 0, 0.86, -0.22, 0.28, 0.2, 0.45, W); // tank
    for (const s of [-1, 1]) b.add('box', s * 0.14, 0.66, 0.15, 0.04, 0.16, 0.3, W);
    d.add('box', 0, 1.06, -0.5, 0.74, 0.035, 0.035, BLACK); // handlebar
    for (const s of [-1, 1]) d.add('box', s * 0.28, 1.25, -0.5, 0.02, 0.35, 0.02, CHROME);
    L.add('cyl', 0, 0.98, -0.7, 0.18, 0.06, 0.18, HEAD, 0, Math.PI / 2, 0);
    return { w: 0.78, l: 2.0, h: 1.2 };
  };
}

// Rider (separate so it can fly off in a crash). Body colour = player colour (kameez/jacket).
function rider(sport) {
  return (b, d) => {
    const PANTS = 0x2b2b38, SKIN = 0xb07a55;
    const lean = sport ? -0.75 : -0.25;
    const tz = sport ? -0.05 : 0.12, ty = sport ? 1.2 : 1.33;
    d.add('box', 0, 0.98, 0.24, 0.34, 0.18, 0.3, PANTS);
    b.add('box', 0, ty, tz, 0.38, 0.52, 0.24, W, 0, lean);
    const hy = sport ? 1.45 : 1.72, hz = sport ? -0.3 : 0.0;
    d.add('sph', 0, hy, hz, 0.29, 0.3, 0.31, 0x111111);
    d.add('box', 0, hy - 0.02, hz - 0.14, 0.2, 0.1, 0.04, GLASS);
    for (const s of [-1, 1]) {
      if (sport) b.add('box', s * 0.22, 1.18, -0.32, 0.1, 0.1, 0.48, W, 0, -1.0);
      else b.add('box', s * 0.26, 1.29, -0.2, 0.1, 0.1, 0.7, W, 0, -0.68);
      d.add('box', s * (sport ? 0.24 : 0.33), sport ? 0.99 : 1.07, sport ? -0.44 : -0.48, 0.08, 0.08, 0.1, SKIN);
      d.add('box', s * 0.16, 0.96, 0.02, 0.13, 0.13, 0.45, PANTS, 0, 0.25);
      d.add('box', s * 0.18, 0.66, -0.14, 0.12, 0.45, 0.12, PANTS, 0, sport ? -0.5 : 0);
      d.add('box', s * 0.18, 0.42, -0.2, 0.12, 0.1, 0.24, BLACK);
    }
    return { w: 0.5, l: 0.8, h: 1.8 };
  };
}

const carBuild = (key, extra) => (b, d, L) => {
  const c = buildCar({ ...CAR_DEFS[key], ...extra }, b, d, L);
  return { w: c.w, l: c.l, h: c.h, beacons: c.beacons || null };
};
// Pakistan motorway police: white car, blue/yellow side stripes, roof light bar
const policeBuild = (b, d, L) => {
  const c = buildCar({ ...CAR_DEFS.corolla, chromeBelt: false }, b, d, L);
  const { roofY, roofZ } = c;
  d.add('box', 0, roofY + 0.06, roofZ, 1.1, 0.08, 0.26, BLACK);
  L.add('box', -0.3, roofY + 0.13, roofZ, 0.48, 0.08, 0.22, 0xff2a2a);
  L.add('box', 0.3, roofY + 0.13, roofZ, 0.48, 0.08, 0.22, 0x2a5bff);
  for (const s of [-1, 1]) {
    c.onSide(d, s, 0, 0.62, 3.9, 0.14, 0x1f4fa8, 0.008);
    c.onSide(d, s, 0, 0.53, 3.9, 0.04, 0xf2c200, 0.008);
  }
  return { w: c.w, l: c.l, h: c.h, beacons: [[-0.3, roofY + 0.2, roofZ, 1], [0.3, roofY + 0.2, roofZ, 2]] };
};
export const MODELS = {
  mehran: { build: carBuild('mehran'), colors: [0xf2f2f2, 0xc0c4c8, 0xc0262d, 0x7fb2d6, 0x2f5d3a, 0xd9cfa8] },
  alto: { build: carBuild('alto'), colors: [0xf2f2f2, 0xc0c4c8, 0xa31f2a, 0x5a5f66, 0x2a4f8f] },
  cultus: { build: carBuild('cultus'), colors: [0xf2f2f2, 0xc0c4c8, 0x8b1a1a, 0x3a3f46, 0xb8860b] },
  corolla: { build: carBuild('corolla'), colors: [0xf2f2f2, 0x141414, 0xc0c4c8, 0x5a5f66, 0x6b1a1f] },
  civic: { build: carBuild('civic'), colors: [0xf2f2f2, 0x141414, 0xc0c4c8, 0xb5121b, 0x1c2f5c] },
  city: { build: carBuild('city'), colors: [0xf2f2f2, 0xc0c4c8, 0x5a5f66, 0x7a1f2b] },
  police: { build: policeBuild, colors: [0xf4f4f4] },
  fortuner: { build: carBuild('fortuner'), colors: [0xf2f2f2, 0x141414, 0x5a5f66, 0x7a6248] },
  landcruiser: { build: carBuild('landcruiser'), colors: [0x101010, 0xf2f2f2, 0xc0c4c8] },
  hilux: { build: carBuild('hilux'), colors: [0xf2f2f2, 0xc0c4c8, 0x8b1a1a, 0x101010] },
  bolan: { build: carBuild('bolan'), colors: [0xf2f2f2, 0x9cc7e0, 0xe8d9a8] },
  hiace: { build: carBuild('hiace'), colors: [0xf2f2f2, 0xc0c4c8, 0xe9e2cf] },
  coach: { build: coach, colors: [0x1d4ed8, 0xd62828, 0x0f9d58, 0xf28c28, 0x6d28d9] },
  truck: { build: truck, colors: [0xf6c945, 0xd7263d, 0x1b998b, 0x2e86ab, 0xf46036] },
  tanker: { build: tanker, colors: [0xf0f0f0, 0xd0d4d8] },
  tractor: { build: tractor, colors: [0xc62828, 0x1f5fa8, 0xc62828] },
  bike70: { build: bike(false), colors: [0xd62828] },
  bike1000: { build: bike(true), colors: [0x1d4ed8] },
  rider70: { build: rider(false), colors: [0xd62828] },
  rider1000: { build: rider(true), colors: [0xd62828] },
};

// ---------------------------------------------------------------- materials & caches
const geoCache = new Map();
export function getModel(type) {
  let m = geoCache.get(type);
  if (m) return m;
  const b = new GeoBuilder(), d = new GeoBuilder(true), L = new GeoBuilder();
  d.auto = AUTO_PBR;
  const dims = MODELS[type].build(b, d, L);
  const crease = (35 * Math.PI) / 180;
  m = {
    body: b.empty ? null : b.build(crease),
    detail: d.empty ? null : d.build(crease),
    lights: L.empty ? null : L.build(),
    ...dims,
  };
  geoCache.set(type, m);
  return m;
}

// Detail parts carry a per-vertex (roughness, metalness) attribute: glass, chrome, rubber, plastic.
function pbrPatch(sh) {
  sh.vertexShader = 'attribute vec2 pbr;\nvarying vec2 vPbr;\n' + sh.vertexShader.replace('#include <begin_vertex>', '#include <begin_vertex>\nvPbr = pbr;');
  sh.fragmentShader = 'varying vec2 vPbr;\n' + sh.fragmentShader
    .replace('#include <roughnessmap_fragment>', 'float roughnessFactor = vPbr.x;')
    .replace('#include <metalnessmap_fragment>', 'float metalnessFactor = vPbr.y;')
    .replace('#include <alphamap_fragment>', '#include <alphamap_fragment>\nif (vPbr.x < 0.08 && vPbr.y > 0.8 && dot(normalize(vNormal), normalize((viewMatrix * vec4(0., 1., 0., 0.)).xyz)) < 0.8) diffuseColor.a *= 0.3; // [people] see-through glass (not the roof)');
}
export const detailMat = bend(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.8, metalness: 0 }), pbrPatch, 'pbr');
detailMat.transparent = true; // [people] glass is alpha-blended (alpha 1 everywhere else)
export const charredDetailMat = bend(new THREE.MeshStandardMaterial({ vertexColors: true, color: 0x3a3a3a, roughness: 0.95, metalness: 0 }), null, 'chd');
export const lightsMat = bend(new THREE.MeshBasicMaterial({ vertexColors: true }));
// matte vertex-coloured material for animals, carts and riders' clothes
export const flatMat = bend(new THREE.MeshLambertMaterial({ vertexColors: true }));
const bodyMats = new Map();
export function bodyMat(color) {
  const key = typeof color === 'string' ? color : '#' + new THREE.Color(color).getHexString();
  let m = bodyMats.get(key);
  if (!m) {
    const c = new THREE.Color(color);
    const lum = c.r * 0.3 + c.g * 0.59 + c.b * 0.11;
    // metallic paint for darker/silver colours, glossy solid paint for white and bright colours
    m = bend(new THREE.MeshStandardMaterial({ color, roughness: 0.2, metalness: lum > 0.75 ? 0.1 : 0.5, envMapIntensity: 1.15 }), null, 'paint');
    bodyMats.set(key, m);
  }
  return m;
}
const clothMats = new Map();
function clothMat(color) {
  let m = clothMats.get(color);
  if (!m) clothMats.set(color, (m = bend(new THREE.MeshLambertMaterial({ color }))));
  return m;
}
const charMats = new Map();
export function charredMat(color) {
  let m = charMats.get(color);
  if (!m) {
    const c = new THREE.Color(color).lerp(new THREE.Color(0x1a1410), 0.72);
    m = bend(new THREE.MeshStandardMaterial({ color: c, roughness: 0.95, metalness: 0.1 }), null, 'char');
    charMats.set(color, m);
  }
  return m;
}

// root (position + yaw) → pivot (centre of mass; pitch/roll) → model (offset back to ground)
export function makeVehicle(type, color, opts = {}) { // opts.hd: use the high-detail copy when loaded (the player's car)
  if (type === 'horse') return makeHorseView(color, makeShadow); // [horse]
  const g = getModel(type);
  const root = new THREE.Group();
  root.userData.fxCast = true; // [render] casts sun shadows
  const pivot = new THREE.Group();
  const model = new THREE.Group();
  pivot.position.y = g.h / 2;
  model.position.y = -g.h / 2;
  root.add(pivot);
  pivot.add(model);
  const v = { type, root, pivot, model, w: g.w, l: g.l, h: g.h, beacons: g.beacons, body: null, detail: null, lights: null, glb: null };
  const real = glbInstance((opts.hd && hdKey(type)) || type); // [cars]
  if (real) {
    // a real 3D model from public/models (same size & physics as the built-in one)
    if (real.mirror) { real.obj.scale.x *= -1; v.mirrored = true; } // [rhd] Pakistan is right-hand drive: mirror left-hand-drive imports (plates are attached outside, so their text stays readable)
    model.add(real.obj);
    v.glb = real;
    v.wheels = real.wheels; // [wheels] rolling / steering wheels (wheels.js rollWheels)
    paintGlb(real.paints, color);
  } else {
    if (g.body) model.add((v.body = new THREE.Mesh(g.body, bodyMat(color))));
    if (g.detail) model.add((v.detail = new THREE.Mesh(g.detail, detailMat)));
    if (g.lights) model.add((v.lights = new THREE.Mesh(g.lights, lightsMat)));
  }
  v.shadow = makeShadow(g.w * 1.25, g.l * 1.08);
  root.add(v.shadow);
  if (type !== 'rider70' && type !== 'rider1000') attachPlates(v); // [plates]
  return v;
}

export function paintVehicle(v, color) {
  if (v.glb) paintGlb(v.glb.paints, color);
  else if (v.body) v.body.material = bodyMat(color);
}
// burnt-out wreck look
export function charVehicle(v, color) {
  if (v.glb) return charGlb(v.glb.obj);
  if (v.body) v.body.material = charredMat(color);
  if (v.detail) v.detail.material = charredDetailMat;
  if (v.lights) v.lights.visible = false;
}

export function makeRider(sport, color) {
  const g = getModel(sport ? 'rider1000' : 'rider70');
  const root = new THREE.Group();
  root.add(new THREE.Mesh(g.body, clothMat(color)));
  root.add(new THREE.Mesh(g.detail, detailMat));
  return root;
}


// ---------------------------------------------------------------- soft ground shadows
let _shadowMat = null;
const SHADOW_GEO = new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2);
export function makeShadow(w, l) {
  if (!_shadowMat) {
    const c = document.createElement('canvas');
    c.width = c.height = 128;
    const g = c.getContext('2d');
    const grd = g.createRadialGradient(64, 64, 10, 64, 64, 64);
    grd.addColorStop(0, 'rgba(0,0,0,0.62)');
    grd.addColorStop(0.55, 'rgba(0,0,0,0.42)');
    grd.addColorStop(1, 'rgba(0,0,0,0)');
    g.fillStyle = grd;
    g.fillRect(0, 0, 128, 128);
    const t = new THREE.CanvasTexture(c);
    _shadowMat = bend(new THREE.MeshBasicMaterial({ map: t, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1 }), null, 'sh');
  }
  const m = new THREE.Mesh(SHADOW_GEO, _shadowMat);
  m.scale.set(w, 1, l);
  m.position.y = 0.035;
  m.renderOrder = 1;
  return m;
}

// ---------------------------------------------------------------- animals
// Real animated animals come from public/models (keys dog / donkey / horse, optional cart_donkey / cart_tanga
// bodies): see models.js. Without them the built-in low-poly animals swing box legs.
const LEG_GEO = new THREE.BoxGeometry(1, 1, 1).translate(0, -0.5, 0);
const legMats = new Map();
function legMat(color) {
  let m = legMats.get(color);
  if (!m) legMats.set(color, (m = bend(new THREE.MeshLambertMaterial({ color }))));
  return m;
}
function addLegs(group, color, spots, w, h) {
  return spots.map(([x, y, z]) => {
    const m = new THREE.Mesh(LEG_GEO, legMat(color));
    m.position.set(x, y, z);
    m.scale.set(w, h, w);
    group.add(m);
    return m;
  });
}
function animateLegs(legs, phase, amp) {
  for (let k = 0; k < legs.length; k++) legs[k].rotation.x = Math.sin(phase + (k % 2 ? Math.PI : 0) + (k > 1 ? Math.PI * 0.5 : 0)) * amp;
}
const cartGeo = new Map();
const CART_ANIMAL = { donkey: 'donkey', tanga: 'horse' };

// built-in animals (used when there's no .glb): rounded bodies, tapered necks, pale muzzles
function donkeyParts(d) {
  const DK = 0x8c8782, PALE = 0xd6d0c6, DARK = 0x3a3634;
  d.add('sph', 0, 0.98, -1.45, 0.44, 0.52, 1.12, DK);
  d.add('sph', 0, 0.86, -1.45, 0.38, 0.3, 0.86, PALE); // pale belly
  d.add('box', 0, 1.24, -2.0, 0.2, 0.5, 0.3, DK, 0, -0.55);
  d.add('box', 0, 1.42, -1.98, 0.05, 0.42, 0.16, DARK, 0, -0.55); // short upright mane
  d.add('box', 0, 1.36, -2.3, 0.2, 0.24, 0.4, DK, 0, 0.25);
  d.add('box', 0, 1.27, -2.5, 0.17, 0.17, 0.12, PALE, 0, 0.25);
  d.add('box', 0, 1.26, -2.565, 0.1, 0.06, 0.02, 0x1a1a1a);
  for (const s of [-1, 1]) d.add('box', s * 0.07, 1.66, -2.18, 0.06, 0.36, 0.08, DK, 0, -0.25, s * 0.22); // long ears
  d.add('box', 0, 0.92, -0.9, 0.05, 0.44, 0.05, DK, 0, 0.3);
  d.add('box', 0, 0.68, -0.83, 0.08, 0.12, 0.08, DARK, 0, 0.3); // tail tuft
}
function horseParts(d) {
  const HR = 0x6b4423, MANE = 0x1a1208;
  d.add('sph', 0, 1.32, -1.85, 0.52, 0.62, 1.5, HR);
  d.add('box', 0, 1.74, -2.58, 0.24, 0.66, 0.34, HR, 0, -0.62);
  d.add('box', 0, 1.98, -2.9, 0.22, 0.26, 0.56, HR, 0, 0.3);
  d.add('box', 0, 1.9, -3.14, 0.16, 0.16, 0.1, 0x3a2414, 0, 0.3);
  d.add('box', 0, 1.84, -2.6, 0.06, 0.56, 0.5, MANE, 0, -0.62);
  for (const s of [-1, 1]) d.add('box', s * 0.07, 2.2, -2.78, 0.05, 0.15, 0.06, HR, 0, 0, s * 0.15);
  d.add('box', 0, 1.3, -1.05, 0.08, 0.66, 0.08, MANE, 0, 0.35);
  d.add('box', 0, 1.64, -1.85, 0.54, 0.06, 0.62, 0xc8102e); // saddle cloth
}

// Donkey cart (gadha gari) and horse tanga — slow traffic on the hard shoulder.
// shaftZ: where the shafts end (at the animal's shoulders); procedural: animal parts too.
function cartParts(d, kind, shaftZ, procedural) {
  const SKIN = 0xa8724c, WOOD = 0x6b4a2b;
  if (kind === 'donkey') {
    if (procedural) donkeyParts(d);
    for (const s of [-1, 1]) {
      d.add('box', s * 0.32, 0.85, (shaftZ + 0.1) / 2, 0.06, 0.06, 0.1 - shaftZ, WOOD);
      wheel(d, s * 0.8, 0.85, 0.3, 0.17); // old car wheels, as real donkey carts have
      d.add('box', s * 0.55, 0.53, 0.85, 0.08, 0.44, 0.14, 0x4a3420); // hangers from the axle up to the bed
      d.add('box', s * 0.12, 0.85, -0.05, 0.12, 0.12, 0.5, 0x3b3b55, 0, 0.6);
    }
    d.add('box', 0, 0.3, 0.85, 1.5, 0.07, 0.07, 0x2a2a2a); // axle
    d.add('box', 0, 0.8, 0.85, 1.4, 0.1, 2.1, 0x7a5230);
    // a load of jute and white plastic sacks
    for (const [x, y, z, c, ry] of [[-0.31, 1.04, 0.72, 0xb59a6a, 0], [0.31, 1.04, 0.74, 0xe3ded0, 0], [-0.3, 1.04, 1.5, 0xa68b5b, 0], [0.3, 1.04, 1.48, 0xb59a6a, 0], [0, 1.36, 1.1, 0xc2aa7a, Math.PI / 2]])
      d.add('sph', x, y, z, 0.56, 0.38, 0.74, c, ry);
    return;
  }
  if (procedural) horseParts(d);
  const BRASS = 0xc9a43a;
  for (const s of [-1, 1]) {
    d.add('box', s * 0.4, 1.15, (shaftZ - 0.2) / 2, 0.06, 0.06, -0.2 - shaftZ, WOOD);
    d.add('box', s * 0.6, 0.93, 0.9, 0.06, 0.36, 0.1, 0x3a2a1c); // hangers from the axle up to the floor
    d.add('box', s * 0.75, 2.05, 0.6, 0.04, 1.0, 0.04, BRASS); // canopy poles
    d.add('box', s * 0.75, 2.05, 1.9, 0.04, 1.0, 0.04, BRASS);
    d.add('box', s * 0.83, 2.45, 1.25, 0.02, 0.12, 1.85, 0x8a1c2b); // fringe
    d.add('box', s * 0.83, 2.51, 1.25, 0.03, 0.03, 1.85, BRASS);
  }
  d.add('box', 0, 0.75, 0.9, 1.6, 0.06, 0.06, 0x2a2a2a); // axle
  d.add('box', 0, 1.15, 0.9, 1.5, 0.12, 2.0, 0x5c2a1e);
  d.add('box', 0, 0.95, -0.2, 1.3, 0.05, 0.3, 0x5c2a1e); // footboards
  d.add('box', 0, 0.9, 2.05, 1.3, 0.05, 0.3, 0x5c2a1e);
  d.add('box', 0, 1.4, 0.4, 1.4, 0.35, 0.8, 0x6d2330); // back-to-back benches
  d.add('box', 0, 1.4, 1.5, 1.4, 0.35, 0.8, 0x6d2330);
  d.add('box', 0, 1.8, 0.95, 1.4, 0.5, 0.08, 0x4a2a1a); // their backrest
  d.add('arch', 0, 2.5, 1.25, 1.85, 0.44, 1.66, 0x2b2622, Math.PI / 2); // canvas hood
  for (const z of [0.33, 2.17]) d.add('box', 0, 2.45, z, 1.66, 0.12, 0.02, 0x8a1c2b);
  // [people] drivers and passengers are real people now (people.js seatCart)
}
// the tanga's two big spoked wheels (iron tyre, wooden felloe, 12 spokes, brass hub) around their axle, so one mesh
// turns both
function tangaWheels(r = 0.75, x = 0.85) {
  const d = new GeoBuilder(), n = 16, seg = (2 * Math.PI * r) / n;
  for (const s of [-1, 1]) {
    for (let i = 0; i < n; i++) {
      const a = (i / n) * Math.PI * 2, c = Math.cos(a), si = Math.sin(a);
      d.add('box', s * x, c * (r - 0.02), si * (r - 0.02), 0.06, 0.04, seg * 1.04, 0x2a2a2a, 0, a);
      d.add('box', s * x, c * (r - 0.075), si * (r - 0.075), 0.07, 0.07, seg * 0.97, 0x5a3a20, 0, a);
    }
    for (let i = 0; i < 12; i++) {
      const a = (i / 12) * Math.PI * 2;
      d.add('box', s * x, (Math.cos(a) * r) / 2, (Math.sin(a) * r) / 2, 0.035, r - 0.1, 0.04, 0x5a3a20, 0, a);
    }
    d.add('cyl', s * x, 0, 0, 0.2, 0.22, 0.2, 0xc9a43a, 0, 0, Math.PI / 2);
  }
  return d.build();
}

export function makeCart(kind) {
  const root = new THREE.Group();
  root.userData.fxCast = true; // [render]
  const donkey = kind === 'donkey';
  const dims = donkey ? { w: 1.6, l: 4.4, h: 1.75 } : { w: 1.7, l: 5.2, h: 2.5 };
  const animal = glbAsset(CART_ANIMAL[kind]); // real animated donkey / horse
  const body = glbAsset('cart_' + kind); // real cart body (without the animal)
  let shaftZ = donkey ? -1.6 : -2.4, anim = null, legs = [], wheels = null;
  if (animal) {
    // rump just ahead of the driver, shafts reaching its shoulders
    const L = animal.cfg.size.z;
    let zc = (donkey ? -0.42 : -0.3) - L / 2;
    if (body) zc = 1.95 - body.cfg.size.z + 0.2 * L; // shoulders at the tips of the real cart's shafts
    animal.scene.position.z = zc;
    shaftZ = zc - 0.2 * L;
    root.add(animal.scene);
    anim = animator(animal);
  }
  if (body) {
    body.scene.position.z = 1.95 - body.cfg.size.z / 2;
    root.add(body.scene);
    if (!animal) {
      const d = new GeoBuilder();
      (donkey ? donkeyParts : horseParts)(d);
      const g = d.build();
      g.translate(0, 0, 1.95 - body.cfg.size.z - shaftZ); // keep the built-in animal at the real cart's shafts
      root.add(new THREE.Mesh(g, flatMat));
    }
  } else {
    const key = kind + (animal ? ':' + shaftZ.toFixed(2) : '');
    let g = cartGeo.get(key);
    if (!g) {
      const d = new GeoBuilder();
      cartParts(d, kind, shaftZ, !animal);
      cartGeo.set(key, (g = d.build()));
    }
    root.add(new THREE.Mesh(g, flatMat));
    if (!donkey) {
      if (!cartGeo.has('wheels')) cartGeo.set('wheels', tangaWheels());
      wheels = new THREE.Mesh(cartGeo.get('wheels'), flatMat);
      wheels.position.set(0, 0.75, 0.9);
      root.add(wheels);
    }
  }
  root.add(makeShadow(dims.w * 1.2, dims.l));
  if (!animal) {
    const z0 = body ? 1.95 - body.cfg.size.z - shaftZ : 0;
    legs = donkey
      ? addLegs(root, 0x8c8782, [[-0.13, 0.74, -1.85 + z0], [0.13, 0.74, -1.85 + z0], [-0.13, 0.74, -1.05 + z0], [0.13, 0.74, -1.05 + z0]], 0.08, 0.74)
      : addLegs(root, 0x6b4423, [[-0.16, 1.04, -2.35 + z0], [0.16, 1.04, -2.35 + z0], [-0.16, 1.04, -1.35 + z0], [0.16, 1.04, -1.35 + z0]], 0.1, 1.04);
  }
  // animate(phase): built-in legs; anim: the real animal's mixer (traffic.js sets its speed and ticks it)
  // wheels: the tanga's spoked wheels, turned by traffic.js (radius 0.75 m)
  return { kind, root, legs, anim, wheels, ...dims, animate: (phase) => animateLegs(legs, phase, 0.45) };
}

export const DOG_COLORS = [0xc49a6c, 0x7a5230, 0x2a2522, 0xd9c7a8, 0x9a7a55];
// the same coats as tints over a real dog's own texture (first = as modelled)
const DOG_TINTS = [null, 0x9c7a5e, 0x4a4038, 0xfff2e0, 0xc8b49a];
let dogGeo = new Map();
export function makeDog(color) {
  const root = new THREE.Group();
  const real = glbAsset('dog');
  if (real) {
    tintGlb(real.scene, DOG_TINTS[DOG_COLORS.indexOf(color)] ?? null);
    root.add(real.scene);
    root.add(makeShadow(0.5, Math.max(0.8, real.cfg.size.z)));
    return { root, legs: [], anim: animator(real), animate() {} };
  }
  let g = dogGeo.get(color);
  if (!g) {
    const d = new GeoBuilder();
    const MUZ = new THREE.Color(color).multiplyScalar(0.6).getHex();
    d.add('sph', 0, 0.5, 0.04, 0.24, 0.25, 0.62, color); // barrel
    d.add('sph', 0, 0.53, -0.18, 0.26, 0.32, 0.32, color); // chest
    d.add('box', 0, 0.64, -0.3, 0.14, 0.24, 0.16, color, 0, -0.55); // neck
    d.add('sph', 0, 0.72, -0.4, 0.2, 0.19, 0.22, color); // skull
    d.add('box', 0, 0.68, -0.53, 0.1, 0.09, 0.16, MUZ, 0, 0.1); // muzzle
    d.add('box', 0, 0.7, -0.615, 0.05, 0.04, 0.03, 0x111111); // nose
    for (const s of [-1, 1]) d.add('cone4', s * 0.065, 0.84, -0.38, 0.07, 0.12, 0.05, color, 0, 0, s * 0.25); // pricked ears
    d.add('box', 0, 0.62, 0.42, 0.045, 0.045, 0.3, color, 0, 0.75); // tail
    dogGeo.set(color, (g = d.build()));
  }
  root.add(new THREE.Mesh(g, flatMat));
  root.add(makeShadow(0.5, 0.8));
  const legs = addLegs(root, color, [[-0.08, 0.42, -0.2], [0.08, 0.42, -0.2], [-0.08, 0.42, 0.24], [0.08, 0.42, 0.24]], 0.06, 0.42);
  return { root, legs, anim: null, animate: (phase, amp) => animateLegs(legs, phase, amp) };
}

export const TRAFFIC_TYPES = ['mehran', 'alto', 'cultus', 'corolla', 'civic', 'city', 'police', 'fortuner', 'landcruiser', 'hilux', 'bolan', 'hiace', 'coach', 'truck', 'tanker', 'tractor'];
