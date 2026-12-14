/**
 * Headless ground-target gameplay: targets (buildings, vehicles, convoys, SAM vehicles), falling and guided air-to-ground
 * stores and the game air-defence fire. Guided stores (GPS to coordinates, laser while marked, anti-radiation on a
 * transmitting radar, TV locked at launch) fly with gravity, quadratic drag, an optional motor and lead-pursuit
 * steering limited by what their fins can pull. Game estimates; no explosive model.
 */
import { Vec3 } from '../math/vec3';
import { Quat } from '../math/quat';
import type { Terrain, World } from '../World';
import type { BombData } from '../data/weaponSchema';
import type { Station } from '../stores/Stores';
import type { AircraftEntity } from './Battlespace';
import { sweptBox, boxDistance } from './Missile';
import { GroundFire, type GroundAirHit } from './GroundFire';
import { isa } from '../atmosphere';
import { blastDamage, gunEffect, type Armour } from './blast';
import { Artillery } from './Artillery';
import { AirfieldStructures } from './AirfieldStructures';
export { GameGroundProjectile } from './GroundFire';

export type GroundTargetKind = 'warehouse' | 'vehicle' | 'target' | 'aaa' | 'sam-radar' | 'sam-telar' | 'sam-launcher' | 'sam-tor'
  | 'tank' | 'ifv' | 'apc' | 'spg' | 'mlrs' | 'aaa-gun' | 'truck-armoured' | 'bunker';
export interface GroundTargetSpec {
  kind: GroundTargetKind; north: number; east: number; name?: string; team?: number; heading?: number;
  /** which model of the kind (a tank: 't72b3', 't90am', 't80u'); the view's choice when absent */
  variant?: string;
  /** a howitzer's or rocket launcher's fire mission: the point (north, east) it shells */
  fireAt?: [number, number];
  /** a vehicle driving: waypoints (north, east, m) it follows from its start, at `speed_ms`, stopping at the last */
  route?: [number, number][]; speed_ms?: number;
}
const TARGETS: Record<GroundTargetKind, { name: string; half: [number, number, number]; health: number; armour: Armour }> = {
  // sizes of the vehicles and building drawn (half length along the heading, half width, half height of the hull):
  // a five-bay warehouse block 26 × 60 × 10.4 m, the Ural-4320, the ZSU-23-4 Shilka, the 9S18 Snow Drift, the 9A310
  // TELAR (and the launcher drawn as one), the 9A331 Tor, the T-72B3 / T-90AM / T-80U hull (without the gun), the BMP-2,
  // the BTR-82A, the 2S19 hull, the BM-21 on its Ural, the ZU-23-2 on its carriage, the KamAZ-63968, a command bunker.
  // Protection (see blast.ts): a search radar's array is soft whatever carries it.
  warehouse: { name: 'Warehouse', half: [13.1, 30, 5.2], health: 100, armour: 'structure' },
  vehicle: { name: 'Vehicle', half: [3.7, 1.5, 1.6], health: 55, armour: 'soft' },
  target: { name: 'Range target', half: [3, 3, 2.5], health: 35, armour: 'soft' },
  aaa: { name: 'Game air-defence truck', half: [3.25, 1.6, 1.3], health: 70, armour: 'light' },
  'sam-radar': { name: 'SAM search radar', half: [4.8, 1.65, 1.6], health: 60, armour: 'soft' },
  'sam-telar': { name: 'SAM TELAR', half: [4.75, 1.65, 1.9], health: 70, armour: 'light' },
  'sam-launcher': { name: 'SAM launcher', half: [4.75, 1.65, 1.9], health: 70, armour: 'light' },
  'sam-tor': { name: 'SAM launcher', half: [3.8, 1.7, 1.75], health: 65, armour: 'light' },
  tank: { name: 'Main battle tank', half: [3.45, 1.8, 1.15], health: 100, armour: 'heavy' },
  ifv: { name: 'Infantry fighting vehicle', half: [3.35, 1.6, 1.2], health: 80, armour: 'light' },
  apc: { name: 'Armoured personnel carrier', half: [3.8, 1.45, 1.2], health: 70, armour: 'light' },
  spg: { name: 'Self-propelled howitzer', half: [3.6, 1.7, 1.5], health: 90, armour: 'light' },
  mlrs: { name: 'Rocket launcher', half: [3.65, 1.25, 1.5], health: 55, armour: 'soft' },
  'aaa-gun': { name: 'Anti-aircraft gun', half: [2.3, 1.45, 0.75], health: 30, armour: 'soft' },
  'truck-armoured': { name: 'Armoured truck', half: [4.5, 1.25, 1.6], health: 60, armour: 'light' },
  bunker: { name: 'Command bunker', half: [5, 4, 1.4], health: 100, armour: 'hardened' },
};
export const targetArmour = (kind: GroundTargetKind): Armour => TARGETS[kind].armour;
/** turret traverse rates (rad/s): a T-72's ~24°/s to a T-90's ~40°/s, the BMP's and BTR's power traverse, the 2S19's
 * slow turret, the Shilka's 70°/s, the ZU-23 swung by hand */
