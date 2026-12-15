import { describe, expect, it } from 'vitest';
import { GroundCombat, GROUND_GAME } from '../src/sim/combat/GroundCombat';
import { Battlespace } from '../src/sim/combat/Battlespace';
import { Vec3 } from '../src/sim/math/vec3';
import { flatTerrain, type Terrain } from '../src/sim/World';
import type { BombData } from '../src/sim/data/weaponSchema';
import { surfaceHeight, TERRAIN_MAX_M } from '../src/world/terrainHeight';
import { catalog, DT, jet } from './helpers/combat';

/** a jet with bombs; `explosive` false keeps the stores on the plain hit-point rule (these tests are about hit detection) */
function setup(terrain: Terrain = flatTerrain(), altitude = 600, explosive = false) {
  const world = new Battlespace(), owner = jet(world, 'f16c', 0, 0, 0, 0, altitude), ground = new GroundCombat();
  owner.ac.loadStores('ground-attack', catalog);
  owner.ac.world.terrain = terrain; owner.curr.quat.set(1, 0, 0, 0); owner.curr.vel.set(120, 0, 0); owner.curr.pos.set(0, 0, -altitude);
  owner.ac.wow = 0;
  if (!explosive) for (const s of owner.ac.stores.stations) if (s.bomb) s.bomb = { ...s.bomb, gameplay: { ...s.bomb.gameplay, charge_kg: undefined } };
  return { world, owner, ground, terrain, station: ground.nextStation(owner)! };
}
function finish(ground: GroundCombat, maxSeconds = 100) {
  for (let i = 0; i < maxSeconds / DT && ground.bombs.length; i++) ground.step(DT);
}

describe('fictional bomb release', () => {
  it('takes one actual external bomb, updates mass and inherits motion without the missile rail kick', () => {
    const { owner, ground, station } = setup();
    const data = station.bomb!, mass = owner.ac.massModel.mass, cg = owner.ac.massModel.cg.clone();
    const expectedPosition = Vec3.sub(station.pos, cg).add(owner.curr.pos);
    const expectedVelocity = owner.curr.vel.clone().add(new Vec3(0, 0, GROUND_GAME.releaseDownSpeed));
    const missileInventory = owner.ac.stores.stations.map((s) => s.weapon?.id ?? null);
    const release = ground.release(owner, station.id);
    expect(release.ok).toBe(true); expect(station.bomb).toBeNull();
    expect(mass - owner.ac.massModel.mass).toBeCloseTo(data.mass_kg, 6);
    expect(release.bomb!.pos.toArray()).toEqual(expectedPosition.toArray());
    expect(release.bomb!.vel.toArray()).toEqual(expectedVelocity.toArray());
    expect(owner.ac.stores.stations.map((s) => s.weapon?.id ?? null)).toEqual(missileInventory);
    expect(ground.events.filter((e) => e.kind === 'release')).toHaveLength(1);
    expect(ground.release(owner, station.id)).toMatchObject({ ok: false, reason: 'NO BOMB ON STATION' });
  });
  it('rejects wrong stations, low/on-ground release, service and disabled aircraft without consuming stores', () => {
    const { owner, ground, station } = setup(), bomb = station.bomb;
    expect(ground.release(owner, 'made-up')).toMatchObject({ ok: false, reason: 'INVALID STATION' });
    expect(ground.release(owner, 'tipL').ok).toBe(false);
    owner.ac.wow = 1; expect(ground.release(owner).ok).toBe(false); owner.ac.wow = 0;
    owner.curr.pos.z = -5; expect(ground.release(owner).ok).toBe(false); owner.curr.pos.z = -600;
    Object.defineProperty(owner.service, 'active', { configurable: true, get: () => true });
    expect(ground.release(owner)).toMatchObject({ ok: false, reason: 'SERVICE ACTIVE' });
    Object.defineProperty(owner.service, 'active', { configurable: true, get: () => false });
    owner.ejected = true; expect(ground.release(owner)).toMatchObject({ ok: false, reason: 'AIRCRAFT DISABLED' });
    expect(station.bomb).toBe(bomb); expect(ground.bombs).toHaveLength(0);
  });
  it('checks the actual mount clearance and blocks internal bombs even after doors open in the external-only game fit', () => {
    const { owner, ground, station } = setup();
    const mount = Vec3.sub(station.pos, owner.ac.massModel.cg).add(owner.curr.pos);
    owner.ac.world.terrain = { heightAt: (x, y) => Math.hypot(x - mount.x, y - mount.y) < 0.25 ? 590 : 0 };
    expect(ground.release(owner)).toMatchObject({ ok: false, reason: 'RELEASE INHIBITED — STATION TOO LOW' });
    const world = new Battlespace(), internal = jet(world, 'f22a', 0), rack = internal.ac.stores.stations.find((s) => s.bay)!;
    const bomb = catalog['game-bomb-250'] as BombData;
    Object.defineProperty(rack, 'types', { value: [...rack.types, bomb.id] }); rack.bomb = bomb;
    expect(ground.release(internal, rack.id)).toMatchObject({ ok: false, reason: 'BAY NOT OPEN' });
    const bay = internal.ac.stores.bays.find((b) => b.id === rack.bay)!; bay.open = bay.want = 1;
    expect(ground.release(internal, rack.id)).toMatchObject({ ok: false, reason: 'INTERNAL BOMB RELEASE UNAVAILABLE' });
    expect(rack.bomb).toBe(bomb);
  });
  it('paces releases per owner and paused steps do not use up the cooldown', () => {
    const { owner, ground } = setup();
    expect(ground.release(owner).ok).toBe(true);
    const second = ground.nextStation(owner)!;
    expect(ground.release(owner)).toMatchObject({ ok: false, reason: 'BOMB RELEASE CYCLING' });
    ground.step(0); expect(ground.release(owner).ok).toBe(false); expect(second.bomb).not.toBeNull();
    ground.step(GROUND_GAME.cooldown_s); expect(ground.release(owner).ok).toBe(true);
    expect(ground.bombs).toHaveLength(2);
  });
});

