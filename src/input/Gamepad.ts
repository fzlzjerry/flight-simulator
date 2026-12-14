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
import { matchesAxisDevice, type GamepadAxisBinding, type GamepadAxisRole, type GamepadButtonBinding } from './userControls';

export interface PadAxes {
  /** −1…1, null while centred (within the dead zone) or unbound */
  roll: number | null;
  pitch: number | null;
  yaw: number | null;
  lookX: number | null;
  lookY: number | null;
  brakeL: number | null;
  brakeR: number | null;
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
  const pad = list.find((p) => b.axis < p.axes.length && matchesAxisDevice(b, p.id));
  if (!pad) return null;
  const v = pad.axes[b.axis];
  return Number.isFinite(v) ? (b.invert ? -v : v) : null;
}

/** dead zone (rescaled so the travel stays −1…1) and expo; null in the dead zone */
export function shapeAxis(v: number, deadzone: number, expo: number, sensitivity = 1): number | null {
  const a = Math.abs(v);
  if (a <= deadzone) return null;
  const x = Math.min(1, (a - deadzone) / Math.max(1 - deadzone, 1e-6));
  return Math.sign(v) * Math.min(1, sensitivity * ((1 - expo) * x + expo * x * x * x));
}

export function isToeBrake(role: GamepadAxisRole): boolean {
  return role === 'brakeL' || role === 'brakeR';
}

export function axisCurve(role: GamepadAxisRole) {
  const g = CONTROLS.gamepad, curve = g.axisConfig?.[role];
  const stick = role === 'roll' || role === 'pitch' || role === 'yaw';
  return { deadzone: curve?.deadzone ?? (role === 'throttle' ? 0 : g.deadzone),
    expo: curve?.expo ?? (stick ? g.expo : 0), sensitivity: curve?.sensitivity ?? 1 };
}

export function calibratedAxis(role: GamepadAxisRole, value: number): number | null {
  const { deadzone, expo, sensitivity } = axisCurve(role);
  if (isToeBrake(role)) {
    const travel = CONTROLS.gamepad.axes[role].centerRest ? Math.max(0, value) : (value + 1) / 2;
    return shapeAxis(travel, deadzone, expo, sensitivity) ?? 0;
  }
  const shaped = shapeAxis(value, deadzone, expo, sensitivity);
  return role === 'throttle' ? ((shaped ?? 0) + 1) / 2 : shaped;
}

export interface GamepadSnapshot { deviceId: string; index: number; axes: number[]; buttons: number[]; pressed: boolean[] }
export function gamepadSnapshots(): GamepadSnapshot[] {
  return pads().map((p) => ({ deviceId: p.id, index: p.index, axes: [...p.axes], buttons: p.buttons.map((b) => b.value), pressed: p.buttons.map((b) => b.pressed || b.value > PRESSED) }));
}

export class GamepadInput {
  readonly axes: PadAxes = { roll: null, pitch: null, yaw: null, lookX: null, lookY: null, throttle: null, brakeL: null, brakeR: null };
  /** names of the connected devices (the menu shows them) */
  devices: string[] = [];
  private lastThrottle = Number.NaN;
  private readonly down = new Set<Action>();

  /** Read the devices: the axes, and the actions of the buttons held (handed to the input as presses / held). */
  poll(input: InputManager): void {
    const list = pads();
    this.devices = list.map((p) => p.id);
    const g = CONTROLS.gamepad, axes = g.axes as Record<GamepadAxisRole, GamepadAxisBinding>;
    for (const role of ['roll', 'pitch', 'yaw', 'lookX', 'lookY', 'brakeL', 'brakeR'] as const) {
      const v = axisValue(list, axes[role]);
      this.axes[role] = v === null ? null : calibratedAxis(role, v);
    }
    const t = axisValue(list, axes.throttle);
    const lever = t === null ? Number.NaN : calibratedAxis('throttle', t) ?? Number.NaN;
    // the lever is taken when it moves (≥ 1 % of travel), so the throttle keys still work while it rests
    this.axes.throttle = Number.isFinite(lever) && (!Number.isFinite(this.lastThrottle) || Math.abs(lever - this.lastThrottle) >= 0.01) ? lever : null;
    if (this.axes.throttle !== null || !Number.isFinite(lever)) this.lastThrottle = lever;
    this.down.clear();
    for (const [action, buttons] of Object.entries(g.buttons) as [Action, GamepadButtonBinding[]][])
      if (list.some((p) => buttons.some((b) => {
        if (typeof b !== 'number' && b.deviceId !== undefined && b.deviceId !== p.id) return false;
        const state = p.buttons[typeof b === 'number' ? b : b.index];
        return state && (state.pressed || state.value > PRESSED);
      }))) this.down.add(action);
    input.setPadActions(this.down);
  }
}

/**
 * The first button pressed (that was not already down when asked) on any device, for rebinding; null when cancelled
 * (`signal`) or after `timeout` ms.
 */
export async function captureButton(signal: AbortSignal, timeout = 8000): Promise<number | null> {
  return (await captureDeviceButton(signal, timeout))?.index ?? null;
}

export function captureDeviceButton(signal: AbortSignal, timeout = 8000): Promise<{ deviceId: string; index: number } | null> {
  const previous = new Map(pads().map((p) => [p.index, p.buttons.map((b) => b.pressed || b.value > PRESSED)]));
  return poll(signal, timeout, () => {
    for (const p of pads()) {
      const was = previous.get(p.index) ?? [];
      const down = p.buttons.map((b) => b.pressed || b.value > PRESSED);
      previous.set(p.index, down);
      const i = down.findIndex((b, k) => b && !was[k]);
      if (i >= 0) return { deviceId: p.id, index: i };
    }
    return undefined;
  });
}

/**
 * The axis moved most (past half its travel from where it rested when asked), for rebinding: `invert` so that the
 * way it was moved reads positive (move the stick right for roll, back for pitch, the throttle forward…).
 */
export function captureAxis(signal: AbortSignal, timeout = 8000, role?: GamepadAxisRole): Promise<GamepadAxisBinding | null> {
  const base = new Map(pads().map((p) => [p.index, [...p.axes]]));
  return poll(signal, timeout, () => {
    for (const p of pads()) {
      const rest = base.get(p.index) ?? p.axes.map(() => 0);
      let best = -1, delta = 0;
      p.axes.forEach((v, k) => { const d = v - (rest[k] ?? 0); if (Math.abs(d) > 0.5 && Math.abs(d) > Math.abs(delta)) { best = k; delta = d; } });
      if (best >= 0) {
        const centerRest = role && isToeBrake(role) && Math.abs(rest[best]) < 0.25;
        return { axis: best, invert: delta < 0, device: p.id, ...(centerRest ? { centerRest: true } : {}) };
      }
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
