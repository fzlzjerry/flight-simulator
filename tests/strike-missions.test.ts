import { describe, expect, it } from 'vitest';
import { Aircraft } from '../src/sim/Aircraft';
import { defaultWorld, flatTerrain } from '../src/sim/World';
import { Battlespace } from '../src/sim/combat/Battlespace';
import { AIRFIELD_STRIKE_KEYS, BattleScenario } from '../src/sim/combat/Scenario';
import { setupGroundMission } from '../src/sim/combat/GroundMission';
import { isRadar } from '../src/sim/combat/GroundCombat';
import { Vec3 } from '../src/sim/math/vec3';
import { Menu, type SpawnChoice } from '../src/ui/Menu';
import { loadAircraftData, loadWeapons } from './helpers/load';

const catalog = loadWeapons();
function mission(id: 'sead' | 'convoy-strike', loadout: string) {
  const world = new Battlespace(), terrain = flatTerrain(0);
  const ac = new Aircraft(loadAircraftData('f16c'), defaultWorld(terrain));
  ac.loadStores(loadout, catalog); ac.spawn({ pos: [0, 0, -6000], V: 230, heading: 0 });
  const player = world.add(ac, 0, 'player', null);
  world.scenario = new BattleScenario(id, 1);
  setupGroundMission(world, terrain, id, { n: 0, e: 0, hdg: 0 }, catalog, ac.world);
  return { world, ac, player };
}

describe('SEAD and convoy missions', () => {
  it('fails as soon as the quota is impossible, even with one intercepted and one still moving', () => {
    const { world, player } = mission('convoy-strike', 'Maverick');
    const convoy = world.ground.targets.filter((t) => t.name.startsWith('Convoy'));
    convoy[0].health = 0;
    for (const t of convoy.slice(1, 3)) {
      for (let i = 0; i < (t.specification().route?.length ?? 0); i++) t.drive(1e6);
      expect(t.arrived).toBe(true);
      t.health = 0;
      Object.defineProperty(t, 'escaped', { value: undefined });
    }
    world.scenario.step(0.1, world, player);
    expect(world.scenario.snapshot()).toMatchObject({ state: 'failed', progress: 'THE CONVOY GOT THROUGH' });
  });
  it('counts unique authored Northfield facility keys, not other fields or unrelated scenery', () => {
    const world = new Battlespace(), ac = new Aircraft(loadAircraftData('f16c'), defaultWorld(flatTerrain(0)));
    const player = world.add(ac, 0, 'player', null), scenario = new BattleScenario('airfield-strike');
    const ruins = world.ground.structures.ruins;
    expect(AIRFIELD_STRIKE_KEYS.length).toBeGreaterThan(1);
    for (const key of AIRFIELD_STRIKE_KEYS) ruins.set(key.replace('north:', 'home:'), true);
    ruins.set('north:not-an-objective', true);
    ruins.set(AIRFIELD_STRIKE_KEYS[0], true); ruins.set(AIRFIELD_STRIKE_KEYS[0], true);
    scenario.step(0.1, world, player);
    expect(scenario.snapshot()).toMatchObject({ state: 'running', progress: `NORTHFIELD FACILITIES 1 / ${AIRFIELD_STRIKE_KEYS.length}` });
    for (const key of AIRFIELD_STRIKE_KEYS.slice(1)) ruins.set(key, true);
    scenario.step(0.1, world, player);
    expect(scenario.state).toBe('complete');
  });
  it('SEAD places an SA-11 battery and an SA-15 ahead and completes when every SAM radar is down', () => {
    const { world, player } = mission('sead', 'SEAD');
    expect(world.sams.map((s) => s.system.id)).toEqual(['sa11', 'sa15']);
    const radars = world.ground.targets.filter(isRadar);
    expect(radars.length).toBe(3); // the SA-11's search radar and TELAR, the Tor
    for (const s of world.sams) expect(s.radarPos!.x).toBeGreaterThan(40000);
    world.scenario.step(0.1, world, player);
    expect(world.scenario.progress).toMatch(/^SAM RADARS 0 \/ 3/);
    for (const t of radars) world.ground.resolveDamage({ target: t, fraction: 1, pos: t.pos.clone() }, player, 'fixture', t.maxHealth * 2);
    world.scenario.step(0.1, world, player);
    expect(world.scenario.state).toBe('complete');
  });
  it('SEAD fails when the clock runs out with a radar standing', () => {
    const { world, player } = mission('sead', 'SEAD');
    world.time = 401;
    world.scenario.step(0.1, world, player);
    expect(world.scenario.state).toBe('failed');
  });
  it('the convoy drives its route; two vehicles through fails the strike, three destroyed wins it', () => {
    const a = mission('convoy-strike', 'Maverick');
    const convoy = a.world.ground.targets.filter((t) => t.name.startsWith('Convoy'));
    expect(convoy).toHaveLength(4);
    const start = convoy[0].pos.clone();
    for (let i = 0; i < 40; i++) a.world.ground.step(0.25, a.world.aircraft);
    expect(Vec3.sub(convoy[0].pos, start).length()).toBeGreaterThan(100);
    for (const t of convoy.slice(0, 2)) for (let i = 0; i < 1000 && !t.arrived; i++) t.drive(1);
    expect(convoy[0].arrived && convoy[1].arrived).toBe(true);
    a.world.scenario.step(0.1, a.world, a.player);
    expect(a.world.scenario.state).toBe('failed');
    const b = mission('convoy-strike', 'Maverick');
    for (const t of b.world.ground.targets.filter((t) => t.name.startsWith('Convoy')).slice(0, 3))
      b.world.ground.resolveDamage({ target: t, fraction: 1, pos: t.pos.clone() }, b.player, 'fixture', t.maxHealth * 2);
    b.world.scenario.step(0.1, b.world, b.player);
    expect(b.world.scenario.state).toBe('complete');
  });
  it('the menu wants guided stores for SEAD, no air opponents, and a pod for laser bombs', () => {
    const data = loadAircraftData('f16c');
    const menu = Object.assign(Object.create(Menu.prototype), { aircraft: [data], weapons: catalog }) as Menu;
    const choice: SpawnChoice = { id: 'f16c', start: 'air', alt: 7000, speedKmh: 850, heading: 0, scenario: 'sead',
      opponents: { count: 0, type: 'same', behaviour: 'target', seed: 1 }, loadout: data.stores!.loadouts.SEAD };
    expect(() => menu.validateChoice(choice)).not.toThrow();
    expect(() => menu.validateChoice({ ...choice, loadout: data.stores!.loadouts['ground-attack'] })).toThrow(/anti-radiation/);
    const laser = { ...choice, scenario: 'convoy-strike' as const, loadout: data.stores!.loadouts['laser strike'] };
    expect(() => menu.validateChoice(laser)).toThrow(/targeting pod/);
    expect(() => menu.validateChoice({ ...laser, equipment: { hmd: false, towed: false, tgp: true } })).not.toThrow();
  });
});
