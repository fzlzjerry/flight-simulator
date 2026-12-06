import { describe, expect, it } from 'vitest';
import { Aircraft } from '../src/sim/Aircraft';
import { AeroModel, newCoefficients } from '../src/sim/aero/AeroModel';
import { stallAlpha, staticPoint, thrustRequired } from '../src/sim/analysis/performance';
import { isa } from '../src/sim/atmosphere';
import { loadAircraftData } from './helpers/load';
import { trimmedAircraft, fly } from './helpers/sim';
import { DEG, RAD, smoothstep } from '../src/sim/units';
import { neutralCommand } from '../src/sim/control';
import { Simulation } from '../src/sim/Simulation';

const data = loadAircraftData('f16c');

it('out-of-table sideslip retains smooth mirror-symmetric differential control; reversed flow does not', () => {
  const aero = new AeroModel(loadAircraftData('f22a').aero), i = aero.index('ail_d_deg');
  const authority = (a: number, b: number) => {
    aero.vars[i] = -10; const left = aero.evaluate(a * DEG, b * DEG, newCoefficients()).Cl;
    aero.vars[i] = 10; return aero.evaluate(a * DEG, b * DEG, newCoefficients()).Cl - left;
  };
  const edge = authority(8, 30);
  for (const beta of [35, 40]) {
    const retained = authority(8, beta) / edge;
    expect(retained).toBeGreaterThan(0.45); expect(retained).toBeLessThan(1);
    expect(authority(8, -beta)).toBeCloseTo(authority(8, beta), 8);
    expect(authority(180, beta)).toBeCloseTo(0, 10);
  }
});

it('ground effect reduces induced drag and increases lift only within the configured height band', () => {
  const m = new AeroModel(data.aero), hi = m.index('hagl_b');
  m.vars[hi] = 0.15; m.vars[m.index('mach')] = 0.4;
  const near = m.evaluate(8 * DEG, 0, newCoefficients());
  const free = m.evaluate(8 * DEG, 0, newCoefficients(), { freeAir: true });
  expect(near.CL).toBeGreaterThan(free.CL); expect(near.CD).toBeLessThan(free.CD);
  m.vars[hi] = 0;
  const atSurface = m.evaluate(8 * DEG, 0, newCoefficients());
  expect(free.CD - near.CD).toBeLessThan(0.2 * (free.CD - atSurface.CD));
  m.vars[hi] = 1.21; expect(m.evaluate(8 * DEG, 0, newCoefficients())).toEqual(free);
});

/** Raw aero model evaluation at fixed controls (δh = 0, LEF 0) */
function coeffs(mach: number, alphaDeg: number, betaDeg = 0) {
  const aero = new AeroModel(data.aero);
  for (const n of aero.inputNames) aero.vars[aero.index(n)] = 0;
  aero.vars[aero.index('mach')] = mach;
  return aero.evaluate(alphaDeg * DEG, betaDeg * DEG, newCoefficients());
}

