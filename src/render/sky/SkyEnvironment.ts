/**
 * Image-based lighting from the physical sky: the sky-view LUT (same radiometric units as every other
 * material) is rendered into a small cube map — sky above, sunlit ground albedo below the horizon, no sun disk
 * (the sun is the directional light) — and PMREM-filtered into `scene.environment`, giving the aircraft's
 * PBR materials sky reflections and diffuse sky light. Rebuilt only when the camera altitude or the sun moves
 * noticeably, or every few seconds; PMREM per frame would cost milliseconds.
 */
import * as THREE from 'three';
import { SKY_SAMPLE_GLSL } from './atmosphereGlsl';
import type { Sky } from './Sky';

export class SkyEnvironment {
  private readonly scene = new THREE.Scene();
  private readonly cubeRT = new THREE.WebGLCubeRenderTarget(64, { type: THREE.HalfFloatType, generateMipmaps: false });
  private readonly cubeCam = new THREE.CubeCamera(0.1, 10, this.cubeRT);
  private readonly pmrem: THREE.PMREMGenerator;
  private envRT: THREE.WebGLRenderTarget | null = null;
  private lastAlt = Number.NaN;
  private readonly lastSun = new THREE.Vector3();
  private timer = 0;

  constructor(
    renderer: THREE.WebGLRenderer,
    sky: Sky,
  ) {
    this.pmrem = new THREE.PMREMGenerator(renderer);
    const mat = new THREE.ShaderMaterial({
      uniforms: { ...sky.shared },
      vertexShader: /* glsl */ `
        varying vec3 vDir;
        void main() {
          vDir = position;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }`,
      fragmentShader: /* glsl */ `
        precision highp float;
        varying vec3 vDir;
        ${SKY_SAMPLE_GLSL}
        void main() {
          vec3 d = normalize(vDir);
          vec3 sky = skyLut(vec3(d.x, max(d.y, 0.02), d.z)).rgb;
          // ground seen from above: average land albedo lit by the sun and the sky, hazed toward the horizon
          vec3 ground = vec3(0.10, 0.11, 0.08) * (uSunColor * max(uSunDir.y, 0.0) + uAmbientUp);
          float below = smoothstep(0.0, 0.12, -d.y);
          gl_FragColor = vec4(mix(sky, ground, below), 1.0);
        }`,
      side: THREE.BackSide,
      depthWrite: false,
    });
    this.scene.add(new THREE.Mesh(new THREE.SphereGeometry(1, 32, 16), mat));
  }

  /** The current environment texture (null until the first update). */
  get texture(): THREE.Texture | null {
    return this.envRT?.texture ?? null;
  }

  /** Call after the sky LUT has been rendered for this frame; true when the texture is new (set it as the environment). */
  update(renderer: THREE.WebGLRenderer, camAlt: number, sunDir: THREE.Vector3, dt: number): boolean {
    this.timer -= dt;
    const moved = !(Math.abs(camAlt - this.lastAlt) < 400) || this.lastSun.distanceToSquared(sunDir) > 4e-4 || this.timer <= 0;
    if (!moved) return false;
    this.timer = 3;
    this.lastAlt = camAlt;
    this.lastSun.copy(sunDir);
    // raw radiance into the cube (no tone mapping), then prefilter
    const tm = renderer.toneMapping;
    renderer.toneMapping = THREE.NoToneMapping;
    this.cubeCam.update(renderer, this.scene);
    renderer.toneMapping = tm;
    // into the same target after the first time: a new texture every 3 s reallocated it and made every PBR material
    // re-validate its shader program on the next frame
    const first = !this.envRT;
    this.envRT = this.pmrem.fromCubemap(this.cubeRT.texture, this.envRT);
    return first;
  }
}
