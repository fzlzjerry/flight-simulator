/**
 * Point-performance analysis computed from the SAME 6-DOF force model the simulator integrates
 * (aero tables + engine tables + mass model), via trims and quasi-static force balances.
 */
import type { Aircraft } from '../Aircraft';
import { trimLevel, setMass } from '../trim';
import { isa } from '../atmosphere';
import { DEG, G0, RAD } from '../units';

export interface Loading {
  mass?: number;
  fuelFraction?: number;
}

function applyLoading(ac: Aircraft, l: Loading): void {
  if (l.mass !== undefined) setMass(ac, l.mass);
  else ac.massModel.setFuelFraction(l.fuelFraction ?? ac.data.mass.defaultFuelFraction);
}

/** Total available thrust (N) at alt/Mach for power level (100 = max AB, 50 = MIL). */
export function thrustAvailable(ac: Aircraft, alt: number, mach: number, power: number): number {
  const atm = isa(alt);
  return ac.engines.reduce((s, e) => s + e.thrustAt(atm, mach, power), 0);
}

/** Thrust required for steady flight (N) at alt/V and flight path γ. NaN if no trim. */
export function thrustRequired(ac: Aircraft, alt: number, V: number, gamma = 0, l: Loading = {}): number {
  applyLoading(ac, l);
  const r = trimLevel(ac, { alt, V, gamma, thrustFree: true, mass: ac.massModel.mass });
  return r.converged ? r.thrust : NaN;
}

/** Maximum level-flight Mach at `alt` for the given power (100 = max AB, 50 = MIL). */
export function vmaxLevel(ac: Aircraft, alt: number, power = 100, l: Loading = {}): { mach: number; V: number } {
  const a = isa(alt).a;
  const excess = (M: number) => {
    const Tr = thrustRequired(ac, alt, M * a, 0, l);
    return Number.isNaN(Tr) ? -1 : thrustAvailable(ac, alt, M, power) - Tr;
  };
  let hiM = 3.0;
  // scan down from high Mach to the first speed with positive excess thrust
  let M = hiM;
  let ex = excess(M);
  while (ex < 0 && M > 0.3) {
    hiM = M;
    M -= 0.05;
    ex = excess(M);
  }
  if (ex < 0) return { mach: NaN, V: NaN };
  let lo = M,
    hi = hiM;
  for (let i = 0; i < 25; i++) {
    const mid = 0.5 * (lo + hi);
    if (excess(mid) >= 0) lo = mid;
    else hi = mid;
  }
  return { mach: lo, V: lo * a };
}

export interface StaticPoint {
  alpha: number; // rad
  CL: number;
  CD: number;
  trimmed: boolean;
  uPitch: number;
}

/**
 * Quasi-static pitch-trimmed aero at α (no rotation rates): pitch channel solved for zero pitching moment
 * about the CG including the thrust moment of `thrust` (N).
 */
export function staticPoint(ac: Aircraft, alt: number, V: number, alpha: number, thrust: number, l: Loading = {}): StaticPoint {
  applyLoading(ac, l);
  const fuel = ac.massModel.fuelCapacity > 0 ? ac.massModel.fuelMass / ac.massModel.fuelCapacity : 0;
  const lim = ac.data.fcs.channelLimits.pitch;
  const my = (u: number) => {
    ac.thrustOverride = thrust;
    ac.spawn({ pos: [0, 0, -alt], V, heading: 0, gamma: 0, alpha, u: [0, u, 0], fuelFraction: fuel, power: 50 });
    return ac.forces.totalM.y;
  };
  let lo = lim[0],
    hi = lim[1];
  let mlo = my(lo);
  const mhi = my(hi);
  let u: number;
  let trimmed = true;
  if (mlo === 0 || mhi === 0) {
    u = mlo === 0 ? lo : hi;
  } else if (Math.sign(mlo) === Math.sign(mhi)) {
    trimmed = false;
    u = Math.abs(mlo) < Math.abs(mhi) ? lo : hi;
  } else {
    for (let i = 0; i < 40; i++) {
      const mid = 0.5 * (lo + hi);
      const mm = my(mid);
      if (Math.sign(mm) === Math.sign(mlo)) {
        lo = mid;
        mlo = mm;
      } else {
        hi = mid;
      }
    }
    u = 0.5 * (lo + hi);
  }
  my(u);
  ac.thrustOverride = null;
  return { alpha, CL: ac.coeffs.CL, CD: ac.coeffs.CD, trimmed, uPitch: u };
}

/** α of maximum trimmed CL at alt/Mach. */
export interface StallPeak {
  alpha: number;
  CLmax: number;
  trimmed: boolean;
  geometricAlpha: number;
  geometricCLmax: number;
}

