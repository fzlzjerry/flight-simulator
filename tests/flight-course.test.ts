import { afterEach, describe, expect, it, vi } from 'vitest';
import { airStart, courseBest, recordCourse, soloChoice } from '../src/app/flightTest';
import { CourseGates } from '../src/render/CourseGates';
import { FloatingOrigin } from '../src/render/FloatingOrigin';
import { Aircraft } from '../src/sim/Aircraft';
import { Battlespace } from '../src/sim/combat/Battlespace';
import { COURSES, FlightCourse, type CourseId, type Gate } from '../src/sim/FlightCourse';
import type { Landing } from '../src/sim/FlightTelemetry';
import { Simulation } from '../src/sim/Simulation';
import { trimLevel } from '../src/sim/trim';
import { KMH } from '../src/sim/units';
import type { SpawnChoice } from '../src/ui/Menu';
import { NORTHFIELD } from '../src/world/runway';
import { groundHeight } from '../src/world/terrainHeight';
import { allAircraftIds, loadAircraftData } from './helpers/load';

const courses = Object.keys(COURSES) as CourseId[];
const menu: SpawnChoice = {
  id: 'j20', start: 'cold', airfield: 'north', alt: 4000, speedKmh: 700, heading: 90,
  campaignStage: 1, opponents: { count: 4, type: 'same', behaviour: 'patrol', seed: 0, wingmen: 2, bearing_deg: 123 },
};
const position = (g: Gate, distance: number, vertical = 0) => ({
  x: g.north + Math.cos(g.heading) * distance, y: g.east + Math.sin(g.heading) * distance, z: -g.alt - vertical,
});
function pass(run: FlightCourse, time: number, tas = 200, offset = 0) {
  const g = run.gate!;
  run.step(position(g, -400, offset), position(g, 100, offset), time, tas, true, null);
}
function fly(id: CourseId, interval: number, speed = 200) {
  const run = new FlightCourse(id);
  for (let i = 1; i <= run.route.gates.length; ++i) pass(run, i * interval, speed);
  return run;
}
const touchdown: Landing = { t: 45, runway: '36', sink: 1.6, offset: -1, along: 330, rollout: 900, status: 'stopped' };
const runway = { x: 1230, y: -1, z: -17 };
afterEach(() => vi.unstubAllGlobals());

