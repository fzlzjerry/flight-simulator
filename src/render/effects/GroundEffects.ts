/**
 * The ground war as seen (presentation only; the hits and kills are the headless GroundCombat's):
 *  - a bomb or missile bursting: a flash, the fireball rolling up and darkening, a column of dust and smoke that
 *    climbs, spreads and drifts off with the wind, clods and fragments thrown out and falling back, and the crater it
 *    leaves (≈ 0.85 W^⅓ m across a burst on the ground), all scaled by the charge (W, kg of TNT);
 *  - cannon rounds kicking up dust, sparks on steel;
 *  - a destroyed vehicle burning — flames at the hull and a black smoke column for minutes, a vehicle with
 *    ammunition aboard cooking off in sudden secondary blasts for the first half-minute; a building burning bigger;
 *  - the battery behind the front firing: a howitzer's muzzle blast and dust, a Grad's ripple of rockets climbing
 *    out on their smoke trails.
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
  tex: number; additive: boolean;
  /** m/s² down; drag per second; how much the wind carries it (0..1); rests on the ground (debris) */
  gravity: number; drag: number; wind: number; ground: number | null;
}
interface Wreck { target: GroundTarget; n: number; e: number; top: number; scale: number; since: number; smokeFor: number; nextSmoke: number; nextFire: number; cookOffs: number[] }
interface Crater { mesh: THREE.Mesh; n: number; e: number; d: number; born: number }

