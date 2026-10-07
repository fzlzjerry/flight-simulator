/**
 * 6-DOF rigid body, flat-earth NED inertial frame, body axes FRD, quaternion attitude (body → NED).
 *
 *   m (v̇ + ω × v) = F            (body axes, F includes gravity)
 *   I ω̇ + ω × (I ω + h) = M      (h: internal angular momentum, e.g. engine rotor)
 *   q̇ = ½ q ⊗ (0, ω)
 *   ṗ = R_nb v
 *
 * The state lives in #private fields: the ONLY ways to change it are `step()` (integration of forces and
 * moments) and `spawn()` (initial conditions). Everything else reads copies.
 */
import { Vec3 } from '../math/vec3';
import { Quat } from '../math/quat';
import type { Mat3 } from '../math/mat3';

export interface BodyState {
  pos: Vec3; // NED position (m)
  vel: Vec3; // body-axis velocity (m/s)
  quat: Quat; // body → NED
  omega: Vec3; // body angular rate (rad/s)
}

export const newBodyState = (): BodyState => ({ pos: new Vec3(), vel: new Vec3(), quat: new Quat(), omega: new Vec3() });

export const copyBodyState = (src: Readonly<BodyState>, dst: BodyState): BodyState => {
  dst.pos.copy(src.pos);
  dst.vel.copy(src.vel);
  dst.quat.copy(src.quat);
  dst.omega.copy(src.omega);
  return dst;
};

export interface ForceMoment {
  F: Vec3; // total force, body axes (N)
  M: Vec3; // total moment about CG, body axes (N·m)
}

/** Called at every integration stage with a COPY of the stage state; must fill out.F / out.M. */
export type ForceFunction = (s: Readonly<BodyState>, out: ForceMoment) => void;

export interface MassProps {
  mass: number;
  inertia: Mat3;
  inertiaInv: Mat3;
  /** internal angular momentum (body axes), e.g. engine rotors */
  h: Vec3;
}

interface Deriv {
  dpos: Vec3;
  dvel: Vec3;
  dq: Quat;
  domega: Vec3;
}
const newDeriv = (): Deriv => ({ dpos: new Vec3(), dvel: new Vec3(), dq: new Quat(0, 0, 0, 0), domega: new Vec3() });

export class RigidBody6DOF {
  #pos = new Vec3();
  #vel = new Vec3();
  #quat = new Quat();
  #omega = new Vec3();
  #time = 0;

  // scratch
  private readonly stage = newBodyState();
  private readonly k = [newDeriv(), newDeriv(), newDeriv(), newDeriv()];
  private readonly fm: ForceMoment = { F: new Vec3(), M: new Vec3() };
  private readonly tmp = new Vec3();
  private readonly tmp2 = new Vec3();
  private readonly qw = new Quat();
  /** force/moment from the first stage of the last step (for observers) */
  readonly lastForces: ForceMoment = { F: new Vec3(), M: new Vec3() };

  get time(): number {
    return this.#time;
  }

  /** Set initial conditions (spawn / reset). */
  spawn(s: Readonly<BodyState>): void {
    this.#pos.copy(s.pos);
    this.#vel.copy(s.vel);
    this.#quat.copy(s.quat).normalize();
    this.#omega.copy(s.omega);
  }

  /**
   * Multiplayer only: the state of an aircraft another machine flies, as its owner sent it, `dt` after the last one.
   * The one exception to "only integration moves the body" — this body is not integrated here at all — and unlike
   * `spawn` its clock moves on (the observables, the effects and the effector caches key on it).
   */
  place(s: Readonly<BodyState>, dt: number): void {
    this.spawn(s);
    this.#time += dt;
  }

