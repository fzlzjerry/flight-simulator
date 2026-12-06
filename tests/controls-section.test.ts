import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ACTION_GROUPS, CONTROLS, type Action } from '../src/input/bindings';
import { resetUserControls, updateUserControls } from '../src/input/userControls';
import { setLang } from '../src/i18n';
import { ControlsSection } from '../src/ui/ControlsSection';

class Control extends EventTarget {
  classList = { add: (s: string) => this.classes.add(s), remove: (s: string) => this.classes.delete(s) };
  classes = new Set<string>();
  hidden = false;
  open = false;
  value: string | number = '';
  textContent = '';
  children: Control[] = [];
  constructor(readonly dataset: Record<string, string> = {}, readonly name = '') { super(); }
  querySelectorAll() { return this.children; }
  fire(event: string) { this.dispatchEvent(new Event(event)); }
}

function panel() {
  const fields = new Map<string, Control>(), rows = new Map<Action, Control>();
  const groups = ACTION_GROUPS.map(({ name, actions }) => {
    const group = new Control({ category: name });
    group.children = actions.map(([a]) => {
      const row = new Control({ action: a }); rows.set(a, row); return row;
    });
    return group;
  });
  let buttons: Control[] = [], curves: Control[] = [];
  const field = (sel: string) => {
    if (!fields.has(sel)) fields.set(sel, new Control());
    return fields.get(sel)!;
  };
  let html = '';
  const root = {
    get innerHTML() { return html; },
    set innerHTML(markup: string) {
      html = markup;
      fields.clear();
      buttons = [...markup.matchAll(/data-(key|button|axis)="([\w]+)"(?: data-slot="(\d)")?>([^<]*)<\/button>/g)].map(([, kind, action, slot, caption]) => {
        const b = new Control({ [kind]: action, ...(slot ? { slot } : {}) }); b.textContent = caption; return b;
      });
      curves = [...markup.matchAll(/data-curve="(\w+)" name="(\w+)"/g)].map(([, curve, name]) => new Control({ curve }, name));
    },
    querySelector: field,
    querySelectorAll: (s: string) => s === '[data-category]' ? groups : s === '[data-curve]' ? curves
      : buttons.filter((b) => s.slice(6, -1) in b.dataset),
  };
  const host = { mode: () => 'mouseAim' as const, hudUnits: () => 'metric' as const, devices: () => [], setMode: vi.fn(), setHudUnits: vi.fn(), rebind: vi.fn() };
  const changed = vi.fn();
  const section = new ControlsSection(root as unknown as HTMLElement, host, changed);
  const change = (name: string, value: string, event = 'change') => {
    const f = field(`[name="${name}"]`); f.value = value; f.fire(event);
  };
  const button = (kind: string, action: string) => buttons.find((b) => b.dataset[kind] === action)!;
  return { section, root, rows, host, changed, field, change, button, curve: (role: string, name: string) => curves.find((c) => c.dataset.curve === role && c.name === name)! };
}

function key(type: 'keydown' | 'keyup', code: string, mods = {}) {
  const e = Object.assign(new Event(type, { cancelable: true }), { code, ...mods });
  window.dispatchEvent(e); return e;
}

