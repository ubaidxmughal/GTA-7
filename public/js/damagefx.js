// [damage] Runtime side of car damage: player health (S.damage), hit handling for player + traffic, flying body panels,
// glass shards, smoke/fire from the engine bay, burning-wreck light, HUD indicator, crash-event effects.
import * as THREE from 'three';
import { clamp, PLAYER_VEHICLES } from './config.js';
import { dent, setGlass, setWear, detachPart, resetDamage, PART_NAMES, loadSavedDamage, saveDamage } from './damage.js';
import { seedRng } from './crashsim.js';

const Y = new THREE.Vector3(0, 1, 0);
const _p = new THREE.Vector3(), _d = new THREE.Vector3();
const rnd = (a) => (Math.random() * 2 - 1) * a;

class DamageFx {
  constructor() {
    this.pieces = [];
    this.player = null;
    this.scrapeDmg = 0;
    this.light = null;
    this.t = 0;
  }

  init(scene, effects, sound, S) {
    this.scene = scene;
    this.effects = effects;
    this.sound = sound;
    this.S = S;
    this.light = new THREE.PointLight(0xff8a3a, 0, 45, 1.6);
    scene.add(this.light);
    // HUD: a compact "CAR" health bar inside the speedometer block
    const sp = document.getElementById('speedo');
    if (sp && !document.getElementById('h-dmg')) {
      const d = document.createElement('div');
      d.id = 'dmgbar';
      d.innerHTML = '<span>CAR</span><div class="trk"><i id="h-dmg"></i></div><b id="h-dmgp">100%</b>';
      sp.appendChild(d);
      this.bar = d.querySelector('#h-dmg');
      this.pct = d.querySelector('#h-dmgp');
      this.barBox = d;
    }
  }

  // ------------------------------------------------------------------ player
  setPlayer(p, level) {
    this.player = p;
    this.scrapeDmg = 0;
    this.clearPieces();
    this.setLevel(p, level);
    this.S.repairCar = () => this.repair();
    this.hudT = 0;
  }
  setLevel(p, level) {
    p.dmg = clamp(level, 0, 1);
    p.dmgPull = (Math.random() < 0.5 ? -1 : 1);
    this.applyLevel(p.view, p.dmg, 'p' + p.key);
    this.S.damage = p.dmg;
  }
  repair() {
    const p = this.player;
    if (!p) return;
    this.setLevel(p, 0);
    this.scrapeDmg = 0;
  }
  // visible state for an overall level: deterministic dents, wear, glass, missing panels
  applyLevel(view, level, seed) {
    resetDamage(view);
    if (level < 0.04) return;
    const rng = seedRng(seed);
    const { w, l, h } = view;
    const n = Math.ceil(level * 4) + 1;
    for (let i = 0; i < n; i++) {
      const side = rng();
      const zs = rng() < 0.65 ? -1 : 1;
      const at = side < 0.55 ? new THREE.Vector3((rng() - 0.5) * w * 0.8, h * (0.3 + rng() * 0.25), zs * l * 0.5) : new THREE.Vector3((rng() < 0.5 ? -1 : 1) * w * 0.5, h * (0.3 + rng() * 0.2), (rng() - 0.5) * l * 0.7);
      const dir = side < 0.55 ? new THREE.Vector3(0, 0, -zs) : new THREE.Vector3(-Math.sign(at.x), 0, 0);
      dent(view, at, dir, 0.3 + level * 0.5, rng());
    }
    setWear(view, level * 0.9);
    setGlass(view, level > 0.8 ? 2 : level > 0.45 ? 1 : 0);
    const drop = (name) => {
      const pc = detachPart(view, name, this.scene);
      if (pc) pc.removeFromParent();
    };
    if (level > 0.6) drop('bumperF');
    if (level > 0.78) drop('hood');
    if (level > 0.9) drop('bumperR');
  }

  // world point -> model-local contact (on the hull) and local direction
  _local(view, wx, wz, dx, dz) {
    const r = view.root;
    _p.set(wx - r.position.x, 0, wz - r.position.z).applyAxisAngle(Y, -r.rotation.y);
    _d.set(dx, 0, dz).applyAxisAngle(Y, -r.rotation.y).normalize();
    const at = new THREE.Vector3(clamp(_p.x, -view.w / 2, view.w / 2), view.h * 0.42, clamp(_p.z, -view.l / 2, view.l / 2));
    return { at, dir: _d.clone() };
  }

