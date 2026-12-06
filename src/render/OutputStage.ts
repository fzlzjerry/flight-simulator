/**
 * The scene is drawn into an offscreen target at the render resolution (dynamic resolution's ratio; 4× MSAA there),
 * and one pass puts it on the canvas, which always has every device pixel, with contrast-adaptive sharpening — AMD's
 * CAS in its upscaling form: the four source texels around each canvas pixel are each sharpened against their own
 * four neighbours (less where the local contrast is already high, so edges are not haloed nor flat areas grained),
 * then interpolated. At the full device ratio it is plain CAS; below it, the upscale keeps much of the crispness the
 * browser's bilinear stretch of a smaller canvas lost. Sharpening on the source texels before interpolating (rather
 * than on an interpolated picture against texel-spaced neighbours) draws no stair steps along edges.
 *
 * The target is 8-bit and holds what the canvas would: tone-mapped, sRGB-encoded colour. three.js tone-maps and
 * encodes only for the canvas and for XR targets, so the target is flagged as one (`isXRRenderTarget`, which in
 * WebGLRenderer selects exactly that and nothing else) and given the plain RGBA8 format explicitly (an sRGB format
 * would be encoded twice). A half-float target with the tone mapping in this pass would double the bandwidth: the
 * bloom pipeline, which does that, costs about twice the frame on the M3 Max.
 */
import * as THREE from 'three';

export function canvasPixelRatio(cssWidth: number, cssHeight: number, dpr: number, maxDimension: number): number {
  return Math.min(Number.isFinite(dpr) && dpr > 0 ? dpr : 1, maxDimension / Math.max(1, cssWidth, cssHeight));
}

const VERTEX = /* glsl */ `
precision highp float;
in vec3 position;
in vec2 uv;
out vec2 vUv;
void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }`;

const FRAGMENT = /* glsl */ `
precision highp float;
uniform sampler2D tSrc;
uniform vec2 uSrcSize;
uniform float uSharp;
in vec2 vUv;
out vec4 fragColor;
vec3 at(ivec2 p) { return texelFetch(tSrc, clamp(p, ivec2(0), ivec2(uSrcSize) - 1), 0).rgb; }
// CAS: a texel sharpened against its four neighbours, less where the local range nears the ends of [0, 1]
vec3 cas(vec3 c, vec3 n, vec3 w, vec3 e, vec3 s, float peak) {
  vec3 mn = min(c, min(min(n, w), min(e, s))), mx = max(c, max(max(n, w), max(e, s)));
  vec3 wt = sqrt(clamp(min(mn, 1.0 - mx) / max(mx, 1e-4), 0.0, 1.0)) * peak;
  return (c + wt * (n + w + e + s)) / (1.0 + 4.0 * wt);
}
void main() {
  vec2 pos = vUv * uSrcSize - 0.5;
  vec2 fl = floor(pos), f = pos - fl;
  ivec2 p = ivec2(fl);
  //     b c
  //   e F G h
  //   i J K l
  //     n o
  vec3 F = at(p), G = at(p + ivec2(1, 0)), J = at(p + ivec2(0, 1)), K = at(p + ivec2(1, 1));
  if (uSharp > 0.0) {
    vec3 b = at(p + ivec2(0, -1)), c = at(p + ivec2(1, -1)), e = at(p + ivec2(-1, 0)), h = at(p + ivec2(2, 0));
    vec3 i = at(p + ivec2(-1, 1)), l = at(p + ivec2(2, 1)), n = at(p + ivec2(0, 2)), o = at(p + ivec2(1, 2));
    float peak = -uSharp / mix(8.0, 5.0, uSharp);
    vec3 F2 = cas(F, b, e, G, J, peak), G2 = cas(G, c, F, h, K, peak), J2 = cas(J, F, i, K, n, peak), K2 = cas(K, G, J, l, o, peak);
    F = F2; G = G2; J = J2; K = K2;
  }
  fragColor = vec4(clamp(mix(mix(F, G, f.x), mix(J, K, f.x), f.y), 0.0, 1.0), 1.0);
}`;

