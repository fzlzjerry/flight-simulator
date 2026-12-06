/**
 * STOVL lift system (data `propulsion.stovl`, F-35B style).
 *
 * Converted (`conv` → 1: doors open, fan clutch engaged), the driving engine's thrust becomes a total vertical lift
 * of lift_N × (engine thrust / its sea-level-static MIL thrust), shared between
 *  - the lift fan behind the cockpit (thrust along body −z),
 *  - the main nozzle swivelled down (the engine's TVC pitch effector; its exit rotates about the swivel pivot),
 *  - two roll posts in the wings (thrust along body −z).
 * Pitch control moves thrust between the fan and the main nozzle (split effector), roll control between the roll
 * posts, yaw control turns the swivelled nozzle sideways (the engine's TVC yaw effector, live only while converted).
 * Conventional (`conv` = 0) the engine is an ordinary one with its nozzle straight. The forces enter the aircraft's
 * force/moment sum like any other thrust, so the FCS sees the lift system's control power through the same plant
 * model it uses for the surfaces.
 */
import type { AircraftData } from '../data/schema';
import { Vec3 } from '../math/vec3';
import type { Engine } from './Engine';

type StovlData = NonNullable<AircraftData['propulsion']['stovl']>;

export class LiftSystem {
  jetGroundEffect = true;
  readonly data: StovlData;
  readonly engineIndex: number;
  /** conversion state: 0 conventional … 1 converted */
  conv = 0;
  /** lift system thrust per N of the engine's thrust (lift_N / the engine's sea-level-static MIL thrust) */
  liftPerThrust = 1;
  readonly fan: Vec3;
  readonly postR: Vec3;
  readonly postL: Vec3;
  private readonly splitIdx: number;
  private readonly postIdx: number;
  private readonly splitMax: number;
  private readonly postMax: number;

  constructor(data: StovlData, engines: readonly Engine[], effIndex: ReadonlyMap<string, number>, effMax: Float64Array) {
    this.data = data;
    this.engineIndex = engines.findIndex((e) => e.id === data.engine);
    if (this.engineIndex < 0) throw new Error(`stovl: unknown engine '${data.engine}'`);
    const eff = (id: string) => {
      const i = effIndex.get(id);
      if (i === undefined) throw new Error(`stovl: unknown effector '${id}'`);
      return i;
    };
    this.splitIdx = eff(data.splitEffector);
    this.postIdx = eff(data.rollPostEffector);
    this.splitMax = Math.max(effMax[this.splitIdx], 1e-9);
    this.postMax = Math.max(effMax[this.postIdx], 1e-9);
    this.fan = Vec3.from(data.liftFan_m);
    this.postR = Vec3.from(data.rollPost_m);
    this.postL = new Vec3(data.rollPost_m[0], -data.rollPost_m[1], data.rollPost_m[2]);
  }

  /** Set the thrust reference once the engine's calibration knob is known. */
  calibrate(engine: Engine): void {
    this.liftPerThrust = this.data.lift_N / Math.max(engine.milSLS(), 1);
  }

  /**
   * Move the conversion toward the request. Opening up (to STOVL) only below the conversion speed — above it the
   * request is held; closing (to conventional) always, and by itself well above the conversion speed.
   */
  stepConversion(requested: boolean, tas: number, dt: number): void {
    const step = dt / Math.max(this.data.conversion_s, 0.1);
    const vMax = this.data.convertMaxSpeed_ms;
    if (requested && tas <= vMax) this.conv = Math.min(1, this.conv + step);
    else if (!requested || tas > 1.1 * vMax) this.conv = Math.max(0, this.conv - step);
  }

  /** Vertical (body −z) thrust per N of engine thrust with the main nozzle at `swivel` (rad), at the current conversion. */
  verticalPerThrust(swivel: number): number {
    const c = this.conv,
      sh = this.data.shares,
      sd = Math.sin(swivel);
    return c * this.liftPerThrust * (sh.fan + sh.rollPosts + sh.main * sd) + (1 - c) * sd;
  }

  /** Normalized split command (−1..1, + = more fan) from the effector positions. */
  split(eff: Float64Array): number {
    return Math.max(-1, Math.min(1, eff[this.splitIdx] / this.splitMax));
  }

  /** Main-nozzle thrust (N) for the engine's thrust: all of it conventional, its share of the lift converted. */
  mainThrust(engineThrust: number, eff: Float64Array): number {
    const c = this.conv;
    if (c <= 0) return engineThrust;
    const share = this.data.shares.main - this.data.splitGain * this.split(eff);
    return (1 - c) * engineThrust + c * share * engineThrust * this.liftPerThrust;
  }

  /**
   * Lift-fan and roll-post thrusts (N, along body −z) for the engine's thrust: [fan, left post, right post].
   */
  verticalThrusts(engineThrust: number, eff: Float64Array, out: [number, number, number], height = Infinity): [number, number, number] {
    const c = this.conv;
    if (c <= 0) {
      out[0] = out[1] = out[2] = 0;
      return out;
    }
    const h = Math.max(0, height) / Math.max(Math.abs(this.postR.y), 0.1);
    const gain = this.jetGroundEffect ? 1 + 0.07 * Math.exp(-3 * h) - 0.035 * Math.exp(-h) : 1;
    const lift = c * engineThrust * this.liftPerThrust * gain;
    const sh = this.data.shares;
    const rp = Math.max(-1, Math.min(1, eff[this.postIdx] / this.postMax));
    out[0] = lift * (sh.fan + this.data.splitGain * this.split(eff));
    out[1] = 0.5 * lift * sh.rollPosts * (1 + rp);
    out[2] = 0.5 * lift * sh.rollPosts * (1 - rp);
    return out;
  }
}
