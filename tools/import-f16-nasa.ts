/**
 * Builds data/aircraft/f16c.json from
 *   - NASA TP-1538 low-speed aerodynamic tables (data/raw/f16-nasa/*.dat, English/degree units)
 *   - TP-1538 / Stevens & Lewis engine thrust tables (F100-PW-200 installed), scaled to the F110-GE-129
 *   - geometry/mass/gear reference points measured from the FlightGear F-16 model (GPL; numbers only)
 *   - estimated Mach corrections (TP-1538 explicitly excludes Mach effects) — every such table is marked
 *     `estimated: true` with its method.
 * Usage: npx tsx tools/import-f16-nasa.ts [--tr 1.07]
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { FT, LBF, SLUG_FT2, LBM, TSFC_LB_LBF_H } from '../src/sim/units';
import { Mat3 } from '../src/sim/math/mat3';
import { Vec3 } from '../src/sim/math/vec3';
import { AircraftS, type AircraftInput, type TableData, type TermData } from '../src/sim/data/schema';
import { formatAircraftJson } from './json-format';
import { applyCombatData } from './combat-data';
import { DECK_ALT_M, DECK_MACH, deckTable } from './engine-deck';

const RAW = resolve('data/raw/f16-nasa');
const args = process.argv.slice(2);
const argVal = (k: string, d: number) => {
  const i = args.indexOf(k);
  return i >= 0 ? Number(args[i + 1]) : d;
};
const DEFAULT_TR = 1.07; // Mattingly throttle ratio for the M>1 wet-AB thrust extension (calibration knob)
const DEFAULT_MIL_TR = 0.90; // F110-GE-129 dry MIL thermal lapse (non-supercruise BPR 0.76 turbofan)

const load = (n: string) =>
  readFileSync(`${RAW}/${n}.dat`, 'utf8')
    .split(/\s+/)
    .filter(Boolean)
    .map(Number);

const A1 = load('ALPHA1'),
  A2 = load('ALPHA2'),
  B1 = load('BETA1'),
  DH1 = load('DH1'),
  DH2 = load('DH2');

/** Fortran-order (first index fastest) → our C order (last index fastest). dims in argument order. */
function reorder(f: number[], dims: number[]): number[] {
  const n = dims.reduce((a, b) => a * b, 1);
  if (f.length !== n) throw new Error(`size mismatch ${f.length} vs ${n}`);
  const out = new Array<number>(n);
  const idx = new Array(dims.length).fill(0);
  for (let k = 0; k < n; k++) {
    // decode k as C-order index (last fastest)
    let r = k;
    for (let d = dims.length - 1; d >= 0; d--) {
      idx[d] = r % dims[d];
      r = Math.floor(r / dims[d]);
    }
    // Fortran linear index: first fastest
    let fi = 0,
      stride = 1;
    for (let d = 0; d < dims.length; d++) {
      fi += idx[d] * stride;
      stride *= dims[d];
    }
    out[k] = f[fi];
  }
  return out;
}

class Grid {
  constructor(
    readonly bp: number[][],
    readonly data: number[],
  ) {}
  at(...i: number[]): number {
    let off = 0;
    for (let d = 0; d < this.bp.length; d++) {
      let s = 1;
      for (let e = d + 1; e < this.bp.length; e++) s *= this.bp[e].length;
      off += i[d] * s;
    }
    return this.data[off];
  }
}
const grid = (name: string, bp: number[][]) => new Grid(bp, reorder(load(name), bp.map((b) => b.length)));

const round = (x: number, d = 6) => Number(x.toFixed(d)) + 0;
const T = (args_: string[], bp: number[][], data: number[], source: string, extra: Partial<TableData> = {}): TableData => ({
  args: args_,
  bp,
  data: data.map((x) => round(x)),
  source,
  ...extra,
});

const tables: Record<string, TableData> = {};
const SRC = 'nasa-tp1538';

// ---------------- basic tables (LEF = 25° in the data) ----------------
const CX = grid('CX0120_ALPHA1_BETA1_DH1_201', [A1, B1, DH1]);
const CZ = grid('CZ0120_ALPHA1_BETA1_DH1_301', [A1, B1, DH1]);
const CM = grid('CM0120_ALPHA1_BETA1_DH1_101', [A1, B1, DH1]);
const CY = grid('CY0320_ALPHA1_BETA1_401', [A1, B1]);
const CN = grid('CN0120_ALPHA1_BETA1_DH2_501', [A1, B1, DH2]);
const CL = grid('CL0120_ALPHA1_BETA1_DH2_601', [A1, B1, DH2]);
tables.CX_basic = T(['alpha_deg', 'beta_deg', 'dh_deg'], [A1, B1, DH1], CX.data, SRC);
tables.CZ_basic = T(['alpha_deg', 'beta_deg', 'dh_deg'], [A1, B1, DH1], CZ.data, SRC);
// Cm split into δh=0 part and stabilator increment so the increment can carry a Mach effectiveness factor.
const dh0 = DH1.indexOf(0);
const cm0: number[] = [];
const dcm: number[] = [];
for (let i = 0; i < A1.length; i++)
  for (let j = 0; j < B1.length; j++) {
    cm0.push(CM.at(i, j, dh0));
  }
for (let i = 0; i < A1.length; i++)
  for (let j = 0; j < B1.length; j++) for (let k = 0; k < DH1.length; k++) dcm.push(CM.at(i, j, k) - CM.at(i, j, dh0));
tables.Cm_dh0 = T(['alpha_deg', 'beta_deg'], [A1, B1], cm0, SRC, { notes: 'Cm(α,β,δh=0) of NASA CM0120' });
tables.dCm_dh = T(['alpha_deg', 'beta_deg', 'dh_deg'], [A1, B1, DH1], dcm, SRC, { notes: 'Cm(α,β,δh) − Cm(α,β,0)' });
tables.CY_basic = T(['alpha_deg', 'beta_deg'], [A1, B1], CY.data, SRC);
tables.Cn_basic = T(['alpha_deg', 'beta_deg', 'dh_deg'], [A1, B1, DH2], CN.data, SRC);
tables.Cl_basic = T(['alpha_deg', 'beta_deg', 'dh_deg'], [A1, B1, DH2], CL.data, SRC);

