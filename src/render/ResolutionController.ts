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
 *  - a capped simulation step (100 ms) without GPU evidence is not a measured frame interval.
 *
 * Where the GPU's own time per frame is measured (GpuTimer), that drives the ratio instead (`gpuTimed`), every half
 * second from a low quantile (30 %) of the frames, smoothed over the windows (the readings are noisy):
 *  - above 88 % of the period for a second (or one window above 130 %) → down to where it would take 78 %, assuming
 *    the time goes with the pixel count (6–30 % per step);
 *  - below 70 % for two seconds → up the same way (2–15 % per step), so it climbs back as soon as there is room. The
 *    band is about as wide on either side of the 78 % target: noise then moves the ratio both ways, where a narrow
 *    side would let it only ever step down, a little at a time, over a long flight;
 *  - a step down that did not save at least a third of what it should have (the frame was not held up by the pixels:
 *    a timer that also counts the GPU waiting for the simulation, say) is undone, and the ratio is not lowered again
 *    for 30 s unless the GPU time grows by a quarter;
 *  - frames late for any other reason — the simulation, a garbage collection, the browser — leave it alone: a lower
 *    resolution would not bring them back, it would only make the picture soft.
 */
const BACKOFF_S = 15;
/** GPU-timed control: evaluation window (s), thresholds and target as fractions of the refresh period */
const GPU_WINDOW_S = 0.5;
const GPU_MIN_SAMPLES = 8;
const GPU_DROPOUT_S = 2;
const GPU_HIGH = 0.88;
const GPU_LOW = 0.7;
const GPU_TARGET = 0.78;
const NO_GAIN_S = 30;
/** the lowest ratio a fixed choice may set (`min` is the automatic floor) */
const FIXED_MIN = 0.5;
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
  /** GPU-timed control while fresh measurements are available */
  gpuTimed = false;
  /** the GPU time (ms, 30 % quantile) of the last evaluated window, for the readouts */
  gpuMs = 0;
  private gpuSamples: number[] = [];
  private gpuClock = 0;
  private lastGpuAt = -Infinity;
  private previousSpike = false;
  private slowProbeFrames = 0;
  private overStreak = 0;
  private underStreak = 0;
  /** the windows' GPU times smoothed (ms; 0 = none since the last change) */
  private gpuSmooth = 0;
  private lastDrop: { from: number; to: number; gpu: number } | null = null;
  private noGainUntil = 0;
  private noGainGpu = Infinity;

  constructor(
    /** the automatic floor */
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
    this.slowProbeFrames = 0;
    this.previousSpike = false;
    this.resetHistory();
  }

  /** One frame interval (ms) while probing: nothing was drawn. */
  probe(dtMs: number): void {
    if (!isTime(dtMs)) return;
    if (dtMs < 100) {
      this.probeSamples.push(dtMs);
      this.slowProbeFrames = 0;
    } else this.slowProbeFrames++;
    if (this.probeSamples.length < PROBE_FRAMES && this.slowProbeFrames < 6) return;
    // the first intervals after start-up can be irregular: the median of the batch
    const s = [...this.probeSamples].sort((a, b) => a - b);
    if (s.length >= PROBE_FRAMES) this.period = clamp(s[s.length >> 1], 1000 / 360, 1000 / 24);
    this.probing = false;
    this.samples = [];
    this.evalTimer = 0;
    this.settle = 0.5;
  }

  /** Change the limits (device pixel ratio changed); returns true if the ratio moved. */
  setLimits(min: number, max: number): boolean {
    this.lastDrop = null;
    if (this.min !== min || this.max !== max) this.resetHistory();
    this.min = min;
    this.max = max;
    const r = this.fixed !== null ? clamp(this.fixed, FIXED_MIN, max) : clamp(this.ratio, min, max);
    const changed = Math.abs(r - this.ratio) > 1e-3;
    this.ratio = r;
    return changed;
  }

  /** Fix the ratio (null = back to automatic); returns true if the ratio moved. */
  setFixed(r: number | null): boolean {
    if (this.fixed !== r) this.resetHistory();
    this.fixed = r;
    // (a ratio the player picks may go below the automatic floor)
    const next = r === null ? clamp(this.ratio, this.min, this.max) : clamp(r, FIXED_MIN, this.max);
    const changed = Math.abs(next - this.ratio) > 1e-3;
    this.ratio = next;
    return changed;
  }

  /**
   * One frame interval (ms) of a rendered frame, with the GPU frame times (ms) that came in since the last frame
   * (none where they are not measured); returns true when the ratio changed.
   */
  frame(dtMs: number, gpuMs: readonly number[] = [], rawForegroundInterval = false): boolean {
    if (this.probing || this.fixed !== null || !Number.isFinite(dtMs) || dtMs <= 0) return false;
    const isolatedSpike = dtMs > 250 && !this.previousSpike;
    this.previousSpike = dtMs > 250;
    if (isolatedSpike) return false;
    const dt = Math.min(dtMs, 250) / 1000;
    this.clock += dt;
    if (gpuMs.some(isTime)) {
      if (!this.gpuTimed) this.resetHistory();
      this.gpuTimed = true;
      this.lastGpuAt = this.clock;
    } else if (this.gpuTimed && this.clock - this.lastGpuAt >= GPU_DROPOUT_S) {
      this.resetHistory();
    }
    if (this.gpuTimed) return this.gpuFrame(dt, gpuMs);
    if (!rawForegroundInterval && dtMs === 100) return false;
    if (this.settle > 0) {
      this.settle -= dt;
      return false;
    }
    this.samples.push(dtMs);
    this.evalTimer += dt;
    if (this.evalTimer < 1 || this.samples.length < 10) return false;
    const window = this.evalTimer;
    this.evalTimer = 0;
    const s = this.samples;
    this.samples = [];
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
    this.quiet += window;
    this.stableFor += window;
    if (this.quiet < 6 || this.ratio >= this.max - 1e-3) return false;
    let target = Math.min(this.max, this.ratio * 1.08);
    if (this.clock < this.ceilingUntil) target = Math.min(target, this.ceiling * 0.97);
    if (target <= this.ratio + 1e-3) return false;
    this.lastProbeAt = this.clock;
    this.probeFrom = this.ratio;
    return this.change(target);
  }

  private gpuFrame(dt: number, gpuMs: readonly number[]): boolean {
    if (this.settle > 0) {
      // the frames around a change (new buffers, results still from the old size) are not counted
      this.settle -= dt;
      this.gpuSamples.length = 0;
      this.gpuClock = 0;
      return false;
    }
    for (const g of gpuMs) if (isTime(g)) this.gpuSamples.push(g);
    this.gpuClock += dt;
    if (this.gpuClock < GPU_WINDOW_S || this.gpuSamples.length < GPU_MIN_SAMPLES) return false;
    const window = this.gpuClock;
    this.gpuClock = 0;
    const s = this.gpuSamples.sort((a, b) => a - b);
    this.gpuSamples = [];
    // a low quantile: a frame's measured time can only be inflated (by the GPU waiting on the CPU, or on the
    // compositor), so the cheaper frames tell the GPU's own cost best; a GPU-bound load raises them all
    const g = s[Math.floor(s.length * 0.3)], P = this.period;
    this.gpuSmooth = this.gpuSmooth > 0 ? this.gpuSmooth + 0.4 * (g - this.gpuSmooth) : g;
    const gs = this.gpuSmooth;
    this.gpuMs = gs;
    // the step down just made: did it pay? (the saving it should have made if the time went with the pixel count)
    const drop = this.lastDrop;
    if (drop) {
      this.lastDrop = null;
      const expected = drop.gpu * (1 - (drop.to / drop.from) ** 2);
      if (drop.gpu - g < expected / 3) {
        this.noGainUntil = this.clock + NO_GAIN_S;
        this.noGainGpu = drop.gpu * 1.25;
        return this.change(drop.from);
      }
    }
    this.overStreak = gs > GPU_HIGH * P ? this.overStreak + 1 : 0;
    this.underStreak = gs < GPU_LOW * P ? this.underStreak + 1 : 0;
    const want = Math.sqrt((GPU_TARGET * P) / gs);
    if ((this.overStreak >= 2 || g > 1.3 * P) && this.ratio > this.min + 1e-3 && !(this.clock < this.noGainUntil && gs < this.noGainGpu)) {
      const to = Math.max(this.min, this.ratio * clamp(Math.sqrt((GPU_TARGET * P) / Math.max(g, gs)), 0.7, 0.94));
      this.lastDrop = { from: this.ratio, to, gpu: gs };
      return this.change(to);
    }
    if (this.underStreak >= 4 && this.ratio < this.max - 1e-3) return this.change(Math.min(this.max, this.ratio * clamp(want, 1.02, 1.15)));
    if (this.overStreak === 0) this.stableFor += window;
    return false;
  }

  private change(r: number): boolean {
    this.quiet = 0;
    this.stableFor = 0;
    this.overStreak = 0;
    this.underStreak = 0;
    this.gpuSmooth = 0;
    this.settle = 0.5;
    const next = clamp(r, this.min, this.max);
    const changed = Math.abs(next - this.ratio) > 1e-3;
    this.ratio = next;
    return changed;
  }

  private resetHistory(): void {
    this.samples.length = this.gpuSamples.length = 0;
    this.evalTimer = this.gpuClock = this.gpuSmooth = this.gpuMs = 0;
    this.quiet = this.stableFor = this.overStreak = this.underStreak = 0;
    this.ceiling = this.noGainGpu = Infinity;
    this.ceilingUntil = this.noGainUntil = 0;
    this.lastProbeAt = this.lastGpuAt = -Infinity;
    this.lastDrop = null;
    this.backoff = BACKOFF_S;
    this.gpuTimed = false;
    this.settle = 0.5;
  }
}

function isTime(ms: number): boolean {
  return ms > 0 && Number.isFinite(ms);
}

function clamp(x: number, lo: number, hi: number): number {
  return Math.min(Math.max(x, lo), hi);
}
