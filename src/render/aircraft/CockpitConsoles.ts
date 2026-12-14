import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { hardware } from './AirframeHardware';
import { add, black, canvasTexture, disc, enamel, key, metal, plate, rim, rubber, type Parts } from './CockpitHardware';

const ivory = 0xe1e0cc, amber = 0xc77c35;
const offset = 0.336;
const grips = (twin: boolean) => twin ? [-0.019, 0.019] : [0];

export function buildThrottle(twin: boolean) {
  const parts: Parts = [];
  for (const split of grips(twin)) {
    const y = 0.3 - offset + split, width = twin ? 0.036 : 0.074;
    plate(parts, 0, y, -0.044, 0.018, 0.013, 0.085, rim, 0.004);
    plate(parts, 0, y, -0.034, 0.022, 0.016, 0.021, metal);
    plate(parts, 0.004, y, -0.075, 0.063, width, 0.036, enamel, 0.013);
    plate(parts, 0.004, y, -0.095, 0.076, width, 0.04, rubber, 0.015);
    for (let i = -2; i <= 2; i++) plate(parts, 0.004 + i * 0.01, y, -0.115, 0.004, width - 0.016, 0.003, enamel);
    plate(parts, -0.034, y, -0.094, 0.003, width - 0.019, 0.004, ivory);
  }
  add(parts, new THREE.CylinderGeometry(0.016, 0.016, 0.008, 16), rim, 0.009, 0.003, -0.091);
  add(parts, new THREE.CylinderGeometry(0.011, 0.011, 0.008, 12), black, 0.009, 0.009, -0.091);
  plate(parts, 0.009, 0.014, -0.091, 0.004, 0.003, 0.017, amber);
  const handle = hardware(parts, 'cockpit:throttle', 0.19, 0.54);
  handle.castShadow = true;
  return handle;
}

function track(parts: Parts, twin: boolean) {
  for (const x of grips(twin)) {
    plate(parts, x, -0.01, 0.004, 0.031, 0.265, 0.008, black);
    for (const s of [-1, 1]) plate(parts, x + s * 0.015, -0.01, 0.009, 0.005, 0.265, 0.013, rim);
  }
  for (let i = 0; i <= 20; i++) {
    const full = i % 5 === 0;
    plate(parts, 0.051, -0.116 + i * 0.01, 0.003, full ? 0.021 : 0.009, 0.002, 0.002, full ? ivory : key);
  }
}

function dial(parts: Parts, x: number, angle: number) {
  disc(parts, x, 0, 0.004, 0.026, 0.008, black);
  disc(parts, x, 0, 0.009, 0.021, 0.005, key, 12);
  disc(parts, x, 0, 0.02, 0.017, 0.02, rubber, 10);
  add(parts, new THREE.BoxGeometry(0.017, 0.004, 0.003).rotateZ(angle), ivory,
    x + Math.cos(angle) * 0.008, Math.sin(angle) * 0.008, 0.031);
}

function switches(parts: Parts, row: number, flipped: number, modern: boolean) {
  const knob = row % 3 !== 1;
  if (knob) dial(parts, -flipped * 0.032, 0.32 + row * 0.57);
  const count = knob ? 2 : 4;
  for (let i = 0; i < count; i++) {
    const x = flipped * (0.049 - i * 0.032), angle = (i + row) % 3 === 1 ? 1.14 : 2.01;
    if (modern) {
      plate(parts, x, 0, 0.004, 0.029, 0.058, 0.009, black);
      add(parts, new THREE.BoxGeometry(0.024, 0.049, 0.014).rotateX(angle - Math.PI / 2), rim, x, 0, 0.013);
      plate(parts, x, -0.034, 0.004, 0.015, 0.005, 0.004, i === 0 ? amber : metal);
    } else {
      disc(parts, x, 0, 0.005, 0.011, 0.009, black, 8);
      disc(parts, x, 0, 0.01, 0.009, 0.004, key, 6);
      add(parts, new THREE.CylinderGeometry(0.004, 0.003, 0.029, 6).rotateX(angle), metal, x, Math.cos(angle) * 0.013, 0.023);
      add(parts, new THREE.CylinderGeometry(0.005, 0.005, 0.012, 8).rotateX(angle), i === 0 ? amber : rubber,
        x, Math.cos(angle) * 0.027, 0.035);
    }
  }
}

