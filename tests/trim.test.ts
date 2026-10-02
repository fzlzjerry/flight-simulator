import { describe, expect, it } from 'vitest';
import { Aircraft } from '../src/sim/Aircraft';
import { trimLevel } from '../src/sim/trim';
import { allAircraftIds, loadAircraftData } from './helpers/load';
import { trimmedAircraft, fly } from './helpers/sim';
import { RAD } from '../src/sim/units';

const conditions: [number, number][] = [
  [0, 160],
  [0, 300],
  [3000, 150],
  [3000, 250],
  [6000, 220],
  [10000, 250],
  [11000, 400], // supersonic (M1.36)
];

for (const id of allAircraftIds()) {
  describe(`trim (${id})`, () => {
    const ac = new Aircraft(loadAircraftData(id));
    for (const [alt, V] of conditions) {
      it(`converges at ${alt} m, ${V} m/s`, () => {
        const r = trimLevel(ac, { alt, V });
        expect(r.converged).toBe(true);
        expect(r.residual).toBeLessThan(1e-8);
        expect(r.alpha * RAD).toBeGreaterThan(-5);
        expect(r.alpha * RAD).toBeLessThan(20);
      });
    }

    for (const [alt, V] of [
      [3000, 200],
      [8000, 260],
    ] as [number, number][]) {
      it(`holds level flight for 60 s with neutral stick at ${alt} m, ${V} m/s (fuel frozen)`, () => {
        const { ac: a, cmd } = trimmedAircraft(id, { alt, V });
        a.freezeFuel = true;
        let maxGamma = 0,
          maxNzErr = 0,
          maxDV = 0;
        fly(
          a,
          60,
          () => cmd,
          () => {
            maxGamma = Math.max(maxGamma, Math.abs(a.obs.gamma * RAD));
            maxNzErr = Math.max(maxNzErr, Math.abs(a.obs.nz - 1));
            maxDV = Math.max(maxDV, Math.abs(a.obs.V - V));
          },
        );
        expect(maxGamma).toBeLessThan(0.2);
        expect(maxNzErr).toBeLessThan(0.02);
        expect(maxDV).toBeLessThan(1);
      });
    }
  });
}
