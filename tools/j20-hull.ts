/**
 * Authoring tool for the J-20 procedural visual model: writes the `procedural` block of data/specs/j20.json
 * (then `npx tsx tools/build-aircraft.ts j20` copies it into data/aircraft/j20.json).
 *
 *   npx tsx tools/j20-hull.ts && npx tsx tools/build-aircraft.ts j20
 *
 * Body frame (x forward from the nose tip, y right, z down; m). The shapes were measured from the Wikimedia
 * Commons three-view "Chengdu J-20.svg" (Kaboldy, CC BY-SA 3.0 — used as a dimensional reference only, not
 * included) scaled to the 20.4 m length, and adapted to the estimated aero planform's surface heights; where the
 * planform and the drawing disagree on a surface's position the drawn surface is offset (`surfaceOffsets_m`).
 * Visual only: nothing here reaches the flight model.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { formatAircraftJson } from './json-format';

type P = [number, number];
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const r3 = (v: number) => Math.round(v * 1000) / 1000 || 0;

/** piecewise-linear over [x, v] pairs given nose-first (x decreasing); clamped */
function interp(table: P[], x: number): number {
  if (x >= table[0][0]) return table[0][1];
  for (let i = 0; i < table.length - 1; i++) {
    const [x0, v0] = table[i],
      [x1, v1] = table[i + 1];
    if (x1 <= x && x <= x0) return lerp(v0, v1, (x0 - x) / (x0 - x1));
  }
  return table[table.length - 1][1];
}

// ---- forebody curves (from the drawing; nose tip at z = 0) ----
/** chine half-width (plan view outline) */
const W_CH: P[] = [
  [0, 0], [-0.25, 0.12], [-0.48, 0.22], [-1.14, 0.44], [-1.79, 0.57], [-2.19, 0.68], [-2.72, 0.75], [-3.12, 0.79],
  [-3.79, 0.86], [-4.45, 0.91], [-4.85, 0.97], [-5.11, 1.03], [-5.38, 1.08],
];
/** bottom line (side view) */
const Z_BOT: P[] = [
  [0, 0], [-0.25, 0.085], [-0.61, 0.185], [-1.14, 0.344], [-1.67, 0.477], [-2.2, 0.583], [-2.73, 0.662], [-3.26, 0.728],
  [-3.79, 0.795], [-4.32, 0.834], [-4.85, 0.861], [-5.38, 0.887], [-5.91, 0.9],
];
/** straight radome top to the windscreen base, then the cockpit deck under the canopy */
const zTopFore = (x: number) => (x > -2.65 ? Math.max(-0.27 * Math.abs(x), -0.715) : -0.72);
const zChine = (x: number) => (-0.04 * Math.min(Math.abs(x), 5.5)) / 5.5;

/** forebody half-section: [top, shoulder, upper side, chine*, lower side, lower edge, bottom outer, bottom] */
function fore(x: number): P[] {
  const zt = zTopFore(x),
    zb = interp(Z_BOT, x),
    w = interp(W_CH, x),
    zc = zChine(x);
  const h = zc - zt;
  // rounded radome, boxier under the canopy (the sill sits on a flatter deck)
  const b = Math.min(Math.max((-x - 1.8) / 1.2, 0), 1);
  // cockpit well under the canopy (floor 0.7 m below the pilot eye); the deck closes at the windscreen and
  // behind the seat
  const z0 = x <= -3.0 && x >= -5.35 ? -0.3 : zt;
  return [
    [0, z0],
    [lerp(0.4, 0.46, b) * w, zt + lerp(0.07, 0.02, b) * h],
    [lerp(0.72, 0.78, b) * w, zt + lerp(0.3, 0.17, b) * h],
    [w, zc],
    [0.95 * w, zc + 0.3 * (zb - zc)],
    [0.76 * w, zc + 0.74 * (zb - zc)],
    [0.4 * w, zb - 0.01],
    [0, zb],
  ];
}

const secs: [number, P[]][] = [];
for (const x of [0, -0.12, -0.3, -0.6, -1.0, -1.5, -2.1, -2.65, -3.2, -3.8, -4.4, -4.9, -5.3])
  secs.push([x, x === 0 ? (Array.from({ length: 8 }, () => [0, 0]) as P[]) : fore(x)]);

