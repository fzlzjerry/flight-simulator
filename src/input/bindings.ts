import controls from '../../config/controls.json';
import type { GamepadAxisBinding, GamepadAxisConfig, GamepadAxisRole, GamepadButtonBinding } from './userControls';

export type Action = keyof typeof controls.keys;
export type ControlsConfig = Omit<typeof controls, 'gamepad' | 'mouse'> & {
  mouse: typeof controls.mouse & { fullRealSensitivity?: number; fullRealInvertY?: boolean };
  gamepad: Omit<typeof controls.gamepad, 'buttons' | 'axes'> & {
    buttons: Partial<Record<Action, GamepadButtonBinding[]>>;
    axes: Record<GamepadAxisRole, GamepadAxisBinding>;
    axisConfig?: Partial<Record<GamepadAxisRole, GamepadAxisConfig>>;
  };
};

/**
 * Controls config (config/controls.json). Edit the JSON to rebind keys: KeyboardEvent.code values, optionally with
 * modifiers ("Meta+KeyX", "Alt+KeyV"); `mouse.buttons` maps actions to mouse buttons (0 left, 1 middle, 2 right).
 */
export const CONTROLS: ControlsConfig = controls;

export type Modifier = 'Meta' | 'Alt' | 'Control' | 'Shift';
export interface Binding { code: string; mods: Modifier[] }
const MODIFIERS: Modifier[] = ['Meta', 'Alt', 'Control', 'Shift'];

/** "Meta+KeyX" → { code: "KeyX", mods: ["Meta"] } */
export function parseBinding(s: string): Binding {
  const parts = s.split('+');
  const code = parts.pop()!;
  return { code, mods: parts.filter((p): p is Modifier => (MODIFIERS as string[]).includes(p)) };
}

/** a modifier key itself (bound alone it acts on a tap, so that its chords stay free) */
export function isModifierCode(code: string): boolean {
  return /^(Meta|Alt|Control|Shift)(Left|Right)$/.test(code);
}

export function bindingMatches(action: Action, binding: Binding, mods: Record<Modifier, boolean>): boolean {
  return MODIFIERS.every((m) =>
    (isModifierCode(binding.code) && binding.code.startsWith(m))
    || (m === 'Shift' && action === 'respawn' && !binding.mods.length && ['Enter', 'NumpadEnter'].includes(binding.code))
    || !!mods[m] === binding.mods.includes(m));
}

export function bindingsOverlap(action: Action, key: string, other: Action, candidate: string): boolean {
  const a = parseBinding(key), b = parseBinding(candidate);
  if (a.code !== b.code) return false;
  for (let mask = 0; mask < 16; mask++) {
    const mods = { Meta: !!(mask & 1), Alt: !!(mask & 2), Control: !!(mask & 4), Shift: !!(mask & 8) };
    if (bindingMatches(action, a, mods) && bindingMatches(other, b, mods)) return true;
  }
  return false;
}

const MAC = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform);
const MOD_LABEL: Record<Modifier, string> = MAC ? { Meta: '⌘', Alt: '⌥', Control: '⌃', Shift: '⇧' } : { Meta: 'Win+', Alt: 'Alt+', Control: 'Ctrl+', Shift: 'Shift+' };

const NAMED: Record<string, string> = {
  Backquote: '`',
  Backslash: '\\',
  Equal: '+',
  Minus: '−',
  ArrowUp: '↑',
  ArrowDown: '↓',
  ArrowLeft: '←',
  ArrowRight: '→',
  NumpadEnter: 'Num Enter',
  Escape: 'Esc',
  Space: 'Space',
  Comma: ',',
  Period: '.',
  Slash: '/',
  ShiftLeft: 'Shift',
  ShiftRight: 'Shift',
  ControlLeft: 'Ctrl', ControlRight: 'Ctrl', BracketLeft: '[', BracketRight: ']', PageUp: 'PgUp', PageDown: 'PgDn', Home: 'Home',
  MetaLeft: MAC ? 'left ⌘' : 'left Win', MetaRight: MAC ? 'right ⌘' : 'right Win', AltLeft: MAC ? '⌥' : 'Alt', AltRight: MAC ? '⌥' : 'Alt',
};

