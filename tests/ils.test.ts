import { describe, expect, it } from 'vitest';
import { ilsReading, papiUnits, GLIDESLOPE_DEG } from '../src/world/ils';
import { RUNWAY } from '../src/world/runway';

const onPath = (before: number) => RUNWAY.elevation + (before + 300) * Math.tan((GLIDESLOPE_DEG * Math.PI) / 180);

describe('ILS', () => {
  it('on the centreline and the 3° path the needles are centred; off it they point back to it', () => {
    const r = ilsReading(-9000, 0, onPath(9000), 0)!;
    expect(r.runway).toBe('36');
    expect(Math.abs(r.loc)).toBeLessThan(1e-9); expect(Math.abs(r.gs)).toBeLessThan(1e-6);
    expect(r.locValid && r.gsValid).toBe(true);
    expect(r.distance_m).toBeCloseTo(9000, 3);
    // 200 m east of the course (right of it, landing north): the course is to the left
    expect(ilsReading(-9000, 200, onPath(9000), 0)!.loc).toBeLessThan(-0.3);
    // high on the path: fly down
    expect(ilsReading(-9000, 0, onPath(9000) + 150, 0)!.gs).toBeLessThan(-0.5);
    expect(ilsReading(-9000, 0, onPath(9000) - 100, 0)!.gs).toBeGreaterThan(0.5);
  });
  it('the reciprocal end from the north; nothing behind the localizer or far off the course', () => {
    const r = ilsReading(RUNWAY.length + 6000, 0, onPath(6000), Math.PI)!;
    expect(r.runway).toBe('18'); expect(Math.abs(r.gs)).toBeLessThan(1e-6);
    expect(ilsReading(-5000, 8000, 1000, 0)!.locValid).toBe(false);
    expect(ilsReading(-60000, 0, 3000, 0, RUNWAY)!.locValid).toBe(false);
  });
  it('PAPI: four units per end left of the runway, outermost highest', () => {
    const p = papiUnits();
    expect(p).toHaveLength(8);
    expect(p.filter((u) => u.end === 0).map((u) => u.angle)).toEqual([3.5, 3.17, 2.83, 2.5]);
    // runway 36 lands north: left = west (negative east), 300 m past the threshold
    for (const u of p.filter((x) => x.end === 0)) { expect(u.e).toBeLessThan(-RUNWAY.width / 2); expect(u.n).toBeCloseTo(300, 6); }
    for (const u of p.filter((x) => x.end === 1)) { expect(u.e).toBeGreaterThan(RUNWAY.width / 2); expect(u.n).toBeCloseTo(RUNWAY.length - 300, 6); }
  });
});
