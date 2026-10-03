/**
 * Generic cockpit for the cockpit view, built around the data file's pilot eye point (body frame FRD, m): the
 * glareshield and instrument panel ahead with three multifunction displays, the HUD combiner above the
 * glareshield, canopy sill rails, side consoles and the seat headrest. None of the converted models has a
 * usable interior, so every aircraft gets this; the exterior model stays visible around it (front faces only),
 * so wings, tails and effects are seen from the seat.
 */
import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import type { AircraftData } from '../../sim/data/schema';

/** A small canvas texture with display symbology (attitude/heading-style page, dim green/amber). */
function displayTexture(kind: 0 | 1 | 2): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const g = c.getContext('2d')!;
  g.fillStyle = '#05080a';
  g.fillRect(0, 0, 128, 128);
  g.strokeStyle = g.fillStyle = kind === 1 ? '#c8a040' : '#52c060';
  g.lineWidth = 2;
  g.font = '10px monospace';
  if (kind === 0) {
    // attitude page
    g.beginPath();
    g.moveTo(14, 70);
    g.lineTo(114, 58);
    g.stroke();
    for (let i = -2; i <= 2; i++) {
      g.beginPath();
      g.moveTo(44, 64 + i * 16);
      g.lineTo(84, 64 + i * 16 - 5);
      g.stroke();
    }
    g.strokeRect(58, 58, 12, 12);
  } else if (kind === 1) {
    // engine page: two gauges
    for (const x of [40, 88]) {
      g.beginPath();
      g.arc(x, 56, 20, Math.PI * 0.8, Math.PI * 2.2);
      g.stroke();
      g.beginPath();
      g.moveTo(x, 56);
      g.lineTo(x + 14, 44);
      g.stroke();
    }
    g.fillText('N2  NOZ  FF', 22, 100);
  } else {
    // situation page: range rings and a track
    g.beginPath();
    g.arc(64, 96, 30, Math.PI, 0);
    g.arc(64, 96, 60, 0, Math.PI, true);
    g.stroke();
    g.beginPath();
    g.moveTo(64, 96);
    g.lineTo(64, 20);
    g.stroke();
    g.fillText('HSD', 6, 14);
  }
  // bezel buttons
  g.fillStyle = '#20262b';
  for (let i = 0; i < 5; i++) {
    g.fillRect(4, 20 + i * 20, 6, 10);
    g.fillRect(118, 20 + i * 20, 6, 10);
  }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

