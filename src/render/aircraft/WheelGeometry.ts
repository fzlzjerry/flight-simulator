import * as THREE from 'three';
import { coloured, hardware } from './AirframeHardware';

const steel = 0xbcc1c1, shadow = 0x262a2b;

function tire(width: number) {
  const shoulder = [
    [0.485, 0.58], [0.52, 0.84], [0.57, 0.93], [0.62, 0.968], [0.635, 0.992],
    [0.647, 0.98], [0.71, 1], [0.78, 0.992], [0.84, 0.955], [0.9, 0.875],
    [0.956, 0.75], [0.986, 0.61], [0.995, 0.5],
  ];
  const profile = shoulder.map(([r, y]) => [r, -y]);
  for (const y of [-0.34, 0, 0.34]) {
    profile.push([1, y - 0.054], [0.997, y - 0.034], [0.967, y - 0.019],
      [0.967, y + 0.019], [0.997, y + 0.034], [1, y + 0.054]);
  }
  profile.push(...shoulder.reverse());
  const g = new THREE.LatheGeometry(profile.map(([r, y]) => new THREE.Vector2(r, y * width)), 48);
  const colours = profile.map(([r, y]) => new THREE.Color(Math.abs(y) < 0.5
    ? r < 0.98 ? 0x0e1012 : 0x3a3b3b
    : r < 0.59 ? 0x17191b : r === 0.635 ? 0x343539 : 0x232529));
  const rgb = new Float32Array(g.attributes.position.count * 3);
  for (let i = 0; i < rgb.length / 3; i++) colours[i % profile.length].toArray(rgb, i * 3);
  return g.setAttribute('color', new THREE.BufferAttribute(rgb, 3));
}

function barrel(parts: THREE.BufferGeometry[], width: number, paint: number) {
  const lip = [[0.51, 0.79], [0.5, 0.91], [0.478, 0.94],
    [0.462, 0.88], [0.4, 0.88], [0.37, 0.78], [0.36, 0.48], [0.34, 0.43]];
  const profile = [...lip.map(([r, y]) => new THREE.Vector2(r, -y * width)).reverse(), ...lip.map(([r, y]) => new THREE.Vector2(r, y * width))];
  parts.push(coloured(new THREE.LatheGeometry(profile, 40), paint));
  parts.push(coloured(new THREE.CylinderGeometry(0.374, 0.374, width * 0.9, 32), shadow));
  parts.push(coloured(new THREE.CylinderGeometry(0.131, 0.131, width * 1.91, 24), steel));
}

function hub(parts: THREE.BufferGeometry[], width: number, paint: number, count: number) {
  parts.push(coloured(new THREE.CylinderGeometry(0.147, 0.205, width * 0.62, 24).translate(0, width * 0.65, 0), paint));
  parts.push(coloured(new THREE.CylinderGeometry(0.118, 0.123, 0.021, 24).translate(0, width * 0.96, 0), shadow));
  parts.push(coloured(new THREE.CylinderGeometry(0.08, 0.103, 0.035, 12).translate(0, width, 0), steel));
  for (let i = 0; i < count; i++) {
    const vane = new THREE.BoxGeometry(0.071, width * 0.32, 0.23).translate(0, width * 0.57, 0.266);
    parts.push(coloured(vane.rotateY(i * 2 * Math.PI / count), paint));
  }
}

function fasteners(parts: THREE.BufferGeometry[], r: number, face: number, count: number) {
  for (let i = 0; i < count; i++) {
    const a = (i + 0.5) * 2 * Math.PI / count;
    const x = r * Math.sin(a), z = r * Math.cos(a);
    parts.push(coloured(new THREE.CylinderGeometry(0.033, 0.038, 0.018, 10).translate(x, face, z), shadow));
    parts.push(coloured(new THREE.CylinderGeometry(0.021, 0.023, 0.024, 6).translate(x, face + 0.008, z), steel));
  }
  parts.push(coloured(new THREE.BoxGeometry(0.039, 0.019, 0.085).translate(0, face + 0.004, r), 0xe6a742));
  parts.push(coloured(new THREE.CylinderGeometry(0.017, 0.022, 0.055, 8).translate(0, face + 0.018, -r), shadow));
  parts.push(coloured(new THREE.CylinderGeometry(0.017, 0.017, 0.02, 8).translate(0, face + 0.044, -r), 0xb75439));
}

export function fitWheel(rotor: THREE.Group, meshes: THREE.Mesh[], id: string, side: number, radius: number, halfWidth: number) {
  const original = id === 'f22a', keepHub = original || id === 'j20';
  const green = id === 'su27' || id === 'su57';
  for (const mesh of meshes) {
    if (original || (keepHub && !Array.isArray(mesh.material) && mesh.material.name !== 'tyre')) rotor.attach(mesh);
    else mesh.removeFromParent();
  }
  const twins = green && !side;
  const outer = halfWidth / radius;
  const track = twins ? outer * (id === 'su27' ? 0.65 : 0.66) : 0;
  const clearance = id === 'f16c' ? 0.265 : id === 'su57' ? 0.3 : keepHub ? 0.455 : 0.343;
  const width = Math.min(outer - track, clearance);
  const paint = green ? 0x588673 : 0xc1c3bc;
  const rubber: THREE.BufferGeometry[] = [], metal: THREE.BufferGeometry[] = [];
  if (twins) metal.push(coloured(new THREE.CylinderGeometry(0.11, 0.11, track * 2, 16), steel));
  if (side && !keepHub) {
    metal.push(coloured(new THREE.CylinderGeometry(0.312, 0.312, width * 0.56, 32).translate(0, -side * width * 0.72, 0), 0x52575a));
    metal.push(coloured(new THREE.CylinderGeometry(0.126, 0.126, 0.2, 16).translate(0, -side * (width + 0.08), 0), steel));
  }
  for (const centre of twins ? [-track, track] : [0]) {
    if (!original) rubber.push(tire(width).translate(0, centre, 0));
    const core: THREE.BufferGeometry[] = [];
    if (!keepHub) barrel(core, width, paint);
    for (const part of core) metal.push(part.translate(0, centre, 0));
    const direction = side || Math.sign(centre);
    for (const s of direction ? [direction] : [-1, 1]) {
      const parts: THREE.BufferGeometry[] = [];
      const count = side ? 10 : 8;
      if (!keepHub) hub(parts, width, paint, count);
      if (original) fasteners(parts, 0.44, side ? 0.323 : 0.225, count);
      else if (keepHub) fasteners(parts, 0.324, side ? 0.243 : 0.182, count);
      else fasteners(parts, 0.43, width * 0.88, count);
      const wall = original ? (side ? 0.335 : 0.382) : width;
      parts.push(coloured(new THREE.CylinderGeometry(0.024, 0.024, 0.012, 12).translate(0, wall, 0.71), 0xc55034));
      for (const part of parts) metal.push(part.rotateZ(s < 0 ? Math.PI : 0).translate(0, centre, 0));
    }
  }
  if (rubber.length) {
    const tread = hardware(rubber, 'wheel:tread', 0, 0.84);
    tread.scale.setScalar(radius);
    rotor.add(tread);
  }
  const rim = hardware(metal, keepHub ? 'wheel:fasteners' : 'wheel:flange', 0.46, 0.38);
  rim.scale.setScalar(radius);
  rotor.add(rim);
}
