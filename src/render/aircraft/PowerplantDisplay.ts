import * as THREE from 'three';
import type { AircraftData } from '../../sim/data/schema';
import { coloured, hardware } from './AirframeHardware';

const shadow = 0x232c35, gunmetal = 0x465360, steel = 0x788896, silver = 0xd8dedc;
const nickel = 0xb9ad99, titanium = 0x8e8274, bronze = 0x73513f, copper = 0xc67d51, brass = 0xe3b369;
const teal = 0x419f9e, petrol = 0x296665, tau = Math.PI * 2;

interface Style {
  front: [x: number, z: number];
  aft: [x: number, z: number];
  inset?: number;
  radius: number;
  blades: number;
  accent: number;
}

const f35: Style = { front: [-6.1, -0.04], aft: [-12.9, 0.025], radius: 0.73, blades: 18, accent: teal };
const styles: Record<string, Style> = {
  f16c: { front: [-0.15, 0], aft: [-4.32, 0], radius: 0.5, blades: 15, accent: copper },
  f22a: { front: [-8.62, -0.165], aft: [-15.36, -0.245], inset: -0.035, radius: 0.56, blades: 20, accent: steel },
  f35a: f35,
  f35b: f35,
  j20: { front: [-11, 0.095], aft: [-18.36, 0.073], radius: 0.6, blades: 19, accent: brass },
  su27: { front: [-11.64, 0.032], aft: [-18.72, 0.079], inset: 0.088, radius: 0.46, blades: 16, accent: petrol },
  su57: { front: [-11.7, -0.465], aft: [-17.78, -0.754], inset: 0.126, radius: 0.49, blades: 17, accent: copper },
};

type Parts = THREE.BufferGeometry[];
type Profile = [depth: number, radius: number, color: number][];

function turned(parts: Parts, profile: Profile, opening = 0) {
  const points = profile.map(([d, r]) => new THREE.Vector2(r, -d)).reverse();
  const g = new THREE.LatheGeometry(points, opening ? 20 : 32, opening, tau - 2 * opening);
  const tint = profile.map(([, , hex]) => new THREE.Color(hex)).reverse();
  const rgb = new Float32Array(g.attributes.position.count * 3);
  for (let i = 0; i < rgb.length / 3; i++) tint[i % tint.length].toArray(rgb, i * 3);
  g.setAttribute('color', new THREE.BufferAttribute(rgb, 3));
  parts.push(g.rotateZ(-Math.PI / 2).rotateX(Math.PI));
}

function band(parts: Parts, d: number, r: number, width: number, color: number, opening = 0) {
  const a = d - width * 0.5, b = d + width * 0.5;
  turned(parts, [[a, r - 0.06, gunmetal], [a + 0.014, r, color], [b - 0.014, r, color], [b, r - 0.06, shadow]], opening);
}

function polar(d: number, r: number, angle: number) {
  return new THREE.Vector3(-d, r * Math.sin(angle), -r * Math.cos(angle));
}

