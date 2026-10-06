import { describe, expect, it } from 'vitest';
import { Battlespace } from '../src/sim/combat/Battlespace';
import { BattleScenario, SCENARIOS } from '../src/sim/combat/Scenario';
import { jet, prepare, run } from './helpers/combat';

const scan = (b: Battlespace, seconds = 3) => { for (let i = 0; i < seconds * 10; i++) b.updateSensors(); };

describe('observation and launch training', () => {
  it('registers all three concrete training exercises', () => {
    expect(SCENARIOS.filter((s) => ['datalink-training', 'launch-modes-training', 'awareness-training'].includes(s.id)).map((s) => s.training)).toEqual([true, true, true]);
  });

  it('counts valid STT through a brief missed sample and resets after support actually fails', () => {
    const b = new Battlespace(), own = jet(b, 'f16c', 0), target = jet(b, 'su27', 1, 18000);
    own.controller = null; own.ac.data.avionics!.observation = { interferenceChance: 1 };
    own.sensors.requestLock(); run(b, 0.5);
    b.scenario = new BattleScenario('radar-training'); run(b, 1.5);
    b.addDecoy(target, 'chaff', 0); run(b, 0.3);
    expect(own.sensors.guidanceSupport(target.id)!.age).toBeGreaterThan(0);
    b.decoys.length = 0; run(b, 1.3);
    expect(b.scenario.state).toBe('complete');
    b.scenario = new BattleScenario('radar-training'); run(b, 1);
    own.sensors.setRadar(false); run(b, 0.1);
    expect(b.scenario.progress).toBe('STT 0.0 / 3 s');
  });

  it('does not credit a rejected request or a direct scenario/test launch hook', () => {
    const b = new Battlespace(), own = jet(b, 'f16c', 0);
    own.controller = null; b.scenario = new BattleScenario('launch-modes-training');
    own.weapons.select('aim120c'); expect(own.weapons.setLaunchMode('boresight')).toBe(true);
    expect(own.weapons.request(b)).toBe(false); run(b, 0.05);
    expect(b.scenario.state).toBe('running');
    const station = own.weapons.station!;
    b.launch(own, null, station.weapon!, station, { mode: 'boresight' }); run(b, 0.05);
    expect(b.scenario.state).toBe('running');
  });

  it('credits an alternative mode only after the normal prepare, request and store-release flow', () => {
    const b = new Battlespace(), own = jet(b, 'f16c', 0);
    own.controller = null; b.scenario = new BattleScenario('launch-modes-training');
    own.weapons.select('aim120c'); own.weapons.setLaunchMode('boresight');
    const before = own.weapons.count;
    expect(prepare(b, own)).toBe(true);
    expect(b.scenario.state).toBe('running');
    expect(own.weapons.request(b)).toBe(true); run(b, 0.05);
    expect(own.weapons.count).toBe(before - 1);
    expect(b.scenario.state).toBe('complete');
    expect(b.scenario.progress).toContain('BORESIGHT');
  });

  it('requires a real cooperative launch and a subsequent donor observation', () => {
    const b = new Battlespace(), own = jet(b, 'f16c', 0);
    jet(b, 'f16c', 0, 0, 2000); const target = jet(b, 'su27', 1, 18000, 1000, Math.PI);
    own.controller = null; own.sensors.setRadar(false); scan(b, 4);
    b.scenario = new BattleScenario('datalink-training'); own.weapons.select('aim120c');
    expect(own.weapons.setLaunchMode('datalink')).toBe(true); own.sensors.selectedId = target.id;
    expect(prepare(b, own)).toBe(true); expect(own.weapons.request(b)).toBe(true); run(b, 0.05);
    expect(b.scenario.state).toBe('running');
    run(b, 3);
    expect(b.scenario.state).toBe('complete');
    expect(b.scenario.progress).toContain('COOPERATIVE UPDATE');
  });

  it('does not credit mere presence of a preidentified target in awareness training', () => {
    const b = new Battlespace(), own = jet(b, 'f16c', 0), target = jet(b, 'su27', 1, 20000, 0, Math.PI);
    b.knownHostiles.add(target.id); scan(b);
    const scenario = new BattleScenario('awareness-training'); own.sensors.selectedId = target.id;
    scenario.step(0.1, b, own);
    expect(scenario.state).toBe('running');
    expect(scenario.progress).toBe('SELECT AN UNKNOWN CONTACT');
  });

  it('credits identification only after the player selects an unknown and receives a fresh receiver sample', () => {
    const b = new Battlespace(), own = jet(b, 'f16c', 0), target = jet(b, 'su27', 1, 20000, 0, Math.PI);
    scan(b); own.sensors.selectedId = target.id;
    const scenario = new BattleScenario('awareness-training'); scenario.step(0.1, b, own);
    expect(scenario.progress).toContain('UNKNOWN');
    target.curr.pos.x = 4000;
    for (let i = 0; i < 40 && scenario.state === 'running'; i++) { b.updateSensors(); scenario.step(0.1, b, own); }
    expect(scenario.state).toBe('complete');
    expect(own.sensors.identity(target.id).source).toBe('visual');
  });
});
