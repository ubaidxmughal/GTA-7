// Real terrain along the M-2: the Salt Range escarpment, the Potohar plateau and the Margalla Hills, built from a
// DEM grid (assets/road/m2_terrain.bin, made by tools/build-terrain.mjs from AWS Terrain Tiles / SRTM).
//
// The grid is road-relative: row = real km along the route, column = real lateral metres from the road. In the
// game the road is straight along -Z (bend.js fakes the bends), so the terrain is laid out the same way:
// game x = lateral real m * latScale, game z = -gameKm * KM, game y = height above the road * vScale. Near the
// camera it is bent exactly like the ground and road (bend.js); far ahead the parabola is tamed (see farBend).
// Inside the roadside corridor (verges, fences, service areas, interchanges) it is flattened to below the ground
// plane and eased up outside it, so hills grow out of the flat ground and never poke through road or buildings.
//
//   import { Terrain } from './terrain.js';
//   const terrain = new Terrain(scene, { textures: { dirt, grass, dry } });   // {value} uniforms or Textures
//   terrain.load();                  // async; update() is a no-op until the data is in
//   terrain.setWeather('day');       // mountain haze per weather
//   terrain.update(camera);          // every frame (after curveU is set)
//   terrain.heightAt(z, x);          // game m of terrain above the flat ground at (z, x)
//
// Optional ground cut (shows valleys / ravines below road level, e.g. Potohar, the Soan): pass groundCut: true and
// textures.farm / textures.barren (world.js's ground layout canvases) and let world.js's ground shader discard
// where terrain.groundCutU says (see GROUND_CUT_GLSL). Beyond the corridor the terrain then *is* the ground: its
// flat parts are drawn with the ground shader's exact colour formula, so the hand-over line is invisible.
import * as THREE from 'three';
import { bend } from './bend.js';
import { KM, PLACES, SERVICE, POLICE_POSTS } from './config.js';

const DEFAULTS = {
  url: 'assets/road/m2_terrain.bin',
  texDir: 'assets/textures/',
  latScale: 0.1, // game m per real lateral m (matches the 1:10 compression along the road)
  vScale: 0.22, // game m per real vertical m (2.2x the true 1:10 proportions: dramatic but plausible)
  groundY: -0.35, // world.js ground plane height
  sink: 0.6, // where the real land is level with the road the terrain hides this far under the ground plane
  flatHalf: 50, // game m each side of the median kept flat (rails, verges, cuttings, power lines)
  ramp: 150, // game m over which hills ease up to full height outside the flat corridor
  inner: 0, // game m: leave a gap this wide each side of the median (0 = one continuous sheet, sunk under the road)
  spots: null, // wider / longer flat zones [{ km (game), half (game m), len (game km) }]; default from config.js
  // noise floor (real m): soft-shrinks DSM noise (trees, buildings, canals) away; the Punjab plains stay dead flat
  noisePlains: 25, noiseHills: 6, plainsEndKm: [194, 204], // real km where the floor drops from plains to hills
  chunkRows: 48, // grid rows per chunk (x 125 m = 6 real km)
  ahead: 3900, behind: 450, // game m streamed ahead of / behind the camera (behind >= 2450 with groundCut)
  lod: [1500, 2800], // game m: every row nearer than lod[0], every 2nd row nearer than lod[1], every 4th beyond
  // Far bend (game m ahead of the camera): bend.js's curve * dz^2 is used exactly up to farBend[0] (past the end of
  // world.js's 1250 m road strip, where the ground plane is already fogged); beyond, the sideways bend saturates
  // (scale farBend[1]) and the vertical bend hands over to the hills' true elevation relative to the camera's road
  // by farBend[2]. Without this a 3-4 km away range is thrown hundreds of metres up / sideways by the parabola.
  farBend: [1300, 600, 2200],
  // ...and the roadside flattening fades out over this range ahead, so the far view shows the real gorge / plateau.
  unflatten: [1300, 2000],
  groundCut: false, // true / { fromKm }: world.js's ground is cut beyond flatHalf where terrain is loaded (see top)
  groundHQ: true, // match world.js's GROUND_HQ ground shader (desktop); false on touch devices
  gameToReal: null, // (gameKm) => real km; default: piecewise-linear through places present in config.js & the data
  textures: null, // { dirt, grass, dry, soil, farm, barren }: THREE.Texture or {value: Texture} (world.js uniforms)
};

