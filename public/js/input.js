// Keyboard, touch buttons and gamepad → one input state.
export const input = { throttle: 0, brake: 0, steer: 0, nitro: false, horn: false };
const keys = new Set();
const touch = { left: false, right: false, gas: false, brake: false, nitro: false, horn: false };
const GAME_KEYS = new Set(['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space', 'ShiftLeft', 'ShiftRight']);

export function initInput(onKey) {
  addEventListener('keydown', (e) => {
    const tag = e.target?.tagName;
    if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') return;
    keys.add(e.code);
    if (!e.repeat) onKey(e.code);
    if (GAME_KEYS.has(e.code)) e.preventDefault();
  });
  addEventListener('keyup', (e) => keys.delete(e.code));
  addEventListener('blur', () => keys.clear());
  document.querySelectorAll('[data-touch]').forEach((el) => {
    const k = el.dataset.touch;
    const on = (e) => {
      e.preventDefault();
      touch[k] = true;
      el.classList.add('on');
      onKey('touch');
    };
    const off = (e) => {
      e.preventDefault();
      touch[k] = false;
      el.classList.remove('on');
    };
    el.addEventListener('pointerdown', on);
    el.addEventListener('pointerup', off);
    el.addEventListener('pointercancel', off);
    el.addEventListener('pointerleave', off);
    el.addEventListener('contextmenu', (e) => e.preventDefault());
  });
}

export function readInput(dt) {
  let gpSteer = 0, gpGas = 0, gpBrake = 0, gpNitro = false, gpHorn = false;
  const pads = navigator.getGamepads ? navigator.getGamepads() : [];
  for (const gp of pads) {
    if (!gp) continue;
    if (Math.abs(gp.axes[0]) > 0.15) gpSteer = gp.axes[0];
    gpGas = Math.max(gpGas, gp.buttons[7]?.value || 0, gp.buttons[0]?.pressed ? 1 : 0);
    gpBrake = Math.max(gpBrake, gp.buttons[6]?.value || 0);
    gpNitro ||= !!gp.buttons[2]?.pressed || !!gp.buttons[5]?.pressed;
    gpHorn ||= !!gp.buttons[1]?.pressed;
    break;
  }
  const left = keys.has('ArrowLeft') || keys.has('KeyA') || touch.left;
  const right = keys.has('ArrowRight') || keys.has('KeyD') || touch.right;
  const target = gpSteer || (right ? 1 : 0) - (left ? 1 : 0);
  input.steer += (target - input.steer) * Math.min(1, dt * (target === 0 ? 10 : 6));
  input.throttle = keys.has('ArrowUp') || keys.has('KeyW') || touch.gas ? 1 : gpGas;
  input.brake = keys.has('ArrowDown') || keys.has('KeyS') || keys.has('Space') || touch.brake ? 1 : gpBrake;
  input.nitro = keys.has('ShiftLeft') || keys.has('ShiftRight') || keys.has('KeyN') || touch.nitro || gpNitro;
  input.horn = keys.has('KeyH') || touch.horn || gpHorn;
  return input;
}

export const NO_INPUT = { throttle: 0, brake: 0, steer: 0, nitro: false, horn: false };
