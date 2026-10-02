/**
 * Evaluates the `performanceTargets` of an aircraft data file against the simulator model.
 * Shared by the acceptance test (tests/performance.test.ts) and tools/perf-report.ts.
 */
import type { Aircraft } from '../Aircraft';
import type { AircraftData } from '../data/schema';
import { vmaxLevel, stallAlpha, sustainedTurn, instantTurn, climbRate, type Loading } from './performance';
import { trimLevel } from '../trim';
import { isa } from '../atmosphere';
import { neutralCommand } from '../control';
import { RAD, KMH } from '../units';

export type Target = AircraftData['performanceTargets'][number];

export interface TargetResult {
  id: string;
  metric: Target['metric'];
  level: 'A' | 'R';
  target: number;
  model: number;
  unit: string;
  error: number; // relative
  pass: boolean;
  detail: string;
}

const loading = (t: Target): Loading =>
  t.condition?.mass_kg !== undefined ? { mass: t.condition.mass_kg } : { fuelFraction: t.condition?.fuelFraction ?? 0.5 };

const speedIn = (unit: string, mach: number, V: number) => (unit === 'mach' ? mach : unit === 'km/h' ? V / KMH : V);

export function evaluateTarget(ac: Aircraft, t: Target): TargetResult {
  const l = loading(t);
  const power = t.condition?.throttle === 'mil' ? 50 : 100;
  let model = NaN;
  let detail = '';
  switch (t.metric) {
    case 'vmaxLevel': {
      const r = vmaxLevel(ac, t.alt_m ?? 0, power, l);
      model = speedIn(t.unit, r.mach, r.V);
      detail = `M${r.mach.toFixed(3)} / ${r.V.toFixed(1)} m/s at ${t.alt_m ?? 0} m`;
      break;
    }
    case 'supercruise': {
      const r = vmaxLevel(ac, t.alt_m ?? 11000, 50, l);
      model = speedIn(t.unit, r.mach, r.V);
      detail = `MIL-power max M${r.mach.toFixed(3)} at ${t.alt_m ?? 11000} m`;
      break;
    }
    case 'stallAlpha': {
      const r = stallAlpha(ac, t.alt_m ?? 3000, t.mach ?? 0.3, l);
      model = r.alpha * RAD;
      detail = `CLmax ${r.CLmax.toFixed(3)} at α ${model.toFixed(1)}° (M${t.mach ?? 0.3})`;
      break;
    }
    case 'sustainedTurnRate': {
      const r = sustainedTurn(ac, t.alt_m ?? 0, t.mach ?? 0.7, power, l);
      model = r.rate * RAD;
      detail = `n=${r.n.toFixed(2)} α=${(r.alpha * RAD).toFixed(1)}° limited by ${r.limitedBy}`;
      break;
    }
    case 'instantTurnRate': {
      const r = instantTurn(ac, t.alt_m ?? 0, t.mach ?? 0.6, l);
      model = r.rate * RAD;
      detail = `n=${r.n.toFixed(2)} α=${(r.alpha * RAD).toFixed(1)}° limited by ${r.limitedBy}`;
      break;
    }
    case 'climbRate': {
      const r = climbRate(ac, t.alt_m ?? 0, power, l);
      model = r.rate;
      detail = `best at ${r.V.toFixed(0)} m/s, γ=${(r.gamma * RAD).toFixed(1)}°`;
      break;
    }
    case 'alphaLimit': {
      // closed-loop: full aft stick, measure the α the FCS settles at
      const alt = t.alt_m ?? 3000;
      const V = (t.mach ?? 0.4) * isa(alt).a;
      const tr = trimLevel(ac, { alt, V, ...l });
      ac.spawn({ pos: [0, 0, -alt], V, heading: 0, alpha: tr.alpha, beta: tr.beta, power: tr.power, u: tr.u });
      const cmd = { ...neutralCommand(), throttle: tr.lever, pitch: 1 };
      const dt = 1 / 240;
      const al: number[] = [];
      for (let i = 0; i < 240 * 5; i++) {
        ac.step(dt, cmd);
        if (i > 240 * 3) al.push(ac.obs.alpha * RAD);
      }
      model = al.reduce((a, b) => a + b, 0) / al.length;
      detail = `full aft stick at M${(t.mach ?? 0.4).toFixed(2)}, ${alt} m: mean α over 3–5 s`;
      break;
    }
  }
  const error = (model - t.value) / t.value;
  const tol = t.tol ?? 0.15;
  const pass = Number.isFinite(model) && (t.compare === 'atLeast' ? error >= -tol : Math.abs(error) <= tol);
  return {
    id: t.id,
    metric: t.metric,
    level: t.level,
    target: t.value,
    model,
    unit: t.unit,
    error,
    pass,
    detail,
  };
}
