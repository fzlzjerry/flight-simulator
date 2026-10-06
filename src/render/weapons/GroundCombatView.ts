import * as THREE from 'three';
import type { GroundCombat, GroundTarget, GameBomb } from '../../sim/combat/GroundCombat';
import { Vec3 } from '../../sim/math/vec3';
import { Quat } from '../../sim/math/quat';
import { bodyQuatToThree } from '../frames';
import type { FloatingOrigin } from '../FloatingOrigin';
import { bombMesh } from './BombMesh';
import { disposeObject } from '../dispose';
import { GROUND_FIRE } from '../../sim/combat/GroundFire';

/** Simple readable game props, with all hit state owned by the headless ground system. */
export class GroundCombatView {
  private readonly targets = new Map<GroundTarget, { root: THREE.Group; material: THREE.MeshStandardMaterial; flash: THREE.Mesh | null }>();
  private readonly bombs = new Map<GameBomb, THREE.Object3D>();
  private readonly position = new Vec3();
  private readonly direction = new Vec3();
  private readonly attitude = new Quat();
  private readonly tracerPositions = new Float32Array(GROUND_FIRE.maxProjectiles * 6);
  private readonly tracers: THREE.LineSegments;
  private readonly point = new THREE.Vector3();
  private readonly flashes = new Map<number, number>();
  private lastEvent = 0;

