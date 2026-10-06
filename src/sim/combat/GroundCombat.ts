/** Headless, deliberately fictional ground-target gameplay. No real weapon or explosive model. */
import { Vec3 } from '../math/vec3';
import { Quat } from '../math/quat';
import type { Terrain } from '../World';
import type { BombData } from '../data/weaponSchema';
import type { Station } from '../stores/Stores';
import type { AircraftEntity } from './Battlespace';
import { sweptBox, boxDistance } from './Missile';
import { GroundFire } from './GroundFire';
export { GameGroundProjectile } from './GroundFire';

export type GroundTargetKind = 'warehouse' | 'vehicle' | 'target' | 'aaa';
export interface GroundTargetSpec { kind: GroundTargetKind; north: number; east: number; name?: string; team?: number; heading?: number; }
const TARGETS: Record<GroundTargetKind, { name: string; half: [number, number, number]; health: number }> = {
  warehouse: { name: 'Warehouse', half: [15, 10, 6], health: 100 },
  vehicle: { name: 'Vehicle', half: [4, 2, 1.8], health: 55 },
  target: { name: 'Range target', half: [3, 3, 2.5], health: 35 },
  aaa: { name: 'Game air-defence truck', half: [4, 2.2, 2.5], health: 70 },
};
export const GROUND_GAME = {
  gravity: 9.81, releaseDownSpeed: 2, minimumClearance: 20, armDelay_s: 0.3, cooldown_s: 0.4,
  maxTargets: 64, maxBombs: 48, maxEvents: 512, predictionStep_s: 0.15, predictionSteps: 1200,
  terrainSample_m: 8, terrainSamples: 64,
} as const;

export class GroundTarget {
  readonly pos = new Vec3();
  readonly half: Vec3;
  readonly name: string;
  readonly team: number;
  readonly maxHealth: number;
  readonly heading: number;
  health: number;
  constructor(readonly id: number, readonly kind: GroundTargetKind, spec: GroundTargetSpec, groundHeight: number, readonly terrain: Terrain) {
    const profile = TARGETS[kind];
    this.half = Vec3.from(profile.half); this.name = spec.name ?? profile.name; this.team = spec.team ?? 1;
    this.maxHealth = this.health = profile.health;
    this.heading = spec.heading ?? (kind === 'aaa' ? Math.PI : 0);
    this.pos.set(spec.north, spec.east, -groundHeight - this.half.z);
  }
  get destroyed(): boolean { return this.health <= 0; }
  snapshot() { return { id: this.id, kind: this.kind, name: this.name, team: this.team, heading: this.heading, pos: this.pos.toArray(), half: this.half.toArray(), health: this.health, maxHealth: this.maxHealth, destroyed: this.destroyed }; }
}

export class GameBomb {
  readonly pos = new Vec3();
  readonly prevPos = new Vec3();
  readonly vel = new Vec3();
  readonly quat = new Quat();
  readonly prevQuat = new Quat();
  age = 0;
  dead = false;
  constructor(readonly id: number, readonly owner: AircraftEntity, readonly data: BombData, pos: Vec3, vel: Vec3) {
    this.pos.copy(pos); this.prevPos.copy(pos); this.vel.copy(vel);
    this.quat.copy(owner.curr.quat); this.prevQuat.copy(this.quat);
  }
  snapshot() { return { id: this.id, owner: this.owner.id, weapon: this.data.id, pos: this.pos.toArray(), vel: this.vel.toArray(), quat: [this.quat.w, this.quat.x, this.quat.y, this.quat.z], age: this.age, dead: this.dead }; }
}

export interface GroundHit { target: GroundTarget; fraction: number; pos: Vec3; }
export interface GroundRelease { ok: boolean; reason: string; bomb: GameBomb | null; }
export interface GroundImpactPrediction { pos: Vec3; time_s: number; steps: number; }
export interface GroundEvent {
  id: number; time: number;
  kind: 'release' | 'detonation' | 'hit' | 'destroyed' | 'expired' | 'release-rejected' | 'ground-fire' | 'air-hit';
  source: number; target: number | null; bomb: number | null; weapon: string;
  pos: [number, number, number]; damage: number; reason?: string;
  projectile?: number; module?: string;
}

