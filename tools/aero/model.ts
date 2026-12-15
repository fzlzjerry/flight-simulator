/**
 * Component strip model used by the aerodynamic estimator (offline only — the simulator reads the tables it
 * produces). Every lifting panel is split into spanwise strips; each strip has
 *   - a 3-D lift-curve slope from its panel (DATCOM / Helmbold, Prandtl–Glauert, supersonic thin-wing theory),
 *   - Polhamus vortex lift (LEX / strakes / sharp-edged wings),
 *   - partial leading-edge suction (Raymer's suction-factor drag-due-to-lift method),
 *   - smooth blending to flat-plate normal force beyond stall,
 * and sees its own local incidence (body velocity + ω × r + control deflection − downwash). Summing strip forces
 * and moments gives lift, pitching moment, dihedral effect, canted-fin coupling, damping derivatives and
 * post-stall autorotation from one geometric description. The fuselage adds a Munk moment (slender-body) and
 * crossflow drag. Zero-lift drag and wave drag are separate (drag.ts).
 */
import { exposedArea, makeFuselage, makePanel, type Fuselage, type Panel, type PlanformData } from './planform';

type V3 = [number, number, number];
const DEG = Math.PI / 180;
const clamp = (x: number, a: number, b: number) => Math.min(Math.max(x, a), b);
const smooth = (e0: number, e1: number, x: number) => {
  const t = clamp((x - e0) / (e1 - e0), 0, 1);
  return t * t * (3 - 2 * t);
};

/** Estimator settings (data/specs/<id>.json → aeroEstimate). Angles in degrees. */
export interface EstimatorSettings {
  /** leading-edge sharpness of the main wing: 0 = rounded (suction kept, no wing vortex lift) … 1 = sharp */
  leSharpness: number;
  /** wing-body separation onset / full separation (deg), normal-force coefficient of the separated wing */
  stallOnset_deg: number;
  stallFull_deg: number;
  cnMax: number;
  /** wing separated normal force CN = cnMax·|sin α|^sepExp·(1 + sepBump·sin 2α): nearly flat 35°–90°, with the
   *  vortex-lift persistence around 45° seen on LEX fighters */
  sepExp: number;
  sepBump: number;
  /** zero-lift angle of the wing (camber), deg */
  alpha0_deg: number;
  /** 3-D effectiveness of trailing-edge flaps (partial-span relief) applied to the 2-D τ */
  flapEff: number;
  /** fin effective-aspect-ratio factor (fuselage/stabilator end-plating) */
  finEndPlate: number;
  /** wing–body lift carry-over cap: S_exp/S·F ≤ this */
  carryCap: number;
  /** spanwise stall progression: onset reduced by this many degrees at the tip (pitch-up / roll-off) */
  tipStall_deg: number;
  /** leading-edge suction factor S at low CL, and the incidence band over which it is lost */
  suction: number;
  suctionLoss_deg: [number, number];
  /** stall incidence of tails/canards/fins (deg) and their maximum normal-force coefficient */
  tailStall_deg: number;
  tailCnMax: number;
  /** vertical-tail blanketing at high α: [α start, α full, η at full] */
  vtBlanket: [number, number, number];
  /** horizontal-tail dynamic-pressure ratio and its high-α loss: [η, α start, α full, η high-α] */
  htEta: [number, number, number, number];
  /** fuselage crossflow drag coefficient and Munk-moment factor (k2 − k1)·interference */
  bodyCdc: number;
  bodyMunk: number;
  /** zero-lift pitching moment of the wing (camber/twist), about its MAC quarter chord */
  cm0: number;
  /** effectiveness of canard lift after the canard–wing interference */
  canardEff: number;
  /** sideslip sweep factor (fraction of simple-sweep theory) for the wing dihedral effect */
  sweepDihedral: number;
  /** LEF: stall onset increase and suction band increase per degree of LEF */
  lefStall: number;
  /** Mach at which the subsonic → supersonic centre-of-pressure shift (0.25 → 0.45 chord) is half complete */
  cpShiftMach: number;
}

