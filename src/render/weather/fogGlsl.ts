export const FOG_GLSL = /* glsl */ `
uniform vec3 uWeather;

vec3 weatherAir(vec3 radiance, inout vec3 transmission, float dist, float fromHeight, float toHeight) {
  if (uWeather.x <= 0.0) return radiance;
  float path = expIntegral(max(fromHeight, 0.0), max(toHeight, 0.0), dist, uWeather.y);
  float clear = exp(-uWeather.x * path);
  transmission *= clear;
  vec3 mist = mix(uAmbientHorizon, uAmbientUp, 0.6) + 0.06 * uSunColor;
  return mix(mist, radiance, clear);
}

vec3 weatherSky(vec3 radiance, vec3 direction) {
  vec3 transmission = vec3(1.0);
  return weatherAir(radiance, transmission, 60000.0, uCamAlt, uCamAlt + 60000.0 * direction.y);
}

vec3 wetPavement(vec3 lit, vec3 viewDir, float grain) {
  if (uWeather.z <= 0.0) return lit;
  float wet = uWeather.z * clamp(0.78 - 1.2 * grain, 0.0, 1.0);
  float sheen = pow(1.0 - clamp(-viewDir.y, 0.0, 1.0), 5.0);
  return lit * (1.0 - 0.4 * wet) + uAmbientHorizon * (0.17 * wet * sheen);
}
`;
