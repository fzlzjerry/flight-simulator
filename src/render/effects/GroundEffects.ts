/**
 * The ground war as seen (presentation only; the hits and kills are the headless GroundCombat's):
 *  - a bomb or missile bursting: a flash, the fireball rolling up and darkening, a column of dust and smoke that
 *    climbs, spreads and drifts off with the wind, clods and fragments thrown out and falling back, and the crater it
 *    leaves (≈ 0.85 W^⅓ m across a burst on the ground), all scaled by the charge (W, kg of TNT);
 *  - cannon rounds kicking up dust, sparks on steel;
 *  - a destroyed vehicle burning — flames at the hull and a black smoke column for minutes, a vehicle with
 *    ammunition aboard cooking off in sudden secondary blasts for the first half-minute; a building burning bigger;
 *  - the battery firing (the sim's own rounds, Artillery): a howitzer's muzzle blast and dust, a Grad's launch and
 *    each rocket climbing out on its motor and smoke trail, the bursts where they land.
 * One particle system (camera-facing quads, instanced; the flames and flashes added, the smoke and dust lit by the
 * sky's sun and ambient light and drawn back to front), following the earth's curvature like the terrain.
 */
import * as THREE from 'three';
import type { GroundCombat, GroundTarget } from '../../sim/combat/GroundCombat';
import type { FloatingOrigin } from '../FloatingOrigin';
import { curved } from '../curvature';

interface Particle {
  n: number; e: number; d: number; vn: number; ve: number; vd: number;
  size: number; grow: number; life: number; age: number; rot: number; spin: number;
  /** colour at birth and at death (smoke: albedo; fire: radiance), opacity at birth */
  c0: [number, number, number]; c1: [number, number, number]; alpha: number;
  /** 0 smoke puff, 1 flame, 2 debris chunk */
  tex: number; additive: boolean; flash?: boolean;
  eyeDepth: number; coverage: number;
  /** m/s² down; drag per second; how much the wind carries it (0..1); rests on the ground (debris) */
  gravity: number; drag: number; wind: number; ground: number | null;
}
interface Wreck { n: number; e: number; top: number; scale: number; since: number; smokeFor: number; nextSmoke: number; nextFire: number; cookOffs: number[] }
interface Crater { mesh: THREE.Mesh; n: number; e: number; d: number; born: number }

const MAX_ADD = 1600, MAX_SMOKE = 3200, MAX_CRATERS = 90, CRATER_S = 420;

/** Reuses the two closest flash lights. Positions are relative to the camera's floating origin. */
export class BurstLightPool {
  private readonly slots: THREE.PointLight[] = [];
  private enabled = false;

  constructor(private readonly parent: THREE.Object3D) {}

  setEnabled(on: boolean): void {
    this.enabled = on;
    if (!on) this.clear();
  }

  clear(): void { for (const light of this.slots) light.visible = false; }

  offer(position: THREE.Vector3, intensity: number): void {
    const d2 = position.lengthSq();
    if (!this.enabled || d2 >= 220 ** 2 || intensity <= 0) return;
    let light = this.slots.find((slot) => !slot.visible);
    if (!light && this.slots.length < 2) {
      light = new THREE.PointLight(0xffa254, 0, 40);
      light.name = 'burst-local-light';
      this.slots.push(light);
      this.parent.add(light);
    }
    if (!light) {
      light = this.slots[0].position.lengthSq() > this.slots[1].position.lengthSq() ? this.slots[0] : this.slots[1];
      if (light.position.lengthSq() <= d2) return;
    }
    light.position.copy(position);
    light.updateWorldMatrix(true, false);
    light.intensity = intensity * (1 - d2 / 220 ** 2);
    light.visible = true;
  }
}
const AMMO: ReadonlySet<string> = new Set(['tank', 'ifv', 'spg', 'mlrs', 'aaa', 'aaa-gun', 'sam-telar', 'sam-launcher', 'sam-tor', 'vehicle', 'truck-armoured']);

let seed = 12345;
const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
const rr = (a: number, b: number) => a + (b - a) * rnd();

