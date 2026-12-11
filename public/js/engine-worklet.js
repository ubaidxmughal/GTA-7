// [audio] Physically-inspired engine synth running in an AudioWorklet (no samples: recorded multi-rpm engine loops
// with a CC0 licence could not be found, so this builds the sound the way an engine makes it).
//   crank phase -> firing events per cylinder (firing order, uneven pulses, jitter, misfires)
//   -> pressure pulse -> exhaust resonances (fixed formants: pipe + muffler "boom") -> pipe-reflection comb
//   + combustion noise burst + valve-train tick + intake noise -> soft clip.
// Because the resonances stay put while the firing rate sweeps, the tone changes character with rpm like a real exhaust.
class Biq {
  constructor() { this.z1 = this.z2 = this.b0 = this.b1 = this.b2 = this.a1 = this.a2 = 0; }
  bp(f, Q, sr) {
    const w = (2 * Math.PI * Math.min(f, sr * 0.45)) / sr, al = Math.sin(w) / (2 * Q), a0 = 1 + al;
    this.b0 = al / a0; this.b1 = 0; this.b2 = -al / a0; this.a1 = (-2 * Math.cos(w)) / a0; this.a2 = (1 - al) / a0;
  }
  hp(f, Q, sr) {
    const w = (2 * Math.PI * Math.min(f, sr * 0.45)) / sr, al = Math.sin(w) / (2 * Q), c = Math.cos(w), a0 = 1 + al;
    this.b0 = (1 + c) / 2 / a0; this.b1 = -(1 + c) / a0; this.b2 = this.b0; this.a1 = (-2 * c) / a0; this.a2 = (1 - al) / a0;
  }
  run(x) {
    const y = this.b0 * x + this.z1;
    this.z1 = this.b1 * x - this.a1 * y + this.z2;
    this.z2 = this.b2 * x - this.a2 * y;
    return y;
  }
}

