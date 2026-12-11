// DOM side: menu, garage, lobby, results, HUD and toasts.
import { mountPlateEditor } from './plates.js'; // [plates]
import { PLAYER_VEHICLES, PLAYER_COLORS, ROUTES, WEATHER, PLACES, SERVICE } from './config.js';
import * as Tune from './tuning.js';
import { renderRepair } from './damage.js'; // [damage]

export const $ = (id) => document.getElementById(id);
const el = (tag, cls, text) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
};

export function screen(name) {
  for (const id of ['menu', 'lobby', 'results', 'pause', 'tune', 'showroom']) $(id).classList.toggle('hidden', id !== name); // [menu2] + showroom
}

export function toast(text, kind = '') {
  const t = el('div', 'toast ' + kind, text);
  $('toasts').appendChild(t);
  setTimeout(() => t.classList.add('out'), 3200);
  setTimeout(() => t.remove(), 3800);
}

export const fmtTime = (ms) => {
  if (ms == null || !Number.isFinite(ms)) return '—';
  const s = Math.max(0, ms / 1000);
  const m = Math.floor(s / 60);
  return `${m}:${(s - m * 60).toFixed(1).padStart(4, '0')}`;
};
export const ordinal = (n) => n + (['th', 'st', 'nd', 'rd'][(n % 100 >> 3) ^ 1 && n % 10] || 'th');

