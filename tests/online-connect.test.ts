import { afterEach, expect, it, vi } from 'vitest';
import { Online } from '../src/app/Online';
import { DEFAULT_SETTINGS, idBaseFor, type ClientMessage, type ServerMessage } from '../src/net/protocol';
import { Aircraft } from '../src/sim/Aircraft';
import { defaultWorld } from '../src/sim/World';
import { Battlespace } from '../src/sim/combat/Battlespace';
import type { SpawnChoice } from '../src/ui/Menu';
import { loadAircraftData, loadWeapons } from './helpers/load';

vi.mock('../src/ui/NetPanel', () => ({ NetPanel: class { update = vi.fn(); }, escapeHtml: (s: string) => s }));
vi.mock('../src/ui/Scoreboard', () => ({ Scoreboard: class { visible = false; update = vi.fn(); } }));
vi.mock('../src/ui/ChatBox', () => ({ ChatBox: class { close = vi.fn(); update = vi.fn(); } }));

class Socket {
  static OPEN = 1;
  static last: Socket;
  readyState = Socket.OPEN;
  sent: ClientMessage[] = [];
  close = vi.fn(() => { this.readyState = 3; });
  onopen?: () => void;
  onmessage?: (e: { data: string }) => void;
  onclose?: (e: { reason: string; code: number }) => void;
  constructor() { Socket.last = this; }
  send(data: string) { this.sent.push(JSON.parse(data)); }
  receive(message: ServerMessage) { this.onmessage?.({ data: JSON.stringify(message) }); }
  welcome(slot = 0, token?: string) {
    this.receive({ t: 'welcome', slot, host: 0, room: 'ROOM', resumeToken: token, now: 22_000,
      roster: [], teams: [0, 0], scores: [], settings: { ...DEFAULT_SETTINGS, mode: 'coop' },
      match: { round: 2, state: 'running', endsAt: null, winner: null, restartAt: null, lastRound: { round: 1, winner: 0, teams: [1, 0], scores: [] } } });
  }
}

const data = loadAircraftData('f16c'), weapons = loadWeapons();
const choice: SpawnChoice = { id: data.id, start: 'air', alt: 1000, speedKmh: 750, heading: 90, opponents: { type: 'same', count: 0, behaviour: 'combat' } };
function setup() {
  vi.stubGlobal('WebSocket', Socket);
  vi.stubGlobal('document', { createElement: () => ({}) });
  const el = { appendChild: vi.fn() } as unknown as HTMLElement;
  const battle = new Battlespace(), world = defaultWorld();
  const solo = battle.add(new Aircraft(data, world), 0, 'Solo', null);
  battle.player = solo;
  const host = { build: 'test', battle, world, aircraft: [data], weapons, resetBattle: vi.fn(() => battle.clear()),
    joined: vi.fn(), ended: vi.fn(), roomWeather: vi.fn(), nextCoopRound: vi.fn(), notify: vi.fn(), weather: () => DEFAULT_SETTINGS.weather };
  const online = new Online(el, el, host);
  const connect = (server = 'one', room = 'ROOM') => online['connect'](server, 'Pilot', room);
  const intact = () => {
    expect(online.session).toBeNull();
    expect(host.resetBattle).not.toHaveBeenCalled();
    expect(host.ended).not.toHaveBeenCalled();
    expect(host.roomWeather).not.toHaveBeenCalled();
    expect(battle.player).toBe(solo);
    expect(battle.aircraft).toEqual([solo]);
    expect(battle.observer).toBeNull();
    expect(battle.knownHostiles.size).toBe(0);
  };
  return { battle, host, online, connect, intact };
}
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

it('preserves the solo sortie on a synchronous socket error and an asynchronous room refusal, then hands off on welcome', async () => {
  const { battle, host, online, connect, intact } = setup();
  vi.stubGlobal('WebSocket', class { constructor() { throw new Error('Socket blocked'); } });
  await connect();
  intact();
  vi.stubGlobal('WebSocket', Socket);
  const refused = connect();
  intact();
  online.frame(true);
  expect(online.panel.update).toHaveBeenLastCalledWith(expect.objectContaining({ state: 'connecting' }));
  const socket = Socket.last;
  socket.receive({ t: 'refused', reason: 'NO SUCH ROOM' });
  await refused;
  expect(socket.close).toHaveBeenCalled();
  socket.welcome();
  intact();
  const retry = connect();
  Socket.last.welcome(1);
  await retry;
  expect(host.resetBattle).toHaveBeenCalledTimes(1);
  expect(host.joined).toHaveBeenCalledOnce();
  expect(battle.aircraft).toHaveLength(0);
  expect(battle.idBase).toBe(idBaseFor(1));
  expect(battle.netTime).toBeCloseTo(22, 1);
  expect(battle.observer).toBe(online.session);
  expect(battle.claims).toBe(online.session);
  expect(battle.worldAuthority).toBe(false);
  expect(battle.ground.mode).toBe('replica');
  expect(battle.ground.allocateBomb).toBeTypeOf('function');
});

