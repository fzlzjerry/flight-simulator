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

  it('normal local-radar support remains unavailable; a cooperative launch explicitly opts into donor observations', () => {
    const { b, silent, bandit } = flight();
    run(b, 4 + DATALINK_S);
    expect(silent.sensors.datalink.some((d) => d.target === bandit)).toBe(true);
    expect(silent.sensors.guidanceSupport(bandit.id)).toBeNull();
    expect(silent.sensors.guidanceSupport(bandit.id, true)).toMatchObject({ kind: 'datalink' });
    silent.weapons.select('aim120c');
    expect(silent.weapons.candidate(b, silent.weapons.station, bandit).reason).toBe('RADAR LOCK REQUIRED');
  });

  it('selects a network cue, preserves donor uncertainty and lets a local radar observation take over', () => {
    const { b, silent, mate, bandit } = flight();
    run(b, 4 + DATALINK_S);
    silent.sensors.source = 'datalink'; silent.sensors.selectNext();
    expect(silent.sensors.selectedId).toBe(bandit.id);
    expect(silent.sensors.selectedDatalink?.donor).toBe(mate);
    expect(silent.sensors.selectedObservation?.source).toBe('datalink');
    expect(silent.sensors.identity(bandit.id).affiliation).toBe('unknown');
    const support = silent.sensors.guidanceSupport(bandit.id, true)!;
    expect(support.position.toArray()).toEqual(silent.sensors.selectedDatalink!.position.toArray());
    expect(support.position.toArray()).not.toEqual(bandit.curr.pos.toArray());
    silent.sensors.mode = 'tws'; silent.sensors.setRadar(true); run(b, 4);
    expect(silent.sensors.source).toBe('radar');
    expect(silent.sensors.guidanceSupport(bandit.id, true)?.kind).toBe('tws');
    expect(silent.sensors.datalink.some((t) => t.targetId === bandit.id)).toBe(false);
  });

  it('keeps a cooperative cue selectable when own IRST removes its duplicate display symbol', () => {
    const b = new Battlespace(), silent = jet(b, 'su57', 0), mate = jet(b, 'su57', 0, 0, 2000);
    const bandit = jet(b, 'su27', 1, 18000, 1000, Math.PI);
    silent.sensors.setRadar(false);
    for (let i = 0; i < 50; i++) b.updateSensors();
    expect(silent.sensors.track(bandit.id)?.irst).toBe(true);
    expect(silent.sensors.datalink.some((t) => t.targetId === bandit.id)).toBe(false);
    expect(silent.sensors.cooperativeTracks.find((t) => t.targetId === bandit.id)?.donor).toBe(mate);
    silent.sensors.source = 'datalink'; silent.sensors.selectNext();
    expect(silent.sensors.selectedId).toBe(bandit.id);
    expect(silent.sensors.selectedDatalink?.targetId).toBe(bandit.id);
    expect(silent.sensors.selectedObservation?.source).toBe('datalink');
    expect(silent.sensors.guidanceSupport(bandit.id, true)?.kind).toBe('datalink');
  });

  it('stops support after a lost donor, retains only a finite old picture and never reads the hidden target', () => {
    const { b, silent, mate, bandit } = flight();
    run(b, 4 + DATALINK_S);
    const before = silent.sensors.datalink.find((t) => t.targetId === bandit.id)!;
    const position = before.position.toArray(), sampleTime = before.time;
    // Move the cooperative participant out of the link, and the unobserved target elsewhere.
    mate.curr.pos.x = 1e7; bandit.curr.pos.set(-80000, -20000, -9000);
    silent.sensors.updateDatalink(b, DATALINK_S + 0.01);
    expect(silent.sensors.guidanceSupport(bandit.id, true)).toBeNull();
    expect(silent.sensors.cooperativeTracks).toHaveLength(0);
    silent.sensors.selectedId = bandit.id;
    expect(silent.sensors.selectedDatalink).toBeNull();
    const remembered = silent.sensors.datalink.find((t) => t.targetId === bandit.id)!;
    expect(remembered.position.toArray()).toEqual(position);
    expect(remembered.time).toBe(sampleTime);
    for (let i = 0; i < 45; i++) { silent.sensors.update(b); silent.sensors.updateDatalink(b); }
    expect(silent.sensors.datalink.find((t) => t.targetId === bandit.id)).toBeUndefined();
  });

  it('a target the own radar holds is not repeated from the datalink', () => {
    const { b, silent, bandit } = flight();
    silent.sensors.setRadar(true);
    run(b, 4 + DATALINK_S);
    expect(silent.sensors.tracks.some((t) => t.target === bandit && t.radar)).toBe(true);
    expect(silent.sensors.datalink.some((d) => d.target === bandit)).toBe(false);
  });

  it('needs a datalink on both ends (and isolates incompatible protocols without AWACS)', () => {
    const { b, silent, mate } = flight('f16c');
    // Remove datalink on one end → zero teammates/tracks
    silent.ac.data.avionics = { ...silent.sensors.config, datalink: undefined };
    run(b, 4 + DATALINK_S);
    expect(silent.sensors.teammates).toHaveLength(0);
    expect(silent.sensors.datalink).toHaveLength(0);
    // Incompatible protocols (F-16C Link 16 vs F-22A IFDL) stay isolated without AWACS or free-bridge
    const b2 = new Battlespace();
    const f16 = jet(b2, 'f16c', 0, 0, 0, 0);
    const f22 = jet(b2, 'f22a', 0, 0, 3000, 0);
    jet(b2, 'su27', 1, 35000, 0, Math.PI);
    f16.sensors.setRadar(false); f22.sensors.setRadar(true);
    run(b2, 4 + DATALINK_S);
    expect(f16.sensors.teammates).toHaveLength(0);
    expect(mate.alive).toBe(true);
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
