/**
 * Airborne Warning and Control System (AWACS) combat entity:
 *  - E-3A Sentry (AN/APY-2 rotating S-band rotodome, ~420 km vs 5 m², NATO Link 16 / IFDL / MADL gateway);
 *  - A-50U Mainstay (Shmel-M rotating S-band rotodome, ~380 km vs 5 m², TKS-2 gateway);
 *  - KJ-500 / KJ-2000 (fixed 3-face AESA S-band radome, ~440 km vs 5 m², JIDS / TKS-2 gateway).
 *
 * Unlike a scripted-only ambient aircraft, AWACS is a full combat entity:
 *  - Detectable on hostile fighter radar, IRST, DAS, and missile seekers (large ~100 m² RCS, 4-engine IR signature);
 *  - Vulnerable to air-to-air missiles (PL-17, R-37M, AIM-260, etc.) and cannon shells via DamageState modules;
 *  - Emits long-range S-band surveillance radar heard by hostile RWRs, feeds hostile tracks into friendly datalink
 *    networks, and serves as a cross-protocol datalink gateway while alive and radar-operable.
 */
import { Quat } from '../math/quat';
import { Vec3 } from '../math/vec3';
import { DEG, clamp } from '../units';
import { copyBodyState, newBodyState, type BodyState } from '../body/RigidBody6DOF';
import type { World } from '../World';
import type { AircraftData } from '../data/schema';
import type { DatalinkProtocol } from '../data/combatSchema';
import { DamageState } from './Damage';
import type { AircraftEntity, Battlespace } from './Battlespace';
import type { MissileOwner } from './Missile';
import { lineOfSight, radarHorizon } from './Sensors';
import { rcsToward, type RadarBand } from './signature';
import { seededSample } from './random';

export type AwacsType = 'e3' | 'a50' | 'kj500';

export interface AwacsSystem {
  id: AwacsType;
  name: string;
  /** Short callsign / RWR symbol */
  rwr: string;
  /** Tracked private GLB model id in public/models/private/ */
  model: 'awacs-e3' | 'awacs-kj2000';
  /** True when the dorsal rotodome physically rotates (E-3, A-50); false for fixed 3-face AESA (KJ-500) */
  rotatingDome: boolean;
  /** Surveillance radar reach against a 5 m² reference target (m) */
  searchRange_m: number;
  refRcs_m2: number;
  /** Operating band (S-band degrades stealth shaping/RAM) */
  band: RadarBand;
  /** Full 360° scan revisit interval (s) */
  scan_s: number;
  /** Doppler notch threshold (m/s) */
  notch_ms: number;
  eccm: number;
  /** Datalink relay radius (m) */
  datalinkRange_m: number;
  /** Protocols this AWACS natively bridges (all protocols bridged when Battlespace.datalinkFreeBridge is enabled) */
  protocols: readonly DatalinkProtocol[];
}

export const AWACS_SYSTEMS: Record<AwacsType, AwacsSystem> = {
  e3: {
    id: 'e3',
    name: 'E-3A Sentry',
    rwr: 'E-3',
    model: 'awacs-e3',
    rotatingDome: true,
    searchRange_m: 420000,
    refRcs_m2: 5,
    band: 's',
    scan_s: 10,
    notch_ms: 18,
    eccm: 2.2,
    datalinkRange_m: 450000,
    protocols: ['link16', 'ifdl', 'madl'],
  },
  a50: {
    id: 'a50',
    name: 'A-50U Mainstay',
    rwr: 'A-50',
    model: 'awacs-kj2000',
    rotatingDome: true,
    searchRange_m: 380000,
    refRcs_m2: 5,
    band: 's',
    scan_s: 10,
    notch_ms: 20,
    eccm: 1.8,
    datalinkRange_m: 420000,
    protocols: ['tks2'],
  },
  kj500: {
    id: 'kj500',
    name: 'KJ-500 AEW&C',
    rwr: 'KJ-500',
    model: 'awacs-kj2000',
    rotatingDome: false,
    searchRange_m: 440000,
    refRcs_m2: 5,
    band: 's',
    scan_s: 4,
    notch_ms: 16,
    eccm: 2.8,
    datalinkRange_m: 460000,
    protocols: ['jids', 'tks2'],
  },
};

export interface AwacsTrack {
  target: AircraftEntity;
  targetId: number;
  position: Vec3;
  velocity: Vec3;
  time: number;
  quality: number;
}

