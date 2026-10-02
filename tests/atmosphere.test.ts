import { describe, expect, it } from 'vitest';
import { isa, casFromImpactPressure, impactPressure, gravity, gravityPotential } from '../src/sim/atmosphere';
import { R_EARTH } from '../src/sim/units';

const geometricFromGeopotential = (H: number) => (R_EARTH * H) / (R_EARTH - H);

describe('ISA', () => {
  it('sea level', () => {
    const a = isa(0);
    expect(a.T).toBeCloseTo(288.15, 6);
    expect(a.P).toBeCloseTo(101325, 3);
    expect(a.rho).toBeCloseTo(1.225, 4);
    expect(a.a).toBeCloseTo(340.294, 2);
  });

  it('5 km geometric (US Std Atm 1976 table)', () => {
    const a = isa(5000);
    expect(a.T).toBeCloseTo(255.676, 2);
    expect(a.P / 54048.3).toBeCloseTo(1, 4);
    expect(a.rho / 0.736429).toBeCloseTo(1, 4);
  });

  it('tropopause (11 km geopotential)', () => {
    const a = isa(geometricFromGeopotential(11000));
    expect(a.T).toBeCloseTo(216.65, 6);
    expect(a.P / 22632.06).toBeCloseTo(1, 5);
    expect(a.rho / 0.363918).toBeCloseTo(1, 5);
  });

  it('20 km geopotential', () => {
    const a = isa(geometricFromGeopotential(20000));
    expect(a.T).toBeCloseTo(216.65, 6);
    expect(a.P / 5474.889).toBeCloseTo(1, 5);
    expect(a.rho / 0.0880349).toBeCloseTo(1, 4);
  });

  it('dynamic pressure falls with altitude at constant TAS', () => {
    let prev = Infinity;
    for (let h = 0; h <= 20000; h += 1000) {
      const q = 0.5 * isa(h).rho * 250 * 250;
      expect(q).toBeLessThan(prev);
      prev = q;
    }
  });

  it('CAS equals TAS at sea level (sub- and supersonic)', () => {
    const a = isa(0);
    for (const M of [0.3, 0.8, 1.2, 1.8]) {
      const cas = casFromImpactPressure(impactPressure(M, a.P));
      expect(cas / (M * a.a)).toBeCloseTo(1, 6);
    }
  });

  it('gravity potential is consistent with gravity (dΦ/dh = g)', () => {
    for (const h of [0, 5000, 15000]) {
      const dh = 0.5;
      const dPhi = (gravityPotential(h + dh) - gravityPotential(h - dh)) / (2 * dh);
      expect(dPhi / gravity(h)).toBeCloseTo(1, 8);
    }
  });
});
