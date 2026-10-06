import { describe, expect, it, vi } from 'vitest';
import { AiPilot } from '../src/control/AiPilot';
import { WingmanOrders } from '../src/control/WingmanOrders';
import { Battlespace, type AircraftEntity } from '../src/sim/combat/Battlespace';
import type { Track } from '../src/sim/combat/Sensors';
import type { MissileData } from '../src/sim/data/weaponSchema';
import { Vec3 } from '../src/sim/math/vec3';
import { catalog, jet } from './helpers/combat';

function observe(viewer: AircraftEntity, entity: AircraftEntity, affiliation: Track['identity']['affiliation'], position = entity.curr.pos.clone()): Track {
  const velocity = new Vec3(220, 0, 0), time = viewer.sensors.time;
  const observation = { position: position.clone(), velocity: velocity.clone(), time, source: 'radar' as const, quality: 1 };
  const track: Track = { target: entity, targetId: entity.id, position, velocity, radarObservation: observation, irstObservation: null, visualObservation: null,
    lastSeen: time, radarAt: time, irstAt: -Infinity, visualAt: -Infinity, radar: true, irst: false, visual: false,
    identity: { affiliation, source: affiliation === 'unknown' ? 'none' : affiliation === 'friendly' ? 'iff' : 'mission', time },
    quality: 1, state: 'tracking', range: position.clone().sub(viewer.curr.pos).length(), az: 0, el: 0, closure: 0 };
  viewer.sensors.tracks.push(track); return track;
}

function setup(type = 'f16c') {
  const world = new Battlespace(), leader = jet(world, 'f16c', 0, -4000), wingman = jet(world, type, 0, 0, 2000);
  const enemy = jet(world, 'su27', 1, 18000, 2000, Math.PI);
  const pilot = new AiPilot({ behaviour: 'combat', home: [-12000, 2000], altitude_m: 3000, speed_ms: 220 });
  wingman.controller = pilot; pilot.reset(wingman.ac.cmd.throttle);
  observe(wingman, leader, 'friendly');
  const tick = (seconds = 0.1) => { for (let i = 0; i < Math.round(seconds / 0.1); i++) { world.time += 0.1; pilot.command(wingman, world, 0.1); } };
  return { world, leader, wingman, enemy, pilot, tick };
}

