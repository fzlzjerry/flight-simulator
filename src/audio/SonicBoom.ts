/**
 * Sonic booms: a supersonic aircraft drags a Mach cone (half-angle μ = asin(1/M), apex at the aircraft) through the air;
 * a listener hears the boom — the N-wave, two cracks — as the cone sweeps over it, i.e. when it passes from outside
 * the cone to inside it. The overpressure falls off as r^-3/4 and the two shocks spread apart with distance
 * (Δt ∝ r^1/4, ~0.1 s for a fighter at 1 km). A listener carried along with the aircraft (its cockpit, the chase
 * camera) rides inside the cone and hears nothing; the caller leaves that aircraft out.
 */
import { Vec3 } from '../sim/math/vec3';

export interface Boom { strength: number; spacing_s: number; distance: number }

export class SonicBoomDetector {
  private readonly inside = new Map<unknown, boolean>();
  private readonly r = new Vec3();

  /** `key` identifies the aircraft; returns the boom heard this frame, if the cone has just reached the listener */
  update(key: unknown, aircraft: Vec3, velocity: Vec3, speedOfSound: number, listener: Vec3): Boom | null {
    const speed = velocity.length(), mach = speed / Math.max(speedOfSound, 1);
    const r = Vec3.sub(listener, aircraft, this.r), d = r.length();
    if (mach <= 1.0 || d > 40000 || d < 1) { this.inside.set(key, false); return null; }
    // inside the cone: behind the aircraft within μ of its reversed flight path
    const behind = -r.dot(velocity) / (d * speed);
    const now = behind > Math.cos(Math.asin(1 / mach));
    const was = this.inside.get(key);
    this.inside.set(key, now);
    if (!now || was !== false) return null;
    return { strength: Math.min(1.5, 2 * (1000 / d) ** 0.75), spacing_s: 0.1 * (d / 1000) ** 0.25, distance: d };
  }

  forget(key: unknown): void { this.inside.delete(key); }
  clear(): void { this.inside.clear(); }
}
