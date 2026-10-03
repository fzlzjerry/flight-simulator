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
  /** attitude (rad) */
  pitch: number;
  heading: number;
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
}

export class Fcs {
  readonly data: FcsData;
  private readonly plant: FcsPlant;
  private readonly nEff: number;
  /** allocation matrix: alloc[ch][e] (deg effector per deg channel) */
  private readonly alloc: Float64Array[];
  private readonly sbAlloc: Float64Array;
  private readonly flapAlloc: Float64Array;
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
  };

  constructor(data: AircraftData, plant: FcsPlant) {
    this.data = data.fcs;
    this.plant = plant;
    this.nEff = plant.effectorIds.length;
    const effIndex = new Map(plant.effectorIds.map((id, i) => [id, i]));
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

  /** α limit (rad) at the given Mach and limiter state. */
  alphaLimit(mach: number, limiterOn: boolean): number {
    if (!limiterOn && this.data.limits.alphaLimiterSwitchable) return this.data.limits.alphaMaxLimiterOff_deg * DEG;
    const a = this.alphaMaxTable ? this.alphaMaxTable.lookup1(mach) : this.data.limits.alphaMax_deg;
    return a * DEG;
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
    return p * DEG;
  }

  /**
   * Load factor commanded by a neutral stick: flight-path hold, n = cos γ / cos φ with the bank
   * compensation capped at 60° and blended to n = cos γ·cos φ (no compensation) between 60° and 80°.
   */
  neutralNz(o: FcsObservables): number {
    const cg = o.gRatio * Math.cos(o.gamma);
    const ab = Math.abs(o.roll);
    const comp = cg / Math.max(Math.cos(Math.min(ab, 60 * DEG)), 0.5);
    const plain = cg * Math.cos(o.roll);
    const w = ab <= 60 * DEG ? 1 : ab >= 80 * DEG ? 0 : 1 - (ab - 60 * DEG) / (20 * DEG);
    return w * comp + (1 - w) * plain;
  }

  /** Positive load-factor limit: structural limit blended to the gear-down limit with gear position. */
  nzMaxNow(o: FcsObservables): number {
    const L = this.data.limits;
    return L.nzMax + ((L.nzMaxGearDown ?? L.nzMax) - L.nzMax) * clamp(o.gear, 0, 1);
  }

  /** Stick → Nz command mapping (neutral = flight-path hold). */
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
    this.u.set(u);
    this.nzInt = 0;
    this.nzCmdF = 1;
    this.prevNz = o.nz;
    this.nzRateF = 0;
    this.groundW = o.onGround ? 1 : 0;
    this.alphaTrimMax = Infinity;
    this.trimCheckTimer = 0;
    for (const s of this.schedules) s.z = o.alpha * RAD;
  }

  /** Compute effector commands from channel values + schedules + flaps/speedbrake. */
  composeCommands(u: Float64Array, flaps: number, sb: number, sched: Float64Array, out: Float64Array): void {
    for (let e = 0; e < this.nEff; e++) {
      let d = this.alloc[0][e] * u[0] + this.alloc[1][e] * u[1] + this.alloc[2][e] * u[2];
      d += this.flapAlloc[e] * flaps + this.sbAlloc[e] * sb;
      d = d * DEG + sched[e];
      out[e] = clamp(d, this.plant.effMin[e], this.plant.effMax[e]);
    }
  }

  /** Effector commands for given channel values (schedules evaluated without filter dynamics). */
  commandsFor(u: [number, number, number], c: PilotCommand, o: FcsObservables): Float64Array {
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
  /** roll acceleration (rad/s²) available from half the roll channel's range (for the Mouse-Aim instructor) */
  rollAccel = 10;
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
    return out;
  }

  /**
   * One FCS update. Returns effector commands (rad) in `this.cmd`.
   */
  update(c: PilotCommand, o: FcsObservables, dt: number): Float64Array {
    const sched = this.evalSchedules(o, dt);
    const st = this.status;
    st.mode = this.mode;
    if (this.mode === 'direct') {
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
    const limiterOn = c.alphaLimiter || !L.alphaLimiterSwitchable;
    // limiter switched off: the aft half of the pilot's stick travel "pulls through" the limiter — the α limit
    // opens up toward the limiter-off value (post-stall manoeuvres such as the Cobra; the G limiter stays
    // active); centred or forward stick restores the normal α limit, so releasing the stick recovers the
    // aircraft. Instructor-generated stick never pulls through.
    const overPull = limiterOn || c.pitchByInstructor ? 0 : clamp(2 * c.pitch - 1, 0, 1);
    // α limit: Mach/limiter schedule, and (F-16 style) the g-dependent limit obtained by inverting the
    // "g-command reduction vs α" schedule at the current load factor. Enforcing it as an α loop (instead of
    // clamping the g command with a steep function of α) keeps the loop gain moderate.
    const aNormal = this.alphaLimit(o.mach, true);
    let aLim = aNormal + (this.alphaLimit(o.mach, c.alphaLimiter) - aNormal) * overPull;
    if (limiterOn) aLim = Math.min(aLim, this.alphaLimitForNz(Math.max(o.nz, 1)) * DEG);
    // authority ceiling: never command more α than full nose-up control can hold (avoids bobbing at the edge)
    if (limiterOn) aLim = Math.min(aLim, this.alphaTrimMax);
    // Mouse Aim: the instructor's α cap (post-stall flight is left to Full Real) is held by the α limiter itself —
    // the instructor's own planning lets α run past it once speed bleeds off in a sustained pull
    if (c.pitchByInstructor && L.mouseAimAlphaMax_deg !== undefined) aLim = Math.min(aLim, L.mouseAimAlphaMax_deg * DEG);
    const nzLim = this.nzMaxNow(o);
    let nzCmd = clamp(this.nzForStick(c.pitch, o), L.nzMin, nzLim);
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
    const qGneg = qss(L.nzMin) + 3 * knz * (L.nzMin - o.nz);
    if (qCmd < qGneg) qCmd = qGneg;
    // α changes are approached with a square-root law sized by the NET pitch acceleration the controls can produce
    // against the airframe's own moment (evaluated now and at the limit α), so the rotation is decelerated in time
    // even for unstable airframes whose nose-down authority shrinks with α (no overshoot, no limit cycle).
    // Stopping from rate w takes w·T (surfaces still slewing to the opposite stop) + w²/2a  →  allowed
    // rate w = a(√(T² + 2|e|/a) − T); T from the pitch channel's remaining travel at its rate limit
    const stopRate = (e: number) => {
      // e > 0: α rising toward a target above, stopping the rise needs nose-down authority; e < 0: the reverse
      const acc = 0.7 * (e > 0 ? this.decelDown : this.decelUp);
      const travel = e > 0 ? this.chMax[1] - this.u[1] : this.u[1] - this.chMin[1];
      const T = (0.5 * Math.max(travel, 0)) / this.pitchChannelRate + 0.05;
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
    const pS = c.roll * this.pMax(o) * (1 - 0.9 * gw);
    const ac = clamp(o.alpha, -30 * DEG, 60 * DEG);
    const pCmd = pS * Math.cos(ac);
    const betaCmd = -c.yaw * this.data.yaw.betaCmdMax_deg * DEG * this.pedalFade(o.alpha);
    let rCmd = pS * Math.sin(ac) + (G0 / Veff) * o.gyb + g.kbeta * (o.beta - betaCmd);
    // on the ground: pedal = yaw-rate command (the rudder helps the nose-wheel steering, never fights it)
    if (gw > 0) rCmd = gw * c.yaw * 0.25 + (1 - gw) * rCmd;
    rCmd = clamp(rCmd, -1.5, 1.5);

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
    this.xNz += (xIcr - this.xNz) * (1 - Math.exp(-dt / 0.5));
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
      const down = Math.min(-pitchAcc(this.chMax[1], o.alpha), -pitchAcc(this.chMax[1], aLim));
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
    this.rollAccel += ((Math.abs(B[0]) * 0.5 * (this.chMax[0] - this.chMin[0])) / Ixx - this.rollAccel) * (1 - Math.exp(-dt / 0.3));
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
    const wd = gw * (1 - smoothstep(15, 40, o.V));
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
