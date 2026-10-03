import { describe, expect, it } from 'vitest';
import { trimmedAircraft, fly } from './helpers/sim';
import { allAircraftIds, loadAircraftData } from './helpers/load';
import { DEG, RAD } from '../src/sim/units';
import { Vec3 } from '../src/sim/math/vec3';

/** FCS limits and responses for every aircraft; expectations come from each aircraft's own data. */
for (const id of allAircraftIds()) {
  describe(`FCS limits and responses (${id})`, () => {
    it('full aft stick at high q̄ reaches the G limit quickly without exceeding it', () => {
      const { ac, cmd } = trimmedAircraft(id, { alt: 3000, V: 280 });
      const nzMax = ac.data.fcs.limits.nzMax;
      let maxNz = 0;
      let tNear = Infinity;
      fly(
        ac,
        4,
        (t) => ({ ...cmd, pitch: t > 0.1 ? 1 : 0 }),
        (t) => {
          maxNz = Math.max(maxNz, ac.obs.nz);
          if (ac.obs.nz > nzMax - 1 && tNear === Infinity) tNear = t;
        },
      );
      expect(maxNz).toBeLessThanOrEqual(nzMax + 0.2);
      expect(maxNz).toBeGreaterThan(nzMax - 0.5);
      expect(tNear).toBeLessThan(1.8);
    });

    it('full forward stick does not exceed the negative G limit', () => {
      const { ac, cmd } = trimmedAircraft(id, { alt: 3000, V: 280 });
      let minNz = 1;
      fly(
        ac,
        3,
        (t) => ({ ...cmd, pitch: t > 0.1 ? -1 : 0 }),
        () => (minNz = Math.min(minNz, ac.obs.nz)),
      );
      expect(minNz).toBeGreaterThanOrEqual(ac.data.fcs.limits.nzMin - 0.6);
      expect(minNz).toBeLessThan(-2);
    });

    it('full aft stick at low speed holds α at the limiter (or at the aerodynamic authority limit) without overshoot or departure', () => {
      const { ac, cmd } = trimmedAircraft(id, { alt: 6000, V: 130 });
      const err: number[] = [];
      const lims: number[] = [];
      let maxBeta = 0,
        peak = -9,
        authorityLimited = 0,
        n = 0;
      const chMin = ac.data.fcs.channelLimits.pitch[0];
      fly(
        ac,
        6,
        (t) => ({ ...cmd, pitch: t > 0.1 ? 1 : 0 }),
        (t) => {
          const e = ac.obs.alpha - ac.fcs.status.alphaLimit;
          peak = Math.max(peak, e);
          maxBeta = Math.max(maxBeta, Math.abs(ac.obs.beta));
          // measured over the last 1.5 s, after a moving authority ceiling (speed bleeding off) has settled
          if (t > 4.5) {
            err.push(e);
            lims.push(ac.fcs.status.alphaLimit);
            n++;
            // full nose-up channel and still below the limit: the airframe cannot trim higher at this speed
            if (ac.fcs.status.u[1] <= chMin + 0.5 && e < 0) authorityLimited++;
          }
        },
      );
      const max = Math.max(...err) * RAD,
        min = Math.min(...err) * RAD;
      expect(peak * RAD, 'overshoot above the α limit').toBeLessThan(2.5);
      expect(max).toBeLessThan(1);
      // a rising authority ceiling (speed bleeding off, TVC gaining relative authority) is followed, not held
      const ceilingMoving = (Math.max(...lims) - Math.min(...lims)) * RAD > 2;
      if (authorityLimited < 0.8 * n && !ceilingMoving) {
        expect(min).toBeGreaterThan(-3);
        expect(max - min).toBeLessThan(2);
      }
      expect(maxBeta * RAD).toBeLessThan(3);
      expect(ac.crashed).toBe(false);
    });

    it('full roll stick reaches the commanded roll rate and stops', () => {
      const { ac, cmd } = trimmedAircraft(id, { alt: 5000, V: 250 });
      const pCmd = ac.fcs.pMax(ac.obs) * RAD;
      let maxP = 0;
      fly(
        ac,
        3,
        (t) => ({ ...cmd, roll: t > 0.1 && t < 1.2 ? 1 : 0 }),
        () => (maxP = Math.max(maxP, Math.abs(ac.obs.p * RAD))),
      );
      expect(maxP).toBeGreaterThan(0.85 * pCmd);
      expect(maxP).toBeLessThan(1.1 * pCmd);
      expect(Math.abs(ac.obs.p * RAD)).toBeLessThan(5);
    });

    it('pedal produces sideslip within the command', () => {
      const { ac, cmd } = trimmedAircraft(id, { alt: 5000, V: 220 });
      let maxBeta = 0;
      fly(
        ac,
        3,
        (t) => ({ ...cmd, yaw: t > 0.1 ? 1 : 0 }),
        () => (maxBeta = Math.max(maxBeta, Math.abs(ac.obs.beta * RAD))),
      );
      expect(maxBeta).toBeGreaterThan(2);
      expect(maxBeta).toBeLessThan(ac.data.fcs.yaw.betaCmdMax_deg + 1.5);
    });

    it('every effector of a control channel adds to that channel\'s moment (allocation signs)', () => {
      // the Su-57's differential thrust vectoring was allocated against its fins in yaw, cancelling more than half
      // of the yaw authority at low speed with afterburner (β 35° departure in a Mouse-Aim reversal)
      for (const [V, throttle] of [
        [250, 1],
        [130, loadAircraftData(id).propulsion.throttle.max],
      ]) {
        const { ac, cmd } = trimmedAircraft(id, { alt: 5000, V });
        fly(ac, 3, () => ({ ...cmd, throttle }));
        const f = ac.fcs as unknown as { plant: { forceMomentFor(u: Float64Array, F: Vec3, M: Vec3): void }; alloc: Float64Array[] };
        const base = Float64Array.from(ac.effPos);
        const F = new Vec3(),
          M0 = new Vec3(),
          M1 = new Vec3();
        f.plant.forceMomentFor(base, F, M0);
        for (let ch = 0; ch < 3; ch++) {
          const parts: [string, number][] = [];
          ac.data.effectors.forEach((e, k) => {
            const a = f.alloc[ch][k];
            if (Math.abs(a) < 1e-9) return;
            const t = Float64Array.from(base);
            t[k] += a * DEG;
            f.plant.forceMomentFor(t, F, M1);
            parts.push([e.id, [M1.x - M0.x, M1.y - M0.y, M1.z - M0.z][ch]]);
          });
          const net = parts.reduce((sum, [, m]) => sum + m, 0);
          for (const [e, m] of parts) if (Math.abs(m) > 0.02 * Math.abs(net)) expect(Math.sign(m), `${['roll', 'pitch', 'yaw'][ch]}: ${e} at ${V} m/s`).toBe(Math.sign(net));
        }
      }
    });

    it('no pitch limit cycle at low dynamic pressure: a stick doublet dies out once the stick is released', () => {
      // rate-limited, weakly authoritative pitch controls at low q̄ (canards, thrust vectoring) used to sustain a
      // ±2–3 g oscillation after a doublet; the Nz-loop bandwidth is capped by the available pitch authority
      for (const [alt, V] of [
        [6000, 180],
        [200, 120],
      ]) {
        const { ac, cmd } = trimmedAircraft(id, { alt, V });
        ac.freezeFuel = true;
        const stick = (t: number) => (t < 0.5 ? 0 : t < 1.5 ? -0.6 : t < 2.5 ? -0.2 : t < 3.5 ? -0.6 : 0);
        let lo = 9,
          hi = -9;
        fly(
          ac,
          9,
          (t) => ({ ...cmd, pitch: stick(t) }),
          (t) => {
            if (t > 6) {
              lo = Math.min(lo, ac.obs.nz);
              hi = Math.max(hi, ac.obs.nz);
            }
          },
        );
        expect(lo, `${alt} m ${V} m/s`).toBeGreaterThan(0.4);
        expect(hi, `${alt} m ${V} m/s`).toBeLessThan(1.6);
      }
    });

    it('releasing a hard pull at medium and high altitude settles at 1 g without a pitch oscillation', () => {
      // the linear Nz loop drove the rate-limited pitch controls to the stop and reversed them too late: an F-16
      // released from 4 g at 8000 m undershot to −0.8 g and kept oscillating (−2.2…+2.7 g at 11 km)
      for (const [alt, V] of [
        [8000, 205],
        [6000, 180],
        [11000, 250],
      ]) {
        const { ac, cmd } = trimmedAircraft(id, { alt, V });
        ac.freezeFuel = true;
        let peak = 0,
          min = 9,
          lo = 9,
          hi = -9;
        fly(
          ac,
          8,
          (t) => ({ ...cmd, pitch: t > 0.3 && t < 2.5 ? 0.5 : 0 }),
          (t) => {
            if (t < 2.5) peak = Math.max(peak, ac.obs.nz);
            else min = Math.min(min, ac.obs.nz);
            if (t > 5) {
              lo = Math.min(lo, ac.obs.nz);
              hi = Math.max(hi, ac.obs.nz);
            }
          },
        );
        const what = `${alt} m ${V} m/s`;
        expect(peak, what).toBeGreaterThan(3.5);
        expect(min, what).toBeGreaterThan(-0.2);
        expect(lo, what).toBeGreaterThan(0.5);
        expect(hi, what).toBeLessThan(1.3);
      }
    });

    it('α limit at low Mach: settles at the data limit unless authority-limited (closed loop, full aft stick)', () => {
      const { ac, cmd } = trimmedAircraft(id, { alt: 3000, V: 135 });
      let a = 0;
      fly(
        ac,
        8,
        () => ({ ...cmd, pitch: 1 }),
        () => (a = ac.obs.alpha),
      );
      // the active limit: data limit (Mach, g-dependent) capped by the FCS's control-authority ceiling
      const lim = ac.fcs.status.alphaLimit;
      expect(lim).toBeLessThanOrEqual(Math.min(ac.fcs.alphaLimit(ac.obs.mach, true), ac.fcs.alphaLimitForNz(Math.max(ac.obs.nz, 1)) * DEG) + 1e-9);
      const saturatedNoseUp = ac.fcs.status.u[1] <= ac.data.fcs.channelLimits.pitch[0] + 0.5;
      expect((a - lim) * RAD).toBeLessThan(1.5);
      if (!saturatedNoseUp) expect(Math.abs((a - lim) * RAD)).toBeLessThan(1.5);
    });
  });
}
