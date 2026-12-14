/** Fictional game projectile: observation-driven states, bounded steering and shared authored flight curves. */
import type { MissileData } from '../data/weaponSchema';
import type { Station } from '../stores/Stores';
import { Vec3 } from '../math/vec3';
import { Quat } from '../math/quat';
import { DEG } from '../units';
import type { AircraftEntity, Battlespace, GhostDriver } from './Battlespace';
import type { BodyState } from '../body/RigidBody6DOF';
import type { World } from '../World';
import type { GuidanceSupport } from './Sensors';
import type { Decoy } from './Countermeasures';
import { lineOfSight } from './Sensors';
import { COMBAT, missileProfile, type MissileProfile } from './tuning';
import { insideIllumination, seekerCandidates, slewDirection, type SeekerCandidate, type SeekerIllumination } from './seeker';
import { gameLoft, gameMotor, gameRouteScale, gameSpeedChange, gameTurnBudget, isDualPulse, type MissileFlightPhase } from './missileFlight';
import { seededSample } from './random';
import type { LaunchMode } from './missileProfileSchema';
export type { LaunchMode } from './missileProfileSchema';

export type LaunchCueSource = 'radar' | 'irst' | 'hmd' | 'nose' | 'datalink' | 'emitter';
export interface MissileLaunchOptions {
  /** Set only by WeaponControl after preparation and release interlocks; direct fixtures omit it. */
  controlled?: boolean;
  mode?: LaunchMode;
  designatedId?: number | null;
  cuePosition?: Vec3 | null;
  cueVelocity?: Vec3 | null;
  cueDirection?: Vec3;
  source?: LaunchCueSource;
}
/**
 * Who launched a missile and keeps supporting it: an aircraft, or a surface-to-air site. Only what the missile reads —
 * its launch state, the terrain for lines of sight, the radar support of a semi-active or datalinked round — and the
 * kill tally it is credited with.
 */
export interface MissileOwner {
  readonly id: number;
  readonly team: number;
  readonly name: string;
  readonly curr: BodyState;
  readonly alive: boolean;
  kills: number;
  readonly ac: { readonly world: World; readonly massModel: { readonly cg: Vec3 } };
  readonly sensors: {
    guidanceSupport(targetId: number, allowDatalink?: boolean, allowIrst?: boolean): GuidanceSupport | null;
    readonly lock: { readonly id: number } | null;
    readonly radarOn: boolean;
    readonly config: { readonly radar: { readonly beam_deg: number } };
  };
  readonly weapons: { readonly seekerDirection: Vec3; readonly currentSolution?: { readonly offAxis?: number } };
}

export type GuidanceState = 'ejected' | 'search' | 'midcourse' | 'active' | 'infrared' | 'illuminated' | 'hoj' | 'memory' | 'lost' | 'decoy';
export interface GuidanceTransition { age: number; from: GuidanceState; to: GuidanceState; reason: string; capturedId?: number | null; }
export interface MissilePlayerStatus {
  status: string;
  positionKnown: boolean;
  tracking: 'unknown' | 'search' | 'track' | 'memory' | 'lost';
  timeToActive: number | null;
  timeToImpact: number | null;
  estimated: boolean;
  targetId: number | null;
  source: LaunchMode;
}

export class Missile {
  readonly pos = new Vec3();
  readonly prevPos = new Vec3();
  readonly vel = new Vec3();
  readonly quat = new Quat();
  readonly prevQuat = new Quat();
  readonly targetPos = new Vec3();
  readonly targetVel = new Vec3();
  readonly targetAcc = new Vec3();
  readonly seekerDirection = new Vec3();
  readonly steering = new Vec3();
  readonly initialDirection = new Vec3();
  readonly designatedId: number | null;
  readonly launchMode: LaunchMode;
  readonly cueSource: LaunchCueSource;
  readonly launchAltitude: number;
  readonly transitions: GuidanceTransition[] = [];
  readonly metrics = { minRangeToDesignated_m: null as number | null, targetChanges: 0, decoyCaptures: 0, timeWithoutObservation_s: 0, maxSpeed_ms: 0, terminalSpeed_ms: 0 };
  /** Current onboard aircraft capture, not the launch designation. Null while searching, cued or following a decoy. */
  target: AircraftEntity | null;
  age = 0;
  /** The radar transmitter is on; this does not mean the onboard seeker currently holds a target. */
  active = false;
  linkReleased = false;
  guidance: GuidanceState = 'ejected';
  flightPhase: MissileFlightPhase = 'ejected';
  dead = false;
  endReason: string | null = null;
  decoy: Decoy | null = null;
  /** multiplayer: another machine flies this missile; it is only drawn and warned of here */
  ghost: GhostDriver | null = null;
  /** True when a GPS-INS missile is currently flying through an active GNSS jamming bubble. */
  gnssJammed = false;
  /** Accumulated inertial navigation position uncertainty (m) during un-updated autonomous midcourse. */
  insDrift_m = 0;
  readonly ignitionDelay: number;
  readonly profile: MissileProfile;
  private memoryAge = 0;
  private insTime = 0;
  private readonly insDriftDir = new Vec3();
  private pulse2Start: number | undefined = undefined;
  private seekerClock = 0;
  private observedSource = 0;
  private observedAt = -1;
  private lastTrackedId: number | null = null;
  private candidateId: number | null = null;
  private candidateDwell = 0;
  private hasEstimate = false;
  private bearingOnly = false;
  private emitterAge = Infinity;
  private randomSeed = 0;
  private decoyCandidate = -1;
  private decoyDwell = 0;
  private illumination: SeekerIllumination | null = null;
  private readonly accSample = new Vec3();
  private readonly forward = new Vec3();
  private readonly desired = new Vec3();
  private readonly accel = new Vec3();

