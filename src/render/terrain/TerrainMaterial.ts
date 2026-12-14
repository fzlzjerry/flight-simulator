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
import { CLOUD_COMMON_GLSL, type CloudField } from '../sky/Clouds';
import { TEXTURE_QUALITY } from '../textureQuality';
import { AIRFIELDS } from '../../world/runway';

export function airfieldExclusions() {
  return AIRFIELDS.map(f => ({
    bounds: new THREE.Vector4(...f.point(f.length / 2), f.length / 2, f.width / 2),
    axis: new THREE.Vector2(Math.cos(f.heading), Math.sin(f.heading)),
  }));
}

const enhanced = new WeakSet<THREE.MeshStandardMaterial>();
export function enhanceAtmosphere<M extends THREE.MeshStandardMaterial>(m: M, sky: Sky, clouds: CloudField): M {
  if (enhanced.has(m)) return m;
  enhanced.add(m);
  const prev = m.onBeforeCompile, key = m.customProgramCacheKey();
  m.onBeforeCompile = (shader, renderer) => {
    prev.call(m, shader, renderer);
    Object.assign(shader.uniforms, sky.shared, clouds.uniforms);
    const directional = THREE.ShaderChunk.lights_fragment_begin.replace('getDirectionalLightInfo( directionalLight, directLight );',
      'getDirectionalLightInfo( directionalLight, directLight ); directLight.color *= localCloud;');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\n${SKY_SAMPLE_GLSL}\n${CLOUD_COMMON_GLSL}`)
      .replace('#include <lights_fragment_begin>', `
        vec3 localRel = transpose(mat3(viewMatrix)) * -vViewPosition;
        float localHeight = uCamAlt + localRel.y;
        float localCloud = cloudShadow(vec2(-localRel.z, localRel.x), localHeight);
        ${directional}`)
      .replace('#include <opaque_fragment>', `
        vec3 localTrans;
        float localDist = max(length(localRel), 0.001);
        vec3 localAir = aerialPerspective(localRel / localDist, localDist, uCamAlt, localHeight, localTrans);
        outgoingLight = outgoingLight * localTrans + localAir;
        #include <opaque_fragment>`);
  };
  m.customProgramCacheKey = () => `${key}|local-atmosphere`;
  m.needsUpdate = true;
  return m;
}

export function enhanceAtmosphereObject(root: THREE.Object3D, sky: Sky, clouds: CloudField): void {
  root.traverse(o => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh) return;
    for (const m of Array.isArray(mesh.material) ? mesh.material : [mesh.material]) {
      if (m instanceof THREE.MeshStandardMaterial) enhanceAtmosphere(m, sky, clouds);
    }
  });
}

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

/**
 * Land cover for the plains: farmland on a rotated field grid per 2.6 km district (strips 110–300 m wide cut
 * into fields 140–560 m long, a crop per field, crop rows near the camera), hedgerows or tracks between
 * fields, slightly wandering paved roads along the district edges and villages (buildings on a 24 m grid,
 * streets) in some districts. Lines are antialiased against the pixel footprint `fp` (m) and every pattern
 * fades to its mean colour once it is only a few pixels across.
 */
