/**
 * The menu's Controls section: control mode, mouse, camera and HUD settings, key bindings (two keys and a gamepad
 * button per action, set by pressing them) and the gamepad axes (set by moving them). Every change is kept
 * (input/userControls) and applied at once.
 */
import { ACTION_GROUPS, CONTROLS, bindingFromEvent, keyLabel, type Action } from '../input/bindings';
import { captureAxis, captureButton } from '../input/Gamepad';
import {
  CHASE_DISTANCE_RANGE, FOV_RANGE, MOUSE_SENSITIVITY_RANGE, bindAxis, bindButton, bindKey, resetUserControls, updateUserControls, userControls,
  type ControlMode, type GamepadAxisBinding, type GamepadAxisRole,
} from '../input/userControls';

/** what the section changes in the running game */
export interface ControlsHost {
  mode(): ControlMode;
  setMode(mode: ControlMode): void;
  hudUnits(): 'metric' | 'imperial';
  setHudUnits(units: 'metric' | 'imperial'): void;
  /** the bindings changed: the input rereads them */
  rebind(): void;
  /** connected gamepad / joystick names */
  devices(): string[];
}

const STANDARD_BUTTONS = ['A', 'B', 'X', 'Y', 'LB', 'RB', 'LT', 'RT', 'View', 'Menu', 'L3', 'R3', 'D-pad ↑', 'D-pad ↓', 'D-pad ←', 'D-pad →', 'Home'];
export const buttonLabel = (b: number): string => `Button ${b}${STANDARD_BUTTONS[b] ? ` (${STANDARD_BUTTONS[b]})` : ''}`;

const AXES: [GamepadAxisRole, string, string][] = [
  ['roll', 'Roll', 'move the stick right'],
  ['pitch', 'Pitch', 'pull the stick back'],
  ['yaw', 'Yaw (pedals / twist)', 'push the right pedal or twist right'],
  ['throttle', 'Throttle', 'push the throttle fully forward'],
  ['lookX', 'Look left / right', 'push the head control right'],
  ['lookY', 'Look up / down', 'push the head control up'],
];

export class ControlsSection {
  /** a capture in progress (a key, a button or an axis): cancelled by Esc, another capture or closing */
  private capture: AbortController | null = null;
  private note = '';

  constructor(private readonly el: HTMLElement, private readonly host: ControlsHost, private readonly changed: () => void) {
    this.render();
  }

