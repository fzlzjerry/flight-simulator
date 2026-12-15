/**
 * Headless ground-target gameplay: targets (buildings, vehicles, convoys, SAM vehicles), falling and guided air-to-ground
 * stores and the game air-defence fire. Guided stores (GPS to coordinates, laser while marked, anti-radiation on a
 * transmitting radar, TV locked at launch) fly with gravity, quadratic drag, an optional motor and lead-pursuit
 * steering limited by what their fins can pull. Game estimates; no explosive model.
 */
import { Vec3 } from '../math/vec3';
import { opticalTransmission } from '../CloudVisibility';
import { Quat } from '../math/quat';
import type { Terrain, World } from '../World';
import type { BombData, EquipmentData, MissileData } from '../data/weaponSchema';
import { stationMassKg, type JettisonedWeapon, type Station } from '../stores/Stores';
import { storeSpecWeaponId, type RackId } from '../stores/racks';
import type { AircraftEntity } from './Battlespace';
import { sweptBox, boxDistance } from './Missile';
import { GroundFire, type GroundAirHit } from './GroundFire';
import { isa } from '../atmosphere';
import { blastDamage, gunEffect, type Armour } from './blast';
import { Artillery } from './Artillery';
import { AirfieldStructures } from './AirfieldStructures';
import { seededSample } from './random';
export { GameGroundProjectile } from './GroundFire';

export type GroundTargetKind = 'warehouse' | 'vehicle' | 'target' | 'aaa' | 'sam-radar' | 'sam-telar' | 'sam-launcher' | 'sam-tor'
  | 'sam-s400-tel' | 'sam-s400-radar' | 'sam-s300-tel' | 'sam-patriot-tel' | 'sam-nebo' | 'sam-pantsir' | 'sam-manpads'
  | 'ship-ddg-us' | 'ship-ddg-cn' | 'ship-ffg-ru'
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
  'sam-s400-tel': { name: 'S-400 TEL', half: [6.6, 1.75, 1.9], health: 80, armour: 'light' },
  'sam-s400-radar': { name: '92N6E Grave Stone', half: [6.25, 2.2, 2.4], health: 65, armour: 'soft' },
  'sam-s300-tel': { name: 'S-300 TEL', half: [6.5, 1.75, 1.9], health: 80, armour: 'light' },
  'sam-patriot-tel': { name: 'Patriot TEL', half: [5.75, 1.65, 2.2], health: 75, armour: 'light' },
  'sam-nebo': { name: '55Zh6 Nebo VHF Radar', half: [9.0, 2.2, 4.5], health: 60, armour: 'soft' },
  'sam-pantsir': { name: '96K6 Pantsir-S1', half: [5.75, 1.6, 2.2], health: 70, armour: 'light' },
  'sam-manpads': { name: 'Igla-S MANPADS', half: [1.1, 0.8, 0.9], health: 20, armour: 'soft' },
  'ship-ddg-us': { name: 'Arleigh Burke DDG', half: [77.6, 10.9, 10], health: 420, armour: 'hardened' },
  'ship-ddg-cn': { name: 'Type 055 Renhai DDG', half: [90.0, 13.3, 11], health: 480, armour: 'hardened' },
  'ship-ffg-ru': { name: 'Admiral Gorshkov FFG', half: [67.5, 8.5, 9], health: 320, armour: 'hardened' },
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
const TRAVERSE: Partial<Record<GroundTargetKind, number>> = { tank: 0.55, ifv: 0.6, apc: 0.6, spg: 0.25, aaa: 1.2, 'aaa-gun': 1.5, 'sam-pantsir': 1.4 };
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
  private route: [number, number][];
  private leg = 0;
  private remoteEscaped = false;
  private speed: number;
  /** for the view: a turret's / tracking antenna's bearing, a search antenna's rotation (rad), rounds on the rails */
  aim = 0;
  spin = 0;
  rounds = 0;
  /** Naval warship damage control: fire intensity (0..1) and sinking progress (0..1) after fatal hull damage. */
  fireLevel = 0;
  sinking = 0;
  /** Warship CIWS point-defense ammunition bursts remaining and fire cooldown clock. */
  ciwsBursts = 24;
  ciwsCooldown = 0;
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
  /** Assign a tactical relocation route (used by mobile SAM shoot-and-scoot). */
  setRoute(waypoints: [number, number][], speed_ms: number): void {
    this.route = waypoints;
    this.leg = 0;
    this.speed = speed_ms;
  }
  /** it has driven its whole route (a convoy that got through) */
  get arrived(): boolean { return this.route.length > 0 && this.leg >= this.route.length; }
  get escaped(): boolean { return this.arrived || this.remoteEscaped; }
  get intercepted(): boolean { return this.destroyed && !this.escaped; }
  applyRemoteEscaped(value: boolean): void { this.remoteEscaped = this.remoteEscaped || value; }
  /** Drive along the route (terrain-following); destroyed or at the end, it stops. */
  drive(dt: number): void {
    this.vel.set(0, 0, 0);
    if (this.ciwsCooldown > 0) this.ciwsCooldown = Math.max(0, this.ciwsCooldown - dt);
    if (isShip(this)) {
      if (this.destroyed) {
        this.fireLevel = Math.min(1, this.fireLevel + dt * 0.25);
        this.sinking = Math.min(1, this.sinking + dt * 0.045);
        return;
      }
      if (this.health < this.maxHealth * 0.65) {
        // Damaged warship suffers hull fires & slow speed degradation
        this.fireLevel = Math.min(1, Math.max(this.fireLevel, 1 - this.health / (this.maxHealth * 0.65)));
      }
    }
    if (this.destroyed || this.speed <= 0 || this.leg >= this.route.length) return;
    const effSpeed = isShip(this) ? this.speed * (0.35 + 0.65 * (this.health / Math.max(1, this.maxHealth))) : this.speed;
    const [n, e] = this.route[this.leg], dn = n - this.pos.x, de = e - this.pos.y, d = Math.hypot(dn, de), step = effSpeed * dt;
    if (d <= step) { this.pos.x = n; this.pos.y = e; this.leg++; }
    else { this.pos.x += (dn / d) * step; this.pos.y += (de / d) * step; this.heading = Math.atan2(de, dn); this.vel.set((dn / d) * effSpeed, (de / d) * effSpeed, 0); }
    this.pos.z = -(isShip(this) ? Math.max(0, this.terrain.heightAt(this.pos.x, this.pos.y)) : this.terrain.heightAt(this.pos.x, this.pos.y)) - this.half.z;
  }
  get destroyed(): boolean { return this.health <= 0; }
  snapshot() { return { id: this.id, kind: this.kind, variant: this.variant, name: this.name, team: this.team, heading: this.heading, pos: this.pos.toArray(), half: this.half.toArray(), health: this.health, maxHealth: this.maxHealth, destroyed: this.destroyed, escaped: this.escaped, intercepted: this.intercepted }; }
}

