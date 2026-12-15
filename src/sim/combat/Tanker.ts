/**
 * An air-to-air refuelling tanker: a KC-135R with the multi-point refuelling system — a centreline flying boom for
 * receptacle-equipped receivers (F-16, F-22, F-35A) and a probe-and-drogue pod under each wing for probe-equipped ones
 * (F-35B, Su-57, J-20). It flies a racetrack (straight legs, 25° bank turns, to the right) at a constant height and
 * true airspeed; it is scripted, not a flight model.
 *
 * Refuelling is flown by the receiver; the tanker side follows the real procedure:
 *  - boom: the receiver holds its receptacle in the boom's envelope (elevation 22–38° below the tanker, azimuth ±12°,
 *    telescoped 9.5–15.5 m from the pivot), steady (< 1.5 m/s relative) for 1.5 s, and the boom operator plugs it;
 *    leaving the envelope or a > 3 m/s relative speed is a limits disconnect;
 *  - drogue: the receiver flies its probe into the basket (within 0.35 m of its centre) closing at 0.5–3.5 m/s; it
 *    then pushes the hose 1.5–7 m forward of its free trail (the reel takes up the slack; fuel flows from 1.5 m) and
 *    stays within 3 m of the trail line; dropped back behind the trail or pushed off line, the probe comes out.
 * Fuel flows while plugged: 1400 kg/min by boom, 900 kg/min from a pod (game estimates under the published offload
 * rates), to the receiver's tanks pro rata to their space. The tanker's hull is solid: a receiver that flies into the
 * fuselage, wing or tail is wrecked.
 */
import { Quat } from '../math/quat';
import { Vec3 } from '../math/vec3';
import { DEG, clamp } from '../units';
import { copyBodyState, newBodyState, type BodyState } from '../body/RigidBody6DOF';
import { defaultWorld, type World } from '../World';
import type { AircraftData } from '../data/schema';
import { DamageState } from './Damage';
import type { AircraftEntity, Battlespace } from './Battlespace';
import type { MissileOwner } from './Missile';

export type RefuelPoint = 'boom' | 'left' | 'right';
export type RefuelState = 'approach' | 'contact' | 'busy' | 'disconnect' | 'full';
export type TankerOccupancy = Readonly<Record<RefuelPoint, number | null>>;
export interface RefuelLink {
  point: RefuelPoint;
  state: RefuelState;
  /** move this far to the ideal contact position (m, tanker frame): forward, right, up */
  forward: number; right: number; up: number;
  /** closing speed on the contact point (m/s, positive closing) */
  closure: number;
  /** fuel taken on this contact and in all (kg), the current rate (kg/s) */
  received: number;
  total: number;
  rate: number;
  /** why the last contact ended */
  reason: string;
  stableFor: number;
  disconnectUntil: number;
}

const BOOM_RATE = 1400 / 60, DROGUE_RATE = 900 / 60;

