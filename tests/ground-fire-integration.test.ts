import { describe, expect, it } from 'vitest';
import { Aircraft } from '../src/sim/Aircraft';
import { Battlespace, type AircraftEntity } from '../src/sim/combat/Battlespace';
import { GameGroundProjectile, GROUND_FIRE } from '../src/sim/combat/GroundFire';
import { Vec3 } from '../src/sim/math/vec3';
import { defaultWorld, flatTerrain } from '../src/sim/World';
import { trimGround } from '../src/sim/trim';
import { neutralCommand } from '../src/sim/control';
import { RUNWAY } from '../src/world/runway';
import { loadAircraftData, loadWeapons } from './helpers/load';

const DT = 1 / 240, catalog = loadWeapons();
function fixture() {
  const world = new Battlespace(), terrain = flatTerrain(RUNWAY.elevation);
  world.seed = 3;
  const aircraft = (team: number, north: number, east: number) => {
    const ac = new Aircraft(loadAircraftData('f16c'), defaultWorld(terrain));
    ac.loadStores('ground-attack', catalog);
    ac.spawn({ pos: [north, east, -300], V: 0, heading: 0, alpha: 0, pitch: 0, power: 0 });
    // Player-style externally driven state stays fixed here, isolating the actual Battlespace collision/event bridge.
    return world.add(ac, team, 'integration fixture', null);
  };
  const victim = aircraft(0, -4200, 2500), attacker = aircraft(1, -9000, 4500);
  const source = world.ground.addTarget({ kind: 'aaa', north: -5000, east: 2500, heading: 0, team: 1 }, terrain);
  return { world, terrain, victim, attacker, source, aircraft };
}
function steps(world: Battlespace, seconds: number) { for (let i = 0; i < Math.round(seconds / DT); i++) world.step(DT); }
function hitFromGround(c: ReturnType<typeof fixture>) {
  const part = c.victim.ac.damage.module('cockpit');
  const local = part.pos.clone().add(new Vec3(0, 0, -part.half.z - 1)).sub(c.victim.ac.massModel.cg);
  const position = c.victim.curr.quat.rotate(local).add(c.victim.curr.pos);
  const velocity = c.victim.curr.quat.rotate(new Vec3(0, 0, 800));
  const projectile = new GameGroundProjectile(3_900_000 + c.world.ground.events.length, c.source, c.victim.id, position, velocity);
  c.world.ground.projectiles.push(projectile);
  c.world.step(DT);
  expect(projectile.dead).toBe(true);
  const event = c.world.events.findLast((e) => e.kind === 'hit' && e.target === c.victim.id && e.weapon === 'game-aa');
  expect(event).toBeDefined(); expect(event!.modules).toEqual(['cockpit']);
  return event!;
}
function recordAirHit(world: Battlespace, attacker: AircraftEntity, victim: AircraftEntity, damage: number) {
  victim.ac.damage.hitModule('cockpit', damage);
  world.recordGunHit(attacker, victim, 'fixture-air-gun', victim.curr.pos, 'cockpit');
}