export const DEFAULT_SETTINGS: EstimatorSettings = {
  leSharpness: 0.3,
  stallOnset_deg: 22,
  stallFull_deg: 48,
  cnMax: 1.25,
  sepExp: 0.15,
  sepBump: 0.3,
  alpha0_deg: -1,
  flapEff: 0.6,
  finEndPlate: 1.7,
  carryCap: 1.15,
  tipStall_deg: 4,
  suction: 0.88,
  suctionLoss_deg: [8, 26],
  tailStall_deg: 30,
  tailCnMax: 1.4,
  vtBlanket: [20, 38, 0.25],
  htEta: [0.8, 25, 50, 0.6],
  bodyCdc: 1.4,
  bodyMunk: 0.35,
  cm0: -0.01,
  canardEff: 0.75,
  sweepDihedral: 0.35,
  lefStall: 0.45,
  cpShiftMach: 1.05,
};

export interface ControlRef {
  /** aero variable name (degrees) */
  v: string;
  /** +1/−1: how the variable adds to this strip's deflection (differential variables flip on the left) */
  sign: number;
  edge: 'te' | 'le' | 'all';
  /** flap effectiveness τ (for 'te'), 1 for all-moving */
  tau: number;
}

interface Strip {
  panel: Panel;
  kind: Panel['kind'];
  side: 1 | -1;
  /** quarter-chord point, LE x and chord */
  pos: V3;
  xLE: number;
  chord: number;
  area: number;
  /** unit normal: positive incidence → force along −n */
  n: V3;
  /** lift-slope multiplier (carry-over for wing strips), vortex-lift constant, stall */
  kCarry: number;
  kv: number;
  stallOnset: number; // rad
  stallFull: number;
  cnMax: number;
  /** quarter-chord sweep (rad) for the sideslip sweep effect */
  sweepC4: number;
  controls: ControlRef[];
  /** span fraction (0 root … 1 tip) */
  eta: number;
  /** horizontal tails get downwash, fins sidewash */
  role: 'wing' | 'lex' | 'htail' | 'canard' | 'levcon' | 'fin';
}

export interface FlightPoint {
  alpha: number; // rad
  beta: number; // rad
  /** non-dimensional rates p̂ = pb/2V, q̂ = qc̄/2V, r̂ = rb/2V */
  phat: number;
  qhat: number;
  rhat: number;
  mach: number;
  /** α̇·c̄/2V (downwash lag at the aft tail) */
  adotHat?: number;
  /** aero variables (deg), e.g. stab_s, flaperon_d, lef_s */
  defl: Record<string, number>;
}

export interface Coeffs {
  CX: number;
  CY: number;
  CZ: number;
  Cl: number;
  Cm: number;
  Cn: number;
}

export interface RefGeometry {
  S: number;
  b: number;
  cbar: number;
  /** moment reference point (body) */
  ref: V3;
}

/** DATCOM / Helmbold lift-curve slope (per rad) with a transonic fairing and supersonic thin-wing theory. */
export function liftSlope(A: number, tanC2: number, mach: number): number {
  const sub = (M: number) => {
    const b2 = 1 - M * M;
    return (2 * Math.PI * A) / (2 + Math.sqrt(4 + ((A * A * b2) / 0.95 ** 2) * (1 + (tanC2 * tanC2) / b2)));
  };
  const sup = (M: number) => {
    const be = Math.sqrt(M * M - 1);
    const thin = (4 / be) * (1 - 1 / (2 * A * be));
    // slender-wing limit for small A·β (subsonic leading edges)
    const slender = (Math.PI * A) / 2;
    const w = smooth(0.8, 2.0, A * be);
    return w * Math.min(thin, slender) + (1 - w) * Math.min(slender, Math.max(thin, 0.6 * slender));
  };
  if (mach <= 0.85) return sub(Math.max(mach, 0));
  if (mach >= 1.2) return sup(mach);
  // transonic fairing: cubic through (0.85, sub) and (1.2, sup) peaking ≈ 1.0
  const a = sub(0.85),
    c = sup(1.2);
  const peak = Math.max(a, c) * 1.04;
  if (mach <= 1.0) return a + (peak - a) * smooth(0.85, 1.0, mach);
  return peak + (c - peak) * smooth(1.0, 1.2, mach);
}

export class StripModel {
  readonly panels: Panel[];
  readonly fus: Fuselage;
  readonly strips: Strip[] = [];
  readonly st: EstimatorSettings;
  readonly ref: RefGeometry;
  /** wing reference values used for downwash */
  readonly wing: Panel;
  readonly wingA: number;
  readonly dEdA0: number;
  private readonly body: {
    volume: number;
    /** crossflow segments: planform width area (normal force), side area (side force), position, zone */
    segs: { x: number; z: number; aw: number; ah: number; zone: 'fore' | 'center' | 'aft' }[];
    fore: { area: number; x: number };
    aft: { area: number; x: number };
    center: { area: number; x: number };
    side: { area: number; x: number; z: number };
    s0: number;
  };
  /** fuselage sidewash factor at the fins (DATCOM: 1 + dσ/dβ) */
  readonly sidewash: number;
  /** cache of panel slopes per Mach */
  private slopeCache = new Map<string, number>();

