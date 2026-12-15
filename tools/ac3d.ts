/**
 * AC3D text format ("AC3Db") parser — the native model format of FlightGear aircraft.
 *
 * Reference: https://www.inivis.com/ac3d/man/ac3dfileformat.html
 *
 *   MATERIAL "name" rgb r g b amb r g b emis r g b spec r g b shi n trans t
 *   OBJECT world|group|poly|light
 *     name "…" | data n (+ n chars) | texture "…" | texrep u v | texoff u v | rot (9, row-major) | loc x y z
 *     crease deg | url "…" | hidden | locked | folded | subdiv n
 *     numvert n  (+ n lines "x y z [nx ny nz]")
 *     numsurf n  (+ n × { SURF flags / mat i / refs k + k lines "vertIndex u v" })
 *     kids n     (+ n child OBJECTs; always the last entry of an object)
 *
 * Transform convention (as in OpenSceneGraph's ac3d plugin, which FlightGear uses): a vertex v of an
 * object maps into its parent as  v_parent = R · v + loc,  R = [[r0 r1 r2], [r3 r4 r5], [r6 r7 r8]].
 */

export const SURF_TYPE_MASK = 0x0f;
export const SURF_POLYGON = 0;
export const SURF_CLOSED_LINE = 1;
export const SURF_LINE = 2;
export const SURF_SMOOTH = 0x10;
export const SURF_TWO_SIDED = 0x20;

export type Vec3 = [number, number, number];

export interface AcMaterial {
  name: string;
  rgb: Vec3;
  amb: Vec3;
  emis: Vec3;
  spec: Vec3;
  /** shininess 0…128 */
  shi: number;
  /** transparency 0 (opaque) … 1 (invisible) */
  trans: number;
}

export interface AcSurface {
  /** raw SURF flags: low nibble = type (0 polygon, 1 closed line, 2 line), 0x10 smooth, 0x20 two-sided */
  flags: number;
  /** index into AcFile.materials */
  mat: number;
  /** vertex indices into the object's vertex array */
  refs: number[];
  /** texture coordinates as written in the file (2 per ref, before texrep/texoff) */
  uvs: number[];
}

export interface AcObject {
  type: string;
  name: string | null;
  data: string | null;
  texture: string | null;
  texrep: [number, number];
  texoff: [number, number];
  /** row-major 3×3 matrix (v_parent = rot·v + loc), null when absent */
  rot: number[] | null;
  loc: Vec3 | null;
  /** crease angle (deg) for smoothing; null → loader default (61°) */
  crease: number | null;
  url: string | null;
  hidden: boolean;
  /** object-local vertex positions, xyz interleaved */
  vertices: number[];
  surfaces: AcSurface[];
  kids: AcObject[];
}

export interface AcFile {
  materials: AcMaterial[];
  world: AcObject;
  warnings: string[];
}

export const surfType = (s: AcSurface) => s.flags & SURF_TYPE_MASK;
export const isPolygon = (s: AcSurface) => surfType(s) === SURF_POLYGON;
export const isSmooth = (s: AcSurface) => (s.flags & SURF_SMOOTH) !== 0;
export const isTwoSided = (s: AcSurface) => (s.flags & SURF_TWO_SIDED) !== 0;

/** Split a line into tokens; double-quoted strings become one token (quotes removed). */
function tokenize(line: string): string[] {
  const out: string[] = [];
  let i = 0;
  const n = line.length;
  while (i < n) {
    const c = line.charCodeAt(i);
    if (c === 32 || c === 9 || c === 13) {
      i++;
      continue;
    }
    if (c === 34) {
      const j = line.indexOf('"', i + 1);
      const end = j < 0 ? n : j;
      out.push(line.slice(i + 1, end));
      i = end + 1;
      continue;
    }
    let j = i;
    while (j < n) {
      const d = line.charCodeAt(j);
      if (d === 32 || d === 9 || d === 13) break;
      j++;
    }
    out.push(line.slice(i, j));
    i = j;
  }
  return out;
}

function num(s: string | undefined, ctx: string): number {
  const v = Number(s);
  if (s === undefined || !Number.isFinite(v)) throw new Error(`AC3D: bad number '${s}' (${ctx})`);
  return v;
}

function parseMaterial(tok: string[], ctx: string): AcMaterial {
  const m: AcMaterial = { name: tok[1] ?? '', rgb: [1, 1, 1], amb: [0.2, 0.2, 0.2], emis: [0, 0, 0], spec: [0, 0, 0], shi: 0, trans: 0 };
  for (let i = 2; i < tok.length; ) {
    const k = tok[i];
    if (k === 'rgb' || k === 'amb' || k === 'emis' || k === 'spec') {
      m[k] = [num(tok[i + 1], ctx), num(tok[i + 2], ctx), num(tok[i + 3], ctx)];
      i += 4;
    } else if (k === 'shi' || k === 'trans') {
      m[k] = num(tok[i + 1], ctx);
      i += 2;
    } else i++;
  }
  return m;
}

