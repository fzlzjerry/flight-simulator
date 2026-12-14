import * as THREE from 'three';
import { coloured, hardware } from './AirframeHardware';

type Panel = [aft: number, forward: number, top: number, bottom: number, cells: number];
interface Fit { doors: string[]; clearAt: number; panels: Panel[] }

const F35: Fit[] = [
  { doors: ['doorFL', 'doorFR'], clearAt: 0.24, panels: [[0.08, 0.92, 0.08, 0.94, 5]] },
  { doors: ['doorB2L', 'doorB2R'], clearAt: 0.5, panels: [[0.26, 0.88, 0.33, 0.66, 2], [0.26, 0.88, 0.795, 0.95, 3]] },
];
const FITS: Record<string, Fit[]> = {
  f16c: [
    { doors: ['InternalFrontGearDoor'], clearAt: 0.24, panels: [[0.06, 0.96, 0.06, 0.94, 3]] },
    { doors: ['ExternalLeftMainDoor', 'ExternalRightMainDoor'], clearAt: 0.08, panels: [[0.04, 0.91, 0.08, 0.94, 4]] },
  ],
  f22a: [
    { doors: ['gear_door_nose_L', 'gear_door_nose_R'], clearAt: 0.2, panels: [[0.14, 0.85, 0.14, 0.76, 4]] },
    { doors: ['gear_door_main_L', 'gear_door_main_R'], clearAt: 0.45, panels: [[0.245, 0.72, 0.08, 0.93, 2]] },
  ],
  f35a: F35,
  f35b: F35,
  j20: [
    { doors: ['gear_door_nose_side'], clearAt: 0.9, panels: [
      [0.15, 0.42, 0.19, 0.28, 2], [0.57, 0.83, 0.19, 0.28, 2], [0.15, 0.42, 0.41, 0.58, 2],
    ] },
    { doors: ['gear_door_main_L', 'gear_door_main_R'], clearAt: 0.82, panels: [[0.18, 0.29, 0.2, 0.8, 1], [0.53, 0.77, 0.19, 0.81, 2]] },
  ],
  su27: [
    { doors: ['HULL_Nose_Door_Rear_Ext'], clearAt: 0.5, panels: [[0.03, 0.29, 0.15, 0.85, 3], [0.5, 0.97, 0.07, 0.93, 4]] },
  ],
  su57: [
    { doors: ['left-front-gear-door-2', 'right-front-gear-door-2'], clearAt: 0.68, panels: [[0.21, 0.86, 0.1, 0.91, 1]] },
    { doors: ['left-main-gear-door', 'right-main-gear-door'], clearAt: 0.55, panels: [[0.07, 0.88, 0.09, 0.92, 5]] },
  ],
};

const lerp = THREE.MathUtils.lerp;
const X = new THREE.Vector3(1, 0, 0);

function doorSurface(door: THREE.Mesh) {
  const { index, attributes: { position } } = door.geometry;
  if (!position?.count) return;
  const vertices = Array.from({ length: position.count }, (_, i) =>
    new THREE.Vector3().fromBufferAttribute(position, i).applyMatrix4(door.matrixWorld));
  const bounds = new THREE.Box3().setFromPoints(vertices);
  const centre = bounds.getCenter(new THREE.Vector3());
  const side = Math.sign(centre.y);
  const normal = new THREE.Vector3(), face = new THREE.Vector3(), edge = new THREE.Vector3();
  const triangles: THREE.Triangle[] = [];
  const point = (i: number) => vertices[index ? index.getX(i) : i];
  for (let i = 0; i < (index?.count ?? position.count); i += 3) {
    const a = point(i), b = point(i + 1), c = point(i + 2);
    face.subVectors(b, a).cross(edge.subVectors(c, a));
    normal.addScaledVector(face, -side * Math.sign(face.y));
    triangles.push(new THREE.Triangle(a, b, c));
  }
  normal.setX(0).normalize();
  const width = bounds.max.x - bounds.min.x;
  if (!normal.lengthSq() || !width) return;
  const down = new THREE.Vector3(0, side * normal.z, -side * normal.y);
  const frame = new THREE.Matrix4().makeBasis(X, down, normal).setPosition(centre);
  const inverse = frame.clone().invert();
  for (const v of vertices) v.applyMatrix4(inverse);
  const strips = Array.from({ length: Math.min(32, Math.ceil(triangles.length / 64)) }, () => [] as THREE.Triangle[]);
  const strip = (x: number) => THREE.MathUtils.clamp(Math.floor((x / width + 0.5) * strips.length), 0, strips.length - 1);
  for (const triangle of triangles) {
    const { a, b, c } = triangle;
    const first = strip(Math.min(a.x, b.x, c.x)), last = strip(Math.max(a.x, b.x, c.x));
    for (let i = first; i <= last; i++) strips[i].push(triangle);
  }
  const slices = new Map<number, { min: number; max: number; cuts: THREE.Vector3[] }>();
  function slice(x: number) {
    const cached = slices.get(x);
    if (cached) return cached;
    const cuts: THREE.Vector3[] = [];
    let min = Infinity, max = -Infinity;
    const cross = (a: THREE.Vector3, b: THREE.Vector3) => {
      if ((a.x > x) === (b.x > x)) return;
      const p = a.clone().lerp(b, (x - a.x) / (b.x - a.x));
      min = Math.min(min, p.y);
      max = Math.max(max, p.y);
      cuts.push(p);
    };
    for (const { a, b, c } of strips[strip(x)]) {
      cross(a, b);
      cross(b, c);
      cross(c, a);
    }
    const result = { min, max, cuts };
    slices.set(x, result);
    return result;
  }
  function surface(x: number, t: number, offset: number) {
    const { min, max, cuts } = slice(x);
    const y = lerp(min, max, t);
    let z = -Infinity;
    for (let i = 0; i < cuts.length; i += 2) {
      const a = cuts[i], b = cuts[i + 1];
      if ((a.y > y) === (b.y > y)) continue;
      z = Math.max(z, lerp(a.z, b.z, (y - a.y) / (b.y - a.y)));
    }
    return new THREE.Vector3(x, y, z + offset);
  }
  return { width, frame, slice, surface };
}

