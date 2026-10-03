/**
 * Where the visual model draws a planform surface. Where the estimated aero planform and the drawn aircraft
 * disagree, the procedural description offsets a surface (`procedural.surfaceOffsets_m`) and a GLB model gives
 * the drawn geometry (`model.drawnSurfaces`); effects tied to a surface (vapour sheets, wingtip vortices) must
 * follow the drawn surface. Visual only — the flight model always uses the planform as is.
 */
import type { AircraftData } from '../../sim/data/schema';

type Surface = NonNullable<AircraftData['geometry']['planform']>['surfaces'][number];
type V3 = [number, number, number];
export type DrawnSurfaces = NonNullable<AircraftData['model']>['drawnSurfaces'];

/** drawn surfaces from per-surface root offsets */
export function fromOffsets(offsets: Record<string, V3> | undefined): DrawnSurfaces {
  if (!offsets) return undefined;
  return Object.fromEntries(Object.entries(offsets).map(([id, o]) => [id, { offset_m: o }]));
}

/** A planform surface as drawn: drawn geometry replaces the planform's, then the root offset applies. */
export function placed(s: Surface, drawn: DrawnSurfaces): Surface {
  const d = drawn?.[s.id];
  if (!d) return s;
  const { offset_m: o, source: _source, ...geom } = d;
  const r = { ...s, ...Object.fromEntries(Object.entries(geom).filter(([, v]) => v !== undefined)) } as Surface;
  if (!o) return r;
  return { ...r, rootLE_m: [r.rootLE_m[0] + o[0], r.rootLE_m[1] + o[1], r.rootLE_m[2] + o[2]] };
}

/** trailing edge of the tip chord, right side (y > 0); `side` −1 mirrors it */
export function tipTrailingEdge(s: Surface, side: 1 | -1 = 1): V3 {
  const g = (s.dihedral_deg * Math.PI) / 180;
  const [x0, y0, z0] = s.rootLE_m;
  return [x0 - s.span_m * Math.tan((s.sweepLE_deg * Math.PI) / 180) - s.tipChord_m, side * (Math.abs(y0) + s.span_m * Math.cos(g)), z0 - s.span_m * Math.sin(g)];
}
