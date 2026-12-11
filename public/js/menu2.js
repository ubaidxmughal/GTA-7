// [menu2] Game-style menus over the live motorway scene: main menu nav, a one-ride-at-a-time showroom, and the
// lobby's route cards (real M-2 map outline + elevation profile from the OpenStreetMap / SRTM profile), weather
// tiles and traffic buttons. The original <select> controls stay in the page (hidden): the cards drive them, so
// renderLobby, host locking and the network settings sync work unchanged.
import { PLAYER_VEHICLES, ROUTES, WEATHER, PLAYER_COLORS } from './config.js';

const $ = (id) => document.getElementById(id);
const el = (tag, cls, text) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
};
const KIND = { car: 'CAR', bike: 'BIKE', horse: 'HORSE' };
const fmtRs = (n) => 'Rs ' + Math.round(n || 0).toLocaleString('en-IN');

export function initMenu({ garage, profile, S, screen, showMenu, showLobby, onShowroom }) {
  // ---------------------------------------------------------------- main menu
  $('gm-mp').addEventListener('click', () => $('gm-mp-panel').classList.toggle('hidden'));
  $('gm-tune').addEventListener('click', () => garage.onShop?.(true));
  $('gm-help').addEventListener('click', () => $('gm-helpbox').classList.toggle('hidden'));
  $('gm-help-close').addEventListener('click', () => $('gm-helpbox').classList.add('hidden'));
  $('gm-show').addEventListener('click', () => openShowroom('menu'));
  $('gm-ride').addEventListener('click', () => openShowroom('menu'));

  const refreshRide = () => {
    const v = PLAYER_VEHICLES[profile.vehicle] || PLAYER_VEHICLES.corolla;
    $('gm-ride-name').textContent = v.name;
    const meta = $('gm-ride-meta');
    meta.textContent = '';
    const dot = el('i', 'dot');
    dot.style.background = profile.color;
    meta.append(dot, document.createTextNode(`${KIND[v.kind] || 'CAR'} · ${Math.round(v.top * 3.6)} km/h`));
    $('gm-wallet').textContent = fmtRs(profile.money);
  };

  // ---------------------------------------------------------------- showroom
  const keys = Object.keys(PLAYER_VEHICLES);
  let back = 'menu';
  const dots = $('sr-dots');
  const dotEls = keys.map((k) => {
    const d = el('button', 'sr-dot');
    d.type = 'button';
    d.title = PLAYER_VEHICLES[k].name;
    d.addEventListener('click', () => pick(k));
    dots.appendChild(d);
    return d;
  });
  const renderShow = () => {
    const k = profile.vehicle, v = PLAYER_VEHICLES[k];
    $('sr-name').textContent = v.name;
    $('sr-kind').textContent = KIND[v.kind] || 'CAR';
    $('sr-blurb').textContent = v.blurb;
    keys.forEach((kk, i) => dotEls[i].classList.toggle('on', kk === k));
  };
  const pick = (k) => {
    garage.select(k);
    renderShow();
    refreshRide();
  };
  const step = (d) => pick(keys[(keys.indexOf(profile.vehicle) + d + keys.length) % keys.length]);
  $('sr-prev').addEventListener('click', () => step(-1));
  $('sr-next').addEventListener('click', () => step(1));
  const close = () => {
    refreshRide();
    if (back === 'lobby' && S.lobby) showLobby();
    else showMenu();
  };
  $('sr-select').addEventListener('click', close);
  $('sr-back').addEventListener('click', close);
  addEventListener('keydown', (e) => {
    if (S.ui !== 'showroom') return;
    if (e.code === 'ArrowLeft' || e.code === 'KeyA') step(-1);
    else if (e.code === 'ArrowRight' || e.code === 'KeyD') step(1);
    else if (e.code === 'Enter' || e.code === 'Escape') close();
  });
  function openShowroom(from) {
    back = from;
    S.ui = 'showroom';
    S.tuneT0 = performance.now(); // the orbiting garage camera (main.js tuneCam)
    screen('showroom');
    garage.mount('garage-show');
    garage.locked = false;
    renderShow();
    onShowroom?.();
  }

  // ---------------------------------------------------------------- lobby: route cards, weather tiles, traffic
  const routeBox = $('route-cards'), weatherBox = $('weather-tiles'), trafficBox = $('traffic-seg');
  const drive = (selId, value) => {
    const sel = $(selId);
    if (sel.disabled || sel.value === value) return;
    sel.value = value;
    sel.dispatchEvent(new Event('change'));
    sync();
  };
  const routeCards = {};
  for (const [k, r] of Object.entries(ROUTES)) {
    const c = el('button', 'route-card');
    c.type = 'button';
    const cv = el('canvas', 'route-map');
    cv.width = 220;
    cv.height = 120;
    const len = Math.round(r.to - r.from);
    const name = r.name.replace(/^[^:]*:\s*/, '');
    const tag = r.name.includes(':') ? r.name.split(':')[0] : '';
    c.append(cv, el('b', '', name), el('small', '', `${tag ? tag + ' · ' : ''}${len} km · ${r.mins}`));
    c.addEventListener('click', () => drive('set-route', k));
    routeBox.appendChild(c);
    routeCards[k] = { c, cv, r };
  }
  const WICON = { day: '☀', sunset: '🌇', night: '🌙', fog: '🌫' };
  const weatherTiles = {};
  for (const [k, w] of Object.entries(WEATHER)) {
    const t = el('button', 'tile w-' + k);
    t.type = 'button';
    t.append(el('span', 'ic', WICON[k] || '•'), el('b', '', w.name.replace(/\s*\(.*\)/, '')));
    t.addEventListener('click', () => drive('set-weather', k));
    weatherBox.appendChild(t);
    weatherTiles[k] = t;
  }
  const trafficBtns = {};
  for (const [k, label] of [['light', 'Light'], ['normal', 'Normal'], ['heavy', 'Rush hour']]) {
    const b = el('button', '', label);
    b.type = 'button';
    b.addEventListener('click', () => drive('set-traffic', k));
    trafficBox.appendChild(b);
    trafficBtns[k] = b;
  }
  function sync() {
    const host = !$('set-route').disabled;
    for (const [k, o] of Object.entries(routeCards)) o.c.classList.toggle('sel', $('set-route').value === k);
    for (const [k, t] of Object.entries(weatherTiles)) t.classList.toggle('sel', $('set-weather').value === k);
    for (const [k, b] of Object.entries(trafficBtns)) b.classList.toggle('sel', $('set-traffic').value === k);
    for (const box of [routeBox, weatherBox, trafficBox]) box.classList.toggle('locked', !host);
  }

  // route maps: the whole M-2 in grey, the route in green; its elevation profile underneath
  fetch('assets/road/m2_profile.json').then((r) => r.json()).then((P) => {
    const lat = P.path?.lat, lon = P.path?.lon, step = P.path?.stepKm || 0.5;
    if (!lat || !lon) return;
    const elev = P.elev, estep = P.stepM / 1000;
    let x0 = 1e9, x1 = -1e9, y0 = 1e9, y1 = -1e9;
    const kx = Math.cos((32.5 * Math.PI) / 180);
    for (let i = 0; i < lat.length; i++) {
      x0 = Math.min(x0, lon[i] * kx); x1 = Math.max(x1, lon[i] * kx);
      y0 = Math.min(y0, lat[i]); y1 = Math.max(y1, lat[i]);
    }
    for (const { cv, r } of Object.values(routeCards)) {
      const g = cv.getContext('2d'), W = cv.width, H = cv.height, MH = 78;
      g.clearRect(0, 0, W, H);
      const sc = Math.min((W - 24) / (x1 - x0), (MH - 16) / (y1 - y0));
      const ox = (W - (x1 - x0) * sc) / 2, oy = 8;
      const pt = (i) => [ox + (lon[i] * kx - x0) * sc, oy + (y1 - lat[i]) * sc];
      const line = (from, to, col, w) => {
        g.beginPath();
        for (let i = Math.max(0, Math.floor(from / step)); i <= Math.min(lat.length - 1, Math.ceil(to / step)); i++) {
          const [x, y] = pt(i);
          if (i === Math.max(0, Math.floor(from / step))) g.moveTo(x, y);
          else g.lineTo(x, y);
        }
        g.strokeStyle = col;
        g.lineWidth = w;
        g.lineCap = g.lineJoin = 'round';
        g.stroke();
      };
      line(0, P.lengthKm, 'rgba(255,255,255,0.22)', 3);
      line(r.from, r.to, '#18d06a', 4);
      const [ax, ay] = pt(Math.floor(r.from / step)), [bx, by] = pt(Math.min(lat.length - 1, Math.ceil(r.to / step)));
      g.fillStyle = '#fff';
      g.beginPath(); g.arc(ax, ay, 3.5, 0, Math.PI * 2); g.fill();
      g.fillStyle = '#f5c542';
      g.beginPath(); g.arc(bx, by, 4, 0, Math.PI * 2); g.fill();
      // elevation profile of the route (m above sea level)
      const e0 = Math.floor(r.from / estep), e1 = Math.min(elev.length - 1, Math.ceil(r.to / estep));
      let lo = 1e9, hi = -1e9;
      for (let i = e0; i <= e1; i++) (lo = Math.min(lo, elev[i])), (hi = Math.max(hi, elev[i]));
      const top = MH + 6, bot = H - 4, span = Math.max(60, hi - lo);
      g.beginPath();
      g.moveTo(8, bot);
      for (let i = e0; i <= e1; i += Math.max(1, ((e1 - e0) / 120) | 0)) g.lineTo(8 + ((i - e0) / Math.max(1, e1 - e0)) * (W - 16), bot - ((elev[i] - lo) / span) * (bot - top));
      g.lineTo(W - 8, bot);
      g.closePath();
      g.fillStyle = 'rgba(24,208,106,0.28)';
      g.fill();
      g.fillStyle = 'rgba(255,255,255,0.7)';
      g.font = '10px system-ui, sans-serif';
      g.fillText(`${Math.round(lo)}–${Math.round(hi)} m`, W - 64, top + 8);
    }
  }).catch(() => {});

  refreshRide();
  sync();
  return { refreshRide, syncLobby: sync, openShowroom };
}
