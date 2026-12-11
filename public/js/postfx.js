// [render] Lean post-processing pipeline + sun shadows for the curved-world renderer.
//
//   scene --(MSAA, half-float HDR, depth texture)--> rtScene
//     -> half-res screen-space AO (reads the *bent* depth buffer, so it is automatically bend-correct)
//     -> bloom pyramid (soft-knee threshold on HDR, so lamps / brake lights / sun glints glow)
//     -> composite: AO, bloom, ACES (same curve three uses), per-weather filmic grade, vignette, dither
//     -> screen (or an LDR target + FXAA on the 'low' preset)
//
// The sky shader writes display-referred colour; it pre-inverts ACES (see skyInverse in world.js) so the
// composite pass can treat every pixel the same, including MSAA-resolved edges against the sky.
//
// Shadows: one sun shadow map that follows the camera in the *straight* (un-bent) world. The bend is a pure
// display transform applied after world-space shadow lookups, so the standard shadow maps stay correct.
//
// Quality presets: 'high' (MSAA 4x, AO, bloom, 2048 shadows), 'low' (no MSAA, FXAA, no AO, small shadows),
// 'min' (pipeline bypassed, plain renderer.render: safety net). downgrade() steps high -> low -> min.
import * as THREE from 'three';
import { FXAAShader } from 'three/addons/shaders/FXAAShader.js';
import { beamTexture } from './headlight.js'; // [integrate]

const VS = /* glsl */ `varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }`;

const ACES_GLSL = /* glsl */ `
const mat3 ACESIn = mat3(vec3(0.59719, 0.07600, 0.02840), vec3(0.35458, 0.90834, 0.13383), vec3(0.04823, 0.01566, 0.83777));
const mat3 ACESOut = mat3(vec3(1.60475, -0.10208, -0.00327), vec3(-0.53108, 1.10813, -0.07276), vec3(-0.07367, -0.00605, 1.07602));
vec3 rrtOdt(vec3 v) { vec3 a = v * (v + 0.0245786) - 0.000090537; vec3 b = v * (0.983729 * v + 0.4329510) + 0.238081; return a / b; }
vec3 acesTone(vec3 c, float exposure) { c *= exposure / 0.6; c = ACESIn * c; c = rrtOdt(c); c = ACESOut * c; return clamp(c, 0.0, 1.0); }
`;

const COMMON_FS = /* glsl */ `
float luma(vec3 c) { return dot(c, vec3(0.2126, 0.7152, 0.0722)); }
vec3 linToSrgb(vec3 c) { return mix(c * 12.92, 1.055 * pow(max(c, vec3(0.0)), vec3(1.0 / 2.4)) - 0.055, step(vec3(0.0031308), c)); }
vec3 san(vec3 c) { return (any(isnan(c)) || any(isinf(c))) ? vec3(0.0) : clamp(c, vec3(0.0), vec3(48.0)); }
float ign(vec2 p) { return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715)))); }
`;

function fsMat(frag, uniforms, defines) {
  return new THREE.ShaderMaterial({
    vertexShader: VS, fragmentShader: frag, uniforms, defines: defines || {},
    depthTest: false, depthWrite: false, toneMapped: false, blending: THREE.NoBlending,
  });
}

// per-weather filmic grade: contrast / saturation / white-balance tint (display-linear) / vignette / bloom
const GRADE = {
  day:    { contrast: 1.07, sat: 1.06, tint: [1.02, 1.0, 0.975], vig: 0.20, bloom: 0.25, th: 3.6, knee: 1.6, ao: 1.0, lift: 0.0 },
  sunset: { contrast: 1.09, sat: 1.10, tint: [1.03, 1.0, 0.95], vig: 0.26, bloom: 0.30, th: 2.8, knee: 1.4, ao: 0.8, lift: 0.0 },
  night:  { contrast: 1.07, sat: 1.04, tint: [0.96, 0.99, 1.06], vig: 0.34, bloom: 0.42, th: 1.8, /* [integrate] was 0.95: headlit surfaces bloomed */ knee: 0.6, ao: 0.7, lift: 0.004 },
  fog:    { contrast: 1.04, sat: 0.94, tint: [1.0, 1.0, 1.0], vig: 0.18, bloom: 0.26, th: 3.0, knee: 1.2, ao: 0.55, lift: 0.0 },
};

