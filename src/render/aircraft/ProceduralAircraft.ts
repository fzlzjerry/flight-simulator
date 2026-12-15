/**
 * Procedural model built in BODY axes (FRD: x fwd, y right, z down; datum = the data file's origin).
 *
 * With a `procedural` description in the data file (visual only): lofted bodies with chines, an open canopy
 * shell with frames over a simple cockpit, open duct intakes, serrated nozzles, paint, and per-surface
 * placement offsets. Without one, a superellipse fuselage is lofted through the planform's fuselage stations
 * with box intakes and a dome canopy. Either way every lifting surface is a NACA-00xx slab with its LE/TE/
 * all-moving controls split out under the standard node names (hinge lines on the surface, rotation signs per
 * docs/data-format.md), and the gear retracts. Without a planform a simple dimensional stand-in is built.
 */
import * as THREE from 'three';
import type { AircraftData } from '../../sim/data/schema';
import { intakeDuct, loftBody, loftShell, mirrorY, pchip, shellCurve, type LoftSection } from './loft';
import { fromOffsets, placed } from './placement';

type Nodes = NonNullable<AircraftData['model']>['nodes'];
type Planform = NonNullable<AircraftData['geometry']['planform']>;
type Surface = Planform['surfaces'][number];
type Procedural = NonNullable<AircraftData['procedural']>;
type V3 = [number, number, number];

const materials = (p?: Procedural['paint']) => {
  const base = new THREE.Color(p?.base ?? 0x6f7782);
  const panel = p?.panel ? new THREE.Color(p.panel) : base.clone().multiplyScalar(0.9);
  const met = p?.metalness ?? 0.08,
    rough = p?.roughness ?? 0.55;
  return {
    paint: new THREE.MeshStandardMaterial({ color: base, metalness: met, roughness: rough, side: THREE.DoubleSide }),
    panel: new THREE.MeshStandardMaterial({ color: panel, metalness: met, roughness: Math.min(1, rough + 0.05), side: THREE.DoubleSide }),
    dark: new THREE.MeshStandardMaterial({ color: 0x24272b, metalness: 0.5, roughness: 0.45, side: THREE.DoubleSide }),
    /** duct interiors, cockpit: almost no light comes back out */
    interior: new THREE.MeshStandardMaterial({ color: 0x0b0c0d, metalness: 0, roughness: 0.9, side: THREE.DoubleSide }),
    metal: new THREE.MeshStandardMaterial({ color: 0x8a8378, metalness: 0.85, roughness: 0.35, side: THREE.DoubleSide }),
    /** hot-section titanium / ceramic nozzle petals */
    nozzle: new THREE.MeshStandardMaterial({ color: 0x5d5a57, metalness: 0.75, roughness: 0.42, side: THREE.DoubleSide }),
    glass: new THREE.MeshStandardMaterial({
      color: p?.glass ?? 0x9a7a2a,
      metalness: 0.6,
      roughness: 0.06,
      transparent: true,
      opacity: p?.glassOpacity ?? 0.75,
      side: THREE.DoubleSide,
      depthWrite: false,
      forceSinglePass: true, // no per-frame program re-evaluation for a second (back-face) pass
    }),
    tyre: new THREE.MeshStandardMaterial({ color: 0x111111, metalness: 0, roughness: 0.9 }),
    helmet: new THREE.MeshStandardMaterial({ color: 0x8c8f86, metalness: 0.1, roughness: 0.5 }),
  };
};
type Materials = ReturnType<typeof materials>;

/**
 * Panel lines and per-panel tint/roughness variation in body coordinates (the procedural geometry is built in
 * the body frame, so the pattern stays on the skin and moves with the control surfaces). Frames every 1.3 m
 * along x, staggered per longitudinal strip; strips 0.85 m wide, measured across y on upper/lower surfaces and
 * across z on the sides (blended by the normal). Lines narrower than a pixel fade out instead of aliasing.
 */
