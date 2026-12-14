import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import { markOwned } from '../dispose';
import { TEXTURE_QUALITY } from '../textureQuality';
import { coloured, hardware } from './AirframeHardware';

export type Parts = THREE.BufferGeometry[];
export const rubber = 0x14181b, black = 0x090c0f, enamel = 0x333a40, rim = 0x505961, key = 0x626a70, metal = 0x969da1;

export function canvasTexture(w: number, h: number, draw?: (g: CanvasRenderingContext2D) => void) {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const g = c.getContext('2d')!;
  draw?.(g);
  const texture = markOwned(new THREE.CanvasTexture(c));
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = TEXTURE_QUALITY.anisotropy;
  return { texture, g };
}

export function add(parts: Parts, shape: THREE.BufferGeometry, color: number, x: number, y: number, z: number) {
  const g = shape.index ? shape.toNonIndexed() : shape;
  parts.push(coloured(g.translate(x, y, z), color));
}

export function plate(parts: Parts, x: number, y: number, z: number, w: number, h: number, d: number, color: number, bevel = 0) {
  add(parts, bevel ? new RoundedBoxGeometry(w, h, d, 1, bevel) : new THREE.BoxGeometry(w, h, d), color, x, y, z);
}

export function disc(parts: Parts, x: number, y: number, z: number, r: number, h: number, color: number, sides = 16) {
  add(parts, new THREE.CylinderGeometry(r * 0.93, r, h, sides).rotateX(Math.PI / 2), color, x, y, z);
}

export function cable(parts: Parts, color: number, r: number, points: [number, number, number][]) {
  const path = new THREE.CatmullRomCurve3(points.map(p => new THREE.Vector3(...p)));
  add(parts, new THREE.TubeGeometry(path, points.length * 3, r, 6), color, 0, 0, 0);
}

export function section(points: [number, number][], depth: number, bevel: number) {
  const shape = new THREE.Shape(points.map(p => new THREE.Vector2(...p)));
  return new THREE.ExtrudeGeometry(shape, { depth, bevelSize: bevel, bevelThickness: bevel, bevelSegments: 1 })
    .applyMatrix4(new THREE.Matrix4().makeBasis(new THREE.Vector3(0, 1, 0), new THREE.Vector3(0, 0, 1), new THREE.Vector3(1, 0, 0)));
}

function screw(parts: Parts, x: number, y: number, z: number) {
  disc(parts, x, y, z, 0.0041, 0.0016, black);
  disc(parts, x, y, z + 0.001, 0.0033, 0.0015, metal, 8);
  add(parts, new THREE.BoxGeometry(0.0046, 0.001, 0.0006).rotateZ(46 * x + y), rubber, x, y, z + 0.0019);
}

function knob(parts: Parts, x: number, y: number, angle: number) {
  disc(parts, x, y, 0.004, 0.021, 0.006, rubber, 28);
  disc(parts, x, y, 0.009, 0.016, 0.009, rim, 20);
  disc(parts, x, y, 0.018, 0.0135, 0.017, black, 24);
  for (let i = 0; i < 16; i++) {
    const a = i * Math.PI / 8;
    const cs = Math.cos(a), sn = Math.sin(a);
    plate(parts, x + cs * 0.013, y + sn * 0.013, 0.017, 0.0027, 0.0027, 0.015, enamel);
    if (i >= 10 && i <= 14) continue;
    add(parts, new THREE.BoxGeometry(0.0045, 0.0013, 0.001).rotateZ(a), metal, x + cs * 0.023, y + sn * 0.023, 0.004);
  }
  disc(parts, x, y, 0.026, 0.011, 0.003, enamel, 24);
  add(parts, new THREE.BoxGeometry(0.009, 0.002, 0.001).rotateZ(angle), 0xe1e1ce, x + Math.cos(angle) * 0.006, y + Math.sin(angle) * 0.006, 0.028);
}

function displayFrame(parts: Parts, x: number, width: number, height: number, panoramic: boolean) {
  const halfX = width / 2, halfY = height / 2;
  const strip = 0.018;
  for (const s of [-1, 1]) {
    const edgeX = x + s * (halfX + 0.011), edgeY = s * (halfY + 0.011);
    plate(parts, x, edgeY, 0.003, width + 0.044, strip, 0.01, enamel, 0.002);
    plate(parts, edgeX, 0, 0.003, strip, height + 0.005, 0.01, enamel, 0.002);
    plate(parts, x, s * (halfY + 0.002), 0.004, width, 0.004, 0.008, black);
    plate(parts, x + s * (halfX + 0.002), 0, 0.004, 0.004, height, 0.008, black);
    for (const sy of [-1, 1]) screw(parts, edgeX, edgeY * sy, 0.009);
    const n = panoramic ? 10 : 5;
    for (let i = 0; i < n; i++) {
      const k = (i + 0.5) / n - 0.5;
      const xx = x + k * width;
      plate(parts, xx, edgeY, 0.009, 0.023, 0.014, 0.005, black);
      plate(parts, xx, edgeY, 0.013, 0.02, 0.0115, 0.007, i === 0 ? rim : key, 0.002);
      plate(parts, xx, edgeY, 0.0168, i % 5 === 2 ? 0.008 : 0.004, 0.0017, 0.0008, 0xc6ccc5);
    }
    for (let i = 0; i < 5; i++) {
      const y = (i - 2) * height / 5;
      plate(parts, edgeX, y, 0.009, 0.014, 0.023, 0.005, black);
      plate(parts, edgeX, y, 0.013, 0.0115, 0.02, 0.007, key, 0.002);
      plate(parts, edgeX, y, 0.0168, 0.0017, 0.005, 0.0008, 0xd0d1c8);
    }
  }
}