const TRAVERSE: Partial<Record<GroundTargetKind, number>> = { tank: 0.55, ifv: 0.6, apc: 0.6, spg: 0.25, aaa: 1.2, 'aaa-gun': 1.5 };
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
  heading: number;
  health: number;
  /** velocity (NED, m/s): a convoy vehicle on its route */
  readonly vel = new Vec3();
  private readonly route: [number, number][];
  private leg = 0;
  private remoteEscaped = false;
  private readonly speed: number;
  /** for the view: a turret's / tracking antenna's bearing, a search antenna's rotation (rad), rounds on the rails */
  aim = 0;
  spin = 0;
  rounds = 0;
  /** its protection against blast, fragments and cannon fire */
  readonly armour: Armour;
  /** which model of its kind is drawn ('' when the view chooses) */
  readonly variant: string;
  /** its fire mission's aim point (artillery), or null */
  readonly fireAt: [number, number] | null;
  constructor(readonly id: number, readonly kind: GroundTargetKind, spec: GroundTargetSpec, groundHeight: number, readonly terrain: Terrain) {
    const profile = TARGETS[kind];
    this.armour = profile.armour; this.variant = spec.variant ?? ''; this.fireAt = spec.fireAt ?? null;
    this.half = Vec3.from(profile.half); this.name = spec.name ?? profile.name; this.team = spec.team ?? 1;
    this.maxHealth = this.health = profile.health;
    this.heading = spec.heading ?? (kind === 'aaa' ? Math.PI : 0);
    this.aim = this.heading; // a turret at rest faces over the bow
    this.pos.set(spec.north, spec.east, -groundHeight - this.half.z);
    this.route = spec.route ?? []; this.speed = spec.speed_ms ?? 0;
  }
  /** Immutable construction data, including the authored route and fire mission. */
  specification(): GroundTargetSpec {
    return { kind: this.kind, north: this.pos.x, east: this.pos.y, name: this.name, team: this.team, heading: this.heading,
      variant: this.variant, fireAt: this.fireAt ?? undefined, route: this.route, speed_ms: this.speed };
  }
  /** where the crew wants the turret (rad, true) — set by whoever engages (the AAA's fire control, the battery's fire
   * orders); null: a vehicle on the move scans about its bow, a halted one keeps it over the bow */
  aimWant: number | null = null;
  /** Lay the turret toward `aimWant` at the vehicle's traverse rate (the SAM parts are laid by their site). */
  turn(dt: number, time: number): void {
    const rate = TRAVERSE[this.kind];
    if (!rate || this.destroyed) return;
    const moving = this.speed > 0 && !this.arrived;
    const scan = this.kind === 'tank' ? 0.7 : 0.9;
    const want = this.aimWant ?? (moving && (this.kind === 'tank' || this.kind === 'ifv' || this.kind === 'apc') ? this.heading + scan * Math.sin(0.12 * time + this.id * 1.7) : this.heading);
    const d = Math.atan2(Math.sin(want - this.aim), Math.cos(want - this.aim)), step = rate * dt;
    this.aim += Math.abs(d) <= step ? d : Math.sign(d) * step;
  }
  /** it has driven its whole route (a convoy that got through) */
  get arrived(): boolean { return this.route.length > 0 && this.leg >= this.route.length; }
  get escaped(): boolean { return this.arrived || this.remoteEscaped; }
  get intercepted(): boolean { return this.destroyed && !this.escaped; }
  applyRemoteEscaped(value: boolean): void { this.remoteEscaped = this.remoteEscaped || value; }
  /** Drive along the route (terrain-following); destroyed or at the end, it stops. */
  drive(dt: number): void {
    this.vel.set(0, 0, 0);
    if (this.destroyed || this.speed <= 0 || this.leg >= this.route.length) return;
    const [n, e] = this.route[this.leg], dn = n - this.pos.x, de = e - this.pos.y, d = Math.hypot(dn, de), step = this.speed * dt;
    if (d <= step) { this.pos.x = n; this.pos.y = e; this.leg++; }
    else { this.pos.x += (dn / d) * step; this.pos.y += (de / d) * step; this.heading = Math.atan2(de, dn); this.vel.set((dn / d) * this.speed, (de / d) * this.speed, 0); }
    this.pos.z = -this.terrain.heightAt(this.pos.x, this.pos.y) - this.half.z;
  }
  get destroyed(): boolean { return this.health <= 0; }
  snapshot() { return { id: this.id, kind: this.kind, variant: this.variant, name: this.name, team: this.team, heading: this.heading, pos: this.pos.toArray(), half: this.half.toArray(), health: this.health, maxHealth: this.maxHealth, destroyed: this.destroyed, escaped: this.escaped, intercepted: this.intercepted }; }
}

