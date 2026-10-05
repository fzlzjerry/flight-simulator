/**
 * Dynamic resolution: picks the drawing-buffer pixel ratio (device pixels per CSS pixel) so that frames keep up with
 * the display's refresh rate.
 *
 * Frames that fit arrive one refresh period apart; a frame that does not fit is shown a refresh later, so the
 * frame interval jumps to two periods (a 100 Hz display falls to 50 fps). The controller therefore needs the
 * period itself: it is measured while nothing is drawn (`probing`, ~0.25 s at start and after the window moves
 * to another display), since intervals measured under load would read a 100 Hz display that misses every other
 * vsync as a 50 Hz one that keeps up.
 *
 *  - more than 12 % of the frames in a second later than 1.45 periods → step down at once (the further behind, the
 *    bigger the step), never below `min`;
 *  - frames that fit give no measure of the headroom left, so the ratio is raised only by probing: after 6 quiet
 *    seconds, one 8 % step up. A ratio that failed is not probed again for a back-off that doubles after each
 *    failed probe (15 s … 10 min);
 *  - half a second after each change is ignored (resizing the buffers costs a hitch);
 *  - intervals of 100 ms and more (hidden tab, a stall; the app caps its frame step at 100 ms) are ignored.
 */
const BACKOFF_S = 15;
const MAX_BACKOFF_S = 600;
/** intervals measured while probing the refresh period */
const PROBE_FRAMES = 24;

export class ResolutionController {
  ratio: number;
  /** measured refresh period (ms) */
  period = 1000 / 60;
  /** true while the refresh period is being measured: the caller draws nothing and feeds `probe()` */
  probing = true;
  /** a fixed ratio chosen by the user (no adaptation), or null = automatic */
  fixed: number | null = null;
  /** seconds without a missed-frame verdict at the current ratio (used to persist a converged ratio) */
  stableFor = 0;

  private readonly probeSamples: number[] = [];
  private samples: number[] = [];
  private evalTimer = 0;
  private settle = 0;
  private quiet = 0;
  private clock = 0;
  private ceiling = Infinity;
  private ceilingUntil = 0;
  private backoff = BACKOFF_S;
  private lastProbeAt = -Infinity;
  private probeFrom = 0;

  constructor(
    public min: number,
    public max: number,
    start: number,
  ) {
    this.ratio = clamp(start, min, max);
  }

  /** Start measuring the refresh period again (window moved to another display). */
  reprobe(): void {
    this.probing = true;
    this.probeSamples.length = 0;
    // the new display has to earn a saved ratio of its own
    this.stableFor = 0;
    this.quiet = 0;
  }

  /** One frame interval (ms) while probing: nothing was drawn. */
  probe(dtMs: number): void {
    if (dtMs > 0 && dtMs < 100) this.probeSamples.push(dtMs);
    if (this.probeSamples.length < PROBE_FRAMES) return;
    // the first intervals after start-up can be irregular: the median of the batch
    const s = [...this.probeSamples].sort((a, b) => a - b);
    this.period = clamp(s[s.length >> 1], 1000 / 360, 1000 / 24);
    this.probing = false;
    this.samples = [];
    this.evalTimer = 0;
    this.settle = 0.5;
  }

  /** Change the limits (device pixel ratio changed); returns true if the ratio moved. */
  setLimits(min: number, max: number): boolean {
    this.min = min;
    this.max = max;
    const r = clamp(this.fixed ?? this.ratio, min, max);
    const changed = Math.abs(r - this.ratio) > 1e-3;
    this.ratio = r;
    return changed;
  }

  /** Fix the ratio (null = back to automatic); returns true if the ratio moved. */
  setFixed(r: number | null): boolean {
    this.fixed = r;
    const next = r === null ? this.ratio : clamp(r, this.min, this.max);
    const changed = Math.abs(next - this.ratio) > 1e-3;
    this.ratio = next;
    this.quiet = 0;
    this.ceiling = Infinity;
    this.backoff = BACKOFF_S;
    return changed;
  }

  /** One frame interval (ms) of a rendered frame; returns true when the ratio changed. */
  frame(dtMs: number): boolean {
    if (this.probing || this.fixed !== null || !(dtMs > 0) || dtMs >= 100) return false;
    const dt = dtMs / 1000;
    this.clock += dt;
    if (this.settle > 0) {
      this.settle -= dt;
      return false;
    }
    this.samples.push(dtMs);
    this.evalTimer += dt;
    if (this.evalTimer < 1) return false;
    this.evalTimer = 0;
    const s = this.samples;
    this.samples = [];
    if (s.length < 10) return false;
    const late = s.filter((x) => x > 1.45 * this.period).length / s.length;
    if (late > 0.12) {
      this.quiet = 0;
      this.stableFor = 0;
      if (this.ratio <= this.min + 1e-3) return false;
      this.ceiling = this.ratio;
      // a failed probe goes back to the ratio that fitted and doubles the wait before it is tried again
      if (this.clock - this.lastProbeAt < 4) {
        this.lastProbeAt = -Infinity;
        this.backoff = Math.min(this.backoff * 2, MAX_BACKOFF_S);
        this.ceilingUntil = this.clock + this.backoff;
        return this.change(this.probeFrom);
      }
      this.backoff = BACKOFF_S;
      this.ceilingUntil = this.clock + this.backoff;
      // pixel count ∝ ratio²: aim at the period from the median interval, 6–25 % per step
      const sorted = [...s].sort((a, b) => a - b);
      const median = sorted[sorted.length >> 1];
      const f = clamp(Math.sqrt(this.period / median) * 0.97, 0.75, 0.94);
      return this.change(Math.max(this.min, this.ratio * f));
    }
    if (late > 0.03) {
      this.quiet = 0;
      this.stableFor = 0;
      return false;
    }
    this.quiet += 1;
    this.stableFor += 1;
    if (this.quiet < 6 || this.ratio >= this.max - 1e-3) return false;
    let target = Math.min(this.max, this.ratio * 1.08);
    if (this.clock < this.ceilingUntil) target = Math.min(target, this.ceiling * 0.97);
    if (target <= this.ratio + 1e-3) return false;
    this.lastProbeAt = this.clock;
    this.probeFrom = this.ratio;
    return this.change(target);
  }

  private change(r: number): boolean {
    this.quiet = 0;
    this.stableFor = 0;
    this.settle = 0.5;
    const changed = Math.abs(r - this.ratio) > 1e-3;
    this.ratio = r;
    return changed;
  }
}

function clamp(x: number, lo: number, hi: number): number {
  return Math.min(Math.max(x, lo), hi);
}
