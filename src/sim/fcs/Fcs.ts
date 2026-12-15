/**
 * Generic fly-by-wire flight control system, fully parameterized by the aircraft data file.
 *
 * Outer loops (pilot intent → body-rate commands):
 *   pitch: g-command (neutral stick = 1 g, flight-path hold) with α-limiter and G-limiter
 *   roll : stability-axis roll-rate command, p_max scheduled with q̄ and α
 *   yaw  : sideslip command + turn coordination + yaw damping
 * Inner loop: nonlinear dynamic inversion. Desired angular acceleration ω̇_des = K(ω_cmd − ω);
 * required moment M_req = I ω̇_des + ω × (I ω + h). The control effectiveness B = ∂M/∂u of the three
 * virtual channels (roll/pitch/yaw, mapped to physical effectors by the data's allocation table) is
 * computed by finite differences of the SAME aero + thrust model at the current state, and
 * Δu = B⁻¹(M_req − M(u)) is applied as one Newton step per update.
 *
 * The FCS only produces effector COMMANDS. Actuators (rate/position limited) then move the surfaces and
 * the resulting aerodynamic/thrust moments act on the rigid body — nothing here touches the state.
 */
import type { AircraftData } from '../data/schema';
import type { PilotCommand } from '../control';
import { Vec3 } from '../math/vec3';
import { Mat3 } from '../math/mat3';
import { Table } from '../table';
import { DEG, G0, RAD, clamp, smoothstep } from '../units';

export interface FcsObservables {
  alpha: number; // rad
  beta: number; // rad
  V: number; // true airspeed m/s
  mach: number;
  qbar: number; // Pa
  ps: number; // static pressure Pa
  nz: number; // body-z load factor (g), positive = pull
  p: number;
  q: number;
  r: number;
  /** pitch angular acceleration (rad/s²) and rate of change of α (rad/s) */
  qdot: number;
  alphaDot: number;
  /** local gravity / g0 (inverse-square with altitude) */
  gRatio: number;
  /** flight-path angle and bank (rad) */
  gamma: number;
  roll: number;
  /** gravity unit vector (down) expressed in body axes */
  gxb: number;
  gyb: number;
  gzb: number;
  /** weight on wheels */
  onGround: boolean;
  /** gear extension 0..1 */
  gear: number;
  /** STOVL conversion 0 (conventional) … 1 (lift system engaged); 0 without a lift system */
  stovl: number;
  /** vertical speed (+ up, m/s) and ground velocity north/east (m/s) */
  vs: number;
  vn: number;
  ve: number;
  /** the velocity the STOVL hover holds relative to (a carrier's near its deck; 0 over still ground) */
  refVn?: number;
  refVe?: number;
  north?: number;
  east?: number;
  /** attitude (rad) */
  pitch: number;
  heading: number;
  /** height above the terrain (m): of the CG, and of the lowest wheel with the gear down (else of the CG) */
  agl: number;
  aglGear: number;
}

export interface FcsPlant {
  readonly effectorIds: readonly string[];
  readonly effMin: Float64Array; // rad
  readonly effMax: Float64Array; // rad
  /** effector rate limits (rad/s) */
  readonly effRate: Float64Array;
  readonly inertia: Mat3;
  readonly h: Vec3;
  readonly mass: number;
  /** total aero + thrust force and moment about the CG (body axes) at the current state for effector positions `eff` (rad) */
  forceMomentFor(eff: Float64Array, outF: Vec3, outM: Vec3): void;
  /** STOVL: engine power level (0..50) giving this vertical lift-system thrust (N, body −z) with the main nozzle at `swivel` (rad) */
  stovlPowerFor?(lift: number, swivel: number): number;
  /** STOVL: vertical lift-system thrust (N) at engine power level `power` with the main nozzle at `swivel` (rad) */
  stovlLiftAt?(power: number, swivel: number): number;
  /** STOVL: the lift system's engine power level now (0..100) */
  stovlEnginePower?(): number;
  /** the same at a hypothetical angle of attack (rad) — speed, sideslip, rates and attitude unchanged */
  forceMomentAtAlpha(alpha: number, eff: Float64Array, outF: Vec3, outM: Vec3): void;
  /** current ∂Nz/∂α (g per rad) of the airframe, for outer-loop gain scheduling */
  nzPerAlpha(): number;
}

type FcsData = AircraftData['fcs'];
const CH = ['roll', 'pitch', 'yaw'] as const;
/**
 * Limiter off: the pull-through is capped by the G limit where q̄ can produce it — the share `reach` of the G limit
 * that the broadside normal force can make; fully open below the first value, fully G-capped above the second.
 */
const POST_STALL_REACH: [number, number] = [0.8, 1.1];

export interface FcsStatus {
  nzCmd: number;
  nzLimit: number;
  knz: number;
  alphaLimit: number; // rad
  pCmd: number;
  qCmd: number;
  rCmd: number;
  betaCmd: number;
  u: [number, number, number]; // virtual channel commands (deg)
  alphaLimiting: boolean;
  gLimiting: boolean;
  saturated: [boolean, boolean, boolean];
  mode: 'fbw' | 'direct';
  /** STOVL: hover-law weight 0..1, its engine power command (0..50, weighted by autoPowerW), main nozzle angle (rad) */
  hover: number;
  /** STOVL: the hover law has the stick (ground velocity) and the climb input; its weight `hover` follows over ~1 s */
  hoverMode: boolean;
  autoPower: number;
  autoPowerW: number;
  swivelCmd: number;
}

export class Fcs {
  readonly data: FcsData;
  private readonly plant: FcsPlant;
  private readonly nEff: number;
  /** allocation matrix: alloc[ch][e] (deg effector per deg channel) */
  private readonly alloc: Float64Array[];
  private readonly sbAlloc: Float64Array;
  private readonly flapAlloc: Float64Array;
  private readonly speedbrakeReadback: Float64Array;
  private readonly chMin: Float64Array;
  private readonly chMax: Float64Array;
  private readonly schedules: {
    eff: Int32Array;
    terms: [string, number][];
    bias: number;
    table: Table | null;
    leadLag: { lead: number; lag: number } | null;
    min: number;
    max: number;
    ground: number | null;
    z: number; // lag filter state
  }[];
  private readonly alphaMaxTable: Table | null;
  private readonly pMaxQ: Table | null;
  private readonly pMaxA: Table | null;
  /** virtual channel state (deg) */
  readonly u = new Float64Array(3);
  /** effector commands (rad), output */
  readonly cmd: Float64Array;
  private readonly trial: Float64Array;
  private readonly base: Float64Array;
  private readonly m0 = new Vec3();
  private readonly m1 = new Vec3();
  private readonly f0 = new Vec3();
  private readonly f1 = new Vec3();
  /** sensing point of the Nz loop (m ahead of the CG): instantaneous centre of rotation of the pitch-control force */
  xNz = 0;
  /**
   * Battle damage (0..1, set by the aircraft each step): the share of the roll-rate and load-factor envelope the
   * damaged controls still deliver. The surfaces' own loss alone was trimmed out by spare authority — a jet with a
   * lost wing or 30 % hydraulics flew like a healthy one.
   */
  rollAuthority = 1;
  pitchAuthority = 1;
  /** External store carriage G-limit (updated by Aircraft from stores.limitG; Infinity when clean). */
  storesLimitG = Infinity;
  /** Heavy-stores CAT III FLCS schedule active (F-16C carrying drop tanks / heavy A2G external stores). */
  cat3 = false;
  /** Whether non-historical ("game-only") AoA limiter overrides (F-16/F-35 120° Cobra) are allowed. */
  allowGameOnlyLimiterOverride = true;
  private readonly tmp = new Vec3();
  private readonly tmp2 = new Vec3();
  mode: 'fbw' | 'direct' = 'fbw';
  /** gains can be tuned live (debug panel) */
  readonly gains: { kq: number; wnz: number; kalpha: number; kp: number; kr: number; kbeta: number };
  readonly status: FcsStatus = {
    nzCmd: 1,
    nzLimit: 9,
    knz: 0,
    alphaLimit: 0,
    pCmd: 0,
    qCmd: 0,
    rCmd: 0,
    betaCmd: 0,
    u: [0, 0, 0],
    alphaLimiting: false,
    gLimiting: false,
    saturated: [false, false, false],
    mode: 'fbw',
    hover: 0,
    hoverMode: false,
    autoPower: 0,
    autoPowerW: 0,
    swivelCmd: 0,
  };

