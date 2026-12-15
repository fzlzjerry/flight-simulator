/**
 * The battlespace: aircraft, missiles, shells and decoys in one world, stepped in lockstep at
 * the physics rate in a fixed order (entity id). Each aircraft has a team and a controller that produces its
 * PilotCommand every step — bots fly with an AI pilot; the player's aircraft has none here because the Simulation
 * steps it with the player's input. Snapshots serialise the state: what a later network layer sends, and what a
 * remote aircraft would be driven by.
 */
import type { Aircraft } from '../Aircraft';
import type { World } from '../World';
import type { GunData, MissileData } from '../data/weaponSchema';
import type { Station } from '../stores/Stores';
import type { DamageSnapshot } from './Damage';
import { newBodyState, copyBodyState, type BodyState } from '../body/RigidBody6DOF';
import { neutralCommand, type PilotCommand } from '../control';
import { Vec3 } from '../math/vec3';
import { Quat } from '../math/quat';
import { SensorSuite, lineOfSight } from './Sensors';
import { Parachute } from './Parachute';
import { PilotPhysiology } from '../PilotPhysiology';
import { Tanker } from './Tanker';
import { Awacs, type AwacsType } from './Awacs';
import { IadsNetwork } from './IadsNetwork';
import { FlightRecorder } from './FlightRecorder';
import type { Carrier } from '../Carrier';
import { SamSite, SAM_SYSTEMS, type SamSystemId } from './SamSite';
import { Missile, boxDistance, sweptBox, type MissileLaunchOptions, type LaunchMode, type MissileOwner } from './Missile';
import { WeaponControl } from './Weapons';
import { CountermeasureDispenser, Decoy, type DecoyKind } from './Countermeasures';
import { COMBAT } from './tuning';
import { DefensiveSystems } from './Defense';
import { GunControl, Shell } from './Guns';
import { BattleScenario } from './Scenario';
import { BattleRecorder } from './BattleRecorder';
import { GroundCombat } from './GroundCombat';
import { GroundService } from '../service/GroundService';
import { clamp } from '../units';
import { cloudTransmission } from '../CloudVisibility';

export interface AircraftController {
  /** stick, throttle and switches for the next physics step */
  command(self: AircraftEntity, world: Battlespace, dt: number): PilotCommand;
}

/**
 * Multiplayer: an aircraft flown on another machine. Each step the driver writes its owner's state for the playback
 * time `t` (seconds on the shared network clock) into the aircraft and `curr`; it returns true when the state jumped
 * (a correction too large to blend), so nothing sweeps across the jump.
 */
export interface RemoteDriver {
  place(e: AircraftEntity, dt: number, t: number): boolean;
}
/** Multiplayer: a missile another machine flies, drawn and heard where its owner says it is (no guidance, no fuze here). */
export interface GhostDriver {
  place(m: Missile, dt: number, t: number): void;
}
/** A missile burst near an aircraft another machine owns: that machine decides the damage. */
export interface DetonationClaim {
  target: number; owner: number; ownerTeam: number; weapon: string; missile: number;
  /** network time of the shooter's view of the target at the burst */
  time: number;
  /** burst point (NED) and the same point in the target's body frame (about its datum, CG offset included) */
  pos: [number, number, number]; local: [number, number, number];
  radius: number; power: number;
}
/** A cannon round's hit on an aircraft another machine owns. */
export interface GunHitClaim {
  target: number; owner: number; ownerTeam: number; weapon: string;
  time: number;
  pos: [number, number, number]; local: [number, number, number];
  part: string; dose: number;
}
/** Where hits on other machines' aircraft go (the network layer sends them to the owners). */
export interface ClaimSink {
  detonation(claim: DetonationClaim): void;
  gunHit(claim: GunHitClaim): void;
  armWarning?(target: number, bomb: number): void;
}
/** What the network layer needs to hear of as it happens (it never changes the battle through these). */
export interface BattleObserver {
  added?(e: AircraftEntity): void;
  removed?(e: AircraftEntity): void;
  launched?(m: Missile, station: Station, options: MissileLaunchOptions): void;
  decoy?(d: Decoy): void;
  event?(e: CombatEvent): void;
  stepped?(dt: number): void;
}
/** the kill credit of a shooter that is no longer in this battle (left the game, or flies a new aircraft) */
function departedOwner(id: number, team: number, name: string, world: World): MissileOwner {
  return { id, team, name, curr: newBodyState(), alive: false, kills: 0, ac: { world, massModel: { cg: new Vec3() } },
    sensors: { guidanceSupport: () => null, lock: null, radarOn: false, config: { radar: { beam_deg: 3 } } },
    weapons: { seekerDirection: new Vec3(1, 0, 0) } };
}

/** network time and pose of a local aircraft, one entry a physics step, kept for hit confirmation (rewind) */
class StateRing {
  static readonly SIZE = 96;
  private readonly t = new Float64Array(StateRing.SIZE);
  private readonly pos = Array.from({ length: StateRing.SIZE }, () => new Vec3());
  private readonly quat = Array.from({ length: StateRing.SIZE }, () => new Quat());
  private head = -1;
  private count = 0;
  push(t: number, s: BodyState): void {
    this.head = (this.head + 1) % StateRing.SIZE; this.count = Math.min(this.count + 1, StateRing.SIZE);
    this.t[this.head] = t; this.pos[this.head].copy(s.pos); this.quat[this.head].copy(s.quat);
  }
  /** the pose at network time `t` (interpolated; clamped to what is kept), or null when nothing is kept */
  at(t: number, pos: Vec3, quat: Quat): boolean {
    if (!this.count) return false;
    let newer = this.head;
    for (let k = 0; k < this.count; k++) {
      const i = (this.head - k + StateRing.SIZE) % StateRing.SIZE;
      if (this.t[i] <= t) {
        if (i === newer) { pos.copy(this.pos[i]); quat.copy(this.quat[i]); return true; }
        const f = clamp((t - this.t[i]) / Math.max(this.t[newer] - this.t[i], 1e-9), 0, 1);
        Vec3.lerp(this.pos[i], this.pos[newer], f, pos); Quat.slerp(this.quat[i], this.quat[newer], f, quat);
        return true;
      }
      newer = i;
    }
    pos.copy(this.pos[newer]); quat.copy(this.quat[newer]);
    return true;
  }
  clear(): void { this.head = -1; this.count = 0; }
}

