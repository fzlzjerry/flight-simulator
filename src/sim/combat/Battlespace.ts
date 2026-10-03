/**
 * The battlespace: every aircraft in one world (missiles, shells and decoys join it later), stepped in lockstep at
 * the physics rate in a fixed order (entity id). Each aircraft has a team and a controller that produces its
 * PilotCommand every step — bots fly with an AI pilot; the player's aircraft has none here because the Simulation
 * steps it with the player's input. Snapshots serialise the state: what a later network layer sends, and what a
 * remote aircraft would be driven by.
 */
import type { Aircraft } from '../Aircraft';
import { newBodyState, copyBodyState, type BodyState } from '../body/RigidBody6DOF';
import type { PilotCommand } from '../control';
import { Vec3 } from '../math/vec3';
import { Quat } from '../math/quat';
import { SensorSuite } from './Sensors';

export interface AircraftController {
  /** stick, throttle and switches for the next physics step */
  command(self: AircraftEntity, world: Battlespace, dt: number): PilotCommand;
}

export class AircraftEntity {
  readonly kind = 'aircraft' as const;
  /** physics state before and after the last step (the renderer interpolates between them) */
  readonly prev: BodyState = newBodyState();
  readonly curr: BodyState = newBodyState();
  /** seconds since it crashed (NaN while it flies) */
  crashedFor = NaN;
  /** radar, IRST, eyes, RWR (updated by the battlespace at 10 Hz) */
  readonly sensors: SensorSuite;

  constructor(
    readonly id: number,
    readonly team: number,
    readonly name: string,
    readonly ac: Aircraft,
    public controller: AircraftController | null,
  ) {
    this.sensors = new SensorSuite(this);
    this.resync();
  }

  get alive(): boolean {
    return !this.ac.crashed;
  }

  /** after a spawn: no interpolation across it */
  resync(): void {
    this.ac.readState(this.curr);
    copyBodyState(this.curr, this.prev);
  }

  /** state at fraction `alpha` between the last two physics steps */
  interpolated(alpha: number, out: BodyState): BodyState {
    Vec3.lerp(this.prev.pos, this.curr.pos, alpha, out.pos);
    Vec3.lerp(this.prev.vel, this.curr.vel, alpha, out.vel);
    Vec3.lerp(this.prev.omega, this.curr.omega, alpha, out.omega);
    Quat.slerp(this.prev.quat, this.curr.quat, alpha, out.quat);
    return out;
  }
}

export interface AircraftSnapshot {
  id: number;
  team: number;
  name: string;
  type: string;
  pos: [number, number, number];
  vel: [number, number, number];
  quat: [number, number, number, number];
  omega: [number, number, number];
  throttle: number;
  crashed: boolean;
}

export interface BattleSnapshot {
  time: number;
  aircraft: AircraftSnapshot[];
}

export class Battlespace {
  readonly aircraft: AircraftEntity[] = [];
  time = 0;
  private nextId = 1;
  /** sensors run at 10 Hz */
  private sensorClock = 0;
  static readonly SENSOR_DT = 0.1;

  add(ac: Aircraft, team: number, name: string, controller: AircraftController | null): AircraftEntity {
    const e = new AircraftEntity(this.nextId++, team, name, ac, controller);
    this.aircraft.push(e);
    return e;
  }

  remove(e: AircraftEntity): void {
    const i = this.aircraft.indexOf(e);
    if (i >= 0) this.aircraft.splice(i, 1);
  }

  clear(): void {
    this.aircraft.length = 0;
    this.time = 0;
  }

  /** flying aircraft of other teams */
  hostiles(team: number): AircraftEntity[] {
    return this.aircraft.filter((e) => e.team !== team && e.alive);
  }

  /**
   * One physics step for every entity with a controller, in id order. The player's aircraft (no controller) is
   * stepped by the Simulation before this, so the bots see it where it is now.
   */
  step(dt: number): void {
    for (const e of this.aircraft) {
      copyBodyState(e.curr, e.prev);
      if (!e.controller) {
        // stepped by the Simulation already: just take its new state
        e.ac.readState(e.curr);
        continue;
      }
      if (e.ac.crashed) {
        e.crashedFor = Number.isNaN(e.crashedFor) ? 0 : e.crashedFor + dt;
      } else e.ac.step(dt, e.controller.command(e, this, dt));
      e.ac.readState(e.curr);
    }
    this.time += dt;
    this.sensorClock += dt;
    if (this.sensorClock >= Battlespace.SENSOR_DT) {
      this.sensorClock -= Battlespace.SENSOR_DT;
      this.updateSensors();
    }
  }

  /** every aircraft's detections, then every RWR (which needs everyone's radar state and locks) */
  updateSensors(): void {
    for (const e of this.aircraft) e.sensors.update(this);
    for (const e of this.aircraft) e.sensors.updateRwr(this);
  }

  snapshot(): BattleSnapshot {
    return {
      time: this.time,
      aircraft: this.aircraft.map((e) => {
        const s = e.curr;
        return {
          id: e.id,
          team: e.team,
          name: e.name,
          type: e.ac.data.id,
          pos: [s.pos.x, s.pos.y, s.pos.z],
          vel: [s.vel.x, s.vel.y, s.vel.z],
          quat: [s.quat.w, s.quat.x, s.quat.y, s.quat.z],
          omega: [s.omega.x, s.omega.y, s.omega.z],
          throttle: e.ac.cmd.throttle,
          crashed: e.ac.crashed,
        };
      }),
    };
  }
}
