/** Internet adapter. Only the relay is deployed: no aircraft data, models, game assets or simulation. */
import type { DurableObjectState, DurableObjectNamespace, WebSocket as WorkerSocket } from '@cloudflare/workers-types';
import { Connection, Hub, Room, messageBytes, type PeerBudget, type RoomSnapshot, type Socket } from './room';
import { LIMITS, MAX_PLAYERS, validRoomCode } from '../src/net/protocol';

export interface Env { ROOMS: DurableObjectNamespace; DIRECTORY: DurableObjectNamespace }
declare const WebSocketPair: { new(): { 0: WorkerSocket; 1: WorkerSocket } };
interface Attachment { code: string; connectedAt: number; slot?: number; budget?: PeerBudget }
interface Bound { connection: Connection; socket: Socket; attachment: Attachment }
interface DirectoryEntry { code: string; mode: string; players: number; max: number; host: string; expires: number }
const STATEFUL = new Set(['hello', 'leave', 'died', 'aiLost', 'groundLost', 'settings', 'team']);
const HELLO_TIMEOUT_MS = 10000, DIRECTORY_LEASE_MS = 90000, DIRECTORY_REFRESH_MS = 60000;

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
    if (request.method !== 'GET') return new Response('Method not allowed', { status: 405, headers: cors });
    if (url.pathname === '/rooms') {
      const response = await env.DIRECTORY.get(env.DIRECTORY.idFromName('rooms')).fetch('https://directory/rooms');
      return new Response(await response.text(), { status: response.status, headers: { ...cors, 'Content-Type': 'application/json' } });
    }
    const code = /^\/room\/([A-Z2-9]{4,6})\/?$/.exec(url.pathname)?.[1];
    if (!code) return new Response('Jet flight simulator relay. WebSocket: /room/<CODE>; directory: /rooms', { status: url.pathname === '/' ? 200 : 404, headers: cors });
    if (request.headers.get('Upgrade')?.toLowerCase() !== 'websocket') return new Response('WebSocket upgrade required', { status: 426, headers: cors });
    // idFromName isolates each room. The first hello must also name this exact code.
    return await env.ROOMS.get(env.ROOMS.idFromName(code)).fetch(request.url, { headers: Object.fromEntries(request.headers) }) as unknown as Response;
  },
};
const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'GET, OPTIONS' };

/** Uses acceptWebSocket + event methods (no ws.accept/listeners or interval keeping the object awake). */
export class RoomRelay {
  private readonly hub = new Hub();
  private readonly connections = new Map<WorkerSocket, Bound>();
  private readonly ready: Promise<void>;
  private lastTick = -1;
  private directoryAt = 0;
  private directoryKey = '';
  private code = '';

  constructor(private readonly ctx: DurableObjectState, private readonly env: Env) {
    this.ready = ctx.blockConcurrencyWhile(async () => {
      const saved = await ctx.storage.get<RoomSnapshot>('room');
      const sockets = new Map<number, Socket>();
      for (const ws of ctx.getWebSockets()) {
        const attachment = ws.deserializeAttachment() as Attachment | null;
        if (!attachment || !validRoomCode(attachment.code)) { ws.close(1008, 'NO ROOM'); continue; }
        this.code = attachment.code;
        const socket = this.wrap(ws), connection = this.hub.connect(socket);
        this.connections.set(ws, { socket, connection, attachment });
        if (attachment.slot !== undefined) sockets.set(attachment.slot, socket);
      }
      if (!saved) return;
      this.code = saved.code;
      const room = Room.restore(saved, sockets, this.hub.clock);
      this.hub.adopt(room);
      for (const { connection, attachment } of this.connections.values()) if (!room.closed && attachment.slot !== undefined && room.peers[attachment.slot]) connection.restore(room, attachment.slot, attachment.budget);
      if (room.closed || saved.peers.some((p) => !sockets.has(p.slot))) await this.checkpoint();
    });
  }

  async fetch(request: Request): Promise<Response> {
    await this.ready;
    const code = /^\/room\/([A-Z2-9]{4,6})\/?$/.exec(new URL(request.url).pathname)?.[1];
    if (request.method !== 'GET' || !code || request.headers.get('Upgrade')?.toLowerCase() !== 'websocket') return new Response('WebSocket upgrade required', { status: 426 });
    if (this.code && this.code !== code) return new Response('Wrong room', { status: 400 });
    if (this.connections.size >= MAX_PLAYERS + 4) return new Response('Room connection limit', { status: 429 });
    this.code = code;
    const pair = new WebSocketPair(), client = pair[0], ws = pair[1];
    this.ctx.acceptWebSocket(ws);
    const socket = this.wrap(ws), attachment: Attachment = { code, connectedAt: Date.now() };
    ws.serializeAttachment(attachment);
    this.connections.set(ws, { socket, connection: this.hub.connect(socket), attachment });
    await this.ensureAlarm();
    // Workers adds webSocket to ResponseInit; the rest of the game also compiles against browser DOM types.
    return new Response(null, { status: 101, webSocket: client } as ResponseInit);
  }

