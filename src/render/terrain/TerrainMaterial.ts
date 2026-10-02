/**
 * Terrain shading: procedural albedo from height/slope/noise (sand, grass, forest, dry grass, rock, snow,
 * sea floor), sun + sky lighting, aerial perspective from the sky LUT, and the visual earth-curvature
 * drop (d²/2R) applied in the vertex shader (physics stays flat-earth).
 */
import * as THREE from 'three';
import { SKY_SAMPLE_GLSL } from '../sky/atmosphereGlsl';
import type { Sky } from '../sky/Sky';

export const NOISE_GLSL = /* glsl */ `
float hash12(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}
float vnoise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  float a = hash12(i), b = hash12(i + vec2(1.0, 0.0)), c = hash12(i + vec2(0.0, 1.0)), d = hash12(i + vec2(1.0, 1.0));
  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
}
`;

export const CURVATURE_GLSL = /* glsl */ `
const float R_EARTH_VIS = 6371000.0;
vec4 curve(vec4 wp) { wp.y -= (wp.x * wp.x + wp.z * wp.z) / (2.0 * R_EARTH_VIS); return wp; }
`;

export function createTerrainMaterial(sky: Sky): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: { ...sky.shared, uOriginNE: { value: new THREE.Vector2() } },
    vertexShader: /* glsl */ `
      #include <common>
      #include <logdepthbuf_pars_vertex>
      uniform vec2 uOriginNE;
      varying vec3 vRel;
      varying vec3 vNormal;
      varying float vHeight;
      varying vec2 vNE;
      ${CURVATURE_GLSL}
      void main() {
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vHeight = position.y;
        vNormal = normal;
        vNE = vec2(-wp.z, wp.x) + uOriginNE;
        wp = curve(wp);
        vRel = wp.xyz;
        gl_Position = projectionMatrix * viewMatrix * wp;
        #include <logdepthbuf_vertex>
      }`,
    fragmentShader: /* glsl */ `
      precision highp float;
      #include <common>
      #include <logdepthbuf_pars_fragment>
      ${SKY_SAMPLE_GLSL}
      ${NOISE_GLSL}
      varying vec3 vRel;
      varying vec3 vNormal;
      varying float vHeight;
      varying vec2 vNE;
      void main() {
        #include <logdepthbuf_fragment>
        vec3 N = normalize(vNormal);
        float slope = 1.0 - N.y;
        float h = vHeight;
        vec2 p = vNE;
        float dist = length(vRel);
        // fade fine noise with distance (anti-aliasing)
        float fd = clamp(dist / 3000.0, 0.0, 1.0);
        float n1 = vnoise(p * 0.0007) * 0.6 + vnoise(p * 0.0031) * 0.3 + vnoise(p * 0.013) * 0.1;
        float nd = mix(vnoise(p * 0.11) * 0.5 + vnoise(p * 0.47) * 0.3 + vnoise(p * 1.9) * 0.2, 0.5, fd);
        float dryN = vnoise(p * 0.00021 + 3.7);
        // linear albedos (typical measured values)
        vec3 sand = vec3(0.34, 0.29, 0.20);
        vec3 grass = mix(vec3(0.045, 0.085, 0.022), vec3(0.09, 0.12, 0.035), n1);
        vec3 forest = vec3(0.022, 0.042, 0.016);
        vec3 dry = vec3(0.15, 0.13, 0.07);
        vec3 rock = mix(vec3(0.11, 0.10, 0.09), vec3(0.19, 0.17, 0.15), n1);
        vec3 snow = vec3(0.78, 0.80, 0.84);
        vec3 seabed = vec3(0.10, 0.11, 0.09);
        vec3 col = grass;
        col = mix(col, dry, smoothstep(0.55, 0.85, dryN) * 0.7);
        col = mix(col, forest, smoothstep(0.5, 0.68, n1 + (nd - 0.5) * 0.25) * (1.0 - smoothstep(1100.0, 1700.0, h)));
        col = mix(sand, col, smoothstep(1.05, 1.6, h));
        col = mix(col, rock, smoothstep(0.22, 0.42, slope + (nd - 0.5) * 0.12) + smoothstep(1700.0, 2400.0, h) * 0.6);
        float snowLine = 1950.0 + n1 * 450.0;
        col = mix(col, snow, smoothstep(snowLine, snowLine + 250.0, h) * (1.0 - smoothstep(0.35, 0.65, slope)));
        if (h < 0.0) col = mix(seabed, sand, smoothstep(-12.0, 0.0, h));
        col *= 0.82 + 0.36 * nd;
        float ndl = max(dot(N, uSunDir), 0.0);
        vec3 amb = mix(uAmbientHorizon, uAmbientUp, N.y * 0.5 + 0.5);
        vec3 lit = col * (uSunColor * ndl + amb);
        vec3 vd = vRel / max(dist, 1e-3);
        vec3 T;
        vec3 ins = aerialPerspective(vd, dist, uCamAlt, max(h, 0.0), T);
        gl_FragColor = vec4(lit * T + ins, 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
  });
}
