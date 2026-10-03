/**
 * Lofting for procedural airframes (body frame FRD, m): closed bodies and open shells through cross-sections,
 * with sharp chines, plus simple duct intakes.
 *
 * Every section of a body has the same number of points. Longitudinally each point follows a monotone cubic
 * (PCHIP) through its section positions; around the section the points are joined by a centripetal
 * Catmull–Rom spline that is broken at crease points. Each smooth patch between creases gets its own
 * vertices, so chines shade sharp and everything else smooth.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';

export type P2 = [number, number];
export type V3 = [number, number, number];
export interface LoftSection {
  x_m: number;
  pts: P2[];
}

/** Monotone cubic (PCHIP) interpolant through (xs, ys), xs strictly decreasing or increasing; clamped outside. */
export function pchip(xs: number[], ys: number[]): (x: number) => number {
  const n = xs.length;
  if (n === 1) return () => ys[0];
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

/** Closed loop of a section: 'half' points (top centreline → right side → bottom centreline) are mirrored. */
function loopOf(pts: P2[], form: 'half' | 'loop'): P2[] {
  if (form === 'loop') return pts;
  const out = pts.slice();
  for (let i = pts.length - 2; i >= 1; i--) out.push([-pts[i][0], pts[i][1]]);
  return out;
}

function loopCreases(creases: number[], n: number, form: 'half' | 'loop'): Set<number> {
  const s = new Set<number>();
  for (const c of creases) {
    s.add(c);
    if (form === 'half' && c > 0 && c < n - 1) s.add(2 * (n - 1) - c);
  }
  return s;
}

/** Centripetal Catmull–Rom point between p1 and p2 (u ∈ [0, 1]); degenerate spacing falls back to linear. */
function catmullRom(p0: P2, p1: P2, p2: P2, p3: P2, u: number): P2 {
  const d = (a: P2, b: P2) => Math.sqrt(Math.hypot(a[0] - b[0], a[1] - b[1]));
  const t1 = d(p0, p1),
    t2 = t1 + d(p1, p2),
    t3 = t2 + d(p2, p3);
  if (t2 - t1 < 1e-9) return [p1[0], p1[1]];
  if (t1 < 1e-9 || t3 - t2 < 1e-9) return [p1[0] + (p2[0] - p1[0]) * u, p1[1] + (p2[1] - p1[1]) * u];
  const t = t1 + (t2 - t1) * u;
  const lerp = (a: P2, b: P2, ta: number, tb: number): P2 => {
    const w = (t - ta) / (tb - ta);
    return [a[0] + (b[0] - a[0]) * w, a[1] + (b[1] - a[1]) * w];
  };
  const a1 = lerp(p0, p1, 0, t1),
    a2 = lerp(p1, p2, t1, t2),
    a3 = lerp(p2, p3, t2, t3);
  const b1 = lerp(a1, a2, 0, t2),
    b2 = lerp(a2, a3, t1, t3);
  return lerp(b1, b2, t1, t2);
}

/** Refine a polyline (closed or open) with S samples per span; returns the points and their crease flags. */
function refine(Q: P2[], closed: boolean, creases: Set<number>, S: number): { p: P2[]; crease: boolean[] } {
  const m = Q.length;
  const p: P2[] = [];
  const crease: boolean[] = [];
  const get = (i: number) => Q[((i % m) + m) % m];
  const spans = closed ? m : m - 1;
  for (let k = 0; k < spans; k++) {
    const i1 = k,
      i2 = (k + 1) % m;
    const p1 = Q[i1],
      p2 = Q[i2];
    const reflect = (a: P2, b: P2): P2 => [2 * a[0] - b[0], 2 * a[1] - b[1]];
    const p0 = !creases.has(i1) && (closed || k > 0) ? get(k - 1) : reflect(p1, p2);
    const p3 = !creases.has(i2) && (closed || k + 2 <= m - 1) ? get(k + 2) : reflect(p2, p1);
    for (let t = 0; t < S; t++) {
      p.push(catmullRom(p0, p1, p2, p3, t / S));
      crease.push(t === 0 && creases.has(i1));
    }
  }
  if (!closed) {
    p.push(Q[m - 1]);
    crease.push(creases.has(m - 1));
  }
  return { p, crease };
}

/** Stations along x through every section position, at most dx apart (nose first). */
function stations(xs: number[], dx: number): number[] {
  const out = [xs[0]];
  for (let i = 0; i < xs.length - 1; i++) {
    const n = Math.max(1, Math.ceil(Math.abs(xs[i + 1] - xs[i]) / dx));
    for (let k = 1; k <= n; k++) out.push(xs[i] + ((xs[i + 1] - xs[i]) * k) / n);
  }
  return out;
}

/** Signed volume (closed, outward-wound mesh > 0). */
function signedVolume(geo: THREE.BufferGeometry): number {
  const pos = geo.getAttribute('position');
  const idx = geo.getIndex();
  const a = new THREE.Vector3(),
    b = new THREE.Vector3(),
    c = new THREE.Vector3();
  let v = 0;
  const n = idx ? idx.count : pos.count;
  for (let i = 0; i < n; i += 3) {
    const i0 = idx ? idx.getX(i) : i,
      i1 = idx ? idx.getX(i + 1) : i + 1,
      i2 = idx ? idx.getX(i + 2) : i + 2;
    a.fromBufferAttribute(pos, i0);
    b.fromBufferAttribute(pos, i1);
    c.fromBufferAttribute(pos, i2);
    v += a.dot(b.cross(c)) / 6;
  }
  return v;
}

/** Reverse the winding of an indexed geometry (and its normals). */
export function flipWinding(geo: THREE.BufferGeometry): void {
  const idx = geo.getIndex();
  if (idx) {
    for (let i = 0; i < idx.count; i += 3) {
      const t = idx.getX(i + 1);
      idx.setX(i + 1, idx.getX(i + 2));
      idx.setX(i + 2, t);
    }
    idx.needsUpdate = true;
  }
  const nrm = geo.getAttribute('normal');
  if (nrm) {
    for (let i = 0; i < nrm.count; i++) nrm.setXYZ(i, -nrm.getX(i), -nrm.getY(i), -nrm.getZ(i));
    nrm.needsUpdate = true;
  }
}

/** Mirror a geometry to the other side (y → −y), keeping it outward-wound. */
export function mirrorY(geo: THREE.BufferGeometry): THREE.BufferGeometry {
  const g = geo.clone();
  g.applyMatrix4(new THREE.Matrix4().makeScale(1, -1, 1));
  // reflection inverts the winding (the normal matrix already reflected the normals): swap two corners
  const idx = g.getIndex();
  if (idx) {
    for (let i = 0; i < idx.count; i += 3) {
      const t = idx.getX(i + 1);
      idx.setX(i + 1, idx.getX(i + 2));
      idx.setX(i + 2, t);
    }
  } else {
    for (const name of Object.keys(g.attributes)) {
      const a = g.getAttribute(name) as THREE.BufferAttribute;
      const w = a.itemSize;
      for (let i = 0; i + 2 < a.count; i += 3)
        for (let c = 0; c < w; c++) {
          const t = a.array[(i + 1) * w + c];
          a.array[(i + 1) * w + c] = a.array[(i + 2) * w + c];
          a.array[(i + 2) * w + c] = t;
        }
    }
  }
  return g;
}

/** Grid geometry from rings of points (rows) × columns; `wrap` closes the columns. */
function grid(rows: V3[][], wrap: boolean, u: number[], v: number[]): THREE.BufferGeometry {
  const R = rows.length,
    C = rows[0].length;
  const pos = new Float32Array(R * C * 3);
  const uv = new Float32Array(R * C * 2);
  for (let r = 0; r < R; r++)
    for (let c = 0; c < C; c++) {
      const k = r * C + c;
      pos.set(rows[r][c], 3 * k);
      uv[2 * k] = u[r];
      uv[2 * k + 1] = v[c];
    }
  const idx: number[] = [];
  const cols = wrap ? C : C - 1;
  for (let r = 0; r < R - 1; r++)
    for (let c = 0; c < cols; c++) {
      const c2 = (c + 1) % C;
      const a = r * C + c,
        b = r * C + c2,
        d = (r + 1) * C + c,
        e = (r + 1) * C + c2;
      idx.push(a, d, b, b, d, e);
    }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  geo.setIndex(idx);
  geo.computeVertexNormals();
  return geo;
}

export interface LoftOptions {
  /** samples per span around the section */
  S?: number;
  /** max station spacing along x (m) */
  dx?: number;
}

function interpolated(sections: LoftSection[], form: 'half' | 'loop') {
  const sorted = [...sections].sort((a, b) => b.x_m - a.x_m);
  const n = sorted[0].pts.length;
  for (const s of sorted) if (s.pts.length !== n) throw new Error(`loft: section at x ${s.x_m} has ${s.pts.length} points, expected ${n}`);
  const loops = sorted.map((s) => loopOf(s.pts, form));
  const xs = sorted.map((s) => s.x_m);
  const fy = loops[0].map((_, j) => pchip(xs, loops.map((l) => l[j][0])));
  const fz = loops[0].map((_, j) => pchip(xs, loops.map((l) => l[j][1])));
  return { xs, n, at: (x: number): P2[] => fy.map((f, j) => [f(x), fz[j](x)] as P2) };
}

/**
 * Closed body through the sections. Returns the outward-wound surface and, if the aft-most section has
 * area, an aft end cap (separate so it can take another material).
 */
export function loftBody(sections: LoftSection[], form: 'half' | 'loop', creaseIdx: number[], opt: LoftOptions = {}): { surface: THREE.BufferGeometry; cap: THREE.BufferGeometry | null } {
  const S = opt.S ?? 6;
  const { xs, n, at } = interpolated(sections, form);
  const creases = loopCreases(creaseIdx, n, form);
  const X = stations(xs, opt.dx ?? 0.12);
  const rings = X.map((x) => refine(at(x), true, creases, S));
  const R = rings[0].p.length;
  const cIdx = rings[0].crease.map((c, i) => (c ? i : -1)).filter((i) => i >= 0);
  const L = Math.abs(X[X.length - 1] - X[0]) || 1;
  const u = X.map((x) => Math.abs(x - X[0]) / L);
  const geos: THREE.BufferGeometry[] = [];
  if (cIdx.length === 0) {
    const rows = rings.map((r, k) => r.p.map((q) => [X[k], q[0], q[1]] as V3));
    geos.push(grid(rows, true, u, rows[0].map((_, c) => c / R)));
  } else {
    for (let a = 0; a < cIdx.length; a++) {
      const i0 = cIdx[a],
        i1 = cIdx[(a + 1) % cIdx.length];
      const cols: number[] = [i0];
      for (let i = (i0 + 1) % R; ; i = (i + 1) % R) {
        cols.push(i);
        if (i === i1) break;
      }
      const rows = rings.map((r, k) => cols.map((c) => [X[k], r.p[c][0], r.p[c][1]] as V3));
      geos.push(grid(rows, false, u, cols.map((c) => c / R)));
    }
  }
  const surface = mergeGeometries(geos, false)!;
  if (signedVolume(surface) < 0) flipWinding(surface);
  // aft cap
  let cap: THREE.BufferGeometry | null = null;
  const last = rings[rings.length - 1].p;
  const ys = last.map((q) => q[0]),
    zs = last.map((q) => q[1]);
  if (Math.max(...ys) - Math.min(...ys) > 0.02 && Math.max(...zs) - Math.min(...zs) > 0.02) {
    const contour = last.map((q) => new THREE.Vector2(q[0], q[1]));
    const xe = X[X.length - 1];
    const pos: number[] = [];
    for (const [a, b, c] of THREE.ShapeUtils.triangulateShape(contour, [])) {
      // face aft (−x): the (y, z) triangle must be clockwise seen from behind
      const cr = (last[b][0] - last[a][0]) * (last[c][1] - last[a][1]) - (last[b][1] - last[a][1]) * (last[c][0] - last[a][0]);
      for (const i of cr < 0 ? [a, b, c] : [a, c, b]) pos.push(xe, last[i][0], last[i][1]);
    }
    cap = new THREE.BufferGeometry();
    cap.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    cap.computeVertexNormals();
  }
  return { surface, cap };
}

/**
 * Open symmetric shell (canopy): half sections from the top centreline down to the edge, mirrored to an open
 * surface from the left edge over the top to the right edge. Wound outward (away from the edge midpoint).
 */
export function loftShell(sections: LoftSection[], opt: LoftOptions = {}): THREE.BufferGeometry {
  const S = opt.S ?? 8;
  const sorted = [...sections].sort((a, b) => b.x_m - a.x_m);
  const n = sorted[0].pts.length;
  const xs = sorted.map((s) => s.x_m);
  // open polyline: left edge → top → right edge
  const open = (pts: P2[]): P2[] => [...pts.slice(1).reverse().map((p) => [-p[0], p[1]] as P2), ...pts];
  const lines = sorted.map((s) => open(s.pts));
  const m = 2 * n - 1;
  const fy = Array.from({ length: m }, (_, j) => pchip(xs, lines.map((l) => l[j][0])));
  const fz = Array.from({ length: m }, (_, j) => pchip(xs, lines.map((l) => l[j][1])));
  const X = stations(xs, opt.dx ?? 0.08);
  const rows = X.map((x) => refine(fy.map((f, j) => [f(x), fz[j](x)] as P2), false, new Set(), S).p.map((q) => [x, q[0], q[1]] as V3));
  const L = Math.abs(X[X.length - 1] - X[0]) || 1;
  const geo = grid(
    rows,
    false,
    X.map((x) => Math.abs(x - X[0]) / L),
    rows[0].map((_, c) => c / (rows[0].length - 1)),
  );
  // outward = away from the shell's base (mean of the edge points, i.e. below the shell)
  const pos = geo.getAttribute('position');
  const nrm = geo.getAttribute('normal');
  const base = new THREE.Vector3();
  for (const r of rows) base.add(new THREE.Vector3(r[0][0], 0, 0.5 * (r[0][2] + r[r.length - 1][2])));
  base.multiplyScalar(1 / rows.length);
  let s = 0;
  const p = new THREE.Vector3(),
    q = new THREE.Vector3();
  for (let i = 0; i < pos.count; i++) s += q.fromBufferAttribute(nrm, i).dot(p.fromBufferAttribute(pos, i).sub(base));
  if (s < 0) flipWinding(geo);
  return geo;
}

/** Position on the shell surface at station x for a fraction f ∈ [0, 1] from the left edge over the top to the right edge. */
export function shellCurve(sections: LoftSection[], x: number, samples = 48): V3[] {
  const sorted = [...sections].sort((a, b) => b.x_m - a.x_m);
  const n = sorted[0].pts.length;
  const xs = sorted.map((s) => s.x_m);
  const open = (pts: P2[]): P2[] => [...pts.slice(1).reverse().map((p) => [-p[0], p[1]] as P2), ...pts];
  const lines = sorted.map((s) => open(s.pts));
  const m = 2 * n - 1;
  const pts = Array.from({ length: m }, (_, j) => [pchip(xs, lines.map((l) => l[j][0]))(x), pchip(xs, lines.map((l) => l[j][1]))(x)] as P2);
  const r = refine(pts, false, new Set(), Math.max(1, Math.round(samples / (m - 1)))).p;
  return r.map((q) => [x, q[0], q[1]] as V3);
}

/**
 * Duct intake: an open inlet whose lip polygon (right side; any vertex order) may be swept/slanted. Builds the
 * outer shell (lip offset outward by `wall`, extended `aft` metres back), the forward-facing lip ring, the dark
 * converging inner duct (`depth` metres) and its back plate.
 */
export function intakeDuct(lip: V3[], wall: number, depth: number, aft: number): { outer: THREE.BufferGeometry; inner: THREE.BufferGeometry } {
  const K = lip.length;
  const cy = lip.reduce((a, p) => a + p[1], 0) / K,
    cz = lip.reduce((a, p) => a + p[2], 0) / K;
  // outward offset in the y–z plane (miter), direction independent of the vertex order
  const outward = (k: number): P2 => {
    const p = lip[k],
      a = lip[(k + K - 1) % K],
      b = lip[(k + 1) % K];
    const en = (u: V3, v: V3): P2 => {
      let ny = v[2] - u[2],
        nz = -(v[1] - u[1]);
      const l = Math.hypot(ny, nz) || 1;
      ny /= l;
      nz /= l;
      // point away from the centroid
      const my = 0.5 * (u[1] + v[1]) - cy,
        mz = 0.5 * (u[2] + v[2]) - cz;
      return ny * my + nz * mz < 0 ? [-ny, -nz] : [ny, nz];
    };
    const n1 = en(a, p),
      n2 = en(p, b);
    let my = n1[0] + n2[0],
      mz = n1[1] + n2[1];
    const l = Math.hypot(my, mz) || 1;
    my /= l;
    mz /= l;
    const s = wall / Math.max(0.5, my * n1[0] + mz * n1[1]);
    return [p[1] + my * s, p[2] + mz * s];
  };
  const O = lip.map((p, k) => {
    const o = outward(k);
    return [p[0], o[0], o[1]] as V3;
  });
  const conv = 0.72; // inner duct converges toward its back plate
  const B = lip.map((p) => [p[0] - depth, cy + (p[1] - cy) * conv, cz + (p[2] - cz) * conv] as V3);
  const A = O.map((p) => [p[0] - aft, p[1], p[2]] as V3);
  const outer: number[] = [];
  const inner: number[] = [];
  const centre = (x: number) => new THREE.Vector3(x, cy, cz);
  // quad with the winding chosen so that its normal agrees with `want` (computed from the quad)
  const quad = (out: number[], a: V3, b: V3, c: V3, d: V3, want: (n: THREE.Vector3, m: THREE.Vector3) => boolean) => {
    const va = new THREE.Vector3(...a),
      vb = new THREE.Vector3(...b),
      vc = new THREE.Vector3(...c),
      vd = new THREE.Vector3(...d);
    const nrm = new THREE.Vector3().subVectors(vb, va).cross(new THREE.Vector3().subVectors(vd, va));
    const mid = va.clone().add(vb).add(vc).add(vd).multiplyScalar(0.25);
    const tri = want(nrm, mid) ? [va, vb, vc, va, vc, vd] : [va, vc, vb, va, vd, vc];
    for (const v of tri) out.push(v.x, v.y, v.z);
  };
  for (let k = 0; k < K; k++) {
    const k2 = (k + 1) % K;
    // outer shell: away from the duct axis
    quad(outer, O[k], O[k2], A[k2], A[k], (nr, m) => nr.dot(m.clone().sub(centre(m.x))) > 0);
    // lip ring: facing forward
    quad(outer, lip[k], lip[k2], O[k2], O[k], (nr) => nr.x > 0);
    // inner duct: toward the axis
    quad(inner, lip[k], lip[k2], B[k2], B[k], (nr, m) => nr.dot(m.clone().sub(centre(m.x))) < 0);
  }
  // back plate (engine face) facing forward
  const bc: V3 = [B.reduce((a, p) => a + p[0], 0) / K, cy, cz];
  for (let k = 0; k < K; k++) {
    const k2 = (k + 1) % K;
    const v = [new THREE.Vector3(...bc), new THREE.Vector3(...B[k]), new THREE.Vector3(...B[k2])];
    const nr = new THREE.Vector3().subVectors(v[1], v[0]).cross(new THREE.Vector3().subVectors(v[2], v[0]));
    const order = nr.x > 0 ? [0, 1, 2] : [0, 2, 1];
    for (const i of order) inner.push(v[i].x, v[i].y, v[i].z);
  }
  const mk = (arr: number[]) => {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(arr, 3));
    g.computeVertexNormals();
    return g;
  };
  return { outer: mk(outer), inner: mk(inner) };
}
