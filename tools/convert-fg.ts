/**
 * FlightGear aircraft model (model XML + AC3D) → one GLB with the original object names, plus the
 * FlightGear animation hinges and a suggested `model.nodes` mapping for the aircraft data file.
 *
 *   npx tsx tools/convert-fg.ts --id f16c --xml vendor/fgaddon/f16/Models/F-16.xml --out public/models/f16c.glb
 *       [--tex-max 2048] [--hide a,b,…] [--show a,b,…] [--no-default-hide] [--submodels a,b,…]
 *       [--hinges tools/out/<id>-hinges.json] [--nodes tools/out/<id>-nodes.json]
 *
 * Frames. Vertices stay in the AC3D native frame (metres): x aft, y up, z LEFT. FlightGear's model XML
 * frame is x aft, y right, z up; FG loads an .ac as FG(x, y, z) = (x_ac, −z_ac, y_ac), so a point given in
 * the XML maps to the GLB as (x, y, z)_fg → (x, z, −y). This is a proper rotation, so a rotation of θ
 * about an FG axis (right-hand rule, which is FG's convention) is the same θ about the converted axis.
 *
 * Hierarchy. Root node `<id>` → the main .ac's objects (AC3D hierarchy and names preserved; loc/rot become
 * node transforms) + one wrapper node per included sub-model (named like the XML `<model><name>`, holding
 * its `<offsets>` and any constant (property-less) parent animations), containing that model's objects.
 * Duplicate names get `.dupN`. (three.js' GLTFLoader strips `.` from names → `Rudder.001` becomes
 * `Rudder001`; the original is kept in `object.userData.name`.)
 *
 * FlightGear animation nesting: several animations on one object compose with the FIRST listed outermost,
 * all axes given in the unrotated model frame: v' = A1 · A2 · … · An · v.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { acLocalMatrix, isPolygon, isSmooth, isTwoSided, parseAc3d, type AcFile, type AcObject, type Vec3 } from './ac3d';
import { GL_LINEAR, GL_LINEAR_MIPMAP_LINEAR, GL_REPEAT, GlbBuilder, type MaterialDef, type NodeDef, type PrimitiveInput } from './glb-writer';
import { formatAircraftJson } from './json-format';

// ───────────────────────────── CLI ─────────────────────────────
const argv = process.argv.slice(2);
const opt = (k: string) => {
  const i = argv.indexOf(`--${k}`);
  return i >= 0 ? argv[i + 1] : undefined;
};
const flag = (k: string) => argv.includes(`--${k}`);
const csv = (s?: string) => (s ? s.split(',').map((x) => x.trim()).filter(Boolean) : []);

const ID = opt('id') ?? 'model';
const XML = opt('xml');
if (!XML) {
  console.error('usage: npx tsx tools/convert-fg.ts --id <id> --xml <Models/model.xml> --out <file.glb> [--tex-max 2048] [--hide a,b]');
  process.exit(2);
}
const OUT = resolve(opt('out') ?? `public/models/${ID}.glb`);
const TEX_MAX = Number(opt('tex-max') ?? 2048);
const HINGES_OUT = resolve(opt('hinges') ?? `tools/out/${ID}-hinges.json`);
const NODES_OUT = resolve(opt('nodes') ?? `tools/out/${ID}-nodes.json`);

// ───────────────────────────── per-aircraft presets ─────────────────────────────
type Sense = 'teDown' | 'teLeft' | 'leDown' | 'openUp' | 'openDown' | 'openOut';
interface AnimRef {
  /** an object the FG animation acts on */
  obj: string;
  /** substring of the animation's property */
  prop: string;
  /** n-th matching animation in file order (default 0) */
  nth?: number;
}
interface MappingSpec {
  logical: string;
  drive: string;
  /** effector-style entry: rotation = gain·drive (deg), sign of gain derived from geometry for `sense` */
  sense?: Sense;
  /** |gain| (default 1 deg per deg) */
  gainMag?: number;
  /** GLB nodes; default = the referenced animation's objects (those present in the GLB) */
  nodes?: string[];
  /** FG animation that provides the hinge (default: first property-driven rotate of nodes[0]) */
  anim?: AnimRef;
  /** 0..1 drive (gear/canopy): emit angle_deg + range from the FG factor/offset/clamps */
  staged?: 'gear' | 'canopy';
  /** the FG hinge centre may be mirrored to the wrong side: test as-written vs mirrored lines against the forward edge */
  checkMirror?: boolean;
  /** scale entry (nozzle): scale at drive 0 and 1 */
  scale?: [number, number];
}
interface Preset {
  /** sub-models (XML `<model><name>`) that belong to the exterior airframe */
  submodels: string[];
  /** objects not exported: effects, lights, alternative/variant parts, stores */
  hide: Record<string, string>;
  mapping: MappingSpec[];
}

const gearAnim = (obj: string, nth = 0): AnimRef => ({ obj, prop: 'position-norm', nth });
const PRESETS: Record<string, Preset> = {
  // FlightGear F-16 (github.com/NikolaiVChr/f16), configured as a USAF Block 50 (GE F110 engine, variant-id 5).
  f16c: {
    submodels: ['GE_nozzle', 'brakeL', 'brakeU', 'outlet'],
    hide: {
      ExternalFlame: 'afterburner flame effect',
      InternalFlame: 'afterburner flame effect',
      FanSpinning: 'engine-running variant of Fan (FG selects one of Fan/FanSpinning)',
      Turbine: 'never shown in FG (select on a non-existent property)',
      GreenPosLight1: 'light (FG select: false)',
      RedPosLight1: 'light (FG select: false)',
      WingGreenPosLight: 'light (FG select: false)',
      WingRedPosLight: 'light (FG select: false)',
      LowFormationLlight: 'formation light (lights-on, non-shader only)',
      FwdFormationLight: 'formation light (lights-on, non-shader only)',
      AftPosLight1: 'formation light (lights-on, non-shader only)',
      AftPosLight2: 'formation light (lights-on, non-shader only)',
      RNLAF_Tailroot: 'RNLAF variant (drag-chute fairing); USAF_Tailroot is used',
      Chute: 'RNLAF variant drag chute',
      LWStation1: 'pylon (shown only with stores)',
      LWStation2: 'pylon (shown only with stores)',
      LWStation3: 'pylon (shown only with stores)',
      RWStation1: 'pylon (shown only with stores)',
      RWStation2: 'pylon (shown only with stores)',
      RWStation3: 'pylon (shown only with stores)',
      InNozzleROpen: 'open-nozzle variant of InNozzleR (FG switches at nozzle-pos-norm 0.5)',
    },
    mapping: [
      { logical: 'stab_L', nodes: ['LeftUpperHorizonTail', 'LeftLowerHorizonTail'], drive: 'stab_L', sense: 'teDown' },
      { logical: 'stab_R', nodes: ['RightUpperHorizonTail', 'RightLowerHorizonTail'], drive: 'stab_R', sense: 'teDown' },
      // The F-16 flaperon is the FG "Flap" pair; the "Aileron" objects are the fixed outboard trailing edge
      // (static in FG: their animations/effect rotations are commented out).
      { logical: 'flaperon_L', nodes: ['LeftUpperFlap', 'LeftLowerFlap'], drive: 'ail_L', sense: 'teDown' },
      { logical: 'flaperon_R', nodes: ['RightUpperFlap', 'RightLowerFlap'], drive: 'ail_R', sense: 'teDown' },
      { logical: 'rudder', anim: { obj: 'Rudder.001', prop: 'rudder' }, drive: 'rudder', sense: 'teLeft' },
      { logical: 'lef_L', nodes: ['LeftUpperLef', 'LeftLowerLef'], drive: 'lef_L', sense: 'leDown' },
      { logical: 'lef_R', nodes: ['RightUpperLef', 'RightLowerLef'], drive: 'lef_R', sense: 'leDown' },
      { logical: 'speedbrake_UL', nodes: ['LeftUpperSpeedbrake', 'LeftUpperSpeedbrake.001'], drive: 'speedbrake', sense: 'openUp', checkMirror: true },
      { logical: 'speedbrake_LL', nodes: ['LeftLowerSpeedbrake', 'LeftLowerSpeedbrake.001'], drive: 'speedbrake', sense: 'openDown', checkMirror: true },
      { logical: 'speedbrake_UR', nodes: ['RightUpperSpeedbrake', 'RightUpperSpeedbrake.001'], drive: 'speedbrake', sense: 'openUp', checkMirror: true },
      { logical: 'speedbrake_LR', nodes: ['RightLowerSpeedbrake', 'RightLowerSpeedbrake.001'], drive: 'speedbrake', sense: 'openDown', checkMirror: true },
      // landing gear, FG file order (entries sharing a node compose earlier-outer)
      { logical: 'gearNoseDoor', anim: gearAnim('ExternalFrontGearDoor'), drive: 'gear', staged: 'gear' },
      { logical: 'gearNose', anim: gearAnim('FrontUpperStrut'), drive: 'gear', staged: 'gear' },
      { logical: 'gearNoseAftStrut', anim: gearAnim('FrontAftStrut', 1), drive: 'gear', staged: 'gear' },
      { logical: 'gearNoseWheelTurn', anim: gearAnim('FrontTire', 1), drive: 'gear', staged: 'gear' },
      { logical: 'gearDoor_R', anim: gearAnim('ExternalRightMainDoor'), drive: 'gear', staged: 'gear' },
      { logical: 'gearMain_R', anim: gearAnim('RightMainStrut'), drive: 'gear', staged: 'gear' },
      { logical: 'gearMainStrut_R', anim: gearAnim('RightLowerMainStrut', 1), drive: 'gear', staged: 'gear' },
      { logical: 'gearMainUpperStrut_R', anim: gearAnim('RightUpperMainStrut', 2), drive: 'gear', staged: 'gear' },
      { logical: 'gearMainWheelTurn_R', anim: gearAnim('RightMainTire', 1), drive: 'gear', staged: 'gear' },
      { logical: 'gearDoor_L', anim: gearAnim('ExternalLeftMainDoor'), drive: 'gear', staged: 'gear' },
      { logical: 'gearMain_L', anim: gearAnim('LeftMainStrut'), drive: 'gear', staged: 'gear' },
      { logical: 'gearMainStrut_L', anim: gearAnim('LeftLowerMainStrut', 1), drive: 'gear', staged: 'gear' },
      { logical: 'gearMainUpperStrut_L', anim: gearAnim('LeftUpperMainStrut', 2), drive: 'gear', staged: 'gear' },
      { logical: 'gearMainWheelTurn_L', anim: gearAnim('LeftMainTire', 1), drive: 'gear', staged: 'gear' },
      { logical: 'canopy', anim: { obj: 'CanopyFrame', prop: 'canopy' }, drive: 'canopy', staged: 'canopy' },
      // GE F110 nozzle: inner liner scales radially 1 → 1.2 with nozzle-pos-norm; 12 outer petals rotate
      // −10°·nozzle-pos-norm about their own hinges (outwards = opening).
      { logical: 'nozzle', nodes: ['InNozzleR'], drive: 'nozzleArea', scale: [1, 1.2] },
      ...Array.from({ length: 12 }, (_, i): MappingSpec => {
        const obj = `NozzlePetal.0${24 + i}`;
        return { logical: `nozzlePetal_${String(i + 1).padStart(2, '0')}`, nodes: [obj], anim: { obj, prop: 'nozzle', nth: 0 }, drive: 'nozzleArea', sense: 'openOut', gainMag: 10 };
      }),
    ],
  },
};
// FG multiplay aliases used in the F-16 XML (f16-base.xml) — documentation for hinges.json
const MP_ALIASES: Record<string, string> = {
  'sim/multiplay/generic/float[0]': 'engines/engine[0]/nozzle-pos-norm',
  'sim/multiplay/generic/float[4]': 'fdm/jsbsim/fcs/dht-right-pos-rad',
  'sim/multiplay/generic/float[5]': 'fdm/jsbsim/fcs/left-flaperon-norm',
  'sim/multiplay/generic/float[6]': 'fdm/jsbsim/fcs/right-flaperon-norm',
  'sim/multiplay/generic/float[7]': 'gear/gear[0]/steering-norm',
};
const preset: Preset = PRESETS[ID] ?? { submodels: [], hide: {}, mapping: [] };
if (!PRESETS[ID]) console.warn(`[convert-fg] no preset for '${ID}': no sub-models, no default hides, generic gear/canopy mapping only`);

