import { describe, expect, it } from 'vitest';
import { GroundCombat } from '../src/sim/combat/GroundCombat';
import { GameGroundProjectile, GROUND_FIRE, protectedBase } from '../src/sim/combat/GroundFire';
import { Battlespace } from '../src/sim/combat/Battlespace';
import { setupGroundMission } from '../src/sim/combat/GroundMission';
import { flatTerrain, type Terrain } from '../src/sim/World';
import { Vec3 } from '../src/sim/math/vec3';
import { DT, jet } from './helpers/combat';

function fixture(terrain: Terrain = flatTerrain(), team = 0) {
  const world = new Battlespace(), ground = new GroundCombat();
  const source = ground.addTarget({ kind: 'aaa', north: -5000, east: 2500, team: 1, heading: 0 }, terrain);
  const plane = jet(world, 'f16c', team, -4200, 2500, 0, 300);
  plane.ac.world.terrain = terrain; plane.curr.quat.set(1, 0, 0, 0); plane.curr.vel.set(0, 0, 0);
  plane.prev.quat.copy(plane.curr.quat); plane.prev.pos.copy(plane.curr.pos); plane.ac.wow = 0;
  return { world, ground, source, plane, terrain };
}
function run(c: ReturnType<typeof fixture>, seconds: number, seed = 3) {
  for (let i = 0; i < Math.round(seconds / DT); i++) c.ground.step(DT, c.world.aircraft, seed);
}
const shots = (g: GroundCombat) => g.events.filter((e) => e.kind === 'ground-fire');

describe('fictional ground opposition', () => {
  it('adds an armed objective only to the strike; the beginner range remains unarmed', () => {
    const world = new Battlespace(), terrain = flatTerrain();
    setupGroundMission(world, terrain, 'ground-training');
    expect(world.ground.targets.map((t) => t.kind)).toEqual(['warehouse', 'vehicle']);
    const plane = jet(world, 'f16c', 0, -5100, 2500, 0, 250);
    for (let i = 0; i < 5 / DT; i++) world.ground.step(DT, [plane], 1);
    expect(shots(world.ground)).toHaveLength(0); expect(world.ground.projectiles).toHaveLength(0);
    world.ground.reset(); setupGroundMission(world, terrain, 'ground-strike');
    expect(world.ground.targets.map((t) => t.kind)).toEqual(['warehouse', 'vehicle', 'aaa']);
  });
  it('waits to acquire and fires visible short bursts with a pause', () => {
    const c = fixture(); run(c, 1);
    expect(shots(c.ground)).toHaveLength(0);
    run(c, 1); expect(shots(c.ground)).toHaveLength(GROUND_FIRE.burstRounds);
    expect(c.ground.projectiles.length).toBeGreaterThan(0);
    expect(c.ground.projectiles.every((p) => p.sourceId === c.source.id && p.vel.length() > 0)).toBe(true);
    run(c, 2); expect(shots(c.ground)).toHaveLength(GROUND_FIRE.burstRounds);
    run(c, 2); expect(shots(c.ground)).toHaveLength(GROUND_FIRE.burstRounds * 2);
  });
  it('does not acquire friendlies, targets outside the field of fire, or terrain-hidden targets', () => {
    const friend = fixture(flatTerrain(), 1); run(friend, 4); expect(shots(friend.ground)).toHaveLength(0);
    for (const position of [new Vec3(-9000, 2500, -300), new Vec3(-6000, 2500, -300), new Vec3(-4999, 2500, -600)]) {
      const c = fixture(); c.plane.curr.pos.copy(position); c.plane.prev.pos.copy(position); run(c, 4);
      expect(shots(c.ground)).toHaveLength(0);
    }
    const hidden = fixture({ heightAt: (n) => n > -4650 && n < -4550 ? 600 : 0, maxHeight: 600 });
    run(hidden, 4); expect(shots(hidden.ground)).toHaveLength(0);
  });
  it('uses its frozen sample during a burst and stops after the next sample loses the target', () => {
    const c = fixture();
    for (let i = 0; i < 3 / DT && !shots(c.ground).length; i++) c.ground.step(DT, c.world.aircraft, 3);
    expect(shots(c.ground)).toHaveLength(1);
    c.plane.curr.pos.set(-6500, 2500, -300); c.plane.prev.pos.copy(c.plane.curr.pos);
    run(c, 0.2);
    expect(shots(c.ground)).toHaveLength(2);
    expect(c.ground.projectiles.every((p) => p.vel.x > 0)).toBe(true); // true aircraft is now behind the shooter
    run(c, 0.6); const count = shots(c.ground).length;
    run(c, 4); expect(shots(c.ground)).toHaveLength(count);
  });
  it('stops creating rounds immediately when the truck is destroyed, then cleans up the rounds already airborne', () => {
    const c = fixture(); run(c, 2); const count = shots(c.ground).length;
    c.ground.resolveDamage({ target: c.source, fraction: 0, pos: c.source.pos.clone() }, c.plane, 'fixture', 100);
    run(c, GROUND_FIRE.life_s + 1);
    expect(shots(c.ground)).toHaveLength(count); expect(c.ground.projectiles).toHaveLength(0);
    c.ground.reset(); expect(c.ground.projectiles).toHaveLength(0);
  });
  it('is identical across render batching, varies by seed, and keeps entities bounded', () => {
    const play = (batch: number, seed: number) => {
      const c = fixture();
      for (let frame = 0; frame < 6 / (DT * batch); frame++) for (let tick = 0; tick < batch; tick++) c.ground.step(DT, c.world.aircraft, seed);
      return c.ground.snapshot();
    };
    const a = play(4, 7), b = play(8, 7), other = play(4, 8);
    expect(a).toEqual(b); expect(a.projectiles).not.toEqual(other.projectiles);
    expect(a.projectiles.length).toBeLessThanOrEqual(GROUND_FIRE.maxProjectiles);
    const c = fixture();
    for (let i = 1; i < 64; i++) c.ground.addTarget({ kind: 'aaa', north: -5000, east: 2500, team: 1, heading: 0 }, c.terrain);
    run(c, 2.1); expect(c.ground.projectiles.length).toBeLessThanOrEqual(GROUND_FIRE.maxProjectiles);
  });
});

