import { describe, expect, it } from 'vitest';
import { engagementRows, selectEngagementContact } from '../src/ui/EngagementPanel';
import type { TacticalPicture, TacTrack } from '../src/ui/TacticalDisplays';
import { Vec3 } from '../src/sim/math/vec3';
import { Battlespace } from '../src/sim/combat/Battlespace';
import { jet } from './helpers/combat';

const picture = (): TacticalPicture => ({ own: { heading: 0, alt: 3000, speed: 220, mach: 0.7, pitch: 0 }, radar: null,
  tracks: [], bearings: [], friends: [], missiles: [], threats: [], dlz: null, datalink: { name: null, members: 0 } });
const track = (extra: Partial<TacTrack> = {}): TacTrack => ({ id: 4, az: 0, el: 0, range: 4000, dn: 4000, de: 0, alt: 3000,
  course: 0, speed: 220, closure: 0, aspect: 0, side: 'L', radar: true, irst: false, datalink: false, locked: false,
  selected: false, hostile: true, affiliation: 'hostile', quality: 0.8, coasting: false, ...extra });

describe('engagement management observations', () => {
  it('merges duplicate own/network contacts and associates only available missile telemetry', () => {
    const p = picture(); p.tracks = [track(), track({ datalink: true, radar: false, quality: 0.6 })];
    p.missiles = [
      { az: 0, range: 1000, dn: 1000, de: 0, positionKnown: true, targetId: 4, weapon: 'ARH', state: 'MIDCOURSE', tta: 5, tti: 9 },
      { az: NaN, range: NaN, dn: NaN, de: NaN, positionKnown: false, targetId: null, weapon: 'IR', state: 'AWAY', tta: NaN, tti: NaN },
    ];
    const rows = engagementRows(p, [{ name: 'Wingman 1', targetId: 4, status: 'ATTACKING' }]);
    expect(rows).toHaveLength(1); expect(rows[0].source).toBe('radar');
    expect(rows[0].missiles).toEqual(['ARH · MIDCOURSE']); expect(rows[0].wingmen).toEqual(['Wingman 1 · ATTACKING']);
  });
  it('does not invent range for direction-only contacts or expose hidden assigned targets', () => {
    const p = picture(); p.bearings = [{ targetId: 8, kind: 'jammer', direction: new Vec3(1, 0, 0), az: 0, el: 0, closure: null,
      time: 2, quality: 0.5, selected: false, identity: { affiliation: 'unknown', source: 'none', time: 2 } }];
    const rows = engagementRows(p, [{ name: 'Wingman 1', targetId: 99, status: 'ATTACKING' }]);
    expect(rows).toHaveLength(1); expect(rows[0]).toMatchObject({ id: 8, range: null, affiliation: 'unknown', source: 'emitter' });
  });
  it('revalidates a clicked contact and never launches or requests STT', () => {
    const b = new Battlespace(), own = jet(b, 'f16c', 0), enemy = jet(b, 'su27', 1, 3000);
    b.updateSensors(); own.sensors.lock = enemy;
    const observed = own.sensors.track(enemy.id)!; observed.radar = true;
    own.sensors.lock = null;
    expect(selectEngagementContact(own.sensors, { id: enemy.id, source: 'radar', bearing: false })).toBe(true);
    expect(own.sensors.selectedId).toBe(enemy.id); expect(own.sensors.lock).toBeNull(); expect(b.missiles).toHaveLength(0);
    observed.radar = false;
    expect(selectEngagementContact(own.sensors, { id: enemy.id, source: 'radar', bearing: false })).toBe(false);
  });
  it('cancels an old acquisition before selecting B, while making an established A lock explicit', () => {
    const b = new Battlespace(), own = jet(b, 'f16c', 0), a = jet(b, 'su27', 1, 3000), targetB = jet(b, 'su27', 1, 4000, 200);
    b.updateSensors();
    for (const id of [a.id, targetB.id]) own.sensors.track(id)!.radar = true;
    own.sensors.selectedId = a.id; own.sensors.requestLock(); expect(own.sensors.lockPending).toBe(true);
    expect(selectEngagementContact(own.sensors, { id: targetB.id, source: 'radar', bearing: false })).toBe(true);
    expect(own.sensors.lockPending).toBe(false); expect(own.sensors.selectedId).toBe(targetB.id);
    own.sensors.lock = a;
    selectEngagementContact(own.sensors, { id: targetB.id, source: 'radar', bearing: false });
    expect(own.sensors.lock).toBe(a); expect(own.sensors.selectedId).toBe(targetB.id);
    const p = picture(); p.tracks = [track({ id: a.id, locked: true }), track({ id: targetB.id, selected: true })];
    expect(engagementRows(p).find((r) => r.id === a.id)?.locked).toBe(true);
    expect(engagementRows(p).find((r) => r.id === targetB.id)?.selected).toBe(true);
  });
  it('keeps row order stable when changing selection so keyboard cycling can reach every contact', () => {
    const p = picture(); p.tracks = [track({ id: 2, range: 2000, selected: true }), track({ id: 3, range: 3000 }), track({ id: 4, range: 4000 })];
    const before = engagementRows(p).map((r) => r.id); p.tracks[0].selected = false; p.tracks[1].selected = true;
    expect(engagementRows(p).map((r) => r.id)).toEqual(before);
  });
});
