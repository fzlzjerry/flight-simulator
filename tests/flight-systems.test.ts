import { describe, expect, it } from 'vitest';
import { Aircraft, type Observables } from '../src/sim/Aircraft';
import { vmaxLevel } from '../src/sim/analysis/performance';
import { newBodyState } from '../src/sim/body/RigidBody6DOF';
import { Battlespace } from '../src/sim/combat/Battlespace';
import { neutralCommand } from '../src/sim/control';
import { trimGround } from '../src/sim/trim';
import { DEG } from '../src/sim/units';
import { defaultWorld, flatTerrain } from '../src/sim/World';
import { RUNWAY } from '../src/world/runway';
import { allAircraftIds, loadAircraftData, loadWeapons } from './helpers/load';
import { DT, fly, trimmedAircraft } from './helpers/sim';

function hold(ac: Aircraft, seconds: number, condition: Partial<Observables> = {}, throttle = ac.cmd.throttle) {
  const sample = { ...ac.obs, ...condition };
  for (let i = 0; i < Math.round(seconds / DT); i++) ac.systems.step(DT, sample, throttle);
}

describe('airframe envelope', () => {
  it.each(allAircraftIds())('leaves a normal full-stick pull and release alone on %s', id => {
    const { ac, cmd } = trimmedAircraft(id, { alt: 3000, V: 220 });
    ac.systems.malfunctions = true;
    fly(ac, 3, t => ({ ...cmd, pitch: t < 1.5 ? 1 : 0, throttle: ac.data.propulsion.throttle.max }));
    expect(ac.systems.snapshot()).toMatchObject({ stress: 0, wear: 0, compressorStall: false,
      overheat: false, electrical: 1, hydraulic: 1, controlAuthority: 1 });
  });

  it('forgives brief excursions and ground loads; sustained negative G leaves lasting drag and reduced authority', () => {
    const { ac, cmd } = trimmedAircraft('f35b', { alt: 3000, V: 220 });
    const s = ac.systems, fx = ac.forces.aeroF.x;
    hold(ac, 0.8, { nz: 10 });
    expect(s.overG).toBe(true); expect(s.stress).toBeGreaterThan(0); expect(s.wear).toBe(0);
    hold(ac, 5, { nz: 30, onGround: true });
    expect(s.overG).toBe(false); expect(s.stress).toBe(0); expect(s.wear).toBe(0);
    hold(ac, 5, { nz: -5 });
    const wear = s.wear;
    expect(s.overG).toBe(true); expect(wear).toBeGreaterThan(0); expect(wear).toBeLessThan(0.5);
    hold(ac, 7);
    expect(s.stress).toBe(0); expect(s.wear).toBe(wear);
    ac.observe(0); expect(ac.forces.aeroF.x).toBeLessThan(fx);
    ac.step(DT, cmd); expect(ac.fcs.nzMaxNow(ac.obs)).toBeLessThan(ac.data.fcs.limits.nzMax);
    hold(ac, 30, { nz: 14 });
    expect(s.wear).toBe(1); expect(s.controlAuthority).toBeGreaterThan(0.5);
  });

  it('responds to high dynamic pressure even below the Mach limit, and reproduces the same wear on respawn', () => {
    const ac = new Aircraft(loadAircraftData('f16c'));
    const run = () => {
      ac.spawn({ pos: [0, 0, -3000], heading: 0, V: 650, alpha: 0, power: 50, fuelFraction: 0.5 });
      expect(ac.systems.wear).toBe(0); expect(ac.fcs.rollAuthority).toBe(1);
      fly(ac, 4, () => ac.cmd);
      return ac.systems.snapshot();
    };
    const first = run();
    expect(first.overspeed).toBe(true); expect(first.overG).toBe(false);
    expect(first.wear).toBeGreaterThan(0); expect(first.wear).toBeLessThan(0.2);
    expect(run()).toEqual(first);
  });

  it('uses the high-altitude level speed in km/h for the independent Mach limit', () => {
    const ac = new Aircraft(loadAircraftData('su27'));
    const level = vmaxLevel(ac, 3000);
    ac.spawn({ pos: [0, 0, -3000], V: level.V, heading: 0, power: 100 });
    hold(ac, 5, { nz: 1 });
    expect(ac.systems.overspeed).toBe(false);
    ac.spawn({ pos: [0, 0, -11000], V: 2500 / 3.6, heading: 0 });
    hold(ac, 5, { mach: 2.35 });
    expect(ac.systems.overspeed).toBe(false);
    hold(ac, 6, { mach: 3 });
    expect(ac.systems.overspeed).toBe(true); expect(ac.systems.wear).toBeGreaterThan(0);
  });
});

