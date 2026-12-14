/**
 * Shared GLSL for the single-scattering atmosphere (spherical planet, Rayleigh + Mie + ozone),
 * the sky-view LUT addressing and the aerial-perspective helpers used by terrain and ocean shaders.
 * Units: metres, radiance in arbitrary linear units (tone-mapped later).
 */
import { FOG_GLSL } from '../weather/fogGlsl';

export const ATMOSPHERE_GLSL = /* glsl */ `
#ifndef PI
#define PI 3.141592653589793
#endif
const float R_PLANET = 6360000.0;
const float R_ATMOS  = 6460000.0;
const vec3  BETA_R   = vec3(5.802e-6, 13.558e-6, 33.1e-6);
const float H_R      = 8000.0;
const float BETA_M_S = 3.996e-6;
const float BETA_M_E = 4.440e-6;
const float H_M      = 1200.0;
const vec3  BETA_O   = vec3(0.650e-6, 1.881e-6, 0.085e-6);
const float MIE_G    = 0.80;

uniform vec3  uSunDir;        // world (three) unit vector toward the sun
uniform float uSunIntensity;
uniform float uCamAlt;        // camera altitude above MSL (m)

float rayleighPhase(float c) { return 3.0 / (16.0 * PI) * (1.0 + c * c); }
float miePhase(float c) {
  float g = MIE_G, g2 = g * g;
  return 3.0 / (8.0 * PI) * ((1.0 - g2) * (1.0 + c * c)) / ((2.0 + g2) * pow(max(1.0 + g2 - 2.0 * g * c, 1e-4), 1.5));
}
vec2 raySphere(vec3 ro, vec3 rd, float r) {
  float b = dot(ro, rd);
  float c = dot(ro, ro) - r * r;
  float d = b * b - c;
  if (d < 0.0) return vec2(-1e9, -1e9); // miss: both distances negative (never counts as a hit)
  d = sqrt(d);
  return vec2(-b - d, -b + d);
}
// local extinction coefficients at altitude h
vec3 extinctionAt(float h, out vec3 scatR, out float scatM) {
  float dR = exp(-h / H_R);
  float dM = exp(-h / H_M);
  float dO = max(0.0, 1.0 - abs(h - 25000.0) / 15000.0);
  scatR = BETA_R * dR;
  scatM = BETA_M_S * dM;
  return BETA_R * dR + vec3(BETA_M_E * dM) + BETA_O * dO;
}
vec3 transmittanceToSpace(vec3 p, vec3 dir) {
  vec2 t = raySphere(p, dir, R_ATMOS);
  vec2 g = raySphere(p, dir, R_PLANET);
  if (g.x > 0.0) return vec3(0.0);
  float L = max(t.y, 0.0);
  const int N = 6;
  float ds = L / float(N);
  vec3 tau = vec3(0.0);
  vec3 sR; float sM;
  for (int i = 0; i < N; i++) {
    vec3 q = p + dir * ((float(i) + 0.5) * ds);
    tau += extinctionAt(length(q) - R_PLANET, sR, sM) * ds;
  }
  return exp(-tau);
}
// single scattering along a view ray from altitude camAlt; returns radiance, writes transmittance
vec3 skyRadiance(float camAlt, vec3 dir, vec3 sunDir, out vec3 transmittance) {
  vec3 ro = vec3(0.0, R_PLANET + max(camAlt, 1.0), 0.0);
  vec2 ta = raySphere(ro, dir, R_ATMOS);
  vec2 tg = raySphere(ro, dir, R_PLANET);
  float tMax = ta.y;
  if (tg.x > 0.0) tMax = tg.x;
  float tMin = max(ta.x, 0.0);
  transmittance = vec3(1.0);
  if (tMax <= tMin) return vec3(0.0);
  const int N = 24;
  float ds = (tMax - tMin) / float(N);
  vec3 sumR = vec3(0.0), sumM = vec3(0.0);
  vec3 tauView = vec3(0.0);
  vec3 sR; float sM;
  for (int i = 0; i < N; i++) {
    vec3 p = ro + dir * (tMin + (float(i) + 0.5) * ds);
    float h = length(p) - R_PLANET;
    vec3 ext = extinctionAt(h, sR, sM);
    tauView += ext * ds * 0.5;
    vec3 Tsun = transmittanceToSpace(p, sunDir);
    vec3 T = exp(-tauView) * Tsun;
    sumR += sR * T * ds;
    sumM += vec3(sM) * T * ds;
    tauView += ext * ds * 0.5;
  }
  transmittance = exp(-tauView);
  float c = dot(dir, sunDir);
  // crude multiple-scattering compensation: a little isotropic ambient fill
  vec3 ms = (sumR + sumM) * 0.05;
  return uSunIntensity * (sumR * rayleighPhase(c) + sumM * miePhase(c) + ms);
}

// ---- sky-view LUT addressing: u = azimuth (atan2(z, x)), v = non-linear latitude ----
vec2 dirToLutUv(vec3 d) {
  float lat = asin(clamp(d.y, -1.0, 1.0));
  float v = 0.5 + 0.5 * sign(lat) * sqrt(abs(lat) / (0.5 * PI));
  float u = atan(d.z, d.x) / (2.0 * PI) + 0.5;
  return vec2(u, v);
}
vec3 lutUvToDir(vec2 uv) {
  float s = (uv.y - 0.5) * 2.0;
  float lat = sign(s) * s * s * 0.5 * PI;
  float az = (uv.x - 0.5) * 2.0 * PI;
  return vec3(cos(lat) * cos(az), sin(lat), cos(lat) * sin(az));
}
`;