const AO_FS = /* glsl */ `
uniform sampler2D tDepth; uniform mat4 uInvProj; uniform vec2 uFull; uniform float uRadius, uProjScale;
varying vec2 vUv;
${COMMON_FS}
vec3 viewPos(vec2 uv) { float d = texture2D(tDepth, uv).x; vec4 p = uInvProj * vec4(uv * 2.0 - 1.0, d * 2.0 - 1.0, 1.0); return p.xyz / p.w; }
const float BAYER[16] = float[16](0.0, 8.0, 2.0, 10.0, 12.0, 4.0, 14.0, 6.0, 3.0, 11.0, 1.0, 9.0, 15.0, 7.0, 13.0, 5.0);
void main() {
  float d0 = texture2D(tDepth, vUv).x;
  if (d0 >= 0.99999) { gl_FragColor = vec4(1.0, 1.0, 0.0, 1.0); return; }
  vec2 px = 1.0 / uFull;
  vec3 P = viewPos(vUv);
  // normals from neighbours 2 px away: 1 px differences on a grazing road are mostly depth rounding noise
  vec3 Pr = viewPos(vUv + vec2(px.x * 2.0, 0.0)), Pl = viewPos(vUv - vec2(px.x * 2.0, 0.0));
  vec3 Pu = viewPos(vUv + vec2(0.0, px.y * 2.0)), Pd = viewPos(vUv - vec2(0.0, px.y * 2.0));
  vec3 dx = abs(Pr.z - P.z) < abs(P.z - Pl.z) ? Pr - P : P - Pl;
  vec3 dy = abs(Pu.z - P.z) < abs(P.z - Pd.z) ? Pu - P : P - Pd;
  vec3 N = cross(dx, dy);
  float nl = length(N);
  if (!(nl > 1e-9)) { gl_FragColor = vec4(1.0, -P.z * 0.01, 0.0, 1.0); return; }
  N /= nl;
  if (dot(N, P) > 0.0) N = -N;
  ivec2 ip = ivec2(gl_FragCoord.xy) & 3;
  float ang0 = BAYER[ip.y * 4 + ip.x] * 0.3926991;
  float dist = -P.z;
  float R = uRadius * (1.0 + dist * 0.004);
  float radPx = clamp(R * uProjScale / dist, 3.0, 56.0);
  float occ = 0.0;
  for (int i = 0; i < 12; i++) {
    float t = (float(i) + 0.5) / 12.0;
    float a = ang0 + float(i) * 2.399963;
    vec2 uv = vUv + vec2(cos(a), sin(a)) * (radPx * sqrt(t)) * px;
    vec3 v = viewPos(uv) - P;
    float vv = dot(v, v);
    float vn = dot(v, N) * inversesqrt(vv + 1e-5);
    // bias grows with distance (grazing angle): flat ground never occludes itself
    occ += max(0.0, vn - 0.12 - dist * 0.0025) * clamp(1.0 - vv / (R * R), 0.0, 1.0);
  }
  float fade = 1.0 - smoothstep(70.0, 190.0, dist);
  float ao = 1.0 - clamp(occ / 12.0 * 4.2, 0.0, 1.0) * fade;
  gl_FragColor = vec4(ao, dist * 0.01, 0.0, 1.0);
}`;

const BLUR_FS = /* glsl */ `
uniform sampler2D tAO; uniform vec2 uTexel; varying vec2 vUv;
void main() {
  vec2 c = texture2D(tAO, vUv).xy;
  float sum = 0.0, wsum = 0.0;
  for (int y = -2; y < 2; y++) for (int x = -2; x < 2; x++) {
    vec2 s = texture2D(tAO, vUv + vec2(float(x), float(y)) * uTexel).xy;
    float w = exp(-abs(s.y - c.y) / max(c.y, 0.02) * 40.0);
    sum += s.x * w; wsum += w;
  }
  gl_FragColor = vec4(sum / max(wsum, 1e-4), c.y, 0.0, 1.0);
}`;

