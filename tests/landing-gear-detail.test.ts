import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { AircraftVisual } from '../src/render/aircraft/AircraftVisual';
import { FloatingOrigin } from '../src/render/FloatingOrigin';
import { Aircraft } from '../src/sim/Aircraft';
import { newBodyState } from '../src/sim/body/RigidBody6DOF';
import { allAircraftIds, loadAircraftData } from './helpers/load';

beforeAll(() => {
  const context = new Proxy({ getImageData: () => ({ data: new Uint8ClampedArray() }) }, {
    get: (target, key) => Reflect.get(target, key) ?? (() => {}),
  });
  vi.stubGlobal('document', { createElement: () => ({ getContext: () => context }) });
  vi.stubGlobal('window', { innerHeight: 720 });
  vi.stubGlobal('self', globalThis);
  vi.stubGlobal('createImageBitmap', async () => ({ width: 1, height: 1 }));
  vi.spyOn(GLTFLoader.prototype, 'loadAsync').mockImplementation(function (this: GLTFLoader, url) {
    const bytes = readFileSync(resolve('public', url));
    return this.parseAsync(Uint8Array.from(bytes).buffer, '');
  });
});

afterAll(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function gear(id: string) {
  const data = loadAircraftData(id), player = new AircraftVisual(data);
  await player.load('', { cockpit: true });
  expect(player.source).toBe('glb');
  const ac = new Aircraft(data), origin = new FloatingOrigin(), state = ac.readState(newBodyState());
  const frame = player.modelFrame;
  const wheels = ac.gear.wheels.map(w => frame.getObjectByName(`wheel:${w.id}`)!);
  const advance = (compression: number, dt = 0, gearPos = 1, steering = 1, contact = gearPos === 1) => {
    ac.gearPos = gearPos;
    ac.gear.wheels.forEach((w, i) => {
      w.contact = contact;
      w.steer = steering * data.gear.units[i].steerMax_deg * Math.PI / 180;
      w.compression = compression;
      w.treadSpeed = 5;
    });
    player.update(ac, state, origin, dt);
    player.root.position.setScalar(0);
    player.root.quaternion.identity();
    player.root.updateMatrixWorld(true);
  };
  advance(0);
  return { data, player, frame, wheels, advance };
}

it.each(allAircraftIds())('%s: rolling tires stay on the loaded contact plane throughout suspension travel', async id => {
  const { data, player, wheels, advance } = await gear(id);
  const height = (wheel: THREE.Object3D) => new THREE.Box3().setFromObject(wheel, true).max.z;
  const extended = wheels.map(height);
  advance(0.11);
  wheels.forEach((wheel, i) => expect(extended[i] - height(wheel)).toBeCloseTo(0.11, 5));
  advance(0.11, 0, 1, 0, false);
  wheels.forEach((wheel, i) => {
    expect(height(wheel)).toBeCloseTo(extended[i], 5);
    expect(wheel.children.some(o => o.castShadow)).toBe(true);
  });
  for (const compression of [0, 0.14, 0.45, 0.05]) {
    advance(compression, 0.083);
    wheels.forEach((wheel, i) => {
      const u = data.gear.units[i];
      const target = u.attach_m[2] + u.length_m - Math.min(compression, u.stroke_m);
      expect(Math.abs(height(wheel) - target), u.id).toBeLessThan(0.002);
    });
  }
  player.dispose();
});

it.each(['f16c', 'f35a', 'f35b'])('%s: both torque links meet as the oleo shortens and the fork steers without rolling', async id => {
  const { player, frame, wheels, advance } = await gear(id);
  const top = frame.getObjectByName('gear:link-upper')!, bottom = frame.getObjectByName('gear:link-lower') as THREE.Mesh;
  const fork = frame.getObjectByName('gear:fork')!;
  bottom.geometry.computeBoundingBox();
  const length = -bottom.geometry.boundingBox!.min.z;
  const angle = top.rotation.y;
  for (const compression of [0, 0.14, 0.31]) {
    advance(compression, 0.12);
    const elbow = top.localToWorld(new THREE.Vector3(0, 0, length));
    const joint = bottom.localToWorld(new THREE.Vector3(0, 0, -length));
    expect(elbow.distanceTo(joint)).toBeLessThan(0.0001);
    expect(fork.rotation.z).toBe(wheels[0].rotation.z);
    expect(fork.rotation.y).toBe(0);
    expect(wheels[0].rotation.y).not.toBe(0);
  }
  expect(top.rotation.y).toBeLessThan(angle - 0.2);
  advance(0, 0, 0.85);
  expect(fork.rotation.z).toBe(0);
  expect(top.rotation.y).toBe(angle);
  advance(0, 0, 0);
  const visible: string[] = [];
  frame.traverseVisible(o => visible.push(o.name));
  expect(visible).not.toContain(fork.name);
  expect(visible).not.toContain(top.name);
  expect(visible.some(name => name.startsWith('wheel:'))).toBe(false);
  player.dispose();
});

it.each(['su27', 'su57'])('%s: the twin nose tires have separate grooved contact bands and share just two draw calls', async id => {
  const { player, wheels } = await gear(id);
  const wheel = wheels[0], tread = wheel.getObjectByName('wheel:tread') as THREE.Mesh;
  const extent = new THREE.Box3().setFromObject(tread, true);
  const radius = (extent.max.z - extent.min.z) / 2;
  const point = (y: number) => wheel.localToWorld(new THREE.Vector3(0, y, -2 * radius));
  const depth = (y: number) => new THREE.Raycaster(point(y), new THREE.Vector3(0, 0, 1)).intersectObject(tread)[0]?.distance;
  expect(depth(0)).toBeUndefined();
  for (const side of [-1, 1]) {
    const band = side * (id === 'su27' ? 0.161 : 0.182);
    expect(depth(band)).toBeGreaterThan(radius * 1.02);
    expect(depth(band - 0.015)).toBeCloseTo(radius, 3);
    expect(depth(band + 0.015)).toBeCloseTo(radius, 3);
  }
  expect(wheel.children).toHaveLength(2);
  player.dispose();
});

it.each([
  ['f16c', 'right', 'ExternalRightMainDoor'], ['f22a', 'right', 'gear_door_main_R'],
  ['su27', 'nose', 'HULL_Nose_Door_Rear_Ext'], ['su57', 'nose', 'right-front-gear-door-1'],
  ['su57', 'right', 'right-main-gear-door'],
])('%s: %s wheel clears %s on the way into the well', async (id, unit, name) => {
  const { player, frame, advance } = await gear(id);
  const wheel = frame.getObjectByName(`wheel:${unit}`)!, door = frame.getObjectByName(name) as THREE.Mesh;
  const wheelBox = new THREE.Box3().setFromObject(wheel, true);
  const r = (wheelBox.max.z - wheelBox.min.z) / 2;
  const extent = new THREE.Vector3(0.65 * r, 0.15 * r, 0.65 * r);
  const bands = (unit === 'nose' ? [-0.52, 0.52] : [0]).map(band =>
    new THREE.Box3(extent.clone().negate(), extent.clone()).translate(new THREE.Vector3(0, band * r, 0)));
  const triangles = door.geometry.index!, vertices = door.geometry.attributes.position;
  const face = new THREE.Triangle();
  for (let step = 1; step <= 50; step++) {
    advance(0, 0, step / 50);
    let shown = true;
    wheel.traverseAncestors(o => { if (!o.visible) shown = false; });
    if (!shown) continue;
    const local = wheel.matrixWorld.clone().invert().multiply(door.matrixWorld);
    for (let i = 0; i < triangles.count; i += 3) {
      face.a.fromBufferAttribute(vertices, triangles.getX(i)).applyMatrix4(local);
      face.b.fromBufferAttribute(vertices, triangles.getX(i + 1)).applyMatrix4(local);
      face.c.fromBufferAttribute(vertices, triangles.getX(i + 2)).applyMatrix4(local);
      if (bands.some(solid => solid.intersectsTriangle(face))) throw new Error(`${name} cuts into tire at ${2 * step}% travel`);
    }
  }
  player.dispose();
});

it.each([
  ['j20', 'gear_leg_nose'], ['f22a', 'gear_nose_1'], ['su27', 'UC_Nose_WGuard'], ['su57', 'front-strut'],
])('%s: the original fork or fairing follows the steering axle without changing shared GLB geometry', async (id, name) => {
  const { data, player, frame, wheels, advance } = await gear(id);
  const other = new AircraftVisual(data);
  await other.load('');
  const fork = frame.getObjectByName(name) as THREE.Mesh;
  const original = other.modelFrame.getObjectByName(name) as THREE.Mesh;
  expect(original.geometry.morphAttributes.position).toBeUndefined();
  expect(original.geometry.userData.shared).toBe(true);
  expect(fork.geometry).not.toBe(original.geometry);
  expect(other.modelFrame.getObjectByName('wheel:nose')).toBeUndefined();
  const relative = (i: number) => wheels[0].worldToLocal(fork.localToWorld(fork.getVertexPosition(i, new THREE.Vector3())));
  advance(0, 0, 1, 0);
  const points = Array.from({ length: fork.geometry.attributes.position.count }, (_, i) => relative(i));
  const low = points.findIndex(p => p.z > -0.05 && Math.abs(p.y) > 0.08);
  expect(low).toBeGreaterThanOrEqual(0);
  advance(0.13, 0, 1, -1);
  expect(relative(low).distanceTo(points[low])).toBeLessThan(0.001);
  player.dispose();
  other.dispose();
});
