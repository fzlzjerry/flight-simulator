/**
 * Aircraft = rigid body + mass model + aerodynamics + engines + actuators + FCS (+ gear in Phase 2).
 *
 * Per fixed step:
 *   1. FCS (with observables from the end of the previous step) → effector commands
 *   2. actuators (rate/position limited) → effector positions, held constant through the step
 *   3. engines (spool dynamics) → thrust magnitudes, held constant through the step
 *   4. RK4 integration of the rigid body with ΣF/ΣM evaluated at every stage
 *   5. fuel burn → mass properties; observables for the next step / renderer / HUD
 * Nothing outside step()/spawn() can modify the motion state.
 */
import type { AircraftData } from './data/schema';
import { AeroModel, newCoefficients, type AeroCoefficients } from './aero/AeroModel';
import { MassModel } from './body/MassModel';
import { RigidBody6DOF, newBodyState, type BodyState, type ForceMoment, type MassProps } from './body/RigidBody6DOF';
import { Engine } from './propulsion/Engine';
import { LiftSystem } from './propulsion/LiftSystem';
import { LandingGear, type GearCommand } from './gear/LandingGear';
import { Stores } from './stores/Stores';
import { DamageState } from './combat/Damage';
import type { MissileData, WeaponCatalog } from './data/weaponSchema';
import { Actuator } from './systems/Actuator';
import { FlightSystems } from './systems/FlightSystems';
import { Fcs, type FcsObservables, type FcsPlant } from './fcs/Fcs';
import { Vec3 } from './math/vec3';
import { Turbulence } from './weather/Wind';
import { WingIce } from './weather/Weather';

/** each aircraft's turbulence has its own seed (in creation order, so a session repeats) */
let turbulenceSeed = 1;
import { Quat } from './math/quat';
import type { Mat3 } from './math/mat3';
import { isa, newAtmosphereState, gravity, impactPressure, casFromImpactPressure, eas, type AtmosphereState } from './atmosphere';
import { DEG, G0, RAD, R_EARTH, wrapPi } from './units';
import { neutralCommand, type PilotCommand } from './control';
import type { Terrain, World } from './World';
import { defaultWorld, SURFACE_UP } from './World';
import { DragChute, type ChuteState } from './gear/DragChute';

/** An aircraft flown on another machine, as its owner last sent it (multiplayer): see `Aircraft.applyRemote`. */
export interface RemoteAircraftState {
  state: BodyState;
  /** effector positions (rad), in this type's effector order */
  effPos: ArrayLike<number>;
  gear: number;
  canopy: number;
  canopyJettisoned: boolean;
  engines: { power: number; ab: number; running: boolean; thrust: number }[];
  /** STOVL conversion (0 without a lift system) */
  conv: number;
  chute: { state: ChuteState; inflation: number } | null;
  /** bay door positions, in the type's bay order */
  bays: number[];
  throttle: number;
  speedbrake: number;
  gearDown: boolean;
  crashed: boolean;
  /** total fuel aboard (kg) */
  fuel: number;
}

export interface Observables extends FcsObservables {
  time: number;
  alt: number; // m MSL
  agl: number; // m above terrain
  tas: number;
  cas: number;
  eas: number;
  rho: number;
  sos: number; // speed of sound
  nx: number;
  ny: number;
  /** total acceleration magnitude in g felt by the pilot (|specific force|/g0) */
  gTotal: number;
  heading: number; // rad
  pitch: number; // rad
  roll: number; // rad
  gamma: number; // flight path angle, rad
  track: number; // rad
  vs: number; // vertical speed (+up) m/s
  vn: number; // ground velocity north (m/s)
  ve: number; // ground velocity east (m/s)
  surfaceSpeed: number;
  alphaDot: number;
  mass: number;
  fuel: number;
  fuelFraction: number;
  thrust: number; // indicated net thrust (N); reads zero on fuel exhaustion
  energy: number; // total mechanical energy J (½mv² + ½ωᵀIω + mΦ)
}

export interface ForcesBreakdown {
  aeroF: Vec3;
  aeroM: Vec3;
  thrustF: Vec3;
  thrustM: Vec3;
  gravF: Vec3;
  gearF: Vec3;
  gearM: Vec3;
  totalF: Vec3;
  totalM: Vec3;
}

export interface SpawnConditions {
  /** NED position (m) */
  pos: [number, number, number];
  /** true airspeed (m/s) */
  V: number;
  velocityFrame?: 'air' | 'surface' | 'inertial';
  heading: number; // rad
  /** flight-path angle (rad) */
  gamma?: number;
  /** bank (rad) */
  roll?: number;
  /** angle of attack (rad) — normally from trim */
  alpha?: number;
  /** body rates */
  omega?: [number, number, number];
  /** engine power level 0..100 */
  power?: number;
  cold?: boolean;
  /** FCS virtual channel values (deg) — normally from trim */
  u?: [number, number, number];
  /** sideslip (rad) */
  beta?: number;
  /** explicit pitch attitude (rad) instead of γ + α (ground spawn) */
  pitch?: number;
  fuelFraction?: number;
  gearDown?: boolean;
  /** STOVL conversion state at spawn (0 conventional … 1 converted; aircraft with a lift system) */
  stovl?: number;
}

const newForces = (): ForcesBreakdown => ({
  aeroF: new Vec3(),
  aeroM: new Vec3(),
  thrustF: new Vec3(),
  thrustM: new Vec3(),
  gravF: new Vec3(),
  gearF: new Vec3(),
  gearM: new Vec3(),
  totalF: new Vec3(),
  totalM: new Vec3(),
});

export class Aircraft implements FcsPlant {
  readonly data: AircraftData;
  readonly world: World;
  readonly aero: AeroModel;
  readonly massModel: MassModel;
  readonly engines: Engine[];
  readonly systems: FlightSystems;
  /** STOVL lift system (data `propulsion.stovl`), else null */
  readonly lift: LiftSystem | null;
  readonly actuators: Actuator[];
  readonly effectorIds: string[];
  readonly effIndex: Map<string, number>;
  readonly effMin: Float64Array;
  readonly effMax: Float64Array;
  readonly effRate: Float64Array;
  readonly body = new RigidBody6DOF();
  readonly fcs: Fcs;
  readonly obs: Observables;
  readonly coeffs: AeroCoefficients = newCoefficients();
  readonly forces: ForcesBreakdown = newForces();
  readonly aeroRef: Vec3;
  readonly contactPoints: Vec3[];
  private readonly reach: number;
  /** effector positions (rad), held through a step */
  readonly effPos: Float64Array;
  get speedbrakePos(): number { return this.fcs.speedbrakePosition(this.effPos); }
  /** gear extension 0..1 (1 = down and locked) */
  gearPos = 0;
  crashed = false;
  crashReason = '';
  /** analysis only: total thrust override (N) applied at spawn (trim / performance); null in normal flight */
  thrustOverride: number | null = null;
  /** freeze fuel quantity (tests) */
  freezeFuel = false;
  readonly gear: LandingGear;
  /** weapons carried, bay doors, gun (empty until a loadout is loaded) */
  readonly stores: Stores;
  /** the brake parachute, on the types that carry one */
  readonly chute: DragChute | null;
  readonly damage: DamageState;
  /** steering/brake inputs to the gear (set each step from the pilot command) */
  get gearCmd(): GearCommand { return this.gear.command; }
  /** wheels in contact at the last observation */
  wow = 0;
  /** last touchdown: max sink rate over the wheels that touched (m/s) */
  lastTouchdownSink = 0;
  /**
   * Landing damage: a hard landing over the gear's limit damages it (it stays down); well over it, or a strut driven
   * past its stroke, the gear collapses and the airframe comes down on its belly. `ditched`: a controlled water landing
   * (the pilot survives). `landingEvents` queues what happened for the HUD.
   */
  gearDamaged = false;
  gearCollapsed = false;
  ditched = false;
  readonly landingEvents: string[] = [];
  private collapsedAt = -Infinity;
  private readonly scraping = new Set<number>();
  /** gear reactions are part of the force model only for integration/observation, not for the FCS probes */
  private gearInForces = true;
  private readonly wheelProbe: { height: number; sink: number }[];
  cmd: PilotCommand = neutralCommand();
  /** inertia/h exposed for the FCS */
  get inertia(): Mat3 {
    return this.massModel.inertia;
  }
  readonly h = new Vec3();

