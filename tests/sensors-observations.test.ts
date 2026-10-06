import { describe, expect, it } from 'vitest';
import { Battlespace } from '../src/sim/combat/Battlespace';
import { radarRange } from '../src/sim/combat/Sensors';
import { seededSample } from '../src/sim/combat/random';
import { measureBearing } from '../src/sim/combat/observations';
import { Vec3 } from '../src/sim/math/vec3';
import { Quat } from '../src/sim/math/quat';
import { DEG } from '../src/sim/units';
import { jet } from './helpers/combat';

const scan = (world: Battlespace, seconds = 3) => { for (let i = 0; i < seconds * 10; i++) world.updateSensors(); };

describe('deterministic game observations', () => {
  it('uses independent random domains, never a shared call-order-dependent stream', () => {
    const sample = seededSample(42, 'radar', 1, 2, 3);
    for (let i = 0; i < 100; i++) seededSample(42, 'visual', 9, i, 3);
    expect(seededSample(42, 'radar', 1, 2, 3)).toBe(sample);
    expect(seededSample(43, 'radar', 1, 2, 3)).not.toBe(sample);
    expect(seededSample(42, 'rwr', 1, 2, 3)).not.toBe(sample);
  });

  it('repeats observed trajectories with the same seed and leaves truth untouched', () => {
    const picture = (seed: number) => {
      const b = new Battlespace(); b.seed = seed;
      const me = jet(b, 'f16c', 0), other = jet(b, 'su27', 1, 25000, 1000, Math.PI);
      const truth = other.curr.pos.toArray(); scan(b);
      const t = me.sensors.track(other.id)!;
      expect(t.position.toArray()).not.toEqual(truth);
      expect(other.curr.pos.toArray()).toEqual(truth);
      return { p: t.position.toArray(), v: t.velocity.toArray(), radarAt: t.radarAt };
    };
    expect(picture(21)).toEqual(picture(21));
    expect(picture(22)).not.toEqual(picture(21));
  });

  it('gets both returns and misses at the game detection edge across fixed seeds', () => {
    const b = new Battlespace(), me = jet(b, 'f16c', 0), other = jet(b, 'su27', 1, 10000, 0, Math.PI);
    other.curr.pos.x = radarRange(me.ac, other, me.curr.pos);
    const returns: boolean[] = [];
    for (let seed = 1; seed <= 40; seed++) {
      b.seed = seed; me.sensors.reset(); me.sensors.update(b, 0.4);
      returns.push(!!me.sensors.track(other.id)?.radar);
    }
    expect(returns.filter(Boolean).length).toBeGreaterThan(0);
    expect(returns.filter(Boolean).length).toBeLessThan(returns.length);
  });

  it('does not refresh radar observations or radar quality with visual sightings', () => {
    const b = new Battlespace(), me = jet(b, 'f16c', 0), other = jet(b, 'su27', 1, 4000, 0, Math.PI);
    me.sensors.mode = 'tws'; scan(b);
    const t = me.sensors.track(other.id)!;
    const time = t.radarObservation!.time;
    me.sensors.narrow = true; me.sensors.slewCue(-Math.PI / 3, 0); scan(b, 0.5);
    expect(t.visualAt).toBeGreaterThan(time);
    expect(t.radarObservation!.time).toBe(time);
    expect(me.sensors.guidanceSupport(other.id)!.age).toBeGreaterThan(0);
    expect(me.sensors.guidanceSupport(other.id)!.quality).toBeLessThan(t.quality);
  });

  it('keeps a hidden position at the last observation rather than reading a moved entity', () => {
    const b = new Battlespace(), me = jet(b, 'f16c', 0), other = jet(b, 'su27', 1, 25000);
    me.sensors.mode = 'tws'; scan(b);
    const t = me.sensors.track(other.id)!, observed = t.position.toArray();
    other.curr.pos.set(-90000, 20000, -10000); scan(b, 0.5);
    expect(t.position.toArray()).toEqual(observed);
    expect(t.state).toBe('coasting');
    expect(me.sensors.guidanceSupport(other.id)!.position.toArray()).toEqual(observed);
  });
});

describe('contact identity', () => {
  it('a remote unbriefed contact is unknown; a cooperative friendly is identified', () => {
    const b = new Battlespace(), me = jet(b, 'f16c', 0);
    const unknown = jet(b, 'su27', 1, 20000), friendly = jet(b, 'f16c', 0, 8000, 1000);
    scan(b);
    expect(me.sensors.identity(unknown.id).affiliation).toBe('unknown');
    expect(me.sensors.identity(friendly.id)).toMatchObject({ affiliation: 'friendly', source: 'iff' });
  });

  it('only a visible identification or explicit briefing makes a remote unknown hostile', () => {
    const b = new Battlespace(), me = jet(b, 'f16c', 0), other = jet(b, 'su27', 1, 20000);
    scan(b); expect(me.sensors.identity(other.id).affiliation).toBe('unknown');
    b.knownHostiles.add(other.id); scan(b);
    expect(me.sensors.identity(other.id)).toMatchObject({ affiliation: 'hostile', source: 'mission' });
    me.sensors.reset(); b.knownHostiles.clear(); other.curr.pos.x = 4000; scan(b);
    expect(me.sensors.identity(other.id)).toMatchObject({ affiliation: 'hostile', source: 'visual' });
  });
});

