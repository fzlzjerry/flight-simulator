import { describe, expect, it } from 'vitest';
import { PilotPhysiology } from '../src/sim/PilotPhysiology';

const hold = (p: PilotPhysiology, g: number, seconds: number, dt = 1 / 60) => { for (let t = 0; t < seconds; t += dt) p.step(g, dt); return p.vision; };

describe('pilot g tolerance', () => {
  it('5 g sustained costs nothing; a 1 s spike to 9 g costs little', () => {
    const p = new PilotPhysiology();
    expect(hold(p, 5, 60).grey).toBe(0);
    p.reset(); hold(p, 1, 2); const v = hold(p, 9, 1);
    expect(v.black).toBeLessThan(0.05); expect(v.gloc).toBe(false);
  });
  it('a 9 g turn: deep grey-out within seconds, conscious for a while, G-LOC when held too long', () => {
    const p = new PilotPhysiology();
    const v5 = { ...hold(p, 9, 5) };
    expect(v5.grey).toBeGreaterThan(0.7); expect(v5.gloc).toBe(false);
    let glocAt = -1;
    for (let t = 5; t < 90 && glocAt < 0; t += 1 / 60) if (p.step(9, 1 / 60).gloc) glocAt = t;
    expect(glocAt).toBeGreaterThan(12); expect(glocAt).toBeLessThan(60);
  });
  it('G-LOC lasts ~12 s, then vision returns over ~6 s; a rapid 11 g pull blacks out at once', () => {
    const p = new PilotPhysiology();
    hold(p, 11, 4);
    expect(p.vision.gloc).toBe(true);
    hold(p, 1, 11);
    expect(p.vision.gloc).toBe(true);
    hold(p, 1, 2);
    expect(p.vision.gloc).toBe(false); expect(p.vision.waking).toBeGreaterThan(0);
    hold(p, 1, 7);
    expect(p.vision.waking).toBe(0); expect(p.vision.black).toBe(0);
  });
  it('red-out under negative g', () => {
    const p = new PilotPhysiology();
    expect(hold(p, -3, 5).red).toBeGreaterThan(0.9);
    expect(hold(p, 1, 5).red).toBe(0);
  });
});
