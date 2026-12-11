// [scenery] Roadside grass: clumps of 3D blades on both verges near the camera (instanced crossed quads).
// Every clump is placed from a hash of its world cell, so it stays put while the mesh is recycled around the camera:
// slot (iz, j) covers world cell cz + BEHIND - iz along the road, where cz = floor(camera z / CELL).
// Colour by region (green Punjab plains -> dry straw in the Salt Range and on the Potohar), wind sway, none on the
// service-area pavement (rest gaps) or over the rivers (they are 7 m below the bridge).
import * as THREE from 'three';
import { bend } from './bend.js';

const CELL = 2.2; // m along the road per slot row
const ROWS = 110; // rows -> ~240 m of verge
const BEHIND = 12; // rows behind the camera (the rest ahead: forward is -z)
const PER = 28; // clumps per row (both sides together)

function bladeTexture() {
  const W = 256, H = 256, c = document.createElement('canvas');
  c.width = W;
  c.height = H;
  const g = c.getContext('2d');
  let seed = 11;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  for (let k = 0; k < 46; k++) {
    const x0 = W * (0.15 + rnd() * 0.7), h = H * (0.45 + rnd() * 0.55), lean = (rnd() - 0.5) * W * 0.35, w = 3 + rnd() * 5;
    const l = 0.55 + rnd() * 0.45;
    const grad = g.createLinearGradient(0, H, 0, H - h);
    grad.addColorStop(0, `rgba(${(88 * l) | 0},${(100 * l) | 0},${(48 * l) | 0},1)`);
    grad.addColorStop(1, `rgba(${(190 * l) | 0},${(205 * l) | 0},${(140 * l) | 0},1)`);
    g.fillStyle = grad;
    g.beginPath();
    g.moveTo(x0 - w, H);
    g.quadraticCurveTo(x0 + lean * 0.3, H - h * 0.55, x0 + lean, H - h);
    g.quadraticCurveTo(x0 + lean * 0.3 + w * 0.4, H - h * 0.55, x0 + w, H);
    g.closePath();
    g.fill();
  }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4;
  return t;
}