// Mean linear colour of the CC0 ground textures (same numbers as world.js TEXM): detail = texture / mean.
const TEXM = { dirt: [0.206, 0.117, 0.055], grass: [0.169, 0.121, 0.024], dry: [0.417, 0.295, 0.194], soil: [0.132, 0.099, 0.06] };
const lum = (a) => (0.2126 * a[0] + 0.7152 * a[1] + 0.0722 * a[2]).toFixed(4);
const v3 = (a) => `vec3(${a.map((v) => v.toFixed(4)).join(',')})`;

// Mountain haze per weather: near = multiple of the scene's fogNear, far = game m where hills are fully hazed,
// h = game m of altitude at which the haze has fully switched from the ground fog to the mountain haze.
const HAZE = {
  day: { near: 2.0, far: 3600, h: 22 },
  sunset: { near: 2.0, far: 3300, h: 22 },
  night: { near: 2.0, far: 2300, h: 22 },
  fog: { near: 1.0, far: 165, h: 22 }, // dhund: the hills vanish like everything else
};

/** Insert into world.js's ground fragment shader (start of its map_fragment replacement, after `float gX`), with
 *  `uTCut: terrain.groundCutU` in its uniforms and `uniform vec3 uTCut;` declared: cuts the ground plane where the
 *  terrain takes over (beyond the corridor, inside the loaded terrain). Off (x = 1e9) until the terrain is ready. */
export const GROUND_CUT_GLSL = 'if ( gX > uTCut.x && vWorldZ < uTCut.y && vWorldZ > uTCut.z ) discard;';

const sstep = (a, b, x) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};
const keyName = (n) => n.toLowerCase().replace(/\(.*?\)|lahore|interchange|m-\d+/g, '').replace(/[^a-z]/g, '').replace(/(.)\1+/g, '$1');

/** Piecewise-linear game km -> real km through every place named both in config.js PLACES and in the terrain data
 *  (interchanges, toll plazas, rivers). Slope 1 beyond the ends. Identity once PLACES use real km. */
export function placeMapping(dataPlaces, places = PLACES) {
  const real = new Map();
  for (const p of dataPlaces) if (p.type !== 'services' && !real.has(keyName(p.name))) real.set(keyName(p.name), p.km);
  const pairs = [];
  for (const p of places) {
    if (!['ic', 'toll', 'river'].includes(p.type)) continue;
    const r = real.get(keyName(p.name));
    if (r !== undefined) pairs.push([p.km, r]);
  }
  pairs.sort((a, b) => a[0] - b[0]);
  const mono = [];
  for (const q of pairs) if (!mono.length || (q[0] > mono[mono.length - 1][0] && q[1] > mono[mono.length - 1][1])) mono.push(q);
  if (mono.length < 2) return (g) => g;
  const n = mono.length;
  return (g) => {
    if (g <= mono[0][0]) return mono[0][1] + (g - mono[0][0]);
    if (g >= mono[n - 1][0]) return mono[n - 1][1] + (g - mono[n - 1][0]);
    let i = 0;
    while (mono[i + 1][0] < g) i++;
    const [g0, r0] = mono[i], [g1, r1] = mono[i + 1];
    return r0 + ((g - g0) / (g1 - g0)) * (r1 - r0);
  };
}

export class Terrain {
  constructor(scene, opts = {}) {
    this.scene = scene;
    this.o = { ...DEFAULTS, ...opts };
    if (this.o.groundCut) this.o.behind = Math.max(this.o.behind, 2450);
    this.cutFromKm = this.o.groundCut ? (this.o.groundCut.fromKm ?? 190) : Infinity;
    this.group = new THREE.Group();
    this.group.name = 'terrain';
    scene.add(this.group);
    this.chunks = new Map(); // chunk index -> { lod, mesh|null }
    this.loaded = false;
    /** world.js ground-plane cut: (half-width, zMax, zMin) — discard |x| > half-width for zMin < z < zMax */
    this.groundCutU = { value: new THREE.Vector3(1e9, 0, 0) };
    this.U = {
      uTFog: { value: new THREE.Vector3(2, 3600, 22) },
      uGroundY: { value: this.o.groundY },
      uTBend: { value: new THREE.Vector3(...this.o.farBend) },
      uTUnflat: { value: new THREE.Vector2(...this.o.unflatten) },
      uTV: { value: this.o.vScale },
      uTSink: { value: this.o.sink },
      uECam: { value: 0 }, // road elevation (real m) under the camera
    };
    this._texUniforms(this.o.textures || {});
    this.material = this._material();
    this.setWeather('day');
  }

  // ---------------------------------------------------------------- data
  load() {
    this._loading ||= (async () => {
      const r = await fetch(this.o.url);
      if (!r.ok) throw new Error(`terrain: ${this.o.url} HTTP ${r.status}`);
      this._parse(await r.arrayBuffer());
      this.loaded = true;
    })();
    return this._loading;
  }

