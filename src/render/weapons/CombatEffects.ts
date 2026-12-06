/** Combat presentation only: interpolated projectiles, world-space smoke and event-driven explosions. */
import * as THREE from 'three';
import type { AircraftEntity, Battlespace, CombatEvent } from '../../sim/combat/Battlespace';
import type { Missile } from '../../sim/combat/Missile';
import type { Decoy } from '../../sim/combat/Countermeasures';
import type { DamageModule } from '../../sim/combat/Damage';
import { COMBAT } from '../../sim/combat/tuning';
import { Vec3 } from '../../sim/math/vec3';
import { Quat } from '../../sim/math/quat';
import { bodyQuatToThree } from '../frames';
import type { FloatingOrigin } from '../FloatingOrigin';
import { missileMesh } from './MissileMesh';
import { missileVisibility, type SmokeClass } from '../../sim/combat/missileVisibility';
import { BurstLightPool } from '../effects/GroundEffects';

const MAX_POINTS = 160;
class SmokeTrail {
  readonly mesh: THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>;
  private points: { pos: Vec3; time: number }[] = [];
  private readonly p = new THREE.Vector3();
  private readonly tangent = new THREE.Vector3();
  private readonly side = new THREE.Vector3();

  constructor(scene: THREE.Group, sky: Record<string, THREE.IUniform>, private readonly dark = false, private readonly smoke: SmokeClass = 'high') {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(MAX_POINTS * 6), 3).setUsage(THREE.DynamicDrawUsage));
    geo.setAttribute('aFade', new THREE.BufferAttribute(new Float32Array(MAX_POINTS * 2), 1).setUsage(THREE.DynamicDrawUsage));
    const uv = new Float32Array(MAX_POINTS * 4);
    const indices: number[] = [];
    for (let i = 0; i < MAX_POINTS; i++) {
      uv[i * 4 + 3] = 1;
      if (i < MAX_POINTS - 1) indices.push(i * 2, i * 2 + 1, i * 2 + 2, i * 2 + 1, i * 2 + 3, i * 2 + 2);
    }
    geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    geo.setIndex(indices);
    const mat = new THREE.ShaderMaterial({
      uniforms: { uColour: { value: new THREE.Color().setRGB(dark ? 0.035 : 0.78, dark ? 0.028 : 0.78, dark ? 0.025 : 0.74) },
        uSunColor: sky.uSunColor, uAmbientUp: sky.uAmbientUp },
      transparent: true, depthWrite: false, side: THREE.DoubleSide, forceSinglePass: true,
      vertexShader: `
        #include <common>
        #include <logdepthbuf_pars_vertex>
        attribute float aFade;
        varying float vFade;
        varying float vAcross;
        void main() {
          vFade = aFade; vAcross = uv.y;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
          #include <logdepthbuf_vertex>
        }`,
      fragmentShader: `
        #include <common>
        #include <logdepthbuf_pars_fragment>
        uniform vec3 uColour;
        uniform vec3 uSunColor;
        uniform vec3 uAmbientUp;
        varying float vFade;
        varying float vAcross;
        void main() {
          #include <logdepthbuf_fragment>
          float alpha = vFade * pow(max(0.0, 1.0 - abs(vAcross * 2.0 - 1.0)), 1.4);
          if (alpha < 0.003) discard;
          gl_FragColor = vec4(uColour * (uAmbientUp + 0.5 * uSunColor), alpha);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }`,
    });
    this.mesh = new THREE.Mesh(geo, mat);
    this.mesh.name = dark ? 'damage-smoke' : 'missile-trail';
    this.mesh.frustumCulled = false;
    this.mesh.visible = false;
    scene.add(this.mesh);
  }

  update(pos: Vec3 | null, time: number, origin: FloatingOrigin): boolean {
    const style = missileVisibility(this.smoke), lifetime = COMBAT.effects.trail_s * (this.dark ? 1 : style.lifetimeScale);
    const last = this.points.at(-1);
    if (pos && (!last || time - last.time >= 0.04)) {
      this.points.push({ pos: pos.clone(), time });
      if (this.points.length > MAX_POINTS) this.points.shift();
    }
    while (this.points.length && time - this.points[0].time > lifetime) this.points.shift();
    const points = this.points;
    this.mesh.visible = points.length > 1;
    if (!this.mesh.visible) return points.length > 0;
    const position = this.mesh.geometry.getAttribute('position') as THREE.BufferAttribute;
    const fade = this.mesh.geometry.getAttribute('aFade') as THREE.BufferAttribute;
    for (let i = 0; i < points.length; i++) {
      const { pos: p, time: born } = points[i];
      const age = time - born;
      origin.place(p.x, p.y, p.z - (this.dark ? age * 4 : 0), this.p);
      const a = points[Math.max(0, i - 1)].pos, b = points[Math.min(points.length - 1, i + 1)].pos;
      this.tangent.set(b.y - a.y, -(b.z - a.z), -(b.x - a.x));
      this.side.crossVectors(this.tangent, this.p).normalize();
      if (this.side.lengthSq() < 0.01) this.side.set(1, 0, 0);
      this.side.multiplyScalar((this.dark ? 1.5 : style.width) + age * (this.dark ? 4 : style.spread));
      position.setXYZ(i * 2, this.p.x - this.side.x, this.p.y - this.side.y, this.p.z - this.side.z);
      position.setXYZ(i * 2 + 1, this.p.x + this.side.x, this.p.y + this.side.y, this.p.z + this.side.z);
      const f = (this.dark ? 0.85 : style.opacity) * Math.pow(1 - age / lifetime, 1.5);
      fade.setX(i * 2, f); fade.setX(i * 2 + 1, f);
    }
    position.needsUpdate = fade.needsUpdate = true;
    this.mesh.geometry.setDrawRange(0, (points.length - 1) * 6);
    return true;
  }

  dispose(): void { this.mesh.removeFromParent(); this.mesh.geometry.dispose(); this.mesh.material.dispose(); }
}