  constructor(readonly id: number, readonly owner: MissileOwner, target: AircraftEntity | null, readonly data: MissileData, station: Station, options: MissileLaunchOptions = {}) {
    this.profile = missileProfile(data);
    this.launchMode = options.mode ?? 'normal';
    this.designatedId = options.designatedId !== undefined ? options.designatedId : target?.id ?? null;
    this.cueSource = options.source ?? (data.seekerType === 'ir' ? 'nose' : 'radar');
    this.target = this.launchMode === 'normal' && data.seekerType === 'ir' ? target : null;
    this.lastTrackedId = this.target?.id ?? null;
    const s = owner.curr;
    s.quat.rotate(Vec3.sub(station.pos, owner.ac.massModel.cg), this.pos).add(s.pos);
    this.launchAltitude = -this.pos.z;
    s.quat.rotate(s.vel, this.vel);
    this.ignitionDelay = station.launch === 'rail' ? 0 : COMBAT.launch.ejectDelay_s;
    const kick = station.launch === 'rail' ? new Vec3(COMBAT.launch.railSpeed_ms, 0, 0) : new Vec3(0, 0, COMBAT.launch.ejectSpeed_ms);
    this.vel.add(s.quat.rotate(kick));
    this.quat.copy(s.quat); this.prevQuat.copy(this.quat); this.prevPos.copy(this.pos);
    if (options.cueDirection) this.seekerDirection.copy(options.cueDirection).normalize();
    else owner.curr.quat.rotate(owner.weapons.seekerDirection, this.seekerDirection);
    if (this.seekerDirection.lengthSq() < 0.5) owner.curr.quat.rotate(new Vec3(1, 0, 0), this.seekerDirection);
    this.initialDirection.copy(this.seekerDirection);
    const allowIrSupport = data.seekerType === 'ir' && this.launchMode === 'loal' && this.profile.datalink !== 'none';
    const support = this.designatedId === null || (data.seekerType === 'ir' && !allowIrSupport)
      ? null : owner.sensors.guidanceSupport(this.designatedId, this.launchMode === 'datalink' || allowIrSupport, allowIrSupport);
    if (options.cuePosition) {
      this.targetPos.copy(options.cuePosition); this.targetVel.copy(options.cueVelocity ?? new Vec3()); this.hasEstimate = true;
    } else if (support && this.launchMode !== 'boresight' && this.launchMode !== 'hoj') {
      this.targetPos.copy(support.position).addScaled(support.velocity, support.age); this.targetVel.copy(support.velocity); this.hasEstimate = true;
    } else if (this.target) {
      this.targetPos.copy(this.target.curr.pos); this.target.curr.quat.rotate(this.target.curr.vel, this.targetVel); this.hasEstimate = true;
    } else this.targetPos.copy(this.pos).addScaled(this.initialDirection, this.profile.seekRange_m);
    this.bearingOnly = this.launchMode === 'hoj';
    if (this.bearingOnly && options.cueDirection) this.emitterAge = 0;
    this.metrics.maxSpeed_ms = this.vel.length();
  }

  get motorAcceleration(): number { return gameMotor(this.profile, this.age - this.ignitionDelay, this.pulse2Start); }
  get motorOn(): boolean { return this.motorAcceleration > 0; }
  get armed(): boolean { return this.age >= this.ignitionDelay + this.data.fuze.armTime_s; }
  get hasObservation(): boolean { return this.observedAt >= 0 && this.memoryAge <= COMBAT.guidance.update_s * 2 && !this.bearingOnly; }
  /** A reserved channel belongs to the initial designation, never to an accidentally captured object. */
  get supporting(): boolean { return this.data.seekerType === 'arh' && this.designatedId !== null && ['normal', 'datalink'].includes(this.launchMode) && !this.active && !this.linkReleased && !this.dead; }

