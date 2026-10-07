/**
 * Fixed-step simulation driver, decoupled from the render frame rate.
 * The renderer calls `advance(frameDt)` once per frame; physics runs in whole steps of `dt`
 * (default 1/240 s) and the returned fraction is used to interpolate between the last two states.
 */
import type { Aircraft } from './Aircraft';
import { newBodyState, copyBodyState, type BodyState } from './body/RigidBody6DOF';
import { Vec3 } from './math/vec3';
import { Quat } from './math/quat';
import type { PilotCommand } from './control';
import type { Battlespace } from './combat/Battlespace';

export class Simulation {
  readonly dt: number;
  timeScale = 1;
  paused = false;
  /** a multiplayer game: the world runs on with the others' (no pause, no time scale) */
  locked = false;
  /** max physics steps per frame (avoids the spiral of death; excess time is dropped) */
  maxStepsPerFrame = 12;
  private acc = 0;
  readonly prev: BodyState = newBodyState();
  readonly curr: BodyState = newBodyState();
  /** physics steps executed in the last advance() */
  lastSteps = 0;
  /** wall time of the last advance's physics work, ms */
  lastPhysicsMs = 0;
  /** everything else in the world (bots and missiles), stepped right after this aircraft every step */
  battle: Battlespace | null = null;

  constructor(
    public aircraft: Aircraft,
    hz = 240,
  ) {
    this.dt = 1 / hz;
    this.resync();
  }

  /** Call after spawning/resetting the aircraft so interpolation doesn't blend across the reset. */
  resync(): void {
    this.aircraft.readState(this.curr);
    copyBodyState(this.curr, this.prev);
    this.acc = 0;
  }

  /**
   * Advance by a frame of real time; `command` is called once per physics step (so instructors and
   * FCS-facing logic run at the physics rate). Returns the interpolation fraction in [0,1].
   */
  advance(frameDt: number, command: () => PilotCommand): number {
    this.lastSteps = 0;
    if (this.paused && !this.locked) return 1;
    const t0 = performance.now();
    const scale = this.locked ? 1 : this.timeScale;
    this.acc += Math.min(Math.max(frameDt, 0), 0.25) * scale;
    // the step budget grows with the time scale (at a fixed 12, 4× ran at 3× at 60 fps and 1.5× at 30 fps)
    const maxSteps = Math.ceil(this.maxStepsPerFrame * Math.max(1, scale));
    while (this.acc >= this.dt && this.lastSteps < maxSteps) {
      this.stepOnce(command());
      this.acc -= this.dt;
    }
    if (this.lastSteps >= maxSteps) this.acc = 0;
    this.lastPhysicsMs = performance.now() - t0;
    return this.acc / this.dt;
  }

  /** Execute exactly one physics step (also used for single-stepping while paused). */
  stepOnce(cmd: PilotCommand): void {
    copyBodyState(this.curr, this.prev);
    this.aircraft.step(this.dt, cmd);
    this.aircraft.readState(this.curr);
    this.battle?.step(this.dt);
    this.lastSteps++;
  }

  /** Interpolated state at fraction `alpha` between the previous and current physics states. */
  interpolated(alpha: number, out: BodyState): BodyState {
    Vec3.lerp(this.prev.pos, this.curr.pos, alpha, out.pos);
    Vec3.lerp(this.prev.vel, this.curr.vel, alpha, out.vel);
    Vec3.lerp(this.prev.omega, this.curr.omega, alpha, out.omega);
    Quat.slerp(this.prev.quat, this.curr.quat, alpha, out.quat);
    return out;
  }
}
