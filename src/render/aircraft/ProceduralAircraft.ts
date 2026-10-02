/**
 * Procedural model built in BODY axes (FRD: x fwd, y right, z down; datum = the data file's origin) from the
 * data file's planform: a lofted superellipse fuselage through the fuselage stations, every lifting surface
 * as a NACA-00xx slab with its LE/TE/all-moving controls split out under the standard node names (hinge lines
 * on the surface, rotation signs per docs/data-format.md), nozzles, intakes, canopy and retractable gear.
 * Without a planform a simple dimensional stand-in is built instead.
 */
import * as THREE from 'three';
import type { AircraftData } from '../../sim/data/schema';

type Nodes = NonNullable<AircraftData['model']>['nodes'];
type Planform = NonNullable<AircraftData['geometry']['planform']>;
type Surface = Planform['surfaces'][number];
type V3 = [number, number, number];

const materials = () => ({
  paint: new THREE.MeshStandardMaterial({ color: 0x6f7782, metalness: 0.08, roughness: 0.55, side: THREE.DoubleSide }),
  panel: new THREE.MeshStandardMaterial({ color: 0x636b75, metalness: 0.08, roughness: 0.6, side: THREE.DoubleSide }),
  dark: new THREE.MeshStandardMaterial({ color: 0x24272b, metalness: 0.5, roughness: 0.45, side: THREE.DoubleSide }),
  metal: new THREE.MeshStandardMaterial({ color: 0x8a8378, metalness: 0.85, roughness: 0.35, side: THREE.DoubleSide }),
  glass: new THREE.MeshStandardMaterial({ color: 0x9a7a2a, metalness: 0.6, roughness: 0.08, transparent: true, opacity: 0.75 }),
  tyre: new THREE.MeshStandardMaterial({ color: 0x111111, metalness: 0, roughness: 0.9 }),
});
type Materials = ReturnType<typeof materials>;

export function buildProceduralAircraft(data: AircraftData): { object: THREE.Object3D; nodes: Nodes } {
  const pf = data.geometry.planform;
  const obj = new THREE.Group();
  obj.name = 'procedural';
  const mat = materials();
  const nodes: Nodes = {};
  if (pf) {
    obj.add(fuselage(pf, mat));
    for (const s of pf.surfaces) surface(s, mat, obj, nodes);
    nozzles(pf, mat, obj, nodes);
    intakes(pf, mat, obj);
    canopy(pf, mat, obj);
  } else standIn(data, mat, obj);
  gear(data, mat, obj, nodes);
  obj.traverse((o) => {
    const m = o as THREE.Mesh;
    if (m.isMesh) {
      m.castShadow = true;
      m.receiveShadow = true;
    }
  });
  return { object: obj, nodes };
}

// ---------------------------------------------------------------- fuselage

/** Monotone cubic (PCHIP) interpolant through (xs, ys), xs strictly decreasing or increasing. */
function pchip(xs: number[], ys: number[]): (x: number) => number {
  const n = xs.length;
  const h = xs.slice(1).map((x, i) => x - xs[i]);
  const d = h.map((hi, i) => (ys[i + 1] - ys[i]) / hi);
  const m = new Array<number>(n).fill(0);
  m[0] = d[0];
  m[n - 1] = d[n - 2];
  for (let i = 1; i < n - 1; i++) m[i] = d[i - 1] * d[i] <= 0 ? 0 : (2 * d[i - 1] * d[i]) / (d[i - 1] + d[i]);
  return (x: number) => {
    let i = 0;
    while (i < n - 2 && (x - xs[i + 1]) * Math.sign(h[0]) > 0) i++;
    const t = Math.min(Math.max((x - xs[i]) / h[i], 0), 1);
    const t2 = t * t,
      t3 = t2 * t;
    return (2 * t3 - 3 * t2 + 1) * ys[i] + (t3 - 2 * t2 + t) * h[i] * m[i] + (-2 * t3 + 3 * t2) * ys[i + 1] + (t3 - t2) * h[i] * m[i + 1];
  };
}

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

function nozzles(pf: Planform, mat: Materials, obj: THREE.Object3D, nodes: Nodes): void {
  const list = pf.nozzles;
  for (const nz of list) {
    const [x, y, z] = nz.pos_m;
    const L = nz.length_m,
      r = nz.radius_m;
    const g = new THREE.Group();
    const name = list.length === 1 ? 'nozzle' : y < 0 ? 'nozzle_L' : 'nozzle_R';
    g.name = `proc:${name}`;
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
    obj.add(g);
    if (!nodes[name]) nodes[name] = { node: g.name, hinge: [[x, y, z], [x - 1, y, z]], drive: 'nozzleArea', gain: 1, scale: [0.94, 1.1] };
  }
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
    const strut = new THREE.CylinderGeometry(0.07, 0.07, wz - z, 10);
    strut.rotateX(Math.PI / 2); // y → z
    strut.translate(x, y, (z + wz) / 2);
    g.add(new THREE.Mesh(strut, mat.metal));
    const wheel = new THREE.CylinderGeometry(r, r, nose ? 0.18 : 0.3, 20);
    wheel.translate(x, y, wz); // axis along body y
    g.add(new THREE.Mesh(wheel, mat.tyre));
    obj.add(g);
    // retraction: nose gear folds forward about a lateral hinge, mains inward about a longitudinal one
    const key = nodes[name] ? `${name}_${u.id}` : name;
    nodes[key] = nose
      ? { node: g.name, hinge: [[x, y, z], [x, y + 1, z]], drive: 'gear', gain: 1, angle_deg: 95 }
      : { node: g.name, hinge: [[x, y, z], [x + 1, y, z]], drive: 'gear', gain: 1, angle_deg: y < 0 ? -88 : 88 };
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
  const fus = new THREE.LatheGeometry(prof, 24);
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
