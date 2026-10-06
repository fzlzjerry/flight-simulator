/**
 * The player's own controls, chosen in the menu (Controls): key and gamepad bindings, mouse, camera, HUD units and the
 * control mode, kept in localStorage over the defaults of config/controls.json. Applied to CONTROLS in place at start-up
 * and on every change, so everything that reads CONTROLS (the input, the menu's key labels, the HUD hints) follows.
 * Absent or unreadable storage = the defaults.
 */
import controls from '../../config/controls.json';
import { CONTROLS, type Action } from './bindings';

export type GamepadAxisRole = keyof typeof controls.gamepad.axes;
/** an axis of a device (`device` = the Gamepad API id; absent = the first device that has the axis) */
export interface GamepadAxisBinding { axis: number; invert: boolean; device?: string }
export type ControlMode = 'mouseAim' | 'fullReal';

export interface UserControls {
  keys?: Partial<Record<Action, string[]>>;
  mouse?: { aimSensitivity?: number; invertY?: boolean };
  camera?: { fov?: number; chaseDistance?: number };
  gamepad?: { deadzone?: number; axes?: Partial<Record<GamepadAxisRole, GamepadAxisBinding>>; buttons?: Partial<Record<Action, number[]>> };
  hudUnits?: 'metric' | 'imperial';
  mode?: ControlMode;
  /** grey-out, black-out and G-LOC (on unless switched off) */
  gEffects?: boolean;
}

const KEY = 'flightsim.controls';
/** config/controls.json as shipped (CONTROLS is changed in place) */
const DEFAULTS = structuredClone(controls);
let user: UserControls = {};

export const MOUSE_SENSITIVITY_RANGE = [0.0006, 0.006] as const;
export const FOV_RANGE = [40, 100] as const;
export const CHASE_DISTANCE_RANGE = [0.5, 2.5] as const;

const finite = (v: unknown, lo: number, hi: number): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : undefined);

/** keep only well-formed entries (a hand-edited or older store must not break the input) */
function sanitize(raw: unknown): UserControls {
  if (!raw || typeof raw !== 'object') return {};
  const r = raw as Record<string, unknown>, out: UserControls = {};
  if (r.keys && typeof r.keys === 'object') {
    out.keys = {};
    for (const [a, list] of Object.entries(r.keys as Record<string, unknown>))
      if (a in DEFAULTS.keys && Array.isArray(list) && list.every((s) => typeof s === 'string')) out.keys[a as Action] = list.slice(0, 3) as string[];
  }
  const m = r.mouse as Record<string, unknown> | undefined;
  if (m && typeof m === 'object') out.mouse = { aimSensitivity: finite(m.aimSensitivity, ...MOUSE_SENSITIVITY_RANGE), invertY: typeof m.invertY === 'boolean' ? m.invertY : undefined };
  const c = r.camera as Record<string, unknown> | undefined;
  if (c && typeof c === 'object') out.camera = { fov: finite(c.fov, ...FOV_RANGE), chaseDistance: finite(c.chaseDistance, ...CHASE_DISTANCE_RANGE) };
  const g = r.gamepad as Record<string, unknown> | undefined;
  if (g && typeof g === 'object') {
    out.gamepad = { deadzone: finite(g.deadzone, 0, 0.5) };
    if (g.axes && typeof g.axes === 'object') {
      out.gamepad.axes = {};
      for (const [role, b] of Object.entries(g.axes as Record<string, unknown>)) {
        const v = b as Record<string, unknown>;
        if (role in DEFAULTS.gamepad.axes && v && Number.isInteger(v.axis) && typeof v.invert === 'boolean')
          out.gamepad.axes[role as GamepadAxisRole] = { axis: v.axis as number, invert: v.invert, ...(typeof v.device === 'string' ? { device: v.device } : {}) };
      }
    }
    if (g.buttons && typeof g.buttons === 'object') {
      out.gamepad.buttons = {};
      for (const [a, list] of Object.entries(g.buttons as Record<string, unknown>))
        if (a in DEFAULTS.keys && Array.isArray(list) && list.every((n) => Number.isInteger(n) && n >= 0)) out.gamepad.buttons[a as Action] = list.slice(0, 3) as number[];
    }
  }
  if (r.hudUnits === 'metric' || r.hudUnits === 'imperial') out.hudUnits = r.hudUnits;
  if (r.mode === 'mouseAim' || r.mode === 'fullReal') out.mode = r.mode;
  if (typeof r.gEffects === 'boolean') out.gEffects = r.gEffects;
  return out;
}

