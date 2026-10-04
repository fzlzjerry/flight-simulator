/**
 * Sound model: what the aircraft sounds like from where the listener is, as plain numbers for the audio graph.
 * Pure (no Web Audio, no DOM) so it runs and is tested headless. Everything comes from the physics state and
 * the aircraft data; nothing here is specific to an aircraft type.
 *
 * Voices: jet mixing noise — the roar, a broadband hump peaking at Strouhal 0.2 (f = 0.2·V_j / D_j, ~150–250 Hz for a
 * fighter at military power), its level ∝ V_j³ (hot jets), narrow and low in the rear arc and broader toward the side
 * and front; turbomachinery whine (narrowband noise at the fan blade-passing frequency, 3–5 kHz, heard mostly ahead of
 * the intake); afterburner rumble and crackle; airflow noise (dynamic pressure); high-α buffet; wheels rolling on the
 * ground; gear motion. Jet velocity from momentum thrust: V_j ≈ √(T / (ρ_j·A_exit)). One-shot events: touchdown thump and tyre
 * chirp, gear lock, afterburner light-off. Warnings: stall, over-G, ground proximity.
 */
import type { Aircraft } from '../sim/Aircraft';
import type { Engine } from '../sim/propulsion/Engine';
import { isa, newAtmosphereState } from '../sim/atmosphere';
import { RAD, smoothstep } from '../sim/units';

export type ListenerView = 'chase' | 'cockpit' | 'flyby';

/** where the listener (camera) is relative to the aircraft */
export interface ListenerGeometry {
  view: ListenerView;
  /** distance to the aircraft (m) */
  dist: number;
  /** cosine of the angle between the exhaust direction (−body x) and the direction to the listener */
  cosAft: number;
  /** listener azimuth relative to the view direction, −1 (left) … 1 (right), for stereo panning */
  pan: number;
  /** aircraft position and velocity relative to the listener (NED, m and m/s), for the propagation delay */
  rel: [number, number, number];
  relVel: [number, number, number];
}

export interface EngineVoice {
  /** turbomachinery whine: gain and centre (fan blade-passing frequency, Hz) */
  whine: number;
  whineHz: number;
  /** jet mixing noise: gain, spectral peak (Hz) and the corner above which it rolls off (Hz) */
  jet: number;
  jetPeakHz: number;
  jetLpHz: number;
  /** afterburner rumble and crackle gains */
  rumble: number;
  crackle: number;
}

export interface SoundParams {
  engines: EngineVoice[];
  /** airflow noise gain and band centre (Hz) */
  wind: number;
  windHz: number;
  /** buffet (low-frequency, amplitude-modulated) gain and modulation rate (Hz) */
  buffet: number;
  buffetRate: number;
  /** wheels rolling on the ground */
  roll: number;
  rollHz: number;
  /** gear moving (hydraulics) */
  gearMotor: number;
  /** listener: overall distance gain, air-absorption low-pass (Hz), propagation delay (s), pan, cockpit muffling */
  distGain: number;
  airHz: number;
  delay: number;
  pan: number;
  muffle: boolean;
}

export type SoundEvent =
  | { kind: 'touchdown'; strength: number; chirp: number }
  | { kind: 'gearLock' }
  | { kind: 'abLight'; strength: number };

export interface Warnings {
  stall: boolean;
  overG: boolean;
  pullUp: boolean;
}

/** speed of sound for the propagation delay (m/s) */
const C_SOUND = 340;
/** longest propagation delay the audio graph's delay line holds (s) */
export const MAX_DELAY = 19;

/**
 * Propagation delay of what the listener hears now: emitted when the source was where it was then (retarded time),
 * |r − v·τ| = c·τ for a source at r moving at v (relative). A delay line driven by this τ reproduces the Doppler
 * shift of a moving source, f/(1 − v_r/c), not just the moving-listener one. Speeds are capped at 0.9 c (past the
 * speed of sound the source is silent outside its Mach cone; no boom is modelled).
 */
export function retardedDelay(r: readonly [number, number, number], v: readonly [number, number, number], c = C_SOUND): number {
  const r2 = r[0] * r[0] + r[1] * r[1] + r[2] * r[2];
  let vx = v[0],
    vy = v[1],
    vz = v[2];
  const vm = Math.hypot(vx, vy, vz);
  if (vm > 0.9 * c) {
    const k = (0.9 * c) / vm;
    vx *= k;
    vy *= k;
    vz *= k;
  }
  const rv = r[0] * vx + r[1] * vy + r[2] * vz;
  const a = c * c - (vx * vx + vy * vy + vz * vz);
  return (-rv + Math.sqrt(rv * rv + a * r2)) / a;
}

