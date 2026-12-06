import { afterEach, describe, expect, it, vi } from 'vitest';
import { WebSocket } from 'ws';
import { startRelay } from '../server/node';
import worker from '../server/cloudflare';
import type { RoomSnapshot } from '../server/room';
import { BIN_STATE, DEFAULT_SETTINGS, LIMITS, PROTOCOL_VERSION, idBaseFor, type ClientMessage, type ServerMessage } from '../src/net/protocol';
import { roomSocketUrl, roomsHttpUrl } from '../src/net/address';
import { DurableHarness, installDurableGlobals, type ShimSocket } from './helpers/durable';

interface Peer {
  messages: (string | Uint8Array)[];
  send(data: ClientMessage | Uint8Array): Promise<void>;
  close(): Promise<void>;
}
interface Adapter { connect(code: string): Promise<Peer>; list(): Promise<{ code: string; players: number }[]>; close(): Promise<void> }
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function take<T extends ServerMessage['t']>(peer: Peer, type: T, accept: (m: Extract<ServerMessage, { t: T }>) => boolean = () => true): Promise<Extract<ServerMessage, { t: T }>> {
  for (let i = 0; i < 300; i++) {
    const at = peer.messages.findIndex((raw) => typeof raw === 'string' && (() => { const m = JSON.parse(raw); return m.t === type && accept(m); })());
    if (at >= 0) return JSON.parse(peer.messages.splice(at, 1)[0] as string);
    await pause(10);
  }
  throw new Error(`No ${type} message`);
}
const hello = (name: string, create = false, v = PROTOCOL_VERSION): ClientMessage => ({ t: 'hello', v, build: 'contract', room: 'RULES', name,
  ...(create ? { create: { ...DEFAULT_SETTINGS, mode: 'tdm', maxPlayers: 4, scoreLimit: 2, timeLimit_min: 0 } } : {}) });