/** Minimal AircraftData skeleton for DamageState + signature queries on AWACS airframes. */
function makeAwacsData(system: AwacsSystem): AircraftData {
  return {
    id: `awacs-${system.id}`,
    name: system.name,
    origin: system.id === 'e3' ? 'USA' : system.id === 'a50' ? 'Russia' : 'China',
    sources: [],
    geometry: {
      length_m: 46.6,
      span_m: 44.6,
      height_m: 12.7,
      wingArea_m2: 283,
      mac_m: 6.9,
      aeroRefPoint_m: [0, 0, 0],
      pilotEye_m: [18.5, 0, -1.5],
      contactPoints_m: [],
    },
    mass: {
      empty_kg: 84000,
      cgEmpty_m: [0, 0, 0],
      inertiaEmpty_kgm2: { Ixx: 5e6, Iyy: 8e6, Izz: 1.2e7, Ixz: 0 },
      fixed: [],
      fuelTanks: [{ id: 'wing', capacity_kg: 65000, pos_m: [0, 0, 0] }],
      defaultFuelFraction: 0.7,
    },
    propulsion: {
      engines: [
        { id: 'e0', pos_m: [-3, -15, 1.5], axis: [1, 0, 0], thrust: { model: 'lapse', sls: { idle_N: 5000, mil_N: 95000, max_N: 95000 }, throttleRatio: 1, installFactor: 1 }, spool: { model: 'stevens-lewis', timeScale: 1, milLever: 1 }, afterburner: { lightOffDelay_s: 0, minStage: 0 }, tsfc: { dry_kgPerNs: 1e-5, ab_kgPerNs: 1e-5, machSlope: 0, thetaExp: 0.5 }, nozzle: { radius_m: 0.6, areaRatio: { idle: 1, mil: 1, maxAB: 1 } }, tvc: null, rotorH_kgm2s: 0 },
        { id: 'e1', pos_m: [-1, -9, 1.6], axis: [1, 0, 0], thrust: { model: 'lapse', sls: { idle_N: 5000, mil_N: 95000, max_N: 95000 }, throttleRatio: 1, installFactor: 1 }, spool: { model: 'stevens-lewis', timeScale: 1, milLever: 1 }, afterburner: { lightOffDelay_s: 0, minStage: 0 }, tsfc: { dry_kgPerNs: 1e-5, ab_kgPerNs: 1e-5, machSlope: 0, thetaExp: 0.5 }, nozzle: { radius_m: 0.6, areaRatio: { idle: 1, mil: 1, maxAB: 1 } }, tvc: null, rotorH_kgm2s: 0 },
        { id: 'e2', pos_m: [-1, 9, 1.6], axis: [1, 0, 0], thrust: { model: 'lapse', sls: { idle_N: 5000, mil_N: 95000, max_N: 95000 }, throttleRatio: 1, installFactor: 1 }, spool: { model: 'stevens-lewis', timeScale: 1, milLever: 1 }, afterburner: { lightOffDelay_s: 0, minStage: 0 }, tsfc: { dry_kgPerNs: 1e-5, ab_kgPerNs: 1e-5, machSlope: 0, thetaExp: 0.5 }, nozzle: { radius_m: 0.6, areaRatio: { idle: 1, mil: 1, maxAB: 1 } }, tvc: null, rotorH_kgm2s: 0 },
        { id: 'e3', pos_m: [-3, 15, 1.5], axis: [1, 0, 0], thrust: { model: 'lapse', sls: { idle_N: 5000, mil_N: 95000, max_N: 95000 }, throttleRatio: 1, installFactor: 1 }, spool: { model: 'stevens-lewis', timeScale: 1, milLever: 1 }, afterburner: { lightOffDelay_s: 0, minStage: 0 }, tsfc: { dry_kgPerNs: 1e-5, ab_kgPerNs: 1e-5, machSlope: 0, thetaExp: 0.5 }, nozzle: { radius_m: 0.6, areaRatio: { idle: 1, mil: 1, maxAB: 1 } }, tvc: null, rotorH_kgm2s: 0 },
      ],
      throttle: { abDetent: 1, max: 1 },
    },
    effectors: [],
    aero: { tables: {} } as unknown as AircraftData['aero'],
    fcs: {} as unknown as AircraftData['fcs'],
    gear: {} as unknown as AircraftData['gear'],
    signature: {
      rcs_m2: { front: 85, side: 145, rear: 95, top: 155, bottom: 155 },
      bandFactor: { x: 1, s: 1.1, vhf: 1.25 },
      ir: { mil: 3.2, idle: 1.1, ab: 3.2, front: 0.45, side: 0.85, skinScale: 1 },
      source: 'Large 4-engine AEW&C airframe signature estimate',
      estimated: true,
    },
    sensors: {
      radar: {
        name: system.name,
        type: system.rotatingDome ? 'msa' : 'aesa',
        band: system.band,
        range_km: system.searchRange_m / 1000,
        refRcs_m2: system.refRcs_m2,
        az_deg: 180,
        el_deg: 60,
        notch_ms: system.notch_ms,
        tracks: 120,
        lpi: false,
        eccm: system.eccm,
      },
      source: system.name,
      estimated: true,
    },
    performanceTargets: [],
  };
}

