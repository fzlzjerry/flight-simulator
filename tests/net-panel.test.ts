import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_SETTINGS, type ScoreLine } from '../src/net/protocol';
import { NetPanel, type NetPanelView } from '../src/ui/NetPanel';

class Element extends EventTarget {
  hidden = false;
  disabled = false;
  checked = false;
  value = '';
  dataset: Record<string, string> = {};
  focus = vi.fn();
  select = vi.fn();
  attributes = new Map<string, string>();
  private markup = '';
  private text = '';
  private elements: Element[] = [];
  get innerHTML() { return this.markup; }
  set innerHTML(markup: string) {
    this.markup = markup;
    this.elements = Array.from(markup.matchAll(/<\w+\b([^>]*)>/g), ([, attrs]) => {
      const el = new Element();
      for (const [, name, value] of attrs.matchAll(/([\w-]+)="([^"]*)"/g)) {
        el.setAttribute(name, value);
        if (name.startsWith('data-')) el.dataset[name.slice(5)] = value;
      }
      el.value = el.attributes.get('value') ?? '';
      el.hidden = /\shidden\b/.test(attrs);
      return el;
    });
  }
  set textContent(value: string) { this.text = value; this.innerHTML = ''; }
  get textContent() { return this.text; }
  setAttribute(name: string, value: string) { this.attributes.set(name, value); }
  querySelectorAll(selector: string) {
    return this.elements.filter((e) => {
      if (selector.startsWith('.')) return e.attributes.get('class')?.split(' ').includes(selector.slice(1));
      const [, attr, value] = selector.match(/^\[([\w-]+)(?:="([^"]*)")?\]$/)!;
      return value === undefined ? e.attributes.has(attr) : e.attributes.get(attr) === value;
    });
  }
  querySelector(selector: string) { return this.querySelectorAll(selector)[0]; }
  click() { if (!this.disabled) this.dispatchEvent(new Event('click')); }
}

function setup(stored = {}, flightSimHosting?: DesktopHosting) {
  const root = new Element(), setItem = vi.fn();
  vi.stubGlobal('localStorage', { getItem: () => JSON.stringify(stored), setItem });
  vi.stubGlobal('window', { flightSimHosting });
  const panel = new NetPanel(root as unknown as HTMLElement, 'ws://relay:8787');
  const el = (selector: string) => root.querySelector(selector);
  const field = (name: string) => el(`[name="${name}"]`);
  const click = (cls: string) => el(`.net-${cls}`).click();
  return { panel, root, el, field, click, setItem };
}
const room = (overrides: Partial<NetPanelView> = {}): NetPanelView => ({
  state: 'open', status: '', room: 'ABCD', host: true, hostSlot: 0, slot: 0, roster: [], scores: [], settings: DEFAULT_SETTINGS, ...overrides,
});
const line = (slot: number, name: string, score: number): ScoreLine => ({ slot, name, score, team: 0, kills: 0, groundKills: 0, teamKills: 0, deaths: 1 });
afterEach(() => vi.unstubAllGlobals());