function legend(g: CanvasRenderingContext2D, paint: THREE.Color, title: string, dialSide: number, h: number) {
  g.fillStyle = `#${paint.getHexString()}`;
  g.fillRect(0, 0, 256, h);
  g.strokeStyle = '#151a1e'; g.lineWidth = 4;
  g.strokeRect(6, 6, 244, h - 12);
  g.fillStyle = '#e0e2d8'; g.font = 'bold 16px monospace'; g.textAlign = 'center';
  if (title) {
    g.fillText(title, 128, 32);
    g.fillRect(28, 42, 200, 2);
  }
  for (const x of [23, 233]) for (const y of [23, h - 23]) {
    g.fillStyle = '#171c1e'; g.beginPath(); g.arc(x, y, 10, 0, Math.PI * 2); g.fill();
    g.fillStyle = '#919b9c'; g.beginPath(); g.arc(x, y, 7, 0, Math.PI * 2); g.fill();
    g.fillStyle = '#202426'; g.fillRect(x - 5, y - 1, 10, 3);
  }
  if (!dialSide) return;
  g.fillStyle = '#dee0d7';
  g.font = '13px monospace';
  g.fillText('MIN  MAX', 128 + dialSide * 56, 213);
  g.translate(128 + dialSide * 56, 128);
  g.rotate(-2.35);
  for (let i = 0; i <= 12; i++) {
    g.fillRect(-2, -66, 4, i % 3 === 0 ? 15 : 8);
    g.rotate(Math.PI / 8);
  }
}

export function buildConsoles(paint: THREE.Color, sideStick: boolean, twin: boolean, modern: boolean) {
  const group = new THREE.Group(), parts: Parts = [], faces: Parts = [];
  const basis = new THREE.Matrix4().makeBasis(new THREE.Vector3(0, 1, 0), new THREE.Vector3(1, 0, 0), new THREE.Vector3(0, 0, -1));
  const { texture, g } = canvasTexture(384, 1344);
  g.scale(0.75, 0.75);
  for (const side of [-1, 1]) {
    const left = side < 0;
    const labels = left ? ['CABIN', 'AUDIO', 'POWER', '', 'LIGHTS', 'AIR', 'UTILITY']
      : ['AUX', 'COMFORT', 'LIGHTS', 'TRIM', 'DISPLAY', 'MAP', 'VENT'];
    plate(parts, 0.034, side * offset, 0.534, 1.008, 0.171, 0.137, rubber, 0.013);
    plate(parts, 0.034, side * 0.253, 0.502, 0.976, 0.014, 0.048, enamel, 0.005);
    for (let row = 0; row < 7; row++) {
      const throttle = left && row === 2, arm = !left && sideStick && row === 1, stick = !left && sideStick && row === 3;
      const span = throttle || arm ? 2 : 1, rowPitch = row < 4 ? 0.152 : 0.13;
      const x = 0.138 + (row - 4 + span / 2) * rowPitch;
      const local: Parts = [];
      const height = rowPitch * span - 0.007;
      plate(local, 0, 0, -0.008, 0.151, height + 0.003, 0.016, black);
      const flipped = row % 2 ? -side : side;
      const pattern = row + (left ? 0 : 1);
      if (throttle) track(local, twin);
      else if (arm) {
        plate(local, 0, 0, 0.025, 0.111, 0.26, 0.05, enamel, 0.02);
        plate(local, 0, 0, 0.049, 0.116, 0.261, 0.042, rubber, 0.02);
      } else if (stick) {
        for (let i = 0; i < 4; i++) disc(local, -0.006, 0.038, 0.007 + i * 0.009, 0.033 - i * 0.005, 0.011, i ? rubber : rim);
      } else switches(local, pattern, flipped, modern);
      g.save();
      g.translate(left ? 0 : 256, row * 256);
      const plain = throttle || arm || stick;
      legend(g, paint, plain ? '' : labels[row], !plain && pattern % 3 !== 1 ? -flipped : 0, span * 256);
      g.restore();
      const face = new THREE.PlaneGeometry(0.147, height).translate(0, 0, 0.0006);
      const uv = face.attributes.uv;
      for (let i = 0; i < uv.count; i++) uv.setXY(i, (uv.getX(i) + (left ? 0 : 1)) / 2, 1 - (row + span * (1 - uv.getY(i))) / 7);
      basis.setPosition(x, side * offset, 0.46);
      faces.push(face.applyMatrix4(basis));
      for (const part of local) parts.push(part.applyMatrix4(basis));
      row += span - 1;
    }
  }
  const legends = new THREE.Mesh(mergeGeometries(faces), new THREE.MeshStandardMaterial({ map: texture, roughness: 0.8 }));
  legends.name = 'cockpit:legends';
  legends.receiveShadow = true;
  group.add(hardware(parts, 'cockpit:consoles', 0.18, 0.59), legends);
  return group;
}
