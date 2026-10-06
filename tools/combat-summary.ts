/**
 * Compare complete fixed-seed synthetic gameplay reports. Never modifies the raw input files.
 * npx tsx tools/combat-summary.ts --baseline=... --current=... --operational=... --performance=... --out=tmp/combat-comparison.md
 */
import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, relative, resolve, sep } from 'node:path';

type Skill = 'regular' | 'ace';
type Mode = 'direct' | 'operational';
interface Key { weapon: string; target: string; km: number; skill: Skill }
interface Shot extends Key { seed: number; launched: boolean; hit: boolean; decoyed: boolean; elapsed: number; reason: string }
interface Cell extends Key { attempts: number; launched: number; hits: number; interval95: [number, number] | null }
interface Report {
  revision: string; sourceHash?: string; configHash: string; mode: Mode; seeds: number;
  altitude: number; speed: number; dt: number; cells: Map<string, Cell>;
}
interface PerformanceRow {
  scenario: string; frames: number; avgMs: number; p95Ms: number; peakShells: number;
  version: 'baseline' | 'current'; iteration: number; stress: boolean;
}
interface PerformanceGroup { scenario: string; baseline: PerformanceRow[]; current: PerformanceRow[] }

const PAIRS = [
  ['aim120c', 'f16c'], ['aim120c', 'su57'], ['r77m', 'su57'],
  ['pl15', 'j20'], ['aim120c', 'j20'], ['r27er', 'su57'],
] as const;
const SPECS: Key[] = PAIRS.flatMap(([weapon, target]) => [20, 40].flatMap((km) =>
  (['regular', 'ace'] as const).map((skill) => ({ weapon, target, km, skill }))));
const keyOf = (v: Key) => `${v.weapon}/${v.target}/${v.km}/${v.skill}`;
const EXPECTED_KEYS = new Set(SPECS.map(keyOf));
const fail = (message: string): never => { throw new Error(message); };
const record = (value: unknown, where: string): Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : fail(`${where}: expected an object`);
const array = (value: unknown, where: string): unknown[] => Array.isArray(value) ? value : fail(`${where}: expected an array`);
const finite = (value: unknown, where: string, minimum = 0): number =>
  typeof value === 'number' && Number.isFinite(value) && value >= minimum ? value : fail(`${where}: expected a finite number >= ${minimum}`);
const integer = (value: unknown, where: string, minimum = 0): number => {
  const n = finite(value, where, minimum);
  return Number.isInteger(n) ? n : fail(`${where}: expected an integer`);
};
const string = (value: unknown, where: string): string => typeof value === 'string' && value.length > 0 ? value : fail(`${where}: expected a non-empty string`);
const boolean = (value: unknown, where: string): boolean => typeof value === 'boolean' ? value : fail(`${where}: expected a boolean`);
const hash = (value: unknown, where: string): string => typeof value === 'string' && /^[a-f0-9]{64}$/i.test(value) ? value : fail(`${where}: expected a SHA-256 hash`);
const readJson = (path: string): unknown => JSON.parse(readFileSync(path, 'utf8')) as unknown;

/** The same Wilson score interval used in the raw runner, recomputed from validated shot counts. */
function wilson(hits: number, n: number): [number, number] | null {
  if (n === 0) return null;
  const z = 1.96, p = hits / n, d = 1 + z * z / n;
  const centre = (p + z * z / (2 * n)) / d;
  const radius = z * Math.sqrt(p * (1 - p) / n + z * z / (4 * n * n)) / d;
  return [centre - radius, centre + radius];
}

function parseKey(row: Record<string, unknown>, where: string): Key {
  const weapon = string(row.weapon, `${where}.weapon`), target = string(row.target, `${where}.target`);
  const km = finite(row.km, `${where}.km`, 1), skill = row.skill;
  if (skill !== 'regular' && skill !== 'ace') fail(`${where}.skill: expected regular or ace`);
  const key = { weapon, target, km, skill } as Key;
  if (!EXPECTED_KEYS.has(keyOf(key))) fail(`${where}: unexpected cell ${keyOf(key)}`);
  return key;
}

