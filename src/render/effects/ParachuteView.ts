/**
 * Ejected pilots (Battlespace.chutes): the seat with its pilot while it falls clear, then a round canopy (orange and white
 * gores, ~8 m across) with its lines and the pilot hanging below, swaying gently as it comes down.
 */
import * as THREE from 'three';
import type { Battlespace } from '../../sim/combat/Battlespace';
import type { Parachute } from '../../sim/combat/Parachute';
import type { FloatingOrigin } from '../FloatingOrigin';

const CANOPY_R = 4;
const LINE_L = 7;

export class ParachuteView {
  private readonly views = new Map<Parachute, { root: THREE.Group; seat: THREE.Group; canopy: THREE.Group; pilot: THREE.Group }>();
  private readonly materials = {
    orange: new THREE.MeshStandardMaterial({ color: 0xd8641c, roughness: 0.85, side: THREE.DoubleSide }),
    white: new THREE.MeshStandardMaterial({ color: 0xe8e6df, roughness: 0.85, side: THREE.DoubleSide }),
    suit: new THREE.MeshStandardMaterial({ color: 0x4d5a3c, roughness: 0.9 }),
    helmet: new THREE.MeshStandardMaterial({ color: 0xd9d6cc, roughness: 0.4 }),
    seat: new THREE.MeshStandardMaterial({ color: 0x2c2f33, roughness: 0.7 }),
    line: new THREE.LineBasicMaterial({ color: 0xdedbd2, transparent: true, opacity: 0.8 }),
  };
  prepare: (root: THREE.Object3D) => void = () => {};

  constructor(private readonly scene: THREE.Scene) {}

  update(world: Battlespace, origin: FloatingOrigin, time: number): void {
    for (const [chute, v] of this.views) if (!world.chutes.includes(chute)) { this.scene.remove(v.root); this.views.delete(chute); }
    for (const chute of world.chutes) {
      const v = this.views.get(chute) ?? this.build(chute);
      origin.place(chute.pos.x, chute.pos.y, chute.pos.z, v.root.position);
      const open = chute.open;
      v.seat.visible = open === 0;
      v.canopy.visible = v.pilot.visible = open > 0;
      if (open > 0) {
        // the canopy inflates from a streamer; collapsed on the ground
        const fill = chute.landed ? Math.max(0.15, 1 - chute.landedFor / 3) : 0.25 + 0.75 * open;
        v.canopy.scale.set(fill, chute.landed ? fill * 0.3 : 1, fill);
        v.canopy.position.y = chute.landed ? 0.5 : LINE_L;
        const sway = chute.landed ? 0 : 0.08 * Math.sin(time * 1.3 + chute.ownerId);
        v.root.rotation.set(sway, 0, 0.6 * sway);
        v.pilot.position.y = chute.landed ? 0.9 : 0;
        v.pilot.rotation.x = chute.landed ? -Math.PI / 2 : 0;
      } else {
        v.root.rotation.set(chute.age * 3.1, chute.age * 1.7, 0);
      }
    }
  }

  clear(): void {
    for (const v of this.views.values()) this.scene.remove(v.root);
    this.views.clear();
  }

  private build(chute: Parachute) {
    const m = this.materials, root = new THREE.Group();
    const pilot = this.pilotFigure();
    const seat = new THREE.Group();
    const seatBox = new THREE.Mesh(new THREE.BoxGeometry(0.6, 1.1, 0.6), m.seat);
    seatBox.position.set(0, 0.2, -0.2);
    seat.add(seatBox, this.pilotFigure());
    const canopy = new THREE.Group();
    // 16 gores, alternating orange and white
    for (let i = 0; i < 16; i++) {
      const gore = new THREE.Mesh(new THREE.SphereGeometry(CANOPY_R, 3, 8, (i / 16) * Math.PI * 2, Math.PI / 8, 0, Math.PI * 0.42), i % 2 ? m.white : m.orange);
      gore.scale.y = 0.62;
      canopy.add(gore);
    }
    const skirt = CANOPY_R * Math.sin(Math.PI * 0.42), skirtY = CANOPY_R * 0.62 * Math.cos(Math.PI * 0.42);
    const pts: number[] = [];
    for (let i = 0; i < 16; i++) { const a = (i / 16) * Math.PI * 2; pts.push(Math.cos(a) * skirt, skirtY, Math.sin(a) * skirt, 0, -LINE_L + 1.4, 0); }
    const lines = new THREE.LineSegments(new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(pts, 3)), m.line);
    canopy.add(lines);
    root.add(seat, canopy, pilot);
    this.prepare(root);
    this.scene.add(root);
    const v = { root, seat, canopy, pilot };
    this.views.set(chute, v);
    return v;
  }

  private pilotFigure(): THREE.Group {
    const m = this.materials, g = new THREE.Group();
    const body = new THREE.Mesh(new THREE.CapsuleGeometry(0.22, 0.9, 4, 8), m.suit);
    body.position.y = 0.6;
    const head = new THREE.Mesh(new THREE.SphereGeometry(0.16, 12, 8), m.helmet);
    head.position.y = 1.35;
    const legs = new THREE.Mesh(new THREE.CapsuleGeometry(0.12, 0.8, 4, 6), m.suit);
    legs.position.set(0, -0.15, 0.05);
    g.add(body, head, legs);
    return g;
  }
}