/** A physically jettisoned external store (tank, bomb, missile or rack) falling and tumbling away from the wing. */
export class JettisonDebris {
  readonly pos = new Vec3();
  readonly prevPos = new Vec3();
  readonly vel = new Vec3();
  readonly quat = new Quat();
  readonly prevQuat = new Quat();
  readonly spin = new Vec3();
  age = 0;
  dead = false;
  readonly maxLife_s = 12;
  constructor(
    readonly id: number,
    readonly kind: JettisonedWeapon['kind'],
    readonly store: MissileData | BombData | EquipmentData | null,
    readonly rackId: RackId | null,
    pos: Vec3,
    vel: Vec3,
    quat: Quat,
    sideSign: number,
  ) {
    this.pos.copy(pos); this.prevPos.copy(pos); this.vel.copy(vel);
    this.quat.copy(quat); this.prevQuat.copy(quat);
    this.spin.set(sideSign * 1.4, -1.8, sideSign * 0.6);
  }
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
export type HarmMode = 'too' | 'pb' | 'sp';
export interface GroundReleaseOptions { harmMode?: HarmMode; rwrTarget?: GroundTarget | null; }
export interface GroundRelease { ok: boolean; reason: string; bomb: GameBomb | null; }
export interface GroundImpactPrediction { pos: Vec3; time_s: number; steps: number; }
export interface CcrpSolution {
  targetPos: Vec3;
  impactPos: Vec3;
  ttr_s: number;
  tof_s: number;
  releaseRange_m: number;
  range_m: number;
  azError_rad: number;
  inAutoWindow: boolean;
  loftCue_deg: number;
}
export interface GuidedLarSolution {
  weaponName: string;
  guidanceType: string;
  rMin_m: number;
  rMax_m: number;
  range_m: number;
  inLar: boolean;
}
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
  /** Falling jettisoned external stores (tanks, bombs, missiles, racks) for visual separation. */
  readonly debris: JettisonDebris[] = [];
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
  /** team affiliation of each active laser designator for friendly Buddy Lasing */
  readonly laserTeams = new Map<number, number>();
  /** is this ground target's radar transmitting now (set by the battlespace, which knows the SAM sites) */
  emitting: (target: GroundTarget) => boolean = () => false;
  /** is GNSS jammed at this world point (set by the battlespace from active SAM EW jammers) */
  gnssJammed: (pos: Vec3) => boolean = () => false;
  /** a store left its rail (the battlespace warns the SAM site an anti-radiation missile is aimed at) */
  onRelease: (bomb: GameBomb) => void = () => {};

