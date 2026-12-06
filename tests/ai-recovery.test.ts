import { describe, expect, it, vi } from 'vitest';
import { Aircraft } from '../src/sim/Aircraft';
import { Battlespace } from '../src/sim/combat/Battlespace';
import { AiPilot } from '../src/control/AiPilot';
import { defaultWorld, flatTerrain } from '../src/sim/World';
import { trimGround, trimLevel } from '../src/sim/trim';
import { RUNWAY, SOUTHFIELD } from '../src/world/runway';
import { loadAircraftData, loadWeapons, allAircraftIds } from './helpers/load';
import { surfaceHeight, surfaceType, TERRAIN_MAX_M } from '../src/world/terrainHeight';

const DT = 1 / 240, catalog = loadWeapons();
function setup(id = 'f16c', team = 0, allowRecovery = true, side = false) {
  const world = new Battlespace(), ac = new Aircraft(loadAircraftData(id), defaultWorld(flatTerrain(RUNWAY.elevation)));
  ac.loadStores(undefined, catalog);
  const north = -7000, east = side ? 3200 : 150, altitude = side ? 700 : 500, speed = side ? 180 : 150, heading = side ? -Math.PI / 2 : 0;
  const trim = trimLevel(ac, { alt: altitude, V: speed, north, east, heading, fuelFraction: 0.25 });
  expect(trim.converged).toBe(true);
  ac.spawn({ pos: [north, east, -altitude], V: speed, heading, alpha: trim.alpha, power: trim.power, u: trim.u, fuelFraction: 0.25 });
  const pilot = new AiPilot({ behaviour: 'combat', home: [north, east], altitude_m: altitude, speed_ms: 180, allowRecovery });
  const self = world.add(ac, team, 'Wingman', pilot); pilot.reset(trim.lever);
  return { world, ac, pilot, self };
}

