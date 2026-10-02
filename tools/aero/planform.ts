/**
 * Planform geometry for the aerodynamic estimator: lifting surfaces (wing, LEX, tails, canards, LEVCONs,
 * ventral fins) and the fuselage, all in body axes FRD (x forward, y right, z down), metres.
 *
 * A surface is a straight-tapered panel given by its root leading edge (`rootLE_m`, right-hand panel), root and
 * tip chords, span measured outboard from the root (height for vertical surfaces), leading-edge sweep and
 * dihedral (horizontal surfaces) or cant from vertical (vertical surfaces). `mirrored` adds the left panel.
 */
import type { AircraftData } from '../../src/sim/data/schema';

export type SurfaceData = NonNullable<AircraftData['geometry']['planform']>['surfaces'][number];
export type PlanformData = NonNullable<AircraftData['geometry']['planform']>;
type V3 = [number, number, number];

const DEG = Math.PI / 180;

export interface Panel {
  id: string;
  kind: SurfaceData['kind'];
  vertical: boolean;
  /** number of panels (2 when mirrored) */
  n: number;
  /** root LE, chords, span of ONE panel */
  rootLE: V3;
  cr: number;
  ct: number;
  span: number;
  taper: number;
  tanLE: number;
  /** tangent of the sweep at chord fraction f */
  tanAt(f: number): number;
  /** dihedral (horizontal) or cant from vertical (vertical), rad */
  gamma: number;
  tc: number;
  /** area of all panels (m²) */
  area: number;
  /** panel MAC and its spanwise distance from the root */
  mac: number;
  yMac: number;
  /** x of the MAC leading edge */
  xMacLE: number;
  /** quarter-chord point of the MAC (x, lateral offset from centreline, z) */
  ac: V3;
  /** area centroid (one panel; lateral offset positive) */
  centroid: V3;
  /** chord at span station s (0 = root … span) */
  chord(s: number): number;
  /** leading-edge x at span station s */
  xLE(s: number): number;
  /** lateral offset (|y|) and z of span station s */
  yAt(s: number): number;
  zAt(s: number): number;
  /** theoretical (centre-line extended) aspect ratio of the pair — horizontal; effective AR — vertical */
  aspect: number;
  controls: NonNullable<SurfaceData['controls']>;
}

export function makePanel(s: SurfaceData): Panel {
  const vertical = s.kind === 'vtail' || s.kind === 'ventral';
  const cr = s.rootChord_m,
    ct = s.tipChord_m,
    b = s.span_m;
  const tanLE = Math.tan(s.sweepLE_deg * DEG);
  const tanAt = (f: number) => tanLE - (f * (cr - ct)) / b;
  const taper = ct / cr;
  const n = s.mirrored ? 2 : 1;
  const area1 = 0.5 * (cr + ct) * b;
  const mac = ((2 / 3) * cr * (1 + taper + taper * taper)) / (1 + taper);
  const yMac = ((b / 3) * (1 + 2 * taper)) / (1 + taper);
  const g = s.dihedral_deg * DEG;
  const [x0, y0, z0] = s.rootLE_m;
  const yAt = (sp: number) => (vertical ? Math.abs(y0) + sp * Math.sin(g) : Math.abs(y0) + sp * Math.cos(g));
  const zAt = (sp: number) => (vertical ? z0 - sp * Math.cos(g) : z0 - sp * Math.sin(g));
  const xLE = (sp: number) => x0 - sp * tanLE;
  const chord = (sp: number) => cr + (ct - cr) * (sp / b);
  const xMacLE = xLE(yMac);
  // area centroid of a trapezoid panel
  const yC = (b * (cr + 2 * ct)) / (3 * (cr + ct));
  // area centroid: ∫ (xLE(s) − c(s)/2) c(s) ds / ∫ c ds
  let num = 0,
    den = 0;
  for (let i = 0; i < 64; i++) {
    const sp = ((i + 0.5) / 64) * b;
    const c = chord(sp);
    num += (xLE(sp) - c / 2) * c;
    den += c;
  }
  const xCent = num / den;
  // aspect ratio: horizontal surfaces use the theoretical panel extended to the centre line
  let aspect: number;
  if (vertical) {
    // twin/single fins: geometric AR of one fin (the estimator applies the end-plate factor)
    aspect = (b * b) / area1;
  } else {
    const y0a = Math.abs(y0);
    const tanTE = tanLE - (cr - ct) / b;
    const crTheo = cr + y0a * (tanLE - tanTE);
    const semi = y0a + b;
    const areaTheo = (crTheo + ct) * semi; // pair
    aspect = (4 * semi * semi) / areaTheo;
  }
  return {
    id: s.id,
    kind: s.kind,
    vertical,
    n,
    rootLE: [x0, y0, z0],
    cr,
    ct,
    span: b,
    taper,
    tanLE,
    tanAt,
    gamma: g,
    tc: s.thickness,
    area: n * area1,
    mac,
    yMac,
    xMacLE,
    ac: [xMacLE - 0.25 * mac, yAt(yMac), zAt(yMac)],
    centroid: [xCent, yAt(yC), zAt(yC)],
    chord,
    xLE,
    yAt,
    zAt,
    aspect,
    controls: s.controls ?? [],
  };
}

export interface Fuselage {
  xNose: number;
  xTail: number;
  length: number;
  maxWidth: number;
  maxHeight: number;
  volume: number;
  planArea: number;
  /** x of the planform-area centroid */
  xPlan: number;
  wetted: number;
  /** half-width at x (m) */
  halfWidth(x: number): number;
  /** cross-section area at x (m²) */
  area(x: number): number;
  /** z of the section centre at x */
  zc(x: number): number;
}

