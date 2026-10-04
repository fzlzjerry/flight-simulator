import { describe, expect, it } from 'vitest';
import { Aircraft } from '../src/sim/Aircraft';
import { allAircraftIds, loadAircraftData, loadWeapons } from './helpers/load';
import { trimLevel } from '../src/sim/trim';
import { neutralCommand } from '../src/sim/control';
import { newBodyState } from '../src/sim/body/RigidBody6DOF';
import { Vec3 } from '../src/sim/math/vec3';

const catalog = loadWeapons();

/** drag force along the flight path (N) at 250 m/s, 3000 m, level, α 3° */
function dragAt(ac: Aircraft): number {
  const s = newBodyState();
  s.pos.set(0, 0, -3000);
  s.vel.set(250 * Math.cos(0.05), 0, 250 * Math.sin(0.05));
  const out = { F: new Vec3(), M: new Vec3() };
  ac.computeForces(s, ac.effPos, out, null);
  // drag = −F · v̂ (gravity in body axes along v̂ removed: level flight, quat identity → gravity is +z body)
  const vx = Math.cos(0.05),
    vz = Math.sin(0.05);
  const g = ac.massModel.mass * 9.80665 * 0.9990574; // gravity at 3 km, along +z
  return -(out.F.x * vx + (out.F.z - g) * vz);
}

describe('stores', () => {
  it('every weapon file parses; every aircraft has stores whose loadouts are valid', () => {
    expect(Object.keys(catalog).length).toBeGreaterThanOrEqual(13);
    for (const id of allAircraftIds()) {
      const data = loadAircraftData(id);
      expect(data.stores, id).toBeDefined();
      const ac = new Aircraft(data);
      for (const name of ac.stores.loadoutNames) {
        expect(() => ac.loadStores(name, catalog), `${id} ${name}`).not.toThrow();
        expect(ac.stores.stations.some((s) => s.weapon)).toBe(true);
      }
      if (data.stores?.gun) expect(catalog[data.stores.gun.type]?.kind).toBe('gun');
      for (const s of data.stores!.stations) if (s.bay) expect(data.stores!.bays.some((b) => b.id === s.bay), `${id} ${s.id}`).toBe(true);
    }
  });

  it('an aircraft starts clean; a loadout adds its mass at the stations, a launch takes it off', () => {
    const ac = new Aircraft(loadAircraftData('f16c'));
    const m0 = ac.massModel.mass;
    expect(ac.stores.masses).toHaveLength(0);
    ac.loadStores(undefined, catalog);
    const added = ac.stores.stations.reduce((a, s) => a + (s.weapon?.mass_kg ?? 0), 0);
    expect(added).toBeCloseTo(2 * 161.5 + 2 * 85 + 2 * 161.5, 6);
    const ammunition = ac.stores.masses.find((m) => m.id === 'gun-ammunition')!.mass;
    expect(ammunition).toBeGreaterThan(0);
    expect(ac.massModel.mass - m0).toBeCloseTo(added + ammunition, 6);
    const w = ac.releaseStore('tipL');
    expect(w?.id).toBe('aim120c');
    expect(ac.massModel.mass - m0).toBeCloseTo(added + ammunition - 161.5, 6);
    // a wingtip missile gone: the CG moves toward the right wing
    expect(ac.massModel.cg.y).toBeGreaterThan(0);
    expect(ac.releaseStore('tipL')).toBeNull();
  });

  it('external stores add drag; internal ones do not, until the bay opens', () => {
    const f16 = new Aircraft(loadAircraftData('f16c'));
    const clean = dragAt(f16);
    f16.loadStores(undefined, catalog);
    const armed = dragAt(f16);
    console.log(`REPORT stores drag f16c: clean ${(clean / 1000).toFixed(2)} kN, six missiles ${(armed / 1000).toFixed(2)} kN`);
    expect(armed).toBeGreaterThan(clean * 1.03);

    const f22 = new Aircraft(loadAircraftData('f22a'));
    const c22 = dragAt(f22);
    f22.loadStores(undefined, catalog);
    expect(dragAt(f22)).toBeCloseTo(c22, 0);
    f22.stores.setBay('main', true);
    for (let i = 0; i < 0.3 * 240; i++) f22.stores.step(1 / 240);
    const half = f22.stores.bays.find((b) => b.id === 'main')!.open;
    expect(half).toBeGreaterThan(0.4);
    expect(half).toBeLessThan(0.6);
    for (let i = 0; i < 0.4 * 240; i++) f22.stores.step(1 / 240);
    expect(f22.stores.bays.find((b) => b.id === 'main')!.open).toBe(1);
    const open = dragAt(f22);
    console.log(`REPORT stores drag f22a: clean ${(c22 / 1000).toFixed(2)} kN, main bay open ${(open / 1000).toFixed(2)} kN, RCS added ${f22.stores.rcsAdded.toFixed(1)} m²`);
    expect(open).toBeGreaterThan(c22 * 1.03);
    expect(f22.stores.rcsAdded).toBeGreaterThan(1);
  });

  it('a loaded F-16 trims and flies straight and level (stores mass and drag through the physics)', () => {
    const ac = new Aircraft(loadAircraftData('f16c'));
    ac.loadStores(undefined, catalog);
    const r = trimLevel(ac, { alt: 3000, V: 250 });
    expect(r.converged).toBe(true);
    ac.spawn({ pos: [0, 0, -3000], V: 250, heading: 0, alpha: r.alpha, beta: r.beta, power: r.power, u: r.u });
    ac.freezeFuel = true;
    const cmd = { ...neutralCommand(), throttle: r.lever };
    for (let i = 0; i < 20 * 240; i++) ac.step(1 / 240, cmd);
    expect(ac.crashed).toBe(false);
    expect(Math.abs(ac.obs.alt - 3000)).toBeLessThan(30);
    expect(Math.abs(ac.obs.V - 250)).toBeLessThan(3);
    // the asymmetric launch: one wingtip AIM-120 gone, the jet keeps its wings level (the FCS trims the roll)
    ac.releaseStore('tipL');
    for (let i = 0; i < 10 * 240; i++) ac.step(1 / 240, cmd);
    expect(Math.abs(ac.obs.roll)).toBeLessThan(0.1);
  });
});
