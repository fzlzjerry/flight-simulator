/**
 * Where the procedural model draws a planform surface. The procedural description may move a surface
 * (`procedural.surfaceOffsets_m`) where the estimated aero planform and the reference drawing disagree on its
 * position; effects tied to a surface (vapour sheets, wingtip vortices) must follow the drawn surface.
 * Visual only — the flight model always uses the planform as is.
 */
import type { AircraftData } from '../../sim/data/schema';

type Surface = NonNullable<AircraftData['geometry']['planform']>['surfaces'][number];
export type SurfaceOffsets = Record<string, [number, number, number]> | undefined;

/** A planform surface at its drawn position. */
export function placed(s: Surface, offsets: SurfaceOffsets): Surface {
  const o = offsets?.[s.id];
  if (!o) return s;
  return { ...s, rootLE_m: [s.rootLE_m[0] + o[0], s.rootLE_m[1] + o[1], s.rootLE_m[2] + o[2]] };
}
