import { describe, expect, it } from 'vitest';
import { Aircraft } from '../src/sim/Aircraft';
import { newBodyState } from '../src/sim/body/RigidBody6DOF';
import { Carrier, CarrierTerrain } from '../src/sim/Carrier';
import { defaultWorld, type Terrain } from '../src/sim/World';
import { trimGround } from '../src/sim/trim';
import { neutralCommand } from '../src/sim/control';
import { loadAircraftData } from './helpers/load';
import { DT } from './helpers/sim';

const sea: Terrain = { heightAt: () => 0, surfaceAt: () => 'water', maxHeight: 0 };
it('rotates the actual ski-jump gradient and rigid deck velocity into NED', () => {
  const terrain = new CarrierTerrain(sea), c = new Carrier(30, 80, 1.2);
  terrain.carrier = c;
  for (const x of [0, 110, 125]) {
    const [n,e] = c.toWorld(x, -6), normal = terrain.normalAt(n,e);
    const dhDn = (terrain.heightAt(n + 0.001,e) - terrain.heightAt(n - 0.001,e)) / 0.002;
    const dhDe = (terrain.heightAt(n,e + 0.001) - terrain.heightAt(n,e - 0.001)) / 0.002;
    expect(normal.x / normal.z).toBeCloseTo(dhDn, 5); expect(normal.y / normal.z).toBeCloseTo(dhDe, 5);
    expect(terrain.surfaceVelocity(n,e)).toEqual(c.velocity);
  }
});
function onDeck(fromBow = 200) {
  const carrier = new Carrier(0, 0, 0), terrain = new CarrierTerrain(sea);
  terrain.carrier = carrier;
  const ac = new Aircraft(loadAircraftData('f35b'), defaultWorld(terrain));
  const spot = carrier.spot(fromBow);
  const r = trimGround(ac, { north: spot.north, east: spot.east, heading: spot.heading, fuelFraction: 0.6, power: 0 });
  ac.spawn({ pos: [spot.north, spot.east, -r.alt], V: carrier.speed, heading: spot.heading, pitch: r.pitch, alpha: r.pitch, gamma: 0, power: 0, gearDown: true, fuelFraction: 0.6 });
  return { carrier, terrain, ac };
}

describe('the carrier', () => {
  it('is a deck 22.3 m above the sea, a ski-jump rising 6.4 m at the bow, islands to starboard; the sea beyond', () => {
    const c = new Carrier(1000, 2000, Math.PI / 2), t = new CarrierTerrain(sea); t.carrier = c;
    const at = (x: number, y: number) => { const [n, e] = c.toWorld(x, y); return t.heightAt(n, e); };
    expect(at(0, 0)).toBeCloseTo(22.34, 6); expect(at(135.9, 0)).toBeCloseTo(22.34 + 6.4, 1);
    expect(at(50, 25)).toBeCloseTo(22.34 + 25.4, 6); expect(at(-30, 20)).toBeCloseTo(22.34 + 30.7, 6); expect(at(0, 45)).toBe(0);
    const [n, e] = c.toWorld(0, 0);
    expect(t.surfaceAt(n, e)).toBe('runway'); expect(t.surfaceVelocity(n, e)![1]).toBeCloseTo(12, 6);
    c.step(10); expect(c.east).toBeCloseTo(2120, 6);
    expect(t.hoverReference(n + 300, e, 120)).not.toBeNull(); expect(t.hoverReference(n, e, 800)).toBeNull();
  });
  it('an F-35B on the deck, braked at idle, rides along with the ship (no sliding off the stern)', () => {
    const { carrier, ac } = onDeck();
    const cmd = { ...neutralCommand(), throttle: 0, gearDown: true, brakeL: 1, brakeR: 1 };
    for (let t = 0; t < 10; t += DT) { carrier.step(DT); ac.step(DT, cmd); }
    expect(ac.crashed, ac.crashReason).toBe(false);
    expect(ac.wow).toBeGreaterThanOrEqual(2);
    const [vn, ve] = carrier.velocity;
    expect(Math.abs(ac.obs.vn - vn) + Math.abs(ac.obs.ve - ve)).toBeLessThan(0.3);
    const s = ac.readState(newBodyState());
    expect(carrier.onDeck(s.pos.x, s.pos.y)).toBe(true);
  });
  it('a full-afterburner run of 240 m leaves the ski-jump climbing; a ship-relative hover sets down on the deck', () => {
    const { carrier, ac } = onDeck(240);
    let left = -1;
    for (let t = 0; t < 16 && left < 0; t += DT) {
      carrier.step(DT);
      ac.step(DT, { ...neutralCommand(), throttle: t > 2 ? ac.data.propulsion.throttle.max : 0, gearDown: true, brakeL: t > 2 ? 0 : 1, brakeR: t > 2 ? 0 : 1 });
      const s = ac.readState(newBodyState());
      if (!carrier.onDeck(s.pos.x, s.pos.y)) left = ac.obs.gamma;
    }
    expect(ac.crashed, ac.crashReason).toBe(false);
    expect(left).toBeGreaterThan(0.1); // ~10° up off the lip
    // the landing: hovering 25 m over the deck, moving with the ship, let down at 0.7 m/s
    const c2 = new Carrier(0, 0, 0), t2 = new CarrierTerrain(sea); t2.carrier = c2;
    const vl = new Aircraft(loadAircraftData('f35b'), defaultWorld(t2));
    const [n, e] = c2.toWorld(-40, -4);
    vl.spawn({ pos: [n, e, -45], V: c2.speed, heading: 0, gamma: 0, alpha: 0, power: 44, stovl: 1, gearDown: true, fuelFraction: 0.3 });
    for (let t = 0; t < 45 && vl.wow < 2; t += DT) { c2.step(DT); vl.step(DT, { ...neutralCommand(), stovl: true, climb: -0.25, gearDown: true }); }
    expect(vl.crashed, vl.crashReason).toBe(false);
    expect(vl.wow).toBeGreaterThanOrEqual(2);
    const s = vl.readState(newBodyState());
    expect(c2.onDeck(s.pos.x, s.pos.y)).toBe(true);
    expect(Math.hypot(vl.obs.vn - c2.speed, vl.obs.ve)).toBeLessThan(0.5);
  });
});
