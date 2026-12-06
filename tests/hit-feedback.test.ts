import { describe, expect, it } from 'vitest';
import { HitFeedback } from '../src/sim/feedback/HitFeedback';
import { newBodyState } from '../src/sim/body/RigidBody6DOF';
import { Quat } from '../src/sim/math/quat';
import type { CombatEvent } from '../src/sim/combat/Battlespace';

const hit = (extra: Partial<CombatEvent> = {}): CombatEvent => ({ id: 1, time: 1, kind: 'hit', source: 99, target: 2,
  weapon: 'test', pos: [0, -4, 0], strength: 0.4, modules: ['wing-left'], ...extra });
describe('local impact feedback', () => {
  it('merges impact sectors and modules within one burst without carrying them into the next', () => {
    const f = new HitFeedback(), s = newBodyState();
    f.update([hit()], 2, s, 1, new Map());
    const cue = f.update([hit({ id: 2, time: 1.15, strength: 0.8, modules: ['engine'], impactBody: [0, 3, 0] }),
      hit({ id: 3, time: 1.2, strength: 0.3, modules: ['tail'], impactBody: [0, 3, 0] })], 2, s, 1.2, new Map());
    expect(cue).toMatchObject({ sides: ['left', 'right'], count: 3, side: 'right', modules: ['engine', 'wing-left', 'tail'], strength: 0.8 });
    expect(f.update([hit({ id: 4, time: 1.5 })], 2, s, 1.5, new Map())).toMatchObject({ sides: ['left'], count: 1 });
  });
  it('uses the hit location in body coordinates even when the aircraft is turned', () => {
    const f = new HitFeedback(), s = newBodyState(); s.quat.copy(Quat.fromEuler(Math.PI / 2, 0, 0));
    const cue = f.update([hit({ pos: [4, 0, 0] })], 2, s, 1, new Map([['wing-left', 'Left wing']]));
    expect(cue).toMatchObject({ side: 'left', labels: ['Left wing'] });
  });
  it('does not show other aircraft hits or replay old events, and expires in simulation time', () => {
    const f = new HitFeedback(), s = newBodyState();
    expect(f.update([hit({ target: 3 })], 2, s, 1, new Map())).toBeNull();
    expect(f.update([hit({ id: 2 })], 2, s, 1, new Map())?.side).toBe('left');
    expect(f.at(1)?.eventId).toBe(2); expect(f.at(4)).toBeNull();
    expect(f.update([hit({ id: 2, time: 4 })], 2, s, 4, new Map())).toBeNull();
    f.reset(); expect(f.update([hit()], 2, s, 1, new Map())?.eventId).toBe(1);
  });
  it('preserves the impact side captured at event time after the aircraft moves and turns', () => {
    const f = new HitFeedback(), s = newBodyState(); s.pos.set(100, 500, 0); s.quat.copy(Quat.fromEuler(Math.PI, 0, 0));
    expect(f.update([hit({ impactBody: [0, -4, 0] })], 2, s, 1.1, new Map())?.side).toBe('left');
  });
});