describe('falling, terrain and HUD prediction', () => {
  it('predicts the actual flat-ground contact using the same trajectory without changing inventory or time', () => {
    const { owner, ground, station } = setup(), bomb = station.bomb, mass = owner.ac.massModel.mass;
    const prediction = ground.predictImpact(owner, station.id)!;
    expect(prediction).not.toBeNull(); expect(prediction.steps).toBeLessThanOrEqual(GROUND_GAME.predictionSteps);
    expect(ground.time).toBe(0); expect(ground.events).toHaveLength(0); expect(station.bomb).toBe(bomb); expect(owner.ac.massModel.mass).toBe(mass);
    const released = ground.release(owner, station.id).bomb!; finish(ground);
    const event = ground.events.find((e) => e.kind === 'detonation')!;
    expect(event).toBeDefined(); expect(Vec3.sub(Vec3.from(event.pos), prediction.pos).length()).toBeLessThan(0.5);
    expect(Math.abs(released.age - prediction.time_s)).toBeLessThan(0.02);
    expect(ground.bombs).toHaveLength(0);
  });
  it('intercepts a raised ridge along the path instead of predicting through it or snapping to its top', () => {
    const terrain: Terrain = { heightAt: (north) => north >= 250 && north <= 500 ? 400 : 0, maxHeight: 400 };
    const { owner, ground } = setup(terrain, 300), predicted = ground.predictImpact(owner)!;
    expect(predicted.pos.x).toBeCloseTo(250, 1); expect(predicted.pos.z).toBeGreaterThan(-400);
    ground.release(owner); finish(ground);
    const impact = ground.events.find((e) => e.kind === 'detonation')!;
    expect(impact.pos[0]).toBeCloseTo(250, 1);
    expect(Vec3.sub(Vec3.from(impact.pos), predicted.pos).length()).toBeLessThan(0.5);
  });
  it('cleans up lifetime expiry and bounds prediction when an authored life is unusually long', () => {
    const { owner, ground, station } = setup();
    const original = station.bomb!;
    station.bomb = { ...original, fall: { ...original.fall, life_s: 0.2 } };
    expect(ground.predictImpact(owner)).toBeNull();
    const bomb = ground.release(owner).bomb!; ground.step(1);
    expect(bomb.age).toBeCloseTo(0.2, 10); expect(ground.bombs).toHaveLength(0);
    expect(ground.events.filter((e) => e.kind === 'expired')).toHaveLength(1);
    const other = ground.nextStation(owner)!; other.bomb = { ...original, fall: { ...original.fall, life_s: 1e9 } };
    let queries = 0; owner.ac.world.terrain = { heightAt: () => { queries++; return -1e9; } };
    expect(ground.predictImpact(owner)).toBeNull();
    expect(queries).toBeLessThanOrEqual(2 + GROUND_GAME.predictionSteps * (GROUND_GAME.terrainSamples + 1));
  });
});

