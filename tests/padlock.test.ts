import { describe, expect, it } from 'vitest';
import { Padlock, type PadlockFrame } from '../src/render/camera/Padlock';
import { Vec3 } from '../src/sim/math/vec3';

const frame = (extra: Partial<PadlockFrame> = {}): PadlockFrame => ({ held: true, permitted: true, time: 1, dt: 0.1,
  selectedId: 2, eye: new Vec3(), look: new Vec3(1, 0, 0), contacts: [
    { id: 2, visible: true, observation: { position: new Vec3(100, 100, 0), velocity: new Vec3(), time: 1, source: 'visual', quality: 1 } },
  ], ...extra });

describe('view-only target tracking', () => {
  it('does not take the mouse on an empty acquisition, even while the button stays down', () => {
    const p = new Padlock(); p.update(frame({ contacts: [] }));
    expect(p.status).toBe('NO VISUAL CONTACT'); expect(p.active).toBe(false);
    p.update(frame()); expect(p.active).toBe(false);
    p.update(frame({ held: false })); p.update(frame()); expect(p.active).toBe(true);
  });
  it('only takes the view for a usable sightline and drops the view if the observation reaches the eye', () => {
    const p = new Padlock(), f = frame(); f.contacts[0].observation!.position.copy(f.eye);
    p.update(f); expect(p.active).toBe(false); expect(p.status).toBe('NO VISUAL CONTACT');
    p.update(frame({ held: false })); p.update(frame()); expect(p.active).toBe(true);
    p.update(f); expect(p.active).toBe(false); expect(p.status).toContain('LOST');
  });
  it('tracks a fresh visual observation without changing the input look or observation', () => {
    const p = new Padlock(), f = frame(); p.update(f);
    expect(p.targetId).toBe(2); expect(p.direction.y).toBeGreaterThan(0.3);
    expect(f.look).toEqual(new Vec3(1, 0, 0)); expect(f.contacts[0].observation!.position).toEqual(new Vec3(100, 100, 0));
  });
  it('cannot acquire from radar, memory or an occluded visual contact', () => {
    for (const f of [frame({ time: 2 }), frame({ contacts: [{ ...frame().contacts[0], visible: false }] }),
      frame({ contacts: [{ ...frame().contacts[0], observation: { ...frame().contacts[0].observation!, source: 'radar' } }] })]) {
      const p = new Padlock(); p.update(f); expect(p.active).toBe(false);
    }
  });
  it('drops on visibility loss and requires release before a new acquisition', () => {
    const p = new Padlock(); p.update(frame()); p.update(frame({ contacts: [] }));
    expect(p.status).toContain('LOST'); p.update(frame()); expect(p.active).toBe(false);
    p.update(frame({ held: false })); p.update(frame()); expect(p.active).toBe(true);
  });
  it('loses the view on incompatible camera changes and clears all state on reset', () => {
    const p = new Padlock(); p.update(frame()); p.update(frame({ permitted: false })); expect(p.active).toBe(false);
    p.reset(); expect(p.status).toBe(''); p.update(frame()); expect(p.active).toBe(true);
  });
});
