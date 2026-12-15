/** Fictional game opposition: slow, visible burst projectiles and deliberately rough sampled aim. */
import { Vec3 } from '../math/vec3';
import type { Terrain } from '../World';
import type { AircraftEntity } from './Battlespace';
import { opticalTransmission } from '../CloudVisibility';
import type { GroundTarget } from './GroundCombat';
import { sweptBox } from './Missile';
import { seededSample } from './random';
import { RUNWAY, toRunwayFrame } from '../../world/runway';
import { DEG } from '../units';

/** Game pacing and readability settings only; not a named or measured air-defence system. */
export const GROUND_FIRE = {
  range_m: 2200, minRange_m: 100, halfAzimuth_deg: 110, minElevation_deg: 3, maxElevation_deg: 80,
  sample_s: 0.4, memory_s: 0.6, reaction_s: 1.6, burstRounds: 3, roundSpacing_s: 0.18, rest_s: 3,
  speed_ms: 450, life_s: 6, gravity: 5, damage: 0.1, lead_s: 0.6, maxProjectiles: 128, baseBuffer_m: 300,
  visibleWarning_m: 500,
} as const;

/**
 * The towed ZU-23-2 (the CAS mission's gun pits): optically laid, so slower to react, its 23 mm rounds leaving at
 * 970 m/s under full gravity, aimed ahead by the flight time over the range, short bursts from both barrels, a wider
 * spread than the radar-directed game AAA; it traverses all round.
 */
export const ZU23_FIRE = {
  ...GROUND_FIRE, range_m: 2000, halfAzimuth_deg: 180, maxElevation_deg: 85, reaction_s: 2.5, burstRounds: 5,
  roundSpacing_s: 0.09, rest_s: 2.2, speed_ms: 970, life_s: 4, gravity: 9.81, damage: 0.08, lead_s: 0, spread_m: 26,
} as const;
/** 96K6 Pantsir-S1 twin 2A38M 30 mm radar/EO autocannons covering the inner 4 km zone. */
export const PANTSIR_GUN_FIRE = {
  ...GROUND_FIRE, range_m: 4000, halfAzimuth_deg: 180, maxElevation_deg: 85, reaction_s: 1.2, burstRounds: 6,
  roundSpacing_s: 0.07, rest_s: 1.8, speed_ms: 960, life_s: 4.5, gravity: 9.81, damage: 0.14, lead_s: 0, spread_m: 14,
} as const;
type FireProfile = { readonly [K in keyof typeof GROUND_FIRE]: number } & { readonly spread_m?: number };
const profile = (target: GroundTarget): FireProfile => (
  target.kind === 'aaa-gun' ? ZU23_FIRE : target.kind === 'sam-pantsir' ? PANTSIR_GUN_FIRE : GROUND_FIRE
);

export interface GroundFireEvent {
  kind: 'ground-fire' | 'air-hit'; source: number; target: number; pos: Vec3; damage: number;
  projectile: number; module?: string; velocity?: [number, number, number];
}
/** Remote targets confirm this hit on their owning machine. */
export type GroundAirHit = (source: GroundTarget, target: AircraftEntity, weapon: string, pos: Vec3, part: string, dose: number) => void;
interface Observation { targetId: number; position: Vec3; velocity: Vec3; at: number; }
interface DefenderState {
  nextSample: number; sampleIndex: number; observation: Observation | null; acquiredAt: number;
  nextRound: number; nextBurst: number; remaining: number; shots: number;
}

export class GameGroundProjectile {
  readonly sourceId: number;
  readonly team: number;
  readonly pos = new Vec3();
  readonly prevPos = new Vec3();
  readonly vel = new Vec3();
  age = 0;
  dead = false;
  constructor(readonly id: number, readonly source: GroundTarget, readonly observedTargetId: number, pos: Vec3, velocity: Vec3) {
    this.sourceId = source.id; this.team = source.team;
    this.pos.copy(pos); this.prevPos.copy(pos); this.vel.copy(velocity);
  }
  snapshot() { return { id: this.id, sourceId: this.sourceId, team: this.team, pos: this.pos.toArray(), vel: this.vel.toArray(), age: this.age }; }
}

export class GroundFire {
  readonly projectiles: GameGroundProjectile[] = [];
  private readonly states = new Map<GroundTarget, DefenderState>();
  private nextProjectile = 3_000_000;