  /** STOVL: effector index of the swivelling main nozzle (−1 without a lift system), the main nozzle's share of the lift */
  private readonly swivelIdx: number = -1;
  private readonly mainShare: number = 0.4;
  /** STOVL hover: heading held while the pedals are centred (NaN = take the current one), vertical-speed integrator */
  private headingHold = NaN;
  private vsInt = 0;
  private vsCmdPrev = NaN;
  /** STOVL hover mode (hysteresis on airspeed) and its blend weight */
  private hoverMode = false;
  private hoverW = 0;
  private anchorN = NaN;
  private anchorE = NaN;
  private driftIntN = 0;
  private driftIntE = 0;
  /** effectors acting only through the lift system (1), live while any conversion is in progress or done */
  private readonly stovlOnly: Uint8Array;
  private stovlLive = false;
  /** the hover law's tilt and nozzle angle, held while it blends out */
  private thHeld = 0;
  private swHeld = Math.PI / 2;

  constructor(data: AircraftData, plant: FcsPlant) {
    this.data = data.fcs;
    this.plant = plant;
    this.nEff = plant.effectorIds.length;
    const effIndex = new Map(plant.effectorIds.map((id, i) => [id, i]));
    const stovl = data.propulsion.stovl;
    this.stovlOnly = new Uint8Array(this.nEff);
    if (stovl) {
      // effectors that act only through the converted lift system (split, roll posts, the nozzle's yaw): held
      // centred while fully conventional — the F-35B's 3BSM nozzle is locked straight then
      const ye = data.propulsion.engines.find((e) => e.id === stovl.engine)?.tvc?.yawEffector;
      for (const id of [stovl.splitEffector, stovl.rollPostEffector, ye]) {
        const i = id ? effIndex.get(id) : undefined;
        if (i !== undefined) this.stovlOnly[i] = 1;
      }
    }
    if (stovl && data.fcs.stovl) {
      const pe = data.propulsion.engines.find((e) => e.id === stovl.engine)?.tvc?.pitchEffector;
      this.swivelIdx = pe ? (effIndex.get(pe) ?? -1) : -1;
      this.mainShare = stovl.shares.main;
    }
    const row = (rec: Record<string, number> | undefined, what: string) => {
      const r = new Float64Array(this.nEff);
      for (const [id, g] of Object.entries(rec ?? {})) {
        const i = effIndex.get(id);
        if (i === undefined) throw new Error(`FCS ${what}: unknown effector '${id}'`);
        r[i] = g;
      }
      return r;
    };
    const al = this.data.allocation;
    this.alloc = [row(al.roll, 'roll'), row(al.pitch, 'pitch'), row(al.yaw, 'yaw')];
    this.sbAlloc = row(al.speedbrake, 'speedbrake');
    this.flapAlloc = row(al.flap, 'flap');
    const pureSb = this.sbAlloc.map((gain, i) => (this.flapAlloc[i] || this.alloc[1][i]) ? 0 : gain);
    this.speedbrakeReadback = pureSb.some((g) => g !== 0) ? pureSb : this.sbAlloc.map((gain, i) => (this.flapAlloc[i] ? 0 : gain));
    const norm = DEG * this.speedbrakeReadback.reduce((sum, gain) => sum + gain * gain, 0);
    if (norm > 0) for (let i = 0; i < this.nEff; i++) this.speedbrakeReadback[i] /= norm;
    const lim = this.data.channelLimits;
    this.chMin = Float64Array.from([lim.roll[0], lim.pitch[0], lim.yaw[0]]);
    this.chMax = Float64Array.from([lim.roll[1], lim.pitch[1], lim.yaw[1]]);
    const tables = data.aero.tables;
    const mkTable = (id?: string) => {
      if (!id) return null;
      const t = tables[id] ?? data.propulsion.tables?.[id];
      if (!t) throw new Error(`FCS: unknown table '${id}'`);
      return new Table(t.bp, t.data, t.extrapolate);
    };
    this.alphaMaxTable = mkTable(this.data.limits.alphaMaxTable);
    this.pMaxQ = mkTable(this.data.roll.pMaxQbarTable);
    this.pMaxA = mkTable(this.data.roll.pMaxAlphaTable);
    this.schedules = (this.data.schedules ?? []).map((s) => ({
      eff: Int32Array.from(
        s.effectors.map((id) => {
          const i = effIndex.get(id);
          if (i === undefined) throw new Error(`FCS schedule: unknown effector '${id}'`);
          return i;
        }),
      ),
      terms: Object.entries(s.terms ?? {}),
      bias: s.bias_deg ?? 0,
      table: s.type === 'table' ? mkTable(s.table) : null,
      leadLag: s.leadLag ? { lead: s.leadLag.lead_s, lag: s.leadLag.lag_s } : null,
      min: s.min_deg,
      max: s.max_deg,
      ground: s.groundValue_deg ?? null,
      z: 0,
    }));
    this.cmd = new Float64Array(this.nEff);
    this.trial = new Float64Array(this.nEff);
    this.base = new Float64Array(this.nEff);
    const p = this.data.pitch,
      r = this.data.roll,
      y = this.data.yaw;
    this.gains = { kq: p.kq, wnz: p.wnz, kalpha: p.kalpha, kp: r.kp, kr: y.kr, kbeta: y.kbeta };
    this.refSc = data.aero.ref.S_m2 * data.aero.ref.cbar_m;
    this.cnMaxS = data.aero.highAlpha.flatPlate.CNmax * data.aero.ref.S_m2;
    this.channelRate = new Float64Array(3);
    for (let ch = 0; ch < 3; ch++) {
      let pr = Infinity;
      for (let e = 0; e < this.nEff; e++) {
        const k = Math.abs(this.alloc[ch][e]);
        if (k > 1e-9) pr = Math.min(pr, (plant.effRate[e] * RAD) / k);
      }
      this.channelRate[ch] = Number.isFinite(pr) ? pr : 60;
    }
  }

  /** True when this aircraft is allowed to switch off its AoA limiter in the current mode. */
  get canSwitchLimiterOff(): boolean {
    const L = this.data.limits;
    return !!L.alphaLimiterSwitchable && (!L.alphaLimiterSwitchGameOnly || this.allowGameOnlyLimiterOverride);
  }

  /** α limit (rad) at the given Mach and limiter state. */
  alphaLimit(mach: number, limiterOn: boolean): number {
    if (!limiterOn && this.canSwitchLimiterOff) return this.data.limits.alphaMaxLimiterOff_deg * DEG;
    const a = this.alphaMaxTable ? this.alphaMaxTable.lookup1(mach) : this.data.limits.alphaMax_deg;
    const cat3Cap = this.cat3 ? Math.min(a, 18) : a;
    return cat3Cap * DEG;
  }

  /** Nz limit as a function of α (F-16 style g-reduction), g. */
  nzLimitAt(alphaDeg: number): number {
    let n = this.data.limits.nzMax;
    for (const r of this.data.limits.alphaGReduction ?? []) n -= r.slope_g_per_deg * Math.max(0, alphaDeg - r.alpha_deg);
    return Math.max(n, 1);
  }

  /** Inverse of nzLimitAt: the α (deg) at which the g-reduction schedule allows load factor n. */
  /**
   * True airspeed (m/s) below which a pull through the switched-off α limiter is no longer capped by the G limit
   * (q̄ can no longer produce it): the entry speed of post-stall manoeuvres such as the Cobra, at the current air
   * density and mass.
   */
  postStallEntrySpeed(o: FcsObservables): number {
    const rho = (2 * o.qbar) / Math.max(o.V * o.V, 1);
    const qbar = (POST_STALL_REACH[0] * this.nzMaxNow(o) * this.plant.mass * G0) / this.cnMaxS;
    return Math.sqrt((2 * qbar) / Math.max(rho, 1e-6));
  }

  alphaLimitForNz(n: number): number {
    const red = this.data.limits.alphaGReduction;
    if (!red || red.length === 0) return 90;
    // walk the piecewise-linear schedule
    let a = red[0].alpha_deg;
    let lim = this.data.limits.nzMax;
    if (n >= lim) return a;
    let slope = 0;
    for (let i = 0; i < red.length; i++) {
      slope += red[i].slope_g_per_deg;
      const aNext = i + 1 < red.length ? red[i + 1].alpha_deg : Infinity;
      const limNext = lim - slope * (aNext - a);
      if (n >= limNext) return a + (lim - n) / slope;
      a = aNext;
      lim = limNext;
    }
    return a;
  }