export class GroundCombat {
  readonly targets: GroundTarget[] = [];
  readonly bombs: GameBomb[] = [];
  readonly events: GroundEvent[] = [];
  private readonly fire = new GroundFire();
  readonly projectiles = this.fire.projectiles;
  reason = '';
  time = 0;
  private nextTarget = 1_000_000;
  private nextBomb = 2_000_000;
  private nextEvent = 1;
  private readonly cooldownUntil = new Map<AircraftEntity, number>();
  private readonly kills = new Map<number, number>();

  reset(): void {
    this.targets.length = this.bombs.length = this.events.length = 0;
    this.cooldownUntil.clear(); this.kills.clear(); this.time = 0; this.reason = '';
    this.fire.reset();
    this.nextTarget = 1_000_000; this.nextBomb = 2_000_000; this.nextEvent = 1;
  }
  addTarget(spec: GroundTargetSpec, terrain: Terrain): GroundTarget {
    if (this.targets.length >= GROUND_GAME.maxTargets) throw new Error('Too many ground targets');
    if (!TARGETS[spec.kind] || !Number.isFinite(spec.north) || !Number.isFinite(spec.east)) throw new Error('Invalid ground-target specification');
    const height = terrain.heightAt(spec.north, spec.east);
    if (!Number.isFinite(height)) throw new Error('Ground-target terrain height must be finite');
    if (spec.heading !== undefined && !Number.isFinite(spec.heading)) throw new Error('Ground-target heading must be finite');
    const target = new GroundTarget(this.nextTarget++, spec.kind, spec, height, terrain);
    this.targets.push(target); return target;
  }
  killsFor(ownerId: number): number { return this.kills.get(ownerId) ?? 0; }
  incomingFire(owner: AircraftEntity): boolean { return this.fire.incomingFire(owner); }
  nextStation(owner: AircraftEntity): Station | null {
    return owner.ac.stores.stations.find((s) => s.bomb && !s.bay) ?? owner.ac.stores.stations.find((s) => s.bomb) ?? null;
  }

  private releaseCheck(owner: AircraftEntity, stationId: string | undefined, checkCooldown: boolean): { station: Station | null; reason: string } {
    const station = stationId === undefined ? this.nextStation(owner) : owner.ac.stores.stations.find((s) => s.id === stationId) ?? null;
    if (!owner.alive) return { station, reason: 'AIRCRAFT DISABLED' };
    if (owner.service?.active) return { station, reason: 'SERVICE ACTIVE' };
    if (!station) return { station, reason: stationId === undefined ? 'NO BOMBS' : 'INVALID STATION' };
    if (!station.bomb || station.bomb.kind !== 'bomb' || !station.types.includes(station.bomb.id)) return { station, reason: 'NO BOMB ON STATION' };
    if (!finiteVector(owner.curr.pos) || !finiteVector(owner.curr.vel) || !Number.isFinite(owner.curr.quat.norm()) || owner.curr.quat.norm() < 1e-8) return { station, reason: 'INVALID AIRCRAFT STATE' };
    const ground = owner.ac.world.terrain.heightAt(owner.curr.pos.x, owner.curr.pos.y), clearance = -owner.curr.pos.z - ground;
    if (owner.ac.wow > 0 || !Number.isFinite(clearance) || clearance < GROUND_GAME.minimumClearance) return { station, reason: 'RELEASE INHIBITED — LOW OR ON GROUND' };
    const mount = releaseState(owner, station).pos;
    const mountClearance = -mount.z - owner.ac.world.terrain.heightAt(mount.x, mount.y);
    if (!finiteVector(mount) || !Number.isFinite(mountClearance) || mountClearance < GROUND_GAME.minimumClearance) return { station, reason: 'RELEASE INHIBITED — STATION TOO LOW' };
    if (station.bay) {
      const bay = owner.ac.stores.bays.find((b) => b.id === station.bay);
      if (!bay || bay.want === 0 || bay.open < 0.99) return { station, reason: 'BAY NOT OPEN' };
      return { station, reason: 'INTERNAL BOMB RELEASE UNAVAILABLE' };
    }
    if (checkCooldown && (this.cooldownUntil.get(owner) ?? 0) > this.time + 1e-9) return { station, reason: 'BOMB RELEASE CYCLING' };
    if (checkCooldown && this.bombs.length >= GROUND_GAME.maxBombs) return { station, reason: 'BOMB LIMIT REACHED' };
    return { station, reason: '' };
  }

