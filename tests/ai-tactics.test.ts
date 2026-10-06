import { describe, expect, it } from 'vitest';
import { Bfm, type BfmInput } from '../src/control/Bfm';
import { AiPilot } from '../src/control/AiPilot';
import { Vec3 } from '../src/sim/math/vec3';
import { DEG } from '../src/sim/units';

const own = (time: number, target: BfmInput['target'], skill = 1, speed = 220): BfmInput =>
  ({ time, position: new Vec3(0, 0, -3000), velocity: new Vec3(speed, 0, 0), target, skill });
const at = (n: number, e: number, heading: number, speed: number, id = 7) =>
  ({ id, position: new Vec3(n, e, -3000), velocity: new Vec3(Math.cos(heading) * speed, Math.sin(heading) * speed, 0) });
/** feed a turning target for a second (its turn rate comes from its observed velocity) */
function turning(bfm: Bfm, make: (h: number) => BfmInput['target'], rate: number, base: (t: BfmInput['target'], time: number) => BfmInput) {
  for (let i = 0; i <= 10; i++) bfm.update(base(make(rate * i * 0.1), i * 0.1));
  return bfm.update(base(make(rate * 1.1), 1.1));
}

describe('AI basic fighter manoeuvres', () => {
  it('breaks toward an attacker on its six at full power; when it overshoots, reverses into it slow (the scissors)', () => {
    const bfm = new Bfm();
    const brk = bfm.update(own(0, at(-800, 150, 0, 260)))!;
    expect(brk.phase).toBe('break'); expect(brk.throttle).toBe('max');
    expect(brk.aim.y).toBeGreaterThan(0.6); // a hard turn to the right, the attacker's side
    const rev = bfm.update(own(1, at(250, -200, 0.4, 250), 1, 260))!;
    expect(rev.phase).toBe('scissors'); expect(rev.throttle).toBe('idle'); expect(rev.speedbrake).toBe(true);
    expect(rev.aim.y).toBeLessThan(0); // now into it, on the left
    const rookie = new Bfm();
    rookie.update(own(0, at(-800, 150, 0, 260), 0));
    expect(rookie.update(own(1, at(250, -200, 0.4, 250), 0))?.phase).not.toBe('scissors');
  });
  it('overtaking a turning target fast inside 1.2 km: a high yo-yo (up and throttle back)', () => {
    const r = turning(new Bfm(), (h) => at(850, 300, 30 * DEG + h, 200), 6 * DEG, (t, time) => own(time, t, 1, 300))!;
    expect(r.phase).toBe('high-yoyo'); expect(r.aim.z).toBeLessThan(-0.3); expect(r.throttle).toBe('idle');
  });
  it('falling behind a hard-turning target at 2 km: a low yo-yo (nose low inside its turn)', () => {
    const r = turning(new Bfm(), (h) => at(1900, 400, 20 * DEG + h, 230), 9 * DEG, (t, time) => own(time, t, 1, 200))!;
    expect(r.phase).toBe('low-yoyo'); expect(r.aim.z).toBeGreaterThan(0.2);
  });
  it('head-on with lateral room: a lead turn toward its tail; close behind and overtaking: lag pursuit', () => {
    const lead = new Bfm().update(own(0, at(2000, 600, Math.PI, 250), 1, 250))!;
    expect(lead.phase).toBe('lead-turn'); expect(lead.aim.y).toBeGreaterThan(0.3);
    const lag = new Bfm().update(own(0, at(600, 30, 0, 170), 1, 230))!;
    expect(lag.phase).toBe('lag');
    expect(new Bfm().update(own(0, at(5000, 0, Math.PI, 250)))).toBeNull(); // beyond 3 km: not BFM
  });
});

describe('AI missile defence by time to go', () => {
  const threat = (estimatedTime: number | null) => ({ defense: { threats: [{ id: 3, state: 'fresh', age: 5, estimatedTime, direction: new Vec3(1, 0, 0), kind: 'radar' }] } });
  const phase = (skill: 'rookie' | 'regular' | 'ace', time: number | null) => {
    const pilot = new AiPilot({ behaviour: 'combat', home: [0, 0], altitude_m: 3000, speed_ms: 220, skill });
    (pilot as unknown as { assessThreats(s: unknown): void }).assessThreats({ id: 1, ...threat(time) });
    return pilot.evade.phase;
  };
  it('drags a radar missile still far off, beams it closer in, breaks at the end; a rookie only beams and breaks', () => {
    expect(phase('regular', 30)).toBe('drag');
    expect(phase('ace', 9)).toBe('beam');
    expect(phase('regular', 1.5)).toBe('break');
    expect(phase('rookie', 30)).toBe('beam');
  });
});

import { Battlespace } from '../src/sim/combat/Battlespace';
import { catalog, jet, DT } from './helpers/combat';

describe('AI tactics in flight', () => {
  it('a guns-only fight from a head-on pass: both fly BFM (several manoeuvres), stay clear of the ground, keep flying', () => {
    const b = new Battlespace();
    const a = jet(b, 'f16c', 0, 0, 0, 0, 4000), c = jet(b, 'su27', 1, 3000, 400, Math.PI, 4000);
    const pa = new AiPilot({ behaviour: 'combat', home: [0, 0], altitude_m: 4000, speed_ms: 230, skill: 'ace' });
    const pc = new AiPilot({ behaviour: 'combat', home: [3000, 0], altitude_m: 4000, speed_ms: 230, skill: 'regular' });
    for (const [e, p] of [[a, pa], [c, pc]] as const) { e.controller = p; e.ac.loadStores({}, catalog); p.reset(e.ac.cmd.throttle); b.knownHostiles.add(e.id); }
    const phases = new Set<string>();
    let lowest = Infinity;
    for (let t = 0; t < 90; t += DT) {
      b.step(DT);
      phases.add(pa.bfmPhase); phases.add(pc.bfmPhase);
      for (const e of [a, c]) if (e.alive) lowest = Math.min(lowest, e.ac.obs.agl);
    }
    phases.delete('none');
    expect(phases.size).toBeGreaterThanOrEqual(3);
    expect(lowest).toBeGreaterThan(150);
    expect([a, c].every((e) => Number.isFinite(e.curr.pos.x))).toBe(true);
  });
  it('two of us on one target 40 km off split to bracket it', () => {
    const b = new Battlespace();
    const one = jet(b, 'f16c', 0, 0, -1000, 0, 7000), two = jet(b, 'f16c', 0, 0, 1000, 0, 7000), bandit = jet(b, 'su27', 1, 40000, 0, Math.PI, 7000);
    const pilots = [one, two].map((e) => { const p = new AiPilot({ behaviour: 'combat', home: [0, 0], altitude_m: 7000, speed_ms: 250 }); e.controller = p; p.reset(e.ac.cmd.throttle); return p; });
    bandit.ac.loadStores({}, catalog);
    for (const e of [one, two, bandit]) b.knownHostiles.add(e.id);
    for (let t = 0; t < 25; t += DT) b.step(DT);
    expect(pilots.every((p) => p.target === bandit)).toBe(true);
    // heading apart: one left of the line to the bandit, the other right
    const bearing = (e: typeof one) => Math.atan2(Math.sin(e.ac.obs.heading), Math.cos(e.ac.obs.heading));
    expect(Math.sign(bearing(one))).not.toBe(Math.sign(bearing(two)));
    expect(Math.abs(bearing(one) - bearing(two))).toBeGreaterThan(30 * DEG);
  });
});
