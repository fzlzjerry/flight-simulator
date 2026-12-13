/**
 * The brake parachute as drawn (sim: `DragChute`): a riser from the tail to the confluence of the rigging lines, the
 * lines fanning out to the skirt, and the cruciform canopy — four cloth arms, its mouth toward the jet and its crown
 * cupped aft, orange and white — one or two of them side by side. Streamed, it opens from a narrow bundle to its full
 * span in about a second and flutters; released or torn away, it is left in the world, sinks to the runway and lies
 * there collapsed for a while. Built in the aircraft's body frame (x forward, y right, z down) under its root.
 */
import * as THREE from 'three';
import type { DragChute } from '../../sim/gear/DragChute';
import type { DragChuteData } from '../../sim/data/schema';
import type { Aircraft } from '../../sim/Aircraft';
import type { BodyState } from '../../sim/body/RigidBody6DOF';
import type { FloatingOrigin } from '../FloatingOrigin';
import { bodyQuatToThree } from '../frames';
import { disposeObject } from '../dispose';
import { Vec3 } from '../../sim/math/vec3';
import { lerp, smoothstep } from '../../sim/units';
import type { Terrain } from '../../sim/World';

/** the riser climbs this much from the tail toward the canopy (rad): the canopy rides clear of the runway */
const RISER_UP = 0.12;
/** a released chute lies on the runway this long (s) */
const LIE_S = 40;

