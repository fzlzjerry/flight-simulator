import { describe, expect, it } from 'vitest';
import { WindField, Turbulence, SpatialWake } from '../src/sim/weather/Wind';
import { Vec3 } from '../src/sim/math/vec3';
import { newBodyState } from '../src/sim/body/RigidBody6DOF';
import { trimmedAircraft, fly } from './helpers/sim';
import { RAD } from '../src/sim/units';

describe('wind field', () => {
  it('superposes shared wakes; sample order and consumer do not affect the result', () => {
    const w = new WindField(), p = new Vec3(-30, 2, -500);
    const settings = { origin: new Vec3(0, 0, -500), heading: 0, length: 150, width: 10, downwash: 4 };
    w.registerSource('aircraft', new SpatialWake(settings));
    const alone = w.velocityAt(p, 500);
    w.registerSource('ship', new SpatialWake({ ...settings, downwash: 0, turbulence: 2 }));
    const both = w.velocityAt(p, 500);
    expect(alone.z).toBeGreaterThan(1); expect(both).not.toEqual(alone);
    expect(w.velocityAt(new Vec3(20, 0, -500), 500).length()).toBe(0);
    expect(w.velocityAt(p, 500)).toEqual(both);
    w.removeSource('ship'); expect(w.velocityAt(p, 500)).toEqual(alone);
    w.removeSource('aircraft'); expect(w.calm).toBe(true);
  });
  it('alpha authority probes preserve airspeed and sideslip on a windy glide', () => {
    const { ac: clean } = trimmedAircraft('f16c', { alt: 500, V: 150, gamma: -0.035 });
    const { ac: windy } = trimmedAircraft('f16c', { alt: 500, V: 150, gamma: -0.035 });
    const w = new Vec3(-15, 0, 0);
    windy.world.wind = new WindField();
    windy.world.wind.registerSource('uniform', { velocityAt: (_, out) => out.copy(w) });
    const s = windy.readState(newBodyState()); s.vel.add(s.quat.rotateInverse(w)); windy.body.spawn(s); windy.observe(0);
    expect(windy.nzPerAlpha()).toBeCloseTo(clean.nzPerAlpha(), 8);
    for (const alpha of [-0.12, 0.06, 0.3]) {
      const fc = new Vec3(), fw = new Vec3(), mc = new Vec3(), mw = new Vec3();
      clean.forceMomentAtAlpha(alpha, clean.effPos, fc, mc); windy.forceMomentAtAlpha(alpha, windy.effPos, fw, mw);
      expect(Vec3.sub(fc, fw).length()).toBeLessThan(1e-6);
      expect(Vec3.sub(mc, mw).length()).toBeLessThan(1e-6);
    }
  });
  it('grows through the boundary layer, veers, and is strongest near the tropopause', () => {
    const w = new WindField({ speed_ms: 10, from_deg: 270, turbulence: 0 });
    const s10 = w.meanAt(10, 10).length(), s100 = w.meanAt(100, 100).length(), s1k = w.meanAt(1000, 1000).length();
    expect(s10).toBeCloseTo(10, 6);
    expect(s100).toBeGreaterThan(13); expect(s100).toBeLessThan(14.5);
    expect(s1k).toBeCloseTo(10 * Math.pow(100, 1 / 7), 3);
    expect(w.meanAt(10000, 11000).length()).toBeGreaterThan(1.55 * s1k);
    expect(w.meanAt(10000, 18000).length()).toBeLessThan(w.meanAt(10000, 11000).length());
    // from the west: blowing east at the surface, veered toward south-east aloft
    const surface = w.meanAt(10, 10);
    expect(surface.y).toBeCloseTo(10, 6); expect(Math.abs(surface.x)).toBeLessThan(1e-6);
    expect(w.meanAt(1000, 1000).x).toBeLessThan(0);
  });
  it('turbulence: zero mean, the level\'s intensity, repeats with the seed', () => {
    const a = new Turbulence(7), b = new Turbulence(7);
    let sum = 0, sq = 0;
    const n = 200000;
    for (let i = 0; i < n; i++) { const g = a.step(1 / 240, 2, 250, 5000).z; sum += g; sq += g * g; expect(b.step(1 / 240, 2, 250, 5000).z).toBe(g); }
    const sigma = Math.sqrt(sq / n - (sum / n) ** 2);
    expect(Math.abs(sum / n)).toBeLessThan(0.5);
    expect(sigma).toBeGreaterThan(2); expect(sigma).toBeLessThan(4);
  });
});

describe('flying in the wind', () => {
  it('a headwind slows the jet over the ground, not through the air; a crosswind makes it crab', () => {
    const { ac, cmd } = trimmedAircraft('f16c', { alt: 300, V: 150 });
    ac.freezeFuel = true;
    ac.world.wind = new WindField({ speed_ms: 15, from_deg: 0, turbulence: 0 });
    const head = ac.world.wind.meanAt(ac.obs.agl, ac.obs.alt);
    fly(ac, 20, () => cmd);
    const gs = Math.hypot(ac.obs.vn, ac.obs.ve);
    expect(ac.obs.tas - gs).toBeGreaterThan(head.length() * 0.7);
    ac.world.wind.settings = { speed_ms: 15, from_deg: 90, turbulence: 0 };
    fly(ac, 30, () => cmd);
    const crab = Math.abs(((ac.obs.heading - ac.obs.track + 3 * Math.PI) % (2 * Math.PI)) - Math.PI) * RAD;
    expect(crab).toBeGreaterThan(3);
    expect(Math.abs(ac.obs.beta) * RAD).toBeLessThan(1);
  });
  it('moderate turbulence bumps the load factor; still air does not', () => {
    const bumps = (level: 0 | 2) => {
      const { ac, cmd } = trimmedAircraft('f16c', { alt: 300, V: 180 });
      ac.freezeFuel = true;
      ac.world.wind = new WindField({ speed_ms: 0, from_deg: 0, turbulence: level });
      let min = Infinity, max = -Infinity;
      fly(ac, 20, () => cmd, (t) => { if (t > 2) { min = Math.min(min, ac.obs.nz); max = Math.max(max, ac.obs.nz); } });
      expect(ac.crashed).toBe(false);
      return max - min;
    };
    expect(bumps(0)).toBeLessThan(0.05);
    expect(bumps(2)).toBeGreaterThan(0.3);
    expect(bumps(2)).toBeLessThan(3);
  });
});
