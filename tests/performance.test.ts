import { describe, expect, it } from 'vitest';
import { Aircraft } from '../src/sim/Aircraft';
import { evaluateTarget } from '../src/sim/analysis/targets';
import { allAircraftIds, loadAircraftData } from './helpers/load';
import { stallAlpha, staticPoint } from '../src/sim/analysis/performance';
import { defaultWorld, flatTerrain } from '../src/sim/World';

it('free-air analysis ignores nearby terrain while ordinary flight retains its lift increment', () => {
  const data = loadAircraftData('f16c'), near = defaultWorld(flatTerrain(998));
  const a = new Aircraft(data, near), b = new Aircraft(data, near, { freeAir: true });
  const spawn = { pos: [0, 0, -1000] as [number, number, number], heading: 0, V: 180, alpha: 0.12 };
  a.spawn(spawn); b.spawn(spawn);
  expect(a.coeffs.CL).toBeGreaterThan(b.coeffs.CL);
  expect(staticPoint(a, 1000, 180, 0.12, 0)).toEqual(staticPoint(b, 1000, 180, 0.12, 0));
});

it('distinguishes a geometric CL peak from an envelope with no feasible pitching trim', () => {
  const data = loadAircraftData('f16c');
  data.aero.build.Cm = [{ constant: 5 }];
  const peak = stallAlpha(new Aircraft(data), 3000, 0.4);
  expect(peak.trimmed).toBe(false); expect(peak.alpha).toBeNaN(); expect(peak.CLmax).toBeNaN();
  expect(peak.geometricCLmax).toBeGreaterThan(1); expect(peak.geometricAlpha).toBeGreaterThan(0.3);
});

/**
 * Acceptance: every level-'A' performance target of every aircraft must be within its tolerance (≤15 %).
 * Level-'R' targets (estimated or ill-conditioned public figures) are evaluated and reported only.
 */
for (const id of allAircraftIds()) {
  describe(`performance targets: ${id}`, () => {
    const data = loadAircraftData(id);
    const ac = new Aircraft(data);
    for (const t of data.performanceTargets) {
      it(`${t.level} ${t.id}: ${t.value} ${t.unit}`, () => {
        const r = evaluateTarget(ac, t);
        const msg = `${id}/${t.id}: model ${r.model.toFixed(3)} vs target ${t.value} ${t.unit} (${(r.error * 100).toFixed(1)} %) — ${r.detail}`;
        console.log(msg);
        expect(Number.isFinite(r.model), msg).toBe(true);
        if (t.level === 'A') expect(r.pass, msg).toBe(true);
      });
    }
  });
}
