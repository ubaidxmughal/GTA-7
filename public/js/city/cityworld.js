// [city] Lahore DHA Phases 6, 7 and 8 for free roam, built from public/assets/city/dha.json (tools/build-city.py):
// OpenStreetMap roads, parks, water and named places + Microsoft ML building footprints (both ODbL).
// Frame: metres, x east, z south (north = -z), origin at the centre of the three phases. Flat (Lahore is flat).
import * as THREE from 'three';
import { bend } from '../bend.js';
import { vegetation } from '../trees.js';

const TILE = 400; // building / tree tiles (m)
const ROAD_Y = [0.09, 0.08, 0.075, 0.07, 0.065, 0.06, 0.055, 0.05, 0.045, 0.04]; // by class: bigger roads on top at junctions
const hash = (n) => { const x = Math.sin(n * 127.1 + 311.7) * 43758.5453; return x - Math.floor(x); };

function tex(url, rep, srgb = true) {
  const t = new THREE.TextureLoader().load(url);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.anisotropy = 8;
  if (srgb) t.colorSpace = THREE.SRGBColorSpace;
  if (rep) t.repeat.set(rep, rep);
  return t;
}

export class CityWorld {
  constructor(scene, world, data, { touch = false } = {}) {
    this.scene = scene;
    this.world = world;
    this.data = data;
    this.touch = touch;
    this.group = new THREE.Group();
    this.group.name = 'city';
    scene.add(this.group);
    const u = data.unit || 0.1;
    const P = (arr) => { const o = new Float32Array(arr.length); for (let i = 0; i < arr.length; i++) o[i] = arr[i] * u; return o; };
    this.roads = data.roads.map((r) => ({ ...r, pts: P(r.p) }));
    this.blds = data.buildings.map((b, i) => ({ ...b, pts: P(b.p), i }));
    this.areas = data.areas.map((a) => ({ ...a, pts: P(a.p) }));
    this.pois = data.pois.map((p) => ({ ...p, x: p.x * u, z: p.z * u }));
    this.phases = data.phases.map((p) => ({ name: p.name, pts: P(p.p) }));
    const [x0, z0, x1, z1] = data.bounds.map((v) => v * u);
    this.bounds = { x0: Math.min(x0, x1), x1: Math.max(x0, x1), z0: Math.min(z0, z1), z1: Math.max(z0, z1) };
    this._ground();
    this._areas();
    this._roads();
    this._buildings();
    this._grid();
    this._trees();
  }

  // ---------------------------------------------------------------- ground: dusty plots, faint grass
  _ground() {
    const b = this.bounds, w = b.x1 - b.x0 + 3000, d = b.z1 - b.z0 + 3000;
    const g = new THREE.PlaneGeometry(w, d).rotateX(-Math.PI / 2);
    const dirt = tex('/assets/textures/dirt_aerial.jpg'), grass = tex('/assets/textures/grass_ground.jpg');
    const m = bend(new THREE.MeshLambertMaterial({ color: 0xcdc6b2, map: dirt }), (sh) => {
      sh.uniforms.tGrass = { value: grass };
      sh.vertexShader = 'varying vec2 vCW;\n' + sh.vertexShader.replace('#include <begin_vertex>', '#include <begin_vertex>\n vCW = (modelMatrix * vec4(position, 1.0)).xz;');
      sh.fragmentShader = 'uniform sampler2D tGrass;\nvarying vec2 vCW;\n' + sh.fragmentShader.replace('#include <map_fragment>', `
        vec3 dirtC = texture2D( map, vCW / 40.0 ).rgb;
        dirtC = mix( vec3( dot( dirtC, vec3( 0.333 ) ) ), dirtC, 0.45 ); // Lahore dust is khaki-grey, not orange
        vec3 grassC = texture2D( tGrass, vCW / 6.0 ).rgb * vec3( 0.85, 0.95, 0.7 );
        float n = sin( vCW.x * 0.013 + sin( vCW.y * 0.011 ) * 2.0 ) * sin( vCW.y * 0.017 + 1.3 );
        diffuseColor.rgb *= mix( dirtC, grassC, smoothstep( 0.15, 0.6, n ) * 0.55 );`);
    }, 'cityground');
    const mesh = new THREE.Mesh(g, m);
    mesh.position.set((b.x0 + b.x1) / 2, 0, (b.z0 + b.z1) / 2);
    mesh.receiveShadow = true;
    this.group.add(mesh);
  }

