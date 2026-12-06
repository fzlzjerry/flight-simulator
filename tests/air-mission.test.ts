import { describe, expect, it, vi } from 'vitest';
import type * as THREE from 'three';
import { BattleView } from '../src/app/BattleView';
import type { Sky } from '../src/render/sky/Sky';
import { AiPilot } from '../src/control/AiPilot';
import { Battlespace } from '../src/sim/combat/Battlespace';
import { AirMission, type AirMissionId, type AirMissionSpawn } from '../src/sim/combat/AirMission';
import { BattleScenario, SCENARIOS } from '../src/sim/combat/Scenario';
import { defaultWorld } from '../src/sim/World';
import { catalog, jet } from './helpers/combat';
import { loadAircraftData } from './helpers/load';

const START = { n: 0, e: 0, alt: 4000, hdg: 0, V: 220 };
describe('single-target training outcomes', () => {
  it('a wrong-method destruction ends training immediately; later hits cannot reverse it', () => {
    const world = new Battlespace(), player = jet(world, 'f16c', 0), target = jet(world, 'su27', 1);
    const mission = new BattleScenario('missile-training');
    const event = { source: player.id, target: target.id, weapon: 'fixture', pos: [0, 0, 0] as [number, number, number], strength: 1, modules: [] };
    world.pushEvent({ ...event, kind: 'hit', weaponKind: 'gun' });
    world.pushEvent({ ...event, kind: 'kill', weaponKind: 'gun' });
    mission.step(0.1, world, player);
    expect(mission.snapshot()).toMatchObject({ state: 'failed', progress: 'TRAINING TARGET DESTROYED BEFORE OBJECTIVE MET' });
    world.pushEvent({ ...event, kind: 'launch', seekerType: 'arh', missile: 1 });
    world.pushEvent({ ...event, kind: 'hit', missile: 1 });
    mission.step(0.1, world, player);
    expect(mission.state).toBe('failed');
  });
  it('reports a target crash without needing a kill event', () => {
    const world = new Battlespace(), player = jet(world, 'f16c', 0), target = jet(world, 'su27', 1);
    const mission = new BattleScenario('radar-training');
    target.ac.crashed = true;
    mission.step(0.1, world, player);
    expect(mission.snapshot()).toMatchObject({ state: 'failed', progress: 'TRAINING TARGET CRASHED' });
  });
  it('ignores a hit on the wrong aircraft but credits a qualifying lethal hit on the training target', () => {
    const world = new Battlespace(), player = jet(world, 'f16c', 0), target = jet(world, 'su27', 1), friend = jet(world, 'f16c', 0);
    const mission = new BattleScenario('gun-training'), hit = { source: player.id, kind: 'hit' as const, weaponKind: 'gun' as const, weapon: 'fixture', pos: [0, 0, 0] as [number, number, number], strength: 1, modules: [] };
    world.pushEvent({ ...hit, target: friend.id });
    mission.step(0.1, world, player);
    expect(mission.state).toBe('running');
    target.ac.damage.hitModule('cockpit', 1);
    world.pushEvent({ ...hit, target: target.id }); world.pushEvent({ ...hit, kind: 'kill', target: target.id });
    mission.step(0.1, world, player);
    expect(mission.snapshot()).toMatchObject({ state: 'complete', progress: 'TARGET HIT' });
  });
});
function setup(id: AirMissionId, seed = 9) {
  const world = new Battlespace(), player = jet(world, 'f16c', 0, 0, 0, 0, START.alt);
  player.controller = null; world.scenario = new BattleScenario(id, seed);
  const mission = world.scenario.airMission!, requests: AirMissionSpawn[] = [];
  mission.start(world, player, START, (request) => {
    requests.push(request);
    const entity = jet(world, request.role === 'escort' ? 'f16c' : 'su27', request.team, request.position[0], request.position[1], request.heading, -request.position[2]);
    if (!request.armed) { entity.ac.stores.clear(); entity.ac.massModel.setStores(entity.ac.stores.masses); }
    return entity;
  });
  const advance = (seconds: number) => { world.time += seconds; world.scenario.step(seconds, world, player); };
  const stopPrimaries = () => {
    for (const id of mission.snapshot().targetIds) world.aircraft.find((e) => e.id === id)?.ac.damage.hitModule('cockpit', 1);
  };
  return { world, player, mission, requests, advance, stopPrimaries };
}

