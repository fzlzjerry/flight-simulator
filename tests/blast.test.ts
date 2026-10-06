import { describe, expect, it } from 'vitest';
import { blastDamage, gunEffect, overpressure } from '../src/sim/combat/blast';
import { GroundCombat } from '../src/sim/combat/GroundCombat';
import { Battlespace } from '../src/sim/combat/Battlespace';
import { flatTerrain } from '../src/sim/World';
import { jet, catalog } from './helpers/combat';

describe('explosive effects', () => {
  it('overpressure falls with scaled distance and matches the Kingery–Bulmash scale', () => {
    // 100 kg TNT on the ground: ~1.5 MPa at 6 m, ~0.15 MPa at 13–14 m, ~35 kPa at ~26 m
    expect(overpressure(6, 100)).toBeGreaterThan(1300);
    expect(overpressure(6, 100)).toBeLessThan(1800);
    expect(overpressure(13.6, 100)).toBeCloseTo(150, -1);
    expect(overpressure(26, 100)).toBeGreaterThan(30);
    expect(overpressure(26, 100)).toBeLessThan(42);
    for (let r = 1; r < 100; r += 3) expect(overpressure(r + 1, 100)).toBeLessThan(overpressure(r, 100));
  });

  it('a 500 lb bomb kills a truck at 20 m and a tank only within a few metres', () => {
    expect(blastDamage(20, 100, 'soft')).toBe(1);
    expect(blastDamage(45, 100, 'soft')).toBeGreaterThan(0.02); // fragments
    expect(blastDamage(10, 100, 'heavy')).toBeLessThan(0.25);
    expect(blastDamage(3, 100, 'heavy')).toBe(1);
    expect(blastDamage(12, 100, 'light')).toBe(1);
    expect(blastDamage(25, 100, 'light')).toBeLessThan(0.5);
    // a 2000 lb bomb reaches a tank twice as far
    expect(blastDamage(8, 470, 'heavy')).toBeGreaterThan(0.8);
  });

  it("a Maverick's shaped charge kills the tank it strikes; a bunker needs a near-direct heavy hit", () => {
    expect(blastDamage(0, 45, 'heavy', 'shaped', true)).toBe(1);
    expect(blastDamage(5, 45, 'heavy', 'shaped')).toBeLessThan(0.2);
    expect(blastDamage(6, 100, 'hardened')).toBeLessThan(0.3);
    expect(blastDamage(0, 470, 'hardened', 'blast-frag', true)).toBe(1);
  });

  it('a building takes a share of its strength in proportion to the charge', () => {
    expect(blastDamage(0, 100, 'structure', 'blast-frag', true)).toBeCloseTo(100 / 150, 5);
    expect(blastDamage(0, 470, 'structure', 'blast-frag', true)).toBe(1);
  });

  it('cannon fire hurts by calibre: soft skin always, light armour from 25 mm, a tank hardly at all', () => {
    expect(gunEffect('soft', 20)).toBe(1);
    expect(gunEffect('light', 20)).toBeLessThan(gunEffect('light', 25));
    expect(gunEffect('heavy', 20)).toBe(0);
    expect(gunEffect('heavy', 30)).toBeLessThan(0.1);
    expect(gunEffect('hardened', 30)).toBe(0);
  });

  it('a released 500 lb bomb landing between a tank and a truck wrecks the truck and leaves the tank running', () => {
    const world = new Battlespace(), owner = jet(world, 'f16c', 0, 0, 0, 0, 600), ground = new GroundCombat(), terrain = flatTerrain();
    owner.ac.loadStores('ground-attack', catalog);
    owner.ac.world.terrain = terrain; owner.curr.quat.set(1, 0, 0, 0); owner.curr.vel.set(120, 0, 0); owner.curr.pos.set(0, 0, -600);
    owner.ac.wow = 0;
    const impact = ground.predictImpact(owner)!;
    const truck = ground.addTarget({ kind: 'vehicle', north: impact.pos.x + 15, east: impact.pos.y, team: 1 }, terrain);
    const tank = ground.addTarget({ kind: 'tank', north: impact.pos.x - 15, east: impact.pos.y, team: 1 }, terrain);
    ground.release(owner);
    for (let i = 0; i < 100 * 240 && ground.bombs.length; i++) ground.step(1 / 240);
    expect(truck.destroyed).toBe(true);
    expect(tank.destroyed).toBe(false);
    expect(tank.health).toBeGreaterThan(tank.maxHealth * 0.9);
  });
});