  /** Max commanded stability-axis roll rate (rad/s) at this condition. */
  pMax(o: FcsObservables): number {
    let p = this.data.roll.pMax_degs;
    if (this.pMaxQ) p *= this.pMaxQ.lookup1(o.qbar);
    if (this.pMaxA) p *= this.pMaxA.lookup1(Math.abs(o.alpha) * RAD);
    return p * this.rollAuthority * DEG;
  }

  /**
   * Load factor commanded by a neutral stick: n = cos γ — the flight path held in the vertical plane wings level, and,
   * as in a g-command fly-by-wire jet (the F-16's is 1 g at neutral stick), no bank compensation: banked, the jet
   * descends unless the pilot pulls, and inverted it pulls toward the ground. (The path-hold law with bank compensation
   * below made a neutral stick pull 1.4 g at 45° bank and 2 g at 60°, and 0 g past 80°.)
   */
  neutralNz(o: FcsObservables): number {
    return o.gRatio * Math.cos(o.gamma);
  }

  /**
   * Flight-path hold in any bank (the Mouse-Aim instructor's base load factor): n = cos γ / cos φ with the bank
   * compensation capped at 60° and blended to n = cos γ·cos φ (no compensation) between 60° and 80°.
   */
  pathHoldNz(o: FcsObservables): number {
    const cg = o.gRatio * Math.cos(o.gamma);
    const ab = Math.abs(o.roll);
    const comp = cg / Math.max(Math.cos(Math.min(ab, 60 * DEG)), 0.5);
    const plain = cg * Math.cos(o.roll);
    const w = ab <= 60 * DEG ? 1 : ab >= 80 * DEG ? 0 : 1 - (ab - 60 * DEG) / (20 * DEG);
    return w * comp + (1 - w) * plain;
  }

  /** Positive load-factor limit: structural limit blended to gear-down and CAT III / external-store carriage limits. */
  nzMaxNow(o: FcsObservables): number {
    const L = this.data.limits;
    let n = L.nzMax + ((L.nzMaxGearDown ?? L.nzMax) - L.nzMax) * clamp(o.gear, 0, 1);
    if (this.cat3 && Number.isFinite(this.storesLimitG)) n = Math.min(n, this.storesLimitG);
    return 1 + (n - 1) * this.pitchAuthority;
  }

  /** Stick → Nz command mapping (neutral = cos γ, see neutralNz). */
  nzForStick(s: number, o: FcsObservables): number {
    const L = this.data.limits;
    const nMax = this.nzMaxNow(o);
    const n0 = clamp(this.neutralNz(o), L.nzMin + 0.5, nMax - 0.5);
    return s >= 0 ? n0 + s * (nMax - n0) : n0 + s * (n0 - L.nzMin);
  }

  // ---- inverse maps used by the Mouse-Aim instructor ----
  stickForNz(n: number, o: FcsObservables): number {
    const L = this.data.limits;
    const nMax = this.nzMaxNow(o);
    const n0 = clamp(this.neutralNz(o), L.nzMin + 0.5, nMax - 0.5);
    return n >= n0 ? clamp((n - n0) / (nMax - n0), 0, 1) : -clamp((n0 - n) / (n0 - L.nzMin), 0, 1);
  }
  stickForRollRate(pStab: number, o: FcsObservables): number {
    return clamp(pStab / Math.max(this.pMax(o), 1e-3), -1, 1);
  }
  pedalForBeta(beta: number, o: FcsObservables): number {
    const bmax = this.data.yaw.betaCmdMax_deg * DEG * this.pedalFade(o.alpha);
    return bmax > 1e-6 ? clamp(-beta / bmax, -1, 1) : 0;
  }

  private pedalFade(alpha: number): number {
    const f = this.data.yaw.pedalFade_deg;
    if (!f) return 1;
    const a = Math.abs(alpha) * RAD;
    return a <= f[0] ? 1 : a >= f[1] ? 0 : 1 - (a - f[0]) / (f[1] - f[0]);
  }

  /** Reset internal state so that the outputs equal the given channel commands (trim / spawn). */
  reset(u: [number, number, number], o: FcsObservables): void {
    this.anchorN = this.anchorE = NaN;
    this.driftIntN = this.driftIntE = 0;
    this.u.set(u);
    this.stovlLive = o.stovl > 0;
    this.nzInt = 0;
    this.nzCmdF = 1;
    this.prevNz = o.nz;
    this.nzRateF = 0;
    this.groundW = o.onGround ? 1 : 0;
    this.alphaTrimMax = Infinity;
    this.trimCheckTimer = 0;
    for (const s of this.schedules) s.z = o.alpha * RAD;
    this.headingHold = NaN;
    this.vsInt = 0;
    this.vsCmdPrev = NaN;
    this.hoverMode = this.swivelIdx >= 0 && o.stovl >= 0.5 && !!this.data.stovl && o.V < this.data.stovl.hoverBlend_ms[1];
    this.hoverW = this.hoverMode ? 1 : 0;
    this.thHeld = 0;
    this.swHeld = Math.PI / 2;
    this.status.hover = this.status.autoPowerW = this.hoverW * o.stovl;
    this.status.hoverMode = this.hoverMode;
    this.seedFilters = true;
  }

  speedbrakePosition(eff: Float64Array): number {
    let travel = 0;
    for (let i = 0; i < this.nEff; i++) travel += this.speedbrakeReadback[i] * eff[i];
    return clamp(travel, 0, 1);
  }

  /** Compute effector commands from channel values + schedules + flaps/speedbrake. */
  composeCommands(u: Float64Array, flaps: number, sb: number, sched: Float64Array, out: Float64Array): void {
    for (let e = 0; e < this.nEff; e++) {
      let d = this.stovlOnly[e] && !this.stovlLive ? 0 : this.alloc[0][e] * u[0] + this.alloc[1][e] * u[1] + this.alloc[2][e] * u[2];
      d += this.flapAlloc[e] * flaps + this.sbAlloc[e] * sb;
      d = d * DEG + sched[e];
      out[e] = clamp(d, this.plant.effMin[e], this.plant.effMax[e]);
    }
  }

  /** Effector commands for given channel values (schedules evaluated without filter dynamics). */
  commandsFor(u: [number, number, number], c: PilotCommand, o: FcsObservables): Float64Array {
    this.stovlLive = o.stovl > 0;
    const sched = this.evalSchedules(o, 0, true);
    const uu = Float64Array.from(u);
    const out = new Float64Array(this.nEff);
    this.composeCommands(uu, c.flaps, c.speedbrake, sched, out);
    return out;
  }

  private readonly schedOut = new Float64Array(64);
  private readonly B = new Float64Array(9);
  /** B and the moment error in angular-acceleration units (I⁻¹·B, I⁻¹·e) for the damped inversion */
  private readonly Bn = new Float64Array(9);
  private readonly Iinv = new Mat3();
  /** S·c̄ of the aerodynamic reference (m³) */
  private readonly refSc: number;
  /** maximum (broadside) normal-force coefficient × S (m²): the largest load factor q̄ can produce is CN_max·q̄·S/W */
  private readonly cnMaxS: number;
  /** channel slew rates (channel deg/s): the slowest allocated effector rate / its allocation gain */
  private readonly channelRate: Float64Array;
  private get pitchChannelRate(): number {
    return this.channelRate[1];
  }
  /** net pitch deceleration available toward the positive / negative α limit (rad/s², ≥ small floor) */
  decelDown = 1;
  decelUp = 1;
  /** net nose-down pitch acceleration of the full nose-down channel at the present α (rad/s², for the roll limiter) */
  downNow = 1;
  /** roll acceleration (rad/s²) available from half the roll channel's range (for the Mouse-Aim instructor) */
  rollAccel = 10;
  /** after a reset the filtered plant measures (xNz, rollAccel) take the first step's value instead of easing from the
   * last flight's (a respawn from a slow crash planned rolls with the stalled jet's roll authority for ~1 s) */
  private seedFilters = true;
  /**
   * authority ceiling (rad, updated at ≈20 Hz): the lower of the highest α at which full nose-up still holds the
   * nose, and the highest α from which full nose-down still recovers with margin
   */
  alphaTrimMax = Infinity;
  private trimCheckTimer = 0;
  /** Nz-error integrator (g·s) */
  private nzInt = 0;
  private nzCmdF = 1;
  private prevNz = 1;
  private nzRateF = 0;
  /** ground-law weight (1 with weight on wheels, decays after lift-off) */
  groundW = 0;

