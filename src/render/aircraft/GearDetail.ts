import * as THREE from 'three';
import type { Aircraft } from '../../sim/Aircraft';
import type { AircraftData } from '../../sim/data/schema';
import { coloured, hardware } from './AirframeHardware';
import { fitWheel } from './WheelGeometry';

type Point = [number, number, number];
const steel = 0xaeb9c0, enamel = 0xd6d6cc, graphite = 0x373f44;

interface GearPart {
  name: string;
  pivot: THREE.Object3D;
  basePos: THREE.Vector3;
  axis: THREE.Vector3 | null;
  range: [number, number] | null;
}

export function fitGearTravel(id: string, parts: GearPart[]) {
  const motion: ((position: number) => void)[] = [];
  const smooth = THREE.MathUtils.smoothstep;
  for (const part of parts) {
    const { name, pivot, basePos, axis } = part;
    if (id === 'su27') {
      if (name === 'gearNoseDoor') part.range = [0, 0.3];
      if (name === 'gearNoseDoor_2') part.range = [0.3, 0.5];
    }
    if (id === 'f16c' || id === 'su57') {
      const f16 = id === 'f16c';
      if (name.startsWith('gearDoor_')) part.range = f16 ? [0, 0.07] : [0.27, 0.5];
      if (name.startsWith('gearNoseDoorFwd_') && name.endsWith('_2')) part.range = [0.86, 1];
      if (name.startsWith('gearMain_')) {
        const side = name.endsWith('_R') ? 1 : -1;
        motion.push(t => {
          const extended = f16 ? smooth(t, 0.14, 0.32) : smooth(t, 0.515, 0.565);
          pivot.position.z = basePos.z + side * 0.12 * (1 - extended);
          if (!f16) pivot.visible = t >= 0.34;
        });
      }
    }
    if (id === 'f22a') {
      if (name.startsWith('gearDoorMain_') && axis) motion.push(t => {
        const open = smooth(t, 0, 0.24) * (1 - smooth(t, 0.52, 0.95));
        pivot.rotateOnAxis(axis, -0.5 * open);
      });
      if (name.startsWith('gearStroke_')) motion.push(t => {
        if (t < 1) pivot.position.y = basePos.y + 0.35 * smooth(t, 0.16, 0.27) * (1 - smooth(t, 0.48, 0.75));
      });
    }
  }
  return (t: number) => { for (const move of motion) move(t); };
}

function rod(from: Point, to: Point, radius: number, paint: number) {
  const a = new THREE.Vector3(...from), b = new THREE.Vector3(...to);
  const shaft = new THREE.CylinderGeometry(radius, radius, a.distanceTo(b), 16);
  const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), b.sub(a).normalize());
  return coloured(shaft.applyQuaternion(q).translate((from[0] + to[0]) / 2, (from[1] + to[1]) / 2, (from[2] + to[2]) / 2), paint);
}

