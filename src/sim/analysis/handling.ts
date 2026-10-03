/**
 * Handling metrics used to compare aircraft ("feel"): roll rate, sustained/instantaneous turn,
 * energy retention in a max-performance 180° turn, transonic acceleration. All closed-loop through the
 * aircraft's own FCS (and, for the turn, the Mouse-Aim instructor) — the same code the player flies.
 */
import { Aircraft } from '../Aircraft';
import { trimLevel } from '../trim';
import { sustainedTurn, instantTurn } from './performance';
import { isa } from '../atmosphere';
import { neutralCommand } from '../control';
import { Instructor } from '../../control/Instructor';
import { AimState } from '../../control/AimState';
import { Vec3 } from '../math/vec3';
import { RAD, wrapPi } from '../units';

export interface HandlingMetrics {
  rollRate: number; // deg/s
  sustainedTurn: number; // deg/s
  sustainedMach: number;
  instantTurn: number; // deg/s
  speedAfterTurn: number; // m/s
  accelTime: number; // s (Infinity if not reached)
}

const DT = 1 / 240;

function spawnTrimmed(ac: Aircraft, alt: number, V: number) {
  ac.massModel.setFuelFraction(0.5);
  const r = trimLevel(ac, { alt, V, fuelFraction: 0.5 });
  ac.spawn({ pos: [0, 0, -alt], V, heading: 0, alpha: r.alpha, beta: r.beta, power: r.power, u: r.u, fuelFraction: 0.5 });
  ac.freezeFuel = true;
  return { ...neutralCommand(), throttle: r.lever };
}

export function handlingMetrics(ac: Aircraft): HandlingMetrics {
  const th = ac.data.propulsion.throttle;
  // roll rate
  const a5 = isa(5000).a;
  let cmd = spawnTrimmed(ac, 5000, 0.8 * a5);
  let pMax = 0;
  for (let i = 0; i < 240 * 1.5; i++) {
    ac.step(DT, { ...cmd, roll: 1 });
    const o = ac.obs;
    pMax = Math.max(pMax, Math.abs(o.p * Math.cos(o.alpha) + o.r * Math.sin(o.alpha)) * RAD);
  }
  // turns
  let best = { rate: 0, mach: 0 };
  for (let M = 0.4; M <= 1.0001; M += 0.05) {
    const t = sustainedTurn(ac, 5000, M, 100, { fuelFraction: 0.5 });
    if (t.rate * RAD > best.rate) best = { rate: t.rate * RAD, mach: M };
  }
  const it = instantTurn(ac, 5000, 0.6, { fuelFraction: 0.5 }).rate * RAD;
  // energy retention: 180° turn with the instructor at full AB
  cmd = spawnTrimmed(ac, 5000, 0.8 * a5);
  const aim = new AimState();
  aim.reset(Math.PI - 0.01, 0);
  const ins = new Instructor();
  const dir = new Vec3();
  let vAfter = NaN;
  const h0 = ac.obs.heading;
  for (let i = 0; i < 240 * 60; i++) {
    const o = ins.update(aim.direction(dir), ac, DT);
    ac.step(DT, { ...cmd, throttle: th.max, pitchByInstructor: true, pitch: o.pitch, roll: o.roll, yaw: o.yaw });
    if (Math.abs(wrapPi(ac.obs.track - h0)) > Math.PI - 0.05) {
      vAfter = ac.obs.V;
      break;
    }
  }
  // acceleration M0.8 → 1.2 at 10 km
  const a10 = isa(10000).a;
  cmd = spawnTrimmed(ac, 10000, 0.8 * a10);
  let tAcc = Infinity;
  for (let i = 0; i < 240 * 120; i++) {
    ac.step(DT, { ...cmd, throttle: th.max });
    if (ac.obs.mach >= 1.2) {
      tAcc = (i + 1) * DT;
      break;
    }
  }
  return { rollRate: pMax, sustainedTurn: best.rate, sustainedMach: best.mach, instantTurn: it, speedAfterTurn: vAfter, accelTime: tAcc };
}