  // Player bumped / hit traffic object o. nx,nz point from o towards the player.
  hit(p, o, hit, impact, crashed) {
    const limit = p.spec.bump;
    const mag = clamp(impact / (limit * 1.25), 0.12, 1.3);
    const cx = (p.x + o.x) / 2 + (-hit.nx * (p.hw + o.hw)) / 2 * 0.0, cz = (p.z + o.z) / 2;
    // player's hull gets pushed along +n, the other one along -n
    const a = this._local(p.view, p.x - hit.nx * p.hw, p.z - hit.nz * p.hl, hit.nx, hit.nz);
    dent(p.view, a.at, a.dir, mag, Math.random());
    if (o.view && (o.kind === 'car' || o.kind === 'onc')) {
      const b = this._local(o.view, o.x + hit.nx * o.hw, o.z + hit.nz * o.hl, -hit.nx, -hit.nz);
      dent(o.view, b.at, b.dir, mag * 0.9, Math.random());
      o._dmg = (o._dmg || 0) + mag;
      if (o._dmg > 0.5) setGlass(o.view, o._dmg > 1.1 ? 2 : 1);
      setWear(o.view, (o._dmg || 0) * 0.5);
      if (o._dmg > 0.9 && Math.random() < 0.6) this.fly(o.view, a.at.z < 0 ? 'bumperR' : 'bumperF', o.vz || 0, 4 + mag * 4);
    }
    const add = crashed ? 0.3 + mag * 0.25 : mag * 0.09;
    this.damage(p, add);
    // panels come off when the hit is hard
    if (mag > 0.55 || crashed) {
      const front = a.at.z < 0;
      const side = Math.abs(a.at.x) > p.view.w * 0.4 && Math.abs(a.at.z) < p.view.l * 0.3;
      const name = side ? (a.at.x < 0 ? 'doorL' : 'doorR') : front ? (mag > 0.9 || crashed ? 'hood' : 'bumperF') : 'bumperR';
      this.fly(p.view, name, -p.speed * 0.4, 5 + mag * 5, hit.nx);
      if (crashed && front) this.fly(p.view, 'bumperF', -p.speed * 0.3, 6, hit.nx);
    }
    this.shards(p, cx, cz, a.at.z < 0, mag);
  }

  damage(p, add) {
    const was = p.dmg || 0;
    p.dmg = clamp(was + add, 0, 1);
    this.S.damage = p.dmg;
    const lvl = p.dmg > 0.8 ? 3 : p.dmg > 0.55 ? 2 : p.dmg > 0.3 ? 1 : 0;
    setGlass(p.view, lvl, (l) => this.shards(p, p.x, p.z, true, l * 0.35));
    setWear(p.view, Math.max(p.view.dmg?.wear || 0, p.dmg * 0.9));
    if (p.dmg > 0.6 && was <= 0.6) this.fly(p.view, 'bumperF', -p.speed * 0.2, 4);
    if (p.dmg > 0.8 && was <= 0.8) this.fly(p.view, 'hood', -p.speed * 0.2, 7);
  }

  // glass chips flying out of the windscreen / window
  shards(p, x, z, front, mag) {
    const n = Math.round(6 + mag * 26);
    for (let i = 0; i < n; i++) {
      this.effects.debris.spawn(x + rnd(0.5), 0.9 + Math.random() * 0.4, z + rnd(0.5), rnd(3 + mag * 4), 1.5 + Math.random() * 4, (front ? -2 : 2) + rnd(4), 0.05 + Math.random() * 0.07, 0.012, 0.05 + Math.random() * 0.07, 0xcfeaff, 3.5 + Math.random() * 2);
    }
  }

  // ------------------------------------------------------------------ flying panels
  fly(view, name, vz = 0, kick = 5, side = 0) {
    if (!PART_NAMES.includes(name)) return;
    const pc = detachPart(view, name, this.scene);
    if (!pc) return;
    const sgn = name === 'doorL' ? -1 : name === 'doorR' ? 1 : side || (Math.random() < 0.5 ? -1 : 1);
    pc.userData.v = new THREE.Vector3(sgn * (2 + Math.random() * kick * 0.5) + rnd(1), 2.5 + Math.random() * kick * 0.6, vz + rnd(3));
    pc.userData.w = new THREE.Vector3(rnd(8), rnd(6), rnd(9));
    pc.userData.rest = 0;
    this.pieces.push(pc);
    if (this.pieces.length > 26) this.removePiece(this.pieces.shift());
    this.effects.sparkBurst(pc.position.x, pc.position.y, pc.position.z, 14, 0, 0, 5);
    this.sound?.bump(0.9);
  }
  removePiece(pc) {
    pc.removeFromParent();
    for (const m of pc.children) m.geometry.dispose();
  }
  clearPieces() {
    for (const pc of this.pieces) this.removePiece(pc);
    this.pieces.length = 0;
  }

  // panels torn off a fresh traffic wreck (deterministic choice from the event id)
  wreck(view, w, age) {
    if (age > 1.2) return;
    const rng = seedRng('parts' + w.id), imp = w.imp ?? 24;
    const names = ['bumperF', 'hood', rng() < 0.5 ? 'doorL' : 'doorR', 'bumperR'];
    const n = imp > 30 ? 3 : imp > 20 ? 2 : 1;
    for (let i = 0; i < n; i++) if (rng() < 0.85) this.fly(view, names[i], w.vz * 0.5, 3 + imp * 0.15);
  }