  constructor(
    readonly planform: PlanformData,
    ref: RefGeometry,
    settings: Partial<EstimatorSettings> = {},
    /** effector-pair groups: effector id → { var: group, side } (from the spec's controls) */
  ) {
    this.st = { ...DEFAULT_SETTINGS, ...settings };
    this.ref = ref;
    this.panels = planform.surfaces.map(makePanel);
    this.fus = makeFuselage(planform);
    const wing = this.panels.find((p) => p.kind === 'wing');
    if (!wing) throw new Error('planform has no wing');
    this.wing = wing;
    this.wingA = wing.aspect;
    // DATCOM downwash gradient at low speed for the first aft horizontal tail
    const ht = this.panels.find((p) => p.kind === 'htail');
    let de = 0;
    if (ht) {
      const A = this.wingA,
        lam = wing.taper;
      const KA = 1 / A - 1 / (1 + Math.pow(A, 1.7));
      const Kl = (10 - 3 * lam) / 7;
      const bw = 2 * (Math.abs(wing.rootLE[1]) + wing.span);
      const lH = wing.ac[0] - ht.ac[0];
      const hH = wing.ac[2] - ht.ac[2]; // tail above the wing chord plane → positive (z down)
      const KH = (1 - Math.abs(hH / bw)) / Math.cbrt((2 * lH) / bw);
      const cosC4 = Math.cos(Math.atan(wing.tanAt(0.25)));
      de = 4.44 * Math.pow(KA * Kl * KH * Math.sqrt(cosC4), 1.19);
    }
    this.dEdA0 = de;
    // DATCOM sidewash: 1 + dσ/dβ = 0.724 + 3.06 (S_v/S)/(1 + cos Λc/4) + 0.4 z_w/d + 0.009 A
    const finArea = this.panels.filter((p) => p.kind === 'vtail').reduce((a, p) => a + p.area, 0);
    const cosC4 = Math.cos(Math.atan(wing.tanAt(0.25)));
    const xw = wing.rootLE[0] - wing.cr / 2;
    const dF = Math.max(this.fus.maxHeight, 0.5);
    const zw = clamp((wing.rootLE[2] - this.fus.zc(xw)) / dF, -0.5, 0.5);
    this.sidewash = 0.724 + (3.06 * (finArea / ref.S)) / (1 + cosC4) + 0.4 * zw + 0.009 * wing.aspect;
    this.buildStrips();
    this.body = this.bodyProps();
  }

