/**
 * The GPU time of each frame's drawing, from EXT_disjoint_timer_query_webgl2 (null where the browser does not offer
 * it). A query brackets the frame's GL work; its result arrives a few frames later and is collected by `poll()`.
 * Results from a period the GPU reports as disjoint (a power-state change, another context) are dropped.
 *
 * The dynamic resolution needs this: the interval between presented frames cannot tell a frame held up by the GPU
 * (which a lower resolution helps) from one held up by the simulation, a garbage collection or the browser (which it
 * does not), and lowering the resolution for the latter only makes the picture soft.
 */
interface TimerExt { TIME_ELAPSED_EXT: number; GPU_DISJOINT_EXT: number }

export class GpuTimer {
  private readonly pending: WebGLQuery[] = [];
  private readonly free: WebGLQuery[] = [];
  private active: WebGLQuery | null = null;
  private generation = 0;

  get epoch(): number { return this.generation; }

  private constructor(private readonly gl: WebGL2RenderingContext, private readonly ext: TimerExt) {}

  static create(gl: WebGL2RenderingContext): GpuTimer | null {
    const ext = gl.getExtension('EXT_disjoint_timer_query_webgl2') as TimerExt | null;
    return ext ? new GpuTimer(gl, ext) : null;
  }

  begin(): void {
    if (this.active || this.pending.length >= 12) return;
    const q = this.free.pop() ?? this.gl.createQuery();
    if (!q) return;
    this.gl.beginQuery(this.ext.TIME_ELAPSED_EXT, q);
    this.active = q;
  }

  end(): void {
    if (!this.active) return;
    this.gl.endQuery(this.ext.TIME_ELAPSED_EXT);
    this.pending.push(this.active);
    this.active = null;
  }

  /** the frame times (ms) that have come in since the last call, oldest first */
  poll(out: number[] = []): number[] {
    const gl = this.gl;
    // (read once per poll: it reports whether anything since the last read was disjoint)
    const disjoint = gl.getParameter(this.ext.GPU_DISJOINT_EXT) as boolean;
    if (disjoint) {
      this.reset();
      return out;
    }
    while (this.pending.length > 0) {
      const q = this.pending[0];
      if (!gl.getQueryParameter(q, gl.QUERY_RESULT_AVAILABLE)) break;
      this.pending.shift();
      out.push((gl.getQueryParameter(q, gl.QUERY_RESULT) as number) / 1e6);
      this.free.push(q);
    }
    return out;
  }

  reset(): void {
    this.generation++;
    this.end();
    for (const q of this.pending) this.gl.deleteQuery(q);
    this.pending.length = 0;
  }

  dispose(): void {
    this.reset();
    for (const q of this.free) this.gl.deleteQuery(q);
    this.free.length = 0;
  }
}
