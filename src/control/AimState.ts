/**
 * Mouse-Aim state: a world-space aim direction driven by mouse deltas (FPS-style yaw/pitch with
 * unbounded pitch, so the aim can go over the top for loops), plus a free-look offset (C held) that
 * moves only the camera and leaves the aim frozen.
 */
import { Vec3 } from '../sim/math/vec3';
import { DEG, wrapPi } from '../sim/units';

export function zoomAimScale(fov: number, normalFov: number): number {
  return fov > 0 && fov < normalFov ? Math.tan(fov * DEG / 2) / Math.tan(normalFov * DEG / 2) : 1;
}

export class AimState {
  /** heading of the aim (rad, from north toward east) */
  yaw = 0;
  /** elevation of the aim (rad, + up); unbounded (|pitch| > π/2 = over the top) */
  pitch = 0;
  /** free-look offsets (rad) relative to the aim, camera only */
  lookYaw = 0;
  lookPitch = 0;
  freeLook = false;

  reset(heading: number, elevation: number): void {
    this.yaw = heading;
    this.pitch = elevation;
    this.lookYaw = this.lookPitch = 0;
    this.freeLook = false;
  }

  /**
   * Point the aim along a NED direction (the jet's nose while the pilot flies with the keys), keeping yaw/pitch
   * continuous: a direction past the vertical stays "over the top" instead of flipping the heading by 180°. Pitch is
   * compared modulo a full turn and continues from where it is, so a key-flown loop's bottom (pitch ≈ 270°) does not
   * jump to the other representation (yaw + 180°, the camera upside down and the mouse's yaw reversed).
   */
  pointAt(d: Vec3): void {
    const horizontal = Math.hypot(d.x, d.y);
    const pitch = Math.atan2(-d.z, horizontal);
    const yaw = horizontal < 1e-12 ? this.yaw : Math.atan2(d.y, d.x);
    const dy = Math.abs(wrapPi(yaw - this.yaw));
    const dp = wrapPi(pitch - this.pitch);
    const over = wrapPi(Math.PI - pitch - this.pitch);
    const inverted = Math.PI - dy + Math.abs(over) < dy + Math.abs(dp);
    this.yaw = inverted ? wrapPi(yaw + Math.PI) : yaw;
    this.pitch += inverted ? over : dp;
  }

  /**
   * Back to the upright frame after the nose has passed the vertical and come back on the same side (a Cobra, an
   * Immelmann rolled out, the bottom of a split-S): the aim is "over the top" (its frame — and the camera — upside
   * down) while the direction is well away from the vertical and the jet itself flies upright. The direction is
   * unchanged; only its yaw/pitch representation (and so the camera's up) flips. In a loop the jet is inverted at
   * the top, so the frame stays over the top there. Only with the jet on the aim (`offset` small): the mouse pulling a
   * loop puts the aim over the top 40° or more ahead of a nose still climbing upright — righted there, the mouse's "up"
   * turned round, the aim bounced back toward the vertical and the instructor rolled the jet over to chase it.
   * @param jetUp world-up component of the jet's own up axis (1 upright, −1 inverted)
   * @param offset angle between the jet's nose and the aim (rad)
   */
  uprightIfLevel(jetUp: number, offset = 0): void {
    const cp = Math.cos(this.pitch);
    if (cp >= 0 || jetUp < 0.3 || offset > (30 * Math.PI) / 180) return;
    const elev = Math.asin(Math.max(-1, Math.min(1, Math.sin(this.pitch))));
    if (Math.abs(elev) > (70 * Math.PI) / 180) return;
    this.yaw = Math.atan2(Math.sin(this.yaw + Math.PI), Math.cos(this.yaw + Math.PI));
    this.pitch = elev;
  }

  look(dx: number, dy: number, sensitivity: number, invertY: boolean): void {
    this.lookYaw += dx * sensitivity;
    this.lookPitch = Math.max(-1.45, Math.min(1.45, this.lookPitch + (invertY ? dy : -dy) * sensitivity));
  }

  /** Apply a mouse delta (px). */
  applyMouse(dx: number, dy: number, sensitivity: number, invertY: boolean): void {
    if (this.freeLook) return this.look(dx, dy, sensitivity, invertY);
    const sy = invertY ? 1 : -1;
    // when upside down (over the top) screen-right is world-left: flip yaw so it still feels natural
    const dp = sy * dy * sensitivity;
    const next = this.pitch + dp;
    const inverted = Math.cos(this.pitch) < 0;
    const crossesPole = inverted !== (Math.cos(next) < 0) || Math.abs(dp) >= Math.PI;
    const yawScale = crossesPole && Math.abs(dp) > 1e-8
      ? (Math.asin(Math.sin(next)) - Math.asin(Math.sin(this.pitch))) / dp
      : inverted ? -1 : 1;
    this.yaw = wrapPi(this.yaw + yawScale * dx * sensitivity);
    this.pitch = wrapPi(next);
  }

  /** Aim direction as a NED unit vector. */
  direction(out = new Vec3()): Vec3 {
    const cp = Math.cos(this.pitch);
    return out.set(cp * Math.cos(this.yaw), cp * Math.sin(this.yaw), -Math.sin(this.pitch));
  }

  /** Camera "up" for the aim frame (NED unit vector, ⟂ direction). */
  up(out = new Vec3()): Vec3 {
    const sp = Math.sin(this.pitch);
    return out.set(-sp * Math.cos(this.yaw), -sp * Math.sin(this.yaw), -Math.cos(this.pitch));
  }

  /** Camera view direction including free look (NED). */
  viewDirection(out = new Vec3()): Vec3 {
    const p = this.pitch + this.lookPitch,
      y = this.yaw + this.lookYaw;
    const cp = Math.cos(p);
    return out.set(cp * Math.cos(y), cp * Math.sin(y), -Math.sin(p));
  }

  viewUp(out = new Vec3()): Vec3 {
    const p = this.pitch + this.lookPitch,
      y = this.yaw + this.lookYaw;
    const sp = Math.sin(p);
    return out.set(-sp * Math.cos(y), -sp * Math.sin(y), -Math.cos(p));
  }
}
