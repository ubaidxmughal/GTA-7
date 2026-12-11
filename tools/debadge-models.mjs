#!/usr/bin/env node
// [plates] De-branding pass for the game-ready car models in public/models/ (run AFTER tools/optimize-models.mjs).
//
//   node tools/debadge-models.mjs [key …] [--dir public/models] [--force]
//
// The optimiser already drops badges that are separate parts; this pass removes what it cannot see:
//   • brand marks painted into textures (hub-cap logos, model names, dealer plates) are painted over;
//   • lettering merged into body meshes is cut out (whole lettering-only primitives, or pieces by UV / box);
//   • the hole an emblem leaves in a chrome bar is closed with a cap of the same material;
//   • foreign number plates get the material name "licence_plate", so the game (plates.js) hides them and puts a
//     Pakistani plate in exactly that spot.
// Each file is marked (asset.extras.debadged); a second run skips it unless --force. Textures shared by several
// materials are painted once. Keep the result looking like a clean, real, badge-less car.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Logger, NodeIO, getBounds } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { MeshoptDecoder, MeshoptEncoder } from 'meshoptimizer';
import sharp from 'sharp';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const VERSION = 1;

// Shapes are in texture fractions (0–1, origin top-left like glTF UVs): [kind, cx, cy, w, h, fill]
// kind 'rect' | 'ellipse'; fill a CSS colour, 'clear' (fully transparent, for alpha-blended decal sheets).
const FIX = {
  alto: {
    paint: [
      // decal sheet (alpha-blended): side-stripe lettering, grille badge, emblem, dealer plate, rear model badge
      { tex: 0, shapes: [['rect', 0.855, 0.025, 0.2, 0.045, '#141414'], ['rect', 0.85, 0.075, 0.2, 0.045, '#141414'], ['rect', 0.875, 0.255, 0.13, 0.04, '#000000'], ['rect', 0.875, 0.41, 0.2, 0.05, '#1b1b1d'], ['rect', 0.625, 0.795, 0.14, 0.11, 'clear'], ['rect', 0.755, 0.79, 0.14, 0.07, 'clear'], ['rect', 0.815, 0.87, 0.36, 0.075, 'clear']] },
      { tex: 1, shapes: [['rect', 0.855, 0.025, 0.2, 0.045, '#000'], ['rect', 0.85, 0.075, 0.2, 0.045, '#000'], ['rect', 0.875, 0.255, 0.13, 0.04, '#000'], ['rect', 0.875, 0.41, 0.2, 0.05, '#000'], ['rect', 0.625, 0.795, 0.14, 0.11, '#000'], ['rect', 0.755, 0.79, 0.14, 0.07, '#000'], ['rect', 0.815, 0.87, 0.36, 0.075, '#000']] },
      // hub-cap logo on the alloy wheels (base colour + emissive share this texture)
      { tex: 2, shapes: [['ellipse', 0.63, 0.078, 0.12, 0.12, '#1d1f21']] },
    ],
  },
  city: {
    paint: [
      // model-name plates on the lamp sheet (their meshes were already dropped)
      { tex: 0, shapes: [['rect', 0.88, 0.455, 0.23, 0.1, '#ffffff'], ['rect', 0.87, 0.635, 0.21, 0.13, '#ffffff']] },
      // lettering + emblem sheet
      { tex: 1, shapes: [['rect', 0.18, 0.55, 0.3, 0.42, '#000000']] },
      // hub-cap emblems on the three wheel designs
      { tex: 2, shapes: [['ellipse', 0.741, 0.244, 0.075, 0.075, '#3a3c3f'], ['ellipse', 0.741, 0.744, 0.075, 0.075, '#2d2f31'], ['ellipse', 0.245, 0.742, 0.07, 0.07, '#3a3c3f']] },
    ],
  },
  cultus: {
    // the model-name sticker sits on the grille/headlight sheet: cut its pieces out by their UVs
    dropUV: [{ mat: 'New_Material_4_d1', box: [0.0, 0.31, 0.25, 0.57] }],
    paint: [{ tex: 6, shapes: [['rect', 0.125, 0.44, 0.25, 0.25, '#000000']] }],
  },
  corolla: {
    paint: [
      // steering-wheel horn pad: emblem on the base colour and on the metal/rough map
      { tex: 1, shapes: [['ellipse', 0.47, 0.705, 0.2, 0.15, '#363636']] },
      { tex: 2, shapes: [['ellipse', 0.47, 0.705, 0.2, 0.15, '#ffff38']] },
      // instrument cluster: model name + emblem in the centre display
      { tex: 3, shapes: [['rect', 0.49, 0.855, 0.1, 0.15, '#06060a']] },
    ],
    // the grille emblem was dropped by the optimiser and left an oval hole in the chrome bar
    fillHole: [{ mat: 'chrome_1', box: [0, 0.4, 0.42, 0.06, 0.56, 0.58] }],
  },
  landcruiser: {
    // "VX-R" and "5.7 V8" on the tailgate are a primitive of their own (body paint, ~420 triangles of letters)
    dropPrim: [{ mat: 'body', maxTris: 600 }],
    // plate holders + printed plates (front and rear)
    rename: [{ mat: 'material', to: 'licence_plate' }, { mat: 'Material__1434', to: 'licence_plate' }, { mat: 'Material__1435', to: 'licence_plate' }, { mat: 'Material__1438', to: 'licence_plate' }],
  },
  fortuner: {
    rename: [{ mat: 'material', to: 'licence_plate' }],
  },
  bolan: {
    // the embossed brand letter on each hub cap
    dropPrim: [{ mat: 'Rims_Gray', maxTris: 1200 }],
  },
};