  private readonly ud = new Float64Array(3);
  /** Direct link (no augmentation): stick → channel deflection (aft stick → TE up → nose up). */
  private directChannels(c: PilotCommand, out: Float64Array): Float64Array {
    out[0] = -c.roll * (c.roll > 0 ? -this.chMin[0] : this.chMax[0]);
    out[1] = -c.pitch * (c.pitch > 0 ? -this.chMin[1] : this.chMax[1]);
    out[2] = -c.yaw * (c.yaw > 0 ? -this.chMin[2] : this.chMax[2]);
    return out;
  }

  /** Evaluate scheduled effectors (LEF, LEVCON, …); returns rad per effector (0 if unscheduled). */
  private evalSchedules(o: FcsObservables, dt: number, steady = false): Float64Array {
    const out = this.schedOut;
    out.fill(0, 0, this.nEff);
    for (const s of this.schedules) {
      let val: number;
      const aDeg = o.alpha * RAD;
      if (s.table) {
        val = s.table.lookup2(aDeg, o.mach);
      } else {
        let aTerm = aDeg;
        if (s.leadLag && steady) {
          s.z = aDeg;
        } else if (s.leadLag) {
          // (lead·s+1)/(lag·s+1) on α
          const k = 1 - Math.exp(-dt / s.leadLag.lag);
          s.z += (aDeg - s.z) * k;
          const r = s.leadLag.lead / s.leadLag.lag;
          aTerm = r * aDeg + (1 - r) * s.z;
        }
        val = s.bias;
        for (const [name, g] of s.terms) {
          if (name === 'alpha_deg') val += g * aTerm;
          else if (name === 'qbar_ps') val += g * (o.qbar / Math.max(o.ps, 1));
          else if (name === 'mach') val += g * o.mach;
        }
      }
      if (o.onGround && s.ground !== null) val = s.ground;
      val = clamp(val, s.min, s.max) * DEG;
      for (let i = 0; i < s.eff.length; i++) out[s.eff[i]] += val;
    }
    // STOVL: the main nozzle angle, scheduled with airspeed and turned down as the conversion completes
    const stv = this.swivelIdx >= 0 ? this.data.stovl : undefined;
    if (stv) {
      const k = smoothstep(stv.swivel.v_ms[0], stv.swivel.v_ms[1], o.V);
      const ang = (stv.swivel.deg[0] + (stv.swivel.deg[1] - stv.swivel.deg[0]) * k) * smoothstep(0.3, 0.9, o.stovl) * DEG;
      out[this.swivelIdx] = ang;
      this.status.swivelCmd = ang;
    }
    return out;
  }

