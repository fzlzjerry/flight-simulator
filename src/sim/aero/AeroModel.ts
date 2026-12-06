/**
 * Data-driven aerodynamic coefficient build-up.
 *
 * Each coefficient is a sum of terms; each term = scale × table(args) × Π multipliers.
 * Force coefficients may be given in body axes (CX, CY, CZ) and/or wind axes (CD, CL, CYw);
 * wind-axis terms are rotated into body axes. Moment coefficients (Cl, Cm, Cn) are body-axis about the
 * aero reference point and may reference the already-evaluated force coefficients (CX CY CZ CL CD CN).
 * Outside the data's α/β range the coefficients blend smoothly into a ±180° flat-plate model.
 */
import { Table } from '../table';
import type { AeroData, TermData } from '../data/schema';
import { DEG, RAD, smoothstep } from '../units';

/** Fixed state variables available to every aircraft (in addition to aero inputs declared in data). */
export const STATE_VARS = [
  'alpha_deg',
  'beta_deg',
  'absbeta_deg',
  'mach',
  'alt_m',
  'qbar',
  'phat',
  'qhat',
  'rhat',
  'adot_hat',
  'hagl_b',
  'gear',
] as const;
export const COEF_VARS = ['CX', 'CY', 'CZ', 'CL', 'CD', 'CN'] as const;
const RATE_VARS = new Set(['phat', 'qhat', 'rhat', 'adot_hat']);

type Mul =
  | { kind: 'var'; idx: number; scale: number; offset: number }
  | { kind: 'table'; table: Table; args: Int32Array }
  | { kind: 'knob'; name: string };

interface CompiledTerm {
  id: string;
  table: Table | null;
  args: Int32Array;
  constant: number;
  scale: number;
  muls: Mul[];
  rate: boolean;
  /** last evaluated value (for debug breakdowns) */
  value: number;
}

export interface AeroCoefficients {
  CX: number;
  CY: number;
  CZ: number;
  Cl: number;
  Cm: number;
  Cn: number;
  /** derived wind/stability-axis values */
  CL: number;
  CD: number;
  CYw: number;
  /** part of body force coefficients due to rate (damping) terms */
  rateCX: number;
  rateCY: number;
  rateCZ: number;
  /** blend weight of tabulated data (1 = data only, 0 = flat plate only) */
  dataWeight: number;
}

export const newCoefficients = (): AeroCoefficients => ({
  CX: 0,
  CY: 0,
  CZ: 0,
  Cl: 0,
  Cm: 0,
  Cn: 0,
  CL: 0,
  CD: 0,
  CYw: 0,
  rateCX: 0,
  rateCY: 0,
  rateCZ: 0,
  dataWeight: 1,
});

export class AeroModel {
  readonly vars: Float64Array;
  readonly varIndex = new Map<string, number>();
  readonly knobs: Record<string, number>;
  readonly ref: { S: number; b: number; cbar: number };
  readonly terms: Record<string, CompiledTerm[]> = {};
  readonly inputNames: string[];
  private readonly hiA: AeroData['highAlpha'];
  private readonly coefIdx: Record<(typeof COEF_VARS)[number], number>;
  private readonly iAlpha: number;
  private readonly iBeta: number;
  private readonly iAbsBeta: number;
  private readonly iP: number;
  private readonly iQ: number;
  private readonly iR: number;
  freeAir = false;
  private readonly groundHeight: number;
  private readonly inputValues: Float64Array;
  private readonly controlled = newCoefficients();
  private readonly neutral = newCoefficients();

