import { describe, expect, it } from 'vitest';
import { Aircraft } from '../src/sim/Aircraft';
import { newBodyState } from '../src/sim/body/RigidBody6DOF';
import { trimGround } from '../src/sim/trim';
import { neutralCommand } from '../src/sim/control';
import { DragChute } from '../src/sim/gear/DragChute';
import { loadAircraftData } from './helpers/load';
import { DT } from './helpers/sim';

const data = { area_m2: 25, count: 2, cd: 0.6, maxSpeed_ms: 83.3, attach_m: [-21.8, 0, 0] as [number, number, number], riser_m: 12 };
const roll = { mainsDown: true, brake: 1, throttleMil: 0, V: 60 };

describe('drag chute', () => {
  it('streams on the wheels with the brakes on, inflates in about a second and drags C_D·S of both canopies', () => {
    const c = new DragChute(data);
    c.update(DT, { ...roll, mainsDown: false });
    expect(c.state).toBe('stowed');
    c.update(DT, { ...roll, brake: 0 });
    expect(c.state).toBe('stowed');
    c.update(DT, roll);
    expect(c.state).toBe('deployed');
    expect(c.event).toBe('DRAG CHUTE');
    for (let t = 0; t < 1.5; t += DT) c.update(DT, roll);
    expect(c.inflation).toBe(1);
    expect(c.dragArea).toBeCloseTo(30, 5);
  });

  it('tears away above its limit speed, drops at taxi speed or on a go-around, and is repacked by reset', () => {
    const fast = new DragChute(data);
    fast.update(DT, { ...roll, V: 95 });
    expect(fast.state).toBe('failed');
    expect(fast.dragArea).toBe(0);
    const slow = new DragChute(data);
    slow.update(DT, roll);
    slow.update(DT, { ...roll, V: 6 });
    expect(slow.state).toBe('released');
    const goAround = new DragChute(data);
    goAround.update(DT, roll);
    goAround.update(DT, { ...roll, throttleMil: 1 });
    expect(goAround.state).toBe('released');
    // once gone, braking again does not stream another
    goAround.update(DT, roll);
    expect(goAround.state).toBe('released');
    goAround.reset();
    expect(goAround.state).toBe('stowed');
  });

  it("shortens the Su-27's braking roll from 70 m/s", () => {
    const rollOut = (chute: boolean) => {
      const d = loadAircraftData('su27');
      const ac = new Aircraft(chute ? d : { ...d, gear: { ...d.gear, dragChute: undefined } });
      trimGround(ac, { north: 0, east: 0, heading: 0, fuelFraction: 0.5 });
      ac.freezeFuel = true;
      const brake = { ...neutralCommand(), throttle: 0, gearDown: true, brakeL: 1, brakeR: 1 };
      for (let i = 0; i < 240 * 5; i++) ac.step(DT, brake); // idle spooled
      const s = ac.readState(newBodyState()); s.vel.x = 70; ac.body.spawn(s);
      const x0 = s.pos.x;
      for (let i = 0; i < 240 * 60; i++) { ac.step(DT, brake); if (ac.obs.V < 0.5) break; }
      expect(ac.crashed, ac.crashReason).toBe(false);
      return ac.readState(newBodyState()).pos.x - x0;
    };
    const without = rollOut(false), with_ = rollOut(true);
    expect(without).toBeGreaterThan(550);
    expect(with_).toBeLessThan(without * 0.8);
    expect(with_).toBeGreaterThan(300);
  });
});
