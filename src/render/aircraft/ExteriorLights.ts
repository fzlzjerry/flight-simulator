import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { AircraftData } from '../../sim/data/schema';
import { placed, tipTrailingEdge, type DrawnSurfaces } from './placement';

type Sites = { wing: [number, number]; beaconX: number; tailX: number; tailZ?: number };
const F35: Sites = { wing: [-10.62, 5.47], beaconX: -8.45, tailX: -12.2 };
const SITES: Record<string, Sites> = {
  f16c: { wing: [-1.12, 4.695], beaconX: -5.31, tailX: -10, tailZ: -0.83 },
  f22a: { wing: [-13.4, 6.82], beaconX: -8.4, tailX: -16.28 },
  f35a: F35,
  f35b: F35,
  j20: { wing: [-16.43, 6.54], beaconX: -8.2, tailX: -17.95 },
  su27: { wing: [-16.15, 7.49], beaconX: -8, tailX: -21.79 },
  su57: { wing: [-15.05, 7.12], beaconX: -8.45, tailX: -19.88 },
};

function planformSites(data: AircraftData, drawn: DrawnSurfaces): Sites | undefined {
  const wing = data.geometry.planform?.surfaces.find(s => s.kind === 'wing');
  if (!wing) return;
  const w = placed(wing, drawn), [x, y] = tipTrailingEdge(w);
  return { wing: [x + w.tipChord_m * 0.48, y - 0.05], beaconX: data.geometry.pilotEye_m[0] - 3, tailX: x + 0.5 };
}

type Lens = THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>;
interface Lamp {
  lens: Lens;
  position: THREE.Vector3;
  glow?: THREE.Object3D;
}

const UP = new THREE.Vector3(0, 0, -1);

export class ExteriorLights {
  private readonly positions = new Map<number, Lamp>();
  private readonly beacon?: Lamp;
  private flash?: THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>;
  private linked = false;

  constructor(model: THREE.Group, data: AircraftData, drawn: DrawnSurfaces, glb: boolean) {
    const sites = (glb && SITES[data.id]) || planformSites(data, drawn);
    if (!sites) return;
    const skin: THREE.Mesh[] = [];
    model.traverseVisible(o => { if (o instanceof THREE.Mesh) skin.push(o); });
    const ray = new THREE.Raycaster();
    const bezel = mergeGeometries([
      new THREE.CylinderGeometry(0.78, 1, 0.47, 20).rotateX(-Math.PI / 2),
      new THREE.TorusGeometry(0.7, 0.085, 6, 20).translate(0, 0, -0.23),
    ]);
    const metal = new THREE.MeshStandardMaterial({ color: 0x55575b, metalness: 0.68, roughness: 0.31 });
    const dome = new THREE.SphereGeometry(0.69, 16, 6, 0, 2 * Math.PI, 0, Math.PI / 2)
      .rotateX(-Math.PI / 2).translate(0, 0, -0.22);
    const fit = (x: number, y: number, name: string, colour: number): Lamp | undefined => {
      if (name === 'tail' && sites.tailZ !== undefined) ray.set(new THREE.Vector3(x, 0, sites.tailZ), new THREE.Vector3(1, 0, 0));
      else ray.set(new THREE.Vector3(x, y, -6), new THREE.Vector3(0, 0, 1));
      const hit = ray.intersectObjects<THREE.Mesh>(skin, false)[0];
      if (!hit?.face) return;
      const normal = hit.face.normal.clone().transformDirection(hit.object.matrixWorld);
      if (normal.dot(ray.ray.direction) > 0) normal.negate();
      const position = hit.point.clone();
      let lens: Lens;
      if ((hit.object.name === 'AntiCollisionStrobe' || hit.object.parent?.name === 'lights') && hit.object.material instanceof THREE.MeshStandardMaterial) {
        lens = hit.object as Lens;
        lens.material = lens.material.clone();
        position.addScaledVector(normal, 0.02);
      } else {
        const housing = new THREE.Mesh(bezel, metal);
        housing.name = `lamp:${name}:bezel`;
        const beacon = name === 'beacon';
        housing.scale.set(beacon ? 0.09 : 0.13, beacon ? 0.075 : 0.056, beacon ? 0.08 : 0.059);
        housing.position.copy(hit.point);
        housing.quaternion.setFromUnitVectors(UP, normal);
        lens = new THREE.Mesh(dome, new THREE.MeshStandardMaterial({ color: new THREE.Color(colour).multiplyScalar(0.32) }));
        lens.name = `lamp:${name}:lens`;
        housing.add(lens);
        hit.object.attach(housing);
        position.addScaledVector(normal, housing.scale.z * 1.12);
      }
      lens.material.emissive.setHex(colour);
      lens.material.emissiveIntensity = 0;
      lens.material.roughness = 0.11;
      lens.material.metalness = 0.13;
      return { position, lens };
    };
    const [x, y] = sites.wing;
    const left = fit(x, -y, 'port', 0xff2112);
    const right = fit(x, y, 'starboard', 0x14ed77);
    const tail = fit(sites.tailX, 0, 'tail', 0xfff3dd);
    if (left) this.positions.set(-1, left);
    if (right) this.positions.set(1, right);
    if (tail) this.positions.set(0, tail);
    this.beacon = fit(sites.beaconX, 0, 'beacon', 0xff2511);
  }

  private link(root: THREE.Group): void {
    for (const glow of root.children) {
      if (glow.name !== 'navLight') continue;
      const lamp = this.positions.get(Math.abs(glow.position.y) < 1 ? 0 : Math.sign(glow.position.y));
      if (!lamp) continue;
      glow.position.copy(lamp.position);
      lamp.glow = glow;
      this.linked = true;
    }
    const tail = this.positions.get(0)?.glow;
    if (!this.beacon || !(tail instanceof THREE.Mesh) || !(tail.material instanceof THREE.MeshBasicMaterial)) return;
    const flash = new THREE.Mesh(tail.geometry, tail.material.clone());
    flash.name = 'navLight:beacon';
    flash.renderOrder = tail.renderOrder;
    flash.position.copy(this.beacon.position);
    flash.scale.setScalar(0.52);
    const eye = new THREE.Vector3();
    flash.onBeforeRender = (_renderer, _scene, camera) => {
      flash.lookAt(camera.getWorldPosition(eye));
      flash.updateWorldMatrix(false, false);
    };
    root.add(flash);
    this.flash = flash;
  }

  update(root: THREE.Group, on: boolean, time: number): void {
    if (!this.linked) this.link(root);
    for (const lamp of this.positions.values()) {
      lamp.lens.material.emissiveIntensity = on && (lamp.glow?.visible ?? true) ? 0.72 : 0;
    }
    if (this.beacon) {
      const phase = time % 1.2;
      const pulse = Math.max(0, 1 - Math.min(Math.abs(phase - 0.07), Math.abs(phase - 0.26)) / 0.07);
      this.beacon.lens.material.emissiveIntensity = on ? pulse * 14 : 0;
      if (this.flash) {
        this.flash.visible = on && pulse > 0;
        this.flash.material.color.setRGB(4, 0.11, 0.035).multiplyScalar(pulse);
      }
    }
  }
}