export function parseAc3d(text: string, fileName = '<ac3d>'): AcFile {
  const lines = text.split('\n');
  let li = 0;
  const warnings: string[] = [];
  const materials: AcMaterial[] = [];
  const ctx = () => `${fileName}:${li}`;

  /** next non-empty line, tokenized (null at EOF) */
  const next = (): string[] | null => {
    while (li < lines.length) {
      const t = tokenize(lines[li++]);
      if (t.length) return t;
    }
    return null;
  };

  const header = next();
  if (!header || !header[0].startsWith('AC3D')) throw new Error(`${fileName}: not an AC3D file`);

  const parseObject = (type: string): AcObject => {
    const o: AcObject = {
      type,
      name: null,
      data: null,
      texture: null,
      texrep: [1, 1],
      texoff: [0, 0],
      rot: null,
      loc: null,
      crease: null,
      url: null,
      hidden: false,
      vertices: [],
      surfaces: [],
      kids: [],
    };
    for (;;) {
      const t = next();
      if (!t) throw new Error(`${fileName}: unexpected EOF inside OBJECT ${o.name ?? type}`);
      switch (t[0]) {
        case 'name':
          o.name = t[1] ?? '';
          break;
        case 'data': {
          const len = num(t[1], ctx());
          let s = li < lines.length ? lines[li++] : '';
          while (s.length < len && li < lines.length) s += '\n' + lines[li++];
          o.data = s.slice(0, len);
          break;
        }
        case 'texture':
          if (o.texture === null) o.texture = t[1] ?? '';
          else warnings.push(`${ctx()}: ${o.name}: extra texture '${t[1]}' ignored`);
          break;
        case 'texrep':
          o.texrep = [num(t[1], ctx()), num(t[2], ctx())];
          break;
        case 'texoff':
          o.texoff = [num(t[1], ctx()), num(t[2], ctx())];
          break;
        case 'rot':
          o.rot = t.slice(1, 10).map((x) => num(x, ctx()));
          break;
        case 'loc':
          o.loc = [num(t[1], ctx()), num(t[2], ctx()), num(t[3], ctx())];
          break;
        case 'crease':
          o.crease = num(t[1], ctx());
          break;
        case 'url':
          o.url = t[1] ?? '';
          break;
        case 'hidden':
          o.hidden = true;
          break;
        case 'locked':
        case 'folded':
        case 'subdiv':
          break;
        case 'numvert': {
          const n = num(t[1], ctx());
          const v = new Array<number>(n * 3);
          for (let i = 0; i < n; i++) {
            const p = next();
            if (!p) throw new Error(`${fileName}: EOF in vertices of ${o.name}`);
            v[i * 3] = num(p[0], ctx());
            v[i * 3 + 1] = num(p[1], ctx());
            v[i * 3 + 2] = num(p[2], ctx());
          }
          o.vertices = v;
          break;
        }
        case 'numsurf': {
          const n = num(t[1], ctx());
          for (let i = 0; i < n; i++) {
            const st = next();
            if (!st || st[0] !== 'SURF') throw new Error(`${ctx()}: expected SURF in ${o.name}, got '${st?.join(' ')}'`);
            const s: AcSurface = { flags: Number(st[1]), mat: 0, refs: [], uvs: [] };
            if (!Number.isFinite(s.flags)) s.flags = parseInt(st[1], 16) || 0;
            for (;;) {
              const q = next();
              if (!q) throw new Error(`${fileName}: EOF in SURF of ${o.name}`);
              if (q[0] === 'mat') s.mat = num(q[1], ctx());
              else if (q[0] === 'refs') {
                const k = num(q[1], ctx());
                s.refs = new Array<number>(k);
                s.uvs = new Array<number>(k * 2);
                for (let r = 0; r < k; r++) {
                  const rr = next();
                  if (!rr) throw new Error(`${fileName}: EOF in refs of ${o.name}`);
                  s.refs[r] = num(rr[0], ctx());
                  s.uvs[r * 2] = rr.length > 1 ? num(rr[1], ctx()) : 0;
                  s.uvs[r * 2 + 1] = rr.length > 2 ? num(rr[2], ctx()) : 0;
                }
                break;
              } else warnings.push(`${ctx()}: unexpected '${q[0]}' in SURF of ${o.name}`);
            }
            o.surfaces.push(s);
          }
          break;
        }
        case 'kids': {
          const n = num(t[1], ctx());
          for (let i = 0; i < n; i++) {
            const ot = next();
            if (!ot) {
              warnings.push(`${ctx()}: unexpected EOF (kid ${i + 1}/${n} of ${o.name})`);
              break;
            }
            if (ot[0] !== 'OBJECT') throw new Error(`${ctx()}: expected OBJECT (kid ${i + 1}/${n} of ${o.name})`);
            o.kids.push(parseObject(ot[1] ?? 'group'));
          }
          return o;
        }
        default:
          warnings.push(`${ctx()}: unknown token '${t[0]}' in ${o.name ?? type}`);
      }
    }
  };

  let world: AcObject | null = null;
  for (;;) {
    const t = next();
    if (!t) break;
    if (t[0] === 'MATERIAL') materials.push(parseMaterial(t, ctx()));
    else if (t[0] === 'OBJECT') {
      if (world) {
        warnings.push(`${ctx()}: extra top-level OBJECT appended to world`);
        world.kids.push(parseObject(t[1] ?? 'group'));
      } else world = parseObject(t[1] ?? 'world');
    } else warnings.push(`${ctx()}: unexpected top-level '${t[0]}'`);
  }
  if (!world) throw new Error(`${fileName}: no OBJECT`);
  return { materials, world, warnings };
}

/** Depth-first visit of an object tree (parent before kids). */
export function walkAc(o: AcObject, fn: (o: AcObject, parent: AcObject | null, depth: number) => void, parent: AcObject | null = null, depth = 0): void {
  fn(o, parent, depth);
  for (const k of o.kids) walkAc(k, fn, o, depth + 1);
}

/** Object-local → parent transform as a column-major 4×4 matrix (glTF/three.js layout). */
export function acLocalMatrix(o: AcObject): number[] {
  const r = o.rot ?? [1, 0, 0, 0, 1, 0, 0, 0, 1];
  const l = o.loc ?? [0, 0, 0];
  return [r[0], r[3], r[6], 0, r[1], r[4], r[7], 0, r[2], r[5], r[8], 0, l[0], l[1], l[2], 1];
}
