import { describe, expect, it } from 'vitest';
import { AiPilot, type AiSkill } from '../src/control/AiPilot';
import { Battlespace, type AircraftEntity } from '../src/sim/combat/Battlespace';
import type { Track } from '../src/sim/combat/Sensors';
import type { ThreatContact } from '../src/sim/combat/Defense';
import type { MissileData } from '../src/sim/data/weaponSchema';
import { Vec3 } from '../src/sim/math/vec3';
import { catalog, jet } from './helpers/combat';

function observed(entity: AircraftEntity, range: number, affiliation: Track['identity']['affiliation'] = 'hostile'): Track {
  const position = new Vec3(range, 0, -3000), velocity = new Vec3(-220, 0, 0);
  const observation = { position: position.clone(), velocity: velocity.clone(), time: 0, source: 'radar' as const, quality: 1 };
  return { target: entity, targetId: entity.id, position, velocity, radarObservation: observation, irstObservation: null, visualObservation: null,
    identity: { affiliation, source: affiliation === 'unknown' ? 'none' : 'mission', time: 0 }, lastSeen: 0, radarAt: 0, irstAt: -Infinity, visualAt: -Infinity,
    radar: true, irst: false, visual: false, quality: 1, state: 'tracking', range, az: 0, el: 0, closure: 440 };
}
function setup(skill: AiSkill = 'regular', seed = 7) {
  const b = new Battlespace(); b.seed = seed;
  const own = jet(b, 'f16c', 0), other = jet(b, 'su27', 1, 20000, 0, Math.PI);
  const pilot = new AiPilot({ behaviour: 'combat', home: [0, 0], altitude_m: 3000, speed_ms: 220, skill });
  own.controller = pilot; pilot.reset(own.ac.cmd.throttle);
  const tick = (seconds = 0.1) => { for (let i = 0; i < Math.round(seconds / 0.1); i++) { b.time += 0.1; pilot.command(own, b, 0.1); } };
  return { b, own, other, pilot, tick };
}
const threat = (override: Partial<ThreatContact> = {}): ThreatContact => ({ id: 10, source: 'rwr', sources: ['rwr'], kind: 'radar', state: 'fresh', lastSeen: 0,
  az: 0, el: 0, direction: new Vec3(1, 0, 0), range: NaN, closing: NaN, age: 2, estimatedTime: null, ...override });

