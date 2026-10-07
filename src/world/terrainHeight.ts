/**
 * Procedural world height field (metres above MSL) on the flat-earth NED plane.
 * Pure & deterministic: the physics ground contact, the terrain worker and the renderer all call it.
 *
 * Layout: sea to the west, coastline a few km west of the airfield, rolling hills inland and a mountain
 * range further east. Each airfield's area is flattened to its elevation.
 */
import { Simplex2 } from './noise';
import { RUNWAY, airfieldAt, runwayDistance } from './runway';
import { LAYOUTS, pavedAt, siteDistance, structureTop, type Ruins } from './airfieldLayout';

const N = new Simplex2(20261002);
const N2 = new Simplex2(77);

const smooth = (e0: number, e1: number, x: number) => {
  const t = Math.min(Math.max((x - e0) / (e1 - e0), 0), 1);
  return t * t * (3 - 2 * t);
};

/**
 * No terrain is higher (m): plains ≤ 25 + 45, hills ≤ 380, mountains ≤ 3200 (fbm within ±1, ridged within [0, 1]);
 * the highest point found sampling 800 × 800 km every 400 m is 2886 m.
 */
export const TERRAIN_MAX_M = 3700;

/** "Landness" in roughly [-1, 2]: < 0 sea, > 0 land, larger = further inland. */
export function continent(n: number, e: number): number {
  let v = (e + 6000) / 25000 + 0.45 * N.fbm(n / 45000 + 11.3, e / 45000 - 7.1, 4);
  // raise the airfield surroundings smoothly inland (additive, so no flat sand ring appears where the
  // natural coastline would have been)
  const d = runwayDistance(n, e);
  if (d < 16000) v += 0.55 * (1 - smooth(2000, 16000, d));
  return v;
}

/** Natural terrain height (may be negative = sea floor) before runway flattening. */
function natural(n: number, e: number, land: number): number {
  if (land < 0) {
    // continental shelf: continuous with the shoreline (+1 m at land = 0), deepening offshore
    return 1 + land * 500 + 12 * N.fbm(n / 3000, e / 3000, 3) * Math.min(1, -land * 8);
  }
  // gentle rise inland over ≈4 km so the shore is a beach, not a cliff
  const ramp = smooth(0, 0.15, land);
  const plains = 25 + 45 * N.fbm(n / 9000 + 3.1, e / 9000 + 1.7, 5);
  const hillAmp = 380 * smooth(0.05, 0.45, land);
  const hillN = 0.5 + 0.5 * N.fbm(n / 14000 - 5.2, e / 14000 + 9.4, 6);
  const hills = hillAmp * hillN * hillN;
  const mtnMask = smooth(0.35, 1.1, land) * (0.55 + 0.45 * N2.fbm(n / 90000, e / 90000, 3));
  const mountains = 3200 * mtnMask * N2.ridged(n / 38000 + 2.2, e / 38000 - 4.9, 7);
  const h = plains + hills + mountains;
  return 1 + (h - 1) * ramp;
}

/** Terrain height above MSL including the flattened airfield; sea floor is negative. */
export function terrainHeightRaw(n: number, e: number): number {
  const land = continent(n, e);
  const h = natural(n, e, land);
  // the other airfields: flat over the fenced site (runway, taxiways, shelters, buildings), a 4 km basin up to the
  // natural terrain
  for (const l of LAYOUTS) {
    if (l.field === RUNWAY) continue;
    const df = siteDistance(l, n, e);
    if (df < 4000) { const w = smooth(60, 4000, df); return l.field.elevation + (h - l.field.elevation) * w * w; }
  }
  const d = siteDistance(LAYOUTS[0], n, e);
  if (d > 7000) return h;
  // the home base: flat over its site, then a gentle 7 km basin up to the natural terrain (clear approaches)
  const w = smooth(80, 7000, d);
  return RUNWAY.elevation + (h - RUNWAY.elevation) * w * w;
}

/** Physical surface height (sea surface = 0). */
export function surfaceHeight(n: number, e: number): number {
  return Math.max(terrainHeightRaw(n, e), 0);
}

export type SurfaceType = 'runway' | 'ground' | 'water';

export function surfaceType(n: number, e: number): SurfaceType {
  if (airfieldAt(n, e) || pavedAt(n, e)) return 'runway';
  return terrainHeightRaw(n, e) <= 0 ? 'water' : 'ground';
}

/** The solid ground the physics meets: the surface, raised by the airfield buildings (they are drawn, not in the terrain mesh). */
export function groundHeight(n: number, e: number, ruins?: Ruins): number {
  const s = surfaceHeight(n, e), b = structureTop(n, e, ruins);
  return b !== null && b > s ? b : s;
}
