/**
 * AWACS combat aircraft view (Battlespace.awacs):
 * Loads the real converted Sketchfab models (`awacs-e3.glb` for E-3A Sentry, `awacs-kj2000.glb` for KJ-500 / A-50)
 * from public/models/private/ with animated dorsal rotodome (`antenna` node), falling back cleanly to a readable
 * procedural 4-engine AWACS airframe + rotodome while loading or in headless environments.
 */
import * as THREE from 'three';
import type { Awacs } from '../../sim/combat/Awacs';
import { Vec3 } from '../../sim/math/vec3';
import { Quat } from '../../sim/math/quat';
import type { FloatingOrigin } from '../FloatingOrigin';
import { bodyQuatToThree } from '../frames';
import { node, ownMaterials, privateModel, privateModelMissing } from '../privateModels';
import { disposeObject } from '../dispose';

interface View {
  root: THREE.Group;
  procedural: THREE.Group;
  procDome: THREE.Object3D;
  model: THREE.Object3D | null;
  modelDome: THREE.Object3D | null;
  materials: THREE.MeshStandardMaterial[];
  wrecked: boolean;
}

/** three.js's frame (x right, y up, z aft) seen from aircraft body frame (x forward, y right, z down) */
const THREE_TO_BODY = new THREE.Quaternion().setFromRotationMatrix(
  new THREE.Matrix4().makeBasis(new THREE.Vector3(0, 1, 0), new THREE.Vector3(0, 0, -1), new THREE.Vector3(-1, 0, 0)),
);

export class AwacsView {
  private readonly views = new Map<Awacs, View>();
  private readonly paint = new THREE.MeshStandardMaterial({ color: 0x9aa3ad, roughness: 0.5, metalness: 0.22 });
  private readonly domeMat = new THREE.MeshStandardMaterial({ color: 0x353a42, roughness: 0.55, metalness: 0.3 });
  private readonly dark = new THREE.MeshStandardMaterial({ color: 0x2b2f36, roughness: 0.65, metalness: 0.3 });
  private readonly local = new Vec3();
  private readonly q = new Quat();
  prepare: (root: THREE.Object3D) => void = () => {};

  constructor(private readonly scene: THREE.Scene) {}

  update(awacsList: readonly Awacs[], alpha: number, origin: FloatingOrigin): void {
    for (const [a, v] of this.views) {
      if (!awacsList.includes(a)) {
        this.scene.remove(v.root);
        disposeObject(v.root);
        this.views.delete(a);
      }
    }
    for (const a of awacsList) {
      const v = this.views.get(a) ?? this.build(a);
      const modelName = a.system.model;
      if (!v.model && !privateModelMissing(modelName)) {
        const m = privateModel(modelName);
        if (m) {
          const frame = new THREE.Group();
          frame.name = `awacs-model:${modelName}`;
          frame.quaternion.copy(THREE_TO_BODY);
          frame.add(m);
          v.materials = ownMaterials(frame);
          this.prepare(frame);
          v.root.add(frame);
          v.model = frame;
          v.modelDome = node(m, 'antenna');
          v.procedural.visible = false;
        }
      }
      const p = Vec3.lerp(a.prevPos, a.pos, alpha, this.local);
      origin.place(p.x, p.y, p.z, v.root.position);
      bodyQuatToThree(Quat.slerp(a.prevQuat, a.quat, alpha, this.q), v.root.quaternion);

      if (a.system.rotatingDome) {
        v.procDome.rotation.z = a.rotodomeSpin;
        if (v.modelDome) v.modelDome.rotation.y = -a.rotodomeSpin;
      }

      const dead = !a.alive;
      if (dead !== v.wrecked) {
        v.wrecked = dead;
        for (const mat of v.materials) {
          mat.color.setHex(mat.userData.baseColor as number).multiplyScalar(dead ? 0.25 : 1);
        }
      }
    }
  }

  clear(): void {
    for (const v of this.views.values()) {
      this.scene.remove(v.root);
      disposeObject(v.root);
    }
    this.views.clear();
  }

  private build(a: Awacs): View {
    const root = new THREE.Group();
    root.name = `awacs:${a.id}`;
    const procedural = new THREE.Group();
    procedural.name = 'awacs-procedural';
    root.add(procedural);

    const add = (g: THREE.BufferGeometry, m: THREE.Material, parent: THREE.Object3D = procedural) => {
      const mesh = new THREE.Mesh(g, m);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      parent.add(mesh);
      return mesh;
    };
    // Fuselage (body x forward, y right, z down)
    add(new THREE.CylinderGeometry(2.1, 2.0, 42, 16).rotateZ(Math.PI / 2), this.paint);
    add(new THREE.ConeGeometry(2.0, 4.5, 16).rotateZ(-Math.PI / 2), this.paint).position.x = 23.2;
    // Swept wing & horizontal tail
    const wing = add(new THREE.BoxGeometry(5.5, 44, 0.55), this.paint);
    wing.position.set(1.5, 0, 0.4);
    const htail = add(new THREE.BoxGeometry(3.2, 14, 0.35), this.paint);
    htail.position.set(-19.5, 0, -1.6);
    const vtail = add(new THREE.BoxGeometry(5.2, 0.4, 8.8), this.paint);
    vtail.position.set(-18.5, 0, -5.6);
    // 4 turbofan pods under wings
    for (const y of [-15, -9, 9, 15]) {
      const eng = add(new THREE.CylinderGeometry(0.72, 0.65, 4.2, 12).rotateZ(Math.PI / 2), this.dark);
      eng.position.set(0.5, y, 2.1);
    }
    // Rotodome struts + rotating radome disc on dorsal spine (body -z = up)
    for (const y of [-1.4, 1.4]) {
      const strut = add(new THREE.BoxGeometry(2.2, 0.35, 3.6), this.paint);
      strut.position.set(-9.5, y, -3.4);
    }
    const procDome = new THREE.Group();
    procDome.position.set(-9.5, 0, -5.4);
    add(new THREE.CylinderGeometry(4.6, 4.6, 1.4, 24).rotateX(Math.PI / 2), this.domeMat, procDome);
    // White stripe across rotodome so rotation is clearly visible
    add(new THREE.BoxGeometry(9.0, 1.1, 1.45), this.paint, procDome);
    procedural.add(procDome);

    this.scene.add(root);
    const view: View = { root, procedural, procDome, model: null, modelDome: null, materials: [], wrecked: false };
    this.views.set(a, view);
    return view;
  }
}