export class AircraftEntity {
  readonly kind = 'aircraft' as const;
  /** physics state before and after the last step (the renderer interpolates between them) */
  readonly prev: BodyState = newBodyState();
  readonly curr: BodyState = newBodyState();
  /** seconds since it crashed (NaN while it flies) */
  crashedFor = NaN;
  /** radar, IRST, eyes, RWR (updated by the battlespace at 10 Hz) */
  readonly sensors: SensorSuite;
  readonly weapons: WeaponControl;
  readonly countermeasures: CountermeasureDispenser;
  readonly defense: DefensiveSystems;
  readonly gun: GunControl;
  readonly service: GroundService;
  /** Pilot G-load physiology (stepped for AI pilots in Battlespace; F-16C receives +1 G reclined-seat bonus). */
  readonly physiology: PilotPhysiology;
  kills = 0;
  /** a bot's pilot has left the jet (severe damage): out of the fight, the jet flies on uncontrolled until it hits */
  ejected = false;
  severeFor = 0;
  lastDamage: { owner: MissileOwner; weapon: string; time: number } | null = null;
  lastGroundDamage: { source: number; team: number; weapon: string; time: number } | null = null;
  damageRank = 0;
  killRecorded = false;
  /** multiplayer: flown on another machine (its state comes over the network), else null */
  driver: RemoteDriver | null = null;
  /** a human pilot's aircraft (this machine's player, or another player's) */
  human = false;

  constructor(
    readonly id: number,
    readonly team: number,
    readonly name: string,
    readonly ac: Aircraft,
    public controller: AircraftController | null,
  ) {
    this.sensors = new SensorSuite(this);
    this.weapons = new WeaponControl(this);
    this.countermeasures = new CountermeasureDispenser(this);
    this.defense = new DefensiveSystems(this);
    this.gun = new GunControl(this);
    this.service = new GroundService(this);
    this.physiology = new PilotPhysiology(ac.data.id === 'f16c' ? 1.0 : 0);
    this.resync();
    this.curr.quat.rotate(new Vec3(1, 0, 0), this.sensors.lookDirection);
  }

  get alive(): boolean {
    return !this.ac.crashed && !this.ac.damage.destroyed && !this.ejected;
  }

  /** after a spawn: no interpolation across it */
  resync(): void {
    this.ac.readState(this.curr);
    copyBodyState(this.curr, this.prev);
  }

  /** state at fraction `alpha` between the last two physics steps */
  interpolated(alpha: number, out: BodyState): BodyState {
    Vec3.lerp(this.prev.pos, this.curr.pos, alpha, out.pos);
    Vec3.lerp(this.prev.vel, this.curr.vel, alpha, out.vel);
    Vec3.lerp(this.prev.omega, this.curr.omega, alpha, out.omega);
    Quat.slerp(this.prev.quat, this.curr.quat, alpha, out.quat);
    return out;
  }
}

export interface AircraftSnapshot {
  id: number;
  team: number;
  name: string;
  type: string;
  pos: [number, number, number];
  vel: [number, number, number];
  quat: [number, number, number, number];
  omega: [number, number, number];
  throttle: number;
  crashed: boolean;
  ejected: boolean;
  damage: DamageSnapshot;
  stores: ReturnType<Aircraft['stores']['snapshot']>;
  kills: number;
  countermeasures: { flares: number; chaff: number };
  sensors: ReturnType<SensorSuite['snapshot']>;
  defense: ReturnType<DefensiveSystems['snapshot']>;
  gun: ReturnType<GunControl['snapshot']>;
  equipment: { station: string; type: string }[];
  service: ReturnType<GroundService['snapshot']>;
}

export interface CombatEvent {
  id: number;
  time: number;
  kind: 'launch' | 'detonation' | 'hit' | 'critical' | 'severe' | 'kill' | 'expired' | 'collision' | 'ground-fire';
  /** multiplayer: reported by another machine (never sent on again) */
  net?: boolean;
  /** a kill by the pilot ejecting from a severely damaged jet */
  ejected?: boolean;
  source: number;
  target: number | null;
  weapon: string;
  pos: [number, number, number];
  strength: number;
  modules: string[];
  /** Impact offset in the victim's body frame at event time, for local damage feedback. */
  impactBody?: [number, number, number];
  weaponKind?: 'gun' | 'missile' | 'bomb';
  /** Ground combat has a separate projectile namespace. */
  bomb?: number;
  seekerType?: 'ir' | 'arh' | 'sarh';
  offAxis?: number;
  /** the missile's id (launch, hit, detonation, expiry): which round of a type it was */
  missile?: number;
  launchMode?: LaunchMode;
  controlledLaunch?: boolean;
}

export interface BattleSnapshot {
  seed: number;
  time: number;
  aircraft: AircraftSnapshot[];
  missiles: ReturnType<Missile['snapshot']>[];
  events: CombatEvent[];
  decoys: ReturnType<Decoy['snapshot']>[];
  shells: ReturnType<Shell['snapshot']>[];
  scenario: ReturnType<BattleScenario['snapshot']>;
  shots: ShotRecord[];
  ground: ReturnType<GroundCombat['snapshot']>;
  awacs?: ReturnType<Awacs['snapshot']>[];
}

/** Session debrief data. Full outcomes are shown only after an encounter, never as live seeker telemetry. */
export interface ShotRecord {
  missile: number | null;
  readonly missileId: number | null;
  owner: number;
  weapon: string;
  mode: string;
  controlledLaunch: boolean;
  designatedId: number | null;
  started: number;
  ended: number | null;
  awaitingConfirm: boolean;
  result: string;
  impacts: number[];
  transitions: { age: number; from: string; to: string; reason: string }[];
  metrics: Missile['metrics'] | null;
}