describe('wingman order contract', () => {
  it('stores only command IDs and returns a detached readable snapshot', () => {
    const orders = new WingmanOrders();
    expect(orders.issue(1, 'attack', null, 0).accepted).toBe(false);
    expect(orders.issue(1, 'attack', 3, 2).accepted).toBe(true);
    const copy = orders.snapshot(); copy.targetId = 999;
    expect(orders.snapshot()).toMatchObject({ targetId: 3, leaderId: 1, issuedAt: 2, status: 'READY' });
    expect(copy).not.toHaveProperty('position'); orders.reset(); expect(orders.kind).toBe('engage');
  });

  it('refuses another team, the leader itself, and a known friendly attack target', () => {
    const { world, leader, wingman, enemy, pilot } = setup();
    expect(pilot.issueOrder(wingman, enemy, 'engage').accepted).toBe(false);
    expect(pilot.issueOrder(wingman, leader, 'attack', leader.id).accepted).toBe(false);
    const friend = jet(world, 'f16c', 0, 6000); observe(wingman, friend, 'friendly');
    expect(pilot.issueOrder(wingman, leader, 'attack', friend.id).accepted).toBe(false);
  });

  it('waits for its own identified observation of an ordered target and ignores changes to hidden truth', () => {
    const { leader, wingman, enemy, pilot, tick } = setup();
    expect(pilot.issueOrder(wingman, leader, 'attack', enemy.id).accepted).toBe(true);
    tick(); expect(pilot.target).toBeNull(); expect(pilot.orders.snapshot().status).toBe('WAITING');
    enemy.curr.pos.set(5, 5, -3000); tick(); expect(pilot.target).toBeNull();
    const seen = observe(wingman, enemy, 'unknown', new Vec3(18000, 2000, -3000));
    tick(); expect(pilot.target).toBeNull(); expect(wingman.weapons.seekerOn).toBe(false);
    seen.identity.affiliation = 'hostile'; tick(); expect(pilot.target).toBe(enemy);
    expect(pilot.orders.snapshot().status).toBe('ATTACKING');
  });

  it.each(['rejoin', 'holdFire'] as const)('%s follows the observed leader and stops new attacks', (kind) => {
    const { leader, wingman, enemy, pilot, tick } = setup(); observe(wingman, enemy, 'hostile');
    expect(pilot.issueOrder(wingman, leader, kind).accepted).toBe(true); tick();
    expect(pilot.target).toBeNull(); expect(wingman.gun.trigger).toBe(false); expect(wingman.weapons.pending).toBeNull();
    expect(pilot.orders.snapshot().status).toBe(kind === 'rejoin' ? 'FOLLOWING' : 'HOLDING FIRE');
    const aim = pilot.aim.toArray(); leader.curr.pos.set(1e6, -1e6, -9000); tick();
    expect(pilot.aim.toArray()).toEqual(aim);
  });

  it('reports leader loss without obtaining its hidden location', () => {
    const { leader, wingman, pilot, tick } = setup(); pilot.issueOrder(wingman, leader, 'rejoin');
    wingman.sensors.tracks.length = 0; leader.curr.pos.set(500, 2000, -3000); tick();
    expect(pilot.orders.snapshot()).toMatchObject({ status: 'WAITING', reason: 'LEADER CONTACT LOST · HOLDING LOCAL ROUTE' });
    expect(pilot.target).toBeNull();
  });

  it('uses separate fixed formation slots for different wingmen', () => {
    const { world, leader, wingman, pilot, tick } = setup();
    const other = jet(world, 'f16c', 0, 0, 2000);
    const second = new AiPilot({ ...pilot.opts }); other.controller = second; second.reset(other.ac.cmd.throttle); observe(other, leader, 'friendly');
    pilot.issueOrder(wingman, leader, 'rejoin'); second.issueOrder(other, leader, 'rejoin');
    tick(); second.command(other, world, 0.1);
    expect(pilot.aim.toArray()).not.toEqual(second.aim.toArray());
  });

  it('cover chooses an identified contact close to the observed leader, not merely closest to the wingman', () => {
    const { world, leader, wingman, enemy, pilot, tick } = setup();
    observe(wingman, enemy, 'hostile', new Vec3(1000, 2000, -3000));
    const nearLeader = jet(world, 'su27', 1, -3500, 0); observe(wingman, nearLeader, 'hostile');
    pilot.issueOrder(wingman, leader, 'cover'); tick();
    expect(pilot.target).toBe(nearLeader); expect(pilot.orders.snapshot().status).toBe('COVERING');
  });
});

