/**
 * Fair-weather cumulus layer. The cloud field is a coverage map (two tileable fbm textures made on the CPU at
 * start-up: a warped 24 km field for the cloud groups and a 1.5 km one for the cauliflower detail); where the
 * coverage is positive there is a cloud with a flat base and a domed top whose height grows with the coverage.
 *
 * Rendering: a slab-shaped box follows the camera (front faces from outside, back faces from inside the layer);
 * its fragment shader marches the view ray through the slab (steps proportional to distance, refined where a ray
 * enters a cloud, far samples from a blurred mip) and integrates extinction and in-scattering: sun light attenuated by the cloud above the sample (a two-lobe
 * transmittance standing in for multiple scattering), a forward/back Henyey–Greenstein phase, sky light from
 * above and ground bounce from below, then the same aerial perspective as the terrain. The same coverage gives
 * cloud shadows on the terrain, runway and ocean (`CLOUD_SHADOW_GLSL`) and on the aircraft (`shadowAt`).
 *
 * Limitation: the march does not see the depth buffer, so a mountain inside the layer is fogged by cloud behind
 * it, and an aircraft inside a cloud is drawn in front of it (the chase camera is close, so this is rarely
 * visible).
 */
import * as THREE from 'three';
import { SKY_SAMPLE_GLSL } from './atmosphereGlsl';
import type { Sky } from './Sky';

const COV_TILE = 24000; // m
const DET_TILE = 1500; // m
const COV_SIZE = 512;
const DET_SIZE = 256;

/** Tileable value-noise fbm: `cells` lattice cells per tile at the first octave. */
export function tileableFbm(size: number, cells: number, octaves: number, seed: number, warp = 0): Float32Array {
  const hash = (x: number, y: number, p: number) => {
    x = ((x % p) + p) % p;
    y = ((y % p) + p) % p;
    let h = (x * 374761393 + y * 668265263 + seed * 2147483647) | 0;
    h = Math.imul(h ^ (h >>> 13), 1274126177);
    return ((h ^ (h >>> 16)) >>> 0) / 4294967295;
  };
  const noise = (u: number, v: number, p: number) => {
    const x = u * p,
      y = v * p;
    const ix = Math.floor(x),
      iy = Math.floor(y);
    const fx = x - ix,
      fy = y - iy;
    const sx = fx * fx * (3 - 2 * fx),
      sy = fy * fy * (3 - 2 * fy);
    const a = hash(ix, iy, p),
      b = hash(ix + 1, iy, p),
      c = hash(ix, iy + 1, p),
      d = hash(ix + 1, iy + 1, p);
    return (a + (b - a) * sx) * (1 - sy) + (c + (d - c) * sx) * sy;
  };
  const fbm = (u: number, v: number, base: number, oct: number) => {
    let s = 0,
      amp = 0.5,
      norm = 0,
      p = base;
    for (let k = 0; k < oct; k++) {
      s += amp * noise(u, v, p);
      norm += amp;
      amp *= 0.5;
      p *= 2;
    }
    return s / norm;
  };
  const out = new Float32Array(size * size);
  let lo = Infinity,
    hi = -Infinity;
  for (let j = 0; j < size; j++)
    for (let i = 0; i < size; i++) {
      let u = i / size,
        v = j / size;
      if (warp) {
        const wx = fbm(u + 0.31, v + 0.17, 3, 3) - 0.5,
          wy = fbm(u + 0.73, v + 0.59, 3, 3) - 0.5;
        u += warp * wx;
        v += warp * wy;
      }
      const f = fbm(u, v, cells, octaves);
      out[j * size + i] = f;
      lo = Math.min(lo, f);
      hi = Math.max(hi, f);
    }
  for (let k = 0; k < out.length; k++) out[k] = (out[k] - lo) / (hi - lo);
  return out;
}

function dataTexture(data: Float32Array, size: number): THREE.DataTexture {
  const bytes = new Uint8Array(size * size);
  for (let k = 0; k < bytes.length; k++) bytes[k] = Math.round(data[k] * 255);
  const t = new THREE.DataTexture(bytes, size, size, THREE.RedFormat, THREE.UnsignedByteType);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.magFilter = THREE.LinearFilter;
  t.minFilter = THREE.LinearMipmapLinearFilter;
  t.generateMipmaps = true;
  t.needsUpdate = true;
  return t;
}