  private buildStrips(): void {
    const st = this.st;
    const S = this.ref.S;
    const wingExp = exposedArea(this.wing, this.fus);
    // wing–body carry-over: F = 1.07(1 + d/b)², with S_exp/S·F ≤ 0.98 (Raymer)
    const xw = this.wing.rootLE[0] - this.wing.cr / 2;
    const d = 2 * this.fus.halfWidth(xw);
    const bw = 2 * (Math.abs(this.wing.rootLE[1]) + this.wing.span);
    const F = Math.min(1.07 * (1 + d / bw) ** 2, (st.carryCap * S) / Math.max(wingExp, 1e-6));
    const N = 12;
    for (const pn of this.panels) {
      const role: Strip['role'] =
        pn.kind === 'wing' ? 'wing' : pn.kind === 'lex' ? 'lex' : pn.kind === 'htail' ? 'htail' : pn.kind === 'canard' ? 'canard' : pn.kind === 'levcon' ? 'levcon' : 'fin';
      const sweepC4 = Math.atan(pn.tanAt(0.25));
      for (const side of pn.n === 2 ? ([1, -1] as const) : ([Math.sign(pn.rootLE[1]) >= 0 ? 1 : -1] as (1 | -1)[])) {
        for (let i = 0; i < N; i++) {
          const s0 = (i / N) * pn.span,
            s1 = ((i + 1) / N) * pn.span;
          const sm = 0.5 * (s0 + s1);
          const c = pn.chord(sm);
          const xLE = pn.xLE(sm);
          const y = pn.yAt(sm) * side;
          const z = pn.zAt(sm);
          // skip strips buried in the fuselage (horizontal surfaces)
          if (!pn.vertical && Math.abs(y) < this.fus.halfWidth(xLE - c / 2) * 0.98 && pn.kind !== 'lex') continue;
          const area = c * (s1 - s0);
          // span direction e_s and unit normal n = x × e_s (positive incidence → force −n)
          let n: V3;
          if (pn.vertical) {
            // fin: span up (−z) and outboard by the cant; ventral fins span downward
            const down = pn.kind === 'ventral' ? 1 : -1;
            const es: V3 = [0, side * Math.sin(pn.gamma), down * Math.cos(pn.gamma)];
            // n = x × e_s, oriented to point to +y
            n = [0, -es[2], es[1]];
            if (n[1] < 0) n = [0, -n[1], -n[2]];
          } else {
            const es: V3 = [0, side * Math.cos(pn.gamma), -Math.sin(pn.gamma)];
            n = [0, -es[2], es[1]]; // x × e_s
            if (n[2] < 0) n = [0, -n[1], -n[2]]; // pointing down
          }
          const ctrls: ControlRef[] = [];
          const frac = sm / pn.span;
          for (const k of pn.controls) {
            const sided = /_(L|R)$/.test(k.effector);
            const sideOk = !sided || (k.side === 'R' && side > 0) || (k.side === 'L' && side < 0);
            if (!sideOk || frac < k.span[0] || frac > k.span[1]) continue;
            const grp = groupOf(k.effector);
            // flap effectiveness τ (DATCOM thin-airfoil): θ_f = acos(2 cf/c − 1), τ = 1 − (θ_f − sin θ_f)/π
            const cf = Math.min(k.chord, 1);
            const th = Math.acos(clamp(2 * cf - 1, -1, 1));
            const tau = k.edge === 'all' ? 1 : k.edge === 'te' ? (1 - (th - Math.sin(th)) / Math.PI) * st.flapEff : 1;
            ctrls.push({ v: `${grp}_s`, sign: 1, edge: k.edge, tau });
            if (sided && k.edge !== 'le') ctrls.push({ v: `${grp}_d`, sign: side, edge: k.edge, tau });
          }
          const isWing = role === 'wing';
          const kv =
            role === 'lex'
              ? Math.PI
              : role === 'canard' || role === 'levcon'
                ? 0.5 * Math.PI * smooth(45 * DEG, 60 * DEG, Math.atan(pn.tanLE))
                : isWing
                  ? st.leSharpness
                  : 0;
          const tipDrop = isWing ? st.tipStall_deg * frac : 0;
          const onset = (role === 'wing' ? st.stallOnset_deg - tipDrop : role === 'lex' ? st.stallOnset_deg + 12 : st.tailStall_deg) * DEG;
          const full = (role === 'wing' || role === 'lex' ? st.stallFull_deg : st.tailStall_deg + 18) * DEG;
          this.strips.push({
            panel: pn,
            kind: pn.kind,
            side,
            pos: [xLE - 0.25 * c, y, z],
            xLE,
            chord: c,
            area,
            n,
            kCarry: isWing ? F : 1,
            kv, // wing: LE-sharpness share of the Polhamus constant, scaled with the panel slope in evaluate()
            stallOnset: onset,
            stallFull: Math.max(full, onset + 5 * DEG),
            cnMax: st.cnMax,
            sweepC4,
            controls: ctrls,
            eta: frac,
            role,
          });
        }
      }
    }
  }

