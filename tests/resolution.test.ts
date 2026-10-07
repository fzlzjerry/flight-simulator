import { describe, expect, it } from 'vitest';
import { ResolutionController } from '../src/render/ResolutionController';

/**
 * A display model: a frame that costs `cost` ms is shown at the next vsync after it is done, so the interval is a
 * whole number of refresh periods. GPU cost of the measured scene at 3440×1300 CSS px (docs/reports/render-performance.md):
 * ≈ 3.7 ms + 0.85 ms per drawn megapixel → fits a 100 Hz display up to a ratio ≈ 1.29.
 */
const cost = (r: number) => 3.7 + 0.85 * 4.47 * r * r;
const interval = (c: number, period: number) => period * Math.max(1, Math.ceil(c / period - 1e-9));

function run(ctl: ResolutionController, seconds: number, period: number, costOf = cost, spike = () => 0) {
  const history: number[] = [];
  let t = 0, changes = 0;
  while (t < seconds * 1000) {
    const dt = interval(costOf(ctl.ratio), period) + spike();
    t += dt;
    if (ctl.probing) ctl.probe(period);
    else if (ctl.frame(dt)) changes++;
    history.push(ctl.ratio);
  }
  return { changes, history };
}

describe('dynamic resolution', () => {
  it('measures the refresh period while nothing is drawn', () => {
    const ctl = new ResolutionController(0.75, 2, 1.36);
    for (let i = 0; i < 30 && ctl.probing; i++) ctl.probe(10 + (i % 3 === 0 ? 0.4 : -0.2));
    expect(ctl.probing).toBe(false);
    expect(ctl.period).toBeCloseTo(10, 0);
  });

  it('on a 100 Hz display, steps down to a ratio that keeps up and stays there', () => {
    const ctl = new ResolutionController(0.75, 2, 2);
    const { history } = run(ctl, 600, 10);
    // after the first ten seconds the ratio fits (≤ 1.29) except during brief probes
    const later = history.slice(history.length / 60);
    const over = later.filter((r) => cost(r) > 10).length / later.length;
    expect(over).toBeLessThan(0.03);
    expect(ctl.ratio).toBeGreaterThan(1.0);
    expect(cost(ctl.ratio)).toBeLessThanOrEqual(10);
  });

  it('probes rarely once converged (failed probes back off)', () => {
    const ctl = new ResolutionController(0.75, 2, 1.2);
    run(ctl, 60, 10);
    const { changes } = run(ctl, 600, 10);
    expect(changes).toBeLessThan(20); // ≤ ~10 probe/return pairs in 10 minutes
  });

  it('ignores occasional hitches (terrain streaming, GC)', () => {
    const ctl = new ResolutionController(0.75, 2, 1.1);
    let n = 0;
    const { changes, history } = run(ctl, 30, 10, cost, () => (++n % 25 === 0 ? 25 : 0));
    expect(history.every((r) => r >= 1.1 - 1e-9)).toBe(true);
    expect(changes).toBeLessThanOrEqual(4);
  });

  it('keeps the full ratio when it fits, and a fixed ratio is never adapted', () => {
    const light = new ResolutionController(0.75, 2, 2);
    run(light, 60, 1000 / 60, () => 6);
    expect(light.ratio).toBe(2);
    const fixed = new ResolutionController(0.75, 2, 2);
    fixed.setFixed(2);
    run(fixed, 30, 10);
    expect(fixed.ratio).toBe(2);
  });

  it('never goes below the floor', () => {
    const ctl = new ResolutionController(0.75, 2, 2);
    run(ctl, 60, 10, () => 25);
    expect(ctl.ratio).toBe(0.75);
  });

  it('ignores the capped 100 ms stall frames, and a new display earns its own saved ratio', () => {
    // at its ceiling and fitting: quiet seconds accumulate
    const ctl = new ResolutionController(0.75, 2, 2);
    run(ctl, 20, 10, () => 5);
    expect(ctl.stableFor).toBeGreaterThan(10);
    // a hidden tab or a long stall reaches the controller as exactly 100 ms (App caps the frame step there)
    const before = ctl.ratio;
    for (let i = 0; i < 300; i++) ctl.frame(100);
    expect(ctl.ratio).toBe(before);
    ctl.reprobe();
    expect(ctl.stableFor).toBe(0);
  });

  describe('driven by the GPU time', () => {
    /** a 120 Hz display, GPU cost of a Retina window: 1.7 ms + 1.9 ms per ratio² (≈ 9.3 ms at the full ratio 2; the
     * ratio that takes 78 % of the period ≈ 1.59) */
    const P = 1000 / 120;
    const gpuCost = (r: number) => 1.7 + 1.9 * r * r;
    function runGpu(ctl: ResolutionController, seconds: number, gpu: (r: number) => number, cpu = 0) {
      const history: number[] = [];
      let t = 0, changes = 0;
      while (t < seconds * 1000) {
        // the frame is shown when both the simulation and the GPU are done
        const g = gpu(ctl.ratio);
        const dt = interval(Math.max(g, cpu), P);
        t += dt;
        if (ctl.probing) ctl.probe(P);
        else if (ctl.frame(dt, [g])) changes++;
        history.push(ctl.ratio);
      }
      return { changes, history };
    }

    it('settles at the highest ratio the GPU draws in time, from above or below', () => {
      for (const start of [1, 2]) {
        const ctl = new ResolutionController(1, 2, start);
        runGpu(ctl, 30, gpuCost);
        expect(ctl.gpuTimed).toBe(true);
        expect(gpuCost(ctl.ratio)).toBeLessThanOrEqual(0.88 * P);
        expect(gpuCost(ctl.ratio)).toBeGreaterThan(0.7 * P);
        expect(ctl.ratio).toBeGreaterThan(1.5);
      }
    });

    it('does not lower the resolution for frames late on the CPU', () => {
      const ctl = new ResolutionController(1, 2, 2);
      // the simulation takes 12 ms: every frame misses the 120 Hz vsync, but the GPU has room
      runGpu(ctl, 30, () => 5, 12);
      expect(ctl.ratio).toBe(2);
    });

    it('undoes a step down that saved nothing (the timer counting the GPU waiting for the simulation)', () => {
      const ctl = new ResolutionController(1, 2, 2);
      // the measured time never falls below the 9 ms the simulation takes to feed the GPU
      const { history } = runGpu(ctl, 120, (r) => Math.max(9, gpuCost(r) * 0.6), 9);
      const low = history.filter((r) => r < 1.9).length / history.length;
      expect(low).toBeLessThan(0.05);
      expect(ctl.ratio).toBe(2);
    });

    it('never goes below the floor, and climbs back when the load goes', () => {
      const ctl = new ResolutionController(1, 2, 2);
      // a load that does not fit even at the floor (the time goes with the pixels)
      runGpu(ctl, 20, (r) => 9 * r * r);
      expect(ctl.ratio).toBe(1);
      runGpu(ctl, 30, gpuCost);
      expect(ctl.ratio).toBeGreaterThan(1.5);
    });

    it('rides out a brief spike (an explosion filling the screen for half a second)', () => {
      const ctl = new ResolutionController(1, 2, 1.6);
      runGpu(ctl, 10, gpuCost);
      const settled = ctl.ratio;
      let n = 0;
      // 0.4 s at twice the cost, every 8 s
      runGpu(ctl, 40, (r) => ((n++ % 960) < 48 ? 2 : 1) * gpuCost(r));
      expect(ctl.ratio).toBeGreaterThan(settled - 0.25);
    });

    it('does not walk down under noisy readings over a long flight', () => {
      // readings off by up to ±25 % for ~¾ s at a time (a tile-based GPU's timer, the compositor sharing the GPU,
      // the view changing), ±10 % frame to frame
      let seed = 7, n = 0, m = 1;
      const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
      const ctl = new ResolutionController(1, 2, 2);
      const { history } = runGpu(ctl, 1200, (r) => {
        if (n++ % 90 === 0) m = 0.75 + 0.5 * rnd();
        return gpuCost(r) * m * (0.9 + 0.2 * rnd());
      });
      const late = history.slice(history.length / 2);
      // the noise-free answer is ≈ 1.59 (78 % of the period); it must hover there, not walk down (a narrow lower
      // band, 62 %, drifted to a mean of 1.54 and falling here)
      expect(Math.min(...late)).toBeGreaterThan(1.4);
      expect(late.reduce((a, b) => a + b, 0) / late.length).toBeGreaterThan(1.57);
    });

    it('lets a fixed ratio go below the automatic floor', () => {
      const ctl = new ResolutionController(1, 2, 1.5);
      ctl.setFixed(0.75);
      expect(ctl.ratio).toBe(0.75);
      ctl.setFixed(null);
      expect(ctl.ratio).toBe(1);
    });
  });
});