/** GLSL: coverage, heightfield and the cloud shadow factor; needs the `cloud*` uniforms of `CloudField`. */
export const CLOUD_COMMON_GLSL = /* glsl */ `
uniform sampler2D uCloudCov;
uniform sampler2D uCloudDet;
uniform vec2 uCloudCovOff;  // (camera + wind) N/E reduced modulo the tile (CPU, double precision)
uniform vec2 uCloudDetOff;
uniform float uCloudBase;
uniform float uCloudThick;
uniform float uCloudCover;  // 0 = clear … 1 = overcast
// coverage at a camera-relative N/E position (m): x = large-scale coverage (> 0 under a cloud group, sets the
// dome height), y = footprint coverage with the detail eroding the edges (> 0 inside a cloud), z = turret
// relief 0..1 (two scales of the detail field: the cauliflower tops). lod = mip bias for distant samples.
vec3 cloudCover3(vec2 relNE, float lod) {
  float c = texture2D(uCloudCov, (relNE + uCloudCovOff) / ${COV_TILE.toFixed(1)}, lod).r - (1.0 - uCloudCover);
  vec2 du = (relNE + uCloudDetOff) / ${DET_TILE.toFixed(1)};
  float d1 = texture2D(uCloudDet, du, lod).r;
  float d2 = texture2D(uCloudDet, du * 0.5 + 0.37, lod).r;
  return vec3(c, c + (d1 - 0.5) * 0.14, 0.4 * d1 + 0.6 * d2);
}
float cloudCover(vec2 relNE) {
  float c = texture2D(uCloudCov, (relNE + uCloudCovOff) / ${COV_TILE.toFixed(1)}).r - (1.0 - uCloudCover);
  float d = texture2D(uCloudDet, (relNE + uCloudDetOff) / ${DET_TILE.toFixed(1)}).r;
  return c + (d - 0.5) * 0.14;
}
float cloudTop(float c, float relief) { return uCloudBase + uCloudThick * sqrt(smoothstep(0.0, 0.3, c)) * (0.7 + 0.3 * relief); }
float cloudBottom(float c) { return uCloudBase + 60.0 * (1.0 - smoothstep(0.0, 0.08, c)); }
// sunlight reaching a point at camera-relative N/E and altitude h under the layer (1 = unshadowed)
float cloudShadow(vec2 relNE, float h) {
  if (uCloudCover <= 0.0) return 1.0;
  vec2 sunNE = vec2(-uSunDir.z, uSunDir.x);
  float mid = uCloudBase + 0.3 * uCloudThick;
  if (h > mid || uSunDir.y < 0.02) return 1.0;
  vec2 q = relNE + sunNE * (mid - h) / uSunDir.y;
  return mix(1.0, 0.28, smoothstep(0.0, 0.14, cloudCover(q)));
}
`;

export class CloudField {
  /** uniforms shared by the cloud slab and every material that receives cloud shadows */
  readonly uniforms = {
    uCloudCov: { value: null as THREE.Texture | null },
    uCloudDet: { value: null as THREE.Texture | null },
    uCloudCovOff: { value: new THREE.Vector2() },
    uCloudDetOff: { value: new THREE.Vector2() },
    uCloudBase: { value: 1700 },
    uCloudThick: { value: 1100 },
    uCloudCover: { value: 0.42 },
  };
  /** wind drift of the field (m/s, N/E) */
  readonly wind = new THREE.Vector2(3, 6);
  private readonly drift = new THREE.Vector2();
  private readonly cov: Float32Array;
  private readonly det: Float32Array;
  readonly mesh: THREE.Mesh<THREE.BoxGeometry, THREE.ShaderMaterial>;
  private camN = 0;
  private camE = 0;

