import * as THREE from 'three';
import { expect, it, vi } from 'vitest';
import { AirframeExhibit, type CabinFocus, type GearFocus } from '../src/render/aircraft/AirframeExhibit';
import { AircraftVisual } from '../src/render/aircraft/AircraftVisual';
import { loadLocalModels } from './helpers/aircraft-view';
import { allAircraftIds, loadAircraftData } from './helpers/load';

loadLocalModels();

type ExhibitMesh = THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>;

function cameraFor(item: AirframeExhibit, aspect: number, gear: GearFocus = 'nose', cabin: CabinFocus = 'overview') {
  const fov = cabin === 'overview' ? 33 : cabin === 'seat' ? 56 : 52;
  const camera = new THREE.PerspectiveCamera(fov, aspect, 0.015, 300);
  const { position, target } = item.framing(aspect, fov, gear, cabin);
  camera.position.copy(position);
  camera.lookAt(target);
  camera.updateMatrixWorld();
  return camera;
}

function projectedBounds(camera: THREE.Camera, root: THREE.Object3D) {
  const bounds = new THREE.Box3(), p = new THREE.Vector3();
  root.traverseVisible(o => {
    if (!(o instanceof THREE.Mesh)) return;
    const a = o.geometry.attributes.position;
    for (let i = 0; i < a.count; ++i) bounds.expandByPoint(p.fromBufferAttribute(a, i).applyMatrix4(o.matrixWorld).project(camera));
  });
  return bounds;
}