/** Spool speed N (% rpm) from the power level: idle 70 % → military 100 % (afterburner adds none). */
export function spoolPercent(power: number): number {
  return power <= 50 ? 70 + 0.6 * power : 100;
}

/**
 * Fan blade-passing frequency: ~4.5 kHz at 100 % for a 100 kN-class engine, scaling with the engine's size (a bigger
 * engine turns slower) and its spool speed.
 */
export function whineFrequency(N: number, milThrust_N: number): number {
  return 4500 * Math.pow(100e3 / Math.max(milThrust_N, 10e3), 0.25) * (N / 100);
}

/** reference for the jet-noise level: an afterburning fighter engine's jet, ~900 m/s from a 0.64 m² exit */
const VJ_REF = 900;
const AJ_REF = 0.64;

/**
 * Jet: excess velocity from the momentum thrust over the exit (ρ_j ≈ 0.55 kg/m³ dry, 0.25 with the afterburner lit),
 * the Strouhal-0.2 peak frequency and a level ∝ V_j³ · √A (hot-jet mixing noise; Lighthill's V⁸ power law overstates
 * the afterburner's rise).
 */
export function jetNoise(thrust: number, exitArea_m2: number, abFraction: number): { vj: number; peakHz: number; level: number } {
  const A = Math.max(exitArea_m2, 0.02);
  const rho = 0.55 - 0.3 * abFraction;
  const vj = Math.sqrt(Math.max(thrust, 0) / (rho * A));
  const D = 2 * Math.sqrt(A / Math.PI);
  return { vj, peakHz: (0.2 * Math.max(vj, 60)) / D, level: Math.pow(vj / VJ_REF, 3) * Math.sqrt(A / AJ_REF) };
}

/**
 * Engine voice from its state. `cosAft` = 1 directly behind the jet, −1 straight ahead of it; `exitArea` the nozzle's
 * current exit area (m²).
 */
export function engineVoice(power: number, thrust: number, milThrust: number, exitArea: number, abFraction: number, cosAft: number): EngineVoice {
  const N = spoolPercent(power);
  // directivity: jet mixing noise peaks in the rear arc (≈ 30° off the jet axis) and is narrow-band and low there,
  // broader toward the side and front; the whine comes out of the intake
  const aft = smoothstep(-0.5, 0.85, cosAft);
  const rear = 0.25 + 0.75 * aft;
  const front = 0.06 + 0.94 * smoothstep(-0.1, 0.9, -cosAft);
  const j = jetNoise(thrust, exitArea, abFraction);
  return {
    whine: front * (0.3 + 0.7 * smoothstep(70, 100, N)),
    whineHz: whineFrequency(N, milThrust),
    jet: rear * j.level,
    jetPeakHz: j.peakHz,
    // above the peak the large-scale (aft) spectrum falls ~7 dB/octave (≈ −24 dB a decade, Tam's similarity
    // spectrum): pink between the peak and a corner at 4× it, steeper beyond; the fine-scale (side/front) one broader
    jetLpHz: j.peakHz * (4 + 6 * (1 - aft)),
    rumble: rear * abFraction,
    crackle: rear * abFraction * 0.6,
  };
}

