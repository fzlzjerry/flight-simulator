import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as UC from '../src/input/userControls';
import type * as GP from '../src/input/Gamepad';
import type { InputManager as InputManagerType } from '../src/input/InputManager';
import type * as B from '../src/input/bindings';

// a minimal DOM and storage (the input and the settings read them)
const store = new Map<string, string>();
let pads: unknown[] = [];
let uc: typeof UC, gp: typeof GP, b: typeof B, InputManager: typeof InputManagerType;
beforeAll(async () => {
  Object.assign(globalThis, {
    window: Object.assign(new EventTarget(), { innerWidth: 1600, innerHeight: 900 }),
    document: Object.assign(new EventTarget(), { hidden: false, pointerLockElement: null }),
    HTMLInputElement: class {}, HTMLSelectElement: class {}, HTMLTextAreaElement: class {},
    localStorage: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k) },
  });
  Object.defineProperty(globalThis, 'navigator', { value: { getGamepads: () => pads, platform: 'MacIntel' }, configurable: true });
  uc = await import('../src/input/userControls');
  gp = await import('../src/input/Gamepad');
  b = await import('../src/input/bindings');
  ({ InputManager } = await import('../src/input/InputManager'));
});
beforeEach(() => { store.clear(); pads = []; uc.loadUserControls(); });

const pad = (axes: number[], pressed: number[] = [], id = 'Test pad') => ({ id, index: 0, connected: true, axes, buttons: Array.from({ length: 17 }, (_, i) => ({ pressed: pressed.includes(i), value: pressed.includes(i) ? 1 : 0 })) });

describe('player controls settings', () => {
  it('checks actual match sets, including chord order and the all-chat variant, and reconciles stale stores', () => {
    expect(uc.findKeyConflicts(b.CONTROLS, 'lock', 'Shift+KeyG')).toEqual([]);
    expect(uc.findKeyConflicts(b.CONTROLS, 'lock', 'Shift+Enter')).toEqual(['respawn']);
    uc.bindKey('gear', 0, 'Control+Shift+KeyG');
    expect(uc.bindKey('lock', 0, 'Shift+Control+KeyG')).toBe('gear'); expect(b.CONTROLS.keys.gear).toEqual([]);
    store.set('flightsim.controls', JSON.stringify({ keys: { flaps: ['Shift+Enter'], eject: ['KeyG'] } }));
    uc.loadUserControls();
    expect(b.CONTROLS.keys.flaps).toEqual(['Shift+Enter']); expect(b.CONTROLS.keys.respawn).toEqual(['NumpadEnter']);
    expect(b.CONTROLS.keys.gear).toEqual([]); expect(uc.findKeyConflicts(b.CONTROLS, 'eject', 'KeyG')).toEqual([]);
  });
  it('keeps Full Real and Mouse Aim independent, and round-trips HUD choices', () => {
    uc.updateUserControls({ mouse: { aimSensitivity: 0.001, invertY: true, fullRealSensitivity: 2, fullRealInvertY: false }, hudContrast: 'high', cockpitDedupMfd: true });
    uc.loadUserControls();
    expect(b.CONTROLS.mouse).toMatchObject({ aimSensitivity: 0.001, invertY: true, fullRealSensitivity: 2, fullRealInvertY: false });
    expect(uc.userControls()).toMatchObject({ hudContrast: 'high', cockpitDedupMfd: true });
  });
  it('every action is listed (and only once) in the Controls section', () => {
    const listed = b.ACTION_GROUPS.flatMap((g) => g.actions.map(([a]) => a));
    expect(new Set(listed).size).toBe(listed.length);
    expect(listed.sort()).toEqual(Object.keys(b.CONTROLS.keys).sort());
  });
  it('a rebound key is kept, takes the key from the action that had it, and survives a reload', () => {
    const taken = uc.bindKey('lock', 0, 'KeyT');
    expect(taken).toBe('missileView');
    expect(b.CONTROLS.keys.lock).toEqual(['KeyT']);
    expect(b.CONTROLS.keys.missileView).toEqual([]);
    uc.loadUserControls();
    expect(b.CONTROLS.keys.lock).toEqual(['KeyT']);
    uc.resetUserControls('bindings');
    expect(b.CONTROLS.keys.lock).toEqual(['Meta+KeyF']);
    expect(b.CONTROLS.keys.missileView).toEqual(['KeyT']);
  });
  it('mouse, camera, HUD and mode choices are kept and clamped; a broken store falls back to the defaults', () => {
    uc.updateUserControls({ mouse: { aimSensitivity: 1, invertY: true }, camera: { fov: 75 }, hudUnits: 'imperial', mode: 'fullReal' });
    expect(b.CONTROLS.mouse.aimSensitivity).toBe(uc.MOUSE_SENSITIVITY_RANGE[1]);
    expect(b.CONTROLS.mouse.invertY).toBe(true);
    expect(b.CONTROLS.camera.fov).toBe(75);
    expect(b.CONTROLS.hud.units).toBe('imperial');
    expect(uc.userControls().mode).toBe('fullReal');
    store.set('flightsim.controls', '{"keys":{"lock":[3]},"mouse":"x","camera":{"fov":"wide"}}');
    uc.loadUserControls();
    expect(b.CONTROLS.keys.lock).toEqual(['Meta+KeyF']);
    expect(b.CONTROLS.camera.fov).toBe(65);
    uc.resetUserControls('all');
    expect(b.CONTROLS.mouse.invertY).toBe(false);
  });
  it('the input rereads the bindings after a rebind', () => {
    const input = new InputManager(new EventTarget() as unknown as HTMLElement);
    input.pointerLocked = true;
    uc.bindKey('gear', 0, 'KeyQ');
    input.rebuild();
    (globalThis as unknown as { window: EventTarget }).window.dispatchEvent(Object.assign(new Event('keydown', { cancelable: true }), { code: 'KeyQ', metaKey: false, altKey: false, ctrlKey: false, shiftKey: false, repeat: false }));
    expect(input.consume('gear')).toBe(true);
    expect(input.isHeld('yawLeft')).toBe(false);
  });
});

