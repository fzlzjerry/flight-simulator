import { expect, it } from 'vitest';
import * as THREE from 'three';
import { AircraftVisual } from '../src/render/aircraft/AircraftVisual';
import { FloatingOrigin } from '../src/render/FloatingOrigin';
import { Aircraft } from '../src/sim/Aircraft';
import { newBodyState } from '../src/sim/body/RigidBody6DOF';
import { allAircraftIds, loadAircraftData } from './helpers/load';
import { loadLocalModels } from './helpers/aircraft-view';

loadLocalModels();

const counts: Record<string, number> = { f16c: 3, f22a: 4, f35a: 4, f35b: 4, j20: 3, su27: 1, su57: 4 };

it.each(allAircraftIds())('%s: the close-up liners stay inside the original doors and clear the moving gear', async id => {
  const data = loadAircraftData(id);
  const player = new AircraftVisual(data), other = new AircraftVisual(data);
  await player.load('', { cockpit: true });
  await other.load('');
  expect(player.source).toBe('glb');
  expect(other.modelFrame.getObjectByName('gear:liner')).toBeUndefined();
  const frame = player.modelFrame;
  const liners = frame.getObjectsByProperty('name', 'gear:liner') as THREE.Mesh[];
  expect(liners).toHaveLength(counts[id]);
  const ac = new Aircraft(data), origin = new FloatingOrigin(), state = ac.readState(newBodyState());
  const camera = new THREE.PerspectiveCamera();
  const probe = new THREE.Mesh(undefined, new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }));
  const ray = new THREE.Raycaster();
  let triangles = 0;
  for (const liner of liners) {
    const lod = liner.parent as THREE.LOD, door = lod.parent as THREE.Mesh;
    expect(door.parent?.name).toMatch(/^pivot:gear.*door/i);
    expect((other.modelFrame.getObjectByName(door.name) as THREE.Mesh).geometry).toBe(door.geometry);
    expect(liner.castShadow).toBe(false);
    expect(liner.receiveShadow).toBe(true);
    expect(liner.geometry.groups).toHaveLength(0);
    expect(Array.isArray(liner.material)).toBe(false);
    expect(liner.geometry.attributes.position.array.every(Number.isFinite)).toBe(true);
    triangles += liner.geometry.index!.count / 3;
    for (const distance of [70, 3]) {
      lod.getWorldPosition(camera.position);
      camera.position.z += distance;
      camera.updateMatrixWorld();
      lod.update(camera);
      expect(liner.visible).toBe(distance === 3);
    }
  }
  expect(triangles).toBeLessThan(7000);
  const travel = Array.from({ length: 21 }, (_, step) => [step / 20, 0]);
  for (const [t, load] of [...travel, [1, 0.3], [1, 0.6], [1, 0.85], [1, 1], [0.01, 0], [0, 0]]) {
    ac.gearPos = t;
    ac.gear.wheels.forEach((w, i) => {
      w.contact = load > 0;
      w.compression = data.gear.units[i].stroke_m * load;
      w.steer = load * data.gear.units[i].steerMax_deg * Math.PI / 180;
    });
    player.update(ac, state, origin, 0);
    player.root.position.setScalar(0);
    player.root.quaternion.identity();
    player.root.updateMatrixWorld(true);
    const gear = new Set<THREE.Mesh>();
    frame.traverseVisible(o => {
      if (!(o instanceof THREE.Mesh)) return;
      o.traverseAncestors(p => {
        if (/^pivot:gear/i.test(p.name) && !/door/i.test(p.name)) gear.add(o);
      });
    });
    const moving = [...gear];
    for (const liner of liners) {
      const lod = liner.parent!, door = lod.parent as THREE.Mesh;
      ray.ray.direction.set(0, 0, -1).transformDirection(liner.matrixWorld);
      if (t === 0) expect(ray.ray.direction.z).toBeGreaterThan(0.4);
      if (t < 0.02) expect(lod.visible).toBe(false);
      if (t === 1) expect(lod.visible).toBe(true);
      if (!lod.visible) continue;
      probe.geometry = door.geometry;
      probe.matrixWorld.copy(door.matrixWorld);
      const points = liner.geometry.attributes.position;
      for (let i = 0; i < points.count; i += 43) {
        ray.ray.origin.fromBufferAttribute(points, i).applyMatrix4(liner.matrixWorld);
        ray.far = 0.06;
        const skin = ray.intersectObject(probe, false)[0];
        if (!skin) throw new Error(`${door.name}: liner misses its door at ${t}`);
        ray.far = skin.distance;
        const hit = ray.intersectObjects(moving, false)[0];
        if (hit) throw new Error(`${door.name}: ${hit.object.name} crosses the liner at ${t}`);
      }
    }
  }
  probe.material.dispose();
  player.dispose();
  other.dispose();
});
