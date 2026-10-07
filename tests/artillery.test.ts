import { describe, expect, it } from 'vitest';
import { GroundCombat } from '../src/sim/combat/GroundCombat';
import { ARTILLERY } from '../src/sim/combat/Artillery';
import { flatTerrain } from '../src/sim/World';

const DT = 1 / 60;
const run = (g: GroundCombat, seconds: number) => { for (let i = 0; i < seconds / DT; i++) g.step(DT, [], 7); };

describe('artillery', () => {
  it('a 2S19 shells its aim point with rounds that fly a ballistic arc and land scattered about it', () => {
    const g = new GroundCombat(), terrain = flatTerrain(100);
    const aim: [number, number] = [15000, 0];
    g.addTarget({ kind: 'spg', north: 0, east: 0, heading: 0, team: 1, fireAt: aim }, terrain);
    run(g, 120);
    const fired = g.events.filter((e) => e.kind === 'artillery'), bursts = g.events.filter((e) => e.kind === 'detonation');
    expect(fired.length).toBeGreaterThanOrEqual(9);
    expect(fired.length).toBeLessThanOrEqual(15);
    expect(bursts.length).toBeGreaterThan(5);
    for (const b of bursts) {
      expect(b.artillery).toBe(true);
      expect(Math.hypot(b.pos[0] - aim[0], b.pos[1] - aim[1])).toBeLessThan(ARTILLERY.spg.sigma_m * 4.5);
      expect(b.pos[2]).toBeCloseTo(-100, 3);
    }
    // a time of flight of ~range / 400 m/s: the first burst ~37 s after the first round
    const first = fired[0].time, firstBurst = bursts[0].time;
    expect(firstBurst - first).toBeGreaterThan(30);
    expect(firstBurst - first).toBeLessThan(45);
  });

  it('a Grad ripples forty rockets half a second apart, then reloads', () => {
    const g = new GroundCombat(), terrain = flatTerrain();
    g.addTarget({ kind: 'mlrs', north: 0, east: 0, heading: 0, team: 1, fireAt: [14000, 0] }, terrain);
    run(g, 60);
    const fired = g.events.filter((e) => e.kind === 'artillery');
    expect(fired).toHaveLength(40);
    expect(fired[39].time - fired[0].time).toBeCloseTo(19.5, 1);
  });

  it('the rounds damage soft targets at the aim point without crediting a kill to anyone', () => {
    const g = new GroundCombat(), terrain = flatTerrain();
    const trucks = [0, 1, 2, 3].map((k) => g.addTarget({ kind: 'vehicle', north: 15000 + (k - 1.5) * 40, east: (k % 2) * 30, team: 0 }, terrain));
    for (let i = 0; i < 3; i++) g.addTarget({ kind: 'spg', north: 0, east: i * 90, heading: 0, team: 1, fireAt: [15000, 0] }, terrain);
    run(g, 600);
    const hurt = trucks.filter((t) => t.health < t.maxHealth);
    expect(hurt.length).toBeGreaterThan(0);
    expect(g.events.filter((e) => e.kind === 'hit').every((e) => e.artillery)).toBe(true);
    expect(g.killsFor(trucks[0].id)).toBe(0);
  });

  it('turrets traverse toward what the crew wants at the vehicle rate', () => {
    const g = new GroundCombat(), terrain = flatTerrain();
    const tank = g.addTarget({ kind: 'tank', north: 0, east: 0, heading: 0, team: 1 }, terrain);
    tank.aimWant = Math.PI / 2;
    g.step(1);
    expect(tank.aim).toBeCloseTo(0.55, 5);
    for (let i = 0; i < 10; i++) g.step(0.5);
    expect(tank.aim).toBeCloseTo(Math.PI / 2, 5);
    const spg = g.addTarget({ kind: 'spg', north: 0, east: 0, heading: 0, team: 1, fireAt: [0, 15000] }, terrain);
    for (let i = 0; i < 20; i++) g.step(0.5);
    expect(spg.aim).toBeCloseTo(Math.PI / 2, 2);
  });
});
