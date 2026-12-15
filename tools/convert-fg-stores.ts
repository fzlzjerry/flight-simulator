/**
 * Converts FlightGear GPL AC3D store models (weapons, pods, drop tanks, multi-racks from vendor/fgaddon/) into compact
 * glTF 2.0 binary (.glb) files in public/models/private/ in the aircraft body frame (x forward, y right, z down,
 * centred on the body axis at mid-length, scaled to target length_m).
 *
 *   npx tsx tools/convert-fg-stores.ts
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { isPolygon, isSmooth, isTwoSided, parseAc3d, type AcObject } from './ac3d';
import { GL_LINEAR, GL_LINEAR_MIPMAP_LINEAR, GL_REPEAT, GlbBuilder, type MaterialDef } from './glb-writer';

interface StoreSpec {
  name: string;
  ac: string;
  length_m: number;
  /** AC3D nose direction: '-x' (default FlightGear forward) or '+x' */
  nose?: '-x' | '+x';
  texMax?: number;
  copyright: string;
}

const F16_LIC = 'FlightGear F-16 armament (GPL-2.0-or-later) — NikolaiVChr/f16';
const SU27_LIC = 'FlightGear Su-27 stores (GPL-3.0) — xcvb85/Su-27';

const SPECS: StoreSpec[] = [
  { name: 'agm-158',    ac: 'vendor/fgaddon/f16/Models/Armament/Weapons/AGM-158/AGM-158.ac', length_m: 4.27, copyright: F16_LIC },
  { name: 'cbu-105',    ac: 'vendor/fgaddon/f16/Models/Armament/Weapons/CBU-105/CBU-105.ac', length_m: 2.34, copyright: F16_LIC },
  { name: 'gbu-54',     ac: 'vendor/fgaddon/f16/Models/Armament/Weapons/GBU-54/GBU-54.ac', length_m: 2.35, copyright: F16_LIC },
  { name: 'mk-82',      ac: 'vendor/fgaddon/f16/Models/Armament/Weapons/MK-82/MK-82.ac', length_m: 2.22, copyright: F16_LIC },
  { name: 'mk-84',      ac: 'vendor/fgaddon/f16/Models/Armament/Weapons/MK-84/MK-84.ac', length_m: 3.28, copyright: F16_LIC },
  { name: 'lau-68',     ac: 'vendor/fgaddon/f16/Models/Armament/Weapons/LAU-68/LAU-68.ac', length_m: 1.76, copyright: F16_LIC },
  { name: 'hts-pod',    ac: 'vendor/fgaddon/f16/Models/Armament/External-stores/HARM_TS/AN-ASQ-213.ac', length_m: 1.51, copyright: F16_LIC },
  { name: 'sniper-tgp', ac: 'vendor/fgaddon/f16/Models/Armament/External-stores/SniperATP/AN-AAQ-33.ac', length_m: 2.51, copyright: F16_LIC },
  { name: 'irst-pod',   ac: 'vendor/fgaddon/f16/Models/Armament/External-stores/LegionPod_IRST/LegionPod_IRST.ac', length_m: 2.50, copyright: F16_LIC },
  { name: 'tank-300',   ac: 'vendor/fgaddon/f16/Models/Armament/External-stores/Fueltanks/300G.ac', length_m: 4.30, copyright: F16_LIC },
  { name: 'tank-370',   ac: 'vendor/fgaddon/f16/Models/Armament/External-stores/Fueltanks/370G.ac', length_m: 4.78, copyright: F16_LIC },
  { name: 'tank-600',   ac: 'vendor/fgaddon/f16/Models/Armament/External-stores/Fueltanks/600G.ac', length_m: 5.74, copyright: F16_LIC },
  { name: 'rack-ter',   ac: 'vendor/fgaddon/f16/Models/Armament/Racks/TER-9A/TER-9A.ac', length_m: 1.85, copyright: F16_LIC },
  { name: 'rack-bru57', ac: 'vendor/fgaddon/f16/Models/Armament/Racks/BRU-57/BRU-57.ac', length_m: 1.25, copyright: F16_LIC },
  { name: 'r-73',       ac: 'vendor/fgaddon/su27/Models/Stores/R-73/R-73.ac', length_m: 2.90, copyright: SU27_LIC },
];