describe('gamepad', () => {
  it('moves a wildcard binding but keeps the same index on two distinct devices; pad-only hints survive reload', () => {
    expect(uc.bindButton('flaps', { deviceId: 'Stick', index: 0 })).toBe('lock');
    expect(uc.bindButton('gear', { deviceId: 'Throttle', index: 0 })).toBe(null);
    uc.bindKey('gear', 0, null); uc.loadUserControls();
    expect(b.formatActionKey(b.CONTROLS, 'gear')).toBe('Button 0'); expect(b.withKeys('Use {gear}')).toBe('Use Button 0');
    const g = new gp.GamepadInput(), input = new InputManager(new EventTarget() as unknown as HTMLElement);
    pads = [pad([], [0], 'Stick'), { ...pad([], [], 'Throttle'), index: 1 }]; g.poll(input);
    expect(input.consume('flaps')).toBe(true); expect(input.consume('gear')).toBe(false);
    pads = [pad([], [], 'Stick'), { ...pad([], [0], 'Throttle'), index: 1 }]; g.poll(input);
    expect(input.consume('gear')).toBe(true); expect(input.isHeld('flaps')).toBe(false);
    expect(uc.bindButton('lock', 0)).not.toBeNull(); expect(b.CONTROLS.gamepad.buttons.gear).toBeUndefined(); expect(b.CONTROLS.gamepad.buttons.flaps).toBeUndefined();
  });
  it('captures a fresh edge with its device id, including a released and re-pressed button', async () => {
    pads = [pad([], [3], 'Throttle')];
    let tick!: () => void;
    vi.stubGlobal('requestAnimationFrame', (cb: () => void) => { tick = cb; return 0; });
    try {
      const result = gp.captureDeviceButton(new AbortController().signal);
      pads = [pad([], [], 'Throttle')]; tick(); pads = [pad([], [3], 'Throttle')]; tick();
      expect(await result).toEqual({ deviceId: 'Throttle', index: 3 });
    } finally { vi.unstubAllGlobals(); }
  });
  it('calibrates axes independently including the throttle, reports conflicting roles and snapshots raw input', () => {
    uc.bindAxis('yaw', { axis: 0, invert: true, device: 'Stick' });
    expect(uc.findDuplicateAxes(b.CONTROLS)).toEqual([['roll', 'yaw']]);
    uc.bindAxis('roll', { axis: 0, invert: false, device: 'Other' });
    expect(uc.findDuplicateAxes(b.CONTROLS)).toEqual([]);
    uc.bindAxis('throttle', { axis: 4, invert: false });
    uc.updateUserControls({ gamepad: { axisConfig: { yaw: { deadzone: 0.1, expo: 1 }, throttle: { expo: 1, sensitivity: 0.5 }, pitch: { deadzone: 0.5 } } } });
    uc.updateUserControls({ gamepad: { axisConfig: { yaw: { sensitivity: 2 } } } }); uc.loadUserControls();
    const input = new InputManager(new EventTarget() as unknown as HTMLElement), g = new gp.GamepadInput();
    pads = [pad([0.55, 0.4, 0, 0, 0.8], [2], 'Stick')]; g.poll(input);
    expect(g.axes.yaw).toBeCloseTo(-0.25); expect(g.axes.pitch).toBeNull(); expect(g.axes.throttle).toBeCloseTo((1 + 0.8 ** 3 * 0.5) / 2);
    const [snapshot] = gp.gamepadSnapshots();
    expect(snapshot.axes[0]).toBe(0.55); expect(snapshot.buttons[2]).toBe(1); expect(snapshot.pressed[2]).toBe(true);
    snapshot.axes[0] = 0; expect(gp.gamepadSnapshots()[0].axes[0]).toBe(0.55);
  });
  it('dead zone and expo: centred reads null, full travel 1', () => {
    expect(gp.shapeAxis(0.05, 0.08, 0.3)).toBeNull();
    expect(gp.shapeAxis(1, 0.08, 0.3)).toBeCloseTo(1, 6);
    expect(gp.shapeAxis(-1, 0.08, 0.3)).toBeCloseTo(-1, 6);
    expect(Math.abs(gp.shapeAxis(0.5, 0.08, 0.3)!)).toBeLessThan(0.5);
  });
  it('sticks take their axes, buttons are actions (a press once, then held), the throttle lever only when it moves', () => {
    const input = new InputManager(new EventTarget() as unknown as HTMLElement);
    const g = new gp.GamepadInput();
    uc.bindAxis('throttle', { axis: 4, invert: true });
    pads = [pad([0.6, -1, 0, 0, -1], [7, 0])];
    g.poll(input);
    expect(g.axes.roll).toBeGreaterThan(0.3);
    expect(g.axes.pitch).toBeCloseTo(-1, 6);
    expect(g.axes.lookX).toBeNull();
    expect(g.axes.throttle).toBeCloseTo(1, 6);
    expect(input.isHeld('fireGun')).toBe(true);
    expect(input.consume('lock')).toBe(true);
    input.endFrame();
    g.poll(input);
    expect(input.consume('lock')).toBe(false);
    expect(input.isHeld('lock')).toBe(true);
    expect(g.axes.throttle).toBeNull();
    pads = [pad([0, 0, 0, 0, 0.2])];
    g.poll(input);
    expect(g.axes.roll).toBeNull();
    expect(g.axes.throttle).toBeCloseTo(0.4, 6);
    expect(input.isHeld('fireGun')).toBe(false);
  });
  it('an axis bound to one device is read from that device only (a stick and a separate throttle)', () => {
    pads = [pad([0.9, 0], [], 'Stick'), { ...pad([-0.2, 0.7], [], 'Throttle'), index: 1 }];
    expect(gp.axisValue(pads as Gamepad[], { axis: 1, invert: false, device: 'Throttle' })).toBeCloseTo(0.7, 6);
    expect(gp.axisValue(pads as Gamepad[], { axis: 0, invert: true })).toBeCloseTo(-0.9, 6);
    expect(gp.axisValue(pads as Gamepad[], { axis: 1, invert: false, device: 'Pedals' })).toBeNull();
  });
});
