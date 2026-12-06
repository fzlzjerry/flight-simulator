import { describe, expect, it } from 'vitest';
import { Battlespace } from '../src/sim/combat/Battlespace';
import { Parachute } from '../src/sim/combat/Parachute';
import { defaultWorld } from '../src/sim/World';
import { Vec3 } from '../src/sim/math/vec3';
import { stallTable, stallWarningAlpha, stallWarningState, STALL_MARGIN } from '../src/sim/stallWarning';
import { warnings } from '../src/audio/soundModel';
import { DEG } from '../src/sim/units';
import { jet, run } from './helpers/combat';
import { loadAircraftData } from './helpers/load';
import { trimmedAircraft } from './helpers/sim';

describe('ejection', () => {
  it('the seat clears the jet, the canopy opens and the pilot comes down at a parachute\'s rate', () => {
    const world = defaultWorld();
    const c = new Parachute(1, new Vec3(0, 0, -3000), new Vec3(220, 0, 0), new Vec3(0, 0, -1), world);
    let maxUp = 0;
    for (let t = 0; t < 1.5; t += 0.01) { c.step(0.01); maxUp = Math.max(maxUp, -c.pos.z - 3000); }
    expect(maxUp).toBeGreaterThan(8);
    expect(c.open).toBe(0);
    for (let t = 0; t < 30; t += 0.01) c.step(0.01);
    expect(c.open).toBe(1);
    expect(c.vel.z).toBeGreaterThan(5); expect(c.vel.z).toBeLessThan(9);
    expect(Math.hypot(c.vel.x, c.vel.y)).toBeLessThan(1);
    for (let t = 0; t < 600 && !c.landed; t += 0.05) c.step(0.05);
    expect(c.landed).toBe(true);
    expect(-c.pos.z).toBeCloseTo(Math.max(world.terrain.heightAt(c.pos.x, c.pos.y), 0), 3);
  });
  it('a high ejection free-falls to the opening height', () => {
    const c = new Parachute(1, new Vec3(0, 0, -9000), new Vec3(250, 0, 0), new Vec3(0, 0, -1), defaultWorld());
    for (let t = 0; t < 5; t += 0.01) c.step(0.01);
    expect(c.open).toBe(0);
    for (let t = 0; t < 120 && c.open === 0; t += 0.01) c.step(0.01);
    expect(-c.pos.z).toBeLessThan(4600); expect(-c.pos.z).toBeGreaterThan(4000);
  });
  it('the player ejects: out of the fight, the jet goes on uncontrolled, a parachute appears; a second eject does nothing', () => {
    const b = new Battlespace(), own = jet(b, 'f16c', 0), foe = jet(b, 'su27', 1, 20000, 0, Math.PI);
    b.eject(own);
    expect(own.alive).toBe(false);
    expect(own.ac.cmd.throttle).toBe(0);
    expect(b.chutes).toHaveLength(1);
    b.eject(own);
    expect(b.chutes).toHaveLength(1);
    run(b, 2);
    expect(b.chutes[0].pos.z).toBeLessThan(own.curr.pos.z + 50);
    expect(foe.alive).toBe(true);
    b.clear();
    expect(b.chutes).toHaveLength(0);
  });
});

describe('stall warning', () => {
  it('uses the same threshold and inhibit state for display and audio', () => {
    const { ac } = trimmedAircraft('f16c', { alt: 3000, V: 210 });
    stallTable(ac.data);
    ac.obs.alpha = stallWarningState(ac).threshold + DEG;
    expect(stallWarningState(ac).active).toBe(true);
    expect(warnings(ac).stall).toBe(stallWarningState(ac).active);
    ac.fcs.status.hoverMode = true;
    expect(warnings(ac).stall).toBe(false); expect(stallWarningState(ac).active).toBe(false);
  });
  it('sounds a few degrees short of each type\'s maximum-lift α, never at the F-16\'s limiter', () => {
    for (const id of ['f16c', 'su27', 'f22a']) {
      const data = loadAircraftData(id), t = stallTable(data);
      for (const a of t) { expect(a).toBeGreaterThan(20 * DEG); expect(a).toBeLessThan(45 * DEG); }
      expect(stallWarningAlpha(data, 0.3)).toBeCloseTo(t[0] + (t[1] - t[0]) * 0.5 - STALL_MARGIN, 6);
    }
    expect(stallWarningAlpha(loadAircraftData('f16c'), 0.4)).toBeGreaterThan(loadAircraftData('f16c').fcs.limits.alphaMax_deg! * DEG);
  });
  it('a level cruise is quiet; past the warning α it sounds', () => {
    const { ac } = trimmedAircraft('su27', { alt: 3000, V: 200 });
    stallTable(ac.data);
    ac.step(1 / 240, { ...ac.cmd });
    expect(warnings(ac).stall).toBe(false);
    (ac.obs as { alpha: number }).alpha = stallWarningAlpha(ac.data, ac.obs.mach) + 1 * DEG;
    expect(warnings(ac).stall).toBe(true);
  });
});