  private transition(to: GuidanceState, reason: string): void {
    if (to === this.guidance && reason !== 'capture-changed') return;
    this.transitions.push({ age: this.age, from: this.guidance, to, reason, capturedId: this.target?.id ?? this.decoy?.id ?? null });
    if (this.transitions.length > 128) this.transitions.shift();
    this.guidance = to;
  }

  /** Bounded game prediction follows successive observations; missing observations cannot read the world's target. */
  private observe(pos: Vec3, velocity: Vec3, source = 0): void {
    const gap = this.age - this.observedAt;
    if (source !== 0 && source === this.observedSource && gap > 0.02 && gap < 0.3) {
      this.accSample.copy(velocity).sub(this.targetVel).scale(1 / gap);
      this.targetAcc.addScaled(this.accSample.sub(this.targetAcc), 1 - Math.exp(-gap / 0.25));
      const a = this.targetAcc.length();
      if (a > Missile.MAX_TARGET_ACC) this.targetAcc.scale(Missile.MAX_TARGET_ACC / a);
    } else this.targetAcc.set(0, 0, 0);
    this.observedSource = source; this.observedAt = this.age;
    this.targetPos.copy(pos); this.targetVel.copy(velocity); this.memoryAge = 0; this.insTime = 0; this.insDrift_m = 0; this.hasEstimate = true; this.bearingOnly = false;
  }
  static readonly MAX_TARGET_ACC = 12 * 9.81;

  private pickAircraft(candidates: SeekerCandidate[]): SeekerCandidate | null {
    const best = candidates[0];
    if (!best) { this.candidateId = null; this.candidateDwell = 0; return null; }
    const held = candidates.find((c) => c.aircraft.id === this.lastTrackedId);
    if (held && (best === held || best.score < held.score * this.profile.search.switchMargin)) {
      this.candidateId = null; this.candidateDwell = 0; return held;
    }
    if (this.candidateId === best.aircraft.id) this.candidateDwell += COMBAT.guidance.update_s;
    else { this.candidateId = best.aircraft.id; this.candidateDwell = COMBAT.guidance.update_s; }
    const dwell = this.lastTrackedId === null ? this.profile.search.capture_s : this.profile.search.switch_s;
    return this.candidateDwell + 1e-8 >= dwell ? best : held ?? null;
  }

  private observeEmitter(world: Battlespace, nose: Vec3, automatic = false): boolean {
    const cone = automatic ? Math.min(this.profile.gimbal_deg, this.profile.fov_deg * 2.5) : this.profile.fov_deg;
    let best: AircraftEntity | null = null, alignment = Math.cos(cone * DEG);
    for (const e of world.aircraft) {
      if (e === this.owner || !e.alive || !e.defense.jammerActive || !e.defense.jammerRadiatesToward(this.pos)) continue;
      const d = Vec3.sub(e.curr.pos, this.pos), distance = d.length(); d.scale(1 / Math.max(distance, 1));
      if (distance > COMBAT.defense.jammerRange_m || nose.dot(d) < Math.cos(this.profile.gimbal_deg * DEG) || this.seekerDirection.dot(d) <= alignment || !lineOfSight(this.owner.ac, this.pos, e.curr.pos)) continue;
      alignment = this.seekerDirection.dot(d); best = e;
    }
    if (!best) return false;
    // Only a direction is an observation: no emitter position, velocity, range or affiliation is retained.
    const bearing = Vec3.sub(best.curr.pos, this.pos).normalize();
    slewDirection(this.seekerDirection, bearing, this.profile.trackRate_degs * DEG * COMBAT.guidance.update_s);
    this.initialDirection.copy(this.seekerDirection);
    this.targetPos.copy(this.pos).addScaled(this.initialDirection, this.profile.seekRange_m);
    this.targetVel.set(0, 0, 0); this.targetAcc.set(0, 0, 0); this.target = null;
    this.emitterAge = 0; this.memoryAge = 0; this.bearingOnly = true; this.hasEstimate = false;
    this.transition('hoj', automatic ? 'auto-hoj-jammed' : 'emitter-bearing'); return true;
  }

  private searchDirection(): void {
    const p = this.profile;
    const toTarget = this.hasEstimate ? Vec3.sub(this.targetPos, this.pos) : null;
    const range = toTarget ? Math.max(toTarget.length(), 1) : this.profile.seekRange_m;
    const centre = toTarget ? toTarget.scale(1 / range) : this.initialDirection;
    const scanning = !this.hasObservation && (this.memoryAge > p.memory_s || this.insDrift_m > 15);
    if (!scanning) { slewDirection(this.seekerDirection, centre, p.trackRate_degs * DEG * COMBAT.guidance.update_s); return; }
    const tangent = new Vec3(0, 0, 1).cross(centre).normalize();
    if (tangent.lengthSq() < 0.1) tangent.set(0, 1, 0);
    // Widen terminal search basket when autonomous INS uncertainty grows
    const driftSpreadDeg = this.insDrift_m > 0 ? Math.atan2(this.insDrift_m * 1.5, Math.max(range, 500)) / DEG : 0;
    const baseWidth = this.data.seekerType === 'ir' && this.launchMode === 'loal' && !this.hasEstimate
      ? Math.max(p.search.scanWidth_deg, 32)
      : p.search.scanWidth_deg;
    const scanHalfDeg = Math.min(p.gimbal_deg * 0.75, baseWidth + driftSpreadDeg);
    const angle = Math.sin(this.age * 2 * Math.PI / p.search.scanPeriod_s) * scanHalfDeg * DEG;
    const look = centre.clone().scale(Math.cos(angle)).addScaled(tangent, Math.sin(angle)).normalize();
    slewDirection(this.seekerDirection, look, p.trackRate_degs * DEG * COMBAT.guidance.update_s);
  }

