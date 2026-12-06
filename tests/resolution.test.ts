import { describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import { ResolutionController } from '../src/render/ResolutionController';
import { GpuTimer } from '../src/render/GpuTimer';
import { BloomOutputPass, GlowPass } from '../src/render/Bloom';
import { canvasPixelRatio, OutputStage } from '../src/render/OutputStage';
import { loadGraphics, saveGraphics } from '../src/render/graphicsSettings';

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

function controller() {
  const c = new ResolutionController(0.75, 2, 2);
  while (c.probing) c.probe(10);
  return c;
}

describe('slow frames and timing epochs', () => {
  it('resumes rendering after a persistently slow refresh probe', () => {
    const c = new ResolutionController(0.75, 2, 2);
    for (let i = 0; i < 6; i++) c.probe(200);
    expect(c.probing).toBe(false);
    expect(c.period).toBeCloseTo(1000 / 60);
  });

  it('counts exact 100 ms intervals when the caller provides raw foreground timing', () => {
    const c = controller();
    for (let i = 0; i < 120; i++) c.frame(100, [], true);
    expect(c.ratio).toBe(c.min);
  });
  it.each([[80, 78], [100, 99], [320, 310]])('reduces resolution under sustained %d ms frames with %d ms GPU work', (dt, gpu) => {
    const c = controller();
    for (let i = 0; i < 80; i++) c.frame(dt, [gpu * (c.ratio / 2) ** 2]);
    expect(c.gpuTimed).toBe(true);
    expect(c.ratio).toBe(c.min);
  });

  it.each([{ samples: [] }, { samples: [6] }, { samples: [310] }])('ignores a single presentation or query spike: $samples', ({ samples }) => {
    const c = controller();
    const healthy = samples.length ? [6] : [];
    for (let i = 0; i < 120; i++) c.frame(10, healthy);
    expect(c.frame(2000, samples)).toBe(false);
    for (let i = 0; i < 120; i++) expect(c.frame(10, healthy)).toBe(false);
    expect(c.ratio).toBe(2);
  });

  it('distinguishes sustained uncapped slow presentation from one background hitch without timer queries', () => {
    const c = controller();
    for (let i = 0; i < 80; i++) c.frame(320);
    expect(c.gpuTimed).toBe(false);
    expect(c.ratio).toBe(c.min);
  });

  it('does not drop resolution for sustained slow CPU frames with cheap GPU timings', () => {
    const c = controller();
    for (let i = 0; i < 120; i++) c.frame(320, [6]);
    expect(c.gpuTimed).toBe(true);
    expect(c.ratio).toBe(2);
  });

  it('falls back to presentation intervals after missing or invalid queries, then reacquires GPU timing', () => {
    const c = controller();
    for (let i = 0; i < 120; i++) c.frame(10, [6]);
    for (let i = 0; i < 8; i++) c.frame(80);
    expect(c.gpuTimed).toBe(true);
    expect(c.ratio).toBe(2);
    for (let i = 0; i < 100; i++) c.frame(80, [NaN, Infinity, -1]);
    expect(c.gpuTimed).toBe(false);
    expect(c.ratio).toBeLessThan(2);
    const reduced = c.ratio;
    for (let i = 0; i < 100; i++) c.frame(80, [6]);
    expect(c.gpuTimed).toBe(true);
    expect(c.ratio).toBeGreaterThan(reduced);
  });

  it('clears an outstanding rollback when the display ceiling changes', () => {
    const c = controller();
    for (let i = 0; i < 100 && c.ratio === 2; i++) c.frame(80, [78]);
    expect(c.ratio).toBeLessThan(2);
    c.setLimits(0.75, 1.15);
    for (let i = 0; i < 100; i++) {
      c.frame(80, [78]);
      expect(c.ratio).toBeLessThanOrEqual(1.15);
    }
  });

  it.each(['display', 'fixed'] as const)('starts a new %s epoch without inherited stability, readings or no-gain suppression', (mode) => {
    const c = controller();
    let dropped = false, restored = false;
    for (let i = 0; i < 120 && !restored; i++) {
      c.frame(80, [78]);
      dropped ||= c.ratio < 2;
      restored = dropped && c.ratio === 2;
    }
    expect(restored).toBe(true);
    if (mode === 'display') {
      c.reprobe();
      while (c.probing) c.probe(16);
    } else {
      c.setFixed(2);
      c.setFixed(null);
    }
    expect([c.gpuTimed, c.gpuMs, c.stableFor]).toEqual([false, 0, 0]);
    for (let i = 0; i < 30 && c.ratio === 2; i++) c.frame(80, [78]);
    expect(c.ratio).toBeLessThan(2);
  });
});

function timerFixture() {
  let disjoint = false, ready = false, next = 0;
  const gl = {
    getExtension: () => ({ TIME_ELAPSED_EXT: 1, GPU_DISJOINT_EXT: 2 }),
    QUERY_RESULT_AVAILABLE: 3, QUERY_RESULT: 4, getParameter: () => disjoint,
    createQuery: () => ++next, beginQuery: vi.fn(), endQuery: vi.fn(), deleteQuery: vi.fn(),
    getQueryParameter: (q: number, param: number) => param === 3 ? ready : q * 1e6,
  };
  const t = GpuTimer.create(gl as unknown as WebGL2RenderingContext)!;
  const frame = () => { t.begin(); t.end(); };
  return { gl, t, frame, setReady: () => { ready = true; }, setDisjoint: (v: boolean) => { disjoint = v; } };
}

describe('GPU query lifecycle', () => {
  it('disjoint discards pending unavailable queries and the active query across the status edge', () => {
    const f = timerFixture();
    f.frame(); f.frame(); f.t.begin();
    f.setDisjoint(true);
    expect(f.t.poll()).toEqual([]);
    expect(f.t.epoch).toBe(1);
    expect(f.gl.deleteQuery.mock.calls).toEqual([[1], [2], [3]]);
    f.t.end();
    f.setDisjoint(false);
    f.setReady();
    expect(f.t.poll()).toEqual([]);
    f.frame();
    expect(f.t.poll([7])).toEqual([7, 4]);
    f.t.dispose();
    expect(f.gl.deleteQuery).toHaveBeenLastCalledWith(4);
  });

  it('stops issuing queries under backpressure without recycling an unresolved ID', () => {
    const f = timerFixture();
    for (let i = 0; i < 50; i++) f.frame();
    expect(f.gl.beginQuery).toHaveBeenCalledTimes(12);
    f.setReady();
    expect(f.t.poll()).toEqual(Array.from({ length: 12 }, (_, i) => i + 1));
    f.frame();
    expect(f.t.poll()).toEqual([12]);
  });
});

describe('display-space output', () => {
  function rendererFixture() {
    let target: THREE.WebGLRenderTarget | null = null;
    const draws: (THREE.WebGLRenderTarget | null)[] = [];
    const gl = {
      info: { render: { calls: 8, triangles: 12 } }, autoClear: true,
      getRenderTarget: () => target, setRenderTarget: (t: THREE.WebGLRenderTarget | null) => { target = t; },
      render: vi.fn(() => { draws.push(target); }),
      toneMapping: THREE.ACESFilmicToneMapping, toneMappingExposure: 1, outputColorSpace: THREE.SRGBColorSpace,
    };
    return { renderer: gl as unknown as THREE.WebGLRenderer, gl, draws };
  }

  it('honors native DPR beyond 2 and caps only at the physical buffer limit', () => {
    expect(canvasPixelRatio(800, 600, 3, 8192)).toBe(3);
    expect(canvasPixelRatio(800, 1500, 4, 4096) * 1500).toBe(4096);
  });

  it('keeps the cheap path at one RGBA8 scene draw and one native CAS presentation', () => {
    const f = rendererFixture(), stage = new OutputStage(4);
    stage.setSize(300, 240);
    stage.render(f.renderer, new THREE.Scene(), new THREE.Camera());
    expect(f.draws).toEqual([stage.target, null]);
    expect(stage.target.texture.internalFormat).toBe('RGBA8');
    expect(stage.target.samples).toBe(4);
    expect(stage.calls).toBe(8);
    stage.dispose();
  });

  it('tone maps HDR and glow once into single-sample RGBA8 before CAS on the native canvas', () => {
    const f = rendererFixture(), glow = new GlowPass(0.5, 0.4, 9);
    const pass = new BloomOutputPass(glow, 0.7);
    const hdr = new THREE.WebGLRenderTarget(57, 34, { type: THREE.HalfFloatType });
    const other = hdr.clone();
    f.renderer.setRenderTarget(other);
    pass.renderToScreen = true;
    pass.render(f.renderer, other, hdr, 0, false);
    expect(f.draws).toEqual([pass.output.target, null]);
    expect(pass.uniforms.tBloom.value).toBe(glow.texture);
    expect(pass.uniforms.tDiffuse.value).toBe(hdr.texture);
    expect(pass.material.defines).toMatchObject({ ACES_FILMIC_TONE_MAPPING: '', SRGB_TRANSFER: '' });
    expect(pass.output.target.texture.internalFormat).toBe('RGBA8');
    expect(pass.output.target.texture.colorSpace).toBe(THREE.NoColorSpace);
    expect(pass.output.target.samples).toBe(0);
    expect(pass.output.target.depthBuffer).toBe(false);
    expect(pass.output.size.toArray()).toEqual([57, 34]);
    expect(pass.renderToScreen).toBe(true);
    expect(f.renderer.getRenderTarget()).toBe(other);
    expect(f.renderer.autoClear).toBe(true);
    pass.renderToScreen = false;
    pass.render(f.renderer, other, hdr, 0, false);
    expect(f.draws.at(-1)).toBe(other);
    pass.dispose(); glow.dispose(); hdr.dispose(); other.dispose();
  });

  it('keeps expensive effects opt-in and persists only valid quality options', () => {
    let data: string | null = null;
    vi.stubGlobal('localStorage', { getItem: () => data, setItem: (_: string, value: string) => { data = value; } });
    try {
      const defaults = loadGraphics();
      expect(defaults).toMatchObject({ shadowCascades: false, softParticles: false, localLights: false });
      saveGraphics({ ...defaults, shadowCascades: true, softParticles: true, localLights: true });
      expect(loadGraphics()).toMatchObject({ shadowCascades: true, softParticles: true, localLights: true });
      data = '{"shadowCascades":"yes","softParticles":1,"localLights":null}';
      expect(loadGraphics()).toEqual(defaults);
    } finally { vi.unstubAllGlobals(); }
  });
});
