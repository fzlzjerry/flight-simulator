import type { AircraftEntity } from './Battlespace';
import { Vec3 } from '../math/vec3';
import type { MissileData } from '../data/weaponSchema';
import type { MissileProfile } from './tuning';
import { clamp } from '../units';
import { irToward, rcsToward } from './signature';
import { COMBAT } from './tuning';

/** A game sensor signal, shared by acquisition and decoy competition. */
export function heatSignal(target: AircraftEntity, from: Vec3): number {
  const direction = target.curr.quat.rotateInverse(Vec3.sub(from, target.curr.pos).normalize());
  // engine damage is in the signature itself (per engine: one engine lost halves a twin's plume, not nothing)
  let fire = 0;
  for (const m of target.ac.damage.modules) fire = Math.max(fire, m.fire);
  return Math.max(0.08, irToward(target.ac, direction) + fire * 2);
}

/**
 * A target's radar return in decoy units: its RCS toward `from` over the reference (combat.json
 * countermeasures.radarReference_m2, 25 m²: a chaff cloud's signal 4 is 100 m², a towed decoy's 16 is 400 m²). The
 * same cloud that barely covers a Flanker swamps a stealth fighter's return.
 */
export function radarSignal(target: AircraftEntity, from: Vec3): number {
  const direction = target.curr.quat.rotateInverse(Vec3.sub(from, target.curr.pos).normalize());
  return rcsToward(target.ac, direction) / COMBAT.countermeasures.radarReference_m2;
}

export function seekerRange(w: MissileData, p: MissileProfile, target: AircraftEntity, from: Vec3): number {
  if (w.seekerType === 'ir') return p.seekRange_m * Math.sqrt(clamp(heatSignal(target, from), 0.08, 2.5));
  const direction = target.curr.quat.rotateInverse(Vec3.sub(from, target.curr.pos).normalize());
  // A bounded signature modifier for the game, rather than a target-independent sphere.
  const signature = rcsToward(target.ac, direction);
  return p.seekRange_m * clamp((Math.log10(Math.max(signature, 0.0001)) + 4.5) / 5, 0.18, 1.25);
}

/** Rotate one unit vector toward another without instantaneous gimbal jumps. */
export function slewDirection(current: Vec3, desired: Vec3, maxAngle: number, out = current): Vec3 {
  const dot = clamp(current.dot(desired), -1, 1);
  const angle = Math.acos(dot);
  if (angle <= maxAngle || angle < 1e-7) return out.copy(desired);
  const t = maxAngle / angle;
  if (dot < -0.9999) {
    const tangent = new Vec3(0, 0, 1).cross(current).normalize();
    if (tangent.lengthSq() < 0.1) tangent.set(1, 0, 0);
    return out.copy(current).scale(Math.cos(maxAngle)).addScaled(tangent, Math.sin(maxAngle)).normalize();
  }
  const sin = Math.sin(angle);
  return out.copy(current).scale(Math.sin((1 - t) * angle) / sin).addScaled(desired, Math.sin(t * angle) / sin).normalize();
}