/** Minimal AircraftData skeleton for DamageState + radar/IR signature queries on the KC-135R tanker. */
function makeTankerData(): AircraftData {
  return {
    id: 'kc135r',
    name: 'KC-135R Stratotanker',
    origin: 'USA',
    sources: [],
    geometry: {
      length_m: 41.5,
      span_m: 39.9,
      height_m: 12.7,
      wingArea_m2: 226,
      mac_m: 6.2,
      aeroRefPoint_m: [0, 0, 0],
      pilotEye_m: [17, 0, -1.2],
      contactPoints_m: [],
    },
    mass: {
      empty_kg: 44600,
      cgEmpty_m: [0, 0, 0],
      inertiaEmpty_kgm2: { Ixx: 4e6, Iyy: 6e6, Izz: 9e6, Ixz: 0 },
      fixed: [],
      fuelTanks: [{ id: 'wing', capacity_kg: 90000, pos_m: [0, 0, 0] }],
      defaultFuelFraction: 0.75,
    },
    propulsion: {
      engines: [
        { id: 'e0', pos_m: [-3, -14, 1.4], axis: [1, 0, 0], thrust: { model: 'lapse', sls: { idle_N: 5000, mil_N: 96000, max_N: 96000 }, throttleRatio: 1, installFactor: 1 }, spool: { model: 'stevens-lewis', timeScale: 1, milLever: 1 }, afterburner: { lightOffDelay_s: 0, minStage: 0 }, tsfc: { dry_kgPerNs: 1e-5, ab_kgPerNs: 1e-5, machSlope: 0, thetaExp: 0.5 }, nozzle: { radius_m: 0.6, areaRatio: { idle: 1, mil: 1, maxAB: 1 } }, tvc: null, rotorH_kgm2s: 0 },
        { id: 'e1', pos_m: [-1, -8.5, 1.5], axis: [1, 0, 0], thrust: { model: 'lapse', sls: { idle_N: 5000, mil_N: 96000, max_N: 96000 }, throttleRatio: 1, installFactor: 1 }, spool: { model: 'stevens-lewis', timeScale: 1, milLever: 1 }, afterburner: { lightOffDelay_s: 0, minStage: 0 }, tsfc: { dry_kgPerNs: 1e-5, ab_kgPerNs: 1e-5, machSlope: 0, thetaExp: 0.5 }, nozzle: { radius_m: 0.6, areaRatio: { idle: 1, mil: 1, maxAB: 1 } }, tvc: null, rotorH_kgm2s: 0 },
        { id: 'e2', pos_m: [-1, 8.5, 1.5], axis: [1, 0, 0], thrust: { model: 'lapse', sls: { idle_N: 5000, mil_N: 96000, max_N: 96000 }, throttleRatio: 1, installFactor: 1 }, spool: { model: 'stevens-lewis', timeScale: 1, milLever: 1 }, afterburner: { lightOffDelay_s: 0, minStage: 0 }, tsfc: { dry_kgPerNs: 1e-5, ab_kgPerNs: 1e-5, machSlope: 0, thetaExp: 0.5 }, nozzle: { radius_m: 0.6, areaRatio: { idle: 1, mil: 1, maxAB: 1 } }, tvc: null, rotorH_kgm2s: 0 },
        { id: 'e3', pos_m: [-3, 14, 1.4], axis: [1, 0, 0], thrust: { model: 'lapse', sls: { idle_N: 5000, mil_N: 96000, max_N: 96000 }, throttleRatio: 1, installFactor: 1 }, spool: { model: 'stevens-lewis', timeScale: 1, milLever: 1 }, afterburner: { lightOffDelay_s: 0, minStage: 0 }, tsfc: { dry_kgPerNs: 1e-5, ab_kgPerNs: 1e-5, machSlope: 0, thetaExp: 0.5 }, nozzle: { radius_m: 0.6, areaRatio: { idle: 1, mil: 1, maxAB: 1 } }, tvc: null, rotorH_kgm2s: 0 },
      ],
      throttle: { abDetent: 1, max: 1 },
    },
    effectors: [],
    aero: { tables: {} } as unknown as AircraftData['aero'],
    fcs: {} as unknown as AircraftData['fcs'],
    gear: {} as unknown as AircraftData['gear'],
    signature: {
      rcs_m2: { front: 75, side: 130, rear: 85, top: 140, bottom: 140 },
      bandFactor: { x: 1, s: 1.1, vhf: 1.2 },
      ir: { mil: 3.0, idle: 1.0, ab: 3.0, front: 0.45, side: 0.85, skinScale: 1 },
      source: 'KC-135R 4-engine tanker airframe signature estimate',
      estimated: true,
    },
    sensors: { source: 'None', estimated: true },
    performanceTargets: [],
  };
}

