import { afterEach, describe, expect, it, vi } from 'vitest';
import { FlightNavigation } from '../src/control/FlightNavigation';
import { CONTROLS } from '../src/input/bindings';
import { findKeyConflicts, loadUserControls, resetUserControls, updateUserControls, userControls } from '../src/input/userControls';
import { Simulation } from '../src/sim/Simulation';
import { Battlespace } from '../src/sim/combat/Battlespace';
import { DEG } from '../src/sim/units';
import { trimGround } from '../src/sim/trim';
import { WeatherFront } from '../src/sim/weather/Weather';
import { WindField } from '../src/sim/weather/Wind';
import { NORTHFIELD, RUNWAY } from '../src/world/runway';
import { allAircraftIds } from './helpers/load';
import { DT, trimmedAircraft } from './helpers/sim';

describe('solo flight test', () => {
  it.each(allAircraftIds())('%s starts cold without carrying over idle thrust, rotor momentum or electrical supply', (id) => {
    const { ac } = trimmedAircraft(id, { alt: 3000, V: 210 });
    ac.systems.malfunctions = true;
    trimGround(ac, { north: 150, east: 0, heading: 0, cold: true });
    expect(ac.systems.electrical).toBe(0);
    expect(ac.systems.hydraulic).toBe(0);
    expect(ac.h.length()).toBe(0);
    for (const e of ac.engines) {
      expect(e.running).toBe(false);
      expect(e.thrust).toBe(0);
      expect(e.fuelFlow).toBe(0);
      expect(e.spoolFraction).toBe(0);
    }
  });

  it.each(allAircraftIds())('%s flies an outbound leg, records the controls and retries without undoing fuel burn or ice', (id) => {
    const { ac, cmd } = trimmedAircraft(id, { alt: 3000, V: 210, heading: 347 * DEG });
    const weather = ac.world.weather = new WeatherFront({
      preset: 'showers', hour: 12, windFrom_deg: 90, coverage: 0.6, thickness_m: 2500, cloudBase_m: 1500,
    });
    ac.world.wind = new WindField({ from_deg: 90, speed_ms: 6, turbulence: 0 });
    ac.systems.malfunctions = true;
    const sim = new Simulation(ac), b = new Battlespace();
    sim.battle = b;
    b.player = b.add(ac, 0, 'player', null, { human: true });
    const nav = new FlightNavigation();
    nav.reset('home', 0.1, { via: 'north' });
    expect(nav.toggleAutopilot(ac)).toBe(true);
    const start = nav.status(ac)!;
    expect(start.destination).toBe(NORTHFIELD);
    expect(start.next).toBe(RUNWAY);
    expect(start.eta_s).toBeGreaterThan(430);
    for (let i = 0; i < 11 * 240; i++) {
      weather.step(DT);
      sim.stepOnce({ ...cmd, ...nav.command(ac, DT), pitchByInstructor: true });
    }
    expect(nav.status(ac)!.distance_m).toBeLessThan(start.distance_m - 2000);
    expect(nav.active).toBe(true);
    expect(Math.abs(ac.obs.alt - 3000)).toBeLessThan(8);
    expect(b.flight.pilotTrace().length).toBeGreaterThan(100);
    expect(sim.canRetryPractice).toBe(true);
    const fuel = ac.obs.fuel, north = sim.curr.pos.x, ice = ac.wingIce.amount;
    expect(ice).toBeGreaterThan(0);
    const retry = sim.retryPractice()!;
    expect(retry.seconds).toBeCloseTo(10, 1);
    expect(sim.curr.pos.x).toBeLessThan(north - 1800);
    expect(ac.obs.fuel).toBeCloseTo(fuel, 5);
    expect(ac.wingIce.amount).toBe(ice);
    expect(b.flight.comparison!.length).toBeGreaterThan(90);
    expect(sim.canRetryPractice).toBe(false);
  });

  it('sequences an intermediate airport to departure, even under manual control', () => {
    const { ac } = trimmedAircraft('f16c', { alt: 3000, V: 210 });
    const nav = new FlightNavigation();
    for (const engage of [false, true]) {
      ac.obs.north = 40000;
      nav.reset('home', 0.1, { via: 'north' });
      if (engage) expect(nav.toggleAutopilot(ac)).toBe(true);
      ac.obs.north = 49000;
      nav.command(ac, DT);
      expect(nav.status(ac)).toMatchObject({ destination: RUNWAY, next: null, active: engage });
      ac.obs.north = 2200;
      expect(nav.command(ac, DT)).toBeNull();
      expect(nav.status(ac)).toMatchObject({ arrived: true, active: false });
    }
  });
});

describe('flight settings', () => {
  afterEach(() => { vi.unstubAllGlobals(); resetUserControls('all'); });

  it('saves steering and system choices independently and ignores malformed stored switches', () => {
    let value = '{"mouse":{"stabilized":0,"scaleWithZoom":"false"},"malfunctions":"true"}';
    vi.stubGlobal('localStorage', { getItem: () => value, setItem: (_: string, v: string) => { value = v; } });
    loadUserControls();
    expect(CONTROLS.mouse).toMatchObject({ stabilized: true, scaleWithZoom: true });
    expect(userControls().malfunctions).toBeUndefined();
    updateUserControls({ mouse: { stabilized: false }, malfunctions: true });
    updateUserControls({ mouse: { scaleWithZoom: false } });
    loadUserControls();
    expect(CONTROLS.mouse).toMatchObject({ stabilized: false, scaleWithZoom: false });
    expect(userControls().malfunctions).toBe(true);
    for (const action of ['navDestination', 'navAutopilot', 'cockpitPage', 'flightRetry'] as const)
      expect(findKeyConflicts(CONTROLS, action, CONTROLS.keys[action][0])).toEqual([]);
  });
});
