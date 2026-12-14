import * as THREE from 'three';
import type { AircraftData } from '../../sim/data/schema';
import { coloured, hardware } from './AirframeHardware';
import { PATTERNS } from './SkinDrawing';

type Point = [number, number, number];
type Foil = (typeof PATTERNS)[string]['wing'];
type Section = (angle: number, radius?: number, dx?: number) => Point;
type Heights = [number, number, number, number];
const LEVELS: Record<string, [Heights, Heights]> = {
  f16c: [[-0.09, -0.21, -0.015, -0.03], [-0.07, -0.06, 0.27, 0.27]],
  f22a: [[-0.33, -0.26, -0.11, -0.06], [-0.27, -0.32, -0.29, -0.34]],
  f35a: [[-0.25, -0.22, -0.30, -0.23], [-0.12, -0.12, -0.17, -0.17]],
  f35b: [[-0.25, -0.22, -0.30, -0.23], [-0.12, -0.12, -0.17, -0.17]],
  j20: [[-0.24, -0.22, 0.16, 0.17], [-0.21, -0.35, -0.36, -0.41]],
  su27: [[-0.51, -0.43, -0.49, -0.44], [-0.09, 0.03, 0.18, 0.24]],
  su57: [[-0.57, -0.78, -0.73, -0.81], [-0.9, -0.97, -0.94, -0.98]],
};
const FINS: Record<string, [base: number, top: number]> = {
  f16c: [0, 0], f22a: [1.72, 3.16], f35a: [1.19, 2.13], f35b: [1.19, 2.13],
  j20: [2.19, 3.1], su27: [1.76, 1.87], su57: [2.56, 3.45],
};

const silver = 0xb7c5c7, alloy = 0x7c9399, dark = 0x35434a, primer = 0x507a74, copper = 0xd88d51;
const shadow = 0x1b282e, web = 0x476069, jade = 0x81a59a;
const mix = THREE.MathUtils.lerp;
const vector = (p: Point) => new THREE.Vector3(...p);

class Batch {
  private readonly shapes: THREE.BufferGeometry[] = [];

  part(g: THREE.BufferGeometry, color: number): void {
    g.deleteAttribute('uv');
    this.shapes.push(coloured(g.index ? g.toNonIndexed() : g, color));
  }

  sheet(a: Point, b: Point, c: Point, d: Point, color: number): void {
    const g = new THREE.BufferGeometry().setFromPoints([a, b, c, a, c, d].map(vector));
    g.computeVertexNormals();
    this.part(g, color);
  }

  beam(from: Point, to: Point, width: number, height: number, color: number): void {
    const a = vector(from), b = vector(to), x = b.clone().sub(a).normalize();
    const up = Math.abs(x.z) > 0.99 ? new THREE.Vector3(0, 1, 0) : new THREE.Vector3(0, 0, 1);
    const y = up.cross(x).normalize();
    const z = new THREE.Vector3().crossVectors(x, y);
    const length = a.distanceTo(b);
    const m = new THREE.Matrix4().makeBasis(x, y, z).setPosition(a.lerp(b, 0.5));
    this.part(new THREE.BoxGeometry(length, width, height).applyMatrix4(m), color);
  }

  stud(p: Point, r: number, color = dark): void {
    this.part(new THREE.CylinderGeometry(r * 0.85, r, r * 0.74, 6).rotateX(-Math.PI / 2).translate(...p), color);
  }

  conduit(points: Point[], r: number, color: number): void {
    const path = new THREE.CatmullRomCurve3(points.map(vector));
    this.part(new THREE.TubeGeometry(path, 3 * points.length, r, 7, false), color);
  }

  mesh(name: string): THREE.Mesh {
    const mesh = hardware(this.shapes, name, 0.43, 0.47);
    mesh.material.side = THREE.DoubleSide;
    mesh.castShadow = true;
    return mesh;
  }
}

function lining(batch: Batch, a: Section, b: Section, index: number, covered: boolean) {
  for (const side of [-1, 1]) {
    const arc = (lo: number, hi: number, r: number, paint: number) => {
      const steps = Math.ceil(6 * (hi - lo));
      for (let i = 0; i < steps; ++i) {
        const u = side * mix(lo, hi, i / steps), v = side * mix(lo, hi, (i + 1) / steps);
        batch.sheet(a(u, r), a(v, r), b(v, r), b(u, r), paint);
      }
    };
    arc(0, 1.38, 0.97, index % 3 === 0 ? web : dark);
    if (covered) {
      arc(0, Math.PI, 0.69, index % 3 === 1 ? 0x788882 : 0x627276);
      arc(1.87, 2.65, 0.71, index % 3 ? primer : web);
      for (const t of [0.11, 0.18, 0.83]) {
        const angle = side * (1.6 + t);
        batch.beam(a(angle, 0.71), b(angle, 0.71), 0.032, 0.035, t > 0.5 ? copper : dark);
      }
      batch.beam(a(side * 2.22, 0.93), b(side * 1.53, 0.93), 0.042, 0.046, alloy);
      batch.beam(a(side * 2.26, 0.92), b(side * 3.04, 0.92), 0.034, 0.038, jade);
    }
  }
}