export class GameBomb {
  /** a guided store's aim: the coordinates (GPS), the last emission heard (ARM), the target's last position (TV) */
  aim: Vec3 | null = null;
  /** the target a seeker holds (ARM, TV) */
  locked: GroundTarget | null = null;
  /** its seeker sees what it guides on (laser spot, emitter, target) */
  seeing = false;
  /** true when a GPS/INS or ARM store is flying through an active GNSS jamming bubble */
  gnssJammed = false;
  /** accumulated horizontal INS drift (m) during GNSS jamming or un-emitted ARM coasting */
  insDrift_m = 0;
  /** deterministic horizontal error vector (CEP bias + accumulated INS drift) applied to guidance aimpoint */
  readonly navOffset = new Vec3();
  /** deterministic unit drift direction for repeatable CEP & INS drift */
  readonly driftDir = new Vec3();
  motorLeft = 0;
  readonly pos = new Vec3();
  readonly prevPos = new Vec3();
  readonly vel = new Vec3();
  readonly quat = new Quat();
  readonly prevQuat = new Quat();
  age = 0;
  dead = false;
  /** flown by its owner, placed by the network on this machine */
  ghost = false;
  constructor(readonly id: number, readonly owner: AircraftEntity, readonly data: BombData, pos: Vec3, vel: Vec3) {
    this.pos.copy(pos); this.prevPos.copy(pos); this.vel.copy(vel);
    this.quat.copy(owner.curr.quat); this.prevQuat.copy(this.quat);
    const angle = ((id * 2.399963229728653) % (Math.PI * 2));
    this.driftDir.set(Math.cos(angle), Math.sin(angle), 0);
    const cep = data.guidance?.cep_m ?? 0;
    if (cep > 0) {
      // Deterministic radial CEP sample (~0.5..0.9 × CEP) so nominal strikes hit reliably while modelling finite weapon dispersion
      const frac = 0.5 + 0.4 * Math.abs(Math.sin(id * 12.9898));
      this.navOffset.copy(this.driftDir).scale(cep * frac);
    }
  }
  snapshot() { return { id: this.id, owner: this.owner.id, weapon: this.data.id, pos: this.pos.toArray(), vel: this.vel.toArray(), quat: [this.quat.w, this.quat.x, this.quat.y, this.quat.z], age: this.age, dead: this.dead, gnssJammed: this.gnssJammed, insDrift_m: this.insDrift_m }; }
}

export interface GroundHit { target: GroundTarget; fraction: number; pos: Vec3; }
export interface GroundRelease { ok: boolean; reason: string; bomb: GameBomb | null; }
export interface GroundImpactPrediction { pos: Vec3; time_s: number; steps: number; }
export interface GroundDamageOwner { id: number; team: number; ac: { world: World } }
export interface GroundBurstClaim {
  owner: number; ownerTeam: number; weapon: string; bomb: number; time: number;
  pos: [number, number, number]; direct: number | null;
}
export interface GroundGunClaim {
  owner: number; ownerTeam: number; weapon: string; time: number; pos: [number, number, number];
  target: number | null; building?: string; points: number; calibre: number;
}
export interface GroundEvent {
  id: number; time: number;
  kind: 'release' | 'detonation' | 'hit' | 'destroyed' | 'expired' | 'release-rejected' | 'ground-fire' | 'air-hit' | 'artillery';
  source: number; target: number | null; bomb: number | null; weapon: string;
  pos: [number, number, number]; damage: number; reason?: string;
  projectile?: number; module?: string;
  /** the ground war's own (a battery's round fired, bursting, hitting): no aircraft involved */
  artillery?: boolean;
  velocity?: [number, number, number];
  /** Injected from the owner: never relay it again. */
  net?: boolean;
}

class Designations extends Map<number, Vec3> {
  private readonly refreshed = new Map<number, number>();
  constructor(private readonly now: () => number) { super(); }
  override set(id: number, spot: Vec3): this { this.refreshed.set(id, this.now()); return super.set(id, spot); }
  override delete(id: number): boolean { this.refreshed.delete(id); return super.delete(id); }
  override clear(): void { this.refreshed.clear(); super.clear(); }
  expire(id: number): void {
    const refreshed = this.refreshed.get(id);
    if (refreshed !== undefined && this.now() - refreshed >= GroundCombat.DESIGNATION_TIMEOUT_S) this.delete(id);
  }
}

