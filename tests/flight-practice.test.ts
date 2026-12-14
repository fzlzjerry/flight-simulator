import { describe, expect, it } from 'vitest';
import { Simulation } from '../src/sim/Simulation';
import { Battlespace } from '../src/sim/combat/Battlespace';
import { BattleScenario } from '../src/sim/combat/Scenario';
import { newBodyState } from '../src/sim/body/RigidBody6DOF';
import { assessLanding, LandingTracker } from '../src/sim/FlightTelemetry';
import { clamp, DEG, G0 } from '../src/sim/units';
import { NORTHFIELD, RUNWAY } from '../src/world/runway';
import { trimmedAircraft } from './helpers/sim';

function practice(b = new Battlespace(), alt = 3000) {
  const { ac, cmd } = trimmedAircraft('f16c', { alt, V: 180 });
  const player = b.player = b.add(ac, 0, 'player', null, { human: true });
  const sim = new Simulation(ac);
  sim.battle = b;
  const fly = (seconds: number) => {
    for (let i = 0; i < Math.round(seconds / sim.dt); i++) sim.stepOnce(cmd);
  };
  return { b, player, ac, cmd, sim, fly };
}

describe('player flight data', () => {
  it('interpolates recorded air data and controls at the replay clock, not the live instruments', () => {
    const { ac, b } = practice();
    const rec = b.flight;
    Object.assign(ac.obs, { tas: 100, alt: 53, alpha: 179 * DEG, nz: 1 });
    Object.assign(ac.cmd, { throttle: 0.5, pitch: -1, roll: 1 });
    rec.record(b);
    Object.assign(ac.obs, { tas: 120, alt: 23, alpha: -179 * DEG, nz: 3 });
    Object.assign(ac.cmd, { throttle: 1.1, pitch: 0, roll: -1 });
    b.time = 1;
    rec.record(b);
    ac.cmd.pitch = 1;
    expect(rec.pilotAt(0.5)).toEqual({ t: 0.5, tas: 110, alt: 38, alpha: Math.PI, nz: 2, throttle: 0.8, pitch: -0.5, roll: 0 });
    expect(rec.pilotAt(-5)?.pitch).toBe(-1);
    expect(rec.pilotAt(4)?.pitch).toBe(0);
    rec.clear();
    expect(rec.pilotAt(0)).toBeNull();
  });

  it('matches only the previous solo start with the same aircraft, weather and initial conditions', () => {
    const { b, fly } = practice();
    fly(1.5);
    const previous = b.flight.pilotTrace();
    b.clear();
    const next = practice(b);
    next.fly(1.5);
    expect(b.flight.comparison).toEqual(previous);
    next.ac.crashed = true;
    next.fly(0.1);
    expect(b.flight.comparison).toEqual(previous);
    expect(next.sim.retryPractice()).toBeNull();
    b.clear();
    const changed = practice(b, 2500);
    changed.fly(1.5);
    expect(b.flight.comparison).toBeNull();
    b.clear();
    const wind = practice(b, 2500);
    wind.ac.world.windNED = [1, 0, 0];
    wind.fly(0.1);
    expect(b.flight.comparison).toBeNull();
  });
});

describe('landing debrief', () => {
  it('measures a flown approach at first wheel contact and uses actual ground travel to the stop', () => {
    const gamma = -2.5 * DEG, V = 75;
    const { ac, cmd } = trimmedAircraft('f16c', { alt: 40, V, gamma, gearDown: true, fuelFraction: 0.3 });
    const sim = new Simulation(ac), b = new Battlespace();
    sim.battle = b;
    b.player = b.add(ac, 0, 'player', null);
    const lever = cmd.throttle;
    cmd.gearDown = true;
    let contact: { t: number; sink: number; north: number } | undefined;
    while (b.time < 50 && !ac.crashed && b.flight.landing.latest?.status !== 'stopped') {
      if (!contact) {
        const o = ac.obs;
        cmd.pitch = ac.fcs.stickForNz(Math.cos(o.gamma) + 0.6 * (gamma - o.gamma) * o.V / G0, o);
        cmd.throttle = clamp(lever + 0.1 * (V - o.V), 0, 1);
      } else {
        cmd.pitch = cmd.throttle = 0;
        cmd.brakeL = cmd.brakeR = 1;
      }
      sim.stepOnce(cmd);
      if (!contact && ac.wow) contact = { t: b.time, sink: ac.lastTouchdownSink, north: sim.curr.pos.x };
    }
    expect(contact?.sink).toBeGreaterThan(1);
    expect(b.flight.landing.latest).toMatchObject({ t: contact!.t, sink: contact!.sink, along: contact!.north, status: 'stopped' });
    expect(b.flight.landing.latest!.rollout).toBeCloseTo(sim.curr.pos.x - contact!.north);
    expect(sim.retryPractice()).toBeNull();
  });

  it('ignores a runway spawn, captures the first wheel contact even between frames, and stops measuring before taxi', () => {
    const { b, ac, player } = practice();
    const rec = b.flight;
    const sample = (t: number, along: number, wow: number, speed: number) => {
      player.curr.pos.set(...NORTHFIELD.point(NORTHFIELD.length - along, 2), -80);
      b.time = t;
      ac.wow = wow;
      Object.assign(ac.obs, { vn: speed, ve: 0, aglGear: wow ? 0 : 15, track: NORTHFIELD.heading + Math.PI });
      rec.record(b);
    };
    sample(0, 150, 3, 0);
    expect(rec.landing.latest).toBeNull();
    sample(1, -50, 0, 75);
    ac.lastTouchdownSink = 1.4;
    sample(1.01, 300, 1, 70);
    ac.lastTouchdownSink = 0.2;
    sample(1.02, 301, 3, 69);
    sample(15, 900, 3, 0.8);
    sample(20, 940, 3, 6);
    const l = rec.landing.latest!;
    expect(l).toMatchObject({ t: 1.01, runway: '21', sink: 1.4, status: 'stopped' });
    expect(l.along).toBeCloseTo(300);
    expect(l.offset).toBeCloseTo(-2);
    expect(l.rollout).toBeCloseTo(600);
    expect(assessLanding(l)).toEqual({ passed: 4, advice: 'good' });
    b.clear();
    expect(rec.landing.latest).toBeNull();
  });

  it('marks an excursion, gives specific corrections and never mistakes a bounce for another approach', () => {
    const { ac } = practice();
    const tracker = new LandingTracker();
    tracker.update(ac, 0, 200, 0, true);
    ac.wow = 2;
    ac.lastTouchdownSink = 3;
    tracker.update(ac, 1, 600, 9, true);
    const l = tracker.latest!;
    expect(assessLanding(l)).toEqual({ passed: 0, advice: 'flare' });
    expect(assessLanding({ ...l, sink: 1 }).advice).toBe('align');
    expect(assessLanding({ ...l, sink: 1, offset: 0 }).advice).toBe('aim');
    ac.wow = 0; ac.obs.aglGear = 0.6;
    tracker.update(ac, 1.3, 625, 10, true);
    ac.wow = 3;
    tracker.update(ac, 2, 650, RUNWAY.width, true);
    expect(tracker.latest).toMatchObject({ t: 1, status: 'excursion', rollout: 50 });
    expect(assessLanding(l).advice).toBe('goAround');
  });
});

