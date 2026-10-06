/**
 * Photo mode's camera, with the world paused: `orbit` circles a subject (the player's jet, a bot, the tanker) at a
 * chosen distance — the mouse turns it round, the wheel moves it in and out; `free` flies anywhere — the mouse looks,
 * the flight keys move it (forward/back, left/right, up/down), faster with the throttle-up key held. It starts where
 * the flight camera was. NED, float64, like the rig.
 */
import { Vec3 } from '../../sim/math/vec3';
import { clamp } from '../../sim/units';

export type PhotoMode = 'orbit' | 'free';
export interface PhotoMoves { forward: number; right: number; up: number; fast: boolean }

export class PhotoCamera {
  active = false;
  mode: PhotoMode = 'orbit';
  readonly pos = new Vec3();
  readonly fwd = new Vec3(1, 0, 0);
  readonly up = new Vec3(0, 0, -1);
  /** the view direction's heading and elevation (rad) */
  yaw = 0;
  pitch = 0;
  distance = 30;
  /** which subject the orbit circles (an index the caller cycles) */
  subject = 0;

  enter(camPos: Vec3, camFwd: Vec3, subjectPos: Vec3): void {
    this.active = true; this.mode = 'orbit'; this.subject = 0;
    this.pos.copy(camPos);
    const toSubject = Vec3.sub(subjectPos, camPos);
    const d = toSubject.length();
    this.distance = clamp(d, 6, 3000);
    this.setDirection(d > 1 ? toSubject.scale(1 / d) : camFwd);
  }

  exit(): void { this.active = false; }

  /** mouse movement (px): turn the view (orbit: round the subject) */
  look(dx: number, dy: number): void {
    this.yaw += dx * 0.004;
    this.pitch = clamp(this.pitch - dy * 0.004, -1.5, 1.5);
  }

  /** wheel travel (px): the orbit distance */
  zoom(wheel: number): void { this.distance = clamp(this.distance * Math.exp(wheel * 0.0015), 4, 5000); }

  /** switch orbit ↔ free; free starts where the orbit camera is */
  toggleMode(): void { this.mode = this.mode === 'orbit' ? 'free' : 'orbit'; }

  update(dt: number, subjectPos: Vec3 | null, moves: PhotoMoves): void {
    const cp = Math.cos(this.pitch);
    this.fwd.set(cp * Math.cos(this.yaw), cp * Math.sin(this.yaw), -Math.sin(this.pitch));
    if (this.mode === 'orbit' && subjectPos) this.pos.copy(subjectPos).addScaled(this.fwd, -this.distance);
    else {
      const speed = (moves.fast ? 300 : 30) * dt, right = new Vec3(-Math.sin(this.yaw), Math.cos(this.yaw), 0);
      this.pos.addScaled(this.fwd, moves.forward * speed).addScaled(right, moves.right * speed);
      this.pos.z -= moves.up * speed;
    }
    // up: the world's, square to the view
    this.up.set(0, 0, -1).addScaled(this.fwd, this.fwd.z);
    if (this.up.lengthSq() < 1e-6) this.up.set(1, 0, 0);
    this.up.normalize();
  }

  private setDirection(d: Vec3): void {
    this.yaw = Math.atan2(d.y, d.x);
    this.pitch = Math.asin(clamp(-d.z, -1, 1));
  }
}