  release(owner: AircraftEntity, stationId?: string): GroundRelease {
    const check = this.releaseCheck(owner, stationId, true), station = check.station;
    if (check.reason || !station?.bomb) {
      this.reason = check.reason || 'NO BOMBS';
      this.emit('release-rejected', owner.id, station?.bomb?.id ?? 'none', owner.curr.pos, null, null, 0, this.reason);
      return { ok: false, reason: this.reason, bomb: null };
    }
    // Take the pre-release CG transform before mass changes. The rack's missile rail setting has no role here.
    const initial = releaseState(owner, station);
    if (!finiteVector(initial.pos) || !finiteVector(initial.vel)) { this.reason = 'INVALID RELEASE STATE'; return { ok: false, reason: this.reason, bomb: null }; }
    const data = owner.ac.stores.releaseBomb(station.id);
    if (!data) { this.reason = 'BOMB NO LONGER AVAILABLE'; return { ok: false, reason: this.reason, bomb: null }; }
    owner.ac.massModel.setStores(owner.ac.stores.masses);
    const bomb = new GameBomb(this.nextBomb++, owner, data, initial.pos, initial.vel);
    this.bombs.push(bomb); this.cooldownUntil.set(owner, this.time + GROUND_GAME.cooldown_s);
    this.reason = `${data.name} AWAY`;
    this.emit('release', owner.id, data.id, bomb.pos, null, bomb.id, 0);
    return { ok: true, reason: this.reason, bomb };
  }

  /** Bounded HUD preview. Uses the same falling integrator and terrain intersection as live bombs. */
  predictImpact(owner: AircraftEntity, stationId?: string): GroundImpactPrediction | null {
    const check = this.releaseCheck(owner, stationId, false), station = check.station;
    if (check.reason || !station?.bomb) return null;
    const { pos, vel } = releaseState(owner, station), previous = new Vec3();
    const data = station.bomb, terrain = owner.ac.world.terrain;
    let age = 0;
    for (let i = 0; i < GROUND_GAME.predictionSteps && age < data.fall.life_s; i++) {
      const dt = Math.min(GROUND_GAME.predictionStep_s, data.fall.life_s - age);
      previous.copy(pos); advanceFall(pos, vel, dt, data.fall.drag);
      if (!finiteVector(pos) || !finiteVector(vel)) return null;
      const hit = terrainContact(previous, pos, terrain);
      if (hit) return { pos: hit.pos, time_s: age + dt * hit.fraction, steps: i + 1 };
      age += dt;
    }
    return null;
  }

