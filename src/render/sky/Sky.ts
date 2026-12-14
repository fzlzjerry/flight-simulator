/**
 * Physically based sky: a 256×128 sky-view LUT (single scattering from the camera altitude) is rendered
 * every frame; the background, terrain and ocean sample it. A tiny CPU port of the same model gives the
 * sun irradiance and ambient light used for lighting.
 */
import * as THREE from 'three';
import { ATMOSPHERE_GLSL, SKY_SAMPLE_GLSL } from './atmosphereGlsl';
export const SUN_ANGULAR_RADIUS = 0.53 * Math.PI / 360;

const R_PLANET = 6360000;
const R_ATMOS = 6460000;
const BETA_R = [5.802e-6, 13.558e-6, 33.1e-6];
const BETA_M_E = 4.44e-6;
const BETA_O = [0.65e-6, 1.881e-6, 0.085e-6];

/** CPU transmittance from altitude h toward direction with sine of elevation `mu` (to space). */
function transmittanceCPU(h: number, mu: number): [number, number, number] {
  const r = R_PLANET + Math.max(h, 1);
  // ray-sphere distances
  const b = r * mu;
  const cA = r * r - R_ATMOS * R_ATMOS;
  const dA = b * b - cA;
  const tTop = -b + Math.sqrt(Math.max(dA, 0));
  const cG = r * r - R_PLANET * R_PLANET;
  const dG = b * b - cG;
  if (dG >= 0 && -b - Math.sqrt(dG) > 0) return [0, 0, 0];
  const N = 32;
  const ds = tTop / N;
  const tau = [0, 0, 0];
  for (let i = 0; i < N; i++) {
    const t = (i + 0.5) * ds;
    // position along ray in a 2-D plane: x = t·cos, y = r + t·mu
    const cosE = Math.sqrt(Math.max(1 - mu * mu, 0));
    const px = t * cosE,
      py = r + t * mu;
    const hh = Math.hypot(px, py) - R_PLANET;
    const dR = Math.exp(-hh / 8000),
      dM = Math.exp(-hh / 1200),
      dO = Math.max(0, 1 - Math.abs(hh - 25000) / 15000);
    for (let c = 0; c < 3; c++) tau[c] += (BETA_R[c] * dR + BETA_M_E * dM + BETA_O[c] * dO) * ds;
  }
  return [Math.exp(-tau[0]), Math.exp(-tau[1]), Math.exp(-tau[2])];
}

/**
 * CPU port of the single-scattering sky (same model as the shader) in an "up = +z" frame: returns radiance
 * for a view direction with elevation `el` and azimuth difference `daz` from the sun.
 */
