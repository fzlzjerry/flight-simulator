/**
 * Afterburning turbofan.
 *  - Thrust: tables of (alt_m, mach) for idle/MIL/MAX (N), or a Mattingly-style lapse model.
 *    Power level P ∈ [0,100]: 0–50 idle→MIL, 50–100 MIL→MAX AB (Stevens & Lewis convention).
 *  - Spool dynamics: Stevens & Lewis F-16 power-lag model (slow large transients, AB light-off via the
 *    P2 = 60 / 40 trick) + optional extra AB light-off delay.
 *  - Fuel: TSFC(M, θ) × thrust; flame-out when no fuel or engine switched off (thrust exactly 0).
 *  - Thrust vectoring: direction rotated by the TVC effector deflections (handled by Aircraft).
 */
import { Table } from '../table';
import { isa, type AtmosphereState } from '../atmosphere';
import type { AircraftData, TableData } from '../data/schema';
import { Vec3 } from '../math/vec3';
import { DEG } from '../units';

type EngineData = AircraftData['propulsion']['engines'][number];

export class Engine {
  readonly id: string;
  readonly pos: Vec3;
  readonly axis: Vec3;
  readonly data: EngineData;
  /** power level 0..100 */
  power = 0;
  /** commanded power level */
  powerCmd = 0;
  /** net thrust along the (vectored) nozzle axis, N */
  thrust = 0;
  fuelFlow = 0; // kg/s
  running = true;
  /**
   * start sequence (0…1, NaN when not starting): the starter (jet fuel starter / APU air) spins the engine up, it lights
   * at ~20 % and accelerates to idle — ~30 s on the ground; in flight the windmilling engine relights faster
   */
  starting = Number.NaN;
  /** set true to force zero thrust (engine cut / energy tests) */
  cutoff = false;
  /** seconds the engine has continuously been in the AB region */
  private abTimer = 0;
  /** effective afterburner light-off gate 0 or 1 currently producing thrust */
  abFraction = 0;
  /** nozzle metal thermal soak 0..1 (heats quickly in MIL/AB, cools slowly after throttle chop) */
  nozzleHeat = 0;
  private readonly tIdle?: Table;
  private readonly tMil?: Table;
  private readonly tMax?: Table;
  private rundownTime = Infinity;
  private rundownThrust = 0;
  private rundownH = 0;
  private readonly tableEdges: { alt: number; rho: number }[] = [];
  readonly tvcCant: number;
  /** multiplicative thrust knob (installation factor calibration) */
  thrustScale = 1;

  constructor(data: EngineData, tables: Record<string, TableData> | undefined) {
    this.id = data.id;
    this.data = data;
    this.pos = Vec3.from(data.pos_m);
    this.axis = Vec3.from(data.axis).normalize();
    this.tvcCant = (data.tvc?.planeCant_deg ?? 0) * DEG;
    if (data.thrust.model === 'table') {
      const get = (id: string) => {
        const t = tables?.[id];
        if (!t) throw new Error(`Engine ${data.id}: missing thrust table '${id}'`);
        if (t.args[0] !== 'alt_m' || t.args[1] !== 'mach') throw new Error(`Engine table '${id}' must have args [alt_m, mach]`);
        return new Table(t.bp, t.data, t.extrapolate);
      };
      this.tIdle = get(data.thrust.idle);
      this.tMil = get(data.thrust.mil);
      this.tMax = get(data.thrust.max);
      for (const t of [this.tIdle, this.tMil, this.tMax]) {
        const alt = t.bp[0][t.bp[0].length - 1];
        this.tableEdges.push({ alt, rho: isa(alt).rho });
      }
    }
  }