  /** Copy the current state into `out`. */
  read(out: BodyState): BodyState {
    out.pos.copy(this.#pos);
    out.vel.copy(this.#vel);
    out.quat.copy(this.#quat);
    out.omega.copy(this.#omega);
    return out;
  }

  /** Allocating snapshot (convenience for tests / UI). */
  snapshot(): BodyState {
    return this.read(newBodyState());
  }

  private derivative(s: BodyState, mp: MassProps, forces: ForceFunction, d: Deriv, record: boolean): void {
    forces(s, this.fm);
    if (record) {
      this.lastForces.F.copy(this.fm.F);
      this.lastForces.M.copy(this.fm.M);
    }
    // ṗ = R v
    s.quat.rotate(s.vel, d.dpos);
    // v̇ = F/m − ω × v
    Vec3.cross(s.omega, s.vel, this.tmp);
    d.dvel.set(this.fm.F.x / mp.mass - this.tmp.x, this.fm.F.y / mp.mass - this.tmp.y, this.fm.F.z / mp.mass - this.tmp.z);
    // ω̇ = I⁻¹ (M − ω × (Iω + h))
    mp.inertia.mulVec(s.omega, this.tmp).add(mp.h);
    Vec3.cross(s.omega, this.tmp, this.tmp2);
    this.tmp.copy(this.fm.M).sub(this.tmp2);
    mp.inertiaInv.mulVec(this.tmp, d.domega);
    // q̇ = ½ q ⊗ (0, ω)
    this.qw.set(0, s.omega.x, s.omega.y, s.omega.z);
    Quat.multiply(s.quat, this.qw, d.dq);
    d.dq.w *= 0.5;
    d.dq.x *= 0.5;
    d.dq.y *= 0.5;
    d.dq.z *= 0.5;
  }

  private setStage(d: Deriv | null, h: number): BodyState {
    const s = this.stage;
    s.pos.copy(this.#pos);
    s.vel.copy(this.#vel);
    s.quat.copy(this.#quat);
    s.omega.copy(this.#omega);
    if (d) {
      s.pos.addScaled(d.dpos, h);
      s.vel.addScaled(d.dvel, h);
      s.quat.set(s.quat.w + d.dq.w * h, s.quat.x + d.dq.x * h, s.quat.y + d.dq.y * h, s.quat.z + d.dq.z * h).normalize();
      s.omega.addScaled(d.domega, h);
    }
    return s;
  }

  /** Classic RK4 step. Mass properties are held constant during the step. */
  step(dt: number, mp: MassProps, forces: ForceFunction): void {
    const [k1, k2, k3, k4] = this.k;
    this.derivative(this.setStage(null, 0), mp, forces, k1, true);
    this.derivative(this.setStage(k1, dt / 2), mp, forces, k2, false);
    this.derivative(this.setStage(k2, dt / 2), mp, forces, k3, false);
    this.derivative(this.setStage(k3, dt), mp, forces, k4, false);
    const w = dt / 6;
    const comb = (a: number, b: number, c: number, e: number) => (a + 2 * b + 2 * c + e) * w;
    this.#pos.set(
      this.#pos.x + comb(k1.dpos.x, k2.dpos.x, k3.dpos.x, k4.dpos.x),
      this.#pos.y + comb(k1.dpos.y, k2.dpos.y, k3.dpos.y, k4.dpos.y),
      this.#pos.z + comb(k1.dpos.z, k2.dpos.z, k3.dpos.z, k4.dpos.z),
    );
    this.#vel.set(
      this.#vel.x + comb(k1.dvel.x, k2.dvel.x, k3.dvel.x, k4.dvel.x),
      this.#vel.y + comb(k1.dvel.y, k2.dvel.y, k3.dvel.y, k4.dvel.y),
      this.#vel.z + comb(k1.dvel.z, k2.dvel.z, k3.dvel.z, k4.dvel.z),
    );
    this.#quat
      .set(
        this.#quat.w + comb(k1.dq.w, k2.dq.w, k3.dq.w, k4.dq.w),
        this.#quat.x + comb(k1.dq.x, k2.dq.x, k3.dq.x, k4.dq.x),
        this.#quat.y + comb(k1.dq.y, k2.dq.y, k3.dq.y, k4.dq.y),
        this.#quat.z + comb(k1.dq.z, k2.dq.z, k3.dq.z, k4.dq.z),
      )
      .normalize();
    this.#omega.set(
      this.#omega.x + comb(k1.domega.x, k2.domega.x, k3.domega.x, k4.domega.x),
      this.#omega.y + comb(k1.domega.y, k2.domega.y, k3.domega.y, k4.domega.y),
      this.#omega.z + comb(k1.domega.z, k2.domega.z, k3.domega.z, k4.domega.z),
    );
    this.#time += dt;
  }

  /**
   * Evaluate the state derivative at the current state without integrating (used by trim and the FCS
   * to predict accelerations). Returns linear acceleration (body, incl. −ω×v) and angular acceleration.
   */
  accelerations(mp: MassProps, forces: ForceFunction, outVdot: Vec3, outWdot: Vec3): void {
    const d = this.k[0];
    this.derivative(this.setStage(null, 0), mp, forces, d, false);
    outVdot.copy(d.dvel);
    outWdot.copy(d.domega);
  }
}
