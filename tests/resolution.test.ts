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
});
