import * as THREE from 'three';
import { markOwned } from '../dispose';
import { coloured, hardware } from './AirframeHardware';
import { add, black, cable, disc, enamel, metal, plate, rim, rubber, section, type Parts } from './CockpitHardware';

interface Upholstery {
  fabric: number; web: number; edging: number; lean: number; pads: number; crown: number;
}

const seats: Record<string, Upholstery> = {
  f16c: { fabric: 0x565943, web: 0x99987a, edging: 0x343929, lean: 0.255, pads: 4, crown: 0.136 },
  f22a: { fabric: 0x414842, web: 0x8c927e, edging: 0x222b27, lean: 0.22, pads: 3, crown: 0.109 },
  f35a: { fabric: 0x40464a, web: 0x9c9a88, edging: 0x25292a, lean: 0.2, pads: 3, crown: 0.122 },
  f35b: { fabric: 0x474d45, web: 0x93a093, edging: 0x292e29, lean: 0.2, pads: 4, crown: 0.122 },
  j20: { fabric: 0x3f4949, web: 0x828e8d, edging: 0x232a2a, lean: 0.19, pads: 3, crown: 0.142 },
  su27: { fabric: 0x655442, web: 0xb2a284, edging: 0x382d26, lean: 0.165, pads: 5, crown: 0.118 },
  su57: { fabric: 0x48545a, web: 0x8b959f, edging: 0x2b3238, lean: 0.175, pads: 4, crown: 0.108 },
};

function textile() {
  const size = 512, pixels = new Uint8Array(size * size * 4);
  let seed = 17;
  for (let y = 0; y < size; ++y) {
    for (let x = 0; x < size; ++x) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      const weave = ((x + (y >> 1)) % 4 < 2) !== (y % 4 < 2);
      const noise = seed >>> 26;
      let value = weave ? 190 + noise : 145 + noise;
      if (x >= 420) {
        const edge = Math.abs(464 - x);
        value = (y % 4 ? 191 : 147) + (noise >> 1);
        if (edge > 32) value -= 79;
        else if (edge > 26) value = y % 10 < 7 ? 247 : 121;
      }
      if (x < 12) value = 255;
      const i = 4 * (y * size + x);
      pixels[i] = pixels[i + 1] = pixels[i + 2] = value;
      pixels[i + 3] = 255;
    }
  }
  const map = markOwned(new THREE.DataTexture(pixels, size, size));
  map.generateMipmaps = true;
  map.minFilter = THREE.LinearMipmapLinearFilter;
  map.magFilter = THREE.LinearFilter;
  map.needsUpdate = true;
  return map;
}

function webbing(parts: Parts, points: THREE.Vector3[], across: THREE.Vector3, color: number, shoulder: boolean) {
  const curve = new THREE.CatmullRomCurve3(points);
  const steps = shoulder ? 30 : 14;
  const strap = coloured(new THREE.BoxGeometry(0.008, 0.048, 1, 1, 3, steps), color);
  const frames = Array.from({ length: steps + 1 }, (_, i) => {
    const t = i / steps;
    const tangent = curve.getTangentAt(t), normal = across.clone().cross(tangent).normalize();
    return new THREE.Matrix4().makeBasis(normal, tangent.clone().cross(normal), tangent).setPosition(curve.getPointAt(t));
  });
  const p = new THREE.Vector3(), vertices = strap.attributes.position;
  const selvage = new THREE.Color(color).multiplyScalar(0.42);
  for (let i = 0; i < vertices.count; i++) {
    p.fromBufferAttribute(vertices, i);
    const index = Math.round((p.z + 0.5) * steps);
    strap.attributes.uv.setXY(i, (464 + p.y * 1666) / 512, p.z + 0.5);
    p.z = 0;
    if (Math.abs(p.y) < 0.02) p.y = Math.sign(p.y) * 0.021;
    else strap.attributes.color.setXYZ(i, selvage.r, selvage.g, selvage.b);
    p.applyMatrix4(frames[index]);
    vertices.setXYZ(i, p.x, p.y, p.z);
  }
  strap.computeVertexNormals();
  const woven = strap.toNonIndexed();
  woven.name = 'webbing';
  parts.push(woven);
  if (!shoulder) return;
  const buckle: Parts = [];
  for (const s of [-1, 1]) {
    plate(buckle, 0.005, 0.027 * s, 0, 0.009, 0.006, 0.053, metal);
    plate(buckle, 0.006, 0, 0.024 * s, 0.008, 0.05, 0.006, metal);
    for (let i = 4; i < 23; i++) {
      add(parts, new THREE.BoxGeometry(0.001, 0.0017, 0.011).translate(0.004, 0.018 * s, 0).applyMatrix4(frames[i]), 0xbeb89d, 0, 0, 0);
    }
  }
  plate(buckle, 0.009, 0, 0, 0.008, 0.054, 0.012, rim, 0.003);
  plate(buckle, 0.014, 0, 0, 0.003, 0.028, 0.008, 0xbd7037);
  for (const part of buckle) parts.push(part.applyMatrix4(frames[12]));
}

