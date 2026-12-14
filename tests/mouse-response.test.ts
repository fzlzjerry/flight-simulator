import { describe, expect, it } from 'vitest';
import { AimState, zoomAimScale } from '../src/control/AimState';
import { Instructor } from '../src/control/Instructor';
import { MouseAimMixer } from '../src/control/MouseAimMixer';
import { DEG, RAD, wrapPi } from '../src/sim/units';
import { allAircraftIds } from './helpers/load';
import { DT, trimmedAircraft } from './helpers/sim';

const keys = { pitch: null, roll: null, yaw: null };

function track(id: string, frames: number[], motion: 'wave' | 'jitter' | 'step' | 'turn', stabilized = true) {
  const { ac, cmd: trim } = trimmedAircraft(id, { alt: 4000, V: 230 });
  const cmd = { ...trim, pitchByInstructor: true };
  ac.freezeFuel = true;
  const aim = new AimState(), mixer = new MouseAimMixer(aim, new Instructor());
  mixer.stabilized = stabilized;
  const pitch = ac.obs.pitch;
  aim.reset(0, pitch);
  let err = 0, samples = 0, rollChange = 0, peakBank = 0, elapsed = 0;
  for (let frame = 0; elapsed < 7 * 240; frame++) {
    const steps = frames[frame % frames.length];
    const t = (elapsed + steps) * DT;
    const s = Math.min(3, Math.max(0, t - 0.5));
    if (motion === 'wave') {
      const wave = Math.sin(s * 2 * Math.PI / 3);
      aim.yaw = 3 * DEG * wave;
      aim.pitch = pitch + 1.7 * DEG * wave;
    } else if (motion === 'jitter') aim.yaw = t > 0.5 && t < 3.5 ? Math.round(Math.sin(t * 30)) * 0.13 * DEG : 0;
    else if (motion === 'step') aim.yaw = t >= 0.5 ? 2 * DEG : 0;
    else aim.yaw = 11 * s * DEG;
    mixer.frame(keys, ac, steps * DT);
    for (let i = 0; i < steps; i++) {
      const last = cmd.roll;
      mixer.command(keys, ac, DT, true, cmd);
      ac.step(DT, cmd);
      elapsed++;
      rollChange += Math.abs(cmd.roll - last);
      peakBank = Math.max(peakBank, Math.abs(ac.obs.roll) * RAD);
      if (elapsed * DT > 0.5 && elapsed * DT < 3.5) {
        err += wrapPi(ac.obs.heading - aim.yaw) ** 2 + (ac.obs.pitch - aim.pitch) ** 2;
        samples++;
      }
    }
  }
  return { rms: RAD * Math.sqrt(err / samples), rollChange, peakBank, heading: wrapPi(ac.obs.heading) * RAD };
}

describe('mouse steering with 240 Hz aircraft physics', () => {
  it.each(allAircraftIds())('%s tracks fine, reversing input across north regardless of frame timing', (id) => {
    const direct = track(id, [4], 'wave', false);
    const stable = [[8], [4], [2], [3, 7, 2, 1, 8, 3]].map(schedule => track(id, schedule, 'wave'));
    for (const run of stable) {
      expect(run.rms).toBeLessThan(direct.rms);
      expect(Math.abs(run.rms - stable[1].rms)).toBeLessThan(0.1);
      expect(Math.abs(run.heading)).toBeLessThan(0.2);
    }
  });

  it('attenuates tiny reversals without slowing deliberate turns or amplifying a single-frame step', () => {
    expect(track('f16c', [4], 'jitter').rollChange).toBeLessThan(track('f16c', [4], 'jitter', false).rollChange / 2);
    expect(track('f16c', [4], 'turn').heading).toBeCloseTo(33, 0);
    expect(track('f16c', [8], 'step').peakBank).toBeCloseTo(track('f16c', [2], 'step').peakBank, 1);
  });

  it('keeps angular travel proportional to the visible width while zooming in', () => {
    expect(zoomAimScale(65, 65)).toBe(1);
    expect(zoomAimScale(85, 65)).toBe(1);
    expect(zoomAimScale(26, 65)).toBeCloseTo(0.362, 2);
    expect(zoomAimScale(45, 65)).toBeGreaterThan(zoomAimScale(26, 65));
  });
});
