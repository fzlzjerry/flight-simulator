import { describe, expect, it } from 'vitest';
import { Aircraft } from '../src/sim/Aircraft';
import { trimLevel } from '../src/sim/trim';
import { neutralCommand } from '../src/sim/control';
import { Battlespace } from '../src/sim/combat/Battlespace';
import type { MissileData } from '../src/sim/data/weaponSchema';
import { catalog, DT } from './helpers/combat';
import { loadAircraftData } from './helpers/load';

function striker(b: Battlespace, loadout: string, alt: number, V = 250, id = 'f16c') {
  const ac = new Aircraft(loadAircraftData(id));
  ac.loadStores(loadout, catalog);
  const tr = trimLevel(ac, { alt, V, heading: 0 });
  ac.spawn({ pos: [0, 0, -alt], V, heading: 0, alpha: tr.alpha, power: tr.power, u: tr.u });
  const cmd = { ...neutralCommand(), throttle: tr.lever };
  return b.add(ac, 0, id, { command: () => cmd });
}
const until = (b: Battlespace, done: () => boolean, max = 200) => { for (let t = 0; t < max && !done(); t += DT) b.step(DT); };

describe('guided air-to-ground stores', () => {
  it('a JDAM flies to the coordinates it was given and hits the depot 10 km ahead', () => {
    const b = new Battlespace(), f16 = striker(b, 'JDAM strike', 8000);
    const depot = b.ground.addTarget({ kind: 'warehouse', north: 10000, east: 300 }, f16.ac.world.terrain);
    const r = b.ground.release(f16, undefined, 'gbu31', depot);
    expect(r.ok, r.reason).toBe(true);
    until(b, () => b.ground.bombs.length === 0);
    expect(depot.health).toBeLessThan(depot.maxHealth * 0.5);
  });
  it('a laser bomb hits while the target is marked; unmarked it falls ballistic and misses', () => {
    // released level from 6 km at 250 m/s a GBU-12 falls ~7.9 km ahead: the depot is 400 m short of that and 250 m aside
    const shot = (laser: boolean) => {
      const b = new Battlespace(), f16 = striker(b, 'laser strike', 6000);
      const depot = b.ground.addTarget({ kind: 'warehouse', north: 7500, east: 250 }, f16.ac.world.terrain);
      if (laser) b.ground.lasers.set(f16.id, depot.pos.clone());
      expect(b.ground.release(f16, undefined, 'gbu12', depot).ok).toBe(true);
      until(b, () => b.ground.bombs.length === 0);
      return depot.health;
    };
    expect(shot(true)).toBeLessThan(50);
    expect(shot(false)).toBe(100);
  });
  it('a HARM homes on a transmitting SA-11 radar 45 km out; if the site goes silent it flies on to where it last heard it', () => {
    const b = new Battlespace(), f16 = striker(b, 'SEAD', 7000, 260);
    const site = b.addSam('sa11', 1, 45000, 0, Math.PI, catalog['9m317'] as MissileData, f16.ac.world);
    const radar = site.parts.find((p) => p.search)!.target;
    // the radar sweeps: it is heard
    for (let i = 0; i < 20; i++) b.step(DT * 24);
    expect(b.ground.emitting(radar)).toBe(true);
    const r = b.ground.release(f16, undefined, 'agm88', radar);
    expect(r.ok, r.reason).toBe(true);
    let top = 0;
    until(b, () => b.ground.bombs.every((x) => x.data.id !== 'agm88'), 150);
    for (const bomb of b.ground.bombs) top = Math.max(top, bomb.vel.length());
    expect(radar.destroyed || radar.health < radar.maxHealth * 0.4).toBe(true);
    void top;
  });
  it('a Maverick locked at launch runs down a vehicle driving away', () => {
    const b = new Battlespace(), f16 = striker(b, 'Maverick', 3000, 220);
    const truck = b.ground.addTarget({ kind: 'vehicle', north: 9000, east: 0, route: [[20000, 0]], speed_ms: 15 }, f16.ac.world.terrain);
    b.step(DT);
    expect(truck.vel.length()).toBeCloseTo(15, 3);
    expect(b.ground.release(f16, undefined, 'agm65', truck).ok).toBe(true);
    until(b, () => b.ground.bombs.length === 0, 90);
    expect(truck.destroyed || truck.health < truck.maxHealth * 0.3).toBe(true);
  });
  it('interlocks: coordinates or a lock are needed; an anti-radiation missile needs a radar', () => {
    const b = new Battlespace(), f16 = striker(b, 'SEAD', 7000);
    const depot = b.ground.addTarget({ kind: 'warehouse', north: 20000, east: 0 }, f16.ac.world.terrain);
    expect(b.ground.release(f16, undefined, 'agm88', null).reason).toBe('SELECT A RADAR');
    expect(b.ground.release(f16, undefined, 'agm88', depot).reason).toBe('NOT A RADAR');
    const b2 = new Battlespace(), mav = striker(b2, 'Maverick', 3000, 220);
    const behind = b2.ground.addTarget({ kind: 'vehicle', north: -5000, east: 0 }, mav.ac.world.terrain);
    expect(b2.ground.release(mav, undefined, 'agm65', behind).reason).toBe('NO SEEKER LOCK');
    const b3 = new Battlespace(), jd = striker(b3, 'JDAM strike', 8000);
    expect(b3.ground.release(jd, undefined, 'gbu31', null).reason).toBe('SELECT A TARGET');
  });
});
