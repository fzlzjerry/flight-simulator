/**
 * Mouse Aim with the keyboard mixed in. The mouse always moves the aim; a held flight key takes over its own stick
 * axis only, and the instructor keeps flying the others:
 *  - pitch / yaw keys: the aim is carried along with the nose (its offset from the nose — what the mouse set — is
 *    kept, and the mouse can still move it), so the instructor never fights the keys and nothing snaps back on
 *    release; when the pitch keys are released the aim moves with the nose to where the jet settles (its flight path
 *    raised by the 1-g angle of attack — in a hard pull the nose is far above the path) and rides with that point
 *    until the g has unloaded, so the instructor neither pushes nor keeps pulling;
 *  - roll keys: the aim stays put (the instructor keeps pulling toward it) and the instructor rolls on from the bank
 *    the keys left once they are released.
 * A released axis hands over to the instructor from the stick the keys left (no step).
 */
import type { Aircraft } from '../sim/Aircraft';
import { Quat } from '../sim/math/quat';
import { Vec3 } from '../sim/math/vec3';
import { G0, clamp, lerp, smoothstep } from '../sim/units';
import type { AimState } from './AimState';
import { alphaOneG, type Instructor } from './Instructor';

/** stick value of a held key axis, or null when no key of that axis is held */
export interface KeyAxes {
  pitch: number | null;
  roll: number | null;
  yaw: number | null;
}

export interface MixedStick {
  pitch: number;
  roll: number;
  yaw: number;
  /** the pitch comes from the instructor (it never pulls through a switched-off α limiter) */
  pitchByInstructor: boolean;
}

const HANDOVER_SECONDS = 0.25;

export class MouseAimMixer {
  stabilized = true;
  private readonly sampled = new Vec3();
  private remaining = 0;
  private stickRemaining = 0;
  private recentMotion = 0;
  /** after the pitch keys are released: the aim rides with the settling point until the g has unloaded (s left) */
  private settle = 0;
  private handover = 0;
  private readonly settleDir = new Vec3();
  private readonly prevSettle = new Vec3();
  /** key axes held at the previous physics step, and the stick sent then */
  private readonly lastKey = { pitch: false, roll: false, yaw: false };
  private readonly lastStick = { pitch: 0, roll: 0, yaw: 0 };
  private readonly nose = new Vec3();
  private readonly prevNose = new Vec3();
  private readonly dir = new Vec3();
  private readonly axis = new Vec3();
  private readonly rq = new Quat();
  private readonly st = { pos: new Vec3(), vel: new Vec3(), quat: new Quat(), omega: new Vec3() };

  constructor(
    private readonly aim: AimState,
    private readonly instructor: Instructor,
  ) {}

  /** a loop in progress: the aim went over the top, and the jet is not yet upright again on the way down */
  private looping = false;

  /** Start over (spawn, mode change): nothing is carried. */
  reset(): void {
    this.remaining = this.stickRemaining = this.recentMotion = 0;
    this.sampled.set(0, 0, 0);
    this.instructor.aimFollowsJet = this.instructor.aimOverTop = false;
    this.looping = false;
    this.settle = this.handover = 0;
    // kept, the first step after a respawn "released" the keys of the last flight and seeded the instructor with their
    // stick (a pull held into a crash came back as a g kick)
    this.lastKey.pitch = this.lastKey.roll = this.lastKey.yaw = false;
    this.lastStick.pitch = this.lastStick.roll = this.lastStick.yaw = 0;
  }

  private follow(keys: KeyAxes, ac: Aircraft, dt: number): void {
    ac.readState(this.st);
    const q = this.st.quat;
    q.rotate(this.nose.set(1, 0, 0), this.nose);
    const carried = this.lastKey.pitch || this.lastKey.yaw;
    if (carried) this.swing(this.prevNose, this.nose, this.handover > 0 ? this.settleDir : undefined);
    if (carried || keys.pitch !== null || keys.yaw !== null) this.prevNose.copy(this.nose);
    if (this.lastKey.pitch && keys.pitch === null) {
      // pitch keys released: the aim moves with the nose to the settling point (keeping the mouse's offset) and the
      // instructor restarts there from the stick the keys left
      this.prevSettle.copy(this.nose);
      this.instructor.reset(this.lastStick);
      this.settle = 2;
      this.handover = this.stabilized ? HANDOVER_SECONDS : 0;
    } else if (keys.pitch !== null || (keys.yaw !== null && !this.lastKey.yaw)) {
      this.settle = this.handover = 0;
    }
    if (this.settle <= 0 && this.handover <= 0) return;
    if (this.settle > 0) {
      // where the jet settles: the nose lowered toward the flight path to the 1-g angle of attack, plus the turn the
      // path still makes while the g unloads (≈ path rate × 0.35 s)
      const o = ac.obs;
      const lead = (G0 / Math.max(o.V, 40)) * (o.nz - o.gRatio * Math.cos(o.gamma)) * 0.35;
      const d = o.alpha - alphaOneG(o, ac.nzPerAlpha()) - lead;
      q.rotate(this.settleDir.set(Math.cos(d), 0, Math.sin(d)), this.settleDir);
      this.settle = keys.yaw !== null || o.nz < 1.3 * o.gRatio ? 0 : this.settle - dt;
    }
    this.handover = Math.max(0, this.handover - dt);
    const blend = smoothstep(HANDOVER_SECONDS, 0, this.handover);
    const next = Vec3.lerp(this.prevNose, this.settleDir, blend, this.nose).normalize();
    this.swing(this.prevSettle, next);
    this.prevSettle.copy(next);
  }

