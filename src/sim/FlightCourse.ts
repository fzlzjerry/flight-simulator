import { assessLanding, type Landing } from './FlightTelemetry';
import type { Vec3 } from './math/vec3';
import { clamp, DEG, KMH } from './units';

export type CourseId = 'coast' | 'ridge' | 'dusk';
export interface Gate {
  north: number;
  east: number;
  alt: number;
  radius: number;
  heading: number;
}

type Point = [north: number, east: number, altitude: number, radius: number];

function route(start: [number, number, number], points: Point[], speed: number, gamma = 0) {
  const [north, east, alt] = start;
  const gates = points.map(([n, e, h, radius], i): Gate => {
    const from = points[i - 1] ?? start, to = points[i + 1] ?? points[i];
    return { north: n, east: e, alt: h, radius, heading: Math.atan2(to[1] - from[1], to[0] - from[0]) };
  });
  return { start: { north, east, alt, speed, gamma }, gates };
}

export const COURSES = {
  coast: {
    name: 'Coast sprint', limit: 110, par: 72, hour: 7.25,
    goal: 'Follow the shore. Centre the gates and beat 72 s for the full time bonus.',
    ...route([-12100, -7150, 290], [
      [-10300, -7150, 290, 187], [-8100, -6940, 300, 175], [-5750, -7270, 315, 170], [-3370, -7870, 260, 163],
      [-850, -8010, 240, 157], [1830, -7480, 260, 155], [4170, -7490, 320, 150], [6710, -8210, 285, 145],
    ], 212),
  },
  ridge: {
    name: 'Ridge rhythm', limit: 155, hour: 15.75,
    goal: 'Climb over the ridge, then descend. Cross each gate at 650–780 km/h TAS for bonus points.',
    ...route([-9000, 15850, 840], [
      [-6800, 15850, 840, 215], [-4030, 16250, 1150, 200], [-1350, 16500, 1610, 195], [1450, 16600, 1980, 185],
      [4330, 16200, 2270, 180], [7200, 15400, 2250, 185], [10200, 14900, 1950, 180], [13400, 14500, 1570, 170],
    ], 200),
  },
  dusk: {
    name: 'Dusk arrival', limit: 115, hour: 18.18,
    goal: 'Gear down. Follow the three gates, flare over runway 36, then brake to a full stop on the runway.',
    ...route([-3600, 0, 201], [
      [-2460, 0, 147, 74], [-1420, 0, 98, 50], [-550, 0, 57, 27],
    ], 90, -2.7 * DEG),
  },
};

export function inSpeedBand(tas: number): boolean {
  return tas >= 650 * KMH && tas <= 780 * KMH;
}

type CourseFailure = 'Time expired' | 'Flight ended' | 'Two gates missed' | 'Final gate missed' | 'Stay on runway 36' | 'Land after the gates';
type CourseState = 'flying' | 'complete' | CourseFailure;
type Position = Pick<Vec3, 'x' | 'y' | 'z'>;

function crossing(g: Gate, a: Position, b: Position) {
  const c = Math.cos(g.heading), s = Math.sin(g.heading);
  const start = (a.x - g.north) * c + (a.y - g.east) * s;
  const end = (b.x - g.north) * c + (b.y - g.east) * s;
  if (start >= 0 || end < 0) return null;
  const f = -start / (end - start);
  const n = a.x + f * (b.x - a.x) - g.north, e = a.y + f * (b.y - a.y) - g.east;
  const offset = Math.hypot(e * c - n * s, a.z + f * (b.z - a.z) + g.alt);
  return { f, offset };
}

export class FlightCourse {
  readonly route;
  readonly splits: { time: number; offset: number; points: number; onSpeed: boolean }[] = [];
  state: CourseState = 'flying';
  elapsed = 0;
  misses = 0;
  precision = 0;
  bonus = 0;

  constructor(readonly id: CourseId) { this.route = COURSES[id]; }

  get finished(): boolean { return this.state !== 'flying'; }
  get gate(): Gate | undefined { return this.route.gates[this.splits.length]; }
  get score(): number { return Math.round(this.precision) + Math.round(this.bonus); }

  step(a: Position, b: Position, time: number, tas: number, flying: boolean, landing: Landing | null): void {
    if (this.finished) return;
    const previous = this.elapsed;
    this.elapsed = Math.min(time, this.route.limit);
    if (!flying) { this.state = 'Flight ended'; return; }
    const count = this.route.gates.length;
    while (this.gate) {
      const hit = crossing(this.gate, a, b);
      if (!hit) break;
      const at = previous + hit.f * (time - previous);
      if (at > this.route.limit) break;
      const ratio = hit.offset / this.gate.radius;
      const before = this.score;
      const onSpeed = this.id === 'ridge' && inSpeedBand(tas);
      if (ratio <= 1) {
        this.precision += (this.id === 'dusk' ? 450 : 700) / count * (1 - 0.55 * ratio);
        if (onSpeed) this.bonus += 300 / count;
      } else {
        this.misses++;
        if (this.misses >= 2) this.state = 'Two gates missed';
        else if (this.splits.length + 1 === count) this.state = 'Final gate missed';
      }
      this.splits.push({ time: at, offset: hit.offset, points: this.score - before, onSpeed });
      if (this.finished) { this.elapsed = at; return; }
      if (!this.gate && this.id !== 'dusk') {
        if (this.id === 'coast') {
          const { limit, par } = COURSES.coast;
          this.bonus = 300 * clamp((limit - at) / (limit - par), 0, 1);
        }
        this.elapsed = at;
        this.state = 'complete';
        return;
      }
    }
    if (time >= this.route.limit) { this.state = 'Time expired'; return; }
    if (!landing) return;
    if (this.gate) this.state = 'Land after the gates';
    else if (landing.runway !== '36' || !['rolling', 'stopped'].includes(landing.status)) this.state = 'Stay on runway 36';
    else if (landing.status === 'stopped') {
      this.bonus = 100 + 150 * (assessLanding(landing).passed - 1);
      this.state = 'complete';
    }
  }
}
