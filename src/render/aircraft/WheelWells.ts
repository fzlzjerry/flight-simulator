import * as THREE from 'three';
import { coloured, hardware } from './AirframeHardware';

type Panel = [x: number, y: number, z: number, length: number, width: number, slopeX?: number, slopeY?: number];
const lightning: Panel[] = [[-2.94, 0.27, 0.111, 1.72, 0.274], [-8.516, 1.837, -0.164, 0.711, 0.46]];
const LININGS: Record<string, Panel[]> = {
  f16c: [[2.39, 0.155, 0.73, 1.08, 0.195, 0.092], [0.115, 0.488, 0.428, 1.22, 0.295, 0.022, -0.709]],
  f22a: [[-5.057, 0, 0.131, 0.854, 0.237], [-11.92, 1.716, -0.337, 0.51, 0.33, -0.062, 0.59]],
  f35a: lightning,
  f35b: lightning,
  j20: [[-5.711, 0, 0.193, 1.23, 0.42, -0.105], [-12.727, 1.272, 0.011, 0.561, 0.265, -0.085]],
  su27: [[-6.74, 0, -0.048, 1.18, 0.405, 0.038]],
  su57: [[-5.27, 0.206, -0.213, 1.44, 0.129, 0.066], [-11.555, 1.918, -0.337, 1.08, 0.347, 0.027]],
};

export function noseWell(id: string) {
  return LININGS[id]?.[0];
}

function lining(parts: THREE.BufferGeometry[], [x, y, z, length, width, dx = 0, dy = 0]: Panel, side: number) {
  const cells = Math.max(3, Math.round(length / 0.34)), pitch = length / cells;
  const scale = Math.min(1, width / 0.45);
  const paint = 0xaebbb7, rim = 0xd0d4c9, grey = 0x54646b, dark = 0x252e34;
  const place = new THREE.Matrix4().set(1, 0, 0, x, 0, 1, 0, side * y, dx, dy * side, scale, z, 0, 0, 0, 1);
  const add = (geo: THREE.BufferGeometry, color: number) => parts.push(coloured(geo.applyMatrix4(place), color));
  const block = (u: number, v: number, h: number, l: number, w: number, d: number, color: number) =>
    add(new THREE.BoxGeometry(l, w, d).translate(u, side * v, h), color);
  block(0, 0, -0.009, length, width, 0.033, grey);
  for (const s of [-1, 1]) block(0, width * 0.475 * s, 0.017, length, 0.04 * width, 0.032, rim);
  for (let i = 0; i < cells; ++i) {
    const u = pitch * (i + 0.5) - length / 2;
    block(u, 0, 0.009, pitch - 0.013, width * 0.896, 0.008, i % 2 ? 0x819393 : 0x94a2a1);
    block(u, -0.104 * width, 0.015, pitch * 0.7, width * 0.41, 0.01, paint);
    block(u - 0.46 * pitch, 0, 0.018, 0.021 * scale, width * 0.93, 0.025, rim);
    for (const s of [-1, 1]) {
      add(new THREE.CylinderGeometry(0.009, 0.011, 0.007, 6).rotateX(Math.PI / 2)
        .translate(u + s * pitch * 0.251, side * width * -0.208, 0.023), grey);
    }
    if (i % 3 === 1) {
      block(u, -width * 0.054, 0.028, pitch * 0.56, width * 0.162, 0.018, dark);
      for (let j = -2; j <= 2; ++j) block(u + pitch * 0.091 * j, -width * 0.054, 0.039, 0.009, width * 0.154, 0.008, paint);
    }
    block(u, width * 0.257, 0.039, 0.025 * scale, width * 0.22, 0.042, i % 2 ? 0xae8454 : rim);
  }
  for (const s of [-1, 1]) {
    const path = [-0.48, -0.41, -0.33, 0, 0.33, 0.41, 0.48].map(t =>
      new THREE.Vector3(length * t, side * width * (0.257 + 0.053 * s - (Math.abs(t) > 0.42 ? 0.12 : 0)), Math.abs(t) > 0.42 ? 0.017 : 0.044));
    add(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(path), 24, 0.012 * scale, 7), s < 0 ? dark : 0x876546);
  }
}

export function fitWheelWells(model: THREE.Group, id: string) {
  const parts: THREE.BufferGeometry[] = [];
  for (const panel of LININGS[id] ?? []) {
    lining(parts, panel, 1);
    if (panel[1]) lining(parts, panel, -1);
  }
  if (!parts.length) return;
  const mesh = hardware(parts, 'gear:well', 0.26, 0.53);
  const lod = new THREE.LOD();
  lod.addLevel(mesh).addLevel(new THREE.Group(), 40, 0.12);
  model.attach(lod);
  return lod;
}