export const LANDCOVER_GLSL = /* glsl */ `
const float DISTRICT = 2600.0;
float lineAA(float d, float w, float fp) {
  return (1.0 - smoothstep(w, w + fp, d)) * min(1.0, 2.0 * w / max(fp, 1e-3));
}
vec3 farmland(vec2 p, float fp) {
  vec2 dc = floor(p / DISTRICT);
  float dh = hash12(dc + 17.0);
  float ang = (dh - 0.5) * 0.9;
  float c = cos(ang), s = sin(ang);
  vec2 q = p - (dc + 0.5) * DISTRICT;
  q = vec2(c * q.x - s * q.y, s * q.x + c * q.y);
  float sw = mix(110.0, 300.0, hash12(dc + 3.1));
  float si = floor(q.x / sw);
  float fl = mix(140.0, 560.0, hash12(vec2(si, dh * 91.0)));
  float fo = hash12(vec2(si, 9.7 + dh)) * fl;
  float fj = floor((q.y + fo) / fl);
  vec2 fid = vec2(si, fj) + dc * 37.0;
  float crop = hash12(fid);
  vec3 col = crop < 0.18 ? vec3(0.30, 0.25, 0.11)   // ripe grain
           : crop < 0.36 ? vec3(0.07, 0.13, 0.03)   // green crop
           : crop < 0.48 ? vec3(0.13, 0.18, 0.05)   // young crop
           : crop < 0.64 ? vec3(0.115, 0.075, 0.035) // ploughed
           : crop < 0.84 ? vec3(0.06, 0.105, 0.03)  // pasture
           :               vec3(0.17, 0.155, 0.08); // fallow, stubble
  col *= 0.86 + 0.28 * hash12(fid + 5.3);
  // soil moisture / growth variation inside the field, streaked along the rows (fades with distance)
  float var = vnoise(vec2(q.x * 0.045, q.y * 0.012) + fid * 1.7) * 0.6 + vnoise(q * 0.11 + fid) * 0.4;
  col *= mix(1.0, 0.82 + 0.36 * var, 1.0 - smoothstep(4.0, 25.0, fp));
  // crop rows (near range only)
  float rows = 0.5 + 0.5 * sin(q.x * 2.1 + hash12(fid + 1.1) * 6.28);
  col *= 1.0 - 0.12 * rows * (1.0 - smoothstep(0.3, 1.2, fp));
  // field edges: hedgerows or tracks, chosen per strip
  float dx = sw * (0.5 - abs(fract(q.x / sw) - 0.5));
  float dy = fl * (0.5 - abs(fract((q.y + fo) / fl) - 0.5));
  bool hedge = hash12(vec2(si, 4.4 + dh)) < 0.45;
  vec3 edgeCol = hedge ? vec3(0.025, 0.045, 0.02) : vec3(0.16, 0.14, 0.10);
  float e = max(lineAA(dx, hedge ? 3.0 : 1.5, fp), lineAA(dy, 1.5, fp));
  col = mix(col, edgeCol, e);
  col = mix(col, vec3(0.13, 0.14, 0.065), smoothstep(sw * 0.08, sw * 0.3, fp));
  // village in some districts: buildings on a 24 m grid with sun shadows, yard trees, streets
  if (hash12(dc + 31.0) < 0.16) {
    vec2 vc = (vec2(hash12(dc + 41.0), hash12(dc + 43.0)) - 0.5) * DISTRICT * 0.5;
    float R = mix(180.0, 420.0, hash12(dc + 47.0));
    vec2 vq = q - vc;
    float inV = 1.0 - smoothstep(R * 0.6, R, length(vq) + 60.0 * (vnoise(q * 0.01) - 0.5));
    if (inV > 0.0) {
      vec2 cell = floor(vq / 24.0);
      vec2 fc = fract(vq / 24.0);
      float built = step(hash12(cell + dc * 7.0), 0.7 * inV);
      vec2 bsz = mix(vec2(0.3), vec2(0.62), vec2(hash12(cell + 1.3), hash12(cell + 2.9)));
      vec2 bc = vec2(0.5) + (vec2(hash12(cell + 6.1), hash12(cell + 6.7)) - 0.5) * (1.0 - bsz) * 0.6;
      float inB = step(abs(fc.x - bc.x), bsz.x * 0.5) * step(abs(fc.y - bc.y), bsz.y * 0.5) * built;
      // shadow: the footprint displaced away from the sun by height / tan(elevation), in district axes
      vec2 sunNE = vec2(-uSunDir.z, uSunDir.x);
      vec2 sunQ = vec2(c * sunNE.x - s * sunNE.y, s * sunNE.x + c * sunNE.y);
      float tanEl = max(uSunDir.y, 0.05) / max(length(sunNE), 1e-3);
      vec2 so = -sunQ / max(length(sunQ), 1e-3) * min(7.0 / tanEl, 30.0) / 24.0;
      vec2 fs = fc - so;
      float inS = step(abs(fs.x - bc.x), bsz.x * 0.5) * step(abs(fs.y - bc.y), bsz.y * 0.5) * built * (1.0 - inB);
      float rr = hash12(cell + 9.1);
      vec3 roof = rr < 0.5 ? vec3(0.17, 0.065, 0.04) : rr < 0.8 ? vec3(0.09, 0.09, 0.095) : vec3(0.2, 0.19, 0.17);
      roof *= 0.85 + 0.3 * hash12(cell + 4.4);
      // yards: grass, gardens and trees
      float tree = step(0.62, vnoise(vq * 0.18 + cell));
      vec3 yard = mix(mix(vec3(0.05, 0.08, 0.03), vec3(0.09, 0.085, 0.07), hash12(cell + 3.3)), vec3(0.025, 0.045, 0.02), tree);
      float st = max(lineAA(abs(fract(vq.x / 120.0 + 0.5) - 0.5) * 120.0, 4.0, fp), lineAA(abs(fract(vq.y / 96.0 + 0.5) - 0.5) * 96.0, 4.0, fp));
      vec3 vcol = mix(yard, roof, inB) * (1.0 - 0.55 * inS);
      vcol = mix(vcol, vec3(0.08, 0.08, 0.075), st * (1.0 - inB));
      vcol = mix(vcol, vec3(0.085, 0.075, 0.06), smoothstep(3.0, 9.0, fp));
      col = mix(col, vcol, inV);
    }
  }
  return col;
}
// paved roads along the district edges, wandering by up to ±40 m; returns coverage 0..1
float roads(vec2 p, float fp) {
  float kn = floor(p.x / DISTRICT + 0.5), ke = floor(p.y / DISTRICT + 0.5);
  float rn = abs(p.x - kn * DISTRICT - 80.0 * (vnoise(vec2(p.y * 0.0015, kn)) - 0.5));
  float re = abs(p.y - ke * DISTRICT - 80.0 * (vnoise(vec2(p.x * 0.0015, ke + 50.0)) - 0.5));
  return max(lineAA(rn, 3.5, fp), lineAA(re, 3.5, fp));
}
`;

