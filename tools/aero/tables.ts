/**
 * Turns the strip model (model.ts) and the drag model (drag.ts) into the data-file `aero` block:
 * aero inputs (effector → symmetric/differential group variables), build terms and gridded tables.
 *
 *   longitudinal  CX/CZ/Cm_basic(α, M)                (clean, β = 0, no rates, controls neutral)
 *                 dCX/dCZ/dCm_<g>(α, δ, M)             nonlinear increments of symmetric pitch effectors
 *                 dCX/dCZ/dCm_<g>s(α, M) · δ           linear increments of other symmetric surfaces (flaps)
 *                 CZq, Cmq (α, M) · q̂ ; CZad, Cmad · α̇̂
 *   drag (wind)   dCD0(M)·knob:cd0Scale + dCD_wave(M)·knob:waveDrag + toe² + speedbrake + gear
 *   lateral       CY/Cl/Cn_beta(α, M) · β_shape(β) ; dC*_<g>d (α, M) · δ_d ; dC*_<v>s (α, M) · δ_v
 *                 CYp, Clp, Cnp (α, M) · p̂ ; CYr, Clr, Cnr (α, M) · r̂
 */
import type { AircraftInput, TableData, TermData } from '../../src/sim/data/schema';
import { StripModel, groupOf, type Coeffs, type EstimatorSettings, type FlightPoint } from './model';
import { dragModel, type DragSettings } from './drag';
import type { PlanformData } from './planform';

const DEG = Math.PI / 180;
// down to −90°: past −20° the flat plate has no control power, and an airframe whose plate is near neutral there
// (the J-20) could not be flown out of an inverted stall
export const A_GRID = [-90, -75, -60, -50, -40, -30, -25, -20, -15, -10, -5, 0, 5, 10, 15, 20, 25, 30, 35, 40, 45, 50, 55, 60, 70, 80, 90];
export const M_GRID = [0.2, 0.5, 0.7, 0.8, 0.85, 0.9, 0.95, 1.0, 1.05, 1.1, 1.2, 1.4, 1.6, 1.8, 2.0, 2.2, 2.5];
export const M3_GRID = [0.2, 0.6, 0.85, 0.95, 1.05, 1.2, 1.6, 2.0, 2.5];
const B_GRID = [-30, -25, -20, -15, -10, -5, 0, 5, 10, 15, 20, 25, 30];
/**
 * Damping multipliers on the strip-theory rate derivatives: strip theory omits fuselage/LEX/interference damping.
 * General coefficients fitted once on the F-16 back-test (tools/aero-backtest.ts: NASA Cmq ≈ −5.2…−6, Clp ≈ −0.44,
 * Cnr ≈ −0.38 at low α), applied identically to every estimated aircraft.
 */
export const DAMPING = { pitch: 2.2, roll: 0.75, yaw: 2.0 };

/**
 * Rate derivative ∂c/∂(rate) at a flight point. The DAMPING multiplier k applies to the lifting-surface part
 * only (it stands for the strip model's missing unsteady/interference damping, fitted at low α); the fuselage
 * crossflow part (local velocity ω×r, Allen–Perkins) is physical and enters unscaled.
 */
export function rateDerivative(m: StripModel, p: FlightPoint, rate: 'phat' | 'qhat' | 'rhat' | 'adotHat', c: keyof Coeffs, h: number, k = 1): number {
  const at = (v: number, body: boolean) => m.evaluate({ ...p, [rate]: v }, body ? {} : { body: false })[c];
  const tot = (at(h, true) - at(-h, true)) / (2 * h);
  if (k === 1) return tot;
  const surf = (at(h, false) - at(-h, false)) / (2 * h);
  return k * surf + (tot - surf);
}

type V3 = [number, number, number];
type Aero = AircraftInput['aero'];

export interface EffectorDef {
  id: string;
  min_deg: number;
  max_deg: number;
}

export interface EstimateInput {
  planform: PlanformData;
  S: number;
  b: number;
  cbar: number;
  ref: V3;
  settings?: Partial<EstimatorSettings>;
  drag?: Partial<DragSettings>;
  effectors: EffectorDef[];
  /** control groups whose symmetric deflection is a primary pitch control (nonlinear 3-D tables) */
  pitchGroups: string[];
  /** dorsal/plate speedbrake (effector `speedbrake`), if any */
  speedbrake?: { area_m2: number; pos_m: V3; cd: number };
  /** landing gear drag area (m²) and its centroid */
  gear?: { dragArea_m2: number; pos_m: V3 };
  knobs?: Record<string, number>;
  source: string;
}

