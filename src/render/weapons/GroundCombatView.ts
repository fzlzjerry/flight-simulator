import * as THREE from 'three';
import { isShip, type GroundCombat, type GroundTarget, type GameBomb, type JettisonDebris, type GroundTargetKind } from '../../sim/combat/GroundCombat';
import { Vec3 } from '../../sim/math/vec3';
import { Quat } from '../../sim/math/quat';
import { bodyQuatToThree } from '../frames';
import type { FloatingOrigin } from '../FloatingOrigin';
import { bombMesh } from './BombMesh';
import { equipmentMesh, missileMesh, rackMesh } from './MissileMesh';
import { disposeObject } from '../dispose';
import { GROUND_FIRE } from '../../sim/combat/GroundFire';
import { node, ownMaterials, privateModel, privateModelMissing } from '../privateModels';

/** the personal-use model drawn for each kind (absent: the procedural stand-in below); a tank by its variant */
const GROUND_MODELS: Partial<Record<GroundTargetKind, string>> = {
  'sam-radar': 'sam-buk-radar', 'sam-telar': 'sam-buk-telar', 'sam-launcher': 'sam-buk-telar', 'sam-tor': 'sam-tor',
  'sam-s400-tel': 'sam-s400-tel', 'sam-s400-radar': 'sam-s400-radar', 'sam-s300-tel': 'sam-s300-tel',
  'sam-patriot-tel': 'sam-patriot-tel', 'sam-nebo': 'sam-nebo-vhf', 'sam-pantsir': 'sam-pantsir', 'sam-manpads': 'sam-manpads',
  'ship-ddg-us': 'ship-arleigh-burke', 'ship-ddg-cn': 'ship-type055', 'ship-ffg-ru': 'ship-gorshkov',
  aaa: 'aaa-shilka', vehicle: 'truck-ural', warehouse: 'warehouse', tank: 'tank-t72b3', ifv: 'ifv-bmp2', apc: 'apc-btr82a',
  spg: 'spg-2s19', mlrs: 'mlrs-bm21', 'aaa-gun': 'aaa-zu23', 'truck-armoured': 'truck-typhoon',
};
const modelOf = (t: GroundTarget): string | undefined => (t.kind === 'tank' && t.variant ? `tank-${t.variant}` : GROUND_MODELS[t.kind]);
interface TargetView {
  root: THREE.Group; material: THREE.MeshStandardMaterial; flash: THREE.Mesh | null; turret?: THREE.Object3D; antenna?: THREE.Object3D; rounds?: THREE.Object3D[];
  /** the model swapped in for the procedural props, and its own materials (darkened when destroyed) */
  model?: THREE.Object3D; modelMaterials?: THREE.MeshStandardMaterial[]; wrecked?: boolean;
  /** field fortifications round it (sandbags, HESCO), standing whatever happens to it; built once the kit has loaded */
  decor?: THREE.Group | null;
}

/** the kit's sandbags are a pale cream: weathered down to a dusty khaki (once: their material is shared) */
export function sandbagTint(o: THREE.Object3D): void {
  o.traverse((x) => {
    const m = (x as THREE.Mesh).material as THREE.MeshStandardMaterial | undefined;
    if (m && !Array.isArray(m) && m.color && !m.userData.tinted) { m.color.multiplyScalar(0.62); m.userData.tinted = true; }
  });
}

/** the fortifications a position gets: [model, along, across, turn] in the target's frame (forward = −z) */
function fortifications(kind: GroundTargetKind): [string, number, number, number][] {
  if (kind === 'aaa-gun') {
    // a gun pit: a ring of sandbag walls, two courses high (the second course is raised in place)
    const out: [string, number, number, number][] = [];
    for (let k = 0; k < 10; k++) { const a = (k / 10) * Math.PI * 2; out.push(['kit-sandbags', Math.cos(a) * 3.8, Math.sin(a) * 3.8, -a]); }
    return out;
  }
  if (kind === 'bunker') {
    // a HESCO wall across the front and down one side
    const out: [string, number, number, number][] = [];
    for (let k = -4; k <= 4; k++) out.push(['kit-hesco', -8, k * 1.8, 0]);
    for (let k = 0; k < 4; k++) out.push(['kit-hesco', -6 + k * 1.8, 8.5, Math.PI / 2]);
    return out;
  }
  if (kind === 'spg') return [['kit-hesco', -6, -2.2, 0], ['kit-hesco', -6, 0, 0], ['kit-hesco', -6, 2.2, 0], ['kit-crate', 3, 4, 0.3], ['kit-crate', 4.3, 4.2, 0.1]];
  return [];
}

