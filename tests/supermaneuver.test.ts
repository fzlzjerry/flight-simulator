import { describe, expect, it } from 'vitest';
import { trimmedAircraft, fly } from './helpers/sim';
import { allAircraftIds, loadAircraftData } from './helpers/load';
import { DEG, RAD } from '../src/sim/units';
import type { Aircraft } from '../src/sim/Aircraft';
import { Instructor } from '../src/control/Instructor';
import { AimState } from '../src/control/AimState';
import { Vec3 } from '../src/sim/math/vec3';

/**
 * Post-stall behaviour (plan §12: the estimated aircraft's post-stall flight is a behavioural demonstration):
 *  - Su-27 / Su-57 / F-22A (and, as a game override, F-16C / F-35A / F-35B) with the α limiter switched OFF: Pugachev's Cobra — full aft stick, then centred stick
 *    and afterburner; the nose comes up far past the normal limit and the aircraft recovers by itself, wings level;
 *    below the entry speed the HUD gives (`postStallEntrySpeed`) the pull-through is open, well above it G-capped.
 *  - the same input with the limiter ON stays at the normal α limit.
 *  - F-22A: 60° α held under full aft stick and full power (2-D TVC), no lateral departure, recovers on release.
 */

/** Wing tilt from the horizontal (deg): asin(e_y · down) = asin(sin φ cos θ) — defined even with the nose vertical. */
const wingTilt = (ac: Aircraft) => Math.asin(Math.sin(ac.obs.roll) * Math.cos(ac.obs.pitch)) * RAD;

interface Cobra {
  alphaMax: number;
  tPeak: number;
  tRecover: number;
  altLoss: number;
  tiltMax: number;
  nzMax: number;
  crashed: boolean;
}

function cobra(id: string, V: number, hold: number, limiter: boolean): Cobra {
  const alt = 1000;
  const { ac, cmd } = trimmedAircraft(id, { alt, V });
  const abMax = ac.data.propulsion.throttle.max;
  const r: Cobra = { alphaMax: 0, tPeak: 0, tRecover: NaN, altLoss: 0, tiltMax: 0, nzMax: 0, crashed: false };
  fly(
    ac,
    12,
    // full aft stick for `hold`, then centred stick and full afterburner to fly out
    (t) => ({ ...cmd, alphaLimiter: limiter, pitch: t < hold ? 1 : 0, throttle: t < hold ? cmd.throttle : abMax }),
    (t) => {
      const a = ac.obs.alpha * RAD;
      if (a > r.alphaMax) {
        r.alphaMax = a;
        r.tPeak = t;
      }
      if (r.alphaMax > 50 && Number.isNaN(r.tRecover) && a < 30) r.tRecover = t;
      r.altLoss = Math.max(r.altLoss, alt - ac.obs.alt);
      if (Number.isNaN(r.tRecover)) r.tiltMax = Math.max(r.tiltMax, Math.abs(wingTilt(ac)));
      r.nzMax = Math.max(r.nzMax, ac.obs.nz);
    },
  );
  r.crashed = ac.crashed;
  console.log(
    `REPORT cobra ${id} V ${V} m/s hold ${hold} s limiter ${limiter ? 'on' : 'off'}: α max ${r.alphaMax.toFixed(1)}° at ${r.tPeak.toFixed(1)} s, back below 30° at ${Number.isNaN(r.tRecover) ? '—' : r.tRecover.toFixed(1) + ' s'}, wing tilt ≤ ${r.tiltMax.toFixed(1)}°, altitude loss ${r.altLoss.toFixed(0)} m, Nz max ${r.nzMax.toFixed(1)}`,
  );
  return r;
}

describe('Cobra (α limiter off)', () => {
  // entry 450 km/h at 1000 m (the classic Cobra entry window is 400–450 km/h)
  for (const [id, alphaMin] of [
    ['su27', 60], // estimated aero: the peak stays below the 90–110° flown by the real aircraft (docs/reports/phase-2.md)
    ['su57', 80], // 3-D TVC keeps nose-up authority past the tail's stall
    ['f22a', 60], // 2-D TVC
    // game override (the real FCS has no limiter switch): the airframes themselves can do it
    ['f16c', 70], // NASA wind-tunnel data
    ['f35a', 55],
    ['f35b', 55],
  ] as const) {
    it(`${id}: nose far past the normal limit, then self-recovery wings level`, () => {
      const r = cobra(id, 125, 2.5, false);
      expect(r.crashed).toBe(false);
      expect(r.alphaMax).toBeGreaterThanOrEqual(alphaMin);
      expect(r.alphaMax).toBeLessThan(130);
      expect(r.tRecover).toBeLessThan(10);
      expect(r.tiltMax).toBeLessThan(30);
      expect(r.altLoss).toBeLessThan(150);
    });
  }

  it('su27: the same input with the limiter on stays at the normal α limit', () => {
    const { ac } = trimmedAircraft('su27', { alt: 1000, V: 125 });
    const aLim = ac.fcs.alphaLimit(0.35, true) * RAD;
    const r = cobra('su27', 125, 2.5, true);
    expect(r.crashed).toBe(false);
    expect(r.alphaMax).toBeLessThan(aLim + 2);
  });
});

const SWITCHABLE = allAircraftIds().filter((id) => loadAircraftData(id).fcs.limits.alphaLimiterSwitchable);

