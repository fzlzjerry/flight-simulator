import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { AircraftVisual } from '../src/render/aircraft/AircraftVisual';
import { NavLights } from '../src/render/effects/NavLights';
import { FloatingOrigin } from '../src/render/FloatingOrigin';
import { Aircraft } from '../src/sim/Aircraft';
import { newBodyState } from '../src/sim/body/RigidBody6DOF';
import { allAircraftIds, loadAircraftData } from './helpers/load';

type StandardMesh = THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>;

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

function visible(o: THREE.Object3D): boolean {
  return o.visible && (!o.parent || visible(o.parent));
}

for (const id of allAircraftIds()) {
  describe(`player airframe (${id})`, () => {
    for (const source of ['glb', 'procedural'] as const) {
      it(`${source}: attaches seals, steers and rolls on the original gear pivots`, async () => {
        const data = loadAircraftData(id);
        if (source === 'procedural') data.model = undefined;
        const visual = new AircraftVisual(data);
        await visual.load('', { cockpit: true });
        expect(visual.source).toBe(source);
        expect(visual.missingNodes).toEqual([]);
        const seal = visual.modelFrame.getObjectByName('canopy:seal')!;
        expect(seal.parent?.name).toMatch(/glass|canopy/i);
        visual.setCockpitView(true);
        expect(visible(seal)).toBe(false);
        visual.setCockpitView(false);
        expect(visible(seal)).toBe(true);

        const ac = new Aircraft(data), origin = new FloatingOrigin(), state = ac.readState(newBodyState());
        const wheels = ac.gear.wheels.map(w => visual.modelFrame.getObjectByName(`wheel:${w.id}`)!);
        const radii = wheels.map(w => new THREE.Box3().setFromObject(w, true).getSize(new THREE.Vector3()).z / 2);
        for (const w of ac.gear.wheels) {
          w.contact = true;
          w.treadSpeed = 2;
          w.steer = w.id === 'nose' ? 0.23 : 0;
        }
        ac.gearPos = 1;
        visual.update(ac, state, origin, 0.1);
        const centres = wheels.map(w => w.getWorldPosition(new THREE.Vector3()));
        if (data.model?.nodes.gearStrokeNose) ac.gear.wheels[0].compression = 0.08;
        visual.update(ac, state, origin, 0);
        wheels.forEach((wheel, i) => {
          expect(visible(wheel)).toBe(true);
          expect(wheel.rotation.y).toBeCloseTo(-0.2 / radii[i]);
          expect(wheel.rotation.z).toBe(ac.gear.wheels[i].steer);
          expect(!!wheel.getObjectByName('wheel:flange')).toBe(!data.model?.authoredPbr);
        });
        if (data.model?.nodes.gearStrokeNose) {
          expect(wheels[0].getWorldPosition(new THREE.Vector3()).distanceTo(centres[0])).toBeCloseTo(0.08);
        }
        ac.gearPos = 0;
        visual.update(ac, state, origin, 0);
        wheels.forEach((wheel, i) => {
          expect(visible(wheel)).toBe(false);
          expect(wheel.getWorldPosition(new THREE.Vector3()).distanceTo(centres[i])).toBeGreaterThan(0.05);
        });
        visual.dispose();
      });
    }

    it('keeps navigation sectors on the fitted lenses and extinguishes the pulsing beacon with the lights', async () => {
      const visual = new AircraftVisual(loadAircraftData(id));
      await visual.load('', { cockpit: true });
      const tips = [visual.anchors.wingtip0.position, visual.anchors.wingtip1.position];
      const nav = new NavLights(visual.root, tips, new THREE.Vector3(-25, 0, 0));
      const camera = new THREE.PerspectiveCamera();
      camera.position.set(20, -30, -5);
      nav.update(camera, visual.root);
      visual.updateExteriorLights(true, 0.07);
      visual.root.updateMatrixWorld(true);
      const beacon = (visual.root.getObjectByName('lamp:beacon:lens') ?? visual.root.getObjectByName('AntiCollisionStrobe')) as StandardMesh;
      const flash = visual.root.getObjectByName('navLight:beacon')!;
      expect(visible(flash)).toBe(true);
      expect(beacon.material.emissiveIntensity).toBeGreaterThan(1);
      const glows = visual.root.getObjectsByProperty('name', 'navLight');
      for (const [i, name] of ['port', 'starboard', 'tail'].entries()) {
        const original = i === 0 ? 'lights-mesh_1' : 'lights-mesh';
        const lens = (visual.root.getObjectByName(`lamp:${name}:lens`) ?? visual.root.getObjectByName(original)) as StandardMesh;
        const box = new THREE.Box3().setFromObject(lens, true);
        expect(box.distanceToPoint(glows[i].position)).toBeLessThan(0.04);
        expect(lens.material.emissiveIntensity > 0).toBe(i === 0);
      }
      visual.updateExteriorLights(true, 0.6);
      expect(beacon.material.emissiveIntensity).toBe(0);
      expect(visible(flash)).toBe(false);
      visual.updateExteriorLights(false, 0.07);
      expect(beacon.material.emissiveIntensity).toBe(0);
      expect(visible(flash)).toBe(false);
      nav.dispose();
      visual.dispose();
    });
  });
}

it.each(['j20', 'su57'])('%s: an open nozzle now ends at a turbine and follows its own engine heat', async (id) => {
  const data = loadAircraftData(id);
  const visual = new AircraftVisual(data), ac = new Aircraft(data);
  await visual.load('', { cockpit: true });
  visual.root.updateMatrixWorld(true);
  const cores = data.propulsion.engines.map(({ pos_m: [x, y, z] }) => {
    const ray = new THREE.Raycaster(new THREE.Vector3(x - 2, y, z), new THREE.Vector3(1, 0, 0));
    const face = ray.intersectObject(visual.modelFrame)[0].object;
    expect(face.name).toBe('exhaust:turbine');
    return face.parent as StandardMesh;
  });
  const origin = new FloatingOrigin(), state = ac.readState(newBodyState());
  ac.engines[0].power = 48;
  ac.engines[0].thrust = 10000;
  visual.update(ac, state, origin, 0);
  expect(cores[0].material.emissiveIntensity).toBeGreaterThan(0);
  expect(cores[1].material.emissiveIntensity).toBe(0);
  ac.engines[0].thrust = 0;
  visual.update(ac, state, origin, 0);
  expect(cores[0].material.emissiveIntensity).toBe(0);
  visual.dispose();
});

it('keeps the swivel nozzle attached and does not alter a second copy of the same GLB', async () => {
  const data = loadAircraftData('f35b');
  const player = new AircraftVisual(data), other = new AircraftVisual(data);
  await player.load('', { cockpit: true });
  player.updateExteriorLights(true, 0.07);
  await other.load('');
  const core = player.modelFrame.getObjectByName('exhaust:stator')!;
  expect(player.modelFrame.getObjectByName('pivot:nozzleSwivel')?.getObjectByName(core.name)).toBe(core);
  expect(other.modelFrame.getObjectByName(core.name)).toBeUndefined();
  const lamp = (visual: AircraftVisual) => visual.modelFrame.getObjectByName('lights-mesh_1') as StandardMesh;
  expect(lamp(other).geometry).toBe(lamp(player).geometry);
  expect(lamp(other).material.emissive.getHex()).toBe(0);
  expect(lamp(player).material.emissive.getHex()).not.toBe(0);
  player.dispose();
  other.dispose();
});
