// [integrate] Realistic dipped-beam headlights.
// A plain round SpotLight looks like a torch: a hard ellipse of light 10-25 m ahead and anything in front of the car
// (the back of a lorry) lit as brightly as the road under the bumper. Real low beams have a sharp horizontal cut-off
// just below the horizon, a hot spot right under it that throws light 40-60 m down the road, a weak spill above it and
// (Pakistan drives on the left) a 15-degree kick-up of the cut-off towards the left verge. This module paints that beam
// pattern into a small canvas and projects it with SpotLight.map (a light cookie). The same texture is put on the
// post-fx stand-in spot so the scene's light setup (NUM_SPOT_LIGHT_MAPS) never changes and no shader recompiles.
import * as THREE from 'three';

const HALF = 0.62; // spot cone half-angle (rad); the cookie spans tan(+-HALF)
let beam = null, flat = null;

export function beamTexture() {
  if (beam) return beam;
  const N = 256, c = document.createElement('canvas');
  c.width = c.height = N;
  const g = c.getContext('2d'), img = g.createImageData(N, N), T = Math.tan(HALF), D = 180 / Math.PI;
  for (let y = 0; y < N; y++) {
    const v = 1 - ((y + 0.5) / N) * 2; // +1 = up
    const e = Math.atan(v * T) * D; // elevation in degrees
    for (let x = 0; x < N; x++) {
      const u = ((x + 0.5) / N) * 2 - 1; // +1 = right (median side)
      const h = Math.atan(u * T) * D;
      const cut = -0.6 + Math.min(2.2, Math.max(0, -h - 1) * 0.27); // left-hand traffic: kick-up towards the left verge
      const below = cut - e; // degrees under the cut-off
      // hot spot under the cut-off, falling off ~1/tan^1.7 further down so the lit road is about even from 6 m to 45 m
      const core = Math.min(1, (1.3 / Math.max(1.3, -e)) ** 1.7);
      const edge = THREE.MathUtils.smoothstep(below, -0.5, 0.35); // crisp but anti-aliased cut-off line
      const spill = 0.018 * Math.exp(-Math.max(0, -below) / 9);
      const wide = 0.5 * Math.exp(-((h / 12) ** 2)) + 0.5 * Math.exp(-((h / 30) ** 2));
      const r = Math.hypot(u, v), vign = 1 - THREE.MathUtils.smoothstep(r, 0.82, 0.99);
      const f = Math.min(1, (spill + (core - spill) * edge) * wide * vign);
      const i = (y * N + x) * 4;
      const s = Math.round(255 * Math.sqrt(f)); // store sqrt: more precision in the dim spill (squared back by sRGB-ish decode below)
      img.data[i] = img.data[i + 1] = img.data[i + 2] = s;
      img.data[i + 3] = 255;
    }
  }
  g.putImageData(img, 0, 0);
  beam = new THREE.CanvasTexture(c);
  beam.colorSpace = THREE.SRGBColorSpace; // ~gamma 2.2 decode: roughly undoes the sqrt above
  beam.minFilter = THREE.LinearFilter;
  beam.generateMipmaps = false;
  return beam;
}

// neutral cookie for spots that are not headlights (the horse's overhead fill light) - keeps the light setup identical
export function flatTexture() {
  if (flat) return flat;
  flat = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1);
  flat.needsUpdate = true;
  return flat;
}

// turn the player's SpotLight into a dipped beam (cars and bikes): aim along the road, 1 degree down
export function applyBeam(spot, target) {
  spot.map = beamTexture();
  spot.angle = HALF;
  spot.penumbra = 0.15;
  spot.decay = 1;
  spot.distance = 220;
  target.position.set(0, spot.position.y - 0.7, -40);
}

// intensity per weather for the beam (the round spot used 0/35/140/60)
export const BEAM = { day: 0, sunset: 200, night: 650, fog: 320 };