export class GroundCombat {
  static readonly DESIGNATION_TIMEOUT_S = 60;
  mode: 'authority' | 'replica' = 'authority';
  /** Incremented when the host rebuilds the mission; entity/event ids may start afresh. */
  generation = 0;
  claimBurst: ((c: GroundBurstClaim) => void) | null = null;
  claimGun: ((c: GroundGunClaim) => void) | null = null;
  claimAirHit: GroundAirHit | undefined;
  networkTime: () => number = () => this.time;
  allocateBomb: (() => number) | null = null;
  readonly targets: GroundTarget[] = [];
  readonly bombs: GameBomb[] = [];
  readonly events: GroundEvent[] = [];
  private readonly fire = new GroundFire();
  readonly projectiles = this.fire.projectiles;
  private readonly artillery = new Artillery();
  /** the battery's rounds in flight */
  readonly shells = this.artillery.shells;
  /** the airfields' buildings, damaged by any burst near them */
  readonly structures = new AirfieldStructures();
  reason = '';
  time = 0;
  private nextTarget = 1_000_000;
  private nextBomb = 2_000_000;
  private nextEvent = 1;
  private readonly cooldownUntil = new Map<AircraftEntity, number>();
  private readonly kills = new Map<number, number>();
  /** laser spots by designating aircraft id (a targeting pod marking a point) */
  readonly lasers = new Designations(() => this.time);
  /** is this ground target's radar transmitting now (set by the battlespace, which knows the SAM sites) */
  emitting: (target: GroundTarget) => boolean = () => false;
  /** is GNSS jammed at this world point (set by the battlespace from active SAM EW jammers) */
  gnssJammed: (pos: Vec3) => boolean = () => false;
  /** a store left its rail (the battlespace warns the SAM site an anti-radiation missile is aimed at) */
  onRelease: (bomb: GameBomb) => void = () => {};

  reset(): void {
    this.generation++;
    this.targets.length = this.bombs.length = this.events.length = 0;
    this.cooldownUntil.clear(); this.kills.clear(); this.lasers.clear(); this.time = 0; this.reason = '';
    this.fire.reset();
    this.artillery.reset();
    this.structures.reset();
    this.nextTarget = 1_000_000; this.nextBomb = 2_000_000;
    // Online mission resets retain event cursors in the views; offline reset starts a fresh encounter.
    if (!this.allocateBomb) this.nextEvent = 1;
  }
  addTarget(spec: GroundTargetSpec, terrain: Terrain, id?: number): GroundTarget {
    if (this.targets.length >= GROUND_GAME.maxTargets) throw new Error('Too many ground targets');
    if (!TARGETS[spec.kind] || !Number.isFinite(spec.north) || !Number.isFinite(spec.east)) throw new Error('Invalid ground-target specification');
    const height = terrain.heightAt(spec.north, spec.east);
    if (!Number.isFinite(height)) throw new Error('Ground-target terrain height must be finite');
    if (spec.heading !== undefined && !Number.isFinite(spec.heading)) throw new Error('Ground-target heading must be finite');
    const target = new GroundTarget(id ?? this.nextTarget++, spec.kind, spec, height, terrain);
    this.targets.push(target); return target;
  }
  killsFor(ownerId: number): number { return this.kills.get(ownerId) ?? 0; }
  incomingFire(owner: AircraftEntity): boolean { return this.fire.incomingFire(owner); }
  clearDesignation(ownerId: number): void { this.lasers.delete(ownerId); }
  designationFor(owner: AircraftEntity): Readonly<Vec3> | null {
    if (!owner.alive) this.clearDesignation(owner.id);
    else this.lasers.expire(owner.id);
    return this.lasers.get(owner.id) ?? null;
  }

  selectedBomb(owner: AircraftEntity, preferredType?: string): Readonly<Station> | null {
    return this.nextStation(owner, preferredType);
  }
  /** the next station with an air-to-ground store (of this type when given): external first */
  nextStation(owner: AircraftEntity, type?: string): Station | null {
    const ok = (s: Station) => !!s.bomb && (type === undefined || s.bomb.id === type);
    return owner.ac.stores.stations.find((s) => ok(s) && !s.bay) ?? owner.ac.stores.stations.find(ok) ?? null;
  }

