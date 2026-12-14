import { COURSES, type CourseId, type Gate } from '../sim/FlightCourse';
import { groundHeight } from '../world/terrainHeight';
import { RUNWAY } from '../world/runway';

export function courseProfile(id: CourseId): string {
  const { start, gates } = COURSES[id];
  const points: Pick<Gate, 'north' | 'east' | 'alt'>[] = [start, ...gates];
  if (id === 'dusk') points.push({ north: 300, east: 0, alt: RUNWAY.elevation });
  const end = points[points.length - 1];
  const distance = end.north - start.north;
  const coast = id === 'coast';
  const maxAlt = Math.max(...points.map(p => p.alt)) * 1.16;
  const x = (north: number) => Math.round(12 + (north - start.north) / distance * 376);
  const y = (value: number) => Math.round(coast ? 32 + (value + 7600) * 0.028 : 62 - value / maxAlt * 58);
  const path = points.map(p => `${x(p.north)},${y(coast ? p.east : p.alt)}`);
  const terrain = [];
  for (let i = 0, leg = 1; i <= 128; ++i) {
    const n = start.north + distance * i / 128;
    while (leg < points.length - 1 && points[leg].north < n) leg++;
    const a = points[leg - 1], b = points[leg];
    const east = a.east + (b.east - a.east) * (n - a.north) / (b.north - a.north);
    if (coast) {
      let lo = -8800, hi = -6400;
      for (let k = 0; k < 7; k++) {
        const mid = (lo + hi) / 2;
        if (groundHeight(n, mid) > 0) hi = mid;
        else lo = mid;
      }
      terrain.push(`${x(n)},${y(hi)}`);
    } else terrain.push(`${x(n)},${y(groundHeight(n, east))}`);
  }
  return `<svg viewBox="0 0 400 66" aria-hidden="true">
    <path fill="${coast ? '#132d3d' : '#14232d'}" d="M0 0H400V66H0Z"/>
    <path fill="#263c37" stroke="#46635b" d="M0 67V${terrain[0].split(',')[1]}L${terrain.join(' ')}H400V67"/>
    <path stroke="#ffcf4a" stroke-width="1.6" fill="none" d="M${path.join(' L')}"/>
    <path fill="#fff" transform="translate(${path[0]})" d="M-5 -5L6 0L-5 5L-3 0Z"/>
    ${gates.map((_, i) => `<circle transform="translate(${path[i + 1]})" r="3.5" fill="#14232d" stroke="#ffcf4a" stroke-width="2"/>`).join('')}
    ${id === 'dusk' ? `<path stroke="#e8edf2" stroke-width="3" d="M${x(0)} ${y(RUNWAY.elevation)}H400"/>` : ''}
  </svg>`;
}