/**
 * Ground targets: the real vehicles and buildings (personal-use models, see privateModels) once loaded, else simple
 * readable props; all hit state is owned by the headless ground system.
 */
export class GroundCombatView {
  private readonly targets = new Map<GroundTarget, TargetView>();
  private readonly bombs = new Map<GameBomb, THREE.Object3D>();
  private readonly debris = new Map<JettisonDebris, THREE.Object3D>();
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
      view.root.removeFromParent(); disposeObject(view.root); view.decor?.removeFromParent(); this.targets.delete(target);
    }
    for (const target of world.targets) {
      let view = this.targets.get(target);
      if (!view) { view = this.createTarget(target); this.targets.set(target, view); this.scene.add(view.root); }
      const ship = isShip(target);
      origin.place(target.pos.x, target.pos.y, ship ? target.pos.z + target.half.z : target.pos.z, view.root.position);
      const destroyed = target.destroyed;
      if (!view.model) this.useModel(target, view);
      if (view.model) {
        // a burnt-out hulk a little down at one corner; a building's roof fallen in; a sunk warship lists & settles
        view.root.rotation.order = 'YXZ';
        view.root.rotation.set(0, -target.heading, 0);
        if (ship) {
          const wavePitch = Math.sin(world.time * 0.55 + target.id) * 0.012;
          const waveRoll = Math.sin(world.time * 0.42 + target.id * 1.7) * 0.022;
          view.root.rotation.x = wavePitch + (destroyed ? target.sinking * 0.14 : 0);
          view.root.rotation.z = waveRoll + (destroyed ? target.sinking * 0.38 : 0);
          if (destroyed) view.root.position.y -= target.sinking * 18;
          view.root.scale.y = 1;
        } else if (destroyed) {
          if (target.kind === 'warehouse') view.root.scale.y = 0.35; else { view.root.rotation.z = 0.06; view.root.position.y -= 0.35; }
        } else view.root.scale.y = 1;
        if (destroyed !== view.wrecked) {
          view.wrecked = destroyed;
          for (const m of view.modelMaterials ?? []) m.color.setHex(m.userData.baseColor as number).multiplyScalar(destroyed ? 0.16 : 1);
        }
      } else {
        if (ship) {
          view.root.rotation.order = 'YXZ';
          view.root.rotation.set(destroyed ? target.sinking * 0.14 : 0, -target.heading, destroyed ? target.sinking * 0.38 : 0);
          if (destroyed) view.root.position.y -= target.sinking * 18;
          view.material.color.setHex(destroyed ? 0x26292c : 0x6f7780);
        } else {
          view.root.scale.y = destroyed ? 0.2 : 1;
          // Collapse toward the terrain instead of leaving the ruins floating at the former centre height.
          if (destroyed) view.root.position.y -= target.half.z * 0.8;
          view.material.color.setHex(destroyed ? 0x282b29 : target.armour !== 'structure' && target.armour !== 'hardened' ? 0x59614b : 0x828078);
        }
      }
      // SAM vehicles: the turret on the track, the search antenna turning, the rounds still on the rails
      if (view.turret) view.turret.rotation.y = -(target.aim - target.heading);
      if (view.antenna) view.antenna.rotation.y = -target.spin;
      view.rounds?.forEach((r, i) => { r.visible = !destroyed && i < target.rounds; });
      if (view.flash) view.flash.visible = !destroyed && world.time - (this.flashes.get(target.id) ?? -Infinity) < 0.09;
      view.root.userData.destroyed = destroyed;
      this.updateDecor(target, view, origin);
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
    for (const [d, mesh] of this.debris) if (!world.debris.includes(d)) {
      mesh.removeFromParent(); disposeObject(mesh); this.debris.delete(d);
    }
    for (const d of world.debris) {
      let mesh = this.debris.get(d);
      if (!mesh) {
        mesh = d.store?.kind === 'missile' ? missileMesh(d.store)
          : d.store?.kind === 'bomb' ? bombMesh(d.store)
          : d.store?.kind === 'equipment' ? equipmentMesh(d.store)
          : rackMesh(d.rackId ?? 'ter');
        this.debris.set(d, mesh); this.scene.add(mesh);
      }
      Vec3.lerp(d.prevPos, d.pos, alpha, this.position);
      origin.place(this.position.x, this.position.y, this.position.z, mesh.position);
      Quat.slerp(d.prevQuat, d.quat, alpha, this.attitude);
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
    for (const view of this.targets.values()) { view.root.removeFromParent(); disposeObject(view.root); view.decor?.removeFromParent(); }
    for (const mesh of this.bombs.values()) { mesh.removeFromParent(); disposeObject(mesh); }
    for (const mesh of this.debris.values()) { mesh.removeFromParent(); disposeObject(mesh); }
    this.targets.clear(); this.bombs.clear(); this.debris.clear();
    this.tracers.geometry.setDrawRange(0, 0); this.flashes.clear(); this.lastEvent = 0;
  }

  /** build the position's fortifications once their models have loaded (none without them), and place them */
  private updateDecor(target: GroundTarget, view: TargetView, origin: FloatingOrigin): void {
    if (view.decor === undefined) {
      const parts = fortifications(target.kind);
      if (!parts.length) { view.decor = null; return; }
      if (parts.some(([m]) => !privateModelMissing(m) && !privateModel(m))) return; // still loading
      const g = new THREE.Group(); g.name = `fortifications:${target.id}`;
      for (const [m, along, across, turn] of parts) {
        const o = privateModel(m);
        if (!o) continue;
        o.position.set(across, 0, -along); o.rotation.y = turn; g.add(o);
        if (m === 'kit-sandbags') { const top = o.clone(); top.position.y = 0.45; top.rotation.y = turn + 0.15; g.add(top); }
        sandbagTint(o);
      }
      g.rotation.y = -target.heading;
      this.scene.add(g); view.decor = g;
    }
    if (view.decor) {
      origin.place(target.pos.x, target.pos.y, target.pos.z + target.half.z, view.decor.position);
    }
  }

  /** the target's model, when it has loaded: it replaces the procedural props and takes over turret, antenna, rounds */
  private useModel(target: GroundTarget, view: TargetView): void {
    const name = modelOf(target);
    if (!name || privateModelMissing(name)) return;
    const model = privateModel(name);
    if (!model) return;
    for (const c of [...view.root.children]) if (c !== view.flash) { view.root.remove(c); disposeObject(c); }
    // Ships have y = 0 at their waterline; land models stand on y = 0 while target.pos is box centre
    model.position.y = isShip(target) ? 0 : -target.half.z;
    view.root.add(model); view.root.scale.set(1, 1, 1);
    view.model = model; view.modelMaterials = ownMaterials(model); view.wrecked = false;
    view.turret = node(model, 'turret') ?? undefined;
    view.antenna = node(model, 'antenna') ?? undefined;
    const rounds: THREE.Object3D[] = [];
    for (let i = 0; ; i++) { const m = node(model, `missile_${i}`); if (!m) break; rounds.push(m); }
    view.rounds = rounds.length ? rounds : undefined;
  }

  private createTarget(target: GroundTarget): TargetView {
    const root = new THREE.Group(); root.name = `ground-target:${target.id}:${target.name}`;
    const material = new THREE.MeshStandardMaterial({ color: 0x828078, roughness: 0.9, metalness: 0.05 });
    const trim = new THREE.MeshStandardMaterial({ color: 0x343b3a, roughness: 0.85 });
    const W = target.half.y * 2, H = target.half.z * 2, D = target.half.x * 2;
    let flash: THREE.Mesh | null = null;
    const box = (w: number, h: number, d: number, x: number, y: number, z: number, mat = material) => {
      const mesh = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);
      mesh.position.set(x, y, z); mesh.castShadow = mesh.receiveShadow = true; root.add(mesh); return mesh;
    };
    if (target.kind.startsWith('sam-')) return this.createSam(target, root, material, trim, box);
    if (target.kind === 'bunker') return this.createBunker(target, root, material, trim, box);
    const tracked = target.kind === 'tank' || target.kind === 'ifv' || target.kind === 'spg';
    if (tracked || target.kind === 'apc') {
      // a hull on its running gear (tracks, or the BTR's eight wheels), a turret, the gun
      box(W, H * 0.32, D, 0, -H * 0.34, 0, trim);
      box(W * 0.94, H * 0.4, D * 0.98, 0, -H * 0.02, 0);
      const turretW = target.kind === 'spg' ? 0.8 : target.kind === 'tank' ? 0.62 : 0.45;
      box(W * turretW, H * (target.kind === 'spg' ? 0.55 : 0.3), D * (target.kind === 'spg' ? 0.45 : 0.32), 0, H * (target.kind === 'spg' ? 0.45 : 0.32), D * 0.05);
      const gun = target.kind === 'tank' ? D * 0.75 : target.kind === 'spg' ? D * 1.0 : D * 0.35;
      box(0.16, 0.16, gun, 0, H * 0.36, -gun / 2 - D * 0.1, trim);
      root.rotation.y = -target.heading;
      return { root, material, flash };
    }
    if (target.kind === 'aaa-gun') {
      box(W * 0.5, H * 0.3, D * 0.5, 0, -H * 0.35, 0, trim);
      for (const s of [-1, 1]) box(W * 0.06, H * 0.08, D * 0.95, s * W * 0.08, H * 0.1, -D * 0.2, trim).rotation.x = -0.5;
      root.rotation.y = -target.heading;
      flash = new THREE.Mesh(new THREE.SphereGeometry(0.5, 8, 6), new THREE.MeshBasicMaterial({ color: 0xffbd61, transparent: true, opacity: 0.8, toneMapped: false, depthWrite: false }));
      flash.name = 'ground-gun-flash'; flash.position.set(0, target.half.z + 0.6, -D * 0.5); flash.visible = false; root.add(flash);
      return { root, material, flash };
    }
    if (target.kind === 'mlrs' || target.kind === 'truck-armoured') {
      box(W, H * 0.25, D, 0, -H * 0.38, 0, trim);
      box(W, H * 0.55, D * 0.28, 0, -H * 0.02, -D * 0.36);
      if (target.kind === 'mlrs') box(W * 0.9, H * 0.35, D * 0.45, 0, H * 0.1, D * 0.2, trim).rotation.x = 0.25;
      else box(W, H * 0.6, D * 0.62, 0, 0, D * 0.18);
      root.rotation.y = -target.heading;
      return { root, material, flash };
    }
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

  /** A command bunker: a low concrete block with a chamfered roof and firing slits, banked with earth and sandbags. */
  private createBunker(target: GroundTarget, root: THREE.Group, material: THREE.MeshStandardMaterial, trim: THREE.MeshStandardMaterial,
    box: (w: number, h: number, d: number, x: number, y: number, z: number, mat?: THREE.MeshStandardMaterial) => THREE.Mesh) {
    const W = target.half.y * 2, H = target.half.z * 2, D = target.half.x * 2;
    const earth = new THREE.MeshStandardMaterial({ color: 0x5b6038, roughness: 1 });
    const concrete = new THREE.MeshStandardMaterial({ color: 0x8c8a82, roughness: 0.95 });
    // the earth bank all round, sloping (a squat frustum), then the roof slab and its chamfer
    const bank = new THREE.Mesh(new THREE.CylinderGeometry(Math.hypot(W, D) * 0.42, Math.hypot(W, D) * 0.62, H * 0.7, 4, 1), earth);
    bank.rotation.y = Math.PI / 4; bank.scale.set(W / D, 1, 1); bank.position.y = -H * 0.15; bank.castShadow = bank.receiveShadow = true; root.add(bank);
    box(W * 0.8, H * 0.35, D * 0.8, 0, H * 0.3, 0, concrete);
    box(W * 0.6, H * 0.12, D * 0.6, 0, H * 0.52, 0, concrete);
    // the firing slits on the front, a periscope and an antenna mast
    for (const x of [-0.25, 0, 0.25]) box(W * 0.14, H * 0.07, 0.1, x * W, H * 0.33, -D * 0.405, trim);
    box(0.25, 0.6, 0.25, W * 0.2, H * 0.8, D * 0.1, trim);
    box(0.06, 4, 0.06, -W * 0.3, H * 0.6 + 2, D * 0.25, trim);
    root.rotation.y = -target.heading;
    void material;
    return { root, material: concrete, flash: null };
  }

  /** A tracked SAM vehicle: hull, and by role a turning search antenna, a turret with its tracking dish and rails. */
  private createSam(target: GroundTarget, root: THREE.Group, material: THREE.MeshStandardMaterial, trim: THREE.MeshStandardMaterial,
    box: (w: number, h: number, d: number, x: number, y: number, z: number, mat?: THREE.MeshStandardMaterial) => THREE.Mesh) {
    const W = target.half.y * 2, H = target.half.z * 2, D = target.half.x * 2;
    // tracked hull: the road wheels and tracks dark, the deck the vehicle colour
    box(W, H * 0.3, D, 0, -H * 0.35, 0, trim);
    box(W * 0.9, H * 0.28, D * 0.96, 0, -H * 0.06, 0);
    root.rotation.y = -target.heading;
    const out: { root: THREE.Group; material: THREE.MeshStandardMaterial; flash: null; turret?: THREE.Object3D; antenna?: THREE.Object3D; rounds?: THREE.Object3D[] } = { root, material, flash: null };
    const white = new THREE.MeshStandardMaterial({ color: 0xd9dcd2, roughness: 0.6 });
    const missile = (len: number, r: number) => {
      const g = new THREE.Group();
      const body = new THREE.Mesh(new THREE.CylinderGeometry(r, r, len, 10), white);
      const nose = new THREE.Mesh(new THREE.ConeGeometry(r, len * 0.12, 10), white);
      nose.position.y = len * 0.56; g.add(body, nose); return g;
    };
    if (target.kind === 'sam-radar' || target.kind === 'sam-tor') {
      const mast = new THREE.Group(); mast.position.set(0, H * 0.25, target.kind === 'sam-tor' ? D * 0.2 : 0);
      const antenna = new THREE.Group();
      const panel = new THREE.Mesh(new THREE.BoxGeometry(W * (target.kind === 'sam-tor' ? 0.8 : 1.4), H * 0.55, 0.25), trim);
      panel.position.set(0, H * 0.45, 0); panel.rotation.x = -0.25; panel.castShadow = true;
      const post = new THREE.Mesh(new THREE.CylinderGeometry(0.18, 0.25, H * 0.5, 8), trim); post.position.y = H * 0.2;
      antenna.add(post, panel); mast.add(antenna); root.add(mast); out.antenna = antenna;
    }
    if (target.kind === 'sam-telar' || target.kind === 'sam-launcher' || target.kind === 'sam-tor') {
      const turret = new THREE.Group(); turret.position.set(0, H * 0.1, target.kind === 'sam-tor' ? -D * 0.15 : -D * 0.1); root.add(turret); out.turret = turret;
      const tor = target.kind === 'sam-tor';
      const base = new THREE.Mesh(new THREE.BoxGeometry(W * 0.8, H * (tor ? 0.55 : 0.2), D * (tor ? 0.45 : 0.55)), material); base.position.y = H * (tor ? 0.3 : 0.12); base.castShadow = true; turret.add(base);
      if (target.kind === 'sam-telar' || tor) {
        const dish = new THREE.Mesh(new THREE.CylinderGeometry(W * 0.22, W * 0.22, 0.18, 16), trim);
        dish.rotation.x = Math.PI / 2; dish.position.set(0, H * (tor ? 0.45 : 0.45), -D * 0.3); turret.add(dish);
      }
      out.rounds = [];
      const n = tor ? 8 : 4;
      for (let i = 0; i < n; i++) {
        const m = missile(tor ? 2.9 : 5.55, tor ? 0.12 : 0.2);
        // inclined rails, two by two (a vertical-launch box of eight for the SA-15)
        if (tor) { m.position.set((i % 4 - 1.5) * W * 0.14, H * 0.55, (Math.floor(i / 4) - 0.5) * D * 0.12); }
        else { m.rotation.x = -(Math.PI / 2 - 0.55); m.position.set((i % 2 - 0.5) * W * 0.42, H * 0.45 + Math.floor(i / 2) * 0.45, D * 0.05); }
        turret.add(m); out.rounds.push(m);
      }
    }
    return out;
  }
}