interface MissileView { root: THREE.Object3D; glow: THREE.Sprite; trail: SmokeTrail; }
interface Explosion { event: CombatEvent; sprites: THREE.Sprite[]; }
interface DamageEmitter { entity: AircraftEntity; part: DamageModule; trail: SmokeTrail; flame: THREE.Sprite; }
interface Debris { mesh: THREE.Mesh; pos: Vec3; velocity: Vec3; quat: Quat; born: number; side: number; }

export class CombatEffects {
  private readonly group = new THREE.Group();
  private readonly lights = new BurstLightPool(this.group);
  private readonly lightPos = new THREE.Vector3();
  private readonly tracerPositions = new Float32Array(COMBAT.guns.maxShells * 6);
  private readonly tetherPositions = new Float32Array(COMBAT.countermeasures.max * 6);
  private readonly tracers = new THREE.LineSegments(new THREE.BufferGeometry(), new THREE.LineBasicMaterial({ color: 0xffd37a, transparent: true, opacity: 0.95, toneMapped: false }));
  private readonly tethers = new THREE.LineSegments(new THREE.BufferGeometry(), new THREE.LineBasicMaterial({ color: 0xb2b9bf, transparent: true, opacity: 0.5 }));
  private readonly muzzles = new Map<AircraftEntity, THREE.Sprite>();
  private readonly views = new Map<Missile, MissileView>();
  private readonly smoke = new Map<string, DamageEmitter>();
  private readonly decoys = new Map<Decoy, { sprite: THREE.Sprite; trail: SmokeTrail | null }>();
  private readonly brokenParts = new Set<string>();
  private readonly debris: Debris[] = [];
  private readonly debrisGeometry = new THREE.BoxGeometry(1, 1, 0.05);
  private readonly debrisMaterial = new THREE.MeshStandardMaterial({ color: 0x7f878a, roughness: 0.8 });
  private readonly explosions: Explosion[] = [];
  private lastEvent = 0;
  private readonly pos = new Vec3();
  private readonly quat = new Quat();
  private readonly glowTexture: THREE.CanvasTexture;