function panelDetail(m: THREE.MeshStandardMaterial): void {
  m.customProgramCacheKey = () => 'proc-panels';
  m.onBeforeCompile = (sh) => {
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vBodyPos;\nvarying vec3 vBodyNrm;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvBodyPos = position;\nvBodyNrm = normal;');
    sh.fragmentShader = sh.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        varying vec3 vBodyPos;
        varying vec3 vBodyNrm;
        float pHash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
        float pLine(float c, float period, float width) {
          float f = abs(fract(c / period + 0.5) - 0.5) * period;
          float w = max(width, fwidth(c) * 0.75);
          return (1.0 - smoothstep(0.0, w, f)) * clamp(width / w, 0.0, 1.0);
        }
        // x = line strength, y = panel id hash
        vec2 pStrip(vec3 p, float across) {
          float strip = floor(across / 0.85);
          float xo = pHash(vec2(strip, 3.1)) * 1.3;
          float l = max(pLine(p.x + xo, 1.3, 0.005), pLine(across, 0.85, 0.005));
          return vec2(l, pHash(vec2(floor((p.x + xo) / 1.3), strip)));
        }`,
      )
      .replace(
        '#include <map_fragment>',
        `#include <map_fragment>
        vec3 bn = abs(normalize(vBodyNrm));
        float wTop = smoothstep(0.35, 0.65, bn.z / (bn.y + bn.z + 1e-4));
        vec2 pp = mix(pStrip(vBodyPos, vBodyPos.z), pStrip(vBodyPos, vBodyPos.y), wTop);
        diffuseColor.rgb *= (1.0 - 0.38 * pp.x) * (0.955 + 0.09 * pp.y);`,
      )
      .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\nroughnessFactor = clamp(roughnessFactor + 0.1 * (pp.y - 0.5) + 0.1 * pp.x, 0.0, 1.0);');
  };
}

export function buildProceduralAircraft(data: AircraftData): { object: THREE.Object3D; nodes: Nodes } {
  const pf = data.geometry.planform;
  const pd = data.procedural;
  const obj = new THREE.Group();
  obj.name = 'procedural';
  const mat = materials(pd?.paint);
  if (pd) {
    panelDetail(mat.paint);
    panelDetail(mat.panel);
  }
  const nodes: Nodes = {};
  if (pf) {
    if (pd) {
      for (const b of pd.bodies) lofted(b, mat, obj);
      if (pd.canopy) loftedCanopy(pd.canopy, data, mat, obj);
      for (const it of pd.intakes ?? []) duct(it, mat, obj);
    } else {
      obj.add(fuselage(pf, mat));
      intakes(pf, mat, obj);
      canopy(pf, mat, obj);
    }
    const drawn = fromOffsets(pd?.surfaceOffsets_m);
    for (const s of pf.surfaces) surface(placed(s, drawn), mat, obj, nodes);
    nozzles(pf, mat, obj, nodes, pd?.nozzles);
  } else standIn(data, mat, obj);
  gear(data, mat, obj, nodes);
  weaponBayDoors(data, mat, obj, nodes);
  obj.traverse((o) => {
    const m = o as THREE.Mesh;
    if (m.isMesh) {
      const transparent = (m.material as THREE.Material).transparent;
      m.castShadow = !transparent;
      m.receiveShadow = true;
    }
  });
  return { object: obj, nodes };
}

// ---------------------------------------------------------------- lofted bodies (procedural description)

function lofted(b: Procedural['bodies'][number], mat: Materials, obj: THREE.Object3D): void {
  const { surface: geo, cap } = loftBody(b.sections as LoftSection[], b.form, b.creases);
  const add = (g: THREE.BufferGeometry, m: THREE.Material, name: string) => {
    const mesh = new THREE.Mesh(g, m);
    mesh.name = name;
    obj.add(mesh);
  };
  const m = mat[b.material];
  add(geo, m, `proc:${b.id}`);
  if (cap) add(cap, mat.interior, `proc:${b.id}:cap`);
  if (b.mirrored) {
    add(mirrorY(geo), m, `proc:${b.id}:L`);
    if (cap) add(mirrorY(cap), mat.interior, `proc:${b.id}:cap:L`);
  }
}

/**
 * Canopy: tinted glass shell with frame bows, over a dark cockpit with an ejection-seat headrest, the pilot's
 * helmet at the eye point and a HUD combiner.
 */
function loftedCanopy(c: NonNullable<Procedural['canopy']>, data: AircraftData, mat: Materials, obj: THREE.Object3D): void {
  const secs = c.sections as LoftSection[];
  const glass = new THREE.Mesh(loftShell(secs), mat.glass);
  glass.name = 'proc:canopy';
  glass.renderOrder = 2;
  obj.add(glass);
  // frame bows: a band following the shell, slightly proud of the glass
  for (const xf of c.frames_m) {
    const pts = shellCurve(secs, xf);
    const pos: number[] = [];
    const w = 0.035,
      t = 0.012;
    for (let i = 0; i < pts.length - 1; i++) {
      const [x, y0, z0] = pts[i],
        [, y1, z1] = pts[i + 1];
      // outward offset ⟂ the curve in the y–z plane (the shell is convex: away from its base)
      const dy = y1 - y0,
        dz = z1 - z0;
      const l = Math.hypot(dy, dz) || 1;
      let ny = dz / l,
        nz = -dy / l;
      if (nz > 0) {
        ny = -ny;
        nz = -nz;
      }
      const q = (y: number, z: number, dx: number): V3 => [x + dx, y + ny * t, z + nz * t];
      const a = q(y0, z0, -w),
        b = q(y1, z1, -w),
        cc = q(y1, z1, w),
        d = q(y0, z0, w);
      pos.push(...a, ...b, ...cc, ...a, ...cc, ...d);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.computeVertexNormals();
    const m = new THREE.Mesh(g, mat.dark);
    m.name = 'proc:canopyFrame';
    obj.add(m);
  }
  // cockpit (the fuselage sections open a well under the canopy): dark liner, seat headrest behind the eye,
  // helmet, HUD combiner
  const sorted = [...secs].sort((a, b) => b.x_m - a.x_m);
  const x0 = sorted[0].x_m,
    x1 = sorted[sorted.length - 1].x_m;
  const halfW = Math.max(...sorted.map((s) => s.pts[s.pts.length - 1][0]));
  const eye = data.geometry.pilotEye_m;
  const tub = new THREE.BoxGeometry(Math.abs(x0 - x1) * 0.6, 2 * halfW * 0.62, 0.45);
  tub.translate(0.5 * (x0 + x1), 0, eye[2] + 0.62);
  const tubM = new THREE.Mesh(tub, mat.interior);
  tubM.name = 'proc:cockpit';
  obj.add(tubM);
  const head = new THREE.BoxGeometry(0.22, 0.42, 0.55);
  head.translate(eye[0] - 0.42, 0, eye[2] + 0.12);
  const helmet = new THREE.SphereGeometry(0.15, 16, 12);
  helmet.translate(eye[0] - 0.1, 0, eye[2] - 0.02);
  const hud = new THREE.BoxGeometry(0.02, 0.16, 0.14);
  hud.rotateY(0.35);
  hud.translate(eye[0] + 0.62, 0, eye[2] + 0.12);
  const parts: [THREE.BufferGeometry, THREE.Material, string][] = [
    [head, mat.interior, 'proc:cockpit:seat'],
    [helmet, mat.helmet, 'proc:cockpit:pilot'],
    [hud, mat.glass, 'proc:cockpit:hud'],
  ];
  for (const [geo, m, name] of parts) {
    const mesh = new THREE.Mesh(geo, m);
    mesh.name = name;
    obj.add(mesh);
  }
}

function duct(it: NonNullable<Procedural['intakes']>[number], mat: Materials, obj: THREE.Object3D): void {
  const { outer, inner } = intakeDuct(it.lip as V3[], it.wall_m, it.depth_m, it.aft_m);
  const add = (g: THREE.BufferGeometry, m: THREE.Material, name: string) => {
    const mesh = new THREE.Mesh(g, m);
    mesh.name = name;
    obj.add(mesh);
  };
  add(outer, mat.paint, 'proc:intake_R');
  add(inner, mat.interior, 'proc:intakeDuct_R');
  if (it.mirrored) {
    add(mirrorY(outer), mat.paint, 'proc:intake_L');
    add(mirrorY(inner), mat.interior, 'proc:intakeDuct_L');
  }
}

// ---------------------------------------------------------------- fuselage

function fuselage(pf: Planform, mat: Materials): THREE.Mesh {
  const st = [...pf.fuselage.stations].sort((a, b) => b.x_m - a.x_m); // nose first
  const xs = st.map((s) => s.x_m);
  const W = pchip(xs, st.map((s) => s.width_m)),
    H = pchip(xs, st.map((s) => s.height_m)),
    Z = pchip(xs, st.map((s) => s.zc_m)),
    Nn = pchip(xs, st.map((s) => s.n ?? 2.5));
  const rings = 90,
    M = 40;
  const pos: number[] = [];
  const idx: number[] = [];
  const x0 = xs[0],
    x1 = xs[xs.length - 1];
  for (let i = 0; i <= rings; i++) {
    // cosine spacing: finer rings at the nose and tail
    const u = 0.5 - 0.5 * Math.cos((Math.PI * i) / rings);
    const x = x0 + (x1 - x0) * u;
    const a = Math.max(W(x), 0.01) / 2,
      b = Math.max(H(x), 0.01) / 2,
      zc = Z(x),
      n = Math.max(Nn(x), 1.5);
    for (let j = 0; j < M; j++) {
      const th = (2 * Math.PI * j) / M;
      const c = Math.cos(th),
        s = Math.sin(th);
      pos.push(x, a * Math.sign(c) * Math.abs(c) ** (2 / n), zc + b * Math.sign(s) * Math.abs(s) ** (2 / n));
    }
  }
  for (let i = 0; i < rings; i++)
    for (let j = 0; j < M; j++) {
      const a = i * M + j,
        b = i * M + ((j + 1) % M),
        c = (i + 1) * M + j,
        d = (i + 1) * M + ((j + 1) % M);
      idx.push(a, c, b, b, c, d);
    }
  // end caps (fan from the ring centre)
  for (const [ring, flip] of [
    [0, true],
    [rings, false],
  ] as const) {
    const base = ring * M;
    const cx = pos[3 * base],
      cz = Z(cx);
    const ci = pos.length / 3;
    pos.push(cx, 0, cz);
    for (let j = 0; j < M; j++) {
      const a = base + j,
        b = base + ((j + 1) % M);
      if (flip) idx.push(ci, b, a);
      else idx.push(ci, a, b);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setIndex(idx);
  geo.computeVertexNormals();
  const m = new THREE.Mesh(geo, mat.paint);
  m.name = 'proc:fuselage';
  return m;
}

// ---------------------------------------------------------------- lifting surfaces

/** NACA 00xx half-thickness (fraction of chord) at chord fraction x. */
const naca = (t: number, x: number) => 5 * t * (0.2969 * Math.sqrt(Math.max(x, 0)) - 0.126 * x - 0.3516 * x * x + 0.2843 * x ** 3 - 0.1036 * x ** 4);

interface PanelFrame {
  /** leading edge at span station s (m) */
  le(s: number): V3;
  chord(s: number): number;
  /** unit span direction (incl. side), thickness direction */
  es: V3;
  et: V3;
  span: number;
}

function panelFrame(s: Surface, side: 1 | -1): PanelFrame {
  const g = (s.dihedral_deg * Math.PI) / 180;
  const vertical = s.kind === 'vtail' || s.kind === 'ventral';
  const down = s.kind === 'ventral' ? 1 : -1;
  // span direction: horizontal → outboard with dihedral (tip up); fins → up (ventral: down) and outboard by the cant
  const es: V3 = vertical ? [0, side * Math.sin(g), down * Math.cos(g)] : [0, side * Math.cos(g), -Math.sin(g)];
  // thickness direction ⟂ span and chord
  const et: V3 = vertical ? [0, Math.cos(g), -down * side * Math.sin(g)] : [0, -side * Math.sin(g), -Math.cos(g)];
  const [x0, y0, z0] = s.rootLE_m;
  const tanLE = Math.tan((s.sweepLE_deg * Math.PI) / 180);
  return {
    le: (sp) => [x0 - sp * tanLE, side * Math.abs(y0) + sp * es[1], z0 + sp * es[2]],
    chord: (sp) => s.rootChord_m + ((s.tipChord_m - s.rootChord_m) * sp) / s.span_m,
    es,
    et,
    span: s.span_m,
  };
}

/** Closed slab between span fractions [a, b] and chord fractions [f0, f1] of a panel. */
function slab(fr: PanelFrame, t: number, a: number, b: number, f0: number, f1: number): THREE.BufferGeometry {
  const K = 14;
  // chord stations: cosine-spaced over the whole chord, clipped to [f0, f1]
  const fs = [f0];
  for (let k = 1; k < K; k++) {
    const f = 0.5 - 0.5 * Math.cos((Math.PI * k) / K);
    if (f > f0 + 1e-4 && f < f1 - 1e-4) fs.push(f);
  }
  fs.push(f1);
  const ring = (sp: number): V3[] => {
    const le = fr.le(sp),
      c = fr.chord(sp);
    const pt = (f: number, h: number): V3 => [le[0] - f * c + h * c * fr.et[0], le[1] + h * c * fr.et[1], le[2] + h * c * fr.et[2]];
    const up = fs.map((f) => pt(f, naca(t, f) + 0.002));
    const lo = [...fs].reverse().map((f) => pt(f, -naca(t, f) - 0.002));
    return [...up, ...lo];
  };
  const r0 = ring(a * fr.span),
    r1 = ring(b * fr.span);
  const n = r0.length;
  const pos: number[] = [];
  for (const p of [...r0, ...r1]) pos.push(p[0], p[1], p[2]);
  const idx: number[] = [];
  for (let j = 0; j < n; j++) {
    const j2 = (j + 1) % n;
    idx.push(j, n + j, j2, j2, n + j, n + j2);
  }
  // span-end caps
  for (const [off, flip] of [
    [0, true],
    [n, false],
  ] as const) {
    const c = pos.length / 3;
    let cx = 0,
      cy = 0,
      cz = 0;
    for (let j = 0; j < n; j++) {
      cx += pos[3 * (off + j)] / n;
      cy += pos[3 * (off + j) + 1] / n;
      cz += pos[3 * (off + j) + 2] / n;
    }
    pos.push(cx, cy, cz);
    for (let j = 0; j < n; j++) {
      const p = off + j,
        q = off + ((j + 1) % n);
      if (flip) idx.push(c, q, p);
      else idx.push(c, p, q);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setIndex(idx);
  geo.computeVertexNormals();
  return geo;
}

function surface(s: Surface, mat: Materials, obj: THREE.Object3D, nodes: Nodes): void {
  const vertical = s.kind === 'vtail' || s.kind === 'ventral';
  const sides: (1 | -1)[] = s.mirrored ? [1, -1] : [s.rootLE_m[1] < 0 ? -1 : 1];
  for (const side of sides) {
    const fr = panelFrame(s, side);
    const sideName = side > 0 ? 'R' : 'L';
    const ctrls = (s.controls ?? []).filter((c) => !/_(L|R)$/.test(c.effector) || c.side === sideName);
    const fixed = new THREE.Group();
    fixed.name = `proc:${s.id}_${sideName}`;
    obj.add(fixed);
    const groups = new Map<string, THREE.Group>();
    const groupFor = (eff: string) => {
      let g = groups.get(eff);
      if (!g) {
        g = new THREE.Group();
        g.name = `proc:${eff}`;
        obj.add(g);
        groups.set(eff, g);
      }
      return g;
    };
    // spanwise bands between all control breakpoints
    const cuts = [...new Set([0, 1, ...ctrls.flatMap((c) => c.span)])].sort((p, q) => p - q);
    for (let i = 0; i < cuts.length - 1; i++) {
      const a = cuts[i],
        b = cuts[i + 1];
      if (b - a < 1e-4) continue;
      const mid = 0.5 * (a + b);
      const cover = (edge: 'te' | 'le' | 'all') => ctrls.find((c) => c.edge === edge && c.span[0] <= mid && c.span[1] >= mid);
      const all = cover('all');
      if (all) {
        groupFor(all.effector).add(new THREE.Mesh(slab(fr, s.thickness, a, b, 0, 1), mat.paint));
        continue;
      }
      const le = cover('le'),
        te = cover('te');
      const f0 = le ? le.chord : 0,
        f1 = te ? 1 - te.chord : 1;
      fixed.add(new THREE.Mesh(slab(fr, s.thickness, a, b, f0, f1), mat.paint));
      if (le) groupFor(le.effector).add(new THREE.Mesh(slab(fr, s.thickness, a, b, 0, f0), mat.panel));
      if (te) groupFor(te.effector).add(new THREE.Mesh(slab(fr, s.thickness, a, b, f1, 1), mat.panel));
    }
    // hinge lines and rotation sense (docs/data-format.md): horizontal TE / all-moving surfaces TE down,
    // LE devices and LEVCONs LE down, vertical surfaces TE left — positive about the axis p1 → p2
    for (const c of ctrls) {
      if (nodes[c.effector]) continue;
      const fh = c.edge === 'te' ? 1 - c.chord : c.edge === 'le' ? c.chord : 0.35;
      const at = (frac: number): V3 => {
        const sp = frac * fr.span;
        const le = fr.le(sp);
        if (c.edge !== 'all') return [le[0] - fh * fr.chord(sp), le[1], le[2]];
        // all-moving: spindle perpendicular to the body axis through 35 % of the panel's mean chord
        const sm = 0.5 * (c.span[0] + c.span[1]) * fr.span;
        return [fr.le(sm)[0] - fh * fr.chord(sm), le[1], le[2]];
      };
      let p1 = at(c.span[0]),
        p2 = at(c.span[1]);
      const leSense = c.edge === 'le' || s.kind === 'levcon';
      const want = vertical ? p2[2] - p1[2] > 0 : leSense ? p2[1] - p1[1] < 0 : p2[1] - p1[1] > 0;
      if (!want) [p1, p2] = [p2, p1];
      nodes[c.effector] = { node: `proc:${c.effector}`, hinge: [p1, p2], drive: c.effector, gain: 1 };
    }
  }
}

// ---------------------------------------------------------------- propulsion, intakes, canopy

function nozzles(pf: Planform, mat: Materials, obj: THREE.Object3D, nodes: Nodes, style?: Procedural['nozzles']): void {
  const list = pf.nozzles;
  for (const nz of list) {
    const [x, y, z] = nz.pos_m;
    const L = nz.length_m,
      r = nz.radius_m;
    const g = new THREE.Group();
    const name = list.length === 1 ? 'nozzle' : y < 0 ? 'nozzle_L' : 'nozzle_R';
    g.name = `proc:${name}`;
    if (style) {
      const re = r * style.exitScale;
      g.add(new THREE.Mesh(petalShell(x, y, z, r, re, L, style.petals, style.serration_m), mat.nozzle));
      // inner liner, flame-holder ring and turbine face, all dark
      const liner = new THREE.CylinderGeometry(r * 0.86, re * 0.95, L * 0.8, 32, 1, true);
      liner.rotateZ(-Math.PI / 2);
      liner.translate(x + 0.4 * L, y, z);
      const ring = new THREE.TorusGeometry(r * 0.5, 0.035, 8, 32);
      ring.rotateY(Math.PI / 2);
      ring.translate(x + 0.55 * L, y, z);
      const face = new THREE.CircleGeometry(r * 0.86, 32);
      face.rotateY(-Math.PI / 2); // facing aft (−x)
      face.translate(x + 0.8 * L, y, z);
      g.add(new THREE.Mesh(liner, mat.dark), new THREE.Mesh(ring, mat.dark), new THREE.Mesh(face, mat.interior));
    } else {
      // convergent–divergent petals (open cone) + a dark inner liner; the exit plane is at pos_m
      const outer = new THREE.CylinderGeometry(r * 1.12, r, L, 28, 1, true);
      outer.rotateZ(-Math.PI / 2); // cylinder axis y → body x (top = forward)
      outer.translate(x + L / 2, y, z);
      const inner = new THREE.CylinderGeometry(r * 1.02, r * 0.92, L * 0.98, 28, 1, true);
      inner.rotateZ(-Math.PI / 2);
      inner.translate(x + L / 2, y, z);
      g.add(new THREE.Mesh(outer, mat.metal), new THREE.Mesh(inner, mat.dark));
      const face = new THREE.CircleGeometry(r * 0.9, 24);
      face.rotateY(-Math.PI / 2); // facing aft (−x)
      face.translate(x + L * 0.85, y, z);
      g.add(new THREE.Mesh(face, mat.dark));
    }
    obj.add(g);
    if (!nodes[name]) nodes[name] = { node: g.name, hinge: [[x, y, z], [x - 1, y, z]], drive: 'nozzleArea', gain: 1, scale: [0.94, 1.1] };
  }
}

/**
 * External nozzle flaps: a slightly convex cone from the nacelle (radius 1.06 r, L forward of the exit) to the
 * exit (radius re), ending in one saw tooth per flap.
 */
function petalShell(x: number, y: number, z: number, r: number, re: number, L: number, petals: number, serr: number): THREE.BufferGeometry {
  const M = 2 * petals; // vertices round: tooth tip (even) / notch (odd)
  const rings = 8;
  const pos: number[] = [];
  const idx: number[] = [];
  for (let k = 0; k <= rings; k++) {
    const s = k / rings;
    const rad = 1.06 * r + (re - 1.06 * r) * Math.pow(s, 1.25);
    for (let i = 0; i < M; i++) {
      const phi = (2 * Math.PI * i) / M;
      // the saw teeth only shape the last part of the flaps
      const tooth = (i % 2 === 0 ? -0.5 : 0.5) * serr * Math.pow(s, 6);
      pos.push(x + L * (1 - s) + tooth, y + rad * Math.cos(phi), z + rad * Math.sin(phi));
    }
  }
  for (let k = 0; k < rings; k++)
    for (let i = 0; i < M; i++) {
      const a = k * M + i,
        b = k * M + ((i + 1) % M),
        c = (k + 1) * M + i,
        d = (k + 1) * M + ((i + 1) % M);
      idx.push(a, b, c, b, d, c);
    }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setIndex(idx);
  geo.computeVertexNormals();
  // outward
  const p = new THREE.Vector3(),
    n = new THREE.Vector3();
  const pa = geo.getAttribute('position'),
    na = geo.getAttribute('normal');
  p.fromBufferAttribute(pa, 0);
  n.fromBufferAttribute(na, 0);
  if (n.y * (p.y - y) + n.z * (p.z - z) < 0) {
    for (let i = 0; i < idx.length; i += 3) [idx[i + 1], idx[i + 2]] = [idx[i + 2], idx[i + 1]];
    geo.setIndex(idx);
    geo.computeVertexNormals();
  }
  return geo;
}

function intakes(pf: Planform, mat: Materials, obj: THREE.Object3D): void {
  for (const it of pf.intakes ?? []) {
    const [x, y, z] = it.pos_m;
    const L = it.length_m;
    const box = new THREE.BoxGeometry(L, it.width_m, it.height_m);
    box.translate(x - L / 2, y, z);
    obj.add(new THREE.Mesh(box, mat.paint));
    const mouth = new THREE.PlaneGeometry(it.width_m * 0.86, it.height_m * 0.86);
    mouth.rotateY(Math.PI / 2); // facing forward (+x)
    mouth.translate(x + 0.01, y, z);
    obj.add(new THREE.Mesh(mouth, mat.dark));
  }
}

function canopy(pf: Planform, mat: Materials, obj: THREE.Object3D): void {
  const c = pf.canopy;
  if (!c) return;
  const geo = new THREE.SphereGeometry(1, 32, 12, 0, 2 * Math.PI, 0, Math.PI / 2);
  geo.rotateX(-Math.PI / 2); // dome y-up → body −z (up)
  geo.scale(c.length_m / 2, c.width_m / 2, c.height_m);
  geo.translate(c.pos_m[0], c.pos_m[1], c.pos_m[2]);
  const m = new THREE.Mesh(geo, mat.glass);
  m.name = 'proc:canopy';
  obj.add(m);
}

// ---------------------------------------------------------------- landing gear

function gear(data: AircraftData, mat: Materials, obj: THREE.Object3D, nodes: Nodes): void {
  for (const u of data.gear.units) {
    const [x, y, z] = u.attach_m;
    const r = u.tireRadius_m;
    const g = new THREE.Group();
    const nose = Math.abs(y) < 0.3;
    const name = nose ? 'gear_nose' : y < 0 ? 'gear_L' : 'gear_R';
    g.name = `proc:${name}:${u.id}`;
    const wz = z + u.length_m - r; // wheel centre, strut uncompressed
    const h = wz - z;
    // main strut, chromed oleo, torque link
    const strut = new THREE.CylinderGeometry(0.08, 0.075, 0.6 * h, 12);
    strut.rotateX(Math.PI / 2); // y → z
    strut.translate(x, y, z + 0.3 * h);
    const oleo = new THREE.CylinderGeometry(0.05, 0.05, 0.5 * h, 12);
    oleo.rotateX(Math.PI / 2);
    oleo.translate(x, y, z + 0.72 * h);
    const link = new THREE.BoxGeometry(0.04, 0.05, 0.36 * h);
    link.rotateY(0.35);
    link.translate(x + 0.08, y, z + 0.66 * h);
    g.add(new THREE.Mesh(strut, mat.paint), new THREE.Mesh(oleo, mat.metal), new THREE.Mesh(link, mat.dark));
    // wheel: rounded tyre + hub
    const w = nose ? 0.2 : 0.32;
    const tyre = new THREE.TorusGeometry(r - w / 2, w / 2, 12, 28);
    tyre.rotateX(Math.PI / 2); // axle along body y
    tyre.translate(x, y, wz);
    const hub = new THREE.CylinderGeometry(r - w * 0.75, r - w * 0.75, w * 0.85, 20);
    hub.translate(x, y, wz); // axis along body y
    const wheel = new THREE.Group();
    wheel.name = `proc:wheel:${u.id}`;
    wheel.add(new THREE.Mesh(tyre, mat.tyre), new THREE.Mesh(hub, mat.metal));
    g.add(wheel);
    // gear door beside the strut
    const door = new THREE.BoxGeometry(nose ? 0.9 : 1.3, 0.02, 0.55 * h);
    door.translate(x - (nose ? 0.1 : 0.2), y + (nose ? 0.22 : y < 0 ? -0.25 : 0.25), z + 0.3 * h);
    g.add(new THREE.Mesh(door, mat.paint));
    obj.add(g);
    // retraction: nose gear folds forward about a lateral hinge, mains inward about a longitudinal one
    const key = nodes[name] ? `${name}_${u.id}` : name;
    nodes[key] = nose
      ? { node: g.name, hinge: [[x, y, z], [x, y + 1, z]], drive: 'gear', gain: 1, angle_deg: 95 }
      : { node: g.name, hinge: [[x, y, z], [x + 1, y, z]], drive: 'gear', gain: 1, angle_deg: y < 0 ? -88 : 88 };
  }
}

// ---------------------------------------------------------------- weapon bay doors (procedural stealth aircraft)

function weaponBayDoors(data: AircraftData, mat: Materials, obj: THREE.Object3D, nodes: Nodes): void {
  const stores = data.stores;
  if (!stores?.bays?.length) return;
  for (const bay of stores.bays) {
    const sts = stores.stations.filter((s) => s.bay === bay.id);
    if (!sts.length) continue;
    let xMin = Infinity,
      xMax = -Infinity,
      yMin = Infinity,
      yMax = -Infinity,
      zMax = -Infinity;
    for (const st of sts) {
      const [x, y, z] = st.pos_m;
      xMin = Math.min(xMin, x);
      xMax = Math.max(xMax, x);
      yMin = Math.min(yMin, y);
      yMax = Math.max(yMax, y);
      zMax = Math.max(zMax, z);
    }
    const cx = 0.5 * (xMin + xMax);
    const cy = 0.5 * (yMin + yMax);
    const isSide = Math.abs(cy) > 0.6 && yMax - yMin < 0.6;
    const len = Math.max(isSide ? 2.6 : 4.2, xMax - xMin + 3.2);
    const th = 0.035;
    if (isSide) {
      const side = cy < 0 ? -1 : 1;
      const height = 0.52;
      const yDoor = cy + side * 0.16;
      const zHinge = zMax - height * 0.45;
      const g = new THREE.Group();
      g.name = `proc:bayDoor:${bay.id}`;
      const geo = new THREE.BoxGeometry(len, th, height);
      geo.translate(cx, yDoor, zHinge + height * 0.5);
      g.add(new THREE.Mesh(geo, mat.panel));
      obj.add(g);
      nodes[`bayDoor_${bay.id}`] = {
        node: g.name,
        hinge: [[cx - 0.5, yDoor, zHinge], [cx + 0.5, yDoor, zHinge]],
        drive: `bay:${bay.id}`,
        gain: 1,
        angle_deg: side < 0 ? 85 : -85,
      };
    } else {
      const halfW = Math.max(0.55, 0.5 * (yMax - yMin) + 0.25);
      const zDoor = zMax + 0.14;
      for (const side of [-1, 1] as const) {
        const tag = side < 0 ? 'L' : 'R';
        const g = new THREE.Group();
        g.name = `proc:bayDoor:${bay.id}:${tag}`;
        const yHinge = cy + side * halfW;
        const geo = new THREE.BoxGeometry(len, halfW, th);
        geo.translate(cx, cy + side * halfW * 0.5, zDoor);
        g.add(new THREE.Mesh(geo, mat.panel));
        obj.add(g);
        nodes[`bayDoor_${bay.id}_${tag}`] = {
          node: g.name,
          hinge: [[cx - 0.5, yHinge, zDoor], [cx + 0.5, yHinge, zDoor]],
          drive: `bay:${bay.id}`,
          gain: 1,
          angle_deg: side < 0 ? 95 : -95,
        };
      }
    }
  }
}

// ---------------------------------------------------------------- no planform: dimensional stand-in

function standIn(data: AircraftData, mat: Materials, obj: THREE.Object3D): void {
  const g = data.geometry;
  const L = g.length_m,
    B = g.span_m;
  const R = Math.max(0.55, L * 0.055);
  const prof: THREE.Vector2[] = [];
  for (let i = 0; i <= 24; i++) {
    const t = i / 24;
    const r = t < 0.2 ? R * Math.sqrt(t / 0.2) : t > 0.85 ? R * (1 - 0.35 * ((t - 0.85) / 0.15)) : R;
    prof.push(new THREE.Vector2(Math.max(r, 0.02), -t * L));
  }
  const fus = new THREE.LatheGeometry(prof.reverse(), 24); // laid tail to nose: faces out
  fus.rotateZ(-Math.PI / 2); // lathe y axis → body x (nose at the datum)
  obj.add(new THREE.Mesh(fus, mat.paint));
  const shape = new THREE.Shape();
  const rootC = (2 * g.wingArea_m2) / B / 1.25;
  shape.moveTo(-0.4 * L, -B / 2);
  shape.lineTo(-0.4 * L + rootC * 0.6, 0);
  shape.lineTo(-0.4 * L, B / 2);
  shape.lineTo(-0.4 * L - rootC * 0.4, B / 2);
  shape.lineTo(-0.4 * L - rootC * 0.4, -B / 2);
  shape.closePath();
  obj.add(new THREE.Mesh(new THREE.ShapeGeometry(shape), mat.paint));
}