  _parse(buf) {
    const dv = new DataView(buf);
    if (String.fromCharCode(dv.getUint8(0), dv.getUint8(1), dv.getUint8(2), dv.getUint8(3)) !== 'M2TR') throw new Error('terrain: bad file');
    const hl = dv.getUint32(4, true);
    const H = (this.header = JSON.parse(new TextDecoder().decode(new Uint8Array(buf, 8, hl))));
    const { rows, cols, elevQ } = H, L = H.refSigmaKm.length, off = 8 + hl;
    const elev = new Int16Array(buf, off, rows * cols), ref = new Int16Array(buf, off + rows * cols * 2, rows * L);
    this.rows = rows;
    this.cols = cols;
    this.D = Float64Array.from(H.dM);
    this.sOf = (i) => H.s0Km + i * H.stepKm;
    // per-column reference level: the road elevation, smoothed more the further the column is from the road
    this.nRef = L;
    this.refL = Float32Array.from(ref, (v) => v * elevQ);
    this.lvl = Array.from(this.D, (d) => {
      const sig = Math.min(H.refSigmaKm[L - 1], (Math.abs(d) / 1000) * H.refSigmaPerD);
      let k = 0;
      while (k < L - 2 && H.refSigmaKm[k + 1] < sig) k++;
      return [k, Math.min(1, (sig - H.refSigmaKm[k]) / (H.refSigmaKm[k + 1] - H.refSigmaKm[k]))];
    });
    // relative height (real m) with the noise floor soft-shrunk away, + absolute elevation for the colouring
    const rel = (this.rel = new Float32Array(rows * cols)), abs = (this.abs = new Float32Array(rows * cols));
    const [pa, pb] = this.o.plainsEndKm;
    for (let i = 0; i < rows; i++) {
      const T = this.o.noisePlains + (this.o.noiseHills - this.o.noisePlains) * sstep(pa, pb, this.sOf(i));
      for (let j = 0; j < cols; j++) {
        const e = elev[i * cols + j] * elevQ, h = e - this._ref(i, j);
        abs[i * cols + j] = e;
        rel[i * cols + j] = h - T * Math.tanh(h / T);
      }
    }
    // highest relief per row (to skip chunks that are flat everywhere)
    this.rowMax = new Float32Array(rows);
    for (let i = 0; i < rows; i++) {
      let m = -1e9;
      for (let j = 0; j < cols; j++) m = Math.max(m, rel[i * cols + j]);
      this.rowMax[i] = m;
    }
    this._setMapping(this.o.gameToReal || placeMapping(H.places || []));
  }

  /** Change how game km maps onto real km (e.g. (g) => g once the world is laid out on real km). */
  setMapping(fn) {
    this.o.gameToReal = fn;
    if (this.loaded) this._setMapping(fn);
  }

  _setMapping(fn) {
    this.g2r = fn;
    // inverse (real km -> game km) by table; the mapping is monotonic
    const g0 = -60, g1 = 520, st = 0.05, n = Math.round((g1 - g0) / st) + 1;
    const G = new Float64Array(n), R = new Float64Array(n);
    for (let k = 0; k < n; k++) {
      G[k] = g0 + k * st;
      R[k] = fn(G[k]);
    }
    this.r2g = (r) => {
      if (r <= R[0]) return G[0] + (r - R[0]);
      if (r >= R[n - 1]) return G[n - 1] + (r - R[n - 1]);
      let lo = 0, hi = n - 1;
      while (hi - lo > 1) {
        const m = (lo + hi) >> 1;
        if (R[m] < r) lo = m;
        else hi = m;
      }
      return G[lo] + ((r - R[lo]) / (R[hi] - R[lo])) * (G[hi] - G[lo]);
    };
    // flat spots (game z): interchanges (bridge + slip roads), toll plazas, service areas, police posts
    const sp = this.o.spots || [
      ...PLACES.filter((p) => p.type === 'ic').map((p) => ({ km: p.km, half: 140, len: 2.3 })),
      ...PLACES.filter((p) => p.type === 'toll').map((p) => ({ km: p.km, half: 80, len: 0.7 })),
      ...SERVICE.map((s) => ({ km: s.km, half: 130, len: 1.5 })),
      ...POLICE_POSTS.map((km) => ({ km, half: 60, len: 0.4 })),
    ];
    this.spots = sp.map((s) => ({ z: -s.km * KM, half: s.half, len: s.len * KM }));
    this.rowZ = Float64Array.from({ length: this.rows }, (_, i) => -this.r2g(this.sOf(i)) * KM);
    this._clear();
  }