interface Layout { page: number; gap: number; drop: number; panoramic?: boolean }

export function buildInstrumentFrame(layout: Layout, facePilot: THREE.Matrix4, lean: number): THREE.Mesh {
  const parts: Parts = [];
  const { page, gap, drop, panoramic } = layout;
  const up = (z: number) => (drop - z) / Math.cos(lean);
  if (panoramic) displayFrame(parts, 0, 2 * (page + gap), page, true);
  for (const sign of [-1, 1]) {
    if (!panoramic) displayFrame(parts, sign * (page / 2 + gap), page, page, false);
    const y = up(0.234);
    knob(parts, sign * 0.123, y, sign * 0.87 + 1.5);
    knob(parts, sign * 0.186, y, sign * 1.33 + 2);
    for (const side of [-1, 1]) {
      plate(parts, sign * 0.29, up(0.225) + side * 0.018, 0.003, 0.13, 0.006, 0.008, rubber, 0.002);
      plate(parts, sign * 0.29 + side * 0.063, up(0.225), 0.003, 0.006, 0.032, 0.008, rubber);
      screw(parts, sign * 0.09, up(0.235) + side * 0.035, 0.004);
    }
    for (let i = 0; i < 6; i++) plate(parts, sign * 0.373, up(0.31 + i * 0.011), 0.003, 0.049, 0.005, 0.006, rubber, 0.0015);
    for (const z of [0.275, 0.403, 0.514, 0.579]) screw(parts, sign * 0.386, up(z), 0.004);
    plate(parts, sign * 0.192, up(0.55), 0.002, 0.22, 0.042, 0.007, rubber, 0.003);
    for (let i = 0; i < 6; i++) {
      const x = sign * (0.11 + i * 0.032);
      disc(parts, x, up(0.55), 0.008, 0.0091, 0.007, rim, 6);
      add(parts, new THREE.CylinderGeometry(0.0026, 0.0033, 0.02, 8).rotateX(1.1), metal, x, up(0.55) + 0.004, 0.019);
      disc(parts, x, up(0.55) + 0.009, 0.028, 0.004, 0.007, i === 0 ? 0xab632f : key);
    }
  }
  const dialX = panoramic ? 0.293 : 0;
  const dialY = panoramic ? 0 : up(0.452);
  for (const [r, size, color] of [[0.037, 0.0046, rubber], [0.034, 0.0013, metal]]) {
    add(parts, new THREE.TorusGeometry(r, size, 6, 40), color, dialX, dialY, 0.005);
  }
  const panel = hardware(parts, 'cockpit:instrument-hardware', 0.22, 0.57);
  panel.geometry.applyMatrix4(facePilot).rotateY(lean);
  return panel;
}

export function buildGrip(side: boolean, facePilot: THREE.Matrix4): THREE.Mesh {
  const parts: Parts = [];
  if (side) {
    plate(parts, 0, -0.07, 0, 0.026, 0.1, 0.026, black, 0.01);
    add(parts, new RoundedBoxGeometry(0.04, 0.06, 0.045, 2, 0.016), black, 0, 0, -0.005);
  } else {
    add(parts, new THREE.CylinderGeometry(0.016, 0.012, 0.42, 10), rim, 0, -0.25, 0);
    add(parts, new RoundedBoxGeometry(0.045, 0.1, 0.05, 2, 0.018), black, 0, -0.01, -0.005);
  }
  const z = side ? 0.024 : 0.027;
  plate(parts, 0, 0.005, z, 0.046, 0.046, 0.018, enamel, 0.008);
  disc(parts, -0.008, 0.011, z + 0.011, 0.01, 0.008, black, 8);
  disc(parts, -0.008, 0.011, z + 0.017, 0.0085, 0.006, rim, 8);
  plate(parts, -0.008, 0.011, z + 0.021, 0.013, 0.002, 0.002, key);
  plate(parts, -0.008, 0.011, z + 0.021, 0.002, 0.013, 0.002, key);
  disc(parts, 0.011, 0.014, z + 0.01, 0.0054, 0.007, 0x9f5722);
  disc(parts, 0.01, -0.003, z + 0.01, 0.006, 0.007, black);
  for (let i = 0; i < 3; i++) plate(parts, 0, -0.025 - i * 0.007, z - 0.005, 0.031, 0.004, 0.006, rubber, 0.001);
  const grip = hardware(parts, 'cockpit:trim-hat', 0.09, 0.52);
  grip.castShadow = true;
  grip.geometry.applyMatrix4(facePilot);
  grip.position.z = side ? -0.12 : -0.46;
  return grip;
}