function vanes(parts: Parts, d: number, root: number, tip: number, count: number, sweep: number, color: number, rows = 4) {
  const positions: number[] = [], rgb: number[] = [], indices: number[] = [];
  const light = new THREE.Color(color), tint = new THREE.Color(), pitch = tau / count;
  for (let i = 0; i < count; i++) {
    const base = positions.length / 3;
    for (let j = 0; j <= rows; j++) {
      const t = j / rows;
      for (let k = 0; k <= 2; k++) {
        const edge = k - 1;
        const arc = pitch * (i + sweep * (t * t - 0.23 * t) + edge * (0.45 - 0.09 * t));
        const depth = d + 0.09 * edge * (1 - 0.55 * t) + 0.07 * t * t - 0.035 * (1 - edge * edge);
        polar(depth, root + (tip - root) * t, arc).toArray(positions, positions.length);
        tint.copy(light).multiplyScalar((0.35 + t * 0.65) * [1.4, 0.85, 0.42][k]).toArray(rgb, rgb.length);
        if (k && j) {
          const n = base + j * 3 + k;
          indices.push(n - 4, n - 1, n - 3, n - 1, n, n - 3);
        }
      }
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(rgb, 3));
  g.setIndex(indices);
  g.computeVertexNormals();
  parts.push(g);
}

function face(parts: Parts, count: number) {
  parts.push(coloured(new THREE.CircleGeometry(0.92, 32).rotateY(Math.PI / 2).translate(-0.56, 0, 0), shadow));
  vanes(parts, 0.26, 0.22, 0.875, count, 1.22, silver, 6);
  turned(parts, [
    [0.005, 0.004, silver], [0.025, 0.085, silver], [0.11, 0.185, nickel], [0.22, 0.24, steel],
    [0.26, 0.245, shadow], [0.29, 0.26, brass], [0.4, 0.265, bronze], [0.58, 0.265, shadow],
  ]);
}

function casing(parts: Parts, accent: number, paired: boolean) {
  turned(parts, [
    [0.55, 0.89, shadow], [0.07, 0.89, steel], [0.01, 0.915, silver], [0.01, 0.958, silver],
    [0.055, 0.985, nickel], [0.24, 0.99, steel], [0.42, 0.985, gunmetal], [0.92, 0.95, steel],
    [1.31, 0.94, gunmetal], [1.31, 0.78, shadow],
  ]);
  band(parts, 0.34, 1.015, 0.12, accent);
  band(parts, 1.25, 0.978, 0.11, silver);
  for (let i = 0; i < 16; i++) {
    const tab = new THREE.BoxGeometry(0.19, 0.07, 0.036).rotateY(0.07).translate(-0.72, 0, -0.969);
    parts.push(coloured(tab.rotateX(tau * i / 16), i % 4 ? steel : nickel));
  }
  const opening = paired ? 1.24 : 1.4;
  turned(parts, [
    [1.29, 0.936, gunmetal], [1.78, 0.925, nickel], [3.48, 0.832, titanium], [4.58, 0.79, gunmetal],
  ], opening);
  band(parts, 2.46, 0.925, 0.12, steel, opening);
  band(parts, 3.95, 0.846, 0.08, nickel, opening);
  for (const sign of [-1, 1]) {
    const rail = new THREE.BoxGeometry(3.3, 0.046, 0.076).rotateY(0.045).translate(-2.93, 0, -0.863);
    parts.push(coloured(rail.rotateX(sign * opening), brass));
  }
  turned(parts, [
    [4.54, 0.4, shadow], [4.54, 0.79, steel], [4.63, 0.825, nickel], [5.2, 0.86, titanium],
    [5.85, 0.85, nickel], [6.4, 0.82, gunmetal], [6.52, 0.77, shadow], [6.76, 0.808, bronze],
    [7.16, 0.86, nickel], [7.63, 0.89, titanium], [7.96, 0.9, steel], [8.08, 0.92, gunmetal],
    [8.72, 0.902, steel], [9.52, 0.824, titanium], [9.95, 0.78, bronze], [10, 0.765, nickel],
    [10, 0.68, nickel], [9.91, 0.65, gunmetal], [9.51, 0.66, shadow],
  ]);
  for (const [d, r, width, c] of [
    [4.61, 0.857, 0.14, silver], [5.98, 0.89, 0.08, copper], [6.32, 0.874, 0.13, steel],
    [6.67, 0.837, 0.1, brass], [7.63, 0.93, 0.18, accent], [8.1, 0.966, 0.1, silver],
    [8.72, 0.955, 0.12, nickel], [9.56, 0.866, 0.105, steel],
  ]) band(parts, d, r, width, c);
  if (paired) {
    band(parts, 9.0, 0.908, 0.065, gunmetal);
    band(parts, 9.27, 0.88, 0.065, nickel);
  }
  for (let i = 0; i < 24; i++) {
    const flute = new THREE.BoxGeometry(0.57, 0.07, 0.045).rotateY(0.028).translate(-8.41, 0, -0.92);
    parts.push(coloured(flute.rotateX(tau * i / 24), i % 3 ? steel : nickel));
  }
}

function rotorSlices(parts: Parts, count: number) {
  face(parts, count);
  turned(parts, [
    [0.55, 0.38, gunmetal], [1.34, 0.335, titanium], [2.38, 0.36, bronze], [3.48, 0.41, copper],
    [4.18, 0.44, bronze], [4.64, 0.45, gunmetal],
  ]);
  for (let i = 0; i < 5; i++) {
    const d = 1.61 + i * 0.64;
    const hub = 0.325 + i * 0.029;
    band(parts, d, hub + 0.045, 0.32, i % 2 ? steel : nickel);
    vanes(parts, d, hub, 0.86 - i * 0.042, count + i, i % 2 ? -0.7 : 0.86, i % 2 ? brass : silver);
  }
  band(parts, 2.25, 0.839, 0.092, copper);
  band(parts, 3.53, 0.755, 0.076, silver);
  parts.push(coloured(new THREE.CircleGeometry(0.69, 32).rotateY(-Math.PI / 2).translate(-9.5, 0, 0), shadow));
  vanes(parts, 9.71, 0.16, 0.655, count + 2, -0.9, nickel);
  turned(parts, [[9.5, 0.24, steel], [9.84, 0.21, bronze], [9.96, 0.11, titanium], [9.97, 0.004, nickel]]);
}

function pipe(parts: Parts, color: number, radius: number, path: [number, number, number][]) {
  const curve = new THREE.CatmullRomCurve3(path.map(([d, r, a]) => polar(d, r, a)));
  parts.push(coloured(new THREE.TubeGeometry(curve, path.length * 3, radius, 6), color));
}

function trim(parts: Parts, accent: number, side: number) {
  for (const s of [-1, 1]) {
    for (let i = 0; i < 3; i++) {
      const a = 1.54 + i * 0.09;
      pipe(parts, [teal, copper, silver][i], i === 0 ? 0.039 : 0.026, [
        [0.72, 0.92, s * (a - 0.34)], [0.94, 1.037, s * (a - 0.34)], [1.7, 1.018, s * a],
        [2.4, 0.99, s * a], [3.88, 0.934, s * a], [4.56, 0.964, s * (a - 0.21)],
        [4.98, 0.978, s * (a - 0.74)], [5.61, 0.978, s * (a - 0.76)], [5.83, 0.79, s * (a - 0.76)],
      ]);
    }
    for (const [d, r, a, length] of [[0.82, 0.987, 1.29, 0.24], [1.98, 0.986, 1.63, 0.085],
      [3.54, 0.936, 1.63, 0.085], [5.74, 0.9, 0.87, 0.23]]) {
      const clip = new THREE.BoxGeometry(length, 0.3, 0.17).translate(-d, 0, -r);
      const inlay = new THREE.BoxGeometry(0.045, 0.27, 0.023).translate(-d, 0, -r - 0.09);
      parts.push(coloured(clip.rotateX(s * a), gunmetal), coloured(inlay.rotateX(s * a), brass));
    }
    const angle = s * 0.82;
    const pod = new THREE.CylinderGeometry(0.105, 0.118, 0.94, 12).rotateZ(Math.PI / 2);
    parts.push(coloured(pod.translate(-7.03, 0, -0.89).rotateX(angle), s === side ? copper : steel));
    for (const d of [6.73, 7.33]) {
      const hoop = new THREE.CylinderGeometry(0.13, 0.13, 0.068, 12).rotateZ(Math.PI / 2);
      parts.push(coloured(hoop.translate(-d, 0, -0.89).rotateX(angle), nickel));
    }
    pipe(parts, s === side ? teal : copper, 0.044, [
      [5.43, 0.967, s * 0.18], [5.86, 0.97, s * 0.18], [6.23, 0.974, s * 0.51],
      [6.56, 0.89, angle], [7.5, 0.89, angle], [7.8, 1, s * 0.47], [8.04, 0.87, s * 0.44],
    ]);
  }
  const plate = (d: number, r: number, l: number, w: number, h: number, color: number) =>
    parts.push(coloured(new THREE.BoxGeometry(l, w, h).translate(-d, 0, -r), color));
  plate(5.32, 0.85, 1.05, 0.68, 0.16, gunmetal);
  plate(5.28, 0.955, 0.88, 0.54, 0.095, nickel);
  plate(5.01, 1.013, 0.22, 0.44, 0.036, accent);
  for (let i = 0; i < 5; i++) plate(5.22 + i * 0.102, 1.016, 0.046, 0.38, 0.036, steel);
}

function verticalFan(shell: Parts, fans: Parts) {
  face(fans, 21);
  turned(shell, [
    [0.57, 0.89, shadow], [0.057, 0.89, petrol], [0, 0.92, silver], [0, 0.975, nickel],
    [0.05, 1, titanium], [0.68, 0.99, gunmetal], [1.67, 0.83, steel], [2.08, 0.75, titanium],
    [2.08, 0.01, gunmetal],
  ]);
  band(shell, 0.25, 1.03, 0.135, teal);
  band(shell, 0.64, 1.02, 0.074, silver);
  band(shell, 1.64, 0.88, 0.1, brass);
}

export function buildPowerplantDisplay(data: AircraftData): THREE.Group {
  const group = new THREE.Group();
  group.name = 'powerplant:display';
  const style = styles[data.id];
  if (!style) return group;
  const shell: Parts = [], fans: Parts = [], accents: Parts = [];
  const { front, aft, radius, inset = 0 } = style;
  for (const { pos_m: [, y] } of data.propulsion.engines) {
    const nose = new THREE.Vector3(front[0], y - Math.sign(y) * inset, front[1]);
    const axis = nose.clone().sub(new THREE.Vector3(aft[0], y, aft[1]));
    const orientation = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(1, 0, 0), axis.clone().normalize());
    const mount = new THREE.Matrix4().compose(nose, orientation, new THREE.Vector3(axis.length() / 10, radius, radius));
    const body: Parts = [], rotors: Parts = [], details: Parts = [];
    casing(body, style.accent, data.propulsion.engines.length > 1);
    rotorSlices(rotors, style.blades);
    trim(details, style.accent, Math.sign(y) || 1);
    for (const g of body) shell.push(g.applyMatrix4(mount));
    for (const g of rotors) fans.push(g.applyMatrix4(mount));
    for (const g of details) accents.push(g.applyMatrix4(mount));
  }
  const lift = data.propulsion.stovl?.liftFan_m;
  if (lift) {
    const housing: Parts = [], wheel: Parts = [];
    verticalFan(housing, wheel);
    const place = (g: THREE.BufferGeometry) => g.rotateY(Math.PI / 2).scale(0.65, 0.65, 0.7).translate(lift[0], lift[1], -0.96);
    shell.push(...housing.map(place));
    fans.push(...wheel.map(place));
  }
  function batch(parts: Parts, name: string, metalness: number, roughness: number, fill: number) {
    for (const part of parts) part.deleteAttribute('uv');
    const mesh = hardware(parts, `powerplant:${name}`, metalness, roughness);
    mesh.material.side = THREE.DoubleSide;
    mesh.material.emissive.setHex(fill);
    group.add(mesh);
  }
  batch(shell, 'casing', 0.48, 0.42, 0x201e1c);
  batch(fans, 'rotors', 0.52, 0.31, 0x22272b);
  batch(accents, 'trim', 0.29, 0.45, 0x1a1e1e);
  return group;
}
