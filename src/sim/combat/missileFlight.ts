import type { MissileProfile } from './missileProfileSchema';
import { clamp, DEG } from '../units';

export type MissileFlightPhase = 'ejected' | 'climb' | 'cruise' | 'terminal' | 'coast';

/** Game route scale: a long-range sensor must not make every shot a terminal-only path. */
export function gameRouteScale(p: MissileProfile): number { return Math.min(p.seekRange_m, p.launchRange_m * 0.4); }

/** Shared interpolation for deliberately synthetic game curves. */
export function gameCurve(points: readonly (readonly [number, number])[], input: number): number {
  if (input <= points[0][0]) return points[0][1];
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1], b = points[i];
    if (input <= b[0]) return a[1] + (b[1] - a[1]) * (input - a[0]) / (b[0] - a[0]);
  }
  return points[points.length - 1][1];
}

/** True when a missile's propulsion profile has an unpowered coast interval followed by a second burn pulse. */
export function isDualPulse(p: MissileProfile): boolean {
  return p.motor.length >= 3 && p.motor[1][1] === 0 && p.motor[2][1] > 0;
}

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
