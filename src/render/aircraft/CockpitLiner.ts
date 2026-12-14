import * as THREE from 'three';
import { hardware } from './AirframeHardware';
import { add, black, cable, disc, enamel, key, metal, plate, rim, rubber, section, type Parts } from './CockpitHardware';
import type { TUB } from './CockpitShell';

function profile(points: [number, number][], width: number) {
  const shape = new THREE.Shape(points.map(([x, z]) => new THREE.Vector2(x, -z)));
  return new THREE.ExtrudeGeometry(shape, { depth: width, bevelSize: 0.004, bevelThickness: 0.004, bevelSegments: 1 })
    .rotateX(-Math.PI / 2).translate(0, -width / 2, 0);
}

function deck(parts: Parts, side: number) {
  const y = side * 0.216;
  plate(parts, -0.677, y, 0.247, 0.344, 0.398, 0.012, black);
  plate(parts, -0.68, y, 0.236, 0.322, 0.378, 0.02, enamel, 0.008);
  plate(parts, -0.699, y, 0.211, 0.234, 0.205, 0.049, rubber, 0.014);
  plate(parts, -0.699, y, 0.186, 0.192, 0.164, 0.008, rim);
  for (let i = -5; i <= 5; i++) plate(parts, -0.699 + i * 0.016, y, 0.181, 0.011, 0.144, 0.005, black);
  for (const x of [-0.821, -0.539]) {
    for (const dy of [-0.165, 0.165]) disc(parts, x, y + dy, 0.225, 0.006, 0.005, key, 6);
  }
  for (const [i, color] of [black, 0x806347, rim].entries()) {
    const inner = side * (0.158 + i * 0.021), outer = side * (0.328 + i * 0.018);
    cable(parts, color, 0.007, [
      [-0.621, inner, 0.214], [-0.566, inner, 0.181], [-0.537, outer, 0.19],
      [-0.459, outer, 0.212], [-0.419, outer, 0.313], [-0.464, outer, 0.383],
    ]);
  }
  plate(parts, -0.568, side * 0.18, 0.179, 0.019, 0.067, 0.022, rubber);
  plate(parts, -0.445, side * 0.346, 0.376, 0.019, 0.078, 0.042, rim);
}

function sidewall(parts: Parts, side: number, paint: number) {
  const y = side * 0.44;
  plate(parts, -0.022, y, 0.38, 1.597, 0.044, 0.173, rubber, 0.008);
  plate(parts, -0.022, side * 0.465, 0.301, 1.699, 0.034, 0.031, enamel, 0.006);
  for (const x of [-0.392, -0.139, 0.114, 0.367, 0.62]) {
    plate(parts, x, side * 0.417, 0.387, 0.232, 0.013, 0.128, paint);
    plate(parts, x, side * 0.409, 0.374, 0.19, 0.006, 0.076, enamel);
    plate(parts, x, side * 0.405, 0.374, 0.173, 0.005, 0.055, rubber);
    plate(parts, x, side * 0.41, 0.335, 0.025, 0.023, 0.08, rim);
    if (x < 0) disc(parts, x, y, 0.262, 0.005, 0.003, key, 8);
  }
  for (const [i, color] of [black, rim, 0x996338].entries()) {
    const z = 0.415 + i * 0.012;
    cable(parts, color, 0.005, [[-0.493, y, z], [-0.359, side * 0.403, z],
      [0.107, side * 0.403, z + 0.007], [0.584, side * 0.403, z], [0.716, y, z]]);
  }
  for (const x of [-0.32, -0.05, 0.22, 0.49]) plate(parts, x, side * 0.403, 0.43, 0.014, 0.025, 0.044, rubber);
  const outside = side * 0.48;
  plate(parts, -0.051, outside, 0.531, 1.656, 0.009, 0.397, rubber);
  for (const x of [-0.669, -0.257, 0.155, 0.567]) {
    add(parts, profile([[-0.2, -0.18], [0.2, -0.18], [0.2, 0.142], [0.164, 0.18],
      [-0.164, 0.18], [-0.2, 0.142]], 0.01), enamel, x, outside, 0.534);
    for (const dx of [-0.174, 0.174]) {
      add(parts, new THREE.CylinderGeometry(0.006, 0.006, 0.005, 6), key, x + dx, side * 0.49, 0.379);
    }
    plate(parts, x, side * 0.49, 0.676, 0.247, 0.009, 0.015, rim);
  }
  plate(parts, -0.049, side * 0.48, 0.745, 1.68, 0.015, 0.021, rim);
}

