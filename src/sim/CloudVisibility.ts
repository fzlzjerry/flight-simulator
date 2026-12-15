import type { WeatherFront } from './weather/Weather';

/** Bounded optical obstruction for game observations. Rendering may supply its own shared cloud-footprint sampler. */
export interface CloudLayer {
  base_m: number;
  thickness_m: number;
  coverage: number;
  /** Local footprint density 0..1, sampled using the same simulation clock as the rendered field. */
  sampleCoverage?: (north: number, east: number) => number;
}
export type OpticalBand = 'visual' | 'ir' | 'laser';
interface Point { x: number; y: number; z: number }
export const CLOUD_VISIBILITY_SAMPLES = 16;
const clamp01 = (n: number) => Math.max(0, Math.min(1, n));

/** Weather (fog / rain) atmospheric transmission along a segment for visible, IR, or laser bands. */
export function weatherTransmission(weather: WeatherFront | undefined, from: Point, to: Point, band: OpticalBand = 'visual'): number {
  if (!weather || !Number.isFinite(weather.visibility_m) || weather.visibility_m <= 0) return 1;
  const dx = to.x - from.x, dy = to.y - from.y, dz = to.z - from.z;
  const dist = Math.hypot(dx, dy, dz);
  if (!Number.isFinite(dist) || dist < 1e-6) return 1;
  // Fog stays mostly near the surface (< 1200 m); rain extends up to the cloud top.
  const ceiling = weather.preset === 'fog' ? 1200 : Math.max(1200, weather.base_m + weather.thickness_m);
  const a0 = Math.max(0, -from.z), a1 = Math.max(0, -to.z);
  let frac = 1;
  if (a0 >= ceiling && a1 >= ceiling) return 1;
  if (a0 > ceiling || a1 > ceiling) frac = clamp01((ceiling - Math.min(a0, a1)) / Math.max(Math.abs(a1 - a0), 1));
  const path = dist * frac;
  // Koschmieder optical depth: visible τ = 3·d/V (~5% at meteorological visibility); MWIR/LWIR penetrates mist better than visible.
  const k = band === 'visual' ? 3.0 : band === 'laser' ? 1.8 : 1.2;
  return Math.exp(-Math.min(24, (k * path) / weather.visibility_m));
}

/** Combined cloud + fog/rain optical transmission (returns 1 when clear/unconfigured). */
export function opticalTransmission(
  world: { clouds?: CloudLayer; weather?: WeatherFront } | undefined,
  from: Point,
  to: Point,
  band: OpticalBand = 'visual',
): number {
  if (!world) return 1;
  return cloudTransmission(world.clouds, from, to) * weatherTransmission(world.weather, from, to, band);
}

/** Optical transmission along a world-NED segment; radar and terrain visibility remain independent. */
export function cloudTransmission(layer: CloudLayer | undefined, from: Point, to: Point): number {
  if (!layer || layer.coverage <= 0 || layer.thickness_m < 1) return 1;
  if (![layer.base_m, layer.thickness_m, layer.coverage, from.x, from.y, from.z, to.x, to.y, to.z].every(Number.isFinite)) return 1;
  const dx = to.x - from.x, dy = to.y - from.y, dz = to.z - from.z, length = Math.hypot(dx, dy, dz);
  if (!Number.isFinite(length) || length < 1e-6) return 1;
  const low = layer.base_m, high = low + layer.thickness_m, a = -from.z, dh = -dz;
  let enter = 0, exit = 1;
  if (Math.abs(dh) < 1e-9) { if (a <= low || a >= high) return 1; }
  else {
    const t0 = (low - a) / dh, t1 = (high - a) / dh;
    enter = Math.max(0, Math.min(t0, t1)); exit = Math.min(1, Math.max(t0, t1));
    if (exit <= enter) return 1;
  }
  const inside = length * (exit - enter), samples = Math.min(CLOUD_VISIBILITY_SAMPLES, Math.max(2, Math.ceil(inside / 160)));
  let density = 0;
  for (let i = 0; i < samples; i++) {
    const t = enter + (exit - enter) * (i + 0.5) / samples;
    const height = a + dh * t, edge = Math.min(100, layer.thickness_m * 0.2);
    const vertical = clamp01((height - low) / edge) * clamp01((high - height) / edge);
    const footprint = layer.sampleCoverage ? layer.sampleCoverage(from.x + dx * t, from.y + dy * t) : layer.coverage;
    density += (Number.isFinite(footprint) ? clamp01(footprint) : 0) * vertical;
  }
  return Math.exp(-Math.min(24, density / samples * inside / 220));
}
