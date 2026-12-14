import { afterEach, expect, it, vi } from 'vitest';
import { InputManager } from '../src/input/InputManager';
import { bindKey, resetUserControls } from '../src/input/userControls';

afterEach(() => { resetUserControls('all'); vi.unstubAllGlobals(); });

function setup() {
  const target = new EventTarget();
  vi.stubGlobal('window', target);
  vi.stubGlobal('document', new EventTarget());
  vi.stubGlobal('HTMLInputElement', class {});
  vi.stubGlobal('HTMLSelectElement', class {});
  vi.stubGlobal('HTMLTextAreaElement', class {});
  const canvas = new EventTarget();
  const input = new InputManager(canvas as HTMLElement);
  input.pointerLocked = true;
  const key = (code: string, type: string) => {
    const event = Object.assign(new Event(type, { cancelable: true }), { code, metaKey: false, altKey: false, shiftKey: false, ctrlKey: false });
    target.dispatchEvent(event);
    return event.defaultPrevented;
  };
  const move = (movementX: number, movementY: number) => canvas.dispatchEvent(Object.assign(new Event('mousemove'), { movementX, movementY }));
  const press = (code: string) => {
    const prevented = key(code, 'keydown');
    key(code, 'keyup');
    return prevented;
  };
  return { input, key, move, press };
}

it('resumes through the configured menu shortcut without intercepting chat, forms or browser navigation', () => {
  const { input, press } = setup();
  expect(press('KeyM')).toBe(true);
  expect(input.consume('menu')).toBe(true);
  input.setContext('menu');
  expect(press('KeyM')).toBe(true);
  expect(input.consume('menu')).toBe(true);
  bindKey('menu', 1, 'KeyY');
  input.rebuild();
  expect(press('KeyM')).toBe(false);
  expect(press('KeyY')).toBe(true);
  expect(input.consume('menu')).toBe(true);
  expect(press('Escape')).toBe(true);
  expect(input.consume('menu')).toBe(true);
  for (const code of ['Tab', 'Space', 'Enter', 'ArrowDown', 'KeyW']) expect(press(code)).toBe(false);
  vi.stubGlobal('HTMLInputElement', EventTarget);
  expect(press('KeyY')).toBe(false);
  vi.stubGlobal('HTMLInputElement', class {});
  input.setContext('chat');
  expect(press('KeyY')).toBe(false);
  expect(input.consume('menu')).toBe(false);
});

it('keeps held-look motion separate even when the key is released between frames', () => {
  const { input, key, move } = setup();
  move(3, -5);
  key('KeyC', 'keydown');
  move(140, 6);
  key('KeyC', 'keyup');
  move(-6, 4);
  expect(input.takeFlightMouse()).toEqual([-3, -1, 140, 6]);
  expect(input.takeFlightMouse()).toEqual([0, 0, 0, 0]);
  key('KeyC', 'keydown');
  move(4, 2);
  expect(input.takeMouse()).toEqual([4, 2]);
  move(-120, 1);
  input.release();
  expect(input.takeFlightMouse()).toEqual([0, 0, 0, 0]);
});

it('retains a short tap for just one stick update without latching held controls', () => {
  const { input, press, key } = setup();
  press('KeyA');
  expect(input.isHeld('rollLeft')).toBe(false);
  expect(input.axisKey('rollLeft')).toBe(true);
  input.endFrame();
  expect(input.axisKey('rollLeft')).toBe(false);
  key('KeyW', 'keydown');
  expect(input.axisKey('pitchDown')).toBe(true);
  input.endFrame();
  expect(input.axisKey('pitchDown')).toBe(true);
  key('KeyW', 'keyup');
  expect(input.axisKey('pitchDown')).toBe(false);
});
