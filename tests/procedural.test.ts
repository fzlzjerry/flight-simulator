import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { buildProceduralAircraft } from '../src/render/aircraft/ProceduralAircraft';
import { allAircraftIds, loadAircraftData } from './helpers/load';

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