async function nodeAdapter(): Promise<Adapter> {
  const relay = await startRelay(0, '127.0.0.1');
  return {
    connect: async (code) => {
      const ws = new WebSocket(`ws://127.0.0.1:${relay.port}/room/${code}`), messages: Peer['messages'] = [];
      ws.on('message', (data, binary) => messages.push(binary ? new Uint8Array(data as Buffer) : data.toString()));
      await new Promise<void>((resolve, reject) => { ws.once('open', resolve); ws.once('error', reject); });
      return { messages, send: (data) => new Promise<void>((resolve, reject) => ws.send(data instanceof Uint8Array ? data : JSON.stringify(data), (error) => error ? reject(error) : resolve())),
        close: () => new Promise<void>((resolve) => { if (ws.readyState === ws.CLOSED) return resolve(); ws.once('close', () => resolve()); ws.close(); }) };
    },
    list: async () => (await (await fetch(`http://127.0.0.1:${relay.port}/rooms`)).json() as { rooms: { code: string; players: number }[] }).rooms,
    close: () => relay.close(),
  };
}
function shimPeer(h: DurableHarness, socket: ShimSocket): Peer {
  return { messages: socket.messages, send: (data) => h.send('RULES', socket, data instanceof Uint8Array ? data : JSON.stringify(data)), close: () => h.close('RULES', socket) };
}
async function durableAdapter(): Promise<Adapter> {
  installDurableGlobals(); const h = new DurableHarness();
  return { connect: async (code) => shimPeer(h, await h.connect(code)), list: () => h.list(), close: async () => {} };
}
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe.each([['Node', nodeAdapter], ['Durable Object', durableAdapter]] as const)('%s room contract', (_name, factory) => {
  it('reserves the host for the issued token after transport loss; explicit leave still closes immediately', async () => {
    const adapter = await factory();
    try {
      const a = await adapter.connect('RULES'), b = await adapter.connect('RULES');
      await a.send({ ...hello('Alpha', true), reconnect: true } as ClientMessage);
      const token = (await take(a, 'welcome')).resumeToken;
      expect(token).toBeTruthy();
      await b.send(hello('Bravo')); expect((await take(b, 'welcome')).resumeToken).toBeUndefined();
      await b.send({ t: 'died', killer: idBaseFor(0) + 1, weapon: 'game' });
      await take(a, 'score');
      await a.close();
      await take(b, 'roster', (m) => m.left === 0);
      const intruder = await adapter.connect('RULES');
      await intruder.send({ ...hello('Alpha'), resumeToken: 'invalid' } as ClientMessage);
      expect((await take(intruder, 'refused')).reason).toContain('RECONNECT');
      const resumed = await adapter.connect('RULES');
      await resumed.send({ ...hello('new name'), resumeToken: token } as ClientMessage);
      const welcome = await take(resumed, 'welcome');
      expect(welcome).toMatchObject({ slot: 0, host: 0, teams: [1, 0] });
      expect(welcome.scores).toMatchObject([{ name: 'Alpha', score: 1 }, { name: 'Bravo', deaths: 1 }]);
      await resumed.send({ t: 'leave' });
      expect((await take(b, 'closed')).reason).toContain('HOST');
      expect(await adapter.list()).toEqual([]);
    } finally { await adapter.close(); }
  });

  it('joins, lists, relays binary and chat, refuses a different version, scores victims and ends with its host', async () => {
    const adapter = await factory();
    try {
      const a = await adapter.connect('RULES'); await a.send(hello('Alpha', true));
      expect(await take(a, 'welcome')).toMatchObject({ slot: 0, host: 0, teams: [0, 0] });
      const b = await adapter.connect('RULES'); await b.send(hello('Bravo'));
      expect((await take(b, 'welcome')).roster.map((p) => p.team)).toEqual([0, 1]);
      expect(await adapter.list()).toEqual([expect.objectContaining({ code: 'RULES', players: 2 })]);
      const incompatible = await adapter.connect('RULES'); await incompatible.send(hello('Old', false, PROTOCOL_VERSION + 1));
      expect((await take(incompatible, 'refused')).reason).toContain('DIFFERENT GAME VERSION');
      const wrongData = await adapter.connect('RULES'); await wrongData.send({ ...hello('Different data'), build: 'other-data' } as ClientMessage);
      expect((await take(wrongData, 'refused')).reason).toContain('DIFFERENT GAME VERSION');
      await a.send(new Uint8Array([BIN_STATE, 0]));
      for (let i = 0; i < 100 && !b.messages.some((m) => m instanceof Uint8Array); i++) await pause(10);
      expect([...b.messages.find((m): m is Uint8Array => m instanceof Uint8Array)!]).toEqual([0, BIN_STATE, 0]);
      await a.send({ t: 'chat', text: 'Hello\u0000 team', team: false });
      expect((await take(b, 'chat')).text).toBe('Hello  team');
      await b.send({ t: 'died', killer: idBaseFor(0) + 1, weapon: 'aim120c' });
      expect((await take(a, 'score')).scores.find((s) => s.slot === 0)?.kills).toBe(1);
      await b.send({ t: 'died', killer: idBaseFor(0) + 2, weapon: 'm61a1' });
      expect((await take(a, 'match')).match).toMatchObject({ state: 'ended', winner: 0 });
      expect((await take(b, 'match')).match).toMatchObject({ state: 'ended', winner: 0 });
      await a.close(); expect((await take(b, 'closed')).reason).toContain('HOST');
      expect(await adapter.list()).toEqual([]);
    } finally { await adapter.close(); }
  });
});

