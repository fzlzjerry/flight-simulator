import * as THREE from 'three';
import type { FloatingOrigin } from '../FloatingOrigin';
import type { Sky } from '../sky/Sky';
import { VAPOUR_LIGHT_GLSL } from './Vapour';

export interface CondensationTrailStyle {
  spacing: number; life: number; width: number; growth: number; opacity: number; fadeIn: number; drift: number;
}
interface Point { x: number; y: number; z: number }
const VERT = /* glsl */ `
  #include <common>
  #include <logdepthbuf_pars_vertex>
  attribute float aAlpha;
  varying float vAlpha;
  varying float vAcross;
  varying vec3 vWorld;
  void main() {
    vAlpha = aAlpha; vAcross = uv.y;
    vec4 wp = modelMatrix * vec4(position, 1.0); vWorld = wp.xyz;
    gl_Position = projectionMatrix * viewMatrix * wp;
    #include <logdepthbuf_vertex>
  }`;
const FRAG = /* glsl */ `
  precision highp float;
  #include <common>
  #include <logdepthbuf_pars_fragment>
  ${VAPOUR_LIGHT_GLSL}
  varying float vAlpha;
  varying float vAcross;
  varying vec3 vWorld;
  void main() {
    #include <logdepthbuf_fragment>
    float edge = max(0.0, 1.0 - pow(abs(vAcross * 2.0 - 1.0), 2.0));
    float alpha = vAlpha * edge * edge;
    if (alpha < 0.003) discard;
    gl_FragColor = vec4(vapourLight(normalize(vWorld - cameraPosition)), alpha);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }`;

/** Fixed-budget world-NED ribbon. Fixed-time samples, explicit gaps and birth-time wind survive origin shifts. */
export class WorldCondensationTrail {
  readonly mesh: THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>;
  private readonly positions: Float64Array;
  private readonly wind: Float64Array;
  private readonly born: Float64Array;
  private readonly strengths: Float64Array;
  private readonly lives: Float64Array;
  private readonly runs: Uint32Array;
  private head = 0;
  private count = 0;
  private run = 0;
  private lastTime: number | null = null;
  private lastStrength = 0;
  private active = false;
  private nextSample = 0;
  private readonly previous = new THREE.Vector3();
  private readonly point = new THREE.Vector3();
  private readonly a = new THREE.Vector3();
  private readonly b = new THREE.Vector3();
  private readonly side = new THREE.Vector3();
  private readonly toCamera = new THREE.Vector3();
  private readonly cameraPosition = new THREE.Vector3();