export class Grass {
  // rivers: THREE uniform { value: Vector2[] } (zStart, zEnd); rest: uniform { value: Vector2[] } (zMax, zMin)
  constructor(scene, { rivers, rest, touch }) {
    const rows = touch ? 60 : ROWS, per = touch ? 12 : PER;
    // one clump = two crossed quads, 1 m wide, 1 m tall (scaled per instance)
    const quad = (rot) => {
      const g = new THREE.PlaneGeometry(1, 1, 1, 2);
      g.translate(0, 0.5, 0);
      g.rotateY(rot);
      return g;
    };
    const geo = new THREE.BufferGeometry().copy(quad(0));
    const g2 = quad(Math.PI / 2);
    const merged = mergeTwo(geo, g2);
    const n = rows * per;
    const inst = new THREE.InstancedMesh(merged, null, n);
    const slot = new Float32Array(n * 2);
    for (let iz = 0, k = 0; iz < rows; iz++) for (let j = 0; j < per; j++, k++) (slot[k * 2] = iz), (slot[k * 2 + 1] = j);
    merged.setAttribute('aSlot', new THREE.InstancedBufferAttribute(slot, 2));
    const m = new THREE.Matrix4();
    for (let k = 0; k < n; k++) inst.setMatrixAt(k, m); // identity: the shader places every clump
    this.U = { uCamZ: { value: 0 }, uWind: { value: 0 }, uRiv: rivers, uRest: rest };
    const mat = new THREE.MeshLambertMaterial({ map: bladeTexture(), alphaTest: 0.45, side: THREE.DoubleSide });
    const U = this.U;
    bend(mat, (sh) => {
      Object.assign(sh.uniforms, U);
      sh.vertexShader = `attribute vec2 aSlot;
        uniform float uCamZ, uWind;
        uniform vec2 uRiv[${rivers.value.length}];
        uniform vec2 uRest[${rest.value.length}];
        varying vec3 vGrassTint;
        float gh( vec2 p ) { return fract( sin( dot( p, vec2( 127.1, 311.7 ) ) ) * 43758.5453 ); }
        ` + sh.vertexShader.replace('#include <begin_vertex>', `#include <begin_vertex>
        {
          float cz = floor( uCamZ / ${CELL.toFixed(2)} );
          float cellZ = cz + ${BEHIND.toFixed(1)} - aSlot.x;          // world cell (smaller = further ahead)
          // place the slot's clump inside its world cell: side, distance from the road, along-road jitter
          vec2 id = vec2( cellZ, aSlot.y );
          float h1 = gh( id ), h2 = gh( id + 17.3 ), h3 = gh( id + 41.9 ), h4 = gh( id + 73.1 );
          float side = aSlot.y < ${(per / 2).toFixed(1)} ? -1.0 : 1.0;
          float d = 19.6 + pow( h1, 1.6 ) * 46.0;                     // denser close to the road, out to ~66 m
          float wz = ( cellZ + h2 ) * ${CELL.toFixed(2)};
          float wx = side * d;
          float sc = ( 0.6 + h3 * 0.9 ) * ( 1.0 - 0.3 * smoothstep( 30.0, 66.0, d ) );
          // none over the rivers (beyond the deck) or on the service-area pavement (left side)
          for ( int k = 0; k < ${rivers.value.length}; k++ ) if ( wz < uRiv[k].x + 2.0 && wz > uRiv[k].y - 2.0 ) sc = 0.0;
          for ( int k = 0; k < ${rest.value.length}; k++ ) if ( side < 0.0 && uRest[k].x - uRest[k].y < 5000.0 && wz < uRest[k].x && wz > uRest[k].y && d < 110.0 ) sc = 0.0; // unused slots are (1e9, -1e9)
          float rot = h4 * 6.2832, cr = cos( rot ), sr = sin( rot );
          vec3 p = transformed * vec3( 1.0 + h2 * 0.8, 0.55 + h1 * 0.9, 1.0 + h2 * 0.8 ) * sc;
          p.xz = mat2( cr, -sr, sr, cr ) * p.xz;
          // wind: the blade tips sway (vertex height 0..1)
          float tip = transformed.y;
          p.x += sin( uWind * 1.7 + wz * 0.31 + wx * 0.07 ) * 0.09 * tip * sc;
          p.z += cos( uWind * 1.3 + wz * 0.23 ) * 0.05 * tip * sc;
          transformed = p + vec3( wx, -0.33, wz );
          // colour: green on the Punjab plains, dry straw in the Salt Range / Potohar (game km = -z / 100)
          float km = -wz / 100.0;
          float dry = smoothstep( 196.0, 206.0, km ) * ( 1.0 - smoothstep( 338.0, 350.0, km ) );
          vGrassTint = mix( vec3( 1.05, 1.12, 0.72 ), vec3( 1.45, 1.22, 0.74 ), dry ) * ( 0.85 + 0.35 * h3 );
        }`);
      sh.fragmentShader = 'varying vec3 vGrassTint;\n' + sh.fragmentShader.replace('#include <map_fragment>', '#include <map_fragment>\n diffuseColor.rgb *= vGrassTint;');
    }, 'grass');
    inst.material = mat;
    inst.frustumCulled = false;
    inst.receiveShadow = true;
    inst.userData.noShadowCast = true;
    scene.add(inst);
    this.mesh = inst;
  }
  update(camZ, t) {
    this.U.uCamZ.value = camZ;
    this.U.uWind.value = t;
  }
}

function mergeTwo(a, b) {
  const out = new THREE.BufferGeometry();
  for (const name of ['position', 'normal', 'uv']) {
    const A = a.attributes[name], B = b.attributes[name];
    const arr = new Float32Array(A.array.length + B.array.length);
    arr.set(A.array);
    arr.set(B.array, A.array.length);
    out.setAttribute(name, new THREE.BufferAttribute(arr, A.itemSize));
  }
  const ia = a.index.array, ib = b.index.array, off = a.attributes.position.count;
  out.setIndex([...ia, ...Array.from(ib, (v) => v + off)]);
  return out;
}
