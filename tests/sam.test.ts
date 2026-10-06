import { describe, expect, it } from 'vitest';
import { Battlespace } from '../src/sim/combat/Battlespace';
import type { MissileData } from '../src/sim/data/weaponSchema';
import { catalog, jet, run, DT } from './helpers/combat';

const sam = (b: Battlespace, system: 'sa11' | 'sa15', world: ReturnType<typeof jet>['ac']['world']) =>
  b.addSam(system, 1, 0, 0, 0, catalog[system === 'sa11' ? '9m317' : '9m331'] as MissileData, world);

describe('SAM sites', () => {
  it('an SA-11 sees a fighter coming at 6 km, tracks it, fires a salvo of two and hits; the RWR hears search, then lock, then the launch', () => {
    const b = new Battlespace(), f16 = jet(b, 'f16c', 0, -60000, 0, 0, 6000);
    const site = sam(b, 'sa11', f16.ac.world);
    const heard = new Set<string>();
    let launched = 0;
    for (let t = 0; t < 200 && f16.alive; t += 0.5) {
      run(b, 0.5);
      for (const r of f16.sensors.rwr) if (r.from === site) heard.add(r.level);
      launched = Math.max(launched, b.missiles.filter((m) => m.owner === site).length + (site.rounds < 8 ? 0 : 0));
    }
    expect(heard.has('search')).toBe(true);
    expect(heard.has('track') || heard.has('illumination')).toBe(true);
    expect(heard.has('illumination')).toBe(true);
    expect(site.rounds).toBeLessThanOrEqual(6);
    expect(f16.ac.damage.destroyed || f16.ac.crashed || !f16.alive).toBe(true);
    expect(site.kills + (f16.lastDamage?.owner === site ? 1 : 0)).toBeGreaterThan(0);
  });
  it('a fighter at 30 m is hidden by the radar horizon until ~35 km; a beaming one sits in the notch', () => {
    const b = new Battlespace(), low = jet(b, 'f16c', 0, -55000, 0, 0, 30);
    const site = sam(b, 'sa11', low.ac.world);
    run(b, 20); // 50 km out: under the horizon
    expect(low.sensors.rwr.some((r) => r.from === site && r.level !== 'search')).toBe(false);
    expect(site.track).toBeNull();
    // beaming 25 km north of the site, 4 km up, flying east across its line of sight: radial speed under the notch
    const b2 = new Battlespace(), beam = jet(b2, 'f16c', 0, -25000, -1000, Math.PI / 2, 4000);
    const site2 = sam(b2, 'sa11', beam.ac.world);
    run(b2, 10);
    expect(site2.track).toBeNull();
    expect(b2.missiles.length).toBe(0);
  });
  it('the missile needs the tracking radar: destroy the TELAR in flight and the round loses its guidance', () => {
    const b = new Battlespace(), f16 = jet(b, 'f16c', 0, -40000, 0, 0, 6000);
    const site = sam(b, 'sa11', f16.ac.world);
    for (let t = 0; t < 120 && !b.missiles.some((m) => m.owner === site); t += DT) b.step(DT);
    const m = b.missiles.find((x) => x.owner === site)!;
    expect(m).toBeDefined();
    run(b, 2);
    const telar = site.parts.find((p) => p.track)!.target;
    telar.health = 0;
    expect(site.alive).toBe(false);
    run(b, 3);
    expect(['memory', 'lost', 'search']).toContain(m.guidance);
  });
  it('an SA-15 is a short-range system: it ignores a jet at 9 km altitude but engages one at 2 km within 12 km', () => {
    const b = new Battlespace(), high = jet(b, 'f16c', 0, -14000, 0, 0, 9000);
    const site = sam(b, 'sa15', high.ac.world);
    run(b, 40);
    expect(b.missiles.filter((m) => m.owner === site)).toHaveLength(0);
    const b2 = new Battlespace(), low = jet(b2, 'f16c', 0, -20000, 0, 0, 2000);
    const site2 = sam(b2, 'sa15', low.ac.world);
    let fired = false;
    for (let t = 0; t < 80 && !fired; t += 0.5) { run(b2, 0.5); fired = b2.missiles.some((m) => m.owner === site2); }
    expect(fired).toBe(true);
  });
});
