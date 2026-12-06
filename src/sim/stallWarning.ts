/**
 * Stall warning α by Mach: the geometric lift peak from the type's own aerodynamics (clean, neutral controls), less a margin, the
 * way a stall-warning system is set. Computed once per type (~0.15 s) when it is first flown. The warning used to
 * sound only past 30° α below 150 m/s — later than the stall itself for most types (maximum lift at 25–38°).
 */
import { Aircraft } from './Aircraft';
import type { AircraftData } from './data/schema';
import { stallAlpha } from './analysis/performance';
import { DEG } from './units';

const MACHS = [0.2, 0.4, 0.6, 0.8, 0.95, 1.2];
/** warning margin below the α of maximum lift */
export const STALL_MARGIN = 3 * DEG;
const tables = new Map<string, number[]>();

/** The type's table (computed on the first call): α of maximum lift at MACHS. */
export function stallTable(data: AircraftData): number[] {
  let t = tables.get(data.id);
  if (!t) {
    const scratch = new Aircraft(data);
    t = MACHS.map((m) => stallAlpha(scratch, 3000, m).geometricAlpha);
    tables.set(data.id, t);
  }
  return t;
}

export function stallWarningState(ac: Aircraft): { active: boolean; threshold: number } {
  const threshold = stallWarningAlpha(ac.data, ac.obs.mach);
  return { threshold, active: ac.wow === 0 && !ac.crashed && ac.obs.V > 15 && !ac.fcs.status.hoverMode && ac.obs.alpha > threshold };
}

/** α (rad) above which the stall warning sounds at this Mach; Infinity until the type's table exists. */
export function stallWarningAlpha(data: AircraftData, mach: number): number {
  const t = tables.get(data.id);
  if (!t) return Infinity;
  const m = Math.min(Math.max(mach, MACHS[0]), MACHS[MACHS.length - 1]);
  let i = 0;
  while (i < MACHS.length - 2 && m > MACHS[i + 1]) i++;
  const f = (m - MACHS[i]) / (MACHS[i + 1] - MACHS[i]);
  return t[i] + (t[i + 1] - t[i]) * f - STALL_MARGIN;
}