function footwell(parts: Parts, side: number) {
  const y = side * 0.15;
  plate(parts, 0.487, y, 0.915, 0.525, 0.187, 0.011, rim);
  plate(parts, 0.49, y, 0.907, 0.49, 0.165, 0.012, rubber);
  for (let i = -6; i <= 6; i++) plate(parts, 0.49 + i * 0.035, y, 0.9, 0.016, 0.15, 0.005, enamel);
  for (const x of [0.282, 0.697]) {
    for (const dy of [-0.068, 0.068]) disc(parts, x, y + dy, 0.897, 0.004, 0.003, metal, 6);
  }
  plate(parts, 0.28, side * 0.305, 0.737, 0.795, 0.091, 0.356, rubber, 0.016);
  add(parts, profile([[0.531, 0.477], [0.675, 0.572], [0.675, 0.617], [0.531, 0.617]], 0.15), enamel, 0, side * 0.336, 0);
  plate(parts, 0.407, side * 0.257, 0.725, 0.478, 0.014, 0.262, enamel);
  for (let i = 0; i < 7; i++) plate(parts, 0.402 + i * 0.032, side * 0.249, 0.718, 0.017, 0.009, 0.145, black);
}

export function buildLiner({ aft, fwd, halfWidth, floor }: typeof TUB, panel: THREE.Color, sideStick: boolean) {
  const parts: Parts = [];
  const paint = panel.clone().lerp(new THREE.Color(enamel), 0.38).getHex();
  const width = halfWidth + 0.016, base = floor + 0.006;
  const outer: [number, number][] = [[-width, 0.299], [-width, 0.747], [-0.36, base],
    [0.36, base], [width, 0.747], [width, 0.299]];
  add(parts, section([...outer, [halfWidth, 0.299], [halfWidth, 0.742], [0.35, floor - 0.008],
    [-0.35, floor - 0.008], [-halfWidth, 0.742], [-halfWidth, 0.299]], aft + fwd, 0.003), 0x20262c, -aft, 0, 0);
  for (const x of [-aft - 0.008, fwd - 0.008]) add(parts, section(outer, 0.026, 0.002), enamel, x, 0, 0);
  add(parts, profile([[0.67, 0.158], [1.081, 0.158], [1.081, 0.273], [0.81, 0.522],
    [0.805, 0.588], [0.793, 0.588]], 0.848), enamel, 0, 0, 0);
  plate(parts, -0.68, 0, 0.28, 0.458, 0.925, 0.064, rubber, 0.015);
  add(parts, section([[-0.455, 0.287], [-0.455, 0.741], [-0.35, 0.919], [0.35, 0.919],
    [0.455, 0.741], [0.455, 0.287]], 0.044, 0.003), rubber, -0.499, 0, 0);
  for (const side of [-1, 1]) {
    deck(parts, side);
    sidewall(parts, side, paint);
    footwell(parts, side);
    add(parts, profile([[0.61, 0.298], [0.713, 0.158], [0.782, 0.163], [0.803, 0.354],
      [0.655, 0.353]], 0.046), enamel, 0, side * 0.445, 0);
    plate(parts, -0.384, side * 0.253, 0.599, 0.143, 0.028, 0.613, paint, 0.009);
    plate(parts, -0.914, side * 0.212, 0.583, 0.017, 0.372, 0.424, rubber, 0.008);
    for (let i = 0; i < 5; i++) plate(parts, -0.925, side * 0.212, 0.448 + i * 0.061, 0.012, 0.327, 0.023, enamel);
  }
  if (!sideStick) {
    disc(parts, 0.42, 0, 0.899, 0.065, 0.036, rim);
    for (let i = 0; i < 4; i++) disc(parts, 0.42, 0, 0.878 - i * 0.014, 0.058 - i * 0.009, 0.016, rubber);
  }
  return hardware(parts, 'cockpit:liner', 0.18, 0.72);
}