/** Display label of a binding ("KeyR" → "R", "Digit1" → "1", "Meta+KeyX" → "⌘X"). */
export function keyLabel(binding: string): string {
  const { code, mods } = parseBinding(binding);
  const m = /^(?:Key|Digit)(.)$/.exec(code);
  return mods.map((x) => MOD_LABEL[x]).join('') + (NAMED[code] ?? (m ? m[1] : code));
}

const MOUSE = ['left mouse', 'middle mouse', 'right mouse'];

/** Label of the first key (else mouse button) bound to an action (what the UI tells the user to press). */
export function actionKey(a: Action): string {
  return formatActionKey(CONTROLS, a);
}

export function gamepadButtonLabel(button: GamepadButtonBinding): string {
  return `Button ${typeof button === 'number' ? button : button.index}`;
}

export function formatActionKey(controls: ControlsConfig, a: Action): string {
  const codes = controls.keys[a];
  if (codes.length) return keyLabel(codes[0]);
  const button = (controls.mouse.buttons as Partial<Record<Action, number[]>>)[a]?.[0];
  if (button !== undefined) return MOUSE[button] ?? `mouse ${button}`;
  const pad = controls.gamepad.buttons[a]?.[0];
  return pad === undefined ? '—' : gamepadButtonLabel(pad);
}

/** Every key and mouse button bound to an action, joined ("left mouse / Ctrl"). */
export function actionKeys(a: Action): string {
  const buttons = (CONTROLS.mouse.buttons as Partial<Record<Action, number[]>>)[a] ?? [];
  return [...new Set([...buttons.map((b) => MOUSE[b] ?? `mouse ${b}`), ...CONTROLS.keys[a].map(keyLabel)])].join(' / ') || actionKey(a);
}

/** Text with `{action}` placeholders (scenario goals, hints) written with the keys actually bound. */
export function withKeys(text: string): string {
  return text.replace(/\{(\w+)\}/g, (whole, a: string) => (a in CONTROLS.keys ? actionKeys(a as Action) : whole));
}