export const CURVATURE_GLSL = /* glsl */ `
const float R_EARTH_VIS = 6371000.0;
vec4 curve(vec4 wp) { wp.y -= (wp.x * wp.x + wp.z * wp.z) / (2.0 * R_EARTH_VIS); return wp; }
`;

export function visualCurvatureDrop(x: number, z: number): number { return (x * x + z * z) / 12742000; }

/** Near-range CC0 detail textures (grass, rock, sand, snow) — see terrainTextures.ts. */
function detailUniforms(baseUrl: string) {
  const loader = new THREE.TextureLoader();
  const u: Record<string, THREE.IUniform> = {
    uTexOff: { value: TERRAIN_TEXTURES.map(() => new THREE.Vector2()) },
    uTexOff2: { value: TERRAIN_TEXTURES.map(() => new THREE.Vector2()) },
    uTexTile: { value: new THREE.Vector4(...TERRAIN_TEXTURES.map((t) => t.tile_m)) },
    uMacroOff: { value: new THREE.Vector4() },
  };
  TERRAIN_TEXTURES.forEach((t, i) => {
    const tex = loader.load(baseUrl + t.file);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
    tex.anisotropy = TEXTURE_QUALITY.anisotropy;
    u[`uTex${i}`] = { value: tex };
  });
  return u;
}