function noseLeg(axle: THREE.Group, slide: THREE.Group, radius: number, halfWidth: number, short: boolean) {
  const head = short ? 0.99 : 1.65, upper = short ? 0.71 : 0.85, lower = radius + 0.085;
  const leg = short ? 1 : -1, y = leg * (halfWidth + 0.044);
  const column = [
    rod([0, 0, -head], [0, 0, -upper + 0.042], 0.054, enamel),
    rod([0, 0, -upper - 0.05], [0, 0, -upper + 0.026], 0.068, steel),
    rod([0, 0, -upper + 0.026], [0, 0, -upper + 0.047], 0.061, graphite),
    rod([0, 0, -head + 0.048], [0, 0, -head + 0.091], 0.069, steel),
    rod([-0.063, -0.043, -upper], [-0.063, 0.043, -upper], 0.021, enamel),
  ];
  if (short) column.push(rod([-0.038, 0, -upper], [-0.091, 0, -0.603], 0.027, enamel));
  const hose = new THREE.CatmullRomCurve3([
    new THREE.Vector3(0, 0.045, -head + 0.068), new THREE.Vector3(0.025, 0.074, -head + 0.115),
    new THREE.Vector3(0.053, 0.066, -upper - 0.09), new THREE.Vector3(0.042, 0.044, -upper - 0.023),
  ]);
  column.push(coloured(new THREE.TubeGeometry(hose, 14, 0.009, 6), graphite));
  axle.add(hardware(column, 'gear:column', 0.36, 0.4));
  const fork = hardware([
    rod([0, 0, -lower], [0, y, -radius - 0.022], 0.037, enamel),
    rod([0, y, -radius - 0.042], [0, y, 0], 0.031, enamel),
    rod([0, 0, 0], [0, y, 0], 0.033, steel),
    rod([0, y - 0.029, 0], [0, y + 0.029, 0], 0.054, enamel),
    rod([0, y - 0.033, 0], [0, y + 0.033, 0], 0.036, graphite),
    rod([0, y - 0.04, 0], [0, y + 0.04, 0], 0.023, steel),
  ], 'gear:fork', 0.32, 0.46);
  slide.add(fork, hardware([
    rod([0, 0, -upper], [0, 0, -lower], 0.037, 0xcbd7df),
    rod([0, 0, -lower - 0.034], [0, 0, -lower + 0.034], 0.056, enamel),
    rod([-0.057, -0.04, -lower], [-0.057, 0.04, -lower], 0.022, steel),
  ], 'gear:piston', 0.77, 0.23));
  const length = Math.hypot((upper - lower) / 2, 0.092);
  const link = (sign: number, spread: number) => {
    const pieces = [-spread, spread].map(offset =>
      coloured(new THREE.BoxGeometry(0.027, 0.012, length).translate(0, offset, sign * length / 2), enamel));
    pieces.push(rod([0, -0.048, 0], [0, 0.048, 0], 0.013, graphite));
    if (sign > 0) pieces.push(rod([0, -0.043, length], [0, 0.043, length], 0.02, steel));
    const mesh = hardware(pieces, sign > 0 ? 'gear:link-upper' : 'gear:link-lower', 0.42, 0.39);
    mesh.position.set(-0.059, 0, sign > 0 ? -upper : -lower);
    (sign > 0 ? axle : slide).add(mesh);
    return mesh;
  };
  const top = link(1, 0.028), bottom = link(-1, 0.012);
  return (compression: number, steer: number) => {
    const angle = Math.acos((upper - lower - compression) / (2 * length));
    top.rotation.y = -angle;
    bottom.rotation.y = angle;
    fork.rotation.z = steer;
  };
}

function bindStruts(leg: THREE.Object3D, centre: THREE.Vector3, radius: number, stroke: number, steer: boolean) {
  const drivers: number[][] = [];
  const bottom = -radius * 0.76, top = bottom - 0.1 - Math.max(0.39, 1.6 * stroke);
  leg.traverseVisible(mesh => {
    if (!(mesh instanceof THREE.Mesh)) return;
    const p = mesh.geometry.getAttribute('position');
    const inverse = new THREE.Matrix3().setFromMatrix4(mesh.matrixWorld).invert();
    const v = new THREE.Vector3(), delta = new THREE.Vector3();
    const targets = Array.from({ length: steer ? 3 : 1 }, () => new Float32Array(p.count * 3));
    let moves = false;
    for (let i = 0; i < p.count; i++) {
      v.fromBufferAttribute(p, i).applyMatrix4(mesh.matrixWorld).sub(centre);
      const weight = THREE.MathUtils.smoothstep(v.z, top, bottom);
      const turn = steer ? THREE.MathUtils.smoothstep(v.z, -radius - 0.17, -radius) : 0;
      if (!(weight * stroke || turn)) continue;
      moves = true;
      delta.set(0, 0, -weight * stroke).applyMatrix3(inverse).toArray(targets[0], i * 3);
      if (turn) {
        delta.set(-v.y, v.x, 0).multiplyScalar(turn).applyMatrix3(inverse).toArray(targets[1], i * 3);
        delta.set(-v.x, -v.y, 0).multiplyScalar(turn).applyMatrix3(inverse).toArray(targets[2], i * 3);
      }
    }
    if (!moves) return;
    const geometry = mesh.geometry.clone();
    geometry.userData = {};
    geometry.morphTargetsRelative = true;
    geometry.morphAttributes.position = targets.map(t => new THREE.BufferAttribute(t, 3));
    geometry.computeBoundingSphere();
    mesh.geometry = geometry;
    mesh.updateMorphTargets();
    drivers.push(mesh.morphTargetInfluences!);
  });
  return (compression: number, angle: number) => {
    for (const weights of drivers) {
      weights[0] = stroke ? compression / stroke : 0;
      if (steer) {
        weights[1] = Math.sin(angle);
        weights[2] = 1 - Math.cos(angle);
      }
    }
  };
}

