import * as THREE from 'three';
import { expect, it } from 'vitest';
import { buildPowerplantDisplay } from '../src/render/aircraft/PowerplantDisplay';
import { allAircraftIds, loadAircraftData } from './helpers/load';

function fromAbove(group: THREE.Group, x: number, y: number) {
  const ray = new THREE.Raycaster(new THREE.Vector3(x, y, -3), new THREE.Vector3(0, 0, 1));
  return ray.intersectObject(group)[0]?.object.name;
}

it.each(allAircraftIds())('%s: the display batches its opaque, vertex-coloured parts across the whole airframe', id => {
  const group = buildPowerplantDisplay(loadAircraftData(id));
  let draws = 0, triangles = 0;
  group.traverseVisible(o => {
    if (!(o instanceof THREE.Mesh)) return;
    expect(o.material).toBeInstanceOf(THREE.MeshStandardMaterial);
    expect(o.material.vertexColors).toBe(true);
    expect(o.material.transparent).toBe(false);
    const { position, color, normal } = o.geometry.attributes;
    expect(color.count).toBe(position.count);
    expect(normal.count).toBe(position.count);
    for (const attr of [position, normal, color]) expect(attr.array.every(Number.isFinite)).toBe(true);
    draws++;
    triangles += (o.geometry.index?.count ?? position.count) / 3;
  });
  expect(draws).toBeGreaterThan(0);
  expect(draws).toBeLessThanOrEqual(3);
  expect(triangles).toBeLessThanOrEqual(30000);
});

it.each(allAircraftIds())('%s: each body-space engine has a visible face, open rotor slices and a closed aft casing', id => {
  const data = loadAircraftData(id), display = buildPowerplantDisplay(data);
  const bounds = new THREE.Box3().setFromObject(display, true);
  const { engines, stovl } = data.propulsion;
  const front = stovl ? stovl.liftFan_m[0] - 1 : bounds.max.x + 0.3;
  const z = bounds.getCenter(new THREE.Vector3()).z;
  const station = (t: number) => THREE.MathUtils.lerp(bounds.max.x, bounds.min.x, t);
  expect(bounds.max.x).toBeLessThan(data.geometry.pilotEye_m[0] - 0.9);
  for (const { pos_m: [x, y] } of engines) {
    expect(bounds.min.x - x).toBeGreaterThan(0);
    expect(bounds.min.x - x).toBeLessThan(1.3);
    const face = new THREE.Raycaster(new THREE.Vector3(front, y, z), new THREE.Vector3(-1, 0, 0));
    expect(face.intersectObject(display)[0]?.object.name).toBe('powerplant:rotors');
    const visible = [0.22, 0.29, 0.36, 0.43, 0.5].filter(t => fromAbove(display, station(t), y) === 'powerplant:rotors');
    expect(visible.length).toBeGreaterThanOrEqual(2);
    expect(fromAbove(display, station(0.9), y)).toBe('powerplant:casing');
  }
  if (engines.length === 2) expect(fromAbove(display, station(0.36), 0)).toBeUndefined();
});

it('only the vertical-fan variant adds an upward-facing wheel and rim behind the cockpit', () => {
  const data = loadAircraftData('f35b'), [x, y] = data.propulsion.stovl!.liftFan_m;
  const display = buildPowerplantDisplay(data);
  expect(fromAbove(display, x, y + 0.12)).toBe('powerplant:rotors');
  expect(fromAbove(display, x, y + 0.61)).toBe('powerplant:casing');
  expect(fromAbove(buildPowerplantDisplay(loadAircraftData('f35a')), x, y + 0.12)).toBeUndefined();
});