it.each(allAircraftIds())('%s: the inspection model clips opposite halves without changing other instances', async id => {
  const data = loadAircraftData(id), viewer = await AirframeExhibit.load(data);
  const other = new AircraftVisual(data);
  await other.load(import.meta.env.BASE_URL);
  const { root, modelFrame } = viewer.visual;
  expect(viewer.visual.source).toBe('glb');
  const seat = root.getObjectByName('cockpit:seat') as ExhibitMesh;
  const well = root.getObjectByName('gear:well') as ExhibitMesh;
  const skin = root.getObjectByName('canopy:seal') as ExhibitMesh;
  const frames = root.getObjectByName('section:frames') as ExhibitMesh;
  const frameDisposed = vi.fn(), clothDisposed = vi.fn();
  frames.geometry.addEventListener('dispose', frameDisposed);
  seat.material.map!.addEventListener('dispose', clothDisposed);
  const room = new THREE.Scene();
  room.add(root);
  const outsideMaterials = new Set<THREE.Material>();
  const outsideGeometries = new Set<THREE.BufferGeometry>();
  const outsideTextures = new Set<THREE.Texture>();
  other.root.traverse(o => {
    if (!(o instanceof THREE.Mesh)) return;
    outsideGeometries.add(o.geometry);
    for (const m of Array.isArray(o.material) ? o.material : [o.material]) {
      outsideMaterials.add(m);
      if (m.map) outsideTextures.add(m.map);
    }
  });
  modelFrame.traverse(o => {
    if (!(o instanceof THREE.Mesh)) return;
    expect(outsideGeometries.has(o.geometry)).toBe(false);
    for (const m of Array.isArray(o.material) ? o.material : [o.material]) {
      expect(outsideTextures.has(m.map)).toBe(false);
    }
  });
  expect(other.root.getObjectByName('gear:well')).toBeUndefined();
  expect(other.root.getObjectByName('section:airframe')).toBeUndefined();
  expect(other.root.getObjectByName('powerplant:display')).toBeUndefined();
  for (const n of [1, 25, 50, 75, 99]) {
    viewer.show('section', n);
    const plane = skin.material.clippingPlanes![0];
    const inner = frames.material.clippingPlanes![0];
    expect(plane.normal.dot(inner.normal)).toBeCloseTo(-1);
    expect(plane.constant).toBeCloseTo(-inner.constant);
    expect(Math.sign(plane.constant)).toBe(Math.sign(50 - n));
    expect(seat.material.clippingPlanes![0]).toBe(inner);
    for (const m of outsideMaterials) expect(m.clippingPlanes).toBeNull();
  }
  viewer.show('section', 0);
  expect(modelFrame.visible).toBe(true);
  expect(frames.parent!.visible).toBe(false);
  expect(skin.material.clippingPlanes).toBeNull();
  viewer.show('section', 100);
  expect(modelFrame.visible).toBe(false);
  expect(frames.material.clippingPlanes).toBeNull();
  const visible: string[] = [];
  root.traverseVisible(o => visible.push(o.name));
  expect(visible).toEqual(expect.arrayContaining(['section:frames', 'section:wing:left', 'section:wing:right', 'powerplant:rotors', 'cockpit:seat']));
  expect(visible).not.toContain('cockpit:tint');
  for (const aspect of [0.59, 2.15]) {
    const b = projectedBounds(cameraFor(viewer, aspect), root);
    expect(b.min.z).toBeGreaterThan(0);
    expect(b.max.z).toBeLessThan(1);
    const fill = Math.max(-b.min.x, b.max.x, -b.min.y, b.max.y);
    expect(fill).toBeGreaterThan(0.83);
    expect(fill).toBeLessThan(1);
  }
  viewer.show('wing', 0);
  expect(frames.parent!.children.filter(o => o.visible).map(o => o.name)).toEqual(['section:wing:left']);
  expect(seat.parent!.visible).toBe(false);
  viewer.show('engines', 0);
  expect(frames.parent!.visible).toBe(false);
  expect(root.getObjectByName('powerplant:display')!.visible).toBe(true);
  viewer.show('cockpit', 0);
  expect(seat.parent!.visible).toBe(true);
  expect(root.getObjectByName('powerplant:display')!.visible).toBe(false);
  for (const angle of ['panel', 'seat'] as const) {
    const camera = cameraFor(viewer, 1.8, 'nose', angle);
    const bounds = projectedBounds(camera, angle === 'seat' ? seat : root.getObjectByName('mfd:sa')!);
    expect(bounds.max.x).toBeLessThan(1);
    expect(bounds.min.x).toBeGreaterThan(-1);
    expect(bounds.min.y).toBeLessThan(1);
    expect(bounds.max.y).toBeGreaterThan(-1);
  }
  viewer.show('gear', 0);
  expect(well.parent!.visible).toBe(false);
  viewer.show('gear', 100);
  expect(well.parent!.visible).toBe(true);
  expect(well.geometry.attributes.position.array.every(Number.isFinite)).toBe(true);
  expect(well.geometry.index!.count / 3).toBeLessThan(5000);
  for (const kind of ['nose', 'main'] as const) {
    const wheel = root.getObjectByName(kind === 'nose' ? 'wheel:nose' : 'wheel:left')!;
    const p = wheel.getWorldPosition(new THREE.Vector3()).project(cameraFor(viewer, 1.77, kind));
    expect(Math.max(Math.abs(p.x), Math.abs(p.y), Math.abs(p.z))).toBeLessThan(1);
  }
  viewer.show('gear', viewer.wellExtension);
  const camera = cameraFor(viewer, 2, 'well');
  const ray = new THREE.Raycaster(), parts: THREE.Mesh[] = [];
  modelFrame.traverseVisible(o => { if (o instanceof THREE.Mesh) parts.push(o); });
  const exposed = [-0.22, 0, 0.22].some(x => [0, -0.23, 0.23, -0.13, 0.13].some(y => {
    ray.setFromCamera(new THREE.Vector2(x, y), camera);
    return ray.intersectObjects(parts, false)[0]?.object === well;
  }));
  expect(exposed).toBe(true);
  viewer.dispose();
  expect(room.children).toHaveLength(0);
  expect(frameDisposed).toHaveBeenCalledOnce();
  expect(clothDisposed).toHaveBeenCalledOnce();
  other.dispose();
});

it.each(allAircraftIds())('%s: cutaway structure has finite faces and a bounded draw count', async id => {
  const viewer = await AirframeExhibit.load(loadAircraftData(id));
  const frame = viewer.visual.root.getObjectByName('section:airframe')!;
  let count = 0, min = Infinity;
  const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3();
  for (const mesh of frame.children as THREE.Mesh[]) {
    const { position, normal, color } = mesh.geometry.attributes;
    for (const attribute of [position, normal, color]) expect(attribute.array.every(Number.isFinite)).toBe(true);
    count += position.count / 3;
    for (let i = 0; i < position.count; i += 3) {
      c.fromBufferAttribute(position, i + 2);
      a.fromBufferAttribute(position, i).sub(c);
      b.fromBufferAttribute(position, i + 1).sub(c);
      min = Math.min(min, a.cross(b).lengthSq());
    }
  }
  expect(frame.children).toHaveLength(5);
  expect(count).toBeLessThan(90000);
  expect(min).toBeGreaterThan(1e-20);
  viewer.dispose();
});
