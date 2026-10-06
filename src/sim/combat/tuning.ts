import tuning from '../../../config/combat.json';
import profiles from '../../../data/combat/missiles.json';
import type { MissileData } from '../data/weaponSchema';
import { parseMissileProfiles } from './missileProfileSchema';
export type { MissileProfile } from './missileProfileSchema';

/** Deliberately game-scale tuning, independent of the catalogue's real-world reference figures. */
export const COMBAT = tuning;

/** Per-round gameplay data; no common target speed or guaranteed launch envelope. */
const parsedProfiles = parseMissileProfiles(profiles);
export function missileProfile(w: MissileData) {
  const p = parsedProfiles[w.id];
  if (!p) throw new Error(`Missing combat profile for missile ${w.id}`);
  if (p.family !== w.seekerType) throw new Error(`Combat profile family disagrees with catalogue for missile ${w.id}`);
  return p;
}