// ---- intake region and mid body (the intake shells cover the narrow lower body until the hull swallows them) ----
secs.push(
  [-5.65, [[0, -0.86], [0.4, -0.8], [0.9, -0.52], [1.4, -0.03], [0.92, 0.3], [0.9, 0.82], [0.55, 0.92], [0, 0.92]]],
  [-6.0, [[0, -0.98], [0.4, -0.9], [1.0, -0.48], [1.7, -0.04], [0.91, 0.33], [0.89, 0.85], [0.58, 0.95], [0, 0.95]]],
  [-6.6, [[0, -0.96], [0.42, -0.89], [1.1, -0.45], [1.74, -0.04], [0.91, 0.35], [0.89, 0.87], [0.6, 0.98], [0, 0.98]]],
  [-7.6, [[0, -0.92], [0.44, -0.86], [1.16, -0.42], [1.77, -0.03], [0.91, 0.36], [0.89, 0.9], [0.62, 1.0], [0, 1.0]]],
  [-8.5, [[0, -0.89], [0.45, -0.84], [1.2, -0.4], [1.79, -0.02], [1.1, 0.4], [1.0, 0.93], [0.66, 1.02], [0, 1.02]]],
  [-9.3, [[0, -0.87], [0.48, -0.82], [1.25, -0.37], [1.81, 0.01], [1.68, 0.46], [1.47, 0.96], [0.9, 1.05], [0, 1.04]]],
  [-10.2, [[0, -0.86], [0.5, -0.81], [1.3, -0.31], [1.84, 0.14], [1.74, 0.52], [1.55, 0.98], [0.92, 1.06], [0, 1.05]]],
  [-11.3, [[0, -0.84], [0.52, -0.8], [1.34, -0.26], [1.86, 0.31], [1.76, 0.56], [1.6, 0.98], [0.92, 1.07], [0, 1.06]]],
  [-12.6, [[0, -0.82], [0.54, -0.79], [1.35, -0.24], [1.87, 0.36], [1.78, 0.56], [1.64, 0.98], [0.92, 1.07], [0, 1.06]]],
  [-14.2, [[0, -0.78], [0.55, -0.75], [1.34, -0.25], [1.86, 0.37], [1.75, 0.56], [1.58, 0.96], [0.9, 1.05], [0, 1.04]]],
  [-15.6, [[0, -0.72], [0.56, -0.7], [1.3, -0.29], [1.8, 0.36], [1.64, 0.53], [1.42, 0.9], [0.86, 0.99], [0, 0.97]]],
  [-16.7, [[0, -0.63], [0.56, -0.65], [1.22, -0.37], [1.62, 0.28], [1.46, 0.5], [1.24, 0.8], [0.8, 0.9], [0, 0.86]]],
  // twin nacelles: valley at the centreline, lobes round the engines (y ±0.75, z 0.05)
  [-17.6, [[0, -0.4], [0.48, -0.58], [1.05, -0.52], [1.4, 0.08], [1.28, 0.44], [1.0, 0.64], [0.5, 0.64], [0, 0.5]]],
  [-18.3, [[0, -0.22], [0.45, -0.5], [1.02, -0.47], [1.33, 0.05], [1.22, 0.42], [0.98, 0.6], [0.5, 0.6], [0, 0.36]]],
);

const section = (x: number, pts: P[]) => ({ x_m: r3(x), pts: pts.map(([y, z]) => [r3(y), r3(z)]) });
const hull = { id: 'fuselage', form: 'half', creases: [3], material: 'paint', sections: secs.map(([x, p]) => section(x, p)) };

// ---- tail sting between the nozzles, tail booms carrying the fins and ventrals ----
const diamond = (x: number, w: number, h: number, zc: number) => ({
  x_m: r3(x),
  pts: [[0, r3(zc - h / 2)], [r3(w / 2), r3(zc)], [0, r3(zc + h / 2)], [r3(-w / 2), r3(zc)]],
});
const sting = {
  id: 'tailSting',
  form: 'loop',
  creases: [1, 3],
  material: 'paint',
  sections: [diamond(-16.8, 0.9, 0.7, 0.05), diamond(-18.3, 0.62, 0.42, 0.05), diamond(-19.4, 0.4, 0.22, 0.04), diamond(-20.4, 0.02, 0.02, 0.02)],
};
const boomSec = (x: number, yc: number, w: number, ztop: number, zbot: number) => {
  const zc = 0.5 * (ztop + zbot);
  return { x_m: r3(x), pts: [[r3(yc), r3(ztop)], [r3(yc + w / 2), r3(zc)], [r3(yc), r3(zbot)], [r3(yc - w / 2), r3(zc)]] };
};
const boom = {
  id: 'boom',
  form: 'loop',
  creases: [],
  mirrored: true,
  material: 'paint',
  sections: [boomSec(-14.6, 1.62, 0.2, 0.2, 0.45), boomSec(-15.6, 1.62, 0.36, -0.32, 0.38), boomSec(-18.6, 1.62, 0.36, -0.34, 0.36), boomSec(-19.6, 1.62, 0.18, -0.08, 0.16), boomSec(-20.05, 1.62, 0.02, 0.03, 0.05)],
};