describe('aerodynamic phenomena (F-16)', () => {
  it('stall: trimmed CL peaks (≈35°) and falls beyond', () => {
    const ac = new Aircraft(data);
    const s = stallAlpha(ac, 3000, 0.3);
    const V = 0.3 * isa(3000).a;
    const post = staticPoint(ac, 3000, V, 55 * DEG, 0);
    expect(s.alpha * RAD).toBeGreaterThan(30);
    expect(s.alpha * RAD).toBeLessThan(40);
    expect(post.CL).toBeLessThan(s.CLmax - 0.2);
  });

  it('transonic drag rise: near-zero-lift drag coefficient at M1.05 > 2× M0.8 (sea level, CL≈0.06–0.08)', () => {
    const ac = new Aircraft(data);
    const a = isa(0);
    const cd = (M: number) => thrustRequired(ac, 0, M * a.a) / (0.5 * a.rho * (M * a.a) ** 2 * ac.aero.ref.S);
    expect(cd(1.05) / cd(0.8)).toBeGreaterThan(2);
  });

  it('supersonic aerodynamic-centre shift: ∂Cm/∂CL at M1.5 is ≥0.15 more negative than at M0.6', () => {
    const slope = (M: number) => {
      const c1 = coeffs(M, 1),
        c2 = coeffs(M, 4);
      return (c2.Cm - c1.Cm) / (c2.CL - c1.CL);
    };
    expect(slope(0.6) - slope(1.5)).toBeGreaterThan(0.15);
    // subsonic: relaxed static stability (positive or ~zero slope at 0.35 c̄)
    expect(slope(0.6)).toBeGreaterThan(-0.03);
  });

  it('sideslip: weathercock (Cnβ > 0) and dihedral effect (Clβ < 0) at low α', () => {
    const p = coeffs(0.3, 5, 4),
      m = coeffs(0.3, 5, -4);
    expect(p.Cn - m.Cn).toBeGreaterThan(0);
    expect(p.Cl - m.Cl).toBeLessThan(0);
    // directional stability is lost at high α (classic F-16 departure region)
    const ph = coeffs(0.3, 40, 4),
      mh = coeffs(0.3, 40, -4);
    expect(ph.Cn - mh.Cn).toBeLessThan(0);
  });

  it('deep stall / post-stall gyration from the NASA data in direct mode (no FCS)', () => {
    const { ac, cmd } = trimmedAircraft('f16c', { alt: 9000, V: 150 });
    ac.fcs.mode = 'direct';
    const al: number[] = [],
      rr: number[] = [],
      vs: number[] = [];
    fly(
      ac,
      40,
      () => ({ ...cmd, throttle: 0.6, pitch: 1 }),
      (t) => {
        if (t > 15) {
          al.push(ac.obs.alpha * RAD);
          rr.push(Math.abs(ac.obs.r * RAD));
          vs.push(ac.obs.vs);
        }
      },
    );
    const mean = (x: number[]) => x.reduce((a, b) => a + b, 0) / x.length;
    expect(mean(al)).toBeGreaterThan(45); // locked in the post-stall region
    expect(mean(rr)).toBeGreaterThan(15); // developed yaw rotation (spin)
    expect(mean(vs)).toBeLessThan(-50); // descending steeply at low forward speed
    expect(ac.crashed).toBe(false);
  });
});

describe('observables at the edges', () => {
  it('α̇ stays bounded when α crosses ±180° (a tail slide pitching through)', () => {
    const ac = new Aircraft(loadAircraftData('f16c'));
    ac.spawn({ pos: [0, 0, -5000], V: 8, heading: 0, gamma: -89 * DEG, alpha: 178 * DEG, power: 0, omega: [0, 0.6, 0] });
    let maxRate = 0, crossed = false, prev = ac.obs.alpha;
    for (let i = 0; i < 240; i++) {
      ac.step(1 / 240, { ...neutralCommand(), throttle: 0 });
      maxRate = Math.max(maxRate, Math.abs(ac.obs.alphaDot));
      crossed ||= Math.sign(ac.obs.alpha) !== Math.sign(prev) && Math.abs(ac.obs.alpha) > 3;
      prev = ac.obs.alpha;
    }
    expect(crossed).toBe(true);
    // the raw difference across the wrap read as ±1500 rad/s into the FCS's flight-path rate
    expect(maxRate).toBeLessThan(5);
  });

  it('a zero-width smoothstep from data is a step, not NaN', () => {
    expect(smoothstep(5, 5, 4)).toBe(0);
    expect(smoothstep(5, 5, 5)).toBe(1);
    expect(smoothstep(5, 5, 6)).toBe(1);
  });
});

describe('simulation loop', () => {
  it('a 4× time scale runs 4× at 60 fps (the step budget grows with it)', () => {
    const { ac, cmd } = trimmedAircraft('f16c', { alt: 3000, V: 200 });
    const sim = new Simulation(ac, 240);
    sim.timeScale = 4;
    sim.advance(1 / 60, () => cmd);
    expect(sim.lastSteps).toBe(16);
  });
});