it('rejects failures sending hello on open and world messages received before welcome', async () => {
  const { connect, intact } = setup();
  vi.stubGlobal('WebSocket', class extends Socket {
    override readyState = 0;
    override send() { throw new Error('Socket blocked'); }
  });
  const pending = connect();
  Socket.last.readyState = Socket.OPEN; Socket.last.onopen?.();
  await pending; intact();
  vi.stubGlobal('WebSocket', Socket);
  const retry = connect();
  Socket.last.receive({ t: 'settings', settings: DEFAULT_SETTINGS });
  await retry; intact();
  expect(Socket.last.close).toHaveBeenCalledOnce();
});

it('times out a silent socket, ignores its late welcome, and accepts a fresh attempt', async () => {
  vi.useFakeTimers();
  const { connect, intact, online } = setup();
  const pending = connect(), stale = Socket.last;
  await vi.advanceTimersByTimeAsync(10_000);
  await pending;
  stale.welcome();
  intact();
  expect(stale.close).toHaveBeenCalled();
  const retry = connect();
  Socket.last.welcome();
  await retry;
  expect(online.open).toBe(true);
});

it('resumes only a dropped host on the same relay and room; leaving or grace expiry discards the token', async () => {
  vi.useFakeTimers();
  const { connect, online } = setup();
  const first = connect(); Socket.last.welcome(0, 'test-ticket'); await first;
  const drop = () => Socket.last.onclose?.({ reason: 'CONNECTION LOST', code: 1006 });
  drop();
  for (const [server, room] of [['two', 'ROOM'], ['one', 'ELSE']]) {
    const other = connect(server, room);
    expect(Socket.last.sent[0]).not.toHaveProperty('resumeToken');
    Socket.last.receive({ t: 'refused', reason: 'NO SUCH ROOM' }); await other;
  }
  const resume = connect();
  expect(Socket.last.sent[0]).toMatchObject({ t: 'hello', resumeToken: 'test-ticket' });
  Socket.last.welcome(0, 'renewed-test-ticket'); await resume;
  online.leave('LEFT');
  const fresh = connect();
  expect(Socket.last.sent[0]).not.toHaveProperty('resumeToken');
  Socket.last.welcome(0, 'fresh-test-ticket'); await fresh;
  drop();
  await vi.advanceTimersByTimeAsync(15_001);
  const late = connect();
  expect(Socket.last.sent[0]).not.toHaveProperty('resumeToken');
  Socket.last.receive({ t: 'refused', reason: 'NO SUCH ROOM' }); await late;
});

it('allows a surviving airborne co-op host to start the next round only after the mission ends', async () => {
  const { battle, connect, online, host } = setup();
  const joined = connect(); Socket.last.welcome(); await joined;
  const s = online.session!, ac = new Aircraft(data, host.world);
  ac.spawn({ pos: [0, 0, -1000], V: 220, heading: 0 });
  s.attachPlayer(battle.add(ac, 0, 'Pilot', null), 'Pilot');
  expect(() => online.check(choice, { nextRound: true })).toThrow(/stopped on the ground/);
  battle.scenario.state = 'complete';
  expect(() => online.check(choice)).not.toThrow();
  online.scoreboard.visible = true; online.frame(true, true);
  expect(online.scoreboard.visible).toBe(false);
  expect(online.panel.update).toHaveBeenCalledWith(expect.objectContaining({ lastRound: s.match.lastRound, coopState: 'complete' }));
  online.panel.onNextRound?.(); expect(host.nextCoopRound).toHaveBeenCalledOnce();
  s.host = 1;
  expect(() => online.check(choice)).toThrow(/stopped on the ground/);
  s.host = 0; s.settings = DEFAULT_SETTINGS;
  expect(() => online.check(choice, { nextRound: true })).toThrow(/stopped on the ground/);
});

it('ignores the old respawn delay only for the host explicitly starting a finished co-op mission again', async () => {
  const { battle, connect, online, host } = setup();
  const joined = connect(); Socket.last.welcome(); await joined;
  const s = online.session!, ac = new Aircraft(data, host.world);
  s.attachPlayer(battle.add(ac, 0, 'Pilot', null), 'Pilot');
  ac.crashed = true;
  online.frame(true);
  expect(online.respawnIn()).toBeGreaterThan(0);
  expect(() => online.check(choice, { nextRound: true })).toThrow(/Respawn in/);
  battle.scenario.state = 'failed';
  expect(() => online.check(choice)).toThrow(/Respawn in/);
  expect(() => online.check(choice, { nextRound: true })).not.toThrow();
  s.host = 1;
  expect(() => online.check(choice, { nextRound: true })).toThrow(/Respawn in/);
});
