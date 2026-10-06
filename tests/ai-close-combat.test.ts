import { describe, expect, it } from 'vitest';
import { CloseCombat, type CloseCombatInput } from '../src/control/CloseCombat';
import { Vec3 } from '../src/sim/math/vec3';
import { AiPilot } from '../src/control/AiPilot';
import { Battlespace, type AircraftEntity } from '../src/sim/combat/Battlespace';
import type { Track } from '../src/sim/combat/Sensors';
import { jet } from './helpers/combat';

const input = (time: number, position = new Vec3(2200, 0, -3000)): CloseCombatInput => ({ time, selfId: 1,
  position: new Vec3(0, 0, -3000), velocity: new Vec3(220, 0, 0), forward: new Vec3(1, 0, 0),
  observation: { id: 8, position, velocity: new Vec3(-220, 0, 0), fresh: true } });

describe('observed close-combat game phases', () => {
  it('progresses through approach, crossing separation and a finite regroup before pursuing again', () => {
    const pilot = new CloseCombat(); expect(pilot.update(input(0))).toBeNull(); expect(pilot.phase).toBe('approach');
    const crossing = pilot.update(input(1, new Vec3(200, 600, -3000)))!;
    expect(pilot.phase).toBe('merge'); expect(crossing.allowFire).toBe(false); expect(crossing.aim.x).toBeGreaterThan(0.8);
    pilot.update(input(2, new Vec3(-400, 600, -3000))); expect(pilot.phase).toBe('extend');
    expect(pilot.update(input(6, new Vec3(2800, 0, -3000)))).toBeNull(); expect(pilot.phase).toBe('approach');
    pilot.update(input(6.1, new Vec3(100, 600, -3000))); expect(pilot.phase).toBe('approach');
  });
  it('searches copied observations, varies its scan over time, and expires without following live target truth', () => {
    const pilot = new CloseCombat(), other = new CloseCombat(), observed = input(0);
    pilot.update(observed); other.update(input(0));
    observed.observation!.position.set(90000, 90000, -10000); observed.observation!.velocity.set(900, 900, 900);
    const missing = { ...input(1), observation: null };
    const one = pilot.update(missing)!.aim.toArray();
    expect(one).toEqual(other.update(missing)!.aim.toArray()); expect(pilot.phase).toBe('search');
    expect(pilot.update({ ...missing, time: 3 })!.aim.toArray()).not.toEqual(one);
    expect(pilot.update({ ...missing, time: 26 })).toBeNull(); expect(pilot.phase).toBe('none');
  });
  it('reset drops a previous encounter and a new observed identity cannot inherit its separation phase', () => {
    const pilot = new CloseCombat(); pilot.update(input(0, new Vec3(100, 600, -3000))); expect(pilot.phase).toBe('merge');
    const newContact = input(0.1); newContact.observation!.id = 9;
    pilot.update(newContact); expect(pilot.phase).toBe('approach');
    pilot.reset(); expect(pilot.update({ ...input(1), observation: null })).toBeNull();
  });
});

function track(target: AircraftEntity, position: Vec3): Track {
  const observation = { position: position.clone(), velocity: new Vec3(), time: 0, source: 'radar' as const, quality: 1 };
  return { target, targetId: target.id, position, velocity: new Vec3(), radarObservation: observation, irstObservation: null, visualObservation: null,
    identity: { affiliation: 'hostile', source: 'mission', time: 0 }, lastSeen: 0, radarAt: 0, irstAt: -Infinity, visualAt: -Infinity,
    radar: true, irst: false, visual: false, quality: 1, state: 'tracking', range: position.length(), az: 0, el: 0, closure: 0 };
}

describe('AI mission and close-combat integration', () => {
  it('mission priorities use an identified observed ID; explicit player attack orders still take priority', () => {
    const world = new Battlespace(), self = jet(world, 'f16c', 1), near = jet(world, 'f16c', 0, 10000), mission = jet(world, 'f16c', 0, 20000), leader = jet(world, 'f16c', 1, 0, 3000);
    const pilot = new AiPilot({ behaviour: 'combat', home: [0, 0], altitude_m: 3000, speed_ms: 220, assignedMissionTargetId: mission.id }); self.controller = pilot;
    const first = track(near, new Vec3(10000, 0, -3000)), second = track(mission, new Vec3(20000, 0, -3000));
    self.sensors.tracks.push(first, second); pilot.command(self, world, 0.1); expect(pilot.target).toBe(mission);
    second.identity.affiliation = 'unknown'; pilot.command(self, world, 0.1); expect(pilot.target).toBe(near);
    second.identity.affiliation = 'hostile'; pilot.issueOrder(self, leader, 'attack', near.id); pilot.command(self, world, 0.1); expect(pilot.target).toBe(near);
    self.sensors.tracks.length = 0; mission.curr.pos.set(1, 0, -3000); pilot.command(self, world, 0.1); expect(pilot.target).toBeNull();
  });
  it('a close crossing suppresses a queued shot but fresh missile defence overrides the close phase', () => {
    const world = new Battlespace(), self = jet(world, 'f16c', 0), other = jet(world, 'su27', 1, 200, 600);
    const pilot = new AiPilot({ behaviour: 'combat', home: [0, 0], altitude_m: 3000, speed_ms: 220 }); self.controller = pilot;
    self.sensors.tracks.push(track(other, new Vec3(200, 600, -3000)));
    self.weapons.pending = { station: self.weapons.station!, target: other, designatedId: other.id, mode: 'normal', elapsed: 0, autoBay: null };
    pilot.command(self, world, 0.1);
    expect(pilot.closeCombatPhase).toBe('merge'); expect(self.weapons.pending).toBeNull(); expect(self.gun.trigger).toBe(false);
    self.defense.threats.push({ id: 88, source: 'rwr', sources: ['rwr'], kind: 'radar', state: 'fresh', lastSeen: 0, direction: new Vec3(1, 0, 0), az: 0, el: 0, range: NaN, closing: NaN, age: 2, estimatedTime: null });
    world.time += 0.3; pilot.command(self, world, 0.3);
    expect(pilot.combatState).toBe('defend'); expect(pilot.closeCombatPhase).toBe('none');
  });
});