  /** Thrust levels (N) at the given atmosphere/Mach: [idle, mil, max]. */
  levels(atm: AtmosphereState, mach: number, out: [number, number, number] = [0, 0, 0]): [number, number, number] {
    const th = this.data.thrust;
    if (th.model === 'table') {
      const sample = (t: Table, i: number) => {
        const e = this.tableEdges[i];
        return atm.alt <= e.alt ? t.lookup2(atm.alt, mach) : t.lookup2(e.alt, mach) * Math.min(1, atm.rho / e.rho);
      };
      out[0] = sample(this.tIdle!, 0);
      out[1] = sample(this.tMil!, 1);
      out[2] = sample(this.tMax!, 2);
    } else {
      const m2 = 1 + 0.2 * mach * mach;
      const theta0 = atm.theta * m2;
      const delta0 = atm.delta * Math.pow(m2, 3.5);
      const TR = th.throttleRatio;
      const lapse = (k: number) => (theta0 <= TR ? delta0 : delta0 * Math.max(0, 1 - (k * (theta0 - TR)) / theta0));
      out[0] = th.sls.idle_N * atm.delta * (1 - 2.0 * mach - 1.4 * mach * mach) * th.installFactor;
      out[1] = th.sls.mil_N * lapse(3.8) * th.installFactor;
      out[2] = th.sls.max_N * lapse(3.5) * th.installFactor;
    }
    out[0] *= this.thrustScale;
    out[1] *= this.thrustScale;
    out[2] *= this.thrustScale;
    return out;
  }

  private readonly lv: [number, number, number] = [0, 0, 0];

  /** Thrust for a given power level (no dynamics). */
  thrustAt(atm: AtmosphereState, mach: number, power: number, abFraction = 1): number {
    const [idle, mil, max] = this.levels(atm, mach, this.lv);
    if (power <= 50) return idle + (mil - idle) * power * 0.02;
    return mil + (max - mil) * (power - 50) * 0.02 * abFraction;
  }

  /** Map throttle lever (0..throttle.max, AB above abDetent) to commanded power level. */
  static leverToPower(lever: number, abDetent: number, max: number): number {
    if (lever <= abDetent) return 50 * Math.max(0, lever) / abDetent;
    return 50 + (50 * Math.min(lever - abDetent, max - abDetent)) / (max - abDetent);
  }

  /** Inverse of leverToPower. */
  static powerToLever(power: number, abDetent: number, max: number): number {
    if (power <= 50) return (power / 50) * abDetent;
    return abDetent + ((power - 50) / 50) * (max - abDetent);
  }

  /** Begin the start sequence (a stopped engine with fuel; not when shut off by `cutoff`). False if it cannot start. */
  start(fuelAvailable: boolean): boolean {
    if (this.running || this.cutoff || !fuelAvailable || !Number.isNaN(this.starting)) return false;
    this.starting = 0;
    return true;
  }

  /** Shut the engine down (fuel off): it spools down to a stop. */
  shutdown(): void {
    if (this.running) {
      this.rundownH = this.rotorH();
      this.rundownThrust = this.thrust;
      this.rundownTime = 0;
    }
    this.running = false; this.starting = Number.NaN;
  }

  /** Continuous afterburner stage 0..1 (scales linearly across power 50..100 once AB is lit). */
  get abStage(): number {
    return this.running && this.power > 50 ? Math.min(1, Math.max(0, (this.power - 50) * 0.02)) * this.abFraction : 0;
  }

  /** Instantaneous target nozzle thermal level 0..1 for current throttle/AB state. */
  private targetNozzleHeat(): number {
    if (!this.running || this.cutoff) return 0;
    const dry = Math.min(this.power, 50) / 50;
    return Math.min(1, 0.12 + 0.33 * dry + 0.55 * this.abStage);
  }

  reset(power: number): void {
    this.rundownTime = Infinity;
    this.rundownThrust = this.rundownH = 0;
    this.starting = Number.NaN;
    this.power = this.powerCmd = Math.min(Math.max(power, 0), 100);
    this.abTimer = this.power > 50 ? 1e3 : 0;
    this.abFraction = this.power > 50 ? 1 : 0;
    this.running = !this.cutoff;
    this.nozzleHeat = this.targetNozzleHeat();
  }

  private static rtau(dp: number): number {
    if (dp <= 25) return 1.0;
    if (dp >= 50) return 0.1;
    return 1.9 - 0.036 * dp;
  }

