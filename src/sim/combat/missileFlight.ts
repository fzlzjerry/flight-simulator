import type { MissileData } from '../data/weaponSchema';
import type { MissileProfile } from './missileProfileSchema';
import { isa } from '../atmosphere';
import { clamp, DEG, G0 } from '../units';

export type MissileFlightPhase = 'ejected' | 'climb' | 'cruise' | 'terminal' | 'coast';

export interface MissileMotorState {
  thrust_N: number;
  mass_kg: number;
  accel_ms2: number;
  burning: boolean;
  pulse1End_s: number;
  defaultPulse2Start_s: number;
}

/** Route scale used to derive terminal handover distance without compressing real-world BVR envelopes. */
export function gameRouteScale(p: MissileProfile): number { return Math.min(p.seekRange_m, p.launchRange_m * 0.4); }

/** Shared piecewise-linear curve interpolation (also used for Mach-dependent Cd0 tables). */
export function gameCurve(points: readonly (readonly [number, number])[], input: number): number {
  if (input <= points[0][0]) return points[0][1];
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1], b = points[i];
    if (input <= b[0]) return a[1] + (b[1] - a[1]) * (input - a[0]) / (b[0] - a[0]);
  }
  return points[points.length - 1][1];
}

/** True when a missile's combat profile has a coast interval followed by a second burn pulse. */
export function isDualPulse(p: MissileProfile): boolean {
  return p.motor.length >= 3 && p.motor[1][1] === 0 && p.motor[2][1] > 0;
}

/** True when a weapon's physical motor phases (`data/weapons/*.json`) define a dual-pulse rocket motor. */
export function missileIsDualPulse(w: MissileData): boolean {
  return w.motor.phases.length >= 2 && (w.motor.phases[1].delay_s ?? 0) > 0 && w.motor.phases[1].thrust_N > 0;
}

/**
 * Single-source physical rocket motor state from `data/weapons/*.json`:
 * computes live thrust (N), live propellant-depleted mass (kg), and axial motor acceleration (m/s²),
 * supporting single-stage, boost-sustain, and adaptive dual-pulse motors (PL-15, R-77M).
 */
export function missileMotorState(w: MissileData, poweredAge: number, pulse2Start?: number): MissileMotorState {
  const phases = w.motor.phases;
  const dual = missileIsDualPulse(w);
  const pulse1End_s = phases[0]?.duration_s ?? 0;
  const defaultPulse2Start_s = dual ? pulse1End_s + (phases[1].delay_s ?? 0) : Infinity;
  if (poweredAge < 0 || phases.length === 0) {
    return { thrust_N: 0, mass_kg: w.mass_kg, accel_ms2: 0, burning: false, pulse1End_s, defaultPulse2Start_s };
  }
  let totalImpulse = 0;
  for (const ph of phases) totalImpulse += ph.thrust_N * ph.duration_s;
  let elapsed = 0;
  let usedImpulse = 0;
  let thrust_N = 0;
  for (let i = 0; i < phases.length; i++) {
    const ph = phases[i];
    const start = i === 1 && dual && pulse2Start !== undefined ? pulse2Start : elapsed + (ph.delay_s ?? 0);
    const end = start + ph.duration_s;
    if (poweredAge >= start && poweredAge < end) {
      thrust_N = ph.thrust_N;
      usedImpulse += ph.thrust_N * (poweredAge - start);
    } else if (poweredAge >= end) {
      usedImpulse += ph.thrust_N * ph.duration_s;
    }
    elapsed = end;
  }
  const burnFrac = totalImpulse > 0 ? clamp(usedImpulse / totalImpulse, 0, 1) : 1;
  const mass_kg = Math.max(10, w.mass_kg - w.motor.propellant_kg * burnFrac);
  return { thrust_N, mass_kg, accel_ms2: thrust_N / mass_kg, burning: thrust_N > 0, pulse1End_s, defaultPulse2Start_s };
}

/** Mach-dependent zero-lift drag coefficient from `data/weapons/*.json`, with ×1.28 coasting base drag when motor is off. */
export function missileCd0(w: MissileData, mach: number, burning: boolean): number {
  return gameCurve(w.aero.cd0, Math.max(0, mach)) * (burning ? 1.0 : 1.28);
}

/**
 * Physical maximum lateral acceleration (m/s²) combining:
 *  - slender-body + fin normal force (Jorgensen crossflow lift + `aero.cnAlpha_perRad` at usable AoA),
 *  - powered jet-vane TVC authority (`aero.tvc_deg > 0` while motor burns),
 *  - strict structural / autopilot `w.maxG * G0` cap.
 */
export function missileMaxLateralAccel(w: MissileData, speed: number, altitude: number, poweredAge: number, pulse2Start?: number): number {
  const motor = missileMotorState(w, poweredAge, pulse2Start);
  const atm = isa(Math.max(0, altitude));
  const S = Math.PI * (w.diameter_m * 0.5) ** 2;
  const qS = 0.5 * atm.rho * speed * speed * S;
  const planRatio = (w.length_m * w.diameter_m) / Math.max(S, 1e-6);
  const tvcActive = motor.burning && w.aero.tvc_deg > 0;
  const alphaMax = tvcActive ? 0.62 : 0.46;
  const sinA = Math.sin(alphaMax), cosA = Math.cos(alphaMax);
  const cnMax = w.aero.cnAlpha_perRad * sinA * cosA + 1.2 * planRatio * sinA * sinA;
  const aeroForce = qS * cnMax;
  const tvcForce = tvcActive ? motor.thrust_N * Math.sin(w.aero.tvc_deg * DEG) : 0;
  return Math.min(w.maxG * G0, (aeroForce + tvcForce) / motor.mass_kg);
}