  step(dt: number, aircraft: readonly AircraftEntity[] = [], seed = 1): void {
    if (!Number.isFinite(dt) || dt <= 0) return;
    this.time += dt;
    for (const [owner, until] of this.cooldownUntil) if (until <= this.time) this.cooldownUntil.delete(owner);
    for (const bomb of this.bombs) {
      if (bomb.dead) continue;
      bomb.prevPos.copy(bomb.pos); bomb.prevQuat.copy(bomb.quat);
      const duration = Math.min(dt, Math.max(0, bomb.data.fall.life_s - bomb.age));
      advanceFall(bomb.pos, bomb.vel, duration, bomb.data.fall.drag);
      if (!finiteVector(bomb.pos) || !finiteVector(bomb.vel)) {
        bomb.dead = true; this.emit('expired', bomb.owner.id, bomb.data.id, bomb.prevPos, null, bomb.id, 0, 'INVALID STATE'); continue;
      }
      if (bomb.vel.lengthSq() > 1e-8) Quat.fromTo(new Vec3(1, 0, 0), bomb.vel.clone().normalize(), bomb.quat);
      const terrainHit = terrainContact(bomb.prevPos, bomb.pos, bomb.owner.ac.world.terrain);
      const boxHit = this.sweptHit(bomb.prevPos, bomb.pos, terrainHit?.fraction ?? 1);
      const direct = boxHit && (!terrainHit || boxHit.fraction < terrainHit.fraction) ? boxHit : null;
      const contact = direct ?? terrainHit;
      if (contact) {
        bomb.age += duration * contact.fraction; bomb.pos.copy(contact.pos); bomb.dead = true;
        const armed = bomb.age >= GROUND_GAME.armDelay_s;
        this.emit('detonation', bomb.owner.id, bomb.data.id, bomb.pos, direct?.target.id ?? null, bomb.id, 0, armed ? undefined : 'UNARMED IMPACT');
        if (armed) this.areaDamage(bomb, direct?.target ?? null);
      } else {
        bomb.age += duration;
        if (bomb.age >= bomb.data.fall.life_s) { bomb.dead = true; this.emit('expired', bomb.owner.id, bomb.data.id, bomb.pos, null, bomb.id, 0, 'LIFETIME'); }
      }
    }
    for (let i = this.bombs.length - 1; i >= 0; i--) if (this.bombs[i].dead) this.bombs.splice(i, 1);
    this.fire.step(dt, this.time, this.targets, aircraft, seed, (e) => {
      const event = this.emit(e.kind, e.source, 'game-aa', e.pos, e.target, null, e.damage);
      event.projectile = e.projectile; if (e.module) event.module = e.module;
    });
  }

  /** Read-only nearest segment/box hit; maxFraction lets Shell retain an earlier terrain/aircraft collision. */
  sweptHit(start: Vec3, end: Vec3, maxFraction = 1): GroundHit | null {
    if (!finiteVector(start) || !finiteVector(end) || !Number.isFinite(maxFraction) || maxFraction < 0) return null;
    let nearest: GroundHit | null = null, first = Math.min(maxFraction, 1);
    for (const target of this.targets) {
      if (target.destroyed) continue;
      const fraction = sweptBox(start, end, target.pos, target.half);
      if (fraction !== null && fraction <= first) { first = fraction; nearest = { target, fraction, pos: Vec3.lerp(start, end, fraction) }; }
    }
    return nearest;
  }

  resolveDamage(hit: GroundHit, owner: AircraftEntity, weaponId: string, damagePoints: number): boolean {
    return this.damageTarget(hit.target, owner, weaponId, hit.pos, damagePoints, null);
  }
  private damageTarget(target: GroundTarget, owner: AircraftEntity, weapon: string, pos: Vec3, points: number, bomb: number | null): boolean {
    if (!this.targets.includes(target) || target.destroyed || !Number.isFinite(points) || points <= 0 || !finiteVector(pos)) return false;
    const applied = Math.min(points, target.health); target.health = Math.max(0, target.health - applied);
    this.emit('hit', owner.id, weapon, pos, target.id, bomb, applied);
    if (target.destroyed) {
      if (target.team !== owner.team) this.kills.set(owner.id, this.killsFor(owner.id) + 1);
      this.emit('destroyed', owner.id, weapon, target.pos, target.id, bomb, applied);
    }
    return true;
  }
  private areaDamage(bomb: GameBomb, direct: GroundTarget | null = null): void {
    const radius = bomb.data.gameplay.hitRadius_m;
    for (const target of this.targets) {
      if (target.destroyed) continue;
      // A direct box contact is one full game hit, independent of a slope below its footprint. Handle it once.
      if (target === direct) { this.damageTarget(target, bomb.owner, bomb.data.id, bomb.pos, bomb.data.gameplay.damage, bomb.id); continue; }
      const distance = boxDistance(bomb.pos, target.pos, target.half);
      if (distance >= radius || !surfaceLineOfSight(bomb.owner.ac.world.terrain, bomb.pos, target.pos)) continue;
      const damage = bomb.data.gameplay.damage * Math.max(0, 1 - distance / radius);
      this.damageTarget(target, bomb.owner, bomb.data.id, bomb.pos, damage, bomb.id);
    }
  }
  private emit(kind: GroundEvent['kind'], source: number, weapon: string, pos: Vec3, target: number | null, bomb: number | null, damage: number, reason?: string): GroundEvent {
    const event: GroundEvent = { id: this.nextEvent++, time: this.time, kind, source, target, bomb, weapon, pos: finiteVector(pos) ? pos.toArray() : [0, 0, 0], damage, ...(reason ? { reason } : {}) };
    this.events.push(event);
    if (this.events.length > GROUND_GAME.maxEvents) this.events.splice(0, this.events.length - GROUND_GAME.maxEvents);
    return event;
  }
  snapshot() {
    return { time: this.time, targets: this.targets.map((t) => t.snapshot()), bombs: this.bombs.map((b) => b.snapshot()), projectiles: this.projectiles.map((p) => p.snapshot()), events: this.events.map((e) => ({ ...e, pos: [...e.pos] })), kills: Object.fromEntries(this.kills) };
  }
}

