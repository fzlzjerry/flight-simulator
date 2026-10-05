import { describe, expect, it } from 'vitest';
import { Aircraft } from '../src/sim/Aircraft';
import { trimLevel } from '../src/sim/trim';
import { Battlespace, type AircraftEntity } from '../src/sim/combat/Battlespace';
import { rcsToward, irToward } from '../src/sim/combat/signature';
import { defaultWorld, type World } from '../src/sim/World';
import { Vec3 } from '../src/sim/math/vec3';
import { loadAircraftData, loadWeapons } from './helpers/load';

const catalog = loadWeapons();

/** trimmed level flight at (n, e, alt) heading `hdg` (rad), engine at the trim power unless `power` given */
function put(b: Battlespace, id: string, team: number, n: number, e: number, alt: number, hdg: number, opts: { V?: number; world?: World } = {}): AircraftEntity {
  const ac = new Aircraft(loadAircraftData(id), opts.world ?? defaultWorld());
  const V = opts.V ?? 230;
  const r = trimLevel(ac, { alt, V, heading: hdg, north: n, east: e });
  ac.spawn({ pos: [n, e, -alt], V, heading: hdg, alpha: r.alpha, beta: r.beta, power: r.power, u: r.u });
  const ent = b.add(ac, team, id, null);
  ent.resync();
  return ent;
}

const track = (who: AircraftEntity, of: AircraftEntity) => who.sensors.tracks.find((t) => t.target === of);
/** Let the actual swept beam visit the targets; a sensor tick no longer reveals an entire volume. */
const sweep = (b: Battlespace) => { for (let i = 0; i < 20; i++) b.updateSensors(); };

describe('signatures', () => {
  it('radar cross-section: stealth fighters are smaller head-on than abeam and far smaller than legacy jets; stores add', () => {
    const f22 = new Aircraft(loadAircraftData('f22a')),
      f16 = new Aircraft(loadAircraftData('f16c')),
      su27 = new Aircraft(loadAircraftData('su27'));
    const nose = new Vec3(1, 0, 0),
      beam = new Vec3(0, 1, 0),
      thirty = new Vec3(Math.cos(0.52), Math.sin(0.52), 0);
    expect(rcsToward(f22, nose)).toBeCloseTo(1e-4, 8);
    expect(rcsToward(f22, beam)).toBeGreaterThan(50 * rcsToward(f22, nose));
    expect(rcsToward(f22, thirty)).toBeGreaterThan(rcsToward(f22, nose));
    expect(rcsToward(f22, thirty)).toBeLessThan(rcsToward(f22, beam));
    expect(rcsToward(f16, nose)).toBeGreaterThan(5000 * rcsToward(f22, nose));
    expect(rcsToward(su27, nose)).toBeGreaterThan(rcsToward(f16, nose));
    const clean = rcsToward(f16, nose);
    f16.loadStores(undefined, catalog);
    expect(rcsToward(f16, nose)).toBeGreaterThan(clean + 1);
    f22.loadStores(undefined, catalog);
    expect(rcsToward(f22, nose)).toBeCloseTo(1e-4, 8);
    f22.stores.setBay('main', true);
    for (let i = 0; i < 240; i++) f22.stores.step(1 / 240);
    expect(rcsToward(f22, nose)).toBeGreaterThan(1);
  });

  it('infrared: brightest from behind, the afterburner many times military power', () => {
    const b = new Battlespace();
    const e = put(b, 'f16c', 0, 0, 0, 3000, 0);
    const behind = new Vec3(-1, 0, 0),
      ahead = new Vec3(1, 0, 0);
    expect(irToward(e.ac, behind)).toBeGreaterThan(4 * irToward(e.ac, ahead));
    const cruise = irToward(e.ac, behind);
    e.ac.engines[0].reset(100);
    expect(irToward(e.ac, behind)).toBeGreaterThan(4 * cruise);
  });

  it('infrared: a destroyed engine of a twin is cold, halving the plume', () => {
    const b = new Battlespace();
    const e = put(b, 'su27', 0, 0, 0, 3000, 0);
    const behind = new Vec3(-1, 0, 0);
    const intact = irToward(e.ac, behind);
    e.ac.damage.hitModule('engine0', 1);
    expect(irToward(e.ac, behind)).toBeCloseTo(intact / 2, 6);
  });
});

