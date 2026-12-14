/**
 * The weather chosen in the menu, kept in localStorage: time of day (the sun's position for 35° N near an equinox),
 * cloud cover and base, surface wind and turbulence. Absent or unreadable storage = a clear-ish afternoon in still air
 * (the look the game had before weather could be chosen).
 */
import type { TurbulenceLevel, WindSettings } from '../sim/weather/Wind';
import type { WeatherPreset } from '../sim/weather/Weather';

export type CloudCover = 'clear' | 'few' | 'scattered' | 'broken' | 'overcast';

export interface WeatherSettings {
  preset: WeatherPreset;
  /** local solar time (h, 0–24) */
  hour: number;
  clouds: CloudCover;
  /** cloud base (m above sea level) */
  cloudBase_m: number;
  /** surface wind (m/s at 10 m) and the direction it blows from (deg) */
  windSpeed_ms: number;
  windFrom_deg: number;
  turbulence: TurbulenceLevel;
}

export const DEFAULT_WEATHER: WeatherSettings = { preset: 'manual', hour: 14.5, clouds: 'scattered', cloudBase_m: 1500, windSpeed_ms: 0, windFrom_deg: 270, turbulence: 0 };

/** cloud-layer coverage and thickness of each cover (thicker when the sky is fuller) */
export const CLOUD_COVER: Record<CloudCover, { coverage: number; thickness_m: number }> = {
  clear: { coverage: 0, thickness_m: 600 },
  few: { coverage: 0.25, thickness_m: 700 },
  scattered: { coverage: 0.42, thickness_m: 900 },
  broken: { coverage: 0.6, thickness_m: 1300 },
  overcast: { coverage: 0.85, thickness_m: 1800 },
};

const KEY = 'flightsim.weather';
const LATITUDE = 35 * (Math.PI / 180);

export function loadWeather(): WeatherSettings {
  const w = { ...DEFAULT_WEATHER };
  try {
    const r = JSON.parse(localStorage.getItem(KEY) ?? 'null') as Partial<WeatherSettings> | null;
    if (r && typeof r === 'object') {
      if (r.preset === 'fog' || r.preset === 'showers' || r.preset === 'storm') w.preset = r.preset;
      if (typeof r.hour === 'number' && r.hour >= 0 && r.hour <= 24) w.hour = r.hour;
      if (typeof r.clouds === 'string' && Object.hasOwn(CLOUD_COVER, r.clouds)) w.clouds = r.clouds;
      if (typeof r.cloudBase_m === 'number' && r.cloudBase_m >= 300 && r.cloudBase_m <= 8000) w.cloudBase_m = r.cloudBase_m;
      if (typeof r.windSpeed_ms === 'number' && r.windSpeed_ms >= 0 && r.windSpeed_ms <= 40) w.windSpeed_ms = r.windSpeed_ms;
      if (typeof r.windFrom_deg === 'number' && Number.isFinite(r.windFrom_deg)) w.windFrom_deg = ((r.windFrom_deg % 360) + 360) % 360;
      if (r.turbulence === 0 || r.turbulence === 1 || r.turbulence === 2 || r.turbulence === 3) w.turbulence = r.turbulence;
    }
  } catch { /* defaults */ }
  return w;
}

export function saveWeather(w: WeatherSettings): void {
  try { localStorage.setItem(KEY, JSON.stringify(w)); } catch { /* this session only */ }
}

/** The sun's elevation and azimuth (rad, azimuth from north toward east) at a local solar time. */
export function sunPosition(hour: number): { elevation: number; azimuth: number } {
  const H = ((hour - 12) * 15 * Math.PI) / 180; // hour angle; declination 0 (equinox)
  const sinEl = Math.cos(LATITUDE) * Math.cos(H);
  const elevation = Math.asin(sinEl);
  // azimuth: east in the morning, south at noon, west in the evening (northern latitude)
  const azimuth = Math.atan2(-Math.sin(H), -Math.cos(H) * Math.sin(LATITUDE));
  return { elevation, azimuth: (azimuth + 2 * Math.PI) % (2 * Math.PI) };
}

export function windSettings(w: WeatherSettings): WindSettings {
  const minimum = w.preset === 'storm' ? 7 : w.preset === 'showers' ? 3 : 0;
  return { speed_ms: Math.max(minimum, w.windSpeed_ms), from_deg: w.windFrom_deg, turbulence: w.turbulence };
}

export function roomWeather({ hour, clouds, cloudBase_m, windSpeed_ms, windFrom_deg, turbulence }: WeatherSettings) {
  return { hour, clouds, cloudBase_m, windSpeed_ms, windFrom_deg, turbulence };
}