describe('ground-fire Battlespace integration', () => {
  it('the real battle step drives bursts and maps one projectile collision to one aircraft hit', () => {
    const c = fixture(); steps(c.world, 2);
    expect(c.world.events.filter((e) => e.kind === 'ground-fire')).toHaveLength(GROUND_FIRE.burstRounds);
    expect(c.world.ground.projectiles.length).toBeGreaterThan(0);
    const before = c.victim.ac.damage.health('cockpit');
    const event = hitFromGround(c);
    expect(event).toMatchObject({ source: c.source.id, target: c.victim.id, weaponKind: 'gun' });
    expect(c.victim.ac.damage.health('cockpit')).toBeCloseTo(before - GROUND_FIRE.damage / c.victim.ac.damage.module('cockpit').resistance, 10);
    expect(c.victim.lastGroundDamage).toMatchObject({ source: c.source.id, team: c.source.team, weapon: 'game-aa', time: c.world.time });
    expect(c.victim.lastDamage).toBeNull();
    c.world.step(DT);
    expect(c.world.events.filter((e) => e.kind === 'hit' && e.target === c.victim.id && e.weapon === 'game-aa')).toHaveLength(1);
  });
  it('a lethal AAA hit credits its ground source once instead of an older airborne attacker', () => {
    const c = fixture(); recordAirHit(c.world, c.attacker, c.victim, 0.9); c.world.step(DT);
    expect(c.victim.alive).toBe(true); expect(c.victim.lastDamage?.owner).toBe(c.attacker);
    hitFromGround(c);
    expect(c.victim.alive).toBe(false); expect(c.victim.killRecorded).toBe(true);
    const kills = c.world.events.filter((e) => e.kind === 'kill' && e.target === c.victim.id);
    expect(kills).toHaveLength(1); expect(kills[0]).toMatchObject({ source: c.source.id, weapon: 'game-aa' });
    expect(c.attacker.kills).toBe(0);
    steps(c.world, 0.1);
    expect(c.world.events.filter((e) => e.kind === 'kill' && e.target === c.victim.id)).toHaveLength(1);
  });
  it('a subsequent hostile airborne hit replaces ground credit and receives the later kill', () => {
    const c = fixture(); hitFromGround(c);
    expect(c.victim.lastGroundDamage?.source).toBe(c.source.id);
    recordAirHit(c.world, c.attacker, c.victim, 1); c.world.step(DT);
    expect(c.victim.lastGroundDamage).toBeNull(); expect(c.victim.lastDamage?.owner).toBe(c.attacker);
    const kill = c.world.events.find((e) => e.kind === 'kill' && e.target === c.victim.id)!;
    expect(kill).toMatchObject({ source: c.attacker.id, weapon: 'fixture-air-gun' }); expect(c.attacker.kills).toBe(1);
  });
  it('a friendly airborne finishing hit cannot steal a recent hostile ground hit', () => {
    const c = fixture(), friendly = c.aircraft(0, -9500, 5000);
    hitFromGround(c); recordAirHit(c.world, friendly, c.victim, 1); c.world.step(DT);
    expect(c.victim.lastGroundDamage?.source).toBe(c.source.id); expect(friendly.kills).toBe(0);
    const kill = c.world.events.find((e) => e.kind === 'kill' && e.target === c.victim.id)!;
    expect(kill).toMatchObject({ source: c.source.id, weapon: 'game-aa' });
  });
  it('completed service clears both damage sources so a later unrelated loss has no old kill credit', () => {
    const c = fixture(); recordAirHit(c.world, c.attacker, c.victim, 0.05); c.world.step(DT); hitFromGround(c);
    expect(c.victim.lastDamage).not.toBeNull(); expect(c.victim.lastGroundDamage).not.toBeNull();
    const parked = trimGround(c.victim.ac, { north: 150, east: 0, heading: RUNWAY.heading, power: 0 });
    expect(parked.converged).toBe(true); c.victim.resync();
    c.victim.ac.cmd = { ...neutralCommand(), throttle: 0, gearDown: true, brakeL: 1, brakeR: 1 };
    c.victim.service.configure({ fuelFraction: 0.5, loadout: 'ground-attack' }, catalog);
    expect(c.victim.service.request()).toBe(true);
    for (let i = 0; i < 31 / DT && c.victim.service.active; i++) c.world.step(DT);
    expect(c.victim.service.state).toBe('complete'); expect(c.victim.ac.damage.severity).toBe('intact');
    expect(c.victim.lastDamage).toBeNull(); expect(c.victim.lastGroundDamage).toBeNull();
    c.victim.ac.damage.hitModule('cockpit', 1); c.world.step(DT);
    expect(c.world.events.filter((e) => e.kind === 'kill' && e.target === c.victim.id)).toHaveLength(0);
    expect(c.attacker.kills).toBe(0);
  });
});
