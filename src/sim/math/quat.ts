import { Vec3 } from './vec3';

/**
 * Unit quaternion (w, x, y, z), Hamilton convention.
 * In the simulator a quaternion `q_nb` rotates BODY (FRD) vectors into the NED frame:
 *   v_ned = q ⊗ v_body ⊗ q*
 * Aerospace ZYX Euler angles: R_nb = Rz(ψ)·Ry(θ)·Rx(φ).
 */
export class Quat {
  constructor(
    public w = 1,
    public x = 0,
    public y = 0,
    public z = 0,
  ) {}

  set(w: number, x: number, y: number, z: number): this {
    this.w = w;
    this.x = x;
    this.y = y;
    this.z = z;
    return this;
  }

  copy(q: Quat): this {
    return this.set(q.w, q.x, q.y, q.z);
  }

  clone(): Quat {
    return new Quat(this.w, this.x, this.y, this.z);
  }

  norm(): number {
    return Math.sqrt(this.w * this.w + this.x * this.x + this.y * this.y + this.z * this.z);
  }

  normalize(): this {
    const n = this.norm();
    if (n > 0) {
      const s = 1 / n;
      this.w *= s;
      this.x *= s;
      this.y *= s;
      this.z *= s;
    } else {
      this.set(1, 0, 0, 0);
    }
    return this;
  }

  conjugate(): this {
    this.x = -this.x;
    this.y = -this.y;
    this.z = -this.z;
    return this;
  }

  /** out = a ⊗ b (Hamilton product; safe with aliasing). */
  static multiply(a: Quat, b: Quat, out: Quat = new Quat()): Quat {
    const w = a.w * b.w - a.x * b.x - a.y * b.y - a.z * b.z;
    const x = a.w * b.x + a.x * b.w + a.y * b.z - a.z * b.y;
    const y = a.w * b.y - a.x * b.z + a.y * b.w + a.z * b.x;
    const z = a.w * b.z + a.x * b.y - a.y * b.x + a.z * b.w;
    return out.set(w, x, y, z);
  }

  /** Rotate vector v by this quaternion (body → NED for q_nb). out may alias v. */
  rotate(v: Vec3, out: Vec3 = new Vec3()): Vec3 {
    // t = 2 * (q.xyz × v); v' = v + w t + q.xyz × t
    const qx = this.x,
      qy = this.y,
      qz = this.z,
      qw = this.w;
    const tx = 2 * (qy * v.z - qz * v.y);
    const ty = 2 * (qz * v.x - qx * v.z);
    const tz = 2 * (qx * v.y - qy * v.x);
    const rx = v.x + qw * tx + (qy * tz - qz * ty);
    const ry = v.y + qw * ty + (qz * tx - qx * tz);
    const rz = v.z + qw * tz + (qx * ty - qy * tx);
    return out.set(rx, ry, rz);
  }

  /** Rotate by the inverse (NED → body for q_nb). out may alias v. */
  rotateInverse(v: Vec3, out: Vec3 = new Vec3()): Vec3 {
    const qx = -this.x,
      qy = -this.y,
      qz = -this.z,
      qw = this.w;
    const tx = 2 * (qy * v.z - qz * v.y);
    const ty = 2 * (qz * v.x - qx * v.z);
    const tz = 2 * (qx * v.y - qy * v.x);
    const rx = v.x + qw * tx + (qy * tz - qz * ty);
    const ry = v.y + qw * ty + (qz * tx - qx * tz);
    const rz = v.z + qw * tz + (qx * ty - qy * tx);
    return out.set(rx, ry, rz);
  }

  /** From aerospace ZYX Euler angles (rad): yaw ψ, pitch θ, roll φ. */
  static fromEuler(psi: number, theta: number, phi: number, out: Quat = new Quat()): Quat {
    const cy = Math.cos(psi / 2),
      sy = Math.sin(psi / 2);
    const cp = Math.cos(theta / 2),
      sp = Math.sin(theta / 2);
    const cr = Math.cos(phi / 2),
      sr = Math.sin(phi / 2);
    return out.set(
      cr * cp * cy + sr * sp * sy,
      sr * cp * cy - cr * sp * sy,
      cr * sp * cy + sr * cp * sy,
      cr * cp * sy - sr * sp * cy,
    );
  }

  /** To aerospace ZYX Euler angles {psi, theta, phi} (rad). */
  toEuler(out: { psi: number; theta: number; phi: number } = { psi: 0, theta: 0, phi: 0 }) {
    const { w, x, y, z } = this;
    const sinp = 2 * (w * y - z * x);
    out.theta = Math.abs(sinp) >= 1 ? (Math.sign(sinp) * Math.PI) / 2 : Math.asin(sinp);
    out.phi = Math.atan2(2 * (w * x + y * z), 1 - 2 * (x * x + y * y));
    out.psi = Math.atan2(2 * (w * z + x * y), 1 - 2 * (y * y + z * z));
    return out;
  }

  /** Quaternion from axis (unit) and angle (rad). */
  static fromAxisAngle(axis: Vec3, angle: number, out: Quat = new Quat()): Quat {
    const h = angle / 2;
    const s = Math.sin(h);
    return out.set(Math.cos(h), axis.x * s, axis.y * s, axis.z * s);
  }

  /** Spherical linear interpolation (shortest path). */
  static slerp(a: Quat, b: Quat, t: number, out: Quat = new Quat()): Quat {
    let bw = b.w,
      bx = b.x,
      by = b.y,
      bz = b.z;
    let cos = a.w * bw + a.x * bx + a.y * by + a.z * bz;
    if (cos < 0) {
      cos = -cos;
      bw = -bw;
      bx = -bx;
      by = -by;
      bz = -bz;
    }
    let k0: number, k1: number;
    if (cos > 0.9995) {
      k0 = 1 - t;
      k1 = t;
    } else {
      const theta = Math.acos(cos);
      const s = Math.sin(theta);
      k0 = Math.sin((1 - t) * theta) / s;
      k1 = Math.sin(t * theta) / s;
    }
    out.set(a.w * k0 + bw * k1, a.x * k0 + bx * k1, a.y * k0 + by * k1, a.z * k0 + bz * k1);
    return out.normalize();
  }

  /**
   * Shortest-arc rotation taking unit vector `from` onto unit vector `to`.
   */
  static fromTo(from: Vec3, to: Vec3, out: Quat = new Quat()): Quat {
    const d = from.dot(to);
    if (d < -0.999999) {
      // 180°: pick any orthogonal axis
      const axis = Math.abs(from.x) < 0.9 ? new Vec3(1, 0, 0).cross(from) : new Vec3(0, 1, 0).cross(from);
      return Quat.fromAxisAngle(axis.normalize(), Math.PI, out);
    }
    const c = Vec3.cross(from, to);
    return out.set(1 + d, c.x, c.y, c.z).normalize();
  }
}