  private sense(world: Battlespace): void {
    const p = this.profile, type = this.data.seekerType;
    this.randomSeed = world.seed;
    const nose = this.quat.rotate(new Vec3(1, 0, 0));
    const irLoal = type === 'ir' && this.launchMode === 'loal';
    const allowDatalink = this.launchMode === 'datalink' || irLoal;
    const support = this.designatedId !== null && this.owner.alive && world.ownerPresent(this.owner)
      ? this.owner.sensors.guidanceSupport(this.designatedId, allowDatalink, irLoal) : null;
    const hasUplink = this.data.guidance.datalink || p.datalink !== 'none';
    const arhMidcourse = type === 'arh' && !this.active && !this.linkReleased && !!support && hasUplink && ['normal', 'datalink'].includes(this.launchMode);
    const irMidcourse = irLoal && !this.linkReleased && !!support && hasUplink && this.target === null;
    const midcourse = arhMidcourse || irMidcourse;
    const updatePosition = support ? support.position.clone().addScaled(support.velocity, support.age) : null;
    this.illumination = type === 'sarh' && support?.kind === 'stt' && updatePosition
      ? { origin: this.owner.curr.pos, direction: Vec3.sub(updatePosition, this.owner.curr.pos).normalize(), halfAngle_deg: this.owner.sensors.config.radar.beam_deg } : null;
    if (midcourse && updatePosition) slewDirection(this.seekerDirection, Vec3.sub(updatePosition, this.pos).normalize(), p.trackRate_degs * DEG * COMBAT.guidance.update_s);
    if (type === 'arh' && !this.active && (this.launchMode === 'boresight' || this.hasEstimate && Vec3.sub(this.targetPos, this.pos).length() <= p.seekRange_m)) this.active = true;
    this.gnssJammed = p.navigation === 'gps-ins' && world.gnssJammedAt(this.pos);
    const sensorLive = type !== 'sarh' || support?.kind === 'stt';
    const candidates = sensorLive ? seekerCandidates(this.data, p, this.owner, world.aircraft, this.pos, nose, this.seekerDirection, this.illumination) : [];
    const candidate = this.pickAircraft(candidates);

    if (this.decoy && this.decoy.alive) {
      const d = Vec3.sub(this.decoy.pos, this.pos), distance = Math.max(d.length(), 1); d.scale(1 / distance);
      const inView = sensorLive && this.decoy.signal > 0 && distance <= p.seekRange_m * 1.25
        && nose.dot(d) >= Math.cos(p.gimbal_deg * DEG) && this.seekerDirection.dot(d) >= Math.cos(p.fov_deg * DEG)
        && lineOfSight(this.owner.ac, this.pos, this.decoy.pos)
        && (type !== 'sarh' || insideIllumination(this.owner, this.decoy.pos, this.illumination));
      const recovered = !!candidate && this.decoyExcess(this.decoy, candidate.signal, candidate.range, distance, d, candidate.velocity, type !== 'ir') < (type === 'ir' ? 1 : this.decoyThreshold(this.decoy));
      if (inView && !recovered) {
        slewDirection(this.seekerDirection, d, p.trackRate_degs * DEG * COMBAT.guidance.update_s);
        this.target = null; this.observe(this.decoy.pos, this.decoy.vel, -this.decoy.id); this.transition('decoy', 'decoy-observation'); return;
      }
      this.decoy = null; this.decoyDwell = 0; this.decoyCandidate = -1;
    } else this.decoy = null;

    const imaging = type === 'ir' && p.imaging;
    if (candidate && imaging && this.flareOnImage(world, candidate)) {
      this.target = null; this.searchDirection();
      this.transition(this.memoryAge <= p.memory_s ? 'memory' : 'lost', 'image-obscured'); return;
    }
    if (candidate) {
      const wasHoj = this.guidance === 'hoj';
      const changed = (this.lastTrackedId ?? this.designatedId) !== null && (this.lastTrackedId ?? this.designatedId) !== candidate.aircraft.id;
      if (changed) this.metrics.targetChanges++;
      this.target = candidate.aircraft; this.lastTrackedId = candidate.aircraft.id;
      if (type === 'arh') this.active = true;
      slewDirection(this.seekerDirection, candidate.direction, p.trackRate_degs * DEG * COMBAT.guidance.update_s);
      this.observe(candidate.aircraft.curr.pos, candidate.velocity, candidate.aircraft.id);
      this.transition(
        type === 'ir' ? 'infrared' : type === 'arh' ? 'active' : 'illuminated',
        wasHoj ? 'burn-through-handover' : changed ? 'capture-changed' : 'seeker-observation',
      );
      if (!imaging) this.considerDecoys(world, candidate, nose);
      return;
    }
    this.target = null;
    if (midcourse && updatePosition && support) {
      this.observe(updatePosition, support.velocity);
      const reason = support.kind === 'datalink' ? 'teammate-observation' : support.kind === 'irst' ? 'irst-observation' : 'radar-observation';
      this.transition('midcourse', reason);
      return;
    }
    if (this.launchMode === 'hoj' && !this.active && this.observeEmitter(world, nose, false)) return;
    // Automatic ARH Home-On-Jam fallback when onboard radar is denied by jamming outside burn-through
    if (type === 'arh' && this.active && p.modes.includes('hoj') && this.observeEmitter(world, nose, true)) return;
    if (sensorLive && !imaging && this.considerDecoys(world, null, nose)) return;

    // Autonomous INS / GPS-INS midcourse navigation when datalink drops before seeker handover
    const autonomousIns = p.navigation !== 'none' && this.hasEstimate && !this.active
      && ((type === 'arh' && ['normal', 'datalink'].includes(this.launchMode)) || irLoal);
    if (autonomousIns) {
      const stepDt = COMBAT.guidance.update_s;
      this.insTime += stepDt;
      if (this.insDriftDir.lengthSq() < 0.1) {
        const az = seededSample(world.seed, 'ins:az', this.id, 0, 1) * Math.PI * 2;
        const el = (seededSample(world.seed, 'ins:el', this.id, 0, 2) - 0.5) * 0.4;
        this.insDriftDir.set(Math.cos(az) * Math.cos(el), Math.sin(az) * Math.cos(el), Math.sin(el)).normalize();
      }
      const gpsBounded = p.navigation === 'gps-ins' && !this.gnssJammed;
      const driftRate = gpsBounded ? 0.8 : (p.navigation === 'gps-ins' ? 2.2 : 3.2) + 0.35 * this.insTime;
      const deltaDrift = driftRate * stepDt;
      this.insDrift_m += deltaDrift;
      this.targetPos.addScaled(this.insDriftDir, deltaDrift);
      if (this.memoryAge > p.memory_s) {
        this.targetAcc.set(0, 0, 0);
        this.linkReleased = true;
      }
      this.searchDirection();
      const rel = Vec3.sub(this.targetPos, this.pos);
      const overshot = rel.dot(this.vel) < 0 && rel.length() < p.seekRange_m * 0.5;
      if (overshot) {
        this.transition('lost', 'ins-basket-missed');
      } else {
        const insReason = this.gnssJammed ? 'ins-gnss-jammed' : p.navigation === 'gps-ins' ? 'gps-ins-midcourse' : 'ins-midcourse';
        this.transition('memory', insReason);
      }
      return;
    }

    this.searchDirection();
    const remembered = this.hasEstimate ? this.memoryAge <= p.memory_s : this.bearingOnly && this.emitterAge <= p.search.emitterMemory_s;
    const state = remembered ? 'memory' : this.observedAt < 0 && !this.hasEstimate && !this.bearingOnly ? 'search' : 'lost';
    this.transition(state, type === 'sarh' && support?.kind !== 'stt' ? 'illumination-unavailable' : this.bearingOnly ? 'emitter-silent' : 'observation-unavailable');
    if (state === 'lost') {
      this.targetAcc.set(0, 0, 0);
      if (type === 'arh') this.linkReleased = true;
    }
  }