  reset(): void { this.projectiles.length = 0; this.states.clear(); this.nextProjectile = 3_000_000; }

  /** Current tracked aircraft id for an AAA unit (used by radar-directed Shilka RWR), or null. */
  trackedTargetId(target: GroundTarget): number | null {
    return this.states.get(target)?.observation?.targetId ?? null;
  }

  step(dt: number, time: number, targets: readonly GroundTarget[], aircraft: readonly AircraftEntity[], seed: number, emit: (event: GroundFireEvent) => void, hit?: GroundAirHit): void {
    for (const projectile of this.projectiles) this.advance(projectile, dt, aircraft, emit, hit);
    for (let i = this.projectiles.length - 1; i >= 0; i--) if (this.projectiles[i].dead) this.projectiles.splice(i, 1);
    for (const target of this.states.keys()) if (!targets.includes(target) || target.destroyed) this.states.delete(target);
    for (const target of targets) {
      if ((target.kind !== 'aaa' && target.kind !== 'aaa-gun' && target.kind !== 'sam-pantsir') || target.destroyed || protectedBase(target.pos)) continue;
      const P = profile(target);
      let state = this.states.get(target);
      if (!state) {
        state = { nextSample: time, sampleIndex: 0, observation: null, acquiredAt: time, nextRound: time, nextBurst: time, remaining: 0, shots: 0 };
        this.states.set(target, state);
      }
      const muzzle = this.muzzle(target);
      if (time + 1e-9 >= state.nextSample) {
        state.nextSample = time + P.sample_s; state.sampleIndex++;
        const previousId = state.observation?.targetId;
        state.observation = this.observe(target, muzzle, aircraft, time, seed, state.sampleIndex);
        if (state.observation?.targetId !== previousId || !state.observation) {
          state.acquiredAt = time; state.remaining = 0;
        }
        // the mount swings onto what it sees (the turret is laid at its own traverse rate, see GroundTarget.turn)
        const o = state.observation;
        target.aimWant = o ? Math.atan2(o.position.y - target.pos.y, o.position.x - target.pos.x) : null;
      }
      const observation = state.observation;
      if (!observation || time - observation.at > P.memory_s) { state.remaining = 0; continue; }
      if (time - state.acquiredAt + 1e-9 < P.reaction_s) continue;
      if (state.remaining === 0 && time + 1e-9 >= state.nextBurst) {
        state.remaining = P.burstRounds; state.nextRound = time;
        state.nextBurst = time + P.burstRounds * P.roundSpacing_s + P.rest_s;
      }
      if (!state.remaining || time + 1e-9 < state.nextRound) continue;
      state.remaining--; state.nextRound = time + P.roundSpacing_s;
      if (this.projectiles.length >= GROUND_FIRE.maxProjectiles) { state.remaining = 0; continue; }
      const n = ++state.shots;
      const jitter = (axis: string) => 2 * seededSample(seed, `ground-fire:${axis}`, target.id, observation.targetId, n) - 1;
      // A fixed game lead and a broad, repeatable patch around the last sample. No interception solver or live truth.
      const lead = P.lead_s > 0 ? P.lead_s : Vec3.sub(observation.position, muzzle).length() / P.speed_ms, spread = P.spread_m ?? 18;
      const aim = observation.position.clone().addScaled(observation.velocity, lead)
        .add(new Vec3(jitter('north') * spread, jitter('east') * spread, jitter('height') * spread * 0.55));
      const direction = Vec3.sub(aim, muzzle).normalize();
      if (!this.inArc(target, muzzle, aim) || !clearRay(target.terrain, muzzle, aim)) continue;
      const far = muzzle.clone().addScaled(direction, P.speed_ms * P.life_s);
      if (protectedSegment(muzzle, far) !== null) continue;
      const projectile = new GameGroundProjectile(this.nextProjectile++, target, observation.targetId, muzzle, direction.scale(P.speed_ms));
      this.projectiles.push(projectile);
      emit({ kind: 'ground-fire', source: target.id, target: observation.targetId, pos: muzzle.clone(), damage: 0, projectile: projectile.id, velocity: projectile.vel.toArray() });
    }
  }

