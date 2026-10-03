/** Pilot (or instructor) command fed into the aircraft each step. Values are normalized. */
export interface PilotCommand {
  /** stick pitch −1..1, positive = aft (nose up) */
  pitch: number;
  /** stick roll −1..1, positive = right */
  roll: number;
  /** pedals −1..1, positive = right (nose right) */
  yaw: number;
  /** throttle lever 0..throttle.max (AB above abDetent) */
  throttle: number;
  /** gear handle down */
  gearDown: boolean;
  /** flaps 0..1 */
  flaps: number;
  /** speedbrake 0..1 */
  speedbrake: number;
  /** wheel brakes 0..1 (left, right) */
  brakeL: number;
  brakeR: number;
  /** AoA limiter engaged (only switchable on some aircraft) */
  alphaLimiter: boolean;
  /**
   * the stick pitch comes from the Mouse-Aim instructor, not the pilot: it never pulls through a switched-off α
   * limiter, and the FCS holds α below the aircraft's Mouse-Aim cap (`fcs.limits.mouseAimAlphaMax_deg`; post-stall
   * flight is the pilot's own input)
   */
  pitchByInstructor?: boolean;
  /** STOVL mode requested (aircraft with a lift system): converts below its conversion speed */
  stovl?: boolean;
  /** STOVL hover: vertical-speed input −1..1 (+ = up; the FCS flies it with the engine power) */
  climb?: number;
}

export const neutralCommand = (): PilotCommand => ({
  pitch: 0,
  roll: 0,
  yaw: 0,
  throttle: 0.8,
  gearDown: false,
  flaps: 0,
  speedbrake: 0,
  brakeL: 0,
  brakeR: 0,
  alphaLimiter: true,
});
