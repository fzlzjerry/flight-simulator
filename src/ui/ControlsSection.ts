/**
 * The menu's Controls section: control mode, mouse, camera and HUD settings, key bindings (two keys and a gamepad
 * button per action, set by pressing them) and the gamepad axes (set by moving them). Every change is kept
 * (input/userControls) and applied at once.
 */
import { tr } from '../i18n';
import { ACTION_GROUPS, CONTROLS, bindingFromEvent, isModifierCode, keyLabel, type Action } from '../input/bindings';
import { captureAxis, captureDeviceButton, gamepadSnapshots, shapeAxis } from '../input/Gamepad';
import {
  CHASE_DISTANCE_RANGE, FOV_RANGE, MOUSE_SENSITIVITY_RANGE, STICK_SENSITIVITY_RANGE, bindAxis, bindButton, bindKey,
  findDuplicateAxes, findKeyConflicts, resetUserControls, updateUserControls, userControls,
  type ControlMode, type GamepadAxisBinding, type GamepadAxisRole, type GamepadButtonBinding,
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
export const buttonLabel = (binding: GamepadButtonBinding): string => {
  const b = typeof binding === 'number' ? binding : binding.index;
  const device = typeof binding === 'object' && binding.deviceId ? ` · ${binding.deviceId}` : '';
  return `Button ${b}${STANDARD_BUTTONS[b] && !device ? ` (${STANDARD_BUTTONS[b]})` : ''}${device}`;
};
const text = (s: string) => s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');
const cameraActions: Action[] = ['menu', 'cycleView', 'targetNext', 'screenshot', 'throttleUp', 'pitchDown', 'pitchUp', 'rollLeft', 'rollRight', 'yawLeft', 'yawRight'];
const cameraModes: Record<'photo' | 'replay', ReadonlySet<Action>> = {
  photo: new Set([...cameraActions, 'photoMode']),
  replay: new Set([...cameraActions, 'replay3d', 'tacticalPage', 'pause', 'panelPrevious', 'panelNext', 'zoomIn', 'zoomOut']),
};

function inMode(a: Action, mode: string): boolean {
  if (mode === 'photo' || mode === 'replay') return cameraModes[mode].has(a);
  if (mode === 'air') return a !== 'dropBomb';
  if (mode === 'ground') return a !== 'fireMissile' && a !== 'seeker';
  return true;
}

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
  private monitor: ReturnType<typeof setInterval> | null = null;
  private filters = { search: '', category: '', mode: '' };
  private note = '';

  constructor(private readonly el: HTMLElement, private readonly host: ControlsHost, private readonly changed: () => void) {
    this.render();
  }

  render(): void {
    const calibrationOpen = this.el.querySelector<HTMLDetailsElement>('.ctl-calibration')?.open ?? false;
    this.abortCapture();
    const m = CONTROLS.mouse, c = CONTROLS.camera, g = CONTROLS.gamepad;
    const axes = g.axes as Record<GamepadAxisRole, GamepadAxisBinding>, buttons = g.buttons;
    const keys = CONTROLS.keys as Record<Action, string[]>;
    const devices = this.host.devices();
    const keyCell = (a: Action, name: string, slot: number) => {
      const key = keys[a][slot] ? keyLabel(keys[a][slot]) : '—';
      return `<button type="button" class="bind" aria-label="${text(`${name}, key ${slot + 1}: ${key}`)}" data-key="${a}" data-slot="${slot}">${text(key)}</button>`;
    };
    const axisText = (b: GamepadAxisBinding) => (b.axis < 0 ? 'Not set' : `Axis ${b.axis}${b.invert ? ' (inverted)' : ''}${b.device ? ` · ${text(b.device.slice(0, 28))}` : ''}`);
    const duplicates = findDuplicateAxes(CONTROLS).map(([a, b]) => `${labelAxis(a)} / ${labelAxis(b)} (axis ${axes[a].axis})`);
    this.el.innerHTML = `
      <div class="spawn">
        <label>Control mode <select name="ctlMode"><option value="mouseAim">Mouse Aim</option><option value="fullReal">Full Real (mouse joystick)</option></select></label>
        <label>HUD units <select name="ctlUnits"><option value="metric">Metric (km/h, m)</option><option value="imperial">Imperial (kt, ft)</option></select></label>
        <label>Mouse Aim sensitivity <input name="ctlSens" type="range" min="${MOUSE_SENSITIVITY_RANGE[0]}" max="${MOUSE_SENSITIVITY_RANGE[1]}" step="0.0001" value="${m.aimSensitivity}"/></label>
        <label>Mouse Aim: invert Y <select name="ctlInvert"><option value="0">No</option><option value="1">Yes</option></select></label>
        <label>Mouse Aim response <select name="ctlStabilized"><option value="1">Stabilized</option><option value="0">Direct</option></select></label>
        <label>Reduce sensitivity when zoomed <select name="ctlScaleZoom"><option value="1">Yes</option><option value="0">No</option></select></label>
        <label>Full Real stick sensitivity <input name="ctlStickSens" type="range" min="${STICK_SENSITIVITY_RANGE[0]}" max="${STICK_SENSITIVITY_RANGE[1]}" step="0.05" value="${m.fullRealSensitivity ?? 1}"/></label>
        <label>Full Real: invert Y <select name="ctlStickInvert"><option value="0">No</option><option value="1">Yes</option></select></label>
        <label>Field of view <input name="ctlFov" type="range" min="${FOV_RANGE[0]}" max="${FOV_RANGE[1]}" step="1" value="${c.fov}"/> <span class="ctl-fov">${c.fov}°</span></label>
        <label>G effects <select name="ctlGfx"><option value="1">On (grey-out, black-out, G-LOC)</option><option value="0">Off</option></select></label>
        <label>Chase distance <input name="ctlChase" type="range" min="${CHASE_DISTANCE_RANGE[0]}" max="${CHASE_DISTANCE_RANGE[1]}" step="0.05" value="${c.chaseDistance}"/></label>
        <label>Engine and system failures (offline) <select name="ctlFailures"><option value="0">Off</option><option value="1">On</option></select></label>
      </div>
      <h3>Gamepad / joystick</h3>
      <p class="hint">${devices.length ? `Connected: ${devices.map((d) => text(d.slice(0, 48))).join(' · ')}` : 'No device seen yet — connect it and press any of its buttons.'}</p>
      <div class="spawn">
        <label>Dead zone <input name="ctlDeadzone" type="range" min="0" max="0.3" step="0.01" value="${g.deadzone}"/></label>
      </div>
      <table class="keys axes">${AXES.map(([role, name]) => `<tr><td>${name}</td><td>${axisText(axes[role])}</td><td><button type="button" class="bind" data-axis="${role}">Assign</button> <button type="button" class="bind" data-axis-invert="${role}" ${axes[role].axis < 0 ? 'disabled' : ''}>Invert</button> <button type="button" class="bind" data-axis-clear="${role}" ${axes[role].axis < 0 ? 'disabled' : ''}>Clear</button></td></tr>`).join('')}</table>
      ${duplicates.length ? `<p class="hint ctl-axis-warning" role="status">Shared axes: ${duplicates.join('; ')}. Assign separate axes if these controls should move independently.</p>` : ''}
      <details class="ctl-calibration"><summary>Live axis calibration</summary>
        <p class="hint">Move each control to compare its input with the calibrated output.</p>
        ${AXES.map(([role, name]) => {
          const curve = this.curve(role);
          return `<fieldset><legend>${name}</legend><div class="spawn">
            ${(['input', 'output'] as const).map((kind) => `<label>${kind === 'input' ? 'Input' : 'Output'} <meter data-${kind}="${role}" min="${kind === 'output' && role === 'throttle' ? 0 : -1}" max="1" value="0"></meter></label>`).join('')}
            <label>Dead zone <input data-curve="${role}" name="deadzone" type="range" min="0" max="0.5" step="0.01" value="${curve.deadzone}"/></label>
            <label>Sensitivity <input data-curve="${role}" name="sensitivity" type="range" min="${STICK_SENSITIVITY_RANGE[0]}" max="${STICK_SENSITIVITY_RANGE[1]}" step="0.05" value="${curve.sensitivity}"/></label>
            <label>Expo <input data-curve="${role}" name="expo" type="range" min="0" max="1" step="0.01" value="${curve.expo}"/></label>
            <span class="hint" data-reading="${role}"></span></div></fieldset>`;
        }).join('')}
      </details>
      <h3>Keys and buttons</h3>
      <p class="hint">Click a key, then press the new one (with ⌘ / ⌥ / ⌃ / ⇧ for a chord); Esc cancels, Delete or Backspace clears. A key taken from another action is moved here.</p>
      <div class="spawn">
        <label>Search actions or bindings <input type="search" name="ctlSearch"/></label>
        <label>Category <select name="ctlCategory"><option value="">All categories</option>${ACTION_GROUPS.map(({ name }) => `<option value="${text(name)}">${text(name)}</option>`).join('')}</select></label>
        <label>Mode <select name="ctlActionMode"><option value="">All modes</option><option value="air">Air-to-air</option><option value="ground">Air-to-ground</option><option value="photo">Photo mode</option><option value="replay">3D replay</option></select></label>
      </div>
      <p class="hint ctl-count" role="status"></p><p class="hint ctl-note" role="status">${text(this.note)}</p>
      ${ACTION_GROUPS.map((grp) => `<section data-category="${text(grp.name)}"><h3>${text(grp.name)}</h3><table class="keys bindings">${grp.actions.map(([a, name]) => `<tr data-action="${a}"><td>${text(name)}</td><td>${keyCell(a, name, 0)}</td><td>${keyCell(a, name, 1)}</td><td><button type="button" class="bind" aria-label="${text(name)}, gamepad button" data-button="${a}">${buttons[a]?.length ? text(buttons[a]!.map(buttonLabel).join(', ')) : '—'}</button></td></tr>`).join('')}</table></section>`).join('')}
      <p><button type="button" class="ctl-reset-bindings">Reset keys and gamepad</button> <button type="button" class="ctl-reset-all">Reset all controls</button></p>`;
    const q = <T extends HTMLElement>(sel: string) => this.el.querySelector<T>(sel)!;
    q<HTMLSelectElement>('[name="ctlMode"]').value = this.host.mode();
    q<HTMLSelectElement>('[name="ctlUnits"]').value = this.host.hudUnits();
    q<HTMLSelectElement>('[name="ctlInvert"]').value = m.invertY ? '1' : '0';
    const toggle = (name: string, enabled: boolean, save: (value: boolean) => void) => {
      const select = q<HTMLSelectElement>(`[name="${name}"]`);
      select.value = enabled ? '1' : '0';
      select.addEventListener('change', () => save(select.value === '1'));
    };
    toggle('ctlStabilized', m.stabilized, (stabilized) => updateUserControls({ mouse: { stabilized } }));
    toggle('ctlScaleZoom', m.scaleWithZoom, (scaleWithZoom) => updateUserControls({ mouse: { scaleWithZoom } }));
    toggle('ctlFailures', !!userControls().malfunctions, (malfunctions) => updateUserControls({ malfunctions }));
    q<HTMLSelectElement>('[name="ctlStickInvert"]').value = m.fullRealInvertY ? '1' : '0';
    q('[name="ctlStickSens"]').addEventListener('change', (e) => updateUserControls({ mouse: { fullRealSensitivity: Number((e.target as HTMLInputElement).value) } }));
    q('[name="ctlStickInvert"]').addEventListener('change', (e) => updateUserControls({ mouse: { fullRealInvertY: (e.target as HTMLSelectElement).value === '1' } }));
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
    q('[name="ctlDeadzone"]').addEventListener('change', (e) => {
      updateUserControls({ gamepad: { deadzone: Number((e.target as HTMLInputElement).value) } });
      this.el.querySelectorAll<HTMLInputElement>('[data-curve][name="deadzone"]').forEach((input) => {
        input.value = String(this.curve(input.dataset.curve as GamepadAxisRole).deadzone);
      });
    });
    for (const [field, name] of [['search', 'ctlSearch'], ['category', 'ctlCategory'], ['mode', 'ctlActionMode']] as const) {
      const control = q<HTMLInputElement | HTMLSelectElement>(`[name="${name}"]`);
      control.value = this.filters[field];
      control.addEventListener(field === 'search' ? 'input' : 'change', () => {
        this.stopCapture(); this.filters[field] = control.value; this.filterActions();
      });
    }
    this.filterActions();
    const calibration = q<HTMLDetailsElement>('.ctl-calibration');
    calibration.open = calibrationOpen;
    calibration.addEventListener('toggle', () => {
      if (calibration !== this.el.querySelector('.ctl-calibration')) return;
      this.stopMonitor();
      if (calibration.open) {
        this.readAxes(); this.monitor = setInterval(() => this.readAxes(), 100);
      }
    });
    this.el.querySelectorAll<HTMLInputElement>('[data-curve]').forEach((input) => input.addEventListener('input', () => {
      updateUserControls({ gamepad: { axisConfig: { [input.dataset.curve!]: { [input.name]: Number(input.value) } } } }); this.readAxes();
    }));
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

  private filterActions(): void {
    const { category, mode } = this.filters, search = this.filters.search.trim().toLowerCase();
    let total = 0;
    this.el.querySelectorAll<HTMLElement>('[data-category]').forEach((group) => {
      let n = 0;
      group.querySelectorAll<HTMLTableRowElement>('[data-action]').forEach((row) => {
        const a = row.dataset.action as Action, keys = CONTROLS.keys[a];
        const candidates = [a, label(a), tr(label(a)), ...keys, ...keys.map(keyLabel), ...(CONTROLS.gamepad.buttons[a] ?? []).map(buttonLabel)];
        row.hidden = (!!category && group.dataset.category !== category) || !inMode(a, mode) || !candidates.some((s) => s.toLowerCase().includes(search));
        if (!row.hidden) n++;
      });
      group.hidden = !n; total += n;
    });
    this.el.querySelector<HTMLElement>('.ctl-count')!.textContent = total ? `${total} ${total === 1 ? 'action' : 'actions'}` : 'No matching actions. Try another search, category or mode.';
  }

  private curve(role: GamepadAxisRole) {
    const g = CONTROLS.gamepad, curve = g.axisConfig?.[role];
    return { deadzone: curve?.deadzone ?? (role === 'throttle' ? 0 : g.deadzone),
      expo: curve?.expo ?? (role === 'lookX' || role === 'lookY' || role === 'throttle' ? 0 : g.expo), sensitivity: curve?.sensitivity ?? 1 };
  }

  private readAxes(): void {
    const snapshots = gamepadSnapshots();
    for (const [role] of AXES) {
      const b: GamepadAxisBinding = CONTROLS.gamepad.axes[role], c = this.curve(role);
      const raw = snapshots.find((pad) => (b.device === undefined || b.device === pad.deviceId) && b.axis < pad.axes.length)?.axes[b.axis];
      const connected = raw !== undefined && Number.isFinite(raw);
      const shaped = connected ? shapeAxis(b.invert ? -raw : raw, c.deadzone, c.expo, c.sensitivity) ?? 0 : 0;
      const output = role === 'throttle' ? (shaped + 1) / 2 : shaped;
      const inputBar = this.el.querySelector<HTMLMeterElement>(`[data-input="${role}"]`)!;
      const outputBar = this.el.querySelector<HTMLMeterElement>(`[data-output="${role}"]`)!;
      inputBar.hidden = outputBar.hidden = !connected;
      if (connected) { inputBar.value = raw; outputBar.value = output; }
      const reading = connected ? `${Math.round(raw * 100)}% → ${Math.round(output * 100)}%` : b.axis < 0 ? 'Not set' : 'No signal';
      const el = this.el.querySelector<HTMLElement>(`[data-reading="${role}"]`)!;
      if (el.textContent !== reading) el.textContent = reading;
    }
  }

  private stopMonitor(): void {
    if (this.monitor !== null) clearInterval(this.monitor);
    this.monitor = null;
  }

  abortCapture(): void {
    this.stopCapture();
    this.stopMonitor();
    const calibration = this.el.querySelector<HTMLDetailsElement>('.ctl-calibration');
    if (calibration) calibration.open = false;
  }

  cancel(): void { this.abortCapture(); }

  private stopCapture(): void { this.capture?.abort(); this.capture = null; }

  private start(button: HTMLButtonElement, prompt: string): AbortSignal {
    this.stopCapture();
    this.capture = new AbortController();
    const { signal } = this.capture, previous = button.textContent;
    button.textContent = prompt; button.classList.add('capturing');
    signal.addEventListener('abort', () => { button.textContent = previous; button.classList.remove('capturing'); }, { once: true });
    const cancel = () => this.stopCapture();
    window.addEventListener('blur', cancel, { signal });
    button.addEventListener('blur', cancel, { signal });
    window.addEventListener('keydown', (e) => {
      if (e.code === 'Escape') { e.preventDefault(); e.stopImmediatePropagation(); cancel(); }
    }, { capture: true, signal });
    return signal;
  }

  private done(note: string): void {
    this.stopCapture(); this.note = note;
    this.host.rebind(); this.changed(); this.render();
  }

  private captureKey(button: HTMLButtonElement, action: Action, slot: number): void {
    const signal = this.start(button, 'Press a key…');
    const onKey = (e: KeyboardEvent) => {
      // ahead of the game's own key handling (capture phase): the key is bound, not acted on
      e.preventDefault(); e.stopImmediatePropagation();
      if (e.repeat) return;
      if (e.code === 'Delete' || e.code === 'Backspace') { bindKey(action, slot, null); this.done(''); return; }
      // a modifier on its own waits for its release (it may start a chord)
      if (isModifierCode(e.code)) { pendingModifier = e.code; return; }
      assign(bindingFromEvent(e));
    };
    const assign = (binding: string) => {
      const conflicts = findKeyConflicts(CONTROLS, action, binding);
      bindKey(action, slot, binding);
      this.done(conflicts.length ? `${keyLabel(binding)} was moved from ${conflicts.map((a) => `"${label(a)}"`).join(', ')}.` : '');
    };
    let pendingModifier: string | null = null;
    const onKeyUp = (e: KeyboardEvent) => {
      if (pendingModifier && e.code === pendingModifier) {
        e.preventDefault(); e.stopImmediatePropagation(); assign(pendingModifier);
      }
    };
    window.addEventListener('keydown', onKey, { capture: true, signal });
    window.addEventListener('keyup', onKeyUp, { capture: true, signal });
  }

  private captureButton(button: HTMLButtonElement, action: Action): void {
    const signal = this.start(button, 'Press a gamepad button…');
    void captureDeviceButton(signal).then((b) => {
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

function labelAxis(role: GamepadAxisRole): string {
  return AXES.find(([r]) => r === role)![1];
}
