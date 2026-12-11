// [audio] Per-vehicle engine characters for engine-worklet.js (idle/red rpm, cylinder layout, exhaust formants ...).
const even = (n, amps) => ({ ang: Array.from({ length: n }, (_, i) => i / n), amp: amps || Array.from({ length: n }, (_, i) => 1 - 0.04 * ((i * 7) % 3)) });
const P = (o) => Object.assign({
  idle: 800, red: 6200, jit: 0.05, wob: 0.012, pulseMs: 0.5, // pulseMs: pressure-pulse decay
  form: [[110, 4, 1.0], [220, 4, 0.8], [420, 3, 0.5]], // exhaust resonances [Hz, Q, gain]
  lp0: 700, lpLoad: 1800, lpRpm: 700, gl: 0.6, pipeMs: 2.6, fb: 0.28,
  comb: 0.5, combF: 1400, tick: 0.05, tickF: 3500, intake: 0.05, inF: 900, drive: 1.4, out: 0.5,
}, o);

export const ENGINES = {
  // 796 cc four: thin, buzzy, revvy
  mehran: P({ ...even(4), idle: 950, red: 6400, form: [[140, 4, 1.0], [300, 4, 0.9], [620, 3, 0.7]], lp0: 900, lpLoad: 2200, lpRpm: 1200, gl: 0.5, comb: 0.6, tick: 0.09, intake: 0.07, jit: 0.07, out: 0.46 }),
  // 660 cc three-pot: lumpy, ratty
  alto: P({ ...even(3), idle: 950, red: 6200, form: [[130, 4, 1.0], [280, 4, 0.9], [560, 3, 0.7]], lp0: 900, lpLoad: 2300, lpRpm: 1200, gl: 0.5, comb: 0.65, tick: 0.1, intake: 0.07, jit: 0.1, wob: 0.02, out: 0.46 }),
  // 1.8 L four: smooth, mellow
  corolla: P({ ...even(4), idle: 750, red: 6200, form: [[95, 5, 1.0], [190, 4, 0.8], [380, 3, 0.45]], lp0: 600, lpLoad: 1500, lpRpm: 800, gl: 0.7, comb: 0.35, tick: 0.035, intake: 0.05, jit: 0.035, out: 0.5 }),
  // sporty 1.8 four: crisper, higher cut, intake howl
  civic: P({ ...even(4), idle: 800, red: 7000, form: [[105, 5, 1.0], [235, 4, 0.9], [470, 3, 0.65]], lp0: 800, lpLoad: 2400, lpRpm: 1400, gl: 0.6, comb: 0.45, tick: 0.05, intake: 0.1, inF: 1300, jit: 0.03, out: 0.5 }),
  // cross-plane V8: deep burble, uneven bank pulses
  landcruiser: P({ ang: Array.from({ length: 8 }, (_, i) => i / 8), amp: [1, 0.55, 0.85, 0.7, 1, 0.5, 0.8, 0.72], idle: 650, red: 5200, form: [[62, 5, 1.2], [125, 5, 1.0], [250, 4, 0.7]], lp0: 380, lpLoad: 1100, lpRpm: 500, gl: 0.9, pipeMs: 3.4, fb: 0.36, comb: 0.3, tick: 0.03, intake: 0.05, jit: 0.1, wob: 0.015, pulseMs: 0.8, drive: 1.6, out: 0.55 }),
  // turbo-diesel pick-ups / vans: clatter
  diesel4: P({ ...even(4), idle: 780, red: 4200, form: [[85, 5, 1.1], [175, 4, 0.8], [350, 3, 0.5]], lp0: 520, lpLoad: 1100, lpRpm: 600, gl: 0.8, comb: 1.1, combF: 1100, tick: 0.2, tickF: 2600, intake: 0.05, jit: 0.07, drive: 1.6, out: 0.5 }),
  // heavy diesel six (trucks / coaches / tankers)
  diesel6: P({ ...even(6), idle: 620, red: 2600, form: [[58, 5, 1.2], [118, 4, 0.9], [240, 3, 0.55]], lp0: 380, lpLoad: 900, lpRpm: 450, gl: 0.9, pipeMs: 3.2, comb: 1.25, combF: 900, tick: 0.22, tickF: 2200, intake: 0.07, jit: 0.07, wob: 0.015, drive: 1.7, out: 0.55 }),
  tractor: P({ ...even(4), idle: 650, red: 2400, form: [[60, 5, 1.2], [120, 4, 0.9], [260, 3, 0.6]], lp0: 360, lpLoad: 800, lpRpm: 380, gl: 0.9, comb: 1.2, combF: 850, tick: 0.25, tickF: 2000, jit: 0.1, wob: 0.02, drive: 1.7, out: 0.55 }),
  // 70 cc single: one tinny thump per two revolutions
  bike70: P({ ang: [0], amp: [1.3], idle: 1500, red: 9000, form: [[220, 4, 1.0], [520, 4, 1.0], [980, 3, 0.8]], lp0: 1100, lpLoad: 2400, lpRpm: 1800, gl: 0.4, pipeMs: 1.8, fb: 0.3, comb: 0.5, combF: 1800, tick: 0.12, tickF: 4000, intake: 0.05, jit: 0.1, wob: 0.03, pulseMs: 0.45, drive: 1.5, out: 0.45 }),
  // 1000 cc inline four superbike: raspy scream
  bike1000: P({ ...even(4), idle: 1300, red: 12500, form: [[240, 5, 1.0], [520, 5, 0.9], [1050, 4, 0.8]], lp0: 1500, lpLoad: 3600, lpRpm: 3200, gl: 0.3, pipeMs: 1.4, fb: 0.32, comb: 0.55, combF: 2400, tick: 0.06, tickF: 4500, intake: 0.16, inF: 1800, jit: 0.025, wob: 0.01, drive: 1.5, out: 0.45 }),
};
const MAP = { mehran: 'mehran', alto: 'alto', cultus: 'alto', bolan: 'mehran', corolla: 'corolla', city: 'corolla', civic: 'civic', police: 'civic', landcruiser: 'landcruiser', fortuner: 'diesel4', hilux: 'diesel4', hiace: 'diesel4', coach: 'diesel6', truck: 'diesel6', tanker: 'diesel6', tractor: 'tractor', bike70: 'bike70', bike1000: 'bike1000' };
export const engineKey = (model) => MAP[model] || 'corolla';
export const engineProfile = (model) => ENGINES[engineKey(model)];
// player rpm (0.15 idle .. 1.0 redline-ish) -> real rpm for a profile
export const realRpm = (prof, rpm) => prof.idle + (prof.red - prof.idle) * Math.min(1.08, Math.max(0, (rpm - 0.15) / 0.85));
