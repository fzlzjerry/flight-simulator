import { describe, expect, it } from 'vitest';
import { Battlespace } from '../src/sim/combat/Battlespace';
import { THREAT_HOLD_S } from '../src/sim/combat/Defense';
import { missileVisibility } from '../src/sim/combat/missileVisibility';
import { Vec3 } from '../src/sim/math/vec3';
import type { MissileData } from '../src/sim/data/weaponSchema';
import { catalog, jet } from './helpers/combat';

function approach(receiverId = 'f35a', friendly = false, range = 2200, lateral = 0) {
  const b = new Battlespace(), shooter = jet(b, 'f16c', friendly ? 0 : 1), receiver = jet(b, receiverId, 0, range, lateral, Math.PI);
  const station = shooter.ac.stores.stations.find((s) => s.weapon?.id === 'aim120c')!;
  b.launch(shooter, receiver, catalog.aim120c as MissileData, station);
  const m = b.missiles[0]; m.vel.set(600, 0, 0); m.seekerDirection.set(1, 0, 0); m.target = null;
  const observe = (seconds = 0.5) => { for (let i = 0; i < Math.round(seconds / 0.1); i++) receiver.defense.updateAwareness(b, 0.1); };
  return { b, shooter, receiver, m, observe };
}

describe('fused cockpit missile warnings', () => {
  it('clouds suppress optical warnings while an observed radar signal remains bearing-only', () => {
    const { receiver, m, observe } = approach('f35a', false, 2200);
    receiver.ac.world.clouds = { base_m: 2500, thickness_m: 1500, coverage: 1 };
    observe(); expect(receiver.defense.threats).toHaveLength(0);
    m.active = true; observe(0.1);
    expect(receiver.defense.primaryThreat?.sources).toEqual(['rwr']);
    expect(receiver.defense.primaryThreat?.estimatedTime).toBeNull();
    receiver.ac.world.clouds.coverage = 0; observe(0.5);
    expect(receiver.defense.primaryThreat?.sources).toContain('maws');
  });
  it('a MAWS plume alone stays unidentified, while simultaneous RWR evidence fuses into one radar threat', () => {
    const { receiver, m, observe } = approach();
    observe();
    expect(receiver.defense.threats).toHaveLength(1);
    expect(receiver.defense.primaryThreat).toMatchObject({ source: 'maws', sources: ['maws'], kind: 'unknown', state: 'fresh' });
    expect(receiver.defense.primaryThreat!.estimatedTime).toBeGreaterThan(0);
    m.active = true; observe(0.1);
    expect(receiver.defense.threats).toHaveLength(1);
    expect(receiver.defense.primaryThreat).toMatchObject({ kind: 'radar', sources: ['rwr', 'maws'] });
  });

  it('RWR-only threats provide a measured bearing without a range or countdown', () => {
    const { b, receiver, m, observe } = approach('f16c', false, 4000);
    m.active = true; observe(0.1);
    const t = receiver.defense.primaryThreat!;
    expect(t.sources).toEqual(['rwr']); expect(t.estimatedTime).toBeNull();
    expect(Number.isNaN(t.range)).toBe(true); expect(Number.isNaN(t.closing)).toBe(true);
    expect(t.direction.toArray()).not.toEqual(Vec3.sub(m.pos, receiver.curr.pos).normalize().toArray());
    const last = t.direction.toArray();
    b.missiles.length = 0; observe(0.1);
    expect(receiver.defense.primaryThreat!.direction.toArray()).toEqual(last);
  });

  it('brief missing observations retain a stale symbol, suppress dispensing and then expire', () => {
    const { b, receiver, observe } = approach(); observe();
    const first = receiver.defense.primaryThreat!;
    b.missiles.length = 0; observe(0.1);
    expect(receiver.defense.primaryThreat).toMatchObject({ id: first.id, state: 'stale', estimatedTime: null });
    receiver.defense.automatic = 'auto';
    const before = receiver.countermeasures.flares;
    receiver.defense.step(0.1, b);
    expect(receiver.countermeasures.flares).toBe(before); expect(receiver.defense.advice).toBe('');
    observe(THREAT_HOLD_S + 0.1); expect(receiver.defense.threats).toHaveLength(0);
  });

  it('observed dangerous friendly approaches warn without consulting the missile target; safe passes do not', () => {
    const dangerous = approach('f35a', true); dangerous.observe();
    expect(dangerous.m.target).toBeNull(); expect(dangerous.receiver.defense.threats).toHaveLength(1);
    const pass = approach('f35a', true, 2200, 100); pass.observe();
    expect(pass.receiver.defense.threats).toHaveLength(0);
  });

  it('low smoke is less conspicuous to eyes and rendering, without affecting MAWS', () => {
    const faint = missileVisibility('low'), thick = missileVisibility('high');
    expect(faint.opacity).toBeLessThan(thick.opacity); expect(faint.lifetimeScale).toBeLessThan(thick.lifetimeScale);
    const low = approach('f16c', false, 2400); low.observe(1);
    expect(low.receiver.defense.threats).toHaveLength(0);
    const high = approach('f16c', false, 2400);
    // A private fixture copy avoids editing the shared catalogue.
    Object.defineProperty(high.m, 'data', { value: { ...high.m.data, motor: { ...high.m.data.motor, smoke: 'high' } } });
    high.observe(1); expect(high.receiver.defense.primaryThreat?.sources).toContain('visual');
    const equipped = approach('f35a', false, 2400); equipped.observe();
    expect(equipped.receiver.defense.primaryThreat?.sources).toContain('maws');
  });
});