describe('sensors', () => {
  it('radar range scales with the fourth root of RCS: a Su-27 head-on at 120 km, an F-22 only inside 8 km', () => {
    for (const [tgt, far, near] of [
      ['su27', 120e3, 135e3],
      ['f22a', 6.5e3, 8.5e3],
    ] as const) {
      const b = new Battlespace();
      const f16 = put(b, 'f16c', 0, 0, 0, 6000, 0);
      const t1 = put(b, tgt, 1, far, 0, 6000, Math.PI);
      sweep(b);
      expect(track(f16, t1)?.radar, `${tgt} at ${far}`).toBe(true);
      const b2 = new Battlespace();
      const g = put(b2, 'f16c', 0, 0, 0, 6000, 0);
      const t2 = put(b2, tgt, 1, near, 0, 6000, Math.PI);
      sweep(b2);
      expect(track(g, t2)?.radar ?? false, `${tgt} at ${near}`).toBe(false);
    }
  });

  it('look-down: a target crossing the beam below is lost in the clutter notch, one coming head-on is not', () => {
    for (const [hdg, seen] of [
      [Math.PI / 2, false],
      [Math.PI, true],
    ] as const) {
      const b = new Battlespace();
      const f16 = put(b, 'f16c', 0, 0, 0, 8000, 0);
      const su = put(b, 'su27', 1, 30e3, 0, 1000, hdg);
      sweep(b);
      expect(track(f16, su)?.radar ?? false, `heading ${hdg}`).toBe(seen);
    }
  });

  it('terrain masks the line of sight', () => {
    // a 3 km ridge across the path, 10 km out
    const world = defaultWorld({ heightAt: (n) => (Math.abs(n - 10e3) < 1000 ? 3000 : 0) });
    const b = new Battlespace();
    const f16 = put(b, 'f16c', 0, 0, 0, 1500, 0, { world });
    const su = put(b, 'su27', 1, 20e3, 0, 1500, Math.PI, { world });
    sweep(b);
    expect(track(f16, su)).toBeUndefined();
  });

  it('IRST: from behind at military power far beyond the head-on range; nothing for the RWR', () => {
    const b = new Battlespace();
    const su = put(b, 'su27', 1, 0, 0, 5000, 0);
    su.sensors.radarOn = false;
    const f16 = put(b, 'f16c', 0, 40e3, 0, 5000, 0); // flying away: its tail toward the Su-27
    f16.ac.engines[0].reset(50);
    sweep(b);
    expect(track(su, f16)?.irst).toBe(true);
    expect(f16.sensors.rwr).toHaveLength(0);
    const b2 = new Battlespace();
    const su2 = put(b2, 'su27', 1, 0, 0, 5000, 0);
    const head = put(b2, 'f16c', 0, 40e3, 0, 5000, Math.PI); // nose-on: about 19 km
    head.ac.engines[0].reset(50);
    sweep(b2);
    expect(track(su2, head)?.irst ?? false).toBe(false);
  });

  it('RWR: an ordinary radar is heard beyond its own detection range, an LPI radar only well inside it; a lock always', () => {
    const b = new Battlespace();
    const f16 = put(b, 'f16c', 0, 0, 0, 8000, 0);
    const f22 = put(b, 'f22a', 1, 150e3, 0, 8000, Math.PI);
    sweep(b);
    // the F-22 tracks the F-16 at 150 km; the F-16 neither sees it nor hears its radar
    expect(track(f22, f16)?.radar).toBe(true);
    expect(track(f16, f22)).toBeUndefined();
    expect(f16.sensors.rwr).toHaveLength(0);
    f22.sensors.cycleLock();
    expect(f22.sensors.lock).toBe(f16);
    sweep(b);
    expect(f16.sensors.rwr.map((r) => [r.locked, r.name])).toEqual([[true, 'AN/APG-77']]);
    // a Su-27's N001 sees the F-16 out to ≈68 km; the F-16's RWR hears it out to ≈1.5× that: at 90 km the F-16 is
    // warned while the Su-27 still cannot see it
    const b3 = new Battlespace();
    const g = put(b3, 'f16c', 0, 0, 0, 8000, 0);
    const su = put(b3, 'su27', 1, 90e3, 0, 8000, Math.PI);
    sweep(b3);
    expect(track(su, g)?.radar ?? false).toBe(false);
    expect(g.sensors.rwr.map((r) => r.locked)).toEqual([false]);
  });

  it('lock: nearest the nose first, cycles, and drops when the target leaves the search volume', () => {
    const b = new Battlespace();
    const f16 = put(b, 'f16c', 0, 0, 0, 6000, 0);
    const a = put(b, 'su27', 1, 40e3, 3e3, 6000, Math.PI);
    const c = put(b, 'su27', 1, 40e3, 15e3, 6000, Math.PI);
    sweep(b);
    expect(f16.sensors.cycleLock()).toBe(a);
    expect(f16.sensors.cycleLock()).toBe(c);
    expect(f16.sensors.cycleLock()).toBeNull();
    f16.sensors.cycleLock();
    // the target flies to 90° off the nose (outside ±60°)
    a.ac.spawn({ pos: [0, 40e3, -6000], V: 230, heading: 0 });
    a.resync();
    sweep(b);
    expect(f16.sensors.lock).toBeNull();
  });

  it('a lock requested on a contact that is shot down stops pending, so the next request locks', () => {
    const b = new Battlespace();
    const f16 = put(b, 'f16c', 0, 0, 0, 6000, 0);
    const a = put(b, 'su27', 1, 30e3, 2e3, 6000, Math.PI);
    const c = put(b, 'su27', 1, 30e3, 8e3, 6000, Math.PI);
    sweep(b);
    f16.sensors.selectedId = a.id;
    f16.sensors.requestLock();
    expect(f16.sensors.lockPending).toBe(true);
    b.remove(a);
    sweep(b);
    expect(f16.sensors.lockPending).toBe(false);
    f16.sensors.selectedId = c.id;
    f16.sensors.requestLock();
    sweep(b);
    sweep(b);
    expect(f16.sensors.lock).toBe(c);
  });
});