  constructor(sky: Sky) {
    this.cov = tileableFbm(COV_SIZE, 6, 5, 11, 0.12);
    this.det = tileableFbm(DET_SIZE, 8, 4, 29);
    this.uniforms.uCloudCov.value = dataTexture(this.cov, COV_SIZE);
    this.uniforms.uCloudDet.value = dataTexture(this.det, DET_SIZE);
    const material = new THREE.ShaderMaterial({
      uniforms: { ...sky.shared, ...this.uniforms },
      vertexShader: /* glsl */ `
        #include <common>
        #include <logdepthbuf_pars_vertex>
        varying vec3 vPos;
        void main() {
          vec4 wp = modelMatrix * vec4(position, 1.0);
          vPos = wp.xyz;
          gl_Position = projectionMatrix * viewMatrix * wp;
          #include <logdepthbuf_vertex>
        }`,
      fragmentShader: /* glsl */ `
        precision highp float;
        #include <common>
        #include <logdepthbuf_pars_fragment>
        ${SKY_SAMPLE_GLSL}
        ${CLOUD_COMMON_GLSL}
        varying vec3 vPos;
        const float MAXD = 38000.0;
        const float SIGMA = 0.028;
        float hg(float mu, float g) { return (1.0 - g * g) / (4.0 * PI * pow(1.0 + g * g - 2.0 * g * mu, 1.5)); }
        void main() {
          #include <logdepthbuf_fragment>
          vec3 rd = normalize(vPos);
          float lo = uCloudBase - uCamAlt, hi = uCloudBase + uCloudThick - uCamAlt;
          float t0, t1;
          if (abs(rd.y) < 1e-5) {
            if (lo > 0.0 || hi < 0.0) discard;
            t0 = 0.0;
            t1 = MAXD;
          } else {
            float ta = lo / rd.y, tb = hi / rd.y;
            t0 = max(min(ta, tb), 0.0);
            t1 = min(max(ta, tb), MAXD);
          }
          if (t1 <= t0) discard;
          float mu = dot(rd, uSunDir);
          float phase = mix(hg(mu, 0.6), hg(mu, -0.2), 0.3);
          vec3 sunE = uSunColor * PI;
          vec3 ground = vec3(0.1, 0.11, 0.08) * (uSunColor * max(uSunDir.y, 0.0) + uAmbientUp);
          // interleaved gradient noise: a fixed per-pixel jitter (no banding, no flicker)
          float jit = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
          // fine steps near and inside clouds (≥ 12 m, 1.2 % of the distance), long strides through clear air
          // (the further below zero the coverage, the further the next cloud); on entering a cloud, back up and
          // march the next stretch at a quarter step so edges are resolved instead of dithered
          vec3 L = vec3(0.0);
          float T = 1.0, tw = 0.0, w = 0.0;
          float t = t0 + jit * max(12.0, t0 * 0.012);
          int fine = 0;
          bool inCloud = false;
          float lastStep = 0.0;
          for (int i = 0; i < 200; i++) {
            if (t > t1) break;
            float dt = max(12.0, t * 0.012) * (fine > 0 ? 0.25 : 1.0);
            vec3 pos = rd * t;
            float hd = length(pos.xz);
            float alt = uCamAlt + pos.y - hd * hd / 12742000.0;
            // mip bias from the pixel footprint at this distance vs the detail texel (5.9 m)
            float lod = clamp(log2(max(t * 0.0006, 1.0) / 5.9), 0.0, 5.0);
            vec3 cc = cloudCover3(vec2(-pos.z, pos.x), lod);
            float d = 0.0;
            if (cc.y > 0.0) {
              float top = cloudTop(cc.x, cc.z), bot = cloudBottom(cc.y);
              d = smoothstep(bot, bot + 50.0, alt) * (1.0 - smoothstep(top - 110.0, top, alt)) * smoothstep(0.0, 0.08, cc.y);
              if (d > 0.002) {
                if (!inCloud && fine == 0 && i > 0) {
                  inCloud = true;
                  fine = 16;
                  t -= lastStep * 0.9;
                  continue;
                }
                float hf = clamp((alt - bot) / max(top - bot, 1.0), 0.0, 1.0);
                // optical depth toward the sun: this column's cloud above the sample, plus two probes along the sun
                // ray (neighbouring turrets shade each other)
                float sy = max(uSunDir.y, 0.12);
                float tauS = SIGMA * min(max(top - alt, 0.0) / sy, 150.0);
                for (int k = 1; k <= 2; k++) {
                  float sd = k == 1 ? 150.0 : 450.0;
                  vec3 q = pos + uSunDir * sd;
                  vec3 cq = cloudCover3(vec2(-q.z, q.x), lod);
                  float aq = alt + uSunDir.y * sd;
                  float inq = cq.y > 0.0 ? smoothstep(-30.0, 60.0, cloudTop(cq.x, cq.z) - aq) * smoothstep(0.0, 0.08, cq.y) : 0.0;
                  tauS += SIGMA * inq * (k == 1 ? 150.0 : 300.0);
                }
                float Ts = exp(-tauS) * 0.6 + exp(-tauS * 0.18) * 0.4;
                vec3 S = sunE * phase * Ts * 3.2 + uAmbientUp * mix(0.45, 1.15, hf) + ground * (1.0 - hf) * 0.8;
                float a = 1.0 - exp(-SIGMA * d * dt);
                L += T * a * S;
                tw += T * a * t;
                w += T * a;
                T *= 1.0 - a;
                if (T < 0.015) break;
              }
            }
            if (d <= 0.002) inCloud = false;
            // clear air: stride by the coverage deficit (coverage changes over kilometres)
            if (cc.y < -0.02 && fine == 0) dt = max(dt, min(-cc.y * 3500.0, 900.0));
            t += dt;
            lastStep = dt;
            if (fine > 0) fine--;
          }
          float alpha = 1.0 - T;
          if (alpha < 0.004) discard;
          float tm = tw / max(w, 1e-6);
          vec3 Ta;
          vec3 ins = aerialPerspective(rd, tm, uCamAlt, max(uCamAlt + rd.y * tm, 0.0), Ta);
          gl_FragColor = vec4(L * Ta + ins * alpha, alpha);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }`,
      transparent: true,
      premultipliedAlpha: true,
      depthWrite: false,
      side: THREE.FrontSide,
    });
    this.mesh = new THREE.Mesh(new THREE.BoxGeometry(76000, 1, 76000), material);
    this.mesh.name = 'clouds';
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 5;
  }

