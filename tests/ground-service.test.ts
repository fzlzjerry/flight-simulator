import { describe, expect, it, vi } from 'vitest';
import { Aircraft } from '../src/sim/Aircraft';
import { Battlespace } from '../src/sim/combat/Battlespace';
import { GroundService } from '../src/sim/service/GroundService';
import { defaultWorld, flatTerrain } from '../src/sim/World';
import { trimGround } from '../src/sim/trim';
import { neutralCommand } from '../src/sim/control';
import { RUNWAY } from '../src/world/runway';
import { LAYOUTS, buildingKey } from '../src/world/airfieldLayout';
import { loadAircraftData, loadWeapons } from './helpers/load';
import { COMBAT } from '../src/sim/combat/tuning';

const catalog = loadWeapons(), DT = 1 / 240;
function parked(id = 'f16c', fraction = 0.2, team = 0) {
  const world = new Battlespace();
  const ac = new Aircraft(loadAircraftData(id), defaultWorld(flatTerrain(RUNWAY.elevation)));
  ac.loadStores(undefined, catalog);
  const trim = trimGround(ac, { north: 150, east: 0, heading: 0, fuelFraction: fraction, power: 0 });
  if (!trim.converged) throw new Error('Ground-service fixture must sit on its wheels');
  ac.cmd = { ...neutralCommand(), throttle: 0, gearDown: true, brakeL: 1, brakeR: 1 };
  const owner = world.add(ac, team, 'player', null), service = new GroundService(owner);
  service.configure({ fuelFraction: 0.5 }, catalog);
  return { world, ac, owner, service };
}

describe('ground service admission', () => {
  it.each([0, 1])('serves team %i only on its own or policy-approved neutral field', (team) => {
    const { world, service } = parked('f16c', 0.2, team), structures = world.ground.structures;
    service.configurePolicy({ structures });
    expect(service.eligibility().ready).toBe(team === 0);
    structures.teams.set(RUNWAY.id, team);
    expect(service.eligibility().ready).toBe(true);
    structures.teams.set(RUNWAY.id, 1 - team);
    expect(service.eligibility()).toEqual({ ready: false, reason: 'ENEMY BASE — SERVICE UNAVAILABLE' });
    structures.teams.clear(); service.configurePolicy({ structures, neutral: 'none' });
    expect(service.request()).toBe(false);
    service.configurePolicy({ structures, neutral: 'all' }); expect(service.request()).toBe(true);
  });

  it.each(['tank', 'hangar'] as const)('reports total %s loss without closing the field', (kind) => {
    const { world, service } = parked(), structures = world.ground.structures;
    const layout = LAYOUTS.find((l) => l.field.id === RUNWAY.id)!;
    const health = layout.buildings.flatMap((b, i): [string, number][] => b.kind === kind ? [[buildingKey(layout, i), 0]] : []);
    expect(health.length).toBeGreaterThan(0);
    structures.apply({ health, teams: [] });
    service.configurePolicy({ structures, degradeFacilities: true });
    expect(service.snapshot().fieldIntegrity).toMatchObject({ fuelDegraded: kind === 'tank', repairDegraded: kind === 'hangar', tower: 1 });
    expect(service.request()).toBe(true);
    service.step(service.duration_s);
    expect(service.snapshot()).toMatchObject({ state: 'servicing', progress: 0.5, remaining_s: service.duration_s });
    service.step(service.duration_s); expect(service.state).toBe('complete');
  });

  it.each([0.2, 0.8])('fills mounted tanks and never removes excess internal fuel (%s initial)', (initial) => {
    const { ac, owner, service } = parked(), mm = ac.massModel, internal = mm.fuelCapacity;
    ac.loadStores('ferry', catalog);
    expect(trimGround(ac, { north: 150, east: 0, heading: 0, fuelFraction: initial, power: 0 }).converged).toBe(true);
    mm.setFuelFraction(initial);
    const external = mm.externalFuel;
    mm.burn(external * 0.6); mm.update();
    const advance = (s: number) => {
      for (let i = 0; i < Math.round(s / DT); i++) {
        ac.step(DT, { ...neutralCommand(), throttle: 0, gearDown: true, brakeL: 1, brakeR: 1 });
        ac.readState(owner.curr); service.step(DT);
      }
    };
    ac.freezeFuel = true; advance(2);
    service.configure({ fuelFraction: 0.5, loadout: 'ferry' }, catalog);
    expect(service.request(), service.eligibility().reason).toBe(true); advance(service.duration_s / 2);
    expect(service.active, service.message).toBe(true);
    expect(mm.externalFuel).toBeCloseTo(external * 0.7);
    expect(mm.fuelMass - mm.externalFuel).toBeCloseTo(internal * (initial + Math.max(0, 0.5 - initial) / 2));
    advance(service.duration_s / 2 + DT);
    expect(service.state, service.message).toBe('complete');
    expect(mm.externalFuel).toBeCloseTo(external);
    expect(mm.fuelMass - mm.externalFuel).toBeCloseTo(internal * Math.max(initial, 0.5));
  });
  it('requires the configured home runway, wheels down, stopped motion and idle throttle', () => {
    const { ac, owner, service } = parked();
    expect(service.eligibility().ready).toBe(true);
    owner.curr.pos.y = RUNWAY.width;
    expect(service.request()).toBe(false); expect(service.message).toContain('BASE RUNWAY');
    owner.curr.pos.y = 0; ac.wow = 0;
    expect(service.request()).toBe(false); expect(service.message).toContain('WHEELS');
    ac.wow = 3; ac.obs.vn = 2;
    expect(service.request()).toBe(false); expect(service.message).toContain('STOP');
    ac.obs.vn = 0; ac.cmd.throttle = 0.3;
    expect(service.request()).toBe(false); expect(service.message).toContain('IDLE');
  });

  it.each(['crash', 'pilot', 'detached'] as const)('does not repair or replenish an invalid aircraft: %s', (kind) => {
    const { ac, service } = parked();
    if (kind === 'crash') ac.crashed = true;
    if (kind === 'pilot') ac.damage.hitModule('cockpit', 1);
    if (kind === 'detached') ac.damage.hitModule('leftWing', 1);
    const before = ac.massModel.fuelMass;
    expect(service.request()).toBe(false); service.step(100);
    expect(ac.massModel.fuelMass).toBe(before); expect(service.active).toBe(false);
    if (kind === 'detached') expect(ac.damage.module('leftWing').detached).toBe(true);
  });

  it('validates the whole restoration fit before stopping an engine or touching stores', () => {
    const { ac, owner } = parked(), service = new GroundService(owner);
    const before = ac.stores.stations.map((s) => s.store?.id);
    expect(() => service.configure({ fuelFraction: 0.5, loadout: { imaginary: 'aim120c' } }, catalog)).toThrow();
    expect(service.request()).toBe(false);
    expect(ac.stores.stations.map((s) => s.store?.id)).toEqual(before);
    expect(ac.engines[0].cutoff).toBe(false);
  });
});