/** scale of the second (anti-tiling) detail layer relative to the texture's own tile */
const DETAIL_SCALE2 = 3.3;
/** the mid-range layer's tiles (m): the grass photograph, and the rock one turned 90° (incommensurate sizes) */
const MACRO_TILE_A = 530;
const MACRO_TILE_B = 2270;

/**
 * Texture coordinates of the detail textures stay precise far from the world origin: the origin's position is
 * reduced modulo each tile size in double precision here, the shader adds the small camera-relative offset.
 */
export function updateTerrainDetail(material: THREE.ShaderMaterial, originN: number, originE: number): void {
  const off = material.uniforms.uTexOff?.value as THREE.Vector2[] | undefined;
  const off2 = material.uniforms.uTexOff2?.value as THREE.Vector2[] | undefined;
  if (!off || !off2) return;
  const md = (x: number, tile: number) => x - Math.floor(x / tile) * tile;
  (material.uniforms.uMacroOff.value as THREE.Vector4).set(md(originN, MACRO_TILE_A), md(originE, MACRO_TILE_A), md(originE, MACRO_TILE_B), md(-originN, MACRO_TILE_B));
  TERRAIN_TEXTURES.forEach((t, i) => {
    const m = (x: number, tile: number) => x - Math.floor(x / tile) * tile;
    off[i].set(m(originN, t.tile_m), m(originE, t.tile_m));
    // second, larger and rotated copy (anti-tiling): tile × DETAIL_SCALE2, axes swapped
    const t2 = t.tile_m * DETAIL_SCALE2;
    off2[i].set(m(originE, t2), m(-originN, t2));
  });
}