export class OutputStage {
  readonly target: THREE.WebGLRenderTarget;
  private readonly quad: THREE.Mesh<THREE.BufferGeometry, THREE.RawShaderMaterial>;
  private readonly quadCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  /** sharpening, 0 (off) … 1 (strong) */
  sharpness = 0.5;
  /** draw calls and triangles of the last scene drawn (renderer.info counts only the last render, this pass's) */
  calls = 0;
  triangles = 0;

  constructor(samples: number, sceneTarget = true) {
    this.target = new THREE.WebGLRenderTarget(1, 1, {
      type: THREE.UnsignedByteType,
      colorSpace: sceneTarget ? THREE.SRGBColorSpace : THREE.NoColorSpace,
      samples,
      depthBuffer: sceneTarget,
      stencilBuffer: false,
      resolveDepthBuffer: false,
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      generateMipmaps: false,
    });
    this.target.texture.internalFormat = 'RGBA8';
    // three.js tone-maps and sRGB-encodes for XR targets as for the canvas (see above)
    (this.target as THREE.WebGLRenderTarget & { isXRRenderTarget: boolean }).isXRRenderTarget = sceneTarget;
    const tri = new THREE.BufferGeometry();
    tri.setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 0, 3, -1, 0, -1, 3, 0], 3));
    tri.setAttribute('uv', new THREE.Float32BufferAttribute([0, 0, 2, 0, 0, 2], 2));
    const material = new THREE.RawShaderMaterial({
      uniforms: { tSrc: { value: this.target.texture }, uSrcSize: { value: new THREE.Vector2(1, 1) }, uSharp: { value: 0 } },
      vertexShader: VERTEX,
      fragmentShader: FRAGMENT,
      glslVersion: THREE.GLSL3,
      depthTest: false,
      depthWrite: false,
    });
    this.quad = new THREE.Mesh(tri, material);
    this.quad.frustumCulled = false;
  }

  /** multisampling (0 or 4): the target is made again with it on its next use */
  setSamples(samples: number): void {
    if (this.target.samples === samples) return;
    this.target.samples = samples;
    this.target.dispose();
  }

  /** the render resolution (device pixels of the target) */
  setSize(width: number, height: number): void {
    const w = Math.max(1, Math.round(width)), h = Math.max(1, Math.round(height));
    if (w !== this.target.width || h !== this.target.height) this.target.setSize(w, h);
  }

  get size(): THREE.Vector2 {
    return new THREE.Vector2(this.target.width, this.target.height);
  }

  /** the scene into the target, then the target onto the canvas */
  render(renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.Camera): void {
    const prev = renderer.getRenderTarget();
    renderer.setRenderTarget(this.target);
    renderer.render(scene, camera);
    this.calls = renderer.info.render.calls;
    this.triangles = renderer.info.render.triangles;
    this.present(renderer, prev);
  }

  /** CAS operates on the target's display-encoded texels, regardless of which scene pipeline wrote them. */
  present(renderer: THREE.WebGLRenderer, prev = renderer.getRenderTarget()): void {
    renderer.setRenderTarget(null);
    const u = this.quad.material.uniforms;
    (u.uSrcSize.value as THREE.Vector2).set(this.target.width, this.target.height);
    u.uSharp.value = this.sharpness;
    const autoClear = renderer.autoClear;
    // the pass covers every pixel: nothing to clear
    renderer.autoClear = false;
    try {
      renderer.render(this.quad, this.quadCamera);
    } finally {
      renderer.autoClear = autoClear;
      renderer.setRenderTarget(prev);
    }
  }

  dispose(): void {
    this.target.dispose();
    this.quad.geometry.dispose();
    this.quad.material.dispose();
  }
}
