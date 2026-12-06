import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { InputManager as InputManagerType } from '../src/input/InputManager';
import { takeWingmanCommand } from '../src/ui/WingmanPanel';
import { bindKey, resetUserControls } from '../src/input/userControls';

// a minimal DOM: event targets for window, document and the canvas
let InputManager: typeof InputManagerType;
let win = new EventTarget(), doc = new EventTarget();
beforeAll(async () => {
  Object.assign(globalThis, {
    window: Object.assign(win, { innerWidth: 1600, innerHeight: 900 }),
    document: Object.assign(doc, { hidden: false, pointerLockElement: null }),
    HTMLInputElement: class {}, HTMLSelectElement: class {}, HTMLTextAreaElement: class {},
  });
  ({ InputManager } = await import('../src/input/InputManager'));
});
beforeEach(() => {
  win = new EventTarget(); doc = new EventTarget();
  Object.assign(globalThis, { window: Object.assign(win, { innerWidth: 1600, innerHeight: 900 }), document: Object.assign(doc, { hidden: false, pointerLockElement: null }) });
});

function setup() {
  const canvas = new EventTarget() as unknown as HTMLElement;
  const input = new InputManager(canvas);
  input.pointerLocked = true;
  const key = (type: 'keydown' | 'keyup', code: string, mods: { meta?: boolean; alt?: boolean; shift?: boolean } = {}, repeat = false) => {
    const e = Object.assign(new Event(type, { cancelable: true }), { code, metaKey: !!mods.meta, altKey: !!mods.alt, ctrlKey: false, shiftKey: !!mods.shift, repeat });
    win.dispatchEvent(e);
    return e;
  };
  const mouse = (button: number) => canvas.dispatchEvent(Object.assign(new Event('mousedown'), { button }));
  return { input, key, mouse };
}