export class Awacs {
  readonly kind = 'awacs' as const;
  readonly system: AwacsSystem;
  readonly pos = new Vec3();
  readonly vel = new Vec3();
  readonly quat = new Quat();
  readonly prevPos = new Vec3();
  readonly prevQuat = new Quat();
  readonly curr: BodyState = newBodyState();
  readonly prev: BodyState = newBodyState();
  readonly damage: DamageState;
  readonly tracks: AwacsTrack[] = [];
  heading: number;
  bank = 0;
  pitch = 2.5 * DEG;
  rotodomeSpin = 0;
  crashed = false;
  crashedFor = NaN;
  killRecorded = false;
  lastDamage: { owner: MissileOwner; weapon: string; time: number } | null = null;
  lastGroundDamage: { source: number; team: number; weapon: string; time: number } | null = null;
  damageRank = 0;
  readonly name: string;
  /** Combat-targetable AircraftEntity-compatible facade so fighter sensors, seekers, missiles and guns engage AWACS natively. */
  readonly asTarget: AircraftEntity;

  private legLeft: number;
  private turnLeft = 0;
  private clock = 0;
  private sinkSpeed = 0;
  private readonly los = new Vec3();
  private readonly tracked = new Map<number, AwacsTrack>();
  private readonly engines = Array.from({ length: 4 }, () => ({ running: true, power: 50, abStage: 0, nozzleHeat: 0.42 }));

  constructor(
    readonly id: number,
    readonly team: number,
    type: AwacsType,
    north: number,
    east: number,
    readonly altitude: number,
    heading: number,
    readonly world: World,
    readonly speed = 205,
    readonly leg_m = 60000,
    callsign?: string,
  ) {
    this.system = AWACS_SYSTEMS[type];
    this.name = callsign ?? this.system.name;
    this.heading = heading;
    this.legLeft = leg_m;
    const data = makeAwacsData(this.system);
    this.damage = new DamageState(data);
    // Airliner airframe: absorbs more cannon hits than a light fighter, yet falls to a BVR SAM/AAM warhead hit.
    this.damage.module('fuselage').resistance = 2.6;
    this.damage.module('cockpit').resistance = 1.2;
    this.pos.set(north, east, -altitude);
    this.vel.set(Math.cos(heading) * speed, Math.sin(heading) * speed, 0);
    this.orient();
    this.syncBodyState();
    copyBodyState(this.curr, this.prev);
    this.prevPos.copy(this.pos);
    this.prevQuat.copy(this.quat);

    const acFacade = Object.defineProperties(
      {
        data,
        world,
        massModel: { cg: new Vec3() },
        damage: this.damage,
        engines: this.engines,
        stores: { rcsAddedToward: () => 0 },
        gearPos: 0,
        obs: Object.defineProperties({}, {
          agl: { get: () => Math.max(0, -this.pos.z - world.terrain.heightAt(this.pos.x, this.pos.y)), enumerable: true },
          mach: { get: () => this.vel.length() / 300, enumerable: true },
          V: { get: () => this.vel.length(), enumerable: true },
        }),
      },
      { crashed: { get: () => this.crashed, enumerable: true } },
    );
    const defenseFacade = {
      jammerActive: false,
      drfmActive: false,
      jammerRadiatesToward: () => false,
      jammedRange: (r: number) => r,
      burnThroughRange: () => Infinity,
      dircmActiveAgainst: () => false,
    };
    const sensorsFacade = Object.defineProperties(
      { lock: null, illuminated: () => false, config: { datalink: undefined, radar: { beam_deg: 3 } } },
      { radarOn: { get: () => this.radarActive, enumerable: true } },
    );
    this.asTarget = Object.defineProperties(
      {
        kind: 'aircraft' as const,
        id: this.id,
        team: this.team,
        name: this.name,
        ac: acFacade,
        controller: null,
        driver: null,
        human: false,
        kills: 0,
        ejected: false,
        severeFor: 0,
        prev: this.prev,
        curr: this.curr,
        sensors: sensorsFacade,
        defense: defenseFacade,
      },
      {
        alive: { get: () => this.alive, enumerable: true },
        crashedFor: { get: () => this.crashedFor, set: (v: number) => { this.crashedFor = v; }, enumerable: true },
        lastDamage: { get: () => this.lastDamage, set: (v) => { this.lastDamage = v; }, enumerable: true },
        lastGroundDamage: { get: () => this.lastGroundDamage, set: (v) => { this.lastGroundDamage = v; }, enumerable: true },
        damageRank: { get: () => this.damageRank, set: (v: number) => { this.damageRank = v; }, enumerable: true },
        killRecorded: { get: () => this.killRecorded, set: (v: boolean) => { this.killRecorded = v; }, enumerable: true },
      },
    ) as unknown as AircraftEntity;
  }

