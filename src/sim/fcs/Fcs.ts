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
import type { Mat3 } from '../math/mat3';
import { Table } from '../table';
import { DEG, G0, RAD, clamp } from '../units';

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
  /** local gravity / g0 (inverse-square with altitude) */
  gRatio: number;
  /** flight-path angle and bank (rad) */
  gamma: number;
  roll: number;
  /** gravity unit vector (down) expressed in body axes */
  gxb: number;
  gyb: number;
  gzb: number;
  onGround: boolean;
}

export interface FcsPlant {
  readonly effectorIds: readonly string[];
  readonly effMin: Float64Array; // rad
  readonly effMax: Float64Array; // rad
  readonly inertia: Mat3;
  readonly h: Vec3;
  /** total aero + thrust moment about the CG (body axes) at the current state for effector positions `eff` (rad) */
  momentFor(eff: Float64Array, out: Vec3): void;
  /** current ∂Nz/∂α (g per rad) of the airframe, for outer-loop gain scheduling */
  nzPerAlpha(): number;
}

type FcsData = AircraftData['fcs'];
const CH = ['roll', 'pitch', 'yaw'] as const;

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

  /** Stick → Nz command mapping (neutral = flight-path hold). */
  nzForStick(s: number, o: FcsObservables): number {
    const L = this.data.limits;
    const n0 = clamp(this.neutralNz(o), L.nzMin + 0.5, L.nzMax - 0.5);
    return s >= 0 ? n0 + s * (L.nzMax - n0) : n0 + s * (n0 - L.nzMin);
  }

  // ---- inverse maps used by the Mouse-Aim instructor ----
  stickForNz(n: number, o: FcsObservables): number {
    const L = this.data.limits;
    const n0 = clamp(this.neutralNz(o), L.nzMin + 0.5, L.nzMax - 0.5);
    return n >= n0 ? clamp((n - n0) / (L.nzMax - n0), 0, 1) : -clamp((n0 - n) / (n0 - L.nzMin), 0, 1);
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
  /** last estimate of available pitch angular acceleration (rad/s²) */
  private pitchAccel = 1;
  /** Nz-error integrator (g·s) */
  private nzInt = 0;
  private nzCmdF = 1;
  private prevNz = 1;
  private nzRateF = 0;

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
      // Direct link (no augmentation): stick → channel deflection (sign: aft stick → TE up → nose up)
      this.u[0] = -c.roll * (c.roll > 0 ? -this.chMin[0] : this.chMax[0]);
      this.u[1] = -c.pitch * (c.pitch > 0 ? -this.chMin[1] : this.chMax[1]);
      this.u[2] = -c.yaw * (c.yaw > 0 ? -this.chMin[2] : this.chMax[2]);
      st.u = [this.u[0], this.u[1], this.u[2]];
      this.composeCommands(this.u, c.flaps, c.speedbrake, sched, this.cmd);
      return this.cmd;
    }
    const g = this.gains;
    const L = this.data.limits;
    const Veff = Math.max(o.V, this.data.pitch.vMin_ms);
    const qss = (n: number) => (G0 / Veff) * (n - o.gRatio * o.gzb);

    // ---------------- pitch ----------------
    const limiterOn = c.alphaLimiter || !L.alphaLimiterSwitchable;
    // α limit: Mach/limiter schedule, and (F-16 style) the g-dependent limit obtained by inverting the
    // "g-command reduction vs α" schedule at the current load factor. Enforcing it as an α loop (instead of
    // clamping the g command with a steep function of α) keeps the loop gain moderate.
    let aLim = this.alphaLimit(o.mach, c.alphaLimiter);
    if (limiterOn) aLim = Math.min(aLim, this.alphaLimitForNz(Math.max(o.nz, 1)) * DEG);
    const nzLim = L.nzMax;
    let nzCmd = clamp(this.nzForStick(c.pitch, o), L.nzMin, nzLim);
    // stick prefilter (first order) shapes g-onset and avoids overshoot of the limit
    this.nzCmdF += (nzCmd - this.nzCmdF) * (1 - Math.exp(-dt / 0.12));
    nzCmd = this.nzCmdF;
    // Nz outer loop = PI on the Nz error, gains from the current lift slope so the closed loop is a
    // critically damped 2nd-order system with ωn = wnz at any dynamic pressure:
    //   ṅz ≈ (∂Nz/∂α)·Δq  →  kP = 2·wnz/(∂Nz/∂α) − g/V (the qss feed-forward already supplies g/V), kI = wnz²/(∂Nz/∂α)
    const nzPerRad = Math.max(this.plant.nzPerAlpha(), 0.5);
    const knz = clamp((2 * g.wnz) / nzPerRad - G0 / Veff, 0, 2);
    const kinz = Math.min((g.wnz * g.wnz) / nzPerRad, 2);
    st.knz = knz;
    const eNz = nzCmd - o.nz;
    let qCmd = qss(nzCmd) + knz * eNz + kinz * this.nzInt;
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
    // α limiter with a square-root approach law sized by the available pitch acceleration, so the
    // approach to the limit is decelerated in time even when the stabilator saturates (no limit cycle)
    const aAcc = Math.max(0.7 * this.pitchAccel, 0.05);
    const sqrtLaw = (e: number) => Math.sign(e) * Math.min(g.kalpha * Math.abs(e), Math.sqrt(2 * aAcc * Math.abs(e)));
    const qA = qss(o.nz) + sqrtLaw(aLim - o.alpha);
    st.alphaLimiting = qCmd > qA;
    if (st.alphaLimiting) qCmd = qA;
    const aMin = -0.5 * aLim;
    const qAneg = qss(o.nz) + sqrtLaw(aMin - o.alpha);
    if (qCmd < qAneg) qCmd = qAneg;
    const qMax = this.data.pitch.qMax_degs * DEG;
    qCmd = clamp(qCmd, -qMax, qMax);
    // integrate the Nz error only while the Nz loop is in control (anti-windup)
    if (!st.alphaLimiting && !st.gLimiting && !st.saturated[1] && Math.abs(qCmd) < qMax && Math.abs(eNz) < 0.5)
      this.nzInt = clamp(this.nzInt + eNz * dt, -1, 1);
    else this.nzInt *= Math.exp(-dt / 0.5);

    // ---------------- roll / yaw ----------------
    const pS = c.roll * this.pMax(o);
    const ac = clamp(o.alpha, -30 * DEG, 60 * DEG);
    const pCmd = pS * Math.cos(ac);
    const betaCmd = -c.yaw * this.data.yaw.betaCmdMax_deg * DEG * this.pedalFade(o.alpha);
    let rCmd = pS * Math.sin(ac) + (G0 / Veff) * o.gyb + g.kbeta * (o.beta - betaCmd);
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
    pl.momentFor(this.base, this.m0);
    const M0x = this.m0.x,
      M0y = this.m0.y,
      M0z = this.m0.z;
    // effectiveness by central-ish finite differences (step 1 deg, toward the interior of the range)
    const B = this.B;
    for (let ch = 0; ch < 3; ch++) {
      const du = this.u[ch] + 1 <= this.chMax[ch] ? 1 : -1;
      const saved = this.u[ch];
      this.u[ch] = saved + du;
      this.composeCommands(this.u, c.flaps, c.speedbrake, sched, this.trial);
      this.u[ch] = saved;
      pl.momentFor(this.trial, this.m1);
      B[0 * 3 + ch] = (this.m1.x - M0x) / du;
      B[1 * 3 + ch] = (this.m1.y - M0y) / du;
      B[2 * 3 + ch] = (this.m1.z - M0z) / du;
    }
    // pitch acceleration capability (rad/s²) over half the channel range, for the α-limiter approach law
    const Iyy = pl.inertia.get(1, 1);
    this.pitchAccel = (Math.abs(B[4]) * 0.5 * (this.chMax[1] - this.chMin[1])) / Iyy;
    const ex = MreqX - M0x,
      ey = MreqY - M0y,
      ez = MreqZ - M0z;
    const du = solveDamped(B, ex, ey, ez);
    for (let ch = 0; ch < 3; ch++) {
      const v = this.u[ch] + du[ch];
      const vv = clamp(v, this.chMin[ch], this.chMax[ch]);
      st.saturated[ch] = vv !== v;
      this.u[ch] = vv;
    }
    st.u = [this.u[0], this.u[1], this.u[2]];
    this.composeCommands(this.u, c.flaps, c.speedbrake, sched, this.cmd);
    return this.cmd;
  }
}

/**
 * Solve B x = e (3×3) with Tikhonov damping scaled to B's magnitude so near-singular effectiveness
 * (post-stall, very low q̄) produces bounded commands instead of blowing up.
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
  const lambda = 1e-4 * (tr / 3) + 1e-9;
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
