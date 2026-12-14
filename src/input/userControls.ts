/**
 * The player's own controls, chosen in the menu (Controls): key and gamepad bindings, mouse, camera, HUD units and the
 * control mode, kept in localStorage over the defaults of config/controls.json. Applied to CONTROLS in place at start-up
 * and on every change, so everything that reads CONTROLS (the input, the menu's key labels, the HUD hints) follows.
 * Absent or unreadable storage = the defaults.
 */
import controls from '../../config/controls.json';
import { bindingsOverlap, CONTROLS, type Action } from './bindings';

export type GamepadAxisRole = keyof typeof controls.gamepad.axes;
/** an axis of a device (`device` = the Gamepad API id; absent = the first device that has the axis) */
export interface GamepadAxisBinding { axis: number; invert: boolean; device?: string; centerRest?: boolean }
export interface GamepadAxisConfig { deadzone?: number; sensitivity?: number; expo?: number }
export type GamepadButtonBinding = number | { deviceId?: string; index: number };
export type ControlMode = 'mouseAim' | 'fullReal';

export interface UserControls {
  keys?: Partial<Record<Action, string[]>>;
  mouse?: { aimSensitivity?: number; invertY?: boolean; stabilized?: boolean; scaleWithZoom?: boolean; fullRealSensitivity?: number; fullRealInvertY?: boolean };
  camera?: { fov?: number; chaseDistance?: number };
  gamepad?: { deadzone?: number; axes?: Partial<Record<GamepadAxisRole, GamepadAxisBinding>>; buttons?: Partial<Record<Action, GamepadButtonBinding[]>>; axisConfig?: Partial<Record<GamepadAxisRole, GamepadAxisConfig>> };
  hudUnits?: 'metric' | 'imperial';
  hudContrast?: 'standard' | 'high';
  cockpitDedupMfd?: boolean;
  mode?: ControlMode;
  /** grey-out, black-out and G-LOC (on unless switched off) */
  gEffects?: boolean;
  malfunctions?: boolean;
}

const KEY = 'flightsim.controls';
/** config/controls.json as shipped (CONTROLS is changed in place) */
const DEFAULTS = structuredClone(controls);
let user: UserControls = {};

export const MOUSE_SENSITIVITY_RANGE = [0.0006, 0.006] as const;
export const FOV_RANGE = [40, 100] as const;
export const CHASE_DISTANCE_RANGE = [0.5, 2.5] as const;
export const STICK_SENSITIVITY_RANGE = [0.25, 4] as const;

const finite = (v: unknown, lo: number, hi: number): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : undefined);

/** keep only well-formed entries (a hand-edited or older store must not break the input) */
function sanitize(raw: unknown): UserControls {
  if (!raw || typeof raw !== 'object') return {};
  const r = raw as Record<string, unknown>, out: UserControls = {};
  if (r.keys && typeof r.keys === 'object') {
    out.keys = {};
    for (const [a, list] of Object.entries(r.keys as Record<string, unknown>))
      if (Object.hasOwn(DEFAULTS.keys, a) && Array.isArray(list) && list.every((s) => typeof s === 'string')) out.keys[a as Action] = list.slice(0, 3) as string[];
  }
  const m = r.mouse as Record<string, unknown> | undefined;
  if (m && typeof m === 'object') out.mouse = {
    aimSensitivity: finite(m.aimSensitivity, ...MOUSE_SENSITIVITY_RANGE), invertY: typeof m.invertY === 'boolean' ? m.invertY : undefined,
    stabilized: typeof m.stabilized === 'boolean' ? m.stabilized : undefined,
    scaleWithZoom: typeof m.scaleWithZoom === 'boolean' ? m.scaleWithZoom : undefined,
    fullRealSensitivity: finite(m.fullRealSensitivity, ...STICK_SENSITIVITY_RANGE), fullRealInvertY: typeof m.fullRealInvertY === 'boolean' ? m.fullRealInvertY : undefined,
  };
  const c = r.camera as Record<string, unknown> | undefined;
  if (c && typeof c === 'object') out.camera = { fov: finite(c.fov, ...FOV_RANGE), chaseDistance: finite(c.chaseDistance, ...CHASE_DISTANCE_RANGE) };
  const g = r.gamepad as Record<string, unknown> | undefined;
  if (g && typeof g === 'object') {
    out.gamepad = { deadzone: finite(g.deadzone, 0, 0.5) };
    if (g.axes && typeof g.axes === 'object') {
      out.gamepad.axes = {};
      for (const [role, b] of Object.entries(g.axes as Record<string, unknown>)) {
        const v = b as Record<string, unknown>;
        if (Object.hasOwn(DEFAULTS.gamepad.axes, role) && v && Number.isInteger(v.axis) && typeof v.invert === 'boolean')
          out.gamepad.axes[role as GamepadAxisRole] = { axis: v.axis as number, invert: v.invert, ...(typeof v.device === 'string' ? { device: v.device } : {}),
            ...(v.centerRest === true ? { centerRest: true } : {}) };
      }
    }
    if (g.buttons && typeof g.buttons === 'object') {
      out.gamepad.buttons = {};
      for (const [a, list] of Object.entries(g.buttons as Record<string, unknown>)) {
        if (!Object.hasOwn(DEFAULTS.keys, a) || !Array.isArray(list)) continue;
        const valid = list.filter((v): v is GamepadButtonBinding => typeof v === 'number' ? Number.isInteger(v) && v >= 0
          : v && typeof v === 'object' && Number.isInteger(v.index) && v.index >= 0 && (v.deviceId === undefined || typeof v.deviceId === 'string'));
        if (!list.length || valid.length) out.gamepad.buttons[a as Action] = valid.slice(0, 3);
      }
    }
    if (g.axisConfig && typeof g.axisConfig === 'object') {
      out.gamepad.axisConfig = {};
      for (const [role, v] of Object.entries(g.axisConfig as Record<string, GamepadAxisConfig>)) if (Object.hasOwn(DEFAULTS.gamepad.axes, role) && v && typeof v === 'object') {
        out.gamepad.axisConfig[role as GamepadAxisRole] = { deadzone: finite(v.deadzone, 0, 0.5), sensitivity: finite(v.sensitivity, ...STICK_SENSITIVITY_RANGE), expo: finite(v.expo, 0, 1) };
      }
    }
  }
  if (r.hudUnits === 'metric' || r.hudUnits === 'imperial') out.hudUnits = r.hudUnits;
  if (r.hudContrast === 'standard' || r.hudContrast === 'high') out.hudContrast = r.hudContrast;
  if (typeof r.cockpitDedupMfd === 'boolean') out.cockpitDedupMfd = r.cockpitDedupMfd;
  if (r.mode === 'mouseAim' || r.mode === 'fullReal') out.mode = r.mode;
  if (typeof r.gEffects === 'boolean') out.gEffects = r.gEffects;
  if (typeof r.malfunctions === 'boolean') out.malfunctions = r.malfunctions;
  return out;
}

