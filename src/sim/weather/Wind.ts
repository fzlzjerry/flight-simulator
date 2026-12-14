/**
 * Wind and turbulence (the weather chosen in the menu).
 *  - Mean wind: the surface wind (at 10 m) grows through the boundary layer by the 1/7 power law to 1 km above the
 *    ground, veering 20° clockwise with height (the surface wind is backed by friction); above it the gradient wind
 *    grows by 60 % toward the tropopause (11 km), the jet-stream level, and eases above it.
 *  - Turbulence: each aircraft carries its own (`Turbulence`), a first-order Dryden-form gust per body axis, scale
 *    length and intensity per MIL-F-8785C: below 1000 ft the scale lengths shrink with height and the intensity follows
 *    the wind at 20 ft; above 2000 ft L = 1750 ft and σ by intensity (light / moderate / severe ≈ 1.5 / 3 / 6 m/s),
 *    blended between. Seeded, so a flight repeats with the same seed.
 */
import { Vec3 } from '../math/vec3';
import { KT } from '../units';

export type TurbulenceLevel = 0 | 1 | 2 | 3;

export interface WindSettings {
  /** surface wind speed at 10 m (m/s) */
  speed_ms: number;
  /** direction the wind blows FROM (deg true, meteorological) */
  from_deg: number;
  turbulence: TurbulenceLevel;
}

export const CALM: WindSettings = { speed_ms: 0, from_deg: 0, turbulence: 0 };
const FT = 0.3048;

export interface SpatialWindSource {
  velocityAt(positionNED: Readonly<Vec3>, out: Vec3): Vec3;
}

export interface WakeSettings {
  origin: Vec3;
  heading: number;
  width: number;
  length: number;
  downwash: number;
  turbulence?: number;
}

export class SpatialWake implements SpatialWindSource {
  constructor(readonly settings: WakeSettings) {}

  velocityAt(p: Readonly<Vec3>, out: Vec3): Vec3 {
    const s = this.settings, c = Math.cos(s.heading), sn = Math.sin(s.heading);
    const dn = p.x - s.origin.x, de = p.y - s.origin.y, dz = p.z - s.origin.z;
    const aft = -dn * c - de * sn, side = -dn * sn + de * c;
    if (aft <= 0 || s.width <= 0 || s.length <= 0) return out.set(0, 0, 0);
    const width = s.width * (1 + aft / s.length);
    const weight = -Math.expm1(-aft / s.width) * Math.exp(-aft / s.length - (side * side + dz * dz) / (width * width));
    const lateral = (s.turbulence ?? 0) * Math.sin(aft / width + dz / width) * weight;
    return out.set(-sn * lateral, c * lateral, weight * (s.downwash + (s.turbulence ?? 0) * Math.sin(2 * aft / width - side / width)));
  }
}

export class WindField {
  private readonly sources = new Map<string, SpatialWindSource>();
  private readonly contribution = new Vec3();
  constructor(public settings: WindSettings = { ...CALM }) {}

  get calm(): boolean { return this.settings.speed_ms <= 0 && this.settings.turbulence === 0 && !this.sources.size; }
  registerSource(id: string, source: SpatialWindSource): void { this.sources.set(id, source); }
  removeSource(id: string): void { this.sources.delete(id); }
  velocityAt(positionNED: Readonly<Vec3>, agl: number, out = new Vec3()): Vec3 {
    this.meanAt(agl, -positionNED.z, out);
    for (const source of this.sources.values()) out.add(source.velocityAt(positionNED, this.contribution));
    return out;
  }

  /** mean wind (NED, m/s) at a height above ground (m) */
  meanAt(agl: number, alt: number, out = new Vec3()): Vec3 {
    const s = this.settings;
    if (s.speed_ms <= 0) return out.set(0, 0, 0);
    const h = Math.max(agl, 1);
    let speed: number, veer: number;
    if (h < 1000) {
      speed = s.speed_ms * Math.pow(Math.max(h, 1) / 10, 1 / 7);
      veer = h > 10 ? (20 * Math.log(h / 10)) / Math.log(100) : 0;
    } else {
      // the gradient wind, growing with height to the tropopause and easing above it
      const aloft = alt <= 11000 ? 1 + 0.6 * Math.min(1, Math.max(0, (alt - 1000) / 10000)) : 1.6 - 0.3 * Math.min(1, (alt - 11000) / 9000);
      speed = s.speed_ms * Math.pow(100, 1 / 7) * aloft;
      veer = 20;
    }
    // the wind blows toward from + 180°; veering is clockwise (toward a higher "from" bearing)
    const to = ((s.from_deg + veer + 180) * Math.PI) / 180;
    return out.set(Math.cos(to) * speed, Math.sin(to) * speed, 0);
  }
}

/** σ (m/s) of moderate-altitude turbulence by level (MIL-F-8785C: light / moderate / severe) */
const SIGMA_HIGH = [0, 1.5, 3, 6];
/** the wind at 20 ft (m/s) that sets low-altitude turbulence by level */
const W20 = [0, 15 * KT, 30 * KT, 45 * KT];

/** One aircraft's turbulence: body-axis gust velocities, advanced once per physics step. */
export class Turbulence {
  /** gust velocity in body axes (m/s) */
  readonly gust = new Vec3();
  private seed: number;
  private spare: number | null = null;

  constructor(private readonly initialSeed = 1) { this.seed = (initialSeed >>> 0) || 1; }

  reset(): void { this.seed = (this.initialSeed >>> 0) || 1; this.gust.set(0, 0, 0); this.spare = null; }

  step(dt: number, level: TurbulenceLevel, V: number, agl: number): Vec3 {
    if (level === 0 || dt <= 0) return this.gust.set(0, 0, 0);
    const hft = Math.max(agl / FT, 10);
    // low altitude (< 1000 ft) and medium/high (> 2000 ft) forms, blended between
    const lowL = hft / Math.pow(0.177 + 0.000823 * hft, 1.2);
    const lowSigW = 0.1 * W20[level], lowSigU = lowSigW / Math.pow(0.177 + 0.000823 * hft, 0.4);
    const t = Math.min(1, Math.max(0, (hft - 1000) / 1000));
    const Lu = (lowL * (1 - t) + 1750 * t) * FT, Lw = (hft * (1 - t) + 1750 * t) * FT;
    const sigU = lowSigU * (1 - t) + SIGMA_HIGH[level] * t, sigW = lowSigW * (1 - t) + SIGMA_HIGH[level] * t;
    const v = Math.max(V, 30);
    const ou = (x: number, L: number, sigma: number) => {
      const a = Math.exp((-v * dt) / Math.max(L, 1));
      return a * x + sigma * Math.sqrt(1 - a * a) * this.gauss();
    };
    this.gust.set(ou(this.gust.x, Lu, sigU), ou(this.gust.y, Lu, sigU), ou(this.gust.z, Lw, sigW));
    return this.gust;
  }

  private rand(): number {
    // xorshift32
    let x = this.seed;
    x ^= x << 13; x >>>= 0; x ^= x >>> 17; x ^= x << 5; x >>>= 0;
    this.seed = x || 1;
    return (x >>> 0) / 4294967296;
  }

  private gauss(): number {
    if (this.spare !== null) { const s = this.spare; this.spare = null; return s; }
    let u: number, v: number, s: number;
    do { u = 2 * this.rand() - 1; v = 2 * this.rand() - 1; s = u * u + v * v; } while (s >= 1 || s === 0);
    const f = Math.sqrt((-2 * Math.log(s)) / s);
    this.spare = v * f;
    return u * f;
  }
}