function atlas(): THREE.CanvasTexture {
  const S = 128, c = document.createElement('canvas'); c.width = S * 3; c.height = S;
  const g = c.getContext('2d')!;
  // 0: a puff built from soft blobs
  for (let k = 0; k < 40; k++) {
    const r = rr(10, 34), x = S / 2 + rr(-28, 28), y = S / 2 + rr(-28, 28);
    const gr = g.createRadialGradient(x, y, 0, x, y, r);
    gr.addColorStop(0, 'rgba(255,255,255,0.22)'); gr.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = gr; g.beginPath(); g.arc(x, y, r, 0, Math.PI * 2); g.fill();
  }
  // 1: a flame: hot core, ragged edge
  for (let k = 0; k < 26; k++) {
    const r = rr(14, 40), x = S + S / 2 + rr(-18, 18), y = S / 2 + rr(-18, 18);
    const gr = g.createRadialGradient(x, y, 0, x, y, r);
    gr.addColorStop(0, 'rgba(255,255,255,0.5)'); gr.addColorStop(0.5, 'rgba(255,255,255,0.18)'); gr.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = gr; g.beginPath(); g.arc(x, y, r, 0, Math.PI * 2); g.fill();
  }
  // 2: a chunk: a hard irregular polygon
  g.fillStyle = 'rgba(255,255,255,1)'; g.beginPath();
  for (let k = 0; k < 7; k++) { const a = (k / 7) * Math.PI * 2, r = rr(30, 52); const x = 2 * S + S / 2 + Math.cos(a) * r, y = S / 2 + Math.sin(a) * r; if (k) g.lineTo(x, y); else g.moveTo(x, y); }
  g.fill();
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.LinearSRGBColorSpace; return t;
}

function craterTexture(): THREE.CanvasTexture {
  const S = 256, c = document.createElement('canvas'); c.width = c.height = S;
  const g = c.getContext('2d')!;
  // scorched ejecta rays, the raised rim, the dark bowl
  for (let k = 0; k < 70; k++) {
    const a = rnd() * Math.PI * 2, r0 = S * 0.18, r1 = S * rr(0.3, 0.5);
    g.strokeStyle = `rgba(40,32,24,${rr(0.08, 0.25)})`; g.lineWidth = rr(2, 7);
    g.beginPath(); g.moveTo(S / 2 + Math.cos(a) * r0, S / 2 + Math.sin(a) * r0); g.lineTo(S / 2 + Math.cos(a) * r1, S / 2 + Math.sin(a) * r1); g.stroke();
  }
  const rim = g.createRadialGradient(S / 2, S / 2, S * 0.12, S / 2, S / 2, S * 0.36);
  rim.addColorStop(0, 'rgba(30,24,18,0.95)'); rim.addColorStop(0.55, 'rgba(92,78,58,0.9)'); rim.addColorStop(0.8, 'rgba(70,58,44,0.55)'); rim.addColorStop(1, 'rgba(60,50,40,0)');
  g.fillStyle = rim; g.beginPath(); g.arc(S / 2, S / 2, S * 0.36, 0, Math.PI * 2); g.fill();
  const bowl = g.createRadialGradient(S / 2, S / 2, 0, S / 2, S / 2, S * 0.2);
  bowl.addColorStop(0, 'rgba(14,12,10,1)'); bowl.addColorStop(1, 'rgba(36,30,24,0.9)');
  g.fillStyle = bowl; g.beginPath(); g.arc(S / 2, S / 2, S * 0.2, 0, Math.PI * 2); g.fill();
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; return t;
}

