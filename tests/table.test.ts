import { describe, expect, it } from 'vitest';
import { Table } from '../src/sim/table';

describe('Table', () => {
  it('1-D interpolation, clamping and extrapolation', () => {
    const t = new Table([[0, 1, 3]], [0, 10, 30]);
    expect(t.lookup1(0.5)).toBeCloseTo(5, 12);
    expect(t.lookup1(2)).toBeCloseTo(20, 12);
    expect(t.lookup1(-1)).toBe(0);
    expect(t.lookup1(5)).toBe(30);
    const e = new Table([[0, 1]], [0, 10], [true]);
    expect(e.lookup1(2)).toBeCloseTo(20, 12);
  });

  it('reproduces a trilinear function exactly', () => {
    const f = (x: number, y: number, z: number) => 1 + 2 * x - 3 * y + 0.5 * z + 0.25 * x * y - 0.1 * y * z + 0.05 * x * y * z;
    const bx = [-20, -5, 0, 10, 45];
    const by = [-30, 0, 30];
    const bz = [-25, 0, 25];
    const data: number[] = [];
    for (const x of bx) for (const y of by) for (const z of bz) data.push(f(x, y, z));
    const t = new Table([bx, by, bz], data);
    for (const [x, y, z] of [
      [1, 2, 3],
      [-7, -12, 20],
      [44, 29, -24],
    ]) {
      expect(t.lookup3(x, y, z)).toBeCloseTo(f(x, y, z), 9);
      expect(t.lookup([x, y, z])).toBeCloseTo(f(x, y, z), 9);
    }
  });

  it('general N-D path matches 4-D multilinear function', () => {
    const f = (a: number, b: number, c: number, d: number) => a + 2 * b + 3 * c + 4 * d + a * d;
    const g = [0, 1, 2];
    const data: number[] = [];
    for (const a of g) for (const b of g) for (const c of g) for (const d of g) data.push(f(a, b, c, d));
    const t = new Table([g, g, g, g], data);
    expect(t.lookup([0.5, 1.5, 0.25, 1.75])).toBeCloseTo(f(0.5, 1.5, 0.25, 1.75), 10);
  });

  it('rejects malformed tables', () => {
    expect(() => new Table([[0, 0, 1]], [1, 2, 3])).toThrow();
    expect(() => new Table([[0, 1]], [1, 2, 3])).toThrow();
  });
});
