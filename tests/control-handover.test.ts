import { describe, expect, it } from 'vitest';
import { AimState } from '../src/control/AimState';
import { Instructor } from '../src/control/Instructor';
import { MouseAimMixer, type KeyAxes } from '../src/control/MouseAimMixer';
import { Vec3 } from '../src/sim/math/vec3';
import { DEG, RAD, clamp, wrapPi } from '../src/sim/units';
import { allAircraftIds } from './helpers/load';
import { DT, trimmedAircraft } from './helpers/sim';

function setup(id: string, flight = { alt: 4000, V: 230 }) {
  const { ac, cmd } = trimmedAircraft(id, flight);
  const aim = new AimState(), instructor = new Instructor(), mixer = new MouseAimMixer(aim, instructor);
  aim.reset(ac.obs.heading, ac.obs.pitch);
  const keys: KeyAxes = { pitch: null, roll: null, yaw: null };
  return { ac, cmd: { ...cmd, pitchByInstructor: true }, aim, instructor, mixer, keys };
}

function pull(id: string, schedule: number[], options: { flight?: { alt: number; V: number }; yaw?: boolean; stabilized?: boolean } = {}) {
  const { ac, cmd, aim, mixer, keys } = setup(id, options.flight);
  mixer.stabilized = options.stabilized ?? true;
  let elapsed = 0, offset = 0, jump = 0, pitchAtRelease = 0, peakPitch = 0;
  for (let frame = 0; elapsed < 3 * 240; frame++) {
    const steps = schedule[frame % schedule.length];
    const holding = elapsed >= 120 && elapsed < 360;
    keys.pitch = holding ? Math.min(1, cmd.pitch + steps * DT / 0.18) : null;
    keys.yaw = options.yaw && elapsed >= 120 && elapsed < 432 ? Math.min(1, cmd.yaw + steps * DT / 0.18) : null;
    mixer.frame(keys, ac, steps * DT);
    for (let i = 0; i < steps; i++) {
      const last = aim.pitch;
      mixer.command(keys, ac, DT, true, cmd);
      if (elapsed === 360) pitchAtRelease = ac.obs.pitch * RAD;
      if (elapsed >= 360 && elapsed < 420) jump = Math.max(jump, Math.abs(aim.pitch - last) * RAD);
      ac.step(DT, cmd);
      peakPitch = Math.max(peakPitch, ac.obs.pitch * RAD);
      if (holding) offset = Math.max(offset, Math.abs(ac.obs.pitch - aim.pitch) * RAD);
      elapsed++;
    }
  }
  return { pitchAtRelease, peakPitch, pitch: ac.obs.pitch * RAD, aim: aim.pitch * RAD, jump, offset };
}

describe('manual handover in Mouse Aim', () => {
  it.each(allAircraftIds())('%s carries the nose and unloads a one-second pull consistently across display rates', (id) => {
    const reference = pull(id, [1]);
    for (const schedule of [[8], [4], [2], [3, 7, 2, 1, 8, 3]]) {
      const run = pull(id, schedule);
      expect(run.offset).toBeLessThan(0.25);
      expect(run.jump).toBeLessThan(0.5);
      expect(run.pitchAtRelease).toBeGreaterThan(12);
      expect(Math.abs(run.pitchAtRelease - reference.pitchAtRelease)).toBeLessThan(0.1);
      expect(Math.abs(run.pitch - reference.pitch)).toBeLessThan(0.15);
      expect(Math.abs(run.aim - reference.aim)).toBeLessThan(0.15);
    }
  });

  it('eases the view without prolonging a slow-speed pull while the pilot keeps yawing', () => {
    const options = { flight: { alt: 1100, V: 135 }, yaw: true };
    const direct = pull('j20', [1], { ...options, stabilized: false });
    const smooth = pull('j20', [1], options);
    expect(smooth.jump).toBeLessThan(0.5);
    expect(smooth.peakPitch).toBeCloseTo(direct.peakPitch, 1);
    expect(smooth.pitch).toBeCloseTo(direct.pitch, 1);
    expect(smooth.aim).toBeCloseTo(direct.aim, 1);
  });

  it.each(['pitch', 'roll', 'yaw'] as const)('applies a ramped %s takeover through the frame, but direct mode responds immediately', axis => {
    for (const stabilized of [true, false]) {
      const { ac, cmd, mixer, keys } = setup('f16c');
      mixer.stabilized = stabilized;
      const ramp = 8 * DT / 0.18;
      for (const direction of [1, -1]) {
        const start = cmd[axis], end = start + direction * ramp;
        keys[axis] = end;
        mixer.frame(keys, ac, 8 * DT);
        for (let i = 0; i < 8; i++) {
          const last = cmd[axis];
          mixer.command(keys, ac, DT, true, cmd);
          if (stabilized) expect(Math.abs(cmd[axis] - last)).toBeLessThan(0.03);
          else expect(cmd[axis]).toBeCloseTo(end);
          ac.step(DT, cmd);
        }
        expect(cmd[axis]).toBeCloseTo(end);
      }
    }
  });

  it('takes over from the current autopilot stick, not from centre', () => {
    const { ac, cmd, instructor, mixer, keys } = setup('su27');
    mixer.reset();
    instructor.reset({ pitch: 0.6, roll: -0.4, yaw: 0 });
    keys.pitch = 0.6 + 8 * DT / 0.18;
    keys.roll = -0.4 - 8 * DT / 0.18;
    mixer.frame(keys, ac, 8 * DT);
    mixer.command(keys, ac, DT, true, cmd);
    expect(Math.abs(cmd.pitch - 0.6)).toBeLessThan(0.04);
    expect(Math.abs(cmd.roll + 0.4)).toBeLessThan(0.04);
  });

  it('keeps the final yaw input through release, including an existing mouse offset', () => {
    const { ac, cmd, aim, mixer, keys } = setup('f22a');
    aim.yaw += DEG;
    keys.yaw = 1;
    const offset = () => Math.acos(clamp(aim.direction().dot(new Vec3(
      Math.cos(ac.obs.pitch) * Math.cos(ac.obs.heading),
      Math.cos(ac.obs.pitch) * Math.sin(ac.obs.heading),
      -Math.sin(ac.obs.pitch),
    )), -1, 1));
    const initial = offset();
    for (let i = 0; i < 12; i++) {
      mixer.frame(keys, ac, 8 * DT);
      for (let j = 0; j < 8; j++) {
        mixer.command(keys, ac, DT, true, cmd);
        ac.step(DT, cmd);
      }
    }
    keys.yaw = null;
    mixer.frame(keys, ac, 8 * DT);
    mixer.command(keys, ac, DT, true, cmd);
    expect(Math.abs(offset() - initial) * RAD).toBeLessThan(0.01);
  });
});

describe('mouse and key steering through vertical flight', () => {
  it('preserves the last heading at the exact vertical', () => {
    const aim = new AimState();
    aim.reset(68 * DEG, 89 * DEG);
    aim.pointAt(new Vec3(0, 0, -1));
    expect(aim.yaw * RAD).toBeCloseTo(68);
  });

  it.each([1, -1])('splits a diagonal movement across the pole independently of event batching (%s)', sign => {
    const move = (steps: number) => {
      const aim = new AimState();
      aim.reset(40 * DEG, sign * 89 * DEG);
      for (let i = 0; i < steps; i++) aim.applyMouse(12 / steps, -sign * 4 / steps, DEG, false);
      return wrapPi(aim.yaw) * RAD;
    };
    expect(move(1)).toBeCloseTo(34);
    expect(move(1)).toBeCloseTo(move(30));
  });
});
