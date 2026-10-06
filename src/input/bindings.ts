import controls from '../../config/controls.json';

export type Action = keyof typeof controls.keys;
export type ControlsConfig = typeof controls;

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
  const codes = CONTROLS.keys[a];
  if (codes.length) return keyLabel(codes[0]);
  const button = (CONTROLS.mouse.buttons as Partial<Record<Action, number[]>>)[a]?.[0];
  return button === undefined ? '—' : MOUSE[button] ?? `mouse ${button}`;
}

/** Every key and mouse button bound to an action, joined ("left mouse / Ctrl"). */
export function actionKeys(a: Action): string {
  const buttons = (CONTROLS.mouse.buttons as Partial<Record<Action, number[]>>)[a] ?? [];
  return [...new Set([...buttons.map((b) => MOUSE[b] ?? `mouse ${b}`), ...CONTROLS.keys[a].map(keyLabel)])].join(' / ') || '—';
}

/** Text with `{action}` placeholders (scenario goals, hints) written with the keys actually bound. */
export function withKeys(text: string): string {
  return text.replace(/\{(\w+)\}/g, (whole, a: string) => (a in CONTROLS.keys ? actionKeys(a as Action) : whole));
}