  constructor(scene: THREE.Object3D, sky: Sky, readonly capacity: number, name: string, private readonly phase = 0) {
    this.positions = new Float64Array(capacity * 3); this.wind = new Float64Array(capacity * 3);
    this.born = new Float64Array(capacity); this.strengths = new Float64Array(capacity);
    this.lives = new Float64Array(capacity); this.runs = new Uint32Array(capacity);
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(capacity * 6), 3).setUsage(THREE.DynamicDrawUsage));
    geometry.setAttribute('aAlpha', new THREE.BufferAttribute(new Float32Array(capacity * 2), 1).setUsage(THREE.DynamicDrawUsage));
    const uv = new Float32Array(capacity * 4); for (let i = 0; i < capacity; i++) uv[i * 4 + 3] = 1;
    geometry.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    geometry.setIndex(new THREE.BufferAttribute(new Uint16Array((capacity - 1) * 6), 1).setUsage(THREE.DynamicDrawUsage));
    geometry.setDrawRange(0, 0);
    const material = new THREE.ShaderMaterial({
      uniforms: { uSunDir: sky.shared.uSunDir, uSunColor: sky.shared.uSunColor, uAmbientUp: sky.shared.uAmbientUp },
      vertexShader: VERT, fragmentShader: FRAG, transparent: true, depthWrite: false,
      side: THREE.DoubleSide, forceSinglePass: true,
    });
    this.mesh = new THREE.Mesh(geometry, material); this.mesh.name = name;
    this.mesh.frustumCulled = false; this.mesh.visible = false; this.mesh.renderOrder = 13; scene.add(this.mesh);
  }
  get pointCount(): number { return this.count; }
  reset(): void {
    this.head = this.count = this.run = 0; this.lastTime = null; this.active = false; this.nextSample = 0;
    this.mesh.visible = false; this.mesh.geometry.setDrawRange(0, 0);
  }
  dispose(): void { this.mesh.removeFromParent(); this.mesh.geometry.dispose(); this.mesh.material.dispose(); }

  update(position: Point, strength: number, time: number, wind: readonly number[], style: CondensationTrailStyle,
    origin: FloatingOrigin, camera: THREE.Camera, speed: number): void {
    if (![position.x, position.y, position.z, time, strength].every(Number.isFinite)) { this.reset(); return; }
    let dt = this.lastTime === null ? 0 : time - this.lastTime;
    const travel = Math.hypot(this.previous.x - position.x, this.previous.y - position.y, this.previous.z - position.z);
    if (dt < 0 || this.lastTime !== null && travel > Math.max(300, Math.max(0, speed) * Math.max(0, dt) * 3 + 100)) { this.reset(); dt = 0; }
    while (this.count) { const k = this.index(0); if (time - this.born[k] <= this.lives[k]) break; this.count--; }
    // The camera can move at a frozen simulation time; no particles are appended or aged then.
    if (this.lastTime === null || dt > 0) {
      const active = strength > 0.01;
      if (active) {
        if (!this.active || this.lastTime === null || dt > 0.75) {
          this.run++; this.add(position, strength, time, wind, style.life); this.nextSample = time + style.spacing;
        } else {
          let added = 0;
          while (this.nextSample <= time + 1e-8 && added++ < 16) {
            const t = Math.max(0, Math.min(1, (this.nextSample - this.lastTime!) / dt));
            this.point.set(this.previous.x + (position.x - this.previous.x) * t, this.previous.y + (position.y - this.previous.y) * t, this.previous.z + (position.z - this.previous.z) * t);
            this.add(this.point, this.lastStrength + (strength - this.lastStrength) * t, this.nextSample, wind, style.life); this.nextSample += style.spacing;
          }
          if (this.nextSample <= time) { this.run++; this.nextSample = time + style.spacing; }
        }
      }
      this.active = active; this.lastStrength = strength; this.previous.set(position.x, position.y, position.z); this.lastTime = time;
    }
    this.render(time, style, origin, camera);
  }
  private index(j: number): number { return (this.head - this.count + j + this.capacity) % this.capacity; }
  private add(p: Point, strength: number, time: number, wind: readonly number[], life: number): void {
    const k = this.head;
    this.positions[k * 3] = p.x; this.positions[k * 3 + 1] = p.y; this.positions[k * 3 + 2] = p.z;
    for (let axis = 0; axis < 3; axis++) this.wind[k * 3 + axis] = Number.isFinite(wind[axis]) ? wind[axis] : 0;
    this.born[k] = time; this.strengths[k] = Math.max(0, Math.min(1, strength)); this.lives[k] = life; this.runs[k] = this.run;
    this.head = (k + 1) % this.capacity; this.count = Math.min(this.count + 1, this.capacity);
  }
  private place(j: number, time: number, drift: number, origin: FloatingOrigin, out: THREE.Vector3): THREE.Vector3 {
    const k = this.index(j), age = Math.max(0, time - this.born[k]), phase = this.born[k] * 0.2 + this.phase;
    const n = this.positions[k * 3] + this.wind[k * 3] * age + drift * age * Math.sin(phase + age * 0.2);
    const e = this.positions[k * 3 + 1] + this.wind[k * 3 + 1] * age + drift * age * Math.cos(phase + age * 0.17);
    return origin.place(n, e, this.positions[k * 3 + 2] + (this.wind[k * 3 + 2] + drift * 0.4) * age, out);
  }
  private render(time: number, style: CondensationTrailStyle, origin: FloatingOrigin, camera: THREE.Camera): void {
    const geometry = this.mesh.geometry, positions = geometry.getAttribute('position') as THREE.BufferAttribute;
    const alpha = geometry.getAttribute('aAlpha') as THREE.BufferAttribute, indices = geometry.index!;
    camera.getWorldPosition(this.cameraPosition);
    let written = 0;
    for (let j = 0; j < this.count; j++) {
      const k = this.index(j), age = Math.max(0, time - this.born[k]);
      this.place(j, time, style.drift, origin, this.point);
      this.place(j > 0 && this.runs[this.index(j - 1)] === this.runs[k] ? j - 1 : j, time, style.drift, origin, this.a);
      this.place(j + 1 < this.count && this.runs[this.index(j + 1)] === this.runs[k] ? j + 1 : j, time, style.drift, origin, this.b);
      this.b.sub(this.a); this.toCamera.copy(this.cameraPosition).sub(this.point); this.side.crossVectors(this.b, this.toCamera);
      if (this.side.lengthSq() < 1e-12) this.side.setFromMatrixColumn(camera.matrixWorld, 0); else this.side.normalize();
      const width = style.width + style.growth * Math.sqrt(age);
      positions.setXYZ(j * 2, this.point.x - this.side.x * width, this.point.y - this.side.y * width, this.point.z - this.side.z * width);
      positions.setXYZ(j * 2 + 1, this.point.x + this.side.x * width, this.point.y + this.side.y * width, this.point.z + this.side.z * width);
      const fade = Math.max(0, 1 - age / this.lives[k]), distanceFade = Math.max(0, Math.min(1, (45000 - this.toCamera.length()) / 12000));
      const opacity = style.opacity * this.strengths[k] * fade * fade * Math.min(1, age / Math.max(style.fadeIn, 0.001)) * distanceFade;
      alpha.setX(j * 2, opacity); alpha.setX(j * 2 + 1, opacity);
      if (j > 0 && this.runs[this.index(j - 1)] === this.runs[k]) {
        const a = (j - 1) * 2;
        indices.setX(written++, a); indices.setX(written++, a + 1); indices.setX(written++, a + 2);
        indices.setX(written++, a + 1); indices.setX(written++, a + 3); indices.setX(written++, a + 2);
      }
    }
    positions.needsUpdate = alpha.needsUpdate = indices.needsUpdate = true;
    geometry.setDrawRange(0, written); this.mesh.visible = written > 0;
  }
}
