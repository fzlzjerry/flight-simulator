/**
 * Visual-effect laws (pure functions, no three.js): how strongly and where the afterburner plume, wing
 * vapour and wingtip vortices appear for a given flight state. Engineering approximations, tuned for
 * plausibility, not data — kept separate so they can be tested for the right monotonic trends.
 */

const clamp = (x: number, a: number, b: number) => Math.min(Math.max(x, a), b);
const smooth = (a: number, b: number, x: number) => {
  const t = clamp((x - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};

export interface PlumeParams {
  /** exit radius (m) */
  rExit: number;
  /** visible plume length (m) */
  length: number;
  /** radius growth factor at the plume end */
  expand: number;
  /** shock-diamond spacing (m) */
  spacing: number;
  /** relative brightness of the flame (0 = none) and of the shock diamonds */
  flame: number;
  diamonds: number;
}

/**
 * Afterburner plume. `ab` = effective afterburner fraction 0..1, `power` 0..100, `pRatio` = ambient / sea-level
 * pressure, `mach` = flight Mach, `rMax` = nozzle radius at full-AB area, `area` = current exit area / full-AB area.
 * Nozzle pressure ratio NPR ≈ NPR_static · ram (1 + 0.2 M²)^3.5; fully expanded jet Mach M_j from NPR (γ = 1.4);
 * diamond spacing ≈ 1.22 · D · √(M_j² − 1) (Prandtl–Pack); the plume lengthens and widens as the ambient
 * pressure falls (under-expanded jet).
 */
export function plumeParams(ab: number, power: number, pRatio: number, mach: number, rMax: number, area: number): PlumeParams {
  const rExit = rMax * Math.sqrt(clamp(area, 0.2, 1.2));
  const D = 2 * rExit;
  const npr = (2.4 + 1.2 * ab) * Math.pow(1 + 0.2 * mach * mach, 3.5);
  const mj = Math.sqrt(Math.max(5 * (Math.pow(npr, 2 / 7) - 1), 1.05));
  const thin = 1 - clamp(pRatio, 0.02, 1); // 0 at sea level → ~1 high up
  return {
    rExit,
    length: D * (1.6 + 3.2 * ab) * (1 + 0.8 * thin),
    expand: 1.12 + 0.5 * thin + 0.1 * ab,
    spacing: 1.22 * D * Math.sqrt(mj * mj - 1),
    flame: ab * (0.6 + 0.4 * clamp(power / 100, 0, 1)),
    diamonds: ab * (0.35 + 0.65 * Math.pow(clamp(pRatio, 0, 1), 0.3)),
  };
}

/**
 * Relative humidity available for condensation at altitude h (m): `rhSea` at sea level, decreasing with height
 * (dry upper troposphere, practically none in the stratosphere).
 */
export function humidityAt(rhSea: number, h: number): number {
  return clamp(rhSea, 0, 1) * (1 - 0.65 * smooth(1500, 9000, h)) * (1 - smooth(9000, 13000, h));
}

/**
 * Condensation in the low-pressure flow over the wing/LEX upper surface at high lift: grows with lift
 * coefficient (α), dynamic pressure (the larger the suction peak, the deeper the cooling) and humidity.
 */
export function wingVapour(alphaDeg: number, qbar: number, rh: number, mach: number): number {
  const lift = smooth(5, 18, alphaDeg) * (1 - smooth(45, 70, alphaDeg));
  const suction = smooth(5000, 25000, qbar);
  const wet = smooth(0.25, 0.85, rh);
  const subsonic = 1 - smooth(1.05, 1.3, mach);
  return clamp(lift * suction * wet * subsonic, 0, 1);
}

/** Transonic "vapour cone" (Prandtl–Glauert shock collar): only around M 0.88–1.03, needs humid air. */
export function vapourCone(mach: number, rh: number, qbar: number): number {
  const band = smooth(0.86, 0.94, mach) * (1 - smooth(0.99, 1.04, mach));
  return clamp(band * smooth(0.4, 0.95, rh) * smooth(15000, 40000, qbar), 0, 1);
}

/** Wingtip vortex condensation: vortex strength ∝ lift per span (Nz) and dynamic pressure, needs humid air. */
export function tipVortex(nz: number, qbar: number, rh: number): number {
  return clamp(smooth(2.5, 7, nz) * smooth(4000, 20000, qbar) * smooth(0.3, 0.9, rh), 0, 1);
}

/** High-altitude exhaust condensation: a visual approximation, not a weather forecast. */
export function contrailStrength(altitude: number, temperatureK: number, power: number, moisture: number, running: boolean): number {
  if (!running || ![altitude, temperatureK, power, moisture].every(Number.isFinite)) return 0;
  return smooth(6500, 9500, altitude) * (1 - smooth(223, 239, temperatureK)) * smooth(25, 55, power) * smooth(0.15, 0.75, moisture);
}
/** Dense high-load condensation survives slightly longer than a faint ribbon after the manoeuvre ends. */
export function tipVortexLifetime(strength: number): number { return 2.2 + 1.8 * clamp(strength, 0, 1); }
