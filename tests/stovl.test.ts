import { describe, expect, it } from 'vitest';
import { Aircraft } from '../src/sim/Aircraft';
import { neutralCommand } from '../src/sim/control';
import { Vec3 } from '../src/sim/math/vec3';
import { DEG } from '../src/sim/units';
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