/** GLSL for shaders that only SAMPLE the LUT (terrain, ocean, background). */
export const SKY_SAMPLE_GLSL = /* glsl */ `
uniform sampler2D uSkyLut;   // rgb radiance, a = mean transmittance to space
uniform vec3 uSunDir;
uniform vec3 uSunColor;      // sun irradiance at the camera (already attenuated)
uniform vec3 uAmbientUp;     // sky irradiance from above (approx)
uniform vec3 uAmbientHorizon;
uniform float uCamAlt;
#ifndef PI
#define PI 3.141592653589793
#endif
vec2 dirToLutUv(vec3 d) {
  float lat = asin(clamp(d.y, -1.0, 1.0));
  float v = 0.5 + 0.5 * sign(lat) * sqrt(abs(lat) / (0.5 * PI));
  float u = atan(d.z, d.x) / (2.0 * PI) + 0.5;
  return vec2(u, v);
}
vec4 skyLut(vec3 d) { return texture2D(uSkyLut, dirToLutUv(normalize(d))); }
// optical depth integral of an exponential density between heights h0 and h1 over distance L
float expIntegral(float h0, float h1, float L, float H) {
  float dh = h1 - h0;
  if (abs(dh) < 1.0) return L * exp(-0.5 * (h0 + h1) / H);
  return L * H * (exp(-h0 / H) - exp(-h1 / H)) / dh;
}
${FOG_GLSL}
// aerial perspective for a segment camera→point: returns in-scattered radiance, writes transmittance
vec3 aerialPerspective(vec3 viewDir, float dist, float hCam, float hPt, out vec3 T) {
  vec3 betaR = vec3(5.802e-6, 13.558e-6, 33.1e-6);
  float r = expIntegral(max(hCam, 0.0), max(hPt, 0.0), dist, 8000.0);
  float m = expIntegral(max(hCam, 0.0), max(hPt, 0.0), dist, 1200.0);
  vec3 tau = betaR * r + vec3(4.44e-6 * m);
  T = exp(-tau);
  vec4 sky = skyLut(viewDir);
  float Tinf = clamp(sky.a, 0.0, 0.999);
  vec3 ins = sky.rgb * (vec3(1.0) - T) / max(1.0 - Tinf, 0.05);
  // Short slant paths (looking down from a few km): pure single-scattering Rayleigh airlight with no aerosol
  // and no eye adaptation turns nearby ground teal and dark forest blue. Trimmed there; untouched once the
  // path becomes opaque, so distant terrain still merges into the sky at the horizon.
  float f = 1.0 - dot(T, vec3(1.0 / 3.0));
  ins *= mix(0.55, 1.0, smoothstep(0.05, 0.6, f));
  return weatherAir(ins, T, dist, hCam, hPt);
}
`;
