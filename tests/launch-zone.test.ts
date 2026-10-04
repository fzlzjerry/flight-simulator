import { describe, expect, it } from 'vitest';
import { Battlespace } from '../src/sim/combat/Battlespace';
import { launchZone } from '../src/sim/combat/LaunchZone';
import { neutralCommand } from '../src/sim/control';
import type { MissileData } from '../src/sim/data/weaponSchema';
import { catalog, jet, prepare, run } from './helpers/combat';

const aim120 = catalog.aim120c as MissileData;

/** an AIM-120 shot from an F-16 at a target `range` ahead that runs straight away in full afterburner */
function tailChase(range: number) {
  const b = new Battlespace(), shooter = jet(b, 'f16c', 0);
  const target = jet(b, 'f16c', 1, range, 0, 0);
  const run = { ...neutralCommand(), throttle: target.ac.data.propulsion.throttle.max };
  target.controller = { command: () => run };
  b.updateSensors(); shooter.sensors.lock = target;
  shooter.weapons.selectedId = 'aim120c';
  return { b, shooter, target };
}

describe('launch zone', () => {
  it('reaches farther head-on than from behind and higher up, with the no-escape range inside the maximum', () => {
    const head = launchZone(aim120, 3000, 250, -250, 250), tail = launchZone(aim120, 3000, 250, 250, 250);
    const high = launchZone(aim120, 9000, 250, -250, 250), slow = launchZone(aim120, 3000, 150, -250, 250);
    expect(head.rMax).toBeGreaterThan(1.5 * tail.rMax);
    expect(high.rMax).toBeGreaterThan(head.rMax); expect(slow.rMax).toBeLessThan(head.rMax);
    for (const z of [head, tail, high, slow]) { expect(z.rNe).toBeGreaterThan(0); expect(z.rNe).toBeLessThanOrEqual(z.rMax); }
    // head-on the target can still turn away: the no-escape range is well short of the reach
    expect(head.rNe).toBeLessThan(0.7 * head.rMax);
  });
  it('the fire-control zone matches the missile: a shot inside Rne catches a fleeing target, one beyond Rmax does not', () => {
    const zone = launchZone(aim120, 3000, 220, 220, 220);
    const near = tailChase(0.9 * zone.rNe);
    expect(prepare(near.b, near.shooter)).toBe(true);
    const solution = near.shooter.weapons.solution(near.b);
    expect(solution.range).toBeLessThan(solution.rNe);
    expect(near.shooter.weapons.request(near.b)).toBe(true);
    run(near.b, 70);
    expect(near.b.events.some((e) => e.kind === 'hit' && e.target === near.target.id)).toBe(true);

    const far = tailChase(1.15 * zone.rMax);
    expect(prepare(far.b, far.shooter)).toBe(true);
    expect(far.shooter.weapons.solution(far.b).marginal).toBe(true);
    expect(far.shooter.weapons.request(far.b)).toBe(true);
    run(far.b, 90);
    expect(far.b.events.some((e) => e.kind === 'hit' && e.target === far.target.id)).toBe(false);
  });
});