describe('AI combat decisions use observations', () => {
  it('does not select or shoot an unknown radar contact merely because its hidden team is hostile', () => {
    const { own, other, pilot, tick } = setup(); own.sensors.tracks.push(observed(other, 20000, 'unknown')); tick(2);
    expect(pilot.target).toBeNull(); expect(own.gun.trigger).toBe(false); expect(own.weapons.seekerOn).toBe(false);
    own.sensors.tracks[0].identity = { affiliation: 'hostile', source: 'mission', time: 2 }; tick();
    expect(pilot.target).toBe(other);
  });

  it('keeps a committed target through small range crossings and ignores hidden position changes', () => {
    const { b, own, other, pilot, tick } = setup();
    const second = jet(b, 'su27', 1, 24000);
    own.sensors.tracks.push(observed(other, 12000), observed(second, 12500)); tick(); expect(pilot.target).toBe(other);
    own.sensors.tracks[1].range = 11900; second.curr.pos.set(1, 1, -3000); tick(1);
    expect(pilot.target).toBe(other);
    const before = pilot.aim.toArray(); other.curr.pos.set(-50000, 40000, -10000); tick();
    expect(pilot.aim.toArray()).toEqual(before);
  });

  it('supports its particular launch assignment even when another observed target is closer', () => {
    const { b, own, other, pilot, tick } = setup(); const closer = jet(b, 'su27', 1, 8000);
    own.sensors.tracks.push(observed(other, 20000), observed(closer, 8000));
    const station = own.ac.stores.stations.find((s) => s.weapon?.id === 'aim120c')!;
    const m = b.launch(own, other, catalog.aim120c as MissileData, station);
    m.target = closer; tick();
    expect(pilot.supportingMissileId).toBe(m.id); expect(pilot.target).toBe(other); expect(pilot.combatState).toBe('support');
    own.sensors.scanLo = -Math.PI / 3; own.sensors.scanHi = Math.PI / 3; tick();
    const wide = Math.abs(Math.atan2(pilot.aim.y, pilot.aim.x));
    own.sensors.scanLo = -Math.PI / 9; own.sensors.scanHi = Math.PI / 9; tick();
    const narrow = Math.abs(Math.atan2(pilot.aim.y, pilot.aim.x));
    expect(narrow).toBeLessThan(wide); expect(narrow).toBeLessThan(Math.PI / 9);
    own.sensors.scanLo = Math.PI / 6; own.sensors.scanHi = Math.PI / 3; tick();
    const inShiftedScan = -Math.atan2(pilot.aim.y, pilot.aim.x);
    expect(inShiftedScan).toBeGreaterThan(own.sensors.scanLo); expect(inShiftedScan).toBeLessThan(own.sensors.scanHi);
    own.sensors.tracks.splice(0, 1); tick();
    expect(pilot.target).toBeNull(); expect(pilot.supportingMissileId).toBe(m.id);
  });

  it('responds to a sustained fresh lock before a missile, then disengages and reengages after it clears', () => {
    const { own, other, pilot, tick } = setup(); own.sensors.tracks.push(observed(other, 20000));
    own.sensors.rwr.push({ from: other, az: 0, locked: true, name: 'Radar', level: 'track', age: 0, direction: new Vec3(1, 0, 0), lastSeen: 0, quality: 1, state: 'fresh' });
    const stock = own.countermeasures.chaff;
    tick(2); expect(pilot.combatState).toBe('caution'); expect(own.countermeasures.chaff).toBe(stock);
    tick(5); expect(pilot.combatState).toBe('disengage');
    own.sensors.rwr.length = 0; tick(5); expect(pilot.combatState).toBe('reengage');
    tick(3); expect(pilot.combatState).toBe('intercept');
  });

  it('treats RWR-only missile contact as urgent without inventing a countdown, and stops on stale reports', () => {
    const { own, pilot, tick } = setup(); own.defense.threats.push(threat()); tick();
    expect(pilot.combatState).toBe('defend'); expect(pilot.evade.phase).toBe('break');
    expect(own.defense.primaryThreat!.estimatedTime).toBeNull();
    own.defense.threats[0].state = 'stale'; const stock = own.countermeasures.chaff; tick(0.5);
    expect(pilot.combatState).toBe('disengage'); expect(own.countermeasures.chaff).toBe(stock);
  });

  it('keeps skill differences and same-seed responses reproducible', () => {
    const result = (skill: AiSkill, seed: number) => {
      const { own, pilot, tick } = setup(skill, seed); own.defense.threats.push(threat({ age: 0.5 })); tick();
      return { state: pilot.combatState, aim: pilot.aim.toArray() };
    };
    expect(result('rookie', 3).state).not.toBe('defend'); expect(result('ace', 3).state).toBe('defend');
    expect(result('ace', 3)).toEqual(result('ace', 3)); expect(result('ace', 4).aim).not.toEqual(result('ace', 3).aim);
  });
  it('uses a ranged observation to transition from the less urgent route to a close-threat response', () => {
    const { own, pilot, tick } = setup();
    own.defense.threats.push(threat({ source: 'maws', sources: ['maws'], kind: 'unknown', range: 4000, closing: 500, estimatedTime: 8 }));
    tick(); expect(pilot.evade.phase).toBe('beam');
    own.defense.threats[0].estimatedTime = 1; tick(0.3); expect(pilot.evade.phase).toBe('break');
  });
  it('keeps the last disengagement direction after its observation memory expires', () => {
    const { b, own, other, pilot, tick } = setup();
    own.ac.loadStores({}, catalog); if (own.ac.stores.gun) own.ac.stores.gun.rounds = 0;
    own.sensors.tracks.push(observed(other, 20000)); tick();
    expect(pilot.combatState).toBe('disengage'); expect(pilot.aim.x).toBeLessThan(0);
    own.sensors.tracks.length = 0; b.time += AiPilot.MEMORY_S + 1; tick();
    expect(pilot.aim.x).toBeLessThan(0);
  });
  it('cancels a queued shot if it no longer has an identified attack contact', () => {
    const { own, other, tick } = setup();
    const station = own.weapons.station!;
    own.weapons.pending = { station, target: other, designatedId: other.id, mode: 'normal', elapsed: 0, autoBay: null };
    tick();
    expect(own.weapons.pending).toBeNull(); expect(station.weapon).not.toBeNull();
  });
});
