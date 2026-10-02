import { describe, expect, it } from 'vitest';
import { trimmedAircraft, fly, DT } from './helpers/sim';
import { Instructor } from '../src/control/Instructor';
import { AimState } from '../src/control/AimState';
import { Vec3 } from '../src/sim/math/vec3';
import { newBodyState } from '../src/sim/body/RigidBody6DOF';
import { DEG, RAD } from '../src/sim/units';

interface Result {
  t2: number;
  overshoot: number;
  rollReversals: number;
  finalErr: number;
  maxNz: number;
  maxAlphaExcess: number;
}

/** Closed loop: aircraft + FCS + instructor tracking a fixed world aim direction (heading/elevation offsets in deg). */
function track(id: string, alt: number, V: number, dHdg: number, dElev: number, T: number, throttle: 'cruise' | 'ab'): Result {
  const { ac, cmd } = trimmedAircraft(id, { alt, V });
  ac.freezeFuel = true;
  const aim = new AimState();
  aim.reset(dHdg * DEG, dElev * DEG);
  const ins = new Instructor();
  const dir = new Vec3(),
    nose = new Vec3();
  const st = newBodyState();
  const r: Result = { t2: -1, overshoot: 0, rollReversals: 0, finalErr: 180, maxNz: 0, maxAlphaExcess: -90 };
  let lastSign = 0;
  fly(
    ac,
    T,
    () => {
      const o = ins.update(aim.direction(dir), ac, DT);
      return { ...cmd, throttle: throttle === 'ab' ? 1.1 : cmd.throttle, pitch: o.pitch, roll: o.roll, yaw: o.yaw };
    },
    (t) => {
      const o = ac.obs;
      ac.readState(st);
      st.quat.rotate(nose.set(1, 0, 0), nose);
      const err = Math.acos(Math.min(1, nose.dot(aim.direction(dir)))) * RAD;
      r.finalErr = err;
      r.maxNz = Math.max(r.maxNz, o.nz);
      const aLim = Math.min(ac.fcs.alphaLimit(o.mach, true), ac.fcs.alphaLimitForNz(Math.max(o.nz, 1)) * DEG);
      r.maxAlphaExcess = Math.max(r.maxAlphaExcess, (o.alpha - aLim) * RAD);
      if (r.t2 < 0 && err < 2) r.t2 = t;
      if (r.t2 >= 0) {
        r.overshoot = Math.max(r.overshoot, err);
        if (Math.abs(o.p * RAD) > 5) {
          const s = Math.sign(o.p);
          if (lastSign !== 0 && s !== lastSign) r.rollReversals++;
          lastSign = s;
        }
      }
    },
  );
  expect(ac.crashed).toBe(false);
  return r;
}

// [alt, V, Δheading°, Δelevation°, T s, throttle]
const ACCEPT: [number, number, number, number, number, 'cruise' | 'ab'][] = [
  [5000, 250, 3, 0, 8, 'cruise'],
  [5000, 250, -2, -2, 8, 'cruise'],
  [5000, 250, 30, 0, 12, 'cruise'],
  [5000, 250, 0, 45, 15, 'cruise'],
  [5000, 250, 0, -45, 15, 'cruise'],
  [5000, 250, 90, 0, 18, 'cruise'],
  [5000, 250, -150, 10, 22, 'cruise'],
  [3000, 350, 90, 0, 18, 'cruise'],
  [11000, 400, 45, 0, 18, 'cruise'],
  [5000, 250, 90, 0, 18, 'ab'],
  [5000, 250, -150, 10, 22, 'ab'],
  [2000, 140, 60, 10, 18, 'ab'],
];

describe('Mouse-Aim instructor (F-16): smooth tracking within limits', () => {
  for (const [alt, V, dh, de, T, thr] of ACCEPT) {
    it(`aim Δhdg ${dh}°, Δelev ${de}° at ${alt} m, ${V} m/s (${thr})`, () => {
      const r = track('f16c', alt, V, dh, de, T, thr);
      const msg = JSON.stringify(r);
      expect(r.t2, msg).toBeGreaterThan(0); // reached within 2°
      expect(r.finalErr, msg).toBeLessThan(2);
      expect(r.overshoot, msg).toBeLessThan(4); // no significant overshoot after arrival
      expect(r.rollReversals, msg).toBeLessThanOrEqual(2); // no roll hunting
      expect(r.maxNz, msg).toBeLessThanOrEqual(9.2); // G limit
      expect(r.maxAlphaExcess, msg).toBeLessThanOrEqual(1); // AoA limit (incl. g-dependent limit) + 1°
    });
  }
});