// ---------------- LEF increments: C(LEF=0) − C(LEF=25, δh=0), on ALPHA2 ----------------
const lefInc = (file: string, base: Grid, dhIndex: number | null) => {
  const g = grid(file, [A2, B1]);
  const out: number[] = [];
  for (let i = 0; i < A2.length; i++)
    for (let j = 0; j < B1.length; j++) {
      const ia = A1.indexOf(A2[i]);
      const b = dhIndex === null ? base.at(ia, j) : base.at(ia, j, dhIndex);
      out.push(g.at(i, j) - b);
    }
  return out;
};
const dh2_0 = DH2.indexOf(0);
tables.dCX_lef = T(['alpha_deg', 'beta_deg'], [A2, B1], lefInc('CX0820_ALPHA2_BETA1_202', CX, dh0), SRC);
tables.dCZ_lef = T(['alpha_deg', 'beta_deg'], [A2, B1], lefInc('CZ0820_ALPHA2_BETA1_302', CZ, dh0), SRC);
tables.dCm_lef = T(['alpha_deg', 'beta_deg'], [A2, B1], lefInc('CM0820_ALPHA2_BETA1_102', CM, dh0), SRC);
tables.dCY_lef = T(['alpha_deg', 'beta_deg'], [A2, B1], lefInc('CY0820_ALPHA2_BETA1_402', CY, null), SRC);
tables.dCn_lef = T(['alpha_deg', 'beta_deg'], [A2, B1], lefInc('CN0820_ALPHA2_BETA1_502', CN, dh2_0), SRC);
tables.dCl_lef = T(['alpha_deg', 'beta_deg'], [A2, B1], lefInc('CL0820_ALPHA2_BETA1_602', CL, dh2_0), SRC);

// ---------------- damping derivatives ----------------
const damp: [string, string, number[]][] = [
  ['CXq', 'CX1120_ALPHA1_204', A1],
  ['CZq', 'CZ1120_ALPHA1_304', A1],
  ['Cmq', 'CM1120_ALPHA1_104', A1],
  ['CYp', 'CY1220_ALPHA1_408', A1],
  ['CYr', 'CY1320_ALPHA1_406', A1],
  ['Cnr', 'CN1320_ALPHA1_506', A1],
  ['Cnp', 'CN1220_ALPHA1_508', A1],
  ['Clp', 'CL1220_ALPHA1_608', A1],
  ['Clr', 'CL1320_ALPHA1_606', A1],
  ['dCXq_lef', 'CX1420_ALPHA2_205', A2],
  ['dCZq_lef', 'CZ1420_ALPHA2_305', A2],
  ['dCmq_lef', 'CM1420_ALPHA2_105', A2],
  ['dCYr_lef', 'CY1620_ALPHA2_407', A2],
  ['dCYp_lef', 'CY1520_ALPHA2_409', A2],
  ['dCnr_lef', 'CN1620_ALPHA2_507', A2],
  ['dCnp_lef', 'CN1520_ALPHA2_509', A2],
  ['dClr_lef', 'CL1620_ALPHA2_607', A2],
  ['dClp_lef', 'CL1520_ALPHA2_609', A2],
];
for (const [id, file, a] of damp) tables[id] = T(['alpha_deg'], [a], load(file), SRC, { units: 'per rad of hat rate' });

// ---------------- rudder (δr = 30°) and aileron (δa = 20°) increments ----------------
const incAB = (file: string, base: Grid, dhIndex: number | null) => {
  const g = grid(file, [A1, B1]);
  const out: number[] = [];
  for (let i = 0; i < A1.length; i++)
    for (let j = 0; j < B1.length; j++) out.push(g.at(i, j) - (dhIndex === null ? base.at(i, j) : base.at(i, j, dhIndex)));
  return { out, g };
};
const r30Y = incAB('CY0720_ALPHA1_BETA1_405', CY, null);
const r30N = incAB('CN0720_ALPHA1_BETA1_503', CN, dh2_0);
const r30L = incAB('CL0720_ALPHA1_BETA1_603', CL, dh2_0);
tables.dCY_r30 = T(['alpha_deg', 'beta_deg'], [A1, B1], r30Y.out, SRC);
tables.dCn_r30 = T(['alpha_deg', 'beta_deg'], [A1, B1], r30N.out, SRC);
tables.dCl_r30 = T(['alpha_deg', 'beta_deg'], [A1, B1], r30L.out, SRC);
const a20Y = incAB('CY0620_ALPHA1_BETA1_403', CY, null);
const a20N = incAB('CN0620_ALPHA1_BETA1_504', CN, dh2_0);
const a20L = incAB('CL0620_ALPHA1_BETA1_604', CL, dh2_0);
tables.dCY_a20 = T(['alpha_deg', 'beta_deg'], [A1, B1], a20Y.out, SRC);
tables.dCn_a20 = T(['alpha_deg', 'beta_deg'], [A1, B1], a20N.out, SRC);
tables.dCl_a20 = T(['alpha_deg', 'beta_deg'], [A1, B1], a20L.out, SRC);
// aileron-with-LEF-retracted extra increment: C_a20_lef − C_lef − ΔC_a20 (on ALPHA2)
const lefRaw = {
  Y: grid('CY0820_ALPHA2_BETA1_402', [A2, B1]),
  N: grid('CN0820_ALPHA2_BETA1_502', [A2, B1]),
  L: grid('CL0820_ALPHA2_BETA1_602', [A2, B1]),
};
const a20lef = (file: string, lef: Grid, a20: number[]) => {
  const g = grid(file, [A2, B1]);
  const out: number[] = [];
  for (let i = 0; i < A2.length; i++)
    for (let j = 0; j < B1.length; j++) {
      const ia = A1.indexOf(A2[i]);
      out.push(g.at(i, j) - lef.at(i, j) - a20[ia * B1.length + j]);
    }
  return out;
};
tables.dCY_a20_lef = T(['alpha_deg', 'beta_deg'], [A2, B1], a20lef('CY0920_ALPHA2_BETA1_404', lefRaw.Y, a20Y.out), SRC);
tables.dCn_a20_lef = T(['alpha_deg', 'beta_deg'], [A2, B1], a20lef('CN0920_ALPHA2_BETA1_505', lefRaw.N, a20N.out), SRC);
tables.dCl_a20_lef = T(['alpha_deg', 'beta_deg'], [A2, B1], a20lef('CL0920_ALPHA2_BETA1_605', lefRaw.L, a20L.out), SRC);

