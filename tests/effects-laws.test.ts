import { describe, expect, it } from 'vitest';
import { contrailStrength, humidityAt, plumeParams, tipVortex, tipVortexLifetime, vapourCone, wingVapour } from '../src/render/effects/laws';

/** The visual-effect laws must follow the physical trends (they are approximations, but never backwards). */
describe('visual effect laws', () => {
  it('afterburner plume: no flame dry; brighter/longer with AB; longer at altitude; wider diamond spacing with Mach', () => {
    const dry = plumeParams(0, 50, 1, 0.5, 0.5, 0.6);
    expect(dry.flame).toBe(0);
    const ab = plumeParams(1, 100, 1, 0.5, 0.5, 1);
    expect(ab.flame).toBeGreaterThan(plumeParams(0.5, 75, 1, 0.5, 0.5, 0.8).flame);
    expect(plumeParams(1, 100, 0.2, 0.5, 0.5, 1).length).toBeGreaterThan(ab.length);
    expect(plumeParams(1, 100, 1, 1.6, 0.5, 1).spacing).toBeGreaterThan(ab.spacing);
    // spacing of order one to a few exit diameters at subsonic speeds
    expect(ab.spacing / (2 * ab.rExit)).toBeGreaterThan(0.8);
    expect(ab.spacing / (2 * ab.rExit)).toBeLessThan(3.5);
  });
  it('humidity falls with altitude and vanishes in the stratosphere', () => {
    expect(humidityAt(0.7, 0)).toBeCloseTo(0.7);
    expect(humidityAt(0.7, 6000)).toBeLessThan(humidityAt(0.7, 1000));
    expect(humidityAt(0.7, 14000)).toBe(0);
  });
  it('wing vapour grows with α, q̄ and humidity; none in dry air or supersonic', () => {
    expect(wingVapour(15, 20000, 0.8, 0.6)).toBeGreaterThan(wingVapour(8, 20000, 0.8, 0.6));
    expect(wingVapour(15, 25000, 0.8, 0.6)).toBeGreaterThan(wingVapour(15, 10000, 0.8, 0.6));
    expect(wingVapour(15, 20000, 0.9, 0.6)).toBeGreaterThan(wingVapour(15, 20000, 0.5, 0.6));
    expect(wingVapour(15, 20000, 0, 0.6)).toBe(0);
    expect(wingVapour(15, 20000, 0.8, 1.4)).toBe(0);
  });
  it('vapour cone only in the transonic band', () => {
    expect(vapourCone(0.7, 0.8, 50000)).toBe(0);
    expect(vapourCone(0.96, 0.8, 50000)).toBeGreaterThan(0.5);
    expect(vapourCone(1.2, 0.8, 50000)).toBe(0);
  });
  it('tip vortices grow with load factor, q̄ and humidity', () => {
    expect(tipVortex(7, 20000, 0.8)).toBeGreaterThan(tipVortex(4, 20000, 0.8));
    expect(tipVortex(7, 20000, 0.8)).toBeGreaterThan(tipVortex(7, 8000, 0.8));
    expect(tipVortex(7, 20000, 0.8)).toBeGreaterThan(tipVortex(7, 20000, 0.4));
    expect(tipVortex(1, 20000, 0.8)).toBe(0);
  });
  it('engine contrails require cold high air, moisture and a running engine above low power', () => {
    const high = contrailStrength(11000, 216.65, 60, 0.7, true);
    expect(high).toBeGreaterThan(0.8);
    expect(contrailStrength(1000, 281, 100, 1, true)).toBe(0);
    expect(contrailStrength(11000, 250, 100, 1, true)).toBe(0);
    expect(contrailStrength(11000, 216, 20, 1, true)).toBe(0);
    expect(contrailStrength(11000, 216, 100, 0, true)).toBe(0);
    expect(contrailStrength(11000, 216, 100, 1, false)).toBe(0);
    expect(contrailStrength(11000, 216, 40, 0.7, true)).toBeLessThan(high);
  });
  it('dense wingtip condensation has a longer but bounded visual lifetime', () => {
    expect(tipVortexLifetime(1)).toBeGreaterThan(tipVortexLifetime(0.1));
    expect(tipVortexLifetime(100)).toBe(tipVortexLifetime(1));
  });
});