/** What each action does, in the groups the Controls section lists them (rebinding). */
export const ACTION_GROUPS: { name: string; actions: [Action, string][] }[] = [
  { name: 'Flight', actions: [
    ['throttleUp', 'Throttle up'], ['throttleDown', 'Throttle down'], ['pitchDown', 'Stick forward (nose down)'], ['pitchUp', 'Stick back (nose up)'],
    ['rollLeft', 'Roll left'], ['rollRight', 'Roll right'], ['yawLeft', 'Yaw left'], ['yawRight', 'Yaw right'], ['toggleMode', 'Mouse Aim / Full Real'],
    ['alphaLimiter', 'AoA limiter on / off'], ['gear', 'Landing gear'], ['flaps', 'Flaps'], ['speedbrake', 'Speedbrake'], ['brakes', 'Wheel brakes'],
    ['brakeL', 'Left wheel brake'], ['brakeR', 'Right wheel brake'], ['parkingBrake', 'Parking brake'], ['dragChute', 'Drag chute: deploy / release'],
    ['stovl', 'STOVL mode (F-35B)'], ['canopy', 'Canopy open / close (stopped on the ground)'], ['engineStart', 'Engines start / shut down'],
    ['eject', 'Eject (press twice)'],
    ['navDestination', 'Destination: home / alternate / off'], ['navAutopilot', 'Autopilot: fly to destination'],
    ['cockpitPage', 'Next cockpit display page'], ['flightRetry', 'Retry the last 10 seconds (solo free flight)'],
  ] },
  { name: 'View', actions: [
    ['freeLook', 'Free look (hold)'], ['cycleView', 'Cycle view'], ['zoomToggle', 'Zoom in / out'], ['zoomIn', 'Camera closer'], ['zoomOut', 'Camera farther'],
    ['padlock', 'Track a visible aircraft (hold)'], ['missileView', 'Follow own missile'], ['nextMissileView', 'Next own missile'],
    ['photoMode', 'Photo mode (pauses; orbit or free camera)'], ['screenshot', 'Save a picture'], ['replay3d', '3D replay of the last minutes'],
  ] },
  { name: 'Weapons', actions: [
    ['masterArm', 'Master arm SAFE / ARM'], ['dogfightMode', 'Dogfight override (ACM + IR + gun)'],
    ['fireGun', 'Fire cannon (hold)'], ['fireMissile', 'Launch missile'], ['weapon', 'Select missile'], ['seeker', 'Prepare / cage seeker'], ['launchMode', 'Launch mode'],
    ['bays', 'Weapon bays'], ['groundMode', 'Air / ground mode'], ['bombMode', 'Bomb delivery mode (CCIP / CCRP)'], ['harmMode', 'HARM mode (TOO / PB / SP)'], ['dropBomb', 'Release bomb'], ['jettison', 'Jettison external stores (press twice)'], ['jettisonTanks', 'Jettison drop tanks'],
  ] },
  { name: 'Sensors', actions: [
    ['lock', 'Radar lock / unlock'], ['targetNext', 'Next contact'], ['targetPrevious', 'Previous contact'], ['radar', 'Radar on / off'], ['radarRange', 'Radar range scale'],
    ['radarMode', 'Radar mode'], ['radarNctr', 'Radar NCTR target ID (on / off)'], ['agRadarMode', 'A/G radar mode (RBM / GMTI / SEA)'], ['radarAcm', 'ACM in / out'], ['radarAcmBox', 'ACM acquisition box (Bore / Wide / Vert / HMD)'], ['radarScan', 'Scan width (Wide / Narrow / Spotlight)'], ['radarBars', 'Scan bars'], ['sensorSource', 'Designation source'],
    ['hmd', 'Helmet sight on / off'], ['tgpPolarity', 'TGP / EOTS polarity (WHOT / BHOT)'], ['tgpZoom', 'TGP / EOTS zoom (WIDE / NARR / Z4)'], ['tgpLaser', 'TGP / EOTS laser designate on / off'],
    ['radarElevationUp', 'Radar scan up'], ['radarElevationDown', 'Radar scan down'], ['radarAzimuthLeft', 'Radar scan left'],
    ['radarAzimuthRight', 'Radar scan right'], ['radarElevationReset', 'Recentre radar scan'],
  ] },
  { name: 'Defence', actions: [
    ['countermeasures', 'Flares / chaff'], ['countermeasureType', 'Countermeasure type'], ['countermeasureProgram', 'Countermeasure program'],
    ['periodicCountermeasures', 'Periodic release on / off'], ['autoDefense', 'Automatic release on / off'], ['jammer', 'ECM on / off'], ['towedDecoy', 'Towed decoy'],
    ['extinguish', 'Fire extinguisher'],
  ] },
  { name: 'Panels & game', actions: [
    ['storesPage', 'Weapons & fuel inventory'], ['engagementPage', 'Air contacts'], ['wingmanMenu', 'Wingman commands'], ['tacticalPage', 'Situation map'],
    ['panelPrevious', 'Panel: previous'], ['panelNext', 'Panel: next'], ['groundService', 'Ground service'], ['pause', 'Pause'], ['timeScale', 'Cruise time scale (1× / 2× / 4×)'], ['respawn', 'Respawn'],
    ['menu', 'Menu'], ['mute', 'Sound on / off'], ['hudUnits', 'HUD units'], ['debugPanel', 'Debug panel'],
  ] },
];

/** The binding a key event makes: its modifiers and code ("Meta+KeyF"); a modifier key alone is itself ("MetaLeft"). */
export function bindingFromEvent(e: { code: string; metaKey: boolean; altKey: boolean; ctrlKey: boolean; shiftKey: boolean }): string {
  if (isModifierCode(e.code)) return e.code;
  const mods = [e.metaKey && 'Meta', e.altKey && 'Alt', e.ctrlKey && 'Control', e.shiftKey && 'Shift'].filter(Boolean);
  return [...mods, e.code].join('+');
}
