/**
 * The tanker (Battlespace.tankers), procedural: a KC-135R-like airframe (41.5 m fuselage, 40 m swept wing, four
 * underslung turbofans, tail) in grey, the flying boom under the tail — its outer tube, ruddevators and telescoping
 * inner tube driven by the boom operator's elevation, azimuth and extension — and a refuelling pod under each wing
 * with its hose and drogue basket, trailing or pushed in by a receiver's probe. Built in the tanker's body frame
 * (x forward, y right, z down); no downloaded model.
 */
import * as THREE from 'three';
import type { Tanker } from '../../sim/combat/Tanker';
import { Vec3 } from '../../sim/math/vec3';
import { Quat } from '../../sim/math/quat';
import type { FloatingOrigin } from '../FloatingOrigin';
import { bodyQuatToThree } from '../frames';

interface View {
  root: THREE.Group; boomAz: THREE.Group; boomEl: THREE.Group; inner: THREE.Mesh;
  hoses: Record<'left' | 'right', { hose: THREE.Mesh; drogue: THREE.Group }>;
}

/** a flat tapered surface: root and tip leading edges (body frame), chords, thickness; `vertical` lays it in x–z */
function surface(rootLE: [number, number, number], rootChord: number, tipLE: [number, number, number], tipChord: number, thick: number): THREE.BufferGeometry {
  const [rx, ry, rz] = rootLE, [tx, ty, tz] = tipLE, h = thick / 2;
  const vertical = Math.abs(tz - rz) > Math.abs(ty - ry);
  const off = (x: number, y: number, z: number, s: number): number[] => (vertical ? [x, y + s, z] : [x, y, z + s]);
  const p = [
    off(rx, ry, rz, -h), off(rx - rootChord, ry, rz, -h), off(tx - tipChord, ty, tz, -h), off(tx, ty, tz, -h),
    off(rx, ry, rz, h), off(rx - rootChord, ry, rz, h), off(tx - tipChord, ty, tz, h), off(tx, ty, tz, h),
  ].flat();
  const idx = [0, 1, 2, 0, 2, 3, 4, 6, 5, 4, 7, 6, 0, 4, 5, 0, 5, 1, 1, 5, 6, 1, 6, 2, 2, 6, 7, 2, 7, 3, 3, 7, 4, 3, 4, 0];
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(p, 3)); g.setIndex(idx);
  const ng = g.toNonIndexed(); ng.computeVertexNormals(); g.dispose();
  return ng;
}

/** a body of revolution along x from a profile of (x, radius) */
function lathe(profile: [number, number][], segments = 20): THREE.BufferGeometry {
  const g = new THREE.LatheGeometry(profile.map(([x, r]) => new THREE.Vector2(Math.max(r, 0.01), x)), segments);
  g.rotateZ(-Math.PI / 2); // lathe axis y → body x
  return g;
}

export class TankerView {
  private readonly views = new Map<Tanker, View>();
  private readonly paint = new THREE.MeshStandardMaterial({ color: 0x8b9197, roughness: 0.55, metalness: 0.25 });
  private readonly dark = new THREE.MeshStandardMaterial({ color: 0x3a3e42, roughness: 0.6, metalness: 0.3 });
  private readonly hoseMaterial = new THREE.MeshStandardMaterial({ color: 0x1d1f21, roughness: 0.8 });
  private readonly v = new THREE.Vector3();
  private readonly a = new THREE.Vector3();
  private readonly b = new THREE.Vector3();
  private readonly local = new Vec3();
  private readonly q = new Quat();
  prepare: (root: THREE.Object3D) => void = () => {};

  constructor(private readonly scene: THREE.Scene) {}

  /** `alpha`: how far between the last two physics steps the frame is drawn */
  update(tankers: readonly Tanker[], alpha: number, origin: FloatingOrigin): void {
    for (const [t, v] of this.views) if (!tankers.includes(t)) { this.scene.remove(v.root); this.views.delete(t); }
    for (const t of tankers) {
      const v = this.views.get(t) ?? this.build(t);
      const p = Vec3.lerp(t.prevPos, t.pos, alpha, this.local);
      origin.place(p.x, p.y, p.z, v.root.position);
      bodyQuatToThree(Quat.slerp(t.prevQuat, t.quat, alpha, this.q), v.root.quaternion);
      v.boomAz.rotation.z = -t.boom.azimuth;
      v.boomEl.rotation.y = t.boom.elevation;
      // the inner tube slides out of the 8.5 m outer one
      v.inner.position.x = -(t.boom.length - 3.2);
      for (const side of ['left', 'right'] as const) {
        const { hose, drogue } = v.hoses[side];
        const pod = this.a.set(Tankerpod[side][0] - 1.4, Tankerpod[side][1], Tankerpod[side][2]);
        t.toLocal(t.drogues[side].pos, this.local);
        const end = this.b.set(this.local.x, this.local.y, this.local.z);
        const d = this.v.subVectors(end, pod), len = d.length();
        hose.position.copy(pod).addScaledVector(d, 0.5);
        hose.scale.set(1, len, 1);
        hose.quaternion.setFromUnitVectors(Y, d.normalize());
        drogue.position.copy(end);
        drogue.quaternion.setFromUnitVectors(X_NEG, this.v);
      }
    }
  }

