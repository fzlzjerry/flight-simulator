import type { Observables } from '../Aircraft';
import { A0, isa, RHO0 } from '../atmosphere';
import type { AircraftData } from '../data/schema';
import type { Engine } from '../propulsion/Engine';
import { clamp, DEG, KMH, smoothstep } from '../units';

type FlightSample = Pick<Observables, 'onGround' | 'nz' | 'mach' | 'qbar' | 'V' | 'alpha' | 'beta'>;

export interface FlightSystemsSnapshot {
  malfunctions: boolean;
  stress: number;
  wear: number;
  heat: number;
  electrical: number;
  hydraulic: number;
  controlAuthority: number;
  overG: boolean;
  overspeed: boolean;
  overheat: boolean;
  compressorStall: boolean;
  electricalLow: boolean;
  hydraulicLow: boolean;
}

const HOT = 0.9;

export class FlightSystems implements FlightSystemsSnapshot {
  malfunctions = false;
  stress = 0;
  wear = 0;
  heat = 0;
  electrical = 1;
  hydraulic = 1;
  overG = false;
  overspeed = false;
  /** Instantaneous structural load ratio (|nz| / limit) and speed ratio (max(M/Mmax, sqrt(q/qMax))). */
  loadRatio = 0;
  speedRatio = 0;

  private readonly maxMach: number;
  private readonly maxQ: number;
  private readonly cores: { heat: number; stalled: boolean; exposure: number }[];

  constructor(private readonly data: AircraftData, private readonly engines: readonly Engine[]) {
    this.cores = engines.map(() => ({ heat: 0, stalled: false, exposure: 0 }));
    let mach = 0, seaSpeed = 0;
    for (const t of data.performanceTargets) {
      if (t.metric !== 'vmaxLevel' || t.condition?.throttle === 'mil') continue;
      const a = isa(t.alt_m ?? 0).a;
      const speed = t.unit === 'mach' ? t.value * a : t.unit === 'km/h' ? t.value * KMH : t.value;
      mach = Math.max(mach, speed / a);
      if (!t.alt_m) seaSpeed = Math.max(seaSpeed, speed);
    }
    const diveMargin = 1.15;
    this.maxMach = (mach || 2) * diveMargin;
    this.maxQ = 0.5 * RHO0 * ((seaSpeed || 1.2 * A0) * diveMargin) ** 2;
  }

  get overheat(): boolean { return this.malfunctions && this.heat > HOT; }
  get compressorStall(): boolean { return this.malfunctions && this.cores.some(core => core.stalled); }
  get electricalLow(): boolean { return this.malfunctions && this.electrical < 0.5; }
  get hydraulicLow(): boolean { return this.malfunctions && this.hydraulic < 0.5; }
  get controlAuthority(): number {
    const powered = this.malfunctions ? 0.25 + 0.25 * this.electrical + 0.5 * this.hydraulic : 1;
    return powered * (1 - 0.35 * this.wear);
  }

  reset(): void {
    this.stress = this.wear = this.heat = 0;
    this.overG = this.overspeed = false;
    this.loadRatio = this.speedRatio = 0;
    for (const core of this.cores) { core.heat = core.exposure = 0; core.stalled = false; }
    this.electrical = this.hydraulic = this.engines.some(e => e.running && !e.cutoff) ? 1 : 0;
  }

  snapshot(): FlightSystemsSnapshot {
    const { malfunctions, stress, wear, heat, electrical, hydraulic, controlAuthority,
      overG, overspeed, overheat, compressorStall, electricalLow, hydraulicLow } = this;
    return { malfunctions, stress, wear, heat, electrical, hydraulic, controlAuthority,
      overG, overspeed, overheat, compressorStall, electricalLow, hydraulicLow };
  }

  powerLimit(i: number): number {
    if (!this.malfunctions) return 100;
    const core = this.cores[i];
    return core.stalled ? 0 : 100 - 50 * smoothstep(HOT, 1, core.heat);
  }

