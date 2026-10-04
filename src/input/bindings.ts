import controls from '../../config/controls.json';

export type Action = keyof typeof controls.keys;
export type ControlsConfig = typeof controls;

/** Controls config (config/controls.json). Edit the JSON to rebind keys (KeyboardEvent.code values). */
export const CONTROLS: ControlsConfig = controls;

const NAMED: Record<string, string> = {
  Backquote: '`',
  Equal: '+',
  Minus: '−',
  ArrowUp: '↑',
  ArrowDown: '↓',
  ArrowLeft: '←',
  ArrowRight: '→',
  NumpadEnter: 'Num Enter',
  Space: 'Space',
  ShiftLeft: 'Shift',
  ShiftRight: 'Shift',
  ControlLeft: 'Ctrl', ControlRight: 'Ctrl', BracketLeft: '[', BracketRight: ']', PageUp: 'PgUp', PageDown: 'PgDn', Home: 'Home',
};

/** Display label of a KeyboardEvent.code ("KeyR" → "R", "Digit1" → "1", "Backquote" → "`"). */
export function keyLabel(code: string): string {
  if (NAMED[code]) return NAMED[code];
  const m = /^(?:Key|Digit)(.)$/.exec(code);
  return m ? m[1] : code;
}

/** Label of the first key bound to an action (what the UI tells the user to press). */
export function actionKey(a: Action): string {
  const codes = CONTROLS.keys[a];
  return codes.length ? keyLabel(codes[0]) : '—';
}
