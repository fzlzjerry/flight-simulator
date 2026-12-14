/**
 * Camera rig. Works in NED (float64): computes the camera position and a forward/up pair, then the App
 * makes the camera position the floating origin. Views:
 *   chase  — third person; Mouse Aim: looks along the (lagged) aim direction; Full Real: behind the jet
 *   cockpit — pilot eye point, body-fixed (+ free look)
 *   flyby  — fixed point ahead of the flight path, re-placed after the jet passes
 */
import * as THREE from 'three';
import { Vec3 } from '../../sim/math/vec3';
import { Quat } from '../../sim/math/quat';
import type { BodyState } from '../../sim/body/RigidBody6DOF';
import type { AimState } from '../../control/AimState';
import { nedToThree } from '../frames';

export type ViewMode = 'chase' | 'cockpit' | 'flyby';
export const VIEW_MODES: ViewMode[] = ['chase', 'cockpit', 'flyby'];

export class CameraRig {
  /** camera NED position (float64) */
  readonly pos = new Vec3();
  readonly fwd = new Vec3(1, 0, 0);
  readonly up = new Vec3(0, 0, -1);
  view: ViewMode = 'chase';
  cockpitPitch = 0;
  /** chase distance multiplier (zoom) */
  zoom = 1;
  /** the player's chase distance setting (multiplies the zoom) */
  distanceScale = 1;
  /** a subject other than the aircraft (an ejected pilot): its size sets the chase distance instead of the jet's */
  subjectLength: number | null = null;
  aimLag = 0.18;
  private readonly smFwd = new Vec3(1, 0, 0);
  private readonly smUp = new Vec3(0, 0, -1);
  private readonly flybyPos = new Vec3();
  private flybyValid = false;
  private readonly t1 = new Vec3();
  private readonly t2 = new Vec3();
  private readonly t3 = new Vec3();
  private readonly mtx = new THREE.Matrix4();
  private readonly vf = new THREE.Vector3();
  private readonly vu = new THREE.Vector3();
  private readonly vr = new THREE.Vector3();

  /** current CG in body (datum) coordinates — the state position is the CG, data points are datum-relative */
  readonly cg = new Vec3();

  constructor(
    private readonly length: number,
    private readonly pilotEye: Vec3,
  ) {}

  reset(s: Readonly<BodyState>): void {
    s.quat.rotate(this.t1.set(1, 0, 0), this.smFwd);
    this.smUp.set(0, 0, -1);
    this.flybyValid = false;
    this.pos.copy(s.pos).addScaled(this.smFwd, -this.length * 2.5);
  }

  update(dt: number, s: Readonly<BodyState>, aim: AimState, mouseAim: boolean): void {
    const k = 1 - Math.exp(-dt / Math.max(this.aimLag, 1e-3));
    const bodyFwd = s.quat.rotate(this.t1.set(1, 0, 0), this.t1);
    const bodyUp = s.quat.rotate(this.t2.set(0, 0, -1), this.t2);
    switch (this.view) {
      case 'chase': {
        let tf: Vec3, tu: Vec3;
        if (mouseAim || aim.freeLook) {
          tf = aim.viewDirection(this.t3);
          tu = aim.viewUp(new Vec3());
          if (!mouseAim) {
            // Full Real free look: orbit offsets relative to the jet's heading
            tf = this.orbit(bodyFwd, aim.lookYaw, aim.lookPitch);
            tu = new Vec3(0, 0, -1);
          }
        } else {
          tf = bodyFwd.clone();
          // keep the horizon mostly level but follow the jet through loops
          tu = Vec3.lerp(new Vec3(0, 0, -1), bodyUp, 0.35, new Vec3()).normalize();
        }
        lerpDir(this.smFwd, tf, k);
        // the up vector may turn round completely (the aim's frame righted after a Cobra): rotate it about the view
        // axis rather than lerp it (a lerp toward the opposite vector never moves)
        rotateToward(this.smUp, tu, k, this.smFwd);
        const dist = (this.subjectLength ?? this.length) * 2.4 * this.zoom * this.distanceScale + 6;
        this.fwd.copy(this.smFwd);
        orthoUp(this.fwd, this.smUp, this.up);
        this.pos.copy(s.pos).addScaled(this.fwd, -dist).addScaled(this.up, dist * 0.22);
        break;
      }
      case 'cockpit': {
        const eye = s.quat.rotate(Vec3.sub(this.pilotEye, this.cg), new Vec3());
        this.pos.copy(s.pos).add(eye);
        const pitch = this.cockpitPitch + aim.lookPitch;
        const f = aim.lookYaw || pitch ? this.orbitBody(s.quat, aim.lookYaw, pitch) : bodyFwd;
        this.fwd.copy(f);
        orthoUp(this.fwd, bodyUp, this.up);
        break;
      }
      case 'flyby': {
        const vNed = s.quat.rotate(s.vel, new Vec3());
        const sp = Math.max(vNed.length(), 1);
        const toJet = Vec3.sub(s.pos, this.flybyPos);
        if (!this.flybyValid || toJet.dot(vNed) / sp > this.length * 25 || toJet.length() > 4000) {
          // place ahead of the jet, offset sideways and slightly up
          const dir = Vec3.scale(vNed, 1 / sp);
          const side = Vec3.cross(dir, new Vec3(0, 0, 1)).normalize();
          this.flybyPos
            .copy(s.pos)
            .addScaled(dir, Math.min(sp * 3, 900))
            .addScaled(side, this.length * 3)
            .addScaled(new Vec3(0, 0, -1), this.length * 0.8);
          this.flybyValid = true;
        }
        this.pos.copy(this.flybyPos);
        this.fwd.copy(Vec3.sub(s.pos, this.flybyPos).normalize());
        orthoUp(this.fwd, new Vec3(0, 0, -1), this.up);
        break;
      }
    }
  }