describe('timed in-place service', () => {
  it('adds fuel gradually, only restores inventory/repair at completion and preserves the ongoing encounter', () => {
    const { world, ac, owner, service } = parked();
    const station = ac.stores.stations.find((s) => s.weapon)!;
    const desired = ac.stores.stations.map((s) => s.store?.id);
    ac.releaseStore(station.id); ac.stores.consumeGunRound(); owner.countermeasures.flares = owner.countermeasures.chaff = 0;
    owner.defense.towedRemaining = 0; owner.defense.heat = 0.9; owner.defense.cooling = true;
    ac.damage.hitModule('engine0', 0.4); ac.damage.module('engine0').fire = 0.3; ac.damage.extinguishers = 0;
    owner.kills = 3; world.time = 42; world.scenario.progress = 'OBJECTIVE STILL RUNNING';
    const enemy = world.add(new Aircraft(loadAircraftData('su27')), 1, 'enemy', null);
    const before = { pos: owner.curr.pos.toArray(), quat: { ...owner.curr.quat }, time: ac.body.time, fuel: ac.massModel.fuelMass, version: ac.damage.version, gun: ac.stores.gun!.rounds };
    const spawn = vi.spyOn(ac, 'spawn'), resetWorld = vi.spyOn(world, 'clear');
    expect(service.request()).toBe(true);
    expect(ac.engines.every((e) => e.cutoff && !e.running && e.thrust === 0)).toBe(true);
    service.step(10);
    expect(service.active).toBe(true); expect(service.progress).toBeCloseTo(1 / 3);
    expect(ac.massModel.fuelMass).toBeGreaterThan(before.fuel);
    expect(ac.massModel.fuelMass).toBeLessThan(ac.massModel.fuelCapacity * 0.5);
    expect(station.weapon).toBeNull(); expect(owner.countermeasures.flares).toBe(0); expect(ac.stores.gun!.rounds).toBe(before.gun);
    expect(ac.damage.health('engine0')).toBeLessThan(1); expect(ac.damage.module('engine0').fire).toBe(0);
    service.step(20);
    expect(service.state).toBe('complete'); expect(service.active).toBe(false);
    expect(ac.massModel.fuelMass).toBeCloseTo(ac.massModel.fuelCapacity * 0.5, 6);
    expect(ac.stores.stations.map((s) => s.store?.id)).toEqual(desired);
    expect(ac.stores.gun!.rounds).toBe(ac.stores.gun!.capacity);
    expect(owner.countermeasures.flares).toBe(owner.sensors.config.countermeasures.flares);
    expect(owner.countermeasures.chaff).toBe(owner.sensors.config.countermeasures.chaff);
    expect(owner.defense.towedRemaining).toBe(COMBAT.defense.towedCount);
    expect(owner.defense.heat).toBe(0); expect(owner.defense.cooling).toBe(false);
    expect(ac.damage.severity).toBe('intact'); expect(ac.damage.extinguishers).toBe(2); expect(ac.damage.version).toBeGreaterThan(before.version);
    expect(owner.curr.pos.toArray()).toEqual(before.pos); expect({ ...owner.curr.quat }).toEqual(before.quat); expect(ac.body.time).toBe(before.time);
    expect(spawn).not.toHaveBeenCalled(); expect(resetWorld).not.toHaveBeenCalled();
    expect(world.time).toBe(42); expect(world.aircraft).toContain(enemy); expect(owner.kills).toBe(3); expect(world.scenario.progress).toBe('OBJECTIVE STILL RUNNING');
  });

  it('does not drain fuel above the configured departure quantity or advance on a paused zero-dt call', () => {
    const { ac, service } = parked('f16c', 0.8), before = ac.massModel.fuelMass;
    expect(service.request()).toBe(true); service.step(0);
    expect(service.progress).toBe(0); expect(ac.massModel.fuelMass).toBe(before);
    service.step(30); expect(ac.massModel.fuelMass).toBe(before);
  });

  it('restores the configured mixed departure fit including depleted game bombs, not a default air-to-air fit', () => {
    const { ac, service } = parked();
    ac.loadStores('ground-attack', catalog);
    service.configure({ fuelFraction: 0.5, loadout: 'ground-attack' }, catalog);
    const before = ac.stores.stations.map((s) => s.store?.id);
    for (const station of ac.stores.stations.filter((s) => s.bomb)) ac.stores.releaseBomb(station.id);
    ac.massModel.setStores(ac.stores.masses);
    expect(ac.stores.stations.some((s) => s.bomb)).toBe(false);
    expect(service.request()).toBe(true); service.step(30);
    expect(ac.stores.stations.map((s) => s.store?.id)).toEqual(before);
    expect(ac.stores.stations.filter((s) => s.bomb)).toHaveLength(2);
  });

  it('can complete with real ground physics, brakes held, without teleporting or resetting the aircraft', () => {
    const { ac, owner, service } = parked();
    const before = owner.curr.pos.clone(), spawn = vi.spyOn(ac, 'spawn');
    expect(service.request()).toBe(true);
    for (let i = 0; i < 31 / DT && service.active; i++) {
      ac.step(DT, { ...neutralCommand(), throttle: 0, gearDown: true, brakeL: 1, brakeR: 1 });
      ac.readState(owner.curr); service.step(DT);
    }
    expect(service.state, service.message).toBe('complete'); expect(ac.crashed).toBe(false);
    expect(spawn).not.toHaveBeenCalled(); expect(owner.curr.pos.clone().sub(before).length()).toBeLessThan(0.5);
  });
});