describe('air mission lifecycle and reinforcement gates', () => {
  it('registers distinct playable escort, defense and border scenarios', () => {
    for (const id of ['escort', 'airspace-defense', 'border-intercept'] as const) {
      expect(SCENARIOS.find((s) => s.id === id)?.training).toBe(false);
      expect(new BattleScenario(id).airMission?.id).toBe(id);
    }
  });

  it('an empty first defense wave waits for scheduled reinforcements instead of winning early', () => {
    const { world, mission, advance, stopPrimaries } = setup('airspace-defense');
    expect(mission.snapshot()).toMatchObject({ wave: 1, totalWaves: 2, remainingTargets: 2 });
    stopPrimaries(); advance(1);
    expect(world.scenario.state).toBe('running'); expect(mission.phase).toBe('AWAITING REINFORCEMENTS');
    advance(39);
    expect(mission.snapshot()).toMatchObject({ wave: 2, remainingTargets: 2 });
    expect(mission.snapshot().notice).toContain('REINFORCEMENTS');
    stopPrimaries(); advance(0.1);
    expect(world.scenario.state).toBe('complete'); expect(world.scenario.progress).toContain('WAVES REPELLED');
  });

  it('has a recoverable defense-area grace period, then fails after a continuous departure', () => {
    const { world, player, advance } = setup('airspace-defense');
    player.curr.pos.x = 26000; advance(8); expect(world.scenario.state).toBe('running');
    player.curr.pos.x = 0; advance(1); expect(world.scenario.progress).not.toContain('GRACE');
    player.curr.pos.x = 26000; advance(11); expect(world.scenario.state).toBe('running');
    advance(1); expect(world.scenario.state).toBe('failed'); expect(world.scenario.progress).toContain('ABANDONED');
  });

  it('escort success requires the mission aircraft at the exit and both scheduled waves released', () => {
    const { world, mission, advance } = setup('escort');
    const escort = world.aircraft.find((e) => e.id === mission.snapshot().protectedId)!;
    escort.curr.pos.x = 30500; advance(1);
    expect(world.scenario.state).toBe('running'); expect(mission.snapshot().wave).toBe(1);
    advance(44); expect(world.scenario.state).toBe('complete');
    // It is an escort objective: hostile fighters need not all have been destroyed.
    expect(world.aircraft.some((e) => e.team === 1 && e.alive)).toBe(true);
  });

  it('losing the escort fails even when the attacking group has already been destroyed', () => {
    const { world, mission, advance } = setup('escort');
    for (const e of world.aircraft.filter((e) => e.team === 1)) e.ac.damage.hitModule('cockpit', 1);
    world.aircraft.find((e) => e.id === mission.snapshot().protectedId)!.ac.damage.hitModule('cockpit', 1);
    advance(0.1); expect(world.scenario.state).toBe('failed'); expect(world.scenario.progress).toContain('ESCORT AIRCRAFT LOST');
  });

  it('a live raider crossing the boundary fails immediately', () => {
    const { world, mission, advance } = setup('border-intercept');
    const raider = world.aircraft.find((e) => e.id === mission.snapshot().targetIds[0])!;
    raider.curr.pos.x = 1999; advance(0.1);
    expect(world.scenario.state).toBe('failed'); expect(world.scenario.progress).toContain('CROSSED');
  });

  it('stopping the first raider does not skip the second group; escorts do not count as raiders', () => {
    const { world, mission, advance, stopPrimaries } = setup('border-intercept');
    stopPrimaries(); advance(1); expect(world.scenario.state).toBe('running');
    advance(29); expect(mission.snapshot()).toMatchObject({ wave: 2, remainingTargets: 1 });
    stopPrimaries(); advance(0.1);
    expect(world.scenario.state).toBe('complete');
    expect(world.aircraft.some((e) => e.team === 1 && e.alive)).toBe(true);
  });

  it.each(['escort', 'airspace-defense', 'border-intercept'] as const)('%s fails on player loss or a missed deadline', (id) => {
    const loss = setup(id); loss.player.ac.crashed = true; loss.advance(0.1);
    expect(loss.world.scenario.state).toBe('failed'); expect(loss.mission.state).toBe('failed');
    const late = setup(id); late.advance(201);
    expect(late.world.scenario.state).toBe('failed'); expect(late.world.scenario.progress).toContain('TIME EXPIRED');
  });

  it('holds all mission clocks and wave releases on a zero-dt paused step', () => {
    const { world, player, mission } = setup('airspace-defense'), before = mission.snapshot();
    world.scenario.step(0, world, player);
    expect(mission.snapshot()).toEqual(before);
  });

  it('same seed reproduces spawn requests and snapshots expose static mission geometry, not hidden target positions', () => {
    const a = setup('border-intercept', 17), b = setup('border-intercept', 17), c = setup('border-intercept', 18);
    expect(a.requests).toEqual(b.requests); expect(a.requests).not.toEqual(c.requests);
    const snapshot = a.mission.snapshot(); snapshot.markers[0].position[0] = 1e8;
    expect(a.mission.snapshot().markers[0].position[0]).toBe(2000);
    expect(a.mission.snapshot()).not.toHaveProperty('aircraftPositions');
    expect(JSON.parse(JSON.stringify(a.world.scenario.snapshot()))).toEqual(a.world.scenario.snapshot());
  });

  it('a new encounter has fresh waves and an old mission cannot inject reinforcements after a world reset', () => {
    const { world, player, mission } = setup('escort'); world.clear();
    const replacement = jet(world, 'f16c', 0);
    mission.step(60, world, replacement);
    expect(world.aircraft).toEqual([replacement]); expect(mission.state).toBe('failed');
    const fresh = new AirMission('escort', 9);
    expect(fresh.snapshot()).toMatchObject({ elapsed_s: 0, wave: 0, protectedId: null, targetIds: [] });
    expect(world.aircraft).not.toContain(player);
  });
});

