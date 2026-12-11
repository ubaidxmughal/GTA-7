// Real M-2 road profile (OpenStreetMap + SRTM) -> lookups for the game.
// Usage:  const road = await loadRoadProfile('assets/road/m2_profile.json');
//         const [cx, cy] = road.bendAt(zToKm(camera.position.z)); curveU.value.set(cx, cy);
// km = real km from the Ravi Toll Plaza booths (0 .. road.lengthKm = 336.8). With KM = 100 game m per km,
// game z = -km * 100, exactly as config.js kmToZ().
export async function loadRoadProfile(url = 'assets/road/m2_profile.json') {
  const p = await (await fetch(url)).json();
  return makeRoadProfile(p);
}

export function makeRoadProfile(p) {
  const step = p.stepM / 1000; // km between samples
  const n = p.curv.length;
  const curv = Float32Array.from(p.curv), elev = Float32Array.from(p.elev), grade = Float32Array.from(p.grade), head = Float32Array.from(p.head);
  const bx = Float32Array.from(p.bend.x, (v) => v * 1e-6), by = Float32Array.from(p.bend.y, (v) => v * 1e-6);
  const bstep = p.bend.stepM / 1000;
  const lerpArr = (a, st, km) => {
    const f = Math.min(Math.max(km / st, 0), a.length - 1);
    const i = Math.min(Math.floor(f), a.length - 2), t = f - i;
    return a[i] + (a[i + 1] - a[i]) * t;
  };
  // linear up to m/2, then eases towards m (keeps sign and ordering)
  const soft = (v, m) => { const a = Math.abs(v), k = m / 2; return a <= k ? v : Math.sign(v) * (k + (m - k) * Math.tanh((a - k) / (m - k))); };
  const span = (list, km) => list.find((s) => km >= s.fromKm && km < s.toKm) || list[km <= 0 ? 0 : list.length - 1];
  // straight & level through the toll plazas (game stands still there)
  const ends = (km) => Math.min(1, Math.max(0, km / 0.8), Math.max(0, (p.lengthKm - km) / 0.8));

  return {
    data: p,
    lengthKm: p.lengthKm,
    /** horizontal curvature, 1/m, + = right turn northbound */
    curvAt: (km) => lerpArr(curv, step, km),
    /** road elevation, m above sea level */
    elevAt: (km) => lerpArr(elev, step, km),
    /** grade dz/ds (0.05 = 5 % uphill northbound) */
    gradeAt: (km) => lerpArr(grade, step, km),
    /** heading, degrees clockwise from north, 0..360 (interpolated the short way round) */
    headAt(km) {
      const f = Math.min(Math.max(km / step, 0), n - 1);
      const i = Math.min(Math.floor(f), n - 2), t = f - i;
      const d = ((head[i + 1] - head[i] + 540) % 360) - 180;
      return (head[i] + d * t + 360) % 360;
    },
    /** curveU values (game units) for a camera at this km. hScale/vScale multiply the real-shape bend
     *  (1 = real curve radius / real grade); the result is soft-clamped so hairpins can't fold the world. */
    bendAt(km, hScale = 1, vScale = 1, maxX = Math.min(p.bend.softClampX, 1.5e-4), maxY = Math.min(p.bend.softClampY, 4e-5)) {
      // triangle-weighted average over ±1.6 km: the curved world eases between bends instead of snapping/warping,
      // and the tighter clamps (≈150 m sideways / 40 m lift at 1 km ahead) stop the road shooting into the sky
      let sx = 0, sy = 0, sw = 0;
      for (let j = -4; j <= 4; j++) {
        const w = 5 - Math.abs(j), k = km + j * 0.4;
        sx += lerpArr(bx, bstep, k) * w;
        sy += lerpArr(by, bstep, k) * w;
        sw += w;
      }
      const e = ends(km);
      return [soft((sx / sw) * hScale * e, maxX), soft((sy / sw) * vScale * e, maxY)];
    },
    speedAt: (km) => span(p.speed, km).kmh,
    lanesAt: (km) => span(p.lanes, km).n,
    /** bridge under this km or null: { fromKm, toKm, over: river|stream|canal|drain|rail|road|valley, river?, name?, ur? } */
    bridgeAt: (km) => p.bridges.find((b) => km >= b.fromKm && km <= b.toKm) || null,
    /** places within [km0, km1] */
    placesBetween: (km0, km1) => p.places.filter((x) => x.km >= km0 && x.km <= km1),
  };
}
