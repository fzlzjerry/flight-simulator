/**
 * Advisory launch zone from a physical one-dimensional fly-out sharing the exact same single-source propulsion,
 * ISA aerodynamics, mass burn, induced drag, dual-pulse ignition, and loft energy exchange as `Missile`.
 *  - Rmax: the farthest launch that still reaches a target holding its course, with energy left to manoeuvre;
 *  - Rne (no-escape): the farthest launch that still catches the target if it turns away at once (6 g) and runs.
 * The fly-out depends only on the missile, launch altitude, launch speed, and ejection delay, so it is cached on a
 * coarse grid; the target's motion enters in the closed-form chase that follows.
 */
import type { MissileData } from '../data/weaponSchema';
import { clamp, G0 } from '../units';
import { COMBAT, missileProfile } from './tuning';
import { missileIsDualPulse, missileLoft, missileSpeedChange } from './missileFlight';

export interface LaunchZone { rMax: number; rNe: number }

const DT = 0.2;
/** the slowest a missile may arrive and still steer (m/s), and its least speed over a fleeing target */
const END_SPEED = 260, OVERTAKE = 80;
/** a fleeing fighter's acceleration in afterburner and the speed it gains (m/s², m/s) */
const RUN_ACCEL = 4, RUN_GAIN = 120;
const cache = new Map<string, { s: Float64Array; v: Float64Array }>();

function flyOut(w: MissileData, altitude: number, launchSpeed: number, ejected: boolean, lofted: boolean) {
  const p = missileProfile(w);
  const alt = Math.round(altitude / 250) * 250, v0 = Math.round(launchSpeed / 10) * 10;
  const key = `${w.id}:${alt}:${v0}:${ejected ? 1 : 0}:${lofted ? 1 : 0}`;
  const hit = cache.get(key);
  if (hit) return hit;
  const life = Math.max(w.life_s, p.life_s);
  const n = Math.ceil(life / DT) + 1, s = new Float64Array(n), v = new Float64Array(n);
  const delay = ejected ? COMBAT.launch.ejectDelay_s : 0;
  const dual = missileIsDualPulse(w);
  const p1End = w.motor.phases[0]?.duration_s ?? 0;
  const maxCoastEnd = dual ? p1End + (w.motor.phases[1].delay_s ?? 0) : Infinity;
  let pulse2Start: number | undefined = undefined;
  let x = 0, speed = v0 + (ejected ? 0 : COMBAT.launch.railSpeed_ms), prevElev = 0;
  const refRoute = Math.max(w.envelope.rMax_m, p.launchRange_m);
  for (let i = 0; i < n; i++) {
    s[i] = x; v[i] = speed;
    const age = i * DT - delay;
    if (dual && pulse2Start === undefined && age >= p1End) {
      if (age >= maxCoastEnd || (age >= p1End + 2.5 && speed < 560)) pulse2Start = age;
    }
    const rawElev = lofted ? missileLoft(w, p, Math.max(refRoute - x, 0), age, true).offset : 0;
    // Limit climb/dive path slope so loft energy exchange matches 3D trajectory kinematics.
    const maxStepElev = Math.max(speed, 100) * DT * Math.sin((w.guidance.loft_deg + 6) * Math.PI / 180);
    const elevation = prevElev + clamp(rawElev - prevElev, -maxStepElev, maxStepElev);
    const sinGamma = speed > 20 ? clamp((elevation - prevElev) / (speed * DT), -0.65, 0.65) : 0;
    prevElev = elevation;
    const axial = missileSpeedChange(w, speed, alt + elevation, age, 0, pulse2Start) - G0 * sinGamma;
    speed = Math.max(speed + axial * DT, 0);
    x += speed * Math.sqrt(Math.max(0.25, 1 - sinGamma * sinGamma)) * DT;
  }
  const out = { s, v };
  if (cache.size > 4096) cache.clear();
  cache.set(key, out);
  return out;
}

/**
 * @param away the target's velocity component along the line of sight, away from the shooter (m/s; negative closing)
 * @param targetSpeed its speed (m/s)
 */
export function launchZone(w: MissileData, altitude: number, launchSpeed: number, away: number, targetSpeed: number, ejected = false): LaunchZone {
  const lofted = away <= 0 && (w.guidance.loft_deg > 0 || missileProfile(w).loft_m > 0);
  const { s, v } = flyOut(w, altitude, launchSpeed, ejected, lofted);
  // Tail-chase / escape trajectories spend little time lofted (shorter range), so Rne uses the unlofted fly-out when shorter.
  const flat = lofted ? flyOut(w, altitude, launchSpeed, ejected, false) : { s, v };
  // The escape: turning from its present aspect to straight away at 6 g, then running in afterburner (gaining up to
  // RUN_GAIN at RUN_ACCEL).
  const V = Math.max(targetSpeed, 1), omega = 6 * G0 / V;
  const aspect = Math.acos(clamp(away / V, -1, 1)), turn = aspect / omega, gainTime = RUN_GAIN / RUN_ACCEL;
  let rMax = 0, rNe = 0;
  const endMax = Math.max(END_SPEED, away + OVERTAKE);
  for (let i = 1; i < s.length; i++) {
    const t = i * DT;
    if (v[i] >= endMax) rMax = Math.max(rMax, s[i] - away * t);
    const run = Math.max(t - turn, 0), accel = Math.min(run, gainTime);
    const fled = V / omega * (Math.sin(aspect) - Math.sin(aspect - omega * Math.min(t, turn))) + V * run + RUN_ACCEL * accel * (run - 0.5 * accel);
    const sNe = Math.max(s[i], flat.s[i]), vNe = s[i] >= flat.s[i] ? v[i] : flat.v[i];
    if (vNe >= Math.max(END_SPEED, V + RUN_ACCEL * accel + OVERTAKE)) rNe = Math.max(rNe, sNe - fled);
  }
  // Advisory margins account for 3D terminal APN steering and finite target maneuver costs.
  return { rMax: rMax * 0.92, rNe: Math.min(rNe * 0.88, rMax * 0.92) };
}