export function stallAlpha(ac: Aircraft, alt: number, mach: number, l: Loading = {}): StallPeak {
  const V = mach * isa(alt).a;
  const best = { alpha: NaN, CLmax: NaN, trimmed: false, geometricAlpha: NaN, geometricCLmax: NaN };
  const sample = (a: number) => {
    const p = staticPoint(ac, alt, V, a * DEG, 0, l);
    if (p.trimmed && (!best.trimmed || p.CL > best.CLmax)) { best.trimmed = true; best.alpha = p.alpha; best.CLmax = p.CL; }
    ac.thrustOverride = 0;
    ac.spawn({ pos: [0, 0, -alt], V, heading: 0, alpha: p.alpha, u: [0, 0, 0], power: 50, fuelFraction: ac.massModel.fuelMass / Math.max(1, ac.massModel.fuelCapacity) });
    ac.thrustOverride = null;
    if (Number.isNaN(best.geometricCLmax) || ac.coeffs.CL > best.geometricCLmax) {
      best.geometricAlpha = p.alpha; best.geometricCLmax = ac.coeffs.CL;
    }
  };
  for (let a = 0; a <= 70; a++) sample(a);
  for (const center of new Set([best.alpha, best.geometricAlpha])) {
    for (let d = -9; d <= 9 && Number.isFinite(center); d++) sample(Math.max(0, Math.min(70, center * RAD + d / 10)));
  }
  return best;
}

export interface TurnResult {
  rate: number; // rad/s
  n: number;
  alpha: number;
  limitedBy: 'thrust' | 'g' | 'alpha' | 'cl';
}

/** Load factor the airframe can reach at α (lift + thrust component) and the FCS limit there. */
function turnPoints(ac: Aircraft, alt: number, mach: number, power: number, l: Loading) {
  applyLoading(ac, l);
  const atm = isa(alt);
  const V = mach * atm.a;
  const qS = 0.5 * atm.rho * V * V * ac.aero.ref.S;
  const W = ac.massModel.mass * G0;
  const T = thrustAvailable(ac, alt, mach, power);
  const aLim = ac.fcs.alphaLimit(mach, true);
  const pts: { a: number; n: number; ex: number; nLim: number }[] = [];
  for (let a = 0; a <= Math.min(aLim * RAD, 60) + 1e-9; a += 0.5) {
    const p = staticPoint(ac, alt, V, a * DEG, T, l);
    if (!p.trimmed && a > 5) break;
    const ar = a * DEG;
    const n = (qS * p.CL + T * Math.sin(ar)) / W;
    const ex = T * Math.cos(ar) - qS * p.CD;
    pts.push({ a: ar, n, ex, nLim: ac.fcs.nzLimitAt(a) });
  }
  return { pts, V, W };
}

export function sustainedTurn(ac: Aircraft, alt: number, mach: number, power = 100, l: Loading = {}): TurnResult {
  const { pts, V } = turnPoints(ac, alt, mach, power, l);
  let best: TurnResult = { rate: 0, n: 1, alpha: 0, limitedBy: 'thrust' };
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i];
    let n = p.n,
      lim: TurnResult['limitedBy'] = 'cl';
    if (p.ex < 0) {
      // interpolate the zero-excess point between i-1 and i
      if (i === 0) break;
      const q = pts[i - 1];
      const t = q.ex / (q.ex - p.ex);
      n = q.n + (p.n - q.n) * t;
      lim = 'thrust';
      const nl = q.nLim + (p.nLim - q.nLim) * t;
      if (n > nl) {
        n = nl;
        lim = 'g';
      }
      if (n > best.n) best = { n, rate: (G0 * Math.sqrt(Math.max(n * n - 1, 0))) / V, alpha: q.a + (p.a - q.a) * t, limitedBy: lim };
      break;
    }
    if (n > p.nLim) {
      n = p.nLim;
      lim = 'g';
    }
    if (n > best.n) best = { n, rate: (G0 * Math.sqrt(Math.max(n * n - 1, 0))) / V, alpha: p.a, limitedBy: i === pts.length - 1 ? 'alpha' : lim };
  }
  return best;
}

export function instantTurn(ac: Aircraft, alt: number, mach: number, l: Loading = {}): TurnResult {
  const { pts, V } = turnPoints(ac, alt, mach, 100, l);
  let best: TurnResult = { rate: 0, n: 1, alpha: 0, limitedBy: 'cl' };
  for (const p of pts) {
    const n = Math.min(p.n, p.nLim);
    if (n > best.n) best = { n, alpha: p.a, rate: (G0 * Math.sqrt(Math.max(n * n - 1, 0))) / V, limitedBy: p.n > p.nLim ? 'g' : 'cl' };
  }
  return best;
}

/** Best steady climb rate (m/s) at alt with the given power, maximized over airspeed. */
export function climbRate(ac: Aircraft, alt: number, power = 100, l: Loading = {}): { rate: number; V: number; gamma: number } {
  const atm = isa(alt);
  let best = { rate: 0, V: 0, gamma: 0 };
  for (let V = 120; V <= 1.3 * atm.a; V += 15) {
    const M = V / atm.a;
    const Ta = thrustAvailable(ac, alt, M, power);
    let lo = 0,
      hi = 89 * DEG;
    const Tr = (g: number) => thrustRequired(ac, alt, V, g, l);
    if (!(Ta > Tr(0))) continue;
    if (Ta > Tr(hi)) lo = hi;
    else
      for (let i = 0; i < 18; i++) {
        const mid = 0.5 * (lo + hi);
        const t = Tr(mid);
        if (Number.isNaN(t) || Ta < t) hi = mid;
        else lo = mid;
      }
    const rate = V * Math.sin(lo);
    if (rate > best.rate) best = { rate, V, gamma: lo };
  }
  return best;
}