// ---------------- other coefficients ----------------
tables.dCnbeta = T(['alpha_deg'], [A1], load('CN9999_ALPHA1_brett'), SRC, { units: 'per deg β' });
tables.dClbeta = T(['alpha_deg'], [A1], load('CL9999_ALPHA1_brett'), SRC, { units: 'per deg β' });
tables.dCm_alpha = T(['alpha_deg'], [A1], load('CM9999_ALPHA1_brett'), SRC);
tables.eta_dh = T(['dh_deg'], [DH1], load('ETA_DH1_brett'), SRC, { notes: 'stabilator effectiveness factor η_δh' });

// ---------------- estimated Mach / configuration corrections ----------------
const E = 'est-mach';
const M1 = [0, 0.6, 0.8, 0.85, 0.9, 0.95, 1.0, 1.05, 1.1, 1.2, 1.4, 1.6, 1.8, 2.0, 2.2, 2.5];
tables.dCD_wave = T(['mach'], [M1], [0, 0, 0, 0.0015, 0.006, 0.016, 0.027, 0.031, 0.03, 0.028, 0.025, 0.022, 0.02, 0.019, 0.018, 0.017], E, {
  estimated: true,
  notes: 'Transonic/supersonic wave-drag increment. Shape: Raymer Sears-Haack/E_WD method with drag-divergence at M≈0.88; magnitude anchored to Brandt-method F-16C peak ΔCD≈0.026 near M1.05 and JSBSim f16 CDmach (0.023@M1.1); scaled by knob waveDrag.',
});
const AM = [-20, -10, 0, 8, 14, 20, 30, 45, 90];
const MM = [0.2, 0.6, 0.8, 0.9, 0.95, 1.0, 1.05, 1.1, 1.2, 1.4, 1.6, 2.0, 2.5];
const kLin = [1, 1.07, 1.15, 1.21, 1.25, 1.25, 1.22, 1.18, 1.1, 0.98, 0.88, 0.74, 0.62];
const kSep = [1, 0.97, 0.9, 0.82, 0.78, 0.75, 0.75, 0.75, 0.75, 0.74, 0.72, 0.7, 0.68];
const kcl: number[] = [];
for (const a of AM)
  for (let m = 0; m < MM.length; m++) {
    const aa = Math.abs(a);
    const w = aa <= 8 ? 1 : aa >= 20 ? 0 : 1 - (aa - 8) / 12;
    kcl.push(w * kLin[m] + (1 - w) * kSep[m]);
  }
tables.kCL_mach = T(['alpha_deg', 'mach'], [AM, MM], kcl, E, {
  estimated: true,
  notes: 'Normal-force compressibility factor on the NASA low-speed data. |α|≤8°: DATCOM lift-curve-slope ratio CLα(M)/CLα(0.2) for AR=3, Λc/2≈31° (Prandtl-Glauert subsonic, Ackeret-type supersonic, faired transonic). |α|≥20°: transonic CLmax/buffet reduction typical of fighters. Linear blend between.',
});
const MX = [0, 0.8, 0.85, 0.9, 0.95, 1.0, 1.05, 1.1, 1.2, 1.4, 1.6, 2.0, 2.5];
tables.dXac_mach = T(['mach'], [MX], [0, 0, 0.01, 0.03, 0.06, 0.11, 0.15, 0.18, 0.21, 0.24, 0.25, 0.25, 0.25], E, {
  estimated: true,
  notes: 'Aft shift of the aerodynamic centre (fraction of c̄). Brandt et al.: F-16A static margin −0.02 subsonic → +0.23 supersonic (≈0.25 c̄ shift). ΔCm = Δx·CZ.',
});
const ME = [0, 0.9, 1.0, 1.2, 1.6, 2.0, 2.5];
tables.eta_stab_mach = T(['mach'], [ME], [1, 1, 0.95, 0.85, 0.7, 0.6, 0.5], E, { estimated: true, notes: 'Stabilator effectiveness vs Mach (tail CLα ratio, supersonic thin-surface theory).' });
tables.eta_ail_mach = T(['mach'], [[0, 0.8, 0.9, 1.0, 1.2, 1.6, 2.0, 2.5]], [1, 1, 0.95, 0.85, 0.75, 0.6, 0.5, 0.45], E, { estimated: true, notes: 'Roll-control effectiveness vs Mach (flaperon + differential tail).' });
tables.eta_rud_mach = T(['mach'], [ME], [1, 1, 0.9, 0.8, 0.65, 0.55, 0.5], E, { estimated: true, notes: 'Rudder effectiveness vs Mach.' });
tables.k_vt_mach = T(['mach'], [ME], [1, 1, 1.05, 0.95, 0.8, 0.65, 0.55], E, { estimated: true, notes: 'Directional stability / side-force factor vs Mach (vertical tail CLα).' });
tables.k_damp_mach = T(['mach'], [ME], [1, 1, 1.05, 1.0, 0.85, 0.75, 0.65], E, { estimated: true, notes: 'Damping-derivative factor vs Mach.' });
// Speedbrake and flap increments (TP-1538 speed-brake data not digitized → estimated)
tables.dCD_sb = T(['alpha_deg'], [[-20, 0, 20, 45, 90]], [0.06, 0.07, 0.065, 0.04, 0.02], 'est-config', {
  estimated: true,
  notes: 'ΔCD at full speedbrake (60°), clamshell boards at the tail; ≈0.07 (two 1.4 m² boards, Cd≈1.0 on 27.9 m², reduced by wake).',
});
tables.dCm_sb = T(['alpha_deg'], [[-20, 0, 20, 45]], [0.0, -0.004, -0.006, -0.004], 'est-config', { estimated: true, notes: 'small nose-down from tail boards' });
tables.dCL_tef = T(['alpha_deg'], [[-20, 0, 15, 25, 45]], [0.012, 0.012, 0.011, 0.006, 0], 'est-config', {
  estimated: true,
  notes: 'ΔCL per degree of symmetric flaperon (TEF), DATCOM plain-flap: τ≈0.45 for cf/c≈0.25, part-span ≈0.55 → ≈0.012/deg, fading post-stall.',
});
tables.dCD_tef = T(['alpha_deg'], [[-20, 0, 20, 45]], [0.0006, 0.0006, 0.0008, 0.0005], 'est-config', { estimated: true, notes: 'ΔCD per degree of TEF' });
tables.dCm_tef = T(['alpha_deg'], [[-20, 0, 20, 45]], [-0.0025, -0.0025, -0.002, -0.001], 'est-config', { estimated: true, notes: 'ΔCm per degree of TEF (aft lift)' });