/** Everything the audio graph needs for one aircraft heard from `L`. */
export function soundParams(ac: Aircraft, L: ListenerGeometry): SoundParams {
  const o = ac.obs;
  const cockpit = L.view === 'cockpit';
  // inside the airframe the engines are heard through it, not along a direction
  const cosAft = cockpit ? 0 : L.cosAft;
  const engines = ac.engines.map((e) => {
    const [, mil] = seaLevelThrust(e);
    // the nozzle's exit area as it is scheduled (idle open, military closed, afterburner open)
    const r = e.data.nozzle.areaRatio;
    const pw = e.power;
    const ratio = pw <= 50 ? r.idle + (r.mil - r.idle) * (pw / 50) : r.mil + (r.maxAB - r.mil) * ((pw - 50) / 50) * e.abFraction;
    const area = Math.PI * e.data.nozzle.radius_m ** 2 * ratio;
    return engineVoice(ac.crashed ? 0 : pw, ac.crashed ? 0 : e.thrust, mil, area, ac.crashed ? 0 : e.abFraction, cosAft);
  });
  const qbar = o.qbar;
  // airflow: rises with dynamic pressure — the boundary layer on the canopy, heard through it as a low-mid rush in the
  // cockpit (the canopy passes the lows), rushing air outside; the speed brake adds its own
  const wind = 0.35 * smoothstep(0, 1, Math.sqrt(Math.max(qbar, 0) / 60e3)) + 0.25 * ac.cmd.speedbrake * smoothstep(2e3, 30e3, qbar);
  // buffet: past ~60 % of the α limit, scaled by dynamic pressure (none at a crawl)
  const aLim = ac.data.fcs.limits.alphaMax_deg;
  const a = Math.abs(o.alpha * RAD);
  const buffet = o.V > 30 && !ac.crashed ? smoothstep(0.6 * aLim, 0.6 * aLim + 12, a) * smoothstep(1e3, 15e3, qbar) : 0;
  // wheels: rolling contacts
  let roll = 0,
    rollV = 0;
  for (const w of ac.gear.wheels)
    if (w.contact) {
      roll = Math.max(roll, smoothstep(1, 40, Math.abs(w.rollSpeed)));
      rollV = Math.max(rollV, Math.abs(w.rollSpeed));
    }
  const moving = ac.gearPos > 0 && ac.gearPos < 1;
  // what is heard now left the aircraft τ ago, from where it was then: loudness and air absorption over that path
  // (a fast jet approaching is quiet until it has passed); the delay line holds at most MAX_DELAY
  const tau = cockpit ? 0 : Math.min(retardedDelay(L.rel, L.relVel), MAX_DELAY);
  const dist = Math.max(cockpit ? L.dist : C_SOUND * tau, 1);
  return {
    engines,
    wind,
    windHz: cockpit ? 220 + 1.6 * o.V : 250 + 6 * o.V,
    buffet,
    buffetRate: 6 + 8 * smoothstep(0, 1, a / Math.max(aLim, 1)),
    roll: ac.wow > 0 ? roll : 0,
    rollHz: 120 + 6 * rollV,
    gearMotor: moving ? 0.35 : 0,
    // inverse distance beyond 15 m (the chase camera's own distance), air absorption of the highs
    distGain: Math.min(1, 15 / dist),
    airHz: 18000 / (1 + dist / 400),
    delay: tau,
    pan: cockpit ? 0 : Math.max(-1, Math.min(1, L.pan)),
    muffle: cockpit,
  };
}

const SEA_LEVEL = isa(0, newAtmosphereState());
const slThrust = new WeakMap<Engine, [number, number, number]>();
/** sea-level static thrust levels [idle, military, maximum] (N), the engine's own scale */
function seaLevelThrust(e: Engine): [number, number, number] {
  let t = slThrust.get(e);
  if (!t) slThrust.set(e, (t = e.levels(SEA_LEVEL, 0, [0, 0, 0])));
  return t;
}

/**
 * Edge-triggered events between two consecutive frames. Keeps what it needs from the previous frame.
 */
export class SoundEventDetector {
  private contact: boolean[] = [];
  private gearPos = -1;
  private ab: number[] = [];

  update(ac: Aircraft): SoundEvent[] {
    const out: SoundEvent[] = [];
    const wheels = ac.gear.wheels;
    let hit = 0,
      spin = 0;
    wheels.forEach((w, i) => {
      if (w.contact && !this.contact[i]) {
        hit = Math.max(hit, w.sinkRate);
        spin = Math.max(spin, Math.abs(w.rollSpeed));
      }
      this.contact[i] = w.contact;
    });
    // a touchdown worth hearing: sinking at ≥ 0.3 m/s; the tyres chirp when they spin up from rest at speed
    if (hit > 0.3) out.push({ kind: 'touchdown', strength: smoothstep(0.3, 3, hit), chirp: smoothstep(15, 60, spin) });
    if (this.gearPos >= 0 && this.gearPos > 0 && this.gearPos < 1 && (ac.gearPos === 0 || ac.gearPos === 1)) out.push({ kind: 'gearLock' });
    this.gearPos = ac.gearPos;
    ac.engines.forEach((e, i) => {
      if (e.abFraction > 0.05 && (this.ab[i] ?? 0) <= 0.05) out.push({ kind: 'abLight', strength: 1 });
      this.ab[i] = e.abFraction;
    });
    return out;
  }

  reset(): void {
    this.contact = [];
    this.gearPos = -1;
    this.ab = [];
  }
}

/** Cockpit warnings from the aircraft state (the HUD shows the same conditions). */
export function warnings(ac: Aircraft): Warnings {
  const o = ac.obs;
  const airborne = ac.wow === 0 && o.V > 15 && !ac.crashed;
  const L = ac.data.fcs.limits;
  return {
    stall: airborne && !ac.fcs.status.hoverMode && o.alpha * RAD > 30 && o.V < 150,
    overG: airborne && (o.nz > L.nzMax + 0.3 || o.nz < L.nzMin - 0.3),
    // descending toward the ground fast with the gear up: time to impact under ~8 s
    pullUp: airborne && ac.gearPos === 0 && o.vs < -15 && o.agl / -o.vs < 8 && o.agl < 1500,
  };
}