export class GearDetail {
  private readonly rotor = new THREE.Group();
  private readonly slide = new THREE.Group();
  private readonly radius: number;
  private readonly stroke: number;
  private readonly articulate?: (compression: number, steer: number) => void;

  constructor(model: THREE.Group, data: AircraftData, private readonly index: number,
              meshes: THREE.Mesh[], bounds: THREE.Box3, glb: boolean) {
    const unit = data.gear.units[index];
    const side = Math.abs(unit.attach_m[1]) < 0.3 ? 0 : Math.sign(unit.attach_m[1]);
    const id = glb ? data.id : '';
    const nativeStroke = glb && Object.values(data.model!.nodes).some(n => n.drive === `gearCompression:${unit.id}`);
    const centre = bounds.getCenter(new THREE.Vector3());
    const halfWidth = (bounds.max.y - bounds.min.y) / 2;
    this.radius = unit.attach_m[2] + unit.length_m - centre.z;
    this.stroke = nativeStroke ? 0 : unit.stroke_m;
    const axle = new THREE.Group();
    axle.position.copy(centre);
    const host = meshes[0].parent!;
    const leg = model.getObjectByName(side ? `pivot:gearMain_${side < 0 ? 'L' : 'R'}` : 'pivot:gearNose');
    const replace = !side && (id === 'f16c' || id === 'f35a' || id === 'f35b');
    if (replace) {
      const names = id === 'f16c' ? ['FrontLowerStrut', 'FrontUpperStrut'] : ['gear1F', 'gear3F'];
      for (const name of names) model.getObjectByName(name)?.removeFromParent();
      this.articulate = noseLeg(axle, this.slide, this.radius, halfWidth, id === 'f16c');
    }
    this.rotor.name = `wheel:${unit.id}`;
    this.rotor.rotation.order = 'ZYX';
    this.slide.add(this.rotor);
    axle.add(this.slide);
    fitWheel(this.rotor, meshes, id, side, this.radius, halfWidth);
    axle.traverse(o => { if (o instanceof THREE.Mesh) o.castShadow = true; });
    if (!replace && leg && (this.stroke || !side)) this.articulate = bindStruts(leg, centre, this.radius, this.stroke, !side);
    host.attach(axle);
    this.articulate?.(0, 0);
  }

  update(ac: Aircraft, dt: number): void {
    const w = ac.gear.wheels[this.index];
    const loaded = w.contact && ac.gearPos === 1;
    const compression = loaded ? Math.min(w.compression, this.stroke) : 0;
    const steer = loaded ? w.steer : 0;
    this.slide.position.z = -compression;
    this.articulate?.(compression, steer);
    this.rotor.rotation.z = steer;
    this.rotor.rotation.y = (this.rotor.rotation.y - dt * w.treadSpeed / this.radius) % (2 * Math.PI);
  }
}
