// Merges many coloured primitives into one geometry (flat or crease-smoothed) (one draw call per vehicle part / world chunk).
import * as THREE from 'three';
import { toCreasedNormals } from 'three/addons/utils/BufferGeometryUtils.js';

const TPL = {};
function reg(name, geo) {
  const g = geo.index ? geo.toNonIndexed() : geo;
  TPL[name] = Float32Array.from(g.attributes.position.array);
}
reg('box', new THREE.BoxGeometry(1, 1, 1));
reg('cyl', new THREE.CylinderGeometry(0.5, 0.5, 1, 12));
reg('cyl6', new THREE.CylinderGeometry(0.5, 0.5, 1, 6));
reg('cyl16', new THREE.CylinderGeometry(0.5, 0.5, 1, 18));
reg('tube', new THREE.CylinderGeometry(0.5, 0.5, 1, 18, 1, true));
// half disc standing on its flat edge, axis along X (wheel arches)
reg('arch', new THREE.CylinderGeometry(0.5, 0.5, 1, 14, 1, false, 0, Math.PI).rotateZ(Math.PI / 2));
reg('cone', new THREE.ConeGeometry(0.5, 1, 8));
reg('cone4', new THREE.ConeGeometry(0.5, 1, 4));
reg('ico', new THREE.IcosahedronGeometry(0.5, 0));
reg('ico1', new THREE.IcosahedronGeometry(0.5, 1));
reg('sph', new THREE.SphereGeometry(0.5, 8, 6));
reg('dome', new THREE.SphereGeometry(0.5, 10, 5, 0, Math.PI * 2, 0, Math.PI / 2));
reg('chim', new THREE.CylinderGeometry(0.3, 0.5, 1, 8));
reg('plane', new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2));

const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _e = new THREE.Euler(0, 0, 0, 'YXZ');
const _p = new THREE.Vector3();
const _s = new THREE.Vector3();
const _c = new THREE.Color();

export class GeoBuilder {
  // pbr: also record a per-vertex (roughness, metalness) pair, set with mat()
  constructor(pbr = false) {
    this.p = [];
    this.c = [];
    this.pbr = pbr;
    this.r = [];
    this.cur = [0.85, 0];
  }
  mat(rough, metal) {
    this.cur = [rough, metal];
    return this;
  }
  // auto: optional Map colour → [roughness, metalness] that overrides the current mat()
  _pb(n, color) {
    if (!this.pbr) return;
    const v = (this.auto && this.auto.get(color)) || this.cur;
    for (let i = 0; i < n; i++) this.r.push(v[0], v[1]);
  }
  // one triangle from three [x, y, z] points
  tri(a, b, c, color) {
    _c.set(color);
    this.p.push(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2]);
    for (let i = 0; i < 3; i++) this.c.push(_c.r, _c.g, _c.b);
    this._pb(3, color);
    return this;
  }

  // t: template, position, scale, colour, then rotations (yaw, pitch, roll)
  add(t, x, y, z, sx, sy, sz, color, ry = 0, rx = 0, rz = 0) {
    _e.set(rx, ry, rz, 'YXZ');
    _q.setFromEuler(_e);
    _m.compose(_p.set(x, y, z), _q, _s.set(sx, sy, sz));
    return this.addM(t, _m, color);
  }

  addM(t, m, color) {
    const a = TPL[t];
    const e = m.elements;
    const p = this.p;
    const c = this.c;
    _c.set(color);
    const r = _c.r, g = _c.g, b = _c.b;
    for (let i = 0; i < a.length; i += 3) {
      const x = a[i], y = a[i + 1], z = a[i + 2];
      p.push(e[0] * x + e[4] * y + e[8] * z + e[12], e[1] * x + e[5] * y + e[9] * z + e[13], e[2] * x + e[6] * y + e[10] * z + e[14]);
      c.push(r, g, b);
    }
    this._pb(a.length / 3, color);
    return this;
  }

  // Box whose top face is narrower/shorter (car cabins, sloped windscreens)
  taper(x, y, z, w, h, l, topW, frontIn, backIn, color) {
    const a = TPL.box;
    _c.set(color);
    for (let i = 0; i < a.length; i += 3) {
      let X = a[i] * w, Y = a[i + 1] * h, Z = a[i + 2] * l;
      if (a[i + 1] > 0) {
        X = a[i] * topW;
        Z = a[i + 2] < 0 ? -l / 2 + frontIn : l / 2 - backIn;
      }
      this.p.push(X + x, Y + y, Z + z);
      this.c.push(_c.r, _c.g, _c.b);
    }
    this._pb(a.length / 3, color);
    return this;
  }

  get empty() {
    return this.p.length === 0;
  }

  // crease: smooth normals across edges flatter than this angle (radians); omit for flat shading
  build(crease) {
    const pos = new Float32Array(this.p);
    const col = new Float32Array(this.c);
    const nor = new Float32Array(pos.length);
    for (let i = 0; i < pos.length; i += 9) {
      const ax = pos[i], ay = pos[i + 1], az = pos[i + 2];
      const e1x = pos[i + 3] - ax, e1y = pos[i + 4] - ay, e1z = pos[i + 5] - az;
      const e2x = pos[i + 6] - ax, e2y = pos[i + 7] - ay, e2z = pos[i + 8] - az;
      let nx = e1y * e2z - e1z * e2y, ny = e1z * e2x - e1x * e2z, nz = e1x * e2y - e1y * e2x;
      const len = Math.hypot(nx, ny, nz) || 1;
      nx /= len; ny /= len; nz /= len;
      for (let k = 0; k < 9; k += 3) {
        nor[i + k] = nx; nor[i + k + 1] = ny; nor[i + k + 2] = nz;
      }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    g.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
    g.setAttribute('color', new THREE.BufferAttribute(col, 3));
    if (this.pbr) g.setAttribute('pbr', new THREE.BufferAttribute(new Float32Array(this.r), 2));
    const out = crease ? toCreasedNormals(g, crease) : g;
    out.computeBoundingSphere();
    return out;
  }
}