function pressings(door: NonNullable<ReturnType<typeof doorSurface>>, [aft, forward, top, bottom, cells]: Panel, enamel: number) {
  const start = (aft - 0.5) * door.width, end = (forward - 0.5) * door.width;
  const pitch = (end - start) / cells;
  const mid = door.slice((start + end) / 2);
  const height = (mid.max - mid.min) * (bottom - top);
  if (!(height > 0 && pitch > 0)) return [];
  const scale = Math.min(1, pitch / 0.26, height / 0.36);
  const parts: THREE.BufferGeometry[] = [];
  const positions: number[] = [], colors: number[] = [], indices: number[] = [];
  const paint = new THREE.Color();
  const point = (x: number, y: number, z: number) => door.surface(x, lerp(top, bottom, y / height), 0.0025 + z * scale);
  const steps = Math.max(3, Math.ceil(height / 0.07));
  const count = 2 * steps + 6;
  for (let j = 0; j < cells; j++) {
    const x = start + j * pitch;
    const ring = (inset: number, margin: number, radius: number, relief: number, tone: number) => {
      const left = x + inset * scale, right = x + pitch - inset * scale;
      const a = margin * scale, b = height - a, r = radius * scale;
      const add = (u: number, v: number) => {
        point(u, v, relief).toArray(positions, positions.length);
        paint.setHex(tone).toArray(colors, colors.length);
      };
      const first = positions.length / 3;
      add(left + r, a);
      add(right - r, a);
      for (let i = 0; i <= steps; i++) add(right, lerp(a + r, b - r, i / steps));
      add(right - r, b);
      add(left + r, b);
      for (let i = 0; i <= steps; i++) add(left, lerp(b - r, a + r, i / steps));
      if (inset) for (let i = 0; i < count; i++) {
        const p = first + i, q = first + (i + 1) % count;
        indices.push(p - count, q - count, p, q - count, q, p);
      }
      return first;
    };
    ring(0, 0, 0.006, 0.002, 0x465353);
    ring(0.004, 0.009, 0.008, 0.017, enamel);
    ring(0.022, 0.055, 0.034, 0.017, enamel);
    ring(0.035, 0.068, 0.028, 0.005, 0x4e595c);
    const floor = ring(0.05, 0.083, 0.024, 0.005, 0x8b999a);
    for (let i = 0; i < steps + 2; i++) {
      const l = floor + (count - i) % count, r = floor + i + 1;
      indices.push(l, r, r + 1, l, r + 1, floor + count - i - 1);
    }
  }
  const disc = (x: number, y: number, z: number, radius: number, tone: number) => {
    const first = positions.length / 3;
    paint.setHex(tone);
    for (let i = 0; i < 8; i++) {
      const a = Math.PI * i / 4, r = radius * scale;
      point(x + r * Math.cos(a), y + r * Math.sin(a), z).toArray(positions, positions.length);
      paint.toArray(colors, colors.length);
      if (i >= 2) indices.push(first, first + i - 1, first + i);
    }
  };
  for (let j = 0; j < cells; j++) {
    const x = start + (j + 0.5) * pitch;
    for (const s of [-1, 1]) {
      const u = x + s * (pitch / 2 - 0.03 * scale);
      disc(u, 0.028 * scale, 0.021, 0.011, 0x465353);
      disc(u, 0.028 * scale, 0.023, 0.006, 0xbac2c0);
    }
    if (j % 2 === 1 && height > 0.3) {
      disc(x, height * 0.65, 0.009, 0.032, 0xbac2c0);
      disc(x, height * 0.65, 0.012, 0.022, 0x424d54);
    }
  }
  const liner = new THREE.BufferGeometry().setIndex(indices);
  liner.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  liner.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  liner.computeVertexNormals();
  parts.push(liner);
  const barrel = (p: THREE.Vector3, q: THREE.Vector3, radius: number, tint: number) => {
    const axis = q.clone().sub(p);
    const tube = new THREE.CylinderGeometry(radius * scale, radius * scale, axis.length(), 6);
    const rotation = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), axis.normalize());
    const c = p.lerp(q, 0.5);
    parts.push(coloured(tube.applyQuaternion(rotation).translate(c.x, c.y, c.z), tint));
  };
  for (const x of [start + pitch * 0.3, end - pitch * 0.3]) {
    const pin = (dx: number) => point(x + dx * scale, 0.03 * scale, 0.024);
    barrel(pin(-0.058), pin(0.058), 0.011, 0x475359);
    for (const s of [-1, 1]) barrel(pin(0.009 * s), pin(0.046 * s), 0.017, 0xbac2c0);
  }
  const run = (x: number) => point(x, height - 0.032 * scale, 0.025);
  const route = Array.from({ length: cells * 4 + 1 }, (_, i) => run(lerp(start + 0.03 * scale, end - 0.03 * scale, i / (cells * 4))));
  parts.push(coloured(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(route), cells * 4, 0.008 * scale, 5), 0x242e32));
  for (let j = 0; j <= cells; j++) {
    const cap = j === 0 || j === cells;
    const x = start + j * pitch + (j === 0 ? 0.04 : j === cells ? -0.04 : 0) * scale;
    barrel(run(x - 0.013 * scale), run(x + 0.013 * scale), 0.013, cap ? 0xb18853 : 0xbac2c0);
  }
  if (cells > 1 && height > 0.3) {
    const points = Array.from({ length: 15 }, (_, i) => {
      const t = i / 14;
      const x = start + pitch * (0.3 + 0.7 * THREE.MathUtils.smoothstep(t, 0.07, 0.93));
      return point(x, lerp(0.035 * scale, height - 0.035 * scale, t), 0.028 + Math.sin(Math.PI * t) * 0.007);
    });
    const cable = new THREE.CatmullRomCurve3(points);
    parts.push(coloured(new THREE.TubeGeometry(cable, 16, 0.009 * scale, 6), 0x283339));
    for (const t of [0.07, 0.48, 0.91]) barrel(cable.getPoint(t), cable.getPoint(t + 0.045), 0.013, t === 0.48 ? 0xbac2c0 : 0xb18853);
  }
  for (const part of parts) {
    if (!part.attributes.position.array.every(Number.isFinite)) return [];
    part.deleteAttribute('uv');
  }
  return parts;
}

export function fitGearDoorLiners(model: THREE.Group, id: string) {
  const liners: { lod: THREE.LOD; clearAt: number }[] = [];
  const enamel = id === 'su27' || id === 'su57' ? 0xacc4b9 : 0xd3d6ce;
  for (const { doors, clearAt, panels } of FITS[id] ?? []) {
    for (const name of doors) {
      const door = model.getObjectByName(name);
      if (!(door instanceof THREE.Mesh) || !/^pivot:gear.*door/i.test(door.parent?.name ?? '')) continue;
      const surface = doorSurface(door);
      if (!surface) continue;
      const parts = panels.flatMap(p => pressings(surface, p, enamel));
      if (!parts.length) continue;
      const mesh = hardware(parts, 'gear:liner', 0.27, 0.49);
      const lod = new THREE.LOD();
      lod.addLevel(mesh).addLevel(new THREE.Group(), 45, 0.12);
      lod.applyMatrix4(surface.frame);
      door.attach(lod);
      liners.push({ lod, clearAt });
    }
  }
  return (position: number) => {
    for (const { lod, clearAt } of liners) lod.visible = position >= clearAt;
  };
}