function particleMaterial(additive: boolean, map: THREE.Texture, sky: Record<string, THREE.IUniform>): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: { uMap: { value: map }, uSunColor: sky.uSunColor, uAmbientUp: sky.uAmbientUp, uSunDir: sky.uSunDir,
      ...(!additive && { uDepth: { value: null }, uSoft: { value: false }, uDepthSize: { value: new THREE.Vector2() }, uClip: { value: new THREE.Vector2() } }) },
    transparent: true, depthWrite: false, blending: additive ? THREE.AdditiveBlending : THREE.NormalBlending,
    vertexShader: /* glsl */ `
      #include <common>
      #include <logdepthbuf_pars_vertex>
      attribute vec4 iPosSize;
      attribute vec4 iColor;
      attribute vec2 iRotTex;
      varying vec2 vUv;
      varying vec4 vColor;
      varying vec2 vSph;
      ${additive ? '' : 'varying float vEyeDepth; varying float vSoftWidth;'}
      void main() {
        vec3 right = vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]);
        vec3 up = vec3(viewMatrix[0][1], viewMatrix[1][1], viewMatrix[2][1]);
        float c = cos(iRotTex.x), s = sin(iRotTex.x);
        vec2 corner = vec2(c * position.x - s * position.y, s * position.x + c * position.y);
        // where on the puff, as seen: a ball's normal follows it (screen right, up)
        vSph = corner * 2.0;
        vec2 p = corner * iPosSize.w;
        vec3 wp = iPosSize.xyz + right * p.x + up * p.y;
        wp.y -= (wp.x * wp.x + wp.z * wp.z) / (2.0 * 6371000.0);
        vUv = vec2((uv.x + iRotTex.y) / 3.0, uv.y);
        vColor = iColor;
        vec4 eye = viewMatrix * vec4(wp, 1.0);
        gl_Position = projectionMatrix * eye;
        ${additive ? '' : 'vEyeDepth = -eye.z; vSoftWidth = iRotTex.y < 0.5 ? clamp(iPosSize.w * 0.16, 0.1, 4.0) : 0.0;'}
        #include <logdepthbuf_vertex>
      }`,
    fragmentShader: /* glsl */ `
      #include <common>
      #include <logdepthbuf_pars_fragment>
      ${additive ? '' : '#include <packing>'}
      uniform sampler2D uMap;
      uniform vec3 uSunColor;
      uniform vec3 uAmbientUp;
      uniform vec3 uSunDir;
      varying vec2 vUv;
      varying vec4 vColor;
      varying vec2 vSph;
      ${additive ? '' : `
        varying float vEyeDepth;
        varying float vSoftWidth;
        uniform bool uSoft;
        uniform sampler2D uDepth;
        uniform vec2 uDepthSize;
        uniform vec2 uClip;`}
      void main() {
        #include <logdepthbuf_fragment>
        vec4 t = texture2D(uMap, vUv);
        float a = t.a * vColor.a;
        ${additive ? '' : `if (uSoft && vSoftWidth > 0.0) {
          float d = texture2D(uDepth, gl_FragCoord.xy / uDepthSize).x;
          #if defined(USE_REVERSED_DEPTH_BUFFER) && !defined(USE_LOGARITHMIC_DEPTH_BUFFER)
            bool hit = d > 0.0;
          #else
            bool hit = d < 1.0;
          #endif
          if (hit) {
            #ifdef USE_LOGARITHMIC_DEPTH_BUFFER
              float sceneDepth = exp2(d * log2(uClip.y + 1.0)) - 1.0;
            #else
              float sceneDepth = -perspectiveDepthToViewZ(d, uClip.x, uClip.y);
            #endif
            a *= smoothstep(0.0, vSoftWidth, sceneDepth - vEyeDepth);
          }
        }`}
        if (a < 0.004) discard;
        ${additive
          ? 'gl_FragColor = vec4(vColor.rgb * a, 1.0);'
          : `// a puff lit as a soft ball: its sunlit side bright, the far side in the sky's light
             vec3 n = vec3(vSph, sqrt(max(0.0, 1.0 - dot(vSph, vSph))));
             vec3 sunV = normalize((viewMatrix * vec4(uSunDir, 0.0)).xyz);
             vec3 upV = normalize((viewMatrix * vec4(0.0, 1.0, 0.0, 0.0)).xyz);
             vec3 light = uSunColor * (0.18 + 0.82 * max(dot(n, sunV), 0.0)) + uAmbientUp * (0.7 + 0.3 * dot(n, upV));
             gl_FragColor = vec4(vColor.rgb * light, a);`}
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
  });
}

class Batch {
  readonly mesh: THREE.InstancedMesh;
  private readonly posSize: THREE.InstancedBufferAttribute;
  private readonly color: THREE.InstancedBufferAttribute;
  private readonly rotTex: THREE.InstancedBufferAttribute;
  constructor(readonly max: number, material: THREE.ShaderMaterial, name: string) {
    const g = new THREE.PlaneGeometry(1, 1);
    this.posSize = new THREE.InstancedBufferAttribute(new Float32Array(max * 4), 4).setUsage(THREE.DynamicDrawUsage);
    this.color = new THREE.InstancedBufferAttribute(new Float32Array(max * 4), 4).setUsage(THREE.DynamicDrawUsage);
    this.rotTex = new THREE.InstancedBufferAttribute(new Float32Array(max * 2), 2).setUsage(THREE.DynamicDrawUsage);
    g.setAttribute('iPosSize', this.posSize); g.setAttribute('iColor', this.color); g.setAttribute('iRotTex', this.rotTex);
    this.mesh = new THREE.InstancedMesh(g, material, max);
    this.mesh.count = 0; this.mesh.frustumCulled = false; this.mesh.name = name; this.mesh.renderOrder = 2;
  }
  write(i: number, x: number, y: number, z: number, size: number, r: number, g: number, b: number, a: number, rot: number, tex: number): void {
    this.posSize.setXYZW(i, x, y, z, size); this.color.setXYZW(i, r, g, b, a); this.rotTex.setXY(i, rot, tex);
  }
  commit(n: number): void {
    this.mesh.count = n;
    if (n > 0) this.posSize.needsUpdate = this.color.needsUpdate = this.rotTex.needsUpdate = true;
  }
}

export class GroundEffects {
  private readonly particles: Particle[] = [];
  /** burning wrecks, by the target or the building (key) they were */
  private readonly wrecks = new Map<GroundTarget | string, Wreck>();
  private readonly craters: Crater[] = [];
  private readonly add: Batch;
  private readonly smoke: Batch;
  private readonly craterMat: THREE.MeshStandardMaterial;
  private lastEvent = 0;
  private time = 0;
  private readonly v = new THREE.Vector3();
  private readonly order: Particle[] = [];
  private readonly eye = new THREE.Vector3();
  private origin: FloatingOrigin | null = null;
  private readonly lights: BurstLightPool;
  private depthTarget: THREE.WebGLRenderTarget | null = null;
  private depthCamera: THREE.PerspectiveCamera | null = null;
  private readonly depthView = new THREE.Matrix4();
  private readonly depthProjection = new THREE.Matrix4();
  private readonly viewport = new THREE.Vector4();

  constructor(private readonly scene: THREE.Scene, sky: Record<string, THREE.IUniform>, private readonly chargeOf: (weapon: string) => number, private readonly groundAt: (n: number, e: number) => number) {
    const map = atlas();
    this.add = new Batch(MAX_ADD, particleMaterial(true, map, sky), 'ground-fx-fire');
    this.smoke = new Batch(MAX_SMOKE, particleMaterial(false, map, sky), 'ground-fx-smoke');
    this.lights = new BurstLightPool(scene);
    const before = scene.onBeforeRender;
    scene.onBeforeRender = (...args) => {
      before.apply(scene, args);
      const camera = args[2];
      if (this.origin && (camera instanceof THREE.PerspectiveCamera || camera instanceof THREE.OrthographicCamera)
          && (this.add.mesh.visible || this.smoke.mesh.visible)) this.draw(this.origin, camera);
    };
    this.smoke.mesh.onBeforeRender = (renderer, _scene, camera) => {
      const src = this.depthTarget, cam = this.depthCamera, dst = renderer.getRenderTarget();
      const material = this.smoke.mesh.material as THREE.ShaderMaterial;
      const u = material.uniforms;
      const vp = renderer.getCurrentViewport(this.viewport);
      const safe = src && src.depthBuffer && src.depthTexture?.isDepthTexture && src.depthTexture.compareFunction === null && src.samples === 0 && src !== dst
        && (dst ? dst.samples === 0 && dst.depthTexture !== src.depthTexture : !renderer.getContext().getContextAttributes()?.antialias)
        && cam && camera === cam && this.depthView.equals(camera.matrixWorldInverse) && this.depthProjection.equals(camera.projectionMatrix)
        && vp.x === 0 && vp.y === 0 && vp.z === src.width && vp.w === src.height
        && !src.scissorTest && src.viewport.equals(vp);
      u.uSoft.value = !!safe;
      u.uDepth.value = safe ? src.depthTexture : null;
      if (safe) { u.uClip.value.set(cam.near, cam.far); u.uDepthSize.value.set(src.width, src.height); }
      material.uniformsNeedUpdate = true;
    };
    this.craterMat = curved(new THREE.MeshStandardMaterial({ map: craterTexture(), transparent: true, depthWrite: false, roughness: 1, polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -3 }));
    scene.add(this.add.mesh, this.smoke.mesh);
  }

  clear(): void {
    this.lights.clear();
    this.origin = null;
    this.depthTarget = null;
    this.order.length = 0;
    this.particles.length = 0; this.wrecks.clear(); this.lastEvent = 0;
    for (const c of this.craters) { c.mesh.removeFromParent(); c.mesh.geometry.dispose(); }
    this.craters.length = 0; this.add.commit(0); this.smoke.commit(0);
  }

  setLocalLightsEnabled(on: boolean): void { this.lights.setEnabled(on); }

  get hasSoftParticles(): boolean { return this.particles.some((p) => p.tex === 0 && !p.additive && p.age >= 0); }

  /** Supply only a completed opaque pass from this renderer, camera and frame; never the current draw attachment. */
  setSoftDepthSource(target: THREE.WebGLRenderTarget | null, camera: THREE.PerspectiveCamera): void {
    this.depthTarget = target;
    this.depthCamera = camera;
    this.depthProjection.copy(camera.projectionMatrix);
    this.depthView.copy(camera.matrixWorldInverse);
  }

  /** `dt` 0 freezes everything (a pause); `wind` north/east (m/s) */
  update(ground: GroundCombat, dt: number, origin: FloatingOrigin, wind: [number, number]): void {
    this.depthTarget = null;
    this.origin = origin;
    this.time += dt;
    for (const ev of ground.events) {
      if (ev.id <= this.lastEvent) continue;
      this.lastEvent = ev.id;
      const [n, e, d] = ev.pos;
      if (ev.kind === 'detonation') this.explosion(n, e, d, this.chargeOf(ev.weapon), ev.target === null);
      else if (ev.kind === 'artillery') { const t = ground.targets.find((x) => x.id === ev.source); if (t) this.launch(t, n, e, d); }
      else if (ev.kind === 'hit' && ev.bomb === null && !ev.artillery) this.bulletHit(n, e, d, ev.damage > 0);
      else if (ev.kind === 'destroyed' && ev.target !== null) {
        const t = ground.targets.find((x) => x.id === ev.target);
        if (t && !this.wrecks.has(t)) this.startWreck(t);
      }
    }
    if (dt > 0) {
      this.updateWrecks(dt);
      this.rockets(ground, dt);
      this.step(dt, wind);
    }
    // craters: placed each frame (floating origin), the oldest gone first
    for (let i = this.craters.length - 1; i >= 0; i--) {
      const c = this.craters[i];
      if (this.time - c.born > CRATER_S) { c.mesh.removeFromParent(); c.mesh.geometry.dispose(); this.craters.splice(i, 1); continue; }
      origin.place(c.n, c.e, c.d, c.mesh.position);
    }
  }

  // ---------------------------------------------------------------- emitters
  private spawn(p: Partial<Particle> & Pick<Particle, 'n' | 'e' | 'd' | 'size' | 'life' | 'c0' | 'tex'>): void {
    if (this.particles.length > MAX_ADD + MAX_SMOKE) return;
    this.particles.push({
      vn: 0, ve: 0, vd: 0, grow: 0, age: 0, rot: rnd() * 6.28, spin: rr(-0.4, 0.4), c1: p.c0, alpha: 1, additive: false,
      gravity: 0, drag: 0.6, wind: 1, ground: null, coverage: 0, eyeDepth: 0, ...p,
    });
  }

  /** a burst of `charge` kg TNT at (n, e, d); on the ground it digs a crater */
  private explosion(n: number, e: number, d: number, charge: number, onGround: boolean): void {
    const k = Math.cbrt(Math.max(charge, 0.5)), ground = this.groundAt(n, e);
    const surface = -d - ground < 2.5;
    // the flash and the fireball
    this.spawn({ n, e, d: d - 1, size: 3.2 * k, life: 0.12, c0: [14, 12, 9], alpha: 1, tex: 1, additive: true, flash: true, drag: 0, wind: 0 });
    for (let i = 0; i < 9; i++) {
      const a = rnd() * 6.28, r = rr(0, 1.4 * k);
      this.spawn({ n: n + Math.cos(a) * r, e: e + Math.sin(a) * r, d: d - rr(0.5, 1.8 * k), vn: Math.cos(a) * rr(2, 6) * k, ve: Math.sin(a) * rr(2, 6) * k, vd: -rr(4, 10) * k,
        size: rr(1.2, 2) * k, grow: rr(2.5, 4.5) * k, life: rr(0.6, 1.1), c0: [5, 2.8, 0.9], c1: [1.2, 0.3, 0.05], tex: 1, additive: true, drag: 2.2, wind: 0.2 });
    }
    // the dust and smoke column: browner for a burst in the dirt
    for (let i = 0; i < 18; i++) {
      const a = rnd() * 6.28, r = rr(0, 2.2 * k), dark = rr(0, 1) < 0.45;
      const c: [number, number, number] = surface && !dark ? [0.2, 0.165, 0.13] : [0.045, 0.042, 0.04];
      this.spawn({ n: n + Math.cos(a) * r, e: e + Math.sin(a) * r, d: d - rr(0, 2 * k), vn: Math.cos(a) * rr(1, 6) * k, ve: Math.sin(a) * rr(1, 6) * k, vd: -rr(2, 7) * k,
        size: rr(2, 3.4) * k, grow: rr(0.9, 1.8) * k, life: rr(7, 14), c0: c, c1: [c[0] * 1.3, c[1] * 1.3, c[2] * 1.3], alpha: rr(0.45, 0.75), tex: 0, drag: 0.9, wind: 1 });
    }
    // a ring of dust rolling out along the ground
    if (surface) for (let i = 0; i < 12; i++) {
      const a = (i / 12) * 6.28;
      this.spawn({ n, e, d: -ground - 1, vn: Math.cos(a) * 14 * k, ve: Math.sin(a) * 14 * k, vd: -0.6, size: 2 * k, grow: 1.3 * k, life: rr(3, 5), c0: [0.22, 0.185, 0.15], alpha: 0.45, tex: 0, drag: 1.4 });
    }
    // clods and fragments thrown out, falling back
    for (let i = 0; i < 26; i++) {
      const a = rnd() * 6.28, up = rr(0.4, 1.2), sp = rr(12, 32) * Math.sqrt(k);
      this.spawn({ n, e, d: d - 0.5, vn: Math.cos(a) * sp * Math.cos(up), ve: Math.sin(a) * sp * Math.cos(up), vd: -sp * Math.sin(up) * 1.4,
        size: rr(0.25, 0.7) * Math.sqrt(k), life: rr(2, 5), c0: [0.07, 0.06, 0.05], tex: 2, gravity: 9.81, drag: 0.08, wind: 0, ground, spin: rr(-8, 8) });
    }
    if (surface && onGround) this.crater(n, e, ground, 0.85 * k);
  }

  /** the crater: a small grid draped over the ground it was blown in (so a slope does not cut through it) */
  private crater(n: number, e: number, ground: number, radius: number): void {
    if (this.craters.length >= MAX_CRATERS) { const old = this.craters.shift()!; old.mesh.removeFromParent(); old.mesh.geometry.dispose(); }
    const N = 8, half = radius * 1.6, turn = rnd() * 6.28, c = Math.cos(turn), sn = Math.sin(turn);
    const pos: number[] = [], uv: number[] = [], idx: number[] = [];
    for (let i = 0; i <= N; i++) for (let j = 0; j <= N; j++) {
      const a = (i / N) * 2 - 1, b = (j / N) * 2 - 1, x = (a * c - b * sn) * half, z = (a * sn + b * c) * half;
      // three x = east, z = −north
      const h = this.groundAt(n - z, e + x) - ground + 0.07;
      pos.push(x, h, z); uv.push(i / N, j / N);
    }
    for (let i = 0; i < N; i++) for (let j = 0; j < N; j++) {
      const k = i * (N + 1) + j;
      idx.push(k, k + 1, k + N + 1, k + 1, k + N + 2, k + N + 1);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    g.setIndex(idx); g.computeVertexNormals();
    // face up whichever way the grid wound
    const nrm = g.getAttribute('normal') as THREE.BufferAttribute;
    if (nrm.getY(0) < 0) { for (let k = 0; k < idx.length; k += 3) { const t = idx[k + 1]; idx[k + 1] = idx[k + 2]; idx[k + 2] = t; } g.setIndex(idx); g.computeVertexNormals(); }
    const mesh = new THREE.Mesh(g, this.craterMat);
    mesh.receiveShadow = true; mesh.renderOrder = 1;
    this.scene.add(mesh);
    this.craters.push({ mesh, n, e, d: -ground, born: this.time });
  }

  private bulletHit(n: number, e: number, d: number, steel: boolean): void {
    this.spawn({ n, e, d, vd: -rr(2, 5), size: rr(1.2, 2.2), grow: 1.2, life: rr(1.4, 2.6), c0: [0.34, 0.3, 0.24], alpha: 0.6, tex: 0, drag: 1.5 });
    if (steel) for (let i = 0; i < 4; i++) {
      const a = rnd() * 6.28;
      this.spawn({ n, e, d, vn: Math.cos(a) * rr(10, 25), ve: Math.sin(a) * rr(10, 25), vd: -rr(4, 12), size: rr(0.15, 0.3), life: rr(0.2, 0.45), c0: [9, 6, 2], c1: [3, 1, 0.2], tex: 1, additive: true, gravity: 9.81, drag: 0.5, wind: 0 });
    }
  }

  private startWreck(t: GroundTarget): void {
    const big = t.kind === 'warehouse', scale = big ? 3 : t.armour === 'hardened' ? 1.4 : 1;
    const cook = AMMO.has(t.kind) ? Array.from({ length: Math.floor(rr(2, 6)) }, () => this.time + rr(1.5, 28)).sort((a, b) => a - b) : [];
    this.wrecks.set(t, { n: t.pos.x, e: t.pos.y, top: -(t.pos.z - t.half.z), scale, since: this.time, smokeFor: big ? 420 : rr(180, 300), nextSmoke: this.time, nextFire: this.time, cookOffs: cook });
  }

  /**
   * An airfield building brought down: the collapse throws up a cloud of dust, then it burns; a fuel tank goes up in
   * a fireball and burns black for a long time; the shelter's and hangar's stores cook off.
   */
  structureDown(key: string, kind: string, n: number, e: number, top: number, groundTop: number): void {
    if (this.wrecks.has(key)) return;
    const fuel = kind === 'tank' || kind === 'parked', scale = kind === 'tank' ? 2.4 : kind === 'parked' ? 1.3 : kind === 'hangar' ? 3 : kind === 'has' ? 2 : 1.6;
    if (fuel) {
      for (let i = 0; i < 26; i++) {
        const a = rnd() * 6.28, r = rr(0, 8);
        this.spawn({ n: n + Math.cos(a) * r, e: e + Math.sin(a) * r, d: -top + rr(0, 6), vn: Math.cos(a) * rr(4, 12), ve: Math.sin(a) * rr(4, 12), vd: -rr(10, 30), size: rr(6, 10), grow: rr(6, 10), life: rr(1.5, 3), c0: [6, 3, 0.8], c1: [1, 0.25, 0.04], tex: 1, additive: true, drag: 1.2, wind: 0.3 });
      }
    }
    // the collapse's dust
    for (let i = 0; i < 20; i++) {
      const a = rnd() * 6.28, r = rr(0, 12 * scale / 2);
      this.spawn({ n: n + Math.cos(a) * r, e: e + Math.sin(a) * r, d: -groundTop - rr(0, 6), vn: Math.cos(a) * rr(2, 8), ve: Math.sin(a) * rr(2, 8), vd: -rr(1, 5), size: rr(5, 9), grow: rr(1.5, 3), life: rr(8, 16), c0: [0.24, 0.22, 0.2], alpha: 0.6, tex: 0, drag: 0.8 });
    }
    const cook = kind === 'has' || kind === 'hangar' ? Array.from({ length: 4 }, () => this.time + rr(2, 40)).sort((a, b) => a - b) : [];
    this.wrecks.set(key, { n, e, top: groundTop + 2, scale, since: this.time, smokeFor: kind === 'tank' ? 900 : rr(300, 480), nextSmoke: this.time, nextFire: this.time, cookOffs: cook });
  }

  private updateWrecks(dt: number): void {
    void dt;
    for (const [key, w] of this.wrecks) {
      const age = this.time - w.since;
      if (age > w.smokeFor) { this.wrecks.delete(key); continue; }
      const fade = Math.max(0.15, 1 - age / w.smokeFor), s = w.scale;
      // flames licking at the hull (fewer as it burns down)
      if (this.time >= w.nextFire && age < w.smokeFor * 0.6) {
        w.nextFire = this.time + rr(0.05, 0.11) / s;
        const spread = 1.6 * s;
        this.spawn({ n: w.n + rr(-spread, spread), e: w.e + rr(-spread, spread), d: -w.top - rr(0, 0.6), vd: -rr(2, 4.5), size: rr(1.6, 3) * s * fade, grow: 0.8 * s, life: rr(0.5, 0.9),
          c0: [9, 4.5, 1.1], c1: [2, 0.4, 0.05], tex: 1, additive: true, drag: 0.4, wind: 0.6 });
      }
      // the smoke column
      if (this.time >= w.nextSmoke) {
        w.nextSmoke = this.time + rr(0.11, 0.2) / s;
        this.spawn({ n: w.n + rr(-1, 1) * s, e: w.e + rr(-1, 1) * s, d: -w.top - 1, vd: -rr(3.5, 6) * Math.sqrt(s), size: rr(3, 5) * s, grow: rr(1.2, 2) * s, life: rr(18, 30),
          c0: [0.018, 0.017, 0.016], c1: [0.09, 0.088, 0.085], alpha: rr(0.7, 0.9) * (0.4 + 0.6 * fade), tex: 0, drag: 0.05, wind: 1 });
      }
      // ammunition cooking off
      while (w.cookOffs.length && w.cookOffs[0] <= this.time) {
        w.cookOffs.shift();
        this.explosion(w.n + rr(-1, 1), w.e + rr(-1, 1), -w.top, rr(1.5, 6), false);
      }
    }
  }

  /** a round fired (the sim's artillery event): a howitzer's muzzle blast and the dust it raises, a Grad's launch flash */
  private launch(t: GroundTarget, n: number, e: number, d: number): void {
    const fn = Math.cos(t.aim), fe = Math.sin(t.aim), groundD = t.pos.z + t.half.z;
    if (t.kind === 'spg') {
      this.spawn({ n, e, d, size: 6, life: 0.12, c0: [40, 30, 14], tex: 1, additive: true, drag: 0, wind: 0 });
      for (let i = 0; i < 14; i++) this.spawn({ n, e, d, vn: fn * rr(10, 30) + rr(-4, 4), ve: fe * rr(10, 30) + rr(-4, 4), vd: -rr(0, 4), size: rr(2, 3.5), grow: 1.8, life: rr(4, 8), c0: [0.3, 0.28, 0.25], alpha: 0.7, tex: 0, drag: 1.6 });
      // the blast kicking up the dust in front of the muzzle
      for (let i = 0; i < 6; i++) this.spawn({ n: n + fn * 3, e: e + fe * 3, d: groundD - 0.5, vn: fn * rr(4, 12) + rr(-5, 5), ve: fe * rr(4, 12) + rr(-5, 5), vd: -rr(0.5, 2), size: rr(2, 3), grow: 1.2, life: rr(3, 5), c0: [0.26, 0.22, 0.18], alpha: 0.45, tex: 0, drag: 1.3 });
    } else {
      this.spawn({ n, e, d, size: 3, life: 0.15, c0: [30, 22, 10], tex: 1, additive: true, drag: 0, wind: 0 });
      for (let i = 0; i < 5; i++) this.spawn({ n, e, d, vn: -fn * rr(5, 15), ve: -fe * rr(5, 15), vd: -rr(0, 3), size: rr(2, 3), grow: 1.5, life: rr(3, 6), c0: [0.5, 0.48, 0.45], alpha: 0.55, tex: 0, drag: 1.4 });
    }
  }

  /** the Grad rockets in flight: the motor's glow and its smoke trail while it burns (~2 s) */
  private rockets(ground: GroundCombat, dt: number): void {
    for (const s of ground.shells) {
      if (s.weapon !== 'rocket-122' || s.age > 2.2) continue;
      this.spawn({ n: s.pos.x, e: s.pos.y, d: s.pos.z, size: 2.2, life: Math.max(dt, 0.05), c0: [16, 9, 3], tex: 1, additive: true, drag: 0, wind: 0 });
      this.spawn({ n: s.pos.x, e: s.pos.y, d: s.pos.z, size: rr(1.4, 2), grow: 1.1, life: rr(7, 11), c0: [0.55, 0.53, 0.5], alpha: 0.5, tex: 0, drag: 0.3, wind: 1 });
    }
  }

  // ---------------------------------------------------------------- simulation and drawing
  private step(dt: number, wind: [number, number]): void {
    const ps = this.particles;
    for (let i = ps.length - 1; i >= 0; i--) {
      const p = ps[i];
      // a negative age is a puff not yet born (a rocket's trail laid out ahead of it)
      if (p.age < 0) { p.age += dt; continue; }
      p.age += dt;
      if (p.age >= p.life) { ps[i] = ps[ps.length - 1]; ps.pop(); continue; }
      const k = Math.exp(-p.drag * dt);
      p.vn *= k; p.ve *= k; p.vd = p.vd * k + p.gravity * dt;
      p.n += (p.vn + wind[0] * p.wind) * dt; p.e += (p.ve + wind[1] * p.wind) * dt; p.d += p.vd * dt;
      if (p.ground !== null && p.d > -p.ground - p.size * 0.3) { p.d = -p.ground - p.size * 0.3; p.vn = p.ve = p.vd = 0; p.spin = 0; p.gravity = 0; }
      p.size += p.grow * dt * Math.max(0.15, 1 - p.age / p.life);
      p.rot += p.spin * dt;
    }
  }

  private draw(origin: FloatingOrigin, camera: THREE.PerspectiveCamera | THREE.OrthographicCamera): void {
    let na = 0;
    camera.updateWorldMatrix(true, false);
    const proj = camera.projectionMatrix.elements;
    this.lights.clear();
    this.order.length = 0;
    for (const p of this.particles) {
      if (p.age < 0) continue;
      origin.place(p.n, p.e, p.d, this.v);
      if (p.additive) {
        if (p.flash) this.lights.offer(this.v, 300 * (1 - p.age / p.life) ** 2);
        if (na >= MAX_ADD) continue;
        const t = p.age / p.life, a = p.alpha * (1 - t) * (1 - t);
        this.add.write(na++, this.v.x, this.v.y, this.v.z, p.size, p.c0[0] + (p.c1[0] - p.c0[0]) * t, p.c0[1] + (p.c1[1] - p.c0[1]) * t, p.c0[2] + (p.c1[2] - p.c0[2]) * t, a, p.rot, p.tex);
      } else {
        this.eye.copy(this.v);
        this.eye.y -= (this.eye.x ** 2 + this.eye.z ** 2) / (2 * 6371000);
        this.eye.applyMatrix4(camera.matrixWorldInverse);
        p.eyeDepth = -this.eye.z;
        if (p.eyeDepth < camera.near || p.eyeDepth > camera.far) continue;
        const clipW = this.eye.z * proj[11] + proj[15];
        const x = (this.eye.x * proj[0] + this.eye.z * proj[8] + proj[12]) / clipW;
        const y = (this.eye.y * proj[5] + this.eye.z * proj[9] + proj[13]) / clipW;
        const r = p.size * (Math.abs(Math.cos(p.rot)) + Math.abs(Math.sin(p.rot))) * 0.5 / clipW;
        const w = Math.min(1, x + r * proj[0]) - Math.max(-1, x - r * proj[0]);
        const h = Math.min(1, y + r * proj[5]) - Math.max(-1, y - r * proj[5]);
        if (w <= 0 || h <= 0) continue;
        p.coverage = w * h;
        this.order.push(p);
      }
    }
    this.add.commit(na);
    if (this.order.length > MAX_SMOKE) {
      this.order.sort((a, b) => b.coverage - a.coverage || a.eyeDepth - b.eyeDepth);
      this.order.length = MAX_SMOKE;
    }
    this.order.sort((a, b) => b.eyeDepth - a.eyeDepth);
    let ns = 0;
    for (const p of this.order) {
      origin.place(p.n, p.e, p.d, this.v);
      const t = p.age / p.life, fadeIn = Math.min(1, p.age / 0.25);
      const a = p.tex === 2 ? 1 - Math.max(0, (t - 0.8) / 0.2) : p.alpha * fadeIn * (1 - t) ** 1.5;
      this.smoke.write(ns++, this.v.x, this.v.y, this.v.z, p.size, p.c0[0] + (p.c1[0] - p.c0[0]) * t, p.c0[1] + (p.c1[1] - p.c0[1]) * t, p.c0[2] + (p.c1[2] - p.c0[2]) * t, a, p.rot, p.tex);
    }
    this.smoke.commit(ns);
  }
}
