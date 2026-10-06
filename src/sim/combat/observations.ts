import { Vec3 } from '../math/vec3';
import { clamp, DEG } from '../units';
import { seededSample } from './random';

/** Subjective game settings, deliberately unrelated to production sensor accuracy. */
export const GAME_OBSERVATION_DEFAULTS = {
  noiseScale: 1, detectionUncertainty: 0.15, rwrError_deg: 3,
  rwrMemory_s: 1.2, datalinkMemory_s: 3, interferenceChance: 0.35,
};

/** Sample a bearing once per receiver update, never once per rendered frame. No range is implied. */
export function measureBearing(direction: Vec3, seed: number, receiverId: number, contactId: number, sampleIndex: number, errorDegrees = 3, domain = 'bearing'): Vec3 {
  const az = Math.atan2(direction.y, direction.x) + (seededSample(seed, `${domain}:az`, receiverId, contactId, sampleIndex) * 2 - 1) * errorDegrees * DEG;
  const el = clamp(Math.asin(clamp(-direction.z, -1, 1)) + (seededSample(seed, `${domain}:el`, receiverId, contactId, sampleIndex) * 2 - 1) * errorDegrees * DEG, -Math.PI / 2, Math.PI / 2);
  return new Vec3(Math.cos(el) * Math.cos(az), Math.cos(el) * Math.sin(az), -Math.sin(el));
}