  // compiled aero input mixing
  private readonly inputMix: { varIdx: number; eff: Int32Array; gain: Float64Array }[];
  private readonly tvc: { pitch: number; yaw: number }[];
  private readonly vi: Record<string, number>;
  private readonly atm: AtmosphereState = newAtmosphereState();
  private readonly state = newBodyState();
  private readonly mp: MassProps;
  private readonly fm: ForceMoment = { F: new Vec3(), M: new Vec3() };
  private readonly t1 = new Vec3();
  /** scratch for the airframe-contact forces and checks */
  private readonly c1 = new Vec3();
  private readonly c2 = new Vec3();
  private readonly c3 = new Vec3();
  private readonly c4 = new Vec3();
  /** this aircraft's turbulence (body-axis gusts, advanced each step while the weather has turbulence) */
  readonly turbulence = new Turbulence(turbulenceSeed++);
  readonly wingIce = new WingIce();
  /** canopy position (0 closed … 1 open), what the pilot wants, and whether it has been jettisoned (an ejection) */
  canopy = 0;
  canopyOpen = false;
  canopyJettisoned = false;
  /** Instantaneous average cannon recoil force (N, positive = aft along -x at gun mount). */
  gunRecoil_N = 0;
  /** Extra aft drag area (m²) from a deployed towed decoy. */
  towedDragArea = 0;
  /** Sustained extreme structural overload and external-store over-G timers (s). */
  private structuralOverloadS = 0;
  private storeOverloadS = 0;
  /** air-relative velocity in body axes for a state (scratch) */
  private readonly airVel = new Vec3();
  private readonly windN = new Vec3();
  private readonly t2 = new Vec3();
  private readonly t3 = new Vec3();
  private readonly tp = new Vec3();
  private readonly vt: [number, number, number] = [0, 0, 0];
  private prevAlpha = 0;
  private readonly forceFn: (s: Readonly<BodyState>, out: ForceMoment) => void;

  constructor(data: AircraftData, world: World = defaultWorld(), options?: { freeAir?: boolean }) {
    this.data = data;
    this.world = world;
    this.aero = new AeroModel(data.aero);
    this.aero.freeAir = options?.freeAir ?? false;
    // the towed-decoy kit in the aft fuselage: at the rearmost nozzle
    const aft = data.propulsion.engines.reduce((a, e) => (e.pos_m[0] < a[0] ? e.pos_m : a), data.propulsion.engines[0].pos_m);
    this.stores = new Stores(data.stores, data.avionics, Vec3.from(aft));
    this.chute = data.gear.dragChute ? new DragChute(data.gear.dragChute) : null;
    this.damage = new DamageState(data);
    this.massModel = new MassModel(data.mass);
    this.engines = data.propulsion.engines.map((e) => new Engine(e, data.propulsion.tables));
    this.systems = new FlightSystems(data, this.engines);
    this.actuators = data.effectors.map((e) => new Actuator(e.id, e.min_deg * DEG, e.max_deg * DEG, e.rate_degs * DEG, e.tau_s));
    this.effectorIds = data.effectors.map((e) => e.id);
    this.effScale = new Float64Array(this.effectorIds.length).fill(1);
    this.effIndex = new Map(this.effectorIds.map((id, i) => [id, i]));
    this.effMin = Float64Array.from(this.actuators.map((a) => a.min));
    this.effMax = Float64Array.from(this.actuators.map((a) => a.max));
    this.effRate = Float64Array.from(data.effectors.map((e) => e.rate_degs * DEG));
    this.effPos = new Float64Array(this.actuators.length);
    this.aeroRef = Vec3.from(data.geometry.aeroRefPoint_m);
    this.contactPoints = data.geometry.contactPoints_m.map((p) => Vec3.from(p));
    // how far any contact point can be from the CG (CG travel included)
    this.reach = Math.max(data.geometry.length_m, data.geometry.span_m, ...this.contactPoints.map((p) => p.length()));
    this.gear = new LandingGear(data.gear, world.weather);
    this.wheelProbe = this.gear.units.map(() => ({ height: 0, sink: 0 }));
    this.inputMix = Object.entries(data.aero.inputs).map(([name, mix]) => {
      const ids = Object.keys(mix);
      return {
        varIdx: this.aero.index(name),
        eff: Int32Array.from(
          ids.map((id) => {
            const i = this.effIndex.get(id);
            if (i === undefined) throw new Error(`aero.inputs.${name}: unknown effector '${id}'`);
            return i;
          }),
        ),
        gain: Float64Array.from(ids.map((id) => mix[id])),
      };
    });
    this.tvc = this.engines.map((e) => {
      const t = e.data.tvc;
      const idx = (id: string | null | undefined) => {
        if (!id) return -1;
        const i = this.effIndex.get(id);
        if (i === undefined) throw new Error(`engine ${e.id}: unknown TVC effector '${id}'`);
        return i;
      };
      return { pitch: idx(t?.pitchEffector), yaw: idx(t?.yawEffector) };
    });
    const vi = (n: string) => this.aero.index(n);
    this.vi = {
      mach: vi('mach'),
      alt: vi('alt_m'),
      qbar: vi('qbar'),
      phat: vi('phat'),
      qhat: vi('qhat'),
      rhat: vi('rhat'),
      adot: vi('adot_hat'),
      hagl: vi('hagl_b'),
      gear: vi('gear'),
    };
    const knobs = data.calibration?.knobs ?? {};
    for (const e of this.engines) e.thrustScale = knobs.thrustScale ?? 1;
    this.lift = data.propulsion.stovl ? new LiftSystem(data.propulsion.stovl, this.engines, this.effIndex, this.effMax) : null;
    if (this.lift) this.lift.calibrate(this.engines[this.lift.engineIndex]);
    Object.assign(this.aero.knobs, knobs);
    this.mp = { mass: this.massModel.mass, inertia: this.massModel.inertia, inertiaInv: this.massModel.inertiaInv, h: this.h };
    this.fcs = new Fcs(data, this);
    this.obs = {
      time: 0,
      alpha: 0,
      beta: 0,
      V: 0,
      mach: 0,
      qbar: 0,
      ps: 101325,
      nz: 1,
      p: 0,
      q: 0,
      r: 0,
      qdot: 0,
      gxb: 0,
      gyb: 0,
      gzb: 1,
      onGround: false,
      gear: 0,
      stovl: 0,
      gRatio: 1,
      alt: 0,
      agl: 0,
      aglGear: 0,
      tas: 0,
      cas: 0,
      eas: 0,
      rho: 1.225,
      sos: 340,
      nx: 0,
      ny: 0,
      gTotal: 1,
      heading: 0,
      pitch: 0,
      roll: 0,
      gamma: 0,
      track: 0,
      vs: 0,
      vn: 0,
      ve: 0,
      surfaceSpeed: 0,
      alphaDot: 0,
      mass: this.massModel.mass,
      fuel: this.massModel.fuelMass,
      fuelFraction: 0,
      thrust: 0,
      energy: 0,
    };
    this.forceFn = (s, out) => this.computeForces(s, this.effPos, out, null);
  }