export class Tanker {
  readonly pos = new Vec3();
  readonly vel = new Vec3();
  readonly quat = new Quat();
  /** the state before the last step, for drawing between steps */
  readonly prevPos = new Vec3();
  readonly prevQuat = new Quat();
  readonly curr: BodyState = newBodyState();
  readonly prev: BodyState = newBodyState();
  readonly damage: DamageState;
  readonly world: World;
  heading: number;
  bank = 0;
  pitch = 3 * DEG;
  crashed = false;
  crashedFor = NaN;
  killRecorded = false;
  lastDamage: { owner: MissileOwner; weapon: string; time: number } | null = null;
  lastGroundDamage: { source: number; team: number; weapon: string; time: number } | null = null;
  damageRank = 0;
  /** Combat-targetable AircraftEntity-compatible facade so sensors, seekers, missiles and guns engage the tanker natively. */
  readonly asTarget: AircraftEntity;
  /** the boom as drawn: elevation below the tanker, azimuth, telescoped length (m) */
  readonly boom = { elevation: 30 * DEG, azimuth: 0, length: 11, occupiedBy: null as number | null };
  /** drogue centres (world NED) and whether a probe is in each */
  readonly drogues = { left: { pos: new Vec3(), connected: false, occupiedBy: null as number | null }, right: { pos: new Vec3(), connected: false, occupiedBy: null as number | null } };
  readonly links = new Map<number, RefuelLink>();
  name = 'Tanker';
  private legLeft: number;
  private turnLeft = 0;
  private time = 0;
  private sinkSpeed = 0;
  private readonly tmp = new Vec3();
  private readonly tmp2 = new Vec3();
  private readonly engines = Array.from({ length: 4 }, () => ({ running: true, power: 50, abStage: 0, nozzleHeat: 0.42 }));

  /** the KC-135R's layout (measured from the model drawn; body frame, origin on the fuselage axis at mid-length): the
   *  boom's hinge under the aft fuselage, the refuelling pods under the wings outboard of the outer engines */
  static readonly BOOM_PIVOT = new Vec3(-12.8, 0, 1.2);
  static readonly PODS = { left: new Vec3(-5, -19.5, -0.15), right: new Vec3(-5, 19.5, -0.15) };
  /** the airframe: nose and tail (x), the fuselage's radius about its axis (z = AXIS_Z), the wing's span (the model's) */
  static readonly NOSE_X = 19.8;
  static readonly TAIL_X = -21.8;
  static readonly AXIS_Z = -0.47;
  static readonly HALF_SPAN = 22.2;
  /** the wing at `ay` metres from the centreline: leading edge (x), chord, mid-height (z) — 36° of sweep, 7.2 m of chord
   *  at 6 m tapering to 2.8 m at the tip, 6° of dihedral */
  static wingAt(ay: number): { le: number; chord: number; z: number } { return { le: 9.96 - 0.72 * ay, chord: 8.85 - 0.275 * ay, z: 0.79 - 0.105 * ay }; }
  /** where the drogue trails behind its pod (tanker frame) */
  static readonly TRAIL = new Vec3(-21, 0, 3.5);
  static readonly ENVELOPE = { elMin: 22 * DEG, elMax: 38 * DEG, az: 12 * DEG, lenMin: 9.5, lenMax: 15.5 };