  private decoyExcess(d: Decoy, signal: number, targetRange: number, distance: number, direction: Vec3, targetVel: Vec3, discriminate: boolean): number {
    const cm = COMBAT.countermeasures, ir = d.kind === 'flare';
    let margin = 1;
    if (discriminate) {
      const mismatch = Vec3.sub(targetVel, d.vel, this.accSample);
      const separation = Math.min(1, (ir ? mismatch.length() : Math.abs(mismatch.dot(direction))) / (ir ? cm.discrimination_ms : cm.radarDiscrimination_ms));
      margin = ir ? 1 + cm.irRejection * this.profile.rejection * separation : 10 ** (cm.radarRejection_dB * this.profile.rejection * separation / 10);
    }
    return d.signal / Math.max(signal, 1e-6) * (targetRange / distance) ** 2 / margin;
  }

  private flareOnImage(world: Battlespace, candidate: SeekerCandidate): boolean {
    // Focal Plane Array (FPA) imaging IR: spatially separates point-source flares outside the target silhouette
    // bloom cone; only co-located flares overlapping the airframe silhouette saturate the FPA pixels into memory coasting.
    const fpa = this.profile.fpa;
    const span = candidate.aircraft.ac.data.geometry.span_m ?? 12;
    const targetAngularRadius = Math.atan2(span * 0.6, Math.max(candidate.range, 50));
    const sensorBloom = fpa ? (fpa.bloomDeg * 2.4 + fpa.ifov_mrad * 0.5) * DEG : (COMBAT.countermeasures.imagingGate_deg * 0.7 + (1 - this.profile.rejection) * 2.5) * DEG;
    const bloomHalfAngle = Math.max(1.3 * DEG, Math.min(4.5 * DEG, targetAngularRadius + sensorBloom));
    const cosCone = Math.cos(bloomHalfAngle);
    const dualBandFactor = fpa && fpa.spectralBands >= 2 ? 1.15 : 1.0;
    let bloomLoad = 0;
    for (const d of world.decoys) {
      if (d.kind !== 'flare' || !d.alive || d.signal <= 0) continue;
      const v = Vec3.sub(d.pos, this.pos), distance = Math.max(v.length(), 1); v.scale(1 / distance);
      if (distance > this.profile.seekRange_m * 1.25) continue;
      const dot = v.dot(candidate.direction);
      if (dot < cosCone || !lineOfSight(this.owner.ac, this.pos, d.pos)) continue;
      const sepAngle = Math.acos(Math.max(-1, Math.min(1, dot)));
      const overlap = Math.max(0.1, Math.min(1, 1 - (sepAngle / bloomHalfAngle) ** 2));
      const excess = this.decoyExcess(d, candidate.signal, candidate.range, distance, v, candidate.velocity, true);
      if (excess > 0.35) bloomLoad += excess * overlap;
    }
    const saturationThreshold = (1.2 + this.profile.rejection * 1.2) * dualBandFactor;
    return bloomLoad >= saturationThreshold;
  }