  constructor(scene: THREE.Scene, private readonly sky: Record<string, THREE.IUniform> = {
    uSunColor: { value: new THREE.Vector3(1, 1, 1) }, uAmbientUp: { value: new THREE.Vector3(0.5, 0.5, 0.5) },
  }) {
    this.group.name = 'combat-effects';
    scene.add(this.group);
    this.tracers.geometry.setAttribute('position', new THREE.BufferAttribute(this.tracerPositions, 3).setUsage(THREE.DynamicDrawUsage));
    this.tethers.geometry.setAttribute('position', new THREE.BufferAttribute(this.tetherPositions, 3).setUsage(THREE.DynamicDrawUsage));
    this.tracers.frustumCulled = this.tethers.frustumCulled = false;
    this.tracers.geometry.setDrawRange(0, 0); this.tethers.geometry.setDrawRange(0, 0);
    this.tracers.name = 'cannon-tracers'; this.tethers.name = 'decoy-tethers'; this.group.add(this.tracers, this.tethers);
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 64;
    const g = canvas.getContext('2d')!;
    const gradient = g.createRadialGradient(32, 32, 0, 32, 32, 32);
    gradient.addColorStop(0, '#ffffff'); gradient.addColorStop(0.15, '#fff5b8');
    gradient.addColorStop(0.4, '#ff961c'); gradient.addColorStop(1, 'rgba(170,32,0,0)');
    g.fillStyle = gradient; g.fillRect(0, 0, 64, 64);
    this.glowTexture = new THREE.CanvasTexture(canvas);
    this.glowTexture.colorSpace = THREE.SRGBColorSpace;
  }

  private glow(): THREE.Sprite {
    return new THREE.Sprite(new THREE.SpriteMaterial({ map: this.glowTexture, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, toneMapped: false }));
  }

  /** shown or hidden as a whole (the 3D replay draws its own missiles) */
  setVisible(on: boolean): void {
    this.group.visible = on;
  }

  setLocalLightsEnabled(on: boolean): void { this.lights.setEnabled(on); }

  update(world: Battlespace, alpha: number, origin: FloatingOrigin): void {
    const time = world.time;
    this.updateGuns(world, alpha, origin);
    for (const m of world.missiles) if (!this.views.has(m)) {
      const root = missileMesh(m.data);
      root.name = `missile:${m.id}`;
      const glow = this.glow();
      glow.position.x = -m.data.length_m / 2;
      glow.scale.setScalar(4);
      root.add(glow); this.group.add(root);
      this.views.set(m, { root, glow, trail: new SmokeTrail(this.group, this.sky, false, m.data.motor.smoke) });
    }
    for (const [m, v] of this.views) {
      const live = world.missiles.includes(m);
      v.root.visible = live;
      Vec3.lerp(m.prevPos, m.pos, alpha, this.pos);
      origin.place(this.pos.x, this.pos.y, this.pos.z, v.root.position);
      bodyQuatToThree(Quat.slerp(m.prevQuat, m.quat, alpha, this.quat), v.root.quaternion);
      v.glow.visible = m.motorOn;
      const remains = v.trail.update(live && m.motorOn ? this.pos : null, time, origin);
      if (!live && !remains) {
        v.root.removeFromParent(); v.glow.material.dispose(); v.trail.dispose(); this.views.delete(m);
      }
    }
    this.updateDamage(world, alpha, origin);
    this.updateDecoys(world, alpha, origin);
    for (const event of world.events) {
      if (event.id <= this.lastEvent) continue;
      this.lastEvent = event.id;
      // a store bursting on the ground is GroundEffects' (fireball, dust, crater)
      if ((event.kind !== 'detonation' && event.kind !== 'collision') || event.weaponKind === 'bomb' || time - event.time > COMBAT.effects.explosion_s) continue;
      const sprites = Array.from({ length: 4 }, () => { const s = this.glow(); this.group.add(s); return s; });
      this.explosions.push({ event, sprites });
    }
    this.lights.clear();
    for (let i = this.explosions.length - 1; i >= 0; i--) {
      const ex = this.explosions[i];
      const age = time - ex.event.time;
      if (age > COMBAT.effects.explosion_s) {
        for (const s of ex.sprites) { s.removeFromParent(); s.material.dispose(); }
        this.explosions.splice(i, 1); continue;
      }
      origin.place(...ex.event.pos, this.lightPos);
      this.lights.offer(this.lightPos, 300 * Math.max(0, 1 - age / 0.4) ** 2);
      ex.sprites.forEach((s, k) => {
        const a = k * 2.4 + ex.event.id;
        const [n, e, d] = ex.event.pos;
        origin.place(n + Math.cos(a) * age * 12, e + Math.sin(a) * age * 12, d - age * 8 + Math.sin(a * 3) * age * 8, s.position);
        s.scale.setScalar(Math.min(15, 3 + age * 18) * ex.event.strength);
        s.material.opacity = Math.max(0, 1 - age / COMBAT.effects.explosion_s) ** 2 * 0.55;
      });
    }
  }

