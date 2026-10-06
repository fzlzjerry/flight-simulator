import { afterEach, describe, expect, it, vi } from 'vitest';
import { BattleReplayPanel } from '../src/ui/BattleReplayPanel';
import type { BattleRecording } from '../src/sim/combat/BattleRecorder';

function dom() {
  const doc: { activeElement: Element | null; body: Element | null; createElement: (tag: string) => Element } = { activeElement: null, body: null, createElement: (tag) => new Element(tag) };
  class Element extends EventTarget {
    children: Element[] = []; hidden = false; isConnected = true; style: Record<string, string> = {}; clientWidth = 800;
    value = ''; type = ''; textContent = ''; disabled = false; onclick: (() => void) | null = null;
    constructor(readonly tag: string) { super(); }
    setAttribute() {}
    append(...nodes: Element[]) { this.children.push(...nodes); if (this.tag === 'select' && !this.value) this.value = nodes[0]?.value ?? ''; }
    replaceChildren(...nodes: Element[]) { this.children = nodes; }
    remove() { this.isConnected = false; }
    contains(node: Element | null): boolean { return node === this || this.children.some((child) => child.contains(node)); }
    focus() { doc.activeElement = this; }
    blur() { if (doc.activeElement === this) doc.activeElement = doc.body; }
    querySelectorAll(): Element[] { return this.children.flatMap((child) => [...(['button', 'select', 'input'].includes(child.tag) ? [child] : []), ...child.querySelectorAll()]); }
    getContext() { return new Proxy({}, { get: () => () => {}, set: () => true }); }
  }
  doc.body = new Element('body'); doc.activeElement = doc.body;
  vi.stubGlobal('HTMLElement', Element); vi.stubGlobal('document', doc);
  vi.stubGlobal('window', Object.assign(new EventTarget(), { devicePixelRatio: 1 }));
  vi.stubGlobal('requestAnimationFrame', vi.fn(() => 42)); vi.stubGlobal('cancelAnimationFrame', vi.fn());
  const trigger = new Element('button'); trigger.focus();
  const panel = new BattleReplayPanel(doc.body as unknown as HTMLElement);
  return { doc, trigger, panel, controls: () => (panel.el as unknown as Element).querySelectorAll() };
}
afterEach(() => vi.unstubAllGlobals());
const data = (): BattleRecording => ({ version: 1, seed: 1, scenario: 'dogfight', sampleInterval: 0.5, startTime: 0, endTime: 1,
  truncated: false, events: [], frames: [{ time: 0, entities: [], player: null }, { time: 1, entities: [], player: null }] });
describe('replay panel lifecycle', () => {
  it('cannot open without an unlocked export and restores launcher focus when Escape closes it', () => {
    const { panel, doc, trigger, controls } = dom(); expect(panel.show()).toBe(false);
    panel.setRecording(data()); expect(panel.show()).toBe(true);
    expect(doc.activeElement).toBe(controls().find((c) => c.tag === 'input'));
    panel.el.dispatchEvent(Object.assign(new Event('keydown', { cancelable: true }), { key: 'Escape', shiftKey: false }));
    expect(panel.visible).toBe(false); expect(doc.activeElement).toBe(trigger); panel.dispose();
  });
  it('wraps Tab focus inside the dialog and cancels playback on hide', () => {
    const { panel, doc, controls } = dom(); panel.setRecording(data()); panel.show();
    const list = controls(); list.at(-1)!.focus();
    panel.el.dispatchEvent(Object.assign(new Event('keydown', { cancelable: true }), { key: 'Tab', shiftKey: false }));
    expect(doc.activeElement).toBe(list[0]);
    panel.el.dispatchEvent(Object.assign(new Event('keydown', { cancelable: true }), { key: 'Tab', shiftKey: true }));
    expect(doc.activeElement).toBe(list.at(-1));
    list.find((c) => c.textContent === 'Play')!.onclick!(); expect(requestAnimationFrame).toHaveBeenCalledOnce();
    panel.hide(); expect(cancelAnimationFrame).toHaveBeenCalledWith(42);
    panel.setRecording(null); expect(panel.show()).toBe(false); panel.dispose();
  });
});
