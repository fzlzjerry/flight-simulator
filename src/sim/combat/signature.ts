/**
 * Signatures toward an observer: radar cross-section and infrared intensity. The direction is a unit vector in the
 * aircraft's body frame (FRD: x fwd, y right, z down) pointing from the aircraft to the observer.
 *
 * RCS: log-space interpolation between the six principal aspects, modulated by stealth planform edge-alignment
 * specular lobes and radar frequency band (X vs S/VHF), plus directional external-store, open-bay, landing-gear,
 * and large control-surface deflection penalties.
 * IR: per-engine plume intensity (idle … military … afterburner) weighted by aspect and engine health, plus
 * supersonic aerodynamic stagnation skin heating (all-aspect / frontal MWIR/LWIR contrast at M > 0.85).
 */
import type { Aircraft } from '../Aircraft';
import type { Vec3 } from '../math/vec3';
import { clamp, DEG } from '../units';

export type RadarBand = 'x' | 's' | 'vhf';

const DEFAULT_RCS = { front: 3, side: 10, rear: 5, top: 15, bottom: 15 };
const DEFAULT_IR: { mil: number; idle: number; ab: number; front: number; side: number; skinScale?: number } = { mil: 1, idle: 0.25, ab: 6, front: 0.15, side: 0.5, skinScale: 1 };

/** radar cross-section (m²) seen from direction `d` (body frame, aircraft → observer, unit) in radar band `band` */
export function rcsToward(ac: Aircraft, d: Vec3, band: RadarBand = 'x'): number {
  const sig = ac.data.signature;
  const r = sig?.rcs_m2 ?? DEFAULT_RCS;
  const fx = Math.max(d.x, 0) ** 2,
    rx = Math.max(-d.x, 0) ** 2,
    sy = d.y * d.y,
    tz = Math.max(-d.z, 0) ** 2,
    bz = Math.max(d.z, 0) ** 2;
  const lnS = fx * Math.log(r.front) + rx * Math.log(r.rear) + sy * Math.log(r.side) + tz * Math.log(r.top) + bz * Math.log(r.bottom);
  let rcs = Math.exp(lnS / Math.max(fx + rx + sy + tz + bz, 1e-9));

  // Stealth planform edge-alignment specular spikes (sharp azimuth glints near waterline plane)
  if (sig?.lobes?.length) {
    const azDeg = Math.atan2(Math.abs(d.y), d.x) / DEG;
    const horiz = Math.max(0, 1 - d.z * d.z);
    let peakDb = 0;
    for (const lobe of sig.lobes) {
      const z = (azDeg - lobe.az_deg) / Math.max(lobe.width_deg, 0.5);
      const db = lobe.gain_dB * horiz * Math.exp(-0.5 * z * z);
      if (db > peakDb) peakDb = db;
    }
    if (peakDb > 1e-4) rcs *= 10 ** (peakDb / 10);
  }

  // Frequency-band scaling: thin RAM and shaping lose effectiveness at lower frequencies (S/VHF)
  const bandScale = sig?.bandFactor?.[band] ?? 1;
  rcs *= bandScale;

  // Landing gear deployed exposes struts, wheels and open gear wells (strongest from below/front/side)
  let configAdded = 0;
  if (ac.gearPos > 0.01) {
    const gearWeight = clamp(0.15 + 0.55 * Math.max(d.x, 0) + 0.4 * Math.abs(d.y) + 0.85 * Math.max(d.z, 0), 0.15, 1.2);
    configAdded += 3.0 * ac.gearPos * gearWeight;
  }

  // F-35B STOVL conversion opens dorsal lift-fan, auxiliary intake, and ventral nozzle doors (breaks VLO shaping)
  if (ac.lift && ac.lift.conv > 0.01) {
    const stovlWeight = clamp(0.35 + 0.55 * (tz + bz) + 0.4 * sy, 0.35, 1.15);
    configAdded += 1.4 * ac.lift.conv * stovlWeight;
  }

  // Large control-surface deflections (canards, speedbrakes, high-AoA stabilators) break stealth edge alignment
  if (r.front < 0.5 && ac.effPos && ac.data.effectors) {
    let disruption = 0;
    for (let i = 0; i < ac.data.effectors.length; i++) {
      const eff = ac.data.effectors[i];
      const deg = Math.abs((ac.effPos[i] ?? 0) / DEG);
      if (eff.kind === 'speedbrake' && deg > 3) disruption += Math.min(1, deg / 45) * 0.25;
      else if (eff.kind === 'canard' && deg > 12) disruption += Math.min(1, (deg - 12) / 25) * 0.04;
      else if ((eff.kind === 'stabilator' || eff.kind === 'rudder' || eff.kind === 'vtail') && deg > 18)
        disruption += Math.min(1, (deg - 18) / 25) * 0.015;
    }
    if (disruption > 0) configAdded += disruption * (0.4 + 0.6 * (fx + sy));
  }

  return rcs + ac.stores.rcsAddedToward(d) + configAdded;
}

/** infrared intensity seen from direction `d` (body frame, aircraft → observer), relative to the reference source */
export function irToward(ac: Aircraft, d: Vec3): number {
  if (ac.crashed) return 0;
  const s = ac.data.signature?.ir ?? DEFAULT_IR;
  let I = 0;
  // Normalize per-engine plume by engine count so signature.ir represents aircraft-total IR (preserving 50% drop on single-engine loss)
  const engineShare = 1 / Math.max(1, ac.engines.length);
  for (const [i, e] of ac.engines.entries()) {
    const scale = ac.damage.engineScale(i);
    if (scale <= 0) continue;
    const p = e.power;
    // Continuous AB throttling + nozzle thermal inertia (hot metal lingers after throttling down from AB)
    const plumeInst = e.running
      ? p <= 50
        ? s.idle + (s.mil - s.idle) * (p / 50)
        : s.mil + (s.ab - s.mil) * e.abStage
      : 0;
    const thermalFloor = s.mil * (0.2 + 1.6 * Math.max(0, e.nozzleHeat - 0.35)) * (e.nozzleHeat > 0.05 ? 1 : 0);
    I += Math.max(plumeInst, thermalFloor) * scale * engineShare;
  }
  const fx = Math.max(d.x, 0) ** 2,
    rx = Math.max(-d.x, 0) ** 2,
    bz = Math.max(d.z, 0) ** 2,
    other = Math.max(1 - fx - rx, 0);
  // STOVL downward 3BSM hot exhaust exposes rear-class IR energy toward lower hemisphere
  const stovlVentral = ac.lift && ac.lift.conv > 0.01 ? 0.55 * ac.lift.conv * bz : 0;
  const plume = I * Math.min(1.2, rx + fx * s.front + other * s.side + stovlVentral);

  // Supersonic aerodynamic stagnation heating of nose, leading edges and fuselage skin (M > 0.85)
  const mach = Number.isFinite(ac.obs?.mach) ? ac.obs.mach : 0;
  let skin = 0;
  if (mach > 0.85) {
    const mExcess = mach - 0.85;
    const skinScale = s.skinScale ?? 1;
    skin = skinScale * 0.45 * mExcess * mExcess * (1 + 0.4 * mExcess) * (0.65 + 0.35 * (fx + 0.5 * other));
  }
  return plume + skin;
}
