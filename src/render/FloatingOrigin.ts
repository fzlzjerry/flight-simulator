/**
 * Floating origin: the camera's NED position (float64) is the render origin every frame, so all
 * three.js positions are small camera-relative float32 offsets (no jitter at 100+ km).
 */
import type * as THREE from 'three';

export class FloatingOrigin {
  n = 0;
  e = 0;
  d = 0;

  set(n: number, e: number, d: number): void {
    this.n = n;
    this.e = e;
    this.d = d;
  }

  /** three position of the NED point (n, e, d) relative to the origin. */
  place(n: number, e: number, d: number, out: THREE.Vector3): THREE.Vector3 {
    return out.set(e - this.e, -(d - this.d), -(n - this.n));
  }
}