export class Battlespace {
  /** Reproducible game observations; never reseeded by rendering. */
  seed = 1;
  /** Identities explicitly supplied by the encounter briefing, not an automatic enemy-team lookup. */
  readonly knownHostiles = new Set<number>();
  readonly shots: ShotRecord[] = [];
  private readonly claimedTargets = new WeakMap<ShotRecord, Set<number>>();
  private readonly awaitingShots = new Set<ShotRecord>();
  static readonly CONFIRM_TIMEOUT_S = 2;
  readonly ground = new GroundCombat();
  // the ground system asks the SAM sites what transmits, and tells them of an anti-radiation missile aimed at them
  private readonly groundLinks = (() => {
    this.ground.emitting = (t) => this.sams.some((s) => s.isEmitting(t));
    this.ground.gnssJammed = (pos) => this.gnssJammedAt(pos);
    this.ground.onRelease = (bomb) => {
      if (!this.worldAuthority) {
        if (bomb.data.guidance?.type === 'arm' && bomb.locked) this.claims?.armWarning?.(bomb.locked.id, bomb.id);
        return;
      }
      if (bomb.data.guidance?.type !== 'arm' || !bomb.locked) return;
      for (const s of this.sams) if (s.parts.some((p) => p.target === bomb.locked)) s.warnArm(this, bomb.id, 0.7, bomb.pos);
    };
    return true;
  })();
  readonly recorder = new BattleRecorder();
  private lastGroundEvent = 0;
  scenario = new BattleScenario();
  readonly aircraft: AircraftEntity[] = [];
  readonly missiles: Missile[] = [];
  readonly decoys: Decoy[] = [];
  /** surface-to-air missile sites (their vehicles are ground targets in `ground`) */
  readonly sams: SamSite[] = [];
  /** Integrated Air Defense System coordinator (VHF EW cue handoff, pop-up EMCON, radar blinking) */
  readonly iads = new IadsNetwork();
  /** air-to-air refuelling tankers (scripted racetrack flight) */
  readonly tankers: Tanker[] = [];
  /** Airborne Warning and Control System (AWACS) combat entities (E-3, A-50, KJ-500) */
  readonly awacs: Awacs[] = [];
  /** When true, incompatible datalink protocols (IFDL/MADL/JIDS/Link 16/TKS-2) exchange tracks freely without an AWACS gateway. */
  datalinkFreeBridge = false;
  /** the carrier at sea (its deck is part of the terrain through CarrierTerrain), when the mission has one */
  carrier: Carrier | null = null;
  /** attitudes and positions every 0.1 s for the 3D replay */
  readonly flight = new FlightRecorder();
  /** ejected pilots coming down (visual; removed a minute after landing) */
  readonly chutes: Parachute[] = [];
  readonly shells: Shell[] = [];
  private readonly shellPool: Shell[] = [];
  private readonly gunHitTimes = new Map<string, number>();
  readonly events: CombatEvent[] = [];
  time = 0;
  /**
   * Multiplayer: the network clock (s) at this step, shared by every machine in the game; remote aircraft and missiles
   * are drawn `playbackDelay` behind it, where their owners' states have arrived.
   */
  netTime = 0;
  playbackDelay = 0.12;
  /** this machine's player, the one aircraft the Simulation steps (null: the first one without a controller) */
  player: AircraftEntity | null = null;
  /** multiplayer: hits on aircraft other machines own go here, not into their damage */
  claims: ClaimSink | null = null;
  observer: BattleObserver | null = null;
  /** this machine runs the world (bots, SAM sites, the ground war); off for every other machine in a game */
  worldAuthority = true;
  /** entity ids are allocated from here (multiplayer: each machine its own range, so ids never collide) */
  idBase = 0;
  /** multiplayer, the host: its AI aircraft take ids from the world's range (their kills are nobody's) */
  worldIdBase = 0;
  private nextWorldId = 1;
  private readonly history = new Map<AircraftEntity, StateRing>();
  private nextId = 1;
  private nextShellId = 1;
  private nextEventId = 1;
  /** sensors run at 10 Hz */
  private sensorClock = 0;
  static readonly SENSOR_DT = 0.1;
  /**
   * Seconds a bot's pilot stays with a severely damaged jet (a wing or stabilizer gone, every engine or the flight
   * controls dead) before ejecting. Such a jet could fly on crippled for a minute or more without crashing, so the
   * fight dragged on and the hit was not credited.
   */
  static readonly BAILOUT_S = 1.5;
  /** proximity-fuze samples along a missile's step (≤ ~1 m apart at closing speeds) */
  static readonly FUZE_SAMPLES = 8;
  private readonly fuzePoint = new Vec3();
  private readonly partStart = new Vec3();
  private readonly partEnd = new Vec3();

  add(ac: Aircraft, team: number, name: string, controller: AircraftController | null, options: { id?: number; driver?: RemoteDriver; human?: boolean } = {}): AircraftEntity {
    // the host's AI aircraft (never a human's) take the world's ids
    const id = options.id ?? (controller && !options.human && this.worldIdBase ? this.worldIdBase + this.nextWorldId++ : this.newId());
    const e = new AircraftEntity(id, team, name, ac, controller);
    e.driver = options.driver ?? null;
    e.human = options.human ?? false;
    this.aircraft.push(e);
    this.observer?.added?.(e);
    return e;
  }

  remove(e: AircraftEntity): void {
    this.ground.clearDesignation(e.id);
    const i = this.aircraft.indexOf(e);
    if (i >= 0) { this.aircraft.splice(i, 1); this.observer?.removed?.(e); }
    this.history.delete(e);
    if (this.player === e) this.player = null;
  }

  /** a new entity id from this machine's range */
  newId(): number { return this.idBase + this.nextId++; }
  newWorldId(): number { return this.worldIdBase ? this.worldIdBase + this.nextWorldId++ : this.newId(); }

  /** the player: the aircraft the Simulation steps */
  get playerEntity(): AircraftEntity | null {
    return this.player ?? this.aircraft.find((e) => e.controller === null && !e.driver) ?? null;
  }

  /** humans' aircraft (the player's and, in a multiplayer game, the other players') */
  humans(): AircraftEntity[] { return this.aircraft.filter((e) => e.human); }

  /** whoever fired with this id: an aircraft or a SAM site still here, else a stand-in that keeps the kill credit */
  ownerById(id: number, team = -1, name = '', world = this.player?.ac.world ?? this.aircraft[0]?.ac.world): MissileOwner {
    const ground = this.ground.targets.find((t) => t.id === id);
    return this.aircraft.find((e) => e.id === id) ?? this.sams.find((s) => s.id === id) ?? departedOwner(id, ground?.team ?? team, ground?.name ?? name, world);
  }

  clear(): void {
    for (const e of this.aircraft) {
      e.service.reset();
      e.weapons.reset();
      e.sensors.reset(); e.gun.stop(); e.countermeasures.stop();
    }
    this.aircraft.length = 0;
    this.missiles.length = 0;
    this.decoys.length = 0;
    this.chutes.length = 0;
    this.sams.length = 0;
    this.iads.reset();
    this.carrier = null;
    this.tankers.length = 0;
    this.awacs.length = 0;
    this.flight.clear();
    // Pooled rounds may retain their old owner; release them when starting a different encounter.
    this.shellPool.length = this.shells.length = 0; this.gunHitTimes.clear();
    this.events.length = 0;
    this.shots.length = 0;
    this.awaitingShots.clear();
    this.recorder.reset();
    this.ground.reset(); this.lastGroundEvent = 0;
    this.time = 0;
    this.knownHostiles.clear();
    this.scenario = new BattleScenario();
    this.sensorClock = 0;
    this.nextId = this.nextEventId = this.nextWorldId = 1;
    this.player = null;
    this.history.clear();
  }

  /** All airborne combat targets (fighters + targetable AWACS & Tanker airframes). Zero allocation when neither is present. */
  airTargets(): readonly AircraftEntity[] {
    if (this.awacs.length === 0 && this.tankers.length === 0) return this.aircraft;
    const out: AircraftEntity[] = [...this.aircraft];
    for (const a of this.awacs) out.push(a.asTarget);
    for (const t of this.tankers) out.push(t.asTarget);
    return out;
  }

