/**
 * Advisory launch zone from a one-dimensional fly-out of the same authored game curves as `Missile`.
 * Its elevation estimate follows the common climb/terminal cue over a representative game route; it does not
 * reproduce target manoeuvres, steering lag or the actual three-dimensional trajectory.
 *  - Rmax: the farthest launch that still reaches a target holding its course, with energy left to manoeuvre;
 *  - Rne (no-escape): the farthest launch that still catches the target if it turns away at once (6 g) and runs.
 * The fly-out depends only on the missile, the altitude and the launch speed, so it is cached on a coarse grid; the
 * target's motion enters only in the closed-form chase that follows.
 */
import type { MissileData } from '../data/weaponSchema';
import { COMBAT, missileProfile } from './tuning';
import { gameLoft, gameSpeedChange } from './missileFlight';

export interface LaunchZone { rMax: number; rNe: number }

const DT = 0.2;
const G = 9.81;
/** the slowest a missile may arrive and still steer (m/s), and its least speed over a fleeing target */
const END_SPEED = 260, OVERTAKE = 80;
/** a fleeing fighter's acceleration in afterburner and the speed it gains (m/s², m/s) */
const RUN_ACCEL = 4, RUN_GAIN = 120;
const cache = new Map<string, { s: Float64Array; v: Float64Array }>();

function flyOut(w: MissileData, altitude: number, launchSpeed: number, ejected: boolean) {
  const p = missileProfile(w);
  const alt = Math.round(altitude / 250) * 250, v0 = Math.round(launchSpeed / 10) * 10;
  const key = `${w.id}:${alt}:${v0}:${ejected ? 1 : 0}`;
  const hit = cache.get(key);
  if (hit) return hit;
  const n = Math.ceil(p.life_s / DT) + 1, s = new Float64Array(n), v = new Float64Array(n);
  const delay = ejected ? COMBAT.launch.ejectDelay_s : 0;
  let x = 0, speed = v0 + (ejected ? 0 : COMBAT.launch.railSpeed_ms);
  for (let i = 0; i < n; i++) {
    s[i] = x; v[i] = speed;
    const age = i * DT - delay;
    const elevation = gameLoft(p, Math.max(p.launchRange_m - x, 0), age, true).offset;
    speed = Math.max(speed + gameSpeedChange(p, speed, alt + elevation, age) * DT, 0);
    x += speed * DT;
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
  const { s, v } = flyOut(w, altitude, launchSpeed, ejected);
  // the escape: turning from its present aspect to straight away at 6 g, then running in afterburner (gaining up to
  // RUN_GAIN at RUN_ACCEL)
  const V = Math.max(targetSpeed, 1), omega = 6 * G / V;
  const aspect = Math.acos(Math.max(-1, Math.min(1, away / V))), turn = aspect / omega, gainTime = RUN_GAIN / RUN_ACCEL;
  let rMax = 0, rNe = 0;
  const endMax = Math.max(END_SPEED, away + OVERTAKE);
  for (let i = 1; i < s.length; i++) {
    const t = i * DT;
    if (v[i] >= endMax) rMax = Math.max(rMax, s[i] - away * t);
    const run = Math.max(t - turn, 0), accel = Math.min(run, gainTime);
    const fled = V / omega * (Math.sin(aspect) - Math.sin(aspect - omega * Math.min(t, turn))) + V * run + RUN_ACCEL * accel * (run - 0.5 * accel);
    if (v[i] >= Math.max(END_SPEED, V + RUN_ACCEL * accel + OVERTAKE)) rNe = Math.max(rNe, s[i] - fled);
  }
  // Fixed game advisory margins account loosely for the omitted steering/gravity costs; no guaranteed hit claim.
  return { rMax: rMax * 0.92, rNe: Math.min(rNe * 0.9, rMax * 0.92) };
}