const BRIGHT_FS = /* glsl */ `
uniform sampler2D tScene; uniform vec2 uTexel; uniform float uTh, uKnee, uExposure; varying vec2 vUv;
${COMMON_FS}
vec3 samp(vec2 o) {
  vec3 c = san(texture2D(tScene, vUv + o * uTexel).rgb) * uExposure;
  float l = luma(c);
  float soft = clamp(l - uTh + uKnee, 0.0, 2.0 * uKnee);
  soft = soft * soft / (4.0 * uKnee + 1e-4);
  return c * (max(soft, l - uTh) / max(l, 1e-4));
}
void main() {
  vec3 c = samp(vec2(-1.0, -1.0)) + samp(vec2(1.0, -1.0)) + samp(vec2(-1.0, 1.0)) + samp(vec2(1.0, 1.0));
  gl_FragColor = vec4(c * 0.25, 1.0);
}`;
const DOWN_FS = /* glsl */ `
uniform sampler2D tSrc; uniform vec2 uTexel; varying vec2 vUv;
void main() {
  vec3 c = texture2D(tSrc, vUv + uTexel * vec2(-1.0, -1.0)).rgb + texture2D(tSrc, vUv + uTexel * vec2(1.0, -1.0)).rgb
         + texture2D(tSrc, vUv + uTexel * vec2(-1.0, 1.0)).rgb + texture2D(tSrc, vUv + uTexel * vec2(1.0, 1.0)).rgb;
  c = c * 0.25 * 0.5 + texture2D(tSrc, vUv).rgb * 0.5;
  gl_FragColor = vec4(c, 1.0);
}`;
const UP_FS = /* glsl */ `
uniform sampler2D tSrc; uniform vec2 uTexel; uniform float uW; varying vec2 vUv;
void main() {
  vec3 c = texture2D(tSrc, vUv).rgb * 4.0;
  c += texture2D(tSrc, vUv + uTexel * vec2(-1.0, 0.0)).rgb * 2.0 + texture2D(tSrc, vUv + uTexel * vec2(1.0, 0.0)).rgb * 2.0;
  c += texture2D(tSrc, vUv + uTexel * vec2(0.0, -1.0)).rgb * 2.0 + texture2D(tSrc, vUv + uTexel * vec2(0.0, 1.0)).rgb * 2.0;
  c += texture2D(tSrc, vUv + uTexel * vec2(-1.0, -1.0)).rgb + texture2D(tSrc, vUv + uTexel * vec2(1.0, -1.0)).rgb
     + texture2D(tSrc, vUv + uTexel * vec2(-1.0, 1.0)).rgb + texture2D(tSrc, vUv + uTexel * vec2(1.0, 1.0)).rgb;
  gl_FragColor = vec4(c * (uW / 16.0), 1.0);
}`;

const COMP_FS = /* glsl */ `
uniform sampler2D tScene, tAO, tBloom; uniform float uExposure, uBloom, uAO, uVig, uContrast, uSat, uLift; uniform vec3 uTint; uniform vec2 uRes;
varying vec2 vUv;
${COMMON_FS}
${ACES_GLSL}
void main() {
  vec3 c = san(texture2D(tScene, vUv).rgb);
  #ifdef USE_AO
    c *= mix(1.0, texture2D(tAO, vUv).r, uAO);
  #endif
  vec3 bl = texture2D(tBloom, vUv).rgb;
  c += bl * uBloom / max(uExposure, 0.2);
  vec3 L = acesTone(c, uExposure) * uTint;
  vec3 v = linToSrgb(L);
  v = (v - 0.46) * uContrast + 0.46;
  v = mix(vec3(luma(v)), v, uSat);
  vec2 q = (vUv - 0.5) * vec2(uRes.x / uRes.y, 1.0);
  v *= 1.0 - uVig * smoothstep(0.35, 1.05, length(q) * 1.15);
  v += uLift * (1.0 - v);
  v += (ign(gl_FragCoord.xy) - 0.5) / 255.0;
  gl_FragColor = vec4(clamp(v, 0.0, 1.0), 1.0);
}`;

const NO_FOG = null;