// ------------------------------------------------------------------ garage (name, vehicle, colour)
const NAMES = ['Ali', 'Sana', 'Bilal', 'Ayesha', 'Hamza', 'Zara', 'Usman', 'Hira', 'Fahad', 'Maryam', 'Danish', 'Iqra'];
export function loadProfile() {
  let p = null;
  try {
    p = JSON.parse(localStorage.getItem('m2-profile'));
  } catch {}
  if (!p || !PLAYER_VEHICLES[p.vehicle]) {
    p = { name: NAMES[Math.floor(Math.random() * NAMES.length)] + Math.floor(10 + Math.random() * 90), vehicle: 'corolla', color: PLAYER_COLORS[0] };
  }
  if (typeof p.color !== 'string' || !/^#[0-9a-f]{6}$/i.test(p.color)) p.color = PLAYER_COLORS[0]; // [integrate] partial/old profiles crashed crash() (profile.color.slice)
  if (typeof p.name !== 'string' || !p.name.trim()) p.name = NAMES[Math.floor(Math.random() * NAMES.length)] + Math.floor(10 + Math.random() * 90); // [integrate]
  return Tune.initProfile(p); // wallet + per-vehicle stage tune
}
export function saveProfile(p) {
  try {
    localStorage.setItem('m2-profile', JSON.stringify(p));
  } catch {}
}

// stat bars: stock part (green) + the gain from the tune (gold)
const STAT_MAX = { top: 95, accel: 17.5, grip: 1.5, brake: 26, nitro: 5.5, tough: 5 };
function statBar(cls, label, ur) {
  const row = el('div', cls);
  const track = el('em');
  const base = el('i');
  const gain = el('i', 'gain');
  track.append(base, gain);
  const lab = el('span', '', label);
  if (ur) lab.appendChild(el('span', 'ur', ur));
  row.append(lab, track);
  return {
    row,
    set(b, t, max) {
      const bw = Math.max(0, Math.min(1, b / max)) * 100, tw = Math.max(0, Math.min(1, t / max)) * 100;
      base.style.width = bw.toFixed(1) + '%';
      gain.style.width = Math.max(0, tw - bw).toFixed(1) + '%';
    },
  };
}

export class Garage {
  constructor(profile, onChange) {
    this.p = profile;
    this.onChange = onChange;
    this.root = $('garage');
    const name = $('name');
    name.value = profile.name;
    name.addEventListener('input', () => {
      this.p.name = name.value.trim().slice(0, 16) || 'Driver';
      this._changed('name');
    });
    const cards = $('vehicles');
    this.cards = {};
    this.refs = {};
    this.onShop = null; // set by main: open/close the Stage Tune Garage screen
    for (const [key, v] of Object.entries(PLAYER_VEHICLES)) {
      const c = el('button', 'vcard');
      c.type = 'button';
      c.append(el('b', '', v.name), el('span', 'kind', v.kind === 'bike' ? 'BIKE' : v.kind === 'horse' ? 'HORSE' : 'CAR'), el('small', '', v.blurb));
      const stats = el('div', 'stats');
      const bars = ['Speed', 'Accel', 'Grip', 'Tough'].map((label) => statBar('stat', label));
      for (const b of bars) stats.appendChild(b.row);
      c.appendChild(stats);
      const foot = el('div', 'vfoot');
      const top = el('span', 'top');
      const badge = el('span', 'stage hidden');
      foot.append(top, badge);
      c.appendChild(foot);
      c.addEventListener('click', () => this.select(key));
      cards.appendChild(c);
      this.cards[key] = c;
      this.refs[key] = { bars, top, badge };
    }
    const sw = $('colors');
    this.sw = {};
    for (const col of PLAYER_COLORS) {
      const b = el('button', 'swatch');
      b.type = 'button';
      b.style.background = col;
      b.title = col;
      b.addEventListener('click', () => {
        if (this.locked) return;
        this.p.color = col;
        this._sync();
        this._changed('color');
      });
      sw.appendChild(b);
      this.sw[col] = b;
    }
    $('btn-tune').addEventListener('click', () => {
      if (!this.locked && this.onShop) this.onShop(true);
    });
    this.shop = new TuneShop(this);
    this._sync();
    this.refresh();
  }
  select(key) {
    if (this.locked || !PLAYER_VEHICLES[key]) return;
    this.p.vehicle = key;
    this._sync();
    this._changed('vehicle');
    if (this.shop.open) this.shop.render();
  }
  _sync() {
    for (const [k, c] of Object.entries(this.cards)) c.classList.toggle('sel', k === this.p.vehicle);
    for (const [k, b] of Object.entries(this.sw)) b.classList.toggle('sel', k === this.p.color);
  }
  // stat bars, top speed and STAGE badges reflect each vehicle's tune; wallet
  refresh() {
    for (const [key, r] of Object.entries(this.refs)) {
      const v = PLAYER_VEHICLES[key];
      const t = Tune.tuneOf(this.p, key);
      const s = Tune.tunedSpec(key, t);
      r.bars[0].set(v.top, s.top, STAT_MAX.top);
      r.bars[1].set(v.accel, s.accel, STAT_MAX.accel);
      r.bars[2].set(v.handling, s.handling, STAT_MAX.grip);
      r.bars[3].set(v.tough, v.tough, STAT_MAX.tough);
      r.top.textContent = Math.round(s.top * 3.6) + ' km/h';
      const st = Tune.stageOf(t);
      r.badge.textContent = st ? `STAGE ${st}` : '';
      r.badge.classList.toggle('hidden', !st);
    }
    $('wallet').textContent = Tune.fmtRs(this.p.money);
    if (this.shop && this.shop.open) this.shop.render();
  }
  _changed(what) {
    saveProfile(this.p);
    if (what === 'tune' || what === 'money') this.refresh();
    this.onChange(what);
  }
  mount(hostId) {
    $(hostId).appendChild(this.root);
  }
  set locked(v) {
    this._locked = v;
    this.root.classList.toggle('locked', v);
  }
  get locked() {
    return this._locked;
  }
}

// ------------------------------------------------------------------ lobby
export function fillSettings(onChange) {
  const add = (sel, obj, label) => {
    for (const [k, v] of Object.entries(obj)) {
      const o = el('option', '', label(v));
      o.value = k;
      sel.appendChild(o);
    }
    sel.addEventListener('change', () => onChange(sel.dataset.key, sel.value));
  };
  add($('set-route'), ROUTES, (r) => `${r.name} (${r.mins})`);
  add($('set-weather'), WEATHER, (w) => w.name);
  add($('set-traffic'), { light: 'Light', normal: 'Normal', heavy: 'Heavy (rush hour)' }, (v) => v);
}

export function renderLobby(L, myId) {
  $('room-code').textContent = L.code;
  const solo = L.code === 'SOLO';
  $('room-box').classList.toggle('solo', solo);
  const share = $('share');
  share.textContent = '';
  if (!solo) {
    share.appendChild(el('div', '', 'Friends: open the game and join with this code. On another computer, also enter this address:')); // [integrate]
    const urls = new Set();
    if (!/^(localhost|127\.)/.test(location.hostname)) urls.add(location.origin);
    for (const u of L.lan || []) urls.add(u);
    for (const u of urls) share.appendChild(el('code', '', u.replace(/^https?:\/\//, ''))); // [integrate] ip:port, as typed in the address box
  } else share.appendChild(el('div', '', 'Solo ride — offline, just you and the traffic.'));

  const ul = $('players');
  ul.textContent = '';
  for (const p of L.players) {
    const li = el('li');
    const dot = el('i');
    dot.style.background = p.color;
    li.append(dot, el('b', '', p.name));
    if (p.id === L.hostId) li.appendChild(el('span', 'badge host', 'HOST'));
    if (p.id === myId) li.appendChild(el('span', 'badge you', 'YOU'));
    if (p.tune && p.tune.e > 0) li.appendChild(el('span', 'badge stage', 'STAGE ' + Math.min(3, p.tune.e | 0)));
    li.appendChild(el('span', 'veh', PLAYER_VEHICLES[p.vehicle]?.name || p.vehicle));
    const st = p.inRace ? (p.finished ? 'finished' : 'racing') : '';
    if (st) li.appendChild(el('span', 'badge st', st));
    ul.appendChild(li);
  }
  $('player-count').textContent = `${L.players.length}/8`;

  const host = L.hostId === myId;
  for (const id of ['set-route', 'set-weather', 'set-traffic']) {
    const s = $(id);
    s.value = L.settings[s.dataset.key];
    s.disabled = !host;
  }
  const busy = L.phase === 'countdown' || L.phase === 'racing';
  const btn = $('btn-start');
  btn.classList.toggle('hidden', !host);
  btn.disabled = busy;
  btn.textContent = busy ? 'Race in progress…' : 'Start Race';
  $('host-note').textContent = host ? (L.players.length > 1 ? `${L.players.length} drivers ready.` : 'Start now, or wait for friends to join.') : busy ? 'A race is running — you will watch until it ends.' : 'Waiting for the host to start the race…';
}

// ------------------------------------------------------------------ results
// earn: { items, total } from tuning.earnings() for this player (null if not racing); money: new balance
export function renderResults(results, myId, earn, money) {
  renderEarnings(earn, money);
  const tb = $('res-body');
  tb.textContent = '';
  for (const r of results) {
    const tr = el('tr', r.id === myId ? 'me' : '');
    const name = el('td');
    const dot = el('i');
    dot.style.background = r.color;
    name.append(dot, document.createTextNode(r.name));
    const s = r.stats || {};
    tr.append(
      el('td', 'pl', ordinal(r.place)),
      name,
      el('td', '', (PLAYER_VEHICLES[r.vehicle]?.name || '') + (r.tune && r.tune.e > 0 ? ` · Stage ${Math.min(3, r.tune.e | 0)}` : '')),
      el('td', '', r.finished ? fmtTime(r.time) : 'DNF'),
      el('td', '', s.score != null ? Math.round(s.score).toLocaleString() : '—'),
      el('td', '', s.closeCalls ?? '—'),
      el('td', '', s.crashes ?? '—'),
      el('td', '', s.topSpeed ? Math.round(s.topSpeed) + ' km/h' : '—'),
    );
    tb.appendChild(tr);
  }
}

function renderEarnings(earn, money) {
  const box = $('res-earn');
  box.textContent = '';
  box.classList.toggle('hidden', !earn);
  if (!earn) return;
  const head = el('div', 'earn-head');
  const h = el('b', '', 'Race earnings');
  h.appendChild(el('span', 'ur', 'کمائی'));
  head.append(h, el('strong', '', '+' + Tune.fmtRs(earn.total)));
  const ul = el('ul');
  for (const it of earn.items) {
    const li = el('li', it.amount < 0 ? 'neg' : '');
    const lab = el('span', '', it.label);
    if (it.note) lab.appendChild(el('small', '', it.note));
    li.append(lab, el('b', '', (it.amount > 0 ? '+' : '') + Tune.fmtRs(it.amount)));
    ul.appendChild(li);
  }
  const bal = el('div', 'earn-bal');
  bal.append(el('span', '', 'Wallet — spend it in the Stage Tune Garage'), el('b', '', Tune.fmtRs(money)));
  box.append(head, ul, bal);
}

// ------------------------------------------------------------------ Stage Tune Garage (upgrade shop)
const pct = (m) => (m > 1.0005 ? `+${Math.round((m - 1) * 100)}%` : 'stock');
class TuneShop {
  constructor(garage) {
    this.g = garage;
    this.tab = 'perf';
    this.open = false;
    this.flash = null;
    this.tabs = [...$('tune').querySelectorAll('.tabs button')];
    for (const b of this.tabs) b.addEventListener('click', () => {
      this.tab = b.dataset.tab;
      this.render();
    });
    $('tune-prev').onclick = () => this._cycle(-1);
    $('tune-next').onclick = () => this._cycle(1);
    $('btn-tune-done').onclick = () => this.g.onShop && this.g.onShop(false);
    this.statRows = [
      statBar('tstat', 'Top speed', 'رفتار'),
      statBar('tstat', 'Pick-up', 'پک اپ'),
      statBar('tstat', 'Grip', 'گرفت'),
      statBar('tstat', 'Brakes', 'بریک'),
      statBar('tstat', 'Nitro', 'نائٹرو'),
    ];
    for (const r of this.statRows) {
      r.val = el('b', 'val');
      r.row.appendChild(r.val);
      $('tune-stats').appendChild(r.row);
    }
  }
  get p() {
    return this.g.p;
  }
  show(on) {
    this.open = on;
    if (on) this.render();
  }
  _cycle(d) {
    const keys = Object.keys(PLAYER_VEHICLES);
    const i = keys.indexOf(this.p.vehicle);
    this.g.select(keys[(i + d + keys.length) % keys.length]);
  }
  render() {
    const vk = this.p.vehicle;
    const v = PLAYER_VEHICLES[vk];
    const bike = v.kind === 'bike';
    const t = Tune.tuneOf(this.p, vk);
    const s = Tune.tunedSpec(vk, t), b = Tune.tunedSpec(vk, null);
    $('tune-name').textContent = v.name;
    $('tune-money').textContent = Tune.fmtRs(this.p.money);
    const badges = $('tune-badges');
    badges.textContent = '';
    if (t.engine) badges.appendChild(el('span', 'badge stage', `STAGE ${t.engine}`));
    if (t.turbo) badges.appendChild(el('span', 'badge', PLAYER_VEHICLES[vk].kind === 'horse' ? 'HILL FIT' : bike ? 'BIG BORE' : t.turbo > 1 ? 'BIG TURBO' : 'TURBO'));
    if (t.nitro) badges.appendChild(el('span', 'badge nos', PLAYER_VEHICLES[vk].kind === 'horse' ? 'FIT' : 'NOS'));
    const [top, acc, grip, brk, nos] = this.statRows;
    nos.row.firstChild.firstChild.nodeValue = PLAYER_VEHICLES[vk].kind === 'horse' ? 'Stamina' : 'Nitro'; // [horse]
    top.set(b.top, s.top, STAT_MAX.top);
    top.val.textContent = s.top > b.top + 0.01 ? `${Math.round(b.top * 3.6)} → ${Math.round(s.top * 3.6)} km/h` : `${Math.round(s.top * 3.6)} km/h`;
    acc.set(b.accel, s.accel, STAT_MAX.accel);
    acc.val.textContent = pct(s.mul.accel);
    grip.set(b.handling, s.handling, STAT_MAX.grip);
    grip.val.textContent = pct(s.mul.grip);
    brk.set(b.brake, s.brake, STAT_MAX.brake);
    brk.val.textContent = pct(s.mul.brake);
    nos.set(Tune.nitroPower(b), Tune.nitroPower(s), STAT_MAX.nitro);
    nos.val.textContent = pct(Tune.nitroPower(s) / Tune.nitroPower(b));
    for (const btn of this.tabs) btn.classList.toggle('on', btn.dataset.tab === this.tab);
    const list = $('tune-list');
    list.textContent = '';
    if (this.tab === 'plate') mountPlateEditor(list, this.p, () => this.g._changed('plate')); // [plates]
    else if (this.tab === 'perf') this._perf(list, vk, t, bike);
    else this._looks(list, vk, t, bike);
    this.flash = null;
    renderRepair(this.p, Tune.PRICE_K[vk] ?? 1, vk, saveProfile, () => this.render()); // [damage] bodywork repair row
  }
  _title(name, ur) {
    const d = el('div', 'up-title');
    d.append(el('b', '', name), el('span', 'ur', ur));
    return d;
  }
  _perf(list, vk, t, bike) {
    for (const u of Tune.PERF) {
      const lvl = t[u.key] | 0, n = u.price.length;
      const row = el('div', 'up-row' + (this.flash === u.key ? ' bought' : ''));
      const info = el('div', 'up-info');
      const pt = Tune.perfTitle(vk, u); // [horse]
      info.appendChild(this._title(pt.name, pt.ur));
      info.appendChild(el('small', 'up-cur', `${Tune.perfLevelName(vk, u.key, lvl)} — ${Tune.perfInfo(vk, u.key, lvl)}`));
      const pips = el('div', 'pips');
      for (let i = 1; i <= n; i++) pips.appendChild(el('i', i <= lvl ? 'on' : ''));
      info.appendChild(pips);
      const btn = el('button', 'buy');
      btn.type = 'button';
      if (lvl >= n) {
        btn.disabled = true;
        btn.classList.add('maxed');
        btn.append(el('span', '', 'Fully upgraded'), el('b', '', 'MAXED'));
      } else {
        const price = Tune.perfPrice(vk, u.key, lvl + 1);
        btn.append(el('span', '', Tune.perfLevelName(vk, u.key, lvl + 1)), el('b', '', Tune.fmtRs(price)), el('small', '', this._gain(u, lvl)));
        if (this.p.money < price) btn.classList.add('poor');
        btn.onclick = () => this._buyPerf(u, vk);
      }
      row.append(info, btn);
      list.appendChild(row);
    }
  }
  _gain(u, lvl) {
    const out = [];
    const r = (arr, label) => {
      if (arr && arr[lvl + 1] > arr[lvl]) out.push(`+${Math.round((arr[lvl + 1] / arr[lvl] - 1) * 1000) / 10}% ${label}`);
    };
    r(u.top, 'top');
    r(u.accel, 'pick-up');
    r(u.grip, 'grip');
    r(u.brake, 'brakes');
    if (u.key === 'nitro') out.push('longer, stronger boost');
    if (u.key === 'susp' && !PLAYER_VEHICLES[this.p.vehicle].kind.startsWith('bike')) out.push('sits lower');
    return out.slice(0, 2).join(' · ');
  }
  _buyPerf(u, vk) {
    const r = Tune.buyPerf(this.p, vk, u.key);
    if (!r.ok) {
      if (r.why === 'money') toast(`Not enough rupees — need ${Tune.fmtRs(r.cost)}. Race to earn more!`, 'bad');
      return;
    }
    toast(`Installed ${Tune.perfLevelName(vk, u.key, r.level)} ${u.key === 'engine' ? 'tune' : Tune.perfTitle(vk, u).name.toLowerCase()} — ${Tune.fmtRs(r.cost)} (${Tune.fmtRs(this.p.money)} left)`);
    this.flash = u.key;
    this.g._changed('tune');
  }
  _looks(list, vk, t, bike) {
    for (const u of Tune.LOOKS) {
      if (!Tune.lookAvailable(vk, u.key)) continue;
      const row = el('div', 'up-row look' + (this.flash === u.key ? ' bought' : ''));
      const ld = Tune.lookDef(vk, u); // [horse]
      row.appendChild(this._title(ld.name, ld.ur));
      const chips = el('div', 'chips');
      ld.opts.forEach(([name], id) => {
        const owned = id === 0 || t.own.includes(u.key + id);
        const c = el('button', 'chip' + (t[u.key] === id ? ' sel' : '') + (owned ? ' own' : ''));
        c.type = 'button';
        if (u.key === 'glow' && id) {
          const dot = el('i');
          dot.style.background = dot.style.color = '#' + Tune.NEON[id].toString(16).padStart(6, '0');
          c.appendChild(dot);
        }
        c.appendChild(el('span', '', name));
        if (!owned) {
          const price = Tune.lookPrice(vk, u.key, id);
          c.appendChild(el('small', '', Tune.fmtRs(price)));
          if (this.p.money < price) c.classList.add('poor');
        }
        c.onclick = () => this._pickLook(u, id, vk);
        chips.appendChild(c);
      });
      row.appendChild(chips);
      list.appendChild(row);
    }
    const note = el('p', 'note small', PLAYER_VEHICLES[vk].kind === 'horse' ? 'Dress your horse: bridle, plume and saddle-blanket trim. The blanket takes your colour.' : bike ? 'Bikes take rims and underglow. Suspension upgrades sharpen handling.' : 'Ride height follows your Suspension upgrade — coilovers sit the car lower.');
    list.appendChild(note);
  }
  _pickLook(u, id, vk) {
    const t = Tune.tuneOf(this.p, vk);
    if (t[u.key] === id) return;
    const r = Tune.pickLook(this.p, vk, u.key, id);
    if (!r.ok) {
      if (r.why === 'money') toast(`Not enough rupees — need ${Tune.fmtRs(r.cost)}. Race to earn more!`, 'bad');
      return;
    }
    if (r.cost) toast(`Bought ${Tune.lookDef(vk, u).opts[id][0].toLowerCase()} ${Tune.lookDef(vk, u).name.toLowerCase()} — ${Tune.fmtRs(r.cost)}`);
    this.flash = u.key;
    this.g._changed('tune');
  }
}

// ------------------------------------------------------------------ HUD
export class Hud {
  constructor() {
    const ids = ['hud', 'h-speed', 'h-gear', 'h-nitro', 'h-pos', 'h-time', 'h-score', 'h-combo', 'prog-fill', 'prog-marks', 'prog-dots', 'prog-from', 'prog-to', 'prog-km',
      'place-banner', 'pb-en', 'pb-ur', 'popups', 'big', 'big-sub', 'spec-bar', 'spec-name', 'flash', 'vignette', 'warn'];
    for (const id of ids) this[id.replace(/-(\w)/g, (_, c) => c.toUpperCase())] = $(id);
    this.cache = {};
    this.dots = new Map();
    this.bannerT = 0;
    this.bigT = 0;
    this.warnT = 0;
  }
  show(on) {
    this.hud.classList.toggle('hidden', !on);
    if (!on) {
      this.big.textContent = '';
      this.bigSub.textContent = '';
      this.placeBanner.classList.remove('on');
      this.popups.textContent = '';
    }
  }
  set(key, node, text) {
    if (this.cache[key] === text) return;
    this.cache[key] = text;
    node.textContent = text;
  }
  setRoute(route) {
    this.route = route;
    this.progFrom.textContent = PLACES.reduce((b, p) => (Math.abs(p.km - route.from) < Math.abs(b.km - route.from) ? p : b)).name.split(' — ')[0].replace(' Interchange', '');
    this.progTo.textContent = PLACES.reduce((b, p) => (Math.abs(p.km - route.to) < Math.abs(b.km - route.to) ? p : b)).name.split(' — ')[0].replace(' Toll Plaza', '');
    this.progMarks.textContent = '';
    const span = route.to - route.from;
    const mark = (km, cls, title) => {
      if (km <= route.from || km >= route.to) return;
      const m = el('i', cls);
      m.style.left = ((km - route.from) / span) * 100 + '%';
      m.title = title;
      this.progMarks.appendChild(m);
    };
    for (const p of PLACES) mark(p.km, p.type, p.name);
    for (const s of SERVICE) mark(s.km, 'service', s.name);
    this.progDots.textContent = '';
    this.dots.clear();
  }
  // racers: [{id, frac, color, me}]
  dotsUpdate(racers) {
    const seen = new Set();
    for (const r of racers) {
      let d = this.dots.get(r.id);
      if (!d) {
        d = el('i', r.me ? 'me' : '');
        d.style.background = r.color;
        this.progDots.appendChild(d);
        this.dots.set(r.id, d);
      }
      d.style.left = (Math.max(0, Math.min(1, r.frac)) * 100).toFixed(2) + '%';
      seen.add(r.id);
    }
    for (const [id, d] of this.dots) {
      if (!seen.has(id)) {
        d.remove();
        this.dots.delete(id);
      }
    }
  }
  popup(text, cls = '') {
    const p = el('div', 'pop ' + cls, text);
    this.popups.appendChild(p);
    while (this.popups.children.length > 4) this.popups.firstChild.remove();
    setTimeout(() => p.remove(), 1500);
  }
  banner(en, ur) {
    this.pbEn.textContent = en;
    this.pbUr.textContent = ur || '';
    this.placeBanner.classList.add('on');
    this.bannerT = 3.2;
  }
  bigText(text, sub = '', cls = '', secs = 0) {
    this.big.textContent = text;
    this.big.className = cls;
    this.bigSub.textContent = sub;
    this.bigT = secs;
  }
  warning(text, secs = 1.5) {
    this.warn.textContent = text;
    this.warn.classList.add('on');
    this.warnT = secs;
  }
  doFlash(color = 'rgba(255,60,30,0.55)') {
    const f = this.flash;
    f.style.transition = 'none';
    f.style.background = color;
    f.style.opacity = '1';
    void f.offsetWidth;
    f.style.transition = 'opacity 0.7s ease-out';
    f.style.opacity = '0';
  }
  tick(dt) {
    if (this.bannerT > 0 && (this.bannerT -= dt) <= 0) this.placeBanner.classList.remove('on');
    if (this.bigT > 0 && (this.bigT -= dt) <= 0) {
      this.big.textContent = '';
      this.bigSub.textContent = '';
    }
    if (this.warnT > 0 && (this.warnT -= dt) <= 0) this.warn.classList.remove('on');
  }
}
