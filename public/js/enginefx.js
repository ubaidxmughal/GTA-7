// [damage] Engine-upgrade feel: per-stage exhaust note, turbo spool whistle + blow-off "pssh" on lift-off (Stage 2+ or a
// turbo kit), louder exhaust at Stage 2/3, backfire pops + exhaust flames on lift-off / downshift at Stage 3, nitro purge.
// Layers its own WebAudio nodes on top of audio.js's Sound (sound.ctx / sound.master / sound._burst / sound._tone).
const rnd = (a) => (Math.random() * 2 - 1) * a;

export class EngineFx {
  constructor(sound, effects) {
    this.s = sound;
    this.fx = effects;
    this.ready = false;
    this.boost = 0;
    this.thr = 0;
    this.gear = 1;
    this.nitro = false;
    this.pops = 0;
    this.popT = 0;
    this.carry = 0;
  }

  _init() {
    const s = this.s, c = s.ctx;
    if (!c || this.ready) return;
    this.ready = true;
    // turbo whistle: a thin sine + band-passed noise "spool"
    this.tOsc = c.createOscillator();
    this.tOsc.type = 'sine';
    this.tOsc.frequency.value = 1500;
    this.tGain = c.createGain();
    this.tGain.gain.value = 0;
    this.tOsc.connect(this.tGain).connect(s.master);
    this.tOsc.start();
    this.tNoise = s._loop('bandpass', 3200, 4);
    // exhaust rumble: low-passed noise whose level grows with the stage
    this.ex = s._loop('lowpass', 220, 0.8);
    this.ex2 = s._loop('bandpass', 520, 1.4); // rasp
  }

  // st: { stage, turbo(0..2), throttle, rpm, speed, gear, nitroOn, braking, crashed, x, z, hl, yaw }
  update(dt, st, ground) {
    const s = this.s, c = s.ctx;
    if (!c) return;
    this._init();
    const stage = st.stage | 0, turbo = Math.max(st.turbo | 0, stage >= 2 ? 1 : 0);
    const thr = st.crashed ? 0 : st.throttle;
    // --- turbo spool (lags the throttle, drops fast on lift)
    const target = thr * Math.min(1, 0.25 + st.rpm * 0.9) * (st.speed > 1 ? 1 : 0.2);
    this.boost += (target - this.boost) * Math.min(1, dt * (target > this.boost ? 1.6 : 4.5));
    const b = this.boost * (turbo ? 1 : 0) * (st.crashed ? 0 : 1);
    s._set(this.tOsc.frequency, 1700 + b * 3600 + (turbo > 1 ? 400 : 0), 0.05);
    s._set(this.tGain.gain, b * b * (turbo > 1 ? 0.045 : 0.03), 0.06);
    s._set(this.tNoise.g.gain, b * b * (turbo > 1 ? 0.1 : 0.06), 0.06);
    s._set(this.tNoise.f.frequency, 2400 + b * 3000, 0.06);
    // --- exhaust: louder per stage, more with load
    const lvl = [0, 0.07, 0.15, 0.24][stage] * (st.crashed || s.samplesOn ? 0 : 1); // [audio] the worklet engine now carries most of the exhaust note; [sound] recorded engine has its own exhaust layer
    s._set(this.ex.g.gain, lvl * (0.35 + 0.65 * thr) * (0.5 + st.rpm * 0.6), 0.06);
    s._set(this.ex.f.frequency, 160 + st.rpm * 260 * (1 + stage * 0.2), 0.06);
    s._set(this.ex2.g.gain, stage >= 2 && !s.samplesOn ? (stage === 3 ? 0.05 : 0.025) * thr * st.rpm : 0, 0.06); // [audio] quieter: the worklet carries the rasp; [sound] off with the recorded engine
    s._set(this.ex2.f.frequency, 380 + st.rpm * 700, 0.06);

    if (!st.crashed) {
      const lift = this.thr > 0.55 && thr < 0.15 && st.rpm > 0.38 && st.speed > 8;
      const down = st.gear < this.gear && st.speed > 10;
      if (lift && turbo) this._blowOff(this.boost);
      if ((lift || down) && stage >= 3) this._backfire(st, lift ? 3 + (Math.random() * 3) | 0 : 2, ground);
      else if ((lift || down) && stage === 2 && Math.random() < 0.35) this._backfire(st, 1, ground);
      if (this.nitro && !st.nitroOn) {
        // nitro purge: hiss + a couple of pops
        if (!s.sample?.('purge', 1)) s._burst(0.45, 'highpass', 5200, 2200, 0.35, 1); // [sound] recorded air release
        if (stage >= 2) this._backfire(st, 2, ground);
      }
      this.nitro = st.nitroOn;
      this.thr = thr;
      this.gear = st.gear;
    } else this.thr = 0;
    // scheduled pops (spaced out)
    if (this.pops > 0) {
      this.popT -= dt;
      if (this.popT <= 0) {
        this.pops--;
        this.popT = 0.05 + Math.random() * 0.09;
        this._pop(st);
      }
    }
  }

  _blowOff(boost) {
    if (boost < 0.3) return;
    const v = Math.min(1, boost * 1.1);
    if (this.s.sample?.('blowoff', v)) return; // [sound] recorded "pssh"
    this.s._burst(0.5, 'bandpass', 5200, 1500, 0.38 * v, 1.2);
    this.s._burst(0.3, 'highpass', 4000, 2500, 0.18 * v, 0.7);
    this.s._tone(2400, 0.4, 'sine', 0.05 * v, 0, 700); // the flutter's pitch fall
  }

  _backfire(st, n, ground) {
    this.pops = Math.max(this.pops, n);
    this.popT = Math.min(this.popT, 0.02);
    this.ground = ground;
  }

  _pop(st) {
    const s = this.s;
    if (!s.sample?.('backfire', 0.75 + Math.random() * 0.25)) { // [sound] recorded backfire / anti-lag pops
      s._burst(0.12, 'lowpass', 1600, 180, 0.55, 1);
      s._tone(150 + Math.random() * 60, 0.09, 'square', 0.14, 0, 70);
      s._burst(0.05, 'highpass', 3500, 2500, 0.18, 1);
    }
    // flames out of the tail pipes
    const e = this.fx;
    if (!e) return;
    this.lastPop = performance.now();
    e.flash.position.set(st.x, 0.6, st.z + st.hl + 1.2);
    e.flash.intensity = Math.max(e.flash.intensity, 110);
    e.flashT = Math.max(e.flashT, 0.5);
    const rz = st.z + st.hl + 0.1;
    const pipes = st.pipes || [-0.5, 0.5];
    for (const px of pipes) {
      for (let i = 0; i < 7; i++) {
        e.fire.emit(st.x + px + rnd(0.04), 0.34 + rnd(0.04), rz, rnd(0.5), rnd(0.4) + 0.2, -st.speed * 0.97 + 5 + Math.random() * 6, 0.14 + Math.random() * 0.16, 0.22, 0.8 + Math.random() * 0.4,
          [1, 0.88, 0.5, 1], [1, 0.32, 0.03, 0], 0, 0.5);
      }
      e.sparkBurst(st.x + px, 0.33, rz, 4, 0, -st.speed * 0.8, 2.5);
    }
  }
}
