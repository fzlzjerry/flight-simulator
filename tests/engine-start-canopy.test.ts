import { describe, expect, it } from 'vitest';
import { Aircraft } from '../src/sim/Aircraft';
import { trimGround } from '../src/sim/trim';
import { neutralCommand } from '../src/sim/control';
import { loadAircraftData } from './helpers/load';
import { trimmedAircraft, fly } from './helpers/sim';

const onRunway = (id = 'f16c') => {
  const ac = new Aircraft(loadAircraftData(id));
  trimGround(ac, { north: 150, east: 0, heading: 0, fuelFraction: 0.5, power: 0 });
  return ac;
};
const idle = { ...neutralCommand(), throttle: 0, gearDown: true, brakeL: 1, brakeR: 1 };

describe('engine start', () => {
  it('cold and dark: a start takes ~30 s to idle, lighting at ~20 %; shut down again it spools to a stop', () => {
    const ac = onRunway();
    for (const e of ac.engines) e.shutdown();
    fly(ac, 2, () => idle);
    expect(ac.engines[0].thrust).toBe(0);
    expect(ac.engines[0].start(true)).toBe(true);
    expect(ac.engines[0].start(true)).toBe(false);
    let lit = -1, runningAt = -1;
    fly(ac, 40, () => idle, (t) => { if (lit < 0 && ac.engines[0].thrust > 0) lit = t; if (runningAt < 0 && ac.engines[0].running) runningAt = t; });
    expect(lit).toBeGreaterThan(4); expect(lit).toBeLessThan(10);
    expect(runningAt).toBeGreaterThan(28); expect(runningAt).toBeLessThan(32);
    expect(ac.engines[0].fuelFlow).toBeGreaterThan(0);
    ac.engines[0].shutdown();
    fly(ac, 2, () => idle);
    expect(ac.engines[0].thrust).toBe(0);
    expect(ac.engines[0].start(false)).toBe(false);
  });
  it('an airstart of a windmilling engine is quicker', () => {
    const { ac, cmd } = trimmedAircraft('f16c', { alt: 4000, V: 220 });
    ac.engines[0].shutdown();
    fly(ac, 1, () => cmd);
    ac.engines[0].start(true);
    let at = -1;
    fly(ac, 20, () => cmd, (t) => { if (at < 0 && ac.engines[0].running) at = t; });
    expect(at).toBeGreaterThan(10); expect(at).toBeLessThan(14);
  });
});

describe('canopy', () => {
  it('opens at a standstill on the ground over ~4 s; taxiing or flying closes it; an ejection jettisons it', () => {
    const ac = onRunway();
    ac.canopyOpen = true;
    fly(ac, 2, () => idle);
    expect(ac.canopy).toBeGreaterThan(0.45); expect(ac.canopy).toBeLessThan(0.55);
    fly(ac, 3, () => idle);
    expect(ac.canopy).toBe(1);
    // rolling: it closes
    fly(ac, 25, () => ({ ...idle, throttle: 0.9, brakeL: 0, brakeR: 0 }));
    expect(ac.canopy).toBe(0);
    const { ac: air, cmd } = trimmedAircraft('f16c', { alt: 3000, V: 200 });
    air.canopyOpen = true; fly(air, 2, () => cmd);
    expect(air.canopy).toBe(0); expect(air.canopyOpen).toBe(false);
    air.canopyJettisoned = true; fly(air, 0.1, () => cmd);
    expect(air.canopy).toBe(1);
  });
});