describe('Cobra entry speed (HUD hint)', () => {
  for (const id of SWITCHABLE)
    it(`${id}: a limiter-off pull 15 % below the entry speed goes post-stall, 50 % above it stays G-capped`, () => {
      const peak = (f: number) => {
        const probe = trimmedAircraft(id, { alt: 1000, V: 150 }).ac;
        const vEntry = probe.fcs.postStallEntrySpeed(probe.obs);
        const { ac, cmd } = trimmedAircraft(id, { alt: 1000, V: f * vEntry });
        let aMax = 0,
          nzMax = 0;
        fly(
          ac,
          3.5,
          (t) => ({ ...cmd, alphaLimiter: false, pitch: t > 0.3 ? 1 : 0 }),
          () => {
            aMax = Math.max(aMax, ac.obs.alpha * RAD);
            nzMax = Math.max(nzMax, ac.obs.nz);
          },
        );
        console.log(`REPORT cobra entry ${id}: ${(vEntry * 3.6).toFixed(0)} km/h at 1000 m; ${f}× → α max ${aMax.toFixed(0)}°, Nz max ${nzMax.toFixed(1)}`);
        expect(ac.crashed).toBe(false);
        expect(nzMax).toBeLessThanOrEqual(ac.data.fcs.limits.nzMax + 0.2);
        return aMax;
      };
      expect(peak(0.85)).toBeGreaterThan(50);
      expect(peak(1.5)).toBeLessThan(50);
    });
});

describe('α limiter off: protections that stay active', () => {
  for (const id of SWITCHABLE) {
    it(`${id}: full aft stick at high q̄ (5 000 m, 250 m/s) stays within the G limit`, () => {
      const { ac, cmd } = trimmedAircraft(id, { alt: 5000, V: 250 });
      let nzMax = 0;
      fly(ac, 4, () => ({ ...cmd, alphaLimiter: false, pitch: 1 }), () => (nzMax = Math.max(nzMax, ac.obs.nz)));
      console.log(`REPORT limiter-off high-q̄ pull ${id}: Nz max ${nzMax.toFixed(2)} (limit ${ac.data.fcs.limits.nzMax})`);
      expect(ac.crashed).toBe(false);
      expect(nzMax).toBeLessThanOrEqual(ac.data.fcs.limits.nzMax + 0.2);
    });
    // Mouse Aim: the instructor plans within the normal limit; its stick must never pull through
    for (const [alt, V, dH, dE] of [
      [5000, 250, -150, 10],
      [3000, 180, 120, 30],
    ] as const)
      it(`${id}: Mouse Aim with the limiter off stays within the normal α limit (${alt} m, ${V} m/s, Δh ${dH}°, Δe ${dE}°)`, () => {
        const { ac, cmd } = trimmedAircraft(id, { alt, V });
        ac.freezeFuel = true;
        const aim = new AimState();
        aim.reset(dH * DEG, dE * DEG);
        const ins = new Instructor();
        const dir = new Vec3();
        let excess = -90,
          nzMax = 0;
        fly(
          ac,
          14,
          () => {
            const o = ins.update(aim.direction(dir), ac, 1 / 240, false);
            return { ...cmd, alphaLimiter: false, pitchByInstructor: true, throttle: ac.data.propulsion.throttle.max, pitch: o.pitch, roll: o.roll, yaw: o.yaw };
          },
          () => {
            excess = Math.max(excess, (ac.obs.alpha - ac.fcs.alphaLimit(ac.obs.mach, true)) * RAD);
            nzMax = Math.max(nzMax, ac.obs.nz);
          },
        );
        expect(ac.crashed).toBe(false);
        expect(excess).toBeLessThan(1);
        expect(nzMax).toBeLessThanOrEqual(ac.data.fcs.limits.nzMax + 0.2);
      });
  }
});

describe('F-22A: 60° α controllable', () => {
  it('full aft stick and full power hold α ≈ 60° without lateral departure, recovers on release', () => {
    const { ac, cmd } = trimmedAircraft('f22a', { alt: 3000, V: 150 });
    const abMax = ac.data.propulsion.throttle.max;
    let aLo = Infinity,
      aHi = -Infinity,
      betaMax = 0,
      tiltMax = 0,
      tRecover = NaN;
    fly(
      ac,
      14,
      (t) => ({ ...cmd, throttle: abMax, pitch: t < 8 ? 1 : 0 }),
      (t) => {
        const a = ac.obs.alpha * RAD;
        if (t > 4 && t < 8) {
          aLo = Math.min(aLo, a);
          aHi = Math.max(aHi, a);
        }
        if (t < 8) {
          betaMax = Math.max(betaMax, Math.abs(ac.obs.beta * RAD));
          tiltMax = Math.max(tiltMax, Math.abs(wingTilt(ac)));
        }
        if (t > 8 && Number.isNaN(tRecover) && a < 20) tRecover = t - 8;
      },
    );
    console.log(`REPORT f22a 60° α hold: α ∈ [${aLo.toFixed(1)}, ${aHi.toFixed(1)}]° over 4–8 s, |β| ≤ ${betaMax.toFixed(2)}°, wing tilt ≤ ${tiltMax.toFixed(1)}°, back below 20° ${tRecover.toFixed(1)} s after release`);
    expect(ac.crashed).toBe(false);
    expect(aLo).toBeGreaterThan(57);
    expect(aHi).toBeLessThan(63);
    expect(betaMax).toBeLessThan(3);
    expect(tiltMax).toBeLessThan(15);
    expect(tRecover).toBeLessThan(5);
  });
});