const argv = process.argv.slice(2);
const opt = (name, def) => {
  const i = argv.indexOf(name);
  if (i < 0) return def;
  const v = argv[i + 1];
  argv.splice(i, 2);
  return v;
};
const dir = path.resolve(ROOT, opt('--dir', 'public/models'));
const force = argv.includes('--force');
const keys = argv.filter((a) => !a.startsWith('--'));
await MeshoptDecoder.ready;
await MeshoptEncoder.ready;
const io = new NodeIO().setLogger(new Logger(Logger.Verbosity.ERROR)).registerExtensions(ALL_EXTENSIONS).registerDependencies({ 'meshopt.decoder': MeshoptDecoder, 'meshopt.encoder': MeshoptEncoder });

// [cars] the high-detail player copies come from the same downloads: same marks, same fixes
for (const k of ['corolla', 'landcruiser']) if (FIX[k]) FIX[k + '_hd'] = FIX[k];
for (const key of keys.length ? keys : Object.keys(FIX)) {
  const fix = FIX[key];
  const file = path.join(dir, key + '.glb');
  if (!fix || !fs.existsSync(file)) {
    console.log(`${key}: nothing to do`);
    continue;
  }
  const doc = await io.read(file);
  const asset = doc.getRoot().getAsset();
  if (asset.extras?.debadged >= VERSION && !force) {
    console.log(`${key}: already done`);
    continue;
  }
  const log = [];
  for (const r of fix.rename || []) for (const m of doc.getRoot().listMaterials()) if (m.getName() === r.mat) (m.setName(r.to), log.push(`material ${r.mat} → ${r.to}`));
  for (const d of fix.dropPrim || []) log.push(...dropPrim(doc, d));
  for (const d of fix.dropUV || []) log.push(...dropUV(doc, d));
  for (const h of fix.fillHole || []) log.push(...fillHole(doc, h));
  for (const p of fix.paint || []) log.push(await paint(doc, p));
  asset.extras = { ...(asset.extras || {}), debadged: VERSION };
  await io.write(file, doc);
  console.log(`${key}: ${log.join('; ')}`);
}