/** CONTROLS = the defaults with the player's choices on top */
function apply(): void {
  const keys = CONTROLS.keys as Record<Action, string[]>;
  for (const a of Object.keys(DEFAULTS.keys) as Action[]) keys[a] = [...(user.keys?.[a] ?? (DEFAULTS.keys as Record<Action, string[]>)[a])];
  CONTROLS.mouse.aimSensitivity = user.mouse?.aimSensitivity ?? DEFAULTS.mouse.aimSensitivity;
  CONTROLS.mouse.invertY = user.mouse?.invertY ?? DEFAULTS.mouse.invertY;
  CONTROLS.mouse.stabilized = user.mouse?.stabilized ?? DEFAULTS.mouse.stabilized;
  CONTROLS.mouse.scaleWithZoom = user.mouse?.scaleWithZoom ?? DEFAULTS.mouse.scaleWithZoom;
  CONTROLS.mouse.fullRealSensitivity = user.mouse?.fullRealSensitivity ?? 1;
  CONTROLS.mouse.fullRealInvertY = user.mouse?.fullRealInvertY ?? DEFAULTS.mouse.invertY;
  CONTROLS.camera.fov = user.camera?.fov ?? DEFAULTS.camera.fov;
  CONTROLS.camera.chaseDistance = user.camera?.chaseDistance ?? DEFAULTS.camera.chaseDistance;
  CONTROLS.hud.units = user.hudUnits ?? DEFAULTS.hud.units;
  CONTROLS.gamepad.deadzone = user.gamepad?.deadzone ?? DEFAULTS.gamepad.deadzone;
  CONTROLS.gamepad.axisConfig = user.gamepad?.axisConfig ?? {};
  const axes = CONTROLS.gamepad.axes as Record<GamepadAxisRole, GamepadAxisBinding>;
  for (const role of Object.keys(DEFAULTS.gamepad.axes) as GamepadAxisRole[]) axes[role] = { ...(user.gamepad?.axes?.[role] ?? DEFAULTS.gamepad.axes[role]) };
  const buttons = CONTROLS.gamepad.buttons;
  for (const a of Object.keys(DEFAULTS.keys) as Action[]) {
    const list = user.gamepad?.buttons?.[a] ?? (DEFAULTS.gamepad.buttons as Partial<Record<Action, number[]>>)[a];
    if (list?.length) buttons[a] = [...list]; else delete buttons[a];
  }
}

/** Read the stored choices and apply them (start-up). */
export function loadUserControls(): void {
  try { user = sanitize(JSON.parse(localStorage.getItem(KEY) ?? 'null')); } catch { user = {}; }
  reconcileKeys(user);
  apply();
}

function save(): void {
  apply();
  try { localStorage.setItem(KEY, JSON.stringify(user)); } catch { /* session-only: the choice still applies */ }
}