describe('scan controls and direction-only contacts', () => {
  it('cycles 1/3/5 bars and uses the same horizon-relative vertical bounds after pitching', () => {
    const b = new Battlespace(), me = jet(b, 'f16c', 0);
    expect(me.sensors.bars).toBe(3); me.sensors.cycleBars(); expect(me.sensors.bars).toBe(5);
    const wide = me.sensors.scanBounds;
    me.sensors.cycleBars(); expect(me.sensors.bars).toBe(1);
    expect(me.sensors.scanBounds.elMax - me.sensors.scanBounds.elMin).toBeLessThan(wide.elMax - wide.elMin);
    const before = me.sensors.scanBounds;
    me.curr.quat.copy(new Quat(Math.cos(10 * DEG), 0, Math.sin(10 * DEG), 0));
    me.sensors.update(b);
    expect(me.sensors.scanBounds.elMin).toBe(before.elMin);
    expect(me.sensors.scanBounds.elMax).toBe(before.elMax);
  });

  it('VS yields bearing and coarse speed without a ranged radar observation or support', () => {
    const b = new Battlespace(), me = jet(b, 'f16c', 0), other = jet(b, 'su27', 1, 20000, 0, Math.PI);
    me.sensors.mode = 'vs'; scan(b);
    const c = me.sensors.bearingContact(other.id, 'velocity')!;
    expect(c).toBeDefined(); expect(Number.isFinite(c.closure)).toBe(true);
    expect(c).not.toHaveProperty('range'); expect(c).not.toHaveProperty('position'); expect(c).not.toHaveProperty('target');
    expect(me.sensors.track(other.id)?.radar ?? false).toBe(false);
    expect(me.sensors.guidanceSupport(other.id)).toBeNull();
    me.sensors.selectNext(); expect(me.sensors.selectedId).toBe(other.id);
    expect(me.sensors.selectedObservation).toBeNull();
    me.sensors.requestLock(); scan(b);
    expect(me.sensors.lock?.id).toBe(other.id);
  });

  it('shows acquisition progress and an explicit loss state after the observed lock leaves the limits', () => {
    const b = new Battlespace(), me = jet(b, 'f16c', 0), other = jet(b, 'su27', 1, 20000);
    me.sensors.requestLock(); b.updateSensors();
    expect(me.sensors.lockStatus.state).toBe('acquiring');
    expect(me.sensors.lockStatus.progress).toBeGreaterThan(0);
    scan(b, 0.3); expect(me.sensors.lockStatus.state).toBe('locked');
    other.curr.pos.x = -20000; scan(b, 0.9);
    expect(me.sensors.lockStatus).toMatchObject({ state: 'lost', targetId: other.id, reason: 'OUTSIDE SCAN LIMIT' });
  });
});

describe('receiver observations and interference', () => {
  it('hears a search only after the transmitted scan crosses the receiver, then holds only a short memory', () => {
    const b = new Battlespace(), me = jet(b, 'f16c', 0), emitter = jet(b, 'su27', 1, 20000, 0, Math.PI);
    b.updateSensors(); expect(me.sensors.rwr.find((r) => r.from === emitter)).toBeUndefined();
    scan(b, 0.5); const heard = me.sensors.rwr.find((r) => r.from === emitter)!;
    expect(heard).toBeDefined();
    const sampledAt = heard.lastSeen;
    emitter.sensors.setRadar(false); scan(b, 0.2);
    expect(me.sensors.rwr.find((r) => r.from === emitter)).toMatchObject({ state: 'memory', lastSeen: sampledAt });
    scan(b, 1.4); expect(me.sensors.rwr.find((r) => r.from === emitter)).toBeUndefined();
  });

  it('measures noisy directions reproducibly without attaching a range', () => {
    const direction = new Vec3(1, 0, 0);
    const a = measureBearing(direction, 1, 2, 3, 4);
    expect(a.toArray()).toEqual(measureBearing(direction, 1, 2, 3, 4).toArray());
    expect(a.toArray()).not.toEqual(direction.toArray());
    expect(a.length()).toBeCloseTo(1, 12);
  });

  it('a jammer provides a selectable bearing even with the receiver radar silent', () => {
    const b = new Battlespace(), me = jet(b, 'f16c', 0), emitter = jet(b, 'su57', 1, 20000, 0, Math.PI);
    me.sensors.setRadar(false); emitter.sensors.setRadar(false); emitter.defense.jammerRequested = true; scan(b, 0.2);
    me.sensors.source = 'emitter'; me.sensors.selectNext();
    expect(me.sensors.selectedBearing).toMatchObject({ kind: 'jammer', targetId: emitter.id, closure: null });
    expect(me.sensors.selectedBearing).not.toHaveProperty('range');
    expect(me.sensors.selectedObservation).toBeNull();
  });

  it('a configured game interference event interrupts radar samples and permits later reacquisition', () => {
    const b = new Battlespace(), me = jet(b, 'f16c', 0), other = jet(b, 'su27', 1, 20000);
    me.ac.data.avionics!.observation = { interferenceChance: 1 };
    me.sensors.requestLock(); scan(b); expect(me.sensors.lock?.id).toBe(other.id);
    b.addDecoy(other, 'chaff', 0); scan(b, 0.9);
    expect(me.sensors.lockStatus.reason).toBe('INTERFERENCE');
    b.decoys.length = 0; me.sensors.requestLock(); scan(b);
    expect(me.sensors.lock?.id).toBe(other.id);
  });
});