function deck(batch: Batch, a: Section, b: Section, i: number) {
  const x = (a(0)[0] + b(0)[0]) / 2, length = a(0)[0] - b(0)[0] - 0.11;
  const half = Math.min(a(1.57)[1], b(1.57)[1]);
  const top = Math.max(a(2.91, 0.76)[2], b(2.91, 0.76)[2]);
  const depth = Math.min(a(1.57)[2], b(1.57)[2]) - top;
  if (half < 0.25 || depth < 0.11) return;
  for (const side of [-1, 1]) {
    const y = side * half * 0.31, width = half * 0.54;
    const box = (dx: number, dy: number, dz: number, l: number, w: number, h: number, color: number) =>
      batch.part(new THREE.BoxGeometry(l, w, h).translate(x + dx, y + dy, top + dz), color);
    box(0, 0, depth * 0.54, length, width, depth, dark);
    box(0, 0, 0, length * 0.96, width * 0.96, 0.04, i % 2 ? web : primer);
    box(0, 0, -0.024, length * 0.69, width * 0.68, 0.021, shadow);
    for (let j = -2; j <= 2; ++j) {
      box(length * j * 0.121, 0, -0.037, 0.024, width * 0.62, 0.014, alloy);
    }
    for (const k of [-1, 1]) {
      box(k * length * 0.42, 0, -0.025, 0.034, width, 0.019, silver);
      box(k * length * 0.42, side * width / 2, depth * 0.5, 0.034, 0.016, depth, alloy);
    }
  }
}

