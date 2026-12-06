import { afterEach, describe, expect, it, vi } from 'vitest';
import { BattleReplayPanel } from '../src/ui/BattleReplayPanel';
import type { BattleRecording, GroundReplayFrame, ReplayEvent } from '../src/sim/combat/BattleRecorder';
import { FlightRecorder } from '../src/sim/combat/FlightRecorder';

function dom() {
  const doc: { activeElement: Element | null; body: Element | null; createElement: (tag: string) => Element } = { activeElement: null, body: null, createElement: (tag) => new Element(tag) };
  const drawing = { fillText: vi.fn(), arc: vi.fn(), strokeRect: vi.fn() };
  const context = new Proxy(drawing, { get: (target, key) => Reflect.get(target, key) ?? (() => {}) });
  const dimensions = { width: vi.fn(), height: vi.fn() };
  class Element extends EventTarget {
    children: Element[] = []; hidden = false; isConnected = true; style: Record<string, string> = {}; clientWidth = 800;
    value = ''; type = ''; className = ''; textContent = ''; disabled = false; onclick: (() => void) | null = null;
    onchange: (() => void) | null = null; oninput: (() => void) | null = null;
    attrs = new Map<string, string>();
    set width(w: number) { dimensions.width(w); }
    set height(h: number) { dimensions.height(h); }
    constructor(readonly tag: string) { super(); }
    setAttribute(k: string, v: string) { this.attrs.set(k, v); }
    append(...nodes: Element[]) { this.children.push(...nodes); if (this.tag === 'select' && !this.value) this.value = nodes[0]?.value ?? ''; }
    replaceChildren(...nodes: Element[]) { this.children = nodes; }
    remove() { this.isConnected = false; }
    contains(node: Element | null): boolean { return node === this || this.children.some((child) => child.contains(node)); }
    focus() { doc.activeElement = this; }
    blur() { if (doc.activeElement === this) doc.activeElement = doc.body; }
    querySelectorAll(): Element[] { return this.children.flatMap((child) => child.hidden ? [] : [...(!child.disabled && ['button', 'select', 'input', 'summary'].includes(child.tag) ? [child] : []), ...child.querySelectorAll()]); }
    getContext() { return context; }
  }
  doc.body = new Element('body'); doc.activeElement = doc.body;
  vi.stubGlobal('HTMLElement', Element); vi.stubGlobal('document', doc);
  vi.stubGlobal('window', Object.assign(new EventTarget(), { devicePixelRatio: 1 }));
  vi.stubGlobal('requestAnimationFrame', vi.fn(() => 42)); vi.stubGlobal('cancelAnimationFrame', vi.fn());
  const trigger = new Element('button'); trigger.focus();
  const panel = new BattleReplayPanel(doc.body as unknown as HTMLElement);
  const root = panel.el as unknown as Element;
  const children = root.children.flatMap((child) => [child, ...child.children]);
  return { doc, trigger, panel, controls: () => root.querySelectorAll(), drawing: { ...drawing }, dimensions,
    find: (name: string) => children.find((c) => [c.attrs.get('aria-label'), c.textContent, c.tag, c.className].includes(name))! };
}
afterEach(() => vi.unstubAllGlobals());
const data = (): BattleRecording => ({ version: 1, seed: 1, scenario: 'dogfight', sampleInterval: 0.5, startTime: 0, endTime: 1,
  truncated: false, events: [], frames: [{ time: 0, entities: [], player: null }, { time: 1, entities: [], player: null }] });
const event = (id: string, kind: string, time: number, observedText: string | null = null): ReplayEvent => ({
  id, kind, time, text: id, pos: [50000, 50000, 0], observedText, playerObserved: observedText !== null,
  observedPos: observedText ? [0, -1000, 0] : null,
});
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