export function createTerrainMaterial(sky: Sky, clouds: CloudField, baseUrl = '/'): THREE.ShaderMaterial {
  const fields = airfieldExclusions();
  return new THREE.ShaderMaterial({
    uniforms: { ...shadowUniforms(), ...sky.shared, ...clouds.uniforms, ...detailUniforms(baseUrl), uOriginNE: { value: new THREE.Vector2() },
      uAirfields: { value: fields.map(f => f.bounds) }, uAirfieldAxes: { value: fields.map(f => f.axis) } },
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
      ${CLOUD_COMMON_GLSL}
      ${NOISE_GLSL}
      ${LANDCOVER_GLSL}
      ${SHADOW_FRAGMENT_PARS}
      uniform sampler2D uTex0, uTex1, uTex2, uTex3; // grass, rock, sand, snow
      uniform vec2 uTexOff[4];
      uniform vec2 uTexOff2[4];
      uniform vec4 uTexTile;
      uniform vec4 uMacroOff;
      uniform vec4 uAirfields[${fields.length}];
      uniform vec2 uAirfieldAxes[${fields.length}];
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
        // (beyond the fade both are their mean: the noise is not evaluated for most of the screen)
        float nd = fd < 1.0 ? mix(vnoise(p * 0.11) * 0.5 + vnoise(p * 0.47) * 0.3 + vnoise(p * 1.9) * 0.2, 0.5, fd) : 0.5;
        float dryN = vnoise(p * 0.00021 + 3.7);
        // linear albedos (typical measured values)
        vec3 sand = vec3(0.34, 0.29, 0.20);
        vec3 grass = mix(vec3(0.045, 0.085, 0.022), vec3(0.09, 0.12, 0.035), n1);
        // forest canopy: crowns of ~4–8 m with dark gaps (faded to their mean with distance)
        float crowns = dist < 1500.0 ? mix(vnoise(p * 0.21) * 0.6 + vnoise(p * 0.53 + 1.7) * 0.4, 0.5, dist / 1500.0) : 0.5;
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
        // farmland on the plains: away from the coast, the airfield and steep or high ground
        float fp = max(fwidth(p.x) + fwidth(p.y), 1e-3) * 0.7;
        float dRwy = 1e9;
        for (int i = 0; i < ${fields.length}; ++i) {
          vec2 offset = p - uAirfields[i].xy, axis = uAirfieldAxes[i];
          vec2 uv = vec2(dot(offset, axis), dot(offset, vec2(-axis.y, axis.x)));
          dRwy = min(dRwy, length(max(abs(uv) - uAirfields[i].zw, vec2(0.0))));
        }
        float agri = smoothstep(0.38, 0.55, vnoise(p * 0.00011 + 9.1)) * (1.0 - smoothstep(0.05, 0.13, slope))
          * (1.0 - smoothstep(650.0, 950.0, h)) * smoothstep(4.0, 12.0, h) * smoothstep(700.0, 1100.0, dRwy);
        float tForest = smoothstep(0.55, 0.6, n1 + (nd - 0.5) * 0.12) * (1.0 - smoothstep(1100.0, 1700.0, h)) * (1.0 - 0.75 * agri)
          * smoothstep(350.0, 550.0, dRwy);
        col = mix(col, forest, tForest);
        if (dRwy < 140.0) {
          float mowing = sin(dRwy * 0.46) * (1.0 - smoothstep(2.0, 7.0, fp));
          vec3 turf = mix(vec3(0.072, 0.118, 0.036), vec3(0.15, 0.14, 0.06), dryN);
          col = mix(col, turf * (1.0 + 0.105 * mowing), 0.85 * (1.0 - smoothstep(70.0, 140.0, dRwy)));
          float verge = 1.0 - smoothstep(0.8, 3.8 + fp, dRwy + 1.7 * (nd - 0.5));
          col = mix(col, vec3(0.175, 0.15, 0.107), verge * min(1.0, 3.0 / fp));
        }
        float tFarm = agri * (1.0 - tForest);
        if (tFarm > 0.003) col = mix(col, farmland(p, fp), tFarm);
        // paved roads on the open ground
        float tRoad = roads(p, fp) * smoothstep(3.0, 8.0, h) * (1.0 - smoothstep(0.12, 0.25, slope)) * smoothstep(300.0, 600.0, dRwy);
        col = mix(col, vec3(0.075, 0.075, 0.07), tRoad);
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
        // mid range: the aerial photographs again at hundreds of metres per tile, as the light-and-dark texture of
        // the land (scrub, bare patches, field margins, stands) the procedural albedo lacks between the near detail
        // and the haze; luminance only, so the land cover keeps its colours
        float fadeM = smoothstep(400.0, 1500.0, dist) * (1.0 - smoothstep(15000.0, 40000.0, dist)) * step(0.0, h);
        if (fadeM > 0.0) {
          vec3 ma = texture2D(uTex0, (vRelNE + uMacroOff.xy) / ${MACRO_TILE_A.toFixed(1)}).rgb / max(textureLod(uTex0, vec2(0.5), 10.0).rgb, vec3(0.03));
          vec3 mb = texture2D(uTex1, (vec2(vRelNE.y, -vRelNE.x) + uMacroOff.zw) / ${MACRO_TILE_B.toFixed(1)}).rgb / max(textureLod(uTex1, vec2(0.5), 10.0).rgb, vec3(0.03));
          float lum = dot(0.55 * ma + 0.45 * mb, vec3(0.3, 0.59, 0.11));
          col *= mix(1.0, clamp(lum, 0.55, 1.5), 0.6 * fadeM * (1.0 - 0.5 * tSnow));
        }
        // near range: real CC0 surface detail (fades out by 1.5 km where the tiles would only repeat or alias);
        // the forest has its own canopy pattern, so grass detail only on open ground
        wd.x *= 1.0 - (tForest + 0.6 * tFarm) * (1.0 - tRock);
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
        vec3 lit = col * (uSunColor * ndl * getShadowMask() * cloudShadow(vRelNE, h) + amb);
        vec3 vd = vRel / max(dist, 1e-3);
        vec3 T;
        vec3 ins = aerialPerspective(vd, dist, uCamAlt, max(h, 0.0), T);
        gl_FragColor = vec4(lit * T + ins, 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
  });
}
