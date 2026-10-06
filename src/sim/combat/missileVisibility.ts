import type { MissileData } from '../data/weaponSchema';

export type SmokeClass = MissileData['motor']['smoke'];

/** Presentation and spotting balance, deliberately not a physical exhaust/sensor model. */
const VISIBILITY = {
  high: { opacity: 0.65, width: 0.35, spread: 1.6, lifetimeScale: 1, visualRangeScale: 1, visualDwellScale: 1 },
  low: { opacity: 0.23, width: 0.2, spread: 0.85, lifetimeScale: 0.6, visualRangeScale: 0.65, visualDwellScale: 1.5 },
} as const;

export function missileVisibility(smoke: SmokeClass) { return VISIBILITY[smoke]; }
