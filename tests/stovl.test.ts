import { describe, expect, it } from 'vitest';
import { Aircraft } from '../src/sim/Aircraft';
import { neutralCommand } from '../src/sim/control';
import { Vec3 } from '../src/sim/math/vec3';
import { DEG } from '../src/sim/units';
import { WindField } from '../src/sim/weather/Wind';
import { loadAircraftData } from './helpers/load';

/**
 * F-35B lift system (data `propulsion.stovl`), physics only: converted at sea level, standing still, at MIL power the
 * lift fan, the main nozzle swivelled down and the roll posts carry the published STOVL lift; the split, roll-post
 * and nozzle-yaw effectors make pitch, roll and yaw moments without changing the lift; the hover moments about the
 * reference CG nearly cancel; conversion is limited to its speed and takes its time; no afterburner converted.
 */
function hoverAircraft(stovl = 1): Aircraft {
  const ac = new Aircraft(loadAircraftData('f35b'));
  ac.spawn({ pos: [0, 0, -500], V: 0, heading: 0, gamma: 0, alpha: 0, power: 50, stovl });
  return ac;
}

const idx = (ac: Aircraft, id: string) => ac.effectorIds.indexOf(id);

/** Total force/moment (body) for effector positions given in deg (others neutral), gravity removed. */
function fm(ac: Aircraft, set: Record<string, number>): { F: Vec3; M: Vec3 } {
  const eff = new Float64Array(ac.effectorIds.length);
  for (const [id, deg] of Object.entries(set)) eff[idx(ac, id)] = deg * DEG;
  const F = new Vec3(),
    M = new Vec3();
  ac.forceMomentFor(eff, F, M);
  F.z -= ac.mass * 9.80665 * (1 / (1 + 500 / 6371000) ** 2); // level attitude: gravity along body +z
  return { F, M };
}

describe('F-35B lift system', () => {
  const lift = loadAircraftData('f35b').propulsion.stovl!.lift_N;

  it('converted, at MIL power and standing still, carries the published STOVL lift (nozzle 90° down)', () => {
    const ac = hoverAircraft();
    const { F } = fm(ac, { nozzleSwivel: 90 });
    // at 500 m the engine gives a little less than its sea-level MIL thrust: the lift scales with it
    const e = ac.engines[0];
    expect(-F.z / (lift * (e.thrust / e.milSLS()))).toBeCloseTo(1, 2);
    expect(e.thrust / e.milSLS()).toBeGreaterThan(0.93);
    expect(Math.abs(F.x) / lift).toBeLessThan(0.01);
    // conventional: no lift, the thrust along the axis
    const cac = hoverAircraft(0);
    const c = fm(cac, {});
    expect(Math.abs(c.F.z) / lift).toBeLessThan(0.01);
    expect(c.F.x).toBeGreaterThan(0.5 * lift / 1.5);
  });

  it('the hover moments about the reference CG nearly cancel (the split trims them with authority to spare)', () => {
    const ac = hoverAircraft();
    const { M } = fm(ac, { nozzleSwivel: 90 });
    const full = fm(ac, { nozzleSwivel: 90, liftSplit: 20 }).M.y - M.y;
    expect(Math.abs(M.y)).toBeLessThan(0.3 * full);
  });

  it('pitch, roll and yaw controls make their moments without changing the lift', () => {
    const ac = hoverAircraft();
    const base = fm(ac, { nozzleSwivel: 90 });
    const up = fm(ac, { nozzleSwivel: 90, liftSplit: 20 });
    expect(up.M.y - base.M.y).toBeGreaterThan(0); // more fan → nose up
    expect(Math.abs(up.F.z - base.F.z) / lift).toBeLessThan(0.01);
    const right = fm(ac, { nozzleSwivel: 90, rollPost: 100 });
    expect(right.M.x - base.M.x).toBeGreaterThan(0); // more on the left post → right wing down
    expect(Math.abs(right.F.z - base.F.z) / lift).toBeLessThan(0.01);
    // the swivelled nozzle turned sideways: a side force and a yaw moment (positive yaw → nose left)
    const yaw = fm(ac, { nozzleSwivel: 90, nozzleYaw: 12.5 });
    expect(Math.abs(yaw.F.y) / lift).toBeGreaterThan(0.05);
    expect(yaw.M.z - base.M.z).toBeLessThan(0);
    // conventional, the nozzle yaw has no effect
    const cac = hoverAircraft(0);
    const c0 = fm(cac, {}),
      c1 = fm(cac, { nozzleYaw: 12.5 });
    expect(Math.abs(c1.F.y - c0.F.y)).toBeLessThan(1);
  });

  it('converts in its conversion time below the conversion speed, refuses above it; no afterburner converted', () => {
    const data = loadAircraftData('f35b');
    const st = data.propulsion.stovl!;
    const ac = new Aircraft(data);
    ac.spawn({ pos: [0, 0, -2000], V: 100, heading: 0, gamma: 0, alpha: 6 * DEG, power: 50 });
    const cmd = { ...neutralCommand(), throttle: 1.1, stovl: true };
    for (let t = 0; t < st.conversion_s * 0.5; t += 1 / 240) ac.step(1 / 240, cmd);
    expect(ac.lift!.conv).toBeGreaterThan(0.4);
    expect(ac.lift!.conv).toBeLessThan(0.6);
    expect(ac.engines[0].power).toBeLessThanOrEqual(50);
    const fast = new Aircraft(data);
    fast.spawn({ pos: [0, 0, -2000], V: 200, heading: 0, gamma: 0, alpha: 3 * DEG, power: 50 });
    for (let t = 0; t < 2; t += 1 / 240) fast.step(1 / 240, cmd);
    expect(fast.lift!.conv).toBe(0);
  });
});