  constructor(data: AeroData) {
    this.ref = { S: data.ref.S_m2, b: data.ref.b_m, cbar: data.ref.cbar_m };
    this.knobs = { ...(data.knobs ?? {}) };
    this.hiA = data.highAlpha;
    this.inputNames = Object.keys(data.inputs);
    const names = [...STATE_VARS, ...this.inputNames, ...COEF_VARS];
    names.forEach((n, i) => {
      if (this.varIndex.has(n)) throw new Error(`Aero: duplicate variable name '${n}'`);
      this.varIndex.set(n, i);
    });
    this.vars = new Float64Array(names.length);
    this.inputValues = new Float64Array(this.inputNames.length);
    this.groundHeight = this.index('hagl_b');
    this.vars[this.groundHeight] = Infinity;
    this.coefIdx = Object.fromEntries(COEF_VARS.map((c) => [c, this.varIndex.get(c)!])) as AeroModel['coefIdx'];
    this.iAlpha = this.varIndex.get('alpha_deg')!;
    this.iBeta = this.varIndex.get('beta_deg')!;
    this.iAbsBeta = this.varIndex.get('absbeta_deg')!;
    this.iP = this.varIndex.get('phat')!;
    this.iQ = this.varIndex.get('qhat')!;
    this.iR = this.varIndex.get('rhat')!;

    const tables = new Map<string, { table: Table; args: Int32Array }>();
    const getTable = (id: string) => {
      let t = tables.get(id);
      if (!t) {
        const td = data.tables[id];
        if (!td) throw new Error(`Aero: unknown table '${id}'`);
        if (td.args.length !== td.bp.length) throw new Error(`Aero: table '${id}' args/bp dimension mismatch`);
        const args = Int32Array.from(td.args.map((a) => this.idx(a, `table ${id}`)));
        t = { table: new Table(td.bp, td.data, td.extrapolate), args };
        tables.set(id, t);
      }
      return t;
    };

    for (const [coef, list] of Object.entries(data.build)) {
      this.terms[coef] = (list as TermData[]).map((term, k) => {
        const t = term.table ? getTable(term.table) : null;
        const muls: Mul[] = (term.mul ?? []).map((m) => {
          if (typeof m === 'string') {
            if (m.startsWith('knob:')) return { kind: 'knob', name: m.slice(5) } as Mul;
            return { kind: 'var', idx: this.idx(m, `term ${coef}[${k}]`), scale: 1, offset: 0 } as Mul;
          }
          if ('var' in m) return { kind: 'var', idx: this.idx(m.var, `term ${coef}[${k}]`), scale: m.scale ?? 1, offset: m.offset ?? 0 } as Mul;
          const tt = getTable(m.table);
          return { kind: 'table', table: tt.table, args: tt.args } as Mul;
        });
        const rate =
          term.kind === 'rate' ||
          (term.mul ?? []).some((m) => (typeof m === 'string' && RATE_VARS.has(m)) || (typeof m === 'object' && 'var' in m && RATE_VARS.has(m.var)));
        return {
          id: term.id ?? `${coef}.${term.table ?? 'const'}.${k}`,
          table: t ? t.table : null,
          args: t ? t.args : new Int32Array(0),
          constant: term.constant ?? (t ? 0 : 1),
          scale: term.scale ?? 1,
          muls,
          rate,
          value: 0,
        };
      });
    }
  }

  private idx(name: string, ctx: string): number {
    const i = this.varIndex.get(name);
    if (i === undefined) throw new Error(`Aero: unknown variable '${name}' in ${ctx}`);
    return i;
  }

  /** Index of a variable (for fast per-step writes). */
  index(name: string): number {
    return this.idx(name, 'index()');
  }

  private evalTerm(t: CompiledTerm): number {
    const v = this.vars;
    let val: number;
    if (t.table) {
      const a = t.args;
      switch (a.length) {
        case 1:
          val = t.table.lookup1(v[a[0]]);
          break;
        case 2:
          val = t.table.lookup2(v[a[0]], v[a[1]]);
          break;
        case 3:
          val = t.table.lookup3(v[a[0]], v[a[1]], v[a[2]]);
          break;
        default: {
          const args = new Array<number>(a.length);
          for (let i = 0; i < a.length; i++) args[i] = v[a[i]];
          val = t.table.lookup(args);
        }
      }
      val += t.constant;
    } else {
      val = t.constant;
    }
    val *= t.scale;
    for (let i = 0; i < t.muls.length && val !== 0; i++) {
      const m = t.muls[i];
      if (m.kind === 'var') val *= v[m.idx] * m.scale + m.offset;
      else if (m.kind === 'table') {
        const a = m.args;
        // four or more dimensions through the general lookup (lookup3 read only the first three)
        val *= a.length === 1 ? m.table.lookup1(v[a[0]]) : a.length === 2 ? m.table.lookup2(v[a[0]], v[a[1]]) : a.length === 3 ? m.table.lookup3(v[a[0]], v[a[1]], v[a[2]]) : m.table.lookup(a.map((i) => v[i]));
      } else val *= this.knobs[m.name] ?? 1;
    }
    t.value = val;
    return val;
  }

  private sum(coef: string, rateOut?: { r: number }): number {
    const list = this.terms[coef];
    if (!list) return 0;
    let s = 0;
    let r = 0;
    for (const t of list) {
      const v = this.evalTerm(t);
      s += v;
      if (t.rate) r += v;
    }
    if (rateOut) rateOut.r = r;
    return s;
  }