  private updateDecoys(world: Battlespace, alpha: number, origin: FloatingOrigin): void {
    let tether = 0;
    const point = new THREE.Vector3();
    for (const d of world.decoys) if (d.kind === 'towed' && d.alive) {
      origin.place(d.owner.curr.pos.x, d.owner.curr.pos.y, d.owner.curr.pos.z, point); point.toArray(this.tetherPositions, tether); tether += 3;
      origin.place(d.pos.x, d.pos.y, d.pos.z, point); point.toArray(this.tetherPositions, tether); tether += 3;
    }
    this.tethers.geometry.setDrawRange(0, tether / 3); this.tethers.geometry.attributes.position.needsUpdate = true;
    for (const d of world.decoys) if (!this.decoys.has(d)) {
      const sprite = d.kind === 'flare' ? this.glow() : new THREE.Sprite(new THREE.SpriteMaterial({ color: 0xcdd7df, transparent: true, opacity: 0.3, depthWrite: false }));
      sprite.name = `decoy:${d.kind}`; this.group.add(sprite);
      this.decoys.set(d, { sprite, trail: d.kind === 'flare' ? new SmokeTrail(this.group, this.sky) : null });
    }
    for (const [d, v] of this.decoys) {
      const live = world.decoys.includes(d);
      Vec3.lerp(d.prevPos, d.pos, alpha, this.pos);
      origin.place(this.pos.x, this.pos.y, this.pos.z, v.sprite.position);
      v.sprite.visible = live;
      v.sprite.scale.setScalar(d.kind === 'flare' ? 1 + d.signal * 0.14 : 0.25);
      v.sprite.material.opacity = live ? Math.min(1, d.signal) : 0;
      const remains = v.trail?.update(live ? this.pos : null, world.time, origin) ?? false;
      if (!live && !remains) { v.sprite.removeFromParent(); v.sprite.material.dispose(); v.trail?.dispose(); this.decoys.delete(d); }
    }
  }

  private updateGuns(world: Battlespace, alpha: number, origin: FloatingOrigin): void {
    let offset = 0;
    const point = new THREE.Vector3();
    for (const shell of world.shells) if (shell.tracer) {
      Vec3.lerp(shell.prevPos, shell.pos, alpha, this.pos);
      origin.place(this.pos.x, this.pos.y, this.pos.z, point); point.toArray(this.tracerPositions, offset); offset += 3;
      this.pos.addScaled(shell.vel, -0.018);
      origin.place(this.pos.x, this.pos.y, this.pos.z, point); point.toArray(this.tracerPositions, offset); offset += 3;
    }
    this.tracers.geometry.setDrawRange(0, offset / 3); this.tracers.geometry.attributes.position.needsUpdate = true;
    for (const e of world.aircraft) if (e.ac.stores.gun) {
      let muzzle = this.muzzles.get(e);
      if (!muzzle) { muzzle = this.glow(); muzzle.name = 'cannon-flash'; this.muzzles.set(e, muzzle); this.group.add(muzzle); }
      muzzle.visible = e.gun.firing && e.alive;
      if (muzzle.visible) {
        Quat.slerp(e.prev.quat, e.curr.quat, alpha, this.quat).rotate(Vec3.sub(e.ac.stores.gun.pos, e.ac.massModel.cg), this.pos);
        this.pos.add(Vec3.lerp(e.prev.pos, e.curr.pos, alpha)); origin.place(this.pos.x, this.pos.y, this.pos.z, muzzle.position);
        muzzle.scale.setScalar(1.8 + Math.sin(world.time * 90) * 0.6);
      }
    }
    for (const [e, muzzle] of this.muzzles) if (!world.aircraft.includes(e)) { muzzle.removeFromParent(); muzzle.material.dispose(); this.muzzles.delete(e); }
  }

