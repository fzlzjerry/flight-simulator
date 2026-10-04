/**
 * The pilot seen through the canopy in the outside views (most converted models have an empty cockpit): helmet
 * with the visor down and the oxygen mask on, neck, torso in a harness over the flight suit, arms forward to the
 * stick and the throttle, and an ejection-seat headrest behind where the model has no seat. Built in the body frame
 * (x forward, y right, z down, m) around the data file's eye point; hidden from the seat itself.
 */
import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';

export interface PilotOptions {
  /** helmet shell colour, linear rgb */
  helmet: [number, number, number];
  /** a centre stick (hand on the centre line) instead of a right-hand side stick */
  centreStick: boolean;
  /** the model has no seat of its own: add a headrest and seat back */
  seat: boolean;
}

export function buildPilotFigure(eye: readonly [number, number, number], o: PilotOptions): THREE.Group {
  const g = new THREE.Group();
  g.name = 'pilotFigure';
  const [ex, , ez] = eye;
  const helmetM = new THREE.MeshStandardMaterial({ color: new THREE.Color().setRGB(...o.helmet), metalness: 0, roughness: 0.45 });
  const visorM = new THREE.MeshStandardMaterial({ color: 0x0a0b0d, metalness: 0.6, roughness: 0.08 });
  const maskM = new THREE.MeshStandardMaterial({ color: 0x2b2d29, metalness: 0, roughness: 0.7 });
  const suitM = new THREE.MeshStandardMaterial({ color: new THREE.Color().setRGB(0.09, 0.095, 0.06), metalness: 0, roughness: 0.9 });
  const harnessM = new THREE.MeshStandardMaterial({ color: 0x1c1d18, metalness: 0, roughness: 0.8 });
  const seatM = new THREE.MeshStandardMaterial({ color: 0x141516, metalness: 0.1, roughness: 0.7 });
  const add = (geo: THREE.BufferGeometry, m: THREE.Material) => {
    const mesh = new THREE.Mesh(geo, m);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    g.add(mesh);
    return mesh;
  };
  /** a capsule from a to b (body frame) */
  const limb = (a: THREE.Vector3, b: THREE.Vector3, r: number, m: THREE.Material) => {
    const d = b.clone().sub(a);
    const geo = new THREE.CapsuleGeometry(r, Math.max(d.length() - 2 * r, 0.01), 4, 10);
    geo.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), d.normalize()));
    geo.translate((a.x + b.x) / 2, (a.y + b.y) / 2, (a.z + b.z) / 2);
    return add(geo, m);
  };
  const P = (dx: number, y: number, dz: number) => new THREE.Vector3(ex + dx, y, ez + dz);

  // helmet: the eyes sit low in the front of the shell
  const hc = P(-0.07, 0, -0.035);
  add(new THREE.SphereGeometry(0.125, 24, 16).scale(1.12, 0.96, 1).translate(hc.x, hc.y, hc.z), helmetM);
  // visor: the front of a slightly larger shell, from the brow (25° above the eye line) to 30° below it, ±65°
  // across. Built pole-up facing +x, then turned so that up is body −z.
  const visor = new THREE.SphereGeometry(0.129, 24, 12, Math.PI * 0.64, Math.PI * 0.72, Math.PI * 0.36, Math.PI * 0.31);
  visor.rotateX(-Math.PI / 2).scale(1.12, 0.96, 1).translate(hc.x, hc.y, hc.z);
  add(visor, visorM);
  // oxygen mask with its hose down to the chest connector
  add(new THREE.CylinderGeometry(0.028, 0.048, 0.08, 14).rotateZ(-Math.PI / 2).rotateY(-0.5).translate(ex + 0.045, 0, ez + 0.055), maskM);
  const hose = new THREE.CatmullRomCurve3([P(0.07, 0, 0.08), P(0.08, 0.03, 0.16), P(0.05, 0.08, 0.26), P(0.02, 0.1, 0.32)]);
  add(new THREE.TubeGeometry(hose, 12, 0.016, 8, false), maskM);
  // neck and torso (shoulders ~0.15 m below the eye), the harness straps over the chest
  limb(P(-0.08, 0, 0.04), P(-0.1, 0, 0.17), 0.055, suitM);
  add(new RoundedBoxGeometry(0.24, 0.44, 0.46, 3, 0.08).translate(ex - 0.13, 0, ez + 0.38), suitM);
  for (const s of [-1, 1]) {
    add(new THREE.BoxGeometry(0.02, 0.05, 0.4).rotateX(s * 0.18).translate(ex - 0.005, s * 0.1, ez + 0.36), harnessM);
  }
  // arms: left hand on the throttle beside the hip, right hand on the side stick (forearm on the armrest) or forward
  // on the centre stick
  const arm = (shoulder: THREE.Vector3, elbow: THREE.Vector3, hand: THREE.Vector3) => {
    limb(shoulder, elbow, 0.048, suitM);
    limb(elbow, hand, 0.042, suitM);
    add(new THREE.SphereGeometry(0.038, 10, 8).translate(hand.x, hand.y, hand.z), harnessM); // glove
  };
  arm(P(-0.12, -0.2, 0.2), P(-0.2, -0.27, 0.42), P(0.02, -0.3, 0.4));
  if (o.centreStick) arm(P(-0.12, 0.2, 0.2), P(0.08, 0.2, 0.42), P(0.38, 0.03, 0.44));
  else arm(P(-0.12, 0.2, 0.2), P(-0.12, 0.27, 0.42), P(0.1, 0.32, 0.38));
  if (o.seat) {
    // headrest top level with the helmet's, the seat back below it
    add(new RoundedBoxGeometry(0.12, 0.27, 0.28, 3, 0.04).translate(ex - 0.3, 0, ez - 0.01), seatM);
    add(new RoundedBoxGeometry(0.12, 0.44, 0.5, 3, 0.04).translate(ex - 0.33, 0, ez + 0.4), seatM);
  }
  return g;
}