const MAX_ADD = 1600, MAX_SMOKE = 3200, MAX_CRATERS = 90, CRATER_S = 420;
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
    uniforms: { uMap: { value: map }, uSunColor: sky.uSunColor, uAmbientUp: sky.uAmbientUp, uSunDir: sky.uSunDir },
    transparent: true, depthWrite: false, blending: additive ? THREE.AdditiveBlending : THREE.NormalBlending,
    vertexShader: /* glsl */ `
      #include <common>
      #include <logdepthbuf_pars_vertex>
      attribute vec4 iPosSize;
      attribute vec4 iColor;
      attribute vec2 iRotTex;
      varying vec2 vUv;
      varying vec4 vColor;
      void main() {
        vec3 right = vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]);
        vec3 up = vec3(viewMatrix[0][1], viewMatrix[1][1], viewMatrix[2][1]);
        float c = cos(iRotTex.x), s = sin(iRotTex.x);
        vec2 p = vec2(c * position.x - s * position.y, s * position.x + c * position.y) * iPosSize.w;
        vec3 wp = iPosSize.xyz + right * p.x + up * p.y;
        wp.y -= (wp.x * wp.x + wp.z * wp.z) / (2.0 * 6371000.0);
        vUv = vec2((uv.x + iRotTex.y) / 3.0, uv.y);
        vColor = iColor;
        gl_Position = projectionMatrix * viewMatrix * vec4(wp, 1.0);
        #include <logdepthbuf_vertex>
      }`,
    fragmentShader: /* glsl */ `
      #include <common>
      #include <logdepthbuf_pars_fragment>
      uniform sampler2D uMap;
      uniform vec3 uSunColor;
      uniform vec3 uAmbientUp;
      uniform vec3 uSunDir;
      varying vec2 vUv;
      varying vec4 vColor;
      void main() {
        #include <logdepthbuf_fragment>
        vec4 t = texture2D(uMap, vUv);
        float a = t.a * vColor.a;
        if (a < 0.004) discard;
        ${additive
          ? 'gl_FragColor = vec4(vColor.rgb * a, 1.0);'
          : 'vec3 light = uSunColor * (0.45 + 0.55 * max(uSunDir.y, 0.0)) + uAmbientUp; gl_FragColor = vec4(vColor.rgb * light, a);'}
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
    this.posSize.needsUpdate = this.color.needsUpdate = this.rotTex.needsUpdate = true;
  }
}

export class GroundEffects {
  private readonly particles: Particle[] = [];
  private readonly wrecks = new Map<GroundTarget, Wreck>();
  private readonly craters: Crater[] = [];
  private readonly add: Batch;
  private readonly smoke: Batch;
  private readonly craterGeom = new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2);
  private readonly craterMat: THREE.MeshStandardMaterial;
  private readonly guns = new Map<GroundTarget, { next: number; ripple: number; rippleLeft: number }>();
  private lastEvent = 0;
  private time = 0;
  private readonly v = new THREE.Vector3();
  private readonly order: { p: Particle; d: number }[] = [];

  constructor(private readonly scene: THREE.Scene, sky: Record<string, THREE.IUniform>, private readonly chargeOf: (weapon: string) => number, private readonly groundAt: (n: number, e: number) => number) {
    const map = atlas();
    this.add = new Batch(MAX_ADD, particleMaterial(true, map, sky), 'ground-fx-fire');
    this.smoke = new Batch(MAX_SMOKE, particleMaterial(false, map, sky), 'ground-fx-smoke');
    this.craterMat = curved(new THREE.MeshStandardMaterial({ map: craterTexture(), transparent: true, depthWrite: false, roughness: 1, polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -3 }));
    scene.add(this.add.mesh, this.smoke.mesh);
  }

  clear(): void {
    this.particles.length = 0; this.wrecks.clear(); this.guns.clear(); this.lastEvent = 0;
    for (const c of this.craters) c.mesh.removeFromParent();
    this.craters.length = 0; this.add.commit(0); this.smoke.commit(0);
  }

  /** `dt` 0 freezes everything (a pause); `wind` north/east (m/s); `camN/E` for the battery's activity range */
  update(ground: GroundCombat, dt: number, origin: FloatingOrigin, wind: [number, number], camN: number, camE: number): void {
    this.time += dt;
    for (const ev of ground.events) {
      if (ev.id <= this.lastEvent) continue;
      this.lastEvent = ev.id;
      const [n, e, d] = ev.pos;
      if (ev.kind === 'detonation') this.explosion(n, e, d, this.chargeOf(ev.weapon), ev.target === null);
      else if (ev.kind === 'hit' && ev.bomb === null) this.bulletHit(n, e, d, ev.damage > 0);
      else if (ev.kind === 'destroyed' && ev.target !== null) {
        const t = ground.targets.find((x) => x.id === ev.target);
        if (t && !this.wrecks.has(t)) this.startWreck(t);
      }
    }
    if (dt > 0) {
      this.updateWrecks(dt);
      this.updateGuns(ground, dt, camN, camE);
      this.step(dt, wind);
    }
    this.draw(origin);
    // craters: placed each frame (floating origin), the oldest gone first
    for (let i = this.craters.length - 1; i >= 0; i--) {
      const c = this.craters[i];
      if (this.time - c.born > CRATER_S) { c.mesh.removeFromParent(); this.craters.splice(i, 1); continue; }
      origin.place(c.n, c.e, c.d, c.mesh.position);
    }
  }

  // ---------------------------------------------------------------- emitters
  private spawn(p: Partial<Particle> & Pick<Particle, 'n' | 'e' | 'd' | 'size' | 'life' | 'c0' | 'tex'>): void {
    if (this.particles.length > MAX_ADD + MAX_SMOKE) return;
    this.particles.push({
      vn: 0, ve: 0, vd: 0, grow: 0, age: 0, rot: rnd() * 6.28, spin: rr(-0.4, 0.4), c1: p.c0, alpha: 1, additive: false,
      gravity: 0, drag: 0.6, wind: 1, ground: null, ...p,
    });
  }

  /** a burst of `charge` kg TNT at (n, e, d); on the ground it digs a crater */
  private explosion(n: number, e: number, d: number, charge: number, onGround: boolean): void {
    const k = Math.cbrt(Math.max(charge, 0.5)), ground = this.groundAt(n, e);
    const surface = -d - ground < 2.5;
    // the flash and the fireball
    this.spawn({ n, e, d: d - 1, size: 3.2 * k, life: 0.12, c0: [14, 12, 9], alpha: 1, tex: 1, additive: true, drag: 0, wind: 0 });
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

  private crater(n: number, e: number, ground: number, radius: number): void {
    if (this.craters.length >= MAX_CRATERS) { const old = this.craters.shift()!; old.mesh.removeFromParent(); }
    const mesh = new THREE.Mesh(this.craterGeom, this.craterMat);
    mesh.scale.set(radius * 3.2, 1, radius * 3.2); mesh.rotation.y = rnd() * 6.28; mesh.receiveShadow = true; mesh.renderOrder = 1;
    this.scene.add(mesh);
    this.craters.push({ mesh, n, e, d: -ground - 0.06, born: this.time });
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
    this.wrecks.set(t, { target: t, n: t.pos.x, e: t.pos.y, top: -(t.pos.z - t.half.z), scale, since: this.time, smokeFor: big ? 420 : rr(180, 300), nextSmoke: this.time, nextFire: this.time, cookOffs: cook });
  }

  private updateWrecks(dt: number): void {
    void dt;
    for (const [t, w] of this.wrecks) {
      const age = this.time - w.since;
      if (age > w.smokeFor) { this.wrecks.delete(t); continue; }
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

  /** the battery's own fire: howitzers every few seconds, Grads in ripples (only when someone is near enough to see) */
  private updateGuns(ground: GroundCombat, dt: number, camN: number, camE: number): void {
    void dt;
    for (const t of ground.targets) {
      if ((t.kind !== 'spg' && t.kind !== 'mlrs') || t.destroyed || t.team === 0) continue;
      if (Math.hypot(t.pos.x - camN, t.pos.y - camE) > 30000) continue;
      let g = this.guns.get(t);
      if (!g) { g = { next: this.time + rr(1, 9), ripple: this.time + rr(5, 40), rippleLeft: 0 }; this.guns.set(t, g); }
      const fn = Math.cos(t.heading), fe = Math.sin(t.heading), top = -(t.pos.z - t.half.z);
      if (t.kind === 'spg' && this.time >= g.next) {
        g.next = this.time + rr(6, 12);
        const mn = t.pos.x + fn * 7.5, me = t.pos.y + fe * 7.5, md = -(top + 1.5);
        this.spawn({ n: mn, e: me, d: md, size: 6, life: 0.12, c0: [40, 30, 14], tex: 1, additive: true, drag: 0, wind: 0 });
        for (let i = 0; i < 14; i++) this.spawn({ n: mn, e: me, d: md, vn: fn * rr(10, 30) + rr(-4, 4), ve: fe * rr(10, 30) + rr(-4, 4), vd: -rr(0, 4), size: rr(2, 3.5), grow: 1.8, life: rr(4, 8), c0: [0.3, 0.28, 0.25], alpha: 0.7, tex: 0, drag: 1.6 });
        // the blast kicking up the dust in front of the muzzle
        for (let i = 0; i < 6; i++) this.spawn({ n: mn + fn * 3, e: me + fe * 3, d: -top + 0.5, vn: fn * rr(4, 12) + rr(-5, 5), ve: fe * rr(4, 12) + rr(-5, 5), vd: -rr(0.5, 2), size: rr(2, 3), grow: 1.2, life: rr(3, 5), c0: [0.36, 0.31, 0.25], alpha: 0.4, tex: 0, drag: 1.3 });
      }
      if (t.kind === 'mlrs') {
        if (g.rippleLeft === 0 && this.time >= g.ripple) { g.rippleLeft = 40; g.next = this.time; }
        if (g.rippleLeft > 0 && this.time >= g.next) {
          g.rippleLeft--; g.next = this.time + 0.5;
          if (g.rippleLeft === 0) g.ripple = this.time + rr(90, 150);
          const sn = t.pos.x - fn * 2, se = t.pos.y - fe * 2, sd = -(top + 0.5);
          // the rocket climbs out at 50° along the launcher's heading, its motor burning ~1.8 s, a smoke trail behind it
          const sp = 420, el = 0.87;
          this.spawn({ n: sn, e: se, d: sd, size: 3, life: 0.15, c0: [30, 22, 10], tex: 1, additive: true, drag: 0, wind: 0 });
          for (let k = 0; k < 18; k++) {
            const tt = k * 0.1, dist = sp * tt * 0.6;
            this.spawn({ n: sn + fn * dist * Math.cos(el), e: se + fe * dist * Math.cos(el), d: sd - dist * Math.sin(el), size: rr(1.2, 1.8), grow: 1.1, life: rr(6, 10), c0: [0.55, 0.53, 0.5], alpha: 0.5, tex: 0, drag: 0.3, wind: 1, age: -tt });
          }
          this.spawn({ n: sn, e: se, d: sd, vn: fn * sp * Math.cos(el), ve: fe * sp * Math.cos(el), vd: -sp * Math.sin(el), size: 1.6, life: 1.8, c0: [20, 12, 4], tex: 1, additive: true, drag: 0, wind: 0 });
        }
      }
    }
    for (const t of this.guns.keys()) if (t.destroyed || !ground.targets.includes(t)) this.guns.delete(t);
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

  private draw(origin: FloatingOrigin): void {
    let na = 0;
    this.order.length = 0;
    for (const p of this.particles) {
      if (p.age < 0) continue;
      origin.place(p.n, p.e, p.d, this.v);
      if (p.additive) {
        if (na >= MAX_ADD) continue;
        const t = p.age / p.life, a = p.alpha * (1 - t) * (1 - t);
        this.add.write(na++, this.v.x, this.v.y, this.v.z, p.size, p.c0[0] + (p.c1[0] - p.c0[0]) * t, p.c0[1] + (p.c1[1] - p.c0[1]) * t, p.c0[2] + (p.c1[2] - p.c0[2]) * t, a, p.rot, p.tex);
      } else this.order.push({ p, d: this.v.lengthSq() });
    }
    this.add.commit(na);
    // smoke back to front
    this.order.sort((a, b) => b.d - a.d);
    let ns = 0;
    for (const { p } of this.order) {
      if (ns >= MAX_SMOKE) break;
      origin.place(p.n, p.e, p.d, this.v);
      const t = p.age / p.life, fadeIn = Math.min(1, p.age / 0.25);
      const a = p.tex === 2 ? 1 - Math.max(0, (t - 0.8) / 0.2) : p.alpha * fadeIn * (1 - t) ** 1.5;
      this.smoke.write(ns++, this.v.x, this.v.y, this.v.z, p.size, p.c0[0] + (p.c1[0] - p.c0[0]) * t, p.c0[1] + (p.c1[1] - p.c0[1]) * t, p.c0[2] + (p.c1[2] - p.c0[2]) * t, a, p.rot, p.tex);
    }
    this.smoke.commit(ns);
  }
}