function frame(data: AircraftData, nose: number, powerFront: number): THREE.Mesh {
  const batch = new Batch();
  const stations = data.geometry.planform!.fuselage.stations;
  const end = Math.min(stations[0].x_m - stations[stations.length - 1].x_m, data.geometry.length_m * 0.936);
  const count = Math.round(end * 1.45);
  const [eye, , eyeZ] = data.geometry.pilotEye_m;
  const section = (d: number) => {
    const x = nose - d;
    let i = 1;
    while (i < stations.length - 1 && x < stations[i].x_m) ++i;
    const a = stations[i - 1], b = stations[i], t = (a.x_m - x) / (a.x_m - b.x_m);
    const w = mix(a.width_m, b.width_m, t) * 0.46, h = mix(a.height_m, b.height_m, t) * 0.44;
    const z = mix(a.zc_m, b.zc_m, t), shape = 2 / mix(a.n ?? 2, b.n ?? 2, t);
    const signed = (v: number) => Math.sign(v) * Math.abs(v) ** shape;
    return (angle: number, radius = 1, dx = 0): Point =>
      [x + dx, w * radius * signed(Math.sin(angle)), z + h * radius * signed(Math.cos(angle))];
  };
  const sections = Array.from({ length: count }, (_, i) => section(mix(0.53, end, i / (count - 1))));
  for (const [i, point] of sections.entries()) {
    const x = point(0)[0], cabin = x < eye + 0.94 && x > eye - 0.99;
    const open = cabin ? 1.7 : x < powerFront ? 2.09 : 3.13;
    const major = i % 3 === 0;
    const ring = new THREE.Shape();
    const trace = (angle: number, r: number) => {
      const [, y, z] = point(angle, r);
      ring.lineTo(y, z);
    };
    const [, y, z] = point(-open);
    ring.moveTo(y, z);
    for (let j = 1; j <= 32; j++) trace(open * (j / 16 - 1), 1);
    for (let j = 32; j >= 0; j--) trace(open * (j / 16 - 1), major ? 0.845 : 0.896);
    ring.closePath();
    const depth = major ? 0.065 : 0.036;
    const frame = new THREE.ExtrudeGeometry(ring, { depth, bevelEnabled: false });
    const basis = new THREE.Matrix4().makeBasis(new THREE.Vector3(0, 1, 0), new THREE.Vector3(0, 0, 1), new THREE.Vector3(1, 0, 0));
    batch.part(frame.applyMatrix4(basis).translate(x - depth / 2, 0, 0), major ? silver : primer);
    if (major) {
      for (const side of [-1, 1]) {
        const p = Array.from({ length: 17 }, (_, j) => point(side * open * j / 16, 0.985, depth * 0.48));
        batch.conduit(p, 0.016, alloy);
      }
    }
    if (i === 0) continue;
    const prev = sections[i - 1];
    const aftOfSeat = prev(0)[0] < eye - 0.84 && x > powerFront;
    const covered = x > eye + 0.98 || aftOfSeat;
    lining(batch, prev, point, i, covered);
    if (covered && i % 3 !== 1) deck(batch, prev, point, i);
    for (const angle of [0, 0.74, -0.74, 1.5, -1.5, 2.04, -2.04, 2.62, -2.62]) {
      if (Math.abs(angle) > open || (Math.abs(x - eye) < 1.48 && Math.abs(angle) > 1.5)) continue;
      const a = prev(angle, 0.945), b = point(angle, 0.945);
      batch.beam(a, b, 0.04, 0.045, Math.abs(angle) === 1.5 ? silver : alloy);
    }
  }
  for (const side of [-1, 1]) {
    const y = side * 0.426, z = eyeZ + 0.836;
    batch.beam([eye + 0.96, y, z], [eye - 0.78, y, z], 0.086, 0.12, alloy);
    for (const dx of [-0.74, -0.14, 0.43, 0.86]) {
      const p = section(nose - eye - dx);
      batch.beam([eye + dx, y, z], p(side * 0.62, 0.94), 0.058, 0.06, primer);
    }
    for (const [j, color] of [dark, copper, 0x548fa0].entries()) {
      const angle = side * (1.54 + 0.095 * j);
      const path = sections.slice(2, -1).map(p => p(angle, 1.012));
      batch.conduit(path, j ? 0.024 : 0.034, color);
    }
    for (let i = 3; i < count - 1; i += 2) {
      const p = sections[i];
      batch.conduit([p(side * 1.43), p(side * 1.51, 1.054), p(side * 1.75, 1.054), p(side * 1.82)], 0.019, silver);
    }
    const pattern = PATTERNS[data.id];
    for (const [k, profile] of [pattern.wing, pattern.stabilizer].entries()) {
      const [root, , front, , back] = profile;
      const [z1, z2] = LEVELS[data.id][k];
      const joint = (t: number, inner: boolean): Point => {
        const d = mix(front, back, t);
        if (inner) return section(mix(front, Math.min(end, back), t))(side * 1.94, 0.89);
        return [nose - d, side * root, mix(z1, z2, t)];
      };
      const n = k ? 4 : 7;
      for (let j = 0; j <= n; ++j) {
        const t = mix(0.04, 0.94, j / n);
        const start = joint(t, true), endPoint = joint(t, false);
        batch.beam(start, endPoint, 0.063, k ? 0.092 : 0.148, primer);
        if (!j) continue;
        const u = mix(0.04, 0.94, (j - 1) / n);
        batch.sheet(joint(u, true), joint(u, false), endPoint, start, j % 2 ? web : dark);
        batch.beam(joint(u, true), start, 0.096, 0.12, alloy);
        batch.beam(joint(u, false), start, 0.045, 0.064, jade);
      }
    }
  }
  finStructure(batch, data.id, section, end);
  const cap = sections[0];
  for (let i = 0; i < 16; ++i) {
    const a = Math.PI * i / 8, b = Math.PI * (i + 1) / 8;
    batch.sheet(cap(a, 0.96), cap(b, 0.96), cap(b, 0.08, 0.46), cap(a, 0.08, 0.46), i % 4 ? web : alloy);
  }
  return batch.mesh('section:frames');
}