describe('multiplayer lobby', () => {
  it('migrates the legacy server and retains independent host and join drafts', () => {
    const { panel, el, field, click, setItem } = setup({ server: 'old-relay', name: 'Rook', code: 'BLUE' });
    expect(el('.net-host-fields').hidden).toBe(true);
    field('netServer').value = 'join-relay';
    click('host-entry');
    expect(el('.net-join-fields').hidden).toBe(true);
    expect(el('.net-host-entry').attributes.get('aria-pressed')).toBe('true');
    expect(panel.server).toBe('old-relay');
    field('netHostServer').value = 'host-relay';
    field('netMode').value = 'tdm';
    field('netMode').dispatchEvent(new Event('change'));
    expect(el('.net-bots').hidden).toBe(false);
    field('netBalanceBots').checked = true;
    panel.onCreate = vi.fn(); panel.onJoin = vi.fn();
    click('create');
    expect(panel.onCreate).toHaveBeenCalledWith('host-relay', 'Rook', expect.objectContaining({ mode: 'tdm', balanceBots: true }));
    field('netMode').value = 'coop';
    field('netMode').dispatchEvent(new Event('change'));
    expect(el('.net-bots').hidden).toBe(true);
    click('create');
    expect(vi.mocked(panel.onCreate).mock.lastCall?.[2].balanceBots).toBeUndefined();
    click('join-entry');
    expect(panel.server).toBe('join-relay');
    field('netCode').value = 'blue';
    click('join');
    expect(panel.onJoin).toHaveBeenCalledWith('join-relay', 'Rook', 'BLUE');
    expect(JSON.parse(setItem.mock.lastCall![1])).toMatchObject({ server: 'join-relay', hostServer: 'host-relay', code: 'BLUE' });
  });

  it('autofills the listed relay and code without joining, ignoring stale directory responses', async () => {
    const { panel, el, field, click } = setup();
    panel.onJoin = vi.fn();
    let finish!: (response: Response) => void;
    const first = new Promise<Response>((resolve) => { finish = resolve; });
    const response = (code: string) => Response.json({ rooms: [{ code, mode: 'tdm', players: 2, max: 6, host: '<Ace>' }] });
    const fetch = vi.fn().mockReturnValueOnce(first).mockResolvedValueOnce(response('BLUE'));
    vi.stubGlobal('fetch', fetch);
    click('list');
    field('netServer').value = 'wss://new-relay.example';
    field('netServer').dispatchEvent(new Event('input'));
    click('list');
    const box = el('.net-rooms');
    await vi.waitFor(() => expect(box.innerHTML).toContain('BLUE'));
    expect(fetch).toHaveBeenLastCalledWith('https://new-relay.example/rooms');
    finish(response('OLDZ'));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(box.innerHTML).not.toContain('OLDZ');
    expect(box.innerHTML).toContain('&lt;Ace&gt;');
    box.querySelector('[data-code]').click();
    expect(field('netCode').value).toBe('BLUE');
    expect(field('netServer').value).toBe('wss://new-relay.example');
    expect(panel.onJoin).not.toHaveBeenCalled();
    click('join');
    expect(panel.onJoin).toHaveBeenCalledWith('wss://new-relay.example', 'Pilot', 'BLUE');
  });

  it('copies the reachable LAN address, not the loopback connection or the join draft', async () => {
    const { panel, field, click } = setup({}, { host: async () => ({ port: 8878, addresses: ['192.168.1.12'] }), stop: async () => {} });
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('navigator', { clipboard: { writeText } });
    click('host-entry'); click('start-hosting');
    await vi.waitFor(() => expect(field('netHostServer').value).toBe('ws://localhost:8878'));
    expect(field('netServer').value).toBe('ws://relay:8787');
    click('create');
    panel.update(room());
    click('copy');
    expect(writeText).toHaveBeenCalledWith('Server: ws://192.168.1.12:8878 · Room code: ABCD');
  });

  it.each([undefined, { writeText: async () => { throw new Error('denied'); } }])('offers a selected manual invitation when clipboard access fails', async (clipboard) => {
    const { panel, el, field, click } = setup();
    vi.stubGlobal('navigator', { clipboard });
    field('netServer').value = 'https://relay.example/path?discard=1';
    click('join');
    panel.update(room({ room: 'FALCON' }));
    click('copy');
    const manual = el('.net-invitation');
    await vi.waitFor(() => expect(manual.hidden).toBe(false));
    expect(manual.value).toBe('Server: wss://relay.example · Room code: FALCON');
    expect(manual.select).toHaveBeenCalledOnce();
    panel.update(room({ room: 'EAGLE' }));
    expect(manual.hidden).toBe(true);
    expect(el('.net-copy-status').textContent).toBe('');
  });

  it('renders frozen team and pilot results rather than the new round’s live standings', () => {
    const { panel, el } = setup();
    const pilot = { ...line(0, '<Rook>', 7), left: true };
    const view = room({ scores: [line(0, 'New pilot', 0)], roster: [{ slot: 0, name: 'New pilot', team: 1, pendingTeam: 0, ping: 38 }],
      lastRound: { round: 2, winner: 0, scores: [pilot], teams: [7, 4] }, settings: { ...DEFAULT_SETTINGS, mode: 'tdm' } });
    panel.update(view);
    expect(el('.net-roster').innerHTML).toContain('Red → Blue (queued)');
    expect(el('.net-round-summary').textContent).toContain('Blue won · Blue 7 / Red 4');
    expect(el('.net-round-scores').innerHTML).toContain('&lt;Rook&gt; (left)');
    panel.update({ ...view, settings: DEFAULT_SETTINGS });
    expect(el('.net-round-summary').textContent).toBe('Round 2: <Rook> won');
    panel.update({ ...view, lastRound: { ...view.lastRound!, winner: null } });
    expect(el('.net-round-summary').textContent).toContain('Draw');
    panel.update(room());
    expect(el('.net-last-round').hidden).toBe(true);
  });

  it('keeps unsent host changes across roster updates and applies them to existing room settings', () => {
    const { panel, field, click } = setup();
    const view = room({ settings: { ...DEFAULT_SETTINGS, mode: 'pvp-ground', bots: 2, weapons: 'guns' } });
    panel.onSettings = vi.fn();
    panel.update(view);
    field('netHostBalance').checked = true;
    field('netHostScore').value = '21';
    panel.update({ ...view, status: 'Updated' });
    click('apply');
    expect(panel.onSettings).toHaveBeenCalledWith({ ...view.settings, scoreLimit: 21, balanceBots: true });
    panel.update({ ...view, host: false });
    click('apply');
    expect(panel.onSettings).toHaveBeenCalledTimes(1);
  });

  it('only enables next round for a host with a terminal co-op mission and an installed callback', () => {
    const { panel, el, click } = setup();
    const terminal = room({ settings: { ...DEFAULT_SETTINGS, mode: 'coop' }, coopState: 'complete' });
    panel.update(terminal);
    expect(el('.net-next-round').hidden).toBe(true);
    panel.onNextRound = vi.fn();
    for (const v of [room(), { ...terminal, state: 'offline' as const }, { ...terminal, host: false }, { ...terminal, coopState: 'running' as const }]) {
      panel.update(v);
      expect(el('.net-next-round').hidden).toBe(true);
      click('next-round');
    }
    expect(panel.onNextRound).not.toHaveBeenCalled();
    for (const coopState of ['complete', 'failed'] as const) {
      panel.update({ ...terminal, coopState });
      expect(el('.net-next-round').hidden).toBe(false);
      click('next-round');
    }
    expect(panel.onNextRound).toHaveBeenCalledTimes(2);
  });

  it('publishes authoritative rules on connection or settings changes, then clears them on leave', () => {
    const { panel, root } = setup();
    const events: CustomEvent[] = [];
    root.addEventListener('room-rules', (event) => events.push(event as CustomEvent));
    panel.update(room());
    panel.update(room({ status: 'Ping updated' }));
    const settings = { ...DEFAULT_SETTINGS, scoreLimit: 42 };
    panel.update(room({ settings }));
    panel.update(room({ state: 'offline' }));
    expect(events.map((e) => e.detail)).toEqual([DEFAULT_SETTINGS, settings, null]);
    expect(events.every((e) => e.bubbles)).toBe(true);
  });
});