function skyRadianceCPU(h: number, el: number, daz: number, sunEl: number, sunI: number): [number, number, number] {
  const r0 = R_PLANET + Math.max(h, 1);
  const dir = [Math.cos(el) * Math.cos(daz), Math.cos(el) * Math.sin(daz), Math.sin(el)];
  const sun = [Math.cos(sunEl), 0, Math.sin(sunEl)];
  const ro = [0, 0, r0];
  const hit = (R: number): [number, number] | null => {
    const b = ro[2] * dir[2];
    const c = r0 * r0 - R * R;
    const d = b * b - c;
    if (d < 0) return null;
    const q = Math.sqrt(d);
    return [-b - q, -b + q];
  };
  const ta = hit(R_ATMOS)!;
  const tg = hit(R_PLANET);
  let tMax = ta[1];
  if (tg && tg[0] > 0) tMax = tg[0];
  const N = 16;
  const ds = tMax / N;
  const tau = [0, 0, 0];
  const sumR = [0, 0, 0],
    sumM = [0, 0, 0];
  for (let i = 0; i < N; i++) {
    const t = (i + 0.5) * ds;
    const p = [dir[0] * t, dir[1] * t, r0 + dir[2] * t];
    const rp = Math.hypot(p[0], p[1], p[2]);
    const hh = rp - R_PLANET;
    const dR = Math.exp(-hh / 8000),
      dM = Math.exp(-hh / 1200),
      dO = Math.max(0, 1 - Math.abs(hh - 25000) / 15000);
    for (let c = 0; c < 3; c++) tau[c] += (BETA_R[c] * dR + BETA_M_E * dM + BETA_O[c] * dO) * ds * 0.5;
    // sun transmittance from p: elevation of the sun as seen from p
    const up = [p[0] / rp, p[1] / rp, p[2] / rp];
    const mu = up[0] * sun[0] + up[1] * sun[1] + up[2] * sun[2];
    const Ts = transmittanceCPU(hh, mu);
    for (let c = 0; c < 3; c++) {
      const T = Math.exp(-tau[c]) * Ts[c];
      sumR[c] += BETA_R[c] * dR * T * ds;
      sumM[c] += 3.996e-6 * dM * T * ds;
      tau[c] += (BETA_R[c] * dR + BETA_M_E * dM + BETA_O[c] * dO) * ds * 0.5;
    }
  }
  const cth = dir[0] * sun[0] + dir[1] * sun[1] + dir[2] * sun[2];
  const pr = (3 / (16 * Math.PI)) * (1 + cth * cth);
  const g = 0.8,
    g2 = g * g;
  const pm = ((3 / (8 * Math.PI)) * ((1 - g2) * (1 + cth * cth))) / ((2 + g2) * Math.pow(Math.max(1 + g2 - 2 * g * cth, 1e-4), 1.5));
  return [0, 1, 2].map((c) => sunI * (sumR[c] * pr + sumM[c] * pm + (sumR[c] + sumM[c]) * 0.05)) as [number, number, number];
}

export class Sky {
  readonly lut: THREE.WebGLRenderTarget;
  readonly background: THREE.Mesh;
  /** uniforms shared with every material that samples the sky */
  readonly shared = {
    uSkyLut: { value: null as THREE.Texture | null },
    uSunDir: { value: new THREE.Vector3(0, 1, 0) },
    uSunColor: { value: new THREE.Vector3(1, 1, 1) },
    uAmbientUp: { value: new THREE.Vector3(0.2, 0.25, 0.35) },
    uAmbientHorizon: { value: new THREE.Vector3(0.3, 0.3, 0.3) },
    uCamAlt: { value: 0 },
  };
  sunIntensity = 22;
  /**
   * Night sky radiance (moon- and starlight scattered by the air, airglow), in the LUT's units: ~1e-4 of a daylit
   * zenith (the sky 12° after sunset is darker still than this floor). With the eye's adaptation (App) it keeps a night
   * landscape dimly visible, as a moonlit one is.
   */
  readonly night = new THREE.Vector3(1.4e-5, 1.8e-5, 3.0e-5);
  /** sun irradiance at the camera (after atmospheric transmittance) */
  readonly sunIrradiance = new THREE.Vector3(22, 22, 22);
  /** sun elevation/azimuth (rad), azimuth measured from north toward east */
  sunElevation = 38 * (Math.PI / 180);
  sunAzimuth = 145 * (Math.PI / 180);
  private readonly lutScene = new THREE.Scene();
  private readonly lutCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  private readonly lutMat: THREE.ShaderMaterial;
  private ambientTimer = 0;
  /** the LUT's inputs when it was last rendered (it costs ~3.5 ms of GPU time: one scattering march per texel) */
  private lutAlt = NaN;
  private lutIntensity = NaN;
  private readonly lutSun = new THREE.Vector3();

