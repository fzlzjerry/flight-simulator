/**
 * Calibrates an ESTIMATED aircraft's physically meaningful knobs against its level-A performance targets:
 *   cd0Scale    zero-lift drag scale            [0.85, 1.40]   (runtime aero knob)
 *   waveDrag    wave-drag scale                 [0.60, 1.60]   (runtime aero knob)
 *   thrustScale installed thrust                [0.90, 1.10]   (runtime engine knob)
 *   TR          engine throttle ratio (M>1)     [1.00, 1.25]   (engine deck)
 *   suction     LE suction factor S (drag due to lift) [0.30, 0.95] (aero tables)
 * Objective: Σ_A (error/tol)² + small regularization toward the priors (spec values / 1). Bounded Nelder–Mead.
 * The result is written to the spec (calibration.knobs) and the aircraft is rebuilt.
 *
 *   npx tsx tools/calibrate.ts su27 [f22a …] [--iter 40] [--dry]
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { buildAircraft, loadSpec, writeAircraft, type Spec } from './build-aircraft';
import { AircraftS } from '../src/sim/data/schema';
import { Aircraft } from '../src/sim/Aircraft';
import { evaluateTarget } from '../src/sim/analysis/targets';
import { DEFAULT_SETTINGS } from './aero/model';
import { formatAircraftJson } from './json-format';

const KNOBS = [
  { name: 'cd0Scale', lo: 0.85, hi: 1.4 },
  { name: 'waveDrag', lo: 0.6, hi: 1.6 },
  { name: 'thrustScale', lo: 0.9, hi: 1.1 },
  { name: 'TR', lo: 1.0, hi: 1.25 },
  { name: 'suction', lo: 0.3, hi: 0.95 },
] as const;
type KnobName = (typeof KNOBS)[number]['name'];

const args = process.argv.slice(2);
const opt = (k: string, d: number) => {
  const i = args.indexOf(`--${k}`);
  return i >= 0 ? Number(args[i + 1]) : d;
};
const ids = args.filter((a, i) => !a.startsWith('--') && !(i > 0 && args[i - 1].startsWith('--')));
const MAX_EVAL = opt('iter', 45);
const DRY = args.includes('--dry');

function evaluate(spec: Spec, k: Record<KnobName, number>) {
  const { data } = buildAircraft(spec, k);
  const parsed = AircraftS.parse(data);
  const ac = new Aircraft(parsed);
  const res = parsed.performanceTargets.filter((t) => t.level === 'A').map((t) => evaluateTarget(ac, t));
  let J = 0;
  for (const r of res) {
    const t = parsed.performanceTargets.find((x) => x.id === r.id)!;
    let e = r.error / (t.tol ?? 0.15);
    if (t.compare === 'atLeast' && r.error > 0) e = 0; // any margin above a published minimum is fine
    if (!Number.isFinite(e)) e = 10;
    J += e * e;
  }
  return { J, res };
}

function calibrate(id: string) {
  const spec = loadSpec(id);
  const prior: Record<KnobName, number> = {
    cd0Scale: spec.calibration?.knobs.cd0Scale ?? 1,
    waveDrag: spec.calibration?.knobs.waveDrag ?? 1,
    thrustScale: spec.calibration?.knobs.thrustScale ?? 1,
    TR: spec.calibration?.knobs.TR ?? spec.propulsion.engines[0].deck.throttleRatio,
    suction: spec.calibration?.knobs.suction ?? spec.aeroEstimate.settings?.suction ?? DEFAULT_SETTINGS.suction,
  };
  // normalized coordinates in [0, 1]
  const toK = (x: number[]) => Object.fromEntries(KNOBS.map((kn, i) => [kn.name, kn.lo + Math.min(Math.max(x[i], 0), 1) * (kn.hi - kn.lo)])) as Record<KnobName, number>;
  const toX = (k: Record<KnobName, number>) => KNOBS.map((kn) => (k[kn.name] - kn.lo) / (kn.hi - kn.lo));
  const x0 = toX(prior);
  const cache = new Map<string, number>();
  let evals = 0;
  let best = { J: Infinity, k: prior, res: [] as ReturnType<typeof evaluate>['res'] };
  const f = (x: number[]) => {
    const xc = x.map((v) => Math.min(Math.max(v, 0), 1));
    const key = xc.map((v) => v.toFixed(4)).join(',');
    const hit = cache.get(key);
    if (hit !== undefined) return hit;
    const k = toK(xc);
    const { J, res } = evaluate(spec, k);
    // regularization toward the priors (keeps unconstrained knobs physical)
    const reg = 0.05 * xc.reduce((s, v, i) => s + (v - x0[i]) ** 2, 0);
    // boundary penalty for the simplex stepping outside [0, 1]
    const out = x.reduce((s, v) => s + (v < 0 ? -v : v > 1 ? v - 1 : 0), 0);
    const total = J + reg + 10 * out;
    evals++;
    if (total < best.J) best = { J: total, k, res };
    console.log(`  [${evals}] J=${total.toFixed(4)} ${KNOBS.map((kn) => `${kn.name}=${k[kn.name].toFixed(3)}`).join(' ')} | ${res.map((r) => `${r.id} ${(r.error * 100).toFixed(1)}%`).join(', ')}`);
    cache.set(key, total);
    return total;
  };
  // Nelder–Mead
  const n = KNOBS.length;
  let simplex = [x0, ...KNOBS.map((_, i) => x0.map((v, j) => (j === i ? (v > 0.5 ? v - 0.25 : v + 0.25) : v)))];
  let fv = simplex.map(f);
  while (evals < MAX_EVAL) {
    const order = fv.map((v, i) => i).sort((a, b) => fv[a] - fv[b]);
    simplex = order.map((i) => simplex[i]);
    fv = order.map((i) => fv[i]);
    if (fv[n] - fv[0] < 1e-4 && fv[0] < 0.05) break;
    const c = simplex.slice(0, n).reduce((acc, p) => acc.map((v, j) => v + p[j] / n), new Array(n).fill(0));
    const refl = c.map((v, j) => v + (v - simplex[n][j]));
    const fr = f(refl);
    if (fr < fv[0]) {
      const exp = c.map((v, j) => v + 2 * (v - simplex[n][j]));
      const fe = f(exp);
      if (fe < fr) {
        simplex[n] = exp;
        fv[n] = fe;
      } else {
        simplex[n] = refl;
        fv[n] = fr;
      }
    } else if (fr < fv[n - 1]) {
      simplex[n] = refl;
      fv[n] = fr;
    } else {
      const con = c.map((v, j) => v + 0.5 * (simplex[n][j] - v));
      const fc = f(con);
      if (fc < fv[n]) {
        simplex[n] = con;
        fv[n] = fc;
      } else {
        for (let i = 1; i <= n; i++) {
          simplex[i] = simplex[i].map((v, j) => simplex[0][j] + 0.5 * (v - simplex[0][j]));
          fv[i] = f(simplex[i]);
        }
      }
    }
  }
  const knobs = Object.fromEntries(Object.entries(best.k).map(([k, v]) => [k, Number(v.toFixed(3))])) as Record<KnobName, number>;
  console.log(`${id}: best J=${best.J.toFixed(4)} after ${evals} evaluations → ${JSON.stringify(knobs)}`);
  for (const r of best.res) console.log(`  ${r.id}: model ${r.model.toFixed(3)} vs ${r.target} ${r.unit} (${(r.error * 100).toFixed(1)} %) ${r.pass ? 'PASS' : 'FAIL'}`);
  if (!DRY) {
    const raw = JSON.parse(readFileSync(`data/specs/${id}.json`, 'utf8'));
    raw.calibration = {
      knobs,
      notes: `tools/calibrate.ts (${new Date().toISOString().slice(0, 10)}): bounded Nelder–Mead on the level-A targets (${best.res.map((r) => r.id).join(', ')}); knob ranges ${KNOBS.map((k) => `${k.name} [${k.lo}, ${k.hi}]`).join(', ')}`,
    };
    writeFileSync(`data/specs/${id}.json`, formatAircraftJson(raw));
    const { data } = buildAircraft(loadSpec(id));
    writeAircraft(data);
    console.log(`  wrote data/specs/${id}.json (calibration) and data/aircraft/${id}.json`);
  }
}

for (const id of ids) calibrate(id);
