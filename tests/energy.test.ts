import { describe, expect, it } from 'vitest';
import { trimmedAircraft, fly } from './helpers/sim';
import { allAircraftIds } from './helpers/load';
import type { PilotCommand } from '../src/sim/control';

/**
 * With zero thrust the total mechanical energy E = ½mv² + ½ωᵀIω + mΦ(h) must never increase.
 * Per-step numerical tolerance: the torque-free tumbling-brick case in rigidbody.test.ts bounds the RK4
 * per-step energy drift at < 1e-9 of E (relative); we use the same bound here.
 */
const TOL = 1e-9;

type Scenario = { name: string; alt: number; V: number; mode: 'fbw' | 'direct'; T: number; stick: (t: number) => Partial<PilotCommand> };
const scenarios: Scenario[] = [
  { name: 'neutral glide', alt: 6000, V: 200, mode: 'fbw', T: 60, stick: () => ({}) },
  { name: 'sustained full-aft pull (G/AoA limited)', alt: 8000, V: 300, mode: 'fbw', T: 30, stick: (t) => ({ pitch: t < 20 ? 1 : 0 }) },
  // 40 s: an unpowered random-stick trajectory can end in a steep dive; the run must finish above the terrain
  { name: 'random stick and pedals', alt: 12000, V: 250, mode: 'fbw', T: 40, stick: (t) => ({ pitch: 0.8 * Math.sin(1.3 * t), roll: Math.sin(2.1 * t + 1), yaw: 0.5 * Math.sin(0.7 * t) }) },
  { name: 'direct mode post-stall / spin entry', alt: 10000, V: 130, mode: 'direct', T: 40, stick: (t) => ({ pitch: 1, roll: t > 3 ? 0.6 : 0, yaw: t > 3 ? 1 : 0 }) },
  { name: 'direct mode random', alt: 10000, V: 200, mode: 'direct', T: 40, stick: (t) => ({ pitch: Math.sin(0.9 * t), roll: Math.sin(1.7 * t), yaw: Math.cos(0.5 * t) }) },
  { name: 'supersonic deceleration and pull', alt: 11000, V: 450, mode: 'fbw', T: 40, stick: (t) => ({ pitch: t < 5 ? -0.3 : 0.5 }) },
];

for (const id of allAircraftIds())
describe(`energy: zero thrust → mechanical energy never increases (${id})`, () => {
  for (const s of scenarios) {
    it(s.name, () => {
      const { ac, cmd } = trimmedAircraft(id, { alt: s.alt, V: s.V });
      for (const e of ac.engines) e.cutoff = true;
      ac.fcs.mode = s.mode;
      const E0 = ac.mechanicalEnergy();
      let prev = E0;
      let worst = -Infinity;
      fly(
        ac,
        s.T,
        (t) => ({ ...cmd, throttle: 0, ...s.stick(t) }),
        () => {
          expect(ac.obs.thrust).toBe(0);
          const E = ac.mechanicalEnergy();
          worst = Math.max(worst, (E - prev) / E0);
          prev = E;
        },
      );
      expect(ac.crashed).toBe(false);
      expect(worst).toBeLessThanOrEqual(TOL);
      expect(prev).toBeLessThan(E0);
    });
  }
});
