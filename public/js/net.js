// WebSocket client with clock sync. Falls back to an in-browser "server" for offline solo play.
class LocalServer {
  constructor(net) {
    this.net = net;
    this.p = { id: 1, name: 'You', vehicle: 'corolla', color: '#d62828', tune: {}, inRace: false, finished: false };
    this.settings = { route: 'full', weather: 'day', traffic: 'normal' };
    this.phase = 'lobby';
    this.race = null;
  }
  out(m) {
    setTimeout(() => this.net._recv(m), 0);
  }
  lobby() {
    this.out({ t: 'lobby', code: 'SOLO', hostId: 1, phase: this.phase, settings: { ...this.settings }, players: [{ ...this.p }] });
  }
  handle(m) {
    switch (m.t) {
      case 'ping':
        return this.out({ t: 'pong', c: m.c, s: Date.now() });
      case 'join':
        Object.assign(this.p, { name: m.name || 'You', vehicle: m.vehicle, color: m.color, tune: m.tune || {} });
        this.out({ t: 'welcome', id: 1, code: 'SOLO', lan: [], serverNow: Date.now(), race: null, wrecks: [] });
        return this.lobby();
      case 'profile':
        if (m.vehicle && !this.p.inRace) this.p.vehicle = m.vehicle;
        if (m.color && !this.p.inRace) this.p.color = m.color;
        if (m.tune && !this.p.inRace) this.p.tune = m.tune;
        if (m.name) this.p.name = m.name;
        return this.lobby();
      case 'settings':
        for (const k of ['route', 'weather', 'traffic']) if (m[k]) this.settings[k] = m[k];
        return this.lobby();
      case 'start': {
        if (this.phase === 'countdown' || this.phase === 'racing') return;
        this.phase = 'countdown';
        this.race = { seed: (Math.random() * 1e9) | 0, ...this.settings, startAt: Date.now() + 6000, participants: [1] };
        this.p.inRace = true;
        this.p.finished = false;
        this.out({ t: 'race', race: this.race });
        this.lobby();
        const r = this.race;
        setTimeout(() => {
          if (this.race === r && this.phase === 'countdown') this.phase = 'racing';
        }, 6000);
        return;
      }
      case 'finish': {
        if (this.phase !== 'racing' || this.p.finished) return;
        this.p.finished = true;
        const time = Date.now() - this.race.startAt;
        this.out({ t: 'finished', id: 1, name: this.p.name, time, place: 1 });
        setTimeout(() => {
          this.phase = 'results';
          this.p.inRace = false;
          this.out({ t: 'results', results: [{ id: 1, name: this.p.name, vehicle: this.p.vehicle, color: this.p.color, tune: this.p.tune, place: 1, finished: true, time, stats: m.stats }] });
          this.lobby();
        }, 2500);
        return;
      }
    }
  }
}

export class Net {
  constructor() {
    this.handlers = new Map();
    this.offset = Date.now() - performance.now();
    this.samples = [];
    this.ws = null;
    this.local = null;
  }
  on(t, fn) {
    this.handlers.set(t, fn);
  }
  _recv(m) {
    if (m.t === 'pong') return this._pong(m);
    const h = this.handlers.get(m.t);
    if (h) h(m);
  }
  get online() {
    return !!this.ws;
  }
  get offline() {
    return !!this.local;
  }

  // [integrate] host: optional 'ip:port' of a friend's game server (the Mac app runs its own server, so a friend's app
  // joins the host's room by address + code); default = the server this page came from
  connect(host = '') {
    if (this.ws && this.ws.readyState === 1 && (this.host || '') === host) return Promise.resolve(true);
    if (this.ws && (this.host || '') !== host) { try { this.ws.onclose = null; this.ws.close(); } catch {} this.ws = null; } // [integrate]
    if (location.protocol === 'file:' && !host) return Promise.resolve(false);
    this.host = host; // [integrate]
    return new Promise((resolve) => {
      let done = false;
      let ws;
      try { ws = new WebSocket(`${location.protocol === 'https:' && !host ? 'wss' : 'ws'}://${host || location.host}/ws`); } catch { return resolve(false); } // [integrate] host
      const finish = (ok) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        resolve(ok);
      };
      const timer = setTimeout(() => {
        try {
          ws.close();
        } catch {}
        finish(false);
      }, 4000);
      ws.onopen = () => {
        this.ws = ws;
        this.local = null;
        this.samples = [];
        for (let i = 0; i < 6; i++) setTimeout(() => this.ping(), i * 120);
        clearInterval(this.pingTimer);
        this.pingTimer = setInterval(() => this.ping(), 2000);
        finish(true);
      };
      ws.onerror = () => finish(false);
      ws.onclose = () => {
        clearInterval(this.pingTimer);
        if (this.ws === ws) {
          this.ws = null;
          this._recv({ t: 'disconnected' });
        }
        finish(false);
      };
      ws.onmessage = (e) => {
        let m;
        try {
          m = JSON.parse(e.data);
        } catch {
          return;
        }
        this._recv(m);
      };
    });
  }

  useLocal() {
    this.close();
    this.local = new LocalServer(this);
    this.offset = Date.now() - performance.now();
  }

  send(m) {
    if (this.local) return this.local.handle(m);
    if (this.ws && this.ws.readyState === 1) this.ws.send(JSON.stringify(m));
  }

  close() {
    clearInterval(this.pingTimer);
    if (this.ws) {
      const ws = this.ws;
      this.ws = null;
      try {
        ws.close();
      } catch {}
    }
    this.local = null;
  }

  ping() {
    this.send({ t: 'ping', c: performance.now() });
  }
  _pong(m) {
    const now = performance.now();
    const rtt = now - m.c;
    this.samples.push({ rtt, off: m.s + rtt / 2 - now });
    if (this.samples.length > 12) this.samples.shift();
    let best = this.samples[0];
    for (const s of this.samples) if (s.rtt < best.rtt) best = s;
    this.rtt = best.rtt;
    this.offset = best.off;
  }
  // server clock (ms)
  now() {
    return performance.now() + this.offset;
  }
}