export function buildTubTrim(facePilot: THREE.Matrix4): THREE.Mesh {
  const parts: Parts = [];
  plate(parts, 0, -0.125, -0.596, 0.746, 0.016, 0.019, enamel, 0.005);
  plate(parts, 0, -0.131, -0.585, 0.718, 0.002, 0.003, rim);
  plate(parts, 0, -0.112, -0.6, 0.154, 0.032, 0.025, rubber, 0.004);
  for (let i = -7; i <= 7; i++) {
    plate(parts, i * 0.0065, -0.11, -0.586, 0.003, 0.016, 0.003, enamel);
  }
  for (const s of [-1, 1]) {
    screw(parts, s * 0.065, -0.111, -0.587);
    const shield = new THREE.Matrix4().makeRotationX(0.079).setPosition(s * 0.224, -0.091, -0.878);
    const vent: Parts = [];
    plate(vent, 0, 0, 0, 0.206, 0.015, 0.33, rubber);
    plate(vent, 0, 0.009, 0.052, 0.169, 0.004, 0.144, black);
    for (let i = 0; i < 10; ++i) plate(vent, 0, 0.012, i * 0.014 - 0.011, 0.16, 0.005, 0.005, enamel);
    for (const x of [-0.089, 0.089]) {
      for (const z of [-0.147, 0.147]) add(vent, new THREE.CylinderGeometry(0.004, 0.005, 0.006, 8), rim, x, 0.008, z);
    }
    for (const part of vent) parts.push(part.applyMatrix4(shield));
    plate(parts, s * 0.079, -0.07, -0.591, 0.016, 0.048, 0.023, enamel, 0.003);
    for (const y of [-0.055, -0.08]) screw(parts, s * 0.079, y, -0.579);
    plate(parts, s * 0.204, -0.153, -0.619, 0.208, 0.034, 0.027, rubber, 0.004);
    for (let i = 0; i < 3; i++) {
      plate(parts, s * 0.204, -0.144 - i * 0.008, -0.603 - i * 0.004, 0.164, 0.003, 0.012, enamel);
    }
    for (const x of [0.11, 0.298]) screw(parts, s * x, -0.153, -0.605);
    for (const z of [0.12, 0.21, 0.3, 0.39, 0.48, 0.57, 0.63]) {
      add(parts, new THREE.CylinderGeometry(0.005, 0.0058, 0.003, 8), rim, s * 0.44, -0.263, -z);
    }
    plate(parts, s * 0.421, -0.276, -0.34, 0.01, 0.025, 0.71, rim, 0.002);
    plate(parts, s * 0.43, -0.294, -0.34, 0.023, 0.014, 0.71, rubber, 0.004);
    plate(parts, s * 0.343, -0.765, -0.771, 0.115, 0.275, 0.04, enamel, 0.01);
    for (let i = 0; i < 8; i++) {
      plate(parts, s * 0.343, -0.676 - i * 0.014, -0.748, 0.078, 0.006, 0.009, black);
    }
    for (const y of [-0.647, -0.851]) screw(parts, s * 0.343, y, -0.75);
    for (const x of [0.087, 0.21]) plate(parts, s * x, -0.772, -0.765, 0.018, 0.268, 0.035, rim, 0.004);
  }
  plate(parts, 0, -0.774, -0.768, 0.084, 0.299, 0.063, enamel, 0.01);
  const trim = hardware(parts, 'cockpit:coaming-and-rails', 0.2, 0.67);
  trim.geometry.applyMatrix4(facePilot);
  return trim;
}

export function buildPedal(facePilot: THREE.Matrix4): THREE.Mesh {
  const parts: Parts = [];
  plate(parts, 0, 0, -0.031, 0.079, 0.042, 0.086, black, 0.008);
  plate(parts, 0, 0, 0.006, 0.133, 0.171, 0.016, rim, 0.006);
  plate(parts, 0, 0.004, 0.014, 0.115, 0.139, 0.01, rubber, 0.004);
  for (let i = -3; i <= 3; i++) plate(parts, 0, 0.005 + i * 0.018, 0.02, 0.095, 0.006, 0.006, key, 0.002);
  for (const s of [-1, 1]) {
    plate(parts, s * 0.064, 0, 0.014, 0.008, 0.165, 0.03, key, 0.003);
    for (const y of [-0.073, 0.076]) screw(parts, s * 0.048, y, 0.015);
  }
  plate(parts, 0, -0.084, 0.023, 0.138, 0.012, 0.051, enamel, 0.004);
  const pedal = hardware(parts, 'cockpit:pedal', 0.36, 0.61);
  pedal.geometry.applyMatrix4(facePilot);
  return pedal;
}
