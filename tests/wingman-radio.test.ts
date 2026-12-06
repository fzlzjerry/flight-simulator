import { describe, expect, it } from 'vitest';
import { WingmanRadio, type WingmanRadioFrame } from '../src/control/WingmanRadio';
const mate = (extra: Partial<WingmanRadioFrame> = {}): WingmanRadioFrame => ({ id: 2, name: 'Wingman 1', connected: true,
  status: 'READY', reason: '', contacts: [], ...extra });
describe('wingman radio reports', () => {
  it('selects by urgency across the whole squad and does not mark losing candidates heard', () => {
    const r = new WingmanRadio();
    r.update(0, true, [mate(), mate({ id: 3 }), mate({ id: 4 })]);
    const frames = [mate({ contacts: [{ id: 9, fresh: true, hostile: true }] }),
      mate({ id: 3, status: 'ENGAGED' }), mate({ id: 4, name: 'AI F-14 3', status: 'DEFENDING' })];
    expect(r.update(1, true, frames)[0]).toMatchObject({ phrase: 'defending', callsign: { kind: 'ai', aircraft: 'F-14', number: 3 } });
    expect(r.latest(1)).toMatchObject({ phrase: 'defending', callsign: { kind: 'ai', aircraft: 'F-14', number: 3 } });
    r.update(3, true, frames); expect(r.latest(3)?.phrase).toBe('engaged');
    r.update(5, true, frames); expect(r.latest(5)).toMatchObject({ phrase: 'contact', trackId: 9, callsign: { kind: 'wingman', number: 1 } });
  });
  it('only reports received fresh hostile observations', () => {
    const r = new WingmanRadio();
    expect(r.update(0, true, [mate({ connected: false, contacts: [{ id: 8, fresh: true, hostile: true }] })])).toEqual([]);
    expect(r.update(1, true, [mate({ contacts: [{ id: 8, fresh: false, hostile: true }, { id: 9, fresh: true, hostile: false }] })])).toEqual([]);
    expect(r.update(2, true, [mate({ contacts: [{ id: 8, fresh: true, hostile: true }] })])[0].text).toContain('track 8');
    expect(r.update(5, true, [mate({ contacts: [{ id: 8, fresh: true, hostile: true }] })])).toEqual([]);
  });
  it('does not replay status edges while paused, but an explicit paused order can be acknowledged on resume', () => {
    const r = new WingmanRadio(); r.update(0, true, [mate()]);
    expect(r.update(1, false, [mate({ status: 'DEFENDING' })])).toEqual([]);
    expect(r.update(1, true, [mate({ status: 'DEFENDING' })])).toEqual([]);
    r.acknowledge(1, 2, 'Wingman 1', 'Holding fire.');
    expect(r.update(1, false, [mate({ status: 'DEFENDING' })])).toEqual([]);
    expect(r.update(1, true, [mate({ status: 'DEFENDING' })])).toHaveLength(1);
  });
  it('keeps bounded history and gives cockpit missile warnings priority over squad radio', () => {
    const r = new WingmanRadio();
    for (let i = 0; i < 100; i++) r.acknowledge(i, 2, 'Wingman 1', 'Roger.');
    expect(r.history).toHaveLength(32);
    expect(r.update(99, true, []).every((call) => call.priority < 100)).toBe(true);
    r.reset(); expect(r.history).toHaveLength(0); expect(r.latest(0)).toBeNull();
  });
  it('does not repeatedly announce the same contact between radar sweeps or a short radio dropout', () => {
    const r = new WingmanRadio(), contact = mate({ contacts: [{ id: 8, fresh: true, hostile: true }] });
    expect(r.update(0, true, [contact])).toHaveLength(1);
    r.update(1, true, [mate()]); expect(r.update(4, true, [contact])).toEqual([]);
    r.update(5, true, [mate({ connected: false })]); expect(r.update(8, true, [contact])).toEqual([]);
    expect(r.update(30, true, [contact])).toHaveLength(1);
  });
});
