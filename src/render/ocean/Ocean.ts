/**
 * Ocean: a camera-centred polar grid at sea level (radii growing geometrically to the horizon),
 * analytic wave normals in world coordinates, Fresnel reflection of the sky LUT, sun glint,
 * aerial perspective and the same visual curvature as the terrain.
 */
import * as THREE from 'three';
import { SKY_SAMPLE_GLSL } from '../sky/atmosphereGlsl';
import { CURVATURE_GLSL } from '../terrain/TerrainMaterial';
import type { Sky } from '../sky/Sky';
import { CLOUD_COMMON_GLSL, type CloudField } from '../sky/Clouds';
import { terrainHeightRaw } from '../../world/terrainHeight';

const DEPTH_SIZE = 33, DEPTH_CELL = 256, DEPTH_MAX = 32;

export function seaSpectrum(windNorth: number, windEast: number) {
  const speed = Number.isFinite(windNorth + windEast) ? Math.hypot(windNorth, windEast) : 0;
  const strength = Math.min(2, speed / 8);
  return { direction: speed ? Math.atan2(windEast, windNorth) : 0, slope: 0.008 + 0.037 * strength, wavelength: 0.32 + 0.68 * strength };
}

export class Ocean {
  readonly mesh: THREE.Mesh;
  readonly material: THREE.ShaderMaterial;
  private readonly depth = new Uint8Array(DEPTH_SIZE * DEPTH_SIZE);
  private readonly depthMap = new THREE.DataTexture(this.depth, DEPTH_SIZE, DEPTH_SIZE, THREE.RedFormat);
  private depthN = Infinity;
  private depthE = Infinity;