function finStructure(batch: Batch, id: string, section: (d: number) => Section, end: number) {
  const { nose, fin: [base, top, front, frontTip, back, backTip] } = PATTERNS[id];
  const [inner, outer] = FINS[id];
  for (const side of inner ? [-1, 1] : [1]) {
    const at = (s: number, c: number): Point => [
      nose - mix(mix(front, back, c), mix(frontTip, backTip, c), s),
      side * mix(inner, outer, s), -mix(base, top, s),
    ];
    const n = Math.round((top - base) * 3.1);
    for (let j = 0; j <= n; ++j) {
      const s = j / n;
      batch.beam(at(s, 0.02), at(s, 0.98), 0.049, 0.035, j % 3 ? alloy : jade);
      if (!j) continue;
      const t = (j - 1) / n;
      for (const [l, r, color] of [[0, 0.15, primer], [0.72, 1, web]]) {
        batch.sheet(at(t, l), at(s, l), at(s, r), at(t, r), color);
      }
      batch.beam(at(t, j % 2 ? 0.32 : 0.71), at(s, j % 2 ? 0.71 : 0.32), 0.026, 0.027, web);
    }
    let last: Point | undefined, anchor: Point | undefined;
    for (const chord of [0.035, 0.16, 0.32, 0.71, 0.94]) {
      const p = at(0, chord);
      batch.beam(p, at(1, chord), 0.047, 0.046, silver);
      const foot = section(mix(front, Math.min(end, back), chord))(inner ? side * 2.02 : 2.06, 0.96);
      batch.beam(foot, p, 0.104, 0.102, alloy);
      if (last && anchor) {
        batch.sheet(last, p, foot, anchor, web);
        batch.beam(anchor, foot, 0.093, 0.136, primer);
        batch.beam(anchor, p, 0.057, 0.054, alloy);
      }
      if (!inner) {
        const other: Point = [foot[0], -foot[1], foot[2]];
        batch.beam(other, p, 0.098, 0.1, alloy);
        if (last && anchor) {
          const mirror: Point = [anchor[0], -anchor[1], anchor[2]];
          batch.sheet(last, p, other, mirror, web);
          batch.beam(mirror, p, 0.057, 0.054, alloy);
          batch.beam(mirror, other, 0.093, 0.136, primer);
        }
      }
      last = p;
      anchor = foot;
    }
    batch.beam(at(0, 0.035), at(0, 0.94), 0.123, 0.126, primer);
  }
}