  /**
   * Evaluate all coefficients. Caller must have written the state variables (alpha_deg, beta_deg, mach,
   * qbar, hats…) and the aero inputs into `vars` beforehand. `alpha`/`beta` are the TRUE angles (rad),
   * which may lie outside the table range; table lookups use clamped values.
   */
  evaluate(alpha: number, beta: number, out: AeroCoefficients, options?: { freeAir?: boolean }): AeroCoefficients {
    const hi = this.hiA, b = beta * RAD;
    const bc = Math.max(hi.validBeta_deg[0], Math.min(hi.validBeta_deg[1], b));
    if (bc !== b && Math.abs(Math.cos(beta)) > 1e-8) {
      const start = STATE_VARS.length;
      this.evaluateBody(alpha, bc * DEG, this.controlled);
      this.inputValues.set(this.vars.subarray(start, start + this.inputValues.length));
      this.vars.fill(0, start, start + this.inputValues.length);
      this.evaluateBody(alpha, bc * DEG, this.neutral);
      this.vars.set(this.inputValues, start);
      this.evaluateBody(alpha, beta, out);
      const retained = smoothstep(0, hi.blend_deg, Math.abs(b - bc)) * Math.cos(beta) ** 2;
      for (const key of ['CX', 'CY', 'CZ', 'Cl', 'Cm', 'Cn'] as const) out[key] += retained * (this.controlled[key] - this.neutral[key]);
    } else this.evaluateBody(alpha, beta, out);
    const ca = Math.cos(alpha), sa = Math.sin(alpha), cb = Math.cos(beta), sb = Math.sin(beta);
    const cl = -out.CZ * ca + out.CX * sa;
    const h = this.vars[this.groundHeight];
    if (!(options?.freeAir ?? this.freeAir) && h < 1.2 && h >= 0) {
      const ge = (1 - smoothstep(0, 1.2, h)) * out.dataWeight / (1 + (16 * h) ** 2);
      const ar = this.ref.b ** 2 / this.ref.S;
      const drag = Math.max(0, -out.CX * ca * cb - out.CY * sb - out.CZ * sa * cb);
      const recovered = ge * Math.min(0.7 * cl ** 2 / (Math.PI * ar), 0.65 * drag);
      const lift = ge * 0.08 * cl;
      out.CX += recovered * ca * cb + lift * sa;
      out.CY += recovered * sb;
      out.CZ += recovered * sa * cb - lift * ca;
    }
    out.CL = -out.CZ * ca + out.CX * sa;
    out.CD = -out.CX * ca * cb - out.CY * sb - out.CZ * sa * cb;
    out.CYw = -out.CX * ca * sb + out.CY * cb - out.CZ * sa * sb;
    return out;
  }