  constructor(sky: Sky, clouds: CloudField) {
    const rings = 96,
      segs = 160;
    const r0 = 2,
      r1 = 600000;
    const pos: number[] = [0, 0, 0];
    for (let i = 1; i <= rings; i++) {
      const r = r0 * Math.pow(r1 / r0, (i - 1) / (rings - 1));
      for (let j = 0; j < segs; j++) {
        const a = (j / segs) * Math.PI * 2;
        pos.push(Math.cos(a) * r, 0, Math.sin(a) * r);
      }
    }
    const idx: number[] = [];
    for (let j = 0; j < segs; j++) idx.push(0, 1 + ((j + 1) % segs), 1 + j);
    for (let i = 0; i < rings - 1; i++)
      for (let j = 0; j < segs; j++) {
        const a = 1 + i * segs + j,
          b = 1 + i * segs + ((j + 1) % segs),
          c = a + segs,
          d = b + segs;
        idx.push(a, b, c, b, d, c);
      }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    geo.setIndex(idx);
    this.depthMap.minFilter = this.depthMap.magFilter = THREE.LinearFilter;
    this.material = new THREE.ShaderMaterial({
      uniforms: { ...sky.shared, ...clouds.uniforms, uOriginNE: { value: new THREE.Vector2() }, uTime: { value: 0 }, uSeaY: { value: 0 }, uPixelAngle: { value: 0.001 },
        uWindSea: { value: new THREE.Vector3(0.6, 0.045, 1) }, uDepthOrigin: { value: new THREE.Vector2() }, uBathymetry: { value: this.depthMap } },
      vertexShader: /* glsl */ `
        #include <common>
        #include <logdepthbuf_pars_vertex>
        uniform vec2 uOriginNE;
        uniform float uSeaY;
        varying vec3 vRel;
        varying vec2 vNE;
        ${CURVATURE_GLSL}
        void main() {
          vec4 wp = vec4(position.x, uSeaY, position.z, 1.0);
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
        ${CLOUD_COMMON_GLSL}
        uniform float uTime;
        uniform vec3 uWindSea;
        uniform vec2 uDepthOrigin;
        uniform sampler2D uBathymetry;
        uniform float uPixelAngle; // radians per pixel (vertical)
        varying vec3 vRel;
        varying vec2 vNE;
        // Wind sea: 12 wave trains spread ±70° about the wind (waves running toward the north-east), wavelengths
        // 150 m down to a few metres in irregular steps, random phases, the same slope amplitude per train (a·k,
        // saturation range). A train finer than the pixel footprint fades out and its slope variance moves into
        // the statistical roughness that widens the sun glint (Cox–Munk style), so distance changes the sparkle,
        // not the overall brightness, and nothing aliases into a regular pattern.
        float oHash(vec2 q) { vec3 q3 = fract(vec3(q.xyx) * 0.1031); q3 += dot(q3, q3.yzx + 33.33); return fract((q3.x + q3.y) * q3.z); }
        float oNoise(vec2 q) {
          vec2 i = floor(q), f = fract(q);
          vec2 u = f * f * (3.0 - 2.0 * f);
          return mix(mix(oHash(i), oHash(i + vec2(1.0, 0.0)), u.x), mix(oHash(i + vec2(0.0, 1.0)), oHash(i + vec2(1.0, 1.0)), u.x), u.y);
        }
        // returns (dh/dn, dh/de, unresolved mean-square slope); each train comes in groups (an amplitude envelope a
        // few wavelengths across), so the sum never shows a regular interference pattern
        vec3 waveSlope(vec2 p, float t, float footprint) {
          vec2 s = vec2(0.0);
          float mss = 0.003 + uWindSea.y * 0.38;
          const int K = 12;
          for (int i = 0; i < K; i++) {
            float fi = float(i);
            float h1 = fract(sin(fi * 12.9898 + 1.3) * 43758.5453);
            float h2 = fract(sin(fi * 78.233 + 4.1) * 12543.123);
            float ang = uWindSea.x + (h1 - 0.5) * 2.4;
            vec2 dir = vec2(cos(ang), sin(ang));
            float lambda = 150.0 * uWindSea.z * pow(0.72, fi) * (0.85 + 0.3 * h2);
            float ak = uWindSea.y;
            float wf = 1.0 - smoothstep(0.1 * lambda, 0.4 * lambda, footprint);
            // the wavelengths fall strictly (ratio 0.53–0.97 between trains): once one is below the pixel footprint
            // every finer one is too — they only add their slope variance, so stop here (most of a far sea)
            if (wf <= 0.0) { mss += 0.5 * ak * ak * float(K - i); break; }
            float k = 2.0 * PI / lambda;
            float w = sqrt(9.81 * k);
            float ph = dot(dir, p) * k - w * t + h2 * 6.2831853;
            float env = 0.25 + 1.5 * oNoise(p * (k * 0.16) + vec2(fi * 17.3, fi * 5.1));
            s += dir * (ak * env * cos(ph)) * wf;
            mss += 0.5 * ak * ak * (1.0 - wf);
          }
          return vec3(s, mss);
        }
        void main() {
          #include <logdepthbuf_fragment>
          float dist = length(vRel);
          vec3 vd = vRel / max(dist, 1e-3);
          // analytic, continuous pixel footprint (fwidth is constant per triangle → ring banding on the polar grid)
          float footprint = dist * uPixelAngle / max(abs(vd.y), 0.03);
          vec3 ws = waveSlope(vNE, uTime, footprint);
          // three axes: x = east, z = −north → normal from slopes
          vec3 N = normalize(vec3(-ws.y, 1.0, ws.x));
          vec3 V = -vd;
          vec3 R = reflect(vd, N);
          R.y = abs(R.y);
          vec3 refl = skyLut(R).rgb;
          float cosV = max(dot(V, N), 0.02);
          float F = 0.02 + 0.98 * pow(1.0 - cosV, 5.0);
          // water-leaving light: deep ocean, dark blue
          vec3 deep = vec3(0.002, 0.009, 0.022) * (uAmbientUp * 2.0 + uSunColor * max(uSunDir.y, 0.0));
          vec3 col = mix(deep, refl, F);
          vec2 bathUv = (vNE - uDepthOrigin) / ${DEPTH_CELL * DEPTH_SIZE}.0 + 0.5;
          float edge = max(abs(bathUv.x - 0.5), abs(bathUv.y - 0.5));
          if (edge < 0.49) {
            float depth = texture2D(uBathymetry, bathUv).r * ${DEPTH_MAX}.0;
            float fade = (1.0 - smoothstep(0.34, 0.49, edge)) * (1.0 - F);
            vec3 light = uAmbientUp + uSunColor * max(uSunDir.y, 0.0);
            float shelf = exp(-depth * 0.17) * (1.0 - smoothstep(18.0, 29.0, depth));
            col += light * vec3(0.011, 0.085, 0.068) * shelf * fade;
            if (depth < 5.5) {
              float bend = oNoise(vNE * 0.008) + 0.24 * oNoise(vNE * 0.045);
              float swell = sin(depth * 6.8 + uTime * 1.5 + 8.0 * bend);
              float lines = smoothstep(0.76, 1.0, swell) * (1.0 - smoothstep(2.0, 12.0, footprint));
              float spume = oNoise(vNE * 0.22 + vec2(uTime * 0.23, bend));
              float breakers = (0.10 + 0.85 * lines) * (1.0 - smoothstep(0.0, 5.5, depth));
              float foam = breakers * smoothstep(0.18, 0.8, spume + 0.3 * bend);
              col = mix(col, light * 0.55, foam * fade);
            }
          }
          // sun glint: Beckmann lobe with the unresolved slope variance (radiance = E F D / 4 cosV)
          vec3 H = normalize(uSunDir + V);
          float cH = max(dot(H, N), 1e-3);
          float m2 = ws.z;
          float tan2 = (1.0 - cH * cH) / (cH * cH);
          float D = exp(-tan2 / m2) / (PI * m2 * cH * cH * cH * cH);
          float Fs = 0.02 + 0.98 * pow(1.0 - max(dot(H, V), 0.0), 5.0);
          col += uSunColor * PI * Fs * D / (4.0 * cosV) * step(0.0, uSunDir.y) * cloudShadow(vec2(-vRel.z, vRel.x), 0.0);
          vec3 T;
          vec3 ins = aerialPerspective(vd, dist, uCamAlt, 0.0, T);
          gl_FragColor = vec4(col * T + ins, 1.0);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }`,
    });
    this.mesh = new THREE.Mesh(geo, this.material);
    this.mesh.frustumCulled = false;
    // after the other opaque geometry: centred on the camera it sorted first, and the costly sea shading ran under
    // all the land drawn over it (GPUs without hidden-surface removal reject those pixels by early depth test now)
    this.mesh.renderOrder = 1;
    this.mesh.name = 'ocean';
  }

