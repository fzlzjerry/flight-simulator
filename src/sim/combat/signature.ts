/**
 * Signatures toward an observer: radar cross-section and infrared intensity. The direction is a unit vector in the
 * aircraft's body frame pointing from the aircraft to the observer.
 *
 * RCS: interpolated in log space between the six principal aspects (front, rear, side, top, bottom) with squared
 * direction cosines as weights (they sum to one), plus what external stores and open bays add. IR: each engine's
 * intensity from its power (idle … military … afterburner) and its health, seen fully from behind and partly from ahead
 * and abeam.
 */
import type { Aircraft } from '../Aircraft';
import type { Vec3 } from '../math/vec3';

const DEFAULT_RCS = { front: 3, side: 10, rear: 5, top: 15, bottom: 15 };
const DEFAULT_IR = { mil: 1, idle: 0.25, ab: 6, front: 0.15, side: 0.5 };

/** radar cross-section (m²) seen from direction `d` (body frame, aircraft → observer, unit) */
export function rcsToward(ac: Aircraft, d: Vec3): number {
  const r = ac.data.signature?.rcs_m2 ?? DEFAULT_RCS;
  const fx = Math.max(d.x, 0) ** 2,
    rx = Math.max(-d.x, 0) ** 2,
    sy = d.y * d.y,
    tz = Math.max(-d.z, 0) ** 2,
    bz = Math.max(d.z, 0) ** 2;
  const lnS = fx * Math.log(r.front) + rx * Math.log(r.rear) + sy * Math.log(r.side) + tz * Math.log(r.top) + bz * Math.log(r.bottom);
  return Math.exp(lnS / Math.max(fx + rx + sy + tz + bz, 1e-9)) + ac.stores.rcsAdded;
}

/** infrared intensity seen from direction `d` (body frame, aircraft → observer), relative to the reference source */
export function irToward(ac: Aircraft, d: Vec3): number {
  const s = ac.data.signature?.ir ?? DEFAULT_IR;
  let I = 0;
  for (const [i, e] of ac.engines.entries()) {
    // a running engine is hot even at idle, where its net thrust can be negative at speed (ram drag); a damaged one
    // runs cooler, in proportion to the thrust it still gives (a destroyed one is cold)
    if (!e.running) continue;
    const p = e.power;
    I += (p <= 50 ? s.idle + (s.mil - s.idle) * (p / 50) : s.mil + (s.ab - s.mil) * e.abFraction) * ac.damage.engineScale(i);
  }
  if (ac.crashed) I = 0;
  const fx = Math.max(d.x, 0) ** 2,
    rx = Math.max(-d.x, 0) ** 2,
    other = 1 - fx - rx;
  return I * (rx + fx * s.front + Math.max(other, 0) * s.side);
}
