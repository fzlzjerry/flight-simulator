import { describe, expect, it } from 'vitest';
import { Aircraft } from '../src/sim/Aircraft';
import { defaultWorld, flatTerrain } from '../src/sim/World';
import { Battlespace } from '../src/sim/combat/Battlespace';
import { BattleScenario } from '../src/sim/combat/Scenario';
import { setupGroundMission } from '../src/sim/combat/GroundMission';
import { Shell } from '../src/sim/combat/Guns';
import { Vec3 } from '../src/sim/math/vec3';
import { trimGround } from '../src/sim/trim';
import { RUNWAY } from '../src/world/runway';
import { Menu, type SpawnChoice } from '../src/ui/Menu';
import { loadAircraftData, loadWeapons } from './helpers/load';

const catalog = loadWeapons();
function fixture() {
  const world = new Battlespace(), terrain = flatTerrain(RUNWAY.elevation);
  const ac = new Aircraft(loadAircraftData('f16c'), defaultWorld(terrain));
  ac.loadStores('ground-attack', catalog); ac.spawn({ pos: [-7000, 2500, -1000], V: 180, heading: 0 });
  const player = world.add(ac, 0, 'player', null);
  player.service.configure({ fuelFraction: 0.5, loadout: 'ground-attack' }, catalog);
  return { world, terrain, ac, player };
}
function destroyObjectives(world: Battlespace, player: ReturnType<typeof fixture>['player']) {
  for (const target of world.ground.targets)
    world.ground.resolveDamage({ target, fraction: 1, pos: target.pos.clone() }, player, 'fixture', target.maxHealth * 2);
}

describe('ground mission integration', () => {
  it('builds briefing targets and preserves bombs/service in the normal battle snapshot', () => {
    const { world, terrain, player } = fixture(); setupGroundMission(world, terrain, 'ground-training');
    expect(world.ground.targets.map((target) => target.kind)).toEqual(['warehouse', 'vehicle']);
    for (const target of world.ground.targets) expect(-target.pos.z - target.half.z).toBeCloseTo(RUNWAY.elevation);
    const snapshot = world.snapshot();
    expect(snapshot.ground.targets).toHaveLength(2);
    expect(snapshot.aircraft[0].stores.filter((store) => store.bomb)).toHaveLength(2);
    expect(snapshot.aircraft[0].service.active).toBe(false);
    const release = world.ground.release(player); expect(release.ok).toBe(true);
    world.step(1 / 240);
    expect(world.events.some((event) => event.kind === 'launch' && event.weaponKind === 'bomb')).toBe(true);
    expect(world.shots).toHaveLength(0); // Bomb events must not masquerade as missile seeker outcomes.
    expect(world.snapshot().ground.bombs).toHaveLength(1);
  });

  it('completes the range only after its actual ground objectives are destroyed', () => {
    const { world, terrain, player } = fixture(); world.scenario = new BattleScenario('ground-training');
    world.scenario.step(0.1, world, player); expect(world.scenario.state).toBe('running');
    setupGroundMission(world, terrain, 'ground-training'); world.scenario.step(0.1, world, player);
    expect(world.scenario.progress).toContain('0 / 2');
    destroyObjectives(world, player); world.scenario.step(0.1, world, player);
    expect(world.scenario.state).toBe('complete'); expect(world.ground.killsFor(player.id)).toBe(2);
  });

  it('requires recovery at base after the strike, without requiring every airborne opponent to die', () => {
    const { world, terrain, ac, player } = fixture(); world.scenario = new BattleScenario('ground-strike');
    setupGroundMission(world, terrain, 'ground-strike');
    const enemy = new Aircraft(loadAircraftData('su27'), defaultWorld(terrain));
    enemy.spawn({ pos: [12000, 0, -5000], V: 220, heading: 0 }); world.add(enemy, 1, 'air patrol', null);
    destroyObjectives(world, player); world.scenario.step(0.1, world, player);
    expect(world.scenario.state).toBe('running'); expect(world.scenario.progress).toContain('RETURN TO BASE');
    trimGround(ac, { north: 150, east: 0, heading: RUNWAY.heading, power: 0 }); player.resync();
    expect(ac.wow).toBeGreaterThanOrEqual(2);
    world.scenario.step(0.1, world, player);
    expect(world.scenario.state).toBe('complete'); expect(world.aircraft[1].alive).toBe(true);
  });

  it('routes a real cannon segment into the first ground target before the terrain behind it', () => {
    const { world, terrain, ac, player } = fixture();
    const target = world.ground.addTarget({ kind: 'warehouse', north: 500, east: 0, team: 1 }, terrain);
    ac.spawn({ pos: [300, 0, target.pos.z], V: 180, heading: 0, alpha: 0, pitch: 0 }); player.resync();
    const shell = new Shell().reset(8, player, ac.stores.gun!.data!, 1);
    for (let i = 0; i < 60 && !shell.dead; i++) shell.step(1 / 120, world);
    expect(shell.dead).toBe(true); expect(target.health).toBeLessThan(target.maxHealth);
    expect(world.ground.events.some((event) => event.kind === 'hit' && event.target === target.id)).toBe(true);
    expect(Vec3.sub(shell.pos, target.pos).length()).toBeLessThan(target.half.length() + 1);
  });

  it('allows a ground range with no air opponents but rejects a missile-only training loadout', () => {
    const data = loadAircraftData('f16c');
    const menu = Object.assign(Object.create(Menu.prototype), { aircraft: [data], weapons: catalog }) as Menu;
    const choice: SpawnChoice = { id: 'f16c', start: 'air', alt: 1000, speedKmh: 650, heading: 0, scenario: 'ground-training',
      opponents: { count: 0, type: 'same', behaviour: 'target', seed: 1 }, loadout: data.stores!.loadouts['ground-attack'] };
    expect(() => menu.validateChoice(choice)).not.toThrow();
    expect(() => menu.validateChoice({ ...choice, loadout: data.stores!.loadouts[data.stores!.defaultLoadout] })).toThrow(/needs bombs/);
    expect(() => menu.validateChoice({ ...choice, scenario: 'dogfight' })).toThrow(/at least one opponent/);
  });
});