describe('optional propulsion and control power', () => {
  it('measures heat without faults by default; enabling protection derates hot engines until they cool', () => {
    const ac = new Aircraft(loadAircraftData('f16c'));
    ac.spawn({ pos: [0, 0, -3000], heading: 0, V: 220, power: 100 });
    const engine = ac.engines[0], thrust = engine.thrust;
    hold(ac, 130, { beta: 35 * DEG });
    expect(ac.systems.heat).toBeGreaterThan(0.9);
    expect(ac.systems.snapshot()).toMatchObject({ malfunctions: false, overheat: false, compressorStall: false });
    expect(ac.systems.powerLimit(0)).toBe(100);
    ac.systems.malfunctions = true;
    fly(ac, 0.5, () => ac.cmd);
    expect(ac.systems.overheat).toBe(true); expect(engine.powerCmd).toBeLessThan(100);
    expect(engine.thrust).toBeLessThan(thrust);
    fly(ac, 5, () => ({ ...ac.cmd, throttle: 0 }));
    expect(ac.systems.overheat).toBe(false); expect(ac.systems.powerLimit(0)).toBe(100);
  });

  it('stalls under sustained inlet distortion, sheds thrust and recovers with clean airflow and low throttle', () => {
    const ac = new Aircraft(loadAircraftData('f16c'));
    ac.systems.malfunctions = true;
    ac.spawn({ pos: [0, 0, -4000], heading: 0, V: 145, alpha: 0.1, power: 100 });
    const full = ac.data.propulsion.throttle.max, engine = ac.engines[0];
    fly(ac, 4, () => ({ ...neutralCommand(), throttle: full, pitch: 1, alphaLimiter: false }));
    expect(ac.systems.compressorStall).toBe(true); expect(engine.powerCmd).toBe(0);
    expect(engine.power).toBeLessThan(30); expect(engine.abFraction).toBe(0);
    hold(ac, 3, { alpha: 0, beta: 0 }, full);
    expect(ac.systems.compressorStall).toBe(true);
    fly(ac, 7, () => ({ ...neutralCommand(), throttle: 0, alphaLimiter: false }));
    expect(ac.systems.compressorStall).toBe(false);
    fly(ac, 6, () => ({ ...neutralCommand(), throttle: full }));
    expect(engine.power).toBeGreaterThan(90); expect(ac.systems.controlAuthority).toBe(1);
  });

  it('keeps a healthy second engine on the bus if only one core stalls', () => {
    const ac = new Aircraft(loadAircraftData('su27'));
    ac.spawn({ pos: [0, 0, -3000], heading: 0, V: 220, power: 100 });
    ac.systems.malfunctions = true;
    ac.engines[1].reset(0);
    hold(ac, 20, { beta: 35 * DEG });
    ac.step(DT, ac.cmd);
    expect(ac.engines.map(e => e.powerCmd)).toEqual([0, 100]);
    expect(ac.systems.controlAuthority).toBe(1);
  });

  it('loses hydraulic pressure before electrical reserve, retains limited control and recharges on restart', () => {
    const { ac, cmd } = trimmedAircraft('f16c', { alt: 5000, V: 230 });
    const s = ac.systems, engine = ac.engines[0];
    s.malfunctions = true;
    engine.shutdown(); fly(ac, 4, () => cmd);
    expect(s.hydraulicLow).toBe(true); expect(s.electricalLow).toBe(false);
    expect(ac.fcs.rollAuthority).toBeLessThan(1);
    fly(ac, 11, () => cmd);
    expect(s.electricalLow).toBe(true); expect(s.controlAuthority).toBeGreaterThan(0);
    expect(s.controlAuthority).toBeLessThan(0.5);
    expect(engine.start(true)).toBe(true);
    fly(ac, 9, () => cmd);
    expect(engine.running).toBe(false); expect(s.hydraulic).toBeGreaterThan(s.electrical);
    fly(ac, 4, () => cmd);
    expect(engine.running).toBe(true); expect(s.controlAuthority).toBe(1);
  });
});

describe('flight systems lifecycle', () => {
  it('resets on cold start and completed service but preserves wear on cancellation', () => {
    const ac = new Aircraft(loadAircraftData('f16c'), defaultWorld(flatTerrain(RUNWAY.elevation)));
    trimGround(ac, { north: 150, east: 0, heading: 0, power: 0 });
    ac.systems.malfunctions = true;
    ac.engines[0].shutdown(); ac.systems.reset();
    expect(ac.systems.snapshot()).toMatchObject({ heat: 0, electrical: 0, hydraulic: 0 });
    const service = new Battlespace().add(ac, 0, 'pilot', null).service;
    service.configure({ loadout: {} }, loadWeapons());
    hold(ac, 5, { onGround: false, nz: 15 });
    const wear = ac.systems.wear; expect(wear).toBeGreaterThan(0);
    expect(service.request()).toBe(true); service.cancel();
    expect(ac.systems.wear).toBe(wear);
    expect(service.request()).toBe(true); service.step(service.duration_s);
    expect(ac.systems.snapshot()).toMatchObject({ malfunctions: true, stress: 0, wear: 0, heat: 0, electrical: 1, hydraulic: 1 });
  });

  it('does not age a snapshot during observation, a paused tick or remote placement', () => {
    const ac = new Aircraft(loadAircraftData('f16c'));
    ac.spawn({ pos: [0, 0, -3000], heading: 0, V: 700, power: 100 });
    const before = ac.systems.snapshot();
    ac.observe(1); ac.systems.step(0, ac.obs, 1);
    ac.applyRemote({ state: ac.readState(newBodyState()), effPos: ac.effPos, gear: 0, canopy: 0, canopyJettisoned: false,
      engines: ac.engines.map(e => ({ power: e.power, ab: e.abFraction, running: e.running, thrust: e.thrust })),
      conv: 0, chute: null, bays: [], throttle: 1, speedbrake: 0, gearDown: false, crashed: false, fuel: ac.obs.fuel }, 1);
    expect(ac.systems.snapshot()).toEqual(before);
    ac.step(DT, ac.cmd);
    expect(ac.systems.heat).toBeGreaterThan(before.heat);
  });
});