  /** Per frame: drift, camera-relative texture offsets, slab placement around the camera. */
  update(dt: number, camN: number, camE: number, camAlt: number): void {
    const u = this.uniforms;
    this.drift.addScaledVector(this.wind, dt);
    this.camN = camN;
    this.camE = camE;
    const m = (x: number, tile: number) => x - Math.floor(x / tile) * tile;
    // texture u ↔ N, v ↔ E (the field moves with the wind: sample at position − drift)
    u.uCloudCovOff.value.set(m(camN - this.drift.x, COV_TILE), m(camE - this.drift.y, COV_TILE));
    u.uCloudDetOff.value.set(m(camN - this.drift.x, DET_TILE), m(camE - this.drift.y, DET_TILE));
    const base = u.uCloudBase.value,
      thick = u.uCloudThick.value;
    this.mesh.visible = u.uCloudCover.value > 0;
    this.mesh.scale.y = thick;
    this.mesh.position.set(0, base + thick / 2 - camAlt, 0);
    // from inside the layer the entry faces are behind the camera: draw the exit faces instead
    const inside = camAlt > base - 2 && camAlt < base + thick + 2;
    this.mesh.material.side = inside ? THREE.BackSide : THREE.FrontSide;
  }

  /** Footprint coverage (as `cloudCover` in the shader) at absolute N/E (m). */
  private cover(n: number, e: number): number {
    const sample = (data: Float32Array, size: number, tile: number, x: number, y: number) => {
      const u = ((((x / tile) % 1) + 1) % 1) * size - 0.5,
        v = ((((y / tile) % 1) + 1) % 1) * size - 0.5;
      const i = Math.floor(u),
        j = Math.floor(v);
      const fu = u - i,
        fv = v - j;
      const at = (a: number, b: number) => data[(((b % size) + size) % size) * size + (((a % size) + size) % size)];
      return (at(i, j) * (1 - fu) + at(i + 1, j) * fu) * (1 - fv) + (at(i, j + 1) * (1 - fu) + at(i + 1, j + 1) * fu) * fv;
    };
    const x = n - this.drift.x,
      y = e - this.drift.y;
    // data rows are v (E), columns u (N): matches texture2D(uv = (N, E))
    return sample(this.cov, COV_SIZE, COV_TILE, x, y) - (1 - this.uniforms.uCloudCover.value) + (sample(this.det, DET_SIZE, DET_TILE, x, y) - 0.5) * 0.14;
  }

  /** Direct-sun factor for a point (aircraft) at N/E/altitude: 1 in the open, ~0.28 in a cloud's shadow. */
  shadowAt(n: number, e: number, alt: number, sunDir: THREE.Vector3): number {
    const u = this.uniforms;
    if (u.uCloudCover.value <= 0 || sunDir.y < 0.02) return 1;
    const mid = u.uCloudBase.value + 0.3 * u.uCloudThick.value;
    if (alt > mid) return 1;
    const k = (mid - alt) / sunDir.y;
    const c = this.cover(n - sunDir.z * k, e + sunDir.x * k);
    const s = Math.min(Math.max(c / 0.14, 0), 1);
    return 1 - 0.72 * s * s * (3 - 2 * s);
  }

  get cameraNE(): [number, number] {
    return [this.camN, this.camE];
  }
}