  // ---------------------------------------------------------------- parks, water, pitches, parking, plazas
  _areas() {
    const grass = tex('/assets/textures/grass_ground.jpg'), asphalt = tex('/assets/textures/asphalt_diff.jpg'), concrete = tex('/assets/textures/concrete.jpg');
    const world = (t, s) => bend(new THREE.MeshLambertMaterial({ ...t, side: THREE.DoubleSide }), (sh) => {
      sh.vertexShader = 'varying vec2 vCW;\n' + sh.vertexShader.replace('#include <begin_vertex>', '#include <begin_vertex>\n vCW = (modelMatrix * vec4(position, 1.0)).xz;');
      sh.fragmentShader = 'varying vec2 vCW;\n' + sh.fragmentShader.replace('#include <map_fragment>', `diffuseColor.rgb *= texture2D( map, vCW / ${s.toFixed(1)} ).rgb;`);
    }, 'cityarea' + s);
    const MAT = {
      park: world({ color: 0x9fc27a, map: grass }, 5), pitch: world({ color: 0x88c06a, map: grass }, 4), wood: world({ color: 0x7f9a5c, map: grass }, 6),
      scrub: world({ color: 0xc8b98a, map: grass }, 7), farm: world({ color: 0xa8a070, map: grass }, 9), graveyard: world({ color: 0xc2b08c, map: grass }, 7),
      parking: world({ color: 0x9a9a9c, map: asphalt }, 4), commercial: world({ color: 0xd9d3c6, map: concrete }, 3),
      water: this.world.waterMat?.() || new THREE.MeshStandardMaterial({ color: 0x30403a, roughness: 0.08 }),
    };
    const Y = { water: 0.03, park: 0.02, wood: 0.02, scrub: 0.015, farm: 0.012, graveyard: 0.015, pitch: 0.025, parking: 0.03, commercial: 0.028 };
    const geos = {};
    this.water = [];
    for (const a of this.areas) {
      if (!MAT[a.k]) continue;
      const pts = [];
      for (let i = 0; i < a.pts.length; i += 2) pts.push(new THREE.Vector2(a.pts[i], -a.pts[i + 1]));
      if (pts.length < 3) continue;
      const g = new THREE.ShapeGeometry(new THREE.Shape(pts)).rotateX(-Math.PI / 2);
      g.translate(0, Y[a.k] || 0.02, 0);
      (geos[a.k] ||= []).push(g);
      if (a.k === 'water') this.water.push(a);
    }
    for (const [k, list] of Object.entries(geos)) {
      const m = new THREE.Mesh(mergeGeos(list), MAT[k]);
      m.receiveShadow = true;
      this.group.add(m);
    }
  }

