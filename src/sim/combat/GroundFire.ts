/** Fictional game opposition: slow, visible burst projectiles and deliberately rough sampled aim. */
import { Vec3 } from '../math/vec3';
import type { Terrain } from '../World';
import type { AircraftEntity } from './Battlespace';
import { cloudTransmission } from '../CloudVisibility';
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

export interface GroundFireEvent {
  kind: 'ground-fire' | 'air-hit'; source: number; target: number; pos: Vec3; damage: number;
  projectile: number; module?: string;
}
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

  step(dt: number, time: number, targets: readonly GroundTarget[], aircraft: readonly AircraftEntity[], seed: number, emit: (event: GroundFireEvent) => void): void {
    for (const projectile of this.projectiles) this.advance(projectile, dt, aircraft, emit);
    for (let i = this.projectiles.length - 1; i >= 0; i--) if (this.projectiles[i].dead) this.projectiles.splice(i, 1);
    for (const target of this.states.keys()) if (!targets.includes(target) || target.destroyed) this.states.delete(target);
    for (const target of targets) {
      if (target.kind !== 'aaa' || target.destroyed || protectedBase(target.pos)) continue;
      let state = this.states.get(target);
      if (!state) {
        state = { nextSample: time, sampleIndex: 0, observation: null, acquiredAt: time, nextRound: time, nextBurst: time, remaining: 0, shots: 0 };
        this.states.set(target, state);
      }
      const muzzle = this.muzzle(target);
      if (time + 1e-9 >= state.nextSample) {
        state.nextSample = time + GROUND_FIRE.sample_s; state.sampleIndex++;
        const previousId = state.observation?.targetId;
        state.observation = this.observe(target, muzzle, aircraft, time, seed, state.sampleIndex);
        if (state.observation?.targetId !== previousId || !state.observation) {
          state.acquiredAt = time; state.remaining = 0;
        }
      }
      const observation = state.observation;
      if (!observation || time - observation.at > GROUND_FIRE.memory_s) { state.remaining = 0; continue; }
      if (time - state.acquiredAt + 1e-9 < GROUND_FIRE.reaction_s) continue;
      if (state.remaining === 0 && time + 1e-9 >= state.nextBurst) {
        state.remaining = GROUND_FIRE.burstRounds; state.nextRound = time;
        state.nextBurst = time + GROUND_FIRE.burstRounds * GROUND_FIRE.roundSpacing_s + GROUND_FIRE.rest_s;
      }
      if (!state.remaining || time + 1e-9 < state.nextRound) continue;
      state.remaining--; state.nextRound = time + GROUND_FIRE.roundSpacing_s;
      if (this.projectiles.length >= GROUND_FIRE.maxProjectiles) { state.remaining = 0; continue; }
      const n = ++state.shots;
      const jitter = (axis: string) => 2 * seededSample(seed, `ground-fire:${axis}`, target.id, observation.targetId, n) - 1;
      // A fixed game lead and a broad, repeatable patch around the last sample. No interception solver or live truth.
      const aim = observation.position.clone().addScaled(observation.velocity, GROUND_FIRE.lead_s)
        .add(new Vec3(jitter('north') * 18, jitter('east') * 18, jitter('height') * 10));
      const direction = Vec3.sub(aim, muzzle).normalize();
      if (!this.inArc(target, muzzle, aim) || !clearRay(target.terrain, muzzle, aim)) continue;
      const far = muzzle.clone().addScaled(direction, GROUND_FIRE.speed_ms * GROUND_FIRE.life_s);
      if (protectedSegment(muzzle, far) !== null) continue;
      const projectile = new GameGroundProjectile(this.nextProjectile++, target, observation.targetId, muzzle, direction.scale(GROUND_FIRE.speed_ms));
      this.projectiles.push(projectile);
      emit({ kind: 'ground-fire', source: target.id, target: observation.targetId, pos: muzzle.clone(), damage: 0, projectile: projectile.id });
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
        && clearRay(owner.ac.world.terrain, owner.curr.pos, p.pos) && cloudTransmission(owner.ac.world.clouds, owner.curr.pos, p.pos) >= 0.35;
    });
  }

  private muzzle(target: GroundTarget): Vec3 { return target.pos.clone().add(new Vec3(0, 0, -target.half.z - 0.5)); }
  private inArc(target: GroundTarget, from: Vec3, to: Vec3): boolean {
    const offset = Vec3.sub(to, from), range = offset.length();
    if (range < GROUND_FIRE.minRange_m || range > GROUND_FIRE.range_m) return false;
    const azimuth = Math.atan2(offset.y, offset.x) - target.heading;
    const az = Math.atan2(Math.sin(azimuth), Math.cos(azimuth));
    const elevation = Math.atan2(-offset.z, Math.hypot(offset.x, offset.y));
    return Math.abs(az) <= GROUND_FIRE.halfAzimuth_deg * DEG && elevation >= GROUND_FIRE.minElevation_deg * DEG && elevation <= GROUND_FIRE.maxElevation_deg * DEG;
  }
  private observe(source: GroundTarget, muzzle: Vec3, aircraft: readonly AircraftEntity[], time: number, seed: number, sample: number): Observation | null {
    let picked: AircraftEntity | null = null, nearest = Infinity;
    for (const target of aircraft) {
      if (!target.alive || target.team === source.team || target.ac.wow > 0 || target.service.active || protectedBase(target.curr.pos)) continue;
      if (!this.inArc(source, muzzle, target.curr.pos) || !clearRay(source.terrain, muzzle, target.curr.pos) || protectedSegment(muzzle, target.curr.pos) !== null) continue;
      const distance = Vec3.sub(target.curr.pos, muzzle).lengthSq();
      if (distance < nearest || distance === nearest && target.id < (picked?.id ?? Infinity)) { picked = target; nearest = distance; }
    }
    if (!picked) return null;
    const jitter = (axis: string) => 2 * seededSample(seed, `ground-observation:${axis}`, source.id, picked.id, sample) - 1;
    return { targetId: picked.id, position: picked.curr.pos.clone().add(new Vec3(jitter('n') * 6, jitter('e') * 6, jitter('d') * 3)), velocity: picked.curr.quat.rotate(picked.curr.vel), at: time };
  }

  private advance(projectile: GameGroundProjectile, dt: number, aircraft: readonly AircraftEntity[], emit: (event: GroundFireEvent) => void): void {
    if (projectile.dead) return;
    projectile.prevPos.copy(projectile.pos);
    const duration = Math.min(dt, Math.max(0, GROUND_FIRE.life_s - projectile.age));
    projectile.pos.addScaled(projectile.vel, duration); projectile.pos.z += 0.5 * GROUND_FIRE.gravity * duration * duration;
    projectile.vel.z += GROUND_FIRE.gravity * duration; projectile.age += duration;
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
        const part = hit.ac.damage.module(module), damage = GROUND_FIRE.damage / part.resistance;
        if (hit.ac.damage.hitModule(module, damage)) emit({ kind: 'air-hit', source: projectile.sourceId, target: hit.id, pos: projectile.pos.clone(), damage, projectile: projectile.id, module });
      }
    }
    if (projectile.age >= GROUND_FIRE.life_s) projectile.dead = true;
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