  constructor(private readonly scene: THREE.Scene) {
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(this.tracerPositions, 3).setUsage(THREE.DynamicDrawUsage));
    geometry.setDrawRange(0, 0);
    this.tracers = new THREE.LineSegments(geometry, new THREE.LineBasicMaterial({ color: 0xffb95c, toneMapped: false, transparent: true, opacity: 0.95 }));
    this.tracers.name = 'ground-fire-tracers'; this.tracers.frustumCulled = false; scene.add(this.tracers);
  }

  update(world: GroundCombat, alpha: number, origin: FloatingOrigin): void {
    for (const event of world.events) if (event.id > this.lastEvent) {
      this.lastEvent = event.id;
      if (event.kind === 'ground-fire') this.flashes.set(event.source, event.time);
    }
    for (const [target, view] of this.targets) if (!world.targets.includes(target)) {
      view.root.removeFromParent(); disposeObject(view.root); this.targets.delete(target);
    }
    for (const target of world.targets) {
      let view = this.targets.get(target);
      if (!view) { view = this.createTarget(target); this.targets.set(target, view); this.scene.add(view.root); }
      origin.place(target.pos.x, target.pos.y, target.pos.z, view.root.position);
      const destroyed = target.destroyed;
      view.root.scale.y = destroyed ? 0.2 : 1;
      // Collapse toward the terrain instead of leaving the ruins floating at the former centre height.
      if (destroyed) view.root.position.y -= target.half.z * 0.8;
      view.material.color.setHex(destroyed ? 0x282b29 : target.kind === 'vehicle' || target.kind === 'aaa' ? 0x59614b : 0x828078);
      if (view.flash) view.flash.visible = !destroyed && world.time - (this.flashes.get(target.id) ?? -Infinity) < 0.09;
      view.root.userData.destroyed = destroyed;
    }
    for (const [bomb, mesh] of this.bombs) if (!world.bombs.includes(bomb)) {
      mesh.removeFromParent(); disposeObject(mesh); this.bombs.delete(bomb);
    }
    for (const bomb of world.bombs) {
      let mesh = this.bombs.get(bomb);
      if (!mesh) { mesh = bombMesh(bomb.data); this.bombs.set(bomb, mesh); this.scene.add(mesh); }
      Vec3.lerp(bomb.prevPos, bomb.pos, alpha, this.position);
      origin.place(this.position.x, this.position.y, this.position.z, mesh.position);
      this.direction.copy(bomb.vel).normalize();
      if (this.direction.lengthSq() < 1e-8) this.direction.set(1, 0, 0);
      Quat.fromTo(new Vec3(1, 0, 0), this.direction, this.attitude);
      bodyQuatToThree(this.attitude, mesh.quaternion);
    }
    const attribute = this.tracers.geometry.getAttribute('position') as THREE.BufferAttribute;
    const count = Math.min(world.projectiles.length, GROUND_FIRE.maxProjectiles);
    for (let i = 0; i < count; i++) {
      const projectile = world.projectiles[i];
      Vec3.lerp(projectile.prevPos, projectile.pos, alpha, this.position);
      origin.place(this.position.x, this.position.y, this.position.z, this.point);
      attribute.setXYZ(i * 2, this.point.x, this.point.y, this.point.z);
      this.position.addScaled(projectile.vel, -0.055);
      origin.place(this.position.x, this.position.y, this.position.z, this.point);
      attribute.setXYZ(i * 2 + 1, this.point.x, this.point.y, this.point.z);
    }
    attribute.needsUpdate = true; this.tracers.geometry.setDrawRange(0, count * 2);
  }

  clear(): void {
    for (const view of this.targets.values()) { view.root.removeFromParent(); disposeObject(view.root); }
    for (const mesh of this.bombs.values()) { mesh.removeFromParent(); disposeObject(mesh); }
    this.targets.clear(); this.bombs.clear();
    this.tracers.geometry.setDrawRange(0, 0); this.flashes.clear(); this.lastEvent = 0;
  }

  private createTarget(target: GroundTarget): { root: THREE.Group; material: THREE.MeshStandardMaterial; flash: THREE.Mesh | null } {
    const root = new THREE.Group(); root.name = `ground-target:${target.id}:${target.name}`;
    const material = new THREE.MeshStandardMaterial({ color: 0x828078, roughness: 0.9, metalness: 0.05 });
    const trim = new THREE.MeshStandardMaterial({ color: 0x343b3a, roughness: 0.85 });
    const W = target.half.y * 2, H = target.half.z * 2, D = target.half.x * 2;
    let flash: THREE.Mesh | null = null;
    const box = (w: number, h: number, d: number, x: number, y: number, z: number, mat = material) => {
      const mesh = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);
      mesh.position.set(x, y, z); mesh.castShadow = mesh.receiveShadow = true; root.add(mesh); return mesh;
    };
    if (target.kind === 'vehicle' || target.kind === 'aaa') {
      box(W, H * 0.6, D * 0.67, 0, H * 0.05, D * 0.13);
      box(W, H * 0.75, D * 0.3, 0, H * 0.1, -D * 0.34);
      box(W * 1.04, H * 0.25, D * 0.8, 0, -H * 0.32, 0, trim);
      box(W * 0.82, H * 0.22, 0.08, 0, H * 0.26, -D * 0.495, trim);
      if (target.kind === 'aaa') {
        const turret = new THREE.Mesh(new THREE.CylinderGeometry(W * 0.27, W * 0.32, H * 0.25, 12), material);
        turret.position.set(0, H * 0.4, D * 0.12); root.add(turret);
        for (const side of [-1, 1]) {
          const barrel = box(W * 0.075, H * 0.055, D * 0.4, side * W * 0.13, H * 0.48, -D * 0.1, trim);
          barrel.rotation.x = -0.45;
        }
        root.rotation.y = -target.heading;
        flash = new THREE.Mesh(new THREE.SphereGeometry(0.65, 8, 6), new THREE.MeshBasicMaterial({ color: 0xffbd61, transparent: true, opacity: 0.8, toneMapped: false, depthWrite: false }));
        flash.name = 'ground-gun-flash'; flash.position.set(0, target.half.z + 0.5, 0); flash.visible = false; root.add(flash);
      }
    } else {
      box(W, H * 0.85, D, 0, -H * 0.075, 0);
      box(W * 1.05, H * 0.15, D * 1.04, 0, H * 0.425, 0, trim);
      // Loading doors and a bright range marking make the small distant structure readable.
      box(W * 0.3, H * 0.6, 0.08, -W * 0.22, -H * 0.16, -D * 0.502, trim);
      box(W * 0.3, H * 0.6, 0.08, W * 0.22, -H * 0.16, -D * 0.502, trim);
      const paint = new THREE.MeshStandardMaterial({ color: 0xe6bd52, roughness: 0.9 });
      box(W * 0.05, 0.08, D * 0.8, 0, H * 0.506, 0, paint);
      box(W * 0.7, 0.08, D * 0.035, 0, H * 0.507, 0, paint);
    }
    return { root, material, flash };
  }
}
