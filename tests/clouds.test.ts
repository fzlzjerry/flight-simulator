import { describe, expect, it } from 'vitest';
import { tileableFbm } from '../src/render/sky/Clouds';

/** The cloud coverage textures repeat across the sky: their opposite edges must join without a seam. */
describe('cloud coverage textures', () => {
  for (const [name, size, cells, oct, warp] of [
    ['coverage (warped)', 128, 6, 5, 0.12],
    ['detail', 128, 8, 4, 0],
  ] as const) {
    it(`${name} tiles seamlessly and spans 0..1`, () => {
      const d = tileableFbm(size, cells, oct, 7, warp);
      let maxStep = 0,
        maxSeamX = 0,
        maxSeamY = 0,
        lo = 1,
        hi = 0;
      for (let j = 0; j < size; j++)
        for (let i = 0; i < size; i++) {
          const v = d[j * size + i];
          lo = Math.min(lo, v);
          hi = Math.max(hi, v);
          if (i < size - 1) maxStep = Math.max(maxStep, Math.abs(d[j * size + i + 1] - v));
        }
      for (let k = 0; k < size; k++) {
        maxSeamX = Math.max(maxSeamX, Math.abs(d[k * size + size - 1] - d[k * size]));
        maxSeamY = Math.max(maxSeamY, Math.abs(d[(size - 1) * size + k] - d[k]));
      }
      expect(lo).toBeCloseTo(0, 6);
      expect(hi).toBeCloseTo(1, 6);
      // a wrap step is no larger than an ordinary neighbour step (plus a little for the warp)
      expect(maxSeamX).toBeLessThan(maxStep * 1.5);
      expect(maxSeamY).toBeLessThan(maxStep * 1.5);
    });
  }
});
