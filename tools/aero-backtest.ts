/**
 * Back-test of the aerodynamic estimator on the F-16 geometry against the NASA TP-1538 wind-tunnel model
 * (data/aircraft/f16c.json), low speed (M 0.2), LEF on its 1-g schedule.
 *
 *   npx tsx tools/aero-backtest.ts [--write]      (--write → docs/reports/aero-backtest.md)
 *
 * The estimator's general coefficients (aero/model.ts DEFAULT_SETTINGS) are tuned on this comparison only;
 * per-aircraft settings in data/specs are for genuinely configuration-specific inputs.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { parseAircraft } from '../src/sim/data/load';
import { AeroModel, newCoefficients } from '../src/sim/aero/AeroModel';
import { StripModel, type EstimatorSettings, type FlightPoint } from './aero/model';
import { dragModel } from './aero/drag';
import { DAMPING, rateDerivative } from './aero/tables';
import type { PlanformData } from './aero/planform';

const DEG = Math.PI / 180;
const f16 = parseAircraft(JSON.parse(readFileSync('data/aircraft/f16c.json', 'utf8')), 'f16c');
const planform = JSON.parse(readFileSync('data/raw/f16c-planform.json', 'utf8')) as PlanformData;
const S = f16.aero.ref.S_m2,
  b = f16.aero.ref.b_m,
  cbar = f16.aero.ref.cbar_m;
const ref = f16.geometry.aeroRefPoint_m;

export const F16_SETTINGS: Partial<EstimatorSettings> = {};
const est = new StripModel(planform, { S, b, cbar, ref }, F16_SETTINGS);
const drag = dragModel(planform, est.panels, est.fus, S, {});

type Opts = { beta?: number; dh?: number; da?: number; dr?: number; p?: number; q?: number; r?: number };
type Res = { CX: number; CY: number; CZ: number; Cl: number; Cm: number; Cn: number; CL: number; CD: number };
type Fn = (aDeg: number, o?: Opts) => Res;
// ---- NASA model evaluation ----
const nasa = new AeroModel(f16.aero);
const c = newCoefficients();
const lefSched = (aDeg: number) => Math.min(Math.max(1.38 * aDeg - 9.05 * 0.028 + 1.45, 0), 25);
const N: Fn = (aDeg, o = {}) => {
  const v = nasa.vars;
  const set = (n: string, x: number) => (v[nasa.index(n)] = x);
  set('mach', 0.2);
  set('alt_m', 0);
  set('qbar', 2800);
  set('phat', o.p ?? 0);
  set('qhat', o.q ?? 0);
  set('rhat', o.r ?? 0);
  set('adot_hat', 0);
  set('hagl_b', 100);
  set('gear', 0);
  set('dh_deg', o.dh ?? 0);
  set('da_deg', o.da ?? 0);
  set('dr_deg', o.dr ?? 0);
  set('dlef_deg', lefSched(aDeg));
  set('dtef_deg', 0);
  set('dsb_deg', 0);
  return { ...nasa.evaluate(aDeg * DEG, (o.beta ?? 0) * DEG, c) };
};
// ---- estimator evaluation (same conditions; NASA δa = ½(ail_R − ail_L) with ¼ differential tail) ----
const E: Fn = (aDeg, o = {}) => {
  const fp: FlightPoint = {
    alpha: aDeg * DEG,
    beta: (o.beta ?? 0) * DEG,
    phat: o.p ?? 0,
    qhat: o.q ?? 0,
    rhat: o.r ?? 0,
    mach: 0.2,
    defl: { stab_s: o.dh ?? 0, stab_d: (o.da ?? 0) * 0.25, ail_d: o.da ?? 0, rudder_s: o.dr ?? 0, lef_s: lefSched(aDeg) },
  };
  const r = est.evaluate(fp);
  const a = aDeg * DEG;
  const CL = -r.CZ * Math.cos(a) + r.CX * Math.sin(a);
  const CD = -r.CX * Math.cos(a) - r.CZ * Math.sin(a) + drag.cd0(0.2) + drag.wave(0.2);
  return { ...r, CL, CD };
};

const rows: string[] = [];
const out = (s: string) => {
  rows.push(s);
  console.log(s);
};
const f = (x: number, d = 4) => (Number.isFinite(x) ? x.toFixed(d) : '—');
const err = (e: number, n: number) => (Math.abs(n) > 1e-6 ? `${(((e - n) / Math.abs(n)) * 100).toFixed(0)} %` : '');

out('# Aerodynamic estimator back-test — F-16 geometry vs NASA TP-1538 (M 0.2, LEF on schedule)\n');
out(`Estimator: strip model (tools/aero/model.ts) with DEFAULT_SETTINGS; reference point 0.35 c̄ (NASA). CD0 estimate ${f(drag.cd0(0.2))}, A_max ${f(drag.info.Amax, 2)} m², S_wet ${f(drag.info.swet, 1)} m².\n`);
out('## Lift, drag, pitching moment (δh = 0)\n');
out('| α° | CL NASA | CL est | CD NASA | CD est | Cm NASA | Cm est |');
out('|---|---|---|---|---|---|---|');
const AL = [-10, 0, 5, 10, 15, 20, 25, 30, 35, 40, 45, 50, 60, 70, 80, 90];
for (const a of AL) {
  const n = N(a),
    e = E(a);
  out(`| ${a} | ${f(n.CL, 3)} | ${f(e.CL, 3)} | ${f(n.CD, 3)} | ${f(e.CD, 3)} | ${f(n.Cm, 3)} | ${f(e.Cm, 3)} |`);
}
// summary quantities
const slope = (fn: (a: number) => number, a0: number, a1: number) => (fn(a1) - fn(a0)) / ((a1 - a0) * DEG);
const CLaN = slope((a) => N(a).CL, 0, 8),
  CLaE = slope((a) => E(a).CL, 0, 8);
const CmaN = slope((a) => N(a).Cm, 0, 8),
  CmaE = slope((a) => E(a).Cm, 0, 8);
let maxN = { a: 0, cl: -9 },
  maxE = { a: 0, cl: -9 };
for (let a = 10; a <= 60; a += 0.5) {
  const n = N(a).CL,
    e = E(a).CL;
  if (n > maxN.cl) maxN = { a, cl: n };
  if (e > maxE.cl) maxE = { a, cl: e };
}
// drag-due-to-lift factor from CD = CD0 + K CL² over CL 0.1–0.6
const kfit = (fn: Fn) => {
  let sxx = 0,
    sxy = 0;
  const c0 = fn(0);
  for (let a = 2; a <= 9; a += 1) {
    const r = fn(a);
    const x = r.CL ** 2 - c0.CL ** 2,
      y = r.CD - c0.CD;
    sxx += x * x;
    sxy += x * y;
  }
  return sxy / sxx;
};
out('\n## Summary\n');
out('| quantity | NASA | estimate | error |');
out('|---|---|---|---|');
const line = (name: string, n: number, e: number, d = 4) => out(`| ${name} | ${f(n, d)} | ${f(e, d)} | ${err(e, n)} |`);
line('CLα (per rad, 0–8°)', CLaN, CLaE, 3);
line('CL max', maxN.cl, maxE.cl, 3);
line('α at CL max (deg)', maxN.a, maxE.a, 1);
line('Cmα (per rad, 0–8°, about 0.35 c̄)', CmaN, CmaE, 3);
line('neutral point − ref (c̄)', -CmaN / CLaN, -CmaE / CLaE, 3);
line('CD at α 0', N(0).CD, E(0).CD, 4);
line('K = ΔCD/ΔCL² (α 2–9°)', kfit(N), kfit(E), 3);

out('\n## Control power (per degree)\n');
out('| α° | Cmδh NASA | est | Clδa NASA | est | Cnδa NASA | est | Cnδr NASA | est | Clδr NASA | est |');
out('|---|---|---|---|---|---|---|---|---|---|---|');
for (const a of [0, 10, 20, 30, 45, 60]) {
  const d = (fn: Fn, k: 'dh' | 'da' | 'dr', h: number, c: 'Cm' | 'Cl' | 'Cn') => (fn(a, { [k]: h })[c] - fn(a, { [k]: -h })[c]) / (2 * h);
  out(
    `| ${a} | ${f(d(N, 'dh', 10, 'Cm'), 5)} | ${f(d(E, 'dh', 10, 'Cm'), 5)} | ${f(d(N, 'da', 10, 'Cl'), 5)} | ${f(d(E, 'da', 10, 'Cl'), 5)} | ${f(d(N, 'da', 10, 'Cn'), 5)} | ${f(d(E, 'da', 10, 'Cn'), 5)} | ${f(d(N, 'dr', 10, 'Cn'), 5)} | ${f(d(E, 'dr', 10, 'Cn'), 5)} | ${f(d(N, 'dr', 10, 'Cl'), 5)} | ${f(d(E, 'dr', 10, 'Cl'), 5)} |`,
  );
}

out('\n## Static lateral-directional stability (per degree β, β ±4°)\n');
out('| α° | CYβ NASA | est | Clβ NASA | est | Cnβ NASA | est |');
out('|---|---|---|---|---|---|---|');
for (const a of [0, 10, 20, 25, 30, 35, 40, 50, 60]) {
  const d = (fn: Fn, c: 'CY' | 'Cl' | 'Cn') => (fn(a, { beta: 4 })[c] - fn(a, { beta: -4 })[c]) / 8;
  out(`| ${a} | ${f(d(N, 'CY'), 5)} | ${f(d(E, 'CY'), 5)} | ${f(d(N, 'Cl'), 5)} | ${f(d(E, 'Cl'), 5)} | ${f(d(N, 'Cn'), 5)} | ${f(d(E, 'Cn'), 5)} |`);
}

out(`\n## Damping derivatives (per hat rate; estimate: lifting surfaces × the generic DAMPING multipliers ${JSON.stringify(DAMPING)}, fuselage crossflow ω×r unscaled)\n`);
out('| α° | Cmq NASA | est | Clp NASA | est | Cnr NASA | est | Cnp NASA | est | Clr NASA | est |');
out('|---|---|---|---|---|---|---|---|---|---|---|');
for (const a of [0, 10, 20, 30, 40, 50, 60, 70, 80, 90]) {
  const h = 0.02;
  const fpE: FlightPoint = { alpha: a * DEG, beta: 0, phat: 0, qhat: 0, rhat: 0, mach: 0.2, defl: { lef_s: lefSched(a) } };
  const rates = { p: 'phat', q: 'qhat', r: 'rhat' } as const;
  const kd = (k: string, c: string) => (k === 'q' ? DAMPING.pitch : k === 'p' && c === 'Cl' ? DAMPING.roll : k === 'r' && c === 'Cn' ? DAMPING.yaw : 1);
  const d = (fn: Fn, k: 'p' | 'q' | 'r', c: 'Cm' | 'Cl' | 'Cn') =>
    fn === N ? (fn(a, { [k]: h })[c] - fn(a, { [k]: -h })[c]) / (2 * h) : rateDerivative(est, fpE, rates[k], c, h, kd(k, c));
  out(
    `| ${a} | ${f(d(N, 'q', 'Cm'), 3)} | ${f(d(E, 'q', 'Cm'), 3)} | ${f(d(N, 'p', 'Cl'), 3)} | ${f(d(E, 'p', 'Cl'), 3)} | ${f(d(N, 'r', 'Cn'), 3)} | ${f(d(E, 'r', 'Cn'), 3)} | ${f(d(N, 'p', 'Cn'), 3)} | ${f(d(E, 'p', 'Cn'), 3)} | ${f(d(N, 'r', 'Cl'), 3)} | ${f(d(E, 'r', 'Cl'), 3)} |`,
  );
}

if (process.argv.includes('--write')) {
  writeFileSync('docs/reports/aero-backtest.md', rows.join('\n') + '\n');
  console.log('\nwrote docs/reports/aero-backtest.md');
}
