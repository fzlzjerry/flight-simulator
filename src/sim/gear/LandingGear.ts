/**
 * Landing gear: one spring–damper strut + tyre per unit, evaluated inside the rigid-body force function
 * (so ground reactions are integrated by RK4 like every other force).
 *
 * Per unit (body frame FRD, datum coordinates from the data file):
 *  - strut along body +z from `attach_m`; uncompressed wheel contact point p0 = attach + length·ez
 *  - penetration of p0 below the terrain surface (vertical), converted to strut compression x = pen / cos(tilt)
 *  - normal force N = k·x + c·ẋ (damping faded in over the first 2 cm to avoid an impulsive touchdown spike),
 *    a stiff bump stop beyond the stroke, N ≥ 0 (the ground only pushes)
 *  - tyre: rolling direction = body x turned by the steering angle, projected on the ground plane.
 *    Longitudinal force −μx·N·sat(v_roll / v0) with μx = rolling + brake·(braking − rolling) (holds the
 *    aircraft at rest when braked); lateral force −μy·N·sat(slip / slip_sat), slip = v_side / max(|v_roll|, 1).
 *    sat(x) = x/√(1+x²) regularizes Coulomb friction (keeps the stiffest friction mode ≈ μ·g/v0 ≈ 100 s⁻¹,
 *    well inside RK4's stability limit at 240 Hz). The combined force is limited to the friction circle.
 * Forces act only when the gear is down and locked (gear position 1).
 */
import type { AircraftData } from '../data/schema';
import type { PilotCommand } from '../control';
import type { BodyState } from '../body/RigidBody6DOF';
import { SURFACE_UP, type Terrain } from '../World';
import { Vec3 } from '../math/vec3';
import { Actuator } from '../systems/Actuator';
import { clamp, DEG, smoothstep } from '../units';
import type { WeatherFront } from '../weather/Weather';

type GearData = AircraftData['gear'];

export interface GearCommand {
  /** nose-wheel steering −1..1 (positive = nose right), authority already faded with speed */
  steer: number;
  brakeL: number;
  brakeR: number;
}

export interface WheelState {
  id: string;
  contact: boolean;
  /** strut compression (m) */
  compression: number;
  /** normal force (N) */
  normal: number;
  /** contact-point velocity, world down component (m/s, positive = moving down) */
  sinkRate: number;
  /** contact point velocity along the rolling direction (m/s) */
  rollSpeed: number;
  treadSpeed: number;
  rotation: number;
  slipRatio: number;
  brakePressure: number;
  /** ground surface type under the wheel */
  surface: string;
  /** steering angle (rad) */
  steer: number;
}

interface Unit {
  id: string;
  p0: Vec3; // uncompressed contact point (body, datum coordinates)
  stroke: number;
  k: number;
  c: number;
  steerMax: number;
  radius: number;
  brakeSide: -1 | 0 | 1; // −1 left brake, +1 right brake, 0 no brake
  muRoll: number;
  muBrake: number;
  muLat: number;
}

const V0 = 0.05; // m/s, longitudinal friction regularization
const SLIP_SAT = 0.1; // rad, lateral slip at which ≈70 % of μ·N is reached
const DAMP_RAMP = 0.02; // m
const BUMP = 20; // bump-stop stiffness multiple
const STEER_RATE = 100 * DEG;

function linePressure(current: number, pedal: number, dt: number): number {
  const target = clamp(pedal, 0, 1);
  return current + (target - current) * -Math.expm1(-dt / (target > current ? 0.085 : 0.055));
}

const sat = (x: number) => x / Math.sqrt(1 + x * x);
const surfaceGrip = (surface: string) => surface === 'mud' ? 0.4 : surface === 'ground' || surface === 'grass' || surface === 'dirt' ? 0.6 : 1;

export class LandingGear {
  readonly units: Unit[];
  readonly wheels: WheelState[];
  readonly command: GearCommand = { steer: 0, brakeL: 0, brakeR: 0 };
  private readonly nose: number;
  private readonly steering: Actuator;
  /** longest reach of any wheel below the datum (m): skip ground checks above this height */
  readonly reach: number;
  private readonly r = new Vec3();
  private readonly w = new Vec3();
  private readonly vc = new Vec3();
  private readonly f = new Vec3();
  private readonly side = new Vec3();