  render(): void {
    const m = CONTROLS.mouse, c = CONTROLS.camera, g = CONTROLS.gamepad;
    const axes = g.axes as Record<GamepadAxisRole, GamepadAxisBinding>, buttons = g.buttons as Partial<Record<Action, number[]>>;
    const keys = CONTROLS.keys as Record<Action, string[]>;
    const devices = this.host.devices();
    const keyCell = (a: Action, slot: number) => `<button type="button" class="bind" data-key="${a}" data-slot="${slot}">${keys[a][slot] ? keyLabel(keys[a][slot]) : '—'}</button>`;
    const axisText = (b: GamepadAxisBinding) => (b.axis < 0 ? 'Not set' : `Axis ${b.axis}${b.invert ? ' (inverted)' : ''}${b.device ? ` · ${b.device.slice(0, 28)}` : ''}`);
    this.el.innerHTML = `
      <div class="spawn">
        <label>Control mode <select name="ctlMode"><option value="mouseAim">Mouse Aim</option><option value="fullReal">Full Real (mouse joystick)</option></select></label>
        <label>HUD units <select name="ctlUnits"><option value="metric">Metric (km/h, m)</option><option value="imperial">Imperial (kt, ft)</option></select></label>
        <label>Mouse sensitivity <input name="ctlSens" type="range" min="${MOUSE_SENSITIVITY_RANGE[0]}" max="${MOUSE_SENSITIVITY_RANGE[1]}" step="0.0001" value="${m.aimSensitivity}"/></label>
        <label>Invert mouse Y <select name="ctlInvert"><option value="0">No</option><option value="1">Yes</option></select></label>
        <label>Field of view <input name="ctlFov" type="range" min="${FOV_RANGE[0]}" max="${FOV_RANGE[1]}" step="1" value="${c.fov}"/> <span class="ctl-fov">${c.fov}°</span></label>
        <label>G effects <select name="ctlGfx"><option value="1">On (grey-out, black-out, G-LOC)</option><option value="0">Off</option></select></label>
        <label>Chase distance <input name="ctlChase" type="range" min="${CHASE_DISTANCE_RANGE[0]}" max="${CHASE_DISTANCE_RANGE[1]}" step="0.05" value="${c.chaseDistance}"/></label>
      </div>
      <h3>Gamepad / joystick</h3>
      <p class="hint">${devices.length ? `Connected: ${devices.map((d) => d.slice(0, 48)).join(' · ')}` : 'No device seen yet — connect it and press any of its buttons.'}</p>
      <div class="spawn">
        <label>Dead zone <input name="ctlDeadzone" type="range" min="0" max="0.3" step="0.01" value="${g.deadzone}"/></label>
      </div>
      <table class="keys axes">${AXES.map(([role, name]) => `<tr><td>${name}</td><td>${axisText(axes[role])}</td><td><button type="button" class="bind" data-axis="${role}">Assign</button> <button type="button" class="bind" data-axis-invert="${role}" ${axes[role].axis < 0 ? 'disabled' : ''}>Invert</button> <button type="button" class="bind" data-axis-clear="${role}" ${axes[role].axis < 0 ? 'disabled' : ''}>Clear</button></td></tr>`).join('')}</table>
      <h3>Keys and buttons</h3>
      <p class="hint">Click a key, then press the new one (with ⌘ / ⌥ / ⌃ / ⇧ for a chord); Esc cancels, Delete or Backspace clears. A key taken from another action is moved here.</p>
      <p class="hint ctl-note" role="status">${this.note}</p>
      ${ACTION_GROUPS.map((grp) => `<h3>${grp.name}</h3><table class="keys bindings">${grp.actions.map(([a, label]) => `<tr><td>${label}</td><td>${keyCell(a, 0)}</td><td>${keyCell(a, 1)}</td><td><button type="button" class="bind" data-button="${a}">${buttons[a]?.length ? buttons[a]!.map(buttonLabel).join(', ') : '—'}</button></td></tr>`).join('')}</table>`).join('')}
      <p><button type="button" class="ctl-reset-bindings">Reset keys and gamepad</button> <button type="button" class="ctl-reset-all">Reset all controls</button></p>`;
    const q = <T extends HTMLElement>(sel: string) => this.el.querySelector<T>(sel)!;
    q<HTMLSelectElement>('[name="ctlMode"]').value = this.host.mode();
    q<HTMLSelectElement>('[name="ctlUnits"]').value = this.host.hudUnits();
    q<HTMLSelectElement>('[name="ctlInvert"]').value = m.invertY ? '1' : '0';
    q<HTMLSelectElement>('[name="ctlGfx"]').value = userControls().gEffects === false ? '0' : '1';
    q('[name="ctlGfx"]').addEventListener('change', (e) => updateUserControls({ gEffects: (e.target as HTMLSelectElement).value === '1' }));
    q('[name="ctlMode"]').addEventListener('change', (e) => this.host.setMode((e.target as HTMLSelectElement).value as ControlMode));
    q('[name="ctlUnits"]').addEventListener('change', (e) => this.host.setHudUnits((e.target as HTMLSelectElement).value as 'metric' | 'imperial'));
    q('[name="ctlSens"]').addEventListener('change', (e) => updateUserControls({ mouse: { aimSensitivity: Number((e.target as HTMLInputElement).value) } }));
    q('[name="ctlInvert"]').addEventListener('change', (e) => updateUserControls({ mouse: { invertY: (e.target as HTMLSelectElement).value === '1' } }));
    q('[name="ctlFov"]').addEventListener('input', (e) => {
      const fov = Number((e.target as HTMLInputElement).value);
      updateUserControls({ camera: { fov } }); q('.ctl-fov').textContent = `${fov}°`;
    });
    q('[name="ctlChase"]').addEventListener('change', (e) => updateUserControls({ camera: { chaseDistance: Number((e.target as HTMLInputElement).value) } }));
    q('[name="ctlDeadzone"]').addEventListener('change', (e) => updateUserControls({ gamepad: { deadzone: Number((e.target as HTMLInputElement).value) } }));
    this.el.querySelectorAll<HTMLButtonElement>('[data-key]').forEach((b) => b.addEventListener('click', () => this.captureKey(b, b.dataset.key as Action, Number(b.dataset.slot))));
    this.el.querySelectorAll<HTMLButtonElement>('[data-button]').forEach((b) => b.addEventListener('click', () => this.captureButton(b, b.dataset.button as Action)));
    this.el.querySelectorAll<HTMLButtonElement>('[data-axis]').forEach((b) => b.addEventListener('click', () => this.captureAxis(b, b.dataset.axis as GamepadAxisRole)));
    this.el.querySelectorAll<HTMLButtonElement>('[data-axis-invert]').forEach((b) => b.addEventListener('click', () => {
      const role = b.dataset.axisInvert as GamepadAxisRole, cur = axes[role];
      bindAxis(role, { ...cur, invert: !cur.invert }); this.done('');
    }));
    this.el.querySelectorAll<HTMLButtonElement>('[data-axis-clear]').forEach((b) => b.addEventListener('click', () => {
      bindAxis(b.dataset.axisClear as GamepadAxisRole, { axis: -1, invert: false }); this.done('');
    }));
    q('.ctl-reset-bindings').addEventListener('click', () => { resetUserControls('bindings'); this.done('Keys and gamepad back to the defaults.'); });
    q('.ctl-reset-all').addEventListener('click', () => {
      resetUserControls('all'); this.host.setMode('mouseAim'); this.host.setHudUnits(CONTROLS.hud.units === 'imperial' ? 'imperial' : 'metric');
      this.done('All controls back to the defaults.');
    });
  }