export interface EstimateResult {
  aero: Aero;
  model: StripModel;
  /** reference values for reports */
  report: Record<string, number>;
}

const r6 = (x: number) => Number(x.toPrecision(6)) + 0;

function table(args: string[], bp: number[][], data: number[], source: string, notes: string): TableData {
  return { args, bp, data: data.map(r6), source, estimated: true, notes };
}

export function estimateAero(inp: EstimateInput): EstimateResult {
  const ref = { S: inp.S, b: inp.b, cbar: inp.cbar, ref: inp.ref };
  const m = new StripModel(inp.planform, ref, inp.settings);
  const dm = dragModel(inp.planform, m.panels, m.fus, inp.S, inp.drag);
  const src = inp.source;
  const tables: Record<string, TableData> = {};
  const build: Record<string, TermData[]> = { CX: [], CY: [], CZ: [], Cl: [], Cm: [], Cn: [], CD: [] };
  const inputs: Record<string, Record<string, number>> = {};

  // ---- control variables actually present in the planform ----
  const vars = new Set<string>();
  for (const s of m.strips) for (const c of s.controls) vars.add(c.v);
  const effRange = (g: string): [number, number] => {
    const es = inp.effectors.filter((e) => groupOf(e.id) === g);
    if (!es.length) throw new Error(`estimator: no effector for control group '${g}'`);
    return [Math.min(...es.map((e) => e.min_deg)), Math.max(...es.map((e) => e.max_deg))];
  };
  for (const v of vars) {
    const g = v.replace(/_(s|d)$/, '');
    const kind = v.endsWith('_d') ? 'd' : 's';
    const es = inp.effectors.filter((e) => groupOf(e.id) === g);
    const mix: Record<string, number> = {};
    for (const e of es) {
      const side = e.id.endsWith('_R') ? 1 : e.id.endsWith('_L') ? -1 : 0;
      if (kind === 's') mix[e.id] = side === 0 ? 1 : 0.5;
      else if (side !== 0) mix[e.id] = 0.5 * side;
    }
    if (Object.keys(mix).length) inputs[`${v}_deg`] = mix;
  }
  if (inp.speedbrake) inputs['dsb_deg'] = { speedbrake: 1 };

  const fp = (alpha: number, mach: number, extra: Partial<FlightPoint> = {}): FlightPoint => ({ alpha, beta: 0, phat: 0, qhat: 0, rhat: 0, mach, defl: {}, ...extra });
  const ev = (p: FlightPoint): Coeffs => m.evaluate(p);
  const grid2 = (f: (a: number, M: number) => number) => {
    const out: number[] = [];
    for (const a of A_GRID) for (const M of M_GRID) out.push(f(a * DEG, M));
    return out;
  };
  const am = [A_GRID, M_GRID];

  // ---- basic longitudinal ----
  const basic = new Map<string, Coeffs>();
  const key = (a: number, M: number) => `${a.toFixed(6)}:${M}`;
  for (const a of A_GRID) for (const M of M_GRID) basic.set(key(a * DEG, M), ev(fp(a * DEG, M)));
  const B = (a: number, M: number) => basic.get(key(a, M))!;
  for (const c of ['CX', 'CZ', 'Cm'] as const) {
    tables[`${c}_basic`] = table(['alpha_deg', 'mach'], am, grid2((a, M) => B(a, M)[c]), src, `strip model: wing/LEX/tails/fins (Helmbold slope, Polhamus vortex lift, LE suction, flat-plate post-stall) + fuselage (Munk, crossflow); controls neutral; zero-lift drag excluded`);
    build[c].push({ table: `${c}_basic`, estimated: true });
  }
  // ---- zero-lift and wave drag (wind axes) ----
  tables.dCD0 = table(['mach'], [M_GRID], M_GRID.map((M) => dm.cd0(M)), src, `Raymer component build-up (Cf turbulent at ${inp.drag?.reAlt_m ?? 6000} m, form factors, interference, misc ${(inp.drag?.misc ?? 0.12) * 100}%)`);
  tables.dCD_wave = table(['mach'], [M_GRID], M_GRID.map((M) => dm.wave(M)), src, `Sears–Haack wave drag × E_WD ${inp.drag?.Ewd ?? 1.8}, A_max ${dm.info.Amax.toFixed(2)} m² over ${dm.info.length.toFixed(1)} m; Raymer transonic fairing (M_DD ${inp.drag?.Mdd ?? 0.9})`);
  build.CD.push({ table: 'dCD0', mul: ['knob:cd0Scale'], estimated: true });
  build.CD.push({ table: 'dCD_wave', mul: ['knob:waveDrag'], estimated: true });

  // ---- symmetric controls ----
  for (const v of [...vars].filter((x) => x.endsWith('_s'))) {
    const g = v.slice(0, -2);
    const name = `${v}_deg`;
    const [lo, hi] = effRange(g);
    const isVert = m.strips.some((s) => s.panel.vertical && s.controls.some((c) => c.v === v));
    if (isVert) continue; // yaw controls handled with the lateral derivatives
    const isLef = m.strips.some((s) => s.controls.some((c) => c.v === v && c.edge === 'le'));
    if (inp.pitchGroups.includes(g) || isLef) {
      // nonlinear 3-D increment tables
      const dg = isLef ? [0, Math.round(hi / 3), Math.round((2 * hi) / 3), hi] : symGrid(lo, hi);
      for (const c of ['CX', 'CZ', 'Cm'] as const) {
        const data: number[] = [];
        for (const a of A_GRID) for (const d of dg) for (const M of M3_GRID) data.push(ev(fp(a * DEG, M, { defl: { [v]: d } }))[c] - ev(fp(a * DEG, M))[c]);
        tables[`d${c}_${g}`] = table(['alpha_deg', name, 'mach'], [A_GRID, dg, M3_GRID], data, src, `increment of ${c} for symmetric ${g} deflection (strip model, incl. surface stall and tilt drag)`);
        build[c].push({ table: `d${c}_${g}`, estimated: true });
      }
    } else {
      const h = 5;
      for (const c of ['CX', 'CZ', 'Cm'] as const) {
        tables[`d${c}_${v}`] = table(['alpha_deg', 'mach'], am, grid2((a, M) => (ev(fp(a, M, { defl: { [v]: h } }))[c] - ev(fp(a, M, { defl: { [v]: -h } }))[c]) / (2 * h)), src, `∂${c}/∂${v} per degree (symmetric flap)`);
        build[c].push({ table: `d${c}_${v}`, mul: [name], estimated: true });
      }
    }
  }

  // ---- pitch damping and α̇ ----
  const hq = 0.02;
  const kq = DAMPING.pitch;
  tables.CZq = table(['alpha_deg', 'mach'], am, grid2((a, M) => rateDerivative(m, fp(a, M), 'qhat', 'CZ', hq, kq)), src, `pitch-rate derivative (strip model, local velocity ω×r; lifting surfaces × ${kq} DAMPING.pitch, fuselage crossflow unscaled)`);
  tables.Cmq = table(['alpha_deg', 'mach'], am, grid2((a, M) => rateDerivative(m, fp(a, M), 'qhat', 'Cm', hq, kq)), src, `pitch damping (strip model, local velocity ω×r; lifting surfaces × ${kq} DAMPING.pitch, fuselage crossflow unscaled)`);
  tables.CZad = table(['alpha_deg', 'mach'], am, grid2((a, M) => (kq * (ev(fp(a, M, { adotHat: hq })).CZ - ev(fp(a, M, { adotHat: -hq })).CZ)) / (2 * hq)), src, 'α̇ derivative: downwash lag at the aft tail');
  tables.Cmad = table(['alpha_deg', 'mach'], am, grid2((a, M) => (kq * (ev(fp(a, M, { adotHat: hq })).Cm - ev(fp(a, M, { adotHat: -hq })).Cm)) / (2 * hq)), src, 'α̇ derivative: downwash lag at the aft tail');
  build.CZ.push({ table: 'CZq', mul: ['qhat'], estimated: true }, { table: 'CZad', mul: ['adot_hat'], estimated: true });
  build.Cm.push({ table: 'Cmq', mul: ['qhat'], estimated: true }, { table: 'Cmad', mul: ['adot_hat'], estimated: true });

  // ---- sideslip (per degree, shaped by β_shape) ----
  const hb = 2;
  for (const c of ['CY', 'Cl', 'Cn'] as const) {
    tables[`${c}_beta`] = table(['alpha_deg', 'mach'], am, grid2((a, M) => (ev(fp(a, M, { beta: hb * DEG }))[c] - ev(fp(a, M, { beta: -hb * DEG }))[c]) / (2 * hb)), src, `∂${c}/∂β per degree (strip model: fins with sidewash/blanketing, dihedral, sweep, fuselage Munk + crossflow)`);
    build[c].push({ table: `${c}_beta`, mul: [{ table: 'beta_shape' }], estimated: true });
  }
  tables.beta_shape = table(['beta_deg'], [B_GRID], B_GRID.map((b) => (Math.sin(b * DEG) * Math.cos(b * DEG)) / DEG), src, 'sideslip shaping: sin β cos β (deg-equivalent); linear for small β, saturating at large β');

  // ---- differential (roll) controls and yaw controls ----
  for (const v of vars) {
    const g = v.replace(/_(s|d)$/, '');
    const isVert = m.strips.some((s) => s.panel.vertical && s.controls.some((c) => c.v === v));
    const lat = v.endsWith('_d') !== isVert; // horizontal differential → roll; vertical symmetric → yaw
    if (!lat) continue;
    const h = 5;
    for (const c of ['CY', 'Cl', 'Cn'] as const) {
      tables[`d${c}_${v}`] = table(['alpha_deg', 'mach'], am, grid2((a, M) => (ev(fp(a, M, { defl: { [v]: h } }))[c] - ev(fp(a, M, { defl: { [v]: -h } }))[c]) / (2 * h)), src, `∂${c}/∂${v} per degree (${g})`);
      build[c].push({ table: `d${c}_${v}`, mul: [`${v}_deg`], estimated: true });
    }
  }
  // vertical differential (toe in/out): drag ∝ δ² and pitching moment from canted fins
  for (const v of [...vars].filter((x) => x.endsWith('_d') && m.strips.some((s) => s.panel.vertical && s.controls.some((c) => c.v === x)))) {
    const h = 15;
    const cd = (a: number, M: number, d: number) => {
      const r = ev(fp(a, M, { defl: { [v]: d } }));
      return -r.CX * Math.cos(a) - r.CZ * Math.sin(a);
    };
    tables[`dCD_${v}2`] = table(['alpha_deg', 'mach'], am, grid2((a, M) => (cd(a, M, h) + cd(a, M, -h) - 2 * cd(a, M, 0)) / (2 * h * h)), src, `drag per deg² of fin toe (${v}): speedbrake function`);
    build.CD.push({ table: `dCD_${v}2`, mul: [`${v}_deg`, `${v}_deg`], estimated: true });
    tables[`dCm_${v}`] = table(['alpha_deg', 'mach'], am, grid2((a, M) => (ev(fp(a, M, { defl: { [v]: h } })).Cm - ev(fp(a, M, { defl: { [v]: -h } })).Cm) / (2 * h)), src, `pitching moment per degree of fin toe (canted fins)`);
    build.Cm.push({ table: `dCm_${v}`, mul: [`${v}_deg`], estimated: true });
  }

  // ---- roll/yaw rate derivatives ----
  const hr = 0.02;
  for (const [rate, nm] of [
    ['phat', 'p'],
    ['rhat', 'r'],
  ] as const) {
    for (const c of ['CY', 'Cl', 'Cn'] as const) {
      const k = c === 'Cl' && nm === 'p' ? DAMPING.roll : c === 'Cn' && nm === 'r' ? DAMPING.yaw : 1;
      tables[`${c}${nm}`] = table(['alpha_deg', 'mach'], am, grid2((a, M) => rateDerivative(m, fp(a, M), rate, c, hr, k)), src, `${c} per ${rate} (strip model: local velocity ω×r, incl. post-stall autorotation where strips are beyond CN max; fuselage crossflow damping)${k !== 1 ? `; lifting surfaces × ${k} (DAMPING)` : ''}`);
      build[c].push({ table: `${c}${nm}`, mul: [rate], estimated: true });
    }
  }

  // ---- speedbrake, gear ----
  const { S, cbar } = inp;
  if (inp.speedbrake) {
    const sb = inp.speedbrake;
    const sbMax = inp.effectors.find((e) => e.id === 'speedbrake')?.max_deg ?? 60;
    const k = (sb.cd * sb.area_m2 * Math.sin(sbMax * DEG)) / S;
    // wake shielding at high α
    tables.dCD_sb = table(['alpha_deg'], [[-20, 0, 20, 40, 90]], [1, 1, 0.9, 0.6, 0.3].map((f) => k * f), src, `plate speedbrake ${sb.area_m2} m² at ${sbMax}°, Cd ${sb.cd}`);
    build.CD.push({ table: 'dCD_sb', mul: [{ var: 'dsb_deg', scale: 1 / sbMax, offset: 0 }], estimated: true });
    const arm = (sb.pos_m[2] - inp.ref[2]) / cbar; // drag (−x) above the CG (z < 0) → nose up
    tables.dCm_sb = table(['alpha_deg'], [[-20, 0, 20, 40, 90]], [1, 1, 0.9, 0.6, 0.3].map((f) => -k * f * arm), src, 'speedbrake drag × its height above the reference point');
    build.Cm.push({ table: 'dCm_sb', mul: [{ var: 'dsb_deg', scale: 1 / sbMax, offset: 0 }], estimated: true });
  }
  if (inp.gear) {
    const cdg = inp.gear.dragArea_m2 / S;
    build.CD.push({ id: 'gear', constant: r6(cdg), mul: ['gear'], estimated: true, notes: `landing gear drag area ${inp.gear.dragArea_m2} m²` });
    build.Cm.push({ id: 'gearCm', constant: r6(-cdg * ((inp.gear.pos_m[2] - inp.ref[2]) / cbar)), mul: ['gear'], estimated: true, notes: 'gear drag acting below the reference point (nose down)' });
  }

  // ---- high-α flat plate (beyond the table range) ----
  const c90 = ev(fp(90 * DEG, 0.2));
  const c5 = ev(fp(5 * DEG, 0.2));
  const c0 = ev(fp(0, 0.2));
  const cn90 = -c90.CZ;
  const xcp0 = -((c5.Cm - c0.Cm) / (-(c5.CZ - c0.CZ) || 1e-6)); // aft of ref, in c̄
  const xcp90 = -(c90.Cm / (cn90 || 1e-6));
  // reversed flow (tail slide): the flat plate's normal-force slope there is CNmax per rad
  const xcp180 = m.reversedFlowCentre(cn90);
  const sideArea = m.strips.filter((s) => s.panel.vertical).reduce((a, s) => a + s.area, 0);
  const aero: Aero = {
    ref: { S_m2: inp.S, b_m: inp.b, cbar_m: inp.cbar },
    inputs,
    build: build as Aero['build'],
    tables,
    highAlpha: {
      validAlpha_deg: [A_GRID[0], A_GRID[A_GRID.length - 1]],
      validBeta_deg: [-30, 30],
      blend_deg: 10,
      flatPlate: {
        CNmax: r6(cn90),
        CYmax: r6(1.1 * (sideArea + (m.fus.length * m.fus.maxHeight * 0.8)) / inp.S),
        CA0: r6(dm.cd0(0.2)),
        xcp_frac_cbar: [r6(xcp0), r6(xcp90), r6(xcp180)],
        // rotary damping consistent with the tables at α = 90° (same multipliers)
        Cmq: r6(Math.min(-1, rateDerivative(m, fp(90 * DEG, 0.2), 'qhat', 'Cm', hq, kq))),
        Clp: r6(Math.min(-0.1, rateDerivative(m, fp(90 * DEG, 0.2), 'phat', 'Cl', hr, DAMPING.roll))),
        Cnr: r6(Math.min(-0.1, rateDerivative(m, fp(90 * DEG, 0.2), 'rhat', 'Cn', hr, DAMPING.yaw))),
      },
      source: src,
      estimated: true,
    },
    knobs: { cd0Scale: 1, waveDrag: 1, ...(inp.knobs ?? {}) },
    source: src,
  };
  return {
    aero,
    model: m,
    report: { Amax_m2: dm.info.Amax, swet_m2: dm.info.swet, cd0_M05: dm.cd0(0.5), wave_M12: dm.wave(1.2), cn90, xcp0, xcp90, xcp180, dEdA: m.dEdA0 },
  };
}

/** Deflection grid for a symmetric pitch effector between lo and hi (deg), including 0. */
function symGrid(lo: number, hi: number): number[] {
  const pts = new Set<number>([lo, hi, 0]);
  for (const f of [0.3, 0.6]) {
    if (lo < 0) pts.add(Math.round(lo * f * 10) / 10);
    if (hi > 0) pts.add(Math.round(hi * f * 10) / 10);
  }
  return [...pts].sort((a, b) => a - b);
}