function validateReport(path: string, label: string, mode: Mode, requireSourceHash: boolean): Report {
  const raw = record(readJson(path), label);
  if (raw.complete !== true) fail(`${label}: report is incomplete; refusing to summarize partial cells or seeds`);
  if (raw.mode !== mode) fail(`${label}.mode: expected ${mode}`);
  const seeds = integer(raw.seeds, `${label}.seeds`, 1);
  const altitude = finite(raw.altitude, `${label}.altitude`, 1), speed = finite(raw.speed, `${label}.speed`, 1), dt = finite(raw.dt, `${label}.dt`, Number.EPSILON);
  const revision = string(raw.revision, `${label}.revision`), configHash = hash(raw.configHash, `${label}.configHash`);
  const sourceHash = raw.sourceHash === undefined && !requireSourceHash ? undefined : hash(raw.sourceHash, `${label}.sourceHash`);
  const cellRows = array(raw.cells, `${label}.cells`), shotRows = array(raw.shots, `${label}.shots`);
  if (cellRows.length !== SPECS.length) fail(`${label}: expected ${SPECS.length} cells, got ${cellRows.length}`);
  if (shotRows.length !== SPECS.length * seeds) fail(`${label}: expected ${SPECS.length * seeds} shot rows, got ${shotRows.length}`);
  const shots = new Map<string, Shot[]>();
  for (const [index, value] of shotRows.entries()) {
    const where = `${label}.shots[${index}]`, row = record(value, where), key = parseKey(row, where);
    const shot: Shot = { ...key, seed: integer(row.seed, `${where}.seed`, 1), launched: boolean(row.launched, `${where}.launched`),
      hit: boolean(row.hit, `${where}.hit`), decoyed: boolean(row.decoyed, `${where}.decoyed`),
      elapsed: finite(row.elapsed, `${where}.elapsed`), reason: string(row.reason, `${where}.reason`) };
    if (shot.seed > seeds) fail(`${where}: seed is outside 1..${seeds}`);
    if (shot.hit && !shot.launched) fail(`${where}: an unlaunched attempt cannot be a hit`);
    if (shot.decoyed && !shot.launched) fail(`${where}: an unlaunched attempt cannot have been decoyed`);
    const name = keyOf(key), rows = shots.get(name) ?? [];
    rows.push(shot); shots.set(name, rows);
  }
  const cells = new Map<string, Cell>();
  for (const [index, value] of cellRows.entries()) {
    const where = `${label}.cells[${index}]`, row = record(value, where), key = parseKey(row, where), name = keyOf(key);
    if (cells.has(name)) fail(`${label}: duplicate cell ${name}`);
    const rows = [...(shots.get(name) ?? [])].sort((a, b) => a.seed - b.seed);
    if (rows.length !== seeds || rows.some((s, i) => s.seed !== i + 1)) fail(`${label}: ${name} needs every seed 1..${seeds} exactly once`);
    const attempts = integer(row.attempts, `${where}.attempts`), launched = rows.filter((s) => s.launched).length, hits = rows.filter((s) => s.hit).length;
    if (attempts !== seeds || integer(row.launched, `${where}.launched`) !== launched || integer(row.hits, `${where}.hits`) !== hits)
      fail(`${label}: ${name} summary disagrees with its shot rows`);
    const interval95 = wilson(hits, launched);
    if (interval95 === null ? row.interval95 !== null : !Array.isArray(row.interval95) || row.interval95.length !== 2
      || row.interval95.some((v: unknown, i: number) => typeof v !== 'number' || !Number.isFinite(v) || Math.abs(v - interval95[i]) > 1e-9))
      fail(`${label}: ${name} interval95 disagrees with its validated hit/launch counts`);
    cells.set(name, { ...key, attempts, launched, hits, interval95 });
  }
  for (const key of EXPECTED_KEYS) if (!cells.has(key)) fail(`${label}: missing cell ${key}`);
  return { revision, sourceHash, configHash, mode, seeds, altitude, speed, dt, cells };
}

function validateAlignment(baseline: Report, current: Report, operational: Report): void {
  for (const [label, report] of [['current', current], ['operational', operational]] as const) {
    for (const field of ['seeds', 'altitude', 'speed', 'dt'] as const)
      if (report[field] !== baseline[field]) fail(`${label}.${field}: does not match baseline fixture metadata`);
  }
  for (const field of ['sourceHash', 'configHash', 'revision'] as const)
    if (current[field] !== operational[field]) fail(`current and operational ${field} differ; do not combine different implementations`);
}