export function userControls(): Readonly<UserControls> { return user; }

/** Change some choices (undefined fields are left as they are) and apply them. */
export function updateUserControls(change: UserControls): void {
  const axisConfig = { ...user.gamepad?.axisConfig };
  for (const [role, config] of Object.entries(change.gamepad?.axisConfig ?? {}) as [GamepadAxisRole, GamepadAxisConfig][])
    axisConfig[role] = { ...axisConfig[role], ...config };
  user = sanitize({
    ...user, ...change,
    keys: { ...user.keys, ...change.keys },
    mouse: { ...user.mouse, ...change.mouse },
    camera: { ...user.camera, ...change.camera },
    gamepad: { ...user.gamepad, ...change.gamepad, axisConfig, axes: { ...user.gamepad?.axes, ...change.gamepad?.axes }, buttons: { ...user.gamepad?.buttons, ...change.gamepad?.buttons } },
  });
  if (change.keys) reconcileKeys(user);
  save();
}

type KeyConfig = { keys?: Partial<Record<Action, string[]>> };
export function findKeyConflicts(controls: KeyConfig, action: Action, code: string): Action[] {
  return (Object.keys(DEFAULTS.keys) as Action[]).filter((other) => other !== action
    && (controls.keys?.[other] ?? DEFAULTS.keys[other]).some((b) => bindingsOverlap(action, code, other, b)));
}

function reconcileKeys(controls: UserControls): void {
  if (!controls.keys) return;
  const resolved: KeyConfig = { keys: { ...DEFAULTS.keys } };
  for (const [a, list] of Object.entries(controls.keys) as [Action, string[]][]) {
    resolved.keys![a] = list;
    for (const code of list) for (const other of findKeyConflicts(resolved, a, code))
      resolved.keys![other] = resolved.keys![other]!.filter((b) => !bindingsOverlap(a, code, other, b));
  }
  for (const a of Object.keys(DEFAULTS.keys) as Action[]) if (controls.keys[a] || resolved.keys![a]!.length !== DEFAULTS.keys[a].length)
    controls.keys[a] = resolved.keys![a];
}

export function matchesAxisDevice(binding: GamepadAxisBinding, id: string, axes = CONTROLS.gamepad.axes): boolean {
  if (binding.device !== undefined) return binding.device === id;
  return !(axes.brakeL.device === id && axes.brakeL.axis === binding.axis)
    && !(axes.brakeR.device === id && axes.brakeR.axis === binding.axis);
}

export function findDuplicateAxes(controls: { gamepad?: { axes?: Partial<Record<GamepadAxisRole, GamepadAxisBinding>> } }): [GamepadAxisRole, GamepadAxisRole][] {
  const axes = { ...DEFAULTS.gamepad.axes, ...controls.gamepad?.axes };
  const entries = Object.entries(axes) as [GamepadAxisRole, GamepadAxisBinding][];
  return entries.flatMap(([role, a], i) => entries.slice(i + 1).filter(([, b]) => a.axis >= 0 && a.axis === b.axis
    && (a.device === undefined ? b.device === undefined || matchesAxisDevice(a, b.device, axes) : matchesAxisDevice(b, a.device, axes)))
    .map(([other]): [GamepadAxisRole, GamepadAxisRole] => [role, other]));
}

/** The keys of an action, and the binding taken off any other action that had it (a key does one thing). */
export function bindKey(action: Action, slot: number, binding: string | null): Action | null {
  const keys = CONTROLS.keys as Record<Action, string[]>;
  let taken: Action | null = null;
  const next: Partial<Record<Action, string[]>> = {};
  if (binding) for (const a of findKeyConflicts(CONTROLS, action, binding)) { next[a] = keys[a].filter((b) => !bindingsOverlap(action, binding, a, b)); taken = a; }
  const list = [...keys[action]];
  if (binding) list[slot] = binding; else list.splice(slot, 1);
  next[action] = [...new Set(list.filter(Boolean))];
  updateUserControls({ keys: next });
  return taken;
}

/** A gamepad button for an action (replacing its buttons), taken off any other action that had it. */
export function bindButton(action: Action, button: GamepadButtonBinding | null): Action | null {
  const buttons = CONTROLS.gamepad.buttons;
  let taken: Action | null = null;
  const next: Partial<Record<Action, GamepadButtonBinding[]>> = {};
  if (button !== null) {
    const target = typeof button === 'number' ? { index: button } : button;
    const conflicts = (b: GamepadButtonBinding) => typeof b === 'number' ? b === target.index
      : b.index === target.index && (target.deviceId === undefined || b.deviceId === undefined || b.deviceId === target.deviceId);
    for (const [a, list] of Object.entries(buttons) as [Action, GamepadButtonBinding[]][]) if (a !== action && list.some(conflicts)) { next[a] = list.filter((b) => !conflicts(b)); taken = a; }
  }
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