/** Area of a superellipse |y/a|^n + |z/b|^n ≤ 1 with full width w and height h. */
export const superellipseArea = (w: number, h: number, n: number) => {
  const g = (x: number) => Math.exp(lgamma(x));
  return (w * h * g(1 + 1 / n) ** 2) / g(1 + 2 / n);
};
function lgamma(x: number): number {
  // Lanczos approximation
  const c = [76.18009172947146, -86.50532032941678, 24.01409824083091, -1.231739572450155, 0.001208650973866179, -0.000005395239384953];
  let y = x;
  const tmp = x + 5.5 - (x + 0.5) * Math.log(x + 5.5);
  let ser = 1.000000000190015;
  for (const ci of c) ser += ci / ++y;
  return -tmp + Math.log((2.5066282746310007 * ser) / x);
}
const superellipsePerimeter = (w: number, h: number, n: number) => {
  const a = w / 2,
    b = h / 2;
  const pe = Math.PI * (3 * (a + b) - Math.sqrt((3 * a + b) * (a + 3 * b)));
  const pr = 2 * (w + h);
  const t = Math.max(0, Math.min(1, 1 - 2 / n));
  return pe + (pr - pe) * t;
};

export function makeFuselage(p: PlanformData): Fuselage {
  const st = [...p.fuselage.stations].sort((a, b) => b.x_m - a.x_m); // nose first
  const xs = st.map((s) => s.x_m);
  const lerp = (x: number, f: (s: (typeof st)[number]) => number) => {
    if (x >= xs[0]) return f(st[0]);
    if (x <= xs[xs.length - 1]) return f(st[st.length - 1]);
    for (let i = 0; i < st.length - 1; i++)
      if (x <= xs[i] && x >= xs[i + 1]) {
        const t = (xs[i] - x) / (xs[i] - xs[i + 1] || 1);
        return f(st[i]) + (f(st[i + 1]) - f(st[i])) * t;
      }
    return 0;
  };
  const halfWidth = (x: number) => lerp(x, (s) => s.width_m) / 2;
  const area = (x: number) => superellipseArea(lerp(x, (s) => s.width_m), lerp(x, (s) => s.height_m), lerp(x, (s) => s.n ?? 2.5));
  const zc = (x: number) => lerp(x, (s) => s.zc_m);
  const xNose = xs[0],
    xTail = xs[xs.length - 1];
  const N = 200;
  let vol = 0,
    plan = 0,
    planX = 0,
    wet = 0,
    maxW = 0,
    maxH = 0;
  for (let i = 0; i < N; i++) {
    const x = xNose - ((i + 0.5) / N) * (xNose - xTail);
    const dx = (xNose - xTail) / N;
    const w = lerp(x, (s) => s.width_m),
      h = lerp(x, (s) => s.height_m),
      nn = lerp(x, (s) => s.n ?? 2.5);
    vol += superellipseArea(w, h, nn) * dx;
    plan += w * dx;
    planX += w * x * dx;
    wet += superellipsePerimeter(w, h, nn) * dx;
    maxW = Math.max(maxW, w);
    maxH = Math.max(maxH, h);
  }
  return {
    xNose,
    xTail,
    length: xNose - xTail,
    maxWidth: maxW,
    maxHeight: maxH,
    volume: vol,
    planArea: plan,
    xPlan: planX / plan,
    wetted: wet,
    halfWidth,
    area,
    zc,
  };
}

/** Exposed area of a horizontal panel set outboard of the fuselage side (by strips). */
export function exposedArea(pn: Panel, fus: Fuselage): number {
  if (pn.vertical) return pn.area;
  let a = 0;
  const M = 80;
  for (let i = 0; i < M; i++) {
    const sp = ((i + 0.5) / M) * pn.span;
    const y = pn.yAt(sp);
    const c = pn.chord(sp);
    const xm = pn.xLE(sp) - c / 2;
    if (y > fus.halfWidth(xm)) a += c * (pn.span / M);
  }
  return a * pn.n;
}

/** Cross-sectional area distribution S(x) (fuselage + surface thickness − inlet capture) for wave drag. */
export function areaDistribution(p: PlanformData, panels: Panel[], fus: Fuselage, n = 120): { x: number[]; S: number[]; length: number } {
  const xs: number[] = [];
  const S: number[] = [];
  let xMin = fus.xTail;
  const xMax = fus.xNose;
  for (const pn of panels) xMin = Math.min(xMin, pn.xLE(pn.span) - pn.ct, pn.rootLE[0] - pn.cr);
  const capture = (p.intakes ?? []).map((it) => ({ x: it.pos_m[0], A: it.width_m * it.height_m * 0.85 }));
  for (let i = 0; i <= n; i++) {
    const x = xMax - (i / n) * (xMax - xMin);
    let s = x <= fus.xNose && x >= fus.xTail ? fus.area(x) : 0;
    for (const pn of panels) {
      // biconvex section thickness t(ξ) = 4·t_max·ξ(1−ξ); strip integration across the span
      const M = 40;
      let a = 0;
      for (let k = 0; k < M; k++) {
        const sp = ((k + 0.5) / M) * pn.span;
        const c = pn.chord(sp);
        const xi = (pn.xLE(sp) - x) / c;
        if (xi <= 0 || xi >= 1) continue;
        const y = pn.yAt(sp);
        const xm = pn.xLE(sp) - c / 2;
        if (!pn.vertical && y < fus.halfWidth(xm)) continue; // buried in the fuselage
        a += 4 * pn.tc * c * xi * (1 - xi) * (pn.span / M);
      }
      s += a * pn.n;
    }
    for (const c of capture) if (x < c.x) s -= c.A;
    xs.push(x);
    S.push(Math.max(s, 0));
  }
  return { x: xs, S, length: xMax - xMin };
}