// ---------------------------------------------------------------- operations
function prims(doc, mat) {
  const out = [];
  for (const node of doc.getRoot().listNodes()) {
    const mesh = node.getMesh();
    if (!mesh) continue;
    for (const p of mesh.listPrimitives()) if (p.getMaterial()?.getName() === mat) out.push({ node, mesh, p });
  }
  return out;
}
function triCount(p) {
  return (p.getIndices()?.getCount() ?? p.getAttribute('POSITION').getCount()) / 3;
}

function dropPrim(doc, { mat, maxTris }) {
  const out = [];
  for (const { mesh, p } of prims(doc, mat)) {
    const n = triCount(p);
    if (n > maxTris) continue;
    mesh.removePrimitive(p);
    out.push(`dropped ${mat} primitive (${n} tris)`);
  }
  return out;
}

// connected pieces of a primitive (triangles joined through shared corners, by position)
function pieces(p, M) {
  const pos = p.getAttribute('POSITION'), idx = p.getIndices();
  const n = pos.getCount(), cnt = idx ? idx.getCount() : n;
  const seen = new Map(), rep = new Int32Array(n), t = [0, 0, 0];
  for (let i = 0; i < n; i++) {
    const w = xf(M, pos.getElement(i, t));
    const k = `${w[0].toFixed(5)},${w[1].toFixed(5)},${w[2].toFixed(5)}`;
    rep[i] = seen.get(k) ?? (seen.set(k, i), i);
  }
  const par = Int32Array.from({ length: n }, (_, i) => i);
  const find = (i) => {
    while (par[i] !== i) i = par[i] = par[par[i]];
    return i;
  };
  const vi = (i) => (idx ? idx.getScalar(i) : i);
  for (let i = 0; i + 2 < cnt; i += 3) {
    const r = find(rep[vi(i)]);
    par[find(rep[vi(i + 1)])] = r;
    par[find(rep[vi(i + 2)])] = r;
  }
  return { cnt, vi, root: (tri) => find(rep[vi(tri * 3)]) };
}
function keepTris(doc, mesh, p, keep) {
  const pos = p.getAttribute('POSITION');
  const np = p.clone();
  mesh.removePrimitive(p);
  if (!keep.length) return;
  np.setIndices(doc.createAccessor().setType('SCALAR').setArray(new Uint32Array(keep)).setBuffer(pos.getBuffer()));
  mesh.addPrimitive(np);
}

// drop every piece whose texture coordinates all lie inside box [u0, v0, u1, v1]
function dropUV(doc, { mat, box }) {
  const out = [];
  for (const { node, mesh, p } of prims(doc, mat)) {
    const uv = p.getAttribute('TEXCOORD_0');
    if (!uv) continue;
    const P = pieces(p, node.getWorldMatrix());
    const inside = new Map(), t = [0, 0];
    for (let i = 0; i < P.cnt; i++) {
      const r = P.root(Math.floor(i / 3));
      uv.getElement(P.vi(i), t);
      const ok = t[0] >= box[0] && t[0] <= box[2] && t[1] >= box[1] && t[1] <= box[3];
      inside.set(r, (inside.get(r) ?? true) && ok);
    }
    const keep = [];
    let dropped = 0;
    for (let tri = 0; tri < P.cnt / 3; tri++) {
      if (inside.get(P.root(tri))) dropped++;
      else keep.push(P.vi(tri * 3), P.vi(tri * 3 + 1), P.vi(tri * 3 + 2));
    }
    if (!dropped) continue;
    keepTris(doc, mesh, p, keep);
    out.push(`cut ${dropped} tris of ${mat} by UV`);
  }
  return out;
}