  constructor(private readonly data: GearData, public weather?: Pick<WeatherFront, 'wetness'>) {
    this.units = data.units.map((u) => ({
      id: u.id,
      p0: new Vec3(u.attach_m[0], u.attach_m[1], u.attach_m[2] + u.length_m),
      stroke: u.stroke_m,
      k: u.k_Npm,
      c: u.c_Nspm,
      steerMax: (u.steerMax_deg ?? 0) * DEG,
      radius: u.tireRadius_m,
      brakeSide: u.brake ? (u.attach_m[1] < 0 ? -1 : 1) : 0,
      muRoll: u.rollingFriction,
      muBrake: u.brakeFriction,
      muLat: u.lateralFriction,
    }));
    this.wheels = this.units.map((u) => ({ id: u.id, contact: false, compression: 0, normal: 0, sinkRate: 0, rollSpeed: 0, treadSpeed: 0, rotation: 0, slipRatio: 0, brakePressure: 1, surface: '', steer: 0 }));
    this.nose = this.units.findIndex(u => u.steerMax > 0);
    const limit = this.units[this.nose]?.steerMax ?? 0;
    this.steering = new Actuator('noseWheel', -limit, limit, STEER_RATE, 0.08);
    this.reach = Math.max(...this.units.map((u) => Math.hypot(u.p0.x, u.p0.y, u.p0.z)), 1) + 2;
  }

  reset(): void {
    this.steering.reset(0);
    this.command.steer = this.command.brakeL = this.command.brakeR = 0;
    this.clearContacts();
    for (const w of this.wheels) { w.treadSpeed = w.rotation = 0; w.brakePressure = 1; }
  }

  clearContacts(): void {
    for (const w of this.wheels) {
      w.contact = false;
      w.normal = w.compression = w.sinkRate = w.rollSpeed = w.slipRatio = w.steer = 0;
      w.surface = '';
    }
  }

  get steeringAngle(): number | null {
    const nose = this.wheels[this.nose];
    return nose?.contact ? nose.steer : null;
  }

  drive(dt: number, pilot: PilotCommand, speed: number): void {
    const { nwsFade_ms: [lo, hi], nwsHighSpeed } = this.data;
    const cmd = this.command;
    const loaded = this.wheels[this.nose]?.contact;
    const authority = loaded ? 1 - (1 - nwsHighSpeed) * smoothstep(lo, hi, speed) : 0;
    const max = this.steering.max;
    const angle = this.steering.step(clamp(pilot.yaw, -1, 1) * authority * max, dt);
    cmd.steer = max > 0 ? angle / max : 0;
    cmd.brakeL = linePressure(cmd.brakeL, pilot.brakeL, dt);
    cmd.brakeR = linePressure(cmd.brakeR, pilot.brakeR, dt);
    this.advanceWheels(dt, cmd);
  }

  private grip(surface: string, speed: number): number {
    if (surface !== 'runway' || !this.weather?.wetness) return surfaceGrip(surface);
    const loss = 0.15 + 0.3 * smoothstep(5, 55, Math.abs(speed));
    return 1 - loss * clamp(this.weather.wetness, 0, 1);
  }

  advanceWheels(dt: number, cmd: GearCommand): void {
    for (let i = 0; i < this.wheels.length; i++) {
      const w = this.wheels[i], u = this.units[i];
      const brake = u.brakeSide < 0 ? cmd.brakeL : u.brakeSide > 0 ? cmd.brakeR : 0;
      const previous = w.treadSpeed;
      if (w.contact) {
        const target = Math.abs(w.rollSpeed) > 4 && w.slipRatio > 0.18 ? 0.4 : 1;
        w.brakePressure += (target - w.brakePressure) * -Math.expm1(-dt / (target < w.brakePressure ? 0.035 : 0.15));
        const grip = this.grip(w.surface, w.rollSpeed);
        const tread = w.rollSpeed * Math.max(0, 1 - 0.145 * brake * w.brakePressure / grip);
        w.treadSpeed += (tread - w.treadSpeed) * -Math.expm1(-dt / 0.055);
      } else {
        w.treadSpeed *= Math.exp(-dt * (1 + brake * 8));
        w.brakePressure = 1;
      }
      if (u.radius > 0) w.rotation = (w.rotation + 0.5 * dt * (previous + w.treadSpeed) / u.radius) % (2 * Math.PI);
    }
  }

