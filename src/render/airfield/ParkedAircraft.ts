/**
 * Jets parked on the aprons and before the shelters: each type's model — the same file and material treatment as a
 * flying one, gear down and compressed under its weight, canopy shut, no pilot — posed once on the ground and baked
 * into a few static meshes (one per material), so a parked jet costs a handful of draw calls instead of the ~200 of a
 * live one. Placed in the body frame at its datum like the live aircraft.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { AircraftData } from '../../sim/data/schema';
import { Aircraft } from '../../sim/Aircraft';
import { trimGround } from '../../sim/trim';
import { newBodyState } from '../../sim/body/RigidBody6DOF';
import { Quat } from '../../sim/math/quat';
import { Vec3 } from '../../sim/math/vec3';
import { AircraftVisual } from '../aircraft/AircraftVisual';
import { FloatingOrigin } from '../FloatingOrigin';
import { bodyQuatToThree } from '../frames';
import { curved } from '../curvature';

export interface ParkedType {
  /** the baked model, in the body frame about the data datum */
  template: THREE.Group;
  /** the CG (datum-relative, body frame), its height over the ground and the pitch of the jet on its gear */
  cg: Vec3; cgHeight: number; pitch: number;
}

const types = new Map<string, Promise<ParkedType | null>>();

/** the baked type (loaded and posed on first request) */
export function parkedType(data: AircraftData, baseUrl: string): Promise<ParkedType | null> {
  let p = types.get(data.id);
  if (!p) { p = bake(data, baseUrl).catch(() => null); types.set(data.id, p); }
  return p;
}

async function bake(data: AircraftData, baseUrl: string): Promise<ParkedType | null> {
  const vis = new AircraftVisual(data);
  await vis.load(baseUrl);
  const ac = new Aircraft(data);
  trimGround(ac, { north: 0, east: 0, heading: 0, fuelFraction: 0.4 });
  const st = ac.readState(newBodyState());
  vis.update(ac, st, new FloatingOrigin(), 0);
  vis.root.updateMatrixWorld(true);
  const inv = vis.root.matrixWorld.clone().invert();
  const groups = new Map<string, { mat: THREE.Material; geoms: THREE.BufferGeometry[] }>();
  const shown = (o: THREE.Object3D): boolean => { for (let x: THREE.Object3D | null = o; x; x = x.parent) if (!x.visible) return false; return true; };
  vis.root.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh || (mesh as unknown as THREE.InstancedMesh).isInstancedMesh || !shown(mesh) || Array.isArray(mesh.material)) return;
    const label = `${mesh.name} ${mesh.parent?.name ?? ''} ${mesh.parent?.parent?.name ?? ''}`;
    if (/(^|[^a-z])(pilot|helmet)|afterburner|vapour|navLight|plume|glow/i.test(label)) return;
    const mat = mesh.material;
    if ((mat as THREE.MeshBasicMaterial).blending === THREE.AdditiveBlending) return;
    let g = mesh.geometry.clone();
    if (g.index) g = g.toNonIndexed();
    g.applyMatrix4(new THREE.Matrix4().multiplyMatrices(inv, mesh.matrixWorld));
    for (const name of Object.keys(g.attributes)) if (name !== 'position' && name !== 'normal' && name !== 'uv') g.deleteAttribute(name);
    if (!g.getAttribute('normal')) g.computeVertexNormals();
    const key = `${mat.uuid}|${Object.keys(g.attributes).sort().join(',')}`;
    let grp = groups.get(key);
    if (!grp) { grp = { mat, geoms: [] }; groups.set(key, grp); }
    grp.geoms.push(g);
  });
  const template = new THREE.Group();
  template.name = `parked:${data.id}`;
  for (const { mat, geoms } of groups.values()) {
    const merged = mergeGeometries(geoms, false);
    for (const g of geoms) g.dispose();
    if (!merged) continue;
    merged.computeBoundingSphere();
    // (the throwaway visual's own materials: patched in place, their paint treatment kept)
    const mesh = new THREE.Mesh(merged, curved(mat));
    mesh.castShadow = true; mesh.receiveShadow = true;
    template.add(mesh);
  }
  const x = st.quat.rotate(new Vec3(1, 0, 0));
  return { template, cg: ac.massModel.cg.clone(), cgHeight: -st.pos.z, pitch: Math.atan2(-x.z, Math.hypot(x.x, x.y)) };
}

/** one parked jet: a copy of its type's model at (n, e) on ground `ground` (m), nose toward `heading` (rad, true) */
export class ParkedJet {
  readonly object: THREE.Group;
  private readonly datum = new Vec3();
  private readonly q = new Quat();

  constructor(readonly type: ParkedType, n: number, e: number, ground: number, heading: number) {
    this.object = type.template.clone();
    Quat.fromEuler(heading, type.pitch, 0, this.q);
    const cgWorld = new Vec3(n, e, -(ground + type.cgHeight));
    this.datum.copy(cgWorld).sub(this.q.rotate(type.cg, new Vec3()));
    bodyQuatToThree(this.q, this.object.quaternion);
  }

  place(origin: FloatingOrigin): void { origin.place(this.datum.x, this.datum.y, this.datum.z, this.object.position); }
}