  // ---------------------------------------------------------------- heights
  _ref(i, j) {
    const [k, t] = this.lvl[j], o = i * this.nRef + k;
    return this.refL[o] + (this.refL[o + 1] - this.refL[o]) * t;
  }
  // half-width of the flat corridor at game z
  _flatAt(z) {
    let w = this.o.flatHalf;
    for (const s of this.spots) {
      const dz = Math.abs(z - s.z);
      if (dz < s.len + 160) w = Math.max(w, s.half * (1 - sstep(s.len, s.len + 160, dz)));
    }
    return w;
  }
  // game y of grid node (row i, column j); flat = this._flatAt(rowZ[i])
  _y(i, j, flat) {
    const o = this.o, x = Math.abs(this.D[j]) * o.latScale;
    // sunk under the ground plane; with the ground cut, level with it beyond the corridor (the terrain is the ground)
    const sink = o.groundCut ? o.sink * (1 - sstep(o.flatHalf - 6, o.flatHalf, x)) : o.sink;
    return o.groundY - sink + o.vScale * this.rel[i * this.cols + j] * sstep(flat, flat + o.ramp, x);
  }

  /** Terrain height (game m) above the flat ground at game (z, x), before the bend. 0 inside the corridor and where
   *  the land is flat; negative in valleys only with groundCut (otherwise they are hidden under the ground plane).
   *  Use it to keep scenery off the hills (or lift it onto them). */
  heightAt(z, x) {
    if (!this.loaded) return 0;
    const cut = this.o.groundCut && Math.abs(x) > this.o.flatHalf;
    const fi = (this.g2r(-z / KM) - this.header.s0Km) / this.header.stepKm;
    if (fi < 0 || fi > this.rows - 1) return 0;
    const i = Math.min(this.rows - 2, Math.floor(fi)), ti = fi - i;
    const d = x / this.o.latScale, D = this.D;
    let lo = 0, hi = this.cols - 1;
    if (d <= D[0] || d >= D[hi]) return 0;
    while (hi - lo > 1) {
      const m = (lo + hi) >> 1;
      if (D[m] < d) lo = m;
      else hi = m;
    }
    const tj = (d - D[lo]) / (D[hi] - D[lo]);
    const f0 = this._flatAt(this.rowZ[i]), f1 = this._flatAt(this.rowZ[i + 1]);
    const a = this._y(i, lo, f0) + (this._y(i, hi, f0) - this._y(i, lo, f0)) * tj;
    const b = this._y(i + 1, lo, f1) + (this._y(i + 1, hi, f1) - this._y(i + 1, lo, f1)) * tj;
    const h = a + (b - a) * ti - this.o.groundY;
    return cut && this._inCut(z) ? h : Math.max(0, h);
  }
  _inCut(z) {
    const c = this.groundCutU.value;
    return z < c.y && z > c.z;
  }

  // ---------------------------------------------------------------- material
  _texUniforms(t) {
    const loader = new THREE.TextureLoader();
    const get = (name, file) => {
      const v = t[name];
      if (v && v.isTexture) return { value: v };
      if (v && 'value' in v) return v; // shared world.js uniform (its value swaps in when the photo loads)
      if (!file) return null;
      const tex = loader.load(this.o.texDir + file);
      tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
      tex.colorSpace = THREE.SRGBColorSpace;
      tex.anisotropy = 4;
      return { value: tex };
    };
    this.U.tDirt = get('dirt', 'dirt_aerial.jpg');
    this.U.tGrass = get('grass', 'grass_aerial.jpg');
    this.U.tDry = get('dry', 'grass_dry.jpg');
    this.U.tFarm = get('farm');
    this.U.tBarren = get('barren');
    this.replica = !!(this.U.tFarm && this.U.tBarren);
    if (this.replica) this.U.tSoil = this.o.groundHQ ? get('soil', 'soil_field.jpg') : this.U.tGrass;
    else delete this.U.tFarm, delete this.U.tBarren;
  }

