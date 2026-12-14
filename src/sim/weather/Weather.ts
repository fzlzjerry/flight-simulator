import { Vec3 } from '../math/vec3';
import { clamp, DEG, lerp, smoothstep } from '../units';
import type { SpatialWindSource } from './Wind';

export type WeatherPreset = 'manual' | 'fog' | 'showers' | 'storm';

interface Forecast {
  preset: WeatherPreset;
  hour: number;
  cloudBase_m: number;
  coverage: number;
  thickness_m: number;
  windFrom_deg: number;
}

export class WeatherFront implements SpatialWindSource {
  time = 0;
  rain = 0;
  wetness = 0;
  visibility_m = Infinity;
  coverage = 0;
  base_m = 0;
  thickness_m = 0;
  readonly gust = new Vec3();
  private readonly along = new Vec3();

  constructor(private initial: Forecast) { this.reset(initial); }

  get preset(): WeatherPreset { return this.initial.preset; }
  get hour(): number { return (this.initial.hour + Math.floor(this.time * 2) / 600) % 24; }

  reset(initial = this.initial): void {
    this.initial = initial;
    const to = (initial.windFrom_deg + 180) * DEG;
    this.along.set(Math.cos(to), Math.sin(to), 0);
    this.time = this.rain = this.wetness = 0;
    this.visibility_m = Infinity;
    this.coverage = initial.coverage;
    this.base_m = initial.cloudBase_m;
    this.thickness_m = initial.thickness_m;
    this.gust.set(0, 0, 0);
    this.step(0);
  }

  step(dt: number): void {
    if (this.preset === 'manual') return;
    const t = this.time += dt;
    const phase = 2 * Math.PI * t / 240;
    if (this.preset === 'fog') {
      this.visibility_m = 550 + 4400 * (0.5 - 0.5 * Math.cos(phase));
      return;
    }
    const storm = this.preset === 'storm';
    const front = smoothstep(-0.6, 0.95, Math.cos(phase - 0.65));
    this.rain = storm ? 0.45 + 0.55 * front : 0.65 * front;
    this.wetness = Math.max(this.rain, (storm ? 0.55 : 0) + 0.45 * smoothstep(-1, 0.75, Math.cos(phase - 1.6)));
    this.visibility_m = (storm ? 1400 : 2800) / (0.08 + this.rain);
    const deck = this.rain ** 0.5;
    this.coverage = lerp(this.initial.coverage, 0.94, deck);
    this.thickness_m = lerp(this.initial.thickness_m, 2900, deck);
    this.base_m = lerp(this.initial.cloudBase_m, Math.min(this.initial.cloudBase_m, 950), deck);
    if (storm) {
      const surge = this.rain * (2.5 + 2 * Math.sin(0.86 * t) + 1.5 * Math.sin(2.43 * t));
      const cross = 3 * this.rain * Math.sin(1.17 * t);
      const { x, y } = this.along;
      this.gust.set(surge * x - cross * y, surge * y + cross * x, 2.4 * this.rain * Math.sin(1.76 * t));
    }
  }

  rainAt(alt_m: number): number {
    const top = this.base_m + this.thickness_m;
    return this.rain * (1 - smoothstep(top - 600, top, alt_m));
  }

  velocityAt(p: Readonly<Vec3>, out: Vec3): Vec3 {
    return out.copy(this.gust).scale(1 - smoothstep(this.base_m + this.thickness_m, this.base_m + this.thickness_m + 1000, -p.z));
  }
}

export class WingIce {
  amount = 0;

  step(dt: number, weather: WeatherFront | undefined, alt_m: number, temperature_K: number): void {
    if (!weather || weather.preset === 'manual') { this.amount = 0; return; }
    const c = temperature_K - 273.15;
    const liquid = smoothstep(-24, -12, c) * (1 - smoothstep(-3, 0, c));
    const target = weather.rainAt(alt_m) * liquid;
    const tau = target > this.amount ? 55 : c > 0 ? 18 : 120;
    this.amount = clamp(lerp(this.amount, target, -Math.expm1(-dt / tau)), 0, 1);
  }

  apply(force: Vec3, airVelocity: Vec3, qS: number, speed: number): void {
    if (!this.amount) return;
    force.z *= 1 - 0.08 * this.amount;
    force.addScaled(airVelocity, -0.006 * this.amount * qS / Math.max(speed, 1));
  }
}
