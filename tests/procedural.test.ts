import { describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import { buildProceduralAircraft } from '../src/render/aircraft/ProceduralAircraft';
import { allAircraftIds, loadAircraftData } from './helpers/load';
import { CarrierView, wakeDimensions } from '../src/render/CarrierView';
import { Carrier } from '../src/sim/Carrier';
import { FloatingOrigin } from '../src/render/FloatingOrigin';
import { AirfieldView } from '../src/render/airfield/AirfieldView';
import { LAYOUTS } from '../src/world/airfieldLayout';
import * as privateModels from '../src/render/privateModels';
import { Ocean, seaSpectrum } from '../src/render/ocean/Ocean';
import { Sky } from '../src/render/sky/Sky';
import { CloudField } from '../src/render/sky/Clouds';
import { terrainHeightRaw } from '../src/world/terrainHeight';

it('wind turns and strengthens the surface spectrum; a stationary ship has no wake', () => {
  expect(seaSpectrum(0, 8).direction).toBeCloseTo(Math.PI / 2);
  expect(seaSpectrum(0, 0).slope).toBeLessThan(seaSpectrum(16, 0).slope);
  expect(seaSpectrum(0, 0).wavelength).toBeLessThan(seaSpectrum(16, 0).wavelength);
  expect(wakeDimensions(0).opacity).toBe(0);
  expect(wakeDimensions(4).length).toBeLessThan(wakeDimensions(12).length);
});

it('anchors foam in actual coastal bathymetry and reuses the map between grid moves', () => {
  const sky = new Sky(), ocean = new Ocean(sky, new CloudField(sky));
  ocean.update(0, 400, 0, -8192);
  const map = ocean.material.uniforms.uBathymetry.value as THREE.DataTexture;
  const { width, data } = map.image;
  const mid = (width - 1) / 2;
  const expected = THREE.MathUtils.clamp(-terrainHeightRaw(0, -8192) / 32, 0, 1);
  expect(data?.[mid * width + mid]).toBe(Math.round(255 * expected));
  expect(Array.from(data ?? []).some(v => v > 0 && v < 60)).toBe(true);
  const version = map.version;
  ocean.update(1, 400, 50, -8100);
  expect(map.version).toBe(version);
});

it('drops only the carrier visual root, and restores it when the camera moves alongside', () => {
  const scene = new THREE.Scene(), view = new CarrierView(scene, new Sky()), ship = new Carrier(20000, 0, 0);
  const origin = new FloatingOrigin();
  const state = view as unknown as { built: boolean; model: THREE.Group; wake: THREE.Mesh };
  state.built = true; state.model = new THREE.Group();
  state.wake = new THREE.Mesh(new THREE.PlaneGeometry(), new THREE.MeshBasicMaterial());
  view.update(ship, origin);
  expect(scene.children[0].position.y).toBeCloseTo(-31.392, 2);
  origin.set(20000, 0, 0);
  view.update(ship, origin);
  expect(scene.children[0].position.y).toBeCloseTo(0);
  expect(ship.north).toBe(20000);
});

it('drops loaded props about their own rotated field position, without dropping the procedural group twice', () => {
  const layout = LAYOUTS[1], f = layout.field, sky = new Sky(), view = new AirfieldView(layout, sky, new CloudField(sky), 1);
  const model = new THREE.Group(), pos = f.point(400, 90), origin = new FloatingOrigin();
  const mat = new THREE.MeshStandardMaterial();
  model.add(new THREE.Mesh(new THREE.BoxGeometry(), mat));
  view.enableAtmosphere();
  const state = view as unknown as { built: boolean; seenRuins: number; models: {name: string; done: boolean; place: (o: THREE.Object3D) => void}[] };
  state.built = true; state.seenRuins = 0;
  state.models.push({ name: 'fixture', done: false, place(o) { view.group.add(o); o.position.set(90, 2, -400); } });
  const load = vi.spyOn(privateModels, 'privateModel').mockReturnValue(model);
  try {
    for (const range of [10000, 20000, 0]) {
      origin.set(pos[0] - range, pos[1], 0);
      view.update(origin, origin.n, origin.e, 0, 0, 0);
      expect(model.position.y).toBeCloseTo(2 - range * range / 12742000);
      expect(view.group.position.y).toBe(f.elevation);
    }
    expect(mat.customProgramCacheKey()).toContain('local-atmosphere');
  } finally { load.mockRestore(); }
});

/**
 * The planform-driven procedural model (the fallback whenever a GLB is missing; the J-20 keeps a detailed one): every
 * control effector in the planform gets a node on its hinge line with the documented rotation sense, the gear
 * units are mapped, and the overall dimensions match the data file.
 */
for (const id of allAircraftIds()) {
  const data = loadAircraftData(id);
  if (!data.geometry.planform) continue;
  describe(`procedural model (${id})`, () => {
    const { object, nodes } = buildProceduralAircraft(data);
    it('size matches the planform (nose, length, span)', () => {
      const pf = data.geometry.planform!;
      const box = new THREE.Box3().setFromObject(object);
      // the datum may be anywhere: compare with the planform itself (catalogue spans may include tip rails)
      const xs = pf.fuselage.stations.map((s) => s.x_m);
      const xNose = Math.max(...xs),
        len = xNose - Math.min(...xs);
      const span = Math.max(
        ...pf.surfaces.filter((s) => s.kind !== 'vtail' && s.kind !== 'ventral').map((s) => 2 * (Math.abs(s.rootLE_m[1]) + s.span_m * Math.cos((s.dihedral_deg * Math.PI) / 180))),
      );
      expect(Math.abs(box.max.x - xNose)).toBeLessThan(0.5);
      expect(box.max.x - box.min.x).toBeGreaterThan(0.97 * len);
      expect(box.max.x - box.min.x).toBeLessThan(1.15 * len);
      expect(box.max.y - box.min.y).toBeGreaterThan(0.97 * span);
      expect(box.max.y - box.min.y).toBeLessThan(1.05 * span);
      // and the planform itself is consistent with the catalogue length (within 10 %)
      expect(len).toBeGreaterThan(0.9 * data.geometry.length_m);
    });
    it('every control effector has a node whose hinge gives the documented rotation sense', () => {
      for (const s of data.geometry.planform!.surfaces)
        for (const c of s.controls ?? []) {
          const n = nodes[c.effector];
          expect(n, c.effector).toBeDefined();
          expect(object.getObjectByName(n.node as string), c.effector).toBeDefined();
          const [p1, p2] = n.hinge!;
          const ax = new THREE.Vector3(p2[0] - p1[0], p2[1] - p1[1], p2[2] - p1[2]).normalize();
          const vertical = s.kind === 'vtail' || s.kind === 'ventral';
          // horizontal TE / all-moving: TE down = +rotation about +y; LE devices & LEVCON: about −y; fins: TE left about +z
          if (vertical) expect(ax.z, c.effector).toBeGreaterThan(0.5);
          else if (c.edge === 'le' || s.kind === 'levcon') expect(ax.y, c.effector).toBeLessThan(-0.5);
          else expect(ax.y, c.effector).toBeGreaterThan(0.5);
        }
    });
    it('gear units are mapped and retract', () => {
      const gearNodes = Object.values(nodes).filter((n) => n.drive === 'gear');
      expect(gearNodes.length).toBe(data.gear.units.length);
      for (const n of gearNodes) expect(Math.abs(n.angle_deg ?? 0)).toBeGreaterThan(45);
    });
  });
}
