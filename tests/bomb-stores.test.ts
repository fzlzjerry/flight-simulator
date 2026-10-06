import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { Aircraft } from '../src/sim/Aircraft';
import { Battlespace } from '../src/sim/combat/Battlespace';
import { BombS, parseWeapon, type BombData } from '../src/sim/data/weaponSchema';
import { bombMesh } from '../src/render/weapons/BombMesh';
import { applyGameBombStores } from '../tools/combat-data';
import { catalog, jet } from './helpers/combat';
import { loadAircraftData } from './helpers/load';

const bomb = catalog['game-bomb-250'] as BombData;

describe('fictional game bomb inventory', () => {
  it('parses a separate fictional bomb kind without missile guidance fields', () => {
    expect(BombS.parse(bomb)).toMatchObject({ kind: 'bomb', fictional: true, estimated: true });
    expect(bomb).not.toHaveProperty('seekerType'); expect(bomb).not.toHaveProperty('warhead');
    expect(() => parseWeapon({ ...bomb, fictional: false })).toThrow();
    expect(() => parseWeapon({ ...bomb, fall: { ...bomb.fall, drag: -1 } })).toThrow();
  });

  for (const id of ['f16c', 'su27']) it(`${id}: ground fit carries a symmetric bomb pair and retains defensive missiles`, () => {
    const data = loadAircraftData(id), ac = new Aircraft(data), defaultName = data.stores!.defaultLoadout;
    ac.loadStores('ground-attack', catalog);
    const bombs = ac.stores.stations.filter((s) => s.bomb);
    expect(bombs).toHaveLength(2); expect(bombs.every((s) => s.bay === null && s.weapon === null)).toBe(true);
    expect(bombs[0].pos.y).toBeLessThan(0); expect(bombs[1].pos.y).toBeGreaterThan(0);
    expect(Math.abs(bombs[0].pos.y + bombs[1].pos.y)).toBeLessThan(0.05);
    expect(ac.stores.stations.some((s) => s.weapon)).toBe(true);
    expect(ac.stores.masses.filter((m) => bombs.some((s) => s.id === m.id)).reduce((sum, m) => sum + m.mass, 0)).toBe(500);
    expect(ac.stores.drag.length).toBeGreaterThanOrEqual(2);
    expect(data.stores!.defaultLoadout).toBe(defaultName);
    ac.loadStores(undefined, catalog); expect(ac.stores.stations.some((s) => s.bomb)).toBe(false);
  });

  it('releases bombs independently without including them in missile selection or launch', () => {
    const b = new Battlespace(), own = jet(b, 'f16c', 0); own.ac.loadStores('ground-attack', catalog);
    const station = own.ac.stores.stations.find((s) => s.bomb)!, before = own.ac.massModel.mass;
    expect(own.weapons.types).not.toContain(bomb.id); own.weapons.select(bomb.id);
    expect(own.weapons.station?.weapon?.kind).toBe('missile');
    expect(own.ac.releaseStore(station.id)).toBeNull(); expect(station.bomb?.id).toBe(bomb.id);
    expect(own.ac.stores.releaseBomb(station.id)?.id).toBe(bomb.id);
    own.ac.massModel.setStores(own.ac.stores.masses);
    expect(own.ac.massModel.mass).toBeCloseTo(before - bomb.mass_kg);
    expect(station.store).toBeNull(); expect(own.ac.stores.releaseBomb(station.id)).toBeNull();
    expect(own.ac.stores.snapshot().find((s) => s.station === station.id)).toMatchObject({ weapon: null, bomb: null });
  });

  it('includes external bombs in emergency jettison and station status while retaining equipment', () => {
    const b = new Battlespace(), own = jet(b, 'f16c', 0);
    own.ac.loadStores({ tipL: 'aim9x', midL: bomb.id, midR: 'ecm-pod' }, catalog);
    const mass = own.ac.massModel.mass, drag = own.ac.stores.drag.reduce((sum, d) => sum + d.area, 0);
    expect(own.weapons.stationStatus().find((s) => s.id === 'midL')).toMatchObject({ kind: 'bomb', storeId: bomb.id, external: true, mass_kg: 250 });
    const result = own.weapons.jettisonExternal();
    expect(result.count).toBe(2); expect(result.items.map((s) => s.kind).sort()).toEqual(['bomb', 'missile']);
    expect(own.ac.massModel.mass).toBeCloseTo(mass - result.mass_kg);
    expect(own.ac.stores.stations.some((s) => s.bomb || s.weapon)).toBe(false);
    expect(own.ac.stores.stations.find((s) => s.id === 'midR')!.equipment?.id).toBe('ecm-pod');
    expect(own.ac.stores.drag.reduce((sum, d) => sum + d.area, 0)).toBeLessThan(drag);
    expect(b.missiles).toHaveLength(0);
  });

  it('rejects unadapted internal carriage before changing a valid loadout', () => {
    const data = loadAircraftData('f22a'); data.stores!.stations[0].types.push(bomb.id);
    const ac = new Aircraft(data); ac.loadStores(undefined, catalog);
    const before = ac.stores.snapshot(), mass = ac.massModel.mass;
    expect(() => ac.loadStores({ [data.stores!.stations[0].id]: bomb.id }, catalog)).toThrow(/external station/);
    expect(ac.stores.snapshot()).toEqual(before); expect(ac.massModel.mass).toBe(mass);
  });

  it('load, damage drop and clear never retain a stale bomb or mass entry', () => {
    const ac = new Aircraft(loadAircraftData('f16c')); ac.loadStores('ground-attack', catalog);
    const id = ac.stores.stations.find((s) => s.bomb)!.id;
    expect(ac.stores.snapshot().find((s) => s.station === id)!.bomb).toBe(bomb.id);
    ac.stores.drop(id);
    expect(ac.stores.snapshot().find((s) => s.station === id)!.bomb).toBeNull(); expect(ac.stores.masses.some((m) => m.id === id)).toBe(false);
    ac.loadStores('ground-attack', catalog); ac.stores.clear();
    expect(ac.stores.stations.every((s) => !s.bomb && !s.weapon && !s.equipment && !s.store)).toBe(true);
    expect(ac.stores.masses.every((m) => m.mass === 0)).toBe(true);
  });

  it('keeps fictional fits through the shared aircraft-generation overlay without duplicate station types', () => {
    for (const id of ['f16c', 'su27']) {
      const data = loadAircraftData(id), defaultName = data.stores!.defaultLoadout;
      delete data.stores!.loadouts['ground-attack'];
      for (const station of data.stores!.stations) station.types = station.types.filter((type) => type !== bomb.id);
      applyGameBombStores(data); applyGameBombStores(data);
      expect(Object.values(data.stores!.loadouts['ground-attack']).filter((type) => type === bomb.id)).toHaveLength(2);
      expect(data.stores!.stations.every((s) => s.types.filter((type) => type === bomb.id).length <= 1)).toBe(true);
      expect(data.stores!.defaultLoadout).toBe(defaultName);
    }
    const internal = loadAircraftData('f22a'); applyGameBombStores(internal);
    expect(internal.stores!.loadouts['ground-attack']).toBeUndefined();
  });
});

describe('fictional bomb presentation', () => {
  it('has finite body geometry in the store frame, optional pylon and shared resources', () => {
    const flying = bombMesh(bomb), carried = bombMesh(bomb, 0.25);
    expect(flying.getObjectByName('bomb-pylon')).toBeUndefined(); expect(carried.getObjectByName('bomb-pylon')).toBeDefined();
    const a = flying.getObjectByName('bomb-body') as THREE.Mesh, c = carried.getObjectByName('bomb-body') as THREE.Mesh;
    expect(a.geometry).toBe(c.geometry); expect(a.material).toBe(c.material); expect(a.geometry.userData.shared).toBe(true);
    const size = new THREE.Box3().setFromObject(flying).getSize(new THREE.Vector3());
    expect(size.x).toBeCloseTo(bomb.length_m, 4); expect(size.y).toBeGreaterThan(bomb.diameter_m);
    flying.traverse((o) => { if (o instanceof THREE.Mesh) expect([...o.geometry.getAttribute('position').array].every(Number.isFinite)).toBe(true); });
  });
});