function validatePerformance(path: string): PerformanceGroup[] {
  const raw = array(readJson(path), 'performance');
  if (raw.length !== 20) fail(`performance: expected 20 rows (two scenarios, two versions, five runs), got ${raw.length}`);
  const rows: PerformanceRow[] = raw.map((value, index) => {
    const where = `performance[${index}]`, r = record(value, where);
    if (r.version !== 'baseline' && r.version !== 'current') fail(`${where}.version: expected baseline or current`);
    if (r.finite !== true) fail(`${where}: benchmark reported non-finite simulation state`);
    return { scenario: string(r.scenario, `${where}.scenario`), frames: integer(r.frames, `${where}.frames`, 1),
      avgMs: finite(r.avgMs, `${where}.avgMs`), p95Ms: finite(r.p95Ms, `${where}.p95Ms`, Number.EPSILON),
      peakShells: integer(r.peakShells, `${where}.peakShells`), version: r.version as PerformanceRow['version'],
      iteration: integer(r.iteration, `${where}.iteration`), stress: boolean(r.stress, `${where}.stress`) };
  });
  const groups: PerformanceGroup[] = [];
  for (const stress of [false, true]) {
    const get = (version: PerformanceRow['version']) => {
      const group = rows.filter((r) => r.stress === stress && r.version === version).sort((a, b) => a.iteration - b.iteration);
      if (group.length !== 5 || group.some((r, i) => r.iteration !== i)) fail(`performance: ${version}/${stress ? 'stress' : 'chase'} needs iterations 0..4 exactly once`);
      return group;
    };
    const baseline = get('baseline'), current = get('current'), all = [...baseline, ...current];
    if (all.some((r) => r.scenario !== baseline[0].scenario || r.frames !== baseline[0].frames)) fail(`performance: mismatched scene or frame count for ${stress ? 'stress' : 'chase'}`);
    groups.push({ scenario: baseline[0].scenario, baseline, current });
  }
  if (groups[0].scenario === groups[1].scenario) fail('performance: chase and stress scenes have identical labels');
  return groups;
}

const median = (values: number[]) => [...values].sort((a, b) => a - b)[2];
const percent = (value: number) => `${(value * 100).toFixed(1)}%`;
const formatCell = (c: Cell) => `${c.hits}/${c.launched} · ${c.interval95 ? `${percent(c.interval95[0])}–${percent(c.interval95[1])}` : '无已发射样本'}`;
const md = (text: string) => text.replaceAll('|', '\\|').replaceAll('`', '\\`').replaceAll('\n', ' ');