  // ---------------------------------------------------------------- forces
  /**
   * Total force/moment about the CG for state `s` and effector positions `eff` (rad).
   * If `record` is given, the component breakdown and coefficients are stored there.
   */
  computeForces(s: Readonly<BodyState>, eff: Float64Array, out: ForceMoment, record: ForcesBreakdown | null): void {
    const atm = isa(-s.pos.z, this.atm);
    const v = this.aero.vars;
    // air-relative velocity: the inertial velocity less the wind (mean by height, plus this aircraft's turbulence)
    const vel = this.airVelocity(s, this.airVel);
    const u = vel.x,
      vv = vel.y,
      w = vel.z;
    const V = Math.sqrt(u * u + vv * vv + w * w);
    const alpha = Math.atan2(w, u);
    const beta = V > 1e-6 ? Math.asin(Math.max(-1, Math.min(1, vv / V))) : 0;
    const qbar = 0.5 * atm.rho * V * V;
    const Vh = Math.max(V, 1);
    const ref = this.aero.ref;
    v[this.vi.mach] = V / atm.a;
    v[this.vi.alt] = atm.alt;
    v[this.vi.qbar] = qbar;
    v[this.vi.phat] = (s.omega.x * ref.b) / (2 * Vh);
    v[this.vi.qhat] = (s.omega.y * ref.cbar) / (2 * Vh);
    v[this.vi.rhat] = (s.omega.z * ref.b) / (2 * Vh);
    v[this.vi.adot] = this.noAlphaDot ? 0 : (this.obs.alphaDot * ref.cbar) / (2 * Vh);
    v[this.vi.gear] = this.gearPos;
    const hTerrain = this.aero.freeAir || this.thrustOverride !== null ? -Infinity : this.terrainUnder(s.pos.x, s.pos.y, -s.pos.z);
    v[this.vi.hagl] = -s.pos.z <= hTerrain ? Infinity : (-s.pos.z - hTerrain) / ref.b;
    const effScale = this.effectorScales();
    for (const m of this.inputMix) {
      let x = 0;
      for (let i = 0; i < m.eff.length; i++) x += m.gain[i] * eff[m.eff[i]] * effScale[m.eff[i]];
      v[m.varIdx] = x * RAD;
    }
    const c = this.aero.evaluate(alpha, beta, record ? this.coeffs : this.scratchCoeffs);
    const qS = qbar * ref.S;
    const cg = this.massModel.cg;
    // aero force (body) and moment about ref → CG
    const Fa = this.t1.set(qS * c.CX, qS * c.CY, qS * c.CZ);
    this.wingIce.apply(Fa, vel, qS, Vh);
    const Ma = this.t2.set(qS * ref.b * c.Cl, qS * ref.cbar * c.Cm, qS * ref.b * c.Cn);
    if (this.systems.wear > 0) Fa.addScaled(vel, -qS * 0.008 * this.systems.wear / Vh);
    if (this.damage.hasDamage) {
      const pStab = this.damage.pitchStabilityScale;
      const yStab = this.damage.yawStabilityScale;
      if (pStab < 1) Ma.y *= pStab;
      if (yStab < 1) Ma.z *= yStab;
      if (this.damage.dragArea > 0) {
        Ma.x += qS * c.CL * ref.b * 0.125 * (this.damage.leftWing - this.damage.rightWing);
        Fa.z *= this.damage.liftScale;
        // Non-wing damaged skin adds drag at aero reference; wing damage drag acts at each wing's lateral arm below.
        const bodyDrag = qbar * this.damage.bodyDragArea;
        if (bodyDrag > 0) Fa.addScaled(vel, -bodyDrag / Vh);
      }
    }
    const rRef = this.t3.copy(this.aeroRef).sub(cg);
    // M_cg = M_ref + r × F
    const Mx = Ma.x + (rRef.y * Fa.z - rRef.z * Fa.y);
    const My = Ma.y + (rRef.z * Fa.x - rRef.x * Fa.z);
    const Mz = Ma.z + (rRef.x * Fa.y - rRef.y * Fa.x);
    let Fx = Fa.x,
      Fy = Fa.y,
      Fz = Fa.z;
    let MX = Mx,
      MY = My,
      MZ = Mz;
    if (record) {
      record.aeroF.set(Fa.x, Fa.y, Fa.z);
      record.aeroM.set(Mx, My, Mz);
      record.thrustF.set(0, 0, 0);
      record.thrustM.set(0, 0, 0);
    }
    // Asymmetric wing damage drag applied at each wing module's position (yaws nose toward the damaged/broken wing).
    if (this.damage.hasDamage && V > 1e-3) {
      const k = -qbar / V;
      for (const side of ['left', 'right'] as const) {
        const area = this.damage.wingDragArea(side);
        if (area <= 0) continue;
        const mPos = this.damage.module(side === 'left' ? 'leftWing' : 'rightWing').pos;
        const fx = k * area * u, fy = k * area * vv, fz = k * area * w;
        const rx = mPos.x - cg.x, ry = mPos.y - cg.y, rz = mPos.z - cg.z;
        const mx = ry * fz - rz * fy, my = rz * fx - rx * fz, mz = rx * fy - ry * fx;
        Fx += fx; Fy += fy; Fz += fz;
        MX += mx; MY += my; MZ += mz;
        if (record) {
          record.aeroF.x += fx; record.aeroF.y += fy; record.aeroF.z += fz;
          record.aeroM.x += mx; record.aeroM.y += my; record.aeroM.z += mz;
        }
      }
    }
    // stores: external weapons, empty mounted pylons and open bay doors add drag where they are (so they also pitch and yaw the jet).
    // External stores/pylons suffer transonic/supersonic wave-drag rise above M 0.85 (peaking ~2.1× near M 1.12).
    const sd = this.stores.drag;
    if (sd.length > 0 && V > 1e-3) {
      const mach = V / atm.a;
      const machFactor = mach <= 0.85 ? 1
        : mach <= 1.12 ? 1 + 1.1 * ((mach - 0.85) / 0.27) ** 1.4
        : 1.55 + 0.55 * Math.exp(-3.2 * (mach - 1.12));
      const k = -qbar / V;
      for (const it of sd) {
        const effArea = it.external ? it.area * machFactor : it.area;
        const fx = k * effArea * u,
          fy = k * effArea * vv,
          fz = k * effArea * w;
        const rx = it.pos.x - cg.x,
          ry = it.pos.y - cg.y,
          rz = it.pos.z - cg.z;
        const mx = ry * fz - rz * fy,
          my = rz * fx - rx * fz,
          mz = rx * fy - ry * fx;
        Fx += fx;
        Fy += fy;
        Fz += fz;
        MX += mx;
        MY += my;
        MZ += mz;
        if (record) {
          record.aeroF.x += fx;
          record.aeroF.y += fy;
          record.aeroF.z += fz;
          record.aeroM.x += mx;
          record.aeroM.y += my;
          record.aeroM.z += mz;
        }
      }
    }
    // the brake parachute: its drag along the airflow, pulling at the risers' attachment
    const chuteArea = this.chute?.dragArea ?? 0;
    if (chuteArea > 0 && V > 1e-3) {
      const k = (-qbar / V) * chuteArea, a = this.chute!.data.attach_m;
      const fx = k * u, fy = k * vv, fz = k * w;
      const rx = a[0] - cg.x, ry = a[1] - cg.y, rz = a[2] - cg.z;
      const mx = ry * fz - rz * fy, my = rz * fx - rx * fz, mz = rx * fy - ry * fx;
      Fx += fx; Fy += fy; Fz += fz;
      MX += mx; MY += my; MZ += mz;
      if (record) {
        record.aeroF.x += fx; record.aeroF.y += fy; record.aeroF.z += fz;
        record.aeroM.x += mx; record.aeroM.y += my; record.aeroM.z += mz;
      }
    }
    // Towed RF decoy drag along airflow at aft tail mount
    if (this.towedDragArea > 0 && V > 1e-3) {
      const k = (-qbar / V) * this.towedDragArea;
      const fx = k * u, fy = k * vv, fz = k * w;
      Fx += fx; Fy += fy; Fz += fz;
      if (record) { record.aeroF.x += fx; record.aeroF.y += fy; record.aeroF.z += fz; }
    }
    // Cannon firing recoil force (-x body axis) and off-axis torque at gun muzzle mount
    if (this.gunRecoil_N > 0 && this.stores.gun) {
      const fx = -this.gunRecoil_N;
      const gp = this.stores.gun.pos;
      const ry = gp.y - cg.y, rz = gp.z - cg.z;
      const my = rz * fx, mz = -ry * fx;
      Fx += fx; MY += my; MZ += mz;
      if (record) { record.thrustF.x += fx; record.thrustM.y += my; record.thrustM.z += mz; }
    }
    // thrust (a STOVL engine: its main-nozzle share of the lift while converted, swivelled about its pivot; the
    // nozzle's yaw vectoring is live only while converted)
    for (let i = 0; i < this.engines.length; i++) {
      const e = this.engines[i];
      if (e.thrust === 0) continue;
      const ls = this.lift !== null && this.lift.engineIndex === i ? this.lift : null;
      const T = ls ? ls.mainThrust(e.thrust, eff) : e.thrust;
      const tv = this.tvc[i];
      const dp = tv.pitch >= 0 ? eff[tv.pitch] * effScale[tv.pitch] : 0;
      const dir = e.direction(dp, (tv.yaw >= 0 ? eff[tv.yaw] * effScale[tv.yaw] : 0) * (ls ? ls.conv : 1), this.t1);
      const pt = e.thrustPoint(dp, this.tp);
      const fx = dir.x * T,
        fy = dir.y * T,
        fz = dir.z * T;
      const rx = pt.x - cg.x,
        ry = pt.y - cg.y,
        rz = pt.z - cg.z;
      const mx = ry * fz - rz * fy,
        my = rz * fx - rx * fz,
        mz = rx * fy - ry * fx;
      Fx += fx;
      Fy += fy;
      Fz += fz;
      MX += mx;
      MY += my;
      MZ += mz;
      if (record) {
        record.thrustF.x += fx;
        record.thrustF.y += fy;
        record.thrustF.z += fz;
        record.thrustM.x += mx;
        record.thrustM.y += my;
        record.thrustM.z += mz;
      }
    }
    // STOVL lift fan and roll posts: thrust along body −z, F = (0, 0, −T) at r → M = (−r_y·T, r_x·T, 0)
    if (this.lift !== null && this.lift.conv > 0) {
      const ls = this.lift;
      const [tFan, tL, tR] = ls.verticalThrusts(this.engines[ls.engineIndex].thrust, eff, this.vt, -s.pos.z <= hTerrain ? Infinity : -s.pos.z - hTerrain);
      const pts = [ls.fan, ls.postL, ls.postR];
      const ts = [tFan, tL, tR];
      for (let k = 0; k < 3; k++) {
        const rx = pts[k].x - cg.x,
          ry = pts[k].y - cg.y;
        const t = ts[k];
        Fz -= t;
        MX -= ry * t;
        MY += rx * t;
        if (record) {
          record.thrustF.z -= t;
          record.thrustM.x -= ry * t;
          record.thrustM.y += rx * t;
        }
      }
    }
    // gravity
    const gdir = s.quat.rotateInverse(this.t2.set(0, 0, 1), this.t2);
    const W = this.massModel.mass * gravity(-s.pos.z);
    Fx += gdir.x * W;
    Fy += gdir.y * W;
    Fz += gdir.z * W;
    if (record) record.gravF.set(gdir.x * W, gdir.y * W, gdir.z * W);
    // landing gear (down and locked, near the ground)
    const gF = this.gF.set(0, 0, 0),
      gM = this.gM.set(0, 0, 0);
    if (this.gearInForces && this.gearPos >= 1 && !this.gearCollapsed && -s.pos.z - hTerrain < this.gear.reach) {
      const n = this.gear.evaluate(s, cg, this.world.terrain, this.gearCmd, gF, gM, !!record);
      if (record) this.wow = n;
      Fx += gF.x;
      Fy += gF.y;
      Fz += gF.z;
      MX += gM.x;
      MY += gM.y;
      MZ += gM.z;
    } else if (record) {
      this.wow = 0;
      this.gear.clearContacts();
    }
    // the airframe on the ground (belly, tail, wingtips, nose): a stiff spring-damper along the surface normal and sliding
    // friction, so a gear-up landing or a tail strike scrapes along instead of stopping dead; damage and the crash
    // rules are in checkCrash. (A CG at or under the surface is no airframe on the ground: the performance and trim
    // analyses fly at "sea level" over a flat 0 m world.)
    const cgHeight = -s.pos.z - hTerrain;
    if (cgHeight < this.reach + 2 && cgHeight > 0.15) {
      // ~8 cm of give (the skin and the ground crushing), lightly damped: a 4 m/s belly arrival is a ~7 g jolt
      const mass = this.massModel.mass, k = (mass * 9.81) / 0.08, c = 0.15 * Math.sqrt(k * mass);
      for (const p of this.contactPoints) {
        const r = Vec3.sub(p, cg, this.c1);
        const wp = s.quat.rotate(r, this.c2).add(s.pos);
        const depth = this.world.terrain.heightAt(wp.x, wp.y) + wp.z;
        if (depth <= 0) continue;
        // the point's velocity in NED: v + ω × r, rotated
        const vb = this.c3.copy(s.vel).add(Vec3.cross(s.omega, r, this.c4));
        const vw = s.quat.rotate(vb, this.c3);
        const sv = this.world.terrain.surfaceVelocity?.(wp.x, wp.y);
        if (sv) { vw.x -= sv[0]; vw.y -= sv[1]; }
        // an arrival over 5 m/s is a crash (checkCrash), not something the airframe holds up
        const up = this.world.terrain.normalAt?.(wp.x, wp.y) ?? SURFACE_UP, sink = -vw.dot(up);
        if (sink > 5) continue;
        const N = Math.max(0, k * Math.min(depth * -up.z, 0.6) + c * sink);
        vw.addScaled(up, sink);
        const mu = 0.45 * N / Math.max(vw.length(), 0.3);
        const fw = this.c4.copy(up).scale(N).addScaled(vw, -mu);
        const fb = s.quat.rotateInverse(fw, this.c4);
        Fx += fb.x; Fy += fb.y; Fz += fb.z;
        MX += r.y * fb.z - r.z * fb.y; MY += r.z * fb.x - r.x * fb.z; MZ += r.x * fb.y - r.y * fb.x;
      }
    }
    if (record) {
      record.gearF.copy(gF);
      record.gearM.copy(gM);
      record.totalF.set(Fx, Fy, Fz);
      record.totalM.set(MX, MY, MZ);
    }
    out.F.set(Fx, Fy, Fz);
    out.M.set(MX, MY, MZ);
  }
  private readonly scratchCoeffs: AeroCoefficients = newCoefficients();
  private readonly gF = new Vec3();
  private readonly gM = new Vec3();
  private readonly fmScratch: ForceMoment = { F: new Vec3(), M: new Vec3() };