  step(dt: number, o: FlightSample, throttle: number): void {
    if (!Number.isFinite(dt) || dt <= 0) return;
    this.stepStructure(dt, o);
    const drive = this.stepEngines(dt, o, throttle);
    const generator = smoothstep(0.45, 0.68, drive), pump = smoothstep(0.2, 0.66, drive);
    this.electrical += clamp(generator - this.electrical, -dt / 14, dt / 1.5);
    this.hydraulic += clamp(pump - this.hydraulic, -dt / 6, dt / 2);
  }

  private stepStructure(dt: number, o: FlightSample): void {
    const limits = this.data.fcs.limits;
    const load = o.onGround ? 0 : o.nz / (o.nz < 0 ? limits.nzMin : limits.nzMax);
    const speed = o.onGround ? 0 : Math.max(o.mach / this.maxMach, Math.sqrt(o.qbar / this.maxQ));
    this.loadRatio = load;
    this.speedRatio = speed;
    this.overG = load > 1.05;
    this.overspeed = speed > 1;
    const excess = clamp(Math.max((load - 1.05) / 0.35, (speed - 1) / 0.2), 0, 1);
    this.stress = clamp(this.stress + dt * (excess > 0 ? excess / 3 : -1 / 6), 0, 1);
    this.wear = Math.min(1, this.wear + dt * excess ** 2 * smoothstep(0.35, 1, this.stress) / 12);
  }

  private stepEngines(dt: number, o: FlightSample, throttle: number): number {
    const limits = this.data.fcs.limits;
    // Real super-maneuverable Cobra-capable airframes (Su-27/Su-57/F-22) feature high-alpha intake louvers/ramps
    // that sustain airflow well past their normal limiter alpha; non-Cobra jets surge past normal alphaMax + 5°.
    const cobraCapable = !!limits.alphaLimiterSwitchable && !limits.alphaLimiterSwitchGameOnly;
    const alpha = (cobraCapable ? Math.max(limits.alphaMax_deg + 5, 75) : limits.alphaMax_deg + 5) * DEG;
    const beta = limits.betaMax_deg * DEG;
    const distortion = o.onGround ? 0 : smoothstep(30, 90, o.V) * Math.max(
      smoothstep(alpha, alpha + 20 * DEG, Math.abs(o.alpha)), smoothstep(1.5 * beta, 3 * beta, Math.abs(o.beta)),
    );
    const idle = throttle <= 0.25 * this.data.propulsion.throttle.abDetent;
    const cooling = 0.04 * smoothstep(0, 180, o.V);
    let drive = 0;
    this.heat = 0;
    for (let i = 0; i < this.engines.length; i++) {
      const engine = this.engines[i], core = this.cores[i];
      const firing = engine.running && !engine.cutoff;
      const dry = Math.min(engine.power / 50, 1), wet = Math.max(0, engine.power / 50 - 1) * engine.abFraction;
      const target = firing ? Math.min(1, 0.18 + 0.4 * dry + (0.42 - cooling) * wet + 0.1 * distortion) : 0;
      core.heat += (target - core.heat) * (1 - Math.exp(-dt / (target > core.heat ? 35 : 12)));
      this.heat = Math.max(this.heat, core.heat);
      if (!this.malfunctions || !firing) {
        core.exposure = 0; core.stalled = false;
      } else if (core.stalled) {
        core.exposure = idle && distortion < 0.1 ? core.exposure + dt : 0;
        if (core.exposure >= 1.5) { core.stalled = false; core.exposure = 0; }
      } else {
        const surge = distortion * smoothstep(30, 50, engine.power) * (1 + core.heat);
        core.exposure = Math.max(0, core.exposure + dt * (surge - 0.4));
        if (core.exposure >= 1) { core.stalled = true; core.exposure = 0; }
      }
      if (!engine.cutoff && !core.stalled) drive = Math.max(drive, engine.spoolFraction);
    }
    return drive;
  }
}