type Mat4 = number[]; // row-major 4x4
const I4: Mat4 = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
function mul4(a: Mat4, b: Mat4): Mat4 {
  const o = new Array<number>(16).fill(0);
  for (let r = 0; r < 4; r++) for (let c = 0; c < 4; c++) o[r * 4 + c] = a[r * 4] * b[c] + a[r * 4 + 1] * b[4 + c] + a[r * 4 + 2] * b[8 + c] + a[r * 4 + 3] * b[12 + c];
  return o;
}
function objMat(o: AcObject): Mat4 {
  const r = o.rot ?? [1, 0, 0, 0, 1, 0, 0, 0, 1];
  const l = o.loc ?? [0, 0, 0];
  return [r[0], r[1], r[2], l[0], r[3], r[4], r[5], l[1], r[6], r[7], r[8], l[2], 0, 0, 0, 1];
}
function xformPt(m: Mat4, x: number, y: number, z: number): [number, number, number] {
  return [m[0] * x + m[1] * y + m[2] * z + m[3], m[4] * x + m[5] * y + m[6] * z + m[7], m[8] * x + m[9] * y + m[10] * z + m[11]];
}

/** AC3D native (x aft, y up, z left) → aircraft body frame (x fwd, y right, z down): proper rotation det = +1. */
function acToBody(p: [number, number, number], flipX: boolean): [number, number, number] {
  return flipX ? [p[0], p[2], -p[1]] : [-p[0], -p[2], -p[1]];
}

interface FlatMesh {
  obj: AcObject;
  verts: [number, number, number][];
}

function collectMeshes(o: AcObject, parent: Mat4, flipX: boolean, out: FlatMesh[]): void {
  const m = mul4(parent, objMat(o));
  if (o.vertices.length && o.surfaces.length) {
    const verts: [number, number, number][] = [];
    for (let i = 0; i < o.vertices.length; i += 3) {
      verts.push(acToBody(xformPt(m, o.vertices[i], o.vertices[i + 1], o.vertices[i + 2]), flipX));
    }
    out.push({ obj: o, verts });
  }
  for (const k of o.kids) collectMeshes(k, m, flipX, out);
}

function encodeTexture(texPath: string, maxPx: number): { bytes: Uint8Array; mime: 'image/jpeg' } {
  const bytes = execFileSync('magick', [
    `${texPath}[0]`, '-alpha', 'off', '-resize', `${maxPx}x${maxPx}>`,
    '-strip', '-sampling-factor', '4:2:0', '-quality', '86', 'jpg:-',
  ], { maxBuffer: 64 << 20 });
  return { bytes: new Uint8Array(bytes), mime: 'image/jpeg' };
}