// ---------------------------------------------------------------------------------------------------------------
// Hover law (fcs.stovl): translational-rate command, vertical speed by the engine power, transitions
// ---------------------------------------------------------------------------------------------------------------
import { trimGround, trimLevel } from '../src/sim/trim';
import { Instructor } from '../src/control/Instructor';
import { AimState } from '../src/control/AimState';
import { Engine } from '../src/sim/propulsion/Engine';
import type { PilotCommand } from '../src/sim/control';
import { newBodyState } from '../src/sim/body/RigidBody6DOF';

const STEP = 1 / 240;
const bs = newBodyState();
/** NED position (m) */
const posOf = (ac: Aircraft) => ac.readState(bs).pos;

function hover(h: number): { ac: Aircraft; cmd: PilotCommand } {
  const ac = new Aircraft(loadAircraftData('f35b'));
  const h0 = ac.world.terrain.heightAt(0, 0);
  ac.spawn({ pos: [0, 0, -(h0 + h)], V: 0, heading: 0, gamma: 0, alpha: 0, power: 44, stovl: 1, gearDown: true });
  ac.freezeFuel = true;
  return { ac, cmd: { ...neutralCommand(), stovl: true, climb: 0, gearDown: true } };
}

function run(ac: Aircraft, cmd: PilotCommand, T: number, input: (t: number, c: PilotCommand) => void, each?: (t: number) => void): void {
  for (let t = 0; t < T; t += STEP) {
    input(t, cmd);
    ac.step(STEP, cmd);
    each?.(t);
    if (ac.crashed) break;
  }
  expect(ac.crashed, ac.crashReason).toBe(false);
}

