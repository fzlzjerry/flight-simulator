/**
 * Bloom for the high-dynamic-range pipeline (Graphics → Bloom): the scene is drawn into a half-float target, what is
 * far brighter than daylit surfaces glows, and the output pass tone-maps the sum.
 *
 * three.js's UnrealBloomPass does the blur (bright-pass, five progressively blurred mips, composited at half
 * resolution) and then draws the glow back over the scene target. With 4× MSAA that last draw re-renders the full
 * resolution multisampled half-float target and forces a second resolve — ~1 ms of a ~12 ms frame at 3440×1300.
 * Here the glow stays in its own half-resolution target and the output pass adds it while tone mapping.
 */
import * as THREE from 'three';
import { FullScreenQuad } from 'three/examples/jsm/postprocessing/Pass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import { OutputStage } from './OutputStage';
import { SHARPEN_DEFAULT } from './graphicsSettings';

type Uniforms = Record<string, THREE.IUniform>;
const BLUR_X = new THREE.Vector2(1, 0);
const BLUR_Y = new THREE.Vector2(0, 1);

/** UnrealBloomPass up to its half-resolution composite; leaves the scene target untouched. */
export class GlowPass extends UnrealBloomPass {
  private readonly quad = new FullScreenQuad();
  private readonly oldClear = new THREE.Color();

  constructor(strength: number, radius: number, threshold: number) {
    super(new THREE.Vector2(256, 256), strength, radius, threshold); // sized by the composer
    this.needsSwap = false;
  }

  /** the glow, linear radiance at half resolution, strength applied */
  get texture(): THREE.Texture {
    return this.renderTargetsHorizontal[0].texture;
  }

  override render(renderer: THREE.WebGLRenderer, _writeBuffer: THREE.WebGLRenderTarget, readBuffer: THREE.WebGLRenderTarget): void {
    renderer.getClearColor(this.oldClear);
    const oldAlpha = renderer.getClearAlpha();
    const oldAutoClear = renderer.autoClear;
    renderer.autoClear = false;
    renderer.setClearColor(this.clearColor, 0);
    const pass = (material: THREE.Material, target: THREE.WebGLRenderTarget) => {
      this.quad.material = material;
      renderer.setRenderTarget(target);
      renderer.clear();
      this.quad.render(renderer);
    };
    const hp = this.highPassUniforms as Uniforms;
    hp.tDiffuse.value = readBuffer.texture;
    hp.luminosityThreshold.value = this.threshold;
    pass(this.materialHighPassFilter, this.renderTargetBright);
    let input = this.renderTargetBright;
    for (let i = 0; i < this.nMips; i++) {
      const m = this.separableBlurMaterials[i];
      m.uniforms.colorTexture.value = input.texture;
      m.uniforms.direction.value = BLUR_X;
      pass(m, this.renderTargetsHorizontal[i]);
      m.uniforms.colorTexture.value = this.renderTargetsHorizontal[i].texture;
      m.uniforms.direction.value = BLUR_Y;
      pass(m, this.renderTargetsVertical[i]);
      input = this.renderTargetsVertical[i];
    }
    const c = this.compositeMaterial.uniforms;
    c.bloomStrength.value = this.strength;
    c.bloomRadius.value = this.radius;
    c.bloomTintColors.value = this.bloomTintColors;
    pass(this.compositeMaterial, this.renderTargetsHorizontal[0]);
    renderer.setClearColor(this.oldClear, oldAlpha);
    renderer.autoClear = oldAutoClear;
  }

  override dispose(): void {
    super.dispose();
    this.quad.dispose();
  }
}

/** OutputPass (tone mapping, sRGB) that first adds the glow. */
export class BloomOutputPass extends OutputPass {
  readonly output = new OutputStage(0, false);

  constructor(private readonly glow: GlowPass, sharpness = SHARPEN_DEFAULT) {
    super();
    this.output.sharpness = sharpness;
    const src = this.material.fragmentShader;
    const read = 'gl_FragColor = texture2D( tDiffuse, vUv );';
    if (!src.includes(read)) throw new Error('BloomOutputPass: unexpected OutputShader source');
    this.material.fragmentShader = src
      .replace('uniform sampler2D tDiffuse;', 'uniform sampler2D tDiffuse;\nuniform sampler2D tBloom;')
      .replace(read, `${read}\ngl_FragColor.rgb += texture2D( tBloom, vUv ).rgb;`);
    this.uniforms.tBloom = { value: null };
  }

  override render(renderer: THREE.WebGLRenderer, writeBuffer: THREE.WebGLRenderTarget, readBuffer: THREE.WebGLRenderTarget, deltaTime: number, maskActive: boolean): void {
    this.uniforms.tBloom.value = this.glow.texture;
    if (!this.renderToScreen) {
      super.render(renderer, writeBuffer, readBuffer, deltaTime, maskActive);
      return;
    }
    this.output.setSize(Math.floor(readBuffer.width), Math.floor(readBuffer.height));
    const prev = renderer.getRenderTarget();
    this.renderToScreen = false;
    try {
      super.render(renderer, this.output.target, readBuffer, deltaTime, maskActive);
      this.output.present(renderer, prev);
    } finally {
      this.renderToScreen = true;
    }
  }

  override dispose(): void {
    super.dispose();
    this.output.dispose();
  }
}