  /** flying aircraft of other teams */
  hostiles(team: number): AircraftEntity[] {
    return this.airTargets().filter((e) => e.team !== team && e.alive);
  }

  /** Radar receiver warnings only. IR seekers are silent; the pilot has to see their launch/trail. */
  incoming(target: AircraftEntity): Missile[] {
    if (!target.alive || !target.ac.data.sensors?.rwr || target.ac.damage.radarHealth <= 0.15) return [];
    return this.missiles.filter((m) => {
      if (m.owner.team === target.team || m.data.seekerType !== 'arh' || !m.active) return false;
      const toward = Vec3.sub(target.curr.pos, m.pos), range = toward.length();
      if (range > Math.max(12000, m.profile.seekRange_m * 1.25)) return false;
      toward.scale(1 / Math.max(range, 1));
      const nose = m.quat.rotate(new Vec3(1, 0, 0));
      return nose.dot(toward) >= Math.cos(m.profile.gimbal_deg * Math.PI / 180)
        && m.seekerDirection.dot(toward) >= Math.cos(m.profile.fov_deg * 1.5 * Math.PI / 180)
        && lineOfSight(target.ac, target.curr.pos, m.pos);
    });
  }

  /** Visual awareness for AI; the player sees missile models/trails in the view. */
  visibleMissiles(target: AircraftEntity): Missile[] {
    const nose = target.curr.quat.rotate(new Vec3(1, 0, 0));
    return this.missiles.filter((m) => {
      if (m.owner === target || !m.motorOn) return false;
      const v = Vec3.sub(m.pos, target.curr.pos), r = v.length();
      return r < 3000 && nose.dot(v.scale(1 / Math.max(r, 1))) > 0.5 && lineOfSight(target.ac, target.curr.pos, m.pos)
        && cloudTransmission(target.ac.world.clouds, target.curr.pos, m.pos) >= 0.35;
    });
  }

  addDecoy(owner: AircraftEntity, kind: DecoyKind, side: number): Decoy {
    const decoy = new Decoy(this.newId(), owner, kind, side);
    this.decoys.push(decoy);
    this.observer?.decoy?.(decoy);
    return decoy;
  }

  /** Multiplayer: a decoy another machine's aircraft released, where and as it was released (its flight is deterministic). */
  addRemoteDecoy(id: number, owner: AircraftEntity, kind: DecoyKind, pos: Vec3, vel: Vec3): Decoy {
    const decoy = new Decoy(id, owner, kind, 0, { pos, vel });
    this.decoys.push(decoy);
    if (kind === 'towed') owner.defense.towed = decoy;
    return decoy;
  }

  /** Multiplayer: a missile another machine flies, drawn and warned of here as its owner reports it. */
  addGhostMissile(id: number, owner: MissileOwner, target: AircraftEntity | null, data: MissileData, station: Station, options: MissileLaunchOptions, driver: GhostDriver): Missile {
    const m = new Missile(id, owner, target, data, station, options);
    m.ghost = driver;
    this.missiles.push(m);
    return m;
  }

  /**
   * One physics step for every entity with a controller, in id order. The player's aircraft (no controller) is
   * stepped by the Simulation before this, so the bots see it where it is now.
   */
  step(dt: number): void {
    const playback = this.netTime + dt - this.playbackDelay;
    for (const e of this.aircraft) {
      copyBodyState(e.curr, e.prev);
      if (e.driver) {
        // flown on another machine: its owner's state at the playback time; nothing sweeps across a jump
        if (e.driver.place(e, dt, playback)) copyBodyState(e.curr, e.prev);
        if (!e.alive) e.crashedFor = Number.isNaN(e.crashedFor) ? 0 : e.crashedFor + dt;
        continue;
      }
      if (e.controller && e.alive && e.ac.damage.severe && (e.severeFor += dt) >= Battlespace.BAILOUT_S) this.eject(e);
      if (!e.alive) e.crashedFor = Number.isNaN(e.crashedFor) ? 0 : e.crashedFor + dt;
      if (!e.controller) {
        // stepped by the Simulation already: just take its new state
        e.ac.readState(e.curr);
        continue;
      }
      if (!e.ac.crashed) {
        if (e.alive) {
          e.physiology.step(e.ac.obs.nz, dt);
          if (e.physiology.vision.gloc) {
            e.gun.stop();
            e.ac.step(dt, { ...e.ac.cmd, pitch: 0, roll: 0, yaw: 0, pitchByInstructor: false, alphaLimiter: true });
          } else {
            e.ac.step(dt, e.controller.command(e, this, dt));
          }
        } else {
          e.physiology.reset();
          e.ac.step(dt, e.ac.cmd);
        }
      }
      e.ac.readState(e.curr);
    }
    this.time += dt;
    for (const shot of this.awaitingShots) {
      if (shot.ended !== null && this.time - shot.ended >= Battlespace.CONFIRM_TIMEOUT_S) {
        shot.awaitingConfirm = false;
        shot.result = 'unconfirmed';
        this.awaitingShots.delete(shot);
      }
    }
    this.netTime += dt;
    if (this.claims) for (const e of this.aircraft) if (!e.driver && e.alive) {
      let ring = this.history.get(e);
      if (!ring) this.history.set(e, ring = new StateRing());
      ring.push(this.netTime, e.curr);
    }
    this.sensorClock += dt;
    if (this.sensorClock >= Battlespace.SENSOR_DT) {
      this.sensorClock -= Battlespace.SENSOR_DT;
      this.updateSensors();
      if (this.worldAuthority) {
        for (const site of this.sams) site.update(this, Battlespace.SENSOR_DT);
        this.iads.update(this);
      }
    }
    for (const e of this.aircraft) {
      // another machine's aircraft fires, dispenses and defends there; here its gun only draws tracers
      if (e.driver) { e.gun.stepCosmetic(dt, this); continue; }
      e.service.step(dt); e.weapons.step(dt, this); e.gun.step(dt, this); e.countermeasures.step(dt, this); e.defense.step(dt, this);
    }
    for (const d of this.decoys) d.step(dt);
    for (let i = this.chutes.length - 1; i >= 0; i--) {
      const c = this.chutes[i]; c.step(dt);
      if (c.landedFor > 60) this.chutes.splice(i, 1);
    }
    for (let i = this.decoys.length - 1; i >= 0; i--) if (!this.decoys[i].alive) this.decoys.splice(i, 1);
    for (const missile of this.missiles) {
      if (missile.ghost) { missile.ghost.place(missile, dt, playback); continue; }
      missile.step(dt, this);
      this.resolveMissile(missile, dt);
      if (missile.dead) this.finishShot(missile);
    }
    for (let i = this.missiles.length - 1; i >= 0; i--) if (this.missiles[i].dead) this.missiles.splice(i, 1);
    this.collisions();
    for (const tanker of this.tankers) {
      if (this.worldAuthority) tanker.step(dt, this); else tanker.stepReplica(dt, this);
    }
    if (this.worldAuthority) for (const a of this.awacs) a.step(dt);
    this.carrier?.step(dt);
    for (const shell of this.shells) shell.step(dt, this);
    for (let i = this.shells.length - 1; i >= 0; i--) if (this.shells[i].dead) { this.shellPool.push(this.shells[i]); this.shells.splice(i, 1); }
    this.ground.step(dt, this.aircraft, this.seed);
    for (const site of this.sams) {
      const anchor = site.parts.find((p) => p.track)?.target ?? site.parts[0]?.target;
      if (anchor) site.curr.pos.copy(anchor.pos);
    }
    for (const event of this.ground.events) {
      if (event.id <= this.lastGroundEvent) continue;
      this.lastGroundEvent = event.id;
      // a store refused, or the ground war's own artillery (nothing to do with the aircraft)
      if (event.kind === 'release-rejected' || event.kind === 'artillery' || event.artillery) continue;
      if (event.kind === 'air-hit') {
        const target = this.aircraft.find((aircraft) => aircraft.id === event.target);
        const source = this.ground.targets.find((ground) => ground.id === event.source);
        if (target && source) {
          const hostileCredit = target.lastDamage && target.lastDamage.owner.team !== target.team && this.time - target.lastDamage.time <= COMBAT.damage.credit_s
            || target.lastGroundDamage && target.lastGroundDamage.team !== target.team && this.time - target.lastGroundDamage.time <= COMBAT.damage.credit_s;
          if (source.team !== target.team || !hostileCredit) target.lastGroundDamage = { source: source.id, team: source.team, weapon: event.weapon, time: this.time };
        }
      }
      this.pushEvent({ kind: event.kind === 'release' ? 'launch' : event.kind === 'destroyed' ? 'kill' : event.kind === 'air-hit' ? 'hit' : event.kind,
        source: event.source, target: event.target, weapon: event.weapon, pos: event.pos,
        strength: event.kind === 'detonation' ? 1 : event.damage, modules: event.module ? [event.module] : [], weaponKind: event.bomb !== null ? 'bomb' : 'gun', bomb: event.bomb ?? undefined, net: event.net });
    }
    this.damageEvents();
    const player = this.playerEntity ?? undefined;
    if (this.worldAuthority) this.scenario.step(dt, this, player);
    this.recorder.record(this, player);
    this.flight.record(this);
    this.observer?.stepped?.(dt);
  }