function foil(nose: number, profile: Foil, levels: Heights, side: number, wing: boolean) {
  const batch = new Batch();
  const [root, tip, leading, tipLeading, trailing, tipTrailing] = profile;
  const thickness = (s: number) => (wing ? 0.216 : 0.118) * (1 - 0.62 * s);
  const at = (span: number, chord: number, lift = 0): Point => {
    const d = mix(mix(leading, tipLeading, span), mix(trailing, tipTrailing, span), chord);
    const z = mix(mix(levels[0], levels[1], chord), mix(levels[2], levels[3], chord), span);
    return [nose - d, side * mix(root, tip, span), z - thickness(span) * lift];
  };
  const n = Math.max(5, Math.round((tip - root) * (wing ? 3.4 : 2.6)));
  const rib = (s: number, i: number) => {
    const front = at(s, 0.04), back = at(s, 0.95);
    const length = front[0] - back[0], height = thickness(s), width = wing ? 0.026 : 0.018;
    const shape = new THREE.Shape();
    shape.moveTo(0, 0);
    shape.lineTo(0.11 * length, -height * 0.48);
    shape.lineTo(0.42 * length, -height * 0.55);
    shape.lineTo(0.9 * length, -height * 0.24);
    shape.lineTo(length, 0);
    shape.lineTo(0.84 * length, 0.21 * height);
    shape.lineTo(0.34 * length, 0.47 * height);
    shape.lineTo(0.12 * length, 0.4 * height);
    shape.closePath();
    const holes = Math.min(13, Math.floor(length * 2.7));
    for (let j = 0; j < holes; ++j) {
      const t = mix(0.15, 0.78, (j + 0.5) / holes);
      const hole = new THREE.Path();
      hole.absarc(t * length, height * (0.12 * (t - 0.4) ** 2 - 0.046), height * (0.32 - t * 0.16), 0, 2 * Math.PI, false);
      shape.holes.push(hole);
    }
    const g = new THREE.ExtrudeGeometry(shape, { depth: width, bevelEnabled: false, curveSegments: 5 });
    const basis = new THREE.Matrix4().makeBasis(new THREE.Vector3(-1, 0, (back[2] - front[2]) / length), new THREE.Vector3(0, 0, 1), new THREE.Vector3(0, 1, 0));
    batch.part(g.applyMatrix4(basis).translate(front[0], front[1] - width / 2, front[2]), i % 3 === 0 ? primer : alloy);
    const lip = (u: number, h: number): Point => [mix(front[0], back[0], u), front[1], mix(front[2], back[2], u) - h * height];
    batch.beam(lip(0.11, 0.48), lip(0.42, 0.55), 1.7 * width, 0.013, silver);
    batch.beam(lip(0.42, 0.55), lip(0.9, 0.24), 1.7 * width, 0.013, silver);
  };
  for (let i = 0; i <= n; ++i) {
    const s = i / n, u = (i + 1) / n;
    rib(s, i);
    if (i === n) continue;
    const skin = (c: number, h: number, d: number, k: number, paint: number) =>
      batch.sheet(at(s, c, h), at(u, c, h), at(u, d, k), at(s, d, k), paint);
    skin(0.01, 0, 0.15, 0.46, i % 3 ? primer : 0x63847e);
    skin(0.01, 0, 0.15, -0.38, web);
    skin(0.15, -0.38, 0.39, -0.48, dark);
    skin(0.39, -0.48, 0.8, -0.28, i % 3 === 1 ? web : 0x304148);
    skin(0.8, -0.28, 0.99, 0, dark);
    skin(0.805, 0.29, 0.99, 0, i % 2 ? web : 0x607580);
    for (const [c, h] of [[0.012, 0], [0.15, 0.47], [0.81, 0.295], [0.98, 0]]) {
      batch.beam(at(s, c, h), at(u, c, h), 0.025, 0.015, alloy);
    }
    batch.beam(at(s, 0.582, 0.14), at(u, 0.79, 0.14), 0.032, 0.031, jade);
    batch.beam(at(s, 0.017), at(s, 0.15, 0.465), 0.014, 0.012, dark);
    batch.beam(at(s, 0.81, 0.296), at(s, 0.985), 0.019, 0.014, dark);
    if (!wing) continue;
    for (const c of [0.19, 0.47, 0.525]) {
      batch.beam(at(s, c, -0.29), at(u, c, -0.29), 0.022, 0.037, c === 0.47 ? primer : alloy);
    }
    for (const c of [0.17, 0.32, 0.51, 0.7]) {
      const f = (c - 0.04) / 0.91;
      const h = f <= 0.42 ? mix(0.48, 0.55, (f - 0.11) / 0.31) : mix(0.55, 0.24, (f - 0.42) / 0.48);
      const p = at(s, c, h);
      p[2] -= 0.008;
      batch.stud(p, 0.012);
    }
    if (i % 3 === 1) {
      const p = at(s, 0.35, 0.08);
      batch.part(new THREE.BoxGeometry(0.19, 0.08, 0.038).translate(...p), jade);
    }
  }
  for (const c of [0.05, 0.23, 0.59, 0.78, 0.94]) {
    const major = c === 0.23 || c === 0.59;
    for (let i = 0; i < n; ++i) {
      const s = i / n, p = at(s, c), q = at((i + 1) / n, c);
      const h = thickness(s) * (major ? 0.87 : 0.31);
      batch.beam(p, q, major ? 0.06 : 0.036, h, major ? primer : silver);
      if (major) {
        p[2] -= h * 0.48;
        q[2] -= h * 0.48;
        batch.beam(p, q, 0.083, 0.013, silver);
        p[2] -= 0.009;
        batch.stud(p, 0.017);
      }
    }
  }
  if (wing) {
    const path = [at(0, 0.36), at(0.12, 0.34), at(0.34, 0.36), at(0.61, 0.37), at(0.82, 0.36), at(1, 0.415)];
    batch.conduit(path, 0.019, copper);
    batch.conduit(path.map(([x, y, z]) => [x - 0.061, y, z]), 0.018, 0x58abae);
    for (const s of [0.14, 0.31, 0.55, 0.74]) {
      const p = at(s, 0.69);
      batch.part(new THREE.BoxGeometry(0.21, 0.12, thickness(s) * 0.68).translate(...p), dark);
      batch.part(new THREE.BoxGeometry(0.033, 0.127, thickness(s) * 0.74).translate(...p), copper);
    }
  }
  batch.beam(at(1, 0.02), at(1, 0.98), 0.057, 0.047, primer);
  return batch.mesh(`section:${wing ? 'wing' : 'stabilizer'}:${side < 0 ? 'left' : 'right'}`);
}

export function buildStructuralDisplay(data: AircraftData, powerFront: number): THREE.Group {
  const model = new THREE.Group();
  model.name = 'section:airframe';
  const pattern = PATTERNS[data.id], levels = LEVELS[data.id];
  if (!pattern || !levels || !data.geometry.planform?.fuselage) return model;
  model.add(frame(data, pattern.nose, powerFront));
  for (const side of [-1, 1]) {
    model.add(foil(pattern.nose, pattern.wing, levels[0], side, true));
    model.add(foil(pattern.nose, pattern.stabilizer, levels[1], side, false));
  }
  return model;
}