describe('solo practice retry', () => {
  it('resumes the approach without blending across the jump, restoring fuel, or interpolating the discarded branch', () => {
    const { sim, ac, cmd, b, player, fly } = practice();
    fly(1);
    expect(sim.retryPractice()).toBeNull();
    const saved = ac.readState(newBodyState()), savedLever = cmd.throttle, savedFuel = ac.obs.fuel;
    fly(0.5);
    Object.assign(cmd, { roll: 0.1, throttle: 0.7, gearDown: true, speedbrake: 0.5 });
    fly(9.5);
    const now = b.time, fuel = ac.obs.fuel;
    expect(fuel).toBeLessThan(savedFuel);
    expect(sim.curr.pos.x - saved.pos.x).toBeGreaterThan(1000);
    const result = sim.retryPractice()!;
    expect(result.seconds).toBeCloseTo(10);
    expect(result.command).toMatchObject({ roll: 0, throttle: savedLever, gearDown: false, speedbrake: 0 });
    expect(sim.curr.pos).toEqual(saved.pos);
    expect(sim.curr.vel).toEqual(saved.vel);
    expect(sim.prev).toEqual(sim.curr);
    expect(player.curr).toEqual(sim.curr);
    expect(player.prev).toEqual(player.curr);
    expect(ac.gearPos).toBe(0);
    expect(ac.obs.fuel).toBe(fuel);
    expect(b.time).toBe(now);
    expect(b.flight.end - b.flight.start).toBeCloseTo(1, 1);
    expect(b.flight.aircraftAt(now).get(player.id)!.state.pos).toEqual(saved.pos);
    expect(b.flight.comparison?.[0].t).toBeCloseTo(now, 0);
    expect(sim.retryPractice()).toBeNull();
    Object.assign(cmd, result.command);
    fly(0.5);
    expect(b.flight.end).toBeGreaterThan(now);
    expect(ac.obs.tas).toBeCloseTo(180, 0);
    expect(ac.obs.nz).toBeCloseTo(1, 1);
  });

  it('rechecks live eligibility and invalidates history across any service, network, other entity or mission', () => {
    const { sim, ac, b, player, fly } = practice();
    fly(10.1);
    const pos = sim.curr.pos.clone();
    sim.locked = true;
    expect(sim.retryPractice()).toBeNull();
    sim.locked = false;
    b.scenario = new BattleScenario('carrier-ops');
    expect(sim.retryPractice()).toBeNull();
    b.scenario = new BattleScenario();
    b.scenario.coop = true;
    expect(sim.retryPractice()).toBeNull();
    b.scenario.coop = false;
    player.ejected = true;
    expect(sim.retryPractice()).toBeNull();
    player.ejected = false;
    ac.gearDamaged = true;
    expect(sim.retryPractice()).toBeNull();
    ac.gearDamaged = false;
    const other = b.add(ac, 0, 'other', null);
    expect(sim.retryPractice()).toBeNull();
    b.remove(other);
    player.service.state = 'servicing';
    expect(sim.retryPractice()).toBeNull();
    expect(sim.curr.pos).toEqual(pos);
    fly(0.1);
    player.service.reset();
    expect(sim.retryPractice()).toBeNull();
  });
});