describe('mission aircraft role and rendering registration integration', () => {
  it('spawns clean route roles, observation-driven combat roles and registers initial and reinforced actors', () => {
    const world = new Battlespace(), player = jet(world, 'f16c', 0);
    player.controller = null; world.scenario = new BattleScenario('escort', 5);
    const view = new BattleView({} as THREE.Scene, {} as Sky, '/');
    // No render surface/assets in this test; verify the normal registration hook is used for every new actor.
    const sync = vi.spyOn(view, 'sync').mockImplementation(() => {});
    const started = view.setupAirMission(world, player, [loadAircraftData('f16c'), loadAircraftData('su27')], defaultWorld(), START,
      (ac) => ac.loadStores(undefined, catalog));
    expect(started).toBe(true); expect(sync).toHaveBeenCalledTimes(2);
    const mission = world.scenario.airMission!, escort = world.aircraft.find((e) => e.id === mission.snapshot().protectedId)!;
    expect((escort.controller as AiPilot).opts).toMatchObject({ behaviour: 'target', allowRecovery: false });
    expect(escort.ac.stores.stations.every((s) => s.store === null)).toBe(true); expect(escort.ac.stores.gun?.rounds ?? 0).toBe(0);
    const attacker = world.aircraft.find((e) => e.team !== player.team)!;
    expect((attacker.controller as AiPilot).opts).toMatchObject({ behaviour: 'combat', assignedMissionTargetId: escort.id });
    expect(attacker.sensors.tracks).toHaveLength(0); // a mission role grants no detections
    world.scenario.step(45, world, player);
    expect(sync).toHaveBeenCalledTimes(3);
    expect(world.aircraft.filter((e) => e.team !== player.team)).toHaveLength(2);
  });

  it('flies the clean escort to its exit with real physics and identifies the later wave through real sensors', () => {
    const world = new Battlespace(), player = jet(world, 'f16c', 0, 0, 0, 0, START.alt);
    player.controller = null; world.scenario = new BattleScenario('escort', 5);
    const view = new BattleView({} as THREE.Scene, {} as Sky, '/');
    vi.spyOn(view, 'sync').mockImplementation(() => {});
    // Isolate the route/registration test from player combat skill: attackers fly their real controllers clean.
    view.setupAirMission(world, player, [loadAircraftData('f16c'), loadAircraftData('su27')], defaultWorld(), START, () => {});
    const mission = world.scenario.airMission!, escort = world.aircraft.find((e) => e.id === mission.snapshot().protectedId)!;
    let reinforcementObserved = false, reinforcementIdentifiesPlayer = false;
    for (let tick = 0; tick < 180 * 240 && world.scenario.state === 'running'; tick++) {
      world.step(1 / 240);
      const reinforcement = world.aircraft.find((e) => e.name.includes('Wave 2'));
      if (reinforcement) {
        expect(world.knownHostiles.has(reinforcement.id)).toBe(true);
        reinforcementObserved ||= player.sensors.identity(reinforcement.id).affiliation === 'hostile';
        reinforcementIdentifiesPlayer ||= reinforcement.sensors.identity(player.id).affiliation === 'hostile';
      }
    }
    expect(world.scenario.state, world.scenario.progress).toBe('complete');
    expect(world.time).toBeGreaterThan(90); expect(world.time).toBeLessThan(160);
    expect(escort.curr.pos.x).toBeGreaterThanOrEqual(30000); expect(Math.abs(escort.curr.pos.y)).toBeLessThan(2500);
    expect(escort.alive).toBe(true); expect(Math.abs(escort.ac.obs.alt - START.alt)).toBeLessThan(300);
    expect((escort.controller as AiPilot).opts.behaviour).toBe('target');
    expect(escort.ac.stores.stations.every((s) => s.store === null)).toBe(true); expect(escort.ac.stores.gun?.rounds ?? 0).toBe(0);
    expect(reinforcementObserved).toBe(true); expect(reinforcementIdentifiesPlayer).toBe(true);
  }, 20000);
});