// close a hole: boundary edges of the material's mesh inside box (fractions of the model bounds) → fan from their
// centre, same material (so a chrome bar runs on where an emblem used to sit)
function fillHole(doc, { mat, box }) {
  const sb = getBounds(doc.getRoot().listScenes()[0]);
  const ext = [0, 1, 2].map((k) => sb.max[k] - sb.min[k]);
  const out = [];
  for (const { node, mesh, p } of prims(doc, mat)) {
    const M = node.getWorldMatrix();
    const pos = p.getAttribute('POSITION'), idx = p.getIndices();
    const n = pos.getCount(), cnt = idx ? idx.getCount() : n;
    const vi = (i) => (idx ? idx.getScalar(i) : i);
    // weld by position so UV/normal seams don't count as boundaries
    const key = new Map(), rep = new Int32Array(n), t = [0, 0, 0];
    const W = [];
    for (let i = 0; i < n; i++) {
      const w = xf(M, pos.getElement(i, t));
      W.push(w);
      const k = `${w[0].toFixed(5)},${w[1].toFixed(5)},${w[2].toFixed(5)}`;
      rep[i] = key.get(k) ?? (key.set(k, i), i);
    }
    const edges = new Map();
    for (let i = 0; i + 2 < cnt; i += 3)
      for (let j = 0; j < 3; j++) {
        const a = rep[vi(i + j)], b = rep[vi(i + ((j + 1) % 3))];
        const k = a < b ? a + ',' + b : b + ',' + a;
        edges.set(k, (edges.get(k) || 0) + 1);
      }
    const inBox = (w) => [0, 1, 2].every((k) => {
      const f = (w[k] - sb.min[k]) / ext[k];
      return f >= box[k] && f <= box[k + 3];
    });
    const bnd = [...edges].filter(([, c]) => c === 1).map(([k]) => k.split(',').map(Number)).filter(([a, b]) => inBox(W[a]) && inBox(W[b]));
    if (bnd.length < 3) continue;
    const c = [0, 0, 0];
    let m = 0;
    for (const [a, b] of bnd)
      for (const v of [a, b]) {
        for (let k = 0; k < 3; k++) c[k] += W[v][k];
        m++;
      }
    for (let k = 0; k < 3; k++) c[k] /= m;
    // new vertices (local space of the node): centre + the boundary corners, normals facing out of the car's front
    const inv = invert(M);
    const corners = [...new Set(bnd.flat())];
    const local = (w) => xf(inv, w);
    const posArr = [], nrmArr = [], uvArr = [], ind = [];
    const nrm = p.getAttribute('NORMAL'), uvA = p.getAttribute('TEXCOORD_0');
    const avgN = [0, 0, 0];
    if (nrm) for (const v of corners) {
      const nn = nrm.getElement(v, [0, 0, 0]);
      for (let k = 0; k < 3; k++) avgN[k] += nn[k];
    }
    const ln = Math.hypot(...avgN) || 1;
    const push = (w) => {
      posArr.push(...local(w));
      nrmArr.push(avgN[0] / ln, avgN[1] / ln, avgN[2] / ln);
      uvArr.push(0.5, 0.5);
      return posArr.length / 3 - 1;
    };
    const ci = push(c);
    const id = new Map(corners.map((v) => [v, push(W[v])]));
    for (const [a, b] of bnd) ind.push(ci, id.get(a), id.get(b));
    const prim = doc.createPrimitive().setMaterial(p.getMaterial());
    const buf = pos.getBuffer();
    prim.setAttribute('POSITION', doc.createAccessor().setType('VEC3').setArray(new Float32Array(posArr)).setBuffer(buf));
    if (nrm) prim.setAttribute('NORMAL', doc.createAccessor().setType('VEC3').setArray(new Float32Array(nrmArr)).setBuffer(buf));
    if (uvA) prim.setAttribute('TEXCOORD_0', doc.createAccessor().setType('VEC2').setArray(new Float32Array(uvArr)).setBuffer(buf));
    prim.setIndices(doc.createAccessor().setType('SCALAR').setArray(new Uint32Array(ind)).setBuffer(buf));
    // double-sided cap: add the reverse winding too (the fan's orientation is not known)
    const rev = [];
    for (let i = 0; i < ind.length; i += 3) rev.push(ind[i], ind[i + 2], ind[i + 1]);
    prim.getIndices().setArray(new Uint32Array([...ind, ...rev]));
    mesh.addPrimitive(prim);
    out.push(`closed a ${bnd.length}-edge hole in ${mat}`);
  }
  return out;
}

