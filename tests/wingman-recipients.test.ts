import { describe, expect, it } from 'vitest';
import { WingmanRecipients } from '../src/control/WingmanOrders';
describe('explicit wingman recipients', () => {
  it('can send different orders to individual recipients and return to all', () => {
    const r = new WingmanRecipients(), rows = [{ id: 2 }, { id: 3 }];
    r.select(2); expect(r.pick(rows)).toEqual([{ id: 2 }]);
    r.cycle([2, 3], 1); expect(r.pick(rows)).toEqual([{ id: 3 }]);
    r.cycle([2, 3], 1); expect(r.pick(rows)).toEqual(rows);
  });
  it('never broadcasts when the selected aircraft disappears', () => {
    const r = new WingmanRecipients(); r.select(2);
    expect(r.pick([{ id: 3 }])).toEqual([]); r.reset(); expect(r.pick([{ id: 3 }])).toEqual([{ id: 3 }]);
  });
});