  incomingFire(owner: AircraftEntity): boolean {
    if (!owner.alive || protectedBase(owner.curr.pos)) return false;
    const view = owner.sensors.lookDirection, velocity = owner.curr.quat.rotate(owner.curr.vel);
    return this.projectiles.some((p) => {
      if (p.dead) return false;
      const direction = Vec3.sub(p.pos, owner.curr.pos), range = direction.length();
      if (range > GROUND_FIRE.visibleWarning_m || range < 1) return false;
      direction.scale(1 / range);
      return direction.dot(view) > Math.cos(55 * DEG) && Vec3.sub(p.vel, velocity).dot(direction) < 0
        && clearRay(owner.ac.world.terrain, owner.curr.pos, p.pos) && opticalTransmission(owner.ac.world, owner.curr.pos, p.pos, 'visual') >= 0.35;
    });
  }

  private muzzle(target: GroundTarget): Vec3 { return target.pos.clone().add(new Vec3(0, 0, -target.half.z - 0.5)); }
  private inArc(target: GroundTarget, from: Vec3, to: Vec3): boolean {
    const P = profile(target), offset = Vec3.sub(to, from), range = offset.length();
    if (range < P.minRange_m || range > P.range_m) return false;
    const azimuth = Math.atan2(offset.y, offset.x) - target.heading;
    const az = Math.atan2(Math.sin(azimuth), Math.cos(azimuth));
    const elevation = Math.atan2(-offset.z, Math.hypot(offset.x, offset.y));
    return Math.abs(az) <= P.halfAzimuth_deg * DEG && elevation >= P.minElevation_deg * DEG && elevation <= P.maxElevation_deg * DEG;
  }
  private observe(source: GroundTarget, muzzle: Vec3, aircraft: readonly AircraftEntity[], time: number, seed: number, sample: number): Observation | null {
    let picked: AircraftEntity | null = null, nearest = Infinity;
    for (const target of aircraft) {
      if (!target.alive || target.team === source.team || target.ac.wow > 0 || target.service.active || protectedBase(target.curr.pos)) continue;
      if (!this.inArc(source, muzzle, target.curr.pos) || !clearRay(source.terrain, muzzle, target.curr.pos) || protectedSegment(muzzle, target.curr.pos) !== null) continue;
      // Optical AAA (ZU-23-2) is blinded by fog, storms, and cloud decks; radar-directed Shilka (`aaa`) penetrates weather.
      if (source.kind === 'aaa-gun' && opticalTransmission(target.ac.world, muzzle, target.curr.pos, 'visual') < 0.35) continue;
      const distance = Vec3.sub(target.curr.pos, muzzle).lengthSq();
      if (distance < nearest || distance === nearest && target.id < (picked?.id ?? Infinity)) { picked = target; nearest = distance; }
    }
    if (!picked) return null;
    const jitter = (axis: string) => 2 * seededSample(seed, `ground-observation:${axis}`, source.id, picked.id, sample) - 1;
    return { targetId: picked.id, position: picked.curr.pos.clone().add(new Vec3(jitter('n') * 6, jitter('e') * 6, jitter('d') * 3)), velocity: picked.curr.quat.rotate(picked.curr.vel), at: time };
  }

  private advance(projectile: GameGroundProjectile, dt: number, aircraft: readonly AircraftEntity[], emit: (event: GroundFireEvent) => void, claim?: GroundAirHit): void {
    if (projectile.dead) return;
    projectile.prevPos.copy(projectile.pos);
    const P = profile(projectile.source);
    const duration = Math.min(dt, Math.max(0, P.life_s - projectile.age));
    projectile.pos.addScaled(projectile.vel, duration); projectile.pos.z += 0.5 * P.gravity * duration * duration;
    projectile.vel.z += P.gravity * duration; projectile.age += duration;
    if (!finite(projectile.pos) || !finite(projectile.vel)) { projectile.dead = true; return; }
    let first = terrainEntry(projectile.prevPos, projectile.pos, projectile.source.terrain) ?? Infinity;
    const baseEntry = protectedSegment(projectile.prevPos, projectile.pos);
    if (baseEntry !== null) first = Math.min(first, baseEntry);
    let hit: AircraftEntity | null = null, module: string | null = null;
    const travelled = Vec3.sub(projectile.pos, projectile.prevPos).length();
    for (const target of aircraft) {
      if (!target.alive || protectedBase(target.curr.pos)) continue;
      const reach = target.ac.data.geometry.length_m + target.ac.data.geometry.span_m + travelled + Vec3.sub(target.curr.pos, target.prev.pos).length();
      if (Vec3.sub(target.curr.pos, projectile.pos).lengthSq() > reach * reach) continue;
      const start = target.prev.quat.rotateInverse(Vec3.sub(projectile.prevPos, target.prev.pos)).add(target.ac.massModel.cg);
      const end = target.curr.quat.rotateInverse(Vec3.sub(projectile.pos, target.curr.pos)).add(target.ac.massModel.cg);
      for (const part of target.ac.damage.modules) {
        if (part.detached) continue;
        const fraction = sweptBox(start, end, part.pos, part.half);
        if (fraction !== null && fraction < first) { first = fraction; hit = target; module = part.id; }
      }
    }
    if (first !== Infinity) {
      projectile.pos.copy(Vec3.lerp(projectile.prevPos, projectile.pos, first)); projectile.dead = true;
      if (hit && module) {
        const part = hit.ac.damage.module(module), damage = P.damage / part.resistance;
        if (hit.driver) claim?.(projectile.source, hit, 'game-aa', projectile.pos, module, damage);
        else if (hit.ac.damage.hitModule(module, damage)) emit({ kind: 'air-hit', source: projectile.sourceId, target: hit.id, pos: projectile.pos.clone(), damage, projectile: projectile.id, module });
      }
    }
    if (projectile.age >= P.life_s) projectile.dead = true;
  }

