/**
 * Procedural stand-in model built in BODY axes (FRD: x fwd, y right, z down) from the data file's
 * dimensions (and planform, when present). Parts use the standard node names with pivots on hinge lines.
 * Phase 2 extends this into a full planform-driven builder.
 */
import * as THREE from 'three';
import type { AircraftData } from '../../sim/data/schema';

type Nodes = NonNullable<AircraftData['model']>['nodes'];

export function buildProceduralAircraft(data: AircraftData): { object: THREE.Object3D; nodes: Nodes } {
  const g = data.geometry;
  const L = g.length_m,
    B = g.span_m;
  const obj = new THREE.Group();
  obj.name = 'procedural';
  const paint = new THREE.MeshStandardMaterial({ color: 0x8a9099, metalness: 0.25, roughness: 0.55 });
  const dark = new THREE.MeshStandardMaterial({ color: 0x2a2d31, metalness: 0.4, roughness: 0.4 });
  const glass = new THREE.MeshStandardMaterial({ color: 0x223344, metalness: 0.1, roughness: 0.05, transparent: true, opacity: 0.55 });
  const xNose = L * 0.52,
    xTail = -L * 0.48;
  // fuselage: lathe along body x (lathe axis = y → rotate)
  const prof: THREE.Vector2[] = [];
  const R = Math.max(0.55, L * 0.055);
  for (let i = 0; i <= 24; i++) {
    const t = i / 24;
    const r = t < 0.2 ? R * Math.sqrt(t / 0.2) : t > 0.85 ? R * (1 - 0.35 * ((t - 0.85) / 0.15)) : R;
    prof.push(new THREE.Vector2(Math.max(r, 0.02), xNose - t * (xNose - xTail)));
  }
  const fus = new THREE.Mesh(new THREE.LatheGeometry(prof, 24), paint);
  fus.rotation.z = -Math.PI / 2; // lathe y axis → body x
  fus.name = 'fuselage';
  obj.add(fus);
  const canopy = new THREE.Mesh(new THREE.SphereGeometry(R * 0.7, 16, 12), glass);
  canopy.scale.set(2.4, 0.9, 0.9);
  canopy.position.set(L * 0.25, 0, -R * 0.75);
  obj.add(canopy);
  // wings (flat trapezoids in the x-y plane)
  const wing = (rootX: number, rootC: number, tipC: number, semi: number, sweep: number, side: 1 | -1, z = 0) => {
    const s = new THREE.Shape();
    const tipX = rootX - semi * Math.tan(sweep);
    s.moveTo(rootX, 0);
    s.lineTo(tipX, side * semi);
    s.lineTo(tipX - tipC, side * semi);
    s.lineTo(rootX - rootC, 0);
    s.closePath();
    const geo = new THREE.ExtrudeGeometry(s, { depth: 0.12, bevelEnabled: false });
    geo.translate(0, 0, z - 0.06);
    return new THREE.Mesh(geo, paint);
  };
  const semi = B / 2;
  const rootC = (2 * g.wingArea_m2) / B / 1.25;
  obj.add(wing(L * 0.02, rootC, rootC * 0.25, semi, 0.7, 1), wing(L * 0.02, rootC, rootC * 0.25, semi, 0.7, -1));
  // stabilators (pivots) and fin
  const nodes: Nodes = {};
  for (const side of [1, -1] as const) {
    const stab = wing(0, L * 0.12, L * 0.05, B * 0.2, 0.7, side);
    stab.name = side > 0 ? 'proc_stab_R' : 'proc_stab_L';
    stab.position.set(xTail + L * 0.16, 0, 0.1);
    obj.add(stab);
    nodes[side > 0 ? 'stab_R' : 'stab_L'] = {
      node: stab.name,
      hinge: [
        [xTail + L * 0.12, 0, 0.1],
        [xTail + L * 0.12, side * 1, 0.1],
      ],
      drive: side > 0 ? 'stab_R' : 'stab_L',
      gain: side > 0 ? -1 : 1,
    };
  }
  const finShape = new THREE.Shape();
  finShape.moveTo(xTail + L * 0.28, 0);
  finShape.lineTo(xTail + L * 0.05, -g.height_m * 0.6);
  finShape.lineTo(xTail - L * 0.02, -g.height_m * 0.6);
  finShape.lineTo(xTail + L * 0.06, 0);
  finShape.closePath();
  const fin = new THREE.Mesh(new THREE.ExtrudeGeometry(finShape, { depth: 0.1, bevelEnabled: false }), paint);
  fin.rotation.x = Math.PI / 2;
  obj.add(fin);
  const noz = new THREE.Mesh(new THREE.CylinderGeometry(R * 0.75, R * 0.8, L * 0.06, 20, 1, true), dark);
  noz.rotation.z = Math.PI / 2;
  noz.position.set(xTail + L * 0.02, 0, 0);
  obj.add(noz);
  return { object: obj, nodes };
}
