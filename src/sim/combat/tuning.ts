import tuning from '../../../config/combat.json';
import profiles from '../../../data/combat/missiles.json';
import type { MissileData } from '../data/weaponSchema';

/** Deliberately game-scale tuning, independent of the catalogue's real-world reference figures. */
export const COMBAT = tuning;

/** Per-round gameplay data; no common target speed or guaranteed launch envelope. */
export type MissileProfile = typeof profiles.aim120c;
export function missileProfile(w: MissileData): MissileProfile {
  const p = (profiles as Record<string, MissileProfile>)[w.id];
  if (!p) throw new Error(`Missing combat profile for missile ${w.id}`);
  return p;
}