describe('Durable Object lifecycle', () => {
  it('persists sortie/team transitions without writing every relay frame and migrates legacy AI/peer scores', async () => {
    installDurableGlobals(); const h = new DurableHarness();
    const a = shimPeer(h, await h.connect('RULES')), b = shimPeer(h, await h.connect('RULES'));
    await a.send(hello('Alpha', true)); await b.send(hello('Bravo'));
    await b.send({ t: 'relay', list: [{ k: 'spawn', id: idBaseFor(1) + 1, team: 1, human: true,
      name: 'Bravo', type: 'test', upgrades: { hmd: false, towed: false }, stores: [], t: 0 }] });
    h.hibernate('RULES');
    await b.send({ t: 'team', team: 0 });
    expect((await take(a, 'roster', (m) => m.roster[1]?.pendingTeam === 0)).roster[1].team).toBe(1);
    await a.send({ t: 'died', killer: idBaseFor(1) + 1, weapon: 'game' });
    await b.send({ t: 'relay', list: [{ k: 'despawn', id: idBaseFor(1) + 1 }] });
    h.hibernate('RULES');
    const c = shimPeer(h, await h.connect('RULES')); await c.send(hello('Charlie'));
    const welcome = await take(c, 'welcome');
    expect(welcome.roster[1]).toMatchObject({ team: 1, pendingTeam: 0 });
    expect(welcome.teams).toEqual([0, 1]);
    const { ctx } = h.room('RULES'), legacy = (await ctx.storage.get<RoomSnapshot>('room'))!;
    delete legacy.teamScore; delete legacy.departed;
    legacy.aiKills = [2, 4]; legacy.peers[1].team = 1;
    await ctx.storage.put('room', legacy);
    h.hibernate('RULES');
    const d = shimPeer(h, await h.connect('RULES')); await d.send(hello('Delta'));
    expect((await take(d, 'welcome')).teams).toEqual([2, 5]);
  });

  it('wakes on the original grace deadline across hibernation and never grants another grace window', async () => {
    installDurableGlobals(); const h = new DurableHarness();
    let now = 3_000_000; vi.spyOn(Date, 'now').mockImplementation(() => now);
    const a = shimPeer(h, await h.connect('RULES')), b = shimPeer(h, await h.connect('RULES'));
    await a.send({ ...hello('Alpha', true), reconnect: true } as ClientMessage);
    const token = (await take(a, 'welcome')).resumeToken;
    await b.send(hello('Bravo'));
    now += 10_000; await a.close();
    const { ctx } = h.room('RULES');
    expect(ctx.alarmAt).toBe(now + 15000);
    h.hibernate('RULES');
    now += 14999; await h.room('RULES').relay.alarm();
    expect(ctx.data.has('room')).toBe(true);
    h.hibernate('RULES');
    now += 1; await h.room('RULES').relay.alarm();
    expect((await take(b, 'closed')).reason).toContain('HOST');
    expect(ctx.data.has('room')).toBe(false);
    expect(await h.list()).toEqual([]);
    const late = shimPeer(h, await h.connect('RULES')); await late.send({ ...hello('Alpha'), resumeToken: token } as ClientMessage);
    expect((await take(late, 'refused')).reason).toContain('NO SUCH ROOM');
  });

  it('can resume a hibernated room when the host socket vanished without a close callback', async () => {
    installDurableGlobals(); const h = new DurableHarness();
    let now = 4_000_000; vi.spyOn(Date, 'now').mockImplementation(() => now);
    const hostSocket = await h.connect('RULES'), host = shimPeer(h, hostSocket), guest = shimPeer(h, await h.connect('RULES'));
    await host.send({ ...hello('Host', true), reconnect: true } as ClientMessage);
    const token = (await take(host, 'welcome')).resumeToken;
    await guest.send(hello('Guest'));
    await guest.send({ t: 'died', killer: idBaseFor(0) + 1, weapon: 'game' });
    hostSocket.close(); h.hibernate('RULES');
    await guest.send({ t: 'ping', c: 1 });
    const saved = await h.room('RULES').ctx.storage.get<RoomSnapshot>('room');
    expect(saved?.suspended).toMatchObject({ until: 15000, peer: { slot: 0, name: 'Host', kills: 1 } });
    now += 14999; h.hibernate('RULES');
    const resumed = shimPeer(h, await h.connect('RULES'));
    await resumed.send({ ...hello('Host'), resumeToken: token } as ClientMessage);
    expect(await take(resumed, 'welcome')).toMatchObject({ slot: 0, host: 0, teams: [1, 0] });
    expect((await h.room('RULES').ctx.storage.get<RoomSnapshot>('room'))?.suspended).toBeUndefined();
  });

  it('restores seats, scores, room time and chat/rate limits after hibernation, without storing every state frame', async () => {
    installDurableGlobals(); const h = new DurableHarness();
    let now = 1_000_000; vi.spyOn(Date, 'now').mockImplementation(() => now);
    const sa = await h.connect('RULES'), sb = await h.connect('RULES'), a = shimPeer(h, sa), b = shimPeer(h, sb);
    await a.send(hello('Alpha', true)); await b.send(hello('Bravo'));
    await b.send({ t: 'died', killer: idBaseFor(0) + 1, weapon: 'aim120c' });
    await a.send({ t: 'chat', text: 'first', team: false }); await take(b, 'chat');
    await a.send({ t: 'ping', c: 100 }); const before = await take(a, 'pong');
    h.hibernate('RULES');
    await a.send({ t: 'chat', text: 'too soon', team: false });
    expect(b.messages.some((m) => typeof m === 'string' && JSON.parse(m).t === 'chat')).toBe(false);
    now += 10000;
    await a.send({ t: 'ping', c: 101 }); expect((await take(a, 'pong')).s - before.s).toBe(10000);
    const c = shimPeer(h, await h.connect('RULES')); await c.send(hello('Charlie'));
    const welcome = await take(c, 'welcome');
    expect(welcome.slot).toBe(2); expect(welcome.host).toBe(0); expect(welcome.scores[0].kills).toBe(1); expect(welcome.teams).toEqual([1, 0]);
    const writes = h.room('RULES').ctx.writes;
    now += 1000;
    for (let i = 0; i < 195; i++) await a.send(new Uint8Array([BIN_STATE, 0]));
    h.hibernate('RULES');
    for (let i = 0; i < 20; i++) await a.send(new Uint8Array([BIN_STATE, 0]));
    expect(b.messages.filter((m) => m instanceof Uint8Array)).toHaveLength(LIMITS.messagesPerSecond);
    expect(h.room('RULES').ctx.writes).toBe(writes);
    await a.close(); expect((await take(b, 'closed')).reason).toContain('HOST');
  });

  it('alarms expire unjoined sockets and the room time limit; the next round survives another restart', async () => {
    installDurableGlobals(); const h = new DurableHarness();
    let now = 2_000_000; vi.spyOn(Date, 'now').mockImplementation(() => now);
    const sa = await h.connect('RULES'), a = shimPeer(h, sa), pending = await h.connect('RULES');
    await a.send({ ...hello('Alpha', true), create: { ...DEFAULT_SETTINGS, timeLimit_min: 0.01 } } as ClientMessage);
    now += 11000; h.hibernate('RULES'); await h.room('RULES').relay.alarm();
    expect(pending.readyState).toBe(3); expect((await take(a, 'match')).match.state).toBe('ended');
    now += 16000; h.hibernate('RULES'); await h.room('RULES').relay.alarm();
    expect((await take(a, 'match')).match).toMatchObject({ state: 'running', round: 2 });
  });

  it('routes only room upgrades and directory reads; hello must match the route and oversized frames close', async () => {
    installDurableGlobals(); const h = new DurableHarness();
    expect((await worker.fetch(new Request('https://relay.test/room/RULES'), h.env)).status).toBe(426);
    expect((await worker.fetch(new Request('https://relay.test/private/models'), h.env)).status).toBe(404);
    expect((await worker.fetch(new Request('https://relay.test/rooms', { method: 'POST' }), h.env)).status).toBe(405);
    const wrong = await h.connect('RULES'); await h.send('RULES', wrong, JSON.stringify({ ...hello('Wrong', true), room: 'OTHER' }));
    expect(wrong.code).toBe(1008);
    const big = await h.connect('RULES'); await h.send('RULES', big, '中'.repeat(LIMITS.messageBytes / 2)); expect(big.code).toBe(1009);
    expect(roomSocketUrl('wss://relay.example.workers.dev', 'RULES')).toBe('wss://relay.example.workers.dev/room/RULES');
    expect(roomsHttpUrl('192.168.1.5')).toBe('http://192.168.1.5:8787/rooms');
  });
});