describe('cancellation and engine restoration', () => {
  it.each(['motion', 'airborne', 'throttle', 'fire', 'hit'] as const)('cancels service on %s without giving the remaining replenishment', (kind) => {
    const { ac, owner, service } = parked();
    ac.damage.hitModule('controls', 0.1); owner.countermeasures.flares = 0;
    expect(service.request()).toBe(true); service.step(5);
    if (kind === 'motion') ac.obs.vn = 3;
    if (kind === 'airborne') ac.wow = 0;
    if (kind === 'throttle') ac.cmd.throttle = 0.3;
    if (kind === 'fire') owner.gun.trigger = true;
    if (kind === 'hit') ac.damage.hitModule('controls', 0.1);
    service.step(DT);
    expect(service.state).toBe('cancelled'); expect(owner.countermeasures.flares).toBe(0);
    expect(ac.damage.health('controls')).toBeLessThan(1);
    expect(ac.massModel.fuelMass).toBeLessThan(ac.massModel.fuelCapacity * 0.5);
    expect(ac.engines[0].cutoff).toBe(false);
  });

  it('restarts a fuel-exhausted engine while preserving a deliberately cut-off engine', () => {
    const { ac, service } = parked('su27', 0);
    ac.engines[1].cutoff = true;
    expect(ac.engines[0].running).toBe(false);
    expect(service.request()).toBe(true); service.step(30);
    expect(ac.engines[0].cutoff).toBe(false); expect(ac.engines[0].running).toBe(true); expect(ac.engines[0].thrust).toBeGreaterThan(0);
    expect(ac.engines[1].cutoff).toBe(true); expect(ac.engines[1].running).toBe(false); expect(ac.engines[1].thrust).toBe(0);
  });

  it('restores cutoff flags on manual cancellation and cannot turn a new engine failure back on', () => {
    const { ac, service } = parked();
    expect(service.request()).toBe(true); ac.damage.hitModule('engine0', 1); service.step(DT);
    expect(service.state).toBe('cancelled'); expect(ac.engines[0].cutoff).toBe(false);
    expect(ac.engines[0].running).toBe(false); expect(ac.engines[0].thrust).toBe(0);
  });

  it('clears temporary service cutoffs before a new flight resets the same aircraft', () => {
    const { ac, service } = parked();
    expect(service.request()).toBe(true); expect(ac.engines[0].cutoff).toBe(true);
    service.reset();
    expect(service.state).toBe('idle'); expect(ac.engines[0].cutoff).toBe(false);
    ac.spawn({ pos: [0, 0, -3000], V: 220, heading: 0, fuelFraction: 0.5, power: 50 });
    expect(ac.engines[0].running).toBe(true); expect(ac.engines[0].thrust).toBeGreaterThan(0);
  });
});