  private releaseCheck(owner: AircraftEntity, stationId: string | undefined, checkCooldown: boolean, type?: string, target: GroundTarget | null = null): { station: Station | null; reason: string } {
    const station = stationId === undefined ? this.nextStation(owner, type) : owner.ac.stores.stations.find((s) => s.id === stationId) ?? null;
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
      // only guided stores are carried internally (a falling game bomb has no bay release)
      if (!station.bomb.guidance) return { station, reason: 'INTERNAL BOMB RELEASE UNAVAILABLE' };
    }
    const g = station.bomb.guidance;
    if (g) {
      const live = target && !target.destroyed ? target : null;
      if ((g.type === 'gps' || g.type === 'tv' || g.type === 'arm') && !live) return { station, reason: g.type === 'arm' ? 'SELECT A RADAR' : 'SELECT A TARGET' };
      if (g.type === 'arm' && live && !isRadar(live)) return { station, reason: 'NOT A RADAR' };
      if (g.type === 'tv' && live) {
        const rel = Vec3.sub(live.pos, owner.curr.pos), range = rel.length(), nose = owner.curr.quat.rotate(new Vec3(1, 0, 0));
        if (range > g.range_m) return { station, reason: 'OUT OF SEEKER RANGE' };
        if (rel.dot(nose) / Math.max(range, 1) < Math.cos(30 * Math.PI / 180) || !surfaceLineOfSight(owner.ac.world.terrain, owner.curr.pos, live.pos)) return { station, reason: 'NO SEEKER LOCK' };
      }
    }
    if (checkCooldown && (this.cooldownUntil.get(owner) ?? 0) > this.time + 1e-9) return { station, reason: 'BOMB RELEASE CYCLING' };
    if (checkCooldown && this.bombs.length >= GROUND_GAME.maxBombs) return { station, reason: 'BOMB LIMIT REACHED' };
    return { station, reason: '' };
  }

  release(owner: AircraftEntity, stationId?: string, type?: string, target: GroundTarget | null = null): GroundRelease {
    const check = this.releaseCheck(owner, stationId, true, type, target), station = check.station;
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
    const bomb = new GameBomb(this.allocateBomb?.() ?? this.nextBomb++, owner, data, initial.pos, initial.vel);
    if (data.guidance && target) { bomb.aim = target.pos.clone(); if (data.guidance.type === 'arm' || data.guidance.type === 'tv') bomb.locked = target; }
    // a missile leaves its rail ahead of the jet, its motor lit
    if (data.motor) { bomb.motorLeft = data.motor.duration_s; bomb.vel.add(owner.curr.quat.rotate(new Vec3(25, 0, -GROUND_GAME.releaseDownSpeed))); }
    this.bombs.push(bomb); this.cooldownUntil.set(owner, this.time + GROUND_GAME.cooldown_s);
    this.onRelease(bomb);
    this.reason = `${data.name} AWAY`;
    this.emit('release', owner.id, data.id, bomb.pos, null, bomb.id, 0);
    return { ok: true, reason: this.reason, bomb };
  }

  /** Bounded HUD preview. Uses the same falling integrator and terrain intersection as live bombs. */
  predictImpact(owner: AircraftEntity, stationId?: string, type?: string): GroundImpactPrediction | null {
    const check = this.releaseCheck(owner, stationId, false, type), station = check.station;
    if (check.reason || !station?.bomb || station.bomb.guidance) return null;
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
    for (const id of this.lasers.keys()) {
      if (aircraft.some((owner) => owner.id === id && !owner.alive)) this.clearDesignation(id);
      else this.lasers.expire(id);
    }
    for (const [owner, until] of this.cooldownUntil) if (until <= this.time) this.cooldownUntil.delete(owner);
    if (this.mode === 'authority') for (const t of this.targets) { t.drive(dt); t.turn(dt, this.time); }
    this.artillery.step(dt, this.time, this.mode === 'authority' ? this.targets : [], seed, {
      fired: (t, weapon, muzzle, shell) => {
        const event = this.emit('artillery', t.id, weapon, muzzle, null, null, 0);
        event.artillery = true; event.projectile = shell.id; event.velocity = shell.vel.toArray();
      },
      burst: (shell, at) => {
        if (this.mode === 'replica') return;
        this.emit('detonation', shell.source.id, shell.weapon, at, null, null, 0).artillery = true;
        this.structures.burst(at, shell.charge, 'blast-frag', this.time);
        const reach = 12 * Math.cbrt(shell.charge);
        for (const target of this.targets) {
          if (target.destroyed) continue;
          const distance = boxDistance(at, target.pos, target.half);
          if (distance >= reach || !surfaceLineOfSight(shell.source.terrain, at, target.pos)) continue;
          const share = blastDamage(distance, shell.charge, target.armour);
          if (share > 1e-3) this.shellDamage(target, shell.source.id, shell.weapon, at, share * target.maxHealth);
        }
      },
    });
    for (const bomb of this.bombs) {
      if (bomb.dead || bomb.ghost) continue;
      bomb.prevPos.copy(bomb.pos); bomb.prevQuat.copy(bomb.quat);
      const duration = Math.min(dt, Math.max(0, bomb.data.fall.life_s - bomb.age));
      if (bomb.data.guidance) this.guidedStep(bomb, duration);
      else advanceFall(bomb.pos, bomb.vel, duration, bomb.data.fall.drag);
      if (!finiteVector(bomb.pos) || !finiteVector(bomb.vel)) {
        bomb.dead = true; this.emit('expired', bomb.owner.id, bomb.data.id, bomb.prevPos, null, bomb.id, 0, 'INVALID STATE'); continue;
      }
      if (bomb.vel.lengthSq() > 1e-8) Quat.fromTo(new Vec3(1, 0, 0), bomb.vel.clone().normalize(), bomb.quat);
      const terrainHit = terrainContact(bomb.prevPos, bomb.pos, bomb.owner.ac.world.terrain);
      const boxHit = this.sweptHit(bomb.prevPos, bomb.pos, terrainHit?.fraction ?? 1);
      const direct = boxHit && (!terrainHit || boxHit.fraction < terrainHit.fraction) ? boxHit : null;
      // a guided store bursts beside what it guides on (a missile's proximity fuze; a bomb that passes within its radius)
      const near = !direct && bomb.aim && bomb.age >= GROUND_GAME.armDelay_s && Vec3.sub(bomb.pos, bomb.aim).length() < Math.min(6, bomb.data.gameplay.hitRadius_m * 0.4) ? { pos: bomb.pos.clone(), fraction: 1, target: null } : null;
      const contact = direct ?? terrainHit ?? near;
      if (contact) {
        bomb.age += duration * contact.fraction; bomb.pos.copy(contact.pos); bomb.dead = true;
        const armed = bomb.age >= GROUND_GAME.armDelay_s;
        this.emit('detonation', bomb.owner.id, bomb.data.id, bomb.pos, direct?.target.id ?? null, bomb.id, 0, armed ? undefined : 'UNARMED IMPACT');
        if (armed) {
          if (this.mode === 'replica') this.claimBurst?.({ owner: bomb.owner.id, ownerTeam: bomb.owner.team, weapon: bomb.data.id, bomb: bomb.id,
            time: this.networkTime(), pos: bomb.pos.toArray(), direct: direct?.target.id ?? null });
          else this.areaDamageAt(bomb.pos, bomb.data, bomb.owner, bomb.id, direct?.target ?? null);
        }
      } else {
        bomb.age += duration;
        if (bomb.age >= bomb.data.fall.life_s) { bomb.dead = true; this.emit('expired', bomb.owner.id, bomb.data.id, bomb.pos, null, bomb.id, 0, 'LIFETIME'); }
      }
    }
    for (let i = this.bombs.length - 1; i >= 0; i--) if (this.bombs[i].dead) this.bombs.splice(i, 1);
    if (this.mode === 'replica') { this.fire.cosmeticStep(dt); return; }
    this.fire.step(dt, this.time, this.targets, aircraft, seed, (e) => {
      const event = this.emit(e.kind, e.source, 'game-aa', e.pos, e.target, null, e.damage);
      event.projectile = e.projectile; event.velocity = e.velocity; if (e.module) event.module = e.module;
    }, this.claimAirHit);
  }

  /** One step of a guided store: gravity, quadratic drag, its motor, and steering toward what its guidance sees. */
  private guidedStep(bomb: GameBomb, dt: number): void {
    const data = bomb.data, g = data.guidance!, v = bomb.vel, speed = Math.max(v.length(), 1);
    const forward = v.clone().scale(1 / speed);
    const air = isa(Math.max(-bomb.pos.z, 0)), area = Math.PI * (data.diameter_m / 2) ** 2;
    const k = (0.5 * air.rho * storeCd(speed / air.a, data.shape === 'missile') * area) / data.mass_kg;
    const acc = new Vec3(0, 0, GROUND_GAME.gravity).addScaled(v, -k * speed);
    if (bomb.motorLeft > 0 && data.motor) { acc.addScaled(forward, data.motor.thrust_N / data.mass_kg); bomb.motorLeft -= dt; }
    // what the guidance aims at now
    const fov = Math.cos(((g.seekerFov_deg ?? 180) * Math.PI) / 180);
    const sees = (p: Vec3) => { const d = Vec3.sub(p, bomb.pos); const r = d.length(); return d.dot(forward) / Math.max(r, 1) >= fov && surfaceLineOfSight(bomb.owner.ac.world.terrain, bomb.pos, p); };
    let aim: Vec3 | null = null, targetVel: Vec3 | null = null;
    const jammed = (g.type === 'gps' || g.type === 'arm') && this.gnssJammed(bomb.pos);
    bomb.gnssJammed = jammed;
    if (g.type === 'gps') {
      if (jammed && g.insDrift_ms) {
        const step = g.insDrift_ms * dt;
        bomb.insDrift_m += step;
        bomb.navOffset.addScaled(bomb.driftDir, step);
      }
      aim = bomb.aim ? bomb.aim.clone().add(bomb.navOffset) : null;
    } else if (g.type === 'laser') {
      const spot = this.lasers.get(bomb.owner.id);
      aim = spot && sees(spot) ? spot.clone().add(bomb.navOffset) : null;
      if (spot && sees(spot)) bomb.aim = spot.clone();
    } else if (g.type === 'arm') {
      const t = bomb.locked;
      // hearing the radar updates the aim and nulls INS drift; silent, it flies on GPS/INS memory (drifting under GNSS jamming)
      if (t && !t.destroyed && this.emitting(t) && sees(t.pos)) {
        bomb.aim = t.pos.clone(); bomb.seeing = true; bomb.insDrift_m = 0;
      } else {
        bomb.seeing = false;
        if (g.insDrift_ms && (jammed || !bomb.seeing)) {
          const rate = jammed ? g.insDrift_ms : g.insDrift_ms * 0.15;
          const step = rate * dt;
          bomb.insDrift_m += step;
          bomb.navOffset.addScaled(bomb.driftDir, step);
        }
      }
      aim = bomb.aim ? (bomb.seeing ? bomb.aim : bomb.aim.clone().add(bomb.navOffset)) : null;
    } else if (g.type === 'tv') {
      const t = bomb.locked;
      if (t && !t.destroyed && sees(t.pos)) { bomb.aim = t.pos.clone(); targetVel = t.vel; }
      aim = bomb.aim;
    }
    bomb.seeing = aim !== null && (g.type !== 'arm' || bomb.seeing);
    if (aim && bomb.age >= GROUND_GAME.armDelay_s * 0.5) {
      // lead pursuit: steer the velocity toward where the target will be, against gravity's sag, within the fin limit
      const r = Vec3.sub(aim, bomb.pos);
      const horiz = Math.hypot(r.x, r.y);
      // a powered long-range store (HARM, Kh-31P) lofts: it steers for a point above the target that sinks onto it as it
      // closes, so the cruise is flown in thin air
      if (data.motor && g.range_m >= 40000) r.z -= Math.min(0.35 * Math.max(0, horiz - 8000), 12000);
      // Winged glide bombs (e.g. LS-6 L/D ~9, JDAM strakes L/D ~2.6) hold an optimal glide slope before terminal dive
      const altAbove = Math.max(0, r.z);
      if (!data.motor && g.glideRatio && g.glideRatio > 1.5 && horiz > altAbove * 0.75) {
        const idealDrop = horiz / g.glideRatio;
        if (altAbove > idealDrop * 1.05) r.z = idealDrop;
      }
      const range = r.length();
      const closing = Math.max(v.dot(r) / Math.max(range, 1), 50), tgo = range / closing;
      if (targetVel) r.addScaled(targetVel, tgo);
      const desired = r.normalize().scale(speed).sub(v).scale(g.pn / Math.max(tgo, 0.6));
      desired.addScaled(forward, -desired.dot(forward));
      const sag = new Vec3(0, 0, GROUND_GAME.gravity); sag.addScaled(forward, -sag.dot(forward));
      desired.sub(sag);
      const limit = Math.min(g.maxAccel_ms2 * (speed / g.refSpeed_ms) ** 2, g.maxAccel_ms2 * 1.5);
      const demand = desired.length();
      if (demand > limit) desired.scale(limit / demand);
      acc.add(desired);
      // Winged glide lift-to-drag: aerodynamic lift reduces net drag on winged glide stores and charges induced drag L / (L/D)
      if (!data.motor && g.glideRatio && g.glideRatio > 1.5) {
        const lift = desired.length();
        acc.addScaled(forward, -lift / (g.glideRatio * 1.8));
      }
    }
    bomb.vel.addScaled(acc, dt); bomb.pos.addScaled(bomb.vel, dt);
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

  /** a cannon round's hit: its nominal damage, scaled by what its calibre does to the target's armour */
  resolveDamage(hit: GroundHit, owner: GroundDamageOwner, weaponId: string, damagePoints: number, calibre_mm?: number): boolean {
    if (this.mode === 'replica') {
      this.claimGun?.({ owner: owner.id, ownerTeam: owner.team, weapon: weaponId, time: this.networkTime(), pos: hit.pos.toArray(), target: hit.target.id, points: damagePoints, calibre: calibre_mm ?? 20 });
      return false;
    }
    const points = calibre_mm === undefined ? damagePoints : damagePoints * gunEffect(hit.target.armour, calibre_mm);
    if (points <= 0) { this.emit('hit', owner.id, weaponId, hit.pos, hit.target.id, null, 0); return false; }
    return this.damageTarget(hit.target, owner, weaponId, hit.pos, points, null);
  }
  resolveStructureHit(pos: Vec3, owner: GroundDamageOwner, weapon: string, points: number, calibre: number): void {
    const building = this.structures.at(pos, 1);
    if (!building) return;
    if (this.mode === 'replica') this.claimGun?.({ owner: owner.id, ownerTeam: owner.team, weapon, points, calibre, building, pos: pos.toArray(), target: null, time: this.networkTime() });
    else this.structures.gunHit(building, points, calibre, this.time, { id: owner.id, team: owner.team, weapon });
  }
  private damageTarget(target: GroundTarget, owner: GroundDamageOwner, weapon: string, pos: Vec3, points: number, bomb: number | null): boolean {
    if (!this.targets.includes(target) || target.destroyed || !Number.isFinite(points) || points <= 0 || !finiteVector(pos)) return false;
    const applied = Math.min(points, target.health); target.health = Math.max(0, target.health - applied);
    this.emit('hit', owner.id, weapon, pos, target.id, bomb, applied);
    if (target.destroyed) {
      if (target.team !== owner.team) this.kills.set(owner.id, this.killsFor(owner.id) + 1);
      this.emit('destroyed', owner.id, weapon, target.pos, target.id, bomb, applied);
    }
    return true;
  }
  /** an artillery round's damage: no aircraft to credit, the events marked as the ground war's */
  private shellDamage(target: GroundTarget, source: number, weapon: string, pos: Vec3, points: number): void {
    if (!finiteVector(pos) || !Number.isFinite(points) || points <= 0) return;
    const applied = Math.min(points, target.health); target.health = Math.max(0, target.health - applied);
    this.emit('hit', source, weapon, pos, target.id, null, applied).artillery = true;
    if (target.destroyed) this.emit('destroyed', source, weapon, target.pos, target.id, null, applied).artillery = true;
  }
  areaDamageAt(pos: Vec3, data: BombData, owner: GroundDamageOwner, bombId: number, direct: GroundTarget | null = null): void {
    if (this.mode !== 'authority') return;
    const g = data.gameplay;
    if (g.charge_kg !== undefined) {
      // the explosive model (blast.ts): overpressure and fragments against each target's protection
      this.structures.burst(pos, g.charge_kg, g.warhead, this.time, { id: owner.id, team: owner.team, weapon: data.id });
      const reach = 12 * Math.cbrt(g.charge_kg);
      for (const target of this.targets) {
        if (target.destroyed) continue;
        const hit = target === direct, distance = hit ? 0 : boxDistance(pos, target.pos, target.half);
        if (!hit && (distance >= reach || !surfaceLineOfSight(owner.ac.world.terrain, pos, target.pos))) continue;
        const share = blastDamage(distance, g.charge_kg, target.armour, g.warhead, hit);
        if (share > 1e-3) this.damageTarget(target, owner, data.id, pos, share * target.maxHealth, bombId);
      }
      return;
    }
    const radius = data.gameplay.hitRadius_m;
    for (const target of this.targets) {
      if (target.destroyed) continue;
      // A direct box contact is one full game hit, independent of a slope below its footprint. Handle it once.
      if (target === direct) { this.damageTarget(target, owner, data.id, pos, data.gameplay.damage, bombId); continue; }
      const distance = boxDistance(pos, target.pos, target.half);
      if (distance >= radius || !surfaceLineOfSight(owner.ac.world.terrain, pos, target.pos)) continue;
      const damage = data.gameplay.damage * Math.max(0, 1 - distance / radius);
      this.damageTarget(target, owner, data.id, pos, damage, bombId);
    }
  }
  injectEvent(event: Omit<GroundEvent, 'id' | 'time'>): void {
    this.events.push({ ...event, id: this.nextEvent++, time: this.time, net: true });
    if (this.events.length > GROUND_GAME.maxEvents) this.events.shift();
  }
  applyKills(kills: [number, number][]): void { this.kills.clear(); for (const [id, n] of kills) this.kills.set(id, n); }
  killSnapshot(): [number, number][] { return [...this.kills]; }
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
/**
 * A guided store's zero-lift drag coefficient (on its body cross-section) against Mach: flat subsonic, the transonic
 * rise to a peak at M 1.1, then falling off supersonic (~M^-0.8). A winged missile's fins and wings put it above a
 * bomb's (HARM-class ~0.45 at M 2, a Mk 80-series body ~0.25 subsonic).
 */
export function storeCd(mach: number, missile: boolean): number {
  const sub = missile ? 0.35 : 0.25, peak = missile ? 0.75 : 0.5;
  if (mach <= 0.8) return sub;
  if (mach <= 1.1) return sub + ((peak - sub) * (mach - 0.8)) / 0.3;
  return peak * (1.1 / mach) ** 0.8;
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
/** a radar vehicle (what an anti-radiation missile can home on) */
export function isRadar(t: GroundTarget): boolean { return t.kind === 'sam-radar' || t.kind === 'sam-telar' || t.kind === 'sam-tor'; }
