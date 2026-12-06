/**
 * Graphics settings chosen in the menu, kept in localStorage (absent or unreadable storage = defaults).
 *  - resolution: 'auto' (dynamic, keeps up with the display's refresh rate) or a fixed drawing-buffer pixel ratio;
 *  - msaa: 4× multisampling of the scene's render target — made with the target, so a change applies on the next
 *    page load;
 *  - sharpen: contrast-adaptive sharpening in the pass that upscales the scene onto the canvas (0 off … 1 strong);
 *  - bloom: the scene is drawn to a high-dynamic-range target and what is far brighter than daylit surfaces
 *    (afterburner flames, the sun, explosions, glints) glows before tone mapping; applies on the next page load.
 *    Off by default: at 3440×1300 (M3 Max) it adds ~2.9 ms to an ~8.3 ms frame with MSAA (half the half-float
 *    multisampled target, half the blur) — over a 100 Hz display's 10 ms — and ≤ ~0.5 ms without MSAA (within run-to-run noise);
 *  - fullscreen: go fullscreen on Fly (with the keyboard locked, so ⌘W — the radar cue — reaches the game instead of
 *    closing the tab).
 *  - shadowCascades, softParticles and localLights: optional higher-cost effects, all off by default.
 * The ratio that 'auto' settled on is remembered per display, so the next session starts there.
 */
export interface GraphicsSettings {
  resolution: 'auto' | number;
  msaa: boolean;
  sharpen: number;
  bloom: boolean;
  fullscreen: boolean;
  trails: 'off' | 'low' | 'high';
  cameraBuffet: boolean;
  shadowCascades?: boolean;
  softParticles?: boolean;
  localLights?: boolean;
}

const KEY = 'flightsim.graphics';
/** the sharpening levels the menu offers (off, light, normal, strong) and the default */
export const SHARPEN_LEVELS = [0, 0.4, 0.7, 1] as const;
export const SHARPEN_DEFAULT = 0.7;

/** running in the desktop app (Electron): every key reaches the game there, no keyboard lock is needed */
export const DESKTOP = typeof navigator !== 'undefined' && /Electron\//.test(navigator.userAgent);
const AUTO_KEY = 'flightsim.autoRatio.';

export function loadGraphics(): Required<GraphicsSettings> {
  const reducedMotion = typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const g: Required<GraphicsSettings> = { resolution: 'auto', msaa: true, sharpen: SHARPEN_DEFAULT, bloom: false, fullscreen: !DESKTOP, trails: 'high', cameraBuffet: !reducedMotion, shadowCascades: false, softParticles: false, localLights: false };
  try {
    const s = JSON.parse(localStorage.getItem(KEY) ?? '{}') as Partial<GraphicsSettings>;
    if (typeof s.resolution === 'number' && s.resolution > 0) g.resolution = s.resolution;
    if (typeof s.msaa === 'boolean') g.msaa = s.msaa;
    if (typeof s.sharpen === 'number' && s.sharpen >= 0 && s.sharpen <= 1) g.sharpen = s.sharpen;
    if (typeof s.bloom === 'boolean') g.bloom = s.bloom;
    if (typeof s.fullscreen === 'boolean') g.fullscreen = s.fullscreen;
    if (s.trails === 'off' || s.trails === 'low' || s.trails === 'high') g.trails = s.trails;
    if (typeof s.cameraBuffet === 'boolean') g.cameraBuffet = s.cameraBuffet;
    for (const key of ['shadowCascades', 'softParticles', 'localLights'] as const) {
      if (typeof s[key] === 'boolean') g[key] = s[key];
    }
  } catch {
    /* storage unavailable or corrupt: defaults */
  }
  return g;
}

export function saveGraphics(g: GraphicsSettings): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(g));
  } catch {
    /* storage unavailable: the choice lasts for this session */
  }
}

/** identifies the display the window is on (size in CSS pixels and device pixel ratio) */
export function displayKey(): string {
  return `${screen.width}x${screen.height}@${window.devicePixelRatio}`;
}

export function loadAutoRatio(display: string): number | null {
  try {
    const r = Number(localStorage.getItem(AUTO_KEY + display));
    return r > 0 ? r : null;
  } catch {
    return null;
  }
}

export function saveAutoRatio(display: string, ratio: number): void {
  try {
    localStorage.setItem(AUTO_KEY + display, ratio.toFixed(3));
  } catch {
    /* storage unavailable */
  }
}
