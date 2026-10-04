import { describe, expect, it } from 'vitest';
import { Battlespace } from '../src/sim/combat/Battlespace';
import { neutralCommand } from '../src/sim/control';
import { Vec3 } from '../src/sim/math/vec3';
import { DT, engagement, jet, prepare, run } from './helpers/combat';

describe('countermeasures and combat awareness', () => {
  it('bursts consume finite inventories, respect cooldown and expire from the world', () => {
    const b = new Battlespace(), e = jet(b, 'f16c', 0), d = e.countermeasures;
    const initial = d.flares;
    expect(d.release(b)).toBe(true); expect(d.flares).toBe(initial - 2);
    expect(b.decoys.filter((x) => x.kind === 'flare')).toHaveLength(2);
    expect(b.decoys.filter((x) => x.kind === 'chaff')).toHaveLength(2);
    expect(d.release(b)).toBe(false); run(b, 0.4); expect(d.release(b)).toBe(true);
    d.flares = d.chaff = 0; run(b, 0.4); expect(d.release(b)).toBe(false);
    run(b, 8); expect(b.decoys).toHaveLength(0);
  });
  for (const afterburner of [false, true]) {
    it(`flares compete with the actual heat signal (afterburner ${afterburner ? 'on' : 'off'})`, () => {
      const { b, shooter, target } = engagement('ir', 3000, 0);
      expect(prepare(b, shooter)).toBe(true); shooter.weapons.request(b); b.step(DT);
      const m = b.missiles[0];
      if (afterburner) {
        target.ac.engines.forEach((e) => e.reset(100));
        target.controller = { command: () => ({ ...neutralCommand(), throttle: target.ac.data.propulsion.throttle.max }) };
      }
      for (let i = 0; i < 12 * 240 && Vec3.sub(m.pos, target.curr.pos).length() > 900 && !m.dead; i++) b.step(DT);
      expect(m.dead).toBe(false); target.countermeasures.release(b);
      let decoy = false;
      for (let i = 0; i < 0.6 * 240 && !m.dead; i++) { b.step(DT); decoy ||= m.guidance === 'decoy'; }
      expect(decoy).toBe(!afterburner);
    });
  }
  it('IR threats are visually observable only when in view; they never magically trigger RWR', () => {
    const { b, shooter, target } = engagement('ir', 2500, 0);
    expect(prepare(b, shooter)).toBe(true); shooter.weapons.request(b); run(b, 0.2);
    expect(b.incoming(target)).toHaveLength(0);
    expect(b.visibleMissiles(target)).toHaveLength(0); // launched behind the target
    target.ac.spawn({ pos: target.curr.pos.toArray(), V: 220, heading: Math.PI }); target.resync();
    expect(b.visibleMissiles(target)).toHaveLength(1);
  });
  it('chaff can capture a radar seeker without an unrelated flare doing so', () => {
    const { b, shooter, target } = engagement('sarh', 3000, 0);
    expect(prepare(b, shooter)).toBe(true); shooter.weapons.request(b); b.step(DT);
    const m = b.missiles[0];
    for (let i = 0; i < 12 * 240 && Vec3.sub(m.pos, target.curr.pos).length() > 900 && !m.dead; i++) b.step(DT);
    target.countermeasures.release(b);
    let captured: string | null = null;
    for (let i = 0; i < 0.6 * 240 && !m.dead; i++) { b.step(DT); if (m.decoy) captured = m.decoy.kind; }
    expect(captured).toBe('chaff');
  });
  it('friendlies have the same collision/damage rules, but friendly fire does not add kills', () => {
    const b = new Battlespace(), shooter = jet(b, 'f16c', 0), friend = jet(b, 'f16c', 0, 3400, 0, Math.PI);
    b.updateSensors(); shooter.sensors.lock = friend;
    expect(prepare(b, shooter)).toBe(true); expect(shooter.weapons.request(b)).toBe(true); run(b, 14);
    expect(friend.ac.damage.hasDamage).toBe(true); expect(shooter.kills).toBe(0);
  });
});