export class PostFX {
  constructor(renderer, scene, camera, opts = {}) {
    this.renderer = renderer;
    this.scene = scene;
    this.camera = camera;
    this.touch = !!opts.touch;
    this.weather = 'day';
    this.g = { ...GRADE.day };
    this.target = { ...GRADE.day };
    this.size = new THREE.Vector2();
    this.quality = opts.quality || (this.touch ? 'low' : 'high');
    this.lastQ = null;
    this.geo = new THREE.BufferGeometry();
    this.geo.setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 0, 3, -1, 0, -1, 3, 0], 3));
    this.geo.setAttribute('uv', new THREE.Float32BufferAttribute([0, 0, 2, 0, 0, 2], 2));
    this.quad = new THREE.Mesh(this.geo, null);
    this.quad.frustumCulled = false;
    this.qScene = new THREE.Scene();
    this.qScene.add(this.quad);
    this.qCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
    this.u = { exposure: { value: 1 } };
    this._mats();
    this._shadowInit();
    // Placeholder light: the player's headlight SpotLight appears/disappears with each race, and any change of the
    // scene's light counts makes three recompile EVERY program. A zero-intensity stand-in keeps the count constant.
    this.dummySpot = new THREE.SpotLight(0xffffff, 0);
    this.dummySpot.map = beamTexture(); // [integrate] the player's headlight has a beam cookie: same NUM_SPOT_LIGHT_MAPS
    scene.add(this.dummySpot, this.dummySpot.target);
    this.frame = 0;
    this.aoOn = false;
    this.bad = 0;
    this.good = 0; // [integrate] steady windows at the cap (quality step-up)
  }

  // on = no player headlight in the scene (menu): keep the stand-in; off = the player's own SpotLight replaces it
  parkSpot(on) {
    if (on) { if (!this.dummySpot.parent) this.scene.add(this.dummySpot); }
    else this.scene.remove(this.dummySpot);
  }

  // ------------------------------------------------------------------ setup
  _mats() {
    const T = () => ({ value: null });
    this.uni = {
      depth: T(), scene: T(), ao: T(), bloom: T(), src: T(),
      invProj: { value: new THREE.Matrix4() }, full: { value: new THREE.Vector2() }, res: { value: new THREE.Vector2() },
      texel: { value: new THREE.Vector2() }, w: { value: 1 },
    };
    const U = this.uni;
    this.mAO = fsMat(AO_FS, { tDepth: U.depth, uInvProj: U.invProj, uFull: U.full, uRadius: { value: 1.25 }, uProjScale: { value: 500 } });
    this.mBlur = fsMat(BLUR_FS, { tAO: U.ao, uTexel: U.texel });
    this.mBright = fsMat(BRIGHT_FS, { tScene: U.scene, uTexel: U.texel, uTh: { value: 2 }, uKnee: { value: 1 }, uExposure: this.u.exposure });
    this.mDown = fsMat(DOWN_FS, { tSrc: U.src, uTexel: U.texel });
    this.mUp = fsMat(UP_FS, { tSrc: U.src, uTexel: U.texel, uW: U.w });
    this.mUp.blending = THREE.CustomBlending;
    this.mUp.blendSrc = THREE.OneFactor; this.mUp.blendDst = THREE.OneFactor; this.mUp.blendEquation = THREE.AddEquation;
    this.cu = {
      tScene: U.scene, tAO: U.ao, tBloom: U.bloom, uExposure: this.u.exposure, uBloom: { value: 0.3 }, uAO: { value: 0.8 }, uVig: { value: 0.2 },
      uContrast: { value: 1.05 }, uSat: { value: 1.05 }, uLift: { value: 0 }, uTint: { value: new THREE.Vector3(1, 1, 1) }, uRes: U.res,
    };
    this.mComp = fsMat(COMP_FS, this.cu, { USE_AO: 1 });
    this.mCompNoAO = fsMat(COMP_FS, this.cu, {});
    this.fxaaU = { tDiffuse: { value: null }, resolution: { value: new THREE.Vector2() } };
    this.mFxaa = new THREE.ShaderMaterial({ vertexShader: VS, fragmentShader: FXAAShader.fragmentShader, uniforms: this.fxaaU, depthTest: false, depthWrite: false, toneMapped: false });
  }

  _alloc() {
    const r = this.renderer;
    r.getDrawingBufferSize(this.size);
    const W = Math.max(2, this.size.x | 0), H = Math.max(2, this.size.y | 0);
    const q = this.quality;
    const key = `${W}x${H}:${q}`;
    if (key === this.lastQ) return;
    this.lastQ = key;
    this._free();
    this.uni.res.value.set(W, H);
    this.uni.full.value.set(W, H);
    if (q === 'min') return;
    const msaa = q === 'high' ? 4 : 0;
    const depth = new THREE.DepthTexture(W, H);
    depth.type = THREE.FloatType; // 32-bit float depth: 24-bit steps made the AO band the flat road (dark stripes across the lanes)
    depth.minFilter = depth.magFilter = THREE.NearestFilter;
    this.rtScene = new THREE.WebGLRenderTarget(W, H, { type: THREE.HalfFloatType, samples: msaa, depthTexture: depth, depthBuffer: true, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter });
    this.depthTex = depth;
    this.aoOn = q === 'high';
    const half = (w, h, type = THREE.HalfFloatType) => new THREE.WebGLRenderTarget(Math.max(1, w | 0), Math.max(1, h | 0), { type, depthBuffer: false, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter });
    if (this.aoOn) {
      this.rtAO = half(W / 2, H / 2);
      this.rtAO2 = half(W / 2, H / 2);
    }
    this.bloomN = q === 'high' ? 5 : 4;
    this.rtB = [];
    for (let i = 0; i < this.bloomN; i++) this.rtB.push(half(W / 2 ** (i + 1), H / 2 ** (i + 1)));
    if (q === 'low') this.rtLdr = new THREE.WebGLRenderTarget(W, H, { type: THREE.UnsignedByteType, depthBuffer: false, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter });
    this.fxaaU.resolution.value.set(1 / W, 1 / H);
    this.shadowSize(q === 'high' ? 2048 : 1024);
  }
  _free() {
    for (const t of [this.rtScene, this.rtAO, this.rtAO2, this.rtLdr, ...(this.rtB || [])]) t?.dispose();
    this.depthTex?.dispose();
    this.rtScene = this.rtAO = this.rtAO2 = this.rtLdr = this.depthTex = null;
    this.rtB = [];
  }

  setQuality(q) {
    if (q === this.quality) return;
    this.quality = q;
    this.shadowsOn = q !== 'min';
    if (q === 'min') this._free(), (this.lastQ = null);
  }
  // called every 4 s with the measured fps; two slow windows in a row step the quality down
  slow(fps) {
    // [integrate] the ratchet was one-way for the whole session, so one load spike (another app, a shader compile)
    // left a fast Mac on 'low'/'min' for good. After 5 steady windows (20 s) at the vsync cap, step back up once
    // more; a level that has failed twice is not retried.
    const order = ['min', 'low', 'high'], top = order.indexOf(this.topQ ||= this.quality);
    this.fails ||= {};
    if (fps >= 56) {
      this.bad = 0;
      const up = order[order.indexOf(this.quality) + 1];
      if (up && order.indexOf(up) <= top && (this.fails[up] || 0) < 2 && ++this.good >= 5) {
        this.good = 0;
        this.setQuality(up);
        console.info('[fx] quality ->', up);
      }
      return false;
    }
    this.good = 0;
    if (fps >= 42) { this.bad = 0; return false; }
    if (++this.bad < 2) return false;
    this.bad = 0;
    return this.downgrade();
  }
  downgrade() {
    const next = this.quality === 'high' ? 'low' : this.quality === 'low' ? 'min' : null;
    if (!next) return false;
    this.fails = this.fails || {};
    this.fails[this.quality] = (this.fails[this.quality] || 0) + 1; // [integrate]
    this.good = 0; // [integrate]
    this.setQuality(next);
    console.info('[fx] quality ->', next);
    return true;
  }

  setWeather(key) {
    this.weather = GRADE[key] ? key : 'day';
    Object.assign(this.target, GRADE[this.weather]);
  }

  // ------------------------------------------------------------------ shadows
  _shadowInit() {
    this.shadowsOn = true;
    this.sun = null;
    this._d = new THREE.Vector3();
    this._t = new THREE.Vector3();
    this._r = new THREE.Vector3();
    this._u = new THREE.Vector3();
    this._m = new THREE.Matrix4();
    this._forward = new THREE.Vector3();
  }
  // the directional light that casts the shadows (world.sun)
  bindSun(light) {
    this.sun = light;
    const sh = light.shadow;
    light.castShadow = true;
    sh.bias = -0.00035;
    sh.normalBias = 0.04;
    sh.radius = 2.2;
    const c = sh.camera;
    c.left = -42; c.right = 42; c.top = 58; c.bottom = -58; c.near = 1; c.far = 360;
    c.updateProjectionMatrix();
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    this.renderer.shadowMap.autoUpdate = false; // we refresh it once per frame (the cockpit mirror pass must not redo it)
    this.shadowSize(this.lastQ && this.quality !== 'high' ? 1024 : 2048);
  }
  shadowSize(n) {
    if (!this.sun) return;
    const sh = this.sun.shadow;
    if (sh.mapSize.x === n) return;
    sh.mapSize.set(n, n);
    // bigger texels need a bigger offset, or the road shadows itself inside the shadow box (a visible edge on 'low')
    const k = 2048 / n;
    sh.bias = -0.00035 * k;
    sh.normalBias = 0.04 * k;
    sh.map?.dispose();
    sh.map = null;
  }
  setShadowStrength(k) { this.sunShadowK = k; }
  // position the sun's shadow box around the camera, texel-snapped so shadows do not shimmer
  _shadowPlace() {
    const L = this.sun, cam = this.camera;
    const dir = this._d.copy(L.position).sub(L.target.position); // world.js keeps position = dir*100, target = origin
    const len = dir.length() || 1;
    dir.multiplyScalar(1 / len);
    const sh = L.shadow, c = sh.camera;
    const fwd = this._forward.set(0, 0, -1);
    const t = this._t.set(cam.position.x, 0, cam.position.z).addScaledVector(fwd, 30);
    // snap in light space
    this._u.set(0, 1, 0);
    const r = this._r.crossVectors(this._u, dir).normalize();
    const up = this._u.crossVectors(dir, r).normalize();
    const texW = (c.right - c.left) / sh.mapSize.x, texH = (c.top - c.bottom) / sh.mapSize.y;
    const a = Math.round(t.dot(r) / texW) * texW, b = Math.round(t.dot(up) / texH) * texH, d = t.dot(dir);
    t.copy(r).multiplyScalar(a).addScaledVector(up, b).addScaledVector(dir, d);
    L.target.position.copy(t);
    L.position.copy(t).addScaledVector(dir, 180);
    L.target.updateMatrixWorld();
    L.updateMatrixWorld();
    this._saved = { dir, len };
  }
  _shadowRestore() {
    const L = this.sun, s = this._saved;
    L.target.position.set(0, 0, 0);
    L.position.copy(s.dir).multiplyScalar(s.len);
    L.target.updateMatrixWorld();
  }

  // ------------------------------------------------------------------ render
  _pass(mat, target) {
    this.quad.material = mat;
    this.renderer.setRenderTarget(target);
    this.renderer.render(this.qScene, this.qCam);
  }

  render(dt, exposure) {
    const r = this.renderer, scene = this.scene, camera = this.camera;
    this.frame++;
    // shadows (once per frame, camera-following)
    const sunUp = this.sun && this.shadowsOn && this.sun.intensity > 0.05 && this.sun.position.y > 2;
    // never toggle castShadow (it changes the light hash and recompiles every program): fade the shadow out instead
    if (this.sun) this.sun.shadow.intensity = sunUp ? (this.sunShadowK ?? 1) : 0;
    let placed = false;
    if (sunUp) { this._shadowPlace(); placed = true; r.shadowMap.needsUpdate = true; }
    this.u.exposure.value = exposure ?? r.toneMappingExposure;
    if (this.quality === 'min') {
      r.setRenderTarget(null);
      r.render(scene, camera);
      if (placed) this._shadowRestore();
      return;
    }
    this._alloc();
    // grade smoothing
    const k = Math.min(1, dt * 1.5), g = this.g, tg = this.target;
    for (const key of ['contrast', 'sat', 'vig', 'bloom', 'th', 'knee', 'ao', 'lift']) g[key] += (tg[key] - g[key]) * k;
    for (let i = 0; i < 3; i++) g.tint[i] += (tg.tint[i] - g.tint[i]) * k;
    const cu = this.cu;
    cu.uBloom.value = g.bloom; cu.uAO.value = g.ao; cu.uVig.value = g.vig; cu.uContrast.value = g.contrast; cu.uSat.value = g.sat; cu.uLift.value = g.lift;
    cu.uTint.value.set(g.tint[0], g.tint[1], g.tint[2]);

    const U = this.uni, W = this.size.x, H = this.size.y;
    // 1. scene -> HDR target
    r.setRenderTarget(this.rtScene);
    r.clear();
    r.render(scene, camera);
    U.scene.value = this.rtScene.texture;
    // 2. AO (half res)
    if (this.aoOn) {
      U.depth.value = this.rtScene.depthTexture;
      U.invProj.value.copy(camera.projectionMatrixInverse);
      this.mAO.uniforms.uProjScale.value = camera.projectionMatrix.elements[5] * 0.5 * H;
      this._pass(this.mAO, this.rtAO);
      U.ao.value = this.rtAO.texture;
      U.texel.value.set(2 / W, 2 / H);
      this._pass(this.mBlur, this.rtAO2);
      U.ao.value = this.rtAO2.texture;
    }
    // 3. bloom pyramid
    const B = this.rtB, n = this.bloomN;
    this.mBright.uniforms.uTh.value = g.th;
    this.mBright.uniforms.uKnee.value = g.knee;
    U.texel.value.set(1 / W, 1 / H);
    this._pass(this.mBright, B[0]);
    for (let i = 1; i < n; i++) {
      U.src.value = B[i - 1].texture;
      U.texel.value.set(1 / B[i - 1].width, 1 / B[i - 1].height);
      this._pass(this.mDown, B[i]);
    }
    for (let i = n - 1; i > 0; i--) {
      U.src.value = B[i].texture;
      U.texel.value.set(1 / B[i].width, 1 / B[i].height);
      U.w.value = 1;
      r.autoClear = false;
      this._pass(this.mUp, B[i - 1]);
      r.autoClear = true;
    }
    U.bloom.value = B[0].texture;
    // 4. composite
    const comp = this.aoOn ? this.mComp : this.mCompNoAO;
    if (this.rtLdr) {
      this._pass(comp, this.rtLdr);
      this.fxaaU.tDiffuse.value = this.rtLdr.texture;
      this._pass(this.mFxaa, null);
    } else this._pass(comp, null);
    if (placed) this._shadowRestore();
  }

  // compile every pipeline shader up front (called during the menu so the first frame does not hitch)
  async warm() {
    try {
      this._alloc();
      for (const m of [this.mAO, this.mBlur, this.mBright, this.mDown, this.mUp, this.mComp, this.mCompNoAO, this.mFxaa]) {
        this.quad.material = m;
        await this.renderer.compileAsync(this.quad, this.qCam, this.qScene);
      }
    } catch (e) { console.warn('[fx] warm failed', e?.message || e); }
  }
}