  private evaluateBody(alpha: number, beta: number, out: AeroCoefficients): AeroCoefficients {
    const v = this.vars;
    const hi = this.hiA;
    const aDeg = alpha * RAD;
    const bDeg = beta * RAD;
    // blend weight: 1 inside data range, smooth → 0 over blend_deg outside
    const [a0, a1] = hi.validAlpha_deg;
    const [b0, b1] = hi.validBeta_deg;
    const bw = hi.blend_deg;
    const wa = aDeg < a0 ? 1 - smoothstep(0, bw, a0 - aDeg) : aDeg > a1 ? 1 - smoothstep(0, bw, aDeg - a1) : 1;
    const wb = bDeg < b0 ? 1 - smoothstep(0, bw, b0 - bDeg) : bDeg > b1 ? 1 - smoothstep(0, bw, bDeg - b1) : 1;
    const w = wa * wb;

    let CX = 0,
      CY = 0,
      CZ = 0,
      Cl = 0,
      Cm = 0,
      Cn = 0,
      rX = 0,
      rY = 0,
      rZ = 0;
    const ca = Math.cos(alpha),
      sa = Math.sin(alpha),
      cb = Math.cos(beta),
      sb = Math.sin(beta);

    if (w > 0) {
      // table lookups use clamped angles
      v[this.iAlpha] = Math.min(Math.max(aDeg, a0), a1);
      v[this.iBeta] = Math.min(Math.max(bDeg, b0), b1);
      v[this.iAbsBeta] = Math.min(Math.abs(bDeg), Math.max(Math.abs(b0), Math.abs(b1)));
      const ro = { r: 0 };
      CX = this.sum('CX', ro);
      rX = ro.r;
      CY = this.sum('CY', ro);
      rY = ro.r;
      CZ = this.sum('CZ', ro);
      rZ = ro.r;
      // wind-axis terms (use clamped angles for the rotation too, consistent with the tables)
      const ac = Math.min(Math.max(alpha, a0 * DEG), a1 * DEG);
      const bc = Math.min(Math.max(beta, b0 * DEG), b1 * DEG);
      const cac = Math.cos(ac),
        sac = Math.sin(ac),
        cbc = Math.cos(bc),
        sbc = Math.sin(bc);
      const CDw = this.sum('CD', ro);
      const rD = ro.r;
      const CLw = this.sum('CL', ro);
      const rL = ro.r;
      const CYw = this.sum('CYw', ro);
      const rYw = ro.r;
      CX += -CDw * cac * cbc - CYw * cac * sbc + CLw * sac;
      CY += -CDw * sbc + CYw * cbc;
      CZ += -CDw * sac * cbc - CYw * sac * sbc - CLw * cac;
      rX += -rD * cac * cbc - rYw * cac * sbc + rL * sac;
      rY += -rD * sbc + rYw * cbc;
      rZ += -rD * sac * cbc - rYw * sac * sbc - rL * cac;
      // expose force coefficients to moment terms
      v[this.coefIdx.CX] = CX;
      v[this.coefIdx.CY] = CY;
      v[this.coefIdx.CZ] = CZ;
      v[this.coefIdx.CL] = -CZ * cac + CX * sac;
      v[this.coefIdx.CD] = -CX * cac * cbc - CY * sbc - CZ * sac * cbc;
      v[this.coefIdx.CN] = -CZ;
      Cl = this.sum('Cl');
      Cm = this.sum('Cm');
      Cn = this.sum('Cn');
      // restore true (unclamped) angles for anyone reading vars afterwards
      v[this.iAlpha] = aDeg;
      v[this.iBeta] = bDeg;
    }

    if (w < 1) {
      const fp = hi.flatPlate;
      // relative wind unit vector in body axes
      const ux = ca * cb,
        uy = sb,
        uz = sa * cb;
      const fx = -fp.CA0 * ux;
      const fy = -fp.CYmax * uy;
      const fz = -fp.CNmax * uz;
      // centre of pressure (x aft of ref, in cbar) moves aft monotonically with the flow incidence η (angle
      // between the relative wind and the body x axis): quarter-chord-like at η = 0, area centroid at 90°, and on
      // to the reversed-flow aerodynamic centre at 180° (the surfaces' ¾ chords; by default the 90° value mirrored)
      // — the reversed-flow pitch/yaw instability that turns a tail-sliding or tumbling airframe nose first again
      const t = Math.min(Math.sqrt(Math.max(1 - ux * ux, 0)), 1);
      const [x0, x90] = fp.xcp_frac_cbar;
      const x180 = fp.xcp_frac_cbar[2] ?? 2 * x90 - x0;
      const xcp = (ux >= 0 ? x0 + (x90 - x0) * t : x90 + (x180 - x90) * (1 - t)) * this.ref.cbar;
      const pm = fz * (xcp / this.ref.cbar);
      const ym = (-fy * xcp) / this.ref.b;
      const ph = v[this.iP],
        qh = v[this.iQ],
        rh = v[this.iR];
      const k = 1 - w;
      CX = w * CX + k * fx;
      CY = w * CY + k * fy;
      CZ = w * CZ + k * fz;
      Cl = w * Cl + k * fp.Clp * ph;
      Cm = w * Cm + k * (pm + fp.Cmq * qh);
      Cn = w * Cn + k * (ym + fp.Cnr * rh);
      rX *= w;
      rY *= w;
      rZ *= w;
    }

    out.CX = CX;
    out.CY = CY;
    out.CZ = CZ;
    out.Cl = Cl;
    out.Cm = Cm;
    out.Cn = Cn;
    out.CL = -CZ * ca + CX * sa;
    out.CD = -CX * ca * cb - CY * sb - CZ * sa * cb;
    out.CYw = -CX * ca * sb + CY * cb - CZ * sa * sb;
    out.rateCX = rX;
    out.rateCY = rY;
    out.rateCZ = rZ;
    out.dataWeight = w;
    return out;
  }

  /** Term-by-term breakdown of the last evaluation (debug panel). */
  breakdown(): Record<string, { id: string; value: number }[]> {
    const r: Record<string, { id: string; value: number }[]> = {};
    for (const [c, list] of Object.entries(this.terms)) r[c] = list.map((t) => ({ id: t.id, value: t.value }));
    return r;
  }
}
