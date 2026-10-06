/**
 * The airfields: the home base — one 3000 × 45 m runway, threshold at the NED origin, heading 360° — and two more
 * inland on the flattest ground the height field has: Northfield (50 km north, 75 m, runway 03/21) and Southfield (50 km
 * south near the coast, 30 m, runway 34/16). Each has its terrain flattened, a painted runway, lights, PAPI and ILS.
 */
export class Airfield {
  constructor(
    readonly id: string,
    readonly name: string,
    /** threshold (start) position, north/east (m) */
    readonly north0: number,
    readonly east0: number,
    /** true heading (rad) */
    readonly heading: number,
    readonly length: number,
    readonly width: number,
    readonly elevation: number,
    /** designation painted at each end */
    readonly numbers: readonly [string, string],
  ) { this.cos = Math.cos(heading); this.sin = Math.sin(heading); }
  /** the heading's cosine and sine (the terrain asks for distances many times a frame) */
  private readonly cos: number;
  private readonly sin: number;

  /** north/east → this runway's frame (u along the runway from the threshold, v to the right) */
  toFrame(n: number, e: number): [number, number] {
    const dn = n - this.north0, de = e - this.east0, c = this.cos, s = this.sin;
    return [dn * c + de * s, -dn * s + de * c];
  }

  contains(n: number, e: number): boolean {
    const [u, v] = this.toFrame(n, e);
    return u >= 0 && u <= this.length && Math.abs(v) <= this.width / 2;
  }

  /** distance (m) from the runway rectangle (0 inside) */
  distance(n: number, e: number): number {
    const [u, v] = this.toFrame(n, e);
    const du = u < 0 ? -u : u > this.length ? u - this.length : 0;
    return Math.hypot(du, Math.max(Math.abs(v) - this.width / 2, 0));
  }

  /** north/east of a point `along` the runway from the threshold and `across` to its right */
  point(along: number, across = 0): [number, number] {
    return [this.north0 + along * this.cos - across * this.sin, this.east0 + along * this.sin + across * this.cos];
  }
}

const DEG = Math.PI / 180;
/** the threshold of a runway `length` long centred on (n, e) along `heading` */
const centred = (id: string, name: string, n: number, e: number, headingDeg: number, length: number, elevation: number, numbers: [string, string]) =>
  new Airfield(id, name, n - (length / 2) * Math.cos(headingDeg * DEG), e - (length / 2) * Math.sin(headingDeg * DEG), headingDeg * DEG, length, 45, elevation, numbers);

export const RUNWAY = new Airfield('home', 'Home base', 0, 0, 0, 3000, 45, 15, ['36', '18']);
export const NORTHFIELD = centred('north', 'Northfield', 50000, 0, 30, 2500, 75, ['03', '21']);
export const SOUTHFIELD = centred('south', 'Southfield', -50000, 0, -20, 2700, 30, ['34', '16']);
export const AIRFIELDS: readonly Airfield[] = [RUNWAY, NORTHFIELD, SOUTHFIELD];

/** Convert NED north/east to the home runway's frame (u along the runway from the threshold, v to the right). */
export function toRunwayFrame(n: number, e: number): [number, number] { return RUNWAY.toFrame(n, e); }

/** Distance (m) from the home runway rectangle (0 inside). */
export function runwayDistance(n: number, e: number): number { return RUNWAY.distance(n, e); }

/** the airfield whose runway (n, e) is on, if any */
export function airfieldAt(n: number, e: number): Airfield | null { return AIRFIELDS.find((f) => f.contains(n, e)) ?? null; }

/** the airfield nearest (n, e) */
export function nearestAirfield(n: number, e: number): Airfield {
  let best = RUNWAY, bestD = Infinity;
  for (const f of AIRFIELDS) { const d = f.distance(n, e); if (d < bestD) { bestD = d; best = f; } }
  return best;
}