describe('friendly AI physical recovery', () => {
  it('can enter service on the other team’s assigned runway', () => {
    const { self, ac, pilot, world } = setup('f16c', 1);
    ac.world.terrain = flatTerrain(SOUTHFIELD.elevation);
    const [north, east] = SOUTHFIELD.point(150);
    trimGround(ac, { north, east, heading: SOUTHFIELD.heading, power: 0 }); self.resync();
    pilot.recovery.baseTeams = new Map([[SOUTHFIELD.id, 1]]);
    expect(pilot.configureRecovery(self, {}, catalog)).toBe(true);
    expect(pilot.requestReturn(self).accepted).toBe(true);
    for (let i = 0; i < 3 / DT && pilot.recovery.phase !== 'servicing'; i++) world.step(DT);
    expect(pilot.recovery.phase).toBe('servicing');
    expect(self.service.active).toBe(true);
  });
  it('uses the assigned field of either side and aborts when it is no longer friendly', () => {
    const { self, pilot, world } = setup('f16c', 1);
    const fields = new Map([['south', 1], ['north', 0]]);
    pilot.recovery.baseTeams = fields;
    expect(pilot.configureRecovery(self, {}, catalog)).toBe(true);
    expect(pilot.recoverySnapshot().baseId).toBe('south');
    expect(pilot.requestReturn(self).accepted).toBe(true);
    fields.delete('south');
    pilot.recovery.command(self, world, DT, false);
    expect(pilot.recoverySnapshot()).toMatchObject({ phase: 'aborted', reason: 'NO FRIENDLY RECOVERY BASE' });
  });
  for (const id of allAircraftIds()) it(`${id}: flies the approach, stops for service and takes off again without a live respawn`, () => {
    const { world, ac, pilot, self } = setup(id);
    const fit = ac.stores.snapshot();
    expect(pilot.configureRecovery(self, { fuelFraction: 0.45 }, catalog)).toBe(true);
    // Change resources after configuring the departure fit, as a real sortie does.
    const station = ac.stores.stations.find((s) => s.weapon)!; ac.releaseStore(station.id);
    const spawn = vi.spyOn(ac, 'spawn');
    expect(pilot.requestReturn(self).accepted).toBe(true);
    const phases: string[] = [], traces: string[] = [];
    let touchdown = false, servicingAt = -1, completedAt = -1, groundedFrames = 0;
    for (let i = 0; i < 450 / DT && !ac.crashed && pilot.recovery.cycles < 1; i++) {
      world.step(DT);
      if (phases.at(-1) !== pilot.recovery.phase) {
        phases.push(pilot.recovery.phase);
        traces.push(`${world.time.toFixed(1)} ${pilot.recovery.phase} N=${self.curr.pos.x.toFixed(0)} E=${self.curr.pos.y.toFixed(0)} h=${ac.obs.alt.toFixed(1)} V=${ac.obs.V.toFixed(1)} ${pilot.recovery.reason}`);
      }
      touchdown ||= ac.wow > 0;
      if (pilot.recovery.phase === 'servicing') {
        if (servicingAt < 0) servicingAt = world.time;
        expect(RUNWAY.contains(self.curr.pos.x, self.curr.pos.y)).toBe(true);
        expect(Math.hypot(ac.obs.vn, ac.obs.ve)).toBeLessThan(0.5); groundedFrames++;
      }
      if (self.service.state === 'complete' && completedAt < 0) completedAt = world.time;
      if (pilot.recovery.phase === 'aborted') break;
    }
    const evidence = traces.join('\n');
    expect(ac.crashed, `${ac.crashReason}\n${evidence}`).toBe(false);
    expect(pilot.recovery.cycles, evidence).toBe(1);
    expect(phases, evidence).toEqual(expect.arrayContaining(['approach', 'final', 'rollout', 'servicing', 'takeoff', 'climb', 'idle']));
    expect(touchdown).toBe(true); expect(groundedFrames).toBeGreaterThan(29 / DT);
    expect(completedAt - servicingAt).toBeGreaterThanOrEqual(29.9);
    expect(ac.stores.snapshot()).toEqual(fit); expect(ac.obs.fuelFraction).toBeGreaterThan(0.25);
    expect(ac.wow).toBe(0); expect(ac.obs.agl).toBeGreaterThan(250);
    expect(spawn).not.toHaveBeenCalled();
    console.log(`GAME recovery ${id}: ${world.time.toFixed(1)}s, attempts=${pilot.recovery.attempts}, stop/service=${servicingAt.toFixed(1)}s`);
  });

  it('flies a cross-direction return and may go around instead of teleporting to the final approach', () => {
    const { world, ac, pilot, self } = setup('f16c', 0, true, true);
    pilot.configureRecovery(self, { fuelFraction: 0.45 }, catalog); const spawn = vi.spyOn(ac, 'spawn'); pilot.requestReturn(self);
    let farEntry = false;
    for (let i = 0; i < 850 / DT && !ac.crashed && pilot.recovery.cycles < 1; i++) {
      world.step(DT); farEntry ||= self.curr.pos.x < -10000;
      if (pilot.recovery.phase === 'aborted') break;
    }
    expect(ac.crashed, ac.crashReason).toBe(false); expect(pilot.recovery.cycles, pilot.recovery.reason).toBe(1);
    expect(farEntry).toBe(true); expect(spawn).not.toHaveBeenCalled();
  });

  it('rejects enemy/mission roles and reset clears a queued recovery without moving the airframe', () => {
    const enemy = setup('f16c', 1); expect(enemy.pilot.configureRecovery(enemy.self, {}, catalog)).toBe(false);
    expect(enemy.pilot.requestReturn(enemy.self).accepted).toBe(false);
    const objective = setup('f16c', 0, false); expect(objective.pilot.configureRecovery(objective.self, {}, catalog)).toBe(false);
    expect(objective.pilot.requestReturn(objective.self).accepted).toBe(false);
    const own = setup(); own.pilot.configureRecovery(own.self, {}, catalog); own.pilot.requestReturn(own.self);
    const before = own.self.curr.pos.toArray(); own.pilot.reset(own.ac.cmd.throttle);
    expect(own.pilot.recoverySnapshot()).toMatchObject({ phase: 'idle', configured: false, cycles: 0 });
    expect(own.self.curr.pos.toArray()).toEqual(before);
  });

  it('queues behind an existing supported missile and does not queue a new shot while returning', () => {
    const { world, self, pilot, ac } = setup();
    pilot.configureRecovery(self, {}, catalog);
    const targetAc = new Aircraft(loadAircraftData('su27'), ac.world); targetAc.spawn({ pos: [12000, 0, -3000], V: 220, heading: Math.PI });
    const target = world.add(targetAc, 1, 'observed contact', null);
    const station = self.weapons.station!;
    const missile = world.launch(self, target, station.weapon!, station);
    expect(missile.supporting).toBe(true); expect(pilot.requestReturn(self).accepted).toBe(true);
    world.step(DT);
    expect(pilot.recovery.phase).toBe('pending'); expect(pilot.supportingMissileId).toBe(missile.id);
    expect(self.weapons.pending).toBeNull();
    missile.linkReleased = true;
    world.step(DT); expect(pilot.recovery.phase).not.toBe('pending'); expect(self.weapons.pending).toBeNull();
    expect(world.missiles.filter((m) => m.owner === self)).toHaveLength(1);
  });

  it('holds for a real parked aircraft even without another AI runway lease, then resumes when it clears', () => {
    const { world, ac, pilot, self } = setup();
    const parked = new Aircraft(loadAircraftData('f16c'), ac.world);
    trimGround(parked, { north: 150, east: 0, heading: RUNWAY.heading, power: 0 });
    const blocker = world.add(parked, 0, 'Player on runway', null);
    pilot.configureRecovery(self, {}, catalog); pilot.requestReturn(self); world.step(DT);
    expect(pilot.recovery.phase).toBe('holding'); expect(pilot.recovery.reason).toContain('RUNWAY OCCUPIED');
    for (let i = 0; i < 10 / DT; i++) world.step(DT);
    expect(ac.crashed).toBe(false); expect(pilot.recovery.phase).toBe('holding'); expect(ac.wow).toBe(0);
    world.remove(blocker); world.step(DT); expect(pilot.recovery.phase).not.toBe('holding');
  });

  it('a ground-aborted recovery keeps brakes and idle on later ticks instead of resuming takeoff power', () => {
    const { world, ac, pilot, self } = setup();
    trimGround(ac, { north: 150, east: 0, heading: RUNWAY.heading, power: 0 }); self.resync();
    pilot.configureRecovery(self, {}, catalog); pilot.recovery.phase = 'aborted'; pilot.recovery.reason = 'RUNWAY DEPARTURE UNAVAILABLE';
    const position = self.curr.pos.clone();
    for (let i = 0; i < 5 / DT; i++) world.step(DT);
    expect(ac.cmd).toMatchObject({ throttle: 0, gearDown: true, brakeL: 1, brakeR: 1 });
    expect(self.curr.pos.clone().sub(position).length()).toBeLessThan(0.5); expect(ac.crashed).toBe(false);
    expect(pilot.recovery.phase).toBe('aborted');
  });

  it('F35B also completes the taxi-turn departure on the actual terrain/surface functions', () => {
    const { world, ac, pilot, self } = setup('f35b');
    ac.world.terrain = { heightAt: surfaceHeight, surfaceAt: surfaceType, maxHeight: TERRAIN_MAX_M };
    pilot.configureRecovery(self, { fuelFraction: 0.45 }, catalog); pilot.requestReturn(self);
    const phases = new Set<string>();
    for (let i = 0; i < 600 / DT && !ac.crashed && pilot.recovery.cycles < 1; i++) {
      world.step(DT); phases.add(pilot.recovery.phase); if (pilot.recovery.phase === 'aborted') break;
    }
    expect(ac.crashed, ac.crashReason).toBe(false); expect(pilot.recovery.cycles, pilot.recovery.reason).toBe(1);
    expect(phases.has('taxi-turn')).toBe(true); expect(phases.has('takeoff')).toBe(true);
  });
});