describe('flight challenges', () => {
  it('ignores unrelated encounter constraints and positions a solo departure relative to the selected field', () => {
    const test = soloChoice(menu, 'south');
    expect(test.opponents).toEqual({ count: 0, wingmen: 0, type: 'same', behaviour: 'patrol' });
    expect(test.campaignStage).toBeUndefined();
    expect(test.flightTest?.via).toBe('south');
    expect(airStart(test, 0)).toEqual([NORTHFIELD.north0 - 12000, NORTHFIELD.east0]);
    expect(airStart(menu, 0)).toEqual([-12000, 0]);
    expect(soloChoice(menu, 'north').flightTest?.via).toBe('');
    expect(menu.opponents.count).toBe(4);
  });

  it.each(courses)('%s keeps the rings and the centre of each leg clear of terrain', id => {
    const { start, gates } = COURSES[id];
    for (const [i, g] of gates.entries()) {
      const from = gates[i - 1] ?? start;
      for (let j = 0; j <= 100; j++) {
        const t = j / 100;
        const ground = groundHeight(from.north + t * (g.north - from.north), from.east + t * (g.east - from.east));
        expect(from.alt + t * (g.alt - from.alt)).toBeGreaterThan(ground + 30);
      }
      for (let offset = -g.radius; offset <= g.radius; offset += 5) {
        expect(g.alt - g.radius).toBeGreaterThan(groundHeight(g.north - offset * Math.sin(g.heading), g.east + offset * Math.cos(g.heading)));
      }
    }
  });

  it.each(allAircraftIds())('%s trims into every preset, including the descending gear-down approach', id => {
    const ac = new Aircraft(loadAircraftData(id));
    for (const course of courses) {
      const c = soloChoice({ ...menu, id }, 'south', course);
      expect(c.start).toBe('air');
      expect(c.loadout).toEqual({});
      const [north, east] = airStart(c, 0);
      const start = COURSES[course].start;
      expect([north, east, c.alt]).toEqual([start.north, start.east, start.alt]);
      const r = trimLevel(ac, { north, east, heading: 0, alt: c.alt, gamma: start.gamma, V: c.speedKmh * KMH, gearDown: course === 'dusk', fuelFraction: c.fuelFraction });
      expect(r.converged).toBe(true);
      expect(ac.gearPos).toBe(course === 'dusk' ? 1 : 0);
    }
  });

  it('counts a swept crossing at the plane, once, in order and only going forward', () => {
    const run = new FlightCourse('coast'), [first, second] = run.route.gates;
    run.step(position(second, -20), position(second, 30), 1, 200, true, null);
    run.step(position(first, 250), position(first, -250), 2, 200, true, null);
    expect(run.splits).toHaveLength(0);
    run.step(position(first, -250, -200), position(first, 250, 200), 4, 200, true, null);
    expect(run.splits[0].time).toBeCloseTo(3);
    expect(run.splits[0].offset).toBeCloseTo(0);
    run.step(position(first, -2), position(first, 2), 5, 200, true, null);
    expect(run.gate).toBe(second);
  });

  it('differentiates precision, time and speed control and freezes the result after completion', () => {
    const fast = fly('coast', 9), slow = fly('coast', 13);
    expect(fast.score).toBe(1000);
    expect(slow.score).toBeLessThan(fast.score);
    expect(fly('ridge', 13, 650 * KMH).score).toBe(1000);
    expect(fly('ridge', 13, 781 * KMH).score).toBe(700);
    const time = fast.elapsed;
    fast.step(runway, runway, 200, 0, false, null);
    expect(fast.elapsed).toBe(time);
    expect(fast.state).toBe('complete');
  });

  it('allows a single non-final miss but not a second, a missed finish, a late crossing or a crash', () => {
    const run = new FlightCourse('coast');
    pass(run, 10, 200, 190);
    expect(run.misses).toBe(1);
    expect(run.finished).toBe(false);
    pass(run, 20, 200, 300);
    expect(run.state).toBe('Two gates missed');
    const final = new FlightCourse('dusk');
    pass(final, 10); pass(final, 20); pass(final, 30, 100, 30);
    expect(final.state).toBe('Final gate missed');
    expect(fly('coast', 15).state).toBe('Time expired');
    const lost = new FlightCourse('ridge');
    lost.step(runway, runway, 1, 0, false, null);
    expect(lost.state).toBe('Flight ended');
  });

  it('requires a real stop on the correct runway and awards the landing criteria', () => {
    const run = fly('dusk', 10);
    run.step(runway, runway, 45, 75, true, { ...touchdown, status: 'rolling' });
    expect(run.finished).toBe(false);
    run.step(runway, runway, 68, 0, true, touchdown);
    expect(run.score).toBe(1000);
    expect(run.state).toBe('complete');
    for (const bad of [{ ...touchdown, runway: '18' }, { ...touchdown, status: 'excursion' as const }]) {
      const fail = fly('dusk', 10);
      fail.step(runway, runway, 68, 0, true, bad);
      expect(fail.state).toBe('Stay on runway 36');
    }
  });

  it('records only better finishes per type and course and tolerates broken storage', () => {
    const records = new Map<string, string>();
    vi.stubGlobal('localStorage', { getItem: (k: string) => records.get(k) ?? '{}', setItem: (k: string, v: string) => records.set(k, v) });
    expect(recordCourse(fly('coast', 15), 'j20')).toBe(false);
    expect(recordCourse(fly('coast', 9), 'j20')).toBe(true);
    expect(recordCourse(fly('coast', 10), 'j20')).toBe(false);
    expect(recordCourse(fly('coast', 8), 'j20')).toBe(true);
    expect(courseBest('coast', 'j20')?.score).toBe(1000);
    expect(courseBest('coast', 'f16c')).toBeNull();
    expect(courseBest('ridge', 'j20')).toBeNull();
    vi.stubGlobal('localStorage', null);
    expect(recordCourse(fly('coast', 8), 'f16c')).toBe(false);
  });

  it('uses physics time, does not capture a rewind and clears gates when returning to free flight', () => {
    const ac = new Aircraft(loadAircraftData('j20'));
    const { north, east, alt, speed } = COURSES.coast.start;
    trimLevel(ac, { north, east, alt, V: speed });
    const sim = new Simulation(ac), b = new Battlespace();
    b.player = b.add(ac, 0, 'player', null, { human: true });
    sim.battle = b;
    sim.resync('coast');
    sim.timeScale = 4;
    sim.paused = true;
    sim.advance(1, () => ac.cmd);
    expect(sim.course!.elapsed).toBe(0);
    sim.paused = false;
    for (let i = 0; i < 660; ++i) sim.advance(1 / 60, () => ac.cmd);
    expect(sim.course!.elapsed).toBeCloseTo(11);
    expect(sim.course!.splits).toHaveLength(1);
    expect(sim.retryPractice()).toBeNull();
    const view = new CourseGates(), origin = new FloatingOrigin();
    origin.set(north, east, -alt);
    view.update(sim.course, origin, 1);
    expect(view.marker?.toArray()).toEqual([210, 10, -4000]);
    sim.resync();
    view.update(sim.course, origin, 1);
    expect(view.marker).toBeNull();
    sim.locked = true;
    sim.resync('coast');
    expect(sim.course).toBeNull();
  });
});