  async webSocketMessage(ws: WorkerSocket, message: string | ArrayBuffer): Promise<void> {
    await this.ready;
    const bound = this.connections.get(ws);
    if (!bound) return;
    const data = typeof message === 'string' ? message : new Uint8Array(message);
    if (messageBytes(data) > LIMITS.messageBytes) { await this.drop(ws, 1009, 'MESSAGE TOO LARGE'); return; }
    let type = '';
    if (typeof data === 'string') {
      try {
        const m = JSON.parse(data) as { t?: string; room?: string } | null;
        type = typeof m?.t === 'string' ? m.t : '';
        if (!bound.connection.identity && (type !== 'hello' || m?.room !== bound.attachment.code)) { await this.drop(ws, 1008, 'WRONG ROOM HELLO'); return; }
      } catch { if (!bound.connection.identity) await this.drop(ws, 1008, 'INVALID HELLO'); return; }
    } else if (!bound.connection.identity) { await this.drop(ws, 1008, 'HELLO REQUIRED'); return; }
    const sortieBefore = bound.connection.sortieRevision;
    bound.connection.message(data);
    const id = bound.connection.identity;
    if (id) {
      bound.attachment.slot = id.slot;
      bound.attachment.budget = bound.connection.budget ?? undefined;
      // Connection-local rate/chat limits survive hibernation without a storage write per state frame.
      ws.serializeAttachment(bound.attachment);
    }
    const ticked = this.tick();
    if (STATEFUL.has(type) || sortieBefore !== bound.connection.sortieRevision || ticked) await this.checkpoint();
  }

  async webSocketClose(ws: WorkerSocket): Promise<void> { await this.ready; await this.drop(ws, 1000, ''); }
  async webSocketError(ws: WorkerSocket): Promise<void> { await this.ready; await this.drop(ws, 1011, 'SOCKET ERROR'); }

  async alarm(): Promise<void> {
    await this.ready;
    for (const [ws, bound] of this.connections) if (!bound.connection.identity && Date.now() - bound.attachment.connectedAt >= HELLO_TIMEOUT_MS) {
      this.connections.delete(ws); ws.close(1008, 'HELLO TIMEOUT');
    }
    this.hub.tick();
    await this.checkpoint();
  }

  private wrap(ws: WorkerSocket): Socket {
    return { send: (data) => { if (ws.readyState === 1) ws.send(data as string | Uint8Array<ArrayBuffer>); }, close: (code, reason) => ws.close(code, reason) };
  }
  private async drop(ws: WorkerSocket, code: number, reason: string): Promise<void> {
    const bound = this.connections.get(ws);
    if (!bound) return;
    this.connections.delete(ws); bound.connection.close(code === 1008 || code === 1009);
    try { ws.close(code, reason); } catch { /* already closed by the peer */ }
    await this.checkpoint();
  }
  private tick(): boolean {
    const second = Math.floor(Date.now() / 1000);
    if (this.lastTick === second) return false;
    this.lastTick = second;
    const before = this.hub.rooms.get(this.code)?.match;
    this.hub.tick();
    return before !== this.hub.rooms.get(this.code)?.match;
  }
  private async checkpoint(): Promise<void> {
    const room = this.hub.rooms.get(this.code);
    if (room) await this.ctx.storage.put('room', room.snapshot()); else await this.ctx.storage.delete('room');
    await this.updateDirectory();
    await this.ensureAlarm();
  }
  private async updateDirectory(): Promise<void> {
    const info = this.hub.list()[0], key = JSON.stringify(info ?? null), now = Date.now();
    if (key === this.directoryKey && now - this.directoryAt < DIRECTORY_REFRESH_MS) return;
    this.directoryKey = key; this.directoryAt = now;
    if (!this.code) return;
    await this.env.DIRECTORY.get(this.env.DIRECTORY.idFromName('rooms')).fetch('https://directory/rooms', {
      method: info ? 'POST' : 'DELETE', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(info ? { ...info, expires: now + DIRECTORY_LEASE_MS } : { code: this.code }),
    });
  }
  private async ensureAlarm(): Promise<void> {
    const room = this.hub.rooms.get(this.code);
    for (const [ws, bound] of this.connections) if (!bound.connection.identity && ws.readyState >= 2) this.connections.delete(ws);
    if (!room && !this.connections.size) { await this.ctx.storage.deleteAlarm(); return; }
    let at = Date.now() + DIRECTORY_REFRESH_MS;
    for (const { attachment, connection } of this.connections.values()) if (!connection.identity) at = Math.min(at, attachment.connectedAt + HELLO_TIMEOUT_MS);
    if (room) {
      const roundEnd_s = room.match.state === 'ended' ? room.match.restartAt : room.settings.mode === 'coop' ? null : room.match.endsAt;
      const deadline_ms = room.hostGraceUntil ?? (roundEnd_s === null ? Infinity : roundEnd_s * 1000);
      at = Math.min(at, Date.now() + deadline_ms - room.now());
    }
    at = Math.max(Date.now() + 100, at);
    const previous = await this.ctx.storage.getAlarm();
    if (previous === null || previous <= Date.now() || at < previous) await this.ctx.storage.setAlarm(at);
  }
}

/** Private directory binding: public Worker routes only GET /rooms here. Entries expire after a host stops refreshing. */
export class RoomDirectory {
  constructor(private readonly ctx: DurableObjectState) {}
  async fetch(request: Request): Promise<Response> {
    const entries = await this.ctx.storage.list<DirectoryEntry>({ prefix: 'room:', limit: 256 }), now = Date.now();
    for (const [key, entry] of entries) if (entry.expires <= now) { await this.ctx.storage.delete(key); entries.delete(key); }
    if (request.method === 'GET') return Response.json({ rooms: [...entries.values()].map(({ expires: _expires, ...entry }) => entry) });
    if (request.method !== 'POST' && request.method !== 'DELETE') return new Response('Method not allowed', { status: 405 });
    const entry = await request.json() as DirectoryEntry;
    if (!validRoomCode(entry.code)) return new Response('Invalid code', { status: 400 });
    const key = `room:${entry.code}`;
    if (request.method === 'DELETE') await this.ctx.storage.delete(key);
    else if (entries.has(key) || entries.size < 256) await this.ctx.storage.put(key, entry);
    return new Response(null, { status: 204 });
  }
}
