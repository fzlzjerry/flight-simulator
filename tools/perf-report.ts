/**
 * Performance report: evaluates every aircraft's performanceTargets against the model and writes
 * docs/reports/performance.md (target vs model vs deviation), plus a handling-comparison table
 * (roll rate, sustained/instantaneous turn, energy retention, acceleration) across all aircraft.
 * Usage: npx tsx tools/perf-report.ts
 */
import { readFileSync, readdirSync, writeFileSync, mkdirSync } from 'node:fs';
import { Aircraft } from '../src/sim/Aircraft';
import { parseAircraft } from '../src/sim/data/load';
import { evaluateTarget } from '../src/sim/analysis/targets';
import { handlingMetrics } from '../src/sim/analysis/handling';

const ids = readdirSync('data/aircraft')
  .filter((f) => f.endsWith('.json'))
  .map((f) => f.replace(/\.json$/, ''));
const lines: string[] = [];
lines.push('# Performance report', '', `Generated ${new Date().toISOString()} by \`tools/perf-report.ts\` from the same 6-DOF model the simulator integrates.`, '');
lines.push('Level **A** = hard acceptance (|error| ≤ tolerance, normally 15 %); **R** = report only (estimated or ill-conditioned public figure).', '');
const handling: { id: string; m: ReturnType<typeof handlingMetrics> }[] = [];
for (const id of ids) {
  const data = parseAircraft(JSON.parse(readFileSync(`data/aircraft/${id}.json`, 'utf8')), id);
  const ac = new Aircraft(data);
  lines.push(`## ${data.name} (\`${id}\`)`, '', '| target | level | public value | model | error | pass | detail | source |', '|---|---|---|---|---|---|---|---|');
  for (const t of data.performanceTargets) {
    const r = evaluateTarget(ac, t);
    const err = Number.isFinite(r.error) ? `${(r.error * 100).toFixed(1)} %` : 'n/a';
    const pass = t.level === 'A' ? (r.pass ? '✅' : '❌') : '—';
    lines.push(`| ${t.id} | ${t.level} | ${t.value} ${t.unit} | ${Number.isFinite(r.model) ? r.model.toFixed(3) : 'n/a'} | ${err} | ${pass} | ${r.detail} | ${t.source.replace(/\|/g, '/')} |`);
    console.log(`${id}/${t.id}: ${r.model.toFixed(3)} vs ${t.value} ${t.unit} (${err})`);
  }
  lines.push('');
  handling.push({ id: data.name, m: handlingMetrics(new Aircraft(data)) });
}
lines.push('## Handling comparison', '', 'All at 50 % internal fuel, clean. Roll rate: full stick at 5 km, M0.8. Turns at 5 km. Energy retention: speed after a 180° max-performance turn at full AB entered at M0.8 / 5 km. Acceleration: M0.8 → 1.2 at 10 km, full AB.', '');
lines.push('| aircraft | max roll rate °/s | sustained turn °/s (5 km, best M) | instantaneous turn °/s (5 km, M0.6) | speed after 180° turn m/s | M0.8→1.2 time s |', '|---|---|---|---|---|---|');
for (const h of handling)
  lines.push(`| ${h.id} | ${h.m.rollRate.toFixed(0)} | ${h.m.sustainedTurn.toFixed(1)} @M${h.m.sustainedMach.toFixed(2)} | ${h.m.instantTurn.toFixed(1)} | ${h.m.speedAfterTurn.toFixed(0)} | ${Number.isFinite(h.m.accelTime) ? h.m.accelTime.toFixed(1) : '> 120'} |`);
lines.push('');
mkdirSync('docs/reports', { recursive: true });
writeFileSync('docs/reports/performance.md', lines.join('\n'));
console.log('wrote docs/reports/performance.md');
