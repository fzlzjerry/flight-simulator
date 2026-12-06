import { afterEach, describe, expect, it, vi } from 'vitest';
import { EngagementPanel, engagementRows, selectEngagementContact } from '../src/ui/EngagementPanel';
import { WingmanPanel } from '../src/ui/WingmanPanel';
import { StoresPanel } from '../src/ui/StoresPanel';
import { CONTROLS } from '../src/input/bindings';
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

function panelDom() {
  let active: Node | null = null;
  const setFocus = (node: Node) => { active = node; };
  class Node extends EventTarget {
    children: Node[] = [];
    dataset: Record<string, string> = {};
    textContent = ''; disabled = false; value = '';
    constructor(readonly tag: string) { super(); }
    append(...nodes: Node[]) { this.children.push(...nodes); }
    replaceChildren(...nodes: Node[]) { if (this.contains(active)) active = null; this.children = nodes; }
    contains(node: Node | null): boolean { return this === node || this.children.some((c) => c.contains(node)); }
    closest(selector: string) { return selector.split(', ').includes(this.tag) ? this : null; }
    setAttribute() {}
    focus() { setFocus(this); }
    blur() { if (active === this) active = null; }
    nodes(): Node[] { return [this, ...this.children.flatMap((c) => c.nodes())]; }
  }
  const root = new Node('body');
  const overlays = new Map<string, { checkVisibility: () => boolean }>(), win = new EventTarget();
  vi.stubGlobal('window', win); vi.stubGlobal('HTMLButtonElement', Node);
  vi.stubGlobal('document', { createElement: (tag: string) => new Node(tag), get activeElement() { return active; },
    querySelectorAll: (selector: string) => selector.split(', ').flatMap((s) => overlays.has(s) ? [overlays.get(s)] : []) });
  const escape = (repeat = false) => {
    const event = Object.assign(new Event('keydown', { cancelable: true }), { key: 'Escape', repeat });
    win.dispatchEvent(event); return event.defaultPrevented;
  };
  return { root: root as unknown as HTMLElement, active: () => active, nodes: () => root.nodes(), win, escape, overlays };
}
afterEach(() => vi.unstubAllGlobals());