function releaseState(owner: AircraftEntity, station: Station): { pos: Vec3; vel: Vec3 } {
  const pos = owner.curr.quat.rotate(Vec3.sub(station.pos, owner.ac.massModel.cg)).add(owner.curr.pos);
  const vel = owner.curr.quat.rotate(owner.curr.vel).add(owner.curr.quat.rotate(new Vec3(0, 0, GROUND_GAME.releaseDownSpeed)));
  return { pos, vel };
}
/** Exact motion for this toy's constant gravity and linear game damping, independent of step size. */
function advanceFall(pos: Vec3, vel: Vec3, dt: number, drag: number): void {
  if (drag < 1e-8) {
    pos.addScaled(vel, dt); pos.z += 0.5 * GROUND_GAME.gravity * dt * dt; vel.z += GROUND_GAME.gravity * dt; return;
  }
  const decay = Math.exp(-drag * dt), travel = -Math.expm1(-drag * dt) / drag;
  pos.addScaled(vel, travel); pos.z += GROUND_GAME.gravity * (dt - travel) / drag;
  vel.scale(decay); vel.z += GROUND_GAME.gravity * travel;
}
function terrainContact(start: Vec3, end: Vec3, terrain: Terrain): { pos: Vec3; fraction: number } | null {
  const point = new Vec3();
  const clearance = (fraction: number) => { Vec3.lerp(start, end, fraction, point); return -point.z - terrain.heightAt(point.x, point.y); };
  if (clearance(0) <= 0) return { pos: start.clone(), fraction: 0 };
  const length = Vec3.sub(end, start).length();
  const samples = Math.min(GROUND_GAME.terrainSamples, Math.max(1, Math.ceil(length / GROUND_GAME.terrainSample_m)));
  let previous = 0;
  for (let i = 1; i <= samples; i++) {
    const fraction = i / samples;
    if (clearance(fraction) <= 0) {
      let lo = previous, hi = fraction;
      for (let n = 0; n < 12; n++) { const mid = (lo + hi) / 2; if (clearance(mid) <= 0) hi = mid; else lo = mid; }
      // Preserve the trajectory point: at a steep ridge, snapping z to the ridge top would teleport the impact.
      Vec3.lerp(start, end, hi, point);
      const surface = -terrain.heightAt(point.x, point.y);
      // Remove only intersection roundoff, so a ground-touching target receives a full direct game hit.
      if (Math.abs(point.z - surface) < 0.01) point.z = surface;
      return { pos: point.clone(), fraction: hi };
    }
    previous = fraction;
  }
  return null;
}
function surfaceLineOfSight(terrain: Terrain, from: Vec3, to: Vec3): boolean {
  const samples = Math.min(24, Math.max(2, Math.ceil(Vec3.sub(to, from).length() / 4)));
  for (let i = 1; i < samples; i++) {
    const t = i / samples, north = from.x + (to.x - from.x) * t, east = from.y + (to.y - from.y) * t;
    const height = -(from.z + (to.z - from.z) * t) + 0.25;
    if (height < terrain.heightAt(north, east)) return false;
  }
  return true;
}
function finiteVector(v: Vec3): boolean { return Number.isFinite(v.x) && Number.isFinite(v.y) && Number.isFinite(v.z); }
