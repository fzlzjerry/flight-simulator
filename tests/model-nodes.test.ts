import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { axesToQuaternion } from '../src/render/frames';
import { fromOffsets, placed, tipTrailingEdge } from '../src/render/aircraft/placement';
import { allAircraftIds, loadAircraftData } from './helpers/load';

/**
 * Converted models' node maps (`model.nodes`, hinge lines in model space): taken into the body frame with the
 * model transform, every control surface rotates with the documented sense (docs/data-format.md: horizontal
 * surfaces TE down, leading-edge devices LE down, vertical surfaces TE left for a positive deflection), and every
 * drive is one the visual knows.
 */
const HORIZONTAL = /^(stab|ail|flaperon|elevon|canard)/;
const LEADING = /^(lef|levcon)/;
const VERTICAL = /^(vtail|rudder)/;

for (const id of allAircraftIds()) {
  const data = loadAircraftData(id);
  const m = data.model;
  if (!m) continue;
  describe(`model node map (${id})`, () => {
    const q = axesToQuaternion(m.transform.axes as [string, string, string]);
    const effectors = new Set(data.effectors.map((e) => e.id));
    it('control-surface hinges rotate with the documented sense', () => {
      let checked = 0;
      for (const [name, n] of Object.entries(m.nodes)) {
        if (!effectors.has(n.drive) || !n.hinge || n.scale) continue;
        const [p1, p2] = n.hinge.map((p) => new THREE.Vector3().fromArray(p));
        // body-frame rotation axis of a positive deflection
        const a = p2.sub(p1).applyQuaternion(q).normalize().multiplyScalar(Math.sign(n.gain ?? 1));
        const what = `${name} (${n.drive})`;
        if (HORIZONTAL.test(n.drive)) expect(a.y, what).toBeGreaterThan(0.2);
        else if (LEADING.test(n.drive)) expect(a.y, what).toBeLessThan(-0.2);
        else if (VERTICAL.test(n.drive)) expect(a.z, what).toBeGreaterThan(0.2);
        else continue;
        checked++;
      }
      expect(checked).toBeGreaterThan(0);
    });
    it('thrust-vectoring nozzles swivel in the same (canted) plane and sense as the thrust vector', () => {
      for (const e of data.propulsion.engines) {
        if (!e.tvc?.pitchEffector) continue;
        const c = ((e.tvc.planeCant_deg ?? 0) * Math.PI) / 180;
        // physics: +deflection rotates the thrust (and the nozzle) about e_p = (0, cos c, sin c) → exit down/inboard
        const ep = new THREE.Vector3(0, Math.cos(c), Math.sin(c));
        for (const [name, n] of Object.entries(m.nodes)) {
          if (n.drive !== e.tvc.pitchEffector || !n.hinge || n.scale) continue;
          const [p1, p2] = n.hinge.map((p) => new THREE.Vector3().fromArray(p));
          const a = p2.sub(p1).applyQuaternion(q).normalize().multiplyScalar(Math.sign(n.gain ?? 1));
          expect(a.dot(ep), `${name} (${n.drive})`).toBeGreaterThan(0.98);
        }
      }
    });
    it('every drive is an effector, a gear unit, a weapon bay or a known model drive', () => {
      const units = new Set(data.gear.units.map((u) => u.id));
      for (const [name, n] of Object.entries(m.nodes)) {
        const d = n.drive;
        // the 0..1 drives of AircraftVisual.driveValue; the lift-system ones only with a lift system
        const ok =
          effectors.has(d) ||
          ['gear', 'canopy', 'nozzleArea'].includes(d) ||
          (!!data.propulsion.stovl && ['stovl', 'liftFan'].includes(d)) ||
          (d.startsWith('gearCompression:') && units.has(d.slice(16))) ||
          (d.startsWith('bay:') && !!data.stores?.bays.some((b) => b.id === d.slice(4)));
        expect(ok, `${name}: drive ${d}`).toBe(true);
      }
    });
  });
}

describe('drawn surfaces', () => {
  const wing = loadAircraftData('j20').geometry.planform!.surfaces.find((s) => s.kind === 'wing')!;
  it('the aero wing tip trailing edge is where the data puts the wingtip vortex anchors', () => {
    const tips = loadAircraftData('j20').effects!.wingtips_m!;
    for (const [i, side] of [[0, -1], [1, 1]] as const) {
      const t = tipTrailingEdge(wing, side);
      for (let k = 0; k < 3; k++) expect(t[k]).toBeCloseTo(tips[i][k], 3);
    }
  });
  it('drawn geometry replaces the planform fields, then the offset moves the root', () => {
    const d = placed(wing, { wing: { sweepLE_deg: 50, tipChord_m: 1, offset_m: [-1, 0, 0.5] } });
    expect(d.sweepLE_deg).toBe(50);
    expect(d.tipChord_m).toBe(1);
    expect(d.rootChord_m).toBe(wing.rootChord_m);
    expect(d.rootLE_m).toEqual([wing.rootLE_m[0] - 1, wing.rootLE_m[1], wing.rootLE_m[2] + 0.5]);
    expect(placed(wing, fromOffsets({ wing: [-1.3, 0, 0] })).rootLE_m[0]).toBeCloseTo(wing.rootLE_m[0] - 1.3, 9);
    expect(placed(wing, undefined)).toBe(wing);
  });
});