export function buildSeat(id: string): THREE.Mesh {
  const { fabric, web, edging, lean, pads, crown } = seats[id] ?? seats.f16c;
  const seat: Parts = [], back: Parts = [];
  const tilt = new THREE.Matrix4().makeRotationY(lean).setPosition(-0.305, 0, 0.01);
  plate(back, 0, 0, 0.362, 0.065, 0.43, 0.714, enamel, 0.021);
  plate(back, 0.036, 0, 0.365, 0.032, 0.361, 0.577, edging, 0.014);
  const pitch = 0.55 / pads;
  for (let i = 0; i < pads; i++) {
    const z = 0.091 + (i + 0.5) * pitch;
    plate(back, 0.071, 0, z, 0.067, 0.34, pitch - 0.002, fabric, 0.022);
    plate(back, 0.104, 0, z - pitch / 2 + 0.025, 0.002, 0.279, 0.0025, edging);
  }
  const head = section([[-0.168, 0.032], [-0.168, -0.158], [-crown, -0.208],
    [crown, -0.208], [0.168, -0.158], [0.168, 0.032]], 0.095, 0.007);
  add(back, head, rubber, -0.062, 0, 0);
  plate(back, 0.047, 0, -0.084, 0.052, 0.29, 0.194, edging, 0.023);
  plate(back, 0.081, 0, -0.084, 0.075, 0.277, 0.184, fabric, 0.036);
  for (const z of [-0.124, -0.044]) plate(back, 0.119, 0, z, 0.002, 0.205, 0.002, edging);
  plate(back, -0.066, 0, -0.085, 0.012, 0.24, 0.135, enamel, 0.005);
  for (let i = -3; i <= 3; i++) plate(back, -0.073, i * 0.026, -0.085, 0.008, 0.011, 0.094, rubber);

  plate(seat, -0.028, 0, 0.813, 0.351, 0.316, 0.186, rubber, 0.018);
  plate(seat, -0.012, 0, 0.716, 0.492, 0.452, 0.079, enamel, 0.023);
  plate(seat, 0.008, 0, 0.665, 0.448, 0.407, 0.044, edging, 0.019);
  plate(seat, 0.008, 0, 0.645, 0.444, 0.391, 0.078, fabric, 0.03);
  for (const s of [-1, 1]) {
    plate(back, -0.031, s * 0.185, 0.339, 0.039, 0.036, 0.732, rim, 0.009);
    plate(back, -0.053, s * 0.185, 0.339, 0.008, 0.016, 0.688, rubber);
    plate(back, 0.054, s * 0.193, 0.364, 0.123, 0.052, 0.562, edging, 0.024);
    plate(back, 0.056, s * 0.112, 0.058, 0.053, 0.093, 0.041, rim, 0.013);
    plate(back, 0.083, s * 0.112, 0.058, 0.006, 0.067, 0.018, black);
    plate(back, -0.035, s * 0.125, 0.179, 0.012, 0.024, 0.229, rubber);
    plate(back, -0.04, s * 0.125, 0.172, 0.01, 0.012, 0.165, rim);
    plate(seat, -0.049, s * 0.177, 0.836, 0.49, 0.041, 0.167, enamel, 0.01);
    plate(seat, -0.045, s * 0.177, 0.903, 0.528, 0.059, 0.032, rim);
    plate(seat, -0.011, s * 0.199, 0.628, 0.435, 0.061, 0.125, edging, 0.026);
    plate(seat, -0.01, s * 0.199, 0.577, 0.379, 0.048, 0.041, fabric, 0.019);
    cable(seat, edging, 0.0025, [[-0.112, s * 0.146, 0.606], [0.128, s * 0.146, 0.606],
      [0.179, s * 0.129, 0.606], [0.197, s * 0.077, 0.606], [0.197, 0, 0.606]]);
    const shoulder = (x: number, y: number, z: number) => new THREE.Vector3(x, y * s, z).applyMatrix4(tilt);
    webbing(seat, [
      shoulder(0.08, 0.112, 0.058), shoulder(0.111, 0.113, 0.098), shoulder(0.112, 0.114, 0.19),
      shoulder(0.112, 0.097, 0.316), shoulder(0.117, 0.079, 0.46), shoulder(0.124, 0.072, 0.568),
      new THREE.Vector3(-0.019, s * 0.058, 0.593), new THREE.Vector3(0.069, s * 0.017, 0.601),
    ], new THREE.Vector3(0, 1, 0), web, true);
    webbing(seat, [
      new THREE.Vector3(-0.022, s * 0.23, 0.638), new THREE.Vector3(-0.006, s * 0.232, 0.569),
      new THREE.Vector3(0.024, s * 0.192, 0.547), new THREE.Vector3(0.052, s * 0.127, 0.584),
      new THREE.Vector3(0.08, s * 0.023, 0.592),
    ], new THREE.Vector3(s, 0, 0), web, false);
    plate(seat, 0.079, s * 0.043, 0.587, 0.041, 0.042, 0.013, metal, 0.004);
  }
  for (const part of back) seat.push(part.applyMatrix4(tilt));
  disc(seat, 0.078, 0, 0.587, 0.044, 0.022, black, 24);
  disc(seat, 0.078, 0, 0.573, 0.036, 0.01, metal, 24);
  disc(seat, 0.078, 0, 0.565, 0.028, 0.01, rubber, 24);
  plate(seat, 0.078, 0, 0.556, 0.012, 0.043, 0.009, 0xd07736, 0.004);
  const tint = new THREE.Color();
  for (const part of seat) {
    if (part.name === 'webbing') continue;
    const { uv, color } = part.attributes;
    const hex = tint.fromBufferAttribute(color, 0).getHex();
    const cloth = hex === fabric || hex === edging;
    for (let i = 0; i < uv.count; ++i) {
      if (cloth) uv.setXY(i, 0.04 + 0.76 * uv.getX(i), uv.getY(i));
      else uv.setXY(i, 0, 0);
    }
  }
  const mesh = hardware(seat, 'cockpit:seat', 0.06, 0.84);
  mesh.material.map = textile();
  mesh.castShadow = true;
  return mesh;
}