// ---- canopy: half sections [top, upper, side, sill], the sill tucked just under the hull surface ----
const CAN: [number, number, number][] = [
  // x, apex z, sill half-width
  [-2.62, -0.72, 0], [-2.8, -0.79, 0.24], [-3.1, -0.93, 0.42], [-3.5, -1.1, 0.52], [-3.9, -1.21, 0.56],
  [-4.35, -1.27, 0.57], [-4.85, -1.25, 0.55], [-5.3, -1.17, 0.5], [-5.7, -1.05, 0.44], [-5.95, -0.99, 0.38],
];
/** hull section control points at x (linear between the defined sections) */
function hullAt(x: number): P[] {
  for (let i = 0; i < secs.length - 1; i++) {
    const [x0, p0] = secs[i],
      [x1, p1] = secs[i + 1];
    if (x1 <= x && x <= x0) {
      const t = x0 !== x1 ? (x0 - x) / (x0 - x1) : 0;
      return p0.map((a, k) => [lerp(a[0], p1[k][0], t), lerp(a[1], p1[k][1], t)] as P);
    }
  }
  return secs[secs.length - 1][1];
}
/** height of the upper surface (points 0..3) at half-width y */
function upperZ(pts: P[], y: number): number {
  const up = pts.slice(0, 4);
  for (let i = 0; i < 3; i++) {
    const [y0, z0] = up[i],
      [y1, z1] = up[i + 1];
    if (y0 <= y && y <= y1 && y1 > y0) return lerp(z0, z1, (y - y0) / (y1 - y0));
  }
  return up[3][1];
}
const canopySecs = CAN.map(([x, za, w]) => {
  if (w <= 0) return section(x, [[0, za], [0, za], [0, za], [0, za]]);
  const zs = upperZ(hullAt(x), w) + 0.035;
  const h = zs - za;
  return section(x, [[0, za], [0.5 * w, za + 0.1 * h], [0.86 * w, za + 0.45 * h], [w, zs]]);
});

const procedural = {
  source:
    "shape from the Wikimedia Commons three-view 'Chengdu J-20.svg' (Kaboldy, CC BY-SA 3.0; used as a dimensional reference only, not redistributed) scaled to the 20.4 m length; the estimated aero planform's surfaces are drawn at the reference positions (surfaceOffsets_m: wing, LERX, canard, fins 0.75–1.3 m aft; fins/ventrals onto the tail booms)",
  bodies: [hull, sting, boom],
  canopy: { sections: canopySecs, frames_m: [-3.25, -5.62] },
  intakes: [
    {
      lip: [[-5.62, 1.02, -0.03], [-5.38, 1.7, -0.03], [-5.78, 1.46, 0.97], [-5.98, 1.0, 0.99]],
      wall_m: 0.06,
      depth_m: 1.8,
      aft_m: 3.4,
      mirrored: true,
    },
  ],
  nozzles: { petals: 16, serration_m: 0.09, exitScale: 0.95 },
  surfaceOffsets_m: { wing: [-1.3, 0, 0], lerx: [-1.3, 0, 0], canard: [-0.75, 0, 0], fin: [-1.0, 0, 0.42], ventral: [-1.3, 0.18, -0.52] },
  paint: { base: '#4f555c', panel: '#4a5057', metalness: 0.15, roughness: 0.62, glass: '#b8963a', glassOpacity: 0.6 },
};

// ---- write into the spec (before "performanceTargets"), formatted like the data files ----
const specPath = 'data/specs/j20.json';
let s = readFileSync(specPath, 'utf8');
const body = formatAircraftJson({ procedural }).trim().replace(/^\{\n/, '').replace(/\n\}$/, '');
const start = s.indexOf('\n  "procedural": ');
const at = s.indexOf('\n  "performanceTargets"', Math.max(start, 0));
s = start >= 0 ? s.slice(0, start) + '\n' + body + ',' + s.slice(at) : s.slice(0, at) + '\n' + body + ',' + s.slice(at);
JSON.parse(s);
writeFileSync(specPath, s);
console.log(`${specPath}: procedural block with ${secs.length} fuselage sections`);