function markdown(baseline: Report, current: Report, operational: Report, performance: PerformanceGroup[], paths: Record<string, string>): string {
  const link = (name: string) => `[${name}](${relative(dirname(paths.out), paths[name]).split(sep).join('/')})`;
  const lines = [
    '# Synthetic gameplay 场景比较', '',
    '本报告只比较固定配置、固定种子的游戏场景，不表示真实武器命中率，也不把真实装备性能作为校准目标。', '',
    `三组各有 ${SPECS.length} 个完整场景、每格 ${baseline.seeds} 次尝试，均使用种子 1–${baseline.seeds}。高度 ${baseline.altitude} m、初始速度 ${baseline.speed} m/s、物理步长 ${baseline.dt.toPrecision(6)} s。`, '',
    '## 口径与原始数据', '',
    '- **旧 direct / 新 direct**：沿用相同的旧测试协议，由测试入口直接创建导弹并强制维持 STT，跳过玩家的准备、捕获和实际释放流程。只有这两列用于同协议的新旧变化比较。',
    '- **新 operational**：从搜索开始，经 WeaponControl 完成准备、指定、请求和实际释放；ARH 使用 TWS，SARH 经 requestLock 实际获取 STT。它是独立的完整流程验证，无法发射的尝试单独记录。',
    '- 表中的距离是**初始间距**。Operational 的实际释放时刻和释放间距会随准备、观测和飞行过程变化，不能把三列之间的差异全归因于导弹飞行模型。',
    '- 命中比例的分母是已发射数量，未发射没有混入“已发射但未命中”。两种入口回答不同问题，不能互相替代。',
    '- 区间为重新计算的 95% Wilson 区间，仅描述这个有限游戏样本。即使某格全部命中，也不能据此宣称普适 100%；这些区间不证明现实表现。',
    '- 基线沿用旧版本的种子/实体编号约定。同编号种子用于对齐场景，不保证新旧模型拥有相同的随机轨迹。', '',
    `原始 JSON：${link('baseline')}、${link('current')}、${link('operational')}、${link('performance')}。汇总器检查完整性、所有格键、逐格唯一种子及计数；原始文件不被修改。`, '',
    '| 数据 | Revision | Config SHA-256 | Source SHA-256 |', '|---|---|---|---|',
    ...([['旧 direct', baseline], ['新 direct', current], ['新 operational', operational]] as const).map(([name, r]) =>
      `| ${name} | \`${md(r.revision)}\` | \`${r.configHash}\` | ${r.sourceHash ? `\`${r.sourceHash}\`` : '旧报告未记录；不补造'} |`), '',
    '## 固定 24 格', '',
    '三个结果列均为“命中 / 已发射 · 95% Wilson 区间”。末列依次是旧 direct、新 direct、新 operational 的未发射次数。', '',
    '| 游戏武器 → 目标 | 初始间距 | AI | 旧 direct | 新 direct | 新 operational | 未发射：旧 / 新 / 流程 |',
    '|---|---:|---|---|---|---|---:|',
  ];
  for (const spec of SPECS) {
    const key = keyOf(spec), cells = [baseline.cells.get(key)!, current.cells.get(key)!, operational.cells.get(key)!];
    lines.push(`| ${spec.weapon.toUpperCase()} → ${spec.target.toUpperCase()} | ${spec.km} km | ${spec.skill} | ${cells.map(formatCell).join(' | ')} | ${cells.map((c) => c.attempts - c.launched).join(' / ')} |`);
  }
  lines.push('', '## CPU 场景耗时', '',
    '每个版本每个场景运行 5 次；先取各次 P95，再取这 5 个 P95 的中位数。变化 =（新中位数 / 旧中位数 − 1）× 100%，正数表示耗时增加。原始计时行没有 source hash，此处按文件中的 baseline/current 标签呈现。', '',
    '这是 CPU/物理循环墙钟耗时，不含浏览器渲染或 GPU 测量，不能换算为已验证的游戏帧率。', '',
    '| CPU 场景 | 旧 5 次 P95（ms） | 新 5 次 P95（ms） | 旧中位数 | 新中位数 | 变化 |',
    '|---|---|---|---:|---:|---:|');
  for (const group of performance) {
    const old = group.baseline.map((r) => r.p95Ms), next = group.current.map((r) => r.p95Ms), a = median(old), b = median(next), change = (b / a - 1) * 100;
    lines.push(`| ${md(group.scenario)} · ${group.baseline[0].frames} frames/run | ${old.map((v) => v.toFixed(3)).join(', ')} | ${next.map((v) => v.toFixed(3)).join(', ')} | ${a.toFixed(3)} ms | ${b.toFixed(3)} ms | ${change >= 0 ? '+' : ''}${change.toFixed(1)}% |`);
  }
  return `${lines.join('\n')}\n`;
}

function main(): void {
  const paths: Record<string, string> = {};
  for (const arg of process.argv.slice(2)) {
    const match = /^--(baseline|current|operational|performance|out)=(.+)$/.exec(arg);
    if (!match) throw new Error('Use each of --baseline= --current= --operational= --performance= --out= exactly once');
    if (paths[match[1]]) fail(`Duplicate --${match[1]} argument`);
    paths[match[1]] = resolve(match[2]);
  }
  for (const name of ['baseline', 'current', 'operational', 'performance', 'out']) if (!paths[name]) fail(`Missing --${name}=path`);
  if (!paths.out.endsWith('.md')) fail('--out must name a Markdown (.md) file; raw JSON is never an output');
  const inputs = ['baseline', 'current', 'operational', 'performance'].map((name) => realpathSync(paths[name]));
  if (new Set(inputs).size !== inputs.length) fail('Input paths must name four distinct raw files');
  if (inputs.includes(existsSync(paths.out) ? realpathSync(paths.out) : paths.out)) fail('Output cannot overwrite an input file');
  const baseline = validateReport(paths.baseline, 'baseline', 'direct', false);
  const current = validateReport(paths.current, 'current', 'direct', true);
  const operational = validateReport(paths.operational, 'operational', 'operational', true);
  validateAlignment(baseline, current, operational);
  const performance = validatePerformance(paths.performance);
  const output = markdown(baseline, current, operational, performance, paths);
  mkdirSync(dirname(paths.out), { recursive: true });
  const temporary = `${paths.out}.${process.pid}.tmp`;
  writeFileSync(temporary, output); renameSync(temporary, paths.out);
  console.log(`Wrote ${paths.out}: ${SPECS.length} complete aligned cells, ${baseline.seeds} seeds each.`);
}

try { main(); }
catch (error) { console.error(`combat-summary: ${error instanceof Error ? error.message : String(error)}`); process.exitCode = 1; }
