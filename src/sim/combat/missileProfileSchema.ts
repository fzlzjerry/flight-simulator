import { z } from 'zod';

/** Fictional game settings. Reference weapon geometry is deliberately not a second flight model. */
export const LaunchModeS = z.enum(['normal', 'boresight', 'datalink', 'loal', 'hoj']);
export type LaunchMode = z.infer<typeof LaunchModeS>;

const Positive = z.number().finite().positive();
const Nonnegative = z.number().finite().nonnegative();
const GameCurveS = z.array(z.tuple([Nonnegative, Nonnegative])).min(2).superRefine((points, ctx) => {
  for (let i = 1; i < points.length; i++) if (points[i][0] <= points[i - 1][0]) ctx.addIssue({ code: 'custom', message: 'curve inputs must increase', path: [i, 0] });
});

export const MissileProfileS = z.object({
  family: z.enum(['ir', 'arh', 'sarh']),
  motor: z.array(z.tuple([Positive, Nonnegative])).min(1),
  drag: Positive, turnRate_degs: Positive, turnLoss: Nonnegative, response_s: Positive,
  life_s: Positive, loft_m: Nonnegative, seekRange_m: Positive, launchRange_m: Positive, minRange_m: Nonnegative,
  gimbal_deg: Positive.max(120), scan_deg: Positive.max(120), fov_deg: Positive.max(120), trackRate_degs: Positive,
  warmup_s: Positive, lock_s: Positive, memory_s: Positive, rejection: Nonnegative.max(1), imaging: z.boolean(),
  burstRadius_m: Positive, burstPower: Positive,
  modes: z.array(LaunchModeS).min(1),
  /** Fictional position/status return channel; none never reveals onboard tracking to the launching player. */
  telemetry: z.enum(['none', 'status']),
  /** Midcourse inertial navigation architecture: none, pure INS (drifts over coast), or GNSS-aided INS. */
  navigation: z.enum(['none', 'ins', 'gps-ins']).optional(),
  /** Datalink architecture: none, one-way uplink, or two-way uplink+telemetry. */
  datalink: z.enum(['none', 'one-way', 'two-way']).optional(),
  /** Focal-plane-array imaging IR seeker physical parameters (4th/5th-gen IIR rounds). */
  fpa: z.object({
    ifov_mrad: Positive,
    bloomDeg: Positive,
    spectralBands: z.union([z.literal(1), z.literal(2)]),
  }).strict().optional(),
  /** Synthetic response curves, authored for this game's feel, not measured weapon coefficients. */
  flight: z.object({
    poweredLoss: Positive, coastLoss: Positive,
    speedReference_ms: Positive, speedLoss: GameCurveS, altitudeLoss: GameCurveS,
    speedTurn: GameCurveS, altitudeTurn: GameCurveS,
    boostTurnFloor: Nonnegative.max(1), prediction_s: Positive,
    climbTime_s: Positive, terminalRangeFraction: Positive.max(1), routeLookAhead: Positive.max(4),
  }).strict(),
  search: z.object({
    capture_s: Nonnegative, switch_s: Positive, switchMargin: Positive,
    scanPeriod_s: Positive, scanWidth_deg: Positive.max(90), emitterMemory_s: Positive,
  }).strict(),
}).strict().superRefine((p, ctx) => {
  if (p.motor.reduce((sum, [duration]) => sum + duration, 0) >= p.life_s) ctx.addIssue({ code: 'custom', message: 'motor phases must finish before expiry', path: ['motor'] });
  if (p.minRange_m >= p.launchRange_m) ctx.addIssue({ code: 'custom', message: 'minimum range must be below advisory range', path: ['minRange_m'] });
  if (!p.modes.includes('normal') || new Set(p.modes).size !== p.modes.length) ctx.addIssue({ code: 'custom', message: 'modes must be unique and include normal', path: ['modes'] });
  const allowed: readonly string[] = p.family === 'arh' ? ['normal', 'boresight', 'datalink', 'hoj'] : p.family === 'ir' ? ['normal', 'loal'] : ['normal'];
  if (p.modes.some((m) => !allowed.includes(m))) ctx.addIssue({ code: 'custom', message: 'mode is unavailable for this game seeker family', path: ['modes'] });
  if (p.family !== 'arh' && p.telemetry !== 'none') ctx.addIssue({ code: 'custom', message: 'this game family has no return channel', path: ['telemetry'] });
});

export type MissileProfile = z.infer<typeof MissileProfileS>;
export function parseMissileProfiles(raw: unknown): Record<string, MissileProfile> {
  return z.record(z.string(), MissileProfileS).parse(raw);
}