  /**
   * Advance spool dynamics and compute thrust & fuel flow.
   * @param powerCmd commanded power level 0..100
   * @param fuelAvailable whether there is fuel to burn
   */
  step(powerCmd: number, atm: AtmosphereState, mach: number, dt: number, fuelAvailable: boolean): void {
    this.powerCmd = powerCmd;
    if (this.cutoff || !fuelAvailable) {
      this.shutdown();
    }
    if (!this.running && !Number.isNaN(this.starting)) {
      // starting: the spool comes up to idle (faster in flight, the ram air helping); a fraction of idle thrust and fuel
      // flow once lit; it is running when it reaches idle
      if (this.cutoff || !fuelAvailable) { this.starting = Number.NaN; }
      else {
        this.starting = Math.min(1, this.starting + dt / (mach > 0.3 ? 12 : 30));
        const lit = Math.max(0, (this.starting - 0.2) / 0.8);
        this.power = 0; this.abFraction = 0;
        const idle = this.levels(atm, mach, this.lv)[0];
        this.thrust = idle * lit * lit;
        const tsfc = this.data.tsfc;
        this.fuelFlow = tsfc.dry_kgPerNs * (1 + tsfc.machSlope * mach) * Math.pow(atm.theta, tsfc.thetaExp) * Math.max(idle, 0) * lit;
        if (this.starting >= 1) { this.running = true; this.starting = Number.NaN; }
        return;
      }
    }
    if (!this.running) {
      this.rundownTime += dt;
      this.power = Math.max(0, this.power - 10 * dt);
      const windmillDrag = Math.min(0, this.levels(atm, mach, this.lv)[0]) * 0.35;
      const f = Math.max(0, 1 - this.rundownTime / (1.5 * (this.data.spool.timeScale ?? 1)));
      this.thrust = this.cutoff ? 0 : windmillDrag + (this.rundownThrust - windmillDrag) * f * f;
      this.fuelFlow = 0;
      this.abFraction = 0;
      this.nozzleHeat *= Math.exp(-dt / 18);
      return;
    }
    const ts = this.data.spool.timeScale ?? 1;
    const p1 = powerCmd;
    const p3 = this.power;
    let p2: number;
    let rate: number;
    if (p1 >= 50) {
      if (p3 >= 50) {
        rate = 5;
        p2 = p1;
      } else {
        p2 = 60;
        rate = Engine.rtau(p2 - p3);
      }
    } else if (p3 >= 50) {
      rate = 5;
      p2 = 40;
    } else {
      p2 = p1;
      rate = Engine.rtau(p2 - p3);
    }
    rate /= ts;
    // exact first-order step toward p2 at this rate (stable for any dt)
    this.power = p2 + (p3 - p2) * Math.exp(-rate * dt);
    // don't overshoot the actual command when approaching it
    if ((p3 <= p1 && this.power > p1 && p2 !== 60) || (p3 >= p1 && this.power < p1 && p2 !== 40)) this.power = p1;
    this.power = Math.min(Math.max(this.power, 0), 100);

    // the afterburner burns only while commanded: the power level overshoots 50 on its way up to an exact military
    // command (p2 = 60 above) and decays back from above, which lit a phantom afterburner (IR, plume, sound) at MIL
    const abCommanded = powerCmd > 50;
    if (this.power > 50 && abCommanded) this.abTimer += dt;
    else this.abTimer = 0;
    const delay = this.data.afterburner.lightOffDelay_s;
    this.abFraction = this.power > 50 && abCommanded && this.abTimer >= delay ? 1 : 0;
    const targetHeat = this.targetNozzleHeat();
    const tau = targetHeat > this.nozzleHeat ? 5 : 14;
    this.nozzleHeat += (targetHeat - this.nozzleHeat) * (1 - Math.exp(-dt / tau));

    this.evaluate(atm, mach);
  }

  /** Compute thrust and fuel flow for the current power level (no dynamics). */
  evaluate(atm: AtmosphereState, mach: number): void {
    if (!this.running || this.cutoff) {
      this.thrust = 0;
      this.fuelFlow = 0;
      return;
    }
    const [idle, mil, max] = this.levels(atm, mach, this.lv);
    let T: number;
    if (this.power <= 50) T = idle + (mil - idle) * this.power * 0.02;
    else T = mil + (max - mil) * (this.power - 50) * 0.02 * this.abFraction;
    this.thrust = T;
    // fuel flow
    const tsfc = this.data.tsfc;
    const corr = (1 + tsfc.machSlope * mach) * Math.pow(atm.theta, tsfc.thetaExp);
    const ffMil = tsfc.dry_kgPerNs * corr * Math.max(mil, 0);
    if (this.power <= 50) {
      const ffIdle = tsfc.dry_kgPerNs * corr * Math.max(Math.abs(idle), 0.05 * Math.max(mil, 0));
      this.fuelFlow = ffIdle + (ffMil - ffIdle) * this.power * 0.02;
    } else {
      const ffMax = tsfc.ab_kgPerNs * corr * Math.max(max, 0);
      this.fuelFlow = ffMil + (ffMax - ffMil) * (this.power - 50) * 0.02 * this.abFraction;
    }
  }

