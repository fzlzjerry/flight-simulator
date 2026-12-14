import { describe, expect, it } from 'vitest';
import { FlightNavigation } from '../src/control/FlightNavigation';
import { DEG, wrapPi } from '../src/sim/units';
import { WindField } from '../src/sim/weather/Wind';
import { NORTHFIELD, RUNWAY, SOUTHFIELD } from '../src/world/runway';
import { DT, fly, trimmedAircraft } from './helpers/sim';

describe('direct-to navigation', () => {
  it('starts off, cycles the departure and alternates, and drops guidance on reselection or respawn', () => {
    const nav = new FlightNavigation(), { ac } = trimmedAircraft('f16c', { alt: 3000, V: 220 });
    expect(nav.status(ac)).toBeNull();
    expect(nav.command(ac, DT)).toBeNull();
    nav.reset('south');
    expect(nav.cycleDestination()).toBe(SOUTHFIELD);
    expect(nav.toggleAutopilot(ac)).toBe(true);
    expect(nav.cycleDestination()).toBe(RUNWAY);
    expect(nav.active).toBe(false);
    expect(nav.cycleDestination()).toBe(NORTHFIELD);
    expect(nav.cycleDestination()).toBeNull();
    expect(nav.toggleAutopilot(ac)).toBe(true);
    expect(nav.destination).toBe(SOUTHFIELD);
    nav.reset();
    expect(nav.status(ac)).toBeNull();
    expect(nav.active).toBe(false);
  });

  it('solves for a wind-corrected heading, speed, time and remaining fuel against the chosen reserve', () => {
    const nav = new FlightNavigation(), { ac } = trimmedAircraft('f16c', { alt: 3000, V: 200 });
    nav.reset('north', 0.4); nav.cycleDestination();
    ac.world.wind = new WindField({ from_deg: 70, speed_ms: 10, turbulence: 0 });
    const wind = ac.world.wind.meanAt(ac.obs.agl, ac.obs.alt).length();
    ac.massModel.setFuelFraction(0.5);
    const kg = ac.massModel.fuelCapacity;
    ac.engines[0].fuelFlow = kg / 1000;
    const cross = nav.status(ac)!;
    expect(cross.bearing_deg).toBeCloseTo(0);
    expect(cross.windFrom_deg).toBeCloseTo(90);
    expect(cross.heading_deg * DEG).toBeCloseTo(Math.asin(wind / 200));
    expect(cross.groundSpeed_ms).toBeCloseTo(Math.sqrt(200 ** 2 - wind ** 2));
    expect(cross.eta_s).toBeCloseTo(50000 / cross.groundSpeed_ms);
    expect(cross.reserve_kg).toBeCloseTo(0.5 * kg - cross.eta_s! * kg / 1000);
    expect(cross.lowReserve).toBe(true);
    ac.world.wind.settings.from_deg = 340;
    expect(nav.status(ac)!.eta_s).toBeCloseTo(50000 / (200 - wind));
    ac.world.wind.settings.from_deg = 160;
    expect(nav.status(ac)!.eta_s).toBeCloseTo(50000 / (200 + wind));
    nav.reset('north', 0.1); nav.cycleDestination();
    expect(nav.status(ac)!.lowReserve).toBe(false);
    ac.engines[0].fuelFlow = kg / 200;
    expect(nav.status(ac)!.reserve_kg).toBeLessThan(0);
    ac.engines[0].shutdown();
    expect(nav.status(ac)!.reserve_kg).toBeNull();
  });

  it('does not couple on the ground or in hover, and manual override immediately returns all axes', () => {
    const nav = new FlightNavigation(), { ac } = trimmedAircraft('f35b', { alt: 3000, V: 220 });
    nav.reset('north');
    ac.obs.onGround = true;
    expect(nav.toggleAutopilot(ac)).toBe(false);
    expect(nav.status(ac)!.eta_s).toBeNull();
    ac.obs.onGround = false;
    ac.fcs.status.hoverMode = true;
    expect(nav.toggleAutopilot(ac)).toBe(false);
    ac.fcs.status.hoverMode = false;
    const before = { ...ac.cmd };
    expect(nav.toggleAutopilot(ac)).toBe(true);
    expect(nav.command(ac, DT)).not.toBeNull();
    expect(nav.command(ac, DT, true)).toBeNull();
    expect(nav.command(ac, DT)).toBeNull();
    expect(nav.status(ac)).toMatchObject({ active: false, altitude_m: null });
    expect(ac.cmd).toEqual(before);
    expect(nav.toggleAutopilot(ac)).toBe(true);
    ac.obs.agl = 100;
    expect(nav.command(ac, DT)).toBeNull();
    expect(nav.active).toBe(false);
  });

  it('flies a bank-limited turn across north in a crosswind and holds captured MSL altitude', () => {
    const nav = new FlightNavigation(), { ac, cmd } = trimmedAircraft('f16c', { alt: 3000, V: 220, heading: 25 * DEG });
    ac.world.wind = new WindField({ from_deg: 65, speed_ms: 14, turbulence: 0 });
    nav.reset('north');
    expect(nav.toggleAutopilot(ac)).toBe(true);
    let bank = 0, drift = 0;
    fly(ac, 32, () => ({ ...cmd, ...nav.command(ac, DT), pitchByInstructor: true }), () => {
      bank = Math.max(bank, Math.abs(ac.obs.roll));
      drift = Math.max(drift, Math.abs(ac.obs.alt - 3000));
    });
    const leg = nav.status(ac)!;
    expect(leg.active).toBe(true);
    expect(leg.distance_m).toBeLessThan(44000);
    expect(Math.abs(wrapPi(leg.bearing_deg * DEG - ac.obs.track))).toBeLessThan(DEG);
    expect(Math.abs(wrapPi(leg.heading_deg * DEG - ac.obs.heading))).toBeLessThan(DEG);
    expect(bank).toBeLessThan(37 * DEG);
    expect(drift).toBeLessThan(3);
  });

  it('hands control back near the field instead of chasing the point after passage', () => {
    const nav = new FlightNavigation(), { ac, cmd } = trimmedAircraft('f16c', { alt: 1500, V: 200 });
    expect(nav.toggleAutopilot(ac)).toBe(true);
    fly(ac, 2, () => ({ ...cmd, ...nav.command(ac, DT), pitchByInstructor: true }));
    expect(nav.status(ac)).toMatchObject({ arrived: true, eta_s: 0, active: false });
    expect(nav.toggleAutopilot(ac)).toBe(false);
  });

  it('extends a close abeam entry until the field is outside the minimum turn circle', () => {
    const nav = new FlightNavigation(), { ac } = trimmedAircraft('f16c', { alt: 3000, V: 220, heading: 90 * DEG });
    expect(nav.toggleAutopilot(ac)).toBe(true);
    expect(nav.command(ac, DT)!.roll).toBeCloseTo(0);
    ac.obs.east = 7000;
    expect(nav.command(ac, DT)!.roll).toBeLessThan(0);
    expect(nav.toggleAutopilot(ac)).toBe(false);
    expect(nav.destination).toBe(RUNWAY);
  });
});