  get alive(): boolean {
    return !this.crashed && !this.damage.destroyed && !this.damage.severe;
  }

  get radarActive(): boolean {
    return this.alive && this.damage.radarHealth > 0.15;
  }

  private orient(): void {
    Quat.fromEuler(this.heading, this.pitch, this.bank, this.quat);
  }

  private syncBodyState(): void {
    this.curr.pos.copy(this.pos);
    this.curr.quat.copy(this.quat);
    this.quat.rotateInverse(this.vel, this.curr.vel);
    this.curr.omega.set(0, 0, 0);
  }

  step(dt: number): void {
    this.prevPos.copy(this.pos);
    this.prevQuat.copy(this.quat);
    copyBodyState(this.curr, this.prev);
    if (this.alive) {
      if (this.system.rotatingDome && this.radarActive) {
        this.rotodomeSpin = (this.rotodomeSpin + (2 * Math.PI * dt) / this.system.scan_s) % (2 * Math.PI);
      }
      const bankWanted = this.legLeft > 0 ? 0 : 20 * DEG;
      this.bank += clamp(bankWanted - this.bank, -4 * DEG * dt, 4 * DEG * dt);
      const rate = (9.81 * Math.tan(this.bank)) / Math.max(this.speed, 100);
      this.heading += rate * dt;
      if (this.legLeft > 0) {
        this.legLeft -= this.speed * dt;
        if (this.legLeft <= 0) this.turnLeft = Math.PI;
      } else {
        this.turnLeft -= rate * dt;
        if (this.turnLeft <= 0) this.legLeft = this.leg_m;
      }
      this.pitch = 2.5 * DEG;
      this.vel.set(Math.cos(this.heading) * this.speed, Math.sin(this.heading) * this.speed, 0);
      this.pos.addScaled(this.vel, dt);
      this.pos.z = -this.altitude;
      this.orient();
    } else if (!this.crashed) {
      this.crashedFor = Number.isNaN(this.crashedFor) ? 0 : this.crashedFor + dt;
      this.bank = clamp(this.bank + 12 * DEG * dt, -65 * DEG, 65 * DEG);
      this.pitch = clamp(this.pitch - 10 * DEG * dt, -45 * DEG, 5 * DEG);
      this.heading += 0.08 * dt;
      this.sinkSpeed = Math.min(140, this.sinkSpeed + 12 * dt);
      const horiz = Math.max(80, this.speed * 0.75);
      this.vel.set(Math.cos(this.heading) * horiz, Math.sin(this.heading) * horiz, this.sinkSpeed);
      this.pos.addScaled(this.vel, dt);
      const ground = this.world.terrain.heightAt(this.pos.x, this.pos.y);
      if (-this.pos.z <= ground) {
        this.pos.z = -ground;
        this.vel.set(0, 0, 0);
        this.crashed = true;
      }
      this.orient();
    } else {
      this.crashedFor = Number.isNaN(this.crashedFor) ? 0 : this.crashedFor + dt;
    }
    this.syncBodyState();
  }

