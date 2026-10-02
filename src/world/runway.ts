/**
 * The airfield: one 3000 × 45 m runway, threshold at the NED origin, heading 360°.
 */
export const RUNWAY = {
  /** threshold (start) position, north/east (m) */
  north0: 0,
  east0: 0,
  /** true heading (rad) — north */
  heading: 0,
  length: 3000,
  width: 45,
  elevation: 15,
  /** designation painted at each end */
  numbers: ['36', '18'] as const,
  contains(n: number, e: number): boolean {
    const [u, v] = toRunwayFrame(n, e);
    return u >= 0 && u <= this.length && Math.abs(v) <= this.width / 2;
  },
};

/** Convert NED north/east to runway frame (u along the runway from the threshold, v to the right). */
export function toRunwayFrame(n: number, e: number): [number, number] {
  const dn = n - RUNWAY.north0,
    de = e - RUNWAY.east0;
  const c = Math.cos(RUNWAY.heading),
    s = Math.sin(RUNWAY.heading);
  return [dn * c + de * s, -dn * s + de * c];
}

/** Distance (m) from the runway rectangle (0 inside). */
export function runwayDistance(n: number, e: number): number {
  const [u, v] = toRunwayFrame(n, e);
  const du = u < 0 ? -u : u > RUNWAY.length ? u - RUNWAY.length : 0;
  const dv = Math.max(Math.abs(v) - RUNWAY.width / 2, 0);
  return Math.hypot(du, dv);
}
