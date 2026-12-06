import { expect, it } from 'vitest';
import { DEFAULT_SETTINGS, botSeats, cleanSettings } from '../src/net/protocol';

it('balances the fixed AI pool by total seats only in opted-in competitive team rooms', () => {
  const settings = cleanSettings({ ...DEFAULT_SETTINGS, mode: 'tdm', bots: 2, balanceBots: true });
  const roster = [0, 0, 0, 1].map((team, slot) => ({ slot, team, name: `Player ${slot}`, ping: 0 }));
  expect([0, 1].map((team) => botSeats(settings, roster, team))).toEqual([1, 3]);
  expect(botSeats({ ...settings, balanceBots: false }, roster, 0)).toBe(2);
  expect(botSeats({ ...settings, mode: 'coop' }, roster, 1)).toBe(2);
  expect([0, 1].map((team) => botSeats(settings, roster.slice(0, 3), team)).reduce((a, b) => a + b)).toBe(4);
});