  frame(keys: KeyAxes, ac: Aircraft, dt: number, physicsRateStick = false): void {
    ac.readState(this.st);
    const q = this.st.quat;
    q.rotate(this.nose.set(1, 0, 0), this.nose);
    // a nose that went past the vertical and came back (Cobra) left the aim's frame upside down: right it
    const offset = Math.acos(clamp(this.nose.dot(this.aim.direction(this.dir)), -1, 1));
    const jetUp = -q.rotate(this.dir.set(0, 0, -1), this.dir).z;
    this.aim.uprightIfLevel(jetUp, offset);
    // the loop lasts while the aim is over the top and, after the aim passes straight down, until the jet is upright
    // again: on the way down the jet still flies inverted toward an aim "behind" it by heading, and planning that as a
    // level reversal rolled it half over in the dive
    this.looping = Math.cos(this.aim.pitch) < 0 || (this.looping && jetUp < 0.3);
    const alignment = this.sampled.dot(this.aim.direction(this.dir));
    const manual = !this.stabilized || this.following(keys) || keys.roll !== null;
    const window = clamp(dt, 0, 0.05);
    this.stickRemaining = this.stabilized && !physicsRateStick ? window : 0;
    this.remaining = manual || alignment < Math.cos(window) ? 0 : window;
    if (manual) this.recentMotion = 0;
    else if (alignment < 1 - 1e-12 && this.sampled.lengthSq() > 0) this.recentMotion = 1;
  }

  private following(keys: KeyAxes): boolean {
    return keys.pitch !== null || keys.yaw !== null || this.lastKey.pitch || this.lastKey.yaw || this.settle > 0 || this.handover > 0;
  }

  /** rotate the aim by the swing that takes direction a to direction b (no twist about them) */
  private swing(a: Vec3, b: Vec3, direction?: Vec3): void {
    const c = clamp(a.dot(b), -1, 1);
    this.axis.copy(a).cross(b);
    const s = this.axis.length();
    if (s < 1e-9) return;
    const h = 0.5 * Math.atan2(s, c);
    this.axis.scale(Math.sin(h) / s);
    this.rq.set(Math.cos(h), this.axis.x, this.axis.y, this.axis.z);
    const v = direction ?? this.aim.direction(this.dir);
    this.rq.rotate(v, v);
    if (!direction) this.aim.pointAt(v);
  }

  /** Once per physics step: the instructor's stick with the held key axes taking over theirs. */
  command(keys: KeyAxes, ac: Aircraft, dt: number, limiterOn: boolean, out: MixedStick): MixedStick {
    this.instructor.aimFollowsJet = this.following(keys);
    if (this.instructor.aimFollowsJet) this.follow(keys, ac, dt);
    // an axis just released continues from the keys' stick
    if (keys.pitch === null && this.lastKey.pitch) this.instructor.seed('pitch', this.lastStick.pitch);
    if (keys.roll === null && this.lastKey.roll) this.instructor.seed('roll', this.lastStick.roll);
    if (keys.yaw === null && this.lastKey.yaw) this.instructor.seed('yaw', this.lastStick.yaw);
    this.instructor.aimOverTop = this.looping;
    const goal = this.aim.direction(this.dir);
    if (this.handover > 0) this.swing(this.prevSettle, this.settleDir, goal);
    const first = this.sampled.lengthSq() === 0;
    if (this.remaining > dt) Vec3.lerp(this.sampled, goal, dt / this.remaining, this.sampled).normalize();
    else this.sampled.copy(goal);
    this.remaining = Math.max(0, this.remaining - dt);
    const o = this.instructor.update(this.sampled, ac, dt, limiterOn, this.recentMotion);
    this.recentMotion = Math.max(0, this.recentMotion - dt);
    const k = this.stickRemaining > dt ? dt / this.stickRemaining : 1;
    this.stickRemaining = Math.max(0, this.stickRemaining - dt);
    const start = first ? o : this.lastStick;
    out.pitch = keys.pitch === null ? o.pitch : lerp(start.pitch, keys.pitch, k);
    out.roll = keys.roll === null ? o.roll : lerp(start.roll, keys.roll, k);
    out.yaw = keys.yaw === null ? o.yaw : lerp(start.yaw, keys.yaw, k);
    out.pitchByInstructor = keys.pitch === null;
    this.lastKey.pitch = keys.pitch !== null;
    this.lastKey.roll = keys.roll !== null;
    this.lastKey.yaw = keys.yaw !== null;
    this.lastStick.pitch = out.pitch;
    this.lastStick.roll = out.roll;
    this.lastStick.yaw = out.yaw;
    return out;
  }
}
