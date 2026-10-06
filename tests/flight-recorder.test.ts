import { describe, expect, it } from 'vitest';
import { Battlespace } from '../src/sim/combat/Battlespace';
import { FlightRecorder } from '../src/sim/combat/FlightRecorder';
import { jet, run } from './helpers/combat';

describe('flight recorder (3D replay)', () => {
  it('records every 0.1 s and gives interpolated states that follow the flight', () => {
    const b = new Battlespace(), a = jet(b, 'f16c', 0, 0, 0, 0, 3000);
    run(b, 5);
    const rec = b.flight;
    expect(rec.frames.length).toBeGreaterThanOrEqual(49); expect(rec.frames.length).toBeLessThanOrEqual(52);
    const mid = rec.aircraftAt(2.55).get(a.id)!;
    // 220 m/s north: ~561 m at 2.55 s
    expect(mid.state.pos.x).toBeGreaterThan(540); expect(mid.state.pos.x).toBeLessThan(580);
    expect(mid.state.vel.x).toBeGreaterThan(200);
    expect(mid.alive).toBe(true);
    expect(rec.aircraftAt(-10).get(a.id)!.state.pos.x).toBeCloseTo(rec.frames[0].aircraft[0].p[0], 3); // held at the start
  });
  it('keeps only the last `keep_s` seconds; a battle clear empties it', () => {
    const b = new Battlespace(); jet(b, 'f16c', 0);
    const short = new FlightRecorder(0.1, 2);
    for (let i = 0; i < 400; i++) { b.step(1 / 120); short.record(b); }
    expect(short.end - short.start).toBeLessThanOrEqual(2.05);
    run(b, 1); expect(b.flight.frames.length).toBeGreaterThan(0);
    b.clear(); expect(b.flight.frames.length).toBe(0);
  });
});
