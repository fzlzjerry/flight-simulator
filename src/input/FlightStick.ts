import type { KeyAxes } from '../control/MouseAimMixer';
import type { PilotCommand } from '../sim/control';
import { clamp } from '../sim/units';
import { CONTROLS } from './bindings';
import { shapeAxis } from './Gamepad';
import type { InputManager } from './InputManager';

const axes = ['pitch', 'roll', 'yaw'] as const;
const direction = (negative: boolean, positive: boolean) => negative || positive ? Number(positive) - Number(negative) : null;

export class FlightStick {
  readonly target: KeyAxes = { pitch: null, roll: null, yaw: null };
  private readonly keys: KeyAxes = { pitch: null, roll: null, yaw: null };
  private readonly output: KeyAxes = { pitch: null, roll: null, yaw: null };
  private readonly returning = { pitch: false, roll: false, yaw: false };

  reset(): void {
    for (const axis of axes) {
      this.target[axis] = this.keys[axis] = this.output[axis] = null;
      this.returning[axis] = false;
    }
  }

  sample(input: Pick<InputManager, 'axisKey'> | Pick<InputManager, 'isHeld'>, pad: KeyAxes, pitchLatch: boolean): void {
    const key = (action: Parameters<InputManager['axisKey']>[0]) => 'axisKey' in input ? input.axisKey(action) : input.isHeld(action);
    this.keys.pitch = direction(key('pitchDown'), key('pitchUp'));
    this.keys.roll = direction(key('rollLeft'), key('rollRight'));
    this.keys.yaw = direction(key('yawLeft'), key('yawRight'));
    for (const axis of axes) this.target[axis] = this.keys[axis] ?? pad[axis];
    if (pitchLatch) {
      this.keys.pitch = this.target.pitch = null;
      this.returning.pitch = false;
    }
  }

  step(previous: PilotCommand, dt: number, mouse?: { x: number; y: number }): KeyAxes {
    const maxStep = dt / Math.max(CONTROLS.keyboard.rampTime, 1e-3);
    const { joystickDeadzone, joystickExpo } = CONTROLS.mouse;
    for (const axis of axes) {
      let target = this.target[axis];
      if (target === null && mouse) {
        const value = axis === 'pitch' ? -mouse.y : axis === 'roll' ? mouse.x : 0;
        target = shapeAxis(value, joystickDeadzone, joystickExpo) ?? 0;
      }
      const held = this.keys[axis] !== null;
      if (target !== null && (held || this.returning[axis])) {
        const delta = target - previous[axis];
        this.output[axis] = previous[axis] + clamp(delta, -maxStep, maxStep);
        this.returning[axis] = held || Math.abs(delta) > maxStep;
      } else {
        this.output[axis] = target;
        this.returning[axis] = false;
      }
    }
    return this.output;
  }
}