  get mass(): number {
    return this.massModel.mass;
  }

  /**
   * FcsPlant: force and moment about the CG at the current state for candidate effector positions. In the air:
   * aero + thrust. On the wheels the ground reactions are included, so the incremental inversion keeps adding
   * deflection while the nose gear absorbs it (rotation starts when the nose actually unloads).
   */
  /** Current thrust direction of engine `i` (body axes, unit; the exhaust leaves along −dir), incl. TVC. */
  thrustDirection(i: number, out: Vec3): Vec3 {
    const tv = this.tvc[i];
    const yawLive = this.lift !== null && this.lift.engineIndex === i ? this.lift.conv : 1;
    const scale = this.effectorScales();
    return this.engines[i].direction(tv.pitch >= 0 ? this.effPos[tv.pitch] * scale[tv.pitch] : 0, (tv.yaw >= 0 ? this.effPos[tv.yaw] * scale[tv.yaw] : 0) * yawLive, out);
  }

  /** Current thrust point of engine `i` (body axes): the nozzle exit, moved about the swivel pivot when vectored. */
  thrustPointOf(i: number, out: Vec3): Vec3 {
    const tv = this.tvc[i];
    return this.engines[i].thrustPoint(tv.pitch >= 0 ? this.effPos[tv.pitch] * this.effectorScales()[tv.pitch] : 0, out);
  }

  /** FcsPlant (STOVL): power level 0..50 giving this vertical lift-system thrust with the main nozzle at `swivel` (rad). */
  stovlPowerFor(lift: number, swivel: number): number {
    const ls = this.lift;
    if (!ls) return 0;
    const e = this.engines[ls.engineIndex];
    const [idle, mil] = e.levels(isa(this.obs.alt, this.atmP), this.obs.mach, this.lvP);
    const T = lift / Math.max(ls.verticalPerThrust(swivel), 0.05);
    return Math.max(0, Math.min(50, (50 * (T - idle)) / Math.max(mil - idle, 1)));
  }
  /** FcsPlant (STOVL): vertical lift-system thrust (N) at engine power level `power` with the main nozzle at `swivel` (rad). */
  stovlLiftAt(power: number, swivel: number): number {
    const ls = this.lift;
    if (!ls) return 0;
    const e = this.engines[ls.engineIndex];
    const [idle, mil] = e.levels(isa(this.obs.alt, this.atmP), this.obs.mach, this.lvP);
    return (idle + ((mil - idle) * Math.max(0, Math.min(power, 50))) / 50) * ls.verticalPerThrust(swivel);
  }

