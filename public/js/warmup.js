// [render] Pre-compile / pre-upload everything the first seconds of a race will need, while the menu is showing,
// so driving never stalls on a lazy shader compile or a first-time GPU upload.
//
// warmScene() places one of every vehicle / person / animal behind the camera (outside the view, inside the shadow
// box), compiles all materials asynchronously (KHR_parallel_shader_compile), renders a few frames so the shadow
// depth programs and the post-fx passes are built too, then removes them again.
import * as THREE from 'three';
import { makeVehicle, makeCart, makeDog, TRAFFIC_TYPES } from './vehicles.js';
import { createPerson } from './people.js';
import { PLAYER_VEHICLES } from './config.js';

const frames = (n) => new Promise((res) => { const f = () => (--n <= 0 ? res() : requestAnimationFrame(f)); requestAnimationFrame(f); });

export async function warmScene({ scene, camera, renderer, fx, kinds = [], vehicles = true }) {
  const g = new THREE.Group();
  const made = [];
  let z = camera.position.z + 6;
  const put = (o, dz = 5) => { o.position.set(-6 + (made.length % 3) * 6, 0, (z += dz)); g.add(o); made.push(o); };
  try {
    const seen = new Set();
    if (vehicles) for (const t of [...TRAFFIC_TYPES, ...Object.values(PLAYER_VEHICLES).map((v) => v.model).filter(Boolean)]) {
      if (seen.has(t)) continue;
      seen.add(t);
      try { const v = makeVehicle(t, 0x8a8a8a); put(v.root, 7); made.at(-1).__v = v; } catch (e) { /* unknown type: skip */ }
    }
    if (vehicles) for (const k of ['donkey', 'tanga']) { try { put(makeCart(k).root, 6); } catch (e) { /* optional */ } }
    if (vehicles) try { put(makeDog(0xc49a6c), 2); } catch (e) { /* optional */ }
    for (const kind of kinds) { const p = createPerson({ kind, clip: 'walk', seed: made.length }); if (p) { put(p, 1.5); p.__person = true; } }
    scene.add(g);
    g.updateMatrixWorld(true);
    await renderer.compileAsync(scene, camera);
    await fx.warm();
    await frames(3); // the normal frame loop draws them (shadow pass + post-fx) before we take them away
  } catch (e) {
    console.warn('[warmup]', e?.message || e);
  } finally {
    for (const o of made) if (o.__person && o.release) o.release();
    scene.remove(g);
  }
}
