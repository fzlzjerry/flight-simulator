/** Unit conversion constants (exact definitions where they exist). Internal physics is pure SI. */
export const FT = 0.3048; // m per ft
export const LBF = 4.4482216152605; // N per lbf
export const LBM = 0.45359237; // kg per lb (mass)
export const SLUG = LBF / FT; // kg per slug = 14.593902937...
export const SLUG_FT2 = SLUG * FT * FT; // kg·m² per slug·ft²
export const KT = 1852 / 3600; // m/s per knot
export const KMH = 1 / 3.6; // m/s per km/h
export const NM = 1852; // m per nautical mile
export const DEG = Math.PI / 180; // rad per degree
export const RAD = 180 / Math.PI; // degree per rad
export const G0 = 9.80665; // standard gravity, m/s²
export const KGF = G0; // N per kgf
export const R_EARTH = 6356766; // m, ISA geopotential radius

/** TSFC lb/(lbf·h) → kg/(N·s) */
export const TSFC_LB_LBF_H = LBM / LBF / 3600;
/** TSFC kg/(kgf·h) → kg/(N·s) */
export const TSFC_KG_KGF_H = 1 / KGF / 3600;

export const clamp = (v: number, lo: number, hi: number): number => (v < lo ? lo : v > hi ? hi : v);
export const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;
export const smoothstep = (e0: number, e1: number, x: number): number => {
  // a zero-width ramp from data (e.g. a fade given as [v, v]) is a step, not 0/0
  if (e1 === e0) return x < e0 ? 0 : 1;
  const t = clamp((x - e0) / (e1 - e0), 0, 1);
  return t * t * (3 - 2 * t);
};
/** Wrap angle to (−π, π]. */
export const wrapPi = (a: number): number => {
  let r = a % (2 * Math.PI);
  if (r <= -Math.PI) r += 2 * Math.PI;
  else if (r > Math.PI) r -= 2 * Math.PI;
  return r;
};