// ---------------- build-up (exact NASA formulation + estimated corrections) ----------------
const lef = { var: 'dlef_deg', scale: -1 / 25, offset: 1 };
const ail = { var: 'da_deg', scale: 1 / 20, offset: 0 };
const rud = { var: 'dr_deg', scale: 1 / 30, offset: 0 };
const kM = (t: string) => ({ table: t });
const term = (table: string, mul: TermData['mul'] = [], extra: Partial<TermData> = {}): TermData => ({ table, mul, ...extra });

const build: AircraftInput['aero']['build'] = {
  CX: [term('CX_basic'), term('dCX_lef', [lef]), term('CXq', ['qhat']), term('dCXq_lef', ['qhat', lef])],
  CZ: [
    term('CZ_basic', [kM('kCL_mach')]),
    term('dCZ_lef', [lef, kM('kCL_mach')]),
    term('CZq', ['qhat']),
    // NB: uses ΔCZq_lef (the UMN nlplant.c used ΔCZ_lef here by mistake)
    term('dCZq_lef', ['qhat', lef]),
  ],
  Cm: [
    term('Cm_dh0', [kM('eta_dh')]),
    term('dCm_dh', [kM('eta_dh'), kM('eta_stab_mach')]),
    term('dCm_lef', [lef]),
    term('Cmq', ['qhat', kM('k_damp_mach')]),
    term('dCmq_lef', ['qhat', lef, kM('k_damp_mach')]),
    term('dCm_alpha'),
    term('dXac_mach', ['CZ'], { estimated: true, notes: 'supersonic AC aft shift ΔCm = Δx(M)·CZ' }),
    term('dCm_sb', [{ var: 'dsb_deg', scale: 1 / 60, offset: 0 }], { estimated: true }),
    term('dCm_tef', ['dtef_deg'], { estimated: true }),
  ],
  CY: [
    term('CY_basic', [kM('k_vt_mach')]),
    term('dCY_lef', [lef]),
    term('dCY_a20', [ail, kM('eta_ail_mach')]),
    term('dCY_a20_lef', [ail, lef, kM('eta_ail_mach')]),
    term('dCY_r30', [rud, kM('eta_rud_mach')]),
    term('CYr', ['rhat']),
    term('dCYr_lef', ['rhat', lef]),
    term('CYp', ['phat']),
    term('dCYp_lef', ['phat', lef]),
  ],
  Cn: [
    term('Cn_basic', [kM('k_vt_mach')]),
    term('dCn_lef', [lef]),
    term('dCn_a20', [ail, kM('eta_ail_mach')]),
    term('dCn_a20_lef', [ail, lef, kM('eta_ail_mach')]),
    term('dCn_r30', [rud, kM('eta_rud_mach')]),
    term('Cnr', ['rhat', kM('k_damp_mach')]),
    term('dCnr_lef', ['rhat', lef, kM('k_damp_mach')]),
    term('Cnp', ['phat']),
    term('dCnp_lef', ['phat', lef]),
    term('dCnbeta', ['beta_deg']),
  ],
  Cl: [
    term('Cl_basic'),
    term('dCl_lef', [lef]),
    term('dCl_a20', [ail, kM('eta_ail_mach')]),
    term('dCl_a20_lef', [ail, lef, kM('eta_ail_mach')]),
    term('dCl_r30', [rud, kM('eta_rud_mach')]),
    term('Clr', ['rhat']),
    term('dClr_lef', ['rhat', lef]),
    term('Clp', ['phat', kM('k_damp_mach')]),
    term('dClp_lef', ['phat', lef, kM('k_damp_mach')]),
    term('dClbeta', ['beta_deg']),
  ],
  CD: [
    term('dCD_wave', ['knob:waveDrag'], { estimated: true }),
    term('dCD_sb', [{ var: 'dsb_deg', scale: 1 / 60, offset: 0 }], { estimated: true }),
    term('dCD_tef', ['dtef_deg'], { estimated: true }),
    { id: 'gear', constant: 0.025, mul: ['gear'], estimated: true, source: 'est-config', notes: 'landing gear ΔCD≈0.025 (0.7 m² flat-plate area, Raymer Table 12.6)' },
  ],
  CL: [term('dCL_tef', ['dtef_deg'], { estimated: true })],
};

// ---------------- engine: TP-1538 / S&L thrust tables → F110-GE-129 ----------------
// F110-GE-129 vs F100-PW-200 uninstalled ratings (lbf): MIL 17 155 / 14 670, MAX 29 500 / 23 830
const sMil = 17155 / 14670,
  sMax = 29500 / 23830;
const ALT_M = DECK_ALT_M;
const MACH = DECK_MACH;
function buildEngineTables(tr: number): Record<string, TableData> {
  const thrustTable = (kind: 'idle' | 'mil' | 'max', scale: number) => deckTable(kind, scale, tr, DEFAULT_MIL_TR);
  return {
    T_idle: T(['alt_m', 'mach'], [ALT_M, MACH], thrustTable('idle', 1), 'nasa-tp1538-engine', {
      estimated: false,
      units: 'N',
      notes: 'TP-1538 Table VI idle thrust (installed F100-PW-200); M>1 linear extension and >50 kft ∝ δ are estimated.',
    }),
    T_mil: T(['alt_m', 'mach'], [ALT_M, MACH], thrustTable('mil', sMil), 'nasa-tp1538-engine', {
      estimated: true,
      units: 'N',
      notes: `TP-1538 MIL table shape scaled ×${sMil.toFixed(4)} (F110-GE-129/F100-PW-200 ratings). M>1: Mattingly dry-MIL lapse (θ-break TR=${DEFAULT_MIL_TR}); >50 kft ∝ δ.`,
    }),
    T_max: T(['alt_m', 'mach'], [ALT_M, MACH], thrustTable('max', sMax), 'nasa-tp1538-engine', {
      estimated: true,
      units: 'N',
      notes: `TP-1538 MAX table shape scaled ×${sMax.toFixed(4)}. M>1: Mattingly lapse (TR=${tr}); >50 kft ∝ δ.`,
    }),
  };
}

