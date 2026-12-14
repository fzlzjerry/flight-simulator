import { afterEach, describe, expect, it, vi } from 'vitest';
import { FlightStick } from '../src/input/FlightStick';
import { GamepadInput, captureAxis } from '../src/input/Gamepad';
import { CONTROLS, type Action } from '../src/input/bindings';
import { InputManager } from '../src/input/InputManager';
import { bindAxis, findDuplicateAxes, loadUserControls, resetUserControls, updateUserControls } from '../src/input/userControls';
import { neutralCommand } from '../src/sim/control';
import { DT } from './helpers/sim';

const centered = { pitch: null, roll: null, yaw: null };
const held = (...actions: Action[]) => ({ isHeld: (a: Action) => actions.includes(a) });

describe('flight-stick handover', () => {
  it('ramps from the applied stick at the physics rate, not the render rate', () => {
    const release = 64;
    const sample = (fps: number) => {
      const stick = new FlightStick(), cmd = { ...neutralCommand(), pitch: 0.45 };
      const trace: number[] = [];
      for (let i = 0; i < 120; i++) {
        if (i % (240 / fps) === 0) stick.sample(i < release ? held('pitchUp') : held(), centered, false);
        cmd.pitch = stick.step(cmd, DT, { x: 0, y: 0 }).pitch!;
        trace.push(cmd.pitch);
      }
      return trace;
    };
    const trace = sample(30);
    expect(sample(120)).toEqual(trace);
    const step = DT / CONTROLS.keyboard.rampTime;
    expect(trace[0]).toBeCloseTo(0.45 + step);
    expect(trace[release - 1]).toBe(1);
    expect(trace[release]).toBeCloseTo(1 - step);
    expect(trace[119]).toBe(0);
  });

  it('passes analogue input through, returns smoothly from a key, and lets the instructor resume a free axis', () => {
    const stick = new FlightStick(), cmd = neutralCommand();
    const pad = { ...centered, roll: -0.75, yaw: 0.2 };
    stick.sample(held(), pad, false);
    expect(stick.step(cmd, DT)).toEqual(pad);
    cmd.roll = -0.75;
    stick.sample(held('rollRight'), pad, false);
    cmd.roll = stick.step(cmd, 0.2).roll!;
    expect(cmd.roll).toBeGreaterThan(0);
    stick.sample(held(), pad, false);
    expect(stick.step(cmd, DT).roll).toBeGreaterThan(0);
    stick.sample(held('pitchDown'), { ...centered, pitch: -1 }, true);
    expect(stick.step(cmd, DT)).toEqual(centered);
    stick.reset();
    expect(stick.step(cmd, DT, { x: 0, y: 0 }).roll).toBe(0);
  });
});

describe('toe brake travel', () => {
  afterEach(() => { resetUserControls('all'); vi.unstubAllGlobals(); });

  it('reads each pedal from its released end, survives reload and drops disconnected input', async () => {
    const pad = { connected: true, id: 'Pedals', index: 0, axes: [1, 0], buttons: [] };
    let tick!: () => void, stored = '';
    vi.stubGlobal('window', new EventTarget());
    vi.stubGlobal('document', new EventTarget());
    vi.stubGlobal('navigator', { getGamepads: () => [pad] });
    vi.stubGlobal('localStorage', { getItem: () => stored, setItem: (_: string, v: string) => { stored = v; } });
    vi.stubGlobal('requestAnimationFrame', (f: () => void) => { tick = f; });
    const input = new InputManager(new EventTarget() as HTMLElement), device = new GamepadInput();
    const capture = async (axis: number, role: 'brakeL' | 'brakeR', pressed: number) => {
      const binding = captureAxis(new AbortController().signal, 1000, role);
      const rest = pad.axes[axis];
      pad.axes[axis] = pressed; tick();
      bindAxis(role, (await binding)!);
      pad.axes[axis] = rest;
    };
    await capture(0, 'brakeL', -1);
    await capture(1, 'brakeR', 1);
    updateUserControls({ gamepad: { deadzone: 0.1, axisConfig: { brakeR: { expo: 1 } } } });
    loadUserControls();
    device.poll(input);
    expect(device.axes).toMatchObject({ brakeL: 0, brakeR: 0 });
    expect(findDuplicateAxes(CONTROLS)).toEqual([]);
    expect(device.axes).toMatchObject({ roll: null, pitch: null });
    pad.axes = [-1, 0.55];
    device.poll(input);
    expect(device.axes.brakeL).toBe(1);
    expect(device.axes.brakeR).toBeCloseTo(0.125);
    expect(device.axes).toMatchObject({ roll: null, pitch: null });
    pad.connected = false;
    device.poll(input);
    expect(device.axes).toMatchObject({ brakeL: null, brakeR: null });
  });
});
