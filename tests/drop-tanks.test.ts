import { describe, expect, it } from 'vitest';
import { Battlespace } from '../src/sim/combat/Battlespace';
import { fuelStatus } from '../src/sim/FuelStatus';
import { catalog, jet } from './helpers/combat';

describe('drop tanks', () => {
  it('previews tank-only jettison without identifying a tank as ECM or changing inventory', () => {
    const own = jet(new Battlespace(), 'f16c', 0), stores = own.ac.stores;
    own.ac.loadStores({ centre: 'tank300' }, catalog);
    const version = stores.version;
    const list = stores.jettisonableExternalStores();
    expect(list).toHaveLength(1); expect(list[0]).toMatchObject({ stationId: 'centre', kind: 'tank' });
    expect(stores.hasJammerPod()).toBe(false); expect(stores.version).toBe(version);
    expect(own.weapons.jettisonExternal().items).toEqual(list);
    own.ac.loadStores({ centre: 'ecm-pod' }, catalog);
    expect(stores.hasJammerPod()).toBe(true); expect(stores.jettisonableExternalStores()).toEqual([]);
  });
  it('uses the menu reserve in kg regardless of mounted tank capacity', () => {
    const own = jet(new Battlespace(), 'f16c', 0), internal = own.ac.massModel.fuelCapacity;
    own.ac.loadStores('ferry', catalog);
    own.ac.massModel.setFuelFraction(0.25);
    const external = own.ac.massModel.externalFuel;
    expect(fuelStatus(own.ac)).toMatchObject({ internalCapacityKg: internal, internalFuelKg: internal * 0.25, externalFuelKg: external, bingoKg: internal * 0.2 });
    own.ac.massModel.burn(external);
    expect(fuelStatus(own.ac).level).toBe('normal');
    own.ac.massModel.burn(internal * 0.06);
    expect(fuelStatus(own.ac).level).toBe('bingo');
  });
  it('the F-16 tank fit adds 2240 kg of fuel the engine burns first, the internal tanks after', () => {
    const b = new Battlespace(), own = jet(b, 'f16c', 0), mm = own.ac.massModel;
    const internal = mm.fuelCapacity;
    own.ac.loadStores('air-to-air · tanks', catalog);
    expect(mm.fuelCapacity).toBeCloseTo(internal + 2240, 6);
    expect(mm.externalFuel).toBeCloseTo(2240, 6);
    const inside = mm.fuelMass - mm.externalFuel;
    expect(mm.burn(1500)).toBeCloseTo(1500, 6);
    expect(mm.externalFuel).toBeCloseTo(740, 6);
    expect(mm.fuelMass - mm.externalFuel).toBeCloseTo(inside, 6);
    mm.burn(1000); // the tanks run dry, the rest comes from inside
    expect(mm.externalFuel).toBeCloseTo(0, 6);
    expect(mm.fuelMass).toBeCloseTo(inside - 260, 6);
  });
  it('jettison drops the tanks with what fuel is left in them; the ECM pod stays', () => {
    const b = new Battlespace(), own = jet(b, 'f16c', 0), mm = own.ac.massModel;
    own.ac.loadStores('air-to-air · tanks', catalog);
    mm.burn(1000); mm.update();
    const before = mm.mass, fuel = mm.externalFuel;
    const r = own.weapons.jettisonExternal();
    expect(r.items.filter((i) => i.kind === 'tank').map((i) => i.stationId)).toEqual(['innerL', 'innerR']);
    expect(mm.externalFuel).toBe(0);
    expect(mm.mass).toBeCloseTo(before - r.mass_kg - fuel, 6);
    expect(own.ac.stores.stations.find((s) => s.id === 'centre')!.equipment?.id).toBe('ecm-pod');
  });
  it('the tanks carry a 7 g limit and add drag; a ferry fit carries three', () => {
    const b = new Battlespace(), own = jet(b, 'f16c', 0);
    own.ac.loadStores('air-to-air', catalog);
    const clean = own.ac.stores.drag.reduce((s, d) => s + d.area, 0);
    expect(own.ac.stores.limitG).toBe(Infinity);
    own.ac.loadStores('air-to-air · tanks', catalog);
    expect(own.ac.stores.limitG).toBe(7);
    expect(own.ac.stores.drag.reduce((s, d) => s + d.area, 0)).toBeGreaterThan(clean + 0.1);
    own.ac.loadStores('ferry', catalog);
    expect(own.ac.massModel.externalFuel).toBeCloseTo(1120 * 2 + 908, 6);
  });
  it('the fuel setting is the internal fuel: the tanks are hung full', () => {
    const b = new Battlespace(), own = jet(b, 'f16c', 0), mm = own.ac.massModel;
    own.ac.loadStores('air-to-air · tanks', catalog);
    mm.setFuelFraction(0.3);
    expect(mm.externalFuel).toBeCloseTo(2240, 6);
    expect(mm.fuelMass - mm.externalFuel).toBeCloseTo(0.3 * (mm.fuelCapacity - 2240), 6);
  });
});
