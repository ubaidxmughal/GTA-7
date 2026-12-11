// [sound] Sound: REAL RECORDED samples (CC0 / CC-BY / CC-BY-SA, see public/assets/CREDITS.md), lazy-loaded after the
// first user gesture, mixed with WebAudio:
//  - engine: per vehicle class a set of steady-rpm loops cut from real engine recordings (eng_<set>.m4a), all running in
//    sync and crossfaded + pitch-shifted (playbackRate) by rpm; an "on-load" and an "off-load" set are blended by throttle,
//    gear changes dip the level, Stage 1-3 tuning adds a driven exhaust layer (enginefx.js adds turbo / blow-off / pops)
//  - recorded horns, truck air horn, tyre squeal, crashes + glass, road roar + wind by speed, police siren, helicopter,
//    hooves / neigh / whip, dog, donkey, ambience (birds by day, crickets at night, distant traffic)
//  - passing traffic: a recorded engine loop + tyre roar per nearby car with Doppler, panning and distance filtering
// The physically-modelled AudioWorklet engine (engine-worklet.js / enginelib.js) and the synthesised horns / siren /
// noise beds are kept ONLY as a fallback if a sample file cannot be loaded or decoded.
import { engineKey, realRpm, ENGINES } from './enginelib.js';
import { ENGINE_SETS, SFX, LOOPS } from './audiomap.js'; // [sound]
const BASE = new URL('../assets/audio/', import.meta.url).href;
const SAMPLES = ['crash1', 'engine_start', 'amb_birds', 'amb_crickets', 'amb_traffic', 'amb_wind'];
const COARSE = typeof matchMedia !== 'undefined' && matchMedia('(pointer: coarse)').matches;
const clamp01 = (v) => Math.max(0, Math.min(1, v));
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const pick = (a) => a[(Math.random() * a.length) | 0];
const store = {
  get(k, d) { try { const v = localStorage.getItem(k); return v === null ? d : v; } catch (e) { return d; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch (e) { /* private mode */ } },
};

// [sound] vehicle model -> engine character.
//   on / off: sample set used under throttle / when coasting; idle / red: the real rpm range the game rpm (0.15..1) maps to;
//   pitch: extra playback-rate factor (smaller/bigger engine of the same family); bass: low-shelf dB; bright: low-pass factor;
//   gain: level trim; cruise: typical traffic rpm (0..1)
const C = (o) => Object.assign({ off: null, pitch: 1, bass: 0, bright: 1, gain: 1, cruise: 0.45 }, o);
const ECHAR = {
  mehran: C({ on: 'small', idle: 900, red: 5600, bass: -1, gain: 0.95 }),
  bolan: C({ on: 'small', idle: 900, red: 5400, pitch: 0.96, bass: 0, gain: 0.95 }),
  alto: C({ on: 'small', idle: 950, red: 6000, pitch: 1.1, bass: -3, bright: 1.15, gain: 0.9 }),
  cultus: C({ on: 'small', idle: 900, red: 6000, pitch: 1.04, bass: -1, bright: 1.1, gain: 0.95 }),
  corolla: C({ on: 'sport', off: 'sedan', idle: 800, red: 6200, pitch: 0.96, bass: 2, bright: 0.75, gain: 0.95 }),
  city: C({ on: 'sport', off: 'sedan', idle: 800, red: 6400, pitch: 1.0, bass: 1, bright: 0.8, gain: 0.9 }),
  civic: C({ on: 'sport', off: 'sedan', idle: 850, red: 7000, pitch: 1.0, bass: 1, bright: 1.05, gain: 1 }),
  police: C({ on: 'sport', off: 'sedan', idle: 850, red: 7000, bass: 1, gain: 1 }),
  landcruiser: C({ on: 'diesel', idle: 650, red: 4400, pitch: 0.8, bass: 5, bright: 0.8, gain: 1.1 }), // big V8 turbo-diesel: the 4-pot recording a third lower, more bass
  fortuner: C({ on: 'diesel', idle: 780, red: 4000, pitch: 0.95, bass: 2, gain: 1 }),
  hilux: C({ on: 'diesel', idle: 780, red: 4000, bass: 1, gain: 1 }),
  hiace: C({ on: 'diesel', idle: 800, red: 4000, pitch: 1.03, gain: 0.95 }),
  coach: C({ on: 'heavy', idle: 600, red: 2300, bass: 2, gain: 1.1, cruise: 0.55 }),
  truck: C({ on: 'heavy', idle: 600, red: 2300, pitch: 0.92, bass: 4, bright: 0.85, gain: 1.15, cruise: 0.55 }),
  tanker: C({ on: 'heavy', idle: 600, red: 2300, pitch: 0.9, bass: 4, bright: 0.8, gain: 1.15, cruise: 0.55 }),
  tractor: C({ on: 'diesel', idle: 650, red: 2600, pitch: 0.62, bass: 3, bright: 0.7, gain: 1, cruise: 0.6 }),
  bike70: C({ on: 'bike', idle: 1500, red: 8500, pitch: 1.0, bass: -4, bright: 1.1, gain: 0.8 }),
  bike1000: C({ on: 'sbike', idle: 1200, red: 11000, bass: -1, bright: 1.1, gain: 0.95 }),
};
const echar = (model, kind) => ECHAR[model] || (kind === 'bike70' ? ECHAR.bike70 : kind === 'bike1000' ? ECHAR.bike1000 : ECHAR.corolla);
// game rpm (0.15 idle .. ~1.05) -> real rpm for a character
const charRpm = (ch, rpm) => ch.idle + (ch.red - ch.idle) * clamp((rpm - 0.15) / 0.85, 0, 1.08);

// [sound] AAC codes the end of a loop and the (identical) audio just before its start separately, so after decoding they
// differ by a little codec noise -> a faint tick at every wrap. Crossfade the last few ms of each loop into the decoded copy of
// the audio that precedes loopStart (it was encoded right next to the loop start, so the wrap becomes seamless).
// regions: [[loopStart, loopEnd] ...] in seconds
export function mendLoops(buffer, regions) {
  const sr = buffer.sampleRate;
  for (let ch = 0; ch < buffer.numberOfChannels; ch++) {
    const d = buffer.getChannelData(ch);
    for (const [ls, le] of regions) {
      const i0 = Math.round(ls * sr), i1 = Math.round(le * sr);
      const M = Math.min(Math.round(0.006 * sr), i0, ((i1 - i0) / 4) | 0);
      for (let k = 0; k < M; k++) {
        const w = 0.5 - 0.5 * Math.cos((Math.PI * (k + 0.5)) / M);
        d[i1 - M + k] = d[i1 - M + k] * (1 - w) + d[i0 - M + k] * w;
      }
    }
  }
  return buffer;
}
const LOOP_REGIONS = {
  sfx: Object.values(SFX).filter((e) => e.length > 2).map((e) => [e[0] + e[2], e[0] + e[3]]),
  loops: Object.values(LOOPS).map((e) => [e[0], e[0] + e[1]]),
};
for (const k in ENGINE_SETS) LOOP_REGIONS[`eng_${k}`] = ENGINE_SETS[k].map((l) => [l[1], l[1] + l[2]]);

// [sound] one group of synchronised, looping engine samples (one sample set) crossfaded by rpm
class EngineGroup {
  constructor(ctx, buffer, set, dest) {
    this.ctx = ctx;
    this.out = ctx.createGain();
    this.out.gain.value = 0;
    this.out.connect(dest);
    this.v = [];
    const t = ctx.currentTime;
    for (const [rpm, ls, ld] of ENGINE_SETS[set]) {
      const src = ctx.createBufferSource();
      src.buffer = buffer;
      src.loop = true;
      src.loopStart = ls;
      src.loopEnd = ls + ld;
      const g = ctx.createGain();
      g.gain.value = 0;
      src.connect(g).connect(this.out);
      src.start(t, ls + Math.random() * ld * 0.9);
      this.v.push({ src, g, rpm, w: -1, r: -1 });
    }
  }
  // r = the real rpm we want to hear; equal-power crossfade between the two loops recorded either side of it
  update(r, t, tc = 0.035) {
    const v = this.v, n = v.length;
    let i = 0;
    while (i < n - 1 && v[i + 1].rpm <= r) i++;
    let x = 0;
    if (r > v[0].rpm && i < n - 1) x = clamp01(Math.log(r / v[i].rpm) / Math.log(v[i + 1].rpm / v[i].rpm));
    for (let k = 0; k < n; k++) {
      const w = k === i ? Math.cos(x * Math.PI * 0.5) : k === i + 1 ? Math.sin(x * Math.PI * 0.5) : 0;
      const q = v[k];
      if (Math.abs(w - q.w) > 0.002) { q.g.gain.setTargetAtTime(w, t, tc); q.w = w; }
      const rate = clamp(r / q.rpm, 0.35, 3.2);
      if (Math.abs(rate - q.r) > 0.0015) { q.src.playbackRate.setTargetAtTime(rate, t, tc); q.r = rate; }
    }
  }
  stop() {
    const t = this.ctx.currentTime;
    this.out.gain.setTargetAtTime(0, t, 0.05);
    for (const q of this.v) { try { q.src.stop(t + 0.3); } catch (e) { /* already stopped */ } }
    setTimeout(() => this.out.disconnect(), 500);
  }
}

export class Sound {
  constructor() {
    this.ctx = null;
    this.muted = store.get('m2-muted', '0') === '1';
    const v = parseFloat(store.get('m2-vol', '0.85'));
    this.volume = Number.isFinite(v) ? clamp01(v) : 0.85;
    this.hornOn = false;
    this.buf = {};
    this.spr = {}; // [sound] decoded sprite files (sfx, loops, eng_<set>)
    this._sp = {}; // [sound] sprite load promises
    this.cabin = 0; // 0 outside .. 1 inside (first-person view): muffles the world, thins the wind
    this.scene = { weather: 'day', speed: 0, active: false };
    this.tv = []; // doppler voices for passing traffic
    this.model = 'corolla';
    this.startT = -9;
    this.samplesOn = false; // [sound] true once the recorded engine is playing (enginefx.js drops its synth exhaust)
  }

  _gainNow() { return this.muted ? 0 : this.volume; }

  init() {
    if (this.ctx) {
      if (this.ctx.state === 'suspended') this.ctx.resume();
      return;
    }
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    const c = (this.ctx = new AC());
    if (c.state === 'suspended') c.resume();
    this.master = c.createGain();
    this.master.gain.value = this._gainNow();
    // [sound] glue compressor, then a fast brick-wall-ish limiter and a little headroom: never clips
    const comp = c.createDynamicsCompressor();
    comp.threshold.value = -18;
    comp.knee.value = 12;
    comp.ratio.value = 3;
    comp.attack.value = 0.005;
    comp.release.value = 0.25;
    const lim = c.createDynamicsCompressor();
    lim.threshold.value = -4;
    lim.knee.value = 0;
    lim.ratio.value = 20;
    lim.attack.value = 0.001;
    lim.release.value = 0.12;
    this.out = c.createGain();
    this.out.gain.value = 0.89;
    this.master.connect(comp).connect(lim).connect(this.out).connect(c.destination);
    // "world" bus: tyres, wind, ambience, traffic, other people's horns/sirens -> cabin filter (muffled inside the car)
    this.world = c.createGain();
    this.cabinLP = c.createBiquadFilter();
    this.cabinLP.type = 'lowpass';
    this.cabinLP.frequency.value = 20000;
    this.cabinLP.Q.value = 0.5;
    this.world.connect(this.cabinLP).connect(this.master);

    const len = c.sampleRate * 2;
    this.noise = c.createBuffer(1, len, c.sampleRate);
    const d = this.noise.getChannelData(0);
    let b0 = 0;
    for (let i = 0; i < len; i++) { const w = Math.random() * 2 - 1; b0 = 0.985 * b0 + 0.015 * w; d[i] = w * 0.8 + b0 * 3; } // slightly warm noise
    for (let i = 0; i < len; i++) d[i] = Math.max(-1, Math.min(1, d[i]));

    // synthesised beds: only heard if loops.m4a fails to load ([sound] fallback)
    this.wind = this._loop('bandpass', 700, 0.5);
    this.tyre = this._loop('bandpass', 260, 0.6);
    this.tyreHiss = this._loop('highpass', 2600, 0.7);
    this.screech = this._loop('bandpass', 2300, 9);
    this.scrapeN = this._loop('highpass', 1800, 1);
    this.rumble = this._loop('lowpass', 160, 1);
    this._screechSquealInit();
    this._hornInit();

    this._engineChain();
    this._loadSamples();
    this._sprite('sfx');
    this._sprite('loops').then((b) => b && this._loopsInit(b));
    // [sound] traffic engine sets: fetch + decode a few seconds after start so nothing loads mid-drive
    setTimeout(() => { for (const k of ['sedan', 'sport', 'small', 'diesel', 'heavy']) this._sprite(`eng_${k}`); }, 2500);
  }

  // ---------------------------------------------------------------- [sound] sprite loading (lazy, cached)
  _decode(ab) {
    return new Promise((res, rej) => { const p = this.ctx.decodeAudioData(ab, res, rej); if (p && p.catch) p.catch(rej); });
  }
  _sprite(name) {
    if (!this._sp[name]) {
      this._sp[name] = fetch(`${BASE}${name}.m4a`)
        .then((r) => { if (!r.ok) throw new Error(r.status); return r.arrayBuffer(); })
        .then((ab) => this._decode(ab))
        .then((b) => (this.spr[name] = LOOP_REGIONS[name] ? mendLoops(b, LOOP_REGIONS[name]) : b))
        .catch((e) => { console.info('[sound] sample file unavailable, using synthesis:', name, e.message); this.spr[name] = null; return null; });
    }
    return this._sp[name];
  }

  // ---------------------------------------------------------------- [sound] recorded engine
  _engineChain() {
    const c = this.ctx;
    // engBus -> engine cabin filter -> master (the engine is heard through the firewall inside: darker, not quieter)
    this.engBus = c.createGain();
    this.engBus.gain.value = 1;
    this.engCab = c.createBiquadFilter();
    this.engCab.type = 'lowpass';
    this.engCab.frequency.value = 20000;
    this.engCab.Q.value = 0.5;
    this.engBus.connect(this.engCab).connect(this.master);
    // groups -> mix -> low shelf (character) -> low-pass (load / rpm) -> gear-change dip -> level -> engBus
    this.eOn = c.createGain();
    this.eOff = c.createGain();
    this.eOn.gain.value = this.eOff.gain.value = 0;
    this.eMix = c.createGain();
    this.eOn.connect(this.eMix);
    this.eOff.connect(this.eMix);
    this.eShelf = c.createBiquadFilter();
    this.eShelf.type = 'lowshelf';
    this.eShelf.frequency.value = 160;
    this.eLP = c.createBiquadFilter();
    this.eLP.type = 'lowpass';
    this.eLP.frequency.value = 8000;
    this.eLP.Q.value = 0.6;
    this.eDip = c.createGain();
    this.eGain = c.createGain();
    this.eGain.gain.value = 0;
    this.eMix.connect(this.eShelf).connect(this.eLP).connect(this.eDip).connect(this.eGain).connect(this.engBus);
    // Stage 1-3: a driven, bassier copy of the same recording = louder, rougher exhaust
    this.exShaper = c.createWaveShaper();
    const n = 1024, cv = new Float32Array(n);
    for (let i = 0; i < n; i++) { const x = (i / (n - 1)) * 2 - 1; cv[i] = Math.tanh(3 * x) / Math.tanh(3); }
    this.exShaper.curve = cv;
    this.exShaper.oversample = '2x';
    this.exShelf = c.createBiquadFilter();
    this.exShelf.type = 'lowshelf';
    this.exShelf.frequency.value = 220;
    this.exShelf.gain.value = 6;
    this.exLP = c.createBiquadFilter();
    this.exLP.type = 'lowpass';
    this.exLP.frequency.value = 3200;
    this.exGain = c.createGain();
    this.exGain.gain.value = 0;
    this.eShelf.connect(this.exShaper).connect(this.exShelf).connect(this.exLP).connect(this.exGain).connect(this.eDip);
    this.grp = { on: null, off: null };
    this.prevRpm = 0.15;
    this.eLoad = 0;
  }
  // build (or switch) the player's engine groups for a character; returns true when samples are playing
  _engineFor(ch) {
    const key = ch.on + '|' + (ch.off || '');
    if (this.eKey !== key) {
      const bOn = this.spr[`eng_${ch.on}`], bOff = ch.off ? this.spr[`eng_${ch.off}`] : null;
      if (bOn === undefined || bOff === undefined) {
        // still loading: keep the previous recording (if any) running meanwhile
        this._sprite(`eng_${ch.on}`).then((b) => { if (!b) this._fallbackEngine(); });
        if (ch.off) this._sprite(`eng_${ch.off}`);
        return !!this.grp.on;
      }
      for (const k of ['on', 'off']) if (this.grp[k]) { this.grp[k].stop(); this.grp[k] = null; }
      this.eKey = key;
      if (!bOn) { this.samplesOn = false; this._fallbackEngine(); return false; }
      this.grp.on = new EngineGroup(this.ctx, bOn, ch.on, this.eOn);
      this.grp.off = bOff ? new EngineGroup(this.ctx, bOff, ch.off, this.eOff) : null;
      this.grp.on.out.gain.value = 1;
      if (this.grp.off) this.grp.off.out.gain.value = 1;
      this.eShelf.gain.value = ch.bass;
      this.samplesOn = true;
      if (this.vEng) this.vEng.p.gain.setTargetAtTime(0, this.ctx.currentTime, 0.1);
      if (this.legacy) this.engGain.gain.setTargetAtTime(0, this.ctx.currentTime, 0.1);
    }
    return !!this.grp.on;
  }
  // only if an engine sample file cannot be loaded: the old physically-modelled worklet engine
  async _fallbackEngine() {
    if (this._fbStarted) return;
    this._fbStarted = true;
    const c = this.ctx;
    try {
      if (!c.audioWorklet || typeof AudioWorkletNode === 'undefined') throw new Error('no AudioWorklet');
      await c.audioWorklet.addModule(new URL('./engine-worklet.js', import.meta.url).href);
      this.vEng = this._makeEngineVoice(this.engBus);
    } catch (e) {
      console.info('[audio] AudioWorklet unavailable, using oscillator engine:', e.message);
      this._legacyInit();
    }
  }
  _makeEngineVoice(dest) {
    const c = this.ctx;
    const node = new AudioWorkletNode(c, 'm2-engine', { numberOfInputs: 0, numberOfOutputs: 1, outputChannelCount: [1] });
    node.connect(dest);
    const pm = node.parameters, p = {};
    for (const k of ['rpm', 'load', 'gain', 'stage', 'dmg']) p[k] = pm.get(k);
    return { node, key: '', p };
  }
  _setProfile(v, key) {
    if (v.key === key) return;
    v.key = key;
    v.node.port.postMessage(ENGINES[key]);
  }
  _legacyInit() {
    const c = this.ctx;
    this.legacy = true;
    this.eng1 = c.createOscillator();
    this.eng2 = c.createOscillator();
    this.eng3 = c.createOscillator();
    this.eng1.type = 'sawtooth';
    this.eng2.type = 'square';
    this.eng3.type = 'sine';
    this.engFilter = c.createBiquadFilter();
    this.engFilter.type = 'lowpass';
    this.engFilter.Q.value = 3;
    this.engGain = c.createGain();
    this.engGain.gain.value = 0;
    const g2 = c.createGain();
    g2.gain.value = 0.5;
    const g3 = c.createGain();
    g3.gain.value = 0.8;
    this.eng2g = g2;
    this.eng1.connect(this.engFilter);
    this.eng2.connect(g2).connect(this.engFilter);
    this.eng3.connect(g3).connect(this.engFilter);
    this.engFilter.connect(this.engGain).connect(this.engBus);
    for (const o of [this.eng1, this.eng2, this.eng3]) o.start();
  }

  // ---------------------------------------------------------------- samples (ambience, starter, legacy crash)
  async _loadSamples() {
    const c = this.ctx;
    for (const name of SAMPLES) {
      try {
        const r = await fetch(`${BASE}${name}.m4a`);
        if (!r.ok) throw new Error(r.status);
        const ab = await r.arrayBuffer();
        this.buf[name] = await new Promise((res, rej) => { const p = c.decodeAudioData(ab, res, rej); if (p && p.catch) p.catch(rej); });
        if (name.startsWith('amb_')) this._ambStart(name);
      } catch (e) { console.info('[audio] sample unavailable:', name, e.message); }
    }
  }
  _play(name, { vol = 1, rate = 1, pan = 0, lp = 0, delay = 0, dest } = {}) {
    const b = this.buf[name];
    if (!this.ctx || !b) return null;
    const c = this.ctx, src = c.createBufferSource();
    src.buffer = b;
    src.playbackRate.value = rate;
    const g = c.createGain();
    g.gain.value = vol;
    let n = src;
    if (lp) { const f = c.createBiquadFilter(); f.type = 'lowpass'; f.frequency.value = lp; n.connect(f); n = f; }
    n.connect(g);
    let out = g;
    if (pan && c.createStereoPanner) { const sp = c.createStereoPanner(); sp.pan.value = pan; g.connect(sp); out = sp; }
    out.connect(dest || this.master);
    src.start(c.currentTime + delay);
    return src;
  }
  // [sound] one-shot from the sfx sprite. Returns { src, g } or null if the sprite is not (yet) available.
  // hold: loop the clip's sustain region (held horns) until stopped; dur: stop after dur seconds (with a short release)
  _sfx(name, { vol = 1, rate = 1, pan = 0, lp = 0, hp = 0, delay = 0, dest, hold = false, dur = 0 } = {}) {
    const b = this.spr.sfx, e = SFX[name];
    if (!this.ctx || !b || !e || vol < 0.003) return null;
    const c = this.ctx, t = c.currentTime + delay, src = c.createBufferSource();
    src.buffer = b;
    src.playbackRate.value = rate;
    const g = c.createGain();
    let n = src;
    if (hp) { const f = c.createBiquadFilter(); f.type = 'highpass'; f.frequency.value = hp; n.connect(f); n = f; }
    if (lp && lp < 18000) { const f = c.createBiquadFilter(); f.type = 'lowpass'; f.frequency.value = lp; n.connect(f); n = f; }
    n.connect(g);
    let out = g;
    if (pan && c.createStereoPanner) { const sp = c.createStereoPanner(); sp.pan.value = clamp(pan, -1, 1); g.connect(sp); out = sp; }
    out.connect(dest || this.master);
    if ((hold || dur) && e.length > 2) {
      src.loop = true;
      src.loopStart = e[0] + e[2];
      src.loopEnd = e[0] + e[3];
      g.gain.setValueAtTime(0, t);
      g.gain.linearRampToValueAtTime(vol, t + 0.012);
      src.start(t, e[0]);
      if (dur) {
        g.gain.setValueAtTime(vol, t + dur);
        g.gain.linearRampToValueAtTime(0, t + dur + 0.06);
        src.stop(t + dur + 0.1);
      }
    } else {
      g.gain.value = vol;
      const d = dur ? Math.min(dur, e[1]) : e[1];
      if (dur && dur < e[1]) { g.gain.setValueAtTime(vol, t + d - 0.05); g.gain.linearRampToValueAtTime(0, t + d); }
      src.start(t, e[0], d);
    }
    return { src, g };
  }
  // [sound] public hook for other modules (horse.js, enginefx.js): plays a recorded sample if available, returns true if played
  sample(kind, vol = 1, pan = 0, opt = 0) {
    if (!this.ctx || !this.spr.sfx || vol < 0.003) return false;
    const r = (a) => 1 + (Math.random() * 2 - 1) * a;
    switch (kind) {
      case 'clop': // opt = surface: 0 asphalt, 1 dirt shoulder, 2 rumble strip
        return !!this._sfx(pick(['clop1', 'clop2', 'clop3', 'clop4', 'clop5', 'clop6']), { vol: vol * 0.9, rate: r(0.06) * (opt === 1 ? 0.8 : 1), pan, lp: opt === 1 ? 1400 : 0, dest: this.world });
      case 'neigh': return !!this._sfx(pick(['neigh_a', 'neigh_b']), { vol: vol * 0.8, rate: r(0.03), pan });
      case 'whip': return !!this._sfx('whip', { vol: vol * 0.7, rate: r(0.05), pan });
      case 'backfire': return !!this._sfx(pick(['backfire1', 'backfire2', 'pop1', 'pop2', 'pop3']), { vol: vol * 0.75, rate: r(0.08), pan, dest: this.engBus });
      case 'blowoff': return !!this._sfx('blowoff', { vol: vol * 0.55, rate: 1.25 * r(0.05), pan, hp: 900, dest: this.engBus });
      case 'purge': return !!this._sfx('airhiss', { vol: vol * 0.5, rate: 1.5, hp: 1500, dur: 0.5, dest: this.engBus });
      default: return false;
    }
  }

  // ---------------------------------------------------------------- ambience beds (birds by day, crickets by night, distant traffic, wind)
  _ambStart(name) {
    const c = this.ctx;
    this.amb = this.amb || {};
    if (this.amb[name]) return;
    const src = c.createBufferSource();
    src.buffer = this.buf[name];
    src.loop = true;
    const f = c.createBiquadFilter();
    f.type = name === 'amb_traffic' ? 'lowpass' : name === 'amb_wind' ? 'lowpass' : 'highpass';
    f.frequency.value = name === 'amb_traffic' ? 700 : name === 'amb_wind' ? 500 : 200;
    const g = c.createGain();
    g.gain.value = 0;
    src.connect(f).connect(g).connect(this.world);
    src.start(0, Math.random() * (src.buffer.duration - 1));
    this.amb[name] = { src, g };
    this._ambUpdate();
  }
  // weather: day | sunset | night | fog; speed in m/s; active = a race is being driven
  setScene(weather, speed, active) {
    this.scene.weather = weather || 'day';
    this.scene.speed = speed || 0;
    this.scene.active = !!active;
    this._ambUpdate();
  }
  _ambUpdate() {
    if (!this.amb || !this.ctx) return;
    const { weather: w, speed, active } = this.scene;
    const mask = 1 - clamp01(speed / 38) * 0.75; // road noise masks the birds at speed
    const cab = 1 - this.cabin * 0.6;
    const set = (n, v) => this.amb[n] && this._set(this.amb[n].g.gain, v, 0.4);
    set('amb_birds', (w === 'day' ? 0.26 : w === 'fog' ? 0.18 : w === 'sunset' ? 0.14 : 0) * mask * cab);
    set('amb_crickets', (w === 'night' ? 0.3 : w === 'sunset' ? 0.09 : w === 'fog' ? 0.05 : 0.01) * mask * cab);
    set('amb_traffic', (active ? 0.14 : 0.1) * (1 - clamp01(speed / 38) * 0.4) * cab);
    set('amb_wind', (active ? 0.04 + clamp01(speed / 40) * 0.05 : 0.06) * (1 + this.cabin * 0.5));
  }

  // ---------------------------------------------------------------- master volume / mute / cabin
  setMuted(m) {
    this.muted = m;
    store.set('m2-muted', m ? '1' : '0');
    if (this.master) this.master.gain.setTargetAtTime(this._gainNow(), this.ctx.currentTime, 0.05);
    this._uiSync?.();
  }
  setVolume(v) {
    this.volume = clamp01(v);
    store.set('m2-vol', String(this.volume));
    if (this.volume > 0 && this.muted) this.muted = false, store.set('m2-muted', '0');
    if (this.master) this.master.gain.setTargetAtTime(this._gainNow(), this.ctx.currentTime, 0.05);
    this._uiSync?.();
  }
  setCabin(v) {
    if (!this.ctx || Math.abs(v - this.cabin) < 0.01) return;
    this.cabin = v;
    this._set(this.cabinLP.frequency, 20000 - v * 15800, 0.1); // [sound] first-person: the world is slightly muffled (4.2 kHz)
    this._set(this.engCab.frequency, 20000 - v * 14500, 0.1); // the engine through the firewall: darker ...
    this._set(this.engBus.gain, 1 + v * 0.15, 0.1); // ... and a touch closer
  }

  _loop(type, freq, q, dest) {
    const c = this.ctx;
    const src = c.createBufferSource();
    src.buffer = this.noise;
    src.loop = true;
    const f = c.createBiquadFilter();
    f.type = type;
    f.frequency.value = freq;
    f.Q.value = q;
    const g = c.createGain();
    g.gain.value = 0;
    src.connect(f).connect(g).connect(dest || this.world);
    src.start(0, Math.random());
    return { g, f };
  }
  // [sound] a looping voice from loops.m4a: { src, g, f } (f = optional filter)
  _sloop(name, dest, filt) {
    const c = this.ctx, b = this.spr.loops, e = LOOPS[name];
    const src = c.createBufferSource();
    src.buffer = b;
    src.loop = true;
    src.loopStart = e[0];
    src.loopEnd = e[0] + e[1];
    const g = c.createGain();
    g.gain.value = 0;
    let n = src, f = null;
    if (filt) {
      f = c.createBiquadFilter();
      f.type = filt[0];
      f.frequency.value = filt[1];
      f.Q.value = filt[2] || 0.7;
      n.connect(f);
      n = f;
    }
    n.connect(g).connect(dest || this.world);
    src.start(c.currentTime, e[0] + Math.random() * e[1] * 0.9);
    return { src, g, f };
  }
  _loopsInit() {
    this.L = {
      road: this._sloop('road', this.world, ['lowpass', 1200, 0.5]),
      wind: this._sloop('wind', this.world, ['bandpass', 900, 0.45]),
      squeal: this._sloop('squeal', this.world, ['highpass', 500, 0.7]),
      scrape: this._sloop('scrape', this.world),
      rumble: this._sloop('rumble', this.world, ['lowpass', 900, 0.7]),
    };
    for (const k of ['wind', 'tyre', 'tyreHiss', 'screech', 'scrapeN', 'rumble']) this[k].g.gain.value = 0;
    this.sqG.gain.value = 0;
  }
  _screechSquealInit() {
    const c = this.ctx;
    this.sqO = c.createOscillator();
    this.sqO.type = 'sawtooth';
    this.sqO.frequency.value = 1100;
    const f = c.createBiquadFilter();
    f.type = 'bandpass';
    f.frequency.value = 1700;
    f.Q.value = 3;
    this.sqG = c.createGain();
    this.sqG.gain.value = 0;
    this.sqO.connect(f).connect(this.sqG).connect(this.world);
    this.sqO.start();
  }

  _set(param, v, tc = 0.05) {
    // [sound] skip automation events that would not change anything (dozens of params are driven every frame)
    if (param._v !== undefined && Math.abs(v - param._v) <= Math.abs(param._v) * 0.002 + 1e-5) return;
    param._v = v;
    param.setTargetAtTime(v, this.ctx.currentTime, tc);
  }

  // rpm 0.15 (idle) .. 1 (red), load 0..1, kind: 'bike70' | 'bike1000' | 'car', model: vehicle model key (mehran, corolla, ...)
  // stage 0..3 = engine tune (louder, harsher exhaust, crackle); dmg 0..1 = rough, missing engine
  engine(rpm, load, kind, on = true, stage = 0, dmg = 0, model) {
    if (!this.ctx) return;
    if (model) this.model = model;
    const ch = echar(model || this.model, kind);
    const t = this.ctx.currentTime;
    const age = t - this.startT;
    const ramp = age < 1.4 && age >= 0 ? Math.max(0, (age - 0.5) / 0.9) : 1; // the starter sample plays first, then the engine takes over
    if (this._engineFor(ch)) {
      // [sound] recorded engine
      const r = charRpm(ch, rpm) * ch.pitch;
      const rn = clamp01((rpm - 0.15) / 0.85);
      const ld = on ? clamp01(load) : 0;
      this.eLoad += (ld - this.eLoad) * (ld > this.eLoad ? 0.35 : 0.12);
      const L = this.eLoad;
      this.grp.on.update(r, t);
      this._set(this.eShelf.gain, ch.bass, 0.2);
      if (this.grp.off) {
        this.grp.off.update(r, t);
        // off-load recording when coasting / idling, on-load recording under throttle (and always near idle for 'small' sets)
        const wOn = clamp01(L * 1.6 + (rn > 0.12 ? 0.05 : 0));
        this._set(this.eOn.gain, Math.sin(wOn * Math.PI * 0.5) * 0.9, 0.05);
        this._set(this.eOff.gain, Math.cos(wOn * Math.PI * 0.5) * 1.05, 0.05);
      } else {
        this._set(this.eOn.gain, 1, 0.05);
      }
      // load: brighter + louder under throttle; coasting is darker and quieter. Tuning opens it up.
      const lp = (1400 + 2600 * rn + 9000 * L) * ch.bright * (1 + 0.15 * stage) * (1 - 0.35 * dmg);
      this._set(this.eLP.frequency, Math.min(18000, lp), 0.05);
      const lvl = (0.42 + 0.28 * rn + 0.3 * L) * ch.gain * (1 + 0.1 * stage) * (1 - 0.15 * dmg);
      this._set(this.eGain.gain, on ? lvl * 0.62 * ramp : 0, on ? 0.06 : 0.25);
      this._set(this.exGain.gain, on ? [0, 0.16, 0.3, 0.46][stage | 0] * (0.35 + 0.65 * L) * (0.6 + 0.4 * rn) * ramp : 0, 0.06);
      this._set(this.exLP.frequency, 2200 + 2600 * rn + 700 * stage, 0.06);
      // gear change: the rpm drops -> a short dip as the clutch opens and the next gear bites
      if (on && this.prevRpm - rpm > 0.1 && L > 0.2) {
        const g = this.eDip.gain;
        g.cancelScheduledValues(t);
        g.setValueAtTime(g.value, t);
        g.setTargetAtTime(0.4, t, 0.018);
        g.setTargetAtTime(1, t + 0.09, 0.07);
      } else if (on && dmg > 0.3 && Math.random() < dmg * 0.05) {
        // damaged engine: random misfires
        const g = this.eDip.gain;
        g.cancelScheduledValues(t);
        g.setTargetAtTime(0.25 + Math.random() * 0.3, t, 0.008);
        g.setTargetAtTime(1, t + 0.04 + Math.random() * 0.05, 0.03);
      }
      this.prevRpm = rpm;
      return;
    }
    this.prevRpm = rpm;
    const key = kind === 'bike70' ? 'bike70' : kind === 'bike1000' ? 'bike1000' : engineKey(model || this.model);
    if (this.vEng) {
      const v = this.vEng, p = v.p;
      this._setProfile(v, key);
      const prof = ENGINES[key];
      p.rpm.setTargetAtTime(realRpm(prof, rpm), t, 0.04);
      p.load.setTargetAtTime(on ? load : 0, t, 0.03);
      p.stage.setValueAtTime(stage, t);
      p.dmg.setValueAtTime(dmg, t);
      p.gain.setTargetAtTime(on ? 0.8 * ramp : 0, t, on ? 0.06 : 0.2);
    } else if (this.legacy) this._legacyEngine(rpm, load, kind, on, stage, dmg);
  }
  engineStart() {
    if (!this.ctx) return;
    this.startT = this.ctx.currentTime;
    this._play('engine_start', { vol: 0.75, dest: this.engBus });
  }
  _legacyEngine(rpm, load, kind, on, stage, dmg) {
    const base = (kind === 'bike70' ? 48 : kind === 'bike1000' ? 62 : 34) * (1 - 0.045 * stage);
    const span = (kind === 'bike70' ? 150 : kind === 'bike1000' ? 330 : 150) * (1 + 0.06 * stage);
    const wob = dmg > 0.35 ? Math.sin(this.ctx.currentTime * 31) * dmg * 5 : 0;
    const f = base + span * rpm + wob;
    this._set(this.eng1.frequency, f, 0.03);
    this._set(this.eng2.frequency, f * 0.5 + 0.7, 0.03);
    this._set(this.eng3.frequency, f * 0.25, 0.03);
    this._set(this.eng2g.gain, 0.5 + 0.18 * stage + dmg * 0.3, 0.1);
    this.engFilter.Q.value = 3 + stage * 0.8;
    this._set(this.engFilter.frequency, (280 + (900 + 2400 * load) * (0.3 + rpm)) * (1 + 0.14 * stage) * (1 - 0.25 * dmg), 0.05);
    this._set(this.engGain.gain, on ? (0.05 + 0.09 * load + 0.03 * rpm) * (1 + 0.2 * stage) * (1 - 0.15 * dmg) : 0, 0.08);
  }

  // tyres + wind (speed m/s), screech 0..1 (hard braking / sliding), scrape (guard rail), offroad (shoulder / rumble strip)
  road(speed, screech, scrape, offroad) {
    if (!this.ctx) return;
    const s = Math.max(0, speed), sn = s / 60;
    if (this.L) {
      // [sound] recorded road roar, wind, tyre squeal, metal scrape and rumble strip
      const L = this.L, cab = this.cabin;
      this._set(L.road.g.gain, Math.min(0.55, sn ** 1.2 * 0.5) * (1 + cab * 0.3));
      this._set(L.road.src.playbackRate, 0.8 + 0.4 * Math.min(1.2, sn));
      this._set(L.road.f.frequency, 500 + s * 55);
      this._set(L.wind.g.gain, Math.min(0.5, (s / 70) ** 2 * 0.5) * (1 - cab * 0.5));
      this._set(L.wind.src.playbackRate, 0.85 + 0.35 * Math.min(1.2, s / 70));
      this._set(L.wind.f.frequency, 450 + s * 18);
      const sq = screech * Math.min(1, s / 12);
      this._set(L.squeal.g.gain, sq * 0.42, 0.03);
      this._set(L.squeal.src.playbackRate, 0.9 + 0.12 * screech + 0.002 * s, 0.05);
      this._set(L.scrape.g.gain, scrape * Math.min(1, 0.4 + s / 30) * 0.45, 0.02);
      this._set(L.scrape.src.playbackRate, 0.8 + Math.min(0.5, s / 80), 0.05);
      this._set(L.rumble.g.gain, offroad * Math.min(1, s / 18) * 0.7, 0.05);
      this._set(L.rumble.src.playbackRate, 0.6 + Math.min(0.9, s / 40), 0.05);
      // the first bite of a hard stop: a short recorded tyre chirp
      const now = this.ctx.currentTime;
      if (screech > 0.5 && (this._sqPrev || 0) < 0.25 && s > 10 && now - (this._sqT || 0) > 1.2) {
        this._sqT = now;
        this._sfx('squeak', { vol: 0.35, rate: 0.95 + Math.random() * 0.1, dest: this.world });
      }
      this._sqPrev = screech;
      return;
    }
    this._set(this.tyre.g.gain, Math.min(0.32, sn ** 1.15 * 0.3) * (1 + this.cabin * 0.5));
    this._set(this.tyre.f.frequency, 170 + s * 9);
    this._set(this.tyreHiss.g.gain, Math.min(0.04, sn ** 1.6 * 0.035));
    this._set(this.wind.g.gain, Math.min(0.3, (s / 75) ** 2 * 0.3) * (1 - this.cabin * 0.35));
    this._set(this.wind.f.frequency, 400 + s * 11);
    this._set(this.screech.g.gain, screech * 0.12, 0.03);
    this._set(this.sqG.gain, screech * Math.min(1, s / 25) * 0.05, 0.04);
    this._set(this.sqO.frequency, 980 + 260 * Math.sin(this.ctx.currentTime * 7.3) + s * 4, 0.04);
    this._set(this.scrapeN.g.gain, scrape * 0.3, 0.02);
    this._set(this.rumble.g.gain, offroad * Math.min(1, s / 20) * 0.6, 0.05);
  }
  silence() {
    if (!this.ctx) return;
    this.engine(0, 0, 'car', false);
    this.road(0, 0, 0, 0);
    this.horn(false);
    this.siren(0, 0); // [police]
    this.heli(0, 0);
    this.trafficVoices(null);
    this.setScene(this.scene.weather, 0, false);
  }

  // ---------------------------------------------------------------- horns
  // synth fallback: a buzzing diaphragm (saw-like, rich in harmonics) driving a flared bell: formant peaks near 1.2 / 2.4 kHz.
  _hornChain(dest) {
    const c = this.ctx;
    const pk1 = c.createBiquadFilter(); pk1.type = 'peaking'; pk1.frequency.value = 1250; pk1.Q.value = 2.2; pk1.gain.value = 9;
    const pk2 = c.createBiquadFilter(); pk2.type = 'peaking'; pk2.frequency.value = 2500; pk2.Q.value = 2.5; pk2.gain.value = 6;
    const lp = c.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 3800; lp.Q.value = 0.6;
    pk1.connect(pk2).connect(lp).connect(dest);
    return pk1;
  }
  _hornInit() {
    const c = this.ctx;
    this.hornGain = c.createGain();
    this.hornGain.gain.value = 0;
    this.hornGain.connect(this.master);
    const inp = this._hornChain(this.hornGain);
    this.hornOsc = [0, 1].map(() => { const o = c.createOscillator(); o.type = 'sawtooth'; o.frequency.value = 440; const g = c.createGain(); g.gain.value = 0.5; o.connect(g).connect(inp); o.start(); return o; });
  }
  horn(on, kind = 'car') {
    if (!this.ctx || on === this.hornOn) return;
    this.hornOn = on;
    const t = this.ctx.currentTime;
    const bike = kind.startsWith('bike');
    // [sound] the recorded horn, held for as long as the key is down (truck / bus player vehicles get the air horn)
    if (on && this.spr.sfx) {
      const heavy = echar(this.model, kind).on === 'heavy';
      this.hornV = this._sfx(heavy ? 'horn_truck' : 'horn_car', { vol: bike ? 0.5 : heavy ? 0.6 : 0.62, rate: bike ? 1.32 : 1, hp: bike ? 600 : 0, hold: true });
      if (this.hornV) return;
    }
    if (!on && this.hornV) {
      const { src, g } = this.hornV;
      this.hornV = null;
      g.gain.cancelScheduledValues(t);
      g.gain.setValueAtTime(g.gain.value, t);
      g.gain.linearRampToValueAtTime(0, t + 0.07);
      src.stop(t + 0.1);
      return;
    }
    if (on) {
      const f = bike ? [498, 504] : [412, 508];
      const det = 1 + (Math.random() - 0.5) * 0.01;
      this.hornOsc.forEach((o, i) => {
        o.frequency.cancelScheduledValues(t);
        o.frequency.setValueAtTime(f[i] * det * 1.045, t); // diaphragm settles from a slightly sharp onset
        o.frequency.exponentialRampToValueAtTime(f[i] * det, t + 0.06);
      });
      this.hornGain.gain.cancelScheduledValues(t);
      this.hornGain.gain.setValueAtTime(0.0001, t);
      this.hornGain.gain.linearRampToValueAtTime(bike ? 0.22 : 0.3, t + 0.02);
    } else {
      this.hornGain.gain.cancelScheduledValues(t);
      this.hornGain.gain.setValueAtTime(this.hornGain.gain.value, t);
      this.hornGain.gain.linearRampToValueAtTime(0.0001, t + 0.05);
    }
  }
  // one blast of several detuned saws through the horn bell; pan -1..1, lp = distance darkening (synth fallback)
  _blast(freqs, start, dur, vol, pan = 0, { lp = 3800, sub = 0, att = 0.025 } = {}) {
    const c = this.ctx, t = c.currentTime + start;
    const out = c.createGain();
    out.gain.setValueAtTime(0.0001, t);
    out.gain.linearRampToValueAtTime(vol, t + att);
    out.gain.setValueAtTime(vol, t + dur - 0.04);
    out.gain.linearRampToValueAtTime(0.0001, t + dur + 0.04);
    const f = this._hornChain(out);
    const fl = c.createBiquadFilter(); fl.type = 'lowpass'; fl.frequency.value = lp; out.connect(fl);
    let o2 = fl;
    if (pan && c.createStereoPanner) { const sp = c.createStereoPanner(); sp.pan.value = pan; fl.connect(sp); o2 = sp; }
    o2.connect(this.master);
    freqs.forEach((fr, i) => {
      const o = c.createOscillator(); o.type = i === 0 && sub ? 'sine' : 'sawtooth';
      o.frequency.setValueAtTime(fr * 1.05, t);
      o.frequency.exponentialRampToValueAtTime(fr, t + 0.07);
      const g = c.createGain(); g.gain.value = i === 0 && sub ? sub : 1 / freqs.length;
      o.connect(g).connect(f); o.start(t); o.stop(t + dur + 0.1);
    });
    return out;
  }
  // Decorated-truck air horn: two blasts (recorded air horn; synth chord fallback)
  truckHorn(vol = 1, pan = 0, lp = 3600) {
    if (!this.ctx || vol < 0.02) return;
    if (this.spr.sfx) {
      const o = { pan, lp, dest: this.world };
      if (Math.random() < 0.3) this._sfx('horn_ship', { ...o, vol: 0.55 * vol, rate: 1.05 + Math.random() * 0.1 });
      else {
        const rate = 0.94 + Math.random() * 0.1;
        this._sfx('horn_truck', { ...o, vol: 0.5 * vol, rate, dur: 0.34 });
        this._sfx('horn_truck', { ...o, vol: 0.55 * vol, rate, dur: 0.95, delay: 0.45 });
      }
      return;
    }
    const chord = [234, 296, 352, 466];
    this._blast(chord, 0, 0.32, 0.27 * vol, pan, { lp, sub: 0.0 });
    this._blast(chord.map((f) => f * 1.003), 0.42, 0.9, 0.3 * vol, pan, { lp, att: 0.04 });
    this._burst(0.18, 'bandpass', 3000, 1200, 0.07 * vol, 1);
  }
  carHorn(vol = 1, pan = 0, lp = 4200) {
    if (!this.ctx || vol < 0.02) return;
    if (this.spr.sfx) {
      const o = { pan, lp, dest: this.world, rate: 0.93 + Math.random() * 0.16 };
      if (Math.random() < 0.55) this._sfx('beep_car', { ...o, vol: 0.5 * vol });
      else {
        this._sfx('horn_car', { ...o, vol: 0.45 * vol, dur: 0.22 });
        this._sfx('horn_car', { ...o, vol: 0.48 * vol, dur: 0.5, delay: 0.3 });
      }
      return;
    }
    const hz = Math.random() < 0.5 ? [412, 508] : [440, 554];
    this._blast(hz, 0, 0.22, 0.2 * vol, pan, { lp });
    this._blast(hz, 0.3, 0.5, 0.21 * vol, pan, { lp });
  }

  _burst(dur, type, f0, f1, vol, q = 1, delay = 0) {
    const c = this.ctx, t = c.currentTime + delay;
    const src = c.createBufferSource();
    src.buffer = this.noise;
    const f = c.createBiquadFilter();
    f.type = type;
    f.Q.value = q;
    f.frequency.setValueAtTime(f0, t);
    f.frequency.exponentialRampToValueAtTime(Math.max(20, f1), t + dur);
    const g = c.createGain();
    g.gain.setValueAtTime(vol, t);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    src.connect(f).connect(g).connect(this.master);
    src.start(t, Math.random());
    src.stop(t + dur + 0.05);
  }
  _tone(freq, dur, type, vol, delay = 0, f1) {
    const c = this.ctx, t = c.currentTime + delay;
    const o = c.createOscillator();
    o.type = type;
    o.frequency.setValueAtTime(freq, t);
    if (f1) o.frequency.exponentialRampToValueAtTime(f1, t + dur);
    const g = c.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(vol, t + 0.01);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g).connect(this.master);
    o.start(t);
    o.stop(t + dur + 0.05);
  }

  // [police] siren (wail / yelp), helicopter rotor and radio squelch — [sound] recorded loops, synth fallback
  siren(vol, t, mode = 0) {
    const c = this.ctx;
    if (!c) return;
    if (this.spr.loops) {
      if (!this.sirS && !vol) return;
      if (!this.sirS) this.sirS = { wail: this._sloop('siren_wail', this.world, ['highpass', 350, 0.7]), yelp: this._sloop('siren_yelp', this.world, ['highpass', 350, 0.7]) };
      this._set(this.sirS.wail.g.gain, mode ? 0 : vol * 0.42, 0.12);
      this._set(this.sirS.yelp.g.gain, mode ? vol * 0.45 : 0, 0.12);
      return;
    }
    if (!this.sirO) {
      if (!vol) return;
      const o = c.createOscillator(), o2 = c.createOscillator();
      o.type = 'sawtooth';
      o2.type = 'square';
      const f = c.createBiquadFilter();
      f.type = 'bandpass';
      f.frequency.value = 1500;
      f.Q.value = 0.9;
      const g = c.createGain();
      g.gain.value = 0;
      const g2 = c.createGain();
      g2.gain.value = 0.35;
      o.connect(f);
      o2.connect(g2).connect(f);
      f.connect(g).connect(this.master);
      o.start();
      o2.start();
      this.sirO = { o, o2, g };
    }
    const f = mode ? 760 + 640 * Math.abs(Math.sin(t * 7.5)) : 620 + 700 * (0.5 - 0.5 * Math.cos((t * 6.2832) / 3.4));
    this._set(this.sirO.o.frequency, f, 0.02);
    this._set(this.sirO.o2.frequency, f * 2.003, 0.02);
    this._set(this.sirO.g.gain, vol * 0.4, 0.12);
  }
  heli(vol, t) {
    const c = this.ctx;
    if (!c) return;
    if (this.spr.loops) {
      if (!this.heliS) { if (!vol) return; this.heliS = this._sloop('heli', this.world, ['lowpass', 3000, 0.6]); }
      this._set(this.heliS.g.gain, vol * 0.6, 0.2);
      return;
    }
    if (!this.heliN) {
      if (!vol) return;
      this.heliN = this._loop('lowpass', 240, 1.2);
      const lfo = c.createOscillator();
      lfo.frequency.value = 11;
      const d = c.createGain();
      d.gain.value = 0.5;
      lfo.connect(d).connect(this.heliN.g.gain);
      lfo.start();
    }
    this._set(this.heliN.g.gain, vol * 0.5, 0.2);
  }
  radio() {
    if (!this.ctx) return;
    this._burst(0.14, 'bandpass', 2200, 1500, 0.22, 5);
    this._tone(1450, 0.06, 'square', 0.04, 0.02);
  }
  hiss(vol = 1) {
    if (!this.ctx) return;
    if (this._sfx('airhiss', { vol: 0.6 * vol })) return; // [sound] recorded air release
    this._burst(1.1, 'highpass', 5500, 2500, 0.5 * vol, 1);
    this._tone(180, 0.3, 'sine', 0.3 * vol, 0, 60);
  }

  crash(strength = 1, vol = 1, pan = 0) {
    if (!this.ctx || vol < 0.02) return;
    const s = Math.min(1.5, strength);
    const lp = 1500 + 4800 * Math.min(1, vol);
    if (this.spr.sfx) {
      // [sound] recorded crunch (heavier = slower playback), metal clank, glass for the harder hits
      const o = { pan, lp, dest: this.world };
      this._sfx(s > 0.75 ? 'crash_a' : 'crash_b', { ...o, vol: Math.min(1, 0.45 + 0.45 * s) * vol, rate: 1.08 - 0.22 * Math.min(1, s) + Math.random() * 0.08 });
      this._sfx('clank', { ...o, vol: 0.5 * vol, rate: 0.75 + Math.random() * 0.3, delay: 0.02 });
      if (s > 0.55) this._sfx(Math.random() < 0.5 ? 'glass_a' : 'glass_b', { ...o, vol: Math.min(0.8, 0.35 + 0.3 * s) * vol, rate: 0.95 + Math.random() * 0.1, delay: 0.05 + Math.random() * 0.05 });
      if (s > 0.9) this._play('crash1', { vol: 0.4 * vol, rate: 0.7 + Math.random() * 0.1, pan, lp: 2500, delay: 0.09, dest: this.world });
      return;
    }
    // recorded metal-on-metal impact (heavier = slower playback), plus a low body thump, scattered glass and a debris tail
    this._play('crash1', { vol: Math.min(1, 0.55 + 0.45 * s) * vol, rate: 1.1 - 0.3 * Math.min(1, s) + Math.random() * 0.08, pan, lp });
    if (s > 0.6) this._play('crash1', { vol: 0.5 * vol, rate: 0.62 + Math.random() * 0.1, pan, lp: 2500, delay: 0.07 });
    this._burst(0.7 * s + 0.2, 'lowpass', 2500, 120, 0.5 * vol);
    this._tone(80, 0.45, 'sine', 0.6 * vol, 0, 35);
    for (let i = 0; i < 8 * s; i++) this._tone(2800 + Math.random() * 3500, 0.06 + Math.random() * 0.15, 'triangle', 0.035 * vol, 0.1 + Math.random() * 0.6);
  }
  explosion(vol = 1) {
    if (!this.ctx || vol < 0.02) return;
    if (this._sfx('explosion', { vol: 0.6 * vol, rate: 0.9 + Math.random() * 0.1, dest: this.world })) return; // [sound]
    this._burst(2.5, 'lowpass', 1200, 60, 0.7 * vol);
    this._tone(55, 1.4, 'sine', 0.9 * vol, 0, 25);
    this._burst(1.2, 'bandpass', 300, 80, 0.6 * vol, 1, 0.1);
  }
  bump(vol = 1) {
    if (!this.ctx) return;
    this._tone(110, 0.18, 'sine', 0.45 * vol, 0, 60); // body thump
    if (this._sfx('clank', { vol: 0.28 * vol, rate: 0.55 + Math.random() * 0.15, lp: 2500 })) return; // [sound] + a recorded knock
    this._burst(0.15, 'bandpass', 900, 400, 0.35 * vol, 3);
  }
  whoosh(vol = 1) {
    if (!this.ctx) return;
    if (this._sfx('whoosh', { vol: 0.55 * vol, rate: 0.95 + Math.random() * 0.2, dest: this.world })) return; // [sound] recorded pass-by
    this._burst(0.35, 'bandpass', 500, 2400, 1.2 * vol, 2);
  }
  bark(vol = 1) {
    if (!this.ctx || vol < 0.02) return;
    if (this._sfx('bark', { vol: 0.7 * vol, rate: 0.92 + Math.random() * 0.16, dest: this.world })) return; // [sound]
    for (const d of [0, 0.18]) {
      this._tone(520, 0.09, 'sawtooth', 0.3 * vol, d, 260);
      this._burst(0.08, 'bandpass', 900, 500, 0.5 * vol, 2, d);
    }
  }
  bray(vol = 1) {
    if (!this.ctx || vol < 0.02) return;
    if (this._sfx('bray', { vol: 0.75 * vol, rate: 0.95 + Math.random() * 0.1, dest: this.world })) return; // [sound]
    for (let i = 0; i < 4; i++) this._tone(i % 2 ? 380 : 700, 0.22, 'sawtooth', 0.16 * vol, i * 0.24, i % 2 ? 300 : 520);
  }
  beep(high = false) {
    if (!this.ctx) return;
    this._tone(high ? 1320 : 660, high ? 0.5 : 0.18, 'square', 0.1);
  }
  fanfare() {
    if (!this.ctx) return;
    [523, 659, 784, 1046].forEach((f, i) => this._tone(f, 0.35, 'square', 0.08, i * 0.14));
  }
  bonus() {
    if (!this.ctx) return;
    this._tone(880, 0.12, 'triangle', 0.08);
    this._tone(1320, 0.15, 'triangle', 0.07, 0.07);
  }

  // ---------------------------------------------------------------- passing traffic: recorded engine + tyre roar with Doppler
  // list: [{ id, x, z, speed, model, big }] (world coordinates, z negative forward) or null to fade out; p = { x, z, speed }
  trafficVoices(list, p) {
    if (!this.ctx || !this.spr.loops) return;
    const c = this.ctx, t = c.currentTime;
    const N = COARSE ? 2 : 3;
    if (!this.tv.length) {
      for (let i = 0; i < N; i++) {
        const out = c.createGain(); out.gain.value = 0;
        const lp = c.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 3000;
        const pan = c.createStereoPanner ? c.createStereoPanner() : null;
        out.connect(lp);
        if (pan) lp.connect(pan).connect(this.world); else lp.connect(this.world);
        const eg = c.createGain(); eg.gain.value = 0; eg.connect(out);
        const tyre = this._sloop('road', out, ['bandpass', 400, 0.7]);
        this.tv.push({ id: null, out, lp, pan, eg, tyre, src: null, set: null, rpm: 1 });
      }
    }
    const cand = [];
    if (list && p) {
      for (const o of list) {
        const dx = o.x - p.x, dz = o.z - p.z, d = Math.hypot(dx, dz);
        if (d < 75) cand.push({ o, dx, dz, d });
      }
      cand.sort((a, b) => a.d - b.d);
      cand.length = Math.min(cand.length, this.tv.length);
    }
    const used = new Set();
    for (const cd of cand) {
      let v = this.tv.find((x) => x.id === cd.o.id && !used.has(x));
      if (!v) v = this.tv.find((x) => x.id === null && !used.has(x)) || this.tv.find((x) => !cand.some((q) => q.o.id === x.id) && !used.has(x));
      if (!v) continue;
      used.add(v);
      if (v.id !== cd.o.id) { v.id = cd.o.id; v.out.gain.cancelScheduledValues(t); v.out.gain.setValueAtTime(0, t); }
      cd.v = v;
    }
    for (const v of this.tv) if (!used.has(v)) { v.id = null; v.out.gain.setTargetAtTime(0, t, 0.05); }
    for (const cd of cand) {
      const v = cd.v, o = cd.o;
      if (!v) continue;
      const ch = echar(o.model);
      const big = !!o.big;
      const rn = Math.min(1, (big ? 0.34 : 0.3) + o.speed * (big ? 0.016 : 0.011));
      const rad = (-(o.speed - p.speed) * cd.dz) / Math.max(1, cd.d); // + = moving apart
      const dop = 190 / (190 + rad); // exaggerated Doppler (real: c = 343 m/s)
      const r = charRpm(ch, rn) * ch.pitch;
      this._trafficEngine(v, ch.on, r);
      if (v.src) v.src.playbackRate.setTargetAtTime(clamp((r / v.rpm) * dop, 0.3, 3), t, 0.03);
      v.eg.gain.setTargetAtTime(v.src ? (big ? 0.85 : 0.6) * ch.gain : 0, t, 0.1);
      const near = 1 / (1 + (cd.d / 10) ** 1.6);
      const gain = Math.min(0.5, near * (big ? 0.95 : 0.65)) * (v.id === cd.o.id ? 1 : 0);
      v.out.gain.setTargetAtTime(gain, t, 0.06);
      v.lp.frequency.setTargetAtTime(700 + 7000 / (1 + cd.d / 12), t, 0.08);
      if (v.pan) v.pan.pan.setTargetAtTime(Math.max(-0.9, Math.min(0.9, cd.dx / Math.max(7, cd.d * 0.8))), t, 0.05);
      v.tyre.f.frequency.setTargetAtTime((220 + o.speed * 16) * dop, t, 0.05);
      v.tyre.src.playbackRate.setTargetAtTime(clamp((0.75 + o.speed / 80) * dop, 0.4, 2), t, 0.05);
      v.tyre.g.gain.setTargetAtTime(Math.min(0.6, (o.speed / 30) * 0.4) * (big ? 1.4 : 1), t, 0.06);
    }
  }
  // one looping recorded engine per traffic voice: the loop of the set nearest the car's cruising rpm
  _trafficEngine(v, set, r) {
    const b = this.spr[`eng_${set}`];
    if (b === undefined) { this._sprite(`eng_${set}`); return; }
    if (!b) return;
    const loops = ENGINE_SETS[set];
    let best = loops[0];
    for (const l of loops) if (Math.abs(Math.log(l[0] / r)) < Math.abs(Math.log(best[0] / r))) best = l;
    if (v.set === set && v.rpm === best[0]) return;
    const t = this.ctx.currentTime;
    if (v.src) { try { v.src.stop(t + 0.05); } catch (e) { /* stopped */ } }
    const src = this.ctx.createBufferSource();
    src.buffer = b;
    src.loop = true;
    src.loopStart = best[1];
    src.loopEnd = best[1] + best[2];
    src.connect(v.eg);
    src.start(t, best[1] + Math.random() * best[2] * 0.9);
    v.src = src;
    v.set = set;
    v.rpm = best[0];
  }
}

// [audio] master volume slider(s) + mute button wiring: <input type="range" class="vol-slider">; remembered in localStorage
export function bindVolumeUI(sound) {
  const sliders = [...document.querySelectorAll('input.vol-slider')];
  const mute = [...document.querySelectorAll('.vol-mute')];
  const sync = () => {
    for (const s of sliders) { s.value = String(Math.round(sound.volume * 100)); s.style.setProperty('--p', (sound.muted ? 0 : sound.volume * 100) + '%'); s.classList.toggle('off', sound.muted); }
    for (const m of mute) m.classList.toggle('off', sound.muted);
    document.getElementById('btn-mute')?.classList.toggle('off', sound.muted);
    for (const o of document.querySelectorAll('.vol-val')) o.textContent = sound.muted ? 'muted' : Math.round(sound.volume * 100) + '%';
  };
  sound._uiSync = sync;
  for (const s of sliders) {
    s.addEventListener('input', () => { sound.init(); sound.setVolume(+s.value / 100); });
    s.addEventListener('keydown', (e) => e.stopPropagation()); // arrows must not steer
  }
  for (const m of mute) m.addEventListener('click', () => { sound.init(); sound.setMuted(!sound.muted); });
  sync();
}
