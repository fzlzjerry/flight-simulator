/**
 * International Standard Atmosphere (ICAO Doc 7488 / US Std 1976), valid 0–51 km geopotential.
 * The simulator requirement is 0–20 km; layers above are included so the model never leaves its domain.
 * Inputs are GEOMETRIC altitude above MSL (m); converted to geopotential internally.
 */
import { G0, R_EARTH } from './units';

export const GAMMA = 1.4;
export const R_AIR = 287.05287; // J/(kg·K)
export const T0 = 288.15;
export const P0 = 101325;
export const RHO0 = P0 / (R_AIR * T0); // 1.225 kg/m³
export const A0 = Math.sqrt(GAMMA * R_AIR * T0); // 340.294 m/s

interface Layer {
  h: number; // base geopotential altitude (m)
  T: number; // base temperature (K)
  L: number; // lapse rate (K/m)
  P: number; // base pressure (Pa), filled below
}

const LAYERS: Layer[] = [
  { h: 0, T: 288.15, L: -0.0065, P: P0 },
  { h: 11000, T: 216.65, L: 0, P: 0 },
  { h: 20000, T: 216.65, L: 0.001, P: 0 },
  { h: 32000, T: 228.65, L: 0.0028, P: 0 },
  { h: 47000, T: 270.65, L: 0, P: 0 },
  { h: 51000, T: 270.65, L: -0.0028, P: 0 },
];
// Fill base pressures by integrating the hydrostatic equation layer by layer.
for (let i = 1; i < LAYERS.length; i++) {
  const b = LAYERS[i - 1];
  LAYERS[i].P = layerPressure(b, LAYERS[i].h);
}

function layerPressure(b: Layer, H: number): number {
  const dh = H - b.h;
  if (b.L === 0) return b.P * Math.exp((-G0 * dh) / (R_AIR * b.T));
  const T = b.T + b.L * dh;
  return b.P * Math.pow(T / b.T, -G0 / (R_AIR * b.L));
}

export interface AtmosphereState {
  /** geometric altitude used (m) */
  alt: number;
  /** temperature (K) */
  T: number;
  /** static pressure (Pa) */
  P: number;
  /** density (kg/m³) */
  rho: number;
  /** speed of sound (m/s) */
  a: number;
  /** dynamic viscosity (Pa·s), Sutherland */
  mu: number;
  /** density ratio σ = ρ/ρ0 */
  sigma: number;
  /** pressure ratio δ = P/P0 */
  delta: number;
  /** temperature ratio θ = T/T0 */
  theta: number;
}

export const geopotential = (h: number): number => (R_EARTH * h) / (R_EARTH + h);

/** Evaluate ISA at geometric altitude h (m). Clamped to [-2000, 80000] for robustness. */
export function isa(h: number, out: AtmosphereState = newAtmosphereState()): AtmosphereState {
  const hc = Math.min(Math.max(h, -2000), 80000);
  const H = geopotential(hc);
  let i = LAYERS.length - 1;
  while (i > 0 && H < LAYERS[i].h) i--;
  const b = LAYERS[i];
  const T = b.T + b.L * (H - b.h);
  const P = layerPressure(b, H);
  const rho = P / (R_AIR * T);
  out.alt = hc;
  out.T = T;
  out.P = P;
  out.rho = rho;
  out.a = Math.sqrt(GAMMA * R_AIR * T);
  out.mu = (1.458e-6 * Math.pow(T, 1.5)) / (T + 110.4);
  out.sigma = rho / RHO0;
  out.delta = P / P0;
  out.theta = T / T0;
  return out;
}

export function newAtmosphereState(): AtmosphereState {
  return { alt: 0, T: T0, P: P0, rho: RHO0, a: A0, mu: 1.789e-5, sigma: 1, delta: 1, theta: 1 };
}

/** Gravity magnitude at geometric altitude h, inverse-square from the ISA reference radius. */
export const gravity = (h: number): number => {
  const k = R_EARTH / (R_EARTH + h);
  return G0 * k * k;
};

/** Gravitational potential per unit mass consistent with gravity(h): Φ = g0·R·h/(R+h) (= g0 × geopotential). */
export const gravityPotential = (h: number): number => G0 * geopotential(h);

/** Pitot impact pressure qc for Mach M at static pressure P (Rayleigh pitot formula above M1). */
export function impactPressure(M: number, P: number): number {
  if (M <= 1) return P * (Math.pow(1 + 0.2 * M * M, 3.5) - 1);
  const M2 = M * M;
  return P * ((166.9215801 * Math.pow(M, 7)) / Math.pow(7 * M2 - 1, 2.5) - 1);
}

/** Calibrated airspeed from impact pressure (sea-level standard reference). */
export function casFromImpactPressure(qc: number): number {
  const r = qc / P0;
  // subsonic CAS formula
  const vSub = A0 * Math.sqrt(5 * (Math.pow(r + 1, 2 / 7) - 1));
  if (vSub <= A0) return vSub;
  // supersonic: invert Rayleigh relation for "calibrated Mach" by fixed-point iteration
  let m = vSub / A0;
  for (let k = 0; k < 30; k++) {
    m = 0.881285 * Math.sqrt((r + 1) * Math.pow(1 - 1 / (7 * m * m), 2.5));
  }
  return m * A0;
}

/** Equivalent airspeed. */
export const eas = (tas: number, rho: number): number => tas * Math.sqrt(rho / RHO0);
