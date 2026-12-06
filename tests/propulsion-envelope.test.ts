import { expect, it } from 'vitest';
import { Aircraft } from '../src/sim/Aircraft';
import { isa } from '../src/sim/atmosphere';
import { loadAircraftData } from './helpers/load';
import { neutralCommand } from '../src/sim/control';

it('windmilling transitions continuously from net idle drag and rotor momentum', () => {
  const e = new Aircraft(loadAircraftData('f16c')).engines[0], atm = isa(0);
  e.reset(0); e.evaluate(atm, 0.8);
  const idle = e.thrust, h = e.rotorH();
  expect(idle).toBeLessThan(-1000);
  e.shutdown(); expect(e.rotorH()).toBe(h); e.step(0, atm, 0.8, 1 / 240, false);
  expect(e.thrust / idle).toBeGreaterThan(0.98); expect(e.rotorH() / h).toBeGreaterThan(0.98);
  e.step(0, atm, 0.8, 10, false);
  expect(e.thrust / idle).toBeGreaterThan(0); expect(e.thrust / idle).toBeLessThan(0.8);
  expect(e.rotorH() / h).toBeLessThan(0.15); expect(e.fuelFlow).toBe(0);
});

it('lapses table thrust above its last altitude knot', () => {
  const a = new Aircraft(loadAircraftData('f16c')), e = a.engines[0], th = e.data.thrust;
  if (th.model !== 'table') throw new Error('test requires tabulated thrust');
  const bp = a.data.propulsion.tables![th.mil].bp[0], top = bp[bp.length - 1], at = isa(top), above = isa(top + 2500);
  const peak = e.levels(at, 0.8)[1];
  expect(e.levels(above, 0.8)[1] / peak).toBeCloseTo(above.rho / at.rho, 8);
  expect(e.levels(isa(top + 0.01), 0.8)[1] / peak).toBeCloseTo(1, 4);
});

it('preserves indicated intake drag on the first step of a fuelled manual shutdown', () => {
  const ac = new Aircraft(loadAircraftData('f16c'));
  ac.spawn({ pos: [0, 0, -1000], V: 0.8 * isa(1000).a, heading: 0, power: 0, alpha: 0 });
  const before = ac.obs.thrust;
  expect(before).toBeLessThan(0);
  ac.engines[0].shutdown(); ac.step(1 / 240, neutralCommand());
  expect(ac.obs.thrust / before).toBeGreaterThan(0.98);
});
