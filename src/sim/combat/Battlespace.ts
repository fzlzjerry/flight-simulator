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
import { Tanker } from './Tanker';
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
  kills = 0;
  /** a bot's pilot has left the jet (severe damage): out of the fight, the jet flies on uncontrolled until it hits */
  ejected = false;
  severeFor = 0;
  lastDamage: { owner: MissileOwner; weapon: string; time: number } | null = null;
  lastGroundDamage: { source: number; team: number; weapon: string; time: number } | null = null;
  damageRank = 0;
  killRecorded = false;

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
}

/** Session debrief data. Full outcomes are shown only after an encounter, never as live seeker telemetry. */
export interface ShotRecord {
  missile: number | null;
  owner: number;
  weapon: string;
  mode: string;
  controlledLaunch: boolean;
  designatedId: number | null;
  started: number;
  ended: number | null;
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
  readonly ground = new GroundCombat();
  // the ground system asks the SAM sites what transmits, and tells them of an anti-radiation missile aimed at them
  private readonly groundLinks = (() => {
    this.ground.emitting = (t) => this.sams.some((s) => s.isEmitting(t));
    this.ground.onRelease = (bomb) => {
      if (bomb.data.guidance?.type !== 'arm' || !bomb.locked) return;
      for (const s of this.sams) if (s.parts.some((p) => p.target === bomb.locked)) s.warnArm(this, bomb.id);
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
  /** air-to-air refuelling tankers (scripted racetrack flight) */
  readonly tankers: Tanker[] = [];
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
  private nextId = 1;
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

  add(ac: Aircraft, team: number, name: string, controller: AircraftController | null): AircraftEntity {
    const e = new AircraftEntity(this.nextId++, team, name, ac, controller);
    this.aircraft.push(e);
    return e;
  }

  remove(e: AircraftEntity): void {
    const i = this.aircraft.indexOf(e);
    if (i >= 0) this.aircraft.splice(i, 1);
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
    this.tankers.length = 0;
    this.flight.clear();
    // Pooled rounds may retain their old owner; release them when starting a different encounter.
    this.shellPool.length = this.shells.length = 0; this.gunHitTimes.clear();
    this.events.length = 0;
    this.shots.length = 0;
    this.recorder.reset();
    this.ground.reset(); this.lastGroundEvent = 0;
    this.time = 0;
    this.knownHostiles.clear();
    this.scenario = new BattleScenario();
    this.sensorClock = 0;
    this.nextId = this.nextEventId = 1;
  }

  /** flying aircraft of other teams */
  hostiles(team: number): AircraftEntity[] {
    return this.aircraft.filter((e) => e.team !== team && e.alive);
  }

  /** Radar receiver warnings only. IR seekers are silent; the pilot has to see their launch/trail. */
  incoming(target: AircraftEntity): Missile[] {
    if (!target.alive || !target.ac.data.sensors?.rwr) return [];
    return this.missiles.filter((m) => {
      if (m.owner.team === target.team || m.data.seekerType !== 'arh' || !m.active) return false;
      const toward = Vec3.sub(target.curr.pos, m.pos), range = toward.length();
      if (range > 12000) return false;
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

  addDecoy(owner: AircraftEntity, kind: DecoyKind, side: number): Decoy { const decoy = new Decoy(this.nextId++, owner, kind, side); this.decoys.push(decoy); return decoy; }

  /**
   * One physics step for every entity with a controller, in id order. The player's aircraft (no controller) is
   * stepped by the Simulation before this, so the bots see it where it is now.
   */
  step(dt: number): void {
    for (const e of this.aircraft) {
      copyBodyState(e.curr, e.prev);
      if (e.controller && e.alive && e.ac.damage.severe && (e.severeFor += dt) >= Battlespace.BAILOUT_S) this.eject(e);
      if (!e.alive) e.crashedFor = Number.isNaN(e.crashedFor) ? 0 : e.crashedFor + dt;
      if (!e.controller) {
        // stepped by the Simulation already: just take its new state
        e.ac.readState(e.curr);
        continue;
      }
      if (!e.ac.crashed) e.ac.step(dt, e.alive ? e.controller.command(e, this, dt) : e.ac.cmd);
      e.ac.readState(e.curr);
    }
    this.time += dt;
    this.sensorClock += dt;
    if (this.sensorClock >= Battlespace.SENSOR_DT) {
      this.sensorClock -= Battlespace.SENSOR_DT;
      this.updateSensors();
      for (const site of this.sams) site.update(this, Battlespace.SENSOR_DT);
    }
    for (const e of this.aircraft) { e.service.step(dt); e.weapons.step(dt, this); e.gun.step(dt, this); e.countermeasures.step(dt, this); e.defense.step(dt, this); }
    for (const d of this.decoys) d.step(dt);
    for (let i = this.chutes.length - 1; i >= 0; i--) {
      const c = this.chutes[i]; c.step(dt);
      if (c.landedFor > 60) this.chutes.splice(i, 1);
    }
    for (let i = this.decoys.length - 1; i >= 0; i--) if (!this.decoys[i].alive) this.decoys.splice(i, 1);
    for (const missile of this.missiles) {
      missile.step(dt, this);
      this.resolveMissile(missile, dt);
      if (missile.dead) this.finishShot(missile);
    }
    for (let i = this.missiles.length - 1; i >= 0; i--) if (this.missiles[i].dead) this.missiles.splice(i, 1);
    this.collisions();
    for (const tanker of this.tankers) tanker.step(dt, this);
    this.carrier?.step(dt);
    for (const shell of this.shells) shell.step(dt, this);
    for (let i = this.shells.length - 1; i >= 0; i--) if (this.shells[i].dead) { this.shellPool.push(this.shells[i]); this.shells.splice(i, 1); }
    this.ground.step(dt, this.aircraft, this.seed);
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
        strength: event.kind === 'detonation' ? 1 : event.damage, modules: event.module ? [event.module] : [], weaponKind: event.bomb !== null ? 'bomb' : 'gun', bomb: event.bomb ?? undefined });
    }
    this.damageEvents();
    this.scenario.step(dt, this, this.aircraft.find((e) => e.controller === null));
    this.recorder.record(this, this.aircraft.find((e) => e.controller === null));
    this.flight.record(this);
  }

  /** The pilot leaves (a bot's after severe damage, the player's on the eject key); the jet, idle and uncontrolled, rolls
   * off and goes down, and the pilot comes down under a parachute. */
  eject(e: AircraftEntity): void {
    if (e.ejected || !e.alive) return;
    e.ejected = true;
    e.ac.canopyJettisoned = true;
    e.ac.cmd = { ...neutralCommand(), throttle: 0, roll: 0.35, pitch: -0.25, alphaLimiter: true };
    e.gun.stop(); e.countermeasures.stop(); e.defense.jammerRequested = false; e.weapons.cancel('');
    const up = e.curr.quat.rotate(new Vec3(0, 0, -1));
    this.chutes.push(new Parachute(e.id, e.curr.pos, e.curr.quat.rotate(e.curr.vel), up, e.ac.world));
  }

  /** Place a SAM site (its vehicles become ground targets on `team`); `missile` is the catalogue entry it fires. */
  /** A tanker on a racetrack from (north, east) along `heading`, at `altitude` and a true airspeed (m/s). */
  addTanker(team: number, north: number, east: number, altitude: number, heading: number, speed = 200): Tanker {
    const t = new Tanker(this.nextId++, team, north, east, altitude, heading, speed);
    this.tankers.push(t);
    return t;
  }

  addSam(system: SamSystemId, team: number, north: number, east: number, heading: number, missile: MissileData, world: World): SamSite {
    const site = new SamSite(this.nextId++, team, SAM_SYSTEMS[system], missile, north, east, heading, this.ground, world);
    this.sams.push(site);
    return site;
  }

  /** A missile's owner is still in the battle (an aircraft, or a surface-to-air site): it can support the round. */
  ownerPresent(owner: MissileOwner): boolean {
    return this.aircraft.includes(owner as AircraftEntity) || this.sams.includes(owner as SamSite);
  }

  /** Called by the shared weapon controller only after all release interlocks pass. */
  launch(owner: MissileOwner, target: AircraftEntity | null, data: MissileData, station: Station, options: MissileLaunchOptions = {}): Missile {
    const m = new Missile(this.nextId++, owner, target, data, station, options);
    this.missiles.push(m);
    this.shots.push({ missile: m.id, owner: owner.id, weapon: data.id, mode: options.mode ?? 'normal', controlledLaunch: options.controlled ?? false, designatedId: m.designatedId, started: this.time, ended: null, result: 'in-flight', impacts: [], transitions: [], metrics: null });
    this.trimShots();
    this.pushEvent({ kind: 'launch', source: owner.id, target: m.designatedId, weapon: data.id, pos: m.pos.toArray(), strength: 1, modules: [], weaponKind: 'missile', seekerType: data.seekerType, offAxis: owner.weapons.currentSolution?.offAxis ?? 0, missile: m.id, launchMode: options.mode ?? 'normal', controlledLaunch: options.controlled ?? false });
    return m;
  }
  recordRejectedLaunch(owner: AircraftEntity, weapon: string, reason: string): void {
    this.shots.push({ missile: null, owner: owner.id, weapon, mode: owner.weapons.launchMode, controlledLaunch: true, designatedId: owner.sensors.selectedId, started: this.time, ended: this.time, result: `not-launched: ${reason}`, impacts: [], transitions: [], metrics: null });
    this.trimShots();
  }
  private trimShots(): void {
    if (this.shots.length > 256) {
      const done = this.shots.findIndex((s) => s.ended !== null);
      if (done >= 0) this.shots.splice(done, 1);
    }
  }
  private finishShot(m: Missile): void {
    const shot = this.shots.find((s) => s.missile === m.id);
    if (!shot || shot.ended !== null) return;
    shot.ended = this.time;
    shot.impacts = [...new Set(this.events.filter((e) => e.kind === 'hit' && e.missile === m.id && e.target !== null).map((e) => e.target!))];
    shot.result = shot.impacts.length ? 'hit' : m.endReason ?? 'unknown';
    shot.transitions = m.transitions.map((t) => ({ ...t }));
    shot.metrics = { ...m.metrics };
  }
  fireShell(owner: AircraftEntity, data: GunData, sequence: number): void {
    if (this.shells.length >= COMBAT.guns.maxShells) return;
    this.shells.push((this.shellPool.pop() ?? new Shell()).reset(this.nextId++, owner, data, sequence));
  }
  recordGunHit(owner: AircraftEntity, target: AircraftEntity, weapon: string, pos: Vec3, module: string): void {
    this.recordDamage(target, owner, weapon);
    const key = `${owner.id}:${target.id}`;
    if (this.time - (this.gunHitTimes.get(key) ?? -Infinity) < 0.1) return;
    this.gunHitTimes.set(key, this.time);
    this.pushEvent({ kind: 'hit', source: owner.id, target: target.id, weapon, pos: pos.toArray(), strength: 0.3, modules: [module], weaponKind: 'gun' });
  }

  private emit(kind: CombatEvent['kind'], m: Missile, pos: Vec3, target: number | null = null, strength = 1, modules: string[] = []): void {
    this.pushEvent({ kind, source: m.owner.id, target, weapon: m.data.id, pos: pos.toArray(), strength, modules, weaponKind: 'missile', seekerType: m.data.seekerType, missile: m.id });
  }

  pushEvent(event: Omit<CombatEvent, 'id' | 'time'>): void {
    if (event.kind === 'hit' && event.target !== null) {
      const victim = this.aircraft.find((entity) => entity.id === event.target);
      if (victim) event.impactBody = victim.curr.quat.rotateInverse(Vec3.from(event.pos).sub(victim.curr.pos)).toArray();
    }
    this.events.push({ ...event, id: this.nextEventId++, time: this.time });
    if (this.events.length > COMBAT.events.max) this.events.splice(0, this.events.length - COMBAT.events.max);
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
      for (const e of this.aircraft) {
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
      if (armedAtImpact) this.blast(m, first);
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
        if (b.ac.crashed) continue;
        const reach = 0.5 * (a.ac.data.geometry.length_m + a.ac.data.geometry.span_m + b.ac.data.geometry.length_m + b.ac.data.geometry.span_m);
        if (Vec3.sub(a.curr.pos, b.curr.pos).length() > reach + Vec3.sub(Vec3.sub(a.curr.pos, a.prev.pos), Vec3.sub(b.curr.pos, b.prev.pos)).length()) continue;
        if (!this.touching(a, b)) continue;
        let wrecked = false;
        for (const e of [a, b]) {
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

  private blast(m: Missile, fraction: number): void {
    for (const e of this.aircraft) {
      if (!e.alive) continue;
      const p = Vec3.lerp(e.prev.pos, e.curr.pos, fraction);
      const delta = Vec3.sub(m.pos, p);
      const distance = delta.length();
      if (distance >= m.profile.burstRadius_m + e.ac.data.geometry.length_m || !lineOfSight(e.ac, m.pos, p)) continue;
      const local = e.curr.quat.rotateInverse(delta).add(e.ac.massModel.cg);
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
    for (const e of this.aircraft) {
      const last = e.lastDamage, ground = e.lastGroundDamage;
      if ((!last && !ground) || e.killRecorded) continue;
      const severity = e.ac.damage.severity;
      const rank = ['intact', 'hit', 'critical', 'severe', 'destroyed'].indexOf(severity);
      const current = this.time - (ground?.time ?? last!.time) <= COMBAT.damage.credit_s;
      const event = { source: ground?.source ?? last!.owner.id, target: e.id, weapon: ground?.weapon ?? last!.weapon, pos: e.curr.pos.toArray(), strength: 1, modules: e.ac.damage.modules.filter((m) => m.health < 0.45).map((m) => m.id) };
      if ((!e.alive || severity === 'destroyed') && current) {
        e.killRecorded = true; e.sensors.lock = null; e.weapons.cancel('AIRCRAFT DISABLED');
        if (!ground && last && last.owner.team !== e.team) last.owner.kills++;
        this.pushEvent({ ...event, kind: 'kill', ejected: e.ejected && !e.ac.crashed && !e.ac.damage.destroyed });
      } else if (rank > e.damageRank && current && (severity === 'critical' || severity === 'severe')) this.pushEvent({ ...event, kind: severity });
      e.damageRank = Math.max(e.damageRank, rank);
    }
  }

  /** every aircraft's detections, then every RWR (which needs everyone's radar state and locks) */
  updateSensors(dt = Battlespace.SENSOR_DT): void {
    for (const e of this.aircraft) e.sensors.update(this, dt);
    for (const e of this.aircraft) e.sensors.updateRwr(this);
    for (const e of this.aircraft) e.sensors.updateDatalink(this, dt);
    for (const e of this.aircraft) e.defense.updateAwareness(this, dt);
    for (const e of this.aircraft) e.gun.updateSight(this.time);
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
      shots: this.shots.map((s) => ({ ...s, impacts: [...s.impacts], transitions: s.transitions.map((t) => ({ ...t })), metrics: s.metrics ? { ...s.metrics } : null })),
    };
  }
}