describe('order priority and cooperative firing', () => {
  it('defence overrides hold-fire formation while no new offensive shot is allowed', () => {
    const { leader, wingman, pilot, tick } = setup(); pilot.issueOrder(wingman, leader, 'holdFire');
    wingman.defense.threats.push({ id: 99, source: 'rwr', sources: ['rwr'], kind: 'radar', state: 'fresh', lastSeen: 0,
      az: 0, el: 0, direction: new Vec3(1, 0, 0), range: NaN, closing: NaN, age: 2, estimatedTime: null });
    tick(); expect(pilot.combatState).toBe('defend'); expect(pilot.orders.snapshot().status).toBe('DEFENDING');
    expect(wingman.gun.trigger).toBe(false); expect(wingman.weapons.pending).toBeNull();
  });

  it('a rejoin order finishes an existing SARH support task before following the leader', () => {
    const { world, leader, wingman, enemy, pilot, tick } = setup('su27'); observe(wingman, enemy, 'hostile');
    wingman.sensors.lock = enemy; const station = wingman.ac.stores.stations.find((s) => s.weapon?.id === 'r27er')!;
    const missile = world.launch(wingman, enemy, catalog.r27er as MissileData, station);
    pilot.issueOrder(wingman, leader, 'rejoin'); tick();
    expect(pilot.supportingMissileId).toBe(missile.id); expect(wingman.sensors.lock).toBe(enemy);
    expect(pilot.orders.snapshot().status).toBe('SUPPORTING');
    missile.dead = true; tick(); expect(pilot.target).toBeNull(); expect(pilot.orders.snapshot().status).toBe('FOLLOWING');
  });

  it('separates free assignments when two teammates observe two available targets', () => {
    const { world, leader, wingman, enemy, pilot, tick } = setup();
    const secondTarget = jet(world, 'su27', 1, 20000, 3000);
    const mate = jet(world, 'f16c', 0, 0, -2000), other = new AiPilot({ ...pilot.opts }); mate.controller = other; other.reset(mate.ac.cmd.throttle);
    for (const bot of [wingman, mate]) { observe(bot, enemy, 'hostile'); observe(bot, secondTarget, 'hostile'); }
    tick(); other.command(mate, world, 0.1);
    expect(pilot.target).toBe(enemy); expect(other.target).toBe(secondTarget);
    expect(pilot.issueOrder(wingman, leader, 'engage').accepted).toBe(true);
  });

  it('cancels a queued shot if a reported friendly lies in its path', () => {
    const { world, wingman, enemy, pilot, tick } = setup(); observe(wingman, enemy, 'hostile');
    const friend = jet(world, 'f16c', 0, 9000, 2000); observe(wingman, friend, 'friendly');
    const station = wingman.weapons.station!;
    wingman.weapons.pending = { station, target: enemy, designatedId: enemy.id, mode: 'normal', elapsed: 0, autoBay: null };
    tick(); expect(wingman.weapons.pending).toBeNull(); expect(wingman.gun.trigger).toBe(false);
    expect(pilot.decisionReason).toBe('FRIENDLY IN FIRE PATH');
  });

  it('does not queue a duplicate shot while a friendly launch is still assigned to that contact', () => {
    const { world, leader, wingman, enemy, pilot, tick } = setup(); observe(wingman, enemy, 'hostile', new Vec3(4000, 2000, -3000));
    const station = leader.ac.stores.stations.find((s) => s.weapon?.id === 'aim120c')!;
    world.launch(leader, enemy, catalog.aim120c as MissileData, station);
    const request = vi.spyOn(wingman.weapons, 'request'); tick(12);
    expect(request).not.toHaveBeenCalled(); expect(pilot.decisionReason).toBe('FRIENDLY SHOT IN FLIGHT');
  });

  it('leaves a pursuit on low fuel or serious repairable damage and reports the reason', () => {
    const { leader, wingman, enemy, pilot, tick } = setup(); observe(wingman, enemy, 'hostile');
    pilot.issueOrder(wingman, leader, 'attack', enemy.id); wingman.ac.massModel.setFuelFraction(0.15); tick();
    expect(pilot.combatState).toBe('disengage'); expect(pilot.orders.snapshot()).toMatchObject({ status: 'RETURNING', reason: 'LOW FUEL' });
    expect(pilot.aim.x).toBeLessThan(0); expect(wingman.weapons.pending).toBeNull();
    wingman.ac.massModel.setFuelFraction(0.5); wingman.ac.damage.hitModule('controls', 0.7); tick();
    expect(pilot.orders.snapshot()).toMatchObject({ status: 'RETURNING', reason: 'DAMAGED AIRCRAFT' });
  });

  it('ordinary low fuel preserves current support, while critical fuel can override it', () => {
    const { world, wingman, enemy, pilot, tick } = setup('su27'); observe(wingman, enemy, 'hostile');
    wingman.sensors.lock = enemy; const station = wingman.ac.stores.stations.find((s) => s.weapon?.id === 'r27er')!;
    world.launch(wingman, enemy, catalog.r27er as MissileData, station);
    wingman.ac.massModel.setFuelFraction(0.15); tick();
    expect(pilot.combatState).toBe('support'); expect(wingman.sensors.lock).toBe(enemy);
    wingman.ac.massModel.setFuelFraction(0.03); tick();
    expect(pilot.combatState).toBe('disengage'); expect(pilot.decisionReason).toBe('FUEL CRITICAL');
  });
});