function convertStore(spec: StoreSpec): void {
  const acPath = resolve(spec.ac);
  const acDir = dirname(acPath);
  const ac = parseAc3d(readFileSync(acPath, 'utf8'), spec.ac);
  const meshes: FlatMesh[] = [];
  collectMeshes(ac.world, I4, spec.nose === '+x', meshes);
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity, minZ = Infinity, maxZ = -Infinity;
  for (const m of meshes) {
    for (const [x, y, z] of m.verts) {
      if (x < minX) minX = x; if (x > maxX) maxX = x;
      if (y < minY) minY = y; if (y > maxY) maxY = y;
      if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
    }
  }
  const rawLen = Math.max(maxX - minX, 1e-4);
  const scale = spec.length_m / rawLen;
  const cx = (minX + maxX) / 2, cy = (minY + maxY) / 2, cz = (minZ + maxZ) / 2;
  for (const m of meshes) {
    for (const p of m.verts) {
      p[0] = (p[0] - cx) * scale;
      p[1] = (p[1] - cy) * scale;
      p[2] = (p[2] - cz) * scale;
    }
  }

  const glb = new GlbBuilder({ generator: 'tools/convert-fg-stores.ts', copyright: spec.copyright });
  const sampler = glb.addSampler({ magFilter: GL_LINEAR, minFilter: GL_LINEAR_MIPMAP_LINEAR, wrapS: GL_REPEAT, wrapT: GL_REPEAT });
  const texCache = new Map<string, number | null>();
  const matCache = new Map<string, number>();

  const loadTex = (texName: string | null): number | null => {
    if (!texName) return null;
    if (texCache.has(texName)) return texCache.get(texName)!;
    const candidates = [join(acDir, texName), join(acDir, basename(texName))];
    const found = candidates.find((p) => existsSync(p));
    if (!found) { texCache.set(texName, null); return null; }
    const { bytes, mime } = encodeTexture(found, spec.texMax ?? 512);
    const img = glb.addImage(basename(found).replace(/\.[^.]+$/, '.jpg'), mime, bytes);
    const tex = glb.addTexture(img, sampler, basename(found));
    texCache.set(texName, tex);
    return tex;
  };

  const getMat = (matIdx: number, texIdx: number | null, twoSided: boolean): number => {
    const key = `${matIdx}|${texIdx ?? -1}|${twoSided}`;
    const hit = matCache.get(key);
    if (hit !== undefined) return hit;
    const m = ac.materials[matIdx] ?? { name: 'mat', rgb: [0.6, 0.62, 0.64], amb: [0.2, 0.2, 0.2], emis: [0, 0, 0], spec: [0, 0, 0], shi: 16, trans: 0 };
    const def: MaterialDef = {
      name: m.name || `mat_${matIdx}`,
      pbrMetallicRoughness: {
        baseColorFactor: [m.rgb[0], m.rgb[1], m.rgb[2], 1 - m.trans],
        metallicFactor: 0.2,
        roughnessFactor: Math.max(0.25, Math.min(0.88, 0.85 - 0.55 * (m.shi / 128))),
        ...(texIdx !== null ? { baseColorTexture: { index: texIdx } } : {}),
      },
      ...(twoSided ? { doubleSided: true } : {}),
    };
    const id = glb.addMaterial(def);
    matCache.set(key, id);
    return id;
  };

  // Group triangles by material index
  const buckets = new Map<number, { pos: number[]; nor: number[]; uv: number[]; idx: number[]; hasUv: boolean }>();
  for (const { obj, verts } of meshes) {
    const texIdx = loadTex(obj.texture);
    // Precompute face normals & smooth vertex normals within this object
    const vNor = verts.map(() => [0, 0, 0] as [number, number, number]);
    const faceNors: [number, number, number][] = [];
    for (const s of obj.surfaces) {
      if (!isPolygon(s) || s.refs.length < 3) { faceNors.push([0, 0, 1]); continue; }
      const p0 = verts[s.refs[0]], p1 = verts[s.refs[1]], p2 = verts[s.refs[2]];
      const ax = p1[0] - p0[0], ay = p1[1] - p0[1], az = p1[2] - p0[2];
      const bx = p2[0] - p0[0], by = p2[1] - p0[1], bz = p2[2] - p0[2];
      let nx = ay * bz - az * by, ny = az * bx - ax * bz, nz = ax * by - ay * bx;
      const l = Math.hypot(nx, ny, nz);
      if (l > 1e-12) { nx /= l; ny /= l; nz /= l; } else { nx = 0; ny = 0; nz = 1; }
      faceNors.push([nx, ny, nz]);
      if (isSmooth(s)) {
        for (const r of s.refs) { vNor[r][0] += nx; vNor[r][1] += ny; vNor[r][2] += nz; }
      }
    }
    for (const vn of vNor) {
      const l = Math.hypot(vn[0], vn[1], vn[2]);
      if (l > 1e-12) { vn[0] /= l; vn[1] /= l; vn[2] /= l; }
    }
    for (let si = 0; si < obj.surfaces.length; si++) {
      const s = obj.surfaces[si];
      if (!isPolygon(s) || s.refs.length < 3) continue;
      const matId = getMat(s.mat, texIdx, isTwoSided(s));
      let b = buckets.get(matId);
      if (!b) { b = { pos: [], nor: [], uv: [], idx: [], hasUv: texIdx !== null }; buckets.set(matId, b); }
      const smooth = isSmooth(s);
      const fn = faceNors[si];
      const baseV = b.pos.length / 3;
      for (let k = 0; k < s.refs.length; k++) {
        const r = s.refs[k];
        const p = verts[r];
        const n = smooth && (vNor[r][0] || vNor[r][1] || vNor[r][2]) ? vNor[r] : fn;
        b.pos.push(p[0], p[1], p[2]);
        b.nor.push(n[0], n[1], n[2]);
        if (b.hasUv) {
          const u = obj.texoff[0] + (s.uvs[k * 2] ?? 0) * obj.texrep[0];
          const v = 1 - (obj.texoff[1] + (s.uvs[k * 2 + 1] ?? 0) * obj.texrep[1]);
          b.uv.push(u, v);
        }
      }
      for (let k = 1; k < s.refs.length - 1; k++) {
        b.idx.push(baseV, baseV + k, baseV + k + 1);
      }
    }
  }

  const prims = [...buckets.entries()].map(([matId, b]) => ({
    positions: new Float32Array(b.pos),
    normals: new Float32Array(b.nor),
    ...(b.hasUv ? { uvs: new Float32Array(b.uv) } : {}),
    indices: new Uint32Array(b.idx),
    material: matId,
  }));
  const meshIdx = glb.addMesh(spec.name, prims);
  const nodeIdx = glb.addNode({ name: spec.name, mesh: meshIdx });
  glb.setScene([nodeIdx], spec.name);

  const outDir = resolve('public/models/private');
  mkdirSync(outDir, { recursive: true });
  const outPath = join(outDir, `${spec.name}.glb`);
  const buf = glb.toGlb();
  writeFileSync(outPath, buf);
  console.log(`[fg-store] ${spec.name.padEnd(12)} | tris=${String(glb.stats.triangles).padStart(5)} | ${(buf.byteLength / 1024).toFixed(1).padStart(6)} KB | L=${spec.length_m.toFixed(2)}m`);
}

for (const s of SPECS) convertStore(s);