describe('Controls settings', () => {
  beforeEach(() => {
    vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {} });
    vi.stubGlobal('window', new EventTarget());
    resetUserControls('all');
  });
  afterEach(() => { resetUserControls('all'); setLang('en'); vi.useRealTimers(); vi.unstubAllGlobals(); });

  it('combines category, mode and translated text or key search without losing the filters on render', () => {
    const p = panel(); setLang('zh');
    p.change('ctlSearch', '起落架', 'input');
    expect(p.rows.get('gear')!.hidden).toBe(false);
    expect(p.field('.ctl-count').textContent).toBe('1 action');
    setLang('en'); p.change('ctlSearch', ' ArrowDown ', 'input');
    p.change('ctlCategory', 'Flight'); p.change('ctlActionMode', 'photo');
    expect(p.rows.get('pitchUp')!.hidden).toBe(false);
    expect(p.field('.ctl-count').textContent).toBe('1 action');
    p.section.render();
    expect(p.field('[name="ctlSearch"]').value).toBe(' ArrowDown ');
    p.change('ctlCategory', 'View');
    expect(p.rows.get('pitchUp')!.hidden).toBe(true);
    expect(p.field('.ctl-count').textContent).toMatch(/No matching actions/);
    p.change('ctlSearch', '', 'input'); p.change('ctlActionMode', 'replay');
    expect(p.rows.get('zoomIn')!.hidden).toBe(false);
    expect(p.rows.get('freeLook')!.hidden).toBe(true);
  });

  it('updates Full Real mouse settings without changing Mouse Aim', () => {
    const p = panel(), aim = CONTROLS.mouse.aimSensitivity;
    p.change('ctlStickSens', '1.75'); p.change('ctlStickInvert', '1');
    expect(CONTROLS.mouse).toMatchObject({ aimSensitivity: aim, invertY: false, fullRealSensitivity: 1.75, fullRealInvertY: true });
    p.section.render();
    expect(p.field('[name="ctlStickInvert"]').value).toBe('1');
    expect(p.root.innerHTML).toMatch(/name="ctlStickSens"[^>]+value="1.75"/);
  });

  it('moves a real Shift+Enter overlap, but leaves plain G alone for Shift+G', () => {
    const p = panel();
    p.button('key', 'flaps').fire('click');
    key('keydown', 'KeyG', { shiftKey: true });
    expect(CONTROLS.keys.gear).toContain('KeyG');
    expect(CONTROLS.keys.flaps).toContain('Shift+KeyG');
    expect(p.root.innerHTML).not.toContain('was moved from');
    p.button('key', 'flaps').fire('click');
    key('keydown', 'Enter', { shiftKey: true });
    expect(CONTROLS.keys.respawn).toEqual(['NumpadEnter']);
    expect(p.root.innerHTML).toContain('was moved from &quot;Respawn&quot;');
  });

  it('restores a superseded capture and drops pending modifier listeners on close, Esc and render', () => {
    const p = panel(), b = p.button('key', 'gear'), other = p.button('key', 'flaps');
    b.fire('click'); key('keydown', 'ShiftLeft', { shiftKey: true });
    other.fire('click');
    expect(b.textContent).toBe('G'); expect(b.classes.has('capturing')).toBe(false);
    expect(key('keyup', 'ShiftLeft').defaultPrevented).toBe(false);
    expect(key('keydown', 'Escape').defaultPrevented).toBe(true);
    expect(other.classes.has('capturing')).toBe(false);
    for (const stop of [() => p.section.abortCapture(), () => p.section.cancel(), () => p.section.render()]) {
      const active = p.button('key', 'gear');
      active.fire('click'); key('keydown', 'AltLeft', { altKey: true }); stop();
      expect(active.textContent).toBe('G');
      expect(key('keyup', 'AltLeft').defaultPrevented).toBe(false);
      expect(key('keydown', 'KeyP').defaultPrevented).toBe(false);
    }
    expect(CONTROLS.keys.gear).toEqual(['KeyG']);
    expect(p.host.rebind).not.toHaveBeenCalled(); expect(p.changed).not.toHaveBeenCalled();
  });

  it('cancels a gamepad capture before a late press and binds a fresh press to its device', async () => {
    const frames: FrameRequestCallback[] = [];
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => { frames.push(cb); return frames.length; });
    vi.stubGlobal('cancelAnimationFrame', () => {});
    const pad = { connected: true, index: 0, id: '<Stick>', axes: [0], buttons: [{ pressed: false, value: 0 }] };
    vi.stubGlobal('navigator', { getGamepads: () => [pad] });
    const p = panel();
    p.button('button', 'gear').fire('click'); key('keydown', 'Escape');
    pad.buttons[0].pressed = true; frames.splice(0).forEach((fn) => fn(0)); await Promise.resolve();
    expect(p.host.rebind).not.toHaveBeenCalled();
    pad.buttons[0].pressed = false; p.button('button', 'gear').fire('click');
    pad.buttons[0].pressed = true; frames.splice(0).forEach((fn) => fn(0)); await Promise.resolve();
    expect(CONTROLS.gamepad.buttons.gear).toEqual([{ deviceId: '<Stick>', index: 0 }]);
    expect(p.root.innerHTML).toContain('Button 0 · &lt;Stick&gt;');
    expect(p.root.innerHTML).not.toContain('<Stick>');
  });

  it('warns for duplicate axes, samples the selected device and stops live calibration on close', () => {
    vi.useFakeTimers();
    const stick = { id: 'stick', index: 1, axes: [0.75], buttons: [], connected: true };
    const getGamepads = vi.fn(() => [{ ...stick, id: 'pedals', index: 0, axes: [-1] }, stick]);
    vi.stubGlobal('navigator', { getGamepads });
    updateUserControls({ gamepad: { axes: { roll: { device: 'stick', axis: 0, invert: true }, pitch: { device: 'stick', axis: 0, invert: false } },
      axisConfig: { roll: { deadzone: 0.5, expo: 0 } } } });
    const p = panel();
    expect(p.root.innerHTML).toContain('Shared axes: Roll / Pitch (axis 0)');
    expect(getGamepads).not.toHaveBeenCalled();
    const cal = p.field('.ctl-calibration'); cal.open = true; cal.fire('toggle');
    expect(p.field('[data-input="roll"]').value).toBe(0.75);
    expect(p.field('[data-output="roll"]').value).toBe(-0.5);
    const gain = p.curve('roll', 'sensitivity'); gain.value = 2; gain.fire('input');
    expect(p.field('[data-output="roll"]').value).toBe(-1);
    stick.connected = false; vi.advanceTimersByTime(100);
    expect(p.field('[data-input="roll"]').hidden).toBe(true);
    expect(p.field('[data-reading="roll"]').textContent).toBe('No signal');
    p.section.abortCapture(); const calls = getGamepads.mock.calls.length;
    vi.advanceTimersByTime(1000); expect(getGamepads).toHaveBeenCalledTimes(calls);
    updateUserControls({ gamepad: { axes: { pitch: { device: 'pedals', axis: 0, invert: false } } } });
    p.section.render();
    expect(p.root.innerHTML).not.toContain('Shared axes: Roll / Pitch');
  });
});