describe('ground-fire projectile collision and perception', () => {
  it('sweeps a real aircraft module and emits a ground-source hit without fabricating aircraft kill credit', () => {
    const c = fixture(), part = c.plane.ac.damage.module('fuselage');
    const point = c.plane.curr.quat.rotate(Vec3.sub(part.pos, c.plane.ac.massModel.cg)).add(c.plane.curr.pos);
    const p = new GameGroundProjectile(3_100_000, c.source, c.plane.id, point.clone().add(new Vec3(-30, 0, 0)), new Vec3(800, 0, 0));
    c.ground.projectiles.push(p); c.ground.step(0.1, c.world.aircraft, 1);
    expect(p.dead).toBe(true); expect(c.plane.ac.damage.hasDamage).toBe(true);
    const hit = c.ground.events.find((e) => e.kind === 'air-hit')!;
    expect(hit).toMatchObject({ source: c.source.id, target: c.plane.id, projectile: p.id, weapon: 'game-aa' });
    expect(c.plane.ac.damage.health(hit.module!)).toBeLessThan(1);
    expect(c.plane.lastDamage).toBeNull();
  });
  it('can be dodged and cannot damage an aircraft through an earlier ridge', () => {
    const dodge = fixture();
    const p = new GameGroundProjectile(3_100_000, dodge.source, dodge.plane.id, dodge.plane.curr.pos.clone().add(new Vec3(-30, 0, 0)), new Vec3(800, 0, 0));
    dodge.ground.projectiles.push(p); dodge.plane.curr.pos.y += 100; dodge.plane.prev.pos.copy(dodge.plane.curr.pos);
    dodge.ground.step(0.1, dodge.world.aircraft, 1);
    expect(dodge.plane.ac.damage.hasDamage).toBe(false); expect(p.pos.y).toBe(2500);
    const wall = fixture({ heightAt: (n) => n >= -4500 && n <= -4480 ? 600 : 0, maxHeight: 600 });
    const blocked = new GameGroundProjectile(3_100_000, wall.source, wall.plane.id, new Vec3(-4700, 2500, -300), new Vec3(800, 0, 0));
    wall.ground.projectiles.push(blocked); wall.ground.step(0.8, wall.world.aircraft, 1);
    expect(blocked.dead).toBe(true); expect(blocked.pos.x).toBeCloseTo(-4500, 1);
    expect(wall.plane.ac.damage.hasDamage).toBe(false);
  });
  it('does not aim into the base/service area, and removes stray projectiles at its boundary', () => {
    const c = fixture(); c.source.pos.set(-700, 0, -2.5); c.plane.curr.pos.set(100, 0, -100); c.plane.prev.pos.copy(c.plane.curr.pos);
    expect(protectedBase(c.plane.curr.pos)).toBe(true); run(c, 5); expect(shots(c.ground)).toHaveLength(0);
    const p = new GameGroundProjectile(3_100_000, c.source, c.plane.id, new Vec3(-350, 0, -50), new Vec3(1000, 0, 0));
    c.ground.projectiles.push(p); c.ground.step(0.1, c.world.aircraft, 1);
    expect(p.dead).toBe(true); expect(p.pos.x).toBeCloseTo(-GROUND_FIRE.baseBuffer_m, 8);
    expect(c.plane.ac.damage.hasDamage).toBe(false);
  });
  it('warns only about nearby approaching tracers in the player view and not a hidden distant shooter', () => {
    const c = fixture(); c.plane.sensors.lookDirection.set(1, 0, 0);
    expect(c.ground.incomingFire(c.plane)).toBe(false);
    const p = new GameGroundProjectile(3_100_000, c.source, c.plane.id, c.plane.curr.pos.clone().add(new Vec3(200, 0, 0)), new Vec3(-450, 0, 0));
    c.ground.projectiles.push(p); expect(c.ground.incomingFire(c.plane)).toBe(true);
    c.plane.sensors.lookDirection.set(-1, 0, 0); expect(c.ground.incomingFire(c.plane)).toBe(false);
    c.plane.sensors.lookDirection.set(1, 0, 0); p.vel.set(450, 0, 0); expect(c.ground.incomingFire(c.plane)).toBe(false);
  });
});
