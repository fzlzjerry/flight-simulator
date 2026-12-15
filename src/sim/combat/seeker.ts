import type { AircraftEntity } from './Battlespace';
import type { MissileOwner } from './Missile';
import { Vec3 } from '../math/vec3';
import type { MissileData } from '../data/weaponSchema';
import type { MissileProfile } from './tuning';
import { clamp } from '../units';
import { irToward, rcsToward } from './signature';
import { COMBAT } from './tuning';
import { irAtmosphericFactor, lineOfSight } from './Sensors';
import { opticalTransmission } from '../CloudVisibility';
import { DEG } from '../units';

export interface SeekerCandidate {
  aircraft: AircraftEntity;
  direction: Vec3;
  velocity: Vec3;
  range: number;
  signal: number;
  score: number;
}
export interface SeekerIllumination { origin: Vec3; direction: Vec3; halfAngle_deg: number; }

/** The game's illuminator footprint, tested independently of the projectile's own view. */
export function insideIllumination(owner: MissileOwner, position: Vec3, illumination: SeekerIllumination | null): boolean {
  if (!illumination) return false;
  const ray = Vec3.sub(position, illumination.origin), length = ray.length();
  return length > 0 && ray.dot(illumination.direction) / length >= Math.cos(illumination.halfAngle_deg * DEG)
    && lineOfSight(owner.ac, illumination.origin, position);
}

/** Detected game objects only. Team membership and the launcher's intended target never enter selection. */
export function seekerCandidates(w: MissileData, p: MissileProfile, owner: MissileOwner, aircraft: readonly AircraftEntity[], from: Vec3, nose: Vec3, view: Vec3, illumination: SeekerIllumination | null = null): SeekerCandidate[] {
  const result: SeekerCandidate[] = [];
  if (w.seekerType === 'sarh' && !illumination) return result;
  const maxRange = p.seekRange_m * (w.seekerType === 'ir' ? Math.sqrt(8) * 1.4 : 1.25);
  const gimbalCos = Math.cos(p.gimbal_deg * DEG), viewCos = Math.cos(p.fov_deg * DEG);
  for (const e of aircraft) {
    if (e === owner || !e.alive) continue;
    // Cheap scalar rejection keeps off-screen and distant objects allocation-free at the seeker cadence.
    const dx = e.curr.pos.x - from.x, dy = e.curr.pos.y - from.y, dz = e.curr.pos.z - from.z;
    const rangeSq = dx * dx + dy * dy + dz * dz;
    if (rangeSq > maxRange * maxRange) continue;
    const range = Math.sqrt(rangeSq), inverse = 1 / Math.max(range, 1);
    const dot = (view.x * dx + view.y * dy + view.z * dz) * inverse;
    if ((nose.x * dx + nose.y * dy + nose.z * dz) * inverse < gimbalCos || dot < viewCos) continue;
    if (w.seekerType === 'sarh' && !insideIllumination(owner, e.curr.pos, illumination)) continue;
    const direction = new Vec3(dx * inverse, dy * inverse, dz * inverse);
    const unjammed = seekerRange(w, p, e, from);
    let effectiveRange = unjammed;
    if (w.seekerType !== 'ir') {
      const aspectBody = e.curr.quat.rotateInverse(direction.clone().scale(-1));
      effectiveRange = e.defense.jammedRange(unjammed, {
        radarRange_m: p.seekRange_m,
        eccm: 1 + p.rejection * 2.5,
        targetRcs_m2: rcsToward(e.ac, aspectBody, 'x'),
        modeGain: 1.3,
        aspectBody,
      });
    }
    if (range > effectiveRange) continue;
    const velocity = e.curr.quat.rotate(e.curr.vel);
    if (w.seekerType !== 'ir' && direction.z > 0.04 && Math.abs(velocity.dot(direction)) < COMBAT.guidance.clutterSpeed_ms) continue;
    if (!lineOfSight(owner.ac, from, e.curr.pos)) continue;
    const signal = w.seekerType === 'ir' ? heatSignal(e, from) : radarSignal(e, from);
    // Bounded salience and screen alignment, intentionally a game choice rather than a receiver model.
    const alignment = clamp((dot - viewCos) / Math.max(1 - viewCos, 1e-6), 0, 1);
    const salience = 1 + clamp(Math.log2(1 + signal), 0, 3) * 0.25;
    const score = (0.6 + alignment) * salience / (1 + range / p.seekRange_m);
    result.push({ aircraft: e, direction, velocity, range, signal, score });
  }
  return result.sort((a, b) => b.score - a.score || a.aircraft.id - b.aircraft.id);
}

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
  if (w.seekerType === 'ir') {
    const cloudTx = opticalTransmission(target.ac.world, from, target.curr.pos, 'ir');
    if (cloudTx < 0.15) return 0;
    const los = Vec3.sub(target.curr.pos, from);
    const dist = Math.max(los.length(), 1);
    los.scale(1 / dist);
    const heat = clamp(heatSignal(target, from), 0.08, 8.0);
    const atmo = irAtmosphericFactor(from, target.curr.pos);
    // Warm terrain clutter degrades look-down IR contrast (FPA imaging rejects structured clutter better than legacy reticles)
    const lookDown = los.z > 0.05 ? clamp((los.z - 0.05) / 0.35, 0, 1) * clamp(1 - Math.max(-target.curr.pos.z, 0) / 4500, 0, 1) : 0;
    const background = 1 - lookDown * (p.imaging ? 0.12 : 0.28);
    // Solar glare cone: legacy seekers lose lock looking into the sun; dual-band FPA narrows the exclusion cone
    let sunFactor = 1;
    const sun = target.ac.world.sunDirection;
    if (sun && sun[2] < -0.02) {
      const sunDot = los.x * sun[0] + los.y * sun[1] + los.z * sun[2];
      const glareCos = Math.cos((p.imaging ? 4.5 : 12) * DEG);
      const blindCos = Math.cos((p.imaging ? 1.5 : 4.5) * DEG);
      if (sunDot > glareCos) {
        const skyClear = target.ac.world.clouds ? clamp(1 - target.ac.world.clouds.coverage * 0.7, 0.2, 1) : 1;
        if (!p.imaging && sunDot > blindCos && skyClear > 0.5) return 0;
        const t = clamp((sunDot - glareCos) / Math.max(1 - glareCos, 1e-6), 0, 1);
        sunFactor = 1 - t * skyClear * (p.imaging ? 0.55 : 0.85);
      }
    }
    return p.seekRange_m * Math.sqrt(heat * cloudTx) * atmo * background * sunFactor;
  }
  const direction = target.curr.quat.rotateInverse(Vec3.sub(from, target.curr.pos).normalize());
  // A bounded signature modifier for the game, rather than a target-independent sphere.
  const signature = rcsToward(target.ac, direction, 'x');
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