  /** The pilot leaves (a bot's after severe damage, the player's on the eject key); the jet, idle and uncontrolled, rolls
   * off and goes down, and the pilot comes down under a parachute (or fails if ejected outside the safe envelope). */
  eject(e: AircraftEntity): Parachute | null {
    if (e.ejected || !e.alive) return null;
    e.ejected = true;
    this.ground.clearDesignation(e.id);
    e.ac.canopyJettisoned = true;
    e.ac.cmd = { ...neutralCommand(), throttle: 0, roll: 0.35, pitch: -0.25, alphaLimiter: true };
    e.gun.stop(); e.countermeasures.stop(); e.defense.jammerRequested = false; e.weapons.cancel('');
    const up = e.curr.quat.rotate(new Vec3(0, 0, -1));
    const chute = new Parachute(e.id, e.curr.pos, e.curr.quat.rotate(e.curr.vel), up, e.ac.world);
    this.chutes.push(chute);
    return chute;
  }

  /** Place a SAM site (its vehicles become ground targets on `team`); `missile` is the catalogue entry it fires. */
  /** A tanker on a racetrack from (north, east) along `heading`, at `altitude` and a true airspeed (m/s). */
  addTanker(team: number, north: number, east: number, altitude: number, heading: number, speed = 200, world?: World): Tanker {
    const w = world ?? this.aircraft[0]?.ac.world;
    const t = new Tanker(this.newWorldId(), team, north, east, altitude, heading, speed, 40000, w);
    this.tankers.push(t);
    return t;
  }

  /** Place an airborne early warning aircraft (E-3, A-50, KJ-500) on a high-altitude racetrack orbit. */
  addAwacs(
    type: AwacsType,
    team: number,
    north: number,
    east: number,
    altitude: number,
    heading: number,
    world: World,
    speed = 205,
    leg_m = 60000,
    callsign?: string,
  ): Awacs {
    const a = new Awacs(this.newWorldId(), team, type, north, east, altitude, heading, world, speed, leg_m, callsign);
    this.awacs.push(a);
    return a;
  }

  addSam(system: SamSystemId, team: number, north: number, east: number, heading: number, missile: MissileData | null, world: World): SamSite {
    const site = new SamSite(this.newWorldId(), team, SAM_SYSTEMS[system], missile, north, east, heading, this.ground, world);
    this.sams.push(site);
    return site;
  }

  /** True when an active SAM site's electronic-warfare GNSS jammer covers world point `pos`. */
  gnssJammedAt(pos: Vec3): boolean {
    return this.sams.some((s) => s.gnssJammedAt(pos));
  }

  /** A missile's owner is still in the battle (an aircraft, or a surface-to-air site): it can support the round. */
  ownerPresent(owner: MissileOwner): boolean {
    return this.aircraft.includes(owner as AircraftEntity) || this.sams.includes(owner as SamSite);
  }

