import { beforeAll, describe, expect, it } from 'vitest';
import type * as I18n from '../src/i18n';

let i18n: typeof I18n;
const store = new Map<string, string>();
beforeAll(async () => {
  Object.assign(globalThis, { localStorage: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) } });
  i18n = await import('../src/i18n');
});

describe('interface language', () => {
  it('English passes through; Chinese translates whole phrases, upper-cased HUD phrases, joined lines and patterns', () => {
    i18n.setLang('en');
    expect(i18n.tr('SEEKER OFF')).toBe('SEEKER OFF');
    i18n.setLang('zh');
    expect(store.get('flightsim.lang')).toBe('zh');
    expect(i18n.tr('Weather & time')).toBe('天气与时间');
    expect(i18n.tr('⌃E AGAIN TO EJECT')).toBe('再按 ⌃E 弹射');
    expect(i18n.tr('CANOPY OPEN · 2890 m · DESCENT 6.9 m/s')).toBe('伞衣张开 · 2890 m · 下降率 6.9 m/s');
    expect(i18n.tr('ENGINE START')).toBe('发动机起动');
    expect(i18n.tr('  G effects ')).toBe('  过载效应 ');
  });
  it('leaves what it does not know, key names, numbers and designations alone', () => {
    i18n.setLang('zh');
    for (const s of ['⌘F', 'TN12', 'AIM-120C-7 AMRAAM', 'F-16C Block 50', '700', 'IAS km/h', 'STT', '']) expect(i18n.tr(s)).toBe(s);
  });
  it('every dictionary pattern runs on its own example-free input without throwing', async () => {
    const { ZH_PATTERNS, ZH_EXACT } = await import('../src/i18n/zh');
    expect(Object.keys(ZH_EXACT).length).toBeGreaterThan(800);
    for (const [re] of ZH_PATTERNS) { expect(re).toBeInstanceOf(RegExp); expect(() => re.exec('SOME RANDOM TEXT · 12 km')).not.toThrow(); }
    i18n.setLang('en');
  });
});
