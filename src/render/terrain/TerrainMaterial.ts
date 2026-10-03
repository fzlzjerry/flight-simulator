/**
 * Terrain shading: procedural albedo from height/slope/noise (sand, grass, forest, dry grass, rock, snow,
 * sea floor), sun + sky lighting, aerial perspective from the sky LUT, and the visual earth-curvature
 * drop (d²/2R) applied in the vertex shader (physics stays flat-earth).
 */
import * as THREE from 'three';
import { SKY_SAMPLE_GLSL } from '../sky/atmosphereGlsl';
import type { Sky } from '../sky/Sky';
import { SHADOW_FRAGMENT_PARS, SHADOW_VERTEX, SHADOW_VERTEX_PARS, shadowUniforms } from '../shadowGlsl';
import { TERRAIN_TEXTURES } from './terrainTextures';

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

/** Near-range CC0 detail textures (grass, rock, sand, snow) — see terrainTextures.ts. */
function detailUniforms(baseUrl: string) {
  const loader = new THREE.TextureLoader();
  const u: Record<string, THREE.IUniform> = {
    uTexOff: { value: TERRAIN_TEXTURES.map(() => new THREE.Vector2()) },
    uTexOff2: { value: TERRAIN_TEXTURES.map(() => new THREE.Vector2()) },
    uTexTile: { value: new THREE.Vector4(...TERRAIN_TEXTURES.map((t) => t.tile_m)) },
  };
  TERRAIN_TEXTURES.forEach((t, i) => {
    const tex = loader.load(baseUrl + t.file);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
    tex.anisotropy = 8;
    u[`uTex${i}`] = { value: tex };
  });
  return u;
}

/** scale of the second (anti-tiling) detail layer relative to the texture's own tile */
const DETAIL_SCALE2 = 3.3;

/**
 * Texture coordinates of the detail textures stay precise far from the world origin: the origin's position is
 * reduced modulo each tile size in double precision here, the shader adds the small camera-relative offset.
 */
export function updateTerrainDetail(material: THREE.ShaderMaterial, originN: number, originE: number): void {
  const off = material.uniforms.uTexOff?.value as THREE.Vector2[] | undefined;
  const off2 = material.uniforms.uTexOff2?.value as THREE.Vector2[] | undefined;
  if (!off || !off2) return;
  TERRAIN_TEXTURES.forEach((t, i) => {
    const m = (x: number, tile: number) => x - Math.floor(x / tile) * tile;
    off[i].set(m(originN, t.tile_m), m(originE, t.tile_m));
    // second, larger and rotated copy (anti-tiling): tile × DETAIL_SCALE2, axes swapped
    const t2 = t.tile_m * DETAIL_SCALE2;
    off2[i].set(m(originE, t2), m(-originN, t2));
  });
}