  /** Called by the shared weapon controller only after all release interlocks pass. */
  launch(owner: MissileOwner, target: AircraftEntity | null, data: MissileData, station: Station, options: MissileLaunchOptions = {}): Missile {
    const m = new Missile(this.newId(), owner, target, data, station, options);
    this.missiles.push(m);
    this.observer?.launched?.(m, station, options);
    this.shots.push({ missile: m.id, missileId: m.id, owner: owner.id, weapon: data.id, mode: options.mode ?? 'normal', controlledLaunch: options.controlled ?? false, designatedId: m.designatedId, started: this.time, ended: null, awaitingConfirm: false, result: 'in-flight', impacts: [], transitions: [], metrics: null });
    this.trimShots();
    this.pushEvent({ kind: 'launch', source: owner.id, target: m.designatedId, weapon: data.id, pos: m.pos.toArray(), strength: 1, modules: [], weaponKind: 'missile', seekerType: data.seekerType, offAxis: owner.weapons.currentSolution?.offAxis ?? 0, missile: m.id, launchMode: options.mode ?? 'normal', controlledLaunch: options.controlled ?? false });
    return m;
  }
  recordRejectedLaunch(owner: AircraftEntity, weapon: string, reason: string): void {
    this.shots.push({ missile: null, missileId: null, owner: owner.id, weapon, mode: owner.weapons.launchMode, controlledLaunch: true, designatedId: owner.sensors.selectedId, started: this.time, ended: this.time, awaitingConfirm: false, result: `not-launched: ${reason}`, impacts: [], transitions: [], metrics: null });
    this.trimShots();
  }
  private trimShots(): void {
    if (this.shots.length > 256) {
      const done = this.shots.findIndex((s) => s.ended !== null);
      if (done >= 0) this.awaitingShots.delete(this.shots.splice(done, 1)[0]);
    }
  }
  private finishShot(m: Missile): void {
    const shot = this.shots.find((s) => s.missile === m.id);
    if (!shot || shot.ended !== null) return;
    shot.ended = this.time;
    const localHits = this.events.filter((e) => !e.net && e.kind === 'hit' && e.missile === m.id && e.target !== null);
    shot.impacts = [...new Set([...shot.impacts, ...localHits.map((e) => e.target!)])];
    shot.awaitingConfirm = !shot.impacts.length && this.claimedTargets.has(shot);
    if (shot.awaitingConfirm) this.awaitingShots.add(shot);
    shot.result = shot.impacts.length ? 'hit' : shot.awaitingConfirm ? 'awaiting' : m.endReason ?? 'unknown';
    shot.transitions = m.transitions.map((t) => ({ ...t }));
    shot.metrics = { ...m.metrics };
  }
  /** `cosmetic`: another machine's gun firing — tracers to see, nothing they hit counts here */
  fireShell(owner: AircraftEntity, data: GunData, sequence: number, cosmetic = false): void {
    if (this.shells.length >= COMBAT.guns.maxShells) return;
    const shell = (this.shellPool.pop() ?? new Shell()).reset(-this.nextShellId++, owner, data, sequence);
    shell.cosmetic = cosmetic;
    this.shells.push(shell);
  }
  recordGunHit(owner: MissileOwner, target: AircraftEntity, weapon: string, pos: Vec3, module: string, impactBody?: [number, number, number]): void {
    this.recordDamage(target, owner, weapon);
    const key = `${owner.id}:${target.id}`;
    if (this.time - (this.gunHitTimes.get(key) ?? -Infinity) < 0.1) return;
    this.gunHitTimes.set(key, this.time);
    this.pushEvent({ kind: 'hit', source: owner.id, target: target.id, weapon, pos: pos.toArray(), strength: 0.3, modules: [module], weaponKind: 'gun', impactBody });
  }

  /**
   * Multiplayer: another machine's missile burst near this machine's aircraft. Checked against where the aircraft really
   * was at the shooter's moment (rewound), within the burst radius, its length and a 20 m allowance for the network's
   * estimate; then the damage the shooter saw, at the point it saw. False when refused.
   */
  applyDetonationClaim(c: DetonationClaim): boolean {
    const e = this.aircraft.find((x) => x.id === c.target);
    if (!e || e.driver || !e.alive) return false;
    const pos = Vec3.from(c.pos), past = this.pastPose(e, c.time);
    if (Vec3.sub(pos, past.pos).length() > c.radius + e.ac.data.geometry.length_m + Battlespace.CLAIM_ALLOWANCE_M) return false;
    if (!lineOfSight(e.ac, pos, past.pos)) return false;
    const local = Vec3.from(c.local);
    const modules = e.ac.damage.blast(local, c.radius, c.power);
    if (!modules.length) return true;
    this.recordDamage(e, this.ownerById(c.owner, c.ownerTeam), c.weapon);
    this.pushEvent({ kind: 'hit', source: c.owner, target: e.id, weapon: c.weapon, pos: c.pos, strength: 1, modules, weaponKind: 'missile', missile: c.missile,
      impactBody: Vec3.sub(local, e.ac.massModel.cg).toArray() });
    return true;
  }

  /** Multiplayer: another machine's cannon round hit this machine's aircraft (checked as a burst is). */
  applyGunHitClaim(c: GunHitClaim): boolean {
    const e = this.aircraft.find((x) => x.id === c.target);
    if (!e || e.driver || !e.alive || !e.ac.damage.modules.some((m) => m.id === c.part)) return false;
    const past = this.pastPose(e, c.time);
    if (Vec3.sub(Vec3.from(c.pos), past.pos).length() > e.ac.data.geometry.length_m + Battlespace.CLAIM_ALLOWANCE_M) return false;
    if (!e.ac.damage.hitModule(c.part, clamp(c.dose, 0, 1))) return true;
    const local = Vec3.from(c.local);
    this.recordGunHit(this.ownerById(c.owner, c.ownerTeam), e, c.weapon, Vec3.from(c.pos), c.part, Vec3.sub(local, e.ac.massModel.cg).toArray());
    return true;
  }
  /** how far a claimed hit may be from where the aircraft really was (the network's estimate of a remote jet) */
  static readonly CLAIM_ALLOWANCE_M = 20;
  private readonly rewind = { pos: new Vec3(), quat: new Quat() };
  private pastPose(e: AircraftEntity, t: number): { pos: Vec3; quat: Quat } {
    const r = this.rewind;
    if (!this.history.get(e)?.at(t, r.pos, r.quat)) { r.pos.copy(e.curr.pos); r.quat.copy(e.curr.quat); }
    return r;
  }

  /**
   * Multiplayer: an event another machine reported (its aircraft hit, a kill, its missile's launch or burst): in this
   * battle's log at this moment, for everything that reads the log (HUD, sound, effects, identity by attack).
   */
  injectEvent(event: Omit<CombatEvent, 'id' | 'time'>): CombatEvent {
    if (event.kind === 'hit' && event.missile !== undefined && event.target !== null) {
      const shot = this.shots.find((s) => s.missileId === event.missile && s.owner === event.source && s.weapon === event.weapon);
      if (shot && this.claimedTargets.get(shot)?.has(event.target)) {
        if (!shot.impacts.includes(event.target)) shot.impacts.push(event.target);
        shot.awaitingConfirm = false;
        shot.result = 'hit';
        this.awaitingShots.delete(shot);
      }
    }
    const e: CombatEvent = { ...event, net: true, id: this.nextEventId++, time: this.time };
    this.events.push(e);
    if (this.events.length > COMBAT.events.max) this.events.splice(0, this.events.length - COMBAT.events.max);
    return e;
  }