  _material() {
    const mat = new THREE.MeshLambertMaterial({ color: 0xffffff });
    const LD = lum(TEXM.dirt), LG = lum(TEXM.grass), LY = lum(TEXM.dry), LS = lum(TEXM.soil);
    // world.js's ground colour (outside the verges), reproduced texel for texel: same textures, same world-space
    // tilings (its vMapUv * k == (x, -z) / (400 / k) because its plane snaps to 400 m), same farm / barren blend
    const replica = /* glsl */ `
      vec3 groundColour( vec2 wp ) {
        const vec3 LUMW = vec3( 0.2126, 0.7152, 0.0722 );
        vec2 uvG = vec2( wp.x, -wp.y );
        float gKm = -wp.y / ${KM.toFixed(1)};
        float gW = smoothstep( 196.0, 206.0, gKm ) * ( 1.0 - smoothstep( 338.0, 350.0, gKm ) );
        float mac = dot( texture2D( tDirt, wp / 1500.0 ).rgb, LUMW ) / ${LD};
        vec3 farmC = vec3( 0.0 ), barC = vec3( 0.0 );
        if ( gW < 0.999 ) {
          #ifdef GROUND_HQ
            vec3 lay = mix( texture2D( tFarm, wp / 430.0 ).rgb, texture2D( tFarm, wp.yx / 610.0 + 0.37 ).rgb, smoothstep( 0.8, 1.2, mac ) );
          #else
            vec3 lay = texture2D( tFarm, wp / 430.0 ).rgb;
          #endif
          float crop = smoothstep( -0.005, 0.03, lay.g - max( lay.r, lay.b ) * 0.92 );
          float dG = dot( texture2D( tGrass, uvG / 16.0 ).rgb, LUMW ) / ${LG};
          #ifdef GROUND_HQ
            float dS = dot( texture2D( tSoil, uvG / 4.0 ).rgb, LUMW ) / ${LS};
          #else
            float dS = dG;
          #endif
          farmC = lay * mix( 1.0, mix( dS, dG, crop ), 0.85 ) * mix( 0.9, 1.1, clamp( mac - 0.5, 0.0, 1.0 ) );
        }
        if ( gW > 0.001 ) {
          vec3 layB = texture2D( tBarren, wp / 470.0 ).rgb;
          vec3 dirt = texture2D( tDirt, uvG / 20.0 ).rgb / ${v3(TEXM.dirt)};
          barC = layB * mix( vec3( 1.0 ), dirt, 0.7 );
        }
        return mix( farmC, barC, gW );
      }`;
    // without the layout canvases: flat colours close to the ground's farm / barren averages
    const approx = /* glsl */ `
      vec3 groundColour( vec2 wp ) {
        float gKm = -wp.y / ${KM.toFixed(1)};
        float gW = smoothstep( 196.0, 206.0, gKm ) * ( 1.0 - smoothstep( 338.0, 350.0, gKm ) );
        vec3 dirt = texture2D( tDirt, vec2( wp.x, -wp.y ) / 20.0 ).rgb / ${v3(TEXM.dirt)};
        return mix( vec3( 0.15, 0.16, 0.065 ), vec3( 0.30, 0.20, 0.105 ) * mix( vec3( 1.0 ), dirt, 0.7 ), gW );
      }`;
    bend(mat, (sh) => {
      Object.assign(sh.uniforms, this.U);
      let vs = sh.vertexShader;
      const bx = 'bWorld.x += uCurve.x * bDz * bDz;', by = 'bWorld.y += uCurve.y * bDz * bDz;';
      if (vs.includes(bx) && vs.includes(by)) {
        vs = vs.replace(bx, `float tU = max( bDz - uTBend.x, 0.0 ), tQ = min( bDz, uTBend.x );
          tQ = tQ * tQ + 2.0 * uTBend.x * uTBend.y * ( 1.0 - exp( -tU / uTBend.y ) ); // == bDz^2 up to uTBend.x
          bWorld.x += uCurve.x * tQ;`).replace(by, 'bWorld.y += mix( uCurve.y * bDz * bDz, ( aB.w - uECam ) * uTV, tFarW );');
        // [elev] far away the hills already use their true elevation relative to the camera's road: don't add the road lift twice
        vs = vs.replace('bWorld.y += bElev;', 'bWorld.y += bElev * ( 1.0 - tFarW );');
      } else console.warn('[terrain] bend.js changed: far-bend limiting disabled');
      sh.vertexShader = `attribute vec4 aB;
        attribute float aH;
        uniform vec3 uTBend;
        uniform vec2 uTUnflat;
        uniform float uTV, uECam, uTSink, uGroundY;
        varying vec3 vTP;
        varying vec3 vTN;
        varying vec3 vTB;
        varying float vTAlt;
        varying float vTFar;
        ` + vs.replace('#include <begin_vertex>', `#include <begin_vertex>
          float tDz = max( cameraPosition.z - ( modelMatrix * vec4( position, 1.0 ) ).z, 0.0 );
          vTFar = smoothstep( uTUnflat.x, uTUnflat.y, tDz );
          transformed.y = mix( position.y, uGroundY - uTSink + aH, vTFar ); // far ahead: no roadside flattening
          float tFarW = smoothstep( uTBend.x, uTBend.z, tDz ); // 0: exact bend.js bend .. 1: true elevation
          // haze altitude: above the local ground nearby (matches the ground plane), above the camera's road far away
          vTAlt = transformed.y - uGroundY + tFarW * ( aB.w - uECam ) * uTV;`).replace('#include <fog_vertex>', `#include <fog_vertex>
          vTP = ( modelMatrix * vec4( transformed, 1.0 ) ).xyz; // un-bent world position
          vTN = normal;
          vTB = aB.xyz;`);
      sh.fragmentShader = `uniform sampler2D tDirt, tGrass, tDry${this.replica ? ', tFarm, tBarren, tSoil' : ''};
        uniform vec3 uTFog;
        uniform float uGroundY;
        varying vec3 vTP;
        varying vec3 vTN;
        varying vec3 vTB;
        varying float vTAlt;
        varying float vTFar;
        ${this.replica ? replica : approx}
        ` + sh.fragmentShader.replace('#include <map_fragment>', `
        {
          const vec3 LUMW = vec3( 0.2126, 0.7152, 0.0722 );
          vec2 wp = vTP.xz;
          float tH = vTP.y - uGroundY;
          float up = normalize( vTN ).y;
          float steep = smoothstep( 0.9, 0.62, up );
          float green = vTB.x, salt = vTB.y, cav = vTB.z;
          // broad patchiness (same macro the ground shader uses) + two unrelated scales
          float macA = dot( texture2D( tDirt, wp / 1500.0 ).rgb, LUMW ) / ${LD};
          float macB = dot( texture2D( tGrass, wp / 610.0 + vec2( 0.31, 0.17 ) ).rgb, LUMW ) / ${LG};
          float macC = dot( texture2D( tGrass, wp.yx / 170.0 + vec2( 0.7, 0.2 ) ).rgb, LUMW ) / ${LG};
          // bare ground: Potohar brown soil; Salt Range red marl / brown sandstone, grey limestone on the scarps
          vec3 khaki = vec3( 0.20, 0.135, 0.075 );
          vec3 rock = mix( vec3( 0.20, 0.105, 0.065 ), vec3( 0.25, 0.12, 0.085 ), smoothstep( 0.85, 1.25, macA ) );
          rock = mix( rock, vec3( 0.25, 0.235, 0.21 ), smoothstep( 0.3, 0.85, steep ) * smoothstep( 0.9, 1.1, macB ) );
          vec3 soil = mix( khaki, rock, salt * ( 0.45 + 0.55 * steep ) );
          soil = mix( soil, vec3( 0.19, 0.16, 0.12 ), green * 0.6 );
          vec3 dD = texture2D( tDirt, wp / 47.0 ).rgb / ${v3(TEXM.dirt)};
          soil *= mix( vec3( 1.0 ), dD, 0.55 );
          // scrub (phulai / kao / grass) and, towards Islamabad, the Margalla's dense scrub forest
          float gD = dot( texture2D( tGrass, wp / 33.0 ).rgb, LUMW ) / ${LG};
          float yD = dot( texture2D( tDry, wp / 21.0 ).rgb, LUMW ) / ${LY};
          vec3 veg = mix( vec3( 0.062, 0.068, 0.032 ), vec3( 0.03, 0.055, 0.022 ), green ) * mix( 1.0, gD, 0.6 );
          float vegA = mix( 0.4, 0.92, green ) - steep * mix( 0.5, 0.25, green ) + ( macB - 1.0 ) * 0.7 + ( macC - 1.0 ) * 0.8 + cav * 0.35;
          vegA = smoothstep( 0.3, 0.7, vegA );
          vec3 dry = vec3( 0.21, 0.165, 0.095 ) * mix( 1.0, yD, 0.5 ); // withered grass on gentle slopes
          vec3 c = mix( soil, dry, ( 1.0 - steep ) * ( 1.0 - green ) * 0.5 * smoothstep( 0.95, 1.2, macA ) );
          c = mix( c, veg, vegA );
          c *= 1.0 - 0.3 * clamp( cav, 0.0, 1.0 ) + 0.12 * clamp( -cav, 0.0, 1.0 ); // gullies darker, ridges lit
          // where the land is (nearly) level with the road: the ground plane's own look, so hills grow out of it
          c = mix( groundColour( wp ), c, max( smoothstep( 0.4, 7.0, abs( tH ) ), vTFar ) );
          diffuseColor.rgb *= c;
        }`).replace('float fogFactor = smoothstep( fogNear, fogFar, vFogDepth );', `float fogFactor = smoothstep( fogNear, fogFar, vFogDepth );
        {
          // hills rise out of the ground haze: the higher they reach, the further they stay visible
          float hw = smoothstep( 0.0, uTFog.z, vTAlt );
          float fm = smoothstep( fogNear * uTFog.x, uTFog.y, length( vFogDirW ) );
          fogFactor = mix( fogFactor, fm, hw );
        }`);
      if (this.o.groundHQ) sh.fragmentShader = '#define GROUND_HQ\n' + sh.fragmentShader;
    }, 'terrain' + (this.replica ? 'R' : '') + (this.o.groundHQ ? 'H' : ''));
    return mat;
  }