  /**
   * Add the ground reactions for state `s` (CG position/velocity) to F/M (body axes, moment about the CG).
   * Returns the number of wheels in contact. With `record`, per-wheel results are stored in `wheels`.
   */
  evaluate(s: Readonly<BodyState>, cg: Vec3, terrain: Terrain, cmd: GearCommand, F: Vec3, M: Vec3, record: boolean): number {
    let n = 0;
    const q = s.quat;
    if (record) this.clearContacts();
    for (let i = 0; i < this.units.length; i++) {
      const u = this.units[i];
      const wh = this.wheels[i];
      // contact point relative to the CG, in body and world axes
      const r = this.r.copy(u.p0).sub(cg);
      const pw = q.rotate(r, this.w).add(s.pos);
      const hG = terrain.heightAt(pw.x, pw.y);
      const pen = pw.z + hG; // > 0: below the surface
      if (pen <= 0) continue;
      // strut axis (body +z) in world: cos(tilt) = its down component
      const ez = q.rotate(this.f.set(0, 0, 1), this.f);
      const up = terrain.normalAt?.(pw.x, pw.y) ?? SURFACE_UP;
      const cosT = Math.max(-ez.dot(up), 0.3);
      const x = pen * -up.z / cosT;
      // contact-point velocity (body → world)
      const vb = this.vc.copy(s.omega).cross(r).add(s.vel);
      const vw = q.rotate(vb, this.vc);
      // relative to the surface (a carrier's deck moves under the wheels)
      const sv = terrain.surfaceVelocity?.(pw.x, pw.y);
      if (sv) { vw.x -= sv[0]; vw.y -= sv[1]; }
      const sink = -vw.dot(up);
      const xDot = sink / cosT;
      let N = u.k * x + u.c * xDot * Math.min(1, x / DAMP_RAMP);
      if (x > u.stroke) N += BUMP * u.k * (x - u.stroke);
      if (N <= 0) continue;
      n++;
      // rolling / side directions on the local surface tangent
      const steer = u.steerMax * cmd.steer;
      const ex = q.rotate(this.f.set(Math.cos(steer), Math.sin(steer), 0), this.f);
      ex.addScaled(up, -ex.dot(up)).normalize();
      const side = Vec3.cross(ex, up, this.side);
      const vRoll = vw.dot(ex), vSide = vw.dot(side);
      const surface = terrain.surfaceAt?.(pw.x, pw.y) ?? 'runway';
      const grip = this.grip(surface, vRoll);
      const brake = u.brakeSide < 0 ? cmd.brakeL : u.brakeSide > 0 ? cmd.brakeR : 0;
      const roll = u.muRoll * (surfaceGrip(surface) < 1 ? 2 : 1);
      const pressure = Math.abs(vRoll) > 4 ? wh.brakePressure : 1;
      const muX = roll + Math.min(Math.max(brake, 0), 1) * pressure * (grip * u.muBrake - roll);
      let fRoll = -muX * N * sat(vRoll / V0);
      let fSide = -grip * u.muLat * N * sat(vSide / Math.max(Math.abs(vRoll), 1) / SLIP_SAT);
      const fMax = grip * Math.max(u.muBrake, u.muLat) * N;
      const fT = Math.hypot(fRoll, fSide);
      if (fT > fMax) {
        fRoll *= fMax / fT;
        fSide *= fMax / fT;
      }
      // world force (NED): tangential + normal (up = −z), → body
      const fw = ex.scale(fRoll).addScaled(side, fSide).addScaled(up, N);
      const fb = q.rotateInverse(fw, this.f);
      // application point: compressed contact point
      const ax = r.x,
        ay = r.y,
        az = r.z - Math.min(x, u.stroke);
      F.x += fb.x;
      F.y += fb.y;
      F.z += fb.z;
      M.x += ay * fb.z - az * fb.y;
      M.y += az * fb.x - ax * fb.z;
      M.z += ax * fb.y - ay * fb.x;
      if (record) {
        wh.contact = true;
        wh.compression = x;
        wh.normal = N;
        wh.sinkRate = sink;
        wh.rollSpeed = vRoll;
        wh.surface = surface;
        wh.slipRatio = Math.abs(vRoll) > 1 ? 1 - wh.treadSpeed / vRoll : 0;
        wh.steer = steer;
      }
    }
    return n;
  }

  /** Vertical (down) speed of each wheel's contact point and its height above the surface (for touchdown checks). */
  probe(s: Readonly<BodyState>, cg: Vec3, terrain: Terrain, out: { height: number; sink: number }[]): void {
    const q = s.quat;
    for (let i = 0; i < this.units.length; i++) {
      const u = this.units[i];
      const r = this.r.copy(u.p0).sub(cg);
      const pw = q.rotate(r, this.w).add(s.pos);
      const vb = this.vc.copy(s.omega).cross(r).add(s.vel);
      const vw = q.rotate(vb, this.vc);
      const up = terrain.normalAt?.(pw.x, pw.y) ?? SURFACE_UP;
      const sv = terrain.surfaceVelocity?.(pw.x, pw.y);
      if (sv) { vw.x -= sv[0]; vw.y -= sv[1]; }
      out[i].height = (-pw.z - terrain.heightAt(pw.x, pw.y)) * -up.z;
      out[i].sink = -vw.dot(up);
    }
  }
}