  constructor() {
    this.lut = new THREE.WebGLRenderTarget(256, 128, {
      type: THREE.HalfFloatType,
      format: THREE.RGBAFormat,
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      wrapS: THREE.RepeatWrapping,
      wrapT: THREE.ClampToEdgeWrapping,
      depthBuffer: false,
      generateMipmaps: false,
    });
    this.lut.texture.colorSpace = THREE.LinearSRGBColorSpace;
    this.shared.uSkyLut.value = this.lut.texture;
    this.lutMat = new THREE.ShaderMaterial({
      uniforms: { uSunDir: this.shared.uSunDir, uSunIntensity: { value: this.sunIntensity }, uCamAlt: this.shared.uCamAlt, uNight: { value: this.night } },
      vertexShader: /* glsl */ `varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }`,
      fragmentShader: /* glsl */ `
        precision highp float;
        varying vec2 vUv;
        uniform vec3 uNight;
        ${ATMOSPHERE_GLSL}
        void main() {
          vec3 dir = lutUvToDir(vUv);
          vec3 T;
          vec3 L = skyRadiance(uCamAlt, dir, uSunDir, T);
          // the night sky's own light, brighter toward the horizon (airglow, the longer air path)
          L += uNight * (1.0 + 1.5 * exp(-max(dir.y, 0.0) * 8.0));
          gl_FragColor = vec4(L, dot(T, vec3(0.3333)));
        }`,
      depthTest: false,
      depthWrite: false,
    });
    const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.lutMat);
    quad.frustumCulled = false;
    this.lutScene.add(quad);