  get spoolFraction(): number {
    if (!this.running) return Number.isNaN(this.starting) ? 0 : 0.7 * this.starting;
    return 0.7 + 0.3 * Math.min(this.power, 50) / 50;
  }

  /** Rotor angular momentum magnitude (scales with spool speed ≈ 70% at idle, 100% at MIL+). */
  rotorH(): number {
    if (!this.running) return this.cutoff ? 0 : this.rundownH * Math.exp(-this.rundownTime / (4 * (this.data.spool.timeScale ?? 1)));
    return this.data.rotorH_kgm2s * this.spoolFraction;
  }

  /**
   * Thrust direction (body axes) for TVC deflections (rad). Positive pitch deflection rotates the thrust
   * vector about the (canted) +y axis → nose-down moment; positive yaw about the canted +z → nose-left.
   * The yaw deflection acts in the nozzle's own frame (applied first, then the pitch swivel turns it with the
   * nozzle): a nozzle swivelled 90° down still vectors sideways (F-35B 3BSM in the hover).
   */
  direction(tvcPitch: number, tvcYaw: number, out: Vec3): Vec3 {
    const c = Math.cos(this.tvcCant),
      s = Math.sin(this.tvcCant);
    // rotate the base axis about e_y = (0, -s, c) by tvcYaw, then about e_p = (0, c, s) by tvcPitch
    const a = this.axis;
    const rot = (v: Vec3, kx: number, ky: number, kz: number, ang: number) => {
      // Rodrigues
      const ca = Math.cos(ang),
        sa = Math.sin(ang);
      const dot = kx * v.x + ky * v.y + kz * v.z;
      const cx = ky * v.z - kz * v.y,
        cy = kz * v.x - kx * v.z,
        cz = kx * v.y - ky * v.x;
      return v.set(
        v.x * ca + cx * sa + kx * dot * (1 - ca),
        v.y * ca + cy * sa + ky * dot * (1 - ca),
        v.z * ca + cz * sa + kz * dot * (1 - ca),
      );
    };
    out.copy(a);
    if (tvcYaw !== 0) rot(out, 0, -s, c, tvcYaw);
    if (tvcPitch !== 0) rot(out, 0, c, s, tvcPitch);
    return out;
  }

  /**
   * Thrust point (body frame) for a pitch deflection: the nozzle exit rotated about the swivel pivot (`tvc.pivot_m`)
   * in the vectoring plane; without a pivot the exit stays put.
   */
  thrustPoint(tvcPitch: number, out: Vec3): Vec3 {
    const pv = this.data.tvc?.pivot_m;
    out.copy(this.pos);
    if (!pv || tvcPitch === 0) return out;
    const kx = 0,
      ky = Math.cos(this.tvcCant),
      kz = Math.sin(this.tvcCant);
    const vx = out.x - pv[0],
      vy = out.y - pv[1],
      vz = out.z - pv[2];
    const ca = Math.cos(tvcPitch),
      sa = Math.sin(tvcPitch);
    const dot = kx * vx + ky * vy + kz * vz;
    const cx = ky * vz - kz * vy,
      cy = kz * vx - kx * vz,
      cz = kx * vy - ky * vx;
    return out.set(
      pv[0] + vx * ca + cx * sa + kx * dot * (1 - ca),
      pv[1] + vy * ca + cy * sa + ky * dot * (1 - ca),
      pv[2] + vz * ca + cz * sa + kz * dot * (1 - ca),
    );
  }

  /** Sea-level-static MIL thrust (N, with the calibration knob): the reference of a STOVL lift system. */
  milSLS(): number {
    return this.levels(isa(0), 0, this.lv)[1];
  }
}
