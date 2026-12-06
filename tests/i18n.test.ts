import { beforeAll, describe, expect, it, vi } from 'vitest';
import type * as I18n from '../src/i18n';

let i18n: typeof I18n;
const store = new Map<string, string>();
beforeAll(async () => {
  Object.assign(globalThis, { localStorage: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) } });
  i18n = await import('../src/i18n');
});

describe('interface language', () => {
  it('localizes structured radio identities and phrases without translating a custom pilot name', () => {
    const ai = { kind: 'ai', aircraft: 'F-16C', number: 1 } as const;
    i18n.setLang('en'); expect(i18n.formatRadioCall(ai, 'contact', 7)).toBe('AI F-16C 1. Hostile contact, track 7.');
    i18n.setLang('zh');
    expect(i18n.formatRadioCall(ai, 'contact', 7)).toBe('电脑僚机 F-16C 1，发现敌方目标，编号 7。');
    expect(i18n.formatRadioCall({ kind: 'wingman', number: 1 }, 'following')).toBe('僚机1，正在归队。');
    expect(i18n.formatRadioCall({ kind: 'custom', name: 'Close' }, 'order', undefined, 'Close. REJOIN LEADER')).toBe('Close，向长机归队');
  });
  it('translates upgrade labels and live deck, AI balance and facility progress readouts', () => {
    i18n.setLang('zh');
    for (const text of ['Quick Fly', 'Loadout & Mission', 'Multiplayer', 'Settings', 'Search actions or bindings', 'High contrast HUD',
      'Hide duplicate 2D cockpit displays', 'TGP/EO', 'Northfield · facility challenge', 'BUSY', 'Host reconnect grace', 'Balance teams with AI',
      'Copy invitation', 'Previous event', 'Next event', 'Event type', 'All event types', 'No recorded events at this time.', 'North-up replay map', 'Recorded ruins',
      'POST-ENCOUNTER TRUTH: all recorded locations and outcomes. Hidden information was not available during flight.', 'AVIONICS DEGRADED',
      'Extinguish selected zone', 'Environment shadows', 'Soft particles', 'Local dynamic lights'])
      expect(i18n.tr(text)).not.toBe(text);
    expect(i18n.tr('DECK 12 m · FWD −1.0 · RIGHT +2.5 m/s')).toBe('距甲板 12 m · 前向 −1.0 · 右向 +2.5 m/s');
    expect(i18n.tr('4 AI balance the teams')).toBe('按双方总席位分配 4 名电脑玩家');
    expect(i18n.tr('NORTHFIELD FACILITIES 2 / 4')).toBe('北场设施 2 / 4');
  });
  it('prunes chat subtrees, including new descendants, direct text and attribute updates, and language switches', () => {
    class TestNode {
      readonly children: TestNode[] = [];
      readonly attrs = new Map<string, string>();
      constructor(readonly nodeType: number, public data: string, readonly parentElement?: TestNode) { parentElement?.children.push(this); }
      get ownerDocument() { return doc; }
      matches() { return this.attrs.has('data-no-i18n'); }
      closest(): TestNode | undefined { return this.matches() ? this : this.parentElement?.closest(); }
      getAttribute(k: string) { return this.attrs.get(k) ?? null; }
      setAttribute(k: string, v: string) { this.attrs.set(k, v); }
    }
    const doc = { createTreeWalker: (root: TestNode, _: number, filter: { acceptNode(n: TestNode): number }) => {
      const entries: TestNode[] = [];
      function visit(n: TestNode) { for (const child of n.children) if (filter.acceptNode(child) === 1) { entries.push(child); visit(child); } }
      visit(root); return { nextNode: () => entries.shift() };
    } };
    const root = new TestNode(1, ''), caption = new TestNode(3, 'Close', root), chat = new TestNode(1, '', root);
    chat.setAttribute('data-no-i18n', ''); root.setAttribute('title', 'Close');
    const nested = new TestNode(1, '', chat), message = new TestNode(3, 'Close', nested);
    nested.setAttribute('title', 'Close');
    let notify!: (records: object[]) => void;
    vi.stubGlobal('MutationObserver', class { constructor(cb: typeof notify) { notify = cb; } observe() {} });
    try {
      i18n.setLang('zh'); i18n.watchDom(root as unknown as Node);
      expect(caption.data).toBe(i18n.tr('Close')); expect(caption.data).not.toBe(message.data);
      expect(nested.getAttribute('title')).toBe('Close'); expect(root.getAttribute('title')).toBe(caption.data);
      message.data = 'Settings'; const newNode = new TestNode(3, 'Close', nested);
      notify([{ type: 'characterData', target: message }, { type: 'attributes', target: nested }, { type: 'childList', addedNodes: [newNode] }]);
      i18n.setLang('en'); expect(caption.data).toBe('Close'); expect(root.getAttribute('title')).toBe('Close');
      i18n.setLang('zh'); expect(message.data).toBe('Settings'); expect(newNode.data).toBe('Close');
    } finally { vi.unstubAllGlobals(); }
  });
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