// ---------------------------------------------------------------------------------------------------------
// Shadow tagging. Tag(object) walks a freshly attached subtree once, before it is first rendered:
// lit meshes receive shadows; meshes under a root with userData.fxCast cast them.
const LIT = (m) => m && (m.isMeshLambertMaterial || m.isMeshStandardMaterial || m.isMeshPhongMaterial || m.isMeshPhysicalMaterial);
function underCast(o) {
  for (let p = o; p; p = p.parent) if (p.userData && p.userData.fxCast) return true;
  return false;
}
function inScene(o) {
  for (let p = o; p; p = p.parent) if (p.isScene) return true;
  return false;
}
function tagMesh(o) {
  if (!o.isMesh || o.userData.fxTagged) return;
  o.userData.fxTagged = true;
  const m = Array.isArray(o.material) ? o.material[0] : o.material;
  // MSAA + alpha-to-coverage turns hard alpha-tested edges (leaves, fences, rails) into smooth ones
  for (const mm of Array.isArray(o.material) ? o.material : [o.material]) if (mm && mm.alphaTest > 0 && !mm.isShaderMaterial && !mm.transparent) mm.alphaToCoverage = true;
  if (!m || m.isShaderMaterial && !m.lights) return;
  if (LIT(m) && !o.userData.noShadowRecv) o.receiveShadow = true;
  if (underCast(o) && !m.transparent && !o.userData.noShadowCast && o.renderOrder >= 0) o.castShadow = true;
}
export function tagShadows(root) {
  root.traverse(tagMesh);
}
export function markCaster(root) {
  root.userData.fxCast = true;
}
let _hooked = false;
// patch Object3D.add once: any subtree attached to a Scene gets tagged before its first render
export function installShadowTagging() {
  if (_hooked) return;
  _hooked = true;
  const add = THREE.Object3D.prototype.add;
  THREE.Object3D.prototype.add = function (...objs) {
    const res = add.apply(this, objs);
    if (inScene(this)) for (const o of objs) if (o && o.isObject3D) tagShadows(o);
    return res;
  };
}