// ───────────────────────────── small math (column-major 4×4, glTF layout) ─────────────────────────────
type M4 = number[];
const I4 = (): M4 => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
function mul(a: M4, b: M4): M4 {
  const o = new Array<number>(16);
  for (let c = 0; c < 4; c++)
    for (let r = 0; r < 4; r++) o[c * 4 + r] = a[r] * b[c * 4] + a[4 + r] * b[c * 4 + 1] + a[8 + r] * b[c * 4 + 2] + a[12 + r] * b[c * 4 + 3];
  return o;
}
const mulAll = (...ms: M4[]) => ms.reduce((a, b) => mul(a, b), I4());
const T = (t: Vec3): M4 => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, t[0], t[1], t[2], 1];
const S = (s: Vec3): M4 => [s[0], 0, 0, 0, 0, s[1], 0, 0, 0, 0, s[2], 0, 0, 0, 0, 1];
const sub3 = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const add3 = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const scl3 = (a: Vec3, k: number): Vec3 => [a[0] * k, a[1] * k, a[2] * k];
const dot3 = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const len3 = (a: Vec3) => Math.hypot(a[0], a[1], a[2]);
const norm3 = (a: Vec3): Vec3 => {
  const l = len3(a);
  return l > 0 ? scl3(a, 1 / l) : [0, 0, 0];
};
const neg3 = (a: Vec3): Vec3 => [-a[0], -a[1], -a[2]];
/** rotation by `rad` about unit-or-not `axis` through the origin, right-hand rule */
function R(axis: Vec3, rad: number): M4 {
  const [x, y, z] = norm3(axis);
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  const t = 1 - c;
  return [t * x * x + c, t * x * y + s * z, t * x * z - s * y, 0, t * x * y - s * z, t * y * y + c, t * y * z + s * x, 0, t * x * z + s * y, t * y * z - s * x, t * z * z + c, 0, 0, 0, 0, 1];
}
const aboutPoint = (m: M4, c: Vec3) => mulAll(T(c), m, T(neg3(c)));
const xp = (m: M4, p: Vec3): Vec3 => [
  m[0] * p[0] + m[4] * p[1] + m[8] * p[2] + m[12],
  m[1] * p[0] + m[5] * p[1] + m[9] * p[2] + m[13],
  m[2] * p[0] + m[6] * p[1] + m[10] * p[2] + m[14],
];
const xd = (m: M4, d: Vec3): Vec3 => [m[0] * d[0] + m[4] * d[1] + m[8] * d[2], m[1] * d[0] + m[5] * d[1] + m[9] * d[2], m[2] * d[0] + m[6] * d[1] + m[10] * d[2]];
function invAffine(m: M4): M4 {
  const [a, b, c, d, e, f, g, h, i] = [m[0], m[4], m[8], m[1], m[5], m[9], m[2], m[6], m[10]]; // rows
  const A = e * i - f * h;
  const B = -(d * i - f * g);
  const C = d * h - e * g;
  const det = a * A + b * B + c * C;
  if (Math.abs(det) < 1e-15) throw new Error('singular matrix');
  const inv3 = [A, -(b * i - c * h), b * f - c * e, B, a * i - c * g, -(a * f - c * d), C, -(a * h - b * g), a * e - b * d].map((x) => x / det); // row-major
  const o: M4 = [inv3[0], inv3[3], inv3[6], 0, inv3[1], inv3[4], inv3[7], 0, inv3[2], inv3[5], inv3[8], 0, 0, 0, 0, 1];
  const t = xd(o, [m[12], m[13], m[14]]);
  o[12] = -t[0];
  o[13] = -t[1];
  o[14] = -t[2];
  return o;
}
const isIdentity = (m: M4) => m.every((v, i) => Math.abs(v - (i % 5 === 0 ? 1 : 0)) < 1e-12);
/** FG model frame → GLB (AC3D) frame and back */
const FG2AC: M4 = [1, 0, 0, 0, 0, 0, -1, 0, 0, 1, 0, 0, 0, 0, 0, 1];
const AC2FG: M4 = [1, 0, 0, 0, 0, 0, 1, 0, 0, -1, 0, 0, 0, 0, 0, 1];
const fgToAc = (p: Vec3): Vec3 => [p[0], p[2], -p[1]];
const r4 = (x: number) => Math.round(x * 1e4) / 1e4 + 0; // + 0 turns -0 into 0
const r6 = (x: number) => Math.round(x * 1e6) / 1e6 + 0;
const rv = (v: Vec3, f = r4): Vec3 => [f(v[0]), f(v[1]), f(v[2])];

