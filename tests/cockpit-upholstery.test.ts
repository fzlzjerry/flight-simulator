import * as THREE from 'three';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { CockpitShell, TUB } from '../src/render/aircraft/CockpitShell';
import { Aircraft } from '../src/sim/Aircraft';
import { allAircraftIds, loadAircraftData } from './helpers/load';

beforeAll(() => {
  const context = new Proxy({ getImageData: () => ({ data: new Uint8ClampedArray() }) }, {
    get: (obj, key) => Reflect.get(obj, key) ?? (() => {}),
  });
  vi.stubGlobal('document', { createElement: () => ({ getContext: () => context }) });
});

afterAll(() => vi.unstubAllGlobals());

it.each(allAircraftIds())('%s: upholstered seat, lined tub and console hardware clear the flight panel', id => {
  const data = loadAircraftData(id);
  const shell = new CockpitShell(data), root = shell.group;
  const eye = new THREE.Vector3(...data.geometry.pilotEye_m);
  root.updateMatrixWorld(true);
  const part = (name: string) => root.getObjectByName(`cockpit:${name}`) as THREE.Mesh;
  const seat = part('seat'), tub = part('liner'), throttle = part('throttle'), consoles = part('consoles');
  const additions = [seat, tub, throttle, consoles, part('legends')];
  const range = (object: THREE.Mesh, origin: number[], direction: number[]) => {
    const source = new THREE.Vector3().fromArray(origin).add(eye);
    return new THREE.Raycaster(source, new THREE.Vector3().fromArray(direction)).intersectObject(object)[0]?.distance;
  };
  for (const side of [-1, 1]) {
    const cushion = range(seat, [0, 0, 0.22], [-1, 0, 0]);
    const webbing = range(seat, [0, side * 0.108, 0.22], [-1, 0, 0]);
    expect(webbing).toBeLessThan(cushion - 0.004);
    expect(webbing).toBeGreaterThan(0.1);
    expect(range(tub, [0, 0, 0.36], [0, side, 0])).toBeLessThan(TUB.halfWidth);
    expect(range(tub, [-0.68, side * 0.21, 0], [0, 0, 1])).toBeLessThan(0.25);
  }
  const clasp = range(seat, [0.078, 0, 0], [0, 0, 1]);
  expect(clasp).toBeLessThan(range(seat, [0.16, 0, 0], [0, 0, 1]) - 0.035);
  expect(range(tub, [0.31, 0, 0], [0, 0, 1])).toBeCloseTo(TUB.floor - 0.011, 3);
  expect(range(tub, [0, 0, 0.52], [-1, 0, 0])).toBeLessThan(TUB.aft);
  const knob = [0.333, -0.368, 0];
  expect(range(consoles, knob, [0, 0, 1])).toBeLessThan(range(part('legends'), knob, [0, 0, 1]) - 0.025);

  const tint = root.getObjectsByProperty('name', 'cockpit:tint');
  expect(tint).toHaveLength(1);
  expect(part('tint').geometry).toBeInstanceOf(THREE.SphereGeometry);
  const ac = new Aircraft(data);
  shell.resetPages(true);
  const start = throttle.position.x;
  ac.cmd.throttle = data.propulsion.throttle.max;
  shell.update(ac, null, null, 'metric');
  root.updateMatrixWorld(true);
  expect(throttle.position.x - start).toBeCloseTo(0.2);
  const lever = new THREE.Box3().setFromObject(throttle, true), chair = new THREE.Box3().setFromObject(seat, true);
  expect(lever.max.y).toBeLessThan(chair.min.y);
  expect(lever.min.z - eye.z).toBeLessThan(0.38);

  let meshes = 0, triangles = 0;
  root.traverseVisible(o => {
    if (!(o instanceof THREE.Mesh)) return;
    expect(Array.isArray(o.material)).toBe(false);
    meshes++;
    triangles += (o.geometry.index?.count ?? o.geometry.attributes.position.count) / 3;
    if (!(o.geometry instanceof THREE.PlaneGeometry) || o.position.x < eye.x + 0.5) return;
    const points = o.geometry.attributes.position;
    for (let i = 0; i <= points.count; i++) {
      const target = new THREE.Vector3();
      if (i < points.count) target.fromBufferAttribute(points, i);
      const delta = o.localToWorld(target).sub(eye);
      const ray = new THREE.Raycaster(eye, delta.clone().normalize(), 0, delta.length());
      expect(ray.intersectObjects(additions), o.name).toHaveLength(0);
    }
  });
  expect(meshes).toBeLessThanOrEqual(34);
  expect(triangles).toBeLessThan(56000);
});