  private decoyThreshold(d: Decoy): number {
    if (d.kind !== 'chaff') return 1;
    const x = Math.sin(this.id * 12.9898 + d.id * 78.233 + this.randomSeed * 4.137) * 43758.5453;
    return 10 ** ((x - Math.floor(x) - 0.5) * COMBAT.countermeasures.chaffSpread_log10);
  }

  private considerDecoys(world: Battlespace, candidate: SeekerCandidate | null, nose: Vec3): boolean {
    const p = this.profile, kind = this.data.seekerType === 'ir' ? 'flare' : 'chaff';
    let best: Decoy | null = null, bestExcess = 1;
    for (const d of world.decoys) {
      if ((d.kind !== kind && !(kind === 'chaff' && d.kind === 'towed')) || !d.alive || d.signal <= 0) continue;
      const v = Vec3.sub(d.pos, this.pos), distance = Math.max(v.length(), 1); v.scale(1 / distance);
      if (distance > p.seekRange_m * 1.25 || nose.dot(v) < Math.cos(p.gimbal_deg * DEG) || this.seekerDirection.dot(v) < Math.cos(p.fov_deg * DEG) || !lineOfSight(this.owner.ac, this.pos, d.pos)) continue;
      if (this.data.seekerType === 'sarh' && !insideIllumination(this.owner, d.pos, this.illumination)) continue;
      const excess = candidate ? this.decoyExcess(d, candidate.signal, candidate.range, distance, v, candidate.velocity, true) / this.decoyThreshold(d) : d.signal / (1 + distance / p.seekRange_m);
      if (excess > bestExcess) { bestExcess = excess; best = d; }
    }
    if (!best) { this.decoyDwell = 0; this.decoyCandidate = -1; return false; }
    this.decoyDwell = this.decoyCandidate !== -1 ? this.decoyDwell + COMBAT.guidance.update_s : 0;
    this.decoyCandidate = best.id;
    if (this.decoyDwell < 0.1 + p.rejection * 0.2) return false;
    this.metrics.decoyCaptures++; this.decoy = best; this.target = null;
    if (this.data.seekerType === 'arh') this.active = true;
    this.observe(best.pos, best.vel, -best.id); this.transition('decoy', 'decoy-capture'); return true;
  }