  reset(): void {
    this.generation++;
    this.targets.length = this.bombs.length = this.debris.length = this.events.length = 0;
    this.cooldownUntil.clear(); this.kills.clear(); this.lasers.clear(); this.laserTeams.clear(); this.time = 0; this.reason = '';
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
  trackedTargetId(target: GroundTarget): number | null { return this.fire.trackedTargetId(target); }
  clearDesignation(ownerId: number): void { this.lasers.delete(ownerId); this.laserTeams.delete(ownerId); }
  setDesignation(owner: Pick<AircraftEntity, 'id' | 'team'>, spot: Vec3): void {
    this.lasers.set(owner.id, spot.clone());
    this.laserTeams.set(owner.id, owner.team);
  }
  designationFor(owner: AircraftEntity): Readonly<Vec3> | null {
    if (!owner.alive) this.clearDesignation(owner.id);
    else this.lasers.expire(owner.id);
    return this.lasers.get(owner.id) ?? null;
  }
  /** Own laser spot first, else any friendly team buddy-lase spot visible to the weapon. */
  private laserSpotFor(owner: AircraftEntity, sees: (p: Vec3) => boolean): Vec3 | null {
    const own = this.lasers.get(owner.id);
    if (own && sees(own)) return own;
    for (const [id, spot] of this.lasers) {
      if (id === owner.id) continue;
      if (this.laserTeams.get(id) === owner.team && sees(spot)) return spot;
    }
    return null;
  }

  /** Spawn a tumbling jettisoned external store departing downward/outward from its station. */
  addDebris(owner: AircraftEntity, item: JettisonedWeapon, cgBefore: Vec3): void {
    if (this.debris.length >= 24) this.debris.shift();
    const pos = owner.curr.quat.rotate(Vec3.sub(item.pos, cgBefore)).add(owner.curr.pos);
    const side = Math.sign(item.pos.y) || (this.nextBomb % 2 ? 1 : -1);
    const kick = owner.curr.quat.rotate(new Vec3(-1.5, side * 1.8, 3.6));
    const vel = owner.curr.quat.rotate(owner.curr.vel).add(kick);
    this.debris.push(new JettisonDebris(this.nextBomb++, item.kind, item.store, item.rackId, pos, vel, owner.curr.quat, side));
  }

  selectedBomb(owner: AircraftEntity, preferredType?: string): Readonly<Station> | null {
    return this.nextStation(owner, preferredType);
  }
  /** the next station with an air-to-ground store (of this type when given): external first, alternating L/R to preserve lateral CG */
  nextStation(owner: AircraftEntity, type?: string): Station | null {
    const stations = owner.ac.stores.stations;
    const ok = (s: Station) => !!s.bomb && (type === undefined || s.bomb.id === type);
    const external = stations.filter((s) => ok(s) && !s.bay);
    const pool = external.length ? external : stations.filter(ok);
    const first = pool[0] ?? null;
    if (!first) return null;
    const candidates = type !== undefined ? pool : pool.filter((s) => s.bomb!.id === first.bomb!.id);
    if (candidates.length <= 1) return first;
    let lateralMoment = 0;
    for (const s of stations) {
      const m = stationMassKg(s);
      if (m > 0) lateralMoment += m * s.pos.y;
    }
    const absMoment = Math.abs(lateralMoment);
    if (absMoment < 25) return candidates[0];
    let best = candidates[0], bestResidual = Infinity;
    for (const s of candidates) {
      const residual = Math.abs(lateralMoment - s.bomb!.mass_kg * s.pos.y);
      if (residual < bestResidual - 1e-4) { bestResidual = residual; best = s; }
    }
    return bestResidual < absMoment ? best : candidates[0];
  }

  private releaseCheck(
    owner: AircraftEntity,
    stationId: string | undefined,
    checkCooldown: boolean,
    type?: string,
    target: GroundTarget | null = null,
    options?: GroundReleaseOptions,
  ): { station: Station | null; reason: string; effectiveTarget: GroundTarget | null } {
    const station = stationId === undefined ? this.nextStation(owner, type) : owner.ac.stores.stations.find((s) => s.id === stationId) ?? null;
    if (!owner.alive) return { station, reason: 'AIRCRAFT DISABLED', effectiveTarget: target };
    if (owner.service?.active) return { station, reason: 'SERVICE ACTIVE', effectiveTarget: target };
    if (!station) return { station, reason: stationId === undefined ? 'NO BOMBS' : 'INVALID STATION', effectiveTarget: target };
    if (!station.bomb || station.bomb.kind !== 'bomb' || !station.types.some((t) => storeSpecWeaponId(t) === station.bomb!.id)) return { station, reason: 'NO BOMB ON STATION', effectiveTarget: target };
    if (!finiteVector(owner.curr.pos) || !finiteVector(owner.curr.vel) || !Number.isFinite(owner.curr.quat.norm()) || owner.curr.quat.norm() < 1e-8) return { station, reason: 'INVALID AIRCRAFT STATE', effectiveTarget: target };
    const ground = owner.ac.world.terrain.heightAt(owner.curr.pos.x, owner.curr.pos.y), clearance = -owner.curr.pos.z - ground;
    if (owner.ac.wow > 0 || !Number.isFinite(clearance) || clearance < GROUND_GAME.minimumClearance) return { station, reason: 'RELEASE INHIBITED — LOW OR ON GROUND', effectiveTarget: target };
    const mount = releaseState(owner, station).pos;
    const mountClearance = -mount.z - owner.ac.world.terrain.heightAt(mount.x, mount.y);
    if (!finiteVector(mount) || !Number.isFinite(mountClearance) || mountClearance < GROUND_GAME.minimumClearance) return { station, reason: 'RELEASE INHIBITED — STATION TOO LOW', effectiveTarget: target };
    if (station.bay) {
      const bay = owner.ac.stores.bays.find((b) => b.id === station.bay);
      if (!bay || bay.want === 0 || bay.open < 0.99) return { station, reason: 'BAY NOT OPEN', effectiveTarget: target };
      // only guided stores are carried internally (unguided bombs have no bay release)
      if (!station.bomb.guidance) return { station, reason: 'INTERNAL BOMB RELEASE UNAVAILABLE', effectiveTarget: target };
    }
    const g = station.bomb.guidance;
    let effectiveTarget = target;
    if (g) {
      if (g.type === 'arm') {
        const harmMode = options?.harmMode ?? 'pb';
        const candidate = harmMode === 'sp' ? (options?.rwrTarget ?? null) : target;
        const live = candidate && !candidate.destroyed ? candidate : null;
        if (harmMode === 'sp') {
          if (!live || !isRadar(live) || !this.emitting(live)) return { station, reason: 'NO RWR SAM THREAT', effectiveTarget: null };
        } else {
          if (!live) return { station, reason: 'SELECT A RADAR', effectiveTarget: null };
          if (!isRadar(live)) return { station, reason: 'NOT A RADAR', effectiveTarget: null };
          if (harmMode === 'too' && !this.emitting(live)) return { station, reason: 'RADAR SILENT (TOO)', effectiveTarget: live };
        }
        effectiveTarget = live;
      } else {
        const live = target && !target.destroyed ? target : null;
        const needsTarget = g.type === 'gps' || g.type === 'tv' || g.type === 'tri-mode' || g.type === 'antiship' || g.type === 'cruise';
        if (needsTarget && !live) return { station, reason: 'SELECT A TARGET', effectiveTarget: null };
        if (g.type === 'tv' && live) {
          const rel = Vec3.sub(live.pos, owner.curr.pos), range = rel.length(), nose = owner.curr.quat.rotate(new Vec3(1, 0, 0));
          if (range > g.range_m) return { station, reason: 'OUT OF SEEKER RANGE', effectiveTarget: live };
          if (rel.dot(nose) / Math.max(range, 1) < Math.cos(30 * Math.PI / 180)
            || !surfaceLineOfSight(owner.ac.world.terrain, owner.curr.pos, live.pos)
            || opticalTransmission(owner.ac.world, owner.curr.pos, live.pos, 'visual') < 0.35) return { station, reason: 'NO SEEKER LOCK', effectiveTarget: live };
        }
        effectiveTarget = live;
      }
    }
    if (checkCooldown && (this.cooldownUntil.get(owner) ?? 0) > this.time + 1e-9) return { station, reason: 'BOMB RELEASE CYCLING', effectiveTarget };
    if (checkCooldown && this.bombs.length >= GROUND_GAME.maxBombs) return { station, reason: 'BOMB LIMIT REACHED', effectiveTarget };
    return { station, reason: '', effectiveTarget };
  }

  release(
    owner: AircraftEntity,
    stationId?: string,
    type?: string,
    target: GroundTarget | null = null,
    options?: GroundReleaseOptions,
  ): GroundRelease {
    const check = this.releaseCheck(owner, stationId, true, type, target, options), station = check.station;
    if (check.reason || !station?.bomb) {
      this.reason = check.reason || 'NO BOMBS';
      this.emit('release-rejected', owner.id, station?.bomb?.id ?? 'none', owner.curr.pos, null, null, 0, this.reason);
      return { ok: false, reason: this.reason, bomb: null };
    }
    const resolvedTarget = check.effectiveTarget;
    // Take the pre-release CG transform before mass changes.
    const initial = releaseState(owner, station);
    if (!finiteVector(initial.pos) || !finiteVector(initial.vel)) { this.reason = 'INVALID RELEASE STATE'; return { ok: false, reason: this.reason, bomb: null }; }
    const data = owner.ac.stores.releaseBomb(station.id);
    if (!data) { this.reason = 'BOMB NO LONGER AVAILABLE'; return { ok: false, reason: this.reason, bomb: null }; }
    owner.ac.massModel.setStores(owner.ac.stores.masses);
    const bomb = new GameBomb(this.allocateBomb?.() ?? this.nextBomb++, owner, data, initial.pos, initial.vel);
    if (data.guidance && resolvedTarget) {
      bomb.aim = resolvedTarget.pos.clone();
      if (data.guidance.type === 'arm' || data.guidance.type === 'tv' || data.guidance.type === 'tri-mode' || data.guidance.type === 'antiship') bomb.locked = resolvedTarget;
    }
    // Powered missile or unguided rocket leaves along aircraft nose with its motor lit
    if (data.motor) {
      bomb.motorLeft = data.motor.duration_s;
      const forwardBoost = data.rocket ? 60 : 25;
      const spreadRad = data.salvo ? (data.salvo.spread_mrad ?? 8) * 1e-3 : 0;
      const dy = spreadRad ? Math.sin(bomb.id * 12.9898) * spreadRad * forwardBoost : 0;
      const dz = spreadRad ? Math.cos(bomb.id * 78.233) * spreadRad * forwardBoost : 0;
      bomb.vel.add(owner.curr.quat.rotate(new Vec3(forwardBoost, dy, -GROUND_GAME.releaseDownSpeed + dz)));
    }
    this.bombs.push(bomb);
    this.cooldownUntil.set(owner, this.time + (data.salvo?.cooldown_s ?? GROUND_GAME.cooldown_s));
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

  /**
   * Continuously Computed Release Point (CCRP) solution for unguided and unpowered guided bombs:
   * simulates ballistic throw to the target's elevation plane to compute release range, time-to-release,
   * azimuth steering error (ASL), auto-release window, and toss/loft pitch cue.
   */
  predictCcrp(owner: AircraftEntity, targetPos: Vec3, stationId?: string, type?: string): CcrpSolution | null {
    if (!owner.alive || owner.ac.wow > 0) return null;
    const station = stationId === undefined ? this.nextStation(owner, type) : owner.ac.stores.stations.find((s) => s.id === stationId) ?? null;
    if (!station?.bomb || station.bomb.motor) return null;
    const data = station.bomb;
    const { pos, vel } = releaseState(owner, station);
    if (!finiteVector(pos) || !finiteVector(vel)) return null;
    const startPos = pos.clone();
    const simPos = pos.clone(), simVel = vel.clone(), prev = new Vec3();
    let age = 0, hitPos: Vec3 | null = null, tof = 0;
    for (let i = 0; i < GROUND_GAME.predictionSteps && age < data.fall.life_s; i++) {
      const dt = Math.min(GROUND_GAME.predictionStep_s, data.fall.life_s - age);
      prev.copy(simPos);
      advanceFall(simPos, simVel, dt, data.fall.drag);
      if (!finiteVector(simPos) || !finiteVector(simVel)) return null;
      if (simPos.z >= targetPos.z) {
        const dz = simPos.z - prev.z;
        const frac = Math.abs(dz) > 1e-6 ? Math.max(0, Math.min(1, (targetPos.z - prev.z) / dz)) : 1;
        hitPos = Vec3.lerp(prev, simPos, frac);
        tof = age + dt * frac;
        break;
      }
      age += dt;
    }
    if (!hitPos) return null;
    const releaseRange_m = Math.hypot(hitPos.x - startPos.x, hitPos.y - startPos.y);
    const dn = targetPos.x - owner.curr.pos.x, de = targetPos.y - owner.curr.pos.y;
    const range_m = Math.hypot(dn, de);
    const velNed = owner.curr.quat.rotate(owner.curr.vel);
    const trackHdg = Math.hypot(velNed.x, velNed.y) > 5 ? Math.atan2(velNed.y, velNed.x) : owner.ac.obs.heading;
    const targetBrg = Math.atan2(de, dn);
    const azError_rad = Math.atan2(Math.sin(targetBrg - trackHdg), Math.cos(targetBrg - trackHdg));
    const dirN = range_m > 1 ? dn / range_m : Math.cos(trackHdg);
    const dirE = range_m > 1 ? de / range_m : Math.sin(trackHdg);
    const closing = Math.max(velNed.x * dirN + velNed.y * dirE, 30);
    const ttr_s = (range_m - releaseRange_m) / closing;
    const inAutoWindow = ttr_s >= -0.2 && ttr_s <= 0.25 && Math.abs(azError_rad) <= (8 * Math.PI) / 180;
    const loftCue_deg = range_m > releaseRange_m * 1.15 && range_m < releaseRange_m * 1.65 ? 25 : 0;
    return { targetPos: targetPos.clone(), impactPos: hitPos, ttr_s, tof_s: tof, releaseRange_m, range_m, azError_rad, inAutoWindow, loftCue_deg };
  }

  /** Guided air-to-ground Launch Acceptability Region (LAR) calculation for standoff bombs & missiles. */
  predictLar(owner: AircraftEntity, targetPos: Vec3, stationId?: string, type?: string): GuidedLarSolution | null {
    if (!owner.alive) return null;
    const station = stationId === undefined ? this.nextStation(owner, type) : owner.ac.stores.stations.find((s) => s.id === stationId) ?? null;
    const data = station?.bomb;
    const g = data?.guidance;
    if (!data || !g) return null;
    const alt = Math.max(0, owner.ac.obs.alt);
    const speed = Math.max(40, owner.ac.obs.V);
    const range_m = Vec3.sub(targetPos, owner.curr.pos).length();
    let rMax_m: number;
    let rMin_m: number;
    if (data.motor) {
      const altMult = Math.max(0.75, Math.min(1.3, 0.82 + alt / 22000));
      rMax_m = g.range_m * altMult;
      rMin_m = Math.min(2500, g.range_m * 0.08);
    } else {
      const altScale = Math.max(0.35, Math.min(1.3, alt / 9000));
      const spdScale = Math.max(0.6, Math.min(1.4, speed / 250));
      rMax_m = g.range_m * altScale * spdScale;
      rMin_m = Math.max(750, Math.min(rMax_m * 0.35, alt * 0.45));
    }
    return {
      weaponName: data.name,
      guidanceType: g.type,
      rMin_m,
      rMax_m,
      range_m,
      inLar: range_m >= rMin_m && range_m <= rMax_m,
    };
  }

  /** Air-to-ground strafing cannon CCIP terrain impact prediction along the aircraft bore line. */
  predictGunGroundImpact(owner: AircraftEntity): GroundImpactPrediction | null {
    const gun = owner.ac.stores.gun;
    if (!owner.alive || owner.ac.wow > 0 || !gun?.data || gun.rounds <= 0) return null;
    const data = gun.data;
    const pos = owner.curr.quat.rotate(Vec3.sub(gun.pos, owner.ac.massModel.cg)).add(owner.curr.pos);
    const vel = owner.curr.quat.rotate(new Vec3(data.muzzleVelocity_ms, 0, 0).add(owner.curr.vel));
    if (!finiteVector(pos) || !finiteVector(vel)) return null;
    const terrain = owner.ac.world.terrain;
    const prev = new Vec3();
    const radius = data.calibre_mm / 2000;
    const dragK = (0.5 * 1.15 * data.cd * Math.PI * radius * radius) / Math.max(data.projectileMass_kg, 0.05);
    const maxLife = 3.2;
    const dt = 0.08;
    let age = 0;
    for (let i = 0; i < 40 && age < maxLife; i++) {
      prev.copy(pos);
      const speed = vel.length();
      vel.scale(Math.max(0, 1 - dragK * speed * dt));
      vel.z += GROUND_GAME.gravity * dt;
      pos.addScaled(vel, dt);
      const hit = terrainContact(prev, pos, terrain);
      if (hit) return { pos: hit.pos, time_s: age + dt * hit.fraction, steps: i + 1 };
      age += dt;
    }
    return null;
  }

  step(dt: number, aircraft: readonly AircraftEntity[] = [], seed = 1): void {
    if (!Number.isFinite(dt) || dt <= 0) return;
    this.time += dt;
    for (const id of this.lasers.keys()) {
      const owner = aircraft.find((a) => a.id === id);
      if (owner) {
        if (!owner.alive) { this.clearDesignation(id); continue; }
        this.laserTeams.set(id, owner.team);
      }
      this.lasers.expire(id);
      if (!this.lasers.has(id)) this.laserTeams.delete(id);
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
      else if (bomb.data.motor) {
        // Unguided powered rocket: burns along instantaneous flight path, then coasts under gravity & drag
        if (bomb.motorLeft > 0) {
          const speed = Math.max(bomb.vel.length(), 1);
          const accel = (bomb.data.motor.thrust_N / Math.max(bomb.data.mass_kg / (bomb.data.salvo?.rounds ?? 1), 6)) * Math.min(duration, bomb.motorLeft);
          bomb.vel.addScaled(bomb.vel, accel / speed);
          bomb.motorLeft = Math.max(0, bomb.motorLeft - duration);
        }
        advanceFall(bomb.pos, bomb.vel, duration, bomb.data.fall.drag);
      } else advanceFall(bomb.pos, bomb.vel, duration, bomb.data.fall.drag);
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
    if (this.mode === 'authority') this.stepShipCiws(seed);
    for (const d of this.debris) {
      d.prevPos.copy(d.pos); d.prevQuat.copy(d.quat);
      advanceFall(d.pos, d.vel, dt, 0.08);
      // Simple tumble integration
      const wx = d.spin.x * dt * 0.5, wy = d.spin.y * dt * 0.5, wz = d.spin.z * dt * 0.5;
      const dq = new Quat(1, wx, wy, wz).normalize();
      Quat.multiply(d.quat, dq, d.quat).normalize();
      d.age += dt;
      if (d.age >= d.maxLife_s || -d.pos.z <= (aircraft[0]?.ac.world.terrain.heightAt(d.pos.x, d.pos.y) ?? 0)) d.dead = true;
    }
    for (let i = this.debris.length - 1; i >= 0; i--) if (this.debris[i].dead) this.debris.splice(i, 1);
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
    // AGM-65 TV gimbal tracks up to ±30° off-axis once locked (narrow 4° FOV is optical zoom, not gimbal limit)
    const gimbalDeg = g.type === 'tv' ? Math.max(g.seekerFov_deg ?? 30, 30) : (g.seekerFov_deg ?? 180);
    const fov = Math.cos((gimbalDeg * Math.PI) / 180);
    const sees = (p: Vec3) => {
      const d = Vec3.sub(p, bomb.pos);
      const r = d.length();
      if (d.dot(forward) / Math.max(r, 1) < fov || !surfaceLineOfSight(bomb.owner.ac.world.terrain, bomb.pos, p)) return false;
      if (g.type === 'laser') return opticalTransmission(bomb.owner.ac.world, bomb.pos, p, 'laser') >= 0.25;
      if (g.type === 'tv') return opticalTransmission(bomb.owner.ac.world, bomb.pos, p, 'visual') >= 0.35;
      return true;
    };
    let aim: Vec3 | null = null, targetVel: Vec3 | null = null;
    const jammed = (g.type === 'gps' || g.type === 'arm' || g.type === 'cruise') && this.gnssJammed(bomb.pos);
    bomb.gnssJammed = jammed;
    if (g.type === 'gps' || g.type === 'cruise') {
      if (jammed && g.insDrift_ms) {
        const step = g.insDrift_ms * dt;
        bomb.insDrift_m += step;
        bomb.navOffset.addScaled(bomb.driftDir, step);
      }
      aim = bomb.aim ? bomb.aim.clone().add(bomb.navOffset) : null;
    } else if (g.type === 'laser') {
      const spot = this.laserSpotFor(bomb.owner, sees);
      aim = spot ? spot.clone().add(bomb.navOffset) : null;
      if (spot) bomb.aim = spot.clone();
    } else if (g.type === 'tri-mode') {
      // Tri-mode (SDB II StormBreaker / LJDAM): prefers active laser spot (own or buddy-lased), else MMW radar / IIR tracking moving armor even through weather, else GPS/INS
      const spot = this.laserSpotFor(bomb.owner, sees);
      const t = bomb.locked;
      if (spot && opticalTransmission(bomb.owner.ac.world, bomb.pos, spot, 'laser') >= 0.25) {
        bomb.aim = spot.clone();
        aim = spot.clone();
      } else if (t && !t.destroyed && Vec3.sub(t.pos, bomb.pos).length() <= 14000 && surfaceLineOfSight(bomb.owner.ac.world.terrain, bomb.pos, t.pos)) {
        bomb.aim = t.pos.clone();
        targetVel = t.vel;
        aim = bomb.aim;
      } else {
        aim = bomb.aim ? bomb.aim.clone().add(bomb.navOffset) : null;
      }
    } else if (g.type === 'antiship') {
      const t = bomb.locked;
      if (t && !t.destroyed && Vec3.sub(t.pos, bomb.pos).length() <= 24000 && surfaceLineOfSight(bomb.owner.ac.world.terrain, bomb.pos, t.pos)) {
        bomb.aim = t.pos.clone();
        targetVel = t.vel;
      }
      aim = bomb.aim;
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
      if (g.type === 'cruise' || g.type === 'antiship') {
        // Low-altitude terrain-following cruise (JASSM/Kh-69) or sea-skimming anti-ship (Harpoon/JSM/Kh-31A/Kh-35U/YJ-83K)
        if (g.type === 'antiship') {
          if (horiz > 2600) {
            // Sea-skimming cruise phase: hug 18–25 m above sea level to stay beneath ship radar horizon
            const seaH = Math.max(0, bomb.owner.ac.world.terrain.heightAt(bomb.pos.x, bomb.pos.y));
            const skimZ = -(seaH + Math.min(25, g.cruiseAlt_m ?? 20));
            r.z = skimZ - bomb.pos.z;
          } else if (horiz > 1100) {
            // Terminal pop-up maneuver: climb sharply to ~115 m before diving onto ship superstructure/deck
            const seaH = Math.max(0, bomb.owner.ac.world.terrain.heightAt(bomb.pos.x, bomb.pos.y));
            const popupZ = -(seaH + 115);
            r.z = popupZ - bomb.pos.z;
          }
          // horiz <= 1100 m: terminal steep dive straight into ship hull/deck
        } else if (horiz > 4200) {
          const aheadN = bomb.pos.x + (r.x / Math.max(horiz, 1)) * 600;
          const aheadE = bomb.pos.y + (r.y / Math.max(horiz, 1)) * 600;
          const groundH = Math.max(
            bomb.owner.ac.world.terrain.heightAt(bomb.pos.x, bomb.pos.y),
            bomb.owner.ac.world.terrain.heightAt(aheadN, aheadE),
          );
          const cruiseZ = -(groundH + (g.cruiseAlt_m ?? 140));
          r.z = cruiseZ - bomb.pos.z;
        }
      } else if (data.motor && g.range_m >= 40000) {
        // a powered long-range ARM (HARM, AARGM-ER, Kh-31P, Kh-58UShK) lofts to cruise in thin air
        r.z -= Math.min(0.35 * Math.max(0, horiz - 8000), 12000);
      }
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

  /**
   * Naval warship CIWS point-defense (Phalanx / Type 1130 / Palash):
   * engages incoming hostile anti-ship, cruise, and anti-radiation missiles within 2.6 km.
   * Supersonic sea-skimmers (Kh-31A) have sharply lower per-burst intercept probability than subsonic missiles.
   */
  private stepShipCiws(seed: number): void {
    for (const ship of this.targets) {
      if (!isShip(ship) || ship.destroyed || ship.ciwsBursts <= 0 || ship.ciwsCooldown > 0) continue;
      let threat: GameBomb | null = null, bestRange = 2600;
      for (const b of this.bombs) {
        if (b.dead || b.owner.team === ship.team) continue;
        const gt = b.data.guidance?.type;
        if (gt !== 'antiship' && gt !== 'cruise' && gt !== 'arm' && gt !== 'tv') continue;
        const d = Vec3.sub(b.pos, ship.pos).length();
        if (d < bestRange && d > 180) { bestRange = d; threat = b; }
      }
      if (!threat) continue;
      ship.ciwsCooldown = 0.35;
      ship.ciwsBursts--;
      const dir = Vec3.sub(threat.pos, ship.pos).normalize();
      ship.aim = Math.atan2(dir.y, dir.x);
      this.emit('ground-fire', ship.id, 'ciws', ship.pos, null, threat.id, 0);
      // Intercept probability per 0.35s burst: subsonic ~22% near optimal range, Mach 2+ supersonic ~7%
      const speed = threat.vel.length();
      const speedFactor = speed > 550 ? 0.32 : speed > 360 ? 0.62 : 1.0;
      const rangeFactor = bestRange < 1500 ? 1.0 : 0.6;
      const shipMult = ship.kind === 'ship-ddg-cn' ? 1.15 : ship.kind === 'ship-ddg-us' ? 1.0 : 0.9;
      const pHit = Math.min(0.45, 0.22 * speedFactor * rangeFactor * shipMult);
      const roll = seededSample(seed, 'ciws', ship.id, threat.id, Math.floor(this.time * 4));
      if (roll < pHit) {
        threat.dead = true;
        this.emit('detonation', ship.id, threat.data.id, threat.pos, null, threat.id, 0, 'CIWS INTERCEPT');
      }
    }
    for (let i = this.bombs.length - 1; i >= 0; i--) if (this.bombs[i].dead) this.bombs.splice(i, 1);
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
    if (data.cluster) {
      const c = data.cluster;
      const warhead = c.antiArmor ? 'shaped' : 'blast-frag';
      this.structures.burst(pos, c.subCharge_kg * Math.min(c.submunitions, 8), warhead, this.time, { id: owner.id, team: owner.team, weapon: data.id });
      for (const target of this.targets) {
        if (target.destroyed) continue;
        const distance = boxDistance(pos, target.pos, target.half);
        if (distance > c.patternRadius_m || !surfaceLineOfSight(owner.ac.world.terrain, pos, target.pos)) continue;
        // Sensor-fuzed anti-armor skeets (CBU-105) lock onto vehicle IR/laser profiles within patternRadius_m; unguided cluster (RBK-500) falls off with radial distance
        const effDist = c.antiArmor ? 0 : distance * 0.18;
        const share = blastDamage(effDist, c.subCharge_kg, target.armour, warhead, c.antiArmor || distance < 4);
        const density = c.antiArmor ? 1.0 : Math.max(0.25, 1 - distance / c.patternRadius_m);
        if (share * density > 1e-3) this.damageTarget(target, owner, data.id, target.pos, Math.min(1, share * density) * target.maxHealth, bombId);
      }
      return;
    }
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
/** True for surface combatant warships (Arleigh Burke DDG, Type 055 DDG, Admiral Gorshkov FFG). */
export function isShip(t: GroundTarget): boolean {
  return t.kind === 'ship-ddg-us' || t.kind === 'ship-ddg-cn' || t.kind === 'ship-ffg-ru';
}
/** a radar vehicle or surface combatant warship (what an anti-radiation missile can home on) */
export function isRadar(t: GroundTarget): boolean {
  return t.kind === 'sam-radar' || t.kind === 'sam-telar' || t.kind === 'sam-tor'
    || t.kind === 'sam-s400-radar' || t.kind === 'sam-nebo' || t.kind === 'sam-pantsir'
    || isShip(t);
}
