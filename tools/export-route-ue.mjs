// Exports a slice of the real M-2 profile (OpenStreetMap + SRTM, see public/assets/road/m2_profile.json)
// as a spline/CSV that Unreal Engine can import. Real-world metres, 1:1; apply any gameplay compression in UE.
// Usage: node tools/export-route-ue.mjs [fromKm=201.25] [toKm=252.52] [out=unreal/Data] [name=salt_range_route]
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';

const [from = 201.25, to = 252.52, out = 'unreal/Data', name = 'salt_range_route'] = process.argv.slice(2).map((v, i) => (i < 2 ? Number(v) : v));
const p = JSON.parse(readFileSync(new URL('../public/assets/road/m2_profile.json', import.meta.url)));
const step = p.stepM / 1000;
const i0 = Math.round(from / step), i1 = Math.round(to / step);
const rad = (d) => (d * Math.PI) / 180;

// Integrate heading (deg clockwise from north) into local metres. UE axes (cm): X = east, Y = south (UE is left-handed), Z = up.
let east = 0, north = 0;
const pts = [];
for (let i = i0; i <= i1; i++) {
  if (i > i0) {
    const h = rad((p.head[i] + p.head[i - 1]) / 2);
    east += Math.sin(h) * p.stepM; north += Math.cos(h) * p.stepM;
  }
  pts.push({ km: +p.km[i].toFixed(3), eastM: +east.toFixed(2), northM: +north.toFixed(2), elevM: p.elev[i], headDeg: p.head[i], curv: p.curv[i], grade: p.grade[i] });
}
const inRange = (a, b) => a < to && b > from;
const lane = (km) => p.lanes.find((l) => km >= l.fromKm && km < l.toKm)?.n ?? 3;
const speed = (km) => p.speed.find((l) => km >= l.fromKm && km < l.toKm)?.kmh ?? 120;
const first = pts[0];
const toUE = (q) => ({ X: Math.round((q.eastM - first.eastM) * 100), Y: Math.round(-(q.northM - first.northM) * 100), Z: Math.round((q.elevM - first.elevM) * 100) });

const meta = {
  name: `M-2 slice km ${from} to ${to}`, source: p.source, license: p.license, attribution: p.attribution,
  lengthKm: +(to - from).toFixed(2), points: pts.length, stepM: p.stepM,
  lanesAtStart: lane(from), speedLimitKmh: speed(from), unit: 'UE centimetres, origin at slice start, +X east, +Y south, +Z up',
  elevGainM: +pts.reduce((s, q, i) => s + (i && q.elevM > pts[i - 1].elevM ? q.elevM - pts[i - 1].elevM : 0), 0).toFixed(1),
  maxGrade: +Math.max(...pts.map((q) => Math.abs(q.grade))).toFixed(4),
  bridges: p.bridges.filter((b) => inRange(b.fromKm, b.toKm)),
  places: p.places.filter((q) => q.km >= from && q.km <= to),
  lanes: p.lanes.filter((l) => inRange(l.fromKm, l.toKm)), speed: p.speed.filter((l) => inRange(l.fromKm, l.toKm)),
};
mkdirSync(out, { recursive: true });
const csv = ['km,X_cm,Y_cm,Z_cm,headDeg,curv,grade,lanes,speedKmh', ...pts.map((q) => { const u = toUE(q); return [q.km, u.X, u.Y, u.Z, q.headDeg, q.curv, q.grade, lane(q.km), speed(q.km)].join(','); })];
writeFileSync(`${out}/${name}.csv`, csv.join('\n') + '\n');
writeFileSync(`${out}/${name}.json`, JSON.stringify({ meta, spline: pts.map(toUE) }));
console.log(meta.name, '|', meta.lengthKm, 'km |', pts.length, 'pts | gain', meta.elevGainM, 'm | max grade', meta.maxGrade, '| bridges', meta.bridges.length, '| places', meta.places.map((q) => q.name).join(', '));