  /** FcsPlant (STOVL): the lift system's engine power level now. */
  stovlEnginePower(): number {
    return this.lift ? this.engines[this.lift.engineIndex].power : 0;
  }
  private readonly atmP = newAtmosphereState();
  private readonly lvP: [number, number, number] = [0, 0, 0];

  forceMomentFor(eff: Float64Array, outF: Vec3, outM: Vec3): void {
    this.gearInForces = this.wow > 0;
    this.computeForces(this.state, eff, this.fmScratch, null);
    this.gearInForces = true;
    outF.copy(this.fmScratch.F);
    outM.copy(this.fmScratch.M);
  }

  /**
   * FcsPlant: force/moment at a hypothetical α with zero body rates and no α̇ term (speed, β and attitude
   * unchanged), gear excluded — the airframe's static moment balance, used for control-authority estimates.
   */
  forceMomentAtAlpha(alpha: number, eff: Float64Array, outF: Vec3, outM: Vec3): void {
    const p = this.probeAlpha(alpha);
    p.omega.set(0, 0, 0);
    this.gearInForces = false;
    this.noAlphaDot = true;
    this.computeForces(p, eff, this.fmScratch, null);
    this.noAlphaDot = false;
    this.gearInForces = true;
    outF.copy(this.fmScratch.F);
    outM.copy(this.fmScratch.M);
  }
  private noAlphaDot = false;

  private readonly perturbed = newBodyState();

  private probeAlpha(alpha: number): BodyState {
    const s = this.state, p = this.perturbed;
    const air = this.airVelocity(s, this.airVel), vxz = Math.hypot(air.x, air.z);
    p.pos.copy(s.pos);
    p.quat.copy(s.quat);
    p.omega.copy(s.omega);
    p.vel.set(s.vel.x - air.x + vxz * Math.cos(alpha), s.vel.y, s.vel.z - air.z + vxz * Math.sin(alpha));
    return p;
  }
  /** terrain height under a point; the force model asks ~15 times a step for nearly the same spot: in flight (50 m
   * clear) the answer for a point within 2 m stands, near the ground it is exact (the gear and ground effect read it) */
  private readonly hCache: { n: number; e: number; h: number; terrain: Terrain | null } = { n: Number.NaN, e: Number.NaN, h: 0, terrain: null };
  private terrainUnder(n: number, e: number, alt: number): number {
    const c = this.hCache, terrain = this.world.terrain;
    if (Math.abs(n - c.n) + Math.abs(e - c.e) < 2 && alt - c.h > 50 && c.terrain === terrain) return c.h;
    c.n = n;
    c.e = e;
    c.terrain = terrain;
    c.h = terrain.heightAt(n, e);
    return c.h;
  }

  /** battle damage per effector, once per step (computeForces runs ~15 times a step; each lookup was three regexes) */
  private readonly effScale: Float64Array;
  private readonly effScaleKey = { time: Number.NaN, epoch: -1, damage: -1 };

  private effectorScales(): Float64Array {
    const k = this.effScaleKey, d = this.damage;
    if (k.time !== this.body.time || k.epoch !== this.epoch || k.damage !== d.version) {
      k.time = this.body.time;
      k.epoch = this.epoch;
      k.damage = d.version;
      for (let i = 0; i < this.effScale.length; i++) this.effScale[i] = d.effectorScale(this.effectorIds[i]);
    }
    return this.effScale;
  }

  /** nzPerAlpha for one state: the instructor (twice) and the FCS ask in the same step, each answer two force build-ups */
  private readonly nzpa = { time: Number.NaN, epoch: -1, damage: -1, mass: Number.NaN, value: 0 };
  /** counts spawns (the body clock starts over at each) */
  private epoch = 0;
  /** FcsPlant: ∂Nz/∂α (g/rad) at the current state, by a +1° α perturbation (speed and rates held). */
  nzPerAlpha(): number {
    const c = this.nzpa;
    if (c.time === this.body.time && c.epoch === this.epoch && c.damage === this.damage.version && c.mass === this.massModel.mass) return c.value;
    c.time = this.body.time;
    c.epoch = this.epoch;
    c.damage = this.damage.version;
    c.mass = this.massModel.mass;
    c.value = this.computeNzPerAlpha();
    return c.value;
  }

  private computeNzPerAlpha(): number {
    const s = this.state;
    const air = this.airVelocity(s, this.airVel);
    if (air.length() < 1) return 0;
    const da = 1 * DEG;
    const p = this.probeAlpha(Math.atan2(air.z, air.x) + da);
    this.gearInForces = false;
    this.computeForces(s, this.effPos, this.fmScratch, null);
    const fz0 = this.fmScratch.F.z;
    this.computeForces(p, this.effPos, this.fmScratch, null);
    this.gearInForces = true;
    // gravity identical in both (same attitude) → difference is aerodynamic + thrust
    const dFz = this.fmScratch.F.z - fz0;
    return -dFz / (this.massModel.mass * G0) / da;
  }

  // ---------------------------------------------------------------- lifecycle
  spawn(ic: SpawnConditions): void {
    this.epoch++;
    this.damage.reset();
    this.structuralOverloadS = this.storeOverloadS = 0;
    this.massModel.setDetachedWings(null, null);
    this.canopy = 0; this.canopyOpen = this.canopyJettisoned = false;
    this.turbulence.reset();
    this.wingIce.amount = 0;
    const gamma = ic.gamma ?? 0;
    const alpha = ic.alpha ?? 2 * DEG;
    const roll = ic.roll ?? 0;
    const theta = ic.pitch ?? gamma + alpha * Math.cos(roll);
    const q = Quat.fromEuler(ic.heading, theta, roll);
    const st = newBodyState();
    st.pos.set(ic.pos[0], ic.pos[1], ic.pos[2]);
    const beta = ic.beta ?? 0;
    st.vel.set(ic.V * Math.cos(alpha) * Math.cos(beta), ic.V * Math.sin(beta), ic.V * Math.sin(alpha) * Math.cos(beta));
    st.quat.copy(q);
    const wind = this.world.wind;
    if (ic.velocityFrame === 'surface') {
      const deck = this.world.terrain.surfaceVelocity?.(st.pos.x, st.pos.y);
      if (deck) st.vel.add(q.rotateInverse(this.windN.set(deck[0], deck[1], 0), this.windN));
    } else if (ic.velocityFrame !== 'inertial' && wind && !wind.calm) {
      const agl = -st.pos.z - this.world.terrain.heightAt(st.pos.x, st.pos.y);
      wind.velocityAt(st.pos, agl, this.windN);
      st.vel.add(q.rotateInverse(this.windN, this.windN));
    }
    if (ic.omega) st.omega.set(ic.omega[0], ic.omega[1], ic.omega[2]);
    this.body.spawn(st);
    if (ic.fuelFraction !== undefined) this.massModel.setFuelFraction(ic.fuelFraction);
    this.massModel.update();
    const power = ic.cold ? 0 : ic.power ?? 50;
    for (const e of this.engines) {
      e.reset(power);
      if (ic.cold || this.massModel.fuelMass <= 0) { e.running = false; e.abFraction = 0; }
    }
    this.systems.reset();
    if (this.lift) this.lift.conv = Math.max(0, Math.min(1, ic.stovl ?? 0));
    this.gearPos = ic.gearDown ? 1 : 0;
    this.cmd = { ...neutralCommand(), gearDown: !!ic.gearDown, throttle: Engine.powerToLever(power, this.data.propulsion.throttle.abDetent, this.data.propulsion.throttle.max) };
    this.crashed = false;
    this.crashReason = '';
    this.gearDamaged = this.gearCollapsed = this.ditched = false; this.collapsedAt = -Infinity; this.collapseReason = '';
    this.landingEvents.length = 0; this.scraping.clear();
    this.chute?.reset();
    this.lastTouchdownSink = 0;
    this.gear.reset();
    this.body.read(this.state);
    const atm0 = isa(-st.pos.z, this.atm);
    const mach = this.airVelocity(st, this.airVel).length() / atm0.a;
    for (const e of this.engines) e.evaluate(atm0, mach);
    if (this.thrustOverride !== null) for (const e of this.engines) e.thrust = this.thrustOverride / this.engines.length;
    this.updateMassProps();
    this.observe(0);
    this.prevAlpha = this.obs.alpha;
    this.placeEffectors(ic.u ?? [0, 0, 0]);
    this.observe(0);
    this.fcs.rollAuthority = this.fcs.pitchAuthority = this.systems.controlAuthority;
    this.fcs.xNz = 0;
    this.fcs.decelUp = this.fcs.decelDown = this.fcs.downNow = 1;
    this.fcs.rollAccel = 10;
    this.fcs.status.saturated.fill(false);
    this.fcs.reset(ic.u ?? [0, 0, 0], this.obs);
  }