// ---------------- mass properties ----------------
// Body frame: origin = FlightGear model origin; x fwd, y right, z down.  FG (x aft, y right, z up) → (−x, y, −z).
const aeroRef = new Vec3(-0.0779, 0, 0.2032); // FG AERORP (3.0664 in, 0, −8 in) = NASA 0.35 c̄ moment reference
const pilot = new Vec3(3.967, 0, -0.35); // seat (FG eyepoint x)
const fuelPos = new Vec3(-0.1, 0, 0.0);
const mEmpty = 18900 * LBM; // F-16C Block 50 empty (Wikipedia: 18 900 lb)
const mPilot = 100;
const fuelCap = 7000 * LBM; // 3175 kg internal (af.mil)
const fuelRefFrac = 0.5;
const mRef = mEmpty + mPilot + fuelCap * fuelRefFrac;
const cgRef = aeroRef.clone(); // reference loading CG at 0.35 c̄ (TP-1538 reference: static margin ≈ −4 %)
// empty CG such that the reference loading CG = cgRef
const cgEmpty = cgRef.clone().scale(mRef).addScaled(pilot, -mPilot).addScaled(fuelPos, -fuelCap * fuelRefFrac).scale(1 / mEmpty);
// NASA inertia at 20 500 lb, scaled with mass to the reference loading (same mass distribution assumed)
const mNasa = 20500 * LBM;
const kI = mRef / mNasa;
const INasa = { Ixx: 9496 * SLUG_FT2, Iyy: 55814 * SLUG_FT2, Izz: 63100 * SLUG_FT2, Ixz: 982 * SLUG_FT2 };
const ipk = new Vec3(INasa.Ixx / mNasa, INasa.Iyy / mNasa, INasa.Izz / mNasa); // fuel distributed like the airframe
const Itarget = Mat3.inertia(INasa.Ixx * kI, INasa.Iyy * kI, INasa.Izz * kI, INasa.Ixz * kI);
// back out the empty-airframe inertia about the empty CG
const Ie = Itarget.clone();
const sub = (m: number, r: Vec3) => Ie.addPointMass(-m, r);
sub(mEmpty, Vec3.sub(cgEmpty, cgRef));
sub(mPilot, Vec3.sub(pilot, cgRef));
sub(fuelCap * fuelRefFrac, Vec3.sub(fuelPos, cgRef));
Ie.e[0] -= fuelCap * fuelRefFrac * ipk.x;
Ie.e[4] -= fuelCap * fuelRefFrac * ipk.y;
Ie.e[8] -= fuelCap * fuelRefFrac * ipk.z;

const v3 = (v: Vec3): [number, number, number] => [round(v.x, 4), round(v.y, 4), round(v.z, 4)];
const fg = (x: number, y: number, z: number): [number, number, number] => [round(-x, 4), round(y, 4), round(-z, 4)];

