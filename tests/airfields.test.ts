import { describe, expect, it } from 'vitest';
import { AIRFIELDS, NORTHFIELD, SOUTHFIELD, airfieldAt, nearestAirfield } from '../src/world/runway';
import { surfaceType, terrainHeightRaw } from '../src/world/terrainHeight';
import { ilsReading } from '../src/world/ils';
import { GroundService } from '../src/sim/service/GroundService';

describe('airfields', () => {
  it('each runway lies flat at its elevation on land, with a runway surface; between them is open country', () => {
    for (const f of AIRFIELDS) {
      for (const along of [1, f.length / 2, f.length - 1]) for (const across of [-20, 0, 20]) {
        const [n, e] = f.point(along, across);
        expect(terrainHeightRaw(n, e)).toBeCloseTo(f.elevation, 6);
        expect(surfaceType(n, e)).toBe('runway');
        expect(airfieldAt(n, e)).toBe(f);
      }
    }
    expect(airfieldAt(25000, 0)).toBeNull();
    expect(nearestAirfield(45000, 0)).toBe(NORTHFIELD);
  });
  it('ILS to Southfield runway 34 on a 3° path; the nearest field is used', () => {
    const f = SOUTHFIELD, [n, e] = f.point(-8000);
    const height = f.elevation + Math.tan(3 * Math.PI / 180) * (8000 + 300);
    const r = ilsReading(n, e, height, f.heading)!;
    expect(r.runway).toBe('34'); expect(r.locValid).toBe(true); expect(Math.abs(r.loc)).toBeLessThan(0.01); expect(Math.abs(r.gs)).toBeLessThan(0.02);
    expect(GroundService).toBeDefined();
  });
});