describe('F-35B hover law', () => {
  it('recaptures its position in a steady 15 m/s crosswind', () => {
    const { ac, cmd } = hover(100);
    ac.world.wind = new WindField();
    ac.world.wind.registerSource('uniform', { velocityAt: (_, out) => out.set(0, 15, 0) });
    let peak = 0;
    run(ac, cmd, 30, () => {}, () => { peak = Math.max(peak, Math.hypot(posOf(ac).x, posOf(ac).y)); });
    expect(peak).toBeLessThan(2);
    expect(Math.hypot(posOf(ac).x, posOf(ac).y)).toBeLessThan(2);
  });
  it('limits near-ground jet force corrections and can disable them', () => {
    const ac = hoverAircraft(), lift = ac.lift!;
    const total = (h: number) => lift.verticalThrusts(10000, ac.effPos, [0, 0, 0], h).reduce((a,b) => a+b);
    const free = total(Infinity);
    expect(total(0)).toBeGreaterThan(free); expect(total(0)).toBeLessThan(1.05 * free);
    expect(total(Math.abs(lift.postR.y))).toBeLessThan(free);
    lift.jetGroundEffect = false; expect(total(0)).toBe(free);
  });
  it('holds a hover hands-off: position within 2 m, height within 1 m, wings level', () => {
    const { ac, cmd } = hover(100);
    let drift = 0,
      dh = 0,
      tilt = 0;
    run(ac, cmd, 20, () => {}, () => {
      drift = Math.max(drift, Math.hypot(posOf(ac).x, posOf(ac).y));
      dh = Math.max(dh, Math.abs(ac.obs.agl - 100));
      tilt = Math.max(tilt, Math.abs(ac.obs.roll * 57.3), Math.abs(ac.obs.pitch * 57.3));
    });
    expect(drift).toBeLessThan(2);
    expect(dh).toBeLessThan(1);
    expect(tilt).toBeLessThan(2);
  });

  it('climbs and descends on the climb input; full descent from 30 m and 100 m touches down gently', () => {
    const c = hover(100);
    run(c.ac, c.cmd, 8, (t, k) => (k.climb = t > 1 && t < 5 ? 1 : 0));
    expect(c.ac.obs.agl).toBeGreaterThan(105);
    for (const h of [30, 100]) {
      const { ac, cmd } = hover(h);
      let sink = -1;
      run(ac, cmd, 60, (_t, k) => (k.climb = -1), () => {
        if (sink < 0 && ac.wow > 0) sink = ac.lastTouchdownSink;
      });
      expect(sink, `from ${h} m`).toBeGreaterThan(0);
      expect(sink, `from ${h} m`).toBeLessThan(1.5);
    }
  });

  it('let go of the climb input: stops within a few metres and holds that height (climb and descent)', () => {
    // the vertical-speed loop stopped a 5 m/s climb at 1.2 m/s² (13 m past the release) and its integrator, wound
    // up through the stop, let the jet sink back a metre; a full-rate descent took 14 m to stop
    const { ac, cmd } = hover(60);
    const stop = ac.data.fcs.stovl!.stopDist_m;
    let hRel = 0,
      peak = 0,
      low = 1e9;
    run(ac, cmd, 26, (t, k) => {
      k.climb = t < 12 ? 1 : 0;
      if (t < 12) hRel = ac.obs.agl;
    }, () => (peak = Math.max(peak, ac.obs.agl)));
    expect(peak - hRel, 'climb overshoot').toBeLessThan(8);
    expect(Math.abs(ac.obs.agl - peak), 'settles where it stopped').toBeLessThan(0.5);
    // descent: released low (≈ 30 m), where the sink is sized for a stop in about stopDist_m
    const d = hover(40);
    run(d.ac, d.cmd, 18, (t, k) => {
      k.climb = t < 4 ? -1 : 0;
      if (t < 4) hRel = d.ac.obs.agl;
    }, () => (low = Math.min(low, d.ac.obs.agl)));
    expect(hRel - low, 'descent overshoot').toBeLessThan(1.4 * Math.max(stop, 0.25 * hRel));
    expect(Math.abs(d.ac.obs.agl - low), 'settles where it stopped').toBeLessThan(0.5);
  });

  it('translates on the stick and stops where released; holds the heading where the pedals leave it', () => {
    const { ac, cmd } = hover(100);
    run(ac, cmd, 16, (t, k) => {
      k.pitch = t > 1 && t < 6 ? -0.3 : 0;
      k.roll = t > 1 && t < 4 ? 0.5 : 0;
    });
    const o = ac.obs;
    expect(posOf(ac).x).toBeGreaterThan(20); // flew forward
    expect(posOf(ac).y).toBeGreaterThan(5); // and to the right
    expect(Math.hypot(o.vn, o.ve)).toBeLessThan(1); // stopped
    expect(Math.abs(o.agl - 100)).toBeLessThan(3);
    let hdgAtRelease = 0;
    run(ac, cmd, 12, (t, k) => {
      k.pitch = k.roll = 0;
      k.yaw = t < 3 ? 1 : 0;
      if (t < 3) hdgAtRelease = ac.obs.heading;
    });
    const turned = ac.obs.heading * 57.3;
    expect(turned).toBeGreaterThan(30);
    expect(ac.obs.heading).toBeGreaterThan(hdgAtRelease - 0.02); // no swing back past the release heading
  });

  it('takes off vertically from the runway, hovers and lands vertically', () => {
    const ac = new Aircraft(loadAircraftData('f35b'));
    trimGround(ac, { north: 0, east: 0, heading: 0, fuelFraction: ac.data.mass.defaultFuelFraction, power: 0 });
    ac.lift!.conv = 1;
    ac.freezeFuel = true;
    const cmd = { ...neutralCommand(), stovl: true, climb: 0, gearDown: true, throttle: 0 };
    let liftoff = -1,
      maxAgl = 0,
      sink = -1;
    run(ac, cmd, 40, (t, k) => (k.climb = t > 1 && t < 9 ? 1 : t > 22 ? -1 : 0), (t) => {
      if (liftoff < 0 && ac.wow === 0) liftoff = t;
      maxAgl = Math.max(maxAgl, ac.obs.aglGear);
      if (liftoff > 0 && sink < 0 && ac.wow > 0) sink = ac.lastTouchdownSink;
    });
    expect(liftoff).toBeGreaterThan(0);
    expect(maxAgl).toBeGreaterThan(5);
    expect(sink).toBeGreaterThan(0);
    expect(sink).toBeLessThan(1.5);
    expect(ac.engines[0].power).toBeLessThan(5); // back to idle on the wheels
  });

  it('accelerates out of a low hover to wing-borne flight without sinking at the hand-over, and converts back', () => {
    // the app handed the stick to Mouse Aim only once the hover law's weight had fallen below ½, ~0.5 s after the
    // law had let go: the held W (forward = velocity in the hover law) reached the conventional law as a full push and
    // the jet sank 4–5 m; aiming where the nose pointed (tilted down to accelerate) then flew it into the ground
    const { ac, cmd } = hover(30);
    const th = ac.data.propulsion.throttle;
    const aim = new AimState();
    const ins = new Instructor();
    const dir = new Vec3();
    let minAgl = 1e9,
      hHand = NaN,
      minAfter = 1e9,
      inHover = true;
    run(ac, cmd, 70, (_t, k) => {
      if (ac.fcs.status.hoverMode && inHover) {
        k.pitch = -1; // hold W
        k.pitchByInstructor = false;
        k.throttle = Engine.powerToLever(Math.min(ac.engines[0].power, 50), th.abDetent, th.max);
      } else {
        if (inHover) {
          // as the app: W is ignored until released, the aim set ahead in a climb-out attitude
          hHand = ac.obs.agl;
          aim.reset(ac.obs.heading, Math.max(ac.obs.pitch, ac.obs.gamma, 0) + 8 * DEG);
          ins.reset();
          k.gearDown = false;
        }
        inHover = false;
        const s = ins.update(aim.direction(dir), ac, STEP);
        k.pitch = s.pitch;
        k.roll = s.roll;
        k.yaw = s.yaw;
        k.pitchByInstructor = true;
        minAfter = Math.min(minAfter, ac.obs.agl);
      }
      if (ac.obs.V > 90) k.stovl = false;
    }, () => (minAgl = Math.min(minAgl, ac.obs.agl)));
    expect(ac.lift!.conv).toBe(0);
    expect(ac.obs.V).toBeGreaterThan(120);
    expect(minAgl, 'height held while accelerating').toBeGreaterThan(26);
    expect(hHand - minAfter, 'sink after the hand-over').toBeLessThan(0.5);
  });

  it('converts at 100 m/s, slows down and settles into a hover at about the same height', () => {
    const ac = new Aircraft(loadAircraftData('f35b'));
    const h0 = ac.world.terrain.heightAt(0, 0);
    const r = trimLevel(ac, { alt: h0 + 300, V: 100 });
    ac.spawn({ pos: [0, 0, -(h0 + 300)], V: 100, heading: 0, gamma: 0, alpha: r.alpha, beta: r.beta, power: r.power, u: r.u });
    ac.freezeFuel = true;
    const cmd = { ...neutralCommand(), throttle: r.lever, stovl: true, climb: 0 };
    const aim = new AimState();
    aim.reset(0, 9 * DEG);
    const ins = new Instructor();
    const dir = new Vec3();
    let minAgl = 1e9,
      maxAgl = 0;
    run(ac, cmd, 90, (_t, k) => {
      if (ac.fcs.status.hoverMode) {
        k.pitch = k.roll = k.yaw = 0;
        k.pitchByInstructor = false;
      } else {
        const s = ins.update(aim.direction(dir), ac, STEP);
        k.pitch = s.pitch;
        k.roll = s.roll;
        k.yaw = s.yaw;
        k.pitchByInstructor = true;
        k.throttle = Math.max(0, k.throttle - 0.1 * STEP);
      }
    }, () => {
      minAgl = Math.min(minAgl, ac.obs.agl);
      maxAgl = Math.max(maxAgl, ac.obs.agl);
    });
    expect(ac.obs.V).toBeLessThan(1);
    expect(Math.abs(ac.obs.vs)).toBeLessThan(0.5);
    expect(minAgl).toBeGreaterThan(220);
    expect(maxAgl).toBeLessThan(340);
  });
});
