/**
 * Steady straight-flight trim: find α, β, engine power and the three FCS channel values such that all six
 * body-axis accelerations vanish (u̇ = v̇ = ẇ = ṗ = q̇ = ṙ = 0) for a given altitude, airspeed and
 * flight-path angle, wings level. Newton–Raphson with a finite-difference Jacobian and backtracking.
 * Trim only constructs an initial condition; it never acts on a running simulation.
 */
import type { Aircraft } from './Aircraft';
import { Vec3 } from './math/vec3';
import { isa } from './atmosphere';
import { DEG, G0 } from './units';

export interface TrimRequest {
  alt: number; // m MSL
  V: number; // true airspeed m/s
  gamma?: number; // rad
  heading?: number; // rad
  fuelFraction?: number;
  /** override total mass by adjusting fuel (kg) */
  mass?: number;
  gearDown?: boolean;
  flaps?: number;
  /** position (N, E) for the spawn; altitude comes from `alt` */
  north?: number;
  east?: number;
  /** analysis mode: solve for total thrust (N) directly instead of engine power (allows any thrust) */
  thrustFree?: boolean;
}

export interface TrimResult {
  converged: boolean;
  alpha: number;
  beta: number;
  power: number;
  u: [number, number, number];
  residual: number;
  iterations: number;
  thrust: number;
  CL: number;
  CD: number;
  lever: number;
}

const ANG_W = 10; // weight of angular accelerations (rad/s²) vs linear (m/s²) in the residual

/** Adjust fuel so that total mass equals `mass` (clamped to tank capacity). */
export function setMass(ac: Aircraft, mass: number): void {
  const mm = ac.massModel;
  const dry = mm.mass - mm.fuelMass;
  const cap = mm.fuelCapacity;
  mm.setFuelFraction(cap > 0 ? (mass - dry) / cap : 0);
}

export function trimLevel(ac: Aircraft, req: TrimRequest, maxIter = 60): TrimResult {
  const gamma = req.gamma ?? 0;
  if (req.mass !== undefined) setMass(ac, req.mass);
  else if (req.fuelFraction !== undefined) ac.massModel.setFuelFraction(req.fuelFraction);
  const fuelFrac = ac.massModel.fuelCapacity > 0 ? ac.massModel.fuelMass / ac.massModel.fuelCapacity : 0;
  const atm = isa(req.alt);
  const qS = 0.5 * atm.rho * req.V * req.V * ac.aero.ref.S;
  const W = ac.massModel.mass * G0;
  const cl0 = (W * Math.cos(gamma)) / qS;
  const free = !!req.thrustFree;
  // x[2]: engine power level (0..100) or, in thrust-free mode, total thrust in kN
  const x = [Math.min(Math.max(cl0 / 3.5, -0.1), 0.5), 0, free ? (0.05 * W) / 1000 : 40, 0, 0, 0];
  const lo = [-15 * DEG, -10 * DEG, free ? -500 : 0, ...chLo(ac)];
  const hi = [40 * DEG, 10 * DEG, free ? 5000 : 100, ...chHi(ac)];
  const vd = new Vec3(),
    wd = new Vec3();
  const resid = (xx: number[], out: number[]) => {
    ac.thrustOverride = free ? xx[2] * 1000 : null;
    ac.spawn({
      pos: [req.north ?? 0, req.east ?? 0, -req.alt],
      V: req.V,
      heading: req.heading ?? 0,
      gamma,
      alpha: xx[0],
      beta: xx[1],
      power: free ? 50 : xx[2],
      u: [xx[3], xx[4], xx[5]],
      fuelFraction: fuelFrac,
      gearDown: req.gearDown,
    });
    if (req.flaps) {
      ac.cmd.flaps = req.flaps;
      ac.placeEffectors([xx[3], xx[4], xx[5]]);
    }
    ac.accelerations(vd, wd);
    out[0] = vd.x;
    out[1] = vd.y;
    out[2] = vd.z;
    out[3] = wd.x * ANG_W;
    out[4] = wd.y * ANG_W;
    out[5] = wd.z * ANG_W;
    return out;
  };
  const norm = (f: number[]) => Math.max(...f.map(Math.abs));
  const f = resid(x, new Array(6));
  let r = norm(f);
  let it = 0;
  const h = [1e-5, 1e-5, free ? 1e-3 : 1e-3, 1e-3, 1e-3, 1e-3];
  const J = Array.from({ length: 6 }, () => new Array(6).fill(0));
  const fp = new Array(6);
  for (; it < maxIter && r > 1e-9; it++) {
    for (let j = 0; j < 6; j++) {
      const xs = x.slice();
      // one-sided step toward the interior
      const step = xs[j] + h[j] <= hi[j] ? h[j] : -h[j];
      xs[j] += step;
      resid(xs, fp);
      for (let i = 0; i < 6; i++) J[i][j] = (fp[i] - f[i]) / step;
    }
    const dx = solveN(J, f.map((v) => -v));
    if (!dx) break;
    let lambda = 1;
    let improved = false;
    for (let ls = 0; ls < 12; ls++) {
      const xn = x.map((v, i) => Math.min(Math.max(v + lambda * dx[i], lo[i]), hi[i]));
      const fn = resid(xn, fp.slice());
      const rn = norm(fn);
      if (rn < r) {
        for (let i = 0; i < 6; i++) {
          x[i] = xn[i];
          f[i] = fn[i];
        }
        r = rn;
        improved = true;
        break;
      }
      lambda *= 0.5;
    }
    if (!improved) break;
  }
  resid(x, f);
  r = norm(f);
  const T = ac.engines.reduce((s, e) => s + e.thrust, 0);
  ac.thrustOverride = null;
  const c = ac.coeffs;
  const th = ac.data.propulsion.throttle;
  return {
    converged: r < 1e-6,
    alpha: x[0],
    beta: x[1],
    power: x[2],
    u: [x[3], x[4], x[5]],
    residual: r,
    iterations: it,
    thrust: T,
    CL: c.CL,
    CD: c.CD,
    lever: x[2] <= 50 ? (x[2] / 50) * th.abDetent : th.abDetent + ((x[2] - 50) / 50) * (th.max - th.abDetent),
  };
}

const chLo = (ac: Aircraft) => {
  const l = ac.data.fcs.channelLimits;
  return [l.roll[0], l.pitch[0], l.yaw[0]];
};
const chHi = (ac: Aircraft) => {
  const l = ac.data.fcs.channelLimits;
  return [l.roll[1], l.pitch[1], l.yaw[1]];
};

/** Gaussian elimination with partial pivoting; returns null if singular. */
export function solveN(A: number[][], b: number[]): number[] | null {
  const n = b.length;
  const M = A.map((row, i) => [...row, b[i]]);
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
    if (Math.abs(M[p][c]) < 1e-14) return null;
    [M[c], M[p]] = [M[p], M[c]];
    for (let r = c + 1; r < n; r++) {
      const k = M[r][c] / M[c][c];
      for (let j = c; j <= n; j++) M[r][j] -= k * M[c][j];
    }
  }
  const x = new Array(n).fill(0);
  for (let r = n - 1; r >= 0; r--) {
    let s = M[r][n];
    for (let j = r + 1; j < n; j++) s -= M[r][j] * x[j];
    x[r] = s / M[r][r];
  }
  return x;
}