/** glTF node transform fields for a local matrix (TRS when it decomposes cleanly, else `matrix`). */
function nodeTransform(m: M4): Pick<NodeDef, 'translation' | 'rotation' | 'scale' | 'matrix'> {
  if (isIdentity(m)) return {};
  const out: Pick<NodeDef, 'translation' | 'rotation' | 'scale' | 'matrix'> = {};
  const t: Vec3 = [m[12], m[13], m[14]];
  const cols: Vec3[] = [
    [m[0], m[1], m[2]],
    [m[4], m[5], m[6]],
    [m[8], m[9], m[10]],
  ];
  const s = cols.map(len3) as Vec3;
  const r = cols.map((c, i) => scl3(c, 1 / s[i]));
  const ortho = Math.abs(dot3(r[0], r[1])) < 1e-6 && Math.abs(dot3(r[0], r[2])) < 1e-6 && Math.abs(dot3(r[1], r[2])) < 1e-6;
  const det = r[0][0] * (r[1][1] * r[2][2] - r[2][1] * r[1][2]) - r[1][0] * (r[0][1] * r[2][2] - r[2][1] * r[0][2]) + r[2][0] * (r[0][1] * r[1][2] - r[1][1] * r[0][2]);
  if (!ortho || det < 0) return { matrix: m.map(r6) };
  if (len3(t) > 0) out.translation = rv(t, r6);
  // rotation matrix (columns r0 r1 r2) → quaternion
  const [m00, m10, m20] = r[0];
  const [m01, m11, m21] = r[1];
  const [m02, m12, m22] = r[2];
  const tr = m00 + m11 + m22;
  let q: [number, number, number, number];
  if (tr > 0) {
    const k = 0.5 / Math.sqrt(tr + 1);
    q = [(m21 - m12) * k, (m02 - m20) * k, (m10 - m01) * k, 0.25 / k];
  } else if (m00 > m11 && m00 > m22) {
    const k = 2 * Math.sqrt(1 + m00 - m11 - m22);
    q = [0.25 * k, (m01 + m10) / k, (m02 + m20) / k, (m21 - m12) / k];
  } else if (m11 > m22) {
    const k = 2 * Math.sqrt(1 + m11 - m00 - m22);
    q = [(m01 + m10) / k, 0.25 * k, (m12 + m21) / k, (m02 - m20) / k];
  } else {
    const k = 2 * Math.sqrt(1 + m22 - m00 - m11);
    q = [(m02 + m20) / k, (m12 + m21) / k, 0.25 * k, (m10 - m01) / k];
  }
  const ql = Math.hypot(...q);
  q = q.map((x) => x / ql) as typeof q;
  if (Math.abs(q[3] - 1) > 1e-12) out.rotation = q.map((x) => r6(x)) as typeof q;
  if (s.some((x) => Math.abs(x - 1) > 1e-9)) out.scale = rv(s, r6);
  return out;
}