  private orbit(baseFwd: Vec3, dyaw: number, dpitch: number): Vec3 {
    const hdg = Math.atan2(baseFwd.y, baseFwd.x) + dyaw;
    const el = Math.asin(Math.max(-1, Math.min(1, -baseFwd.z))) + dpitch;
    return new Vec3(Math.cos(el) * Math.cos(hdg), Math.cos(el) * Math.sin(hdg), -Math.sin(el));
  }

  private orbitBody(q: Quat, dyaw: number, dpitch: number): Vec3 {
    const v = new Vec3(Math.cos(dpitch) * Math.cos(dyaw), Math.cos(dpitch) * Math.sin(dyaw), -Math.sin(dpitch));
    return q.rotate(v, v);
  }

  /** Apply orientation to a three camera (positioned at the origin). */
  applyTo(camera: THREE.PerspectiveCamera): void {
    nedToThree(this.fwd.x, this.fwd.y, this.fwd.z, this.vf).normalize();
    nedToThree(this.up.x, this.up.y, this.up.z, this.vu);
    this.vr.crossVectors(this.vf, this.vu).normalize();
    this.vu.crossVectors(this.vr, this.vf).normalize();
    // camera looks down −Z: basis (x = right, y = up, z = −forward)
    this.mtx.makeBasis(this.vr, this.vu, this.vf.clone().negate());
    camera.quaternion.setFromRotationMatrix(this.mtx);
    camera.position.set(0, 0, 0);
    camera.updateMatrixWorld(true);
  }
}

function lerpDir(cur: Vec3, target: Vec3, k: number): void {
  cur.set(cur.x + (target.x - cur.x) * k, cur.y + (target.y - cur.y) * k, cur.z + (target.z - cur.z) * k);
  if (cur.lengthSq() < 1e-8) cur.copy(target);
  cur.normalize();
}

/** Rotate unit vector `cur` toward `target` by the fraction k of the angle between them (about `axisHint` if opposite). */
function rotateToward(cur: Vec3, target: Vec3, k: number, axisHint: Vec3): void {
  const c = Math.max(-1, Math.min(1, cur.dot(target)));
  const angle = Math.acos(c) * k;
  if (angle < 1e-9) return;
  const axis = Vec3.cross(cur, target, new Vec3());
  if (axis.lengthSq() < 1e-12) axis.copy(axisHint);
  axis.normalize();
  // Rodrigues: v cos θ + (a × v) sin θ + a (a·v)(1 − cos θ)
  const cs = Math.cos(angle),
    sn = Math.sin(angle);
  const ax = Vec3.cross(axis, cur, new Vec3());
  const d = axis.dot(cur);
  cur.set(
    cur.x * cs + ax.x * sn + axis.x * d * (1 - cs),
    cur.y * cs + ax.y * sn + axis.y * d * (1 - cs),
    cur.z * cs + ax.z * sn + axis.z * d * (1 - cs),
  );
  cur.normalize();
}

function orthoUp(fwd: Vec3, upHint: Vec3, out: Vec3): void {
  // up ⟂ fwd, closest to the hint
  const d = upHint.dot(fwd);
  out.copy(upHint).addScaled(fwd, -d);
  if (out.lengthSq() < 1e-6) {
    // hint parallel to fwd: pick any perpendicular
    out.set(fwd.z, 0, -fwd.x);
    if (out.lengthSq() < 1e-6) out.set(0, 1, 0);
  }
  out.normalize();
}