  /** Initial-condition helper: set actuators to the positions implied by channel values u + schedules. */
  placeEffectors(u: [number, number, number]): void {
    const cmd = this.fcs.commandsFor(u, this.cmd, this.obs);
    for (let i = 0; i < this.actuators.length; i++) {
      this.actuators[i].reset(cmd[i]);
      this.effPos[i] = this.actuators[i].pos;
    }
  }

  /** Body-axis linear (incl. −ω×v) and angular accelerations at the current state (trim / analysis). */
  accelerations(outVdot: Vec3, outWdot: Vec3): void {
    this.body.accelerations(this.mp, this.forceFn, outVdot, outWdot);
  }

  private updateMassProps(): void {
    const mm = this.massModel;
    this.mp.mass = mm.mass;
    this.h.set(0, 0, 0);
    for (const e of this.engines) this.h.addScaled(e.axis, e.rotorH());
  }

  /** Advance the simulation by dt with pilot command c. */
  /** Arm: a named loadout (default if omitted) or station → weapon ids; the mass model follows at once. */
  loadStores(loadout: string | Record<string, string> | undefined, catalog: WeaponCatalog, upgrades?: { hmd: boolean; towed: boolean }): void {
    this.stores.load(loadout, catalog, upgrades);
    this.massModel.setStores(this.stores.masses);
  }

  /** Take a store off its station (it is launched); the mass model follows. */
  releaseStore(stationId: string): MissileData | null {
    const w = this.stores.release(stationId);
    this.massModel.setStores(this.stores.masses);
    return w;
  }

  private lastDt = 1 / 120;

  step(dt: number, c: PilotCommand): void {
    if (this.crashed) return;
    this.lastDt = dt;
    this.cmd = c;
    this.systems.step(dt, this.obs, c.throttle);
    // Extreme sustained structural over-G (>1.38× limit) or extreme overspeed (>1.30× max Mach/q) snaps a wing.
    // Guarded by FBW limiter during normal flight; only reachable on direct/limiter-off extremes or terminal dives.
    if (!this.obs.onGround && (this.systems.loadRatio > 1.38 || this.systems.speedRatio > 1.3)) {
      this.structuralOverloadS += dt;
      if (this.structuralOverloadS >= 1.2) {
        this.structuralOverloadS = 0;
        const leftDead = this.damage.module('leftWing').detached;
        const rightDead = this.damage.module('rightWing').detached;
        if (!leftDead || !rightDead) {
          const wingId = !leftDead && (this.obs.p >= 0 || rightDead) ? 'leftWing' : 'rightWing';
          this.damage.hitModule(wingId, 1);
          this.landingEvents.push(this.systems.speedRatio > 1.3 ? 'WING FAILURE · OVERSPEED' : 'WING FAILURE · OVER-G');
        }
      }
    } else {
      this.structuralOverloadS = Math.max(0, this.structuralOverloadS - dt * 2);
    }
    // External store shear under sustained load well beyond carriage G-limit.
    const storeLim = this.stores.limitG;
    if (!this.obs.onGround && Number.isFinite(storeLim) && Math.abs(this.obs.nz) > storeLim * 1.25) {
      this.storeOverloadS += dt;
      if (this.storeOverloadS >= 0.8) {
        this.storeOverloadS = 0;
        let sheared = false;
        for (const s of this.stores.stations) {
          if (s.bay === null && s.equipment?.limit_g && Math.abs(this.obs.nz) > s.equipment.limit_g * 1.25) {
            this.stores.drop(s.id);
            sheared = true;
          }
        }
        if (sheared) {
          this.massModel.setStores(this.stores.masses);
          this.landingEvents.push('EXTERNAL STORES SHEARED · OVER-G');
        }
      }
    } else {
      this.storeOverloadS = Math.max(0, this.storeOverloadS - dt * 2);
    }
    this.damage.step(dt, this.massModel.fuelMass, c.throttle, this.obs.V);
    this.syncWingMass();
    if (this.damage.hasDamage) for (const s of this.stores.stations) {
      if (s.store && Math.abs(s.pos.y) > this.data.geometry.span_m * 0.22 && this.damage.module(s.pos.y < 0 ? 'leftWing' : 'rightWing').detached) { this.stores.drop(s.id); this.massModel.setStores(this.stores.masses); }
    }
    // 1. FCS on observables from the end of the previous step; damaged controls and F-16 CAT III heavy stores narrow its envelope
    const d = this.damage;
    const hasHeavyExternalBombs = this.stores.stations.some((s) => s.bay === null && s.bomb && s.bomb.mass_kg >= 400);
    this.fcs.cat3 = this.data.id === 'f16c' && (Number.isFinite(storeLim) || hasHeavyExternalBombs);
    this.fcs.storesLimitG = Math.min(storeLim, hasHeavyExternalBombs ? 5.5 : Infinity);
    this.fcs.rollAuthority = d.hasDamage ? 0.3 + 0.7 * d.controls * (0.5 + 0.5 * Math.min(d.leftWing, d.rightWing)) : 1;
    this.fcs.pitchAuthority = d.hasDamage ? 0.3 + 0.7 * d.controls * (0.5 + 0.5 * (d.health('leftTail') + d.health('rightTail')) / 2) : 1;
    const authority = this.systems.controlAuthority;
    this.fcs.rollAuthority *= authority;
    this.fcs.pitchAuthority *= authority;
    const cmd = this.fcs.update(c, this.obs, dt);
    // 2. actuators
    for (let i = 0; i < this.actuators.length; i++) this.effPos[i] = this.actuators[i].step(cmd[i], dt * authority);
    // gear extension/retraction (weight-on-wheels interlock: the gear cannot retract on the ground)
    const gd = this.data.gear;
    const gr = dt / Math.max(gd.retractTime_s, 0.1);
    const down = (c.gearDown || this.wow > 0 || this.gearDamaged) && !this.gearCollapsed;
    this.gearPos = this.gearCollapsed ? 0 : down ? Math.min(1, this.gearPos + gr) : Math.max(0, this.gearPos - gr);
    // weapon bay doors
    this.stores.step(dt);
    // the canopy opens only at a standstill on the ground (taxi speed closes it), over ~4 s
    const canopyWant = this.canopyJettisoned || (this.canopyOpen && this.wow > 0 && this.obs.surfaceSpeed < 15) ? 1 : 0;
    if (!canopyWant && this.wow === 0) this.canopyOpen = false;
    this.canopy = this.canopyJettisoned ? 1 : this.canopy + Math.max(-dt / 4, Math.min(dt / 4, canopyWant - this.canopy));
    // nose-wheel steering (authority fades with ground speed) and wheel brakes
    this.gear.drive(dt, c, this.obs.surfaceSpeed);
    if (this.chute) {
      const mainsDown = this.gear.wheels.some(w => w.id !== 'nose' && w.contact);
      this.chute.update(dt, { mainsDown, brake: Math.min(c.brakeL, c.brakeR), throttleMil: c.throttle / this.data.propulsion.throttle.abDetent, V: this.obs.V, surfaceSpeed: this.obs.surfaceSpeed });
      if (this.chute.event) { this.landingEvents.push(this.chute.event); this.chute.event = null; }
    }
    if (this.gearPos >= 1) this.gear.probe(this.state, this.massModel.cg, this.world.terrain, this.wheelProbe);
    // 3. engines (a converted lift system has no afterburner; the STOVL hover law flies the power itself)
    const th = this.data.propulsion.throttle;
    const fs = this.fcs.status;
    const powerCmd = fs.autoPowerW > 0 ? fs.autoPowerW * fs.autoPower + (1 - fs.autoPowerW) * Engine.leverToPower(c.throttle, th.abDetent, th.max) : Engine.leverToPower(c.throttle, th.abDetent, th.max);
    const fuelOk = this.massModel.fuelMass > 0;
    const atm = isa(this.obs.alt, this.atm);
    this.wingIce.step(dt, this.world.weather, this.obs.alt, atm.T);
    if (this.lift) this.lift.stepConversion(!!c.stovl, this.obs.V, dt);
    for (let i = 0; i < this.engines.length; i++) {
      const dry = this.lift !== null && this.lift.engineIndex === i && this.lift.conv > 0;
      const limit = Math.min(dry ? 50 : 100, this.systems.powerLimit(i));
      this.engines[i].step(Math.min(powerCmd, limit), atm, this.obs.mach, dt, fuelOk);
      this.engines[i].thrust *= this.damage.engineScale(i);
      this.engines[i].fuelFlow *= this.damage.engineScale(i);
    }
    this.updateMassProps();
    // turbulence for this step (held through its integration stages)
    const wind = this.world.wind;
    if (wind && wind.settings.turbulence > 0) this.turbulence.step(dt, wind.settings.turbulence, this.obs.V, this.obs.agl);
    else this.turbulence.gust.set(0, 0, 0);
    // 4. integrate
    this.body.step(dt, this.mp, this.forceFn);
    // 5. fuel
    let ff = this.damage.leakRate + this.damage.fireFuelRate;
    for (const e of this.engines) ff += e.fuelFlow;
    if (ff > 0 && !this.freezeFuel) {
      this.massModel.burn(ff * dt);
      this.massModel.update();
      this.mp.mass = this.massModel.mass;
      // Fuel can run out within this step. The resulting observation must already show stopped engines.
      if (this.massModel.fuelMass <= 0) {
        for (const e of this.engines) e.step(powerCmd, atm, this.obs.mach, 0, false);
        this.updateMassProps();
      }
    }
    this.body.read(this.state);
    const wasOnGround = this.gear.wheels.map((w) => w.contact);
    this.observe(dt);
    this.checkGround(wasOnGround);
    this.checkCrash();
  }