  private bodyProps() {
    const f = this.fus;
    // crossflow areas outside the wing root chord (the wing–body strip/carry-over covers the rest)
    const xRootLE = this.wing.rootLE[0],
      xRootTE = this.wing.rootLE[0] - this.wing.cr;
    // strakes (LEX) keep their strips inside the fuselage outline (their vortex lift acts there); that planform
    // is removed from the body crossflow so it is not counted twice once the flow separates
    const lex = this.panels.filter((p) => !p.vertical && p.kind === 'lex');
    const lexInside = (x: number) => {
      const hw = f.halfWidth(x);
      let w = 0;
      for (const p of lex) {
        const M = 40;
        for (let i = 0; i < M; i++) {
          const sp = ((i + 0.5) / M) * p.span;
          const xle = p.xLE(sp);
          if (x > xle || x < xle - p.chord(sp) || p.yAt(sp) >= hw) continue;
          w += (p.span / M) * Math.cos(p.gamma) * p.n;
        }
      }
      return w;
    };
    const N = 200;
    const NS = 40; // crossflow segments (local velocity per segment → rotary damping); never straddle zones
    const segs: StripModel['body']['segs'] = [];
    let cur: (typeof segs)[number] | null = null,
      cnt = 0;
    let fa = 0,
      fx = 0,
      ca = 0,
      cx = 0,
      aa = 0,
      ax = 0,
      sa = 0,
      sx = 0,
      sz = 0;
    for (let i = 0; i < N; i++) {
      const x = f.xNose - ((i + 0.5) / N) * f.length;
      const dx = f.length / N;
      const w = Math.max(2 * f.halfWidth(x) - lexInside(x), 0);
      const h = Math.sqrt(f.area(x) * 4 / Math.PI / Math.max(2 * f.halfWidth(x), 1e-6)) || 0; // equivalent height
      const zone = x > xRootLE ? 'fore' : x < xRootTE ? 'aft' : 'center';
      if (zone === 'fore') {
        fa += w * dx;
        fx += w * x * dx;
      } else if (zone === 'aft') {
        aa += w * dx;
        ax += w * x * dx;
      } else {
        ca += w * dx;
        cx += w * x * dx;
      }
      sa += h * dx;
      sx += h * x * dx;
      sz += h * f.zc(x) * dx;
      if (!cur || cur.zone !== zone || cnt >= N / NS) {
        cur = { x: 0, z: 0, aw: 0, ah: 0, zone };
        segs.push(cur);
        cnt = 0;
      }
      cnt++;
      cur.x += (x - cur.x) / cnt;
      cur.z += (f.zc(x) - cur.z) / cnt;
      cur.aw += w * dx;
      cur.ah += h * dx;
    }
    return {
      volume: f.volume,
      segs,
      fore: { area: fa, x: fa > 0 ? fx / fa : xRootLE },
      aft: { area: aa, x: aa > 0 ? ax / aa : xRootTE },
      center: { area: ca, x: ca > 0 ? cx / ca : 0.5 * (xRootLE + xRootTE) },
      // body cross-section where the potential side force builds up (≈ half the maximum section)
      s0: 0.5 * Math.max(...Array.from({ length: 50 }, (_, i) => f.area(f.xNose - (i / 49) * f.length))),
      side: { area: sa, x: sx / sa, z: sz / sa },
    };
  }

  /** Panel lift-curve slope (per rad) at Mach, cached. */
  private slope(pn: Panel, mach: number): number {
    const k = `${pn.id}:${mach.toFixed(4)}`;
    let v = this.slopeCache.get(k);
    if (v === undefined) {
      v = liftSlope(pn.vertical ? pn.aspect * this.st.finEndPlate : pn.aspect, pn.tanAt(0.5), mach);
      this.slopeCache.set(k, v);
    }
    return v;
  }

  /** Wing normal-force coefficient (per its own exposed area, 2-D strip sense) — for downwash scaling. */
  private wingCN(alpha: number, mach: number): number {
    const kp = this.slope(this.wing, mach);
    const w = 1 - smooth(this.st.stallOnset_deg * DEG, this.st.stallFull_deg * DEG, Math.abs(alpha));
    return w * kp * Math.sin(alpha) * Math.cos(alpha) + (1 - w) * this.st.cnMax * Math.sign(alpha) * Math.pow(Math.abs(Math.sin(alpha)), this.st.sepExp);
  }

  /** Downwash angle at the aft tail (rad): DATCOM gradient × wing-lift ratio, reduced supersonically. */
  downwash(alpha: number, mach: number): number {
    // ε = dε/dα(DATCOM, low speed) × wing normal force / low-speed lift slope (scales with CLα(M), falls post-stall)
    const kp0 = this.slope(this.wing, 0.2);
    const sup = 1 - 0.6 * smooth(0.95, 1.6, mach);
    return (this.dEdA0 * this.wingCN(alpha, mach) * sup) / kp0;
  }

  /**
   * Force and moment coefficients (body axes, about the reference point) at a flight point.
   * Zero-lift drag is NOT included (see drag.ts).
   */
  /**
   * Reversed-flow (α ≈ 180°) aerodynamic centre, aft of the reference point in c̄. The trailing edges lead, so each
   * horizontal surface acts at its own three-quarter chord, and the tail no longer sits in the wing's downwash
   * (plain area weighting); the fuselage's Munk couple, destabilising either way round, adds its equivalent shift
   * for the normal-force slope `cnSlope` (per rad) the flat-plate model uses there.
   */
  reversedFlowCentre(cnSlope: number): number {
    const { S, cbar, ref } = this.ref;
    let w = 0,
      wx = 0;
    for (const s of this.strips) {
      if (s.role === 'fin') continue;
      const a = s.area * Math.abs(s.n[2]);
      w += a;
      wx += a * (ref[0] - (s.xLE - 0.75 * s.chord));
    }
    const munk = (2 * this.st.bodyMunk * this.body.volume) / S;
    return wx / Math.max(w, 1e-9) / cbar + munk / (cbar * Math.max(cnSlope, 0.1));
  }