  /** Replicas fly visible rounds only; no fire control or collision damage. */
  cosmeticStep(dt: number): void {
    for (const p of this.projectiles) {
      p.prevPos.copy(p.pos);
      const P = profile(p.source);
      p.pos.addScaled(p.vel, dt); p.pos.z += 0.5 * P.gravity * dt * dt; p.vel.z += P.gravity * dt; p.age += dt;
      if (p.age >= P.life_s || -p.pos.z <= p.source.terrain.heightAt(p.pos.x, p.pos.y)) p.dead = true;
    }
    for (let i = this.projectiles.length - 1; i >= 0; i--) if (this.projectiles[i].dead) this.projectiles.splice(i, 1);
  }
}

/** A generous game safe area around the runway, at every height; includes the service positions. */
export function protectedBase(position: Vec3): boolean {
  const [along, across] = toRunwayFrame(position.x, position.y), margin = GROUND_FIRE.baseBuffer_m;
  return along >= -margin && along <= RUNWAY.length + margin && Math.abs(across) <= RUNWAY.width / 2 + margin;
}
function protectedSegment(start: Vec3, end: Vec3): number | null {
  const a = toRunwayFrame(start.x, start.y), b = toRunwayFrame(end.x, end.y), margin = GROUND_FIRE.baseBuffer_m;
  return sweptBox(new Vec3(a[0], a[1], 0), new Vec3(b[0], b[1], 0), new Vec3(RUNWAY.length / 2, 0, 0), new Vec3(RUNWAY.length / 2 + margin, RUNWAY.width / 2 + margin, 1));
}
function clearRay(terrain: Terrain, from: Vec3, to: Vec3): boolean {
  const samples = Math.min(64, Math.max(2, Math.ceil(Vec3.sub(to, from).length() / 35)));
  for (let i = 1; i < samples; i++) {
    const t = i / samples, n = from.x + (to.x - from.x) * t, e = from.y + (to.y - from.y) * t;
    const height = -(from.z + (to.z - from.z) * t), surface = terrain.heightAt(n, e);
    if (!Number.isFinite(surface) || height <= surface) return false;
  }
  return true;
}
function terrainEntry(from: Vec3, to: Vec3, terrain: Terrain): number | null {
  const samples = Math.min(64, Math.max(1, Math.ceil(Vec3.sub(to, from).length() / 8)));
  const clearance = (t: number) => -(from.z + (to.z - from.z) * t) - terrain.heightAt(from.x + (to.x - from.x) * t, from.y + (to.y - from.y) * t);
  if (clearance(0) <= 0) return 0;
  for (let i = 1; i <= samples; i++) if (clearance(i / samples) <= 0) {
    let lo = (i - 1) / samples, hi = i / samples;
    for (let n = 0; n < 10; n++) { const middle = (lo + hi) / 2; if (clearance(middle) <= 0) hi = middle; else lo = middle; }
    return hi;
  }
  return null;
}
function finite(v: Vec3): boolean { return Number.isFinite(v.x) && Number.isFinite(v.y) && Number.isFinite(v.z); }
