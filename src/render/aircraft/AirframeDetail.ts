import * as THREE from 'three';
import type { AircraftData } from '../../sim/data/schema';
import type { Aircraft } from '../../sim/Aircraft';
import { coloured, hardware } from './AirframeHardware';
import { GearDetail } from './GearDetail';
import { fitGearDoorLiners } from './GearDoorLiners';
import { fitWheelWells } from './WheelWells';

const Y = new THREE.Vector3(0, 1, 0);

function glazingSeal(pane: THREE.Mesh): void {
  const edge = new THREE.EdgesGeometry(pane.geometry, 179).getAttribute('position');
  const parts: THREE.BufferGeometry[] = [];
  const a = new THREE.Vector3(), b = new THREE.Vector3(), dir = new THREE.Vector3();
  for (let i = 0; i < edge.count; i += 2) {
    a.fromBufferAttribute(edge, i);
    b.fromBufferAttribute(edge, i + 1);
    const length = dir.subVectors(b, a).length();
    if (length < 0.001) continue;
    const q = new THREE.Quaternion().setFromUnitVectors(Y, dir.normalize());
    const mid = a.clone().lerp(b, 0.5);
    const gasket = new THREE.CylinderGeometry(0.016, 0.016, length + 0.005, 8, 1, true);
    parts.push(coloured(gasket.applyQuaternion(q).translate(mid.x, mid.y, mid.z), 0x242729));
    const n = Math.floor(length / 0.13);
    for (let j = 0; j < n; j++) {
      const p = a.clone().lerp(b, (j + 0.5) / n);
      const clamp = new THREE.CylinderGeometry(0.017, 0.017, 0.012, 8, 1, true);
      parts.push(coloured(clamp.applyQuaternion(q).translate(p.x, p.y, p.z), 0x777169));
    }
  }
  if (parts.length) pane.add(hardware(parts, 'canopy:seal', 0.18, 0.56));
}

function exhaustCore(needsFace: boolean) {
  const parts: THREE.BufferGeometry[] = [];
  const ring = (r: number, thickness: number) => new THREE.TorusGeometry(r, thickness, 6, 40).rotateY(-Math.PI / 2);
  for (const r of [0.43, 0.71, 0.94]) parts.push(coloured(ring(r, 0.034), 0x827565));
  for (let i = 0; i < 12; i++) {
    const spoke = new THREE.BoxGeometry(0.09, 0.75, 0.032).translate(0.025, 0.635, 0);
    parts.push(coloured(spoke.rotateX(i * Math.PI / 6), 0x4e4944));
  }
  const core = hardware(parts, 'exhaust:stator', 0.68, 0.45);
  core.material.emissive.setRGB(1, 0.17, 0.025);
  core.material.emissiveIntensity = 0;
  if (needsFace) {
    const face = [coloured(new THREE.CircleGeometry(1.02, 40).rotateY(-Math.PI / 2).translate(0.15, 0, 0), 0x111012)];
    for (let i = 0; i < 30; i++) {
      const vane = new THREE.BoxGeometry(0.04, 0.71, 0.035).rotateY(0.6).translate(0.1, 0.62, 0);
      face.push(coloured(vane.rotateX(i * Math.PI / 15), 0x363435));
    }
    face.push(coloured(new THREE.SphereGeometry(0.28, 20, 8).scale(0.66, 1, 1).translate(0.11, 0, 0), 0x413b36));
    core.add(hardware(face, 'exhaust:turbine', 0.55, 0.58));
  }
  return core;
}

interface CoreMount { node: string; x: number; radius: number; needsFace?: boolean }
const F35: CoreMount = { node: 'NozzlePlug', x: -13.22, radius: 0.56 };
const CORES: Record<string, CoreMount> = {
  f16c: { node: 'NozzleRing', x: -4.54, radius: 0.44 },
  f35a: F35,
  f35b: F35,
  j20: { node: 'nozzle', x: -18.55, radius: 0.35, needsFace: true },
  su27: { node: 'EngineBlocks', x: -18.93, radius: 0.545 },
  su57: { node: 'pivot:tvc', x: -18.14, radius: 0.415, needsFace: true },
};

export class AirframeDetail {
  private readonly wheels: GearDetail[] = [];
  private readonly doorLiners?: (position: number) => void;
  private readonly wells?: THREE.LOD;
  private readonly cores: { index: number; mesh: ReturnType<typeof exhaustCore> }[] = [];

  constructor(model: THREE.Group, data: AircraftData, glb: boolean) {
    model.updateWorldMatrix(true, true);
    const panes: THREE.Mesh[] = [];
    const assemblies = data.gear.units.map(() => ({ meshes: [] as THREE.Mesh[], bounds: new THREE.Box3() }));
    model.traverseVisible((o) => {
      if (!(o instanceof THREE.Mesh) || Array.isArray(o.material)) return;
      const label = `${o.name} ${o.parent?.name} ${o.material.name}`;
      if (/canopy|glass|windscreen|windshield/i.test(label) && !/inside|visor/i.test(label) &&
          (o.material.userData.kind === 'glass' || o.name === 'proc:canopy')) panes.push(o);
      if (!/wheel|tyre|tire|hub/i.test(label)) return;
      const bounds = new THREE.Box3().setFromObject(o, true);
      const size = bounds.getSize(new THREE.Vector3());
      if (size.x < 0.8 * size.z || size.x > 1.2 * size.z) return;
      const c = bounds.getCenter(new THREE.Vector3());
      const i = data.gear.units.findIndex(({ attach_m: [x, y, z], length_m, tireRadius_m: r }) =>
        Math.hypot(c.x - x, c.y - y, c.z - z - length_m + r) < 1.5 * r);
      if (i < 0) return;
      assemblies[i].meshes.push(o);
      assemblies[i].bounds.union(bounds);
    });
    for (const pane of panes) glazingSeal(pane);
    assemblies.forEach(({ meshes, bounds }, index) => {
      if (!meshes.length) return;
      if (bounds.max.z - bounds.min.z < data.gear.units[index].tireRadius_m * 1.4) return;
      this.wheels.push(new GearDetail(model, data, index, meshes, bounds, glb));
    });
    if (glb) {
      this.doorLiners = fitGearDoorLiners(model, data.id);
      this.wells = fitWheelWells(model, data.id);
    }
    const mount = glb && CORES[data.id];
    if (mount) data.propulsion.engines.forEach(({ pos_m: [, y, z] }, index) => {
      const side = y < 0 ? '_L' : '_R';
      const host = model.getObjectByName(mount.node + side) ?? model.getObjectByName(mount.node);
      if (!host) return;
      const mesh = exhaustCore(!!mount.needsFace);
      mesh.position.set(mount.x, y, z);
      mesh.scale.setScalar(mount.radius);
      host.attach(mesh);
      this.cores.push({ index, mesh });
    });
  }

  update(ac: Aircraft, dt: number): void {
    this.doorLiners?.(ac.gearPos);
    if (this.wells) this.wells.visible = ac.gearPos > 0.74;
    for (const wheel of this.wheels) wheel.update(ac, dt);
    for (const { index, mesh } of this.cores) {
      const e = ac.engines[index];
      mesh.material.emissiveIntensity = e.thrust > 0 ? 0.002 + 0.11 * Math.min(e.power / 50, 1) ** 3 + 1.8 * e.abFraction : 0;
    }
  }
}