  step(dt: number, world: Battlespace): void {
    this.prevPos.copy(this.pos); this.prevQuat.copy(this.quat);
    this.age += dt; this.memoryAge += dt; this.emitterAge += dt;
    if (this.hasEstimate) this.targetPos.addScaled(this.targetVel, dt);
    this.seekerClock -= dt;
    if (this.age >= this.ignitionDelay && this.seekerClock <= 0) { this.sense(world); this.seekerClock = COMBAT.guidance.update_s; }
    const p = this.profile, speed = this.vel.length(), altitude = -this.pos.z;
    this.forward.copy(this.vel).scale(1 / Math.max(speed, 1));
    this.accel.set(0, 0, COMBAT.guidance.gravity_ms2);
    this.desired.set(0, 0, 0);
    if (this.age < this.ignitionDelay) this.transition('ejected', 'ejection');
    else {
      const range = this.hasEstimate ? Vec3.sub(this.targetPos, this.pos, this.desired).length() : 0;
      const loft = gameLoft(p, range, this.age - this.ignitionDelay, this.hasEstimate && !this.bearingOnly);
      this.flightPhase = loft.phase;
      if (this.hasEstimate) {
        const closing = (this.vel.dot(this.desired) - this.targetVel.dot(this.desired)) / Math.max(range, 1);
        const lead = Math.min(p.flight.prediction_s, range / Math.max(closing, 150));
        this.desired.addScaled(this.targetVel, lead).addScaled(this.targetAcc, 0.5 * lead * lead);
        if (loft.offset > 0) {
          // A nearby game waypoint creates an actual elevated route, rather than barely lifting a distant target.
          const horizontal = Math.hypot(this.desired.x, this.desired.y);
          const ahead = Math.min(horizontal, gameRouteScale(p) * p.flight.routeLookAhead);
          const routeAltitude = Math.max(this.launchAltitude, -this.targetPos.z) + loft.offset;
          this.desired.x *= ahead / Math.max(horizontal, 1); this.desired.y *= ahead / Math.max(horizontal, 1);
          this.desired.z = -routeAltitude - this.pos.z;
          if (loft.offset >= p.loft_m * 0.95 && altitude < routeAltitude - p.loft_m * 0.2) this.flightPhase = 'climb';
        }
      } else this.desired.copy(this.bearingOnly && this.emitterAge <= p.search.emitterMemory_s ? this.initialDirection : this.seekerDirection);
      this.desired.normalize().scale(speed).sub(this.vel).scale(1 / p.response_s);
      this.desired.addScaled(this.forward, -this.desired.dot(this.forward));
      const limit = gameTurnBudget(p, speed, altitude, this.motorOn && this.data.aero.tvc_deg > 0), demand = this.desired.length();
      if (demand > limit) this.desired.scale(limit / Math.max(demand, 1));
      Vec3.lerp(this.steering, this.desired, 1 - Math.exp(-dt / p.response_s), this.steering);
      this.steering.addScaled(this.forward, -this.steering.dot(this.forward));
      this.accel.add(this.steering);
      if (speed >= 80) Quat.fromTo(new Vec3(1, 0, 0), this.forward, this.quat);
    }
    const poweredAge = this.age - this.ignitionDelay;
    if (this.pulse2Start === undefined && isDualPulse(p) && poweredAge >= p.motor[0][0]) {
      const estRange = this.hasEstimate ? Vec3.sub(this.targetPos, this.pos).length() : Infinity;
      const maxCoastEnd = p.motor[0][0] + p.motor[1][0];
      if (poweredAge >= maxCoastEnd || (poweredAge >= p.motor[0][0] + 2.0 && (estRange <= p.seekRange_m * 1.25 || speed < 520))) {
        this.pulse2Start = poweredAge;
      }
    }
    const turning = this.steering.length() / Math.max(speed, 1);
    const motor = this.motorAcceleration;
    const thrustDirection = speed < 80 ? this.quat.rotate(new Vec3(1, 0, 0)) : this.forward;
    this.accel.addScaled(thrustDirection, motor).addScaled(this.forward, gameSpeedChange(p, speed, altitude, poweredAge, turning, this.pulse2Start) - motor);
    this.vel.addScaled(this.accel, dt); this.pos.addScaled(this.vel, dt);
    this.metrics.maxSpeed_ms = Math.max(this.metrics.maxSpeed_ms, this.vel.length()); this.metrics.terminalSpeed_ms = this.vel.length();
    if (!this.hasObservation) this.metrics.timeWithoutObservation_s += dt;
    // Evaluation only: this metric is never read by guidance, the pilot, the UI or the AI.
    const designated = this.designatedId === null ? undefined : world.aircraft.find((e) => e.id === this.designatedId);
    if (designated) this.metrics.minRangeToDesignated_m = Math.min(this.metrics.minRangeToDesignated_m ?? Infinity, Vec3.sub(designated.curr.pos, this.pos).length());
  }