  /** Touchdown and ground-contact damage rules. */
  private checkGround(was: boolean[]): void {
    const gd = this.data.gear;
    let sink = 0;
    for (let i = 0; i < this.gear.wheels.length; i++) {
      const w = this.gear.wheels[i];
      if (!w.contact) continue;
      if (!was[i]) sink = Math.max(sink, this.wheelProbe[i].sink, w.sinkRate);
      if (w.surface === 'water') { this.waterEntry(); return; }
      if (w.compression > this.gear.units[i].stroke + 0.15) { this.collapseGear(`gear collapsed (${w.id})`); return; }
    }
    if (sink > 0) {
      this.lastTouchdownSink = sink;
      if (sink > gd.maxSinkRate_ms * 1.5) this.collapseGear(`hard landing (${sink.toFixed(1)} m/s sink), gear collapsed`);
      else if (sink > gd.maxSinkRate_ms) {
        // over the limit: the struts and their attachments are damaged — the gear stays down, a repair is due
        if (!this.gearDamaged) this.landingEvents.push(`HARD LANDING · ${sink.toFixed(1)} M/S · GEAR DAMAGED`);
        this.gearDamaged = true;
        this.damage.hitModule('fuselage', 0.12 + 0.1 * (sink / gd.maxSinkRate_ms - 1));
      }
    }
  }

  private collapseGear(reason: string): void {
    if (this.gearCollapsed) return;
    this.gearCollapsed = true; this.gearDamaged = true; this.collapsedAt = this.body.time; this.collapseReason = reason;
    this.landingEvents.push('GEAR COLLAPSED');
    this.damage.hitModule('fuselage', 0.25);
  }
  private collapseReason = '';

  /**
   * Touching the water: a controlled ditching — slow (< 85 m/s), a gentle sink (< 3.5 m/s), wings level, nose a little
   * up — is survivable (the jet is lost, the pilot gets out); anything else breaks it up.
   */
  private waterEntry(): void {
    const o = this.obs, sink = Math.max(0, -o.vs);
    const ok = o.V < 85 && sink < 3.5 && Math.abs(o.roll) < 12 * DEG && o.pitch > -3 * DEG && o.pitch < 15 * DEG;
    this.ditched = ok;
    if (ok) this.landingEvents.push('DITCHED · PILOT SURVIVED');
    this.crash(ok ? 'ditched' : `water impact (${o.V.toFixed(0)} m/s, ${sink.toFixed(1)} m/s sink)`);
  }

  private crash(reason: string): void {
    if (this.crashed) return;
    this.crashed = true;
    this.crashReason = reason;
  }

  private checkCrash(): void {
    const s = this.state;
    // far above the ground (observe() has just measured it) no part can touch it, even on a steep slope
    if (this.obs.agl > 3 * this.reach + 30) return;
    const cg = this.massModel.cg, L = this.data.geometry.length_m, B = this.data.geometry.span_m;
    const dt = this.lastDt;
    for (let i = 0; i < this.contactPoints.length; i++) {
      const p = this.contactPoints[i], r = Vec3.sub(p, cg, this.c1);
      const w = s.quat.rotate(r, this.t1).add(s.pos);
      const h = this.world.terrain.heightAt(w.x, w.y), depth = h + w.z;
      if (depth <= 0) { this.scraping.delete(i); continue; }
      if (this.world.terrain.surfaceAt?.(w.x, w.y) === 'water') { this.waterEntry(); return; }
      const vw = s.quat.rotate(this.c3.copy(s.vel).add(Vec3.cross(s.omega, r, this.c4)), this.c3);
      const sv = this.world.terrain.surfaceVelocity?.(w.x, w.y);
      if (sv) { vw.x -= sv[0]; vw.y -= sv[1]; }
      const up = this.world.terrain.normalAt?.(w.x, w.y) ?? SURFACE_UP, sink = -vw.dot(up);
      const vh = vw.addScaled(up, sink).length();
      const part = Math.abs(p.y - cg.y) > B * 0.3 ? 'WINGTIP' : p.x < cg.x - L * 0.25 ? 'TAIL' : p.x > cg.x + L * 0.25 ? 'NOSE' : 'BELLY';
      // what breaks it up: a hard blow (> 5 m/s into the ground), sliding too fast (a gear-up landing is survivable at
      // ~70 m/s: over 100 m/s on a runway, 85 m/s on open ground the airframe breaks up), a wing dug in with the jet
      // banked steeply (it cartwheels), or ploughing in deep
      const runway = this.world.terrain.surfaceAt?.(w.x, w.y) === 'runway';
      const hard = sink > 5 || vh > (runway ? 100 : 85) || depth * -up.z > 0.8 || part === 'WINGTIP' && Math.abs(this.obs.roll) > 40 * DEG;
      if (hard) {
        const recent = this.body.time - this.collapsedAt < 3;
        this.crash(recent ? this.collapseReason : this.gearPos < 1 && this.wow === 0 && part === 'BELLY' ? 'belly landing (gear not down)' : 'terrain impact');
        return;
      }
      if (!this.scraping.has(i)) { this.scraping.add(i); this.landingEvents.push(`${part} STRIKE`); }
      // the part scraping wears through: the nearest damage module, faster the faster it slides
      const module = this.nearestModule(p);
      this.damage.hitModule(module, dt * (0.004 + 0.012 * vh / 20));
    }
  }

  private nearestModule(p: Vec3): string {
    let best = 'fuselage', bestD = Infinity;
    for (const m of this.damage.modules) {
      if (m.detached || m.kind === 'cockpit') continue;
      const d = Math.hypot(Math.max(0, Math.abs(p.x - m.pos.x) - m.half.x), Math.max(0, Math.abs(p.y - m.pos.y) - m.half.y), Math.max(0, Math.abs(p.z - m.pos.z) - m.half.z));
      if (d < bestD) { bestD = d; best = m.id; }
    }
    return best;
  }