  // ---------------------------------------------------------------- roads: asphalt ribbons with markings, medians
  _roads() {
    const pos = [], uv = [], att = [], idx = []; // att: width, class, distance to the nearest end (m)
    const med = [], medIdx = [];
    const ribbon = (pts, hw, y, P, U, A, I, cls, wide) => {
      const n = pts.length / 2;
      if (n < 2) return;
      let total = 0;
      const dist = [0];
      for (let i = 1; i < n; i++) dist.push((total += Math.hypot(pts[i * 2] - pts[i * 2 - 2], pts[i * 2 + 1] - pts[i * 2 - 1])));
      const base = P.length / 3;
      for (let i = 0; i < n; i++) {
        const xa = pts[Math.max(0, i - 1) * 2], za = pts[Math.max(0, i - 1) * 2 + 1], xb = pts[Math.min(n - 1, i + 1) * 2], zb = pts[Math.min(n - 1, i + 1) * 2 + 1];
        let dx = xb - xa, dz = zb - za;
        const l = Math.hypot(dx, dz) || 1;
        dx /= l; dz /= l;
        // miter: scale the offset by 1/cos(half angle), clamped
        let mx = -dz, mz = dx, k = 1;
        if (i > 0 && i < n - 1) {
          const ux = pts[i * 2] - pts[i * 2 - 2], uz = pts[i * 2 + 1] - pts[i * 2 - 1], ul = Math.hypot(ux, uz) || 1;
          const c = (-uz / ul) * mx + (ux / ul) * mz;
          k = Math.min(2.2, 1 / Math.max(0.45, c));
        }
        const x = pts[i * 2], z = pts[i * 2 + 1];
        P.push(x - mx * hw * k, y, z - mz * hw * k, x + mx * hw * k, y, z + mz * hw * k);
        U.push(0, dist[i], 1, dist[i]);
        if (A) { const e = Math.min(dist[i], total - dist[i]); A.push(hw * 2, cls, e, hw * 2, cls, e); }
        if (i) { const a = base + (i - 1) * 2; I.push(a, a + 2, a + 1, a + 1, a + 2, a + 3); }
      }
    };
    for (const r of this.roads) {
      const hw = r.w / 2;
      ribbon(r.pts, hw, ROAD_Y[r.c] ?? 0.05, pos, uv, att, idx, r.c);
      // dual carriageway boulevards: a raised median with an oleander hedge (not on mapped one-way halves)
      if ((r.c === 1 || r.c === 2) && !r.o && r.w >= 15) {
        ribbon(r.pts, 1.3, 0.2, med, [], null, medIdx);
        r.median = true;
      }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    g.setAttribute('aRoad', new THREE.Float32BufferAttribute(att, 3));
    g.setIndex(idx);
    g.setAttribute('normal', new THREE.Float32BufferAttribute(new Float32Array(pos.length).map((_, i) => (i % 3 === 1 ? 1 : 0)), 3)); // flat roads: normals up
    const asphalt = tex('/assets/textures/asphalt_diff.jpg');
    const mat = bend(new THREE.MeshStandardMaterial({ color: 0xc4c4c6, map: asphalt, roughness: 0.92, side: THREE.DoubleSide }), (sh) => {
      sh.vertexShader = 'attribute vec3 aRoad;\nvarying vec3 vRoad;\nvarying vec2 vRUv;\n' + sh.vertexShader.replace('#include <begin_vertex>', '#include <begin_vertex>\n vRoad = aRoad; vRUv = uv;');
      sh.fragmentShader = 'varying vec3 vRoad;\nvarying vec2 vRUv;\n' + sh.fragmentShader.replace('#include <map_fragment>', `
        float W = vRoad.x, cls = vRoad.y, endD = vRoad.z;
        float across = vRUv.x * W, along = vRUv.y;
        vec3 asph = texture2D( map, vec2( across, along ) / 4.0 ).rgb;
        diffuseColor.rgb *= asph;
        // markings fade out near the ends of a way (junctions)
        float mk = smoothstep( 6.0, 12.0, endD ) * step( cls, 5.5 );
        float line = 0.0;
        // edge lines on the bigger roads
        if ( cls < 3.5 ) line = max( line, step( abs( across - 0.45 ), 0.08 ) + step( abs( across - ( W - 0.45 ) ), 0.08 ) );
        // dashed centre line (3 m dash, 6 m gap) on two-way roads wide enough
        if ( W >= 7.5 ) line = max( line, step( abs( across - W * 0.5 ), 0.07 ) * step( fract( along / 9.0 ), 0.33 ) );
        diffuseColor.rgb = mix( diffuseColor.rgb, vec3( 0.92, 0.92, 0.88 ), clamp( line, 0.0, 1.0 ) * mk * 0.85 );`);
    }, 'cityroad');
    const m = new THREE.Mesh(g, mat);
    m.receiveShadow = true;
    this.group.add(m);
    if (med.length) {
      const mg = new THREE.BufferGeometry();
      mg.setAttribute('position', new THREE.Float32BufferAttribute(med, 3));
      mg.setIndex(medIdx);
      mg.setAttribute('normal', new THREE.Float32BufferAttribute(new Float32Array(med.length).map((_, i) => (i % 3 === 1 ? 1 : 0)), 3));
      const mm = new THREE.Mesh(mg, bend(new THREE.MeshLambertMaterial({ color: 0x8b9a6a, side: THREE.DoubleSide }), null, 'citymedian'));
      this.group.add(mm);
    }
  }

  // ---------------------------------------------------------------- buildings: extruded footprints, DHA facades
  _buildings() {
    const tiles = new Map();
    const PAL = [0xf1ede4, 0xe9e3d6, 0xdcd6ca, 0xf4f1ea, 0xd7cfc0, 0xc9c3b8, 0xe6dccb, 0xbfb6a8, 0xd9d9d6, 0xeae6df];
    const c = new THREE.Color();
    for (const b of this.blds) {
      const pts = b.pts, n = pts.length / 2;
      if (n < 3) continue;
      let cx = 0, cz = 0, area = 0;
      for (let i = 0; i < n; i++) {
        const j = (i + 1) % n;
        area += pts[i * 2] * pts[j * 2 + 1] - pts[j * 2] * pts[i * 2 + 1];
        cx += pts[i * 2]; cz += pts[i * 2 + 1];
      }
      cx /= n; cz /= n;
      b.cx = cx; b.cz = cz;
      const ccw = area > 0; // in x/z (z south) — decides which side is outside
      const key = Math.floor(cx / TILE) + ',' + Math.floor(cz / TILE);
      let T = tiles.get(key);
      if (!T) tiles.set(key, (T = { pos: [], nor: [], uv: [], col: [], att: [], idx: [] }));
      const seed = hash(b.i * 1.37 + 0.5);
      c.setHex(b.t === 1 || b.t === 2 ? [0xd8d4cc, 0xbfc3c6, 0xe8e2d8, 0xc7b8a3][Math.floor(seed * 4)] : PAL[Math.floor(seed * PAL.length)]);
      const h = b.h || 7;
      // walls
      let per = 0;
      for (let i = 0; i < n; i++) {
        const j = (i + 1) % n;
        const ax = pts[i * 2], az = pts[i * 2 + 1], bx = pts[j * 2], bz = pts[j * 2 + 1];
        const L = Math.hypot(bx - ax, bz - az);
        if (L < 0.05) continue;
        let nx = (bz - az) / L, nz = -(bx - ax) / L;
        if (!ccw) (nx = -nx), (nz = -nz);
        const o = T.pos.length / 3;
        T.pos.push(ax, 0, az, bx, 0, bz, bx, h, bz, ax, h, az);
        for (let k = 0; k < 4; k++) T.nor.push(nx, 0, nz), T.col.push(c.r, c.g, c.b), T.att.push(0, h, seed);
        T.uv.push(per, 0, per + L, 0, per + L, h, per, h);
        T.idx.push(...(ccw ? [o, o + 2, o + 1, o, o + 3, o + 2] : [o, o + 1, o + 2, o, o + 2, o + 3]));
        per += L;
      }
      // roof (flat, concrete) + parapet lip handled in the shader
      const contour = [];
      for (let i = 0; i < n; i++) contour.push(new THREE.Vector2(pts[i * 2], pts[i * 2 + 1]));
      const tris = THREE.ShapeUtils.triangulateShape(contour, []);
      const o = T.pos.length / 3;
      for (let i = 0; i < n; i++) {
        T.pos.push(pts[i * 2], h, pts[i * 2 + 1]);
        T.nor.push(0, 1, 0);
        T.uv.push(pts[i * 2], pts[i * 2 + 1]);
        T.col.push(0.72, 0.71, 0.68);
        T.att.push(1, h, seed);
      }
      for (const t of tris) T.idx.push(o + t[0], o + t[2], o + t[1]);
      // the plot round a house: boundary wall with a steel gate on the street side, a front lawn
      if (b.t === 0 && h < 10 && Math.abs(area) / 2 > 60 && Math.abs(area) / 2 < 900) this._plot(T, b, pts, n, cx, cz, seed);
      // DHA roofs: a stair room (mumty) and a water tank on houses
      if (b.t === 0 && h < 10 && Math.abs(area) / 2 > 90) {
        const s = Math.sqrt(Math.abs(area) / 2);
        const mx = cx + (pts[0] - cx) * 0.35, mz = cz + (pts[1] - cz) * 0.35;
        box(T, mx, h, mz, Math.min(3.4, s * 0.25), 2.6, Math.min(3.0, s * 0.22), c, seed);
        const tx = cx + (pts[2] - cx) * 0.45, tz = cz + (pts[3] - cz) * 0.45;
        box(T, tx, h, tz, 1.3, 1.1, 1.3, new THREE.Color(0xf2f2ee), seed, 1);
      }
    }
    const mat = bend(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.85, side: THREE.DoubleSide }), (sh) => {
      sh.vertexShader = 'attribute vec3 aB;\nvarying vec3 vB;\nvarying vec2 vBUv;\n' + sh.vertexShader.replace('#include <begin_vertex>', '#include <begin_vertex>\n vB = aB; vBUv = uv;');
      sh.fragmentShader = 'varying vec3 vB;\nvarying vec2 vBUv;\nuniform float uNight;\n' + sh.fragmentShader
        .replace('#include <color_fragment>', `#include <color_fragment>
          float isRoof = vB.x, H = vB.y, seed = vB.z;
          float u = vBUv.x, v = vBUv.y;
          float win = 0.0, glass = 0.0;
          if ( isRoof < 0.5 ) {
            float fh = 3.3, fy = mod( v, fh );
            float bay = mix( 3.2, 5.2, fract( seed * 7.1 ) ), fu = fract( u / bay );
            float wy = step( 0.95, fy ) * step( fy, 2.55 ) * step( v, H - 1.0 );
            float wx = step( 0.16, fu ) * step( fu, 0.84 );
            // ground floor: fewer, bigger openings; some bays are blank walls
            float blank = step( 0.72, fract( floor( u / bay ) * 0.618 + seed ) );
            glass = wy * wx * ( 1.0 - blank );
            // accents common on modern DHA fronts: charcoal panels, timber cladding or sandstone tiles, by house
            float sty = fract( seed * 13.7 );
            vec3 accent = sty < 0.4 ? vec3( 0.22, 0.22, 0.23 ) : sty < 0.7 ? vec3( 0.42, 0.27, 0.16 ) : vec3( 0.66, 0.56, 0.42 );
            float clad = step( 0.3, seed ) * step( fract( u / ( bay * 3.0 ) + seed ), 0.26 );
            diffuseColor.rgb = mix( diffuseColor.rgb, accent, clad * 0.9 );
            // floor slab edges projecting past the walls (a dark line at each floor) and a deeper first-floor slab
            float slab = step( abs( fy - 3.2 ), 0.12 ) * step( 3.0, v ) * step( v, H - 0.5 );
            diffuseColor.rgb *= 1.0 - 0.25 * slab;
            // parapet coping and a plinth
            diffuseColor.rgb *= 1.0 - 0.18 * step( H - 0.12, v ) - 0.22 * step( v, 0.45 );
            diffuseColor.rgb = mix( diffuseColor.rgb, vec3( 0.07, 0.09, 0.11 ), glass );
          } else {
            float spot = fract( sin( dot( floor( vBUv * 0.7 ), vec2( 12.9, 78.2 ) ) ) * 43758.5 );
            diffuseColor.rgb *= 0.92 + 0.08 * spot;
          }`)
        .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\n roughnessFactor = mix( roughnessFactor, 0.12, glass );')
        .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
          float lit = step( 0.55, fract( sin( dot( floor( vec2( vBUv.x / 4.0, vBUv.y / 3.3 ) ) + seed * 31.0, vec2( 12.9, 78.2 ) ) ) * 43758.5 ) );
          totalEmissiveRadiance += vec3( 1.0, 0.78, 0.5 ) * glass * lit * uNight * 0.9;`);
      sh.uniforms.uNight = this.nightU;
    }, 'citybld');
    this.nightU = { value: 0 };
    mat.userData.night = this.nightU;
    this.bldMat = mat;
    for (const T of tiles.values()) {
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(T.pos, 3));
      g.setAttribute('normal', new THREE.Float32BufferAttribute(T.nor, 3));
      g.setAttribute('uv', new THREE.Float32BufferAttribute(T.uv, 2));
      g.setAttribute('color', new THREE.Float32BufferAttribute(T.col, 3));
      g.setAttribute('aB', new THREE.Float32BufferAttribute(T.att, 3));
      g.setIndex(T.idx);
      g.computeBoundingSphere();
      const m = new THREE.Mesh(g, mat);
      m.castShadow = m.receiveShadow = true;
      this.group.add(m);
    }
    this.group.userData.fxCast = true; // buildings cast sun shadows (postfx tagging)
  }
  // oriented box of the footprint, grown to a plot: 4.5 m on the side facing the nearest street (the front, with
  // the gate and a lawn), 1.2 m elsewhere, never onto a road. The plot replaces the house in the collision grid.
  _plot(T, b, pts, n, cx, cz, seed) {
    let best = 0, ang = 0;
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n, L = Math.hypot(pts[j * 2] - pts[i * 2], pts[j * 2 + 1] - pts[i * 2 + 1]);
      if (L > best) (best = L), (ang = Math.atan2(pts[j * 2 + 1] - pts[i * 2 + 1], pts[j * 2] - pts[i * 2]));
    }
    const ux = Math.cos(ang), uz = Math.sin(ang), vx = -uz, vz = ux;
    let a0 = 1e9, a1 = -1e9, b0 = 1e9, b1 = -1e9;
    for (let i = 0; i < n; i++) {
      const dx = pts[i * 2] - cx, dz = pts[i * 2 + 1] - cz, a = dx * ux + dz * uz, bb = dx * vx + dz * vz;
      (a0 = Math.min(a0, a)), (a1 = Math.max(a1, a)), (b0 = Math.min(b0, bb)), (b1 = Math.max(b1, bb));
    }
    // which of the four sides looks onto a street
    const sides = [[ux, uz, a1], [-ux, -uz, -a0], [vx, vz, b1], [-vx, -vz, -b0]];
    let front = -1, fd = 1e9;
    for (let k = 0; k < 4; k++) {
      const [dx, dz, e] = sides[k];
      for (let d = e + 2; d < e + 22; d += 2) {
        if (this._onRoad(cx + dx * d, cz + dz * d, 0)) { if (d - e < fd) (fd = d - e), (front = k); break; }
      }
    }
    const grow = [1.2, 1.2, 1.2, 1.2];
    if (front >= 0) grow[front] = Math.max(1.2, Math.min(4.5, fd - 1.5));
    a1 += grow[0]; a0 -= grow[1]; b1 += grow[2]; b0 -= grow[3];
    const P = (a, bb) => [cx + ux * a + vx * bb, cz + uz * a + vz * bb];
    const corners = [P(a0, b0), P(a1, b0), P(a1, b1), P(a0, b1)];
    b.plot = corners.flat(); // collision: the whole plot is solid
    const wall = WALL_COL[Math.floor(seed * 97) % WALL_COL.length], gateC = new THREE.Color(0x26282b), lawn = new THREE.Color(0x6f8f45);
    // lawn under everything (the house stands on it)
    quad(T, corners, 0.035, lawn);
    // walls: 2.1 m, with a 4 m gate in the middle of the front side
    const edges = [[corners[0], corners[1], 3], [corners[1], corners[2], 0], [corners[2], corners[3], 2], [corners[3], corners[0], 1]];
    for (const [p0, p1, side] of edges) {
      const L = Math.hypot(p1[0] - p0[0], p1[1] - p0[1]);
      if (side === front && L > 7) {
        const g0 = (L - 4) / 2 / L, g1 = (L + 4) / 2 / L;
        const m0 = [p0[0] + (p1[0] - p0[0]) * g0, p0[1] + (p1[1] - p0[1]) * g0], m1 = [p0[0] + (p1[0] - p0[0]) * g1, p0[1] + (p1[1] - p0[1]) * g1];
        wallSeg(T, p0, m0, 2.1, 0.22, wall, seed);
        wallSeg(T, m1, p1, 2.1, 0.22, wall, seed);
        wallSeg(T, m0, m1, 1.95, 0.07, gateC, seed);
      } else wallSeg(T, p0, p1, 2.1, 0.22, wall, seed);
    }
  }
  setNight(n) {
    this.nightU.value = n;
  }

  // ---------------------------------------------------------------- collisions: buildings + water, 25 m grid
  _grid() {
    const C = (this.cell = 25);
    this.cells = new Map();
    const put = (obj, pts) => {
      let x0 = 1e9, x1 = -1e9, z0 = 1e9, z1 = -1e9;
      for (let i = 0; i < pts.length; i += 2) (x0 = Math.min(x0, pts[i])), (x1 = Math.max(x1, pts[i])), (z0 = Math.min(z0, pts[i + 1])), (z1 = Math.max(z1, pts[i + 1]));
      obj.bb = [x0, z0, x1, z1];
      for (let gx = Math.floor(x0 / C); gx <= Math.floor(x1 / C); gx++)
        for (let gz = Math.floor(z0 / C); gz <= Math.floor(z1 / C); gz++) {
          const k = gx * 100003 + gz;
          let l = this.cells.get(k);
          if (!l) this.cells.set(k, (l = []));
          l.push(obj);
        }
    };
    for (const b of this.blds) put(b, b.plot || b.pts); // houses: the whole walled plot
    for (const a of this.water) put(a, a.pts);
  }
  /** can a car's corner be at (x, z)? (not inside a building or a lake; inside the map) */
  drivable(x, z) {
    const B = this.bounds;
    if (x < B.x0 - 900 || x > B.x1 + 900 || z < B.z0 - 900 || z > B.z1 + 900) return false;
    for (const c of this.roundaboutCentres || []) if (Math.hypot(x - c[0], z - c[1]) < c[2]) return false; // roundabout islands
    const l = this.cells.get(Math.floor(x / this.cell) * 100003 + Math.floor(z / this.cell));
    if (!l) return true;
    for (const o of l) {
      const bb = o.bb;
      if (x < bb[0] || x > bb[2] || z < bb[1] || z > bb[3]) continue;
      if (inPoly(o.plot || o.pts, x, z)) return false;
    }
    return true;
  }

  // ---------------------------------------------------------------- trees: street rows, boulevard hedges, parks
  _trees() {
    const tiles = new Map();
    const col = (x, z) => {
      const k = Math.floor(x / TILE) + ',' + Math.floor(z / TILE);
      let v = tiles.get(k);
      if (!v) tiles.set(k, (v = vegetation(this.world, { owned: [] })));
      return v;
    };
    const KINDS = ['neem', 'shisham', 'neem', 'euc', 'shisham', 'kikar'];
    let n = 0;
    const max = this.touch ? 6000 : 22000;
    const plant = (kind, x, z, s) => {
      if (n >= max || !this.drivable(x, z) || !this.drivable(x + 1.5, z) || !this.drivable(x - 1.5, z)) return;
      if (this._onRoad(x, z, 1.2)) return;
      col(x, z).tree(kind, x, z, s);
      n++;
    };
    for (const r of this.roads) {
      if (r.c > 5) continue;
      const step = r.c <= 3 ? 13 : 22, off = r.w / 2 + 2.4, pts = r.pts;
      let acc = (r.p[0] % 7) + 3;
      for (let i = 0; i + 3 < pts.length; i += 2) {
        const ax = pts[i], az = pts[i + 1], bx = pts[i + 2], bz = pts[i + 3], L = Math.hypot(bx - ax, bz - az);
        if (L < 0.1) continue;
        const nx = -(bz - az) / L, nz = (bx - ax) / L;
        for (let d = acc; d < L; d += step) {
          const x = ax + ((bx - ax) * d) / L, z = az + ((bz - az) * d) / L, h = hash(x * 0.13 + z * 0.71);
          const kind = r.c <= 2 ? (h < 0.5 ? 'euc' : 'shisham') : KINDS[Math.floor(h * KINDS.length)];
          plant(kind, x + nx * off, z + nz * off, 0.75 + h * 0.4);
          if (r.c <= 3 || h > 0.5) plant(kind, x - nx * off, z - nz * off, 0.75 + hash(h * 9) * 0.4);
          if (r.median) col(x, z).hedge(x, z, 1);
        }
        acc = (acc + L) % step;
      }
    }
    for (const a of this.areas) {
      if (a.k !== 'park' && a.k !== 'wood') continue;
      const [x0, z0, x1, z1] = bbox(a.pts);
      const gap = a.k === 'wood' ? 9 : 16;
      for (let x = x0 + gap / 2; x < x1; x += gap)
        for (let z = z0 + gap / 2; z < z1; z += gap) {
          const jx = x + (hash(x + z * 3) - 0.5) * gap * 0.8, jz = z + (hash(x * 7 - z) - 0.5) * gap * 0.8;
          if (inPoly(a.pts, jx, jz)) plant(KINDS[Math.floor(hash(jx * jz) * KINDS.length)], jx, jz, 0.8 + hash(jx) * 0.5);
        }
    }
    this.treeCount = n;
  }
  _onRoad(x, z, pad) {
    if (!this.roadCells) {
      this.roadCells = new Map();
      for (const r of this.roads) {
        if (r.c > 8) continue;
        const pts = r.pts;
        for (let i = 0; i + 3 < pts.length; i += 2) {
          const seg = [pts[i], pts[i + 1], pts[i + 2], pts[i + 3], r.w / 2];
          const x0 = Math.min(seg[0], seg[2]) - seg[4], x1 = Math.max(seg[0], seg[2]) + seg[4], z0 = Math.min(seg[1], seg[3]) - seg[4], z1 = Math.max(seg[1], seg[3]) + seg[4];
          for (let gx = Math.floor(x0 / 25); gx <= Math.floor(x1 / 25); gx++)
            for (let gz = Math.floor(z0 / 25); gz <= Math.floor(z1 / 25); gz++) {
              const k = gx * 100003 + gz;
              let l = this.roadCells.get(k);
              if (!l) this.roadCells.set(k, (l = []));
              l.push(seg);
            }
        }
      }
    }
    const l = this.roadCells.get(Math.floor(x / 25) * 100003 + Math.floor(z / 25));
    if (!l) return null;
    for (const s of l) if (segDist(x, z, s) < s[4] + pad) return s;
    return null;
  }

  // ---------------------------------------------------------------- queries for the HUD / spawn
  phaseAt(x, z) {
    for (const p of this.phases) if (inPoly(p.pts, x, z)) return p.name;
    return 'Lahore';
  }
  roadNameAt(x, z) {
    let best = null, bd = 30;
    for (const r of this.roads) {
      if (!r.n) continue;
      const pts = r.pts;
      if (Math.abs(pts[0] - x) > 3000 && Math.abs(pts[pts.length - 2] - x) > 3000) continue;
      for (let i = 0; i + 3 < pts.length; i += 2) {
        const d = segDist(x, z, [pts[i], pts[i + 1], pts[i + 2], pts[i + 3]]);
        if (d < bd) (bd = d), (best = r.n);
      }
    }
    return best;
  }
  /** a spot on a main road near (x, z): { x, z, yaw } (yaw: game convention, forward = (-sin, -cos)) */
  spawnNear(x, z) {
    let best = null, bd = 1e12;
    for (const r of this.roads) {
      if (r.c > 3) continue;
      const pts = r.pts;
      for (let i = 0; i + 3 < pts.length; i += 2) {
        const mx = (pts[i] + pts[i + 2]) / 2, mz = (pts[i + 1] + pts[i + 3]) / 2, d = (mx - x) ** 2 + (mz - z) ** 2;
        if (d < bd && Math.hypot(pts[i + 2] - pts[i], pts[i + 3] - pts[i + 1]) > 20) {
          bd = d;
          const dx = pts[i + 2] - pts[i], dz = pts[i + 3] - pts[i + 1];
          const off = r.median ? 4.5 : 0; // keep left of the median (drive on the left)
          const L = Math.hypot(dx, dz);
          best = { x: mx - (dz / L) * off * -1, z: mz + (dx / L) * off * -1, yaw: Math.atan2(-dx, -dz) };
        }
      }
    }
    return best || { x: 0, z: 0, yaw: 0 };
  }
}

// ---------------------------------------------------------------- helpers
function box(T, cx, y0, cz, w, h, d, c, seed, roofLike = 1) {
  const x0 = cx - w / 2, x1 = cx + w / 2, z0 = cz - d / 2, z1 = cz + d / 2, y1 = y0 + h;
  const faces = [
    [[x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1], [0, 0, 1]],
    [[x1, y0, z0], [x0, y0, z0], [x0, y1, z0], [x1, y1, z0], [0, 0, -1]],
    [[x1, y0, z1], [x1, y0, z0], [x1, y1, z0], [x1, y1, z1], [1, 0, 0]],
    [[x0, y0, z0], [x0, y0, z1], [x0, y1, z1], [x0, y1, z0], [-1, 0, 0]],
    [[x0, y1, z1], [x1, y1, z1], [x1, y1, z0], [x0, y1, z0], [0, 1, 0]],
  ];
  for (const [a, b, cc, dd, nrm] of faces) {
    const o = T.pos.length / 3;
    T.pos.push(...a, ...b, ...cc, ...dd);
    for (let k = 0; k < 4; k++) T.nor.push(...nrm), T.col.push(c.r, c.g, c.b), T.att.push(roofLike, 99, seed);
    T.uv.push(0, 0, 1, 0, 1, 1, 0, 1);
    T.idx.push(o, o + 1, o + 2, o, o + 2, o + 3);
  }
}
const WALL_COL = [0xe9e3d6, 0xd9d2c4, 0xc8c2b6, 0xf1ece2, 0xbdb3a3, 0xd3c4a8].map((h) => new THREE.Color(h));
function quad(T, c, y, col) {
  const o = T.pos.length / 3;
  for (const [x, z] of c) T.pos.push(x, y, z), T.nor.push(0, 1, 0), T.col.push(col.r, col.g, col.b), T.att.push(1, 99, 0.5), T.uv.push(x, z);
  T.idx.push(o, o + 1, o + 2, o, o + 2, o + 3);
}
// a straight wall segment of height h and thickness t from p0 to p1 (x, z), with a top
function wallSeg(T, p0, p1, h, t, col, seed) {
  const L = Math.hypot(p1[0] - p0[0], p1[1] - p0[1]);
  if (L < 0.1) return;
  const nx = -(p1[1] - p0[1]) / L * t / 2, nz = (p1[0] - p0[0]) / L * t / 2;
  const A = [p0[0] + nx, p0[1] + nz], B = [p1[0] + nx, p1[1] + nz], C = [p1[0] - nx, p1[1] - nz], D = [p0[0] - nx, p0[1] - nz];
  const face = (a, b, y0, y1, nrm) => {
    const o = T.pos.length / 3;
    T.pos.push(a[0], y0, a[1], b[0], y0, b[1], b[0], y1, b[1], a[0], y1, a[1]);
    for (let k = 0; k < 4; k++) T.nor.push(...nrm), T.col.push(col.r, col.g, col.b), T.att.push(1, 99, seed);
    T.uv.push(0, 0, 1, 0, 1, 1, 0, 1);
    T.idx.push(o, o + 1, o + 2, o, o + 2, o + 3);
  };
  const nl = Math.hypot(nx, nz) || 1;
  face(A, B, 0, h, [nx / nl, 0, nz / nl]);
  face(C, D, 0, h, [-nx / nl, 0, -nz / nl]);
  const o = T.pos.length / 3; // top
  for (const q of [A, B, C, D]) T.pos.push(q[0], h, q[1]), T.nor.push(0, 1, 0), T.col.push(col.r * 0.85, col.g * 0.85, col.b * 0.85), T.att.push(1, 99, seed), T.uv.push(0, 0);
  T.idx.push(o, o + 1, o + 2, o, o + 2, o + 3);
}
function inPoly(pts, x, z) {
  let inside = false;
  for (let i = 0, j = pts.length - 2; i < pts.length; j = i, i += 2) {
    const xi = pts[i], zi = pts[i + 1], xj = pts[j], zj = pts[j + 1];
    if (zi > z !== zj > z && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) inside = !inside;
  }
  return inside;
}
function bbox(pts) {
  let x0 = 1e9, x1 = -1e9, z0 = 1e9, z1 = -1e9;
  for (let i = 0; i < pts.length; i += 2) (x0 = Math.min(x0, pts[i])), (x1 = Math.max(x1, pts[i])), (z0 = Math.min(z0, pts[i + 1])), (z1 = Math.max(z1, pts[i + 1]));
  return [x0, z0, x1, z1];
}
function segDist(x, z, s) {
  const dx = s[2] - s[0], dz = s[3] - s[1], l2 = dx * dx + dz * dz;
  const t = l2 ? Math.max(0, Math.min(1, ((x - s[0]) * dx + (z - s[1]) * dz) / l2)) : 0;
  return Math.hypot(x - s[0] - dx * t, z - s[1] - dz * t);
}
function mergeGeos(list) {
  let nv = 0, ni = 0;
  for (const g of list) (nv += g.attributes.position.count), (ni += g.index ? g.index.count : g.attributes.position.count);
  const pos = new Float32Array(nv * 3), nor = new Float32Array(nv * 3), uv = new Float32Array(nv * 2), idx = new Uint32Array(ni);
  let ov = 0, oi = 0;
  for (const g of list) {
    pos.set(g.attributes.position.array, ov * 3);
    nor.set(g.attributes.normal.array, ov * 3);
    uv.set(g.attributes.uv.array, ov * 2);
    const ix = g.index ? g.index.array : Array.from({ length: g.attributes.position.count }, (_, i) => i);
    for (let i = 0; i < ix.length; i++) idx[oi + i] = ix[i] + ov;
    ov += g.attributes.position.count;
    oi += ix.length;
  }
  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  out.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
  out.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  out.setIndex(new THREE.BufferAttribute(idx, 1));
  return out;
}
