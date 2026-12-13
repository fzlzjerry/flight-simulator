import * as THREE from 'three';
import type { AircraftData } from '../../sim/data/schema';
import type { LandingGear } from '../../sim/gear/LandingGear';

interface WheelMount {
  index: number;
  rotor: THREE.Group;
  leg: THREE.Object3D;
  rest: THREE.Vector3;
  up: THREE.Vector3 | null;
}

export class WheelRig {
  private readonly mounts: WheelMount[] = [];

  constructor(units: AircraftData['gear']['units'], parts: readonly { pivot: THREE.Object3D; drive: string }[]) {
    const centers = units.map(u => new THREE.Vector3(...u.attach_m).add(new THREE.Vector3(0, 0, u.length_m - u.tireRadius_m)));
    const legs = new Set(parts.filter(p => p.drive === 'gear').map(p => p.pivot));
    for (const leg of legs) {
      if (!leg.parent || legs.has(leg.parent)) continue;
      leg.updateWorldMatrix(true, true);
      const pieces: { object: THREE.Object3D; center: THREE.Vector3; radius: number }[] = [];
      leg.traverse(object => {
        if (object.name.startsWith('pivot:') || !/wheel|tire|tyre|hubs?$/i.test(object.name)) return;
        if (pieces.some(p => p.object === object.parent)) return;
        const box = new THREE.Box3().setFromObject(object, true);
        const size = box.getSize(new THREE.Vector3());
        if (size.x > 0 && Math.abs(size.x - size.z) < size.x * 0.15)
          pieces.push({ object, center: box.getCenter(new THREE.Vector3()), radius: size.z / 2 });
      });
      if (!pieces.length) continue;
      const tire = pieces.reduce((a, b) => a.radius > b.radius ? a : b);
      const index = centers.findIndex((p, i) => p.distanceTo(tire.center) < units[i].tireRadius_m
        && Math.abs(units[i].tireRadius_m - tire.radius) < units[i].tireRadius_m * 0.25);
      if (index < 0) continue;
      const unit = units[index], parent = tire.object.parent!;
      const axle = new THREE.Group(), rotor = new THREE.Group();
      axle.position.copy(tire.center);
      rotor.name = `rolling:${unit.id}`;
      axle.add(rotor);
      parent.attach(axle);
      for (const piece of pieces) {
        if (piece.object.parent === parent && piece.center.distanceTo(tire.center) < tire.radius * 0.15) rotor.attach(piece.object);
      }
      const hasStroke = parts.some(p => p.drive === `gearCompression:${unit.id}`);
      const up = hasStroke ? null : new THREE.Vector3(0, 0, -1).transformDirection(leg.parent.matrixWorld.clone().invert());
      this.mounts.push({ index, rotor, leg, rest: leg.position.clone(), up });
    }
  }

  update(gear: LandingGear): void {
    for (const { index, rotor, leg, rest, up } of this.mounts) {
      const wheel = gear.wheels[index];
      rotor.rotation.set(0, -wheel.rotation, gear.command.steer * gear.units[index].steerMax, 'ZYX');
      if (up) leg.position.copy(rest).addScaledVector(up, Math.min(wheel.compression, gear.units[index].stroke));
    }
  }
}