export function buildCockpitShell(data: AircraftData): THREE.Group {
  const [ex, , ez] = data.geometry.pilotEye_m;
  const g = new THREE.Group();
  g.name = 'cockpitShell';
  const coaming = new THREE.MeshStandardMaterial({ color: 0x141618, metalness: 0.05, roughness: 1 });
  const panel = new THREE.MeshStandardMaterial({ color: 0x23272b, metalness: 0.1, roughness: 0.8 });
  const frame = new THREE.MeshStandardMaterial({ color: 0x0e0f10, metalness: 0.3, roughness: 0.6 });
  const glass = new THREE.MeshStandardMaterial({ color: 0x9fe0b0, metalness: 0, roughness: 0.05, transparent: true, opacity: 0.1, depthWrite: false });
  /** rounded box (size, centre, rotation about body y) */
  const rbox = (sx: number, sy: number, sz: number, x: number, y: number, z: number, m: THREE.Material, rotY = 0, r = 0.012) => {
    const geo = new RoundedBoxGeometry(sx, sy, sz, 3, Math.min(r, 0.49 * Math.min(sx, sy, sz)));
    if (rotY) geo.rotateY(rotY);
    geo.translate(x, y, z);
    const mesh = new THREE.Mesh(geo, m);
    mesh.receiveShadow = true;
    g.add(mesh);
    return mesh;
  };
  // glareshield (full cockpit width): aft lip ~12° below the eye line, sloping down forward; the instrument panel
  // is recessed under it
  rbox(0.52, 0.94, 0.06, ex + 0.85, 0, ez + 0.18, coaming, -0.1, 0.03);
  // its top reaches up under the glareshield's aft lip, so no gap opens between them
  const PX = ex + 0.72,
    PZ = ez + 0.36,
    LEAN = 0.3;
  rbox(0.05, 0.92, 0.48, PX, 0, PZ, panel, LEAN, 0.02);
  /** x of the panel's aft face at height z (the panel leans back by LEAN), minus a small stand-off */
  const panelFaceX = (z: number) => {
    const zl = (z - PZ - 0.025 * Math.sin(LEAN)) / Math.cos(LEAN);
    return PX - 0.025 * Math.cos(LEAN) + zl * Math.sin(LEAN) - 0.004;
  };
  // a plane facing the pilot (−x): plane +X → body +y (right), plane +Y → body −z (up)
  const facePilot = new THREE.Matrix4().makeBasis(new THREE.Vector3(0, 1, 0), new THREE.Vector3(0, 0, -1), new THREE.Vector3(-1, 0, 0));
  // three displays on the panel (leaning back with it)
  ([[-0.17, 0], [0.17, 1], [0, 2]] as [number, 0 | 1 | 2][]).forEach(([y, kind]) => {
    const m = new THREE.MeshStandardMaterial({ color: 0x000000, emissive: 0xffffff, emissiveMap: displayTexture(kind), emissiveIntensity: 0.45, roughness: 0.3 });
    const geo = new THREE.PlaneGeometry(kind === 2 ? 0.12 : 0.14, kind === 2 ? 0.1 : 0.14).applyMatrix4(facePilot);
    const mesh = new THREE.Mesh(geo, m);
    const z = ez + (kind === 2 ? 0.52 : 0.36);
    mesh.position.set(panelFaceX(z), y, z);
    mesh.rotation.y = LEAN;
    g.add(mesh);
  });
  // HUD: body sunk in the glareshield, a thin frame and a faint combiner glass
  const hx = ex + 0.6,
    hz = ez + 0.06;
  rbox(0.12, 0.16, 0.05, hx + 0.06, 0, ez + 0.16, coaming, 0, 0.015);
  for (const y of [-0.07, 0.07]) rbox(0.008, 0.008, 0.13, hx, y, hz, frame, 0.3, 0.003);
  rbox(0.008, 0.148, 0.008, hx - 0.02, 0, hz - 0.064, frame, 0, 0.003);
  const hud = new THREE.Mesh(new THREE.PlaneGeometry(0.14, 0.13).applyMatrix4(facePilot), glass);
  hud.position.set(hx, 0, hz);
  hud.rotation.y = 0.3;
  hud.renderOrder = 3;
  g.add(hud);
  // canopy sill rails at shoulder height, side consoles below them
  for (const s of [-1, 1]) {
    rbox(1.55, 0.022, 0.03, ex - 0.12, s * 0.45, ez + 0.3, frame, 0, 0.008);
    rbox(0.8, 0.18, 0.07, ex - 0.15, s * 0.34, ez + 0.5, panel, 0, 0.02);
  }
  // tub: side walls under the sills, floor and a bulkhead under the panel (the fuselage is drawn front faces
  // only from the seat, so without them the ground shows through beside and below the panel)
  for (const s of [-1, 1]) rbox(1.7, 0.02, 0.62, ex - 0.05, s * 0.47, ez + 0.62, coaming, 0, 0.008);
  rbox(1.7, 0.96, 0.02, ex - 0.05, 0, ez + 0.93, coaming, 0, 0.008);
  rbox(0.02, 0.96, 0.42, ex + 0.8, 0, ez + 0.73, coaming, 0, 0.008);
  // seat headrest behind the eye (seen when looking back)
  rbox(0.18, 0.38, 0.5, ex - 0.36, 0, ez + 0.05, coaming, 0, 0.04);
  return g;
}