  evaluate(fp: FlightPoint, opts: { body?: boolean; only?: (s: Strip) => boolean } = {}): Coeffs {
    const { S, b, cbar, ref } = this.ref;
    const st = this.st;
    const M = fp.mach;
    const ca = Math.cos(fp.alpha),
      sa = Math.sin(fp.alpha),
      cb = Math.cos(fp.beta),
      sb = Math.sin(fp.beta);
    // body velocity direction (V = 1) and rotation (dimensionless: ω·L/V with L = b/2 or c̄/2)
    const vb: V3 = [ca * cb, sb, sa * cb];
    // fins see the sideslip amplified by the fuselage sidewash (DATCOM 1 + dσ/dβ)
    const vbFin: V3 = [ca * cb, sb * this.sidewash, sa * cb];
    const om: V3 = [(2 * fp.phat) / b, (2 * fp.qhat) / cbar, (2 * fp.rhat) / b];
    let eps = this.downwash(fp.alpha, M);
    if (fp.adotHat) {
      // downwash at the tail lags the wing by l_h/V: Δε = −dε/dα·α̇·l_h/V = −dε/dα·2(l_h/c̄)·α̇̂
      const h = 0.5 * DEG;
      const dEps = (this.downwash(fp.alpha + h, M) - this.downwash(fp.alpha - h, M)) / (2 * h);
      const ht = this.panels.find((p) => p.kind === 'htail');
      if (ht) eps -= dEps * 2 * ((this.wing.ac[0] - ht.ac[0]) / cbar) * fp.adotHat;
    }
    const cpFrac = 0.25 + 0.2 * smooth(st.cpShiftMach - 0.2, st.cpShiftMach + 0.25, M);
    // suction is lost for supersonic leading edges
    let F: V3 = [0, 0, 0];
    let Mo: V3 = [0, 0, 0];
    const lefDefl = (fp.defl['lef_s'] ?? 0) * DEG;
    for (const s of this.strips) {
      if (opts.only && !opts.only(s)) continue;
      const r: V3 = [s.pos[0] - ref[0], s.pos[1] - ref[1], s.pos[2] - ref[2]];
      // local velocity = V_b + ω × r
      const v0 = s.role === 'fin' ? vbFin : vb;
      const vl: V3 = [v0[0] + om[1] * r[2] - om[2] * r[1], v0[1] + om[2] * r[0] - om[0] * r[2], v0[2] + om[0] * r[1] - om[1] * r[0]];
      const V = Math.hypot(vl[0], vl[1], vl[2]);
      let ai = Math.asin(clamp((vl[0] * s.n[0] + vl[1] * s.n[1] + vl[2] * s.n[2]) / V, -1, 1));
      // when the flow comes from behind the strip (|α| > 90°), asin folds: use the full angle in the x–n plane
      const vt = vl[0];
      if (vt < 0) ai = Math.sign(ai || 1) * Math.PI - ai;
      let q = V * V;
      if (s.role === 'htail') {
        ai -= eps * Math.abs(s.n[2]);
        // in the wing wake at moderate/high α; at α → 90° every surface faces the free stream again
        const [e0, a0, a1, e1] = st.htEta;
        const aa = Math.abs(fp.alpha);
        q *= e0 + (e1 - e0) * smooth(a0 * DEG, a1 * DEG, aa) * (1 - 0.8 * smooth(65 * DEG, 90 * DEG, aa));
      } else if (s.role === 'fin') {
        const [a0, a1, e1] = st.vtBlanket;
        q *= 1 - (1 - e1) * smooth(a0 * DEG, a1 * DEG, Math.abs(fp.alpha));
      } else if (s.role === 'canard') {
        // Subsonically close-coupled canard downwash cancels part of wing lift (canardEff); supersonically
        // Mach-cone isolation restores direct canard pitch/lift effectiveness.
        q *= st.canardEff + (1 - st.canardEff) * smooth(0.95, 1.25, M);
      }
      // control deflections
      // LE devices act through the wing's stall schedule (lefDefl below), not as an incidence change
      let dAll = 0,
        dTe = 0;
      for (const c of s.controls) {
        const d = (fp.defl[c.v] ?? 0) * c.sign * DEG;
        if (c.edge === 'all') dAll += d;
        else if (c.edge === 'te') dTe += c.tau * 25 * DEG * Math.tanh(d / (25 * DEG));
      }
      // sign conventions: horizontal TE down → +incidence; fins TE left → −incidence (n points right);
      // LE devices (LE down) reduce incidence of all-moving LE surfaces (LEVCON)
      const vertical = s.panel.vertical;
      const sgn = vertical ? -1 : s.role === 'levcon' ? -1 : 1;
      const aAll = ai + sgn * dAll;
      const aTot = aAll + sgn * dTe;
      // lift curve
      const kp = this.slope(s.panel, M) * s.kCarry;
      const kv = s.role === 'wing' ? s.kv * Math.max(kp - (kp * kp) / (Math.PI * this.wingA), 0) / Math.cos(Math.atan(s.panel.tanLE)) : s.kv;
      const lefOn = s.role === 'wing' && s.controls.some((c) => c.edge === 'le') ? lefDefl : 0;
      const machStall = 1 - 0.25 * smooth(0.6, 0.95, M) + 0.1 * smooth(1.1, 1.6, M);
      const on = (s.stallOnset + st.lefStall * lefOn) * machStall;
      const full = Math.max(s.stallFull * machStall, on + 5 * DEG);
      // camber (zero-lift angle) on the wing
      const a0 = s.role === 'wing' ? st.alpha0_deg * DEG : 0;
      const wingLike = s.role === 'wing' || s.role === 'lex';
      const att = (a: number) => {
        const ae = a - a0 * Math.cos(a);
        return kp * Math.sin(ae) * Math.cos(ae) + kv * Math.sin(ae) * Math.abs(Math.sin(ae));
      };
      const cn = (a: number) => {
        if (!wingLike) {
          // low-aspect-ratio tails/canards/fins: linear to ≈ 20–25°, then a monotone knee to the flat-plate level
          // (never reverses): CN = cnMax·x/(1 + |x|⁴)^¼ with x = (kp/cnMax)·sin α
          const x = (kp / st.tailCnMax) * Math.sin(a);
          return (st.tailCnMax * x) / Math.pow(1 + x ** 4, 0.25);
        }
        const w = 1 - smooth(on, full, Math.abs(a));
        const sep = s.cnMax * Math.sign(Math.sin(a)) * Math.pow(Math.abs(Math.sin(a)), st.sepExp) * (1 + st.sepBump * Math.sin(2 * Math.min(Math.abs(a), Math.PI / 2)));
        return w * att(a) + (1 - w) * sep;
      };
      // centre of pressure moves from the quarter chord (attached; aft supersonically) to mid-chord (separated);
      // slender strakes/LEVCONs (vortex lift, slender-body loading) act at mid-chord, i.e. at their area centroid
      const wSep = wingLike ? smooth(on, full, Math.abs(aAll)) : smooth(st.tailStall_deg * DEG, (st.tailStall_deg + 20) * DEG, Math.abs(aAll));
      const cp0 = s.role === 'lex' || s.role === 'levcon' ? Math.max(cpFrac, 0.5) : cpFrac;
      const cpStrip = cp0 + (0.5 - cp0) * wSep;
      // sweep effect in sideslip (attached flow only): the windward panel loads up
      const kSweep = vertical ? 1 : 1 + st.sweepDihedral * 2 * Math.tan(s.sweepC4) * Math.sin(fp.beta) * s.side * (1 - wSep);
      const cnA = cn(aAll) * kSweep;
      // trailing-edge flap increment: attached-flow camber change, reduced (never reversed) in separated flow
      let cnT = cnA;
      if (dTe !== 0) {
        const incAtt = wingLike ? att(aTot) - att(aAll) : cn(aTot) - cn(aAll);
        cnT = cnA + kSweep * ((1 - wSep) * incAtt + wSep * 0.3 * kp * (aTot - aAll) * Math.abs(Math.cos(aAll)));
      }
      // leading-edge suction (forward along the chord), lost with incidence and for supersonic LEs
      const A = s.role === 'wing' ? this.wingA : s.panel.aspect;
      const supLE = M * Math.cos(Math.atan(s.panel.tanLE));
      const sF = st.suction * (1 - smooth(st.suctionLoss_deg[0] * DEG, (st.suctionLoss_deg[1] + 0.5 * lefOn / DEG) * DEG, Math.abs(aTot))) * (1 - smooth(0.85, 1.05, supLE));
      const eta = Math.max(0, 1 - kp / (Math.PI * A)) * sF;
      const ct = (s.role === 'lex' ? 0 : eta * kp * Math.sin(aTot) ** 2) * (1 - smooth(on, full, Math.abs(aTot)));
      // forces (coefficients on S): normal −cn·n (α part at the CP, flap increment at mid-chord), suction +ct·x;
      // a deflected surface's normal force is tilted aft by the deflection (drag ∝ |cn·sin δ|)
      const k = (q * s.area) / S;
      const cAll = Math.cos(dAll),
        cTe = Math.cos(dTe);
      const fa = -cnA * k * cAll,
        ft = -(cnT - cnA) * k * cTe;
      const fx = ct * k - Math.abs(cnA * k * Math.sin(dAll)) - Math.abs((cnT - cnA) * k * Math.sin(dTe));
      const xcp = s.xLE - cpStrip * s.chord - ref[0];
      const xfl = s.xLE - 0.55 * s.chord - ref[0];
      const fv: V3 = [fx + (fa + ft) * s.n[0], (fa + ft) * s.n[1], (fa + ft) * s.n[2]];
      F = [F[0] + fv[0], F[1] + fv[1], F[2] + fv[2]];
      // moments: r × f for each part
      const add = (rx: number, f0: number, f1: number, f2: number) => {
        Mo = [Mo[0] + (r[1] * f2 - r[2] * f1), Mo[1] + (r[2] * f0 - rx * f2), Mo[2] + (rx * f1 - r[1] * f0)];
      };
      add(xcp, fa * s.n[0] + fx, fa * s.n[1], fa * s.n[2]);
      add(xfl, ft * s.n[0], ft * s.n[1], ft * s.n[2]);
    }
    if (opts.body !== false && !opts.only) {
      // fuselage: Munk couple (destabilizing in pitch and yaw) + crossflow normal/side force fore and aft of the wing
      const bp = this.body;
      const munk = (2 * st.bodyMunk * bp.volume) / S;
      Mo = [Mo[0], Mo[1] + munk * sa * ca * cb * cb, Mo[2] - munk * sb * cb];
      // the section between the wing roots joins the crossflow once the wing–body flow separates
      const wC = smooth(st.stallOnset_deg * DEG, st.stallFull_deg * DEG, Math.abs(fp.alpha));
      // viscous crossflow per segment with its LOCAL velocity V_b + ω × r (Allen–Perkins): normal force on the
      // planform width, side force on the side area; the rotation terms are the fuselage's rotary damping
      for (const sg of bp.segs) {
        const rx = sg.x - ref[0],
          rz = sg.z - ref[2];
        const vly = vb[1] + om[2] * rx - om[0] * rz,
          vlz = vb[2] - om[1] * rx;
        const vcl = Math.hypot(vly, vlz);
        const fz = (-st.bodyCdc * sg.aw * (sg.zone === 'center' ? wC : 1) * vcl * vlz) / S;
        const fyV = (-st.bodyCdc * 0.8 * sg.ah * vcl * vly) / S;
        F = [F[0], F[1] + fyV, F[2] + fz];
        Mo = [Mo[0] - rz * fyV, Mo[1] - rx * fz, Mo[2] + rx * fyV];
      }
      // potential side force (DATCOM −2·K_i·S_0/S; K_i = 3 incl. strake/chine and wing–body interference, fitted
      // on the F-16 back-test). Its yawing moment is already the Munk couple above, so it is applied at the
      // reference point (no extra moment).
      const fyP = -(2 * 3 * bp.s0 * sb * cb) / S;
      F = [F[0], F[1] + fyP, F[2]];
      // wing zero-lift moment (camber, twist), fades with separation
      const w0 = 1 - smooth(st.stallOnset_deg * DEG, st.stallFull_deg * DEG, Math.abs(fp.alpha));
      Mo = [Mo[0], Mo[1] + st.cm0 * cbar * w0, Mo[2]];
    }
    return { CX: F[0], CY: F[1], CZ: F[2], Cl: Mo[0] / b, Cm: Mo[1] / cbar, Cn: Mo[2] / b };
  }
}

/** Control group name of an effector id: strip the side suffix (stab_L → stab). */
export const groupOf = (eff: string) => eff.replace(/_(L|R)$/, '');