  /**
   * One FCS update. Returns effector commands (rad) in `this.cmd`.
   */
  update(c: PilotCommand, o: FcsObservables, dt: number): Float64Array {
    this.stovlLive = o.stovl > 0;
    const sched = this.evalSchedules(o, dt);
    const st = this.status;
    const stv = this.swivelIdx >= 0 ? this.data.stovl : undefined;
    st.mode = this.mode;
    // STOVL hover mode with hysteresis on airspeed (in below the first speed, out above the second), the laws blended
    // over ~1 s — no flip-flopping while the speed hangs between them. In hover mode the stick is a ground-velocity
    // command: the conventional law's share of the blend gets a centred stick
    if (!stv || o.stovl < 0.5) this.hoverMode = false;
    else if (o.V < stv.hoverBlend_ms[0]) this.hoverMode = true;
    else if (o.V > stv.hoverBlend_ms[1]) this.hoverMode = false;
    st.hoverMode = this.hoverMode;
    const sp = this.hoverMode ? 0 : c.pitch,
      sr = this.hoverMode ? 0 : c.roll,
      sy = this.hoverMode ? 0 : c.yaw;
    if (this.mode === 'direct') {
      // the Nz loop's memory follows the jet, so switching back to fbw starts from the present load factor (stale, a
      // 2 g difference read as a −38 g/s rate: the negative-g predictor kicked the nose up for 0.1–0.2 s)
      this.prevNz = o.nz;
      this.nzRateF = 0;
      this.nzCmdF = o.nz;
      this.nzInt = 0;
      this.directChannels(c, this.u);
      st.u = [this.u[0], this.u[1], this.u[2]];
      this.composeCommands(this.u, c.flaps, c.speedbrake, sched, this.cmd);
      return this.cmd;
    }
    // ground law weight: rises quickly at touchdown, decays over ~1 s after lift-off
    const gT = o.onGround ? 1 : 0;
    this.groundW += (gT - this.groundW) * (1 - Math.exp(-dt / (gT > this.groundW ? 0.1 : 1.0)));
    const gw = this.groundW < 1e-4 ? 0 : this.groundW;
    const g = this.gains;
    const L = this.data.limits;
    const Veff = Math.max(o.V, this.data.pitch.vMin_ms);
    const qss = (n: number) => (G0 / Veff) * (n - o.gRatio * o.gzb);

    // ---------------- pitch ----------------
    const limiterOn = c.alphaLimiter || !this.canSwitchLimiterOff;
    // limiter switched off: the aft half of the pilot's stick travel "pulls through" the limiter — the α limit
    // opens up toward the limiter-off value (post-stall manoeuvres such as the Cobra; the G limiter stays
    // active); centred or forward stick restores the normal α limit, so releasing the stick recovers the
    // aircraft. Instructor-generated stick never pulls through.
    const overPull = limiterOn || c.pitchByInstructor ? 0 : clamp(2 * sp - 1, 0, 1);
    // α limit: Mach/limiter schedule, and (F-16 style) the g-dependent limit obtained by inverting the
    // "g-command reduction vs α" schedule at the current load factor. Enforcing it as an α loop (instead of
    // clamping the g command with a steep function of α) keeps the loop gain moderate.
    const aNormal = this.alphaLimit(o.mach, true);
    let aLim = aNormal + (this.alphaLimit(o.mach, c.alphaLimiter) - aNormal) * overPull;
    if (limiterOn) aLim = Math.min(aLim, this.alphaLimitForNz(Math.max(o.nz, 1)) * DEG);
    // authority ceiling: never command more α than full nose-up control can hold (avoids bobbing at the edge)
    if (limiterOn) aLim = Math.min(aLim, this.alphaTrimMax);
    // high-α law (the F-22's and F-35's command α at low speed): α beyond the type's normal (Mouse-Aim) cap comes with
    // the aft half of the stick, so releasing the stick brings the nose down — a neutral stick asks for ~1 g, which over
    // the top of a loop at 45 m/s only the full α limit could give, and the jet stayed pinned at 60°
    if (limiterOn && !c.pitchByInstructor && L.mouseAimAlphaMax_deg !== undefined && L.mouseAimAlphaMax_deg * DEG < aLim) {
      const aN = L.mouseAimAlphaMax_deg * DEG;
      aLim = aN + (aLim - aN) * clamp(2 * sp - 1, 0, 1);
    }
    // Mouse Aim: the instructor's α cap (post-stall flight is left to Full Real) is held by the α limiter itself —
    // the instructor's own planning lets α run past it once speed bleeds off in a sustained pull
    if (c.pitchByInstructor && L.mouseAimAlphaMax_deg !== undefined) aLim = Math.min(aLim, L.mouseAimAlphaMax_deg * DEG);
    // departure prevention: sideslip the lateral controls cannot hold (rudder blanked at high α, at its stop) lowers
    // the α limit by twice the excess over limits.betaMax, over half of it from 25° to 40° α — directional stability
    // and rudder power return as α falls. An F-22 rolled at 45–60° α otherwise yawed on to 50° of sideslip and did not
    // recover; at ordinary α the F-16's 10–12° in a slow rolling pull is no departure and keeps its limit
    const betaCmd = -sy * this.data.yaw.betaCmdMax_deg * DEG * this.pedalFade(o.alpha);
    const bMax = L.betaMax_deg * DEG;
    const betaErr = Math.abs(o.beta - betaCmd);
    const bDep = bMax * (1 - 0.5 * smoothstep(25 * DEG, 40 * DEG, o.alpha));
    if (limiterOn && betaErr > bDep) aLim = Math.max(aLim - 2 * (betaErr - bDep), Math.min(aLim, 12 * DEG));
    const nzLim = this.nzMaxNow(o);
    let nzCmd = clamp(this.nzForStick(sp, o), L.nzMin, nzLim);
    // stick prefilter (first order) shapes g-onset and avoids overshoot of the limit
    this.nzCmdF += (nzCmd - this.nzCmdF) * (1 - Math.exp(-dt / 0.12));
    nzCmd = this.nzCmdF;
    // Nz outer loop = PI on the Nz error, gains from the current lift slope so the closed loop is a
    // critically damped 2nd-order system with ωn = wnz at any dynamic pressure:
    //   ṅz ≈ (∂Nz/∂α)·Δq  →  kP = 2·wnz/(∂Nz/∂α) − g/V (the qss feed-forward already supplies g/V), kI = wnz²/(∂Nz/∂α)
    const nzPerRad = Math.max(this.plant.nzPerAlpha(), 0.5);
    // bandwidth limited by the net pitch authority: a ≈ ω²·Δα must stay achievable for Δα ≈ 0.5 rad (the α swing
    // of a full-stick transient), otherwise the loop saturates the rate-limited pitch controls and limit-cycles —
    // canards and thrust vectoring at low q̄ sustained a ±2–3 g oscillation after a stick doublet with 0.2 rad
    const wnz = Math.min(g.wnz, Math.sqrt(Math.min(this.decelUp, this.decelDown) / 0.5));
    const knz = clamp((2 * wnz) / nzPerRad - G0 / Veff, 0, 2);
    const kinz = Math.min((wnz * wnz) / nzPerRad, 2);
    st.knz = knz;
    // Nz fed back at the instantaneous centre of rotation of the pitch-control force: there the control
    // force's direct (non-minimum-phase) contribution cancels, leaving the airframe's lift response
    const nzFb = o.nz + (this.xNz * o.qdot) / G0;
    const eNz = nzCmd - nzFb;
    let qCmd = qss(nzCmd) + knz * eNz + kinz * this.nzInt;
    // on the ground the wheels hold Nz: pure feed-forward pitch-rate command (same stick gradient), no feedback
    if (gw > 0) qCmd = gw * qss(nzCmd) + (1 - gw) * qCmd;
    const qMax = (limiterOn ? this.data.pitch.qMax_degs : (L.qMaxLimiterOff_degs ?? this.data.pitch.qMax_degs)) * DEG;
    // structural G protection (predictive on Nz rate): only binds near/above the limits
    const nzDot = dt > 0 ? (o.nz - this.prevNz) / dt : 0;
    this.prevNz = o.nz;
    this.nzRateF += (nzDot - this.nzRateF) * (1 - Math.exp(-dt / 0.05));
    const nzPred = o.nz + 0.25 * Math.max(this.nzRateF, 0);
    const qG = qss(nzLim) + 3 * knz * (nzLim - nzPred);
    st.gLimiting = qCmd > qG;
    if (st.gLimiting) qCmd = qG;
    // the negative limit predicts the same way (a faster push otherwise overran −3 g by a few hundredths)
    const qGneg = qss(L.nzMin) + 3 * knz * (L.nzMin - (o.nz + 0.25 * Math.min(this.nzRateF, 0)));
    if (qCmd < qGneg) qCmd = qGneg;
    // α changes are approached with a square-root law sized by the NET pitch acceleration the controls can produce
    // against the airframe's own moment (evaluated now and at the limit α), so the rotation is decelerated in time
    // even for unstable airframes whose nose-down authority shrinks with α (no overshoot, no limit cycle).
    // Stopping from rate w takes w·T (surfaces still slewing to the opposite stop) + w²/2a  →  allowed
    // rate w = a(√(T² + 2|e|/a) − T); T from the pitch channel's remaining travel at its rate limit. Budget: 80 % of
    // the authority and 40 % of the travel (0.7 and half held every half-stick g onset at M0.8–0.9 to t90 ≈ 0.8 s;
    // more than this overshot a 150° Mouse-Aim reversal and the negative G limit)
    const stopRate = (e: number) => {
      // e > 0: α rising toward a target above, stopping the rise needs nose-down authority; e < 0: the reverse
      const acc = 0.8 * (e > 0 ? this.decelDown : this.decelUp);
      const travel = e > 0 ? this.chMax[1] - this.u[1] : this.u[1] - this.chMin[1];
      const T = (0.4 * Math.max(travel, 0)) / this.pitchChannelRate + 0.05;
      return Math.sign(e) * acc * (Math.sqrt(T * T + (2 * Math.abs(e)) / acc) - T);
    };
    const sqrtLaw = (e: number) => Math.sign(e) * Math.min(g.kalpha * Math.abs(e), Math.abs(stopRate(e)));
    // α loop: q = (flight-path rotation rate q − α̇) + desired α̇. Using the measured path rate rather than
    // qss(Nz) matters at high α, where drag·sin α inflates the body-axis Nz and would bias α above the limit
    const qPath = o.q - o.alphaDot;
    // limiter off: where q̄ can produce the G limit at all (CN_max·q̄·S/W ≳ nz limit), the α at which Nz would reach
    // it (lift-slope estimate) joins the upper α limit, so the same authority-aware approach governs the G onset —
    // the predictive G limiter alone overshoots once the opened α limit no longer caps the pull. At Cobra speeds the
    // G limit is out of reach and the pilot's pull-through is not restricted.
    let aUp = aLim;
    if (!limiterOn) {
      const reach = (this.cnMaxS * o.qbar) / (this.plant.mass * G0) / nzLim;
      const wG = smoothstep(POST_STALL_REACH[0], POST_STALL_REACH[1], reach);
      if (wG > 0) aUp = Math.min(aLim, o.alpha + Math.max(nzLim - nzFb, 0) / nzPerRad + (1 - wG) * Math.PI);
    }
    const aMin = -0.5 * aLim;
    // a large Nz error is a large α change: approached with the same law, the rotation stops in time (at low q̄ the
    // linear loop drove the pitch controls to the stop and reversed them too late — an F-16 at 8000 m released
    // from 4 g undershot to −0.8 g and oscillated). An α beyond the limits is the α limiter's to approach, and a
    // pull through a switched-off limiter (the Cobra) asks for the rotation itself.
    const qN = qPath + stopRate(clamp(o.alpha + eNz / nzPerRad, aMin, aUp) - o.alpha);
    if (gw < 0.01 && overPull === 0 && (eNz > 0 ? qCmd > qN : qCmd < qN)) qCmd = qN;
    const qA = qPath + sqrtLaw(aUp - o.alpha);
    st.alphaLimiting = qCmd > qA;
    if (st.alphaLimiting) qCmd = qA;
    const qAneg = qPath + sqrtLaw(aMin - o.alpha);
    if (qCmd < qAneg) qCmd = qAneg;
    qCmd = clamp(qCmd, -qMax, qMax);
    // integrate the Nz error only while the Nz loop is in control (anti-windup)
    if (gw < 0.01 && !st.alphaLimiting && !st.gLimiting && !st.saturated[1] && Math.abs(qCmd) < qMax && Math.abs(eNz) < 0.5)
      this.nzInt = clamp(this.nzInt + eNz * dt, -1, 1);
    else this.nzInt *= Math.exp(-dt / 0.5);

    // ---------------- roll / yaw ----------------
    let pS = sr * this.pMax(o) * (1 - 0.9 * gw);
    const ac = clamp(o.alpha, -30 * DEG, 60 * DEG);
    // departure protection (as the F-16's roll-rate limiter): the roll command fades out between 0.6 and 1.4 × limits.
    // betaMax of sideslip the pilot did not ask for — with the rudder at its stop against the roll surfaces' adverse
    // yaw, β built to 20–50° and the rolling jet's kinematics (α̇ = q − p·β) drove α negative: −2.9 g with the stick
    // full aft. (Starting the fade lower slowed the stealth jets' ordinary 1-g rolls at M0.4 by half.)
    pS *= clamp((1.4 * bMax - betaErr) / (0.8 * bMax), 0, 1);
    // inertia coupling: a stability-axis roll at α pitches the nose up by (Izz − Ixx)/Iyy · p² · sin α cos α, which the
    // pitch controls must hold — a Su-27 rolling at the α limit overran it by 15–20° with the stabilator at its stop.
    // The roll rate is held to what the full nose-down channel balances at this α by its static moment, with 20 % on
    // top for the pitch damping it leaves out (1.0 cut the F-16's 1-g roll at M0.4; 1.4 let the Su-57 saturate)
    const In = this.plant.inertia;
    const kc = (Math.abs(In.get(2, 2) - In.get(0, 0)) / In.get(1, 1)) * Math.abs(Math.sin(2 * ac)) * 0.5;
    if (kc > 1e-6 && gw < 0.5) {
      const pLim = Math.sqrt((1.2 * this.downNow) / kc);
      pS = clamp(pS, -pLim, pLim);
    }
    let pCmd = pS * Math.cos(ac);
    let rCmd = pS * Math.sin(ac) + (G0 / Veff) * o.gyb + g.kbeta * (o.beta - betaCmd);
    // on the ground: pedal = yaw-rate command (the rudder helps the nose-wheel steering, never fights it)
    if (gw > 0) rCmd = gw * sy * 0.25 + (1 - gw) * rCmd;
    rCmd = clamp(rCmd, -1.5, 1.5);

    // ---------------- STOVL hover: translational-rate command ----------------
    // converted and slow: stick = ground velocity (centred = hold position) flown by tilting the jet, pedals = yaw
    // rate (centred = hold heading), climb input = vertical speed flown by the engine power; hands over to the
    // conventional law across hoverBlend_ms (the pilot's throttle then takes the engine back)
    this.hoverW += ((this.hoverMode ? 1 : 0) - this.hoverW) * (1 - Math.exp(-dt / 0.8));
    if (!this.hoverMode && this.hoverW < 1e-3) this.hoverW = 0;
    const wH = stv ? o.stovl * this.hoverW : 0;
    let resting = false;
    st.hover = wH;
    st.autoPowerW = wH;
    if (!this.hoverMode || Math.abs(c.pitch) > 0.015 || Math.abs(c.roll) > 0.015 || o.onGround) {
      this.anchorN = this.anchorE = NaN;
      this.driftIntN = this.driftIntE = 0;
    }
    if (stv && wH > 0) {
      const g0 = G0 * o.gRatio;
      const ch = Math.cos(o.heading),
        sh = Math.sin(o.heading);
      // relative to a carrier near its deck (a ship-relative hover), else to the ground
      const rvn = o.vn - (o.refVn ?? 0), rve = o.ve - (o.refVe ?? 0);
      const vf = rvn * ch + rve * sh,
        vl = -rvn * sh + rve * ch;
      // the stick is a velocity command only in hover mode: blending out, the conventional law's stick (a load factor
      // command) would read as "fly backwards" — the hover law's last tilt and nozzle angle are held instead
      const hm = this.hoverMode;
      const vfCmd = c.pitch < 0 ? -c.pitch * stv.vFwdMax_ms : -c.pitch * stv.vBackMax_ms;
      let aN = 0, aE = 0;
      if (hm && !o.onGround && Math.abs(c.pitch) <= 0.015 && Math.abs(c.roll) <= 0.015 && o.north !== undefined && o.east !== undefined) {
        if (Number.isFinite(this.anchorN)) {
          this.anchorN += (o.refVn ?? 0) * dt;
          this.anchorE += (o.refVe ?? 0) * dt;
        } else if (Math.hypot(rvn, rve) < 1.5) { this.anchorN = o.north; this.anchorE = o.east; }
        if (Number.isFinite(this.anchorN)) {
          const en = this.anchorN - o.north, ee = this.anchorE - o.east;
          const kp = 0.35 * stv.kVel ** 2, lim = 0.5 * stv.accelMax_ms2;
          this.driftIntN = clamp(this.driftIntN + 0.12 * kp * en * dt, -lim, lim);
          this.driftIntE = clamp(this.driftIntE + 0.12 * kp * ee * dt, -lim, lim);
          aN = kp * en + this.driftIntN; aE = kp * ee + this.driftIntE;
        }
      }
      const af = hm ? clamp(stv.kVel * (vfCmd - vf) + aN * ch + aE * sh, -stv.accelMax_ms2, stv.accelMax_ms2) : 0;
      const al = hm ? clamp(stv.kVel * (c.roll * stv.vLatMax_ms - vl) - aN * sh + aE * ch, -stv.accelMax_ms2, stv.accelMax_ms2) : 0;
      // the jet tilts to translate. The nose-down tilt shrinks as speed builds (negative α would make the wing push
      // down) and so does the nose-up braking tilt (the wing would balloon the jet up); the swivelling nozzle gives
      // what the limited tilt does not
      const tiltMax = Math.atan(stv.accelMax_ms2 / g0);
      const tiltUp = tiltMax - (tiltMax - 6 * DEG) * smoothstep(25, 60, o.V);
      const thCmd = hm ? clamp(-Math.atan(af / g0), -tiltMax * (1 - smoothstep(8, 25, o.V)), tiltUp) : this.thHeld;
      const qH = stv.kAtt * (thCmd - o.pitch);
      // nozzle: straight down to hold or brake (its thrust then lifts without pushing forward), turned aft for the
      // forward acceleration the tilt leaves (its thrust is about its share of the weight); the airspeed schedule is
      // the conventional law's
      const aRest = af + g0 * Math.tan(thCmd);
      const maxDeg = this.plant.effMax[this.swivelIdx];
      const swivelTrc = !hm
        ? this.swHeld
        : aRest >= 0
          ? Math.acos(clamp(aRest / (this.mainShare * g0), 0, 1))
          : Math.min(Math.PI / 2 + Math.asin(clamp(-aRest / (this.mainShare * g0), 0, 1)), maxDeg);
      if (hm) {
        this.thHeld = thCmd;
        this.swHeld = swivelTrc;
      }
      sched[this.swivelIdx] = wH * swivelTrc + (1 - wH) * sched[this.swivelIdx];
      st.swivelCmd = sched[this.swivelIdx];
      const pH = stv.kAtt * (Math.atan(al / g0) - o.roll);
      const rMax = stv.yawRateMax_degs * DEG;
      let rH: number;
      if (Math.abs(c.yaw) > 0.02 || Number.isNaN(this.headingHold)) {
        rH = c.yaw * rMax;
        this.headingHold = o.heading;
      } else if (Math.abs(o.r) > 2 * DEG && Math.abs(Math.atan2(Math.sin(this.headingHold - o.heading), Math.cos(this.headingHold - o.heading))) < 0.5 * DEG + Math.abs(o.r)) {
        // pedals just released: brake the turn first and hold the heading where it stops (no swing back)
        rH = 0;
        this.headingHold = o.heading;
      } else {
        const e = Math.atan2(Math.sin(this.headingHold - o.heading), Math.cos(this.headingHold - o.heading));
        rH = clamp(stv.kHeading * e, -rMax, rMax);
      }
      pCmd = wH * pH + (1 - wH) * pCmd;
      qCmd = wH * qH + (1 - wH) * qCmd;
      rCmd = wH * rH + (1 - wH) * rCmd;
      this.nzInt *= 1 - wH;
      // vertical: climb input → vertical speed, flown by the engine power. A descent is limited to what half the
      // thrust margin can still stop before the ground (with ~9 % spare thrust an F-35B needs ~28 m to stop from
      // 7 m/s), easing to the touchdown sink rate
      const tilt = Math.max(Math.cos(o.roll) * Math.cos(o.pitch), 0.5);
      const pl = this.plant;
      const liftMax = pl.stovlLiftAt ? pl.stovlLiftAt(50, st.swivelCmd) : pl.mass * g0 * 1.1;
      // stopping from sink v takes v·τ (the spool and the loop react) + v²/2a with a = 0.4 of the margin, so the
      // allowed sink over height h is a(√(τ² + 2h/a) − τ)
      const margin = Math.max((liftMax * tilt) / pl.mass - g0, 0.1);
      const aBrake = 0.4 * margin;
      const tau = 1.5;
      const h = Math.max(o.aglGear - 0.3, 0);
      const vsFloor = -Math.min(stv.vsMax_ms, stv.touchdown_ms + aBrake * (Math.sqrt(tau * tau + (2 * h) / aBrake) - tau));
      // away from the ground the sink rate is what 60 % of the margin stops in stopDist_m (or a quarter of the height,
      // if more — a high hover comes down faster): let go, and the jet stops within about that (a climb is stopped by
      // easing the thrust, quicker)
      const vsDown = Math.min(stv.vsMax_ms, Math.sqrt(2 * 0.6 * margin * Math.max(stv.stopDist_m, 0.25 * h)));
      const climb = c.climb ?? 0;
      const vsCmd = Math.max(climb >= 0 ? climb * stv.vsMax_ms : climb * vsDown, vsFloor);
      // the command's own rate (the floor tightening as the jet descends) is fed forward
      const vsDot = Number.isNaN(this.vsCmdPrev) || dt <= 0 ? 0 : clamp((vsCmd - this.vsCmdPrev) / dt, -2, 2);
      this.vsCmdPrev = vsCmd;
      if (o.onGround && vsCmd <= 0.05) {
        this.vsInt = 0;
        st.autoPower = 0;
        resting = true;
      } else {
        const e = vsCmd - o.vs;
        // the full margin up; down, a firm push to stop a climb (the loop eases the thrust back in as it stops), a
        // gentle one to start a descent (thrust cut deep would spool back too slowly to stop the sink it starts)
        const azRaw = stv.kVs * e + this.vsInt + vsDot;
        const az = clamp(azRaw, -1.2 - 1.8 * smoothstep(0, 1, o.vs), 4);
        // thrust needed: incrementally from what the lift system gives now and the vertical acceleration measured,
        // so the wing's share of the lift (growing with speed) is accounted for; standing on the wheels, from the weight
        const pNow0 = pl.stovlEnginePower ? Math.min(pl.stovlEnginePower(), 50) : 50;
        const liftNow = pl.stovlLiftAt ? pl.stovlLiftAt(pNow0, st.swivelCmd) : pl.mass * g0;
        const lift = o.onGround ? (pl.mass * (g0 + az)) / tilt : liftNow + (pl.mass * (az - g0 * (o.nz * tilt - 1))) / tilt;
        const pNeed = pl.stovlPowerFor ? pl.stovlPowerFor(lift, st.swivelCmd) : 50;
        // integrate only near the commanded speed (not through a stop or a start: that winds it up) and while
        // neither the acceleration limit nor the power (idle, MIL) holds the loop back
        const held = (azRaw !== az && Math.sign(e) === Math.sign(azRaw)) || (pNeed >= 50 && e > 0) || (pNeed <= 0 && e < 0);
        if (!o.onGround && !held && Math.abs(e) < 0.5) this.vsInt = clamp(this.vsInt + stv.kiVs * e * dt, -3, 3);
        // the spool lags ~1 s for small changes: command it ahead of the power it has, so the thrust follows the
        // need about three times faster
        const pNow = pl.stovlEnginePower ? pl.stovlEnginePower() : pNeed;
        st.autoPower = clamp(pNow + 3 * (pNeed - pNow), 0, 50);
      }
    } else {
      this.headingHold = NaN;
      this.vsInt = 0;
      this.vsCmdPrev = NaN;
    }

    st.nzCmd = nzCmd;
    st.nzLimit = Math.min(nzLim, this.nzLimitAt(o.alpha * RAD));
    st.alphaLimit = aLim;
    st.pCmd = pCmd;
    st.qCmd = qCmd;
    st.rCmd = rCmd;
    st.betaCmd = betaCmd;

    // ---------------- NDI inner loop ----------------
    const pl = this.plant;
    const wdx = g.kp * (pCmd - o.p),
      wdy = g.kq * (qCmd - o.q),
      wdz = g.kr * (rCmd - o.r);
    // M_req = I ω̇_des + ω × (I ω + h)
    const om = this.tmp.set(o.p, o.q, o.r);
    const Iw = pl.inertia.mulVec(om, this.tmp2).add(pl.h);
    const gyro = Vec3.cross(om, Iw, this.m1);
    const Mreq = pl.inertia.mulVec(this.tmp.set(wdx, wdy, wdz), this.tmp2).add(gyro);
    const MreqX = Mreq.x,
      MreqY = Mreq.y,
      MreqZ = Mreq.z;

    this.composeCommands(this.u, c.flaps, c.speedbrake, sched, this.base);
    pl.forceMomentFor(this.base, this.f0, this.m0);
    const M0x = this.m0.x,
      M0y = this.m0.y,
      M0z = this.m0.z;
    let dFzPitch = 0;
    // effectiveness by central-ish finite differences (step 1 deg, toward the interior of the range)
    const B = this.B;
    for (let ch = 0; ch < 3; ch++) {
      const du = this.u[ch] + 1 <= this.chMax[ch] ? 1 : -1;
      const saved = this.u[ch];
      this.u[ch] = saved + du;
      this.composeCommands(this.u, c.flaps, c.speedbrake, sched, this.trial);
      this.u[ch] = saved;
      pl.forceMomentFor(this.trial, this.f1, this.m1);
      if (ch === 1) dFzPitch = (this.f1.z - this.f0.z) / du;
      B[0 * 3 + ch] = (this.m1.x - M0x) / du;
      B[1 * 3 + ch] = (this.m1.y - M0y) / du;
      B[2 * 3 + ch] = (this.m1.z - M0z) / du;
    }
    // pitch acceleration capability (rad/s²) over half the channel range, for the α-limiter approach law
    const Iyy = pl.inertia.get(1, 1);
    // pitch-control force line x_c = −∂My/∂Fz → centre of rotation x = −Iyy/(m·x_c) (filtered, bounded)
    let xIcr = 0;
    if (Math.abs(dFzPitch) > 1e-9) {
      const xc = -B[4] / dFzPitch;
      if (Math.abs(xc) > 0.5) xIcr = clamp(-Iyy / (pl.mass * xc), -4, 4);
    }
    this.xNz += (xIcr - this.xNz) * (this.seedFilters ? 1 : 1 - Math.exp(-dt / 0.5));
    // net pitch acceleration at full nose-down / nose-up channel, now and at the α limits (for the limiter)
    {
      const uP = this.u[1];
      // static moment balance (no rate damping, which vanishes as the rotation is arrested)
      const pitchAcc = (u: number, alpha: number) => {
        this.u[1] = u;
        this.composeCommands(this.u, c.flaps, c.speedbrake, sched, this.trial);
        pl.forceMomentAtAlpha(alpha, this.trial, this.f1, this.m1);
        return this.m1.y / Iyy;
      };
      const downAtAlpha = -pitchAcc(this.chMax[1], o.alpha);
      const down = Math.min(downAtAlpha, -pitchAcc(this.chMax[1], aLim));
      this.downNow = Math.max(downAtAlpha, 0.02);
      const up = Math.min(pitchAcc(this.chMin[1], o.alpha), pitchAcc(this.chMin[1], aMin));
      // authority ceilings (≈20 Hz), by bisection below the data limit: (a) full nose-up still holds the nose,
      // (b) full nose-down still recovers with a margin of RECOVER rad/s² — beyond (b) an unstable airframe can
      // pitch up past the point of no return
      this.trimCheckTimer -= dt;
      if (this.trimCheckTimer <= 0) {
        this.trimCheckTimer = 0.05;
        const aData = this.alphaLimit(o.mach, c.alphaLimiter);
        // recovery margin: net nose-down ΔCm of 0.02 (scales with q̄ like the airframe's own moments)
        const RECOVER = (0.02 * o.qbar * this.refSc) / Iyy;
        const ceiling = (ok: (a: number) => boolean) => {
          if (ok(aData)) return Infinity;
          let lo = Math.min(o.alpha, aData - 2 * DEG),
            hi = aData;
          if (!ok(lo)) lo = 0.3 * aData;
          for (let k = 0; k < 6; k++) {
            const mid = 0.5 * (lo + hi);
            if (ok(mid)) lo = mid;
            else hi = mid;
          }
          return lo;
        };
        const hold = ceiling((a) => pitchAcc(this.chMin[1], a) >= 0);
        const recover = ceiling((a) => pitchAcc(this.chMax[1], a) <= -RECOVER);
        this.alphaTrimMax = Math.min(hold - 0.5 * DEG, recover - 1 * DEG);
      }
      this.u[1] = uP;
      this.decelDown = Math.max(down, 0.02);
      this.decelUp = Math.max(up, 0.02);
    }
    const Ixx = pl.inertia.get(0, 0);
    this.rollAccel += ((Math.abs(B[0]) * 0.5 * (this.chMax[0] - this.chMin[0])) / Ixx - this.rollAccel) * (this.seedFilters ? 1 : 1 - Math.exp(-dt / 0.3));
    this.seedFilters = false;
    // the inversion works in angular-acceleration units (B̃ = I⁻¹B, ẽ = I⁻¹e) so its damping can carry an absolute
    // effectiveness floor: a channel whose effect is far below EFF_FLOOR (surfaces in fully separated flow near
    // α = 90°) holds still instead of being driven stop-to-stop by a near-singular inverse
    const Ii = pl.inertia.invert(this.Iinv);
    const Bn = this.Bn;
    for (let ch = 0; ch < 3; ch++)
      for (let i = 0; i < 3; i++) Bn[i * 3 + ch] = Ii.get(i, 0) * B[ch] + Ii.get(i, 1) * B[3 + ch] + Ii.get(i, 2) * B[6 + ch];
    const eX = MreqX - M0x,
      eY = MreqY - M0y,
      eZ = MreqZ - M0z;
    const ex = Ii.get(0, 0) * eX + Ii.get(0, 1) * eY + Ii.get(0, 2) * eZ,
      ey = Ii.get(1, 0) * eX + Ii.get(1, 1) * eY + Ii.get(1, 2) * eZ,
      ez = Ii.get(2, 0) * eX + Ii.get(2, 1) * eY + Ii.get(2, 2) * eZ;
    // redistributed inversion: channels that saturate are clamped and the remaining ones re-solved for the
    // moment still required (a saturated, cross-coupled channel must not corrupt the others)
    const du = solveDamped(Bn, ex, ey, ez);
    const uNew = [this.u[0] + du[0], this.u[1] + du[1], this.u[2] + du[2]];
    const fixed = [false, false, false];
    for (let pass = 0; pass < 2; pass++) {
      let changed = false;
      for (let ch = 0; ch < 3; ch++) {
        if (fixed[ch]) continue;
        if (uNew[ch] > this.chMax[ch] || uNew[ch] < this.chMin[ch]) {
          uNew[ch] = clamp(uNew[ch], this.chMin[ch], this.chMax[ch]);
          fixed[ch] = true;
          changed = true;
        }
      }
      if (!changed || fixed.every(Boolean)) break;
      // residual moment after the fixed channels' (clamped) changes, solved by the free channels on THEIR own
      // axes only (roll channel ↔ roll moment …): a saturated channel's deficit must not be chased through
      // small cross-coupling terms of the others
      const r = [ex, ey, ez];
      for (let ch = 0; ch < 3; ch++) if (fixed[ch]) for (let i = 0; i < 3; i++) r[i] -= Bn[i * 3 + ch] * (uNew[ch] - this.u[ch]);
      const free = [0, 1, 2].filter((ch) => !fixed[ch]);
      const x = solveDampedSubset(Bn, r, free);
      free.forEach((ch, k) => (uNew[ch] = this.u[ch] + x[k]));
    }
    // a pitch control stalled at its stop has no local slope left, while the other stop may still work (canards past
    // their own stall with the airframe at large negative α): the linearised step would hold the channel at the
    // useless stop. When it ends against a stop that does not move the static pitch moment (rate terms are the same
    // for every setting) toward the requirement at all, while the other stop does, the channel slews to the other
    // stop. With attached flow the moment is monotonic in the channel and this never triggers.
    if (uNew[1] >= this.chMax[1] || uNew[1] <= this.chMin[1]) {
      const stop = uNew[1] >= this.chMax[1] ? this.chMax[1] : this.chMin[1];
      const other = stop === this.chMax[1] ? this.chMin[1] : this.chMax[1];
      const uP = this.u[1];
      const staticMy = (u: number) => {
        this.u[1] = u;
        this.composeCommands(this.u, c.flaps, c.speedbrake, sched, this.trial);
        pl.forceMomentAtAlpha(o.alpha, this.trial, this.f1, this.m1);
        return this.m1.y;
      };
      const mNow = staticMy(uP),
        mStop = staticMy(stop),
        mOther = staticMy(other);
      this.u[1] = uP;
      const dir = Math.sign(MreqY - M0y);
      const tol = 0.005 * o.qbar * this.refSc;
      if ((mStop - mNow) * dir <= tol && (mOther - mNow) * dir > 2 * tol) uNew[1] = other;
    }
    for (let ch = 0; ch < 3; ch++) {
      const vv = clamp(uNew[ch], this.chMin[ch], this.chMax[ch]);
      // the inversion never asks for more than the actuators can slew this step (its state stays achievable,
      // no inner-loop wind-up against rate-limited surfaces); rate-limiting counts as saturation
      const du = this.channelRate[ch] * dt;
      const vr = clamp(vv, this.u[ch] - du, this.u[ch] + du);
      st.saturated[ch] = fixed[ch] || vv !== uNew[ch] || vr !== vv;
      this.u[ch] = vr;
    }
    // taxi speeds: control effectiveness → 0, so blend to the direct stick link (no surface banging)
    // (the hover law keeps the inversion on the wheels while it lifts off or sets down — only resting at idle does it
    // hand the channels back to the stick, which keeps them from winding up against the wheels)
    const wd = gw * (1 - smoothstep(15, 40, o.V)) * (resting ? 1 : 1 - wH);
    if (wd > 0) {
      const ud = this.directChannels(c, this.ud);
      for (let ch = 0; ch < 3; ch++) this.u[ch] = wd * ud[ch] + (1 - wd) * this.u[ch];
    }
    st.u = [this.u[0], this.u[1], this.u[2]];
    this.composeCommands(this.u, c.flaps, c.speedbrake, sched, this.cmd);
    return this.cmd;
  }
}

