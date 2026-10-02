/**
 * N-dimensional multilinear interpolation on rectilinear (possibly non-uniform) grids.
 *
 * Data layout: row-major / C order — the LAST argument varies fastest.
 *   index(i0, i1, …, in) = ((i0·n1 + i1)·n2 + i2)…
 * Out-of-range arguments are clamped to the grid (no extrapolation) unless `extrapolate[d]` is set,
 * in which case the end segment is extended linearly.
 */
export class Table {
  readonly dims: number;
  readonly bp: Float64Array[];
  readonly data: Float64Array;
  readonly strides: Int32Array;
  readonly extrapolate: boolean[];
  // scratch (per-dimension segment index and weight) — tables are evaluated single-threaded
  private readonly idx: Int32Array;
  private readonly w: Float64Array;

  constructor(breakpoints: ArrayLike<number>[], data: ArrayLike<number>, extrapolate?: boolean[]) {
    this.dims = breakpoints.length;
    if (this.dims < 1 || this.dims > 6) throw new Error(`Table: unsupported dimension ${this.dims}`);
    this.bp = breakpoints.map((b, d) => {
      const a = Float64Array.from(b as ArrayLike<number>);
      if (a.length < 1) throw new Error(`Table: empty breakpoint list in dim ${d}`);
      for (let i = 1; i < a.length; i++) {
        if (!(a[i] > a[i - 1])) throw new Error(`Table: breakpoints not strictly increasing in dim ${d} at ${i}`);
      }
      return a;
    });
    const n = this.bp.reduce((p, b) => p * b.length, 1);
    if (data.length !== n) throw new Error(`Table: data length ${data.length} != product of breakpoints ${n}`);
    this.data = Float64Array.from(data as ArrayLike<number>);
    this.strides = new Int32Array(this.dims);
    let s = 1;
    for (let d = this.dims - 1; d >= 0; d--) {
      this.strides[d] = s;
      s *= this.bp[d].length;
    }
    this.extrapolate = extrapolate ?? new Array(this.dims).fill(false);
    this.idx = new Int32Array(this.dims);
    this.w = new Float64Array(this.dims);
  }

  /** Locate segment for dimension d; writes idx/w. Single-point dims get w=0. */
  private locate(d: number, x: number): void {
    const b = this.bp[d];
    const n = b.length;
    if (n === 1) {
      this.idx[d] = 0;
      this.w[d] = 0;
      return;
    }
    if (x <= b[0]) {
      this.idx[d] = 0;
      this.w[d] = this.extrapolate[d] ? (x - b[0]) / (b[1] - b[0]) : 0;
      return;
    }
    if (x >= b[n - 1]) {
      this.idx[d] = n - 2;
      this.w[d] = this.extrapolate[d] ? (x - b[n - 2]) / (b[n - 1] - b[n - 2]) : 1;
      return;
    }
    // binary search for b[lo] <= x < b[lo+1]
    let lo = 0,
      hi = n - 1;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (b[mid] <= x) lo = mid;
      else hi = mid;
    }
    this.idx[d] = lo;
    this.w[d] = (x - b[lo]) / (b[lo + 1] - b[lo]);
  }

  lookup1(x: number): number {
    this.locate(0, x);
    const i = this.idx[0];
    if (this.bp[0].length === 1) return this.data[0];
    const t = this.w[0];
    return this.data[i] * (1 - t) + this.data[i + 1] * t;
  }

  lookup2(x: number, y: number): number {
    this.locate(0, x);
    this.locate(1, y);
    const s0 = this.strides[0];
    const n1 = this.bp[1].length;
    const i = this.idx[0],
      j = this.idx[1];
    const tx = this.w[0],
      ty = this.w[1];
    const base = i * s0 + j;
    const d = this.data;
    const j1 = n1 > 1 ? 1 : 0;
    const i1 = this.bp[0].length > 1 ? s0 : 0;
    const a = d[base] * (1 - ty) + d[base + j1] * ty;
    const b = d[base + i1] * (1 - ty) + d[base + i1 + j1] * ty;
    return a * (1 - tx) + b * tx;
  }

  lookup3(x: number, y: number, z: number): number {
    this.locate(0, x);
    this.locate(1, y);
    this.locate(2, z);
    const d = this.data;
    const s0 = this.bp[0].length > 1 ? this.strides[0] : 0;
    const s1 = this.bp[1].length > 1 ? this.strides[1] : 0;
    const s2 = this.bp[2].length > 1 ? 1 : 0;
    const base = this.idx[0] * this.strides[0] + this.idx[1] * this.strides[1] + this.idx[2];
    const tx = this.w[0],
      ty = this.w[1],
      tz = this.w[2];
    const c00 = d[base] * (1 - tz) + d[base + s2] * tz;
    const c01 = d[base + s1] * (1 - tz) + d[base + s1 + s2] * tz;
    const c10 = d[base + s0] * (1 - tz) + d[base + s0 + s2] * tz;
    const c11 = d[base + s0 + s1] * (1 - tz) + d[base + s0 + s1 + s2] * tz;
    const c0 = c00 * (1 - ty) + c01 * ty;
    const c1 = c10 * (1 - ty) + c11 * ty;
    return c0 * (1 - tx) + c1 * tx;
  }

  /** General N-D lookup. */
  lookup(args: ArrayLike<number>): number {
    switch (this.dims) {
      case 1:
        return this.lookup1(args[0]);
      case 2:
        return this.lookup2(args[0], args[1]);
      case 3:
        return this.lookup3(args[0], args[1], args[2]);
    }
    for (let d = 0; d < this.dims; d++) this.locate(d, args[d]);
    let sum = 0;
    const corners = 1 << this.dims;
    for (let c = 0; c < corners; c++) {
      let weight = 1;
      let off = 0;
      for (let d = 0; d < this.dims; d++) {
        const hi = (c >> d) & 1;
        const single = this.bp[d].length === 1;
        weight *= hi ? this.w[d] : 1 - this.w[d];
        off += (this.idx[d] + (hi && !single ? 1 : 0)) * this.strides[d];
      }
      if (weight !== 0) sum += weight * this.data[off];
    }
    return sum;
  }

  /** Value at grid indices (for tests / tools). */
  at(...indices: number[]): number {
    let off = 0;
    for (let d = 0; d < this.dims; d++) off += indices[d] * this.strides[d];
    return this.data[off];
  }
}
