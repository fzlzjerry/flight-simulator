import { describe, expect, it } from 'vitest';
import { Battlespace } from '../src/sim/combat/Battlespace';
import { setupGroundMission } from '../src/sim/combat/GroundMission';
import { BattleScenario } from '../src/sim/combat/Scenario';
import { surfaceHeight, surfaceType, TERRAIN_MAX_M } from '../src/world/terrainHeight';
import { catalog, jet } from './helpers/combat';
import type { World } from '../src/sim/World';

const terrain = { heightAt: surfaceHeight, surfaceAt: surfaceType, maxHeight: TERRAIN_MAX_M };

describe('close air support mission', () => {
  it('cannot turn escaped vehicles into interceptions by destroying them later', () => {
    const world = new Battlespace(), player = jet(world, 'f16c', 0);
    setupGroundMission(world, terrain, 'cas', { n: -12000, e: 0, hdg: 0 }, catalog, { terrain } as unknown as World);
    const scenario = new BattleScenario('cas'), armour = world.ground.targets.filter((t) => t.team === 1 && ['tank', 'ifv', 'apc'].includes(t.kind));
    for (const t of armour.slice(0, 5)) {
      for (let i = 0; i < (t.specification().route?.length ?? 0); i++) t.drive(1e6);
      expect(t.arrived).toBe(true);
      t.health = 0;
    }
    for (const t of armour.slice(5, 8)) t.health = 0;
    for (const t of world.ground.targets.filter((t) => t.kind === 'spg' || t.kind === 'mlrs')) t.health = 0;
    scenario.step(0.1, world, player);
    expect(scenario.snapshot()).toMatchObject({ state: 'failed', progress: 'THE COLUMN BROKE THROUGH' });
  });
  it('fails immediately when the remaining battery objectives cannot satisfy the quota', () => {
    const world = new Battlespace(), player = jet(world, 'f16c', 0);
    setupGroundMission(world, terrain, 'cas', { n: -12000, e: 0, hdg: 0 }, catalog, { terrain } as unknown as World);
    const scenario = new BattleScenario('cas');
    for (const t of world.ground.targets.filter((t) => t.kind === 'mlrs')) world.ground.targets.splice(world.ground.targets.indexOf(t), 1);
    scenario.step(0.1, world, player);
    expect(scenario.snapshot()).toMatchObject({ state: 'failed', progress: 'TOO FEW BATTERY OBJECTIVES' });
  });
  it('lays out a column, a battery and air defence on dry ground ahead', () => {
    const world = new Battlespace();
    const player = jet(world, 'f16c', 0, -12000, 0, 0, 5000);
    setupGroundMission(world, terrain, 'cas', { n: -12000, e: 0, hdg: 0 }, catalog, { terrain } as unknown as World);
    const kinds = world.ground.targets.filter((t) => t.team === 1).reduce<Record<string, number>>((m, t) => ({ ...m, [t.kind]: (m[t.kind] ?? 0) + 1 }), {});
    const friends = world.ground.targets.filter((t) => t.team === 0);
    expect(friends.length).toBe(7);
    for (const t of world.ground.targets.filter((x) => x.kind === 'spg' || x.kind === 'mlrs')) expect(t.fireAt).not.toBeNull();
    expect(kinds.tank).toBe(6); expect(kinds.ifv).toBe(4); expect(kinds.apc).toBe(2);
    expect(kinds.spg).toBe(3); expect(kinds.mlrs).toBe(3); expect(kinds['aaa-gun']).toBe(3); expect(kinds.bunker).toBe(2);
    for (const t of world.ground.targets) {
      expect(surfaceType(t.pos.x, t.pos.y)).not.toBe('water');
      expect(t.pos.x - player.curr.pos.x).toBeGreaterThan(25000);
    }
    expect(world.ground.targets.filter((t) => t.kind === 'tank').map((t) => t.variant).sort()).toEqual(['t72b3', 't72b3', 't72b3', 't80u', 't90am', 't90am']);
  });

  it('completes when eight armoured vehicles and four guns are destroyed, fails if the column gets through', () => {
    const world = new Battlespace();
    const player = jet(world, 'f16c', 0, -12000, 0, 0, 5000);
    setupGroundMission(world, terrain, 'cas', { n: -12000, e: 0, hdg: 0 }, catalog, { terrain } as unknown as World);
    const scenario = new BattleScenario('cas');
    scenario.step(0.1, world, player);
    expect(scenario.state).toBe('running');
    const armour = world.ground.targets.filter((t) => t.team === 1 && ['tank', 'ifv', 'apc'].includes(t.kind)), guns = world.ground.targets.filter((t) => t.kind === 'spg' || t.kind === 'mlrs');
    for (const t of armour.slice(0, 8)) t.health = 0;
    for (const t of guns.slice(0, 3)) t.health = 0;
    scenario.step(0.1, world, player);
    expect(scenario.state).toBe('running');
    guns[3].health = 0;
    scenario.step(0.1, world, player);
    expect(scenario.state).toBe('complete');
  });

  it('fails when the battery destroys the whole friendly line', () => {
    const world = new Battlespace();
    const player = jet(world, 'f16c', 0, -12000, 0, 0, 5000);
    setupGroundMission(world, terrain, 'cas', { n: -12000, e: 0, hdg: 0 }, catalog, { terrain } as unknown as World);
    const scenario = new BattleScenario('cas');
    for (const t of world.ground.targets.filter((x) => x.team === 0)) t.health = 0;
    scenario.step(0.1, world, player);
    expect(scenario.state).toBe('failed');
    expect(scenario.progress).toBe('THE FRIENDLY LINE HAS BEEN DESTROYED');
  });
});