/**
 * Absolute Tikhonov floor of the inversion (rad/s² per degree of channel, ≈ 0.1 °/s² per degree): far below it a
 * channel has no useful effect; normal effectiveness is 10–1000× larger, so the floor is inactive there.
 */
const EFF_FLOOR = 0.002;

/**
 * Damped solve for a subset of the channels on their own axes (channel i ↔ moment axis i):
 * min |B[F,F] x − r[F]|² + λ|x|².
 */
function solveDampedSubset(B: Float64Array, r: number[], free: number[]): number[] {
  const n = free.length;
  if (n === 0) return [];
  const N: number[][] = Array.from({ length: n }, () => new Array<number>(n).fill(0));
  const rhs = new Array<number>(n).fill(0);
  let tr = 0;
  for (let a = 0; a < n; a++) {
    for (let b = 0; b < n; b++) {
      let s = 0;
      for (const k of free) s += B[k * 3 + free[a]] * B[k * 3 + free[b]];
      N[a][b] = s;
    }
    tr += N[a][a];
    for (const k of free) rhs[a] += B[k * 3 + free[a]] * r[k];
  }
  const lambda = 1e-4 * (tr / n) + EFF_FLOOR * EFF_FLOOR;
  for (let a = 0; a < n; a++) N[a][a] += lambda;
  if (n === 1) return [rhs[0] / N[0][0]];
  // n = 2
  const det = N[0][0] * N[1][1] - N[0][1] * N[1][0];
  if (Math.abs(det) < 1e-300) return [0, 0];
  return [(rhs[0] * N[1][1] - N[0][1] * rhs[1]) / det, (N[0][0] * rhs[1] - N[1][0] * rhs[0]) / det];
}

