// [rest] Fuel system: tank per vehicle, consumption by speed / throttle / nitro / engine stage, HUD gauge + low-fuel
// warning + "next service area" line, fuel on/off setting. State lives in S.fuel = { litres, capacity, enabled, grade }.
// The refuelling stop, tow and workshop UI are in rest.js. Everything here is client-local (never part of the shared sim).
import { SERVICE_AREAS_LIST } from './restlayout.js';
import { fmtRs } from './tuning.js';

// capacity (litres) and range: how many game-km a full tank lasts at race pace (~45 m/s, mostly flat out).
// Tuned so a full Lahore -> Islamabad run needs about one stop for the thirsty cars; bikes sip.
export const TANK = {
  cd70: { cap: 4.5, range: 520 },
  superbike: { cap: 17, range: 235 },
  mehran: { cap: 28, range: 285 },
  corolla: { cap: 50, range: 235 },
  civic: { cap: 47, range: 215 },
  landcruiser: { cap: 93, range: 175 },
};
export const FUEL_GRADES = {
  petrol: { name: 'Petrol', ur: 'پٹرول', price: 264.61, eff: 1 },
  hioctane: { name: 'Hi-Octane', ur: 'ہائی آکٹین', price: 298.5, eff: 0.93 },
  diesel: { name: 'Diesel', ur: 'ڈیزل', price: 272.98, eff: 1 },
};
export const gradesFor = (vk) => (vk === 'landcruiser' ? ['diesel'] : ['petrol', 'hioctane']);
export const LOW_FRACTION = 0.16;

const KEY = 'm2.fuel';
export function fuelMode() {
  try {
    return localStorage.getItem(KEY) || 'auto';
  } catch {
    return 'auto';
  }
}
export function setFuelMode(m) {
  try {
    localStorage.setItem(KEY, m);
  } catch {}
}
// default: on for long routes, off for the sprint
export function fuelEnabled(route) {
  const m = fuelMode();
  if (m === 'on') return true;
  if (m === 'off') return false;
  return !!route && route.to - route.from > 60;
}

const css = `
#fuel-hud{display:flex;align-items:center;gap:7px;margin:6px 0 2px;justify-content:flex-end}
#fuel-hud .ic{font-style:normal;font-size:13px;font-weight:900;color:#f5c542;border:2px solid #f5c542;border-radius:5px;padding:0 4px;line-height:1.25}
#fuel-hud .bar{flex:1;min-width:60px;height:9px;background:rgba(255,255,255,.12);border-radius:5px;overflow:hidden}
#fuel-hud .bar i{display:block;height:100%;width:100%;background:linear-gradient(90deg,#18a058,#f5c542);transition:width .2s}
#fuel-hud b{font-size:14px;min-width:46px;text-align:right}
#fuel-hud.low .ic,#fuel-hud.low b{color:#ff6b5e;border-color:#ff6b5e}
#fuel-hud.low .bar i{background:#e5383b}
#fuel-hud.low{animation:fuelblink 1s steps(2,jump-none) infinite}
#fuel-hud.empty b{color:#ff6b5e}
@keyframes fuelblink{50%{opacity:.45}}
#fuel-next{font-size:11px;font-weight:800;letter-spacing:.08em;color:var(--muted);text-align:right;white-space:nowrap}
#fuel-next.near{color:#f5c542}
@media (max-width:760px){#fuel-hud b{font-size:12px;min-width:38px}#fuel-next{font-size:10px}}
`;

export class Fuel {
  constructor(S, profile) {
    this.S = S;
    this.profile = profile;
    this.lowWarned = false;
    this.emptyWarned = false;
    this.nextKm = null;
    this._mount();
  }
  _mount() {
    const st = document.createElement('style');
    st.textContent = css;
    document.head.appendChild(st);
    const sp = document.getElementById('speedo');
    this.root = document.createElement('div');
    this.root.id = 'fuel-hud';
    this.root.innerHTML = '<i class="ic">FUEL</i><div class="bar"><i></i></div><b>0 L</b>';
    this.next = document.createElement('div');
    this.next.id = 'fuel-next';
    if (sp) {
      const nitroUnit = sp.querySelectorAll('.unit')[1];
      sp.insertBefore(this.root, nitroUnit ? nitroUnit.nextSibling : null);
      sp.insertBefore(this.next, this.root.nextSibling);
    }
    this.bar = this.root.querySelector('.bar i');
    this.txt = this.root.querySelector('b');
    this.root.classList.add('hidden');
    this.next.classList.add('hidden');
    // lobby setting: Fuel system auto / on / off (local to this player)
    const host = document.getElementById('host-note');
    if (host && !document.getElementById('set-fuel')) {
      const lab = document.createElement('label');
      lab.innerHTML = 'Fuel system <select id="set-fuel"><option value="auto">Auto (long routes)</option><option value="on">On</option><option value="off">Off</option></select>';
      host.parentNode.insertBefore(lab, host);
      const sel = lab.querySelector('select');
      sel.value = fuelMode();
      sel.onchange = () => setFuelMode(sel.value);
    }
  }