describe('in-flight panel keyboard and inventory presentation', () => {
  it('keeps focus on the same contact after a reorder, then moves it to the panel when the contact disappears', () => {
    const dom = panelDom(), panel = new EngagementPanel(dom.root), p = picture();
    panel.toggle(); expect(document.activeElement).toBe(panel.el);
    p.tracks = [track({ id: 8, range: 2000 }), track({ id: 9, range: 3000 })]; panel.update(p, [], 0);
    const button = dom.nodes().find((node) => node.dataset.contact === '9')!; button.focus();
    p.tracks[1].range = 1000; panel.update(p, [], 1);
    expect(dom.active()?.dataset.contact).toBe('9'); expect(dom.active()).not.toBe(button);
    p.tracks.pop(); panel.update(p, [], 2); expect(document.activeElement).toBe(panel.el);
  });
  it('keeps focus on the same recipient after a roster change and marks unavailable recovery', () => {
    const dom = panelDom(), panel = new WingmanPanel(dom.root);
    const row = { id: 7, name: 'Seven', fuel: null, missiles: null, gun: null, order: null };
    panel.toggle(); panel.update([row], null);
    const seven = dom.nodes().find((node) => node.dataset.recipient === '7')!; seven.focus();
    panel.update([{ ...row, id: 6, name: 'Six' }, row], null, [], false);
    expect(dom.active()?.dataset.recipient).toBe('7'); expect(dom.active()).not.toBe(seven);
    const rtb = dom.nodes().find((node) => node.textContent.includes('Return, service'))!;
    expect(rtb.disabled).toBe(true); expect(rtb.textContent).toContain('UNAVAILABLE');
    panel.update([row], null, [], true); expect(rtb.disabled).toBe(false);
  });
  it('closes the focused panel on Escape and refreshes the displayed bindings without reopening', () => {
    const dom = panelDom(), panels = [new EngagementPanel(dom.root), new WingmanPanel(dom.root), new StoresPanel(dom.root)];
    for (const panel of panels) {
      panel.toggle(); expect(document.activeElement).toBe(panel.el);
      expect(dom.escape()).toBe(true); expect(panel.visible).toBe(false);
    }
    const previous = CONTROLS.keys.panelPrevious, stores = CONTROLS.keys.storesPage, all = CONTROLS.keys.countermeasureType;
    try {
      CONTROLS.keys.panelPrevious = ['KeyZ']; CONTROLS.keys.storesPage = ['KeyY']; CONTROLS.keys.countermeasureType = ['KeyX'];
      panels.forEach((panel) => panel.refreshKeys());
      const labels = dom.nodes().map((node) => node.textContent);
      expect(labels.some((s) => s.startsWith('Z /') && s.includes('select a contact'))).toBe(true);
      expect(labels.some((s) => s.startsWith('Z /') && s.includes('X selects all'))).toBe(true);
      expect(labels).toContain('WEAPONS & FUEL · Y CLOSE');
    } finally { CONTROLS.keys.panelPrevious = previous; CONTROLS.keys.storesPage = stores; CONTROLS.keys.countermeasureType = all; }
  });
  it('closes only the focused panel, otherwise the most recently opened, and unregisters on hide', () => {
    const dom = panelDom(), contacts = new EngagementPanel(dom.root), wingmen = new WingmanPanel(dom.root);
    const unregister = vi.spyOn(dom.win, 'removeEventListener');
    contacts.toggle(); wingmen.toggle(); contacts.el.focus();
    expect(dom.escape()).toBe(true); expect(contacts.visible).toBe(false); expect(wingmen.visible).toBe(true);
    contacts.toggle(); dom.root.focus();
    expect(dom.escape(true)).toBe(true); expect(contacts.visible).toBe(true);
    expect(dom.escape()).toBe(true); expect(contacts.visible).toBe(false); expect(wingmen.visible).toBe(true);
    expect(dom.escape()).toBe(true); expect(wingmen.visible).toBe(false);
    expect(unregister).toHaveBeenCalledTimes(3); expect(dom.escape()).toBe(false);
  });
  it('leaves Escape to menus, visible dialogs, chat and external text inputs', () => {
    const dom = panelDom(), panel = new WingmanPanel(dom.root);
    panel.toggle(); dom.root.focus();
    for (const selector of ['.menu[data-open="true"]', 'dialog[open]', '[role="dialog"]:not([hidden])', '.chatform:not([hidden])']) {
      dom.overlays.set(selector, { checkVisibility: () => true });
      expect(dom.escape()).toBe(false); expect(panel.visible).toBe(true); dom.overlays.clear();
    }
    const input = document.createElement('input'); dom.root.append(input); input.focus();
    expect(dom.escape()).toBe(false); expect(panel.visible).toBe(true);
    dom.root.focus(); dom.overlays.set('[role="dialog"]:not([hidden])', { checkVisibility: () => false });
    expect(dom.escape()).toBe(true); expect(panel.visible).toBe(false);
  });
  it('renders the supplied station and counts internal inventory without claiming selected items that are absent', () => {
    const dom = panelDom(), panel = new StoresPanel(dom.root), player = jet(new Battlespace(), 'f16c', 0);
    const station = { ...player.weapons.stationStatus()[0], kind: 'bomb' as const, selected: false, external: false, name: 'Test store' };
    const inventory = vi.spyOn(player.weapons, 'stationStatus').mockReturnValue([{ ...station, id: 'left' }, { ...station, id: 'right' }]);
    const summary = () => dom.nodes().find((node) => node.textContent.startsWith('FUEL ') && node.textContent.includes('GROSS'))?.textContent;
    panel.toggle(); panel.update(player, undefined, 0, true, 'right'); expect(summary()).toContain('NEXT BOMB right');
    panel.update(player, undefined, 1, true, 'left'); expect(summary()).toContain('NEXT BOMB left');
    panel.update(player, undefined, 2, true, null); expect(summary()).toContain('NO BOMB SELECTED');
    panel.update(player, undefined, 3, true); expect(summary()).toContain('NEXT BOMB left');
    expect(summary()).toContain('EXTERNAL 0 kg'); expect(dom.nodes().some((n) => n.textContent.includes('BOMBS 2'))).toBe(true);
    expect(dom.nodes().some((n) => n.textContent.includes('external missiles, bombs and fuel tanks'))).toBe(true);
    inventory.mockReturnValue([]); panel.update(player, undefined, 4, true); expect(summary()).toContain('NO BOMBS');
  });
});