describe('briefed ground targets and damage', () => {
  it('hits a real sloped-terrain warehouse roof before terrain and applies one full direct hit', () => {
    const terrain: Terrain = { heightAt: surfaceHeight, maxHeight: TERRAIN_MAX_M };
    const { owner, ground, station } = setup(terrain);
    const north = -5002.2, east = 2493.87, mount = Vec3.sub(station.pos, owner.ac.massModel.cg);
    owner.curr.pos.x = north - mount.x; owner.curr.pos.y = east - mount.y; owner.curr.vel.set(0, 0, 0);
    const preview = ground.predictImpact(owner)!;
    const target = ground.addTarget({ kind: 'warehouse', north: -5000, east: 2500, team: 1 }, terrain);
    // The former terrain-only impact was 0.165 m below the building's base, leaving almost one HP.
    expect(surfaceHeight(-5000, 2500) - surfaceHeight(north, east)).toBeGreaterThan(0.1);
    expect(ground.predictImpact(owner)).toEqual(preview); // HUD remains an unguided terrain-impact estimate.
    const bomb = ground.release(owner).bomb!; finish(ground);
    const detonation = ground.events.find((e) => e.kind === 'detonation')!;
    expect(detonation.target).toBe(target.id);
    expect(detonation.pos[2]).toBeCloseTo(target.pos.z - target.half.z, 8);
    expect(bomb.age).toBeLessThan(preview.time_s);
    expect(target.health).toBe(0); expect(ground.killsFor(owner.id)).toBe(1);
    expect(ground.events.filter((e) => e.kind === 'hit' && e.target === target.id).map((e) => e.damage)).toEqual([100]);
    ground.step(1);
    expect(ground.events.filter((e) => e.kind === 'destroyed' && e.target === target.id)).toHaveLength(1);
  });
  it('stops at a target side and does not apply both direct and area damage to that same box', () => {
    const { owner, ground, station, terrain } = setup();
    const original = station.bomb!;
    station.bomb = { ...original, gameplay: { ...original.gameplay, damage: 40 } };
    const target = ground.addTarget({ kind: 'warehouse', north: 100, east: 0, team: 1 }, terrain);
    const bomb = ground.release(owner).bomb!;
    bomb.age = 1; bomb.pos.set(target.pos.x - target.half.x - 5, 0, target.pos.z); bomb.vel.set(100, 0, 0);
    ground.step(0.2);
    const detonation = ground.events.find((e) => e.kind === 'detonation')!;
    expect(detonation.target).toBe(target.id); expect(detonation.pos[0]).toBeCloseTo(target.pos.x - target.half.x, 8);
    expect(target.health).toBe(60); expect(ground.killsFor(owner.id)).toBe(0);
    expect(ground.events.filter((e) => e.kind === 'hit' && e.target === target.id)).toHaveLength(1);
    expect(ground.bombs).toHaveLength(0);
  });
  it('keeps an earlier terrain collision ahead of a box farther along the same bomb segment', () => {
    const terrain: Terrain = { heightAt: (north) => north >= 5 && north <= 10 ? 20 : 0, maxHeight: 20 };
    const { owner, ground } = setup(terrain);
    const target = ground.addTarget({ kind: 'warehouse', north: 50, east: 0, team: 1 }, terrain);
    const bomb = ground.release(owner).bomb!; bomb.age = 1; bomb.pos.set(0, 0, -5); bomb.vel.set(1000, 0, 0);
    ground.step(0.1);
    const detonation = ground.events.find((e) => e.kind === 'detonation')!;
    expect(detonation.target).toBeNull(); expect(detonation.pos[0]).toBeCloseTo(5, 1);
    expect(target.health).toBe(target.maxHealth); expect(ground.killsFor(owner.id)).toBe(0);
  });
  it('places target boxes on terrain and destroys an impacted target once, leaving distant targets intact', () => {
    const { owner, ground, terrain } = setup(), prediction = ground.predictImpact(owner)!;
    const target = ground.addTarget({ kind: 'warehouse', north: prediction.pos.x, east: prediction.pos.y, name: 'Depot', team: 1 }, terrain);
    const distant = ground.addTarget({ kind: 'vehicle', north: prediction.pos.x + 150, east: prediction.pos.y, team: 1 }, terrain);
    expect(target.id).toBeGreaterThanOrEqual(1_000_000); expect(target.pos.z + target.half.z).toBe(0);
    ground.release(owner); finish(ground);
    expect(target.destroyed).toBe(true); expect(distant.health).toBe(distant.maxHealth); expect(ground.killsFor(owner.id)).toBe(1);
    expect(ground.events.filter((e) => e.kind === 'destroyed' && e.target === target.id)).toHaveLength(1);
    const hit = { target, fraction: 0, pos: target.pos.clone() };
    expect(ground.resolveDamage(hit, owner, 'test-gun', 100)).toBe(false);
    ground.step(1); expect(ground.killsFor(owner.id)).toBe(1);
  });
  it('finds the first gun segment hit with terrain/aircraft ordering and does not count friendly destruction', () => {
    const { owner, ground, terrain } = setup();
    const first = ground.addTarget({ kind: 'target', north: 100, east: 0, team: 1 }, terrain);
    const friend = ground.addTarget({ kind: 'vehicle', north: 160, east: 0, team: 0 }, terrain);
    const start = new Vec3(0, 0, -1), end = new Vec3(220, 0, -1);
    const hit = ground.sweptHit(start, end)!;
    expect(hit.target).toBe(first); expect(hit.fraction).toBeGreaterThan(0); expect(hit.fraction).toBeLessThan(1);
    expect(ground.sweptHit(start, end, hit.fraction - 0.01)).toBeNull();
    expect(first.health).toBe(first.maxHealth); // collision query alone is read-only
    ground.resolveDamage(hit, owner, 'test-gun', 12); expect(first.destroyed).toBe(false);
    ground.resolveDamage(hit, owner, 'test-gun', 100); expect(first.destroyed).toBe(true);
    const second = ground.sweptHit(start, end)!; expect(second.target).toBe(friend);
    ground.resolveDamage(second, owner, 'test-gun', 100); expect(friend.destroyed).toBe(true);
    expect(ground.killsFor(owner.id)).toBe(1);
    expect(ground.sweptHit(start, end)).toBeNull();
  });
  it('resets targets, projectiles, credits, event sequence and release cooldown together', () => {
    const { owner, ground, terrain } = setup();
    const target = ground.addTarget({ kind: 'target', north: 100, east: 0 }, terrain);
    ground.resolveDamage({ target, fraction: 0, pos: target.pos.clone() }, owner, 'test-gun', 100);
    ground.release(owner); expect(ground.bombs).toHaveLength(1);
    ground.reset();
    expect(ground.snapshot()).toMatchObject({ time: 0, targets: [], bombs: [], events: [], kills: {} });
    expect(ground.killsFor(owner.id)).toBe(0); expect(ground.release(owner).ok).toBe(true);
    expect(ground.events[0].id).toBe(1);
  });

  it('releases guided internal-bay air-to-ground presets on all five stealth aircraft once bay doors open', () => {
    const cases: { aircraft: string; preset: string; expected: string; radar?: boolean }[] = [
      { aircraft: 'f22a', preset: 'JDAM strike', expected: 'gbu32' },
      { aircraft: 'f35a', preset: 'JDAM strike', expected: 'gbu32' },
      { aircraft: 'f35a', preset: 'laser strike', expected: 'gbu12' },
      { aircraft: 'f35b', preset: 'JDAM strike', expected: 'gbu32' },
      { aircraft: 'f35b', preset: 'laser strike', expected: 'gbu12' },
      { aircraft: 'j20', preset: 'strike', expected: 'ls6' },
      { aircraft: 'su57', preset: 'SEAD', expected: 'kh58ushk', radar: true },
      { aircraft: 'su57', preset: 'strike', expected: 'kab500s' },
    ];
    for (const c of cases) {
      const world = new Battlespace();
      const owner = jet(world, c.aircraft, 0, 0, 0, 0, 3000);
      owner.ac.loadStores(c.preset, catalog);
      owner.curr.quat.set(1, 0, 0, 0); owner.curr.vel.set(220, 0, 0); owner.curr.pos.set(0, 0, -3000); owner.ac.wow = 0;
      const ground = new GroundCombat();
      const target = ground.addTarget({ kind: c.radar ? 'sam-radar' : 'warehouse', north: 4000, east: 0, team: 1 }, flatTerrain());
      const st = ground.selectedBomb(owner)!;
      expect(st).not.toBeNull();
      expect(st.bay).not.toBeNull();
      expect(st.bomb!.id).toBe(c.expected);
      const beforeCount = owner.ac.stores.stations.filter((s) => s.bomb !== null).length;
      expect(ground.release(owner, st.id, st.bomb!.id, target)).toMatchObject({ ok: false, reason: 'BAY NOT OPEN' });
      expect(owner.ac.stores.stations.filter((s) => s.bomb !== null).length).toBe(beforeCount);
      const bay = owner.ac.stores.bays.find((b) => b.id === st.bay)!;
      bay.open = bay.want = 1;
      const res = ground.release(owner, st.id, st.bomb!.id, target);
      expect(res.ok).toBe(true);
      expect(owner.ac.stores.stations.filter((s) => s.bomb !== null).length).toBe(beforeCount - 1);
    }
  });

  it('scopes predictImpact to the requested weapon type on mixed loadouts', () => {
    const { owner, ground } = setup();
    const bombStation = owner.ac.stores.stations.find((s) => s.bomb)!;
    const guidedStation = owner.ac.stores.stations.find((s) => s !== bombStation && s.types.includes('gbu31'))!;
    guidedStation.bomb = catalog.gbu31 as BombData;
    guidedStation.weapon = null;
    expect(ground.predictImpact(owner, undefined, 'game-bomb-250')).not.toBeNull();
    expect(ground.predictImpact(owner, undefined, 'gbu31')).toBeNull();
  });
});