/** CONTROLS = the defaults with the player's choices on top */
function apply(): void {
  const keys = CONTROLS.keys as Record<Action, string[]>;
  for (const a of Object.keys(DEFAULTS.keys) as Action[]) keys[a] = [...(user.keys?.[a] ?? (DEFAULTS.keys as Record<Action, string[]>)[a])];
  CONTROLS.mouse.aimSensitivity = user.mouse?.aimSensitivity ?? DEFAULTS.mouse.aimSensitivity;
  CONTROLS.mouse.invertY = user.mouse?.invertY ?? DEFAULTS.mouse.invertY;
  CONTROLS.camera.fov = user.camera?.fov ?? DEFAULTS.camera.fov;
  CONTROLS.camera.chaseDistance = user.camera?.chaseDistance ?? DEFAULTS.camera.chaseDistance;
  CONTROLS.hud.units = user.hudUnits ?? DEFAULTS.hud.units;
  CONTROLS.gamepad.deadzone = user.gamepad?.deadzone ?? DEFAULTS.gamepad.deadzone;
  const axes = CONTROLS.gamepad.axes as Record<GamepadAxisRole, GamepadAxisBinding>;
  for (const role of Object.keys(DEFAULTS.gamepad.axes) as GamepadAxisRole[]) axes[role] = { ...(user.gamepad?.axes?.[role] ?? DEFAULTS.gamepad.axes[role]) };
  const buttons = CONTROLS.gamepad.buttons as Partial<Record<Action, number[]>>;
  for (const a of Object.keys(DEFAULTS.keys) as Action[]) {
    const list = user.gamepad?.buttons?.[a] ?? (DEFAULTS.gamepad.buttons as Partial<Record<Action, number[]>>)[a];
    if (list?.length) buttons[a] = [...list]; else delete buttons[a];
  }
}

/** Read the stored choices and apply them (start-up). */
export function loadUserControls(): void {
  try { user = sanitize(JSON.parse(localStorage.getItem(KEY) ?? 'null')); } catch { user = {}; }
  apply();
}

function save(): void {
  apply();
  try { localStorage.setItem(KEY, JSON.stringify(user)); } catch { /* session-only: the choice still applies */ }
}

export function userControls(): Readonly<UserControls> { return user; }

/** Change some choices (undefined fields are left as they are) and apply them. */
export function updateUserControls(change: UserControls): void {
  user = sanitize({
    ...user, ...change,
    keys: { ...user.keys, ...change.keys },
    mouse: { ...user.mouse, ...change.mouse },
    camera: { ...user.camera, ...change.camera },
    gamepad: { ...user.gamepad, ...change.gamepad, axes: { ...user.gamepad?.axes, ...change.gamepad?.axes }, buttons: { ...user.gamepad?.buttons, ...change.gamepad?.buttons } },
  });
  save();
}

/** The keys of an action, and the binding taken off any other action that had it (a key does one thing). */
export function bindKey(action: Action, slot: number, binding: string | null): Action | null {
  const keys = CONTROLS.keys as Record<Action, string[]>;
  let taken: Action | null = null;
  const next: Partial<Record<Action, string[]>> = {};
  if (binding) for (const a of Object.keys(keys) as Action[]) if (a !== action && keys[a].includes(binding)) { next[a] = keys[a].filter((b) => b !== binding); taken = a; }
  const list = [...keys[action]];
  if (binding) list[slot] = binding; else list.splice(slot, 1);
  next[action] = [...new Set(list.filter(Boolean))];
  updateUserControls({ keys: next });
  return taken;
}

/** A gamepad button for an action (replacing its buttons), taken off any other action that had it. */
export function bindButton(action: Action, button: number | null): Action | null {
  const buttons = CONTROLS.gamepad.buttons as Partial<Record<Action, number[]>>;
  let taken: Action | null = null;
  const next: Partial<Record<Action, number[]>> = {};
  if (button !== null) for (const [a, list] of Object.entries(buttons) as [Action, number[]][]) if (a !== action && list.includes(button)) { next[a] = list.filter((b) => b !== button); taken = a; }
  next[action] = button === null ? [] : [button];
  updateUserControls({ gamepad: { buttons: next } });
  return taken;
}

export function bindAxis(role: GamepadAxisRole, binding: GamepadAxisBinding): void {
  updateUserControls({ gamepad: { axes: { [role]: binding } } });
}

/** Back to config/controls.json: everything, or the bindings only (keys and gamepad). */
export function resetUserControls(what: 'all' | 'bindings'): void {
  user = what === 'all' ? {} : { ...user, keys: undefined, gamepad: undefined };
  save();
}
