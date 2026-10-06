/**
 * Fixed-seed GAME regression report. This is not a real weapon performance model or calibration target.
 *
 * CLI: --root=path --out=path --mode=direct|operational --seeds=32 --jobs=1|2|3 --resume
 * --jobs defaults to 1; each child runs a whole cell, using the same scene/shot function and fixed seed order.
 * --resume reuses only complete cells with matching source/config hashes, mode, seed count and fixture metadata.
 * --cells=0,1 limits a smoke run to canonical zero-based cell indices; omitted means all 24 cells.
 * --cell=0 is the worker protocol: one cell JSON on stdout, no output-file writes. Parent writes atomically.
 */
import { readFileSync, readdirSync, mkdirSync, writeFileSync, renameSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { execFile, execFileSync, type ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';

const arg = (name: string, fallback: string) => process.argv.find((s) => s.startsWith(`--${name}=`))?.slice(name.length + 3) ?? fallback;
const root = resolve(arg('root', '.'));
const out = resolve(arg('out', 'tmp/combat-report.json'));
const count = Number(arg('seeds', '32'));
const mode = arg('mode', 'direct') as 'direct' | 'operational';
const jobs = Number(arg('jobs', '1'));
const resume = process.argv.includes('--resume');
const workerArg = arg('cell', ''), workerIndex = workerArg === '' ? null : Number(workerArg);
if (!Number.isInteger(count) || count < 1 || !['direct', 'operational'].includes(mode) || !Number.isInteger(jobs) || jobs < 1 || jobs > 3) throw new Error('Use --seeds=positive-integer --mode=direct|operational --jobs=1|2|3');
// Keep the worker protocol's stdout machine-readable even if a simulation diagnostic logs a message.
if (workerIndex !== null) { console.log = console.error.bind(console); console.info = console.error.bind(console); console.debug = console.error.bind(console); }
const { Battlespace } = await import(pathToFileURL(join(root, 'src/sim/combat/Battlespace.ts')).href) as typeof import('../src/sim/combat/Battlespace');
const { Aircraft } = await import(pathToFileURL(join(root, 'src/sim/Aircraft.ts')).href) as typeof import('../src/sim/Aircraft');
const { AiPilot } = await import(pathToFileURL(join(root, 'src/control/AiPilot.ts')).href) as typeof import('../src/control/AiPilot');
const { trimLevel } = await import(pathToFileURL(join(root, 'src/sim/trim.ts')).href) as typeof import('../src/sim/trim');
const { neutralCommand } = await import(pathToFileURL(join(root, 'src/sim/control.ts')).href) as typeof import('../src/sim/control');
const { parseAircraft } = await import(pathToFileURL(join(root, 'src/sim/data/load.ts')).href) as typeof import('../src/sim/data/load');
const { parseWeapon } = await import(pathToFileURL(join(root, 'src/sim/data/weaponSchema.ts')).href) as typeof import('../src/sim/data/weaponSchema');
import type { WeaponCatalog, MissileData } from '../src/sim/data/weaponSchema';
import type { AircraftEntity } from '../src/sim/combat/Battlespace';
import type { Missile } from '../src/sim/combat/Missile';

const json = (file: string) => JSON.parse(readFileSync(join(root, file), 'utf8')) as unknown;
const catalog: WeaponCatalog = {};
for (const file of readdirSync(join(root, 'data/weapons')).filter((f) => f.endsWith('.json'))) {
  const w = parseWeapon(json(`data/weapons/${file}`)); catalog[w.id] = w;
}
const pairs = [
  ['f16c', 'aim120c', 'f16c'], ['f16c', 'aim120c', 'su57'], ['su57', 'r77m', 'su57'],
  ['j20', 'pl15', 'j20'], ['f16c', 'aim120c', 'j20'], ['su27', 'r27er', 'su57'],
] as const;
const DT = 1 / 240, ALT = 8000, SPEED = 280;
function put(b: InstanceType<typeof Battlespace>, type: string, team: number, north: number, heading: number, loadout?: Record<string, string>): AircraftEntity {
  const ac = new Aircraft(parseAircraft(json(`data/aircraft/${type}.json`)));
  ac.loadStores(loadout, catalog);
  const tr = trimLevel(ac, { alt: ALT, V: SPEED, north, heading });
  ac.spawn({ pos: [north, 0, -ALT], V: SPEED, heading, alpha: tr.alpha, power: tr.power, u: tr.u });
  const cmd = { ...neutralCommand(), throttle: tr.lever };
  return b.add(ac, team, type, { command: () => cmd });
}
interface Shot {
  weapon: string; target: string; km: number; skill: 'regular' | 'ace'; seed: number;
  launched: boolean; hit: boolean; decoyed: boolean; elapsed: number; reason: string;
}
function shot(pair: typeof pairs[number], km: number, skill: 'regular' | 'ace', seed: number): Shot {
  const b = new Battlespace();
  const modern = 'seed' in b;
  if (modern) b.seed = seed;
  const shooter = put(b, pair[0], 0, 0, 0);
  // The historical simulation used entity ids for repeatable variation; retain its convention only in that baseline.
  if (!modern) (b as unknown as { nextId: number }).nextId += seed * 13;
  const target = put(b, pair[2], 1, km * 1000, Math.PI, {});
  b.knownHostiles?.add(target.id); b.knownHostiles?.add(shooter.id);
  const pilot = new AiPilot({ behaviour: 'combat', home: [km * 1000, 0], altitude_m: ALT, speed_ms: SPEED, heading: Math.PI, skill });
  target.controller = pilot; pilot.reset(target.ac.cmd.throttle);
  const station = shooter.ac.stores.stations.find((s) => s.weapon?.id === pair[1]);
  if (!station?.weapon) throw new Error(`Missing report fixture ${pair.join('/')}`);
  let missile: Missile | undefined, decoyed = false;
  if (mode === 'direct') {
    for (let i = 0; i < 20; i++) b.updateSensors();
    shooter.sensors.lock = target;
    missile = b.launch(shooter, target, station.weapon as MissileData, station);
  } else {
    shooter.weapons.select(pair[1]); shooter.weapons.toggleSeeker();
    shooter.sensors.mode = station.weapon.seekerType === 'sarh' ? 'pd' : 'tws';
  }
  let reason = 'not-launched';
  for (let t = 0; t < 120 && !missile?.dead && target.alive; t += DT) {
    if (mode === 'operational' && !missile) {
      const track = shooter.sensors.track(target.id);
      if (track?.radar) {
        shooter.sensors.selectedId = target.id;
        if (station.weapon?.seekerType === 'sarh' && !shooter.sensors.lock && !shooter.sensors.lockPending) shooter.sensors.requestLock();
      }
      if (shooter.weapons.currentSolution.ready && !shooter.weapons.pending) shooter.weapons.request(b);
      reason = shooter.weapons.currentSolution.reason;
    }
    b.step(DT);
    missile ??= b.missiles.find((m) => m.owner === shooter);
    if (mode === 'direct' && !shooter.sensors.lock && shooter.sensors.track(target.id)?.radar) shooter.sensors.lock = target;
    decoyed ||= missile?.guidance === 'decoy';
  }
  const hit = !!missile && b.events.some((e) => e.kind === 'hit' && e.missile === missile!.id && e.target === target.id);
  const end = missile as (Missile & { endReason?: string | null }) | undefined;
  return { weapon: pair[1], target: pair[2], km, skill, seed, launched: !!missile, hit, decoyed, elapsed: b.time,
    reason: missile ? hit ? 'hit' : end?.endReason ?? missile.guidance : reason };
}
function interval(hits: number, n: number): [number, number] | null {
  if (!n) return null;
  const z = 1.96, p = hits / n, d = 1 + z * z / n;
  const c = (p + z * z / (2 * n)) / d, w = z * Math.sqrt(p * (1 - p) / n + z * z / (4 * n * n)) / d;
  return [c - w, c + w];
}
interface Cell { weapon: string; target: string; km: number; skill: 'regular' | 'ace'; attempts: number; launched: number; hits: number; interval95: [number, number] | null; }
interface CellSpec { index: number; pair: typeof pairs[number]; km: number; skill: 'regular' | 'ace'; }
interface CellResult { index: number; cell: Cell; shots: Shot[]; }
interface WorkerResult extends CellResult { sourceHash: string; configHash: string; mode: string; seeds: number; }
const specifications: CellSpec[] = [];
for (const pair of pairs) for (const km of [20, 40]) for (const skill of ['regular', 'ace'] as const) specifications.push({ index: specifications.length, pair, km, skill });
const validIndex = (n: number) => Number.isInteger(n) && n >= 0 && n < specifications.length;
if (workerIndex !== null && !validIndex(workerIndex)) throw new Error(`--cell must be an integer from 0 to ${specifications.length - 1}`);
const selectionArg = arg('cells', '');
const selectedIndices = selectionArg === '' ? specifications.map((s) => s.index) : [...new Set(selectionArg.split(',').map(Number))].sort((a, b) => a - b);
if (!selectedIndices.length || selectedIndices.some((n) => !validIndex(n))) throw new Error(`--cells must list indices from 0 to ${specifications.length - 1}`);
const revision = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();
const configHash = createHash('sha256').update(readFileSync(join(root, 'config/combat.json'))).update(readFileSync(join(root, 'data/combat/missiles.json'))).digest('hex');
const source = createHash('sha256');
for (const dir of ['src/sim', 'src/control', 'data/aircraft', 'data/weapons']) {
  for (const file of readdirSync(join(root, dir), { recursive: true }).map(String).filter((f) => /\.(ts|json)$/.test(f)).sort()) {
    source.update(`${dir}/${file}\n`).update(readFileSync(join(root, dir, file)));
  }
}
const sourceHash = source.digest('hex');

function summarize(spec: CellSpec, shots: Shot[]): Cell {
  const launched = shots.filter((s) => s.launched).length, hits = shots.filter((s) => s.hit).length;
  return { weapon: spec.pair[1], target: spec.pair[2], km: spec.km, skill: spec.skill, attempts: count, launched, hits, interval95: interval(hits, launched) };
}
function runCell(spec: CellSpec): CellResult {
  const shots = Array.from({ length: count }, (_, seed) => shot(spec.pair, spec.km, spec.skill, seed + 1));
  return { index: spec.index, cell: summarize(spec, shots), shots };
}
const cellKey = (c: Pick<Cell, 'weapon' | 'target' | 'km' | 'skill'>) => `${c.weapon}/${c.target}/${c.km}/${c.skill}`;

/** A cell is reusable only with all unique seeds and a summary that agrees with those complete shot rows. */
function validateCell(spec: CellSpec, cell: Cell, rows: Shot[]): CellResult | null {
  if (rows.length !== count || cell.attempts !== count || cellKey(cell) !== cellKey({ weapon: spec.pair[1], target: spec.pair[2], km: spec.km, skill: spec.skill })) return null;
  const shots = [...rows].sort((a, b) => a.seed - b.seed);
  if (shots.some((s, i) => s.seed !== i + 1 || cellKey(s) !== cellKey(cell) || typeof s.launched !== 'boolean' || typeof s.hit !== 'boolean' || typeof s.decoyed !== 'boolean' || typeof s.reason !== 'string' || !Number.isFinite(s.elapsed) || s.elapsed < 0 || s.hit && !s.launched)) return null;
  const expected = summarize(spec, shots);
  if (cell.launched !== expected.launched || cell.hits !== expected.hits || JSON.stringify(cell.interval95) !== JSON.stringify(expected.interval95)) return null;
  return { index: spec.index, cell: expected, shots };
}

if (workerIndex !== null) {
  const result: WorkerResult = { ...runCell(specifications[workerIndex]), sourceHash, configHash, mode, seeds: count };
  process.stdout.write(JSON.stringify(result) + '\n');
} else {
  const completed = new Map<number, CellResult>();
  if (resume) {
    const previous = JSON.parse(readFileSync(out, 'utf8')) as { sourceHash?: string; configHash?: string; mode?: string; seeds?: number; altitude?: number; speed?: number; dt?: number; cells?: Cell[]; shots?: Shot[] };
    if (previous.sourceHash !== sourceHash || previous.configHash !== configHash || previous.mode !== mode || previous.seeds !== count
      || previous.altitude !== ALT || previous.speed !== SPEED || previous.dt !== DT) throw new Error('Refusing --resume: source/config hashes, mode, seed count or fixture metadata differ from the saved report.');
    if (!Array.isArray(previous.cells) || !Array.isArray(previous.shots)) throw new Error('Refusing --resume: the saved report has no cells/shot rows.');
    for (const spec of specifications) {
      const key = cellKey({ weapon: spec.pair[1], target: spec.pair[2], km: spec.km, skill: spec.skill });
      const candidates = previous.cells.filter((c) => c && cellKey(c) === key);
      if (candidates.length !== 1) continue;
      const result = validateCell(spec, candidates[0], previous.shots.filter((s) => s && cellKey(s) === key));
      if (result) completed.set(spec.index, result);
    }
    console.log(`Resuming ${completed.size}/${specifications.length} complete cells; source ${sourceHash.slice(0, 12)}.`);
  }
  mkdirSync(resolve(out, '..'), { recursive: true });
  function save(): void {
    const ordered = [...completed.values()].sort((a, b) => a.index - b.index);
    const report = { description: 'Synthetic game regression; not real weapon performance.', revision, sourceHash, configHash, mode, seeds: count, altitude: ALT, speed: SPEED, dt: DT,
      complete: completed.size === specifications.length, cells: ordered.map((r) => r.cell), shots: ordered.flatMap((r) => r.shots) };
    const temporary = `${out}.${process.pid}.tmp`;
    writeFileSync(temporary, JSON.stringify(report, null, 2) + '\n');
    renameSync(temporary, out);
  }
  const children = new Set<ChildProcess>();
  const stopChildren = () => { for (const child of children) child.kill('SIGTERM'); };
  process.once('SIGINT', () => { stopChildren(); process.exit(130); });
  process.once('SIGTERM', () => { stopChildren(); process.exit(143); });
  process.once('exit', stopChildren);
  function runWorker(spec: CellSpec): Promise<CellResult> {
    return new Promise((resolveResult, reject) => {
      const child = execFile(process.execPath, [...process.execArgv, fileURLToPath(import.meta.url), `--root=${root}`, `--mode=${mode}`, `--seeds=${count}`, `--cell=${spec.index}`],
        { cwd: root, encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 }, (error, stdout, stderr) => {
          children.delete(child);
          if (error) { reject(new Error(`Cell ${spec.index} failed: ${stderr.trim() || error.message}`)); return; }
          try {
            const result = JSON.parse(stdout) as WorkerResult;
            if (result.index !== spec.index || result.sourceHash !== sourceHash || result.configHash !== configHash || result.mode !== mode || result.seeds !== count) throw new Error('worker metadata disagrees with this report');
            const checked = validateCell(spec, result.cell, result.shots);
            if (!checked) throw new Error('worker did not return a complete, consistent cell');
            resolveResult(checked);
          } catch (e) { reject(new Error(`Cell ${spec.index} returned invalid JSON/result: ${String(e)}`)); }
        });
      children.add(child);
    });
  }
  const pending = selectedIndices.filter((index) => !completed.has(index)).map((index) => specifications[index]);
  let cursor = 0, failure: Error | null = null;
  await Promise.all(Array.from({ length: Math.min(jobs, pending.length) }, async () => {
    while (!failure && cursor < pending.length) {
      const spec = pending[cursor++];
      try {
        const result = jobs === 1 ? runCell(spec) : await runWorker(spec);
        completed.set(spec.index, result); save();
        const c = result.cell;
        console.log(`${mode} ${c.weapon} -> ${c.target} ${c.km} km ${c.skill}: ${c.hits}/${c.launched} hits, ${count - c.launched} not launched`);
        // Let interruption signals be handled between synchronous cells as well as while children are running.
        await new Promise<void>((resolveTurn) => setImmediate(resolveTurn));
      } catch (e) { failure = e instanceof Error ? e : new Error(String(e)); }
    }
  }));
  if (failure) throw failure;
  save();
}