  /** Player-safe presentation. IR has no return channel, including after an accidental capture. */
  playerStatus(): MissilePlayerStatus {
    const common = { positionKnown: false, timeToActive: null as number | null, timeToImpact: null as number | null, estimated: true, targetId: this.designatedId, source: this.launchMode };
    if (this.data.seekerType === 'ir') return { ...common, status: 'AWAY', tracking: 'unknown' };
    const support = this.designatedId !== null && this.owner.alive ? this.owner.sensors.guidanceSupport(this.designatedId, this.launchMode === 'datalink') : null;
    if (this.data.seekerType === 'sarh') return { ...common, status: support?.kind === 'stt' ? 'ILLUMINATING' : 'SUPPORT LOST', tracking: 'unknown' };
    const telemetry = this.profile.telemetry === 'status' && this.owner.alive;
    if (!telemetry) return { ...common, status: 'AWAY', tracking: 'unknown' };
    common.positionKnown = true;
    if (this.profile.datalink === 'two-way' && (this.guidance === 'active' || this.guidance === 'midcourse')) common.estimated = false;
    const tracking = this.guidance === 'active' ? 'track' : this.guidance === 'memory' ? 'memory' : this.guidance === 'lost' ? 'lost' : 'search';
    const status = this.guidance === 'midcourse' ? this.launchMode === 'datalink' ? 'TEAM LINK' : 'MIDCOURSE'
      : this.guidance === 'hoj' ? (this.active ? 'AUTO HOJ' : 'EMITTER CUE')
      : this.active ? tracking === 'track' ? 'ACTIVE TRACK' : tracking === 'memory' ? 'ACTIVE MEMORY' : tracking === 'lost' ? 'ACTIVE LOST' : 'ACTIVE SEARCH'
      : this.guidance === 'memory' && this.linkReleased && this.profile.navigation !== 'none'
        ? (this.gnssJammed ? 'INS (GNSS JAM)' : this.profile.navigation === 'gps-ins' ? 'GPS-INS' : 'INS')
      : this.linkReleased ? 'LINK LOST' : this.guidance === 'memory' ? 'MEMORY' : 'SEARCHING';
    if (this.hasObservation && this.decoy === null && this.hasEstimate) {
      const rel = Vec3.sub(this.targetPos, this.pos), distance = rel.length();
      const closing = Vec3.sub(this.vel, this.targetVel).dot(rel) / Math.max(distance, 1);
      if (closing > 0) {
        if (this.guidance === 'active' && this.target?.id === this.designatedId) common.timeToImpact = distance / closing;
        else if (this.guidance === 'midcourse') common.timeToActive = Math.max(0, (distance - this.profile.seekRange_m) / closing);
      }
    }
    return { ...common, status, tracking };
  }

  snapshot() {
    return { id: this.id, owner: this.owner.id, target: this.target?.id ?? null, designatedId: this.designatedId, launchMode: this.launchMode, weapon: this.data.id, pos: this.pos.toArray(), vel: this.vel.toArray(), age: this.age, guidance: this.guidance, active: this.active, linkReleased: this.linkReleased, gnssJammed: this.gnssJammed, insDrift_m: this.insDrift_m, decoy: this.decoy?.id ?? null, motor: this.motorOn, flightPhase: this.flightPhase, targetEstimate: this.hasEstimate ? this.targetPos.toArray() : null, endReason: this.endReason, metrics: { ...this.metrics }, transitions: this.transitions.map((t) => ({ ...t })) };
  }
}

/** Relative segment/sphere entry time, including both objects' motion; prevents high-speed tunnelling. */
export function sweptHit(a0: Vec3, a1: Vec3, b0: Vec3, b1: Vec3, radius: number): number | null {
  const r = Vec3.sub(a0, b0);
  const d = Vec3.sub(a1, a0).sub(Vec3.sub(b1, b0));
  const c = r.lengthSq() - radius * radius;
  if (c <= 0) return 0;
  const aa = d.lengthSq();
  if (aa < 1e-12) return null;
  const b = r.dot(d);
  const disc = b * b - aa * c;
  if (disc < 0) return null;
  const t = (-b - Math.sqrt(disc)) / aa;
  return t >= 0 && t <= 1 ? t : null;
}

/** Distance from a point to a local-space part box (0 inside). */
export function boxDistance(p: Vec3, centre: Vec3, half: Vec3): number {
  return Math.hypot(Math.max(0, Math.abs(p.x - centre.x) - half.x), Math.max(0, Math.abs(p.y - centre.y) - half.y), Math.max(0, Math.abs(p.z - centre.z) - half.z));
}

/** Segment entry into a local-space part box (the shape moves with the target aircraft). */
export function sweptBox(a: Vec3, b: Vec3, centre: Vec3, half: Vec3, padding = 0): number | null {
  let enter = 0, exit = 1;
  for (const axis of ['x', 'y', 'z'] as const) {
    const d = b[axis] - a[axis], start = a[axis] - centre[axis], extent = half[axis] + padding;
    if (Math.abs(d) < 1e-9) { if (Math.abs(start) > extent) return null; continue; }
    const x = (-extent - start) / d, y = (extent - start) / d;
    enter = Math.max(enter, Math.min(x, y)); exit = Math.min(exit, Math.max(x, y));
    if (enter > exit) return null;
  }
  return enter;
}
