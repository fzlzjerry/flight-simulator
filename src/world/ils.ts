/**
 * Instrument landing system for both ends of the runway: a localizer on the extended centreline (antenna 300 m beyond
 * the far end; ±2.5° full scale, usable within ±35° of the course out to 18 NM) and a 3° glideslope (antenna 300 m
 * past the threshold beside the runway, threshold crossing height 15 m; ±0.7° full scale, usable to 8° above and
 * 0.45 × 3° below the path). Also the PAPI lights' geometry: four units left of the runway abeam the glideslope
 * antenna, set at 3.5° / 3.17° / 2.83° / 2.5° from the outermost in (white above its angle, red below).
 */
import { RUNWAY, nearestAirfield, type Airfield } from './runway';

export const GLIDESLOPE_DEG = 3;
const LOC_FULL_DEG = 2.5, GS_FULL_DEG = 0.7, LOC_RANGE_M = 18 * 1852;
const GS_ANTENNA_M = 300;
export const PAPI_ANGLES_DEG = [3.5, 3.17, 2.83, 2.5];

export interface IlsReading {
  /** runway end being approached ('36' lands north from the south threshold) */
  runway: string;
  /** localizer deviation in dots of full scale (−1…1, + = the course is to the right: fly right) */
  loc: number;
  /** glideslope deviation in full scales (−1…1, + = the path is above: fly up) */
  gs: number;
  /** distance to the threshold along the ground (m) */
  distance_m: number;
  /** each signal received (inside its coverage) */
  locValid: boolean;
  gsValid: boolean;
}

/** The end of the runway the aircraft is lined up for: its threshold, its landing direction (+1 / −1 along u). */
function endFor(f: Airfield, track: number): { name: string; uThr: number; dir: 1 | -1 } {
  const rel = Math.cos(track - f.heading);
  return rel >= 0 ? { name: f.numbers[0], uThr: 0, dir: 1 } : { name: f.numbers[1], uThr: f.length, dir: -1 };
}

/**
 * ILS reading at a NED position for the end of `field`'s runway (the nearest airfield's by default) the aircraft's track
 * (rad) points at; null far outside coverage.
 */
export function ilsReading(n: number, e: number, alt: number, track: number, field: Airfield = nearestAirfield(n, e)): IlsReading | null {
  const end = endFor(field, track);
  const [u, v] = field.toFrame(n, e);
  // along the approach: distance before the threshold (+ on the approach side), lateral offset (+ right of course)
  const before = (end.uThr - u) * end.dir, right = v * end.dir;
  const locAntenna = before + field.length + 300;
  if (locAntenna <= 0) return null;
  const locAngle = (Math.atan2(right, locAntenna) * 180) / Math.PI;
  const dist = Math.hypot(locAntenna, right);
  const locValid = Math.abs(locAngle) <= 35 && dist <= LOC_RANGE_M && before > -field.length;
  const gsDist = before + GS_ANTENNA_M;
  const height = alt - field.elevation;
  const gsAngle = gsDist > 1 ? (Math.atan2(height, gsDist) * 180) / Math.PI : 90;
  const gsValid = locValid && gsDist > 200 && gsAngle <= GLIDESLOPE_DEG + 8 && gsAngle >= GLIDESLOPE_DEG * 0.45 && Math.abs(locAngle) <= 8 && dist <= 10 * 1852;
  return {
    runway: end.name,
    loc: Math.max(-1, Math.min(1, -locAngle / LOC_FULL_DEG)),
    gs: Math.max(-1, Math.min(1, (GLIDESLOPE_DEG - gsAngle) / GS_FULL_DEG)),
    distance_m: Math.max(0, Math.hypot(before, right)),
    locValid,
    gsValid,
  };
}

/** PAPI units of both ends of `field`: NED north/east of each unit and its angle (deg), outermost first. */
export function papiUnits(field: Airfield = RUNWAY): { n: number; e: number; angle: number; end: 0 | 1 }[] {
  const out: { n: number; e: number; angle: number; end: 0 | 1 }[] = [];
  const c = Math.cos(field.heading), s = Math.sin(field.heading);
  for (const end of [0, 1] as const) {
    const dir = end === 0 ? 1 : -1, uThr = end === 0 ? 0 : field.length;
    const u = uThr + dir * GS_ANTENNA_M;
    // left of the runway as seen landing: v = −dir · (half width + 15 m + 9 m per unit)
    PAPI_ANGLES_DEG.forEach((angle, k) => {
      const v = -dir * (field.width / 2 + 15 + 9 * (3 - k));
      out.push({ n: field.north0 + u * c - v * s, e: field.east0 + u * s + v * c, angle, end });
    });
  }
  return out;
}
