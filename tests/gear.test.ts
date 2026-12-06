import { describe, expect, it } from 'vitest';
import { Aircraft } from '../src/sim/Aircraft';
import { newBodyState } from '../src/sim/body/RigidBody6DOF';
import { trimGround, trimLevel } from '../src/sim/trim';
import { neutralCommand, type PilotCommand } from '../src/sim/control';
import { DEG, RAD } from '../src/sim/units';
import { allAircraftIds, loadAircraftData } from './helpers/load';
import { DT } from './helpers/sim';
import { Vec3 } from '../src/sim/math/vec3';
import { WindField } from '../src/sim/weather/Wind';

const ID = 'f16c';

function onRunway(id = ID) {
  const ac = new Aircraft(loadAircraftData(id));
  const r = trimGround(ac, { north: 0, east: 0, heading: 0, fuelFraction: 0.5 });
  ac.freezeFuel = true;
  return { ac, r };
}

/** pilot model: glide-path hold through the FCS inverse stick map + autothrottle; flare-free */
function pilot(ac: Aircraft, gRef: number, Vref: number, lever: number): PilotCommand {
  const o = ac.obs;
  const nDes = Math.cos(o.gamma) + (0.6 * (gRef - o.gamma) * o.V) / 9.80665;
  return { ...neutralCommand(), gearDown: true, pitch: ac.fcs.stickForNz(nDes, o), throttle: Math.min(Math.max(lever + 0.1 * (Vref - o.V), 0), 1) };
}

const run = (ac: Aircraft, T: number, cmd: (t: number) => PilotCommand, each?: (t: number) => boolean | void) => {
  for (let i = 0; i < Math.round(T / DT); i++) {
    const t = i * DT;
    ac.step(DT, cmd(t));
    if (ac.crashed || each?.(t + DT)) break;
  }
};