export function createTerrainMaterial(sky: Sky, baseUrl = '/'): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: { ...shadowUniforms(), ...sky.shared, ...detailUniforms(baseUrl), uOriginNE: { value: new THREE.Vector2() } },
    lights: true,
    vertexShader: /* glsl */ `
      #include <common>
      #include <logdepthbuf_pars_vertex>
      ${SHADOW_VERTEX_PARS}
      uniform vec2 uOriginNE;
      varying vec3 vRel;
      varying vec3 vNormal;
      varying float vHeight;
      varying vec2 vNE;
      varying vec2 vRelNE;
      ${CURVATURE_GLSL}
      void main() {
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vHeight = position.y;
        vNormal = normal;
        vRelNE = vec2(-wp.z, wp.x);
        vNE = vRelNE + uOriginNE;
        wp = curve(wp);
        vRel = wp.xyz;
        ${SHADOW_VERTEX('wp', 'normal')}
        gl_Position = projectionMatrix * viewMatrix * wp;
        #include <logdepthbuf_vertex>
      }`,
    fragmentShader: /* glsl */ `
      precision highp float;
      #include <common>
      #include <logdepthbuf_pars_fragment>
      ${SKY_SAMPLE_GLSL}
      ${NOISE_GLSL}
      ${SHADOW_FRAGMENT_PARS}
      uniform sampler2D uTex0, uTex1, uTex2, uTex3; // grass, rock, sand, snow
      uniform vec2 uTexOff[4];
      uniform vec2 uTexOff2[4];
      uniform vec4 uTexTile;
      varying vec3 vRel;
      varying vec3 vNormal;
      varying float vHeight;
      varying vec2 vNE;
      varying vec2 vRelNE;
      // texture relative to its own mean (1×1 mip): adds the real surface pattern, keeps the procedural albedo.
      // Repetition breakers: the tile is also sampled rotated 90° and shifted (an integer-period transform, so
      // the floating-origin tile offset stays seamless) and the two are blended by world-space noise at about
      // the tile size; a larger rotated copy (× DETAIL_SCALE2) is mixed in on top.
      vec3 detailOf(sampler2D t, vec2 rel, vec2 off, vec2 off2, float tile, float mask) {
        vec2 uv = (rel + off) / tile;
        vec3 a = texture2D(t, uv).rgb;
        vec3 a2 = texture2D(t, vec2(uv.y, -uv.x) + vec2(0.37, 0.71)).rgb;
        vec3 b = texture2D(t, (vec2(rel.y, -rel.x) + off2) / (tile * ${DETAIL_SCALE2.toFixed(2)})).rgb;
        return (0.6 * mix(a, a2, mask) + 0.4 * b) / max(textureLod(t, vec2(0.5), 10.0).rgb, vec3(0.03));
      }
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
        // forest canopy: crowns of ~4–8 m with dark gaps (faded to their mean with distance)
        float crowns = mix(vnoise(p * 0.21) * 0.6 + vnoise(p * 0.53 + 1.7) * 0.4, 0.5, clamp(dist / 1500.0, 0.0, 1.0));
        // stands of different species/age (visible from altitude), lighter broadleaf to dark conifer
        float stands = vnoise(p * 0.0045 + 7.7) * 0.6 + vnoise(p * 0.018 + 2.1) * 0.4;
        vec3 forest = mix(vec3(0.026, 0.048, 0.021), vec3(0.052, 0.082, 0.03), stands) * (0.55 + 0.9 * crowns);
        vec3 dry = vec3(0.15, 0.13, 0.07);
        vec3 rock = mix(vec3(0.11, 0.10, 0.09), vec3(0.19, 0.17, 0.15), n1);
        vec3 snow = vec3(0.78, 0.80, 0.84);
        vec3 seabed = vec3(0.10, 0.11, 0.09);
        // albedo and, in parallel, the weights of the detail textures (grass incl. dry grass/forest, rock, sand, snow)
        vec3 col = grass;
        vec4 wd = vec4(1.0, 0.0, 0.0, 0.0);
        col = mix(col, dry, smoothstep(0.55, 0.85, dryN) * 0.7);
        float tForest = smoothstep(0.55, 0.6, n1 + (nd - 0.5) * 0.12) * (1.0 - smoothstep(1100.0, 1700.0, h));
        col = mix(col, forest, tForest);
        float tSand = smoothstep(1.05, 1.6, h);
        col = mix(sand, col, tSand);
        wd = mix(vec4(0.0, 0.0, 1.0, 0.0), wd, tSand);
        float tRock = clamp(smoothstep(0.22, 0.42, slope + (nd - 0.5) * 0.12) + smoothstep(1700.0, 2400.0, h) * 0.6, 0.0, 1.0);
        col = mix(col, rock, tRock);
        wd = mix(wd, vec4(0.0, 1.0, 0.0, 0.0), tRock);
        float snowLine = 1950.0 + n1 * 450.0;
        float tSnow = smoothstep(snowLine, snowLine + 250.0, h) * (1.0 - smoothstep(0.35, 0.65, slope));
        col = mix(col, snow, tSnow);
        wd = mix(wd, vec4(0.0, 0.0, 0.0, 1.0), tSnow);
        if (h < 0.0) {
          col = mix(seabed, sand, smoothstep(-12.0, 0.0, h));
          wd = vec4(0.0, 0.0, 1.0, 0.0);
        }
        col *= 0.82 + 0.36 * nd;
        // near range: real CC0 surface detail (fades out by 1.5 km where the tiles would only repeat or alias);
        // the forest has its own canopy pattern, so grass detail only on open ground
        wd.x *= 1.0 - tForest * (1.0 - tRock);
        float fadeD = 1.0 - smoothstep(200.0, 1500.0, dist);
        if (fadeD > 0.0) {
          vec3 dsum = vec3(0.0);
          float mk = smoothstep(0.3, 0.7, vnoise(p * 0.045 + 5.3));
          if (wd.x > 0.01) dsum += wd.x * detailOf(uTex0, vRelNE, uTexOff[0], uTexOff2[0], uTexTile.x, mk);
          if (wd.y > 0.01) dsum += wd.y * detailOf(uTex1, vRelNE, uTexOff[1], uTexOff2[1], uTexTile.y, mk);
          if (wd.z > 0.01) dsum += wd.z * detailOf(uTex2, vRelNE, uTexOff[2], uTexOff2[2], uTexTile.z, mk);
          if (wd.w > 0.01) dsum += wd.w * detailOf(uTex3, vRelNE, uTexOff[3], uTexOff2[3], uTexTile.w, mk);
          dsum += (1.0 - (wd.x + wd.y + wd.z + wd.w)) * vec3(1.0);
          col *= mix(vec3(1.0), dsum, 0.7 * fadeD);
        }
        float ndl = max(dot(N, uSunDir), 0.0);
        vec3 amb = mix(uAmbientHorizon, uAmbientUp, N.y * 0.5 + 0.5);
        vec3 lit = col * (uSunColor * ndl * getShadowMask() + amb);
        vec3 vd = vRel / max(dist, 1e-3);
        vec3 T;
        vec3 ins = aerialPerspective(vd, dist, uCamAlt, max(h, 0.0), T);
        gl_FragColor = vec4(lit * T + ins, 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
  });
}