  private emit(kind: CombatEvent['kind'], m: Missile, pos: Vec3, target: number | null = null, strength = 1, modules: string[] = []): void {
    this.pushEvent({ kind, source: m.owner.id, target, weapon: m.data.id, pos: pos.toArray(), strength, modules, weaponKind: 'missile', seekerType: m.data.seekerType, missile: m.id });
  }

  pushEvent(event: Omit<CombatEvent, 'id' | 'time'>): void {
    if (event.kind === 'hit' && event.target !== null && !event.impactBody) {
      const victim = this.airTargets().find((entity) => entity.id === event.target);
      if (victim) event.impactBody = victim.curr.quat.rotateInverse(Vec3.from(event.pos).sub(victim.curr.pos)).toArray();
    }
    const e: CombatEvent = { ...event, id: this.nextEventId++, time: this.time };
    this.events.push(e);
    if (this.events.length > COMBAT.events.max) this.events.splice(0, this.events.length - COMBAT.events.max);
    this.observer?.event?.(e);
  }

  private resolveMissile(m: Missile, dt: number): void {
    if (!Number.isFinite(m.pos.lengthSq())) {
      m.dead = true;
      m.endReason = 'invalid-state';
      this.emit('expired', m, m.prevPos);
      return;
    }
    let first = Infinity;
    // Terrain is checked along the travelled segment, not just at the endpoint.
    const length = Vec3.sub(m.pos, m.prevPos).length();
    const samples = Math.max(1, Math.ceil(length / 20));
    for (let i = 0; i <= samples; i++) {
      const p = Vec3.lerp(m.prevPos, m.pos, i / samples);
      if (-p.z <= m.owner.ac.world.terrain.heightAt(p.x, p.y)) { first = i / samples; break; }
    }
    let hit: AircraftEntity | null = null;
    const armedAt = clamp((m.ignitionDelay + m.data.fuze.armTime_s - (m.age - dt)) / dt, 0, 1);
    if (m.armed) {
      for (const e of this.airTargets()) {
        if (!e.alive || e === m.owner) continue;
        const start = e.prev.quat.rotateInverse(Vec3.sub(m.prevPos, e.prev.pos)).add(e.ac.massModel.cg);
        const end = e.curr.quat.rotateInverse(Vec3.sub(m.pos, e.curr.pos)).add(e.ac.massModel.cg);
        const armedStart = Vec3.lerp(start, end, armedAt);
        // The catalogue proximity-fuze distance, measured to the actual part boxes rather than an inflated whole-aircraft sphere.
        const proximity = m.data.fuze.proximity_m;
        if (Math.min(start.length(), end.length()) > e.ac.data.geometry.length_m + e.ac.data.geometry.span_m + proximity + Vec3.sub(end, start).length()) continue;
        // Contact fuze: the first entry into a part box. Proximity fuze: the closest approach within its distance — firing
        // on first entry into the fuze radius burst every round at that radius, where the blast dose is a fraction of it.
        let closest = Infinity, closestAt = 0;
        for (const part of e.ac.damage.modules) {
          if (part.detached) continue;
          const entry = sweptBox(armedStart, end, part.pos, part.half, 0);
          if (entry !== null) {
            const t = armedAt + (1 - armedAt) * entry;
            if (t < first) { first = t; hit = e; }
          }
          for (let i = 0; i <= Battlespace.FUZE_SAMPLES; i++) {
            const d = boxDistance(Vec3.lerp(armedStart, end, i / Battlespace.FUZE_SAMPLES, this.fuzePoint), part.pos, part.half);
            if (d < closest) { closest = d; closestAt = i; }
          }
        }
        // still closing at the end of the step: the closest approach (and the burst) comes in a later step
        if (closest <= proximity && closestAt < Battlespace.FUZE_SAMPLES) {
          const t = armedAt + (1 - armedAt) * closestAt / Battlespace.FUZE_SAMPLES;
          if (t < first) { first = t; hit = e; }
        }
      }
    }
    if (first !== Infinity) {
      m.pos.copy(Vec3.lerp(m.prevPos, m.pos, first));
      m.dead = true;
      m.endReason = hit ? 'detonation' : 'terrain';
      const armedAtImpact = m.age - dt + first * dt >= m.ignitionDelay + m.data.fuze.armTime_s;
      this.emit('detonation', m, m.pos, hit?.id ?? null, armedAtImpact ? 1 : 0.2);
      if (armedAtImpact) this.blast(m, first, dt);
    } else if (m.age >= m.profile.life_s) {
      m.dead = true;
      m.endReason = 'expired';
      this.emit('expired', m, m.prevPos);
    }
  }

  /**
   * Mid-air collisions: each part box of one jet against the other's, the parts' centres swept over the step in the
   * other jet's frame (a 500 m/s merge closes 2 m per step) and padded by the part's smallest half-size. Both jets are
   * wrecked; a falling wreck still counts.
   */
  private collisions(): void {
    for (let i = 0; i < this.aircraft.length; i++) {
      const a = this.aircraft[i];
      if (a.ac.crashed) continue;
      for (let j = i + 1; j < this.aircraft.length; j++) {
        const b = this.aircraft[j];
        if (b.ac.crashed || (a.driver && b.driver)) continue;
        const reach = 0.5 * (a.ac.data.geometry.length_m + a.ac.data.geometry.span_m + b.ac.data.geometry.length_m + b.ac.data.geometry.span_m);
        if (Vec3.sub(a.curr.pos, b.curr.pos).length() > reach + Vec3.sub(Vec3.sub(a.curr.pos, a.prev.pos), Vec3.sub(b.curr.pos, b.prev.pos)).length()) continue;
        if (!this.touching(a, b)) continue;
        let wrecked = false;
        for (const e of [a, b]) {
          // each machine wrecks its own aircraft (the other machine sees the same touch)
          if (e.driver) continue;
          if (e.ac.damage.hitModule('fuselage', 1)) wrecked = true;
          if (e.ac.damage.hitModule('cockpit', 1)) wrecked = true;
        }
        // once: the two wrecks fly on through each other (no collision response), touching every step
        if (wrecked) this.pushEvent({ kind: 'collision', source: a.id, target: b.id, weapon: 'collision', pos: Vec3.lerp(a.curr.pos, b.curr.pos, 0.5).toArray(), strength: 1, modules: ['fuselage'] });
      }
    }
  }

  private touching(a: AircraftEntity, b: AircraftEntity): boolean {
    for (const q of b.ac.damage.modules) {
      if (q.detached) continue;
      // the part's centre in a's body frame, at the start and the end of the step
      const local = (state: BodyState, own: BodyState, out: Vec3) =>
        own.quat.rotateInverse(state.quat.rotate(Vec3.sub(q.pos, b.ac.massModel.cg, out), out).add(state.pos).sub(own.pos), out).add(a.ac.massModel.cg);
      local(b.prev, a.prev, this.partStart); local(b.curr, a.curr, this.partEnd);
      const pad = Math.min(q.half.x, q.half.y, q.half.z);
      for (const p of a.ac.damage.modules) if (!p.detached && sweptBox(this.partStart, this.partEnd, p.pos, p.half, pad) !== null) return true;
    }
    return false;
  }