  constructor(readonly id: number, readonly team: number, north: number, east: number, readonly altitude: number, heading: number,
    readonly speed = 200, readonly leg_m = 40000, world: World = defaultWorld()) {
    this.world = world;
    this.heading = heading;
    this.legLeft = leg_m;
    const data = makeTankerData();
    this.damage = new DamageState(data);
    this.damage.module('fuselage').resistance = 2.4;
    this.damage.module('cockpit').resistance = 1.2;
    this.pos.set(north, east, -altitude);
    this.orient();
    this.syncBodyState();
    copyBodyState(this.curr, this.prev);
    this.prevPos.copy(this.pos); this.prevQuat.copy(this.quat);
    // the drogues trailing from the start (drawn before the first step when the game starts paused)
    for (const side of ['left', 'right'] as const) this.toWorld(Vec3.add(Tanker.PODS[side], Tanker.TRAIL), this.drogues[side].pos);

    const acFacade = Object.defineProperties(
      {
        data,
        world: this.world,
        massModel: { cg: new Vec3() },
        damage: this.damage,
        engines: this.engines,
        stores: { rcsAddedToward: () => 0 },
        gearPos: 0,
        obs: Object.defineProperties({}, {
          agl: { get: () => Math.max(0, -this.pos.z - this.world.terrain.heightAt(this.pos.x, this.pos.y)), enumerable: true },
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
    const sensorsFacade = { lock: null, radarOn: false, illuminated: () => false, config: { datalink: undefined, radar: { beam_deg: 3 } } };
    this.asTarget = Object.defineProperties(
      {
        kind: 'aircraft' as const,
        id: this.id,
        team: this.team,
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
        name: { get: () => this.name, enumerable: true },
        alive: { get: () => this.alive, enumerable: true },
        crashedFor: { get: () => this.crashedFor, set: (v: number) => { this.crashedFor = v; }, enumerable: true },
        killRecorded: { get: () => this.killRecorded, set: (v: boolean) => { this.killRecorded = v; }, enumerable: true },
        lastDamage: { get: () => this.lastDamage, set: (v: Tanker['lastDamage']) => { this.lastDamage = v; }, enumerable: true },
        lastGroundDamage: { get: () => this.lastGroundDamage, set: (v: Tanker['lastGroundDamage']) => { this.lastGroundDamage = v; }, enumerable: true },
        damageRank: { get: () => this.damageRank, set: (v: number) => { this.damageRank = v; }, enumerable: true },
      },
    ) as unknown as AircraftEntity;
  }

  get alive(): boolean {
    return !this.crashed && !this.damage.destroyed;
  }

  /** Aerodynamic wake turbulence velocity (NED, m/s) felt by trailing aircraft behind the KC-135R wings/engines. */
  wakeAt(worldPos: Vec3, out = new Vec3()): Vec3 {
    out.set(0, 0, 0);
    if (!this.alive) return out;
    const local = this.toLocal(worldPos, this.tmp);
    // Wake trails from 15 m to 220 m aft of the tanker, ±26 m laterally, ±14 m vertically
    const aft = -local.x;
    if (aft < 15 || aft > 220 || Math.abs(local.y) > 26 || Math.abs(local.z) > 14) return out;
    const decay = clamp(1 - (aft - 15) / 205, 0, 1);
    const latEnvelope = Math.exp(-((Math.abs(local.y) - 10) ** 2) / 140);
    const vertEnvelope = Math.exp(-((local.z - 2.5) ** 2) / 36);
    const strength = decay * vertEnvelope;
    // Downwash (+z in NED body) + counter-rotating wingtip vortex roll swirl
    const downwash = 2.6 * strength * Math.exp(-(local.y * local.y) / 260);
    const swirl = 1.9 * strength * latEnvelope * Math.sin(this.time * 4.5 + aft * 0.08);
    return this.quat.rotate(this.tmp2.set(0, swirl * Math.sign(local.y || 1), downwash), out);
  }

  private syncBodyState(): void {
    this.curr.pos.copy(this.pos);
    this.curr.quat.copy(this.quat);
    this.quat.rotateInverse(this.vel, this.curr.vel);
    this.curr.omega.set(0, 0, 0);
  }

  /** the ideal contact point for a receiver's refuelling point, tanker frame */
  static contactPoint(point: RefuelPoint, out = new Vec3()): Vec3 {
    if (point === 'boom') return out.set(-12.5 * Math.cos(30 * DEG), 0, 12.5 * Math.sin(30 * DEG)).add(Tanker.BOOM_PIVOT);
    return out.copy(Tanker.PODS[point]).add(Tanker.TRAIL).add(new Vec3(3, 0, 0));
  }

  /** world position → tanker body frame */
  toLocal(p: Vec3, out = new Vec3()): Vec3 { return this.quat.rotateInverse(Vec3.sub(p, this.pos, out), out); }
  toWorld(local: Vec3, out = new Vec3()): Vec3 { return this.quat.rotate(local, out).add(this.pos); }

  step(dt: number, world: Battlespace): void {
    this.time += dt;
    this.prevPos.copy(this.pos); this.prevQuat.copy(this.quat);
    copyBodyState(this.curr, this.prev);
    if (!this.alive) {
      this.links.clear();
      this.boom.occupiedBy = this.drogues.left.occupiedBy = this.drogues.right.occupiedBy = null;
      this.drogues.left.connected = this.drogues.right.connected = false;
      if (!this.crashed) {
        this.bank = clamp(this.bank + 12 * DEG * dt, -48 * DEG, 48 * DEG);
        this.pitch = clamp(this.pitch - 8 * DEG * dt, -35 * DEG, 5 * DEG);
        this.sinkSpeed = Math.min(65, this.sinkSpeed + 9.81 * 0.45 * dt);
        this.heading += (9.81 * Math.tan(this.bank)) / Math.max(this.speed * 0.7, 80) * dt;
        this.vel.set(Math.cos(this.heading) * this.speed * 0.72, Math.sin(this.heading) * this.speed * 0.72, this.sinkSpeed);
        this.pos.addScaled(this.vel, dt);
        if (-this.pos.z <= this.world.terrain.heightAt(this.pos.x, this.pos.y)) {
          this.pos.z = -this.world.terrain.heightAt(this.pos.x, this.pos.y);
          this.crashed = true;
        }
        this.orient();
        this.syncBodyState();
      }
      return;
    }
    // the racetrack: a leg, a 180° right turn, a leg, a turn …
    const bankWanted = this.legLeft > 0 ? 0 : 25 * DEG;
    this.bank += clamp(bankWanted - this.bank, -5 * DEG * dt, 5 * DEG * dt);
    const rate = (9.81 * Math.tan(this.bank)) / this.speed;
    this.heading += rate * dt;
    if (this.legLeft > 0) {
      this.legLeft -= this.speed * dt;
      if (this.legLeft <= 0) this.turnLeft = Math.PI;
    } else {
      this.turnLeft -= rate * dt;
      if (this.turnLeft <= 0) this.legLeft = this.leg_m;
    }
    this.vel.set(Math.cos(this.heading) * this.speed, Math.sin(this.heading) * this.speed, 0);
    this.pos.addScaled(this.vel, dt);
    this.pos.z = -this.altitude;
    this.orient();
    this.syncBodyState();
    this.refuel(dt, world);
  }
  /** The host places the tanker; each receiver still owns its fuel and collision damage. */
  stepReplica(dt: number, world: Battlespace): void {
    this.time += dt;
    copyBodyState(this.curr, this.prev);
    this.syncBodyState();
    if (this.alive) this.refuel(dt, world, true);
  }

  occupancySnapshot(): TankerOccupancy {
    return { boom: this.boom.occupiedBy, left: this.drogues.left.occupiedBy, right: this.drogues.right.occupiedBy };
  }

  applyOccupancy(snapshot: TankerOccupancy): void {
    this.boom.occupiedBy = snapshot.boom;
    this.drogues.left.occupiedBy = snapshot.left;
    this.drogues.right.occupiedBy = snapshot.right;
  }

  private orient(): void {
    Quat.fromEuler(this.heading, this.pitch, this.bank, this.quat);
  }

  private refuel(dt: number, world: Battlespace, replica = false): void {
    const authoritative = !replica;
    for (const id of this.links.keys()) if (!world.aircraft.some((e) => e.id === id)) this.links.delete(id);
    if (authoritative) for (const port of [this.boom, this.drogues.left, this.drogues.right]) {
      if (port.occupiedBy !== null && !this.links.has(port.occupiedBy)) port.occupiedBy = null;
    }
    this.drogues.left.connected = this.drogues.right.connected = false;
    let boomTracking = false;
    for (const e of world.aircraft) {
      if (replica && e.driver) continue;
      const fit = e.ac.data.avionics?.refuelling;
      if (!fit || fit.type === 'none' || !e.alive || e.team !== this.team) { this.dropLink(e.id, authoritative); continue; }
      const probe = e.curr.quat.rotate(Vec3.sub(Vec3.from(fit.pos_m), e.ac.massModel.cg, this.tmp), this.tmp).add(e.curr.pos);
      const local = this.toLocal(probe, this.tmp2);
      if (local.lengthSq() > 3000 * 3000) { this.dropLink(e.id, authoritative); continue; }
      if (!e.driver) this.collide(e, world);
      if (!e.alive) { this.dropLink(e.id, authoritative); continue; }
      let link = this.links.get(e.id);
      if (!link) {
        const point: RefuelPoint = fit.type === 'boom' ? 'boom' : local.y < 0 ? 'left' : 'right';
        link = { point, state: 'approach', forward: 0, right: 0, up: 0, closure: 0, received: 0, total: 0, rate: 0, reason: '', stableFor: 0, disconnectUntil: 0 };
        this.links.set(e.id, link);
      }
      // the probe's velocity relative to the tanker, in the tanker frame (rotation of the receiver neglected)
      const relVel = this.quat.rotateInverse(e.curr.quat.rotate(e.curr.vel).sub(this.vel));
      if (link.state === 'busy') { link.state = 'approach'; link.reason = ''; }
      if (link.point !== 'boom' && link.state !== 'contact') link.point = local.y < 0 ? 'left' : 'right';
      const port = link.point === 'boom' ? this.boom : this.drogues[link.point];
      const busy = port.occupiedBy !== null && port.occupiedBy !== e.id;
      if (!authoritative) {
        if (port.occupiedBy === e.id && link.state !== 'contact') {
          link.state = 'contact'; link.reason = ''; link.received = 0;
        } else if (port.occupiedBy !== e.id && link.state === 'contact') this.disconnect(link, 'DISCONNECT');
      }
      const ideal = Tanker.contactPoint(link.point);
      link.forward = ideal.x - local.x; link.right = ideal.y - local.y; link.up = local.z - ideal.z;
      link.rate = 0;
      const full = e.ac.massModel.fuelMass >= e.ac.massModel.fuelCapacity - 1;
      if (link.point === 'boom') {
        const r = Vec3.sub(local, Tanker.BOOM_PIVOT), len = r.length();
        const el = Math.atan2(r.z, -r.x), az = Math.atan2(r.y, -r.x), E = Tanker.ENVELOPE;
        link.closure = -relVel.x;
        const margin = link.state === 'contact' ? 1 * DEG : 0, lenMargin = link.state === 'contact' ? 0.3 : 0;
        const inside = el >= E.elMin - margin && el <= E.elMax + margin && Math.abs(az) <= E.az + margin && len >= E.lenMin - lenMargin && len <= E.lenMax + lenMargin;
        const speed = relVel.length();
        // the operator tracks a receiver closing on pre-contact with the boom, within the boom's limits
        if (!busy && len < 40 && link.state !== 'disconnect') {
          boomTracking = true;
          this.boom.elevation = clamp(el, E.elMin - 4 * DEG, E.elMax + 4 * DEG); this.boom.azimuth = clamp(az, -E.az - 3 * DEG, E.az + 3 * DEG);
          this.boom.length = link.state === 'contact' ? clamp(len, E.lenMin, E.lenMax) : clamp(len - 2, 8.5, 12);
        }
        if (busy && inside) {
          link.state = 'busy'; link.reason = 'BUSY'; link.stableFor = 0;
        } else if (link.state === 'contact') {
          if (!inside) this.disconnect(link, 'LIMITS DISCONNECT');
          else if (speed > 3) this.disconnect(link, 'DISCONNECT · RELATIVE MOTION');
          else if (full) { link.state = 'full'; link.reason = 'FUEL FULL'; }
          else link.rate = BOOM_RATE;
        } else if (link.state === 'approach') {
          link.stableFor = inside && speed < 1.5 ? link.stableFor + dt : 0;
          if (authoritative && link.stableFor >= 1.5 && !full) { link.state = 'contact'; link.received = 0; link.reason = ''; }
        }
      } else {
        const pod = Tanker.PODS[link.point], trail = Vec3.add(pod, Tanker.TRAIL);
        const d = Vec3.sub(local, trail), offLine = Math.hypot(d.y, d.z);
        link.closure = relVel.x;
        if (busy && d.x > -0.6 && d.x <= 7 && offLine < 0.35) {
          link.state = 'busy'; link.reason = 'BUSY'; link.stableFor = 0;
        } else if (link.state === 'contact') {
          if (d.x < -0.8) this.disconnect(link, 'PROBE OUT · DROPPED BACK');
          else if (d.x > 7) this.disconnect(link, 'PROBE OUT · HOSE OVERRUN');
          else if (offLine > 3) this.disconnect(link, 'PROBE OUT · OFF THE HOSE LINE');
          else if (full) { link.state = 'full'; link.reason = 'FUEL FULL'; }
          else link.rate = d.x >= 1.5 ? DROGUE_RATE : 0;
        } else if (link.state === 'approach' && Math.abs(d.x) < 0.6 && offLine < 0.35 && !full) {
          if (authoritative && relVel.x >= 0.5 && relVel.x <= 3.5) { link.state = 'contact'; link.received = 0; link.reason = ''; }
          else if (relVel.x > 3.5) link.reason = 'TOO FAST INTO THE BASKET';
        }
        if (link.state === 'contact') {
          this.drogues[link.point].connected = true; this.toWorld(local, this.drogues[link.point].pos);
        }
      }
      if (authoritative) {
        if (link.state === 'contact') port.occupiedBy = e.id;
        else if (port.occupiedBy === e.id) port.occupiedBy = null;
      }
      if (link.state === 'disconnect' && this.time >= link.disconnectUntil) link.state = 'approach';
      if (link.state === 'full' && !full) link.state = 'approach';
      if (link.rate > 0 && !e.driver) {
        const added = e.ac.massModel.addFuel(link.rate * dt);
        link.received += added; link.total += added;
      }
    }
    if (!boomTracking) {
      // stowed toward the trail position when nobody is near
      this.boom.elevation += (30 * DEG - this.boom.elevation) * Math.min(1, dt); this.boom.azimuth *= 1 - Math.min(1, dt);
      this.boom.length += (11 - this.boom.length) * Math.min(1, dt);
    }
    for (const side of ['left', 'right'] as const) {
      const drogue = this.drogues[side];
      if (drogue.connected) continue;
      // free trail with a slow wander of a few decimetres
      const w = this.tmp.copy(Tanker.PODS[side]).add(Tanker.TRAIL);
      w.y += 0.25 * Math.sin(this.time * 0.9 + (side === 'left' ? 0 : 2)); w.z += 0.2 * Math.sin(this.time * 0.7 + (side === 'left' ? 1 : 3));
      this.toWorld(w, drogue.pos);
    }
  }

  private dropLink(id: number, authoritative: boolean): void {
    this.links.delete(id);
    if (authoritative) for (const port of [this.boom, this.drogues.left, this.drogues.right]) {
      if (port.occupiedBy === id) port.occupiedBy = null;
    }
  }

  private disconnect(link: RefuelLink, reason: string): void {
    link.state = 'disconnect'; link.reason = reason; link.stableFor = 0; link.disconnectUntil = this.time + 4;
  }

  /** a receiver flown into the hull: the fuselage (Ø 4.5 m, 41.6 m), the swept wing, the tail */
  private collide(e: AircraftEntity, world: Battlespace): void {
    if (e.ac.crashed || e.ac.damage.destroyed) return;
    for (const q of e.ac.damage.modules) {
      if (q.detached) continue;
      const c = this.toLocal(e.curr.quat.rotate(Vec3.sub(q.pos, e.ac.massModel.cg)).add(e.curr.pos));
      const pad = Math.min(q.half.x, q.half.y, q.half.z);
      const ay = Math.abs(c.y);
      const fuselage = c.x > Tanker.TAIL_X - pad && c.x < Tanker.NOSE_X + pad && Math.hypot(c.y, c.z - Tanker.AXIS_Z) < 2.25 + pad;
      const w = Tanker.wingAt(ay);
      const wing = ay < Tanker.HALF_SPAN + pad && c.x < w.le + pad && c.x > w.le - w.chord - pad && Math.abs(c.z - w.z) < 0.45 + pad;
      // the tailplane (7.3 m half-span, 2.1 m above the axis) and the fin (to 9.9 m)
      const tail = c.x < -16 && c.x > Tanker.TAIL_X - pad && (ay < 7.3 + pad && Math.abs(c.z + 2.1) < 0.45 + pad || ay < 0.45 + pad && c.z < -2 && c.z > -9.9 - pad);
      if (fuselage || wing || tail) {
        e.ac.damage.hitModule('fuselage', 1); e.ac.damage.hitModule('cockpit', 1);
        world.pushEvent({ kind: 'collision', source: e.id, target: this.id, weapon: 'collision', pos: e.curr.pos.toArray(), strength: 1, modules: ['fuselage'] });
        return;
      }
    }
  }
}