class EngineProc extends AudioWorkletProcessor {
  static get parameterDescriptors() {
    const k = (name, v, max) => ({ name, defaultValue: v, minValue: 0, maxValue: max, automationRate: 'k-rate' });
    return [k('rpm', 800, 20000), k('load', 0, 1), k('gain', 0, 4), k('stage', 0, 3), k('dmg', 0, 1)];
  }
  constructor() {
    super();
    this.cfg = null;
    this.ph = Math.random();
    this.rpm = 800; this.load = 0; this.lfo = 0;
    this.e = 0; this.lp = 0; this.nb = 0; this.tk = 0; this.crk = 0; this.crkT = 0;
    this.res = [new Biq(), new Biq(), new Biq()];
    this.nBp = new Biq(); this.nHp = new Biq(); this.inLp = 0; this.inBp = new Biq();
    this.cbuf = new Float32Array(2048); this.cw = 0;
    this.gl = 0; this.rn = 22222;
    this.port.onmessage = (m) => { this.cfg = m.data; this.port.postMessage(1); };
  }
  rand() { this.rn = (this.rn * 1664525 + 1013904223) | 0; return (this.rn >>> 0) / 4294967296; }
  process(_in, outs, params) {
    const out = outs[0][0], cfg = this.cfg;
    if (!cfg) { out.fill(0); return true; }
    const sr = sampleRate, n = out.length;
    const gain = params.gain[0];
    if (gain < 0.0005 && this.gl < 0.0005) { out.fill(0); this.gl = gain; return true; }
    this.gl = gain;
    const rpmT = params.rpm[0], loadT = params.load[0], stage = params.stage[0], dmg = params.dmg[0];
    const rpmN = Math.min(1, Math.max(0, (rpmT - cfg.idle) / (cfg.red - cfg.idle)));
    const a0 = 0.012, a1 = 0.004; // smoothing per block
    // block-level filter setup
    const st = stage * 0.04;
    const ld = this.load;
    for (let i = 0; i < 3; i++) {
      const f = cfg.form[i];
      this.res[i].bp(f[0] * (1 - st) * (1 + 0.06 * rpmN), f[1], sr);
    }
    this.nBp.bp(cfg.combF * (1 + 0.5 * rpmN), 0.9, sr);
    this.nHp.hp(cfg.tickF, 0.7, sr);
    this.inBp.bp(cfg.inF * (0.6 + 0.9 * rpmN), 1.2, sr);
    const lpc = Math.exp((-2 * Math.PI * (cfg.lp0 + cfg.lpLoad * ld + cfg.lpRpm * rpmN) * (1 + 0.18 * stage)) / sr);
    const D = Math.min(2040, Math.max(8, Math.round((cfg.pipeMs * 0.001) * sr)));
    const fb = Math.min(0.72, cfg.fb + 0.06 * stage);
    const drive = cfg.drive * (1 + 0.3 * stage);
    const outG = cfg.out * gain * (1 + 0.16 * stage);
    const dE = Math.exp(-1 / (cfg.pulseMs * 0.001 * sr)), dB = Math.exp(-1 / (0.007 * sr)), dT = Math.exp(-1 / (0.0012 * sr)), dK = Math.exp(-1 / (0.016 * sr));
    const fire = cfg.ang.length;
    const misP = dmg * 0.45;
    const crackle = (stage >= 2 ? (stage >= 3 ? 1 : 0.4) : 0) * (ld < 0.12 && rpmN > 0.3 ? 1 : 0);
    for (let s = 0; s < n; s++) {
      this.rpm += (rpmT - this.rpm) * a0;
      this.load += (loadT - this.load) * a1;
      this.lfo += 5.3 / sr; if (this.lfo > 1) this.lfo -= 1;
      const wob = 1 + (cfg.wob * (1 - rpmN) + dmg * 0.03) * Math.sin(6.2832 * this.lfo) * (0.5 + this.rand());
      const dph = (this.rpm * wob) / 120 / sr;
      const prev = this.ph;
      this.ph += dph;
      let wrapped = false;
      if (this.ph >= 1) { this.ph -= 1; wrapped = true; }
      for (let k = 0; k < fire; k++) {
        const a = cfg.ang[k];
        if (wrapped ? (prev < a || this.ph >= a) : (prev < a && this.ph >= a)) {
          if (misP > 0 && this.rand() < misP) continue;
          const amp = cfg.amp[k] * (1 + cfg.jit * (this.rand() * 2 - 1)) * (0.3 + 0.7 * this.load);
          this.e += amp;
          this.nb += amp * (0.4 + 0.6 * this.load) * (1 + dmg);
          this.tk += 1;
        }
      }
      this.e *= dE; this.nb *= dB; this.tk *= dT;
      this.lp = this.e + (this.lp - this.e) * lpc; // muffler lowpass on the pulse
      const x = this.lp;
      let body = x * cfg.gl;
      body += this.res[0].run(x) * cfg.form[0][2] + this.res[1].run(x) * cfg.form[1][2] + this.res[2].run(x) * cfg.form[2][2];
      const c = body + fb * this.cbuf[(this.cw - D + 2048) & 2047];
      this.cbuf[this.cw] = c; this.cw = (this.cw + 1) & 2047;
      const w = this.rand() * 2 - 1;
      let y = c;
      y += this.nBp.run(w) * this.nb * cfg.comb;
      y += this.nHp.run(w) * this.tk * (cfg.tick + dmg * 0.25);
      this.inLp += (w - this.inLp) * 0.15;
      y += this.inBp.run(w) * cfg.intake * (0.15 + 0.85 * this.load) * (0.25 + rpmN);
      if (crackle) { // exhaust crackle on the overrun: random pops (low thump + noise crack)
        if (this.crk < 0.01 && this.rand() < 0.0009 * crackle) { this.crk = 0.7 + this.rand() * 0.6; this.crkT = 0; }
      }
      if (this.crk > 0.001) { this.crkT += 6.2832 * 150 / sr; y += (w * 0.8 + Math.sin(this.crkT) * 0.9) * this.crk; this.crk *= dK; }
      const t = y * drive;
      out[s] = Math.tanh(t) * outG;
    }
    return true;
  }
}
registerProcessor('m2-engine', EngineProc);
