import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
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
