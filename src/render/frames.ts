/**
 * The ONLY place where physics frames meet three.js frames.
 *   world NED (north, east, down)  →  three (x, y, z) = (east, −down, −north)   (y up, −z = north)
 *   body FRD (forward, right, down) is attached under a root whose quaternion = Q_nt ⊗ q_nb.
 * Positions are float64 in physics; the renderer subtracts the floating origin first.
 */
import * as THREE from 'three';
import type { Vec3 } from '../sim/math/vec3';
import type { Quat } from '../sim/math/quat';

/** Rotation taking NED vectors to three-world vectors (proper rotation). */
const M_NT = new THREE.Matrix4().set(0, 1, 0, 0, 0, 0, -1, 0, -1, 0, 0, 0, 0, 0, 0, 1);
export const Q_NT = new THREE.Quaternion().setFromRotationMatrix(M_NT);

/** NED vector (or position relative to the floating origin) → three vector. */
export function nedToThree(n: number, e: number, d: number, out: THREE.Vector3): THREE.Vector3 {
  return out.set(e, -d, -n);
}

export function vecNedToThree(v: Vec3, out: THREE.Vector3): THREE.Vector3 {
  return out.set(v.y, -v.z, -v.x);
}

export function threeToNed(v: THREE.Vector3): [number, number, number] {
  return [-v.z, v.x, -v.y];
}

const tmpQ = new THREE.Quaternion();
/** Orientation of a body-FRD-aligned three object for physics attitude q_nb (body → NED). */
export function bodyQuatToThree(q: Quat, out: THREE.Quaternion): THREE.Quaternion {
  tmpQ.set(q.x, q.y, q.z, q.w);
  return out.copy(Q_NT).multiply(tmpQ);
}

/** Parse a model→body axis mapping like ["-x","-z","-y"] into a rotation (model vectors → body vectors). */
export function axesToQuaternion(axes: [string, string, string]): THREE.Quaternion {
  const col = (s: string) => {
    const sign = s.startsWith('-') ? -1 : 1;
    const a = s.replace(/^[-+]/, '');
    const v = new THREE.Vector3(a === 'x' ? 1 : 0, a === 'y' ? 1 : 0, a === 'z' ? 1 : 0).multiplyScalar(sign);
    return v;
  };
  // body_i = Σ_j M_ij model_j, with row i selecting model axis axes[i]
  const r0 = col(axes[0]),
    r1 = col(axes[1]),
    r2 = col(axes[2]);
  const m = new THREE.Matrix4().set(r0.x, r0.y, r0.z, 0, r1.x, r1.y, r1.z, 0, r2.x, r2.y, r2.z, 0, 0, 0, 0, 1);
  if (Math.abs(m.determinant() - 1) > 1e-9) throw new Error(`model axes ${axes.join(',')} are not a proper rotation`);
  return new THREE.Quaternion().setFromRotationMatrix(m);
}