// ---------------- assemble ----------------
export function buildF16Aircraft(tr = DEFAULT_TR): AircraftInput {
const engTables = buildEngineTables(tr);
const aircraft: AircraftInput = {
  $schema: '../schema/aircraft.schema.json',
  id: 'f16c',
  name: 'F-16C Block 50',
  origin: 'US',
  description:
    'General Dynamics/Lockheed Martin F-16C Block 50 (F110-GE-129). Low-speed aerodynamics from NASA TP-1538 wind-tunnel data (relaxed static stability, α −20…90°, β ±30°); Mach effects estimated.',
  sources: [
    { id: 'nasa-tp1538', title: 'Nguyen et al., NASA TP-1538 (1979), digitized tables via UMN F16Simulation (Russell 2003)', url: 'https://ntrs.nasa.gov/citations/19800005879', license: 'US Government work — public use permitted' },
    { id: 'nasa-tp1538-engine', title: 'NASA TP-1538 Table VI engine thrust (as in Stevens & Lewis, Aircraft Control and Simulation)', url: 'https://ntrs.nasa.gov/citations/19800005879', license: 'US Government work' },
    { id: 'est-mach', title: 'Estimated Mach effects (DATCOM/Raymer methods; anchored to Brandt et al. F-16 data, JSBSim f16 CDmach as cross-check)', notes: 'see docs/data-sources.md' },
    { id: 'est-config', title: 'Estimated configuration increments (speedbrake, flaps, gear)', notes: 'Raymer, DATCOM plain-flap method' },
    { id: 'usaf-f16', title: 'USAF F-16 Fighting Falcon fact sheet', url: 'https://www.af.mil/About-Us/Fact-Sheets/Display/Article/104505/f-16-fighting-falcon/' },
    { id: 'wiki-f16', title: 'Wikipedia: General Dynamics F-16 Fighting Falcon (specifications)', url: 'https://en.wikipedia.org/wiki/General_Dynamics_F-16_Fighting_Falcon' },
    { id: 'wiki-f110', title: 'Wikipedia: General Electric F110 (F110-GE-129 ratings)', url: 'https://en.wikipedia.org/wiki/General_Electric_F110' },
    { id: 'hellenic-manual', title: 'Hellenic AF F-16C/D flight manual T.O. GR1F-16CJ-1 (limits) and -1-1 performance charts as read on f-16.net', url: 'https://www.f-16.net/forum/viewtopic.php?f=23&t=59982' },
    { id: 'fg-f16', title: 'FlightGear F-16 (NikolaiVChr/f16) — model geometry, gear and reference points', url: 'https://github.com/NikolaiVChr/f16', license: 'GPL-2.0-or-later' },
    { id: 'mason-f16', title: 'W. H. Mason, Virginia Tech F-16 notes (climb 50 000 ft/min)', url: 'https://archive.aoe.vt.edu/mason/Mason_f/F16S04.pdf' },
  ],
  geometry: {
    // planform (estimated from three-views and the FG model): estimator back-test, procedural model, vapour effects
    planform: (({ notes: _notes, ...pf }) => pf)(JSON.parse(readFileSync('data/raw/f16c-planform.json', 'utf8'))),
    length_m: 15.06,
    span_m: 9.96,
    height_m: 4.88,
    wingArea_m2: 300 * FT * FT,
    mac_m: 11.32 * FT,
    aeroRefPoint_m: v3(aeroRef),
    pilotEye_m: fg(-3.967, 0, 0.749),
    contactPoints_m: [
      fg(1.59433, -4.60933, 0.007254),
      fg(1.59433, 4.60933, 0.007254),
      fg(4.84256, 0, 3.191),
      fg(4.339, 0, -0.54363),
      fg(-3.33582, 0, 1.12531),
      fg(-3.13074, 0, -0.87637),
      fg(-7.64508, 0, -0.16562),
      fg(0.56, -1.0, -0.95),
      fg(0.56, 1.0, -0.95),
      fg(-3.0, 0, -0.95),
    ],
    source: 'fg-f16 (reference points), wiki-f16 (dimensions)',
  },
  mass: {
    empty_kg: round(mEmpty, 1),
    cgEmpty_m: v3(cgEmpty),
    inertiaEmpty_kgm2: { Ixx: round(Ie.e[0], 1), Iyy: round(Ie.e[4], 1), Izz: round(Ie.e[8], 1), Ixz: round(-Ie.e[2], 1) },
    fixed: [{ id: 'pilot', mass_kg: mPilot, pos_m: v3(pilot) }],
    fuelTanks: [{ id: 'internal', capacity_kg: round(fuelCap, 1), pos_m: v3(fuelPos), inertiaPerKg_m2: v3(ipk) }],
    defaultFuelFraction: fuelRefFrac,
    source: 'nasa-tp1538 (inertia at 20 500 lb, scaled ×m), wiki-f16 (empty mass), usaf-f16 (fuel)',
    estimated: true,
    notes: `Inertia: TP-1538 values (Ix 9496, Iy 55814, Iz 63100, Ixz 982 slug·ft² at 20 500 lb) scaled by mass to the reference loading (${mRef.toFixed(0)} kg: empty + pilot + 50 % fuel); fuel carries the same inertia per kg. CG at 0.35 c̄ for the reference loading.`,
  },
  propulsion: {
    engines: [
      {
        id: 'F110-GE-129',
        pos_m: fg(4.6, 0, 0),
        axis: [1, 0, 0],
        thrust: { model: 'table', idle: 'T_idle', mil: 'T_mil', max: 'T_max', source: 'nasa-tp1538-engine, wiki-f110', estimated: true },
        spool: { model: 'stevens-lewis', timeScale: 1, milLever: 1 },
        afterburner: { lightOffDelay_s: 0.3, minStage: 0 },
        tsfc: {
          dry_kgPerNs: round(0.64 * TSFC_LB_LBF_H, 9),
          ab_kgPerNs: round(1.9 * TSFC_LB_LBF_H, 9),
          machSlope: 0.3,
          thetaExp: 0.5,
          source: 'wiki-f110 (0.64 / 1.9 lb/(lbf·h)); Mach/θ correction from Mattingly',
          estimated: true,
        },
        nozzle: { radius_m: 0.55, areaRatio: { idle: 0.85, mil: 0.6, maxAB: 1.0 } },
        tvc: null,
        rotorH_kgm2s: round(160 * SLUG_FT2, 2),
        source: 'nasa-tp1538 (rotor momentum 160 slug·ft²/s)',
      },
    ],
    throttle: { abDetent: 1.0, max: 1.1 },
    tables: engTables,
  },
  effectors: [
    { id: 'stab_L', kind: 'stabilator', min_deg: -25, max_deg: 25, rate_degs: 60, tau_s: 0.0495, source: 'nasa-tp1538' },
    { id: 'stab_R', kind: 'stabilator', min_deg: -25, max_deg: 25, rate_degs: 60, tau_s: 0.0495, source: 'nasa-tp1538' },
    { id: 'ail_L', kind: 'flaperon', min_deg: -21.5, max_deg: 21.5, rate_degs: 80, tau_s: 0.0495, source: 'nasa-tp1538' },
    { id: 'ail_R', kind: 'flaperon', min_deg: -21.5, max_deg: 21.5, rate_degs: 80, tau_s: 0.0495, source: 'nasa-tp1538' },
    { id: 'rudder', kind: 'rudder', min_deg: -30, max_deg: 30, rate_degs: 120, tau_s: 0.0495, source: 'nasa-tp1538' },
    { id: 'lef_L', kind: 'lef', min_deg: -2, max_deg: 25, rate_degs: 25, tau_s: 0.136, source: 'nasa-tp1538' },
    { id: 'lef_R', kind: 'lef', min_deg: -2, max_deg: 25, rate_degs: 25, tau_s: 0.136, source: 'nasa-tp1538' },
    { id: 'speedbrake', kind: 'speedbrake', min_deg: 0, max_deg: 60, rate_degs: 30, tau_s: 0.1, source: 'nasa-tp1538 (60° max); rate estimated', estimated: true },
  ],
  aero: {
    ref: { S_m2: round(300 * FT * FT, 5), b_m: round(30 * FT, 5), cbar_m: round(11.32 * FT, 5) },
    inputs: {
      dh_deg: { stab_L: 0.5, stab_R: 0.5 },
      da_deg: { ail_R: 0.5, ail_L: -0.5 },
      dr_deg: { rudder: 1 },
      dlef_deg: { lef_L: 0.5, lef_R: 0.5 },
      dtef_deg: { ail_L: 0.5, ail_R: 0.5 },
      dsb_deg: { speedbrake: 1 },
    },
    build,
    tables,
    highAlpha: {
      validAlpha_deg: [-20, 90],
      validBeta_deg: [-30, 30],
      blend_deg: 10,
      flatPlate: { CNmax: 2.1, CYmax: 0.8, CA0: 0.03, xcp_frac_cbar: [0.0, 0.29], Cmq: -6, Clp: -0.3, Cnr: -0.3 },
      source: 'NASA data at α=90° (CZ≈−2.14, Cm/CZ≈0.29) used to size the flat-plate model',
      estimated: true,
    },
    knobs: { waveDrag: 1 },
    source: 'nasa-tp1538',
  },
  fcs: {
    type: 'fbw-ndi',
    limits: {
      nzMax: 9,
      nzMin: -3,
      alphaMax_deg: 25.5,
      alphaGReduction: [
        { alpha_deg: 15, slope_g_per_deg: 0.322 },
        { alpha_deg: 20.4, slope_g_per_deg: 1.0 },
      ],
      alphaLimiterSwitchable: true,
      alphaLimiterSwitchGameOnly: true,
      alphaMaxLimiterOff_deg: 120,
      qMaxLimiterOff_degs: 90,
      nzMaxGearDown: 4,
      betaMax_deg: 10,
      source:
        'nasa-tp1538 App. A (AoA limiter 0.322 g/deg 15–20.4°, 1.322 g/deg above); hellenic-manual (+9 g, ≈25.5° at 1 g); limiter switch (L): game override — the real F-16 FCS cannot switch its AoA limiter off (its manual pitch override only serves deep-stall recovery); pull-through values as the Su-27/Su-57/F-22 (120°, 90°/s), estimated',
    },
    pitch: { kq: 5, wnz: 2.0, kalpha: 2.0, qMax_degs: 30, vMin_ms: 70 },
    roll: { kp: 4, pMax_degs: 308, pMaxQbarTable: 'f16_pmax_qbar', pMaxAlphaTable: 'f16_pmax_alpha' },
    yaw: { kr: 3, kbeta: 1.5, betaCmdMax_deg: 8, pedalFade_deg: [20, 30] },
    allocation: {
      roll: { ail_R: 1, ail_L: -1, stab_R: 0.25, stab_L: -0.25 },
      pitch: { stab_L: 1, stab_R: 1 },
      yaw: { rudder: 1 },
      speedbrake: { speedbrake: 60 },
      flap: { ail_L: 20, ail_R: 20 },
    },
    channelLimits: { roll: [-21.5, 21.5], pitch: [-25, 25], yaw: [-30, 30] },
    schedules: [
      {
        effectors: ['lef_L', 'lef_R'],
        type: 'linear',
        terms: { alpha_deg: 1.38, qbar_ps: -9.05 },
        bias_deg: 1.45,
        leadLag: { lead_s: 2 / 7.25, lag_s: 1 / 7.25 },
        min_deg: 0,
        max_deg: 25,
        groundValue_deg: -2,
        source: 'nasa-tp1538 App. A: δlef = 1.38·(2s+7.25)/(s+7.25)·α − 9.05·q̄/ps + 1.45',
      },
    ],
    tvcBlend: 'none',
    source: 'nasa-tp1538, hellenic-manual',
    notes: 'Differential stabilator (δa/4) is driven for visual fidelity only: the TP-1538 δa tables already contain the roll power of the ganged flaperon + differential tail.',
  },
  gear: {
    units: [
      { id: 'nose', attach_m: fg(-3.02153, 0, -1.91735 + 0.55), stroke_m: 0.3, length_m: 0.55, k_Npm: round(17250 * LBF / FT, 0), c_Nspm: round(4250 * LBF / FT, 0), tireRadius_m: 0.28, steerMax_deg: 32, brake: false, rollingFriction: 0.02, brakeFriction: 0.5, lateralFriction: 0.6 },
      { id: 'left', attach_m: fg(0.56097, -1.16952, -1.79705 + 0.55), stroke_m: 0.25, length_m: 0.55, k_Npm: round(37500 * LBF / FT, 0), c_Nspm: round(7500 * LBF / FT, 0), tireRadius_m: 0.34, steerMax_deg: 0, brake: true, rollingFriction: 0.02, brakeFriction: 0.5, lateralFriction: 0.8 },
      { id: 'right', attach_m: fg(0.56097, 1.18118, -1.79705 + 0.55), stroke_m: 0.25, length_m: 0.55, k_Npm: round(37500 * LBF / FT, 0), c_Nspm: round(7500 * LBF / FT, 0), tireRadius_m: 0.34, steerMax_deg: 0, brake: true, rollingFriction: 0.02, brakeFriction: 0.5, lateralFriction: 0.8 },
    ],
    retractTime_s: 5,
    dragArea_m2: 0.7,
    maxSinkRate_ms: 4.0,
    nwsFade_ms: [8, 40],
    nwsHighSpeed: 0.15,
    source: 'fg-f16 (contact points, spring/damper, friction); touchdown limit ≈13 ft/s (USAF land-based design sink rate 10 ft/s + margin, estimated); NWS fade estimated',
    estimated: true,
  },
  model: {
    path: 'models/f16c.glb',
    license: 'GPL-2.0-or-later (FlightGear F-16, Erik Hofman et al.)',
    source: 'https://github.com/NikolaiVChr/f16',
    transform: { axes: ['-x', '-z', '-y'], scale: 1, offset_m: [0, 0, 0] },
    paint: {
      albedoScale: 0.39,
      roughness: 0.55,
      source: 'the texture averages linear reflectance 0.645 (near white); the F-16 greys FS 36118 / 36270 / 36375 are about 0.09 / 0.24 / 0.38 — 0.25 overall',
    },
    canopy: {
      tint: [0.82, 0.64, 0.32],
      source: 'F-16C Block 40/50: gold-tinted (indium-tin-oxide coated) canopy',
    },
    // node map produced by tools/convert-fg.ts (hinges from the FlightGear XML animations), reviewed
    nodes: JSON.parse(readFileSync('data/raw/f16c-model-nodes.json', 'utf8')),
  },
  cockpit: {
    stick: 'side',
    windscreenFrame: false,
    panel: [0.06, 0.065, 0.07],
    helmet: [0.16, 0.17, 0.15],
    source: 'F-16: one-piece bubble canopy without a forward bow, right-hand side stick, FS 36231 dark grey cockpit; HGU-55/P helmet (grey) with JHMCS',
  },
  effects: { wingtips_m: [fg(1.59433, -4.75, 0.0), fg(1.59433, 4.75, 0.0)] },
  hud: { units: 'metric' },
  // air-to-air stores: wingtip launchers (stations 1/9, on the model's wingtip rails), LAU-129 rails on the outer and
  // middle wing pylons (2/8, 3/7; the model has no pylons: drawn), M61A1 with 511 rounds in the left strake
  stores: {
    stations: [
      { id: 'tipL', pos_m: [-1.2, -4.95, 0.05], launch: 'rail', types: ['aim120c', 'aim120d', 'aim9x'] },
      { id: 'outerL', pos_m: [-1.0, -3.8, 0.55], launch: 'rail', types: ['aim9x', 'aim120c', 'aim120d'], pylon_m: 0.16 },
      { id: 'midL', pos_m: [-0.6, -2.9, 0.7], launch: 'rail', types: ['aim120c', 'aim120d', 'aim9x'], pylon_m: 0.28 },
      { id: 'midR', pos_m: [-0.6, 2.9, 0.7], launch: 'rail', types: ['aim120c', 'aim120d', 'aim9x'], pylon_m: 0.28 },
      { id: 'outerR', pos_m: [-1.0, 3.8, 0.55], launch: 'rail', types: ['aim9x', 'aim120c', 'aim120d'], pylon_m: 0.16 },
      { id: 'tipR', pos_m: [-1.2, 4.95, 0.05], launch: 'rail', types: ['aim120c', 'aim120d', 'aim9x'] },
    ],
    bays: [],
    loadouts: {
      'air-to-air': { tipL: 'aim120c', outerL: 'aim9x', midL: 'aim120c', midR: 'aim120c', outerR: 'aim9x', tipR: 'aim120c' },
      'air-to-air · 120D': { tipL: 'aim120d', outerL: 'aim9x', midL: 'aim120d', midR: 'aim120d', outerR: 'aim9x', tipR: 'aim120d' },
    },
    defaultLoadout: 'air-to-air',
    gun: { type: 'm61a1', pos_m: [3.2, -0.85, -0.25], rounds: 511 },
    source: 'f16-flight-manual style air-to-air load (2 AIM-120 on the wingtips, 2 AIM-9X outboard, 2 AIM-120 on the middle stations); wingtip positions from the model\'s wingtip launchers, pylon stations estimated from the planform; M61A1 511 rounds',
    estimated: true,
  },
  signature: {"rcs_m2": {"front": 1.2, "side": 6, "rear": 3, "top": 10, "bottom": 10}, "bandFactor": {"x": 1, "s": 1.05, "vhf": 1.1}, "ir": {"mil": 1.0, "idle": 0.25, "ab": 6, "front": 0.15, "side": 0.5, "skinScale": 1.0}, "source": "open-literature estimates (frontal ≈1.2 m² clean; side and planform aspects larger)", "estimated": true},
  sensors: {"radar": {"name": "AN/APG-68(V)9", "type": "msa", "band": "x", "range_km": 72, "refRcs_m2": 1, "az_deg": 60, "el_deg": 60, "notch_ms": 30, "tracks": 10, "lpi": false, "lpiFactor": 1.0, "eccm": 1.25}, "rwr": {"name": "AN/ALR-56M", "sensitivity": 1.5, "lpiIntercept": 1.0, "elLimit_deg": 55, "bands": ["x", "s"]}, "source": "mechanically scanned pulse-Doppler radar, ≈72 km against 1 m² (open-literature estimate); no IRST", "estimated": true},
  performanceTargets: [
    { id: 'vmax_sl', metric: 'vmaxLevel', level: 'A', alt_m: 0, value: 1.2, unit: 'mach', condition: { fuelFraction: 0.5, throttle: 'max' }, tol: 0.15, source: 'wiki-f16 (Mach 1.2 / 800 kt at sea level)' },
    { id: 'vmax_11km', metric: 'vmaxLevel', level: 'A', alt_m: 11000, value: 2.0, unit: 'mach', condition: { fuelFraction: 0.5, throttle: 'max' }, tol: 0.15, source: 'wiki-f16 (Mach 2.05 at 40 000 ft clean) — 11 km taken as Mach 2.0' },
    { id: 'stall_alpha', metric: 'stallAlpha', level: 'A', alt_m: 3000, mach: 0.3, value: 35, unit: 'deg', tol: 0.15, source: 'nasa-tp1538 (CLmax near α 35°)' },
    { id: 'sustained_turn_sl', metric: 'sustainedTurnRate', level: 'A', alt_m: 0, mach: 0.7, value: 21.5, unit: 'deg/s', condition: { mass_kg: 22000 * LBM, throttle: 'max' }, tol: 0.15, source: 'hellenic-manual -1-1 charts as read on f-16.net (21.5–21.75°/s at 9 g, M0.69–0.70, 22 000 lb, DI 0) — secondary source' },
    { id: 'instant_turn_sl', metric: 'instantTurnRate', level: 'R', alt_m: 0, mach: 0.54, value: 24.9, unit: 'deg/s', condition: { mass_kg: 22000 * LBM }, tol: 0.15, source: 'hellenic-manual charts (forum reading)' },
    { id: 'climb_sl', metric: 'climbRate', level: 'R', alt_m: 0, value: 254, unit: 'm/s', condition: { fuelFraction: 0.5, throttle: 'max' }, tol: 0.15, source: 'mason-f16 / usaf-f16: 50 000 ft/min, conditions not stated → report only' },
    { id: 'alpha_limit', metric: 'alphaLimit', level: 'A', alt_m: 3000, mach: 0.4, value: 25.5, unit: 'deg', tol: 0.15, source: 'hellenic-manual (Cat I ≈25.5° at 1 g)' },
  ],
  calibration: { knobs: { thrustScale: 1, waveDrag: 1 }, notes: 'F-16 low-speed NASA data is not calibrated; only estimated parts (wave drag, M>1 thrust lapse TR) may be tuned.', tool: 'tools/calibrate.ts' },
};

  // validate & assemble
  const parsed = AircraftS.parse(applyCombatData({
    ...aircraft,
    aero: {
      ...aircraft.aero,
      tables: {
        ...aircraft.aero.tables,
        f16_pmax_qbar: T(['qbar'], [[0, 2000, 5000, 10000, 20000]], [0.3, 0.45, 0.7, 0.9, 1.0], 'est-fcs', { estimated: true, notes: 'roll-rate command authority vs dynamic pressure' }),
        f16_pmax_alpha: T(['alpha_deg'], [[0, 10, 15, 20, 25, 30]], [1, 1, 0.8, 0.55, 0.35, 0.25], 'est-fcs', { estimated: true, notes: 'F-16 roll-rate limiting with AoA (TP-1538 App. A schedule shape)' }),
      },
    },
    sources: [...aircraft.sources, { id: 'est-fcs', title: 'Estimated FCS schedules (shape from TP-1538 App. A)' }],
  }));
  return parsed;
}

if (process.argv[1] && process.argv[1].endsWith('import-f16-nasa.ts')) {
  const TR = argVal('--tr', DEFAULT_TR);
  const parsed = buildF16Aircraft(TR);
  writeFileSync('data/aircraft/f16c.json', formatAircraftJson(parsed));
  console.log(`wrote data/aircraft/f16c.json: ${Object.keys(parsed.aero.tables).length} aero tables, ref mass ${mRef.toFixed(1)} kg, TR=${TR}`);
  console.log('cgEmpty', v3(cgEmpty), 'Iempty', parsed.mass.inertiaEmpty_kgm2);
}