describe('recorded event navigation and ground layer', () => {
  it('jumps to filtered events between frames and visits coincident events separately', () => {
    const { panel, find } = dom(), tape = data();
    tape.events = [event('Second location', 'location', 0.26), event('Note', 'note', 0.14), event('Third location', 'location', 0.26)];
    panel.setRecording(tape); panel.show();
    const empty = find('replay-empty'), feed = find('ol'), next = find('Next event'), previous = find('Previous event');
    expect(empty.textContent).toBe('No recorded events at this time.'); expect(empty.hidden).toBe(false); expect(previous.disabled).toBe(true);
    const filter = find('Event type'); filter.value = 'location'; filter.onchange!();
    find('Play').onclick!(); next.onclick!();
    expect(cancelAnimationFrame).toHaveBeenCalledWith(42);
    expect(find('Replay time').value).toBe('0.26'); expect(empty.hidden).toBe(true);
    expect(feed.children.map((c) => c.textContent)).toEqual(['0.3s · Second location']);
    next.onclick!(); expect(next.disabled).toBe(true);
    expect(feed.children.at(-1)?.textContent).toBe('0.3s · Third location');
    expect(feed.children.at(-1)?.attrs.get('aria-current')).toBe('true');
    previous.onclick!(); expect(previous.disabled).toBe(true); expect(feed.children.at(-1)?.textContent).toBe('0.3s · Second location');
    panel.setRecording(data()); expect(filter.children.map((c) => c.value)).toEqual(['']); expect(next.disabled).toBe(true);
    expect(feed.children).toEqual([]); expect(empty.hidden).toBe(false); panel.dispose();
  });

  it('never draws truth locations or exposes hidden outcome types in the observed view', () => {
    const { panel, find, drawing } = dom(), tape = data(), frame = tape.frames[0];
    frame.player = { id: 1, team: 0, pos: [0, 0, 0], heading: 0, lockId: null, contacts: [], warnings: [] };
    frame.ground = { entities: [{ id: 'truth', kind: 'ground', label: 'Site', team: 1, pos: [0, 10000, 0], alive: true, status: 'escaped' }],
      observed: [{ id: 'observation', kind: 'ground', label: 'Contact', team: -1, pos: [0, 100, 0], alive: true }], ruins: [] };
    tape.events = [event('Hidden outcome', 'ground-escaped', 0.1), event('Actual location', 'note', 0.25, 'Observed location')];
    panel.setRecording(tape); panel.show(); expect(drawing.fillText.mock.calls.map(([text]) => text)).toContain('Site · ESCAPED');
    drawing.fillText.mockClear();
    const mode = find('Replay information source'); mode.value = 'observed'; mode.onchange!();
    expect(find('Event type').children.map((c) => c.value)).toEqual(['', 'note']);
    find('Next event').onclick!();
    expect(find('ol').children.map((c) => c.textContent)).toEqual(['0.3s · Observed location']);
    const labels = drawing.fillText.mock.calls.map(([text]) => text);
    expect(labels).toContain('Contact'); expect(labels).not.toContain('Site · ESCAPED');
    const ring = drawing.arc.mock.calls.findLast((args) => args[2] === 7)!;
    expect(ring[0]).toBeCloseTo(296.6); expect(ring[1]).toBeCloseTo(220);
    const square = drawing.strokeRect.mock.calls.at(-1)!;
    expect(square[0]).toBeCloseTo(499.4); expect(square[1]).toBeCloseTo(216);
    panel.dispose();
  });

  it('keeps canvas backing pixels stable while scrubbing and resizes for layout and DPR changes', () => {
    const { panel, find, dimensions } = dom(); panel.setRecording(data()); panel.show();
    const timeline = find('Replay time'); timeline.value = '0.5'; timeline.oninput!();
    window.dispatchEvent(new Event('resize'));
    expect(dimensions.width.mock.calls).toEqual([[800]]); expect(dimensions.height.mock.calls).toEqual([[440]]);
    find('canvas').clientWidth = 600; window.dispatchEvent(new Event('resize'));
    Object.assign(window, { devicePixelRatio: 2 }); window.dispatchEvent(new Event('resize'));
    timeline.value = '1'; timeline.oninput!();
    expect(dimensions.width.mock.calls).toEqual([[800], [600], [1200]]); expect(dimensions.height.mock.calls).toEqual([[440], [330], [660]]);
    panel.dispose();
  });

  it('fills only missing battle layers from same-window flight samples and shows ruins as recorded then', () => {
    const { panel, find, drawing } = dom(), tape = data(), flight = new FlightRecorder();
    const ground = (name: string): GroundReplayFrame => ({
      entities: [{ id: 'truth', kind: 'ground', label: `${name} site`, pos: [1000, 0, 0], team: 1, alive: true }],
      observed: [{ id: 'obs', kind: 'ground', label: `${name} contact`, pos: [25, 0, 0], team: -1, alive: true }],
      ruins: [`${name}:7`],
    });
    tape.startTime = 0.2; tape.frames = [0.2, 0.6, 0.85, 1].map((time) => ({ time, entities: [],
      player: { id: 1, team: 0, pos: [0, 0, 0], heading: 0, lockId: null, contacts: [], warnings: [] } }));
    tape.frames[1].ground = ground('Battle');
    flight.frames.push(...[
      { t: 0, ground: ground('Earlier') }, { t: 0.2 }, { t: 0.35, ground: ground('Flight') },
      { t: 0.48, ground: null }, { t: 0.55, ground: ground('Later') }, { t: 0.92 },
    ].map((frame) => ({ ...frame, aircraft: [], missiles: [] })));
    panel.setRecording(tape, flight); flight.clear(); panel.show();
    const timeline = find('Replay time'), ruins = find('details'), keys = ruins.children[1];
    const scrub = (time: number) => {
      drawing.fillText.mockClear(); timeline.value = String(time); timeline.oninput!();
      return drawing.fillText.mock.calls.map(([text]) => text);
    };
    expect(keys.textContent).toBe('Earlier:7'); expect(scrub(0.35)).toContain('Flight site'); expect(keys.textContent).toBe('Flight:7');
    expect(scrub(0.48)).not.toContain('Flight site'); expect(ruins.hidden).toBe(true);
    expect(scrub(0.6)).toContain('Battle site'); expect(keys.textContent).toBe('Battle:7');
    expect(scrub(0.85)).toContain('Later site'); expect(keys.textContent).toBe('Later:7');
    const mode = find('Replay information source'); mode.value = 'observed'; mode.onchange!();
    const observed = scrub(0.85); expect(observed).toContain('Later contact'); expect(observed).not.toContain('Later site');
    expect(ruins.hidden).toBe(true); expect(keys.textContent).toBe('');
    expect(scrub(0.96)).not.toContain('Later contact');
    panel.setRecording(tape); expect(scrub(0.35)).not.toContain('Flight contact'); panel.dispose();
  });

  it('deduplicates ground events before redaction, clips to both tapes and keeps their observed positions', () => {
    const { panel, find, drawing } = dom(), tape = data(), flight = new FlightRecorder();
    tape.startTime = tape.frames[0].time = 0.2;
    tape.frames[0].player = { id: 1, team: 0, pos: [0, 0, 0], heading: 0, lockId: null, contacts: [], warnings: [] };
    tape.events = [event('private', 'private', 0.4), event('duplicate', 'note', 0.42, 'Battle note')];
    flight.frames.push(...[0.1, 0.9].map((t) => ({ t, aircraft: [], missiles: [] })));
    flight.groundEvents.push(event('early', 'outside', 0.14, 'Too early'), event('late', 'outside', 0.99, 'Too late'),
      event('private', 'private', 0.4, 'Must stay hidden'), event('duplicate', 'note', 0.42, 'Must not override'),
      event('added', 'location', 0.5, 'Observed once'), event('added', 'location', 0.5, 'Duplicate flight event'));
    panel.setRecording(null, flight); expect(panel.show()).toBe(false); panel.setRecording(tape, flight); flight.clear(); panel.show();
    const mode = find('Replay information source'); mode.value = 'observed'; mode.onchange!();
    const filter = find('Event type'); expect(filter.children.map((c) => c.value)).toEqual(['', 'location', 'note']);
    const next = find('Next event'); next.onclick!(); next.onclick!(); expect(next.disabled).toBe(true);
    expect(find('ol').children.map((li) => li.textContent)).toEqual(['0.4s · Battle note', '0.5s · Observed once']);
    expect(drawing.arc.mock.calls.findLast((args) => args[2] === 7)?.slice(0, 2)).toEqual([306, 220]);
    panel.dispose();
  });
});