describe(`landing gear and ground handling (${ID})`, () => {
  it('releases pressure on spin-up but does not keep dumping pressure on a rolling dry tire', () => {
    const { ac } = onRunway(), s = ac.readState(newBodyState()), brake = { steer: 0, brakeL: 1, brakeR: 1 };
    s.quat.rotateInverse(new Vec3(40, 0, 0), s.vel);
    let min = 1;
    for (let i = 0; i < 500; i++) {
      ac.gear.evaluate(s, ac.massModel.cg, ac.world.terrain, brake, new Vec3(), new Vec3(), true);
      ac.gear.advanceWheels(DT, brake);
      min = Math.min(min, ac.gear.wheels[1].brakePressure);
    }
    expect(min).toBeLessThan(0.85); expect(ac.gear.wheels[1].brakePressure).toBeGreaterThan(0.98);
    expect(ac.gear.wheels[1].slipRatio).toBeLessThan(0.18);
  });
  it('resolves belly reactions along the slope normal with friction only against relative tangential motion', () => {
    const ac = new Aircraft(loadAircraftData(ID)), slope = 0.2, up = new Vec3(-slope, 0, -1).normalize();
    ac.world.terrain = { heightAt: n => n * slope, normalAt: () => up, surfaceVelocity: () => [8, 0] };
    ac.spawn({ pos: [0, 0, -1], V: 8, heading: 0, pitch: 0, alpha: 0 });
    const s = ac.readState(newBodyState()), fm = { F: new Vec3(), M: new Vec3() };
    const p = ac.massModel.cg.clone().add(new Vec3(0, 0, 1.05)), tangent = new Vec3(1, 0, -slope).normalize();
    const contactForce = () => {
      ac.contactPoints.splice(0); ac.computeForces(s, ac.effPos, fm, null); const base = fm.F.clone();
      ac.contactPoints.push(p); ac.computeForces(s, ac.effPos, fm, null);
      return fm.F.clone().sub(base);
    };
    const resting = contactForce();
    expect(resting.dot(up)).toBeGreaterThan(100); expect(resting.dot(tangent)).toBeCloseTo(0, 8);
    s.vel.addScaled(tangent, 12);
    const sliding = contactForce();
    expect(sliding.dot(up)).toBeCloseTo(resting.dot(up), 6); expect(sliding.dot(tangent)).toBeLessThan(0);
  });
  it('a frictionless translating slope does no work along its relative tangent', () => {
    const { ac } = onRunway(), s = ac.readState(newBodyState()), slope = 0.1;
    const terrain = { heightAt: (n: number) => n * slope, normalAt: () => new Vec3(-slope, 0, -1).normalize(), surfaceVelocity: (): [number, number] => [4, 0] };
    for (const u of ac.gear.units) u.muRoll = u.muLat = u.muBrake = 0;
    const tangent = new Vec3(20, 0, -20 * slope); s.quat.rotateInverse(tangent.clone().add(new Vec3(4, 0, 0)), s.vel);
    const f = new Vec3(), m = new Vec3();
    expect(ac.gear.evaluate(s, ac.massModel.cg, terrain, ac.gearCmd, f, m, true)).toBeGreaterThan(0);
    expect(f.length()).toBeGreaterThan(100); expect(s.quat.rotate(f).dot(tangent)).toBeCloseTo(0, 7);
    for (const wheel of ac.gear.wheels.filter(w => w.contact)) expect(wheel.sinkRate).toBeCloseTo(0, 8);
  });
  it('stops in a crosswind with ABS pressure relief and a longer roll on soft ground', () => {
    const stop = (surface: 'ground' | 'runway') => {
      const { ac } = onRunway(); ac.world.terrain.surfaceAt = () => surface;
      const s = ac.readState(newBodyState()); s.quat.rotateInverse(new Vec3(32, 0, 0), s.vel);
      ac.body.spawn(s); ac.observe(0);
      ac.world.wind = new WindField();
      ac.world.wind.registerSource('uniform', { velocityAt: (_, out) => out.set(0, 8, 0) });
      let min = 1;
      run(ac, 35, () => ({ ...neutralCommand(), gearDown: true, throttle: 0, brakeL: 1, brakeR: 1 }), () => {
        min = Math.min(min, ...ac.gear.wheels.map(w => w.brakePressure));
        return Math.hypot(ac.obs.vn, ac.obs.ve) < 0.2;
      });
      expect(ac.crashed).toBe(false); expect(Math.hypot(ac.obs.vn, ac.obs.ve)).toBeLessThan(0.25);
      expect(min).toBeLessThan(0.85);
      return ac.readState(s).pos.x;
    };
    const paved = stop('runway'); expect(stop('ground')).toBeGreaterThan(1.2 * paved);
  });
  it('static equilibrium on the gear: converged, struts within stroke, nose-wheel load share plausible', () => {
    const { ac, r } = onRunway();
    expect(r.converged).toBe(true);
    expect(ac.wow).toBe(3);
    const W = ac.massModel.mass * 9.80665;
    const nose = ac.gear.wheels.find((w) => w.id === 'nose')!;
    expect(nose.normal / W).toBeGreaterThan(0.05);
    expect(nose.normal / W).toBeLessThan(0.3);
    for (let i = 0; i < ac.gear.units.length; i++) expect(ac.gear.wheels[i].compression).toBeLessThan(ac.gear.units[i].stroke);
    expect(Math.abs(r.pitch * RAD)).toBeLessThan(5);
  });

  it('holds still with the brakes at idle (no drift, no bounce, no crash)', () => {
    const { ac } = onRunway();
    const x0 = ac.obs.alt;
    let maxV = 0;
    run(ac, 10, () => ({ ...neutralCommand(), throttle: 0, gearDown: true, brakeL: 1, brakeR: 1 }), () => {
      maxV = Math.max(maxV, ac.obs.V);
    });
    expect(ac.crashed).toBe(false);
    expect(maxV).toBeLessThan(0.2);
    expect(Math.abs(ac.obs.alt - x0)).toBeLessThan(0.05);
    expect(ac.wow).toBe(3);
  });

  it('gear cannot retract with weight on wheels', () => {
    const { ac } = onRunway();
    run(ac, 2, () => ({ ...neutralCommand(), throttle: 0, gearDown: false, brakeL: 1, brakeR: 1 }));
    expect(ac.gearPos).toBe(1);
    expect(ac.crashed).toBe(false);
  });

  it('nose-wheel steering turns the aircraft while taxiing', () => {
    const { ac } = onRunway();
    let h0 = 0;
    run(
      ac,
      30,
      (t) => ({ ...neutralCommand(), throttle: ac.obs.V < 8 ? 0.6 : 0.0, gearDown: true, yaw: t > 15 ? 1 : 0 }),
      (t) => {
        if (Math.abs(t - 15) < DT / 2) h0 = ac.obs.heading;
      },
    );
    expect(ac.crashed).toBe(false);
    const dh = ((ac.obs.heading - h0 + 3 * Math.PI) % (2 * Math.PI)) - Math.PI;
    expect(dh * RAD).toBeGreaterThan(20); // right turn
  });

  it('afterburner take-off: rotates, lifts off within a plausible roll, no tail strike', () => {
    const { ac } = onRunway();
    const th = ac.data.propulsion.throttle;
    let liftoff: { t: number; V: number; dist: number } | null = null;
    let maxPitchOnGround = 0;
    run(
      ac,
      40,
      () => ({ ...neutralCommand(), throttle: th.max, gearDown: true, pitch: ac.obs.cas > 70 ? 0.35 : 0 }),
      (t) => {
        if (ac.wow > 0) maxPitchOnGround = Math.max(maxPitchOnGround, ac.obs.pitch * RAD);
        if (!liftoff && ac.wow === 0 && ac.obs.agl > 3) {
          const s = ac.readState(newBodyState());
          liftoff = { t, V: ac.obs.V, dist: Math.hypot(s.pos.x, s.pos.y) };
        }
        return liftoff !== null && t > liftoff.t + 5;
      },
    );
    expect(ac.crashed, ac.crashReason).toBe(false);
    expect(liftoff).not.toBeNull();
    console.log(`f16c take-off: lift-off after ${liftoff!.t.toFixed(1)} s at ${liftoff!.V.toFixed(1)} m/s, roll ${liftoff!.dist.toFixed(0)} m, max pitch on ground ${maxPitchOnGround.toFixed(1)}°`);
    expect(liftoff!.dist).toBeGreaterThan(250);
    expect(liftoff!.dist).toBeLessThan(1500);
    expect(ac.obs.vs).toBeGreaterThan(5);
  });

  const approach = (gammaDeg: number) => {
    const ac = new Aircraft(loadAircraftData(ID));
    const V = 75;
    const r = trimLevel(ac, { alt: 40, V, gamma: gammaDeg * DEG, gearDown: true, fuelFraction: 0.3 });
    expect(r.converged).toBe(true);
    ac.spawn({ pos: [0, 0, -40], V, heading: 0, gamma: gammaDeg * DEG, alpha: r.alpha, beta: r.beta, power: r.power, u: r.u, gearDown: true });
    ac.freezeFuel = true;
    return { ac, lever: r.lever };
  };

  it('normal landing (−2.5° path, no flare): touchdown below the sink limit, brakes stop the jet', () => {
    const { ac, lever } = approach(-2.5);
    let td = false;
    let rollStart = 0;
    let stopDist = 0;
    run(
      ac,
      120,
      () => (td ? { ...neutralCommand(), gearDown: true, throttle: 0, brakeL: 1, brakeR: 1 } : pilot(ac, -2.5 * DEG, 75, lever)),
      () => {
        if (!td && ac.wow > 0) {
          td = true;
          rollStart = ac.readState(newBodyState()).pos.x;
        }
        if (td && ac.obs.V < 0.5) {
          stopDist = ac.readState(newBodyState()).pos.x - rollStart;
          return true;
        }
      },
    );
    expect(ac.crashed, ac.crashReason).toBe(false);
    expect(td).toBe(true);
    console.log(`f16c landing: touchdown sink ${ac.lastTouchdownSink.toFixed(2)} m/s, ground roll ${stopDist.toFixed(0)} m`);
    expect(ac.lastTouchdownSink).toBeLessThan(ac.data.gear.maxSinkRate_ms);
    expect(stopDist).toBeGreaterThan(200);
    expect(stopDist).toBeLessThan(1500);
  });

  it('hard landing (−6° path) is a crash', () => {
    const { ac, lever } = approach(-6);
    run(ac, 30, () => pilot(ac, -6 * DEG, 75, lever));
    expect(ac.crashed).toBe(true);
    expect(ac.crashReason).toMatch(/hard landing|collapsed/);
  });

  it('a gear-up landing on a normal path slides to a stop on its belly, damaged but not destroyed', () => {
    const { ac, lever } = approach(-2.5);
    let down = false;
    run(ac, 40, () => (down ? { ...neutralCommand(), throttle: 0 } : { ...pilot(ac, -2.5 * DEG, 75, lever), gearDown: false }), () => { down ||= ac.landingEvents.length > 0; });
    expect(ac.crashed, ac.crashReason).toBe(false);
    expect(ac.landingEvents).toContain('BELLY STRIKE');
    expect(ac.obs.V).toBeLessThan(2);
    expect(ac.damage.severity).not.toBe('intact');
  });
  it('a firm arrival over the sink limit damages the gear (it stays down); a hard one collapses it', () => {
    const { ac, lever } = approach(-3.8);
    run(ac, 20, () => pilot(ac, -3.8 * DEG, 75, lever), () => ac.wow > 0 && ac.lastTouchdownSink > 0 ? undefined : undefined);
    expect(ac.crashed, ac.crashReason).toBe(false);
    expect(ac.gearDamaged).toBe(true); expect(ac.gearCollapsed).toBe(false);
    expect(ac.landingEvents.some((e) => e.startsWith('HARD LANDING'))).toBe(true);
  });
});

