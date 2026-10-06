import { describe, expect, it } from 'vitest';
import { Aircraft } from '../src/sim/Aircraft';
import { defaultWorld, type Terrain } from '../src/sim/World';
import { trimLevel } from '../src/sim/trim';
import { neutralCommand } from '../src/sim/control';
import { DEG } from '../src/sim/units';
import { loadAircraftData } from './helpers/load';
import { DT } from './helpers/sim';

const sea: Terrain = { heightAt: () => 0, surfaceAt: () => 'water', maxHeight: 0 };
function glide(V: number, gammaDeg: number) {
  const ac = new Aircraft(loadAircraftData('f16c'), defaultWorld(sea));
  const r = trimLevel(ac, { alt: 30, V, gamma: gammaDeg * DEG, fuelFraction: 0.2 });
  ac.spawn({ pos: [0, 0, -30], V, heading: 0, gamma: gammaDeg * DEG, alpha: r.alpha, beta: r.beta, power: r.power, u: r.u });
  // a glide-path hold through the FCS (as the gear tests fly their approaches), gear up
  for (let t = 0; t < 30 && !ac.crashed; t += DT) {
    const o = ac.obs, nDes = Math.cos(o.gamma) + (0.6 * (gammaDeg * DEG - o.gamma) * o.V) / 9.80665;
    ac.step(DT, { ...neutralCommand(), gearDown: false, pitch: ac.fcs.stickForNz(nDes, o), throttle: Math.min(Math.max(r.lever + 0.1 * (V - o.V), 0), 1) });
  }
  return ac;
}

describe('ditching', () => {
  it('a slow, shallow, wings-level arrival on the water is a ditching the pilot survives', () => {
    const ac = glide(78, -1.5);
    expect(ac.crashed).toBe(true); expect(ac.ditched).toBe(true); expect(ac.crashReason).toBe('ditched');
    expect(ac.landingEvents).toContain('DITCHED · PILOT SURVIVED');
  });
  it('fast or steep into the water breaks the jet up', () => {
    const fast = glide(150, -2);
    expect(fast.ditched).toBe(false); expect(fast.crashReason).toMatch(/water impact/);
    const steep = glide(80, -8);
    expect(steep.ditched).toBe(false);
  });
});