  /** Stop a capture in progress (the menu closes). */
  cancel(): void { this.capture?.abort(); this.capture = null; }

  private start(button: HTMLButtonElement, prompt: string): AbortSignal {
    this.cancel();
    this.capture = new AbortController();
    button.textContent = prompt; button.classList.add('capturing');
    return this.capture.signal;
  }

  private done(note: string): void {
    this.capture = null; this.note = note;
    this.host.rebind(); this.changed(); this.render();
  }

  private captureKey(button: HTMLButtonElement, action: Action, slot: number): void {
    const signal = this.start(button, 'Press a key…');
    const onKey = (e: KeyboardEvent) => {
      // ahead of the game's own key handling (capture phase): the key is bound, not acted on
      e.preventDefault(); e.stopImmediatePropagation();
      if (e.repeat) return;
      if (e.code === 'Escape') { finish(); this.done(''); return; }
      if (e.code === 'Delete' || e.code === 'Backspace') { finish(); bindKey(action, slot, null); this.done(''); return; }
      // a modifier on its own waits for its release (it may start a chord)
      if (/^(Meta|Alt|Control|Shift)(Left|Right)$/.test(e.code)) { pendingModifier = e.code; return; }
      finish();
      const taken = bindKey(action, slot, bindingFromEvent(e));
      this.done(taken ? `${keyLabel(bindingFromEvent(e))} was moved from "${label(taken)}".` : '');
    };
    let pendingModifier: string | null = null;
    const onKeyUp = (e: KeyboardEvent) => {
      if (pendingModifier && e.code === pendingModifier) {
        e.preventDefault(); e.stopImmediatePropagation(); finish();
        const taken = bindKey(action, slot, pendingModifier);
        this.done(taken ? `${keyLabel(pendingModifier)} was moved from "${label(taken)}".` : '');
      }
    };
    const finish = () => { window.removeEventListener('keydown', onKey, true); window.removeEventListener('keyup', onKeyUp, true); };
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('keyup', onKeyUp, true);
    signal.addEventListener('abort', finish);
  }

  private captureButton(button: HTMLButtonElement, action: Action): void {
    const signal = this.start(button, 'Press a gamepad button…');
    void captureButton(signal).then((b) => {
      if (signal.aborted) return;
      if (b === null) { this.done('No button pressed.'); return; }
      const taken = bindButton(action, b);
      this.done(taken ? `${buttonLabel(b)} was moved from "${label(taken)}".` : '');
    });
  }

  private captureAxis(button: HTMLButtonElement, role: GamepadAxisRole): void {
    const signal = this.start(button, `Now ${AXES.find(([r]) => r === role)![2]}…`);
    void captureAxis(signal).then((b) => {
      if (signal.aborted) return;
      if (!b) { this.done('No axis moved.'); return; }
      bindAxis(role, b);
      this.done('');
    });
  }
}

function label(a: Action): string {
  for (const g of ACTION_GROUPS) for (const [action, name] of g.actions) if (action === a) return name;
  return a;
}