  // ------------------------------------------------------------------ crash-sim playback events (wrecks + player)
  crashEvent(ev, camZ) {
    const dz = Math.abs(ev.z - camZ);
    if (dz > 260) return;
    const vol = clamp(1 - dz / 260, 0, 1);
    const e = this.effects;
    if (ev.type === 'bounce') {
      e.sparkBurst(ev.x, 0.3, ev.z, Math.round(8 + ev.s * 3), 0, 0, 4);
      for (let i = 0; i < 3; i++) e.dust(ev.x, ev.z, 0);
      if (ev.s > 5) for (let i = 0; i < 5; i++) e.debris.spawn(ev.x + rnd(0.7), 0.5, ev.z + rnd(0.7), rnd(4), 2 + Math.random() * 3, rnd(4), 0.05, 0.012, 0.06, 0xcfeaff, 3);
      this.sound?.crash(Math.min(1, ev.s / 14) * 0.8, vol * 0.8);
      e.shake = Math.max(e.shake, vol * clamp(ev.s / 16, 0.1, 0.5));
    } else if (ev.type === 'slide') {
      e.scrape(ev.x, 0.15, ev.z, 0);
      if (ev.roof) e.sparkBurst(ev.x, 0.2, ev.z, 5, 0, 0, 3);
    }
  }

  // ------------------------------------------------------------------ per frame
  update(dt, S, traffic, camera, night) {
    this.t += dt;
    const e = this.effects;
    // flying panels: ballistic + bounce + slide to a stop
    for (const pc of this.pieces) {
      const u = pc.userData;
      if (u.rest > 1) continue;
      u.v.y -= 24 * dt;
      pc.position.addScaledVector(u.v, dt);
      pc.rotation.x += u.w.x * dt;
      pc.rotation.y += u.w.y * dt;
      pc.rotation.z += u.w.z * dt;
      const gy = 0.12;
      if (pc.position.y < gy) {
        pc.position.y = gy;
        if (u.v.y < -2) e.sparkBurst(pc.position.x, 0.1, pc.position.z, 5, 0, 0, 3);
        const bv = 0.5 * clamp(1 - Math.abs(pc.position.z - camera.position.z) / 150, 0, 1);
        if (u.v.y < -3 && bv > 0.03) this.sound?.bump(bv);
        u.v.y *= -0.3;
        u.v.x *= 0.6;
        u.v.z *= 0.6;
        u.w.multiplyScalar(0.5);
        if (u.v.length() < 0.8) u.rest += dt * 4;
      }
    }
    const p = this.player;
    if (!p) return;
    const dmg = p.dmg || 0;
    // heavily damaged car: smoke from the engine bay, fire licks when nearly dead
    if (!p.crashed && dmg > 0.5) {
      const rate = (dmg - 0.45) * 26;
      const fx = p.x + Math.sin(p.yaw) * 0 , fz = p.z - p.hl * 0.55;
      if (Math.random() < dt * rate) e.smokePuff(fx + rnd(0.3), p.view.h * 0.75, fz, 0.5 + dmg * 0.6, dmg > 0.72, 2 + p.speed * 0.15);
      if (dmg > 0.86 && Math.random() < dt * 14) e.firePuff(fx + rnd(0.25), p.view.h * 0.65, fz, 0.45);
    }
    // scratches from scraping the rail
    if (!p.crashed && p.scrape && p.speed > 6 && this.scrapeDmg < 0.15) {
      const a = dt * 0.012 * (p.speed / 40);
      this.scrapeDmg += a;
      p.dmg = clamp(dmg + a, 0, 1);
      S.damage = p.dmg;
      if ((this.scrapeT = (this.scrapeT || 0) + dt) > 0.5) {
        this.scrapeT = 0;
        const sx = p.scrape;
        dent(p.view, _p.set(sx * p.view.w * 0.5, p.view.h * 0.4, (Math.random() - 0.5) * p.view.l * 0.6), _d.set(-sx, 0, 0), 0.08, Math.random());
        setWear(p.view, Math.max(p.view.dmg?.wear || 0, p.dmg * 0.9));
      }
    }
    // burning wrecks light up the night
    let best = null, bd = 1e9;
    for (const w of traffic.wrecks.values()) {
      if (!w.fire || !w.pose) continue;
      const d = Math.abs(w.pose.z - camera.position.z);
      if (d < bd) { bd = d; best = w; }
    }
    if (best && bd < 120) {
      this.light.position.set(best.pose.x, 1.8, best.pose.z);
      this.light.intensity = (60 + 380 * night) * (0.75 + 0.25 * Math.sin(this.t * 17) * Math.sin(this.t * 7.3 + 1)) * clamp(1.2 - bd / 100, 0, 1);
    } else this.light.intensity = 0;
    // HUD
    if (this.bar) {
      const hp = Math.round((1 - dmg) * 100);
      if (this.hp !== hp) {
        this.hp = hp;
        this.bar.style.width = hp + '%';
        this.pct.textContent = hp + '%';
        this.barBox.dataset.lvl = dmg > 0.66 ? 'bad' : dmg > 0.33 ? 'mid' : 'ok';
      }
    }
  }
  hud(on) {
    if (this.barBox) this.barBox.style.display = on ? '' : 'none';
  }
}

export const dmgfx = new DamageFx();
export { loadSavedDamage, saveDamage };