  private blast(m: Missile, fraction: number, dt: number): void {
    for (const e of this.airTargets()) {
      if (!e.alive) continue;
      const p = Vec3.lerp(e.prev.pos, e.curr.pos, fraction);
      const delta = Vec3.sub(m.pos, p);
      const distance = delta.length();
      if (distance >= m.profile.burstRadius_m + e.ac.data.geometry.length_m || !lineOfSight(e.ac, m.pos, p)) continue;
      const local = e.curr.quat.rotateInverse(delta).add(e.ac.massModel.cg);
      if (e.driver) {
        // another machine's aircraft: its owner decides, from where the jet really was
        if (!this.claims) continue;
        const shot = this.shots.find((s) => s.missile === m.id);
        if (shot) {
          let targets = this.claimedTargets.get(shot);
          if (!targets) this.claimedTargets.set(shot, targets = new Set());
          targets.add(e.id);
        }
        this.claims.detonation({ target: e.id, owner: m.owner.id, ownerTeam: m.owner.team, weapon: m.data.id, missile: m.id, time: this.netTime - this.playbackDelay - (1 - fraction) * dt,
          pos: m.pos.toArray(), local: local.toArray(), radius: m.profile.burstRadius_m, power: m.profile.burstPower });
        continue;
      }
      const modules = e.ac.damage.blast(local, m.profile.burstRadius_m, m.profile.burstPower);
      if (!modules.length) continue;
      this.recordDamage(e, m.owner, m.data.id);
      this.emit('hit', m, p, e.id, 1, modules);
    }
  }

  /** who damaged an aircraft last (the kill credit); a friendly's hit never takes it from a hostile's recent one */
  private recordDamage(target: AircraftEntity, owner: MissileOwner, weapon: string): void {
    const last = target.lastDamage;
    if (owner.team === target.team && last && last.owner.team !== target.team && this.time - last.time <= COMBAT.damage.credit_s) return;
    if (owner.team === target.team && target.lastGroundDamage && target.lastGroundDamage.team !== target.team && this.time - target.lastGroundDamage.time <= COMBAT.damage.credit_s) return;
    target.lastDamage = { owner, weapon, time: this.time };
    target.lastGroundDamage = null;
  }

  private damageEvents(): void {
    for (const e of this.airTargets()) {
      if (!e.alive) this.ground.clearDesignation(e.id);
      // another machine's aircraft: its owner reports its damage and its loss
      if (e.driver) continue;
      const last = e.lastDamage, ground = e.lastGroundDamage;
      if ((!last && !ground) || e.killRecorded) continue;
      const severity = e.ac.damage.severity;
      const rank = ['intact', 'hit', 'critical', 'severe', 'destroyed'].indexOf(severity);
      const current = this.time - (ground?.time ?? last!.time) <= COMBAT.damage.credit_s;
      const event = { source: ground?.source ?? last!.owner.id, target: e.id, weapon: ground?.weapon ?? last!.weapon, pos: e.curr.pos.toArray(), strength: 1, modules: e.ac.damage.modules.filter((m) => m.health < 0.45).map((m) => m.id) };
      if ((!e.alive || severity === 'destroyed') && current) {
        e.killRecorded = true;
        if (this.aircraft.includes(e)) { e.sensors.lock = null; e.weapons.cancel('AIRCRAFT DISABLED'); }
        if (!ground && last && last.owner.team !== e.team) last.owner.kills++;
        this.pushEvent({ ...event, kind: 'kill', ejected: e.ejected && !e.ac.crashed && !e.ac.damage.destroyed });
      } else if (rank > e.damageRank && current && (severity === 'critical' || severity === 'severe')) this.pushEvent({ ...event, kind: severity });
      e.damageRank = Math.max(e.damageRank, rank);
    }
  }

  /** every aircraft's detections, then every RWR (which needs everyone's radar state and locks) */
  updateSensors(dt = Battlespace.SENSOR_DT): void {
    if (this.worldAuthority) for (const a of this.awacs) a.stepSensors(this, dt);
    // another machine's aircraft senses there (its radar's emissions and lock come with its state)
    for (const e of this.aircraft) if (!e.driver) e.sensors.update(this, dt);
    for (const e of this.aircraft) if (!e.driver) e.sensors.updateRwr(this);
    for (const e of this.aircraft) if (!e.driver) e.sensors.updateDatalink(this, dt);
    for (const e of this.aircraft) if (!e.driver) e.defense.updateAwareness(this, dt);
    for (const e of this.aircraft) if (!e.driver) e.gun.updateSight(this.time);
  }

  snapshot(): BattleSnapshot {
    return {
      seed: this.seed,
      time: this.time,
      aircraft: this.aircraft.map((e) => {
        const s = e.curr;
        return {
          id: e.id,
          team: e.team,
          name: e.name,
          type: e.ac.data.id,
          pos: [s.pos.x, s.pos.y, s.pos.z],
          vel: [s.vel.x, s.vel.y, s.vel.z],
          quat: [s.quat.w, s.quat.x, s.quat.y, s.quat.z],
          omega: [s.omega.x, s.omega.y, s.omega.z],
          throttle: e.ac.cmd.throttle,
          crashed: e.ac.crashed,
          ejected: e.ejected,
          damage: e.ac.damage.snapshot(),
          stores: e.ac.stores.snapshot(),
          service: e.service.snapshot(),
          kills: e.kills,
          countermeasures: { flares: e.countermeasures.flares, chaff: e.countermeasures.chaff },
          sensors: e.sensors.snapshot(), defense: e.defense.snapshot(), gun: e.gun.snapshot(),
          equipment: e.ac.stores.stations.flatMap((s) => s.equipment ? [{ station: s.id, type: s.equipment.id }] : []),
        };
      }),
      missiles: this.missiles.map((m) => m.snapshot()),
      events: this.events.map((e) => ({ ...e, pos: [...e.pos], modules: [...e.modules] })),
      decoys: this.decoys.map((d) => d.snapshot()),
      shells: this.shells.map((s) => s.snapshot()),
      scenario: this.scenario.snapshot(),
      ground: this.ground.snapshot(),
      awacs: this.awacs.map((a) => a.snapshot()),
      shots: this.shots.map((s) => ({ ...s, impacts: [...s.impacts], transitions: s.transitions.map((t) => ({ ...t })), metrics: s.metrics ? { ...s.metrics } : null })),
    };
  }
}
