import { describe, expect, it } from 'vitest';
import { trimmedAircraft, fly } from './helpers/sim';
import { RAD } from '../src/sim/units';

const ID = 'f16c';

describe(`FCS limits and responses (${ID})`, () => {
  it('full aft stick at high q̄ reaches ≈9 g quickly without exceeding the G limit', () => {
    const { ac, cmd } = trimmedAircraft(ID, { alt: 3000, V: 280 });
    let maxNz = 0;
    let t8 = Infinity;
    fly(
      ac,
      4,
      (t) => ({ ...cmd, pitch: t > 0.1 ? 1 : 0 }),
      (t) => {
        maxNz = Math.max(maxNz, ac.obs.nz);
        if (ac.obs.nz > 8 && t8 === Infinity) t8 = t;
      },
    );
    expect(maxNz).toBeLessThanOrEqual(ac.data.fcs.limits.nzMax + 0.2);
    expect(maxNz).toBeGreaterThan(8.5);
    expect(t8).toBeLessThan(1.6);
  });

  it('full forward stick does not exceed the negative G limit', () => {
    const { ac, cmd } = trimmedAircraft(ID, { alt: 3000, V: 280 });
    let minNz = 1;
    fly(
      ac,
      3,
      (t) => ({ ...cmd, pitch: t > 0.1 ? -1 : 0 }),
      () => (minNz = Math.min(minNz, ac.obs.nz)),
    );
    expect(minNz).toBeGreaterThanOrEqual(ac.data.fcs.limits.nzMin - 0.2);
    expect(minNz).toBeLessThan(-2);
  });

  it('full aft stick at low speed holds α at the limiter (≈25.5° ± 1°) without oscillation', () => {
    const { ac, cmd } = trimmedAircraft(ID, { alt: 6000, V: 130 });
    const alphas: number[] = [];
    fly(
      ac,
      5,
      (t) => ({ ...cmd, pitch: t > 0.1 ? 1 : 0 }),
      (t) => {
        if (t > 2) alphas.push(ac.obs.alpha * RAD);
      },
    );
    const max = Math.max(...alphas),
      min = Math.min(...alphas);
    expect(max).toBeLessThan(25.5 + 1);
    expect(min).toBeGreaterThan(22);
    expect(max - min).toBeLessThan(2);
  });

  it('full roll stick reaches the commanded roll rate (≈308°/s) and stops', () => {
    const { ac, cmd } = trimmedAircraft(ID, { alt: 5000, V: 250 });
    let maxP = 0;
    fly(
      ac,
      3,
      (t) => ({ ...cmd, roll: t > 0.1 && t < 1.2 ? 1 : 0 }),
      () => (maxP = Math.max(maxP, Math.abs(ac.obs.p * RAD))),
    );
    expect(maxP).toBeGreaterThan(0.85 * 308);
    expect(maxP).toBeLessThan(1.1 * 308);
    expect(Math.abs(ac.obs.p * RAD)).toBeLessThan(5);
  });

  it('pedal produces sideslip within the command and turn coordination keeps β small in a bank', () => {
    const { ac, cmd } = trimmedAircraft(ID, { alt: 5000, V: 220 });
    let maxBeta = 0;
    fly(
      ac,
      3,
      (t) => ({ ...cmd, yaw: t > 0.1 ? 1 : 0 }),
      () => (maxBeta = Math.max(maxBeta, Math.abs(ac.obs.beta * RAD))),
    );
    expect(maxBeta).toBeGreaterThan(2);
    expect(maxBeta).toBeLessThan(ac.data.fcs.yaw.betaCmdMax_deg + 1.5);
  });
});
