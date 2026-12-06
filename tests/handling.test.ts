import { beforeAll, describe, expect, it } from 'vitest';
import { Aircraft } from '../src/sim/Aircraft';
import { handlingMetrics, type HandlingMetrics } from '../src/sim/analysis/handling';
import { allAircraftIds, loadAircraftData } from './helpers/load';
import { trimmedAircraft, fly } from './helpers/sim';
import { WindField } from '../src/sim/weather/Wind';
import { RAD } from '../src/sim/units';

describe('Su-57 roll-pull-release recovery', () => {
  for (const [alt, V] of [[1000, 120], [3000, 160], [5000, 210], [6500, 250]]) for (const delay of [0, 1.5]) {
    it(`recovers at ${alt} m / ${V} m/s with roll delayed ${delay} s in still air and crosswind`, () => {
      for (const wind of [0, 15]) {
        const { ac, cmd } = trimmedAircraft('su57', { alt, V });
        if (wind) {
          ac.world.wind = new WindField();
          ac.world.wind.registerSource('uniform', { velocityAt: (_, v) => v.set(0, wind, 0) });
        }
        let peakRoll = 0;
        fly(ac, 4, t => ({ ...cmd, throttle: 1, pitch: 1, roll: t >= delay ? 1 : 0 }), () => {
          peakRoll = Math.max(peakRoll, Math.abs(ac.obs.p) * RAD);
        });
        expect(peakRoll).toBeGreaterThan(35);
        fly(ac, 4, () => ({ ...cmd, throttle: 1 }));
        const o = ac.obs;
        expect(Math.abs(o.beta) * RAD).toBeLessThan(7);
        expect(Math.abs(o.p) * RAD).toBeLessThan(4); expect(Math.abs(o.r) * RAD).toBeLessThan(16);
        expect(Math.abs(o.q) * RAD).toBeLessThan(8);
        fly(ac, 6, () => ({ ...cmd, throttle: 1 }));
        expect(ac.crashed).toBe(false); expect(Math.abs(o.beta) * RAD).toBeLessThan(0.3);
        expect(Math.abs(o.p) * RAD).toBeLessThan(0.3); expect(Math.abs(o.r) * RAD).toBeLessThan(4.5);
        expect(Math.abs(o.q) * RAD).toBeLessThan(3);
      }
    });
  }
});

/**
 * "The six aircraft must feel clearly different" (plan §12): every pair differs by more than 10 % in at least one
 * handling metric — roll rate, sustained / instantaneous turn rate, energy retention in a 180° max-performance turn
 * and transonic acceleration — all flown closed-loop through each aircraft's own FCS.
 */
const KEYS = ['rollRate', 'sustainedTurn', 'instantTurn', 'speedAfterTurn', 'accelTime'] as const;
const ids = allAircraftIds();
const metrics = new Map<string, HandlingMetrics>();

/** relative difference of a metric (an unreached acceleration counts as 2× the slower finite time) */
function relDiff(a: number, b: number): number {
  if (!Number.isFinite(a) && !Number.isFinite(b)) return 0;
  if (!Number.isFinite(a) || !Number.isFinite(b)) return 1;
  return Math.abs(a - b) / Math.max(Math.abs(a), Math.abs(b), 1e-9);
}

describe('handling: every pair of aircraft differs clearly', () => {
  beforeAll(() => {
    for (const id of ids) {
      const m = handlingMetrics(new Aircraft(loadAircraftData(id)));
      metrics.set(id, m);
      console.log(
        `REPORT handling ${id}: roll ${m.rollRate.toFixed(0)}°/s, sustained ${m.sustainedTurn.toFixed(1)}°/s @M${m.sustainedMach.toFixed(2)}, instantaneous ${m.instantTurn.toFixed(1)}°/s, speed after 180° ${m.speedAfterTurn.toFixed(0)} m/s, M0.8→1.2 ${Number.isFinite(m.accelTime) ? m.accelTime.toFixed(1) + ' s' : '> 120 s'}`,
      );
    }
  }, 900_000);

  for (let i = 0; i < ids.length; i++)
    for (let j = i + 1; j < ids.length; j++) {
      it(`${ids[i]} vs ${ids[j]}`, () => {
        const a = metrics.get(ids[i])!,
          b = metrics.get(ids[j])!;
        for (const k of KEYS) {
          expect(Number.isFinite(a[k]) || k === 'accelTime').toBe(true);
          expect(Number.isFinite(b[k]) || k === 'accelTime').toBe(true);
        }
        const best = Math.max(...KEYS.map((k) => relDiff(a[k], b[k])));
        expect(best).toBeGreaterThan(0.1);
      });
    }
});
