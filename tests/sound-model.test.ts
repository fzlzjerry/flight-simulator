import { describe, expect, it } from 'vitest';
import { engineVoice, jetNoise, soundParams, spoolPercent, whineFrequency, SoundEventDetector, warnings, type ListenerGeometry } from '../src/audio/soundModel';
import { trimmedAircraft, fly } from './helpers/sim';
import { Aircraft } from '../src/sim/Aircraft';
import { loadAircraftData } from './helpers/load';

const behind: ListenerGeometry = { view: 'chase', dist: 15, cosAft: 0.97, pan: 0, rel: [15, 0, 0], relVel: [0, 0, 0] };

describe('sound model', () => {
  it('spool speed: idle 70 %, military 100 %, the afterburner adds none', () => {
    expect(spoolPercent(0)).toBe(70);
    expect(spoolPercent(50)).toBe(100);
    expect(spoolPercent(100)).toBe(100);
  });

  it('a bigger engine turns slower: a lower whine; the blade-passing frequency is kilohertz', () => {
    expect(whineFrequency(100, 120e3)).toBeLessThan(whineFrequency(100, 50e3));
    expect(whineFrequency(100, 100e3)).toBeCloseTo(4500, 0);
    expect(whineFrequency(70, 100e3)).toBeCloseTo(0.7 * 4500, 0);
  });

  it('jet velocity from the momentum thrust; mixing noise peaks at Strouhal 0.2, a fighter in the low hundreds of hertz', () => {
    // F100-class: ~76 kN dry from a 0.38 m² exit, ~125 kN with the afterburner from 0.64 m²
    const mil = jetNoise(76e3, 0.38, 0),
      ab = jetNoise(125e3, 0.64, 1);
    expect(mil.vj).toBeGreaterThan(550);
    expect(mil.vj).toBeLessThan(700);
    expect(ab.vj).toBeGreaterThan(800);
    expect(ab.vj).toBeLessThan(1000);
    expect(mil.peakHz).toBeGreaterThan(120);
    expect(mil.peakHz).toBeLessThan(300);
    // the afterburner is ~8–12 dB louder (V_j³ · √A)
    const dB = 20 * Math.log10(ab.level / mil.level);
    expect(dB).toBeGreaterThan(7);
    expect(dB).toBeLessThan(13);
  });

  it('jet noise grows with thrust and fills the rear arc, narrow and low there; the whine comes out of the intake; afterburner rumbles', () => {
    const idle = engineVoice(0, 6e3, 76e3, 0.54, 0, 1),
      mil = engineVoice(50, 76e3, 76e3, 0.38, 0, 1),
      ab = engineVoice(100, 125e3, 76e3, 0.64, 1, 1);
    expect(mil.jet).toBeGreaterThan(10 * idle.jet);
    expect(ab.jet).toBeGreaterThan(2 * mil.jet);
    expect(mil.jetPeakHz).toBeGreaterThan(idle.jetPeakHz);
    expect(idle.rumble).toBe(0);
    expect(ab.rumble).toBeGreaterThan(0.5);
    const ahead = engineVoice(50, 76e3, 76e3, 0.38, 0, -1);
    expect(mil.jet).toBeGreaterThan(2 * ahead.jet);
    expect(ahead.jetLpHz).toBeGreaterThan(2 * mil.jetLpHz);
    expect(ahead.whine).toBeGreaterThan(3 * mil.whine);
  });

  it('from the aircraft state: airflow with speed, buffet at high α, distance, delay and cockpit muffling', () => {
    const slow = trimmedAircraft('f16c', { alt: 1000, V: 120 }).ac;
    const fast = trimmedAircraft('f16c', { alt: 1000, V: 300 }).ac;
    const ps = soundParams(slow, behind),
      pf = soundParams(fast, behind);
    expect(pf.wind).toBeGreaterThan(ps.wind);
    expect(pf.windHz).toBeGreaterThan(ps.windHz);
    expect(ps.buffet).toBe(0);
    // a hard pull at low speed: buffet
    const { ac, cmd } = trimmedAircraft('f16c', { alt: 1000, V: 120 });
    let maxBuffet = 0;
    fly(ac, 3, () => ({ ...cmd, pitch: 1 }), () => (maxBuffet = Math.max(maxBuffet, soundParams(ac, behind).buffet)));
    expect(maxBuffet).toBeGreaterThan(0.15);
    const far = soundParams(fast, { view: 'flyby', dist: 1500, cosAft: 0, pan: 0.5, rel: [1500, 0, 0], relVel: [0, 0, 0] });
    expect(far.distGain).toBeLessThan(0.02);
    expect(far.delay).toBeCloseTo(1500 / 340, 3);
    expect(far.airHz).toBeLessThan(pf.airHz);
    const cockpit = soundParams(fast, { view: 'cockpit', dist: 0.5, cosAft: 0, pan: 0, rel: [0.5, 0, 0], relVel: [0, 0, 0] });
    expect(cockpit.muffle).toBe(true);
    // through the canopy the airflow is a low-mid rush, not the hiss outside
    expect(cockpit.windHz).toBeLessThan(0.5 * pf.windHz);
    expect(cockpit.delay).toBe(0);
    expect(cockpit.distGain).toBe(1);
  });

  it('events: touchdown (with a tyre chirp at speed), gear locking, afterburner light-off', () => {
    const wheels = [{ contact: false, sinkRate: 0, rollSpeed: 0 }];
    const eng = [{ abFraction: 0 }];
    const fake = { gear: { wheels }, gearPos: 1, engines: eng } as unknown as Aircraft;
    const d = new SoundEventDetector();
    expect(d.update(fake)).toEqual([]);
    Object.assign(wheels[0], { contact: true, sinkRate: 2, rollSpeed: 70 });
    const td = d.update(fake);
    expect(td).toHaveLength(1);
    expect(td[0]).toMatchObject({ kind: 'touchdown' });
    expect((td[0] as { chirp: number }).chirp).toBeGreaterThan(0.9);
    expect(d.update(fake)).toEqual([]);
    (fake as { gearPos: number }).gearPos = 0.5;
    d.update(fake);
    (fake as { gearPos: number }).gearPos = 0;
    expect(d.update(fake)).toEqual([{ kind: 'gearLock' }]);
    eng[0].abFraction = 0.3;
    expect(d.update(fake)).toEqual([{ kind: 'abLight', strength: 1 }]);
  });

  it('warnings: none in trimmed flight; over-G past the limit; pull up when diving at the ground', () => {
    const { ac } = trimmedAircraft('f16c', { alt: 2000, V: 200 });
    expect(warnings(ac)).toEqual({ stall: false, overG: false, pullUp: false });
    const low = new Aircraft(loadAircraftData('f16c'));
    low.spawn({ pos: [0, 0, -400], V: 250, heading: 0, gamma: -0.5, alpha: 0.03 });
    expect(warnings(low).pullUp).toBe(true);
  });
});

describe('propagation delay (retarded time)', () => {
  it('a source at rest: distance / c; approaching: the delay line plays it at f/(1 − v/c)', async () => {
    const { retardedDelay } = await import('../src/audio/soundModel');
    expect(retardedDelay([340, 0, 0], [0, 0, 0])).toBeCloseTo(1, 9);
    // head-on at 170 m/s (v/c = 0.5): the delay shrinks at dτ/dt = −v/(c − v) → frequency ×(1 − dτ/dt) = 2
    const dt = 1e-3;
    const t0 = retardedDelay([1000, 0, 0], [-170, 0, 0]);
    const t1 = retardedDelay([1000 - 170 * dt, 0, 0], [-170, 0, 0]);
    expect(1 - (t1 - t0) / dt).toBeCloseTo(2, 3);
    // receding: f/(1 + v/c)
    const r0 = retardedDelay([1000, 0, 0], [170, 0, 0]);
    const r1 = retardedDelay([1000 + 170 * dt, 0, 0], [170, 0, 0]);
    expect(1 - (r1 - r0) / dt).toBeCloseTo(1 / 1.5, 3);
  });
});