// ───────────────────────────── minimal XML (FlightGear PropertyList) ─────────────────────────────
interface XNode {
  tag: string;
  attrs: Record<string, string>;
  kids: XNode[];
  text: string;
}
const decodeXml = (s: string) =>
  s.replace(/&(lt|gt|amp|quot|apos|#\d+|#x[0-9a-f]+);/gi, (_, e: string) =>
    e === 'lt' ? '<' : e === 'gt' ? '>' : e === 'amp' ? '&' : e === 'quot' ? '"' : e === 'apos' ? "'" : String.fromCodePoint(e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : Number(e.slice(1))),
  );
function parseXml(src: string, file: string): XNode {
  const s = src
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<!\[CDATA\[[\s\S]*?\]\]>/g, '')
    .replace(/<\?[\s\S]*?\?>/g, '')
    .replace(/<!DOCTYPE[^>]*>/gi, '');
  const root: XNode = { tag: '#document', attrs: {}, kids: [], text: '' };
  const stack = [root];
  const re = /<(\/?)([A-Za-z_][\w.:-]*)((?:\s+[\w.:-]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>|([^<]+)/g;
  for (let m = re.exec(s); m; m = re.exec(s)) {
    const top = stack[stack.length - 1];
    if (m[5] !== undefined) {
      top.text += m[5];
      continue;
    }
    const [, close, tag, attrStr, selfClose] = m;
    if (close) {
      if (top.tag !== tag) throw new Error(`${file}: </${tag}> closes <${top.tag}>`);
      stack.pop();
      continue;
    }
    const attrs: Record<string, string> = {};
    for (const a of attrStr.matchAll(/([\w.:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) attrs[a[1]] = decodeXml(a[2] ?? a[3] ?? '');
    const node: XNode = { tag, attrs, kids: [], text: '' };
    top.kids.push(node);
    if (!selfClose) stack.push(node);
  }
  if (stack.length !== 1) throw new Error(`${file}: unclosed <${stack[stack.length - 1].tag}>`);
  const fix = (n: XNode) => {
    n.text = decodeXml(n.text).trim();
    n.kids.forEach(fix);
  };
  fix(root);
  const pl = root.kids.find((k) => k.tag === 'PropertyList');
  if (!pl) throw new Error(`${file}: no <PropertyList>`);
  return pl;
}
const kid = (n: XNode | undefined, tag: string) => n?.kids.find((k) => k.tag === tag);
const kidsOf = (n: XNode | undefined, tag: string) => n?.kids.filter((k) => k.tag === tag) ?? [];
const at = (n: XNode | undefined, path: string) => path.split('/').reduce<XNode | undefined>((a, t) => kid(a, t), n);
const txt = (n: XNode | undefined, path: string) => at(n, path)?.text;
function numAt(n: XNode | undefined, path: string): number | undefined {
  const t = txt(n, path);
  if (t === undefined || t === '') return undefined;
  const v = Number(t);
  return Number.isFinite(v) ? v : undefined;
}
const compactXml = (n: XNode): string =>
  n.kids.length ? `${n.tag}(${n.kids.map(compactXml).join(', ')})` : n.text !== '' ? `${n.tag}=${n.text}` : n.tag;

function loadPropertyList(file: string): XNode {
  const pl = parseXml(readFileSync(file, 'utf8'), file);
  const inc = pl.attrs.include;
  if (inc) {
    const base = loadPropertyList(resolve(dirname(file), inc));
    return { ...pl, kids: [...base.kids, ...pl.kids] };
  }
  return pl;
}

// ───────────────────────────── locating files ─────────────────────────────
const XML_PATH = resolve(XML);
const MODEL_DIR = dirname(XML_PATH);
function findAircraftRoot(dir: string): string {
  for (let d = dir; d !== dirname(d); d = dirname(d)) if (readdirSync(d).some((f) => f.endsWith('-set.xml'))) return d;
  return dirname(dir);
}
const AC_ROOT = findAircraftRoot(MODEL_DIR);
/** FG path ("Aircraft/<dir>/…", or relative to the referencing file) → local file, or null */
function resolveFgPath(p: string, curDir: string): string | null {
  const m = /^\/?Aircraft\/[^/]+\/(.+)$/.exec(p);
  const cands = m ? [join(AC_ROOT, m[1])] : [resolve(curDir, p), join(AC_ROOT, p)];
  return cands.find((c) => existsSync(c) && statSync(c).isFile()) ?? null;
}
const rel = (p: string) => relative(process.cwd(), p);

// ───────────────────────────── model parts (main .ac + sub-models) ─────────────────────────────
interface Part {
  /** '' = main model, else the sub-model's <name> */
  name: string;
  xmlFile: string | null;
  xml: XNode | null;
  acFile: string;
  ac: AcFile;
  /** part FG frame → main FG frame */
  placeFg: M4;
  /** part AC frame → main AC (GLB) frame = FG2AC · placeFg · AC2FG */
  placeAc: M4;
  notes: string[];
}

const mainXml = loadPropertyList(XML_PATH);
const mainAcPath = txt(mainXml, 'path');
if (!mainAcPath) throw new Error(`${XML}: no <path>`);
const parts: Part[] = [];
const warnings: string[] = [];
const warn = (s: string) => {
  warnings.push(s);
  console.warn(`[convert-fg] ${s}`);
};
function loadAc(file: string): AcFile {
  const ac = parseAc3d(readFileSync(file, 'utf8'), rel(file));
  for (const w of ac.warnings.slice(0, 5)) warn(w);
  if (ac.warnings.length > 5) warn(`${rel(file)}: ${ac.warnings.length - 5} more parser warnings`);
  return ac;
}
{
  const f = resolveFgPath(mainAcPath, MODEL_DIR);
  if (!f) throw new Error(`main model ${mainAcPath} not found`);
  // the main model's own <offsets> apply to everything (sub-models and animations too) — identity for the F-16
  const off = kid(mainXml, 'offsets');
  if (off && off.kids.length) warn(`main <offsets> ignored (it moves the whole model uniformly): ${compactXml(off)}`);
  parts.push({ name: '', xmlFile: XML_PATH, xml: mainXml, acFile: f, ac: loadAc(f), placeFg: I4(), placeAc: I4(), notes: [] });
}

/** FG `<offsets>` → matrix (OSG: pitch about y, then roll about x, then heading about z, then translate) */
function offsetsMatrix(off: XNode | undefined): M4 {
  if (!off) return I4();
  const d = Math.PI / 180;
  const rot = mulAll(R([0, 0, 1], (numAt(off, 'heading-deg') ?? 0) * d), R([1, 0, 0], (numAt(off, 'roll-deg') ?? 0) * d), R([0, 1, 0], (numAt(off, 'pitch-deg') ?? 0) * d));
  return mul(T([numAt(off, 'x-m') ?? 0, numAt(off, 'y-m') ?? 0, numAt(off, 'z-m') ?? 0]), rot);
}

/** Axis of a rotate/translate animation: two-point or centre+direction form (FG frame). */
function animAxis(a: XNode): { center: Vec3; dir: Vec3; p1: Vec3; p2: Vec3; twoPoint: boolean } | null {
  const ax = kid(a, 'axis');
  if (ax && kid(ax, 'x1-m')) {
    const p1: Vec3 = [numAt(ax, 'x1-m') ?? 0, numAt(ax, 'y1-m') ?? 0, numAt(ax, 'z1-m') ?? 0];
    const p2: Vec3 = [numAt(ax, 'x2-m') ?? 0, numAt(ax, 'y2-m') ?? 0, numAt(ax, 'z2-m') ?? 0];
    return { center: scl3(add3(p1, p2), 0.5), dir: norm3(sub3(p2, p1)), p1, p2, twoPoint: true };
  }
  const dir: Vec3 = [numAt(ax, 'x') ?? 0, numAt(ax, 'y') ?? 0, numAt(ax, 'z') ?? 0];
  if (len3(dir) === 0) return null;
  const center: Vec3 = [numAt(a, 'center/x-m') ?? 0, numAt(a, 'center/y-m') ?? 0, numAt(a, 'center/z-m') ?? 0];
  const u = norm3(dir);
  return { center, dir: u, p1: center, p2: add3(center, u), twoPoint: false };
}

/** Constant transform of a property-less, expression-less animation (FG frame), or null if not constant. */
function staticAnimMatrix(a: XNode): M4 | null {
  const type = txt(a, 'type');
  if (txt(a, 'property') || kid(a, 'expression') || kid(a, 'interpolation')) return null;
  const factor = numAt(a, 'factor') ?? 1;
  if (type === 'translate') {
    const ax = animAxis(a);
    if (!ax) return null;
    const v = (numAt(a, 'offset-m') ?? 0) + factor * (numAt(a, 'starting-position-m') ?? 0);
    return T(scl3(ax.dir, v));
  }
  if (type === 'rotate') {
    const ax = animAxis(a);
    if (!ax) return null;
    const deg = (numAt(a, 'offset-deg') ?? 0) + factor * (numAt(a, 'starting-position-deg') ?? 0);
    return aboutPoint(R(ax.dir, (deg * Math.PI) / 180), ax.center);
  }
  if (type === 'scale') {
    const off = numAt(a, 'offset') ?? 0;
    const sc: Vec3 = [numAt(a, 'x-offset') ?? off, numAt(a, 'y-offset') ?? off, numAt(a, 'z-offset') ?? off];
    if (sc.some((x) => x === 0)) warn(`static scale animation with a zero component: ${compactXml(a)}`);
    return aboutPoint(S(sc), [numAt(a, 'center/x-m') ?? 0, numAt(a, 'center/y-m') ?? 0, numAt(a, 'center/z-m') ?? 0]);
  }
  return null;
}
const animObjects = (a: XNode) => kidsOf(a, 'object-name').map((o) => o.text);

const skippedModels: { name: string; path: string; reason: string }[] = [];
for (const m of kidsOf(mainXml, 'model')) {
  const name = txt(m, 'name') ?? '';
  const path = txt(m, 'path') ?? '';
  if (!preset.submodels.includes(name)) {
    skippedModels.push({ name, path, reason: txt(m, 'usage') === 'interior' ? 'interior' : 'not part of the exterior airframe preset' });
    continue;
  }
  const xmlFile = resolveFgPath(path, MODEL_DIR);
  if (!xmlFile) {
    warn(`sub-model ${name}: ${path} not found`);
    continue;
  }
  let subXml: XNode | null = null;
  let acFile = xmlFile;
  if (xmlFile.endsWith('.xml')) {
    subXml = loadPropertyList(xmlFile);
    const p = txt(subXml, 'path');
    const f = p ? resolveFgPath(p, dirname(xmlFile)) : null;
    if (!f) {
      warn(`sub-model ${name}: its <path> ${p} not found`);
      continue;
    }
    acFile = f;
    if (kidsOf(subXml, 'model').length) warn(`sub-model ${name}: nested <model>s not converted`);
  }
  const notes: string[] = [];
  // parent animations on the sub-model with no property are constant transforms: compose them in FG
  // order (first listed = outermost) outside the <offsets> alignment node
  let place = I4();
  for (const a of kidsOf(mainXml, 'animation')) {
    if (!animObjects(a).includes(name)) continue;
    const type = txt(a, 'type') ?? '';
    if (['select', 'noshadow', 'range', 'material'].includes(type)) continue;
    const mtx = staticAnimMatrix(a);
    if (mtx) {
      place = mul(place, mtx);
      notes.push(`constant ${type} from ${basename(XML_PATH)} applied: ${compactXml(a)}`);
    } else warn(`sub-model ${name}: property-driven parent animation not converted: ${compactXml(a)}`);
  }
  const subOff = subXml ? kid(subXml, 'offsets') : undefined;
  const placeFg = mulAll(place, offsetsMatrix(kid(m, 'offsets')), offsetsMatrix(subOff));
  parts.push({ name, xmlFile: subXml ? xmlFile : null, xml: subXml, acFile, ac: loadAc(acFile), placeFg, placeAc: mulAll(FG2AC, placeFg, AC2FG), notes });
}
for (const n of preset.submodels) if (!parts.some((p) => p.name === n)) warn(`preset sub-model '${n}' not found in ${basename(XML_PATH)}`);

// ───────────────────────────── animations & effect rotations → hinges ─────────────────────────────
interface AnimRec {
  file: string;
  part: string;
  order: number;
  type: string;
  objects: string[];
  property: string | null;
  propertyAlias?: string;
  expression: boolean;
  factor: number;
  offset: number;
  min: number | null;
  max: number | null;
  interpolation: [number, number][] | null;
  condition: string | null;
  /** as written, in the part's FG frame */
  fg: { center?: Vec3; axis?: Vec3; p1?: Vec3; p2?: Vec3 };
  /** hinge line (rotate) or direction (translate) in the GLB frame */
  p1?: Vec3;
  p2?: Vec3;
  direction?: Vec3;
  constant: boolean;
}
interface EffectRec {
  file: string;
  objects: string[];
  property: string | null;
  fg: { p1: Vec3; p2: Vec3 };
  p1: Vec3;
  p2: Vec3;
}
interface SelectRec {
  file: string;
  objects: string[];
  condition: string | null;
}
const anims: AnimRec[] = [];
const effects: EffectRec[] = [];
const selects: SelectRec[] = [];
for (const part of parts) {
  if (!part.xml || !part.xmlFile) continue;
  const file = rel(part.xmlFile);
  const toGlb = (p: Vec3) => fgToAc(xp(part.placeFg, p));
  let order = 0;
  for (const a of kidsOf(part.xml, 'animation')) {
    const type = txt(a, 'type') ?? '';
    const objects = animObjects(a);
    if (type === 'select') {
      selects.push({ file, objects, condition: kid(a, 'condition') ? compactXml(kid(a, 'condition')!) : null });
      continue;
    }
    if (type !== 'rotate' && type !== 'translate') continue;
    const unit = type === 'rotate' ? 'deg' : 'm';
    const property = txt(a, 'property') ?? null;
    const interp = kid(a, 'interpolation');
    const rec: AnimRec = {
      file,
      part: part.name,
      order: order++,
      type,
      objects,
      property,
      expression: !!kid(a, 'expression'),
      factor: numAt(a, 'factor') ?? 1,
      offset: numAt(a, `offset-${unit}`) ?? 0,
      min: numAt(a, `min-${unit}`) ?? null,
      max: numAt(a, `max-${unit}`) ?? null,
      interpolation: interp ? kidsOf(interp, 'entry').map((e) => [numAt(e, 'ind') ?? 0, numAt(e, 'dep') ?? 0]) : null,
      condition: kid(a, 'condition') ? compactXml(kid(a, 'condition')!) : null,
      fg: {},
      constant: !property && !kid(a, 'expression'),
    };
    if (property && MP_ALIASES[property]) rec.propertyAlias = MP_ALIASES[property];
    const ax = animAxis(a);
    if (!ax) warn(`${file}: ${type} of ${objects.join(',')} has no usable axis`);
    else if (type === 'rotate') {
      rec.fg = ax.twoPoint ? { p1: ax.p1, p2: ax.p2 } : { center: ax.center, axis: rv(ax.dir, r6) };
      rec.p1 = rv(toGlb(ax.p1), r6);
      rec.p2 = rv(toGlb(ax.p2), r6);
    } else {
      rec.fg = ax.twoPoint ? { p1: ax.p1, p2: ax.p2 } : { axis: rv(ax.dir, r6) };
      rec.direction = rv(norm3(fgToAc(xd(part.placeFg, ax.dir))), r6);
    }
    anims.push(rec);
  }
  for (const e of kidsOf(part.xml, 'effect')) {
    const p = kid(e, 'parameters');
    if (!p || numAt(p, 'rotation-x1') === undefined) continue;
    const g = (k: string) => numAt(p, k) ?? 0;
    const p1: Vec3 = [g('rotation-x1'), g('rotation-y1'), g('rotation-z1')];
    const p2: Vec3 = [g('rotation-x2'), g('rotation-y2'), g('rotation-z2')];
    effects.push({ file, objects: animObjects(e), property: txt(p, 'rotation-rad/use') ?? txt(p, 'rotation-rad') ?? null, fg: { p1, p2 }, p1: rv(toGlb(p1), r6), p2: rv(toGlb(p2), r6) });
  }
}

// ───────────────────────────── scene graph ─────────────────────────────
interface SNode {
  name: string;
  local: M4;
  world: M4;
  obj: AcObject | null;
  part: Part;
  kids: SNode[];
  parent: SNode | null;
}
const hide = new Map<string, string>(flag('no-default-hide') ? [] : Object.entries(preset.hide));
for (const h of csv(opt('hide'))) hide.set(h, 'command line --hide');
for (const s of csv(opt('show'))) hide.delete(s);
const hidden: { name: string; reason: string; part: string }[] = [];

function buildNode(o: AcObject, part: Part, parent: SNode): SNode | null {
  const name = o.name ?? `${o.type}`;
  if (hide.has(name)) {
    hidden.push({ name, reason: hide.get(name)!, part: part.name || basename(part.acFile) });
    return null;
  }
  if (o.hidden) warn(`${name}: AC3D 'hidden' flag ignored (exported)`);
  if (o.rot && o.rot.some((v, i) => Math.abs(v - (i % 4 === 0 ? 1 : 0)) > 1e-9))
    warn(`${name}: 'rot' read as row-major R with v_parent = R·v + loc (OpenSceneGraph convention) — verify orientation`);
  const n: SNode = { name, local: acLocalMatrix(o), world: I4(), obj: o, part, kids: [], parent };
  for (const k of o.kids) {
    const c = buildNode(k, part, n);
    if (c) n.kids.push(c);
  }
  if (o.kids.length && !n.kids.length && !o.surfaces.length) {
    // a group whose children were all hidden carries nothing
    hidden.push({ name, reason: 'empty after hiding its children', part: part.name || basename(part.acFile) });
    return null;
  }
  return n;
}
const root: SNode = { name: ID, local: I4(), world: I4(), obj: null, part: parts[0], kids: [], parent: null };
for (const part of parts) {
  let host = root;
  const wl = acLocalMatrix(part.ac.world);
  if (part.name) {
    host = { name: part.name, local: mul(part.placeAc, wl), world: I4(), obj: null, part, kids: [], parent: root };
    root.kids.push(host);
  } else if (!isIdentity(wl)) {
    host = { name: part.ac.world.name ?? 'world', local: wl, world: I4(), obj: null, part, kids: [], parent: root };
    root.kids.push(host);
  }
  if (part.ac.world.vertices.length) warn(`${rel(part.acFile)}: geometry on the world object ignored`);
  for (const k of part.ac.world.kids) {
    const c = buildNode(k, part, host);
    if (c) host.kids.push(c);
  }
}
for (const h of hide.keys()) if (!hidden.some((x) => x.name === h)) warn(`hide: no object named '${h}'`);
// unique names
{
  const seen = new Map<string, number>();
  const visit = (n: SNode) => {
    const k = seen.get(n.name) ?? 0;
    seen.set(n.name, k + 1);
    if (k > 0) {
      warn(`duplicate node name '${n.name}' → '${n.name}.dup${k}'`);
      n.name = `${n.name}.dup${k}`;
    }
    n.kids.forEach(visit);
  };
  visit(root);
}
const allNodes: SNode[] = [];
(function collect(n: SNode) {
  allNodes.push(n);
  n.kids.forEach(collect);
})(root);
const byName = new Map(allNodes.map((n) => [n.name, n]));
function updateWorld(n: SNode, pw: M4) {
  n.world = mul(pw, n.local);
  for (const k of n.kids) updateWorld(k, n.world);
}
/** world-space vertices of a node and its descendants */
function worldVerts(n: SNode): Vec3[] {
  const out: Vec3[] = [];
  const visit = (m: SNode) => {
    const v = m.obj?.vertices ?? [];
    for (let i = 0; i < v.length; i += 3) out.push(xp(m.world, [v[i], v[i + 1], v[i + 2]]));
    m.kids.forEach(visit);
  };
  visit(n);
  return out;
}

// ───────────────────────────── mapping (model.nodes) ─────────────────────────────
interface NodeMap {
  node: string[];
  hinge?: [Vec3, Vec3];
  drive: string;
  gain: number;
  range?: [number, number];
  angle_deg?: number;
  scale?: [number, number];
}
const mapping: Record<string, NodeMap> = {};
const mapNotes: Record<string, string[]> = {};
const baked: { node: string; angle_deg: number; hinge: [Vec3, Vec3]; reason: string }[] = [];
const note = (k: string, s: string) => (mapNotes[k] ??= []).push(s);

const propertyRotates = (obj: string, prop?: string) =>
  anims.filter((a) => a.type === 'rotate' && !a.constant && a.objects.includes(obj) && (prop === undefined || (a.property ?? '').includes(prop) || (a.propertyAlias ?? '').includes(prop)));
function findAnim(ref: AnimRef): AnimRec | undefined {
  return propertyRotates(ref.obj, ref.prop)[ref.nth ?? 0];
}
const presentNodes = (names: string[], logical: string) =>
  names.filter((n) => {
    if (byName.has(n)) return true;
    if (!hide.has(n)) note(logical, `object '${n}' (FG) not in the GLB`);
    return false;
  });
/** FG clamp/offset/factor (or interpolation) value of an animation at property value p */
function animValue(a: AnimRec, p: number): number {
  let v: number;
  if (a.interpolation && a.interpolation.length) {
    const t = a.interpolation;
    if (p <= t[0][0]) v = t[0][1];
    else if (p >= t[t.length - 1][0]) v = t[t.length - 1][1];
    else {
      let i = 1;
      while (t[i][0] < p) i++;
      const [x0, y0] = t[i - 1];
      const [x1, y1] = t[i];
      v = y0 + ((y1 - y0) * (p - x0)) / (x1 - x0);
    }
  } else v = a.offset + a.factor * p;
  if (a.min !== null) v = Math.max(v, a.min);
  if (a.max !== null) v = Math.min(v, a.max);
  return v;
}
/** sub-interval of p∈[0,1] over which the animation value changes */
function activeRange(a: AnimRec): [number, number] {
  const N = 20000;
  const v0 = animValue(a, 0);
  const v1 = animValue(a, 1);
  let lo = 0;
  let hi = 1;
  for (let i = 0; i <= N; i++)
    if (Math.abs(animValue(a, i / N) - v0) > 1e-9) {
      lo = (i - 1) / N;
      break;
    }
  for (let i = N; i >= 0; i--)
    if (Math.abs(animValue(a, i / N) - v1) > 1e-9) {
      hi = (i + 1) / N;
      break;
    }
  // refine linear clamped segments analytically
  if (!a.interpolation && a.factor !== 0) {
    const cross = (y: number) => (y - a.offset) / a.factor;
    const ends = [a.min, a.max].filter((x): x is number => x !== null).map(cross);
    for (const e of ends) {
      if (Math.abs(e - lo) <= 2 / N) lo = e;
      if (Math.abs(e - hi) <= 2 / N) hi = e;
    }
  }
  return [r4(Math.max(0, lo)), r4(Math.min(1, hi))];
}

/** perpendicular offset of p from the line (p1, u) */
const perp = (p: Vec3, p1: Vec3, u: Vec3): Vec3 => {
  const r = sub3(p, p1);
  return sub3(r, scl3(u, dot3(r, u)));
};
const rotAbout = (p: Vec3, p1: Vec3, u: Vec3, deg: number) => xp(aboutPoint(R(u, (deg * Math.PI) / 180), p1), p);

interface HingeEval {
  /** nearest vertex distance (m) */
  gap: number;
  /** RMS distance of the closest 10 % of the vertices (≥ 3) — ≈0 when the line runs along the hinge edge */
  edgeRms: number;
  /** fraction of vertices more than 2 cm on the wrong side of the hinge (ahead of a TE surface / behind a LEF) */
  wrongSide: number;
}
function evalHinge(verts: Vec3[], p1: Vec3, p2: Vec3, moving: 'aft' | 'fwd'): HingeEval {
  const u = norm3(sub3(p2, p1));
  const d = verts.map((v) => perp(v, p1, u));
  const dist = d.map(len3).sort((a, b) => a - b);
  const k = Math.min(dist.length, Math.max(3, Math.ceil(dist.length * 0.1)));
  const near = dist.slice(0, k);
  const wrong = d.filter((p) => (moving === 'aft' ? p[0] < -0.02 : p[0] > 0.02)).length;
  return { gap: dist[0], edgeRms: Math.sqrt(near.reduce((s, x) => s + x * x, 0) / k), wrongSide: wrong / d.length };
}

const diag: string[] = [];
function mapEffector(spec: MappingSpec) {
  const L = spec.logical;
  const ref: AnimRef | undefined = spec.anim ?? (spec.nodes ? { obj: spec.nodes[0], prop: '' } : undefined);
  const a = ref ? findAnim(ref) : undefined;
  if (!a || !a.p1 || !a.p2) {
    warn(`${L}: no FG rotate animation found for ${JSON.stringify(ref)}`);
    return;
  }
  const nodes = presentNodes(spec.nodes ?? a.objects, L);
  if (!nodes.length) return warn(`${L}: none of the nodes exist`);
  const verts = nodes.flatMap((n) => worldVerts(byName.get(n)!));
  let p1 = a.p1;
  let p2 = a.p2;
  note(L, `hinge from ${a.file} rotate #${a.order} (${a.property}${a.propertyAlias ? ' = ' + a.propertyAlias : ''}, factor ${a.factor})`);
  // other nodes' own animations should share the hinge
  for (const n of nodes.slice(1)) {
    const b = propertyRotates(n)[0];
    if (b && b.p1 && b.p2 && b !== a) {
      const u = norm3(sub3(a.p2, a.p1));
      const off = Math.max(len3(perp(b.p1, a.p1, u)), len3(perp(b.p2, a.p1, u)));
      if (off > 0.005 || Math.abs(Math.abs(dot3(u, norm3(sub3(b.p2, b.p1)))) - 1) > 1e-4) note(L, `${n}: own FG hinge (${b.file}) differs by up to ${off.toFixed(3)} m`);
    }
  }
  if (spec.checkMirror && a.fg.center && a.fg.axis) {
    // FG line as written vs. centre mirrored to the object's side (y → −y in FG) vs. fully mirrored line
    const part = parts.find((p) => p.name === a.part)!;
    const toGlb = (p: Vec3) => fgToAc(xp(part.placeFg, p));
    const c = a.fg.center;
    const ax = a.fg.axis;
    const cands: { label: string; p1: Vec3; p2: Vec3 }[] = [
      { label: 'as written', p1: a.p1, p2: a.p2 },
      { label: 'centre-y-mirrored', p1: toGlb([c[0], -c[1], c[2]]), p2: toGlb(add3([c[0], -c[1], c[2]], ax)) },
      { label: 'y-mirrored', p1: toGlb([c[0], -c[1], c[2]]), p2: toGlb(add3([c[0], -c[1], c[2]], [ax[0], -ax[1], ax[2]])) },
    ];
    const ev = cands.map((k) => ({ ...k, e: evalHinge(verts, k.p1, k.p2, 'aft') }));
    const best = ev.reduce((x, y) => (y.e.edgeRms < x.e.edgeRms - 1e-4 ? y : x));
    diag.push(`${L}: hinge-edge RMS distance — ` + ev.map((k) => `${k.label} ${(k.e.edgeRms * 100).toFixed(1)} cm`).join(', ') + ` → using '${best.label}'`);
    if (best.label !== 'as written')
      note(L, `FG hinge centre (${a.fg.center.join(', ')}) lies on the opposite side of the aircraft; using the ${best.label} line (hinge-edge RMS ${(best.e.edgeRms * 100).toFixed(1)} cm vs ${(ev[0].e.edgeRms * 100).toFixed(1)} cm as written)`);
    p1 = rv(best.p1, r6);
    p2 = rv(best.p2, r6);
  }
  const u = norm3(sub3(p2, p1));
  // gain sign: rotate the farthest vertex on the moving edge +5° about p1→p2 (right-hand rule)
  const le = spec.sense === 'leDown';
  let test: Vec3 | null = null;
  let best = -1;
  for (const v of verts) {
    const d = perp(v, p1, u);
    const side = le ? -d[0] : d[0];
    if (side <= 0) continue;
    const l = len3(d);
    if (l > best) {
      best = l;
      test = v;
    }
  }
  if (!test) return warn(`${L}: no vertex on the ${le ? 'leading' : 'trailing'} side of the hinge`);
  const moved = rotAbout(test, p1, u, 5);
  const dv = sub3(moved, test);
  let ok: boolean;
  if (spec.sense === 'teDown' || spec.sense === 'leDown' || spec.sense === 'openDown') ok = dv[1] < 0;
  else if (spec.sense === 'openUp') ok = dv[1] > 0;
  else if (spec.sense === 'teLeft') ok = dv[2] > 0;
  else {
    // openOut: away from the nozzle centre line (x axis through the vertex centroid)
    const cy = verts.reduce((s, v) => s + v[1], 0) / verts.length;
    const cz = verts.reduce((s, v) => s + v[2], 0) / verts.length;
    const nz = nozzleAxis ?? { y: cy, z: cz };
    ok = dv[1] * (test[1] - nz.y) + dv[2] * (test[2] - nz.z) > 0;
  }
  const gain = (ok ? 1 : -1) * (spec.gainMag ?? 1);
  // what does FG do for a positive property value? (same handedness in both frames)
  const fgMoved = rotAbout(test, a.p1, norm3(sub3(a.p2, a.p1)), 5 * Math.sign(a.factor || 1));
  const fgDv = sub3(fgMoved, test);
  const e = evalHinge(verts, p1, p2, le ? 'fwd' : 'aft');
  diag.push(
    `${L}: gain ${gain > 0 ? '+' : ''}${gain}; test vertex ${rv(test, (x) => Math.round(x * 1000) / 1000).join(', ')} (${best.toFixed(2)} m from hinge) moves ${rv(dv, (x) => Math.round(x * 1e4) / 1e4).join(', ')} for +5°; ` +
      `FG +property moves it ${fgDv[1] > 0 ? 'up' : 'down'}/${fgDv[2] > 0 ? 'left' : 'right'}; hinge gap ${(e.gap * 100).toFixed(1)} cm, near-edge RMS ${(e.edgeRms * 100).toFixed(1)} cm, ${(e.wrongSide * 100).toFixed(0)}% of vertices on the wrong side`,
  );
  mapping[L] = { node: nodes, hinge: [p1, p2], drive: spec.drive, gain };
}

function mapStaged(spec: MappingSpec) {
  const L = spec.logical;
  const a = spec.anim ? findAnim(spec.anim) : undefined;
  if (!a || !a.p1 || !a.p2) return warn(`${L}: FG animation not found ${JSON.stringify(spec.anim)}`);
  const nodes = presentNodes(spec.nodes ?? a.objects, L);
  if (!nodes.length) return warn(`${L}: none of the nodes exist`);
  const vModel = spec.staged === 'gear' ? 1 : 0; // pose the GLB should show: gear extended (1), canopy closed (0)
  const vOther = 1 - vModel;
  const aModel = animValue(a, vModel);
  const aOther = animValue(a, vOther);
  const range = activeRange(a);
  note(L, `${a.file} rotate #${a.order}: ${a.property} → clamp(${a.offset} + ${a.factor}·p, ${a.min ?? '-∞'}, ${a.max ?? '∞'}) deg; p=1 → ${r4(animValue(a, 1))}°, p=0 → ${r4(animValue(a, 0))}°`);
  if (Math.abs(aModel) > 1e-9) {
    // the .ac is modelled in the other pose: bake FG's value at the model pose into the node transforms
    const bake = aboutPoint(R(sub3(a.p2, a.p1), (aModel * Math.PI) / 180), a.p1);
    const inList = new Set(nodes.map((n) => byName.get(n)!));
    for (const n of nodes) {
      const sn = byName.get(n)!;
      let up = sn.parent;
      while (up && !inList.has(up)) up = up.parent;
      if (up) continue; // moves with its baked ancestor
      updateWorld(root, I4());
      const pw = sn.parent ? sn.parent.world : I4();
      sn.local = mul(invAffine(pw), mul(bake, sn.world));
      baked.push({ node: n, angle_deg: r4(aModel), hinge: [a.p1, a.p2], reason: `${L}: .ac is modelled at FG p=${vOther}; GLB shows FG p=${vModel}` });
    }
    note(L, `baked ${r4(aModel)}° (FG value at p=${vModel}) into the node transform so the GLB shows the ${spec.staged === 'gear' ? 'gear-down' : 'closed'} pose`);
  }
  const out: NodeMap = { node: nodes, hinge: [a.p1, a.p2], drive: spec.drive, gain: 1, range, angle_deg: r4(aOther - aModel) };
  mapping[L] = out;
}

let nozzleAxis: { y: number; z: number } | null = null;
function mapScale(spec: MappingSpec) {
  const L = spec.logical;
  const nodes = presentNodes(spec.nodes ?? [], L);
  if (!nodes.length) return warn(`${L}: none of the nodes exist`);
  // nozzle centre line: centroid of the node's vertices, along +x
  const v = nodes.flatMap((n) => worldVerts(byName.get(n)!));
  const c = v.reduce((s, p) => add3(s, p), [0, 0, 0] as Vec3).map((x) => x / v.length) as Vec3;
  const xs = v.map((p) => p[0]);
  const p1: Vec3 = rv([Math.min(...xs), c[1], c[2]]);
  const p2: Vec3 = rv([Math.max(...xs), c[1], c[2]]);
  nozzleAxis = { y: c[1], z: c[2] };
  mapping[L] = { node: nodes, hinge: [p1, p2], drive: spec.drive, gain: 1, scale: spec.scale };
  note(L, 'FG scales y/z only (radially) about the nozzle axis; hinge = nozzle centre line (fwd → aft end)');
}

// ───────────────────────────── geometry ─────────────────────────────
interface TexInfo {
  src: string;
  image: number;
  texture: number;
  width: number;
  height: number;
  mime: string;
  bytes: number;
  alpha: 'opaque' | 'blend';
}
const glb = new GlbBuilder({ generator: 'flight-simulator tools/convert-fg.ts', copyright: 'GPL-2.0-or-later (FlightGear aircraft model; see the source COPYING/LICENSE)' });
const sampler = glb.addSampler({ magFilter: GL_LINEAR, minFilter: GL_LINEAR_MIPMAP_LINEAR, wrapS: GL_REPEAT, wrapT: GL_REPEAT });
const texCache = new Map<string, TexInfo | null>();

function findTexture(tex: string, acDir: string): string | null {
  const cands = [resolve(acDir, tex), resolve(MODEL_DIR, tex), join(AC_ROOT, tex)];
  const hit = cands.find((c) => existsSync(c));
  if (hit) return hit;
  // FG also searches the model dir and Effects/ sub-directories
  const base = basename(tex);
  const search = (d: string, depth: number): string | null => {
    if (!existsSync(d) || depth > 4) return null;
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const p = join(d, e.name);
      if (e.isFile() && e.name === base) return p;
      if (e.isDirectory()) {
        const r = search(p, depth + 1);
        if (r) return r;
      }
    }
    return null;
  };
  return search(join(acDir, 'Effects'), 0) ?? search(join(MODEL_DIR, 'Effects'), 0);
}
function magick(args: string[]): Buffer {
  return execFileSync('magick', args, { maxBuffer: 256 << 20 });
}
function loadTexture(tex: string, acDir: string): TexInfo | null {
  const key = `${acDir}|${tex}`;
  if (texCache.has(key)) return texCache.get(key)!;
  const src = findTexture(tex, acDir);
  let info: TexInfo | null = null;
  if (!src) warn(`texture '${tex}' (from ${rel(acDir)}) not found → untextured`);
  else {
    const [w, h, ch] = magick(['identify', '-format', '%w %h %[channels]', `${src}[0]`]).toString().trim().split(' ');
    let alpha: TexInfo['alpha'] = 'opaque';
    if (/a/.test(ch ?? '')) {
      // fraction of pixels that are not (nearly) opaque
      let total = 0;
      let trans = 0;
      const hist = magick([`${src}[0]`, '-alpha', 'extract', '-depth', '8', '-format', '%c', 'histogram:info:-']).toString();
      for (const line of hist.split('\n')) {
        const m = /^\s*(\d+):\s*\((\d+)/.exec(line);
        if (!m) continue;
        total += Number(m[1]);
        if (Number(m[2]) < 248) trans += Number(m[1]);
      }
      if (total && trans / total > 0.001) alpha = 'blend';
    }
    const W = Number(w);
    const H = Number(h);
    const k = Math.min(1, TEX_MAX / Math.max(W, H));
    const resize = k < 1 ? ['-resize', `${TEX_MAX}x${TEX_MAX}>`] : [];
    const jpeg = alpha === 'opaque';
    const bytes = jpeg
      ? magick([`${src}[0]`, '-alpha', 'off', ...resize, '-strip', '-sampling-factor', '4:2:0', '-quality', '90', 'jpg:-'])
      : magick([`${src}[0]`, ...resize, '-strip', '-define', 'png:compression-level=9', '-define', 'png:exclude-chunks=date,time', 'png32:-']);
    const mime = jpeg ? 'image/jpeg' : 'image/png';
    const name = basename(src).replace(/\.[^.]+$/, jpeg ? '.jpg' : '.png');
    const image = glb.addImage(name, mime, new Uint8Array(bytes));
    info = { src, image, texture: glb.addTexture(image, sampler, name), width: Math.round(W * k), height: Math.round(H * k), mime, bytes: bytes.length, alpha };
  }
  texCache.set(key, info);
  return info;
}

const matCache = new Map<string, number>();
function getMaterial(part: Part, matIndex: number, tex: TexInfo | null, twoSided: boolean): number {
  const key = `${part.acFile}|${matIndex}|${tex?.texture ?? -1}|${twoSided}`;
  const hit = matCache.get(key);
  if (hit !== undefined) return hit;
  const m = part.ac.materials[matIndex] ?? { name: `mat${matIndex}`, rgb: [0.8, 0.8, 0.8], amb: [0.2, 0.2, 0.2], emis: [0, 0, 0], spec: [0, 0, 0], shi: 0, trans: 0 };
  if (!part.ac.materials[matIndex]) warn(`${rel(part.acFile)}: material index ${matIndex} out of range`);
  const trans = m.trans >= 0.01 ? m.trans : 0;
  const blend = trans > 0 || tex?.alpha === 'blend';
  const def: MaterialDef = {
    name: m.name + (tex ? '' : ' (untextured)') + (twoSided ? ' (2-sided)' : ''),
    pbrMetallicRoughness: {
      baseColorFactor: [r4(m.rgb[0]), r4(m.rgb[1]), r4(m.rgb[2]), r4(1 - trans)],
      metallicFactor: 0.3,
      roughnessFactor: r4(0.85 - 0.6 * Math.min(1, Math.max(0, m.shi / 128))),
    },
  };
  if (tex) def.pbrMetallicRoughness!.baseColorTexture = { index: tex.texture };
  if (m.emis.some((x) => x > 0)) def.emissiveFactor = [r4(m.emis[0]), r4(m.emis[1]), r4(m.emis[2])];
  if (blend) def.alphaMode = 'BLEND';
  if (blend || twoSided) def.doubleSided = true;
  const i = glb.addMaterial(def);
  matCache.set(key, i);
  return i;
}

let skippedLines = 0;
let degenerate = 0;
/** informational conversion notes (printed in the summary, stored in hinges.json) */
const convNotes: string[] = [];
/** AC3D object → glTF primitives (one per material × two-sided variant); crease-angle smoothing per object */
function buildPrimitives(o: AcObject, part: Part): PrimitiveInput[] {
  const V = o.vertices;
  const nv = V.length / 3;
  const surfs = o.surfaces.filter((s) => {
    if (!isPolygon(s)) {
      skippedLines++;
      return false;
    }
    if (s.refs.length < 3 || s.refs.some((r) => r < 0 || r >= nv)) {
      degenerate++;
      return false;
    }
    return true;
  });
  if (!surfs.length) return [];
  const pos = (i: number): Vec3 => [V[i * 3], V[i * 3 + 1], V[i * 3 + 2]];
  // face normals (Newell); area-weighted vector + unit vector
  const fw: Vec3[] = [];
  const fu: (Vec3 | null)[] = [];
  for (const s of surfs) {
    const p0 = pos(s.refs[0]);
    let n: Vec3 = [0, 0, 0];
    for (let i = 0; i < s.refs.length; i++) {
      const a = sub3(pos(s.refs[i]), p0);
      const b = sub3(pos(s.refs[(i + 1) % s.refs.length]), p0);
      n = add3(n, [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]);
    }
    fw.push(n);
    fu.push(len3(n) > 1e-12 ? norm3(n) : null);
  }
  // smooth surfaces adjacent to each vertex
  const adj: number[][] = Array.from({ length: nv }, () => []);
  surfs.forEach((s, si) => {
    if (isSmooth(s) && fu[si]) for (const r of new Set(s.refs)) adj[r].push(si);
  });
  const cosCrease = Math.cos(((o.crease ?? 61) * Math.PI) / 180);
  // a texture on a fully transparent material (AC3D trans 1, e.g. FG glass driven by an effect) can never show
  const visible = surfs.some((s) => (part.ac.materials[s.mat]?.trans ?? 0) < 0.999);
  if (o.texture && !visible) convNotes.push(`${o.name}: texture '${o.texture}' dropped (all materials fully transparent)`);
  const tex = o.texture && visible ? loadTexture(o.texture, dirname(part.acFile)) : null;
  const groups = new Map<string, { mat: number; pos: number[]; nrm: number[]; uv: number[]; idx: number[]; map: Map<string, number> }>();
  surfs.forEach((s, si) => {
    const mat = getMaterial(part, s.mat, tex, isTwoSided(s));
    const gk = String(mat);
    let g = groups.get(gk);
    if (!g) groups.set(gk, (g = { mat, pos: [], nrm: [], uv: [], idx: [], map: new Map() }));
    const fn = fu[si] ?? ([0, 1, 0] as Vec3);
    const corner: number[] = [];
    for (let k = 0; k < s.refs.length; k++) {
      const r = s.refs[k];
      let n: Vec3 = fn;
      if (isSmooth(s) && fu[si]) {
        let acc: Vec3 = [0, 0, 0];
        for (const fj of adj[r]) if (dot3(fu[fj]!, fn) >= cosCrease - 1e-9) acc = add3(acc, fw[fj]);
        if (len3(acc) > 1e-12) n = norm3(acc);
      }
      let u = 0;
      let v = 0;
      if (tex) {
        u = o.texoff[0] + s.uvs[k * 2] * o.texrep[0];
        v = 1 - (o.texoff[1] + s.uvs[k * 2 + 1] * o.texrep[1]);
      }
      const key = `${r}|${u.toFixed(6)}|${v.toFixed(6)}|${n[0].toFixed(5)}|${n[1].toFixed(5)}|${n[2].toFixed(5)}`;
      let vi = g.map.get(key);
      if (vi === undefined) {
        vi = g.pos.length / 3;
        g.map.set(key, vi);
        g.pos.push(...pos(r));
        g.nrm.push(...n);
        if (tex) g.uv.push(u, v);
      }
      corner.push(vi);
    }
    for (let k = 1; k + 1 < corner.length; k++) {
      const a = corner[0];
      const b = corner[k];
      const c = corner[k + 1];
      if (a === b || b === c || a === c) {
        degenerate++;
        continue;
      }
      g.idx.push(a, b, c);
    }
  });
  const prims: PrimitiveInput[] = [];
  for (const g of groups.values()) {
    if (!g.idx.length) continue;
    prims.push({
      positions: new Float32Array(g.pos),
      normals: new Float32Array(g.nrm),
      uvs: tex ? new Float32Array(g.uv) : undefined,
      indices: new Uint32Array(g.idx),
      material: g.mat,
    });
  }
  return prims;
}

// ───────────────────────────── run ─────────────────────────────
updateWorld(root, I4());
// scale entries first (nozzle centre line is used by the petal gain test)
for (const spec of preset.mapping.filter((s) => s.scale)) mapScale(spec);
for (const spec of preset.mapping) {
  if (spec.scale) continue;
  if (spec.staged) mapStaged(spec);
  else mapEffector(spec);
}
if (!PRESETS[ID]) {
  // generic: every gear position / canopy rotate in file order
  let k = 0;
  for (const a of anims)
    if (a.type === 'rotate' && /gear\/gear(\[\d+\])?\/position-norm|canopy\/position-norm/.test(a.property ?? '')) {
      const canopy = (a.property ?? '').includes('canopy');
      mapStaged({ logical: canopy ? `canopy${k ? '_' + k : ''}` : `gear_${k++}`, anim: { obj: a.objects[0], prop: a.property!, nth: propertyRotates(a.objects[0], a.property!).indexOf(a) }, drive: canopy ? 'canopy' : 'gear', staged: canopy ? 'canopy' : 'gear' });
    }
}
// keep the preset order in the output
const orderedMapping: Record<string, NodeMap> = {};
for (const s of preset.mapping) if (mapping[s.logical]) orderedMapping[s.logical] = mapping[s.logical];
for (const [k, v] of Object.entries(mapping)) orderedMapping[k] ??= v;
updateWorld(root, I4());

// glTF nodes
const t0 = Date.now();
let meshCount = 0;
function emit(n: SNode): number {
  const def: NodeDef = { name: n.name, ...nodeTransform(n.local) };
  if (n.obj && n.obj.surfaces.length) {
    const prims = buildPrimitives(n.obj, n.part);
    if (prims.length) {
      def.mesh = glb.addMesh(`${n.name}-mesh`, prims);
      meshCount++;
    }
  }
  const children = n.kids.map(emit);
  if (children.length) def.children = children;
  return glb.addNode(def);
}
const git = (...a: string[]) => {
  try {
    return execFileSync('git', ['-C', AC_ROOT, ...a], { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim();
  } catch {
    return ''; // not a git checkout
  }
};
const commit = git('rev-parse', 'HEAD');
const remote = git('remote', 'get-url', 'origin');
const rootIndex = emit(root);
glb.nodes[rootIndex].extras = {
  frame: 'AC3D native, metres: x aft, y up, z left (FlightGear XML (x,y,z) → (x, z, -y))',
  source: `FlightGear model ${basename(XML_PATH)}${remote ? ` from ${remote}` : ''}${commit ? ` @ ${commit}` : ''}`,
};
glb.setScene([rootIndex], ID);
const bytes = glb.toGlb();
mkdirSync(dirname(OUT), { recursive: true });
writeFileSync(OUT, bytes);

// bounding box (GLB frame) of everything exported
const bb = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
for (const v of worldVerts(root))
  for (let k = 0; k < 3; k++) {
    bb[k] = Math.min(bb[k], v[k]);
    bb[k + 3] = Math.max(bb[k + 3], v[k]);
  }

// nozzle placement check: petals' forward edge vs the main model's nozzle ring
const nozzleCheck: string[] = [];
{
  const ring = byName.get('NozzleRing');
  const petals = byName.get('Petals-R');
  if (ring && petals) {
    const rv0 = worldVerts(ring);
    const pv = worldVerts(petals);
    const cen = (vs: Vec3[]) => vs.reduce((s, p) => add3(s, p), [0, 0, 0] as Vec3).map((x) => x / vs.length) as Vec3;
    const rc = cen(rv0);
    const pc = cen(pv);
    nozzleCheck.push(
      `NozzleRing x ${Math.min(...rv0.map((p) => p[0])).toFixed(3)}…${Math.max(...rv0.map((p) => p[0])).toFixed(3)}, centre y/z ${rc[1].toFixed(3)}/${rc[2].toFixed(3)}; ` +
        `GE petals x ${Math.min(...pv.map((p) => p[0])).toFixed(3)}…${Math.max(...pv.map((p) => p[0])).toFixed(3)}, centre y/z ${pc[1].toFixed(3)}/${pc[2].toFixed(3)}, ` +
        `radius ${Math.max(...pv.map((p) => Math.hypot(p[1] - pc[1], p[2] - pc[2]))).toFixed(3)} m`,
    );
  }
}

// ───────────────────────────── JSON outputs ─────────────────────────────
mkdirSync(dirname(HINGES_OUT), { recursive: true });
const hingesDoc = {
  generator: 'tools/convert-fg.ts',
  id: ID,
  source: { xml: rel(XML_PATH), aircraftRoot: rel(AC_ROOT), commit: commit || undefined },
  frame: 'GLB = AC3D native (m): x aft, y up, z left. FG XML (x aft, y right, z up) point (x, y, z) → GLB (x, z, -y). Rotations: right-hand rule about p1→p2, positive FG factor·property = positive rotation.',
  nesting: 'FG composes several animations on one object with the FIRST listed outermost: v_world = A1·A2·…·An·v, all axes in the unrotated model frame.',
  submodels: parts
    .filter((p) => p.name)
    .map((p) => ({ name: p.name, xml: p.xmlFile ? rel(p.xmlFile) : null, ac: rel(p.acFile), glbMatrix: p.placeAc.map(r6), notes: p.notes })),
  skippedSubmodels: skippedModels,
  hidden,
  baked,
  conversionNotes: convNotes,
  mappingNotes: mapNotes,
  diagnostics: [...diag, ...nozzleCheck],
  animations: anims,
  effectRotations: effects.map((e) => ({ ...e, note: 'vertex-shader rotation (FG ALS wings effect), angle = 0.5·rotation-rad about p2−p1 with the LEFT-hand rule' })),
  selects,
};
writeFileSync(HINGES_OUT, formatAircraftJson(hingesDoc));
writeFileSync(NODES_OUT, formatAircraftJson(orderedMapping));

// ───────────────────────────── summary ─────────────────────────────
const f2 = (x: number) => x.toFixed(2);
console.log(`\n=== ${ID}: ${rel(OUT)} (${(bytes.length / 1048576).toFixed(2)} MB, built in ${Date.now() - t0} ms)`);
console.log(`source ${rel(XML_PATH)}${commit ? ` @ ${commit.slice(0, 12)}` : ''}; parts: ${parts.map((p) => (p.name || 'main') + '=' + basename(p.acFile)).join(', ')}`);
console.log(`nodes ${glb.nodes.length}, meshes ${meshCount}, primitives ${glb.meshes.reduce((s, m) => s + m.primitives.length, 0)}, triangles ${glb.stats.triangles}, vertices ${glb.stats.vertices}`);
console.log(`materials ${glb.materials.length} (${glb.materials.filter((m) => m.alphaMode === 'BLEND').length} BLEND)`);
for (const t of new Set(texCache.values()))
  if (t) console.log(`texture ${rel(t.src)} → ${t.width}×${t.height} ${t.mime} ${(t.bytes / 1024).toFixed(0)} KB${t.alpha === 'blend' ? ' (alpha)' : ''}`);
console.log(`hidden (not exported): ${hidden.map((h) => h.name).join(', ') || '—'}`);
console.log(`skipped sub-models: ${skippedModels.map((m) => m.name || basename(m.path)).join(', ')}`);
if (skippedLines || degenerate) console.log(`skipped ${skippedLines} line surfaces, ${degenerate} degenerate polygons/triangles`);
console.log(`bbox (GLB frame) x ${f2(bb[0])}…${f2(bb[3])} (${f2(bb[3] - bb[0])} m), y ${f2(bb[1])}…${f2(bb[4])} (${f2(bb[4] - bb[1])} m), z ${f2(bb[2])}…${f2(bb[5])} (${f2(bb[5] - bb[2])} m)`);
for (const b of baked) console.log(`baked: ${b.node} ${b.angle_deg}° (${b.reason})`);
for (const n of convNotes) console.log(`note: ${n}`);
for (const d of [...nozzleCheck, ...diag]) console.log(`check: ${d}`);
console.log(`\nmapping → ${rel(NODES_OUT)} (${Object.keys(orderedMapping).length} entries); hinges → ${rel(HINGES_OUT)} (${anims.length} animations, ${effects.length} effect rotations)`);
for (const [k, v] of Object.entries(orderedMapping))
  console.log(
    `  ${k.padEnd(22)} ${v.drive.padEnd(10)} gain ${String(v.gain).padStart(3)}` +
      (v.angle_deg !== undefined ? ` angle ${String(v.angle_deg).padStart(5)}° range [${v.range}]` : '') +
      (v.scale ? ` scale [${v.scale}]` : '') +
      `  ${v.node.join(', ')}`,
  );
if (warnings.length) console.log(`\n${warnings.length} warning(s) (see above)`);
