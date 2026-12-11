// "Curved world" vertex bend: the motorway is logically straight (simple physics & deterministic
// traffic), but every vertex ahead of the camera is pushed sideways/up by curve * distance².
// Changing the curve along the route creates bends and hills.
import * as THREE from 'three';

export const curveU = { value: new THREE.Vector2(0, 0) };

// Sky-matched fog: distant geometry fades into the sky's horizon colour *in its own direction* (e.g. warm
// toward a sunset, blue-grey away from it). World.js fills this 64x1 strip (display/sRGB values, by azimuth
// in three's equirect convention) from the loaded sky photo; until then it holds the flat fog colour.
const FOG_W = 64;
export const fogHorU = { value: new THREE.DataTexture(new Uint8Array(FOG_W * 4).fill(200), FOG_W, 1) };
export const fogRotU = { value: 0 }; // sky drift (fraction of a turn), keeps the fog strip aligned with the sky
{
  const t = fogHorU.value;
  t.wrapS = THREE.RepeatWrapping;
  t.magFilter = t.minFilter = THREE.LinearFilter;
  t.generateMipmaps = false;
  t.needsUpdate = true;
}
export function setFogHorizon(rgbBytes) {
  // rgbBytes: Uint8Array(FOG_W*3) or a single [r,g,b] (0..255)
  const d = fogHorU.value.image.data;
  for (let i = 0; i < FOG_W; i++) {
    const o = rgbBytes.length === 3 ? 0 : i * 3;
    d[i * 4] = rgbBytes[o];
    d[i * 4 + 1] = rgbBytes[o + 1];
    d[i * 4 + 2] = rgbBytes[o + 2];
    d[i * 4 + 3] = 255;
  }
  fogHorU.value.needsUpdate = true;
}
export const FOG_HORIZON_W = FOG_W;

const FOG_GLSL = /* glsl */ `
#ifdef USE_FOG
  #ifdef FOG_EXP2
    float fogFactor = 1.0 - exp( - fogDensity * fogDensity * vFogDepth * vFogDepth );
  #else
    float fogFactor = smoothstep( fogNear, fogFar, vFogDepth );
  #endif
  if ( fogFactor > 0.0 ) { // near fragments (most of the screen) skip the atan + lookup
    vec3 fogHor = texture2D( uFogHor, vec2( atan( vFogDirW.z, vFogDirW.x ) * 0.1591549 + 0.5 + uFogRot, 0.5 ) ).rgb;
    gl_FragColor.rgb = mix( gl_FragColor.rgb, fogHor, fogFactor );
  }
#endif
`;

const BEND_GLSL = /* glsl */ `
vec4 mvPosition = vec4( transformed, 1.0 );
#ifdef USE_BATCHING
  mvPosition = batchingMatrix * mvPosition;
#endif
#ifdef USE_INSTANCING
  mvPosition = instanceMatrix * mvPosition;
#endif
vec4 bWorld = modelMatrix * mvPosition;
#ifdef BEND_WORLDZ
  vWorldZ = bWorld.z;
#endif
float bDz = max( cameraPosition.z - bWorld.z, 0.0 );
bWorld.x += uCurve.x * bDz * bDz;
bWorld.y += uCurve.y * bDz * bDz;
vFogDirW = bWorld.xyz - cameraPosition;
mvPosition = viewMatrix * bWorld;
gl_Position = projectionMatrix * mvPosition;
`;

export function bend(mat, extra, key = '') {
  mat.onBeforeCompile = (sh) => {
    sh.uniforms.uCurve = curveU;
    sh.uniforms.uFogHor = fogHorU;
    sh.uniforms.uFogRot = fogRotU;
    sh.vertexShader = 'uniform vec2 uCurve;\nvarying vec3 vFogDirW;\n' + sh.vertexShader.replace('#include <project_vertex>', BEND_GLSL);
    sh.fragmentShader = 'uniform sampler2D uFogHor;\nuniform float uFogRot;\nvarying vec3 vFogDirW;\n' + sh.fragmentShader.replace('#include <fog_fragment>', FOG_GLSL);
    if (extra) extra(sh);
  };
  mat.customProgramCacheKey = () => 'bend' + key;
  return mat;
}

// Same bend on the CPU (for HTML name tags etc.)
export function bendPoint(v, camZ) {
  const dz = Math.max(camZ - v.z, 0);
  v.x += curveU.value.x * dz * dz;
  v.y += curveU.value.y * dz * dz;
  return v;
}

// Shared uniforms for custom point shaders (particles / light glows)
export const PU = {
  uScale: { value: 600 },
  fogColor: { value: new THREE.Color(0xffffff) },
  fogNear: { value: 100 },
  fogFar: { value: 1000 },
  uLight: { value: 1 }, // ambient brightness for lit (non-additive) particles like smoke & dust
};

const POINT_VS = /* glsl */ `
uniform vec2 uCurve;
uniform float uScale;
uniform float fogNear;
uniform float fogFar;
attribute vec4 acolor;
attribute float asize;
varying vec4 vColor;
varying float vFog;
void main() {
  vec4 wp = modelMatrix * vec4(position, 1.0);
  float dz = max(cameraPosition.z - wp.z, 0.0);
  wp.x += uCurve.x * dz * dz;
  wp.y += uCurve.y * dz * dz;
  vec4 mv = viewMatrix * wp;
  gl_Position = projectionMatrix * mv;
  gl_PointSize = min(asize * uScale / max(-mv.z, 0.2), 512.0);
  vColor = acolor;
  vFog = smoothstep(fogNear, fogFar, -mv.z);
}`;
const POINT_FS = /* glsl */ `
uniform vec3 fogColor;
uniform float uLight;
varying vec4 vColor;
varying float vFog;
void main() {
  vec2 c = gl_PointCoord - 0.5;
  float d = length(c) * 2.0;
  if (d > 1.0) discard;
  #ifdef ADDITIVE
    float a = pow(1.0 - d, 1.6);
    gl_FragColor = vec4(vColor.rgb, vColor.a * a * (1.0 - vFog * 0.85));
  #else
    float a = smoothstep(1.0, 0.35, d);
    gl_FragColor = vec4(mix(vColor.rgb * uLight, fogColor, vFog), vColor.a * a);
  #endif
}`;

export function pointMaterial(additive) {
  return new THREE.ShaderMaterial({
    uniforms: { uCurve: curveU, ...PU },
    vertexShader: POINT_VS,
    fragmentShader: POINT_FS,
    transparent: true,
    depthWrite: false,
    blending: additive ? THREE.AdditiveBlending : THREE.NormalBlending,
    defines: additive ? { ADDITIVE: 1 } : {},
  });
}
