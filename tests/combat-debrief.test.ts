import { describe, expect, it } from 'vitest';
import { Battlespace } from '../src/sim/combat/Battlespace';
import { jet, run } from './helpers/combat';

describe('session shot records', () => {
  it('distinguishes a preparation press, rejected release and a real controller release', () => {
    const b = new Battlespace(), own = jet(b, 'f16c', 0);
    own.weapons.select('aim120c');
    own.weapons.request(b); expect(b.shots).toHaveLength(0);
    own.weapons.request(b); expect(b.shots[0].missile).toBeNull(); expect(b.shots[0].result).toMatch(/^not-launched:/);
    own.weapons.setLaunchMode('boresight');
    if (!own.weapons.seekerOn) own.weapons.toggleSeeker();
    run(b, 1.5); expect(own.weapons.request(b)).toBe(true); run(b, 0.1);
    const shot = b.shots.find((s) => s.missile !== null)!;
    expect(shot.controlledLaunch).toBe(true); expect(shot.mode).toBe('boresight'); expect(shot.designatedId).toBeNull();
    expect(b.events.find((e) => e.kind === 'launch')?.controlledLaunch).toBe(true);
  });
  it('retains terminal results when the missile leaves the world and clears them on restart', () => {
    const b = new Battlespace(), own = jet(b, 'f16c', 0), station = own.ac.stores.stations.find((s) => s.weapon?.id === 'aim120c')!;
    const m = b.launch(own, null, station.weapon!, station, { mode: 'boresight' });
    m.age = m.profile.life_s; run(b, 0.05);
    expect(b.missiles).toHaveLength(0); expect(b.shots[0].result).toBe('expired'); expect(b.shots[0].metrics).not.toBeNull();
    const snapshot = b.snapshot(); snapshot.shots[0].transitions.length = 0;
    expect(b.shots[0].transitions.length).toBeGreaterThan(0);
    b.clear(); expect(b.shots).toHaveLength(0);
  });
});
