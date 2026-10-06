/**
 * The tanker (Battlespace.tankers): the KC-135R airframe — the personal-use model (see privateModels) once it has
 * loaded, else a procedural one of the same layout (the `Tanker` constants) — with the refuelling equipment drawn here
 * either way, driven by the simulation:
 *  - the flying boom under the tail: a streamlined fairing at the hinge, the 8.5 m outer tube tapering aft, the two
 *    ruddevators in a V near its end, the telescoping inner tube and its nozzle — swung by the boom operator's
 *    elevation and azimuth, the nozzle at the length he commands;
 *  - a Mk 32B-style refuelling pod under each outer wing on its pylon, its ram-air turbine spinning at the nose, the
 *    hose running to the drogue — a coupling and a ribbed canopy basket — trailing, or pushed in by a probe.
 * Built in the tanker's body frame (x forward, y right, z down); the model, authored in three.js's frame, is turned in.
 */
import * as THREE from 'three';
import { Tanker } from '../../sim/combat/Tanker';
import { Vec3 } from '../../sim/math/vec3';
import { Quat } from '../../sim/math/quat';
import type { FloatingOrigin } from '../FloatingOrigin';
import { bodyQuatToThree } from '../frames';
import { privateModel, privateModelMissing } from '../privateModels';

interface View {
  root: THREE.Group; airframe: THREE.Group; model: THREE.Object3D | null;
  boomAz: THREE.Group; boomEl: THREE.Group; inner: THREE.Group;
  pods: Record<'left' | 'right', { turbine: THREE.Object3D; hose: THREE.Mesh; drogue: THREE.Group }>;
}

/** three.js's frame (x right, y up, z aft) seen from the body frame (x forward, y right, z down) */
const THREE_TO_BODY = new THREE.Quaternion().setFromRotationMatrix(
  new THREE.Matrix4().makeBasis(new THREE.Vector3(0, 1, 0), new THREE.Vector3(0, 0, -1), new THREE.Vector3(-1, 0, 0)),
);

/** a flat tapered surface: root and tip leading edges (body frame), chords, thickness; laid in x–z when it runs mostly vertical */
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

/** a body of revolution along x from a profile of (x, radius), in any order (laid aft to fore so it faces out) */
function lathe(profile: [number, number][], segments = 20): THREE.BufferGeometry {
  const pts = [...profile].sort((a, b) => a[0] - b[0]).map(([x, r]) => new THREE.Vector2(Math.max(r, 0.005), x));
  const g = new THREE.LatheGeometry(pts, segments);
  g.rotateZ(-Math.PI / 2); // lathe axis y → body x
  return g;
}