  /** Mountain haze for a weather key (day / sunset / night / fog) or an explicit { near, far, h }. */
  setWeather(key) {
    const h = typeof key === 'object' ? key : HAZE[key] || HAZE.day;
    this.U.uTFog.value.set(h.near, h.far, h.h);
  }

  // ---------------------------------------------------------------- chunks
  _clear() {
    for (const ch of this.chunks.values()) this._drop(ch);
    this.chunks.clear();
    this.groundCutU.value.x = 1e9;
  }
  _drop(ch) {
    if (ch.mesh) {
      this.group.remove(ch.mesh);
      ch.mesh.geometry.dispose();
    }
  }

  _build(c, lod) {
    const o = this.o, R = o.chunkRows, i0 = c * R, i1 = Math.min(this.rows - 1, i0 + R), step = [1, 2, 4][lod];
    // a chunk with no relief anywhere is skipped (the ground plane does the job), unless it is the ground (cut)
    let any = this.sOf(i1) >= this.cutFromKm;
    for (let i = i0; i <= i1 && !any; i++) any = this.rowMax[i] * o.vScale > o.sink + 0.05;
    if (!any) return null;
    const rowsIdx = [];
    for (let i = i0; i < i1; i += step) rowsIdx.push(i);
    rowsIdx.push(i1);
    const D = this.D, cols = this.cols, lat = o.latScale, rows = this.rows;
    const colL = [], colR = [];
    for (let j = 0; j < cols; j++) {
      if (o.inner > 0 && Math.abs(D[j]) * lat < o.inner) continue;
      (o.inner > 0 && D[j] >= 0 ? colR : colL).push(j);
    }
    const sides = [colL, colR].filter((s) => s.length > 1);
    const nv = rowsIdx.length * (colL.length + colR.length);
    const pos = new Float32Array(nv * 3), nor = new Float32Array(nv * 3), bio = new Float32Array(nv * 4), hgt = new Float32Array(nv);
    const flat = new Map();
    const ci = (i) => Math.min(rows - 1, Math.max(0, i)), cj = (j) => Math.min(cols - 1, Math.max(0, j));
    const fl = (i) => {
      let f = flat.get(i);
      if (f === undefined) flat.set(i, (f = this._flatAt(this.rowZ[i])));
      return f;
    };
    const Y = (i, j) => this._y(ci(i), cj(j), fl(ci(i)));
    const Z = (i) => this.rowZ[ci(i)];
    const X = (j) => D[cj(j)] * lat;
    const idx = [];
    let v = 0;
    for (const side of sides) {
      const base = v;
      for (const i of rowsIdx) {
        const s = this.sOf(i);
        for (const j of side) {
          pos[v * 3] = X(j);
          pos[v * 3 + 1] = Y(i, j);
          pos[v * 3 + 2] = Z(i);
          // smooth normal from the global grid (identical on both sides of a chunk seam, any LOD)
          const a = X(j + 1) - X(j - 1), b = Y(i, j + 1) - Y(i, j - 1), cc = Y(i + 1, j) - Y(i - 1, j), e = Z(i + 1) - Z(i - 1);
          const nx = b * e, ny = -a * e, nz = a * cc, nl = Math.hypot(nx, ny, nz) || 1;
          nor[v * 3] = nx / nl;
          nor[v * 3 + 1] = ny / nl;
          nor[v * 3 + 2] = nz / nl;
          // biome: Margalla green (near Islamabad and high up), Salt Range rock, gully / ridge curvature
          const k = i * cols + j, h = this.rel[k];
          const hn = (this.rel[ci(i - 2) * cols + j] + this.rel[ci(i + 2) * cols + j]) / 2;
          const hl = (this.rel[i * cols + cj(j - 1)] + this.rel[i * cols + cj(j + 1)]) / 2;
          bio[v * 4] = sstep(318, 334, s) * sstep(520, 720, this.abs[k]) + sstep(330, 345, s) * 0.25;
          bio[v * 4 + 1] = sstep(197, 207, s) * (1 - sstep(238, 252, s));
          bio[v * 4 + 2] = Math.max(-1, Math.min(1, ((hn - h) * 0.5 + (hl - h) * 0.5) / 20));
          bio[v * 4 + 3] = this._ref(i, j); // road reference elevation (real m), for the far-bend hand-over
          hgt[v] = o.vScale * h; // un-flattened height (far view)
          v++;
        }
      }
      const w = side.length;
      for (let r = 0; r < rowsIdx.length - 1; r++) {
        for (let q = 0; q < w - 1; q++) {
          const A = base + r * w + q, B = A + 1, C = A + w + 1, Dd = A + w; // A,B on row r; Dd,C one row further ahead
          idx.push(A, B, C, A, C, Dd);
        }
      }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    g.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
    g.setAttribute('aB', new THREE.BufferAttribute(bio, 4));
    g.setAttribute('aH', new THREE.BufferAttribute(hgt, 1));
    g.setIndex(nv > 65535 ? new THREE.Uint32BufferAttribute(idx, 1) : new THREE.Uint16BufferAttribute(idx, 1));
    const m = new THREE.Mesh(g, this.material);
    m.frustumCulled = false; // bent in the vertex shader: CPU bounds are wrong (same as the rest of world.js)
    m.matrixAutoUpdate = false;
    m.name = 'terrain' + c;
    this.group.add(m);
    return m;
  }

  /** Stream chunks around the camera (call every frame; force = build everything needed right now). */
  update(cam, force = false) {
    if (!this.loaded) return;
    const camZ = cam.position.z, R = this.o.chunkRows, H = this.header, nC = Math.ceil((this.rows - 1) / R);
    const camF = Math.min(this.rows - 1, Math.max(0, (this.g2r(-camZ / KM) - H.s0Km) / H.stepKm));
    {
      const i = Math.min(this.rows - 2, Math.floor(camF)), a = this.refL[i * this.nRef], b = this.refL[(i + 1) * this.nRef];
      this.U.uECam.value = a + (b - a) * (camF - i);
    }
    const sA = this.g2r((-camZ - this.o.behind) / KM), sB = this.g2r((-camZ + this.o.ahead) / KM);
    const cA = Math.max(0, Math.floor((sA - H.s0Km) / H.stepKm / R)), cB = Math.min(nC - 1, Math.floor((sB - H.s0Km) / H.stepKm / R));
    for (const [c, ch] of this.chunks) {
      if (c < cA - 1 || c > cB + 1) {
        this._drop(ch);
        this.chunks.delete(c);
      }
    }
    let budget = force ? 99 : 2;
    const want = [];
    for (let c = cA; c <= cB; c++) {
      const za = this.rowZ[c * R], zb = this.rowZ[Math.min(this.rows - 1, (c + 1) * R)];
      const dist = camZ <= za && camZ >= zb ? 0 : Math.min(Math.abs(camZ - za), Math.abs(camZ - zb));
      const have = this.chunks.get(c);
      let lod = dist < this.o.lod[0] ? 0 : dist < this.o.lod[1] ? 1 : 2;
      if (have && have.lod !== lod) { // hysteresis: keep the current LOD within 150 m of its band
        const lo = have.lod === 0 ? -1e9 : this.o.lod[have.lod - 1] - 150, hi = have.lod === 2 ? 1e9 : this.o.lod[have.lod] + 150;
        if (dist > lo && dist < hi) lod = have.lod;
      }
      if (!have || have.lod !== lod) want.push([have ? dist + 5000 : dist, c, lod]); // missing chunks first
    }
    want.sort((a, b) => a[0] - b[0]);
    for (const [, c, lod] of want) {
      if (budget-- <= 0) break;
      const old = this.chunks.get(c);
      if (old) this._drop(old);
      this.chunks.set(c, { lod, mesh: this._build(c, lod) });
    }
    if (this.o.groundCut) this._updateCut(Math.min(nC - 1, Math.floor(camF / R)));
  }

  // ground cut zone = the contiguous run of loaded chunks around the camera, from cutFromKm on
  _updateCut(c0) {
    const cut = this.groundCutU.value, R = this.o.chunkRows;
    let lo = c0, hi = c0;
    if (!this.chunks.has(c0)) return void (cut.x = 1e9);
    while (this.chunks.has(lo - 1)) lo--;
    while (this.chunks.has(hi + 1)) hi++;
    const zMax = Math.min(this.rowZ[lo * R], -this.r2g(this.cutFromKm) * KM);
    const zMin = this.rowZ[Math.min(this.rows - 1, (hi + 1) * R)];
    if (zMax <= zMin) return void (cut.x = 1e9);
    cut.set(this.o.flatHalf, zMax, zMin);
  }

  /** Remove everything (meshes, material). */
  dispose() {
    this._clear();
    this.scene.remove(this.group);
    this.material.dispose();
  }
}