describe('War Thunder style bindings', () => {
  it('leaves native navigation and chat text alone even without a focused form field', () => {
    const { input, key } = setup();
    key('keydown', 'KeyW'); input.setContext('menu'); expect(input.isHeld('pitchDown')).toBe(false);
    for (const context of ['menu', 'chat', 'panel'] as const) {
      input.setContext(context);
      for (const code of ['Tab', 'Space', 'Enter', 'NumpadEnter', 'KeyG']) {
        expect(key('keydown', code).defaultPrevented).toBe(false); key('keyup', code);
      }
      expect(input.consume('tacticalPage') || input.consume('respawn') || input.consume('dropBomb') || input.consume('gear')).toBe(false);
      if (context !== 'panel') for (const code of ['ArrowUp', 'ArrowDown', 'ArrowRight', 'ArrowLeft'])
        expect(key('keydown', code).defaultPrevented).toBe(false);
    }
    key('keydown', 'ArrowRight'); expect(input.consume('panelNext')).toBe(true);
    input.setContext('chat'); expect(key('keydown', 'Escape').defaultPrevented).toBe(false);
    input.setContext('menu'); expect(input.consume('menu')).toBe(false);
    key('keydown', 'Escape'); expect(input.consume('menu')).toBe(true);
    input.setContext('flight'); key('keydown', 'Tab'); expect(input.consume('tacticalPage')).toBe(true);
  });
  it('chooses only the original matched binding for presses, holds and repeats, including after Shift release', () => {
    const { input, key } = setup();
    try {
      bindKey('flaps', 0, 'Shift+KeyG'); input.rebuild();
      key('keydown', 'ShiftLeft', { shift: true }); key('keydown', 'KeyG', { shift: true });
      expect(input.consume('flaps')).toBe(true); expect(input.consume('gear')).toBe(false);
      expect(input.isHeld('flaps')).toBe(true); expect(input.isHeld('gear')).toBe(false);
      key('keyup', 'ShiftLeft'); key('keydown', 'KeyG', {}, true);
      expect(input.takeRepeats('gear')).toBe(0);
      expect(input.isHeld('gear') || input.isHeld('flaps')).toBe(false);
      key('keyup', 'KeyG'); key('keydown', 'KeyG');
      expect(input.isHeld('gear')).toBe(true); expect(input.isHeld('flaps')).toBe(false);
    } finally { resetUserControls('all'); }
  });
  it('Shift+Enter retains its all-chat modifier across a fast key-up, while plain Enter is team chat', () => {
    const { input, key } = setup();
    key('keydown', 'ShiftLeft', { shift: true }); key('keydown', 'Enter', { shift: true });
    key('keyup', 'Enter', { shift: true }); key('keyup', 'ShiftLeft');
    expect(input.modifierHeld('Shift')).toBe(false);
    expect(input.consume('respawn')).toBe(true); expect(input.pressedWith('respawn', 'Shift')).toBe(true);
    input.release();
    key('keydown', 'Enter'); key('keyup', 'Enter');
    expect(input.consume('respawn')).toBe(true); expect(input.pressedWith('respawn', 'Shift')).toBe(false);
    input.endFrame(); expect(input.pressedWith('respawn', 'Shift')).toBe(false);
  });
  it('target view can be held together with flight keys and contact management has its own chord', () => {
    const { input, key } = setup();
    key('keydown', 'Comma'); key('keydown', 'KeyS');
    expect(input.isHeld('padlock')).toBe(true); expect(input.isHeld('pitchUp')).toBe(true);
    key('keyup', 'Comma'); expect(input.isHeld('padlock')).toBe(false);
    key('keydown', 'KeyE', { alt: true }); expect(input.consume('engagementPage')).toBe(true); expect(input.isHeld('yawRight')).toBe(false);
    key('keydown', 'ArrowRight'); expect(input.consume('panelNext')).toBe(true);
  });
  it('consumes all same-frame wingman command keys before returning to radar controls', () => {
    const { input, key } = setup(); key('keydown', 'Digit1'); key('keydown', 'Digit2'); key('keydown', 'Digit5');
    expect(takeWingmanCommand((action) => input.consume(action))).toBe('rejoin');
    expect(input.consume('radarMode')).toBe(false); expect(input.consume('targetNext')).toBe(false);
    expect(takeWingmanCommand((action) => input.consume(action))).toBeNull();
  });
  it('missile camera and inventory chords do not also fly the aircraft or open bays', () => {
    const { input, key } = setup();
    key('keydown', 'KeyT'); expect(input.consume('missileView')).toBe(true); key('keyup', 'KeyT');
    key('keydown', 'KeyT', { alt: true });
    expect(input.consume('nextMissileView')).toBe(true); expect(input.consume('missileView')).toBe(false); key('keyup', 'KeyT');
    key('keydown', 'KeyW', { alt: true });
    expect(input.consume('storesPage')).toBe(true); expect(input.isHeld('pitchDown')).toBe(false); key('keyup', 'KeyW');
    key('keydown', 'KeyJ', { alt: true });
    expect(input.consume('jettison')).toBe(true); expect(input.consume('bays')).toBe(false);
    key('keydown', 'KeyJ', { alt: true }, true); expect(input.consume('jettison')).toBe(false);
    key('keyup', 'KeyJ');
    key('keydown', 'KeyG', { alt: true }); expect(input.consume('groundMode')).toBe(true); expect(input.consume('gear')).toBe(false); key('keyup', 'KeyG');
    key('keydown', 'KeyR', { alt: true }); expect(input.consume('groundService')).toBe(true); expect(input.isHeld('throttleUp')).toBe(false); key('keyup', 'KeyR');
    key('keydown', 'Space'); expect(input.consume('dropBomb')).toBe(true);
    key('keydown', 'Space', {}, true); expect(input.consume('dropBomb')).toBe(false);
    key('keyup', 'Space'); key('keydown', 'KeyC', { alt: true });
    expect(input.consume('wingmanMenu')).toBe(true); expect(input.consume('autoDefense')).toBe(false); expect(input.isHeld('freeLook')).toBe(false);
  });
  it('Tab opens the tactical view without pointer lock and holding it does not toggle repeatedly', () => {
    const { input, key } = setup(); input.pointerLocked = false;
    expect(key('keydown', 'Tab').defaultPrevented).toBe(true);
    expect(input.consume('tacticalPage')).toBe(true);
    expect(input.consume('tacticalPage')).toBe(false);
    key('keydown', 'Tab', {}, true);
    expect(input.consume('tacticalPage')).toBe(false);
    key('keyup', 'Tab'); key('keydown', 'Tab');
    expect(input.consume('tacticalPage')).toBe(true);
  });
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
  it('a stick key held through a missile launch (⌘ tap) stays held: no gap until its next auto-repeat', () => {
    const { input, key } = setup();
    key('keydown', 'KeyS');
    key('keydown', 'MetaLeft', { meta: true });
    key('keyup', 'MetaLeft');
    expect(input.consume('fireMissile')).toBe(true);
    expect(input.isHeld('pitchUp')).toBe(true);
    key('keyup', 'KeyS');
    expect(input.isHeld('pitchUp')).toBe(false);
  });
  it('the free look held through a lock (⌘F) keeps looking until C is let go; F is not the throttle afterwards', () => {
    const { input, key } = setup();
    key('keydown', 'KeyC');
    key('keydown', 'MetaLeft', { meta: true });
    key('keydown', 'KeyF', { meta: true });
    expect(input.consume('lock')).toBe(true);
    // F's keyup is swallowed under ⌘ (or F is still down): ⌘ comes up first
    key('keyup', 'MetaLeft');
    expect(input.isHeld('freeLook')).toBe(true);
    expect(input.isHeld('throttleDown')).toBe(false);
    // F still down: its auto-repeat, now without ⌘, belongs to the chord
    key('keydown', 'KeyF', {}, true);
    expect(input.isHeld('throttleDown')).toBe(false);
    key('keyup', 'KeyF');
    key('keyup', 'KeyC');
    expect(input.isHeld('freeLook')).toBe(false);
    expect(input.consume('fireMissile')).toBe(false);
    key('keydown', 'KeyF');
    expect(input.isHeld('throttleDown')).toBe(true);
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