  /** Velocity relative to the air in body axes: the inertial velocity less the weather's wind at the state's height and
   * this aircraft's turbulence (the inertial velocity itself in still air). */
  airVelocity(s: Readonly<BodyState>, out: Vec3): Vec3 {
    out.copy(s.vel);
    const wind = this.world.wind;
    if (!wind || wind.calm) return out;
    const alt = -s.pos.z, agl = alt - this.world.terrain.heightAt(s.pos.x, s.pos.y);
    const w = s.quat.rotateInverse(wind.velocityAt(s.pos, agl, this.windN), this.windN);
    return out.sub(w).sub(this.turbulence.gust);
  }

  /** Recompute observables (and the recorded force breakdown) at the current state. */
  observe(dt: number): void {
    const s = this.body.read(this.state);
    this.computeForces(s, this.effPos, this.fm, this.forces);
    const o = this.obs;
    const atm = this.atm; // set by computeForces
    // the air data are relative to the air (the wind); the flight path (track, γ) stays inertial
    const air = this.airVelocity(s, this.airVel);
    const V = air.length();
    o.time = this.body.time;
    o.V = o.tas = V;
    o.alpha = Math.atan2(air.z, air.x);
    o.beta = V > 1e-6 ? Math.asin(Math.max(-1, Math.min(1, air.y / V))) : 0;
    // across ±180° (a tail slide) the raw difference is a full turn: ±1500 rad/s into the FCS's flight-path rate
    o.alphaDot = dt > 0 ? wrapPi(o.alpha - this.prevAlpha) / dt : 0;
    this.prevAlpha = o.alpha;
    o.alt = -s.pos.z;
    o.agl = o.alt - this.world.terrain.heightAt(s.pos.x, s.pos.y);
    o.aglGear = o.agl;
    if (this.gearPos > 0.5) {
      const cgp = this.massModel.cg;
      for (const u of this.gear.units) {
        const w = s.quat.rotate(this.t3.copy(u.p0).sub(cgp), this.t3);
        o.aglGear = Math.min(o.aglGear, o.agl - w.z);
      }
    }
    o.rho = atm.rho;
    o.sos = atm.a;
    o.ps = atm.P;
    o.mach = V / atm.a;
    o.qbar = 0.5 * atm.rho * V * V;
    o.cas = casFromImpactPressure(impactPressure(o.mach, atm.P));
    o.eas = eas(V, atm.rho);
    o.p = s.omega.x;
    o.q = s.omega.y;
    o.r = s.omega.z;
    // angular acceleration from the recorded moment: ω̇ = I⁻¹(M − ω × (Iω + h))
    const Iw = this.massModel.inertia.mulVec(s.omega, this.t3).add(this.h);
    const gyro = Vec3.cross(s.omega, Iw, this.t3);
    const wd = this.massModel.inertiaInv.mulVec(this.t2.copy(this.forces.totalM).sub(gyro), this.t2);
    o.qdot = wd.y;
    const g = s.quat.rotateInverse(this.t1.set(0, 0, 1), this.t1);
    o.gxb = g.x;
    o.gyb = g.y;
    o.gzb = g.z;
    o.gRatio = gravity(o.alt) / G0;
    // specific force (what an accelerometer at the CG measures)
    const m = this.massModel.mass;
    const F = this.forces.totalF,
      Fg = this.forces.gravF;
    const sfx = (F.x - Fg.x) / m,
      sfy = (F.y - Fg.y) / m,
      sfz = (F.z - Fg.z) / m;
    o.nx = sfx / G0;
    o.ny = sfy / G0;
    o.nz = -sfz / G0;
    o.gTotal = Math.sqrt(sfx * sfx + sfy * sfy + sfz * sfz) / G0;
    const e = s.quat.toEuler();
    o.heading = e.psi < 0 ? e.psi + 2 * Math.PI : e.psi;
    o.pitch = e.theta;
    o.roll = e.phi;
    const vn = s.quat.rotate(s.vel, this.t2);
    o.vs = -vn.z;
    const gs = Math.hypot(vn.x, vn.y);
    o.vn = vn.x;
    o.ve = vn.y;
    const surface = this.wow > 0 ? this.world.terrain.surfaceVelocity?.(s.pos.x, s.pos.y) : null;
    o.surfaceSpeed = surface ? Math.hypot(vn.x - surface[0], vn.y - surface[1]) : gs;
    o.north = s.pos.x; o.east = s.pos.y;
    const ref = this.world.terrain.hoverReference?.(s.pos.x, s.pos.y, -s.pos.z);
    o.refVn = ref?.[0] ?? 0; o.refVe = ref?.[1] ?? 0;
    o.gamma = Math.atan2(-vn.z, gs);
    // track is undefined at rest: fall back to the heading below 1 m/s ground speed
    o.track = gs > 1 ? Math.atan2(vn.y, vn.x) : e.psi;
    o.onGround = this.wow > 0;
    o.gear = this.gearPos;
    o.stovl = this.lift?.conv ?? 0;
    o.mass = m;
    o.fuel = this.massModel.fuelMass;
    o.fuelFraction = this.massModel.fuelCapacity > 0 ? o.fuel / this.massModel.fuelCapacity : 0;
    let T = 0;
    if (o.fuel > 0) for (const en of this.engines) T += en.thrust;
    o.thrust = T;
    o.energy = this.mechanicalEnergy();
  }

  /** ½ m v² + ½ ωᵀ I ω + m Φ(h)  (J) */
  mechanicalEnergy(): number {
    const s = this.state;
    const m = this.massModel.mass;
    const Iw = this.massModel.inertia.mulVec(s.omega, this.t3);
    const h = -s.pos.z;
    const phi = (G0 * R_EARTH * h) / (R_EARTH + h);
    return 0.5 * m * s.vel.lengthSq() + 0.5 * s.omega.dot(Iw) + m * phi;
  }

  /**
   * Multiplayer: this aircraft is flown on another machine and its owner's state is written here once a step (nothing
   * is integrated, no FCS, no engines). The body is placed (its clock moves on by `dt`), what the visuals, sensors and
   * hit boxes read is copied, and the observables follow from the placed state (air data, load factor, wheels).
   */
  applyRemote(r: RemoteAircraftState, dt: number): void {
    this.syncWingMass();
    this.lastDt = dt;
    this.body.place(r.state, dt);
    for (let i = 0; i < this.effPos.length && i < r.effPos.length; i++) this.effPos[i] = r.effPos[i];
    this.gearPos = r.gear;
    this.canopy = r.canopy;
    this.canopyJettisoned = r.canopyJettisoned;
    for (let i = 0; i < this.engines.length && i < r.engines.length; i++) {
      const e = this.engines[i], s = r.engines[i];
      e.power = s.power; e.abFraction = s.ab; e.running = s.running; e.thrust = s.thrust;
    }
    if (this.lift) this.lift.conv = r.conv;
    if (this.chute && r.chute) { this.chute.state = r.chute.state; this.chute.inflation = r.chute.inflation; }
    for (let i = 0; i < this.stores.bays.length && i < r.bays.length; i++) this.stores.bays[i].open = this.stores.bays[i].want = r.bays[i];
    this.cmd.throttle = r.throttle; this.cmd.speedbrake = r.speedbrake; this.cmd.gearDown = r.gearDown;
    if (r.crashed && !this.crashed) this.crash('remote');
    // the hit boxes are placed about the CG: the fuel follows the owner's to within 1 %
    const mm = this.massModel, fuel = mm.fuelMass, tolerance = 0.01 * Math.max(mm.fuelCapacity, 1);
    if (Math.abs(r.fuel - fuel) > tolerance) {
      if (r.fuel < fuel) mm.burn(fuel - r.fuel); else mm.addFuel(r.fuel - fuel);
      mm.update();
    }
    this.updateMassProps();
    this.observe(dt);
    this.gear.advanceWheels(dt, this.gearCmd);
  }

  /** Copy of the current body state (for renderer interpolation). */
  readState(out: BodyState): BodyState {
    return this.body.read(out);
  }

  private syncWingMass(): void {
    const left = this.damage.module('leftWing'), right = this.damage.module('rightWing');
    this.massModel.setDetachedWings(left.detached ? left.pos : null, right.detached ? right.pos : null);
  }
}