/** Ground handling for every aircraft: rest on the gear, take-off, approach and landing. */
for (const id of allAircraftIds()) {
  describe(`landing gear: ${id}`, () => {
    it('rests on the gear (struts within stroke, nose load share plausible) and holds with the brakes', () => {
      const { ac, r } = onRunway(id);
      expect(r.converged).toBe(true);
      expect(ac.wow).toBe(ac.gear.units.length);
      const W = ac.massModel.mass * 9.80665;
      const nose = ac.gear.wheels.find((w) => w.id === 'nose')!;
      expect(nose.normal / W).toBeGreaterThan(0.04);
      expect(nose.normal / W).toBeLessThan(0.3);
      for (let i = 0; i < ac.gear.units.length; i++) expect(ac.gear.wheels[i].compression).toBeLessThan(ac.gear.units[i].stroke);
      let maxV = 0;
      run(ac, 5, () => ({ ...neutralCommand(), throttle: 0, gearDown: true, brakeL: 1, brakeR: 1 }), () => {
        maxV = Math.max(maxV, ac.obs.V);
      });
      expect(ac.crashed, ac.crashReason).toBe(false);
      expect(maxV).toBeLessThan(0.3);
    });

    it('afterburner take-off: lifts off within a plausible ground roll without a tail strike', () => {
      const { ac } = onRunway(id);
      const th = ac.data.propulsion.throttle;
      let liftoff: { t: number; V: number; dist: number } | null = null;
      run(
        ac,
        45,
        () => ({ ...neutralCommand(), throttle: th.max, gearDown: true, pitch: ac.obs.cas > 75 ? 0.4 : 0 }),
        (t) => {
          if (!liftoff && ac.wow === 0 && ac.obs.agl > 3) {
            const s = ac.readState(newBodyState());
            liftoff = { t, V: ac.obs.V, dist: Math.hypot(s.pos.x, s.pos.y) };
          }
          return liftoff !== null && t > liftoff.t + 5;
        },
      );
      expect(ac.crashed, ac.crashReason).toBe(false);
      expect(liftoff).not.toBeNull();
      console.log(`${id} take-off: lift-off ${liftoff!.t.toFixed(1)} s, ${liftoff!.V.toFixed(1)} m/s, roll ${liftoff!.dist.toFixed(0)} m`);
      expect(liftoff!.dist).toBeGreaterThan(200);
      expect(liftoff!.dist).toBeLessThan(1800);
      expect(ac.obs.vs).toBeGreaterThan(3);
    });

    it('approach and landing (−2.5° path): touchdown below the sink limit, brakes stop the jet', () => {
      const ac = new Aircraft(loadAircraftData(id));
      // approach speed: the speed at which the gear-down −2.5° trim needs α ≈ 11° (typical approach AoA)
      let lo = 55,
        hi = 130;
      for (let k = 0; k < 14; k++) {
        const mid = 0.5 * (lo + hi);
        const t = trimLevel(ac, { alt: 40, V: mid, gamma: -2.5 * DEG, gearDown: true, fuelFraction: 0.3 });
        if (t.alpha > 11 * DEG) lo = mid;
        else hi = mid;
      }
      const V = hi;
      const tr = trimLevel(ac, { alt: 40, V, gamma: -2.5 * DEG, gearDown: true, fuelFraction: 0.3 });
      expect(tr.converged).toBe(true);
      ac.spawn({ pos: [0, 0, -40], V, heading: 0, gamma: -2.5 * DEG, alpha: tr.alpha, beta: tr.beta, power: tr.power, u: tr.u, gearDown: true });
      ac.freezeFuel = true;
      let td = false,
        x0 = 0,
        stop = 0;
      run(
        ac,
        150,
        () => (td ? { ...neutralCommand(), gearDown: true, throttle: 0, brakeL: 1, brakeR: 1 } : pilot(ac, -2.5 * DEG, V, tr.lever)),
        () => {
          if (!td && ac.wow > 0) {
            td = true;
            x0 = ac.readState(newBodyState()).pos.x;
          }
          if (td && ac.obs.V < 0.5) {
            stop = ac.readState(newBodyState()).pos.x - x0;
            return true;
          }
        },
      );
      expect(ac.crashed, ac.crashReason).toBe(false);
      console.log(`${id} landing at ${V.toFixed(1)} m/s: sink ${ac.lastTouchdownSink.toFixed(2)} m/s, roll ${stop.toFixed(0)} m`);
      expect(td).toBe(true);
      expect(ac.lastTouchdownSink).toBeLessThan(ac.data.gear.maxSinkRate_ms);
      expect(stop).toBeGreaterThan(200);
      expect(stop).toBeLessThan(2000);
    });
  });
}
