import { beforeAll, describe, expect, it } from 'vitest';
import type { InputManager as InputManagerType } from '../src/input/InputManager';

// a minimal DOM: event targets for window, document and the canvas
let InputManager: typeof InputManagerType;
const win = new EventTarget(), doc = new EventTarget();
beforeAll(async () => {
  Object.assign(globalThis, {
    window: Object.assign(win, { innerWidth: 1600, innerHeight: 900 }),
    document: Object.assign(doc, { hidden: false, pointerLockElement: null }),
    HTMLInputElement: class {}, HTMLSelectElement: class {}, HTMLTextAreaElement: class {},
  });
  ({ InputManager } = await import('../src/input/InputManager'));
});

function setup() {
  const canvas = new EventTarget() as unknown as HTMLElement;
  const input = new InputManager(canvas);
  input.pointerLocked = true;
  const key = (type: 'keydown' | 'keyup', code: string, mods: { meta?: boolean; alt?: boolean } = {}, repeat = false) => {
    const e = Object.assign(new Event(type, { cancelable: true }), { code, metaKey: !!mods.meta, altKey: !!mods.alt, ctrlKey: false, shiftKey: false, repeat });
    win.dispatchEvent(e);
    return e;
  };
  const mouse = (button: number) => canvas.dispatchEvent(Object.assign(new Event('mousedown'), { button }));
  return { input, key, mouse };
}

describe('War Thunder style bindings', () => {
  it('a tap of left ⌘ launches; ⌘X and ⌘C are their own actions and launch nothing', () => {
    const { input, key } = setup();
    key('keydown', 'MetaLeft', { meta: true });
    expect(input.consume('fireMissile')).toBe(false); // acts on release
    key('keyup', 'MetaLeft');
    expect(input.consume('fireMissile')).toBe(true);

    key('keydown', 'MetaLeft', { meta: true });
    const chord = key('keydown', 'KeyX', { meta: true });
    expect(chord.defaultPrevented).toBe(true); // no ⌘X cut
    expect(input.consume('periodicCountermeasures')).toBe(true);
    expect(input.isHeld('brakes')).toBe(false); // plain X is the wheel brake: not inside a chord
    key('keyup', 'MetaLeft');
    expect(input.consume('fireMissile')).toBe(false);

    key('keydown', 'MetaLeft', { meta: true }); key('keydown', 'KeyC', { meta: true });
    expect(input.consume('autoDefense')).toBe(true); expect(input.isHeld('freeLook')).toBe(false);
    key('keyup', 'MetaLeft');
    expect(input.consume('fireMissile')).toBe(false);
  });
  it('⌘F requests the radar lock: no find bar, no missile, and plain F stays the throttle', () => {
    const { input, key } = setup();
    key('keydown', 'MetaLeft', { meta: true });
    const chord = key('keydown', 'KeyF', { meta: true });
    expect(chord.defaultPrevented).toBe(true);
    expect(input.consume('lock')).toBe(true);
    expect(input.isHeld('throttleDown')).toBe(false);
    key('keyup', 'MetaLeft');
    expect(input.consume('fireMissile')).toBe(false);
    key('keydown', 'KeyF');
    expect(input.isHeld('throttleDown')).toBe(true);
    expect(input.consume('lock')).toBe(false);
  });
  it('a held flight key does not spoil the ⌘ tap, and keys whose keyup macOS swallowed under ⌘ are released', () => {
    const { input, key } = setup();
    key('keydown', 'KeyW');
    key('keydown', 'MetaLeft', { meta: true });
    key('keydown', 'KeyW', { meta: true }, true); // auto-repeat of the held stick key
    expect(input.isHeld('pitchDown')).toBe(true);
    key('keyup', 'MetaLeft');
    expect(input.consume('fireMissile')).toBe(true);

    key('keydown', 'MetaLeft', { meta: true }); key('keydown', 'KeyC', { meta: true });
    // no keyup for C arrives while ⌘ is down; releasing ⌘ drops it
    key('keyup', 'MetaLeft');
    expect(input.isHeld('freeLook')).toBe(false);
  });
  it('plain keys: V dispenses, B changes the view, 1–6 drive the radar; ⌥V is the countermeasure program', () => {
    const { input, key } = setup();
    for (const [code, action] of [['KeyV', 'countermeasures'], ['KeyB', 'cycleView'], ['KeyZ', 'weapon'], ['Digit1', 'radarRange'], ['Digit2', 'radarMode'], ['Digit3', 'radarAcm'], ['Digit4', 'radarScan'], ['Digit5', 'targetNext'], ['Digit6', 'sensorSource']] as const) {
      key('keydown', code); expect(input.consume(action)).toBe(true); key('keyup', code);
    }
    key('keydown', 'KeyV', { alt: true });
    expect(input.consume('countermeasureProgram')).toBe(true); expect(input.consume('countermeasures')).toBe(false);
  });
  it('⌘W/S/A/D step the radar cue on every key-down and auto-repeat; the ⌘ tap launches nothing; plain W is the stick', () => {
    const { input, key } = setup();
    key('keydown', 'MetaLeft', { meta: true });
    key('keydown', 'KeyW', { meta: true });
    key('keydown', 'KeyW', { meta: true }, true);
    key('keydown', 'KeyW', { meta: true }, true);
    expect(input.takeRepeats('radarElevationUp')).toBe(3);
    expect(input.isHeld('pitchDown')).toBe(false);
    key('keydown', 'KeyA', { meta: true }); key('keydown', 'KeyD', { meta: true }); key('keydown', 'KeyD', { meta: true }, true);
    expect(input.takeRepeats('radarAzimuthLeft')).toBe(1);
    expect(input.takeRepeats('radarAzimuthRight')).toBe(2);
    key('keydown', 'KeyS', { meta: true });
    expect(input.takeRepeats('radarElevationDown')).toBe(1);
    key('keyup', 'MetaLeft');
    expect(input.consume('fireMissile')).toBe(false);
    expect(input.takeRepeats('radarElevationUp')).toBe(0);
    key('keydown', 'KeyW'); expect(input.isHeld('pitchDown')).toBe(true); expect(input.takeRepeats('radarElevationUp')).toBe(0); key('keyup', 'KeyW');
  });
  it('W held for the stick, then ⌘ pressed: its auto-repeat does not slew the radar', () => {
    const { input, key } = setup();
    key('keydown', 'KeyW');
    key('keydown', 'MetaLeft', { meta: true });
    key('keydown', 'KeyW', { meta: true }, true);
    key('keydown', 'KeyW', { meta: true }, true);
    expect(input.takeRepeats('radarElevationUp')).toBe(0);
    expect(input.isHeld('pitchDown')).toBe(true);
  });
  it('the left mouse button fires the cannon, the right one toggles the zoom', () => {
    const { input, mouse } = setup();
    mouse(0); expect(input.isHeld('fireGun')).toBe(true);
    mouse(2); expect(input.consume('zoomToggle')).toBe(true);
  });
});