/**
 * Single-source physical axial acceleration (m/s², excluding gravity) shared by `Missile` and `LaunchZone`:
 *   a_axial = (Thrust − D_0(M, ρ, burning) − D_i(a_lat, ρ, V)) / m(t)
 */
export function missileSpeedChange(
  w: MissileData,
  speed: number,
  altitude: number,
  poweredAge: number,
  lateralAccel_ms2 = 0,
  pulse2Start?: number,
): number {
  const motor = missileMotorState(w, poweredAge, pulse2Start);
  const atm = isa(Math.max(0, altitude));
  const v = Math.max(0, speed);
  const mach = v / Math.max(atm.a, 1);
  const S = Math.PI * (w.diameter_m * 0.5) ** 2;
  const qS = 0.5 * atm.rho * v * v * S;
  const drag0 = qS * missileCd0(w, mach, motor.burning);
  // Induced drag from normal force (combined maneuver lateral G + gravity trim)
  let dragInduced = 0;
  if (qS > 1) {
    const normalForce = motor.mass_kg * Math.hypot(lateralAccel_ms2, G0 * 0.65);
    const planRatio = (w.length_m * w.diameter_m) / Math.max(S, 1e-6);
    const cnSlope = Math.max(w.aero.cnAlpha_perRad + 0.18 * planRatio, 6);
    const alpha = Math.min(0.65, normalForce / (qS * cnSlope));
    dragInduced = normalForce * Math.tan(alpha);
  }
  return (motor.thrust_N - drag0 - dragInduced) / motor.mass_kg;
}

/** Physical loft elevation cue (m) and flight phase using `data/weapons/*.json` loft geometry and `MissileProfile` bounds. */
export function missileLoft(w: MissileData, p: MissileProfile, range: number, poweredAge: number, hasCue: boolean): { offset: number; phase: MissileFlightPhase } {
  if (poweredAge < 0) return { offset: 0, phase: 'ejected' };
  const terminal = gameRouteScale(p) * p.flight.terminalRangeFraction;
  if (hasCue && range <= terminal) return { offset: 0, phase: 'terminal' };
  const peakLoft = p.loft_m > 0 ? p.loft_m : w.guidance.loft_deg > 0 ? Math.min(7500, w.guidance.loft_deg * 260) : 0;
  if (!hasCue || peakLoft <= 0) return { offset: 0, phase: missileMotorState(w, poweredAge).burning ? 'cruise' : 'coast' };
  const rise = clamp(poweredAge / Math.max(p.flight.climbTime_s, 1.5), 0, 1);
  // Scale loft apex smoothly with range so short shots loft gently and BVR shots climb into the stratosphere.
  const rangeScale = clamp((range - terminal) / Math.max(w.guidance.loftRange_m * 0.65, terminal), 0, 1);
  const offset = peakLoft * rise * rangeScale;
  return { offset, phase: rise < 1 ? 'climb' : 'cruise' };
}

// ---- Legacy profile-curve helpers (retained for schema/unit-test compatibility) ----

export function gameMotor(p: MissileProfile, poweredAge: number, pulse2Start?: number): number {
  if (poweredAge < 0) return 0;
  if (pulse2Start !== undefined && isDualPulse(p)) {
    const [b1Dur, b1Acc] = p.motor[0];
    if (poweredAge < b1Dur) return b1Acc;
    if (poweredAge < pulse2Start) return 0;
    const [b2Dur, b2Acc] = p.motor[2];
    if (poweredAge < pulse2Start + b2Dur) return b2Acc;
    return 0;
  }
  for (const [duration, acceleration] of p.motor) {
    if (poweredAge < duration) return acceleration;
    poweredAge -= duration;
  }
  return 0;
}

/** Flight and advisory fly-outs use the same authored speed loss, including powered/coast and turn costs. */
export function gameSpeedChange(p: MissileProfile, speed: number, altitude: number, poweredAge: number, turning = 0, pulse2Start?: number): number {
  const motor = gameMotor(p, poweredAge, pulse2Start), f = p.flight;
  const loss = p.drag * speed * speed * gameCurve(f.speedLoss, speed / f.speedReference_ms)
    * gameCurve(f.altitudeLoss, Math.max(0, altitude)) * (motor > 0 ? f.poweredLoss : f.coastLoss);
  return motor - loss - p.turnLoss * speed * turning * turning;
}

/** Game steering budget: speed and height curves, with optional boost agility. */
export function gameTurnBudget(p: MissileProfile, speed: number, altitude: number, powered: boolean): number {
  const f = p.flight;
  const speedScale = Math.max(gameCurve(f.speedTurn, speed / f.speedReference_ms), powered ? f.boostTurnFloor : 0);
  return Math.max(0, speed) * p.turnRate_degs * DEG * speedScale * gameCurve(f.altitudeTurn, Math.max(0, altitude));
}

/** The elevation cue fades continuously as the game projectile closes on its estimate. */
export function gameLoft(p: MissileProfile, range: number, poweredAge: number, hasCue: boolean): { offset: number; phase: MissileFlightPhase } {
  if (poweredAge < 0) return { offset: 0, phase: 'ejected' };
  const terminal = gameRouteScale(p) * p.flight.terminalRangeFraction;
  if (hasCue && range <= terminal) return { offset: 0, phase: 'terminal' };
  if (!hasCue || p.loft_m <= 0) return { offset: 0, phase: gameMotor(p, poweredAge) > 0 ? 'cruise' : 'coast' };
  const rise = clamp(poweredAge / p.flight.climbTime_s, 0, 1);
  const remaining = clamp((range - terminal) / Math.max(terminal * 0.75, 1), 0, 1);
  return { offset: p.loft_m * rise * remaining, phase: rise < 1 ? 'climb' : 'cruise' };
}
