import * as THREE from 'three';
import { Aircraft } from '../../sim/Aircraft';
import { newBodyState } from '../../sim/body/RigidBody6DOF';
import type { AircraftData } from '../../sim/data/schema';
import { navigationStatus } from '../../world/navigation';
import { RUNWAY } from '../../world/runway';
import { FloatingOrigin } from '../FloatingOrigin';
import { markOwned } from '../dispose';
import { AircraftVisual } from './AircraftVisual';
import { buildPowerplantDisplay } from './PowerplantDisplay';
import { PATTERNS } from './SkinDrawing';
import { buildStructuralDisplay } from './StructuralDisplay';
import { noseWell } from './WheelWells';

export const VIEWS = {
  section: 'Airframe cutaway', wing: 'Wing structure', cockpit: 'Cockpit', engines: 'Powerplant', gear: 'Landing gear',
} as const;
export type ExhibitView = keyof typeof VIEWS;
export type GearFocus = 'nose' | 'main' | 'well';
export type CabinFocus = 'overview' | 'seat' | 'panel';
export const INITIAL_CUT = 59;

const toStudio = new THREE.Matrix4().makeBasis(
  new THREE.Vector3(-1, 0, 0), new THREE.Vector3(0, 0, -1), new THREE.Vector3(0, -1, 0),
);

function isolateRendererResources(root: THREE.Object3D) {
  const geometry = new Map<THREE.BufferGeometry, THREE.BufferGeometry>();
  const maps = new Map<THREE.Texture, THREE.Texture>();
  const materials = new Set<THREE.Material>();
  root.traverse(node => {
    if (!(node instanceof THREE.Mesh)) return;
    const src = node.geometry;
    if (src.userData.shared) {
      let local = geometry.get(src);
      if (!local) {
        local = new THREE.BufferGeometry().setIndex(src.index);
        local.attributes = src.attributes;
        local.morphAttributes = src.morphAttributes;
        local.morphTargetsRelative = src.morphTargetsRelative;
        local.groups = src.groups;
        local.drawRange = src.drawRange;
        geometry.set(src, local);
      }
      node.geometry = local;
    }
    for (const m of Array.isArray(node.material) ? node.material : [node.material]) materials.add(m);
  });
  for (const m of materials) {
    for (const [key, src] of Object.entries(m)) {
      if (!(src instanceof THREE.Texture) || src.userData.owned) continue;
      let local = maps.get(src);
      if (!local) {
        local = markOwned(src.clone());
        maps.set(src, local);
      }
      Reflect.set(m, key, local);
    }
  }
}

function clip(root: THREE.Object3D, planes: THREE.Plane[] | null) {
  root.traverse(node => {
    if (!(node instanceof THREE.Mesh)) return;
    for (const m of Array.isArray(node.material) ? node.material : [node.material]) {
      if (m.clippingPlanes === planes) continue;
      m.clippingPlanes = planes;
      m.clipShadows = true;
      m.needsUpdate = true;
    }
  });
}

export class AirframeExhibit {
  private readonly skin = [new THREE.Plane(new THREE.Vector3(0, 0, -1))];
  private readonly cut = [new THREE.Plane(new THREE.Vector3(0, 0, 1))];
  private readonly frame: THREE.Group;
  private readonly power: THREE.Group;
  private readonly cabin: THREE.Group;
  private readonly aircraft: Aircraft;
  private readonly origin = new FloatingOrigin();
  private readonly state = newBodyState();
  private readonly center: number;
  private clipped = false;
  view: ExhibitView = 'section';

  get wellExtension() { return this.data.id === 'su57' ? 86 : 100; }

  static async load(data: AircraftData): Promise<AirframeExhibit> {
    const visual = new AircraftVisual(data);
    try {
      await visual.load(import.meta.env.BASE_URL, { cockpit: true });
      return new AirframeExhibit(data, visual);
    } catch (error) {
      visual.dispose();
      throw error;
    }
  }

  private constructor(readonly data: AircraftData, readonly visual: AircraftVisual) {
    this.center = (PATTERNS[data.id]?.nose ?? 0) - data.geometry.length_m / 2;
    this.aircraft = new Aircraft(data);
    this.aircraft.spawn({ pos: [-12000, 0, -3000], V: 210, power: 36, heading: 0, fuelFraction: 0.55 });
    this.aircraft.readState(this.state);
    this.power = buildPowerplantDisplay(data);
    this.frame = buildStructuralDisplay(data, new THREE.Box3().setFromObject(this.power).max.x);
    this.cabin = visual.panel!.group;
    const tint = this.cabin.getObjectByName('cockpit:tint');
    if (tint) tint.visible = false;
    visual.panel!.resetPages(true);
    visual.panel!.setNavigation(navigationStatus(this.aircraft, RUNWAY, null));
    visual.panel!.update(this.aircraft, null, null, 'metric');
    visual.setPilotAboard(false);
    isolateRendererResources(visual.modelFrame);
    visual.root.add(this.frame, this.power);
    visual.root.traverse(node => {
      if (!(node instanceof THREE.Mesh)) return;
      const material = Array.isArray(node.material) ? node.material[0] : node.material;
      if (material instanceof THREE.MeshStandardMaterial && !material.transparent) {
        node.castShadow = true;
        node.receiveShadow = true;
      }
    });
    this.pose(0);
    this.show('section', INITIAL_CUT);
  }

  private pose(extension: number) {
    this.aircraft.gearPos = extension;
    this.visual.update(this.aircraft, this.state, this.origin, 0);
    this.visual.root.position.set(this.center, 0, 0);
    this.visual.root.quaternion.setFromRotationMatrix(toStudio);
    this.visual.root.updateMatrixWorld(true);
  }

