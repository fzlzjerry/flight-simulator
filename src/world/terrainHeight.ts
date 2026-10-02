/**
 * Procedural world height field (metres above MSL) on the flat-earth NED plane.
 * Pure & deterministic: the physics ground contact, the terrain worker and the renderer all call it.
 *
 * Layout: sea to the west, coastline a few km west of the airfield, rolling hills inland and a mountain
 * range further east. The runway area is flattened to the field elevation.
 */
import { Simplex2 } from './noise';
import { RUNWAY, runwayDistance } from './runway';

const N = new Simplex2(20261002);
const N2 = new Simplex2(77);

const smooth = (e0: number, e1: number, x: number) => {
  const t = Math.min(Math.max((x - e0) / (e1 - e0), 0), 1);
  return t * t * (3 - 2 * t);
};

/** "Landness" in roughly [-1, 2]: < 0 sea, > 0 land, larger = further inland. */
export function continent(n: number, e: number): number {
  let v = (e + 6000) / 25000 + 0.45 * N.fbm(n / 45000 + 11.3, e / 45000 - 7.1, 4);
  // make sure the airfield surroundings are dry land
  const d = runwayDistance(n, e);
  if (d < 9000) v = Math.max(v, 0.35 * (1 - smooth(2500, 9000, d)));
  return v;
}

/** Natural terrain height (may be negative = sea floor) before runway flattening. */
function natural(n: number, e: number, land: number): number {
  if (land < 0) {
    // continental shelf / sea floor
    return -20 + land * 400 + 15 * N.fbm(n / 3000, e / 3000, 3);
  }
  const coast = smooth(0, 0.08, land);
  const plains = 25 + 45 * N.fbm(n / 9000 + 3.1, e / 9000 + 1.7, 5);
  const hillAmp = 380 * smooth(0.05, 0.45, land);
  const hillN = 0.5 + 0.5 * N.fbm(n / 14000 - 5.2, e / 14000 + 9.4, 6);
  const hills = hillAmp * hillN * hillN;
  const mtnMask = smooth(0.35, 1.1, land) * (0.55 + 0.45 * N2.fbm(n / 90000, e / 90000, 3));
  const mountains = 3200 * mtnMask * N2.ridged(n / 38000 + 2.2, e / 38000 - 4.9, 7);
  const h = plains + hills + mountains;
  // beach: blend from shoreline (≈1 m) up to land height
  return 1 + (h - 1) * coast;
}

/** Terrain height above MSL including the flattened airfield; sea floor is negative. */
export function terrainHeightRaw(n: number, e: number): number {
  const land = continent(n, e);
  const h = natural(n, e, land);
  const d = runwayDistance(n, e);
  if (d > 1500) return h;
  const w = smooth(150, 1500, d);
  return RUNWAY.elevation + (h - RUNWAY.elevation) * w;
}

/** Physical surface height (sea surface = 0). */
export function surfaceHeight(n: number, e: number): number {
  return Math.max(terrainHeightRaw(n, e), 0);
}

export type SurfaceType = 'runway' | 'ground' | 'water';

export function surfaceType(n: number, e: number): SurfaceType {
  if (RUNWAY.contains(n, e)) return 'runway';
  return terrainHeightRaw(n, e) <= 0 ? 'water' : 'ground';
}
