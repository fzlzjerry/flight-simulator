/**
 * Gamepads, joysticks, throttles and pedals through the browser's Gamepad API, polled once a frame.
 *  - axes (`CONTROLS.gamepad.axes`, set in the menu): roll, pitch, yaw — a deflected axis takes over its stick axis as
 *    a held key does (Mouse Aim: the aim rides with the nose; Full Real: it is the stick); throttle — an absolute lever,
 *    taken only when it moves, so the throttle keys keep working; lookX / lookY — the head, as long as it is deflected;
 *  - buttons (`CONTROLS.gamepad.buttons`): actions, as keys are (a press, and held). Any connected device's button
 *    counts; an axis can name its device, so a separate stick and throttle work together.
 * Browsers expose a device only after one of its buttons is pressed on the page.
 */
import { CONTROLS, type Action } from './bindings';
import type { InputManager } from './InputManager';
import type { GamepadAxisBinding, GamepadAxisRole } from './userControls';

export interface PadAxes {
  /** −1…1, null while centred (within the dead zone) or unbound */
  roll: number | null;
  pitch: number | null;
  yaw: number | null;
  lookX: number | null;
  lookY: number | null;
  /** lever 0…1 when it has moved since the last frame, else null */
  throttle: number | null;
}

/** a trigger or button counts as pressed past half travel */
const PRESSED = 0.5;

function pads(): Gamepad[] {
  try { return [...(navigator.getGamepads?.() ?? [])].filter((p): p is Gamepad => !!p && p.connected); } catch { return []; }
}

/** the raw value (−1…1, inverted as bound) of a bound axis, or null when no connected device has it */
export function axisValue(list: readonly Gamepad[], b: GamepadAxisBinding): number | null {
  if (b.axis < 0) return null;
  const pad = list.find((p) => (b.device === undefined || p.id === b.device) && b.axis < p.axes.length);
  if (!pad) return null;
  const v = pad.axes[b.axis];
  return Number.isFinite(v) ? (b.invert ? -v : v) : null;
}

/** dead zone (rescaled so the travel stays −1…1) and expo; null in the dead zone */
export function shapeAxis(v: number, deadzone: number, expo: number): number | null {
  const a = Math.abs(v);
  if (a <= deadzone) return null;
  const x = Math.min(1, (a - deadzone) / Math.max(1 - deadzone, 1e-6));
  return Math.sign(v) * ((1 - expo) * x + expo * x * x * x);
}

export class GamepadInput {
  readonly axes: PadAxes = { roll: null, pitch: null, yaw: null, lookX: null, lookY: null, throttle: null };
  /** names of the connected devices (the menu shows them) */
  devices: string[] = [];
  private lastThrottle = Number.NaN;
  private readonly down = new Set<Action>();

  /** Read the devices: the axes, and the actions of the buttons held (handed to the input as presses / held). */
  poll(input: InputManager): void {
    const list = pads();
    this.devices = list.map((p) => p.id);
    const g = CONTROLS.gamepad, axes = g.axes as Record<GamepadAxisRole, GamepadAxisBinding>;
    for (const role of ['roll', 'pitch', 'yaw', 'lookX', 'lookY'] as const) {
      const v = axisValue(list, axes[role]);
      this.axes[role] = v === null ? null : shapeAxis(v, g.deadzone, role === 'lookX' || role === 'lookY' ? 0 : g.expo);
    }
    const t = axisValue(list, axes.throttle);
    const lever = t === null ? Number.NaN : (t + 1) / 2;
    // the lever is taken when it moves (≥ 1 % of travel), so the throttle keys still work while it rests
    this.axes.throttle = Number.isFinite(lever) && (!Number.isFinite(this.lastThrottle) || Math.abs(lever - this.lastThrottle) >= 0.01) ? lever : null;
    if (this.axes.throttle !== null || !Number.isFinite(lever)) this.lastThrottle = lever;
    this.down.clear();
    for (const [action, buttons] of Object.entries(g.buttons) as [Action, number[]][])
      if (list.some((p) => buttons.some((b) => b < p.buttons.length && (p.buttons[b].pressed || p.buttons[b].value > PRESSED)))) this.down.add(action);
    input.setPadActions(this.down);
  }
}

/**
 * The first button pressed (that was not already down when asked) on any device, for rebinding; null when cancelled
 * (`signal`) or after `timeout` ms.
 */
export function captureButton(signal: AbortSignal, timeout = 8000): Promise<number | null> {
  const base = new Map(pads().map((p) => [p.index, p.buttons.map((b) => b.pressed || b.value > PRESSED)]));
  return poll(signal, timeout, () => {
    for (const p of pads()) {
      const was = base.get(p.index) ?? [];
      const i = p.buttons.findIndex((b, k) => (b.pressed || b.value > PRESSED) && !was[k]);
      if (i >= 0) return i;
    }
    return undefined;
  });
}

/**
 * The axis moved most (past half its travel from where it rested when asked), for rebinding: `invert` so that the
 * way it was moved reads positive (move the stick right for roll, back for pitch, the throttle forward…).
 */
export function captureAxis(signal: AbortSignal, timeout = 8000): Promise<GamepadAxisBinding | null> {
  const base = new Map(pads().map((p) => [p.index, [...p.axes]]));
  return poll(signal, timeout, () => {
    for (const p of pads()) {
      const rest = base.get(p.index) ?? p.axes.map(() => 0);
      let best = -1, delta = 0;
      p.axes.forEach((v, k) => { const d = v - (rest[k] ?? 0); if (Math.abs(d) > 0.5 && Math.abs(d) > Math.abs(delta)) { best = k; delta = d; } });
      if (best >= 0) return { axis: best, invert: delta < 0, device: p.id };
    }
    return undefined;
  });
}

function poll<T>(signal: AbortSignal, timeout: number, check: () => T | undefined): Promise<T | null> {
  return new Promise((resolve) => {
    const end = performance.now() + timeout;
    const step = () => {
      if (signal.aborted || performance.now() > end) { resolve(null); return; }
      const r = check();
      if (r !== undefined) resolve(r); else requestAnimationFrame(step);
    };
    step();
  });
}