export class TankerView {
  private readonly views = new Map<Tanker, View>();
  private readonly paint = new THREE.MeshStandardMaterial({ color: 0x8b9197, roughness: 0.55, metalness: 0.25 });
  private readonly dark = new THREE.MeshStandardMaterial({ color: 0x3a3e42, roughness: 0.6, metalness: 0.3 });
  private readonly metal = new THREE.MeshStandardMaterial({ color: 0xb4b8bb, roughness: 0.3, metalness: 0.8 });
  private readonly hoseMaterial = new THREE.MeshStandardMaterial({ color: 0x1d1f21, roughness: 0.8 });
  private readonly canopy = new THREE.MeshStandardMaterial({ color: 0x2b2d30, roughness: 0.85, side: THREE.DoubleSide });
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
    const spin = (performance.now() / 1000) * 45;
    for (const t of tankers) {
      const v = this.views.get(t) ?? this.build(t);
      if (!v.model && !privateModelMissing('kc135r')) {
        const m = privateModel('kc135r');
        if (m) {
          const frame = new THREE.Group(); frame.name = 'tanker-model'; frame.quaternion.copy(THREE_TO_BODY); frame.add(m);
          this.prepare(frame);
          v.root.add(frame); v.model = frame; v.airframe.visible = false;
        }
      }
      const p = Vec3.lerp(t.prevPos, t.pos, alpha, this.local);
      origin.place(p.x, p.y, p.z, v.root.position);
      bodyQuatToThree(Quat.slerp(t.prevQuat, t.quat, alpha, this.q), v.root.quaternion);
      v.boomAz.rotation.z = -t.boom.azimuth;
      v.boomEl.rotation.y = t.boom.elevation;
      // the inner tube slides out of the 8.5 m outer one: the nozzle's tip at `length` from the hinge
      v.inner.position.x = -(t.boom.length - INNER);
      for (const side of ['left', 'right'] as const) {
        const { turbine, hose, drogue } = v.pods[side];
        turbine.rotation.x = spin;
        const pod = Tanker.PODS[side];
        const start = this.a.set(pod.x - POD_AFT, pod.y, pod.z);
        t.toLocal(t.drogues[side].pos, this.local);
        drogue.position.set(this.local.x, this.local.y, this.local.z);
        const d = this.v.subVectors(drogue.position, start).normalize();
        drogue.quaternion.setFromUnitVectors(X_NEG, d);
        // the hose ends at the coupling's front
        const end = this.b.copy(drogue.position).addScaledVector(d, -0.3), len = end.distanceTo(start);
        hose.position.copy(start).add(end).multiplyScalar(0.5);
        hose.scale.set(1, len, 1);
        hose.quaternion.setFromUnitVectors(Y, d);
      }
    }
  }

  clear(): void {
    for (const v of this.views.values()) this.scene.remove(v.root);
    this.views.clear();
  }

  private build(t: Tanker): View {
    const root = new THREE.Group(); root.name = `tanker:${t.id}`;
    const add = (g: THREE.BufferGeometry, m: THREE.Material, parent: THREE.Object3D) => {
      const mesh = new THREE.Mesh(g, m); mesh.castShadow = true; mesh.receiveShadow = true; parent.add(mesh); return mesh;
    };
    // ---- the procedural airframe, until (or unless) the model is there: fuselage, swept wing, four engines, tail
    const airframe = new THREE.Group(); airframe.name = 'tanker-procedural'; root.add(airframe);
    const N = Tanker.NOSE_X, T = Tanker.TAIL_X, Z = Tanker.AXIS_Z, S = Tanker.HALF_SPAN;
    add(lathe([[N, 0], [N - 0.4, 0.95], [N - 1.4, 1.55], [N - 3.2, 2.05], [N - 5.5, 2.2], [-9, 2.2], [-14, 1.8], [-18.5, 1.1], [T, 0.4]], 24), this.paint, airframe)
      .position.z = Z;
    for (const s of [-1, 1]) {
      const r = Tanker.wingAt(1.9), tip = Tanker.wingAt(S);
      add(surface([r.le, s * 1.9, r.z], r.chord, [tip.le, s * S, tip.z], tip.chord, 0.45), this.paint, airframe);
      // the engines on their pylons, at 10 and 16 m out
      for (const y of [10, 16]) {
        const w = Tanker.wingAt(y);
        add(lathe([[0, 0.55], [0.4, 0.9], [3.8, 0.86], [4.8, 0.55]], 16), this.dark, airframe).position.set(w.le + 2 - 4.8, s * y, w.z + 1.8);
        add(surface([w.le + 0.6, s * y, w.z + 1], 3.6, [w.le - 0.4, s * y, w.z + 0.2], 3, 0.25), this.paint, airframe);
      }
      add(surface([-15.8, s * 1, -1.9], 4.6, [-19.6, s * 7.3, -2.3], 2, 0.25), this.paint, airframe);
    }
    add(surface([-13.5, 0, -2], 6.4, [-19.6, 0, -9.9], 2.4, 0.3), this.paint, airframe);
    // ---- the refuelling pods on their pylons, the ram-air turbines, the hoses and drogues
    const pods = {} as View['pods'];
    for (const side of ['left', 'right'] as const) {
      const p = Tanker.PODS[side], w = Tanker.wingAt(Math.abs(p.y));
      add(lathe([[1.6, 0.08], [1.4, 0.28], [1.0, 0.38], [-1.0, 0.38], [-POD_AFT, 0.24]], 18), this.paint, root).position.set(p.x, p.y, p.z);
      add(surface([p.x + 0.9, p.y, p.z - 0.3], 1.7, [p.x + 0.6, p.y, w.z + 0.1], 1.6, 0.1), this.paint, root);
      const turbine = new THREE.Group(); turbine.position.set(p.x + 1.62, p.y, p.z);
      add(lathe([[0, 0.08], [0.12, 0.05], [0.18, 0.005]], 10), this.dark, turbine);
      for (let k = 0; k < 2; k++) add(new THREE.BoxGeometry(0.03, 0.56, 0.07), this.dark, turbine).rotation.x = (k * Math.PI) / 2;
      root.add(turbine);
      const hose = add(new THREE.CylinderGeometry(0.045, 0.045, 1, 8), this.hoseMaterial, root);
      // the drogue: the coupling, the canopy opening aft, its ribs and rim
      const drogue = new THREE.Group();
      add(lathe([[0.3, 0.07], [0.15, 0.13], [-0.25, 0.13]], 12), this.metal, drogue);
      const basket = add(new THREE.ConeGeometry(0.4, 0.75, 20, 1, true).rotateZ(-Math.PI / 2), this.canopy, drogue);
      basket.position.x = -0.55;
      for (let k = 0; k < 8; k++) {
        const a = (k * Math.PI) / 4;
        const rib = add(new THREE.BoxGeometry(0.85, 0.018, 0.018), this.metal, drogue);
        rib.position.set(-0.55, Math.cos(a) * 0.22, Math.sin(a) * 0.22); rib.rotation.set(a, 0, -0.49);
      }
      add(new THREE.TorusGeometry(0.4, 0.022, 6, 24).rotateY(Math.PI / 2), this.metal, drogue).position.x = -0.93;
      root.add(drogue);
      pods[side] = { turbine, hose, drogue };
    }
    // ---- the flying boom: the hinge fairing, the outer tube, the V ruddevators, the telescoping inner tube and nozzle
    const boomAz = new THREE.Group(), boomEl = new THREE.Group();
    boomAz.position.set(Tanker.BOOM_PIVOT.x, Tanker.BOOM_PIVOT.y, Tanker.BOOM_PIVOT.z); root.add(boomAz); boomAz.add(boomEl);
    add(lathe([[1.4, 0.05], [0.8, 0.4], [-0.6, 0.45], [-1.4, 0.3]], 16), this.paint, boomAz);
    add(lathe([[0, 0.32], [-1.2, 0.3], [-8.5, 0.21]], 14), this.paint, boomEl);
    for (const s of [-1, 1]) add(surface([-5.7, 0, 0.1], 1.3, [-6.4, s * 1.95, -0.9], 0.6, 0.07), this.paint, boomEl);
    const inner = new THREE.Group(); boomEl.add(inner);
    add(lathe([[0, 0.14], [-INNER + 0.5, 0.14]], 12), this.metal, inner);
    add(lathe([[-INNER + 0.5, 0.17], [-INNER + 0.2, 0.17], [-INNER, 0.08]], 12), this.dark, inner);
    this.prepare(root);
    this.scene.add(root);
    const view: View = { root, airframe, model: null, boomAz, boomEl, inner, pods };
    this.views.set(t, view);
    return view;
  }
}

/** the inner tube's length to the nozzle's tip (m) — inside the outer tube at the shortest and longest boom */
const INNER = 7.5;
/** the pod's tail behind its centre, where the hose comes out (m) */
const POD_AFT = 1.6;
const Y = new THREE.Vector3(0, 1, 0), X_NEG = new THREE.Vector3(-1, 0, 0);
