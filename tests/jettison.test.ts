import { describe, expect, it } from 'vitest';
import { Aircraft } from '../src/sim/Aircraft';
import { Battlespace } from '../src/sim/combat/Battlespace';
import { catalog, DT, engagement, jet, prepare, run } from './helpers/combat';
import { loadAircraftData } from './helpers/load';

/** A deliberately mixed fixture exercises the carriage boundary without inventing a production loadout. */
function mixedCarriage() {
  const data = loadAircraftData('f22a');
  data.stores!.stations.push(
    { id: 'externalL', pos_m: [-7, -4, 0.4], launch: 'rail', types: ['aim9x'] },
    { id: 'externalR', pos_m: [-7, 4, 0.4], launch: 'eject', types: ['ecm-pod'] },
  );
  const ac = new Aircraft(data);
  ac.loadStores({ mainL3: 'aim120c', externalL: 'aim9x', externalR: 'ecm-pod' }, catalog);
  ac.spawn({ pos: [0, 0, -3000], V: 220, heading: 0 });
  const b = new Battlespace(), own = b.add(ac, 0, 'mixed', null);
  return { b, own };
}

describe('emergency external missile jettison', () => {
  it('removes external missile mass and drag at once, retaining equipment and gun ammunition', () => {
    const b = new Battlespace(), own = jet(b, 'f16c', 0);
    own.ac.loadStores({ tipL: 'aim120c', outerR: 'aim9x', midL: 'ecm-pod' }, catalog);
    const mass = own.ac.massModel.mass, version = own.ac.stores.version, rounds = own.ac.stores.gun!.rounds;
    const drag = own.ac.stores.drag.reduce((sum, d) => sum + d.area, 0);
    const result = own.weapons.jettisonExternal();
    expect(result.reason).toBe('released'); expect(result.count).toBe(2);
    expect(result.items.map((item) => item.stationId)).toEqual(['tipL', 'outerR']);
    expect(result.items.every((item) => item.name.length > 0)).toBe(true);
    expect(own.ac.massModel.mass).toBeCloseTo(mass - result.mass_kg, 6);
    expect(own.ac.stores.drag.reduce((sum, d) => sum + d.area, 0)).toBeLessThan(drag);
    expect(own.ac.stores.stations.find((s) => s.id === 'midL')!.equipment?.id).toBe('ecm-pod');
    // Wingtip rail (tipL) adds no empty pylon drag; underwing station (outerR) retains its empty pylon residual drag,
    // and midL retains the ECM pod (so total drag is strictly less than before, while empty pylon remains mounted).
    expect(own.ac.stores.stations.find((s) => s.id === 'outerR')!.pylonMounted).toBe(true);
    expect(own.ac.stores.drag).toHaveLength(2); expect(own.ac.stores.gun!.rounds).toBe(rounds);
    expect(own.ac.stores.version).toBe(version + 1);
    expect(own.weapons.station).toBeNull(); expect(own.weapons.selectedId).toBeNull(); expect(own.weapons.types).toEqual([]);
    expect(own.weapons.currentSolution).toMatchObject({ station: null, ready: false, reason: 'NO MISSILES' });
    expect(b.missiles).toHaveLength(0); expect(b.events).toHaveLength(0);
    const afterVersion = own.ac.stores.version;
    expect(own.weapons.jettisonExternal()).toMatchObject({ count: 0, mass_kg: 0, reason: 'empty' });
    expect(own.ac.stores.version).toBe(afterVersion);
  });

  for (const state of ['ground', 'disabled'] as const) it(`refuses jettison when ${state}, preserving the loadout`, () => {
    const b = new Battlespace(), own = jet(b, 'f16c', 0), before = own.weapons.stationStatus();
    const mass = own.ac.massModel.mass, version = own.ac.stores.version;
    if (state === 'ground') own.ac.wow = 1; else own.ejected = true;
    expect(own.weapons.jettisonExternal()).toMatchObject({ count: 0, reason: state });
    expect(own.weapons.stationStatus()).toEqual(before); expect(own.ac.massModel.mass).toBe(mass); expect(own.ac.stores.version).toBe(version);
  });

  it('cancels a queued external release and cannot launch that missile on the next simulation step', () => {
    const { b, shooter } = engagement('arh', 6000);
    expect(prepare(b, shooter)).toBe(true); expect(shooter.weapons.request(b)).toBe(true);
    expect(shooter.weapons.pending).not.toBeNull();
    expect(shooter.weapons.jettisonExternal().count).toBeGreaterThan(0);
    expect(shooter.weapons.pending).toBeNull(); expect(shooter.weapons.seekerState).toBe('off');
    b.step(DT);
    expect(b.missiles).toHaveLength(0); expect(b.events.some((e) => e.kind === 'launch')).toBe(false);
    expect(shooter.weapons.request(b)).toBe(false);
  });

  it('preserves internal missiles and safely selects one when the external selected type was removed', () => {
    const { own } = mixedCarriage();
    own.weapons.select('aim9x'); own.weapons.toggleSeeker();
    const result = own.weapons.jettisonExternal();
    expect(result.count).toBe(1); expect(result.items[0].weaponId).toBe('aim9x');
    expect(own.weapons.station?.id).toBe('mainL3'); expect(own.weapons.selectedId).toBe('aim120c');
    expect(own.weapons.count).toBe(1); expect(own.weapons.launchMode).toBe('normal'); expect(own.weapons.seekerState).toBe('off');
    expect(own.weapons.currentSolution).toMatchObject({ ready: false, reason: 'SEEKER OFF' });
    expect(own.ac.stores.stations.find((s) => s.id === 'externalR')!.equipment?.id).toBe('ecm-pod');
    expect(own.ac.stores.stations.find((s) => s.id === 'mainL3')!.weapon?.id).toBe('aim120c');
  });

  it('cancels an internal queued attack and closes its automatic bay while retaining that internal missile', () => {
    const { b, own } = mixedCarriage(), target = jet(b, 'f16c', 1, 6000, 0, Math.PI);
    b.updateSensors(); own.sensors.lock = target;
    expect(prepare(b, own)).toBe(true); expect(own.weapons.request(b)).toBe(true);
    const pending = own.weapons.pending!, bay = own.ac.stores.bays.find((b) => b.id === pending.station.bay)!;
    expect(bay.want).toBe(1); expect(pending.autoBay).toBe(bay.id);
    expect(own.weapons.jettisonExternal().count).toBe(1);
    expect(own.weapons.pending).toBeNull(); expect(bay.want).toBe(0); expect(pending.station.weapon?.id).toBe('aim120c');
    run(b, 1); expect(b.missiles).toHaveLength(0);
  });

  it('is a no-op for an internal-only aircraft, including an already valid queued internal release', () => {
    const b = new Battlespace(), own = jet(b, 'f22a', 0), target = jet(b, 'f16c', 1, 6000, 0, Math.PI);
    b.updateSensors(); own.sensors.lock = target;
    expect(prepare(b, own)).toBe(true); expect(own.weapons.request(b)).toBe(true);
    const pending = own.weapons.pending, mass = own.ac.massModel.mass, version = own.ac.stores.version;
    expect(own.weapons.jettisonExternal()).toMatchObject({ reason: 'empty', count: 0 });
    expect(own.weapons.pending).toBe(pending); expect(own.ac.massModel.mass).toBe(mass); expect(own.ac.stores.version).toBe(version);
    run(b, 1); expect(b.events.some((e) => e.kind === 'launch' && e.source === own.id)).toBe(true);
  });

  it('reports stable per-station inventory, physical selection, queue and bay position for the stores page', () => {
    const { own } = mixedCarriage();
    expect(own.weapons.setLaunchMode('boresight')).toBe(true);
    const selected = own.weapons.station!;
    own.weapons.pending = { station: selected, target: null, designatedId: null, mode: 'normal', elapsed: 0, autoBay: selected.bay };
    own.ac.stores.bays.find((b) => b.id === selected.bay)!.open = 0.4;
    const rows = own.weapons.stationStatus();
    expect(rows.map((row) => row.id)).toEqual(own.ac.stores.stations.map((s) => s.id));
    expect(rows.filter((row) => row.selected)).toHaveLength(1);
    expect(rows.find((row) => row.id === selected.id)).toMatchObject({ storeId: 'aim120c', external: false, selected: true, pending: true, bayOpen: 0.4, kind: 'missile' });
    expect(rows.find((row) => row.id === 'externalR')).toMatchObject({ kind: 'equipment', external: true, bay: null, bayOpen: null });
    expect(rows.find((row) => row.id === 'mainR3')).toMatchObject({ kind: 'empty', storeId: null, mass_kg: 0, selected: false });
    own.weapons.jettisonExternal();
    expect(own.weapons.launchMode).toBe('normal');
    expect(rows.find((row) => row.id === 'externalL')!.kind).toBe('missile');
    expect(own.weapons.stationStatus().find((row) => row.id === 'externalL')!.kind).toBe('empty');
  });
});