  /** Surveillance radar sweep at 10 Hz: S-band 360° search feeding friendly datalinks & IADS. */
  stepSensors(world: Battlespace, dt: number): void {
    this.clock += dt;
    if (!this.radarActive) {
      this.tracks.length = 0;
      this.tracked.clear();
      return;
    }
    const sys = this.system;
    const turn0 = (this.clock - dt) / sys.scan_s;
    const turn1 = this.clock / sys.scan_s;
    const radarScale = 0.4 + 0.6 * this.damage.radarHealth;
    for (const target of world.airTargets()) {
      if (target.id === this.id || target.team === this.team || !target.alive) continue;
      this.los.copy(target.curr.pos).sub(this.pos);
      const range = this.los.length();
      if (range < 500 || range > sys.searchRange_m * 1.6) continue;
      const az = Math.atan2(this.los.y, this.los.x) / (2 * Math.PI);
      const phase = az - Math.floor(az);
      // Rotating dome scans once per scan_s; fixed 3-face AESA checks every 1/3 scan_s
      const swept = sys.rotatingDome
        ? Math.floor(turn1 - phase) !== Math.floor(turn0 - phase)
        : Math.floor(turn1 * 3 - phase) !== Math.floor(turn0 * 3 - phase);
      if (!swept) continue;
      if (!radarHorizon(this.pos, target.curr.pos) || !lineOfSight(this.asTarget.ac, this.pos, target.curr.pos)) continue;
      const losUnit = this.los.clone().scale(1 / range);
      const tVel = target.curr.quat.rotate(target.curr.vel);
      // Look-down Doppler clutter notch when target is below horizon and beaming
      if (losUnit.z > 0.015 && Math.abs(tVel.dot(losUnit)) < sys.notch_ms && target.ac.obs.agl < 2500) continue;
      const aspectBody = target.curr.quat.rotateInverse(losUnit.clone().scale(-1));
      const rcs = Math.max(rcsToward(target.ac, aspectBody, sys.band), 1e-6);
      const unjammed = sys.searchRange_m * radarScale * Math.pow(rcs / sys.refRcs_m2, 0.25);
      const reach = target.defense
        ? target.defense.jammedRange(unjammed, {
            radarRange_m: sys.searchRange_m,
            eccm: sys.eccm,
            targetRcs_m2: rcs,
            modeGain: 1.0,
            aspectBody,
          })
        : unjammed;
      const ratio = range / Math.max(reach, 1);
      const chance = clamp((1.15 - ratio) / 0.3, 0, 1);
      if (seededSample(world.seed, 'awacs:search', this.id, target.id, Math.floor(turn1)) >= chance) continue;
      const noise = 35 + range * 0.0012;
      const n = (tag: string) => (seededSample(world.seed, `awacs:${tag}`, this.id, target.id, Math.floor(this.clock * 10)) * 2 - 1);
      const pos = target.curr.pos.clone().add(new Vec3(n('x'), n('y'), n('z')).scale(noise));
      const vel = tVel.clone().add(new Vec3(n('vx'), n('vy'), n('vz')).scale(3.5));
      this.tracked.set(target.id, {
        target,
        targetId: target.id,
        position: pos,
        velocity: vel,
        time: this.clock,
        quality: clamp(0.88 - range / (sys.searchRange_m * 2.5), 0.35, 0.9),
      });
    }
    const maxMemory = Math.max(12, sys.scan_s * 2.2);
    this.tracks.length = 0;
    for (const [id, t] of this.tracked) {
      if (!t.target.alive || this.clock - t.time > maxMemory) {
        this.tracked.delete(id);
        continue;
      }
      this.tracks.push(t);
    }
  }

  /** Whether this AWACS can bridge/relay datalink traffic for `e` (within relay range & horizon). */
  canRelayFor(e: AircraftEntity): boolean {
    if (!this.radarActive || e.team !== this.team || !e.alive) return false;
    return Vec3.sub(e.curr.pos, this.pos).length() <= this.system.datalinkRange_m && radarHorizon(this.pos, e.curr.pos);
  }

  /** Whether this AWACS natively bridges two datalink protocols (or any protocol when freeBridge is true). */
  bridgesProtocols(a: DatalinkProtocol, b: DatalinkProtocol, freeBridge: boolean): boolean {
    if (!this.radarActive) return false;
    if (freeBridge) return true;
    return this.system.protocols.includes(a) && this.system.protocols.includes(b);
  }

  /** What a hostile RWR hears from this AWACS's high-power S-band surveillance radar. */
  emissionAt(e: AircraftEntity, sensitivity: number): 'search' | null {
    if (!this.radarActive || e.team === this.team) return null;
    const range = Vec3.sub(e.curr.pos, this.pos).length();
    if (range > this.system.searchRange_m * 1.45 * sensitivity) return null;
    return radarHorizon(this.pos, e.curr.pos) && lineOfSight(this.asTarget.ac, this.pos, e.curr.pos) ? 'search' : null;
  }

  snapshot() {
    return {
      id: this.id,
      type: this.system.id,
      team: this.team,
      name: this.name,
      pos: this.pos.toArray(),
      vel: this.vel.toArray(),
      quat: [this.quat.w, this.quat.x, this.quat.y, this.quat.z] as [number, number, number, number],
      alive: this.alive,
      crashed: this.crashed,
      radarActive: this.radarActive,
      tracks: this.tracks.length,
    };
  }
}