  setWind(windNorth: number, windEast: number): void {
    const w = seaSpectrum(windNorth, windEast);
    this.material.uniforms.uWindSea.value.set(w.direction, w.slope, w.wavelength);
  }

  update(time: number, camAlt: number, originN: number, originE: number, camera?: THREE.PerspectiveCamera, viewportH?: number): void {
    const u = this.material.uniforms;
    if (camera && viewportH) u.uPixelAngle.value = (2 * Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2)) / viewportH;
    u.uTime.value = time;
    u.uSeaY.value = -camAlt;
    (u.uOriginNE.value as THREE.Vector2).set(originN, originE);
    const n = Math.round(originN / (DEPTH_CELL * 4)) * DEPTH_CELL * 4, e = Math.round(originE / (DEPTH_CELL * 4)) * DEPTH_CELL * 4;
    if (n !== this.depthN || e !== this.depthE) {
      const mid = (DEPTH_SIZE - 1) / 2;
      for (let y = 0; y < DEPTH_SIZE; y++) for (let x = 0; x < DEPTH_SIZE; x++) {
        this.depth[y * DEPTH_SIZE + x] = Math.round(255 * THREE.MathUtils.clamp(-terrainHeightRaw(n + (x - mid) * DEPTH_CELL, e + (y - mid) * DEPTH_CELL) / DEPTH_MAX, 0, 1));
      }
      this.depthN = n; this.depthE = e;
      u.uDepthOrigin.value.set(n, e);
      this.depthMap.needsUpdate = true;
    }
  }
}