/**
 * Solve B x = e (3×3) with Tikhonov damping scaled to B's magnitude (plus the absolute floor) so near-singular
 * effectiveness (post-stall, very low q̄) produces bounded commands instead of blowing up.
 */
function solveDamped(B: Float64Array, ex: number, ey: number, ez: number): [number, number, number] {
  // normal equations (BᵀB + λI) x = Bᵀ e
  const N = new Float64Array(9);
  let tr = 0;
  for (let i = 0; i < 3; i++)
    for (let j = 0; j < 3; j++) {
      let s = 0;
      for (let k = 0; k < 3; k++) s += B[k * 3 + i] * B[k * 3 + j];
      N[i * 3 + j] = s;
      if (i === j) tr += s;
    }
  const lambda = 1e-4 * (tr / 3) + EFF_FLOOR * EFF_FLOOR;
  N[0] += lambda;
  N[4] += lambda;
  N[8] += lambda;
  const e = [ex, ey, ez];
  const r = [0, 0, 0];
  for (let i = 0; i < 3; i++) for (let k = 0; k < 3; k++) r[i] += B[k * 3 + i] * e[k];
  // Cramer's rule
  const det =
    N[0] * (N[4] * N[8] - N[5] * N[7]) - N[1] * (N[3] * N[8] - N[5] * N[6]) + N[2] * (N[3] * N[7] - N[4] * N[6]);
  if (Math.abs(det) < 1e-300) return [0, 0, 0];
  const inv = 1 / det;
  const x0 =
    (r[0] * (N[4] * N[8] - N[5] * N[7]) - N[1] * (r[1] * N[8] - N[5] * r[2]) + N[2] * (r[1] * N[7] - N[4] * r[2])) * inv;
  const x1 =
    (N[0] * (r[1] * N[8] - N[5] * r[2]) - r[0] * (N[3] * N[8] - N[5] * N[6]) + N[2] * (N[3] * r[2] - r[1] * N[6])) * inv;
  const x2 =
    (N[0] * (N[4] * r[2] - r[1] * N[7]) - N[1] * (N[3] * r[2] - r[1] * N[6]) + r[0] * (N[3] * N[7] - N[4] * N[6])) * inv;
  return [x0, x1, x2];
}

export { CH as FCS_CHANNELS };