function canopyGeometry(radius: number, armWidth: number, depth: number): THREE.BufferGeometry {
  // four arms, each a grid along the arm (s) and across it (t); x = −depth·(1 − (s/R)²): the crown aft, the skirt forward
  const pos: number[] = [], col: number[] = [], idx: number[] = [];
  const white = new THREE.Color(0xe9e5dc), orange = new THREE.Color(0xd8642a);
  const NS = 8, NT = 3;
  for (let a = 0; a < 4; a++) {
    const ang = (a * Math.PI) / 2, dy = Math.cos(ang), dz = Math.sin(ang), py = -dz, pz = dy;
    const c = a % 2 ? orange : white, base = pos.length / 3;
    for (let i = 0; i <= NS; i++) {
      const s = (i / NS) * radius, x = -depth * (1 - (s / radius) ** 2);
      for (let j = 0; j <= NT; j++) {
        const t = (j / NT - 0.5) * armWidth;
        pos.push(x, s * dy + t * py, s * dz + t * pz);
        // a darker hem band at the skirt
        const k = i === NS ? 0.75 : 1;
        col.push(c.r * k, c.g * k, c.b * k);
      }
    }
    for (let i = 0; i < NS; i++) for (let j = 0; j < NT; j++) {
      const p = base + i * (NT + 1) + j;
      idx.push(p, p + NT + 1, p + 1, p + 1, p + NT + 1, p + NT + 2);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  g.setIndex(idx); g.computeVertexNormals();
  return g;
}

export class DragChuteView {
  /** under the aircraft root, at the risers' attachment */
  readonly group = new THREE.Group();
  private readonly canopies: THREE.Group[] = [];
  private readonly lines: THREE.LineSegments;
  private readonly lineGeom: THREE.BufferGeometry;
  private readonly cloth: THREE.MeshStandardMaterial;
  private readonly lineMat: THREE.LineBasicMaterial;
  private readonly lineLen: number;
  private readonly radius: number;
  private left: { obj: THREE.Group; n: number; e: number; d: number; wind: Vec3; air: Vec3; bottom: number; t: number } | null = null;
  private readonly flow = new Vec3();
  private time = 0;
  private readonly v = new THREE.Vector3();

  constructor(private readonly data: DragChuteData) {
    // the canopy's span from its area: a cruciform of arms `w` wide spanning 2R has area 4·R·w − w² ≈ the given area
    const w = Math.sqrt(data.area_m2) * 0.42;
    this.radius = (data.area_m2 + w * w) / (4 * w);
    this.lineLen = this.radius * 1.95;
    this.cloth = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.9, side: THREE.DoubleSide });
    this.lineMat = new THREE.LineBasicMaterial({ color: 0x9a948a });
    const geom = canopyGeometry(this.radius, w, this.radius * 0.45);
    const spread = data.count > 1 ? this.radius * 0.95 : 0;
    for (let i = 0; i < data.count; i++) {
      const c = new THREE.Group();
      const m = new THREE.Mesh(geom, this.cloth); m.castShadow = true; c.add(m);
      c.userData.offset = data.count > 1 ? (i === 0 ? -spread : spread) : 0;
      this.canopies.push(c); this.group.add(c);
    }
    // the riser and, per canopy, eight lines from the confluence to the arm tips' corners
    const segs = 1 + data.count * 8;
    this.lineGeom = new THREE.BufferGeometry();
    this.lineGeom.setAttribute('position', new THREE.BufferAttribute(new Float32Array(segs * 6), 3));
    this.lines = new THREE.LineSegments(this.lineGeom, this.lineMat);
    this.lines.frustumCulled = false;
    this.group.add(this.lines);
    this.group.position.set(data.attach_m[0], data.attach_m[1], data.attach_m[2]);
    this.group.visible = false;
    this.group.name = 'dragChute';
  }

  update(chute: DragChute, ac: Aircraft, s: Readonly<BodyState>, origin: FloatingOrigin, dt: number): void {
    this.time += dt;
    if (chute.state === 'stowed') {
      this.group.visible = false;
      if (this.left) this.dropLeft();
    } else if (chute.state === 'deployed') {
      if (this.left) this.dropLeft();
      const air = ac.airVelocity(s, this.flow);
      const yaw = Math.atan2(air.y, Math.max(air.x, 1));
      this.group.rotation.z = this.group.visible ? lerp(this.group.rotation.z, yaw, -Math.expm1(-dt / 0.35)) : yaw;
      this.group.visible = true;
      this.pose(chute.inflation, this.time);
    } else if (this.group.visible && !this.left) {
      this.leave(ac, s);
    }
    if (this.left) this.updateLeft(origin, ac.world.terrain, dt);
  }

  /** shape the streamed chute: the canopies `inflation` open, fluttering, riding behind and a little above the tail */
  private pose(inflation: number, t: number): void {
    const R = this.radius, riser = this.data.riser_m;
    const open = 0.12 + 0.88 * inflation;
    const cx = -(riser + this.lineLen), cz = -Math.sin(RISER_UP) * (riser + this.lineLen);
    const confluence = [-riser, 0, -Math.sin(RISER_UP) * riser];
    const p = this.lineGeom.getAttribute('position') as THREE.BufferAttribute;
    let k = 0;
    const seg = (a: number[], b: number[]) => { p.setXYZ(k++, a[0], a[1], a[2]); p.setXYZ(k++, b[0], b[1], b[2]); };
    seg([0, 0, 0], confluence);
    for (let i = 0; i < this.canopies.length; i++) {
      const c = this.canopies[i];
      const off = c.userData.offset as number;
      c.position.set(cx + (1 - inflation) * 4, off * inflation, cz);
      c.scale.set(1 + (1 - inflation) * 1.5, open, open);
      c.rotation.set(Math.sin(t * 3.1 + i) * 0.05, Math.sin(t * 2.3 + i * 2) * 0.03, Math.sin(t * 2.7 + i) * 0.04);
      c.updateMatrix();
      // the lines meet the skirt at each arm's two outer corners
      for (let a = 0; a < 4; a++) {
        const ang = (a * Math.PI) / 2, dy = Math.cos(ang), dz = Math.sin(ang);
        for (const side of [-1, 1]) {
          const w = Math.sqrt(this.data.area_m2) * 0.21 * side;
          this.v.set(0, R * dy - w * dz, R * dz + w * dy).applyMatrix4(c.matrix);
          seg(confluence, [this.v.x, this.v.y, this.v.z]);
        }
      }
    }
    p.needsUpdate = true;
  }

  /** released or torn away: the chute stays where it is in the world and falls to the runway */
  private leave(ac: Aircraft, s: Readonly<BodyState>): void {
    const scene = this.group.parent?.parent;
    if (!scene) { this.group.visible = false; return; }
    const obj = new THREE.Group();
    const rotation = bodyQuatToThree(s.quat, new THREE.Quaternion()).multiply(this.group.quaternion);
    const center = this.canopies[0].position.clone().setY(0).applyQuaternion(rotation);
    for (const c of this.canopies) {
      const m = (c.children[0] as THREE.Mesh).clone();
      m.position.copy(c.position).applyQuaternion(rotation).sub(center);
      m.quaternion.copy(rotation).multiply(c.quaternion);
      m.scale.copy(c.scale);
      obj.add(m);
    }
    // the chute's world position: the attachment in the world (NED), the root's frame turned like the jet
    const cg = ac.massModel.cg, a = this.data.attach_m;
    const r = s.quat.rotate(new Vec3(a[0] - cg.x, a[1] - cg.y, a[2] - cg.z), new Vec3());
    const air = s.quat.rotate(ac.airVelocity(s, this.flow), new Vec3());
    const wind = s.quat.rotate(s.vel, new Vec3()).sub(air);
    const bottom = -new THREE.Box3().setFromObject(obj, true).min.y;
    scene.add(obj);
    this.left = { obj, n: s.pos.x + r.x - center.z, e: s.pos.y + r.y + center.x, d: s.pos.z + r.z - center.y, wind, air, bottom, t: 0 };
    this.group.visible = false;
  }

  private updateLeft(origin: FloatingOrigin, terrain: Terrain, dt: number): void {
    const l = this.left!;
    l.t += dt;
    // it sinks to the runway over a few seconds, the canopies sagging flat
    const t = Math.min(3, l.t), f = smoothstep(0, 3, t);
    const coast = -0.35 * Math.expm1(-t / 0.35);
    const n = l.n + l.wind.x * t + l.air.x * coast;
    const e = l.e + l.wind.y * t + l.air.y * coast;
    l.obj.scale.y = lerp(1, 0.035, f);
    const down = -terrain.heightAt(n, e) - l.bottom * l.obj.scale.y - 0.01;
    origin.place(n, e, lerp(l.d, down, f), l.obj.position);
    if (l.t > LIE_S) this.dropLeft();
  }

  private dropLeft(): void {
    if (!this.left) return;
    this.left.obj.removeFromParent();
    this.left = null;
  }

  dispose(): void {
    this.dropLeft();
    this.group.removeFromParent();
    disposeObject(this.group);
  }
}