  // new race: full tank (or no fuel system)
  begin(vk, route, stage = 0) {
    const t = TANK[vk] || TANK.corolla;
    const on = vk !== 'horse' && fuelEnabled(route); // [rest] merge: the horse runs on stamina, not petrol
    this.vk = vk;
    this.stage = stage;
    this.t = t;
    this.S.fuel = { litres: t.cap, capacity: t.cap, enabled: on, grade: gradesFor(vk)[0] };
    this.lowWarned = this.emptyWarned = false;
    this.stalled = false;
    this.root.classList.toggle('hidden', !on);
    this.next.classList.toggle('hidden', !on);
    this._shown = null;
  }
  end() {
    this.root.classList.add('hidden');
    this.next.classList.add('hidden');
    this.S.fuel = null;
  }
  get on() {
    return !!this.S.fuel?.enabled;
  }
  get empty() {
    return this.on && this.S.fuel.litres <= 0.001;
  }
  // engine dead without fuel: no throttle, no nitro
  filter(inp) {
    if (!this.empty) return inp;
    return { throttle: 0, brake: inp.brake, steer: inp.steer, nitro: false, horn: inp.horn };
  }
  // burn fuel for dt seconds of driving
  update(dt, p, inp, hud) {
    const f = this.S.fuel;
    if (!f || !f.enabled || !this.t) return;
    if (!p.crashed && f.litres > 0) {
      const v = p.speed;
      const perM = this.t.cap / (this.t.range * 100);
      const aero = 0.55 + 0.45 * (v / 45) ** 2;
      const load = 0.75 + 0.35 * (inp?.throttle || 0);
      const rate = ((perM * v * aero * load) / 1.065) * (p.nitroOn ? 2.3 : 1) * (1 + 0.1 * this.stage) * (FUEL_GRADES[f.grade]?.eff ?? 1);
      const idle = perM * 45 * 0.07; // engine ticking over
      f.litres = Math.max(0, f.litres - (rate * dt + idle * dt));
    }
    if (f.litres <= f.capacity * LOW_FRACTION && !this.lowWarned) {
      this.lowWarned = true;
      hud?.popup('LOW FUEL - FIND A PUMP', 'bad');
    }
    if (f.litres > f.capacity * (LOW_FRACTION + 0.08)) this.lowWarned = false;
    if (f.litres <= 0.001 && !this.emptyWarned) {
      this.emptyWarned = true;
      hud?.bigText('OUT OF FUEL', 'Coasting to a stop...', 'crash', 3);
    }
    if (f.litres > 0.5) this.emptyWarned = false;
  }
  // gauge + "next service area" line
  hudUpdate(km, areaDist) {
    const f = this.S.fuel;
    if (!f || !f.enabled) return;
    const frac = f.litres / f.capacity;
    const key = Math.round(f.litres * 2) + '|' + Math.round(f.capacity);
    if (key !== this._shown) {
      this._shown = key;
      this.bar.style.width = (frac * 100).toFixed(1) + '%';
      this.txt.textContent = (f.litres >= 10 ? Math.round(f.litres) : f.litres.toFixed(1)) + ' L';
    }
    this.root.classList.toggle('low', frac <= LOW_FRACTION);
    this.root.classList.toggle('empty', f.litres <= 0.001);
    const next = this.nextArea(km);
    if (next) {
      const d = next.km - km;
      const t = d < 0.45 ? 'IN THE SERVICE AREA' : `NEXT PUMP ${next.name.replace(' Service Area', '').toUpperCase()} · ${d.toFixed(0)} km`;
      if (this.next.textContent !== t) this.next.textContent = t;
      this.next.classList.toggle('near', d < 6 || frac <= LOW_FRACTION);
    } else if (this.next.textContent !== 'NO MORE SERVICE AREAS') this.next.textContent = 'NO MORE SERVICE AREAS';
  }
  nextArea(km) {
    // the lane opens ~3 km (game) before the forecourt; count a service area until we are through it
    let best = null;
    for (const a of SERVICE_AREAS_LIST) if (a.km > km - 1.2 && (!best || a.km < best.km)) best = a;
    return best;
  }
}
export { fmtRs };