  clear(): void {
    for (const v of this.views.values()) this.scene.remove(v.root);
    this.views.clear();
  }

  private build(t: Tanker): View {
    const root = new THREE.Group(); root.name = `tanker:${t.id}`;
    const add = (g: THREE.BufferGeometry, m: THREE.Material = this.paint, parent: THREE.Object3D = root) => {
      const mesh = new THREE.Mesh(g, m); mesh.castShadow = true; mesh.receiveShadow = true; parent.add(mesh); return mesh;
    };
    // fuselage: rounded nose, the parallel cabin, the tail cone (Ø 3.7 m, 41.5 m)
    add(lathe([[20.6, 0], [20.2, 0.9], [19.2, 1.45], [17.5, 1.8], [15.5, 1.85], [-9, 1.85], [-14, 1.5], [-18, 0.95], [-21, 0.35]], 24));
    // the swept wing (35°, 40 m span), the engines on pylons, the tailplane and the fin
    for (const s of [-1, 1]) {
      add(surface([3, s * 1.8, 0.7], 7.6, [3 - 0.7 * 18.1, s * 19.95, 0.1], 2.2, 0.45));
      for (const y of [7.2, 12.6]) {
        const le = 3 - 0.7 * (y - 1.8);
        const nacelle = add(lathe([[0, 0.55], [0.4, 0.85], [3.6, 0.82], [4.6, 0.55]], 16), this.dark);
        nacelle.position.set(le + 1.8 - 4.6, s * y, 1.9);
        add(surface([le - 0.5, s * y, 0.6], 3.2, [le - 0.2, s * y, 1.2], 3.6, 0.25), this.paint).position.set(0, 0, 0);
      }
      add(surface([-15.6, s * 1, -0.6], 4.2, [-19.2, s * 6.7, -0.9], 1.8, 0.25));
    }
    add(surface([-13.8, 0, -1.6], 6.4, [-19.4, 0, -8.6], 2.4, 0.3));
    // refuelling pods under the outer wing
    const hoses = {} as View['hoses'];
    for (const side of ['left', 'right'] as const) {
      const [x, y, z] = Tankerpod[side];
      add(lathe([[1.4, 0.05], [1.0, 0.33], [-1.0, 0.33], [-1.4, 0.2]], 14), this.dark).position.set(x, y, z);
      const hose = add(new THREE.CylinderGeometry(0.035, 0.035, 1, 6), this.hoseMaterial);
      const drogue = new THREE.Group();
      // the basket: a coupling and an open cone of canopy opening aft
      add(new THREE.CylinderGeometry(0.12, 0.12, 0.5, 10).rotateZ(Math.PI / 2), this.dark, drogue);
      const basket = add(new THREE.ConeGeometry(0.36, 0.7, 16, 1, true).rotateZ(-Math.PI / 2), this.hoseMaterial, drogue);
      basket.position.x = -0.5; (basket.material as THREE.MeshStandardMaterial).side = THREE.DoubleSide;
      root.add(drogue);
      hoses[side] = { hose, drogue };
    }
    // the flying boom: a fairing at the pivot, the 8.5 m outer tube with its ruddevators, the inner tube
    const boomAz = new THREE.Group(), boomEl = new THREE.Group();
    boomAz.position.set(-17, 0, 1.6); root.add(boomAz); boomAz.add(boomEl);
    add(new THREE.SphereGeometry(0.45, 12, 8), this.paint, boomAz);
    const outer = add(new THREE.CylinderGeometry(0.25, 0.3, 8.5, 12).rotateZ(Math.PI / 2), this.paint, boomEl); outer.position.x = -4.25;
    for (const s of [-1, 1]) {
      const fin = add(surface([0, 0, 0], 1.2, [-0.7, s * 1.9, -0.9], 0.6, 0.06), this.paint, boomEl); fin.position.set(-6.2, 0, 0);
    }
    const inner = add(new THREE.CylinderGeometry(0.14, 0.14, 6.5, 10).rotateZ(Math.PI / 2), this.dark, boomEl);
    this.prepare(root);
    this.scene.add(root);
    const view = { root, boomAz, boomEl, inner, hoses };
    this.views.set(t, view);
    return view;
  }
}

const Tankerpod = { left: [-8, -16.5, 0.9], right: [-8, 16.5, 0.9] } as const;
const Y = new THREE.Vector3(0, 1, 0), X_NEG = new THREE.Vector3(-1, 0, 0);
