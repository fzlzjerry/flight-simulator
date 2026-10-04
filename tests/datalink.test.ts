import { describe, expect, it } from 'vitest';
import { Battlespace } from '../src/sim/combat/Battlespace';
import { DATALINK_S } from '../src/sim/combat/Sensors';
import { Quat } from '../src/sim/math/quat';
import { jet, run } from './helpers/combat';

/** A silent F-16 with a radiating wingman 2 km to its right; a Su-27 18 km ahead of both. */
function flight(wingman = 'f16c') {
  const b = new Battlespace();
  const silent = jet(b, 'f16c', 0);
  const mate = jet(b, wingman, 0, 0, 2000);
  const bandit = jet(b, 'su27', 1, 18000, 1000, Math.PI);
  silent.sensors.setRadar(false);
  return { b, silent, mate, bandit };
}

describe('network datalink', () => {
  it('a silent jet sees the hostiles its wingman\'s radar holds, and the wingman itself', () => {
    const { b, silent, mate, bandit } = flight();
    run(b, 4 + DATALINK_S);
    expect(mate.sensors.tracks.some((t) => t.target === bandit && t.radar)).toBe(true);
    expect(silent.sensors.tracks.some((t) => t.target === bandit)).toBe(false);
    const dl = silent.sensors.datalink.find((d) => d.target === bandit);
    expect(dl?.donor).toBe(mate);
    // the reported position is the donor's observation, run on with its velocity: close to the truth
    expect(silent.sensors.datalinkPosition(dl!).clone().sub(bandit.curr.pos).length()).toBeLessThan(400);
    expect(silent.sensors.teammates.map((t) => t.entity)).toEqual([mate]);
  });

  it('gives awareness only: no missile support, no lock', () => {
    const { b, silent, bandit } = flight();
    run(b, 4 + DATALINK_S);
    expect(silent.sensors.datalink.some((d) => d.target === bandit)).toBe(true);
    expect(silent.sensors.guidanceSupport(bandit.id)).toBeNull();
    silent.weapons.select('aim120c');
    expect(silent.weapons.candidate(b, silent.weapons.station, bandit).reason).toBe('RADAR LOCK REQUIRED');
  });

  it('a target the own radar holds is not repeated from the datalink', () => {
    const { b, silent, bandit } = flight();
    silent.sensors.setRadar(true);
    run(b, 4 + DATALINK_S);
    expect(silent.sensors.tracks.some((t) => t.target === bandit && t.radar)).toBe(true);
    expect(silent.sensors.datalink.some((d) => d.target === bandit)).toBe(false);
  });

  it('needs a datalink on both ends: the Su-27S has none', () => {
    const { b, silent } = flight('su27');
    run(b, 4 + DATALINK_S);
    expect(silent.sensors.teammates).toHaveLength(0);
    expect(silent.sensors.datalink).toHaveLength(0);
  });
});

describe('radar warning receiver', () => {
  it('flags an emitter as new when first heard, and ages it', () => {
    const b = new Battlespace();
    const me = jet(b, 'f16c', 0), bandit = jet(b, 'su27', 1, 15000, 0, Math.PI);
    run(b, 0.5);
    const first = me.sensors.rwr.find((r) => r.from === bandit);
    expect(first).toBeDefined();
    expect(first!.age).toBeLessThan(1);
    run(b, 4);
    expect(me.sensors.rwr.find((r) => r.from === bandit)!.age).toBeGreaterThan(3.5);
  });
});

describe('radar scan: stabilised, a movable cue, following the picked target', () => {
  it('a banked jet still sweeps the horizon: the scan is roll-stabilised', () => {
    const b = new Battlespace();
    // a target 30° right at the jet's own altitude: banked 60°, it sits 26° below the wings' plane — off a scan fixed
    // to the airframe (bars within ±12°), on a stabilised one
    const me = jet(b, 'f16c', 0), bandit = jet(b, 'su27', 1, 25000 * Math.cos(Math.PI / 6), 25000 * Math.sin(Math.PI / 6), Math.PI);
    const half = 30 * Math.PI / 180;
    Quat.multiply(me.curr.quat.clone(), new Quat(Math.cos(half), Math.sin(half), 0, 0), me.curr.quat);
    for (let i = 0; i < 60; i++) b.updateSensors();
    expect(me.sensors.tracks.some((t) => t.target === bandit && t.radar)).toBe(true);
  });

  it('the cue follows the picked track; slewing by hand stops it, recentring resumes it', () => {
    const b = new Battlespace();
    const me = jet(b, 'f16c', 0), bandit = jet(b, 'su27', 1, 20000, 9000, Math.PI);
    me.sensors.narrow = true;
    for (let i = 0; i < 60; i++) b.updateSensors();
    expect(me.sensors.track(bandit.id)?.radar).toBe(true);
    me.sensors.selectedId = null;
    me.sensors.selectNext();
    for (let i = 0; i < 20; i++) b.updateSensors();
    const bearing = Math.atan2(9000, 20000);
    expect(me.sensors.cueAz).toBeCloseTo(Math.min(bearing, me.sensors.cueAzLimit), 1);
    me.sensors.slewCue(-0.3, 0.05);
    const held = me.sensors.cueAz;
    for (let i = 0; i < 10; i++) b.updateSensors();
    expect(me.sensors.follow).toBe(false);
    expect(me.sensors.cueAz).toBeCloseTo(held, 5);
    me.sensors.centerCue();
    for (let i = 0; i < 20; i++) b.updateSensors();
    expect(me.sensors.follow).toBe(true);
    expect(me.sensors.cueAz).toBeGreaterThan(0.2);
  });
});
