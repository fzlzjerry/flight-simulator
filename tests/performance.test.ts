import { describe, expect, it } from 'vitest';
import { Aircraft } from '../src/sim/Aircraft';
import { evaluateTarget } from '../src/sim/analysis/targets';
import { allAircraftIds, loadAircraftData } from './helpers/load';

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
        if (t.level === 'A') expect(Math.abs(r.error), msg).toBeLessThanOrEqual(t.tol ?? 0.15);
      });
    }
  });
}