    // background: fullscreen triangle sampling the LUT + sun disk
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 0, 3, -1, 0, -1, 3, 0], 3));
    const bgMat = new THREE.ShaderMaterial({
      uniforms: {
        ...this.shared,
        uInvProj: { value: new THREE.Matrix4() },
        uCamWorld: { value: new THREE.Matrix4() },
        uSunIntensity: { value: this.sunIntensity },
        uMoonDir: { value: new THREE.Vector3(0, 1, 0) },
      },
      vertexShader: /* glsl */ `
        varying vec3 vDir;
        uniform mat4 uInvProj; uniform mat4 uCamWorld;
        void main() {
          vec4 v = uInvProj * vec4(position.xy, 1.0, 1.0);
          vDir = (uCamWorld * vec4(v.xyz / v.w, 0.0)).xyz;
          gl_Position = vec4(position.xy, 0.0, 1.0);
        }`,
      fragmentShader: /* glsl */ `
        precision highp float;
        varying vec3 vDir;
        uniform float uSunIntensity;
        uniform vec3 uMoonDir;
        ${SKY_SAMPLE_GLSL}
        float hash13(vec3 p) { p = fract(p * 0.1031); p += dot(p, p.zyx + 31.32); return fract((p.x + p.y) * p.z); }
        void main() {
          vec3 d = normalize(vDir);
          vec4 s = skyLut(d);
          vec3 col = s.rgb;
          // stars: a fixed random field above the horizon, dimmed by the air path (s.a); invisible beside a lit sky
          if (d.y > -0.02) {
            vec3 p = d * 420.0, cell = floor(p);
            float h = hash13(cell);
            if (h > 0.9965) {
              vec3 c = cell + 0.5 + 0.35 * (vec3(hash13(cell + 7.1), hash13(cell + 3.7), hash13(cell + 1.3)) - 0.5);
              float r = length(p - c);
              float mag = pow((h - 0.9965) / 0.0035, 6.0);
              col += vec3(0.85, 0.9, 1.0) * (2.5e-4 * mag + 2.0e-5) * smoothstep(0.32, 0.0, r) * s.a;
            }
          }
          // the moon (full, opposite the sun): a disk lit far less than the sun
          float cm = dot(d, uMoonDir);
          col += vec3(0.9, 0.92, 1.0) * smoothstep(0.99996, 0.999985, cm) * 3.0e-3 * s.a;
          // sun disk (0.53°) with soft limb, attenuated by the view-path transmittance
          float chord = length(d - uSunDir);
          float radius = ${(2 * Math.sin(SUN_ANGULAR_RADIUS / 2)).toFixed(10)};
          float aa = max(fwidth(chord) * 0.5, 1e-6);
          float disk = 1.0 - smoothstep(radius - aa, radius + aa, chord);
          col += uSunColor * disk * 60.0;
          // below the geometric horizon fade to a dark sea-level haze (terrain/ocean normally cover it)
          gl_FragColor = vec4(weatherSky(col, d), 1.0);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }`,
      depthTest: false,
      depthWrite: false,
    });
    this.background = new THREE.Mesh(geo, bgMat);
    this.background.frustumCulled = false;
    this.background.renderOrder = -1000;
  }

  /** Sun direction in three-world axes (x = east, y = up, z = south). */
  sunDirection(out = new THREE.Vector3()): THREE.Vector3 {
    const ce = Math.cos(this.sunElevation);
    // NED (n, e, d) = (ce·cos az, ce·sin az, −sin el) → three (e, −d, −n)
    return out.set(ce * Math.sin(this.sunAzimuth), Math.sin(this.sunElevation), -ce * Math.cos(this.sunAzimuth)).normalize();
  }

  invalidateIrradiance(): void { this.ambientTimer = 0; }

  /**
   * Update uniforms, and re-render the LUT when its inputs moved: the camera altitude by more than 0.5 % (10 m at
   * least), the sun, or its intensity. It was re-rendered every frame although level flight leaves it unchanged.
   */
  update(renderer: THREE.WebGLRenderer, camera: THREE.PerspectiveCamera, camAlt: number, dt: number): void {
    const sun = this.sunDirection(this.shared.uSunDir.value);
    if (this.lutSun.distanceToSquared(sun) > 1e-4 || this.lutIntensity !== this.sunIntensity) this.invalidateIrradiance();
    this.shared.uCamAlt.value = camAlt;
    if (!(Math.abs(camAlt - this.lutAlt) <= Math.max(10, 0.005 * Math.abs(camAlt))) || this.lutSun.distanceToSquared(sun) > 1e-10 || this.lutIntensity !== this.sunIntensity) {
      (this.lutMat.uniforms.uSunIntensity.value as number) = this.sunIntensity;
      const prevTarget = renderer.getRenderTarget();
      renderer.setRenderTarget(this.lut);
      renderer.render(this.lutScene, this.lutCam);
      renderer.setRenderTarget(prevTarget);
      this.lutAlt = camAlt; this.lutSun.copy(sun); this.lutIntensity = this.sunIntensity;
    }
    const bg = this.background.material as THREE.ShaderMaterial;
    bg.uniforms.uInvProj.value.copy(camera.projectionMatrixInverse);
    bg.uniforms.uCamWorld.value.copy(camera.matrixWorld);
    bg.uniforms.uSunIntensity.value = this.sunIntensity;
    (bg.uniforms.uMoonDir.value as THREE.Vector3).copy(sun).negate().setY(Math.abs(sun.y) * 0.8 + 0.15).normalize();
    // CPU lighting terms (cheap; refresh a few times per second)
    this.ambientTimer -= dt;
    if (this.ambientTimer <= 0) {
      this.ambientTimer = 0.25;
      // Lambertian surfaces: radiance = albedo/π · (E_sun cosθ + E_sky) — uSunColor holds E_sun/π and the
      // ambient terms hold sky radiance (≈ E_sky/π), all in the same units as the sky LUT.
      const T = transmittanceCPU(camAlt, sun.y);
      this.sunIrradiance.set(T[0], T[1], T[2]).multiplyScalar(this.sunIntensity);
      this.shared.uSunColor.value.copy(this.sunIrradiance).multiplyScalar(1 / Math.PI);
      const el = Math.asin(Math.max(-1, Math.min(1, sun.y)));
      const avg = (els: number[], azs: number[]) => {
        const acc = [0, 0, 0];
        let n = 0;
        for (const e of els)
          for (const a of azs) {
            const L = skyRadianceCPU(camAlt, e, a, el, this.sunIntensity);
            for (let c = 0; c < 3; c++) acc[c] += L[c];
            n++;
          }
        return new THREE.Vector3(acc[0] / n, acc[1] / n, acc[2] / n);
      };
      const zen = avg([Math.PI / 2], [0]);
      const mid = avg([Math.PI / 4], [0, Math.PI / 2, Math.PI, 1.5 * Math.PI]);
      const hor = avg([0.08], [0, Math.PI / 2, Math.PI, 1.5 * Math.PI]);
      // plus the night sky's own light (the floor under twilight)
      this.shared.uAmbientUp.value.copy(zen.multiplyScalar(0.35).add(mid.multiplyScalar(0.65))).addScaledVector(this.night, 1.3);
      this.shared.uAmbientHorizon.value.copy(hor).addScaledVector(this.night, 2.2);
    }
  }
}
