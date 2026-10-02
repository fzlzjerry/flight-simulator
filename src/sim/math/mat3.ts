import { Vec3 } from './vec3';

/** Row-major 3×3 double matrix (used for inertia tensors and their inverses). */
export class Mat3 {
  readonly e = new Float64Array(9);

  constructor(values?: ArrayLike<number>) {
    if (values) this.e.set(values);
    else this.identity();
  }

  identity(): this {
    this.e.set([1, 0, 0, 0, 1, 0, 0, 0, 1]);
    return this;
  }

  copy(m: Mat3): this {
    this.e.set(m.e);
    return this;
  }

  clone(): Mat3 {
    return new Mat3(this.e);
  }

  get(r: number, c: number): number {
    return this.e[r * 3 + c];
  }

  /**
   * Aircraft inertia tensor from moments and the xz product of inertia.
   * Convention: Ixz = ∫ x z dm (positive for typical nose-up mass distribution), tensor off-diagonal = −Ixz.
   */
  static inertia(Ixx: number, Iyy: number, Izz: number, Ixz = 0, Ixy = 0, Iyz = 0): Mat3 {
    return new Mat3([Ixx, -Ixy, -Ixz, -Ixy, Iyy, -Iyz, -Ixz, -Iyz, Izz]);
  }

  /** out = M v (out may alias v). */
  mulVec(v: Vec3, out: Vec3 = new Vec3()): Vec3 {
    const e = this.e;
    const x = e[0] * v.x + e[1] * v.y + e[2] * v.z;
    const y = e[3] * v.x + e[4] * v.y + e[5] * v.z;
    const z = e[6] * v.x + e[7] * v.y + e[8] * v.z;
    return out.set(x, y, z);
  }

  determinant(): number {
    const e = this.e;
    return (
      e[0] * (e[4] * e[8] - e[5] * e[7]) - e[1] * (e[3] * e[8] - e[5] * e[6]) + e[2] * (e[3] * e[7] - e[4] * e[6])
    );
  }

  /** out = M⁻¹. Throws on singular matrices. */
  invert(out: Mat3 = new Mat3()): Mat3 {
    const e = this.e;
    const det = this.determinant();
    if (Math.abs(det) < 1e-300) throw new Error('Mat3.invert: singular matrix');
    const d = 1 / det;
    const r = [
      (e[4] * e[8] - e[5] * e[7]) * d,
      (e[2] * e[7] - e[1] * e[8]) * d,
      (e[1] * e[5] - e[2] * e[4]) * d,
      (e[5] * e[6] - e[3] * e[8]) * d,
      (e[0] * e[8] - e[2] * e[6]) * d,
      (e[2] * e[3] - e[0] * e[5]) * d,
      (e[3] * e[7] - e[4] * e[6]) * d,
      (e[1] * e[6] - e[0] * e[7]) * d,
      (e[0] * e[4] - e[1] * e[3]) * d,
    ];
    out.e.set(r);
    return out;
  }

  add(m: Mat3): this {
    for (let i = 0; i < 9; i++) this.e[i] += m.e[i];
    return this;
  }

  scale(s: number): this {
    for (let i = 0; i < 9; i++) this.e[i] *= s;
    return this;
  }

  /**
   * Add the parallel-axis contribution of a point mass m at offset r (relative to the reference point):
   * I += m (|r|² 1 − r rᵀ)
   */
  addPointMass(m: number, r: Vec3): this {
    const e = this.e;
    const r2 = r.lengthSq();
    e[0] += m * (r2 - r.x * r.x);
    e[1] -= m * r.x * r.y;
    e[2] -= m * r.x * r.z;
    e[3] -= m * r.y * r.x;
    e[4] += m * (r2 - r.y * r.y);
    e[5] -= m * r.y * r.z;
    e[6] -= m * r.z * r.x;
    e[7] -= m * r.z * r.y;
    e[8] += m * (r2 - r.z * r.z);
    return this;
  }
}

/**
 * Solve a 3×3 linear system A x = b with partial pivoting (A given row-major). Returns null if singular.
 */
export function solve3(A: ArrayLike<number>, b: ArrayLike<number>): [number, number, number] | null {
  const m = [
    [A[0], A[1], A[2], b[0]],
    [A[3], A[4], A[5], b[1]],
    [A[6], A[7], A[8], b[2]],
  ];
  for (let c = 0; c < 3; c++) {
    let p = c;
    for (let r = c + 1; r < 3; r++) if (Math.abs(m[r][c]) > Math.abs(m[p][c])) p = r;
    if (Math.abs(m[p][c]) < 1e-14) return null;
    [m[c], m[p]] = [m[p], m[c]];
    for (let r = 0; r < 3; r++) {
      if (r === c) continue;
      const f = m[r][c] / m[c][c];
      for (let k = c; k < 4; k++) m[r][k] -= f * m[c][k];
    }
  }
  return [m[0][3] / m[0][0], m[1][3] / m[1][1], m[2][3] / m[2][2]];
}