  show(view: ExhibitView, amount: number): void {
    const section = view === 'section', slide = THREE.MathUtils.clamp(amount / 100, 0, 1);
    if (view === 'gear' || this.view === 'gear') this.pose(view === 'gear' ? slide : 0);
    this.view = view;
    const outer = this.visual.modelFrame;
    outer.visible = view === 'gear' || (section && slide < 1);
    this.cabin.visible = view === 'cockpit' || (section && slide > 0);
    this.frame.visible = view === 'wing' || (section && slide > 0);
    this.power.visible = view === 'engines' || (section && slide > 0);
    for (const part of this.frame.children) part.visible = section || part.name === 'section:wing:left';
    const offset = 1 - 2 * slide;
    this.skin[0].constant = (0.28 * offset + 0.72 * offset ** 3) * this.data.geometry.span_m * 0.55;
    this.cut[0].constant = -this.skin[0].constant;
    const clipSection = section && slide > 0 && slide < 1;
    if (clipSection !== this.clipped) {
      clip(outer, clipSection ? this.skin : null);
      for (const part of [this.frame, this.power, this.cabin]) clip(part, clipSection ? this.cut : null);
      this.clipped = clipSection;
    }
  }

  framing(aspect: number, fov: number, gear: GearFocus, cabin: CabinFocus = 'overview') {
    const target = new THREE.Vector3();
    const tangent = Math.tan(THREE.MathUtils.degToRad(fov * 0.5));
    if (this.view === 'cockpit' && cabin !== 'overview') {
      const [x, , z] = this.data.geometry.pilotEye_m;
      const seat = cabin === 'seat';
      target.set(this.center - x + (seat ? 0.106 : -0.435), -z - (seat ? 0.182 : 0.345), 0);
      const delta = seat ? new THREE.Vector3(-0.68, 0.707, -0.267) : new THREE.Vector3(0.665, 0.835, 0.39);
      return { target, position: delta.divideScalar(Math.min(1, aspect / 1.18)).add(target) };
    }
    if (this.view === 'gear') {
      const well = noseWell(this.data.id);
      if (gear === 'well' && well) {
        const [x, y, z, length, width] = well;
        target.set(this.center - x, -z, 0);
        const distance = Math.max((length + 0.66) / aspect, width + 2 * y + 0.52) / (2 * tangent) + 0.85;
        const direction = this.data.id === 'su57' ? new THREE.Vector3(-0.041, -1, 0.08) : new THREE.Vector3(0, -1, 0.135);
        return { target, position: direction.setLength(distance).add(target) };
      }
      const unit = this.data.gear.units.find(u => gear === 'nose' ? Math.abs(u.attach_m[1]) < 0.3 : u.attach_m[1] < -0.3)!;
      const [x, y, z] = unit.attach_m;
      target.set(this.center - x, -z - unit.length_m * 0.31, -y);
      const distance = (unit.length_m * 0.73 + 0.32) / (tangent * Math.min(1, aspect));
      return { target, position: new THREE.Vector3(-0.63, -0.65, 1).setLength(distance).add(target) };
    }
    const direction = this.view === 'cockpit' ? new THREE.Vector3(-0.57, 1.73, 1.19)
      : this.view === 'wing' ? new THREE.Vector3(-0.06, 1.35, 1.12)
      : this.view === 'engines' ? new THREE.Vector3(-0.71, 0.97, 1)
      : new THREE.Vector3(-0.46, 0.74, 1);
    if (aspect < 1.15 && this.view !== 'wing') direction.set(-1, 1.68, 0.36);
    const focus = this.view === 'wing' ? this.frame : this.view === 'cockpit' ? this.cabin
      : this.view === 'engines' ? this.power : this.visual.root;
    const box = new THREE.Box3(), p = new THREE.Vector3();
    focus.traverseVisible(node => {
      if (!(node instanceof THREE.Mesh)) return;
      const g = node.geometry;
      if (!g.boundingBox) g.computeBoundingBox();
      box.union(g.boundingBox.clone().applyMatrix4(node.matrixWorld));
    });
    box.getCenter(target);
    const axis = new THREE.Matrix4().lookAt(direction, new THREE.Vector3(), new THREE.Vector3(0, 1, 0)).transpose();
    const tx = tangent * aspect / 1.12, ty = tangent / 1.12;
    let left = Infinity, right = -Infinity, top = -Infinity, bottom = Infinity;
    focus.traverseVisible(node => {
      if (!(node instanceof THREE.Mesh)) return;
      const a = node.geometry.attributes.position;
      const step = Math.max(1, Math.floor(a.count / 1200));
      for (let i = 0; i < a.count; i += step) {
        p.fromBufferAttribute(a, i).applyMatrix4(node.matrixWorld).sub(target).applyMatrix4(axis);
        left = Math.min(left, p.x - p.z * tx);
        right = Math.max(right, p.x + p.z * tx);
        bottom = Math.min(bottom, p.y - p.z * ty);
        top = Math.max(top, p.y + p.z * ty);
      }
    });
    const distance = Math.max(0.5, (right - left) / (2 * tx), (top - bottom) / (2 * ty));
    if (!box.isEmpty()) target.add(p.set((left + right) / 2, (bottom + top) / 2, 0).applyMatrix4(axis.transpose()));
    return { target, position: direction.setLength(distance).add(target) };
  }

  dispose(): void { this.visual.dispose(); }
}