  private partPosition(e: AircraftEntity, part: DamageModule, alpha: number): Vec3 {
    const q = Quat.slerp(e.prev.quat, e.curr.quat, alpha, this.quat);
    q.rotate(Vec3.sub(part.pos, e.ac.massModel.cg), this.pos);
    return this.pos.add(Vec3.lerp(e.prev.pos, e.curr.pos, alpha));
  }

  private updateDamage(world: Battlespace, alpha: number, origin: FloatingOrigin): void {
    const time = world.time;
    for (const e of world.aircraft) for (const part of e.ac.damage.modules) {
      const key = `${e.id}:${part.id}`;
      if ((part.fire > 0 || (part.kind === 'engine' && part.health < 0.35)) && !this.smoke.has(key)) {
        const flame = this.glow(); flame.name = 'engine-fire'; this.group.add(flame);
        this.smoke.set(key, { entity: e, part, flame, trail: new SmokeTrail(this.group, this.sky, true) });
      }
      if (part.detached && !this.brokenParts.has(key)) {
        this.brokenParts.add(key);
        const mesh = new THREE.Mesh(this.debrisGeometry, this.debrisMaterial);
        mesh.name = 'wing-debris'; mesh.scale.set(part.half.x * 1.6, part.half.y * 1.8, 1);
        this.group.add(mesh);
        this.debris.push({ mesh, pos: this.partPosition(e, part, alpha).clone(), velocity: e.curr.quat.rotate(e.curr.vel), quat: e.curr.quat.clone(), born: time, side: part.pos.y < 0 ? -1 : 1 });
      }
    }
    for (const [key, v] of this.smoke) {
      const present = world.aircraft.includes(v.entity);
      const emitting = present && (v.part.fire > 0 || (v.part.kind === 'engine' && v.part.health < 0.35));
      const p = emitting ? this.partPosition(v.entity, v.part, alpha) : null;
      v.flame.visible = present && v.part.fire > 0;
      if (p) origin.place(p.x, p.y, p.z, v.flame.position);
      v.flame.scale.setScalar((1.5 + Math.sin(time * 31 + v.entity.id) * 0.2) * (0.5 + v.part.fire));
      const remains = v.trail.update(p, time, origin);
      if (!emitting && !remains) { v.flame.removeFromParent(); v.flame.material.dispose(); v.trail.dispose(); this.smoke.delete(key); }
    }
    for (let i = this.debris.length - 1; i >= 0; i--) {
      const d = this.debris[i], age = time - d.born;
      if (age > 10) { d.mesh.removeFromParent(); this.debris.splice(i, 1); continue; }
      const travel = (1 - Math.exp(-0.15 * age)) / 0.15;
      this.pos.copy(d.pos).addScaled(d.velocity, travel); this.pos.z += 4.9 * age * age;
      origin.place(this.pos.x, this.pos.y, this.pos.z, d.mesh.position);
      bodyQuatToThree(Quat.multiply(d.quat, Quat.fromEuler(age * 0.8 * d.side, age * 0.5, age * 1.8), this.quat), d.mesh.quaternion);
    }
  }

  clear(): void {
    this.lights.clear();
    for (const muzzle of this.muzzles.values()) { muzzle.removeFromParent(); muzzle.material.dispose(); }
    this.muzzles.clear(); this.tracers.geometry.setDrawRange(0, 0); this.tethers.geometry.setDrawRange(0, 0);
    for (const v of this.views.values()) { v.root.removeFromParent(); v.glow.material.dispose(); v.trail.dispose(); }
    for (const v of this.smoke.values()) { v.trail.dispose(); v.flame.removeFromParent(); v.flame.material.dispose(); }
    for (const v of this.decoys.values()) { v.sprite.removeFromParent(); v.sprite.material.dispose(); v.trail?.dispose(); }
    for (const d of this.debris) d.mesh.removeFromParent();
    for (const ex of this.explosions) for (const s of ex.sprites) { s.removeFromParent(); s.material.dispose(); }
    this.views.clear(); this.smoke.clear(); this.explosions.length = 0; this.lastEvent = 0;
    this.decoys.clear(); this.brokenParts.clear(); this.debris.length = 0;
  }
}