async function paint(doc, { tex, shapes }) {
  const t = doc.getRoot().listTextures()[tex];
  if (!t) return `no texture ${tex}`;
  const img = Buffer.from(t.getImage());
  const meta = await sharp(img).metadata();
  const W = meta.width, H = meta.height;
  const png = t.getMimeType() === 'image/png';
  const svgShape = ([kind, cx, cy, w, h, fill]) => {
    const f = fill === 'clear' ? '#000' : fill;
    return kind === 'ellipse'
      ? `<ellipse cx="${cx * W}" cy="${cy * H}" rx="${(w * W) / 2}" ry="${(h * H) / 2}" fill="${f}"/>`
      : `<rect x="${(cx - w / 2) * W}" y="${(cy - h / 2) * H}" width="${w * W}" height="${h * H}" fill="${f}"/>`;
  };
  const opaque = shapes.filter((s) => s[5] !== 'clear');
  const clear = shapes.filter((s) => s[5] === 'clear');
  let pipe = sharp(img).ensureAlpha();
  const comps = [];
  if (opaque.length) comps.push({ input: Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}">${opaque.map(svgShape).join('')}</svg>`), blend: 'over' });
  if (clear.length) comps.push({ input: Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}">${clear.map(svgShape).join('')}</svg>`), blend: 'dest-out' });
  pipe = pipe.composite(comps);
  const outBuf = png ? await pipe.png({ compressionLevel: 9 }).toBuffer() : await pipe.flatten({ background: '#000' }).jpeg({ quality: 90, mozjpeg: true }).toBuffer();
  t.setImage(new Uint8Array(outBuf));
  return `painted ${shapes.length} mark(s) on texture ${tex}`;
}

// ---------------------------------------------------------------- math
function xf(m, v) {
  const [x, y, z] = v;
  return [m[0] * x + m[4] * y + m[8] * z + m[12], m[1] * x + m[5] * y + m[9] * z + m[13], m[2] * x + m[6] * y + m[10] * z + m[14]];
}
function invert(m) {
  const [a00, a01, a02, a03, a10, a11, a12, a13, a20, a21, a22, a23, a30, a31, a32, a33] = m;
  const b00 = a00 * a11 - a01 * a10, b01 = a00 * a12 - a02 * a10, b02 = a00 * a13 - a03 * a10, b03 = a01 * a12 - a02 * a11;
  const b04 = a01 * a13 - a03 * a11, b05 = a02 * a13 - a03 * a12, b06 = a20 * a31 - a21 * a30, b07 = a20 * a32 - a22 * a30;
  const b08 = a20 * a33 - a23 * a30, b09 = a21 * a32 - a22 * a31, b10 = a21 * a33 - a23 * a31, b11 = a22 * a33 - a23 * a32;
  const det = 1 / (b00 * b11 - b01 * b10 + b02 * b09 + b03 * b08 - b04 * b07 + b05 * b06);
  return [
    (a11 * b11 - a12 * b10 + a13 * b09) * det, (a02 * b10 - a01 * b11 - a03 * b09) * det, (a31 * b05 - a32 * b04 + a33 * b03) * det, (a22 * b04 - a21 * b05 - a23 * b03) * det,
    (a12 * b08 - a10 * b11 - a13 * b07) * det, (a00 * b11 - a02 * b08 + a03 * b07) * det, (a32 * b02 - a30 * b05 - a33 * b01) * det, (a20 * b05 - a22 * b02 + a23 * b01) * det,
    (a10 * b10 - a11 * b08 + a13 * b06) * det, (a01 * b08 - a00 * b10 - a03 * b06) * det, (a30 * b04 - a31 * b02 + a33 * b00) * det, (a21 * b02 - a20 * b04 - a23 * b00) * det,
    (a11 * b07 - a10 * b09 - a12 * b06) * det, (a00 * b09 - a01 * b07 + a02 * b06) * det, (a31 * b01 - a30 * b03 - a32 * b00) * det, (a20 * b03 - a21 * b01 + a22 * b00) * det,
  ];
}
