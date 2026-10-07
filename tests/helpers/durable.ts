/** Hibernation shim: sockets and durable storage survive a fresh RoomRelay instance, JS memory does not. */
import { vi } from 'vitest';
import type { DurableObjectState } from '@cloudflare/workers-types';
import worker, { RoomRelay, RoomDirectory, type Env } from '../../server/cloudflare';

export class ShimSocket {
  readyState = 1;
  readonly messages: (string | Uint8Array)[] = [];
  attachment: unknown = null;
  code: number | undefined;
  reason = '';
  send(data: string | Uint8Array): void { this.messages.push(typeof data === 'string' ? data : data.slice()); }
  close(code?: number, reason = ''): void { this.readyState = 3; this.code = code; this.reason = reason; }
  serializeAttachment(value: unknown): void { this.attachment = structuredClone(value); }
  deserializeAttachment(): unknown { return structuredClone(this.attachment); }
}
export class ShimContext {
  readonly sockets: ShimSocket[] = [];
  readonly data = new Map<string, unknown>();
  writes = 0;
  alarmAt: number | null = null;
  readonly storage = {
    get: async <T>(key: string): Promise<T | undefined> => structuredClone(this.data.get(key)) as T | undefined,
    put: async (key: string, value: unknown) => { this.writes++; this.data.set(key, structuredClone(value)); },
    delete: async (key: string) => { this.writes++; return this.data.delete(key); },
    list: async <T>(options: { prefix?: string; limit?: number } = {}): Promise<Map<string, T>> => new Map([...this.data].filter(([k]) => k.startsWith(options.prefix ?? '')).slice(0, options.limit).map(([k, v]) => [k, structuredClone(v) as T])),
    getAlarm: async () => this.alarmAt,
    setAlarm: async (at: number) => { this.alarmAt = at; this.writes++; },
    deleteAlarm: async () => { this.alarmAt = null; },
  };
  getWebSockets(): ShimSocket[] { return this.sockets.filter((s) => s.readyState === 1); }
  acceptWebSocket(socket: ShimSocket): void { this.sockets.push(socket); }
  blockConcurrencyWhile<T>(fn: () => Promise<T>): Promise<T> { return fn(); }
  asState(): DurableObjectState { return this as unknown as DurableObjectState; }
}

export function installDurableGlobals(): void {
  const NativeResponse = Response;
  vi.stubGlobal('WebSocketPair', class { 0 = new ShimSocket(); 1 = new ShimSocket(); });
  vi.stubGlobal('Response', class extends NativeResponse {
    webSocket?: ShimSocket;
    constructor(body?: BodyInit | null, options?: ResponseInit & { webSocket?: ShimSocket }) {
      super(body, options?.status === 101 ? { ...options, status: 200 } : options);
      if (options?.status === 101) Object.defineProperty(this, 'status', { value: 101 });
      this.webSocket = options?.webSocket;
    }
  });
}

export class DurableHarness {
  readonly rooms = new Map<string, { ctx: ShimContext; relay: RoomRelay }>();
  readonly directoryContext = new ShimContext();
  readonly directory = new RoomDirectory(this.directoryContext.asState());
  readonly env: Env;
  constructor() {
    this.env = {
      ROOMS: { idFromName: (name: string) => name, get: (code: string) => ({ fetch: (url: string, init?: RequestInit) => this.room(code).relay.fetch(new Request(url, init)) }) },
      DIRECTORY: { idFromName: (name: string) => name, get: () => ({ fetch: (url: string, init?: RequestInit) => this.directory.fetch(new Request(url, init)) }) },
    } as unknown as Env;
  }
  room(code: string) {
    let room = this.rooms.get(code);
    if (!room) {
      const ctx = new ShimContext(); room = { ctx, relay: new RoomRelay(ctx.asState(), this.env) }; this.rooms.set(code, room);
    }
    return room;
  }
  async connect(code: string): Promise<ShimSocket> {
    const response = await worker.fetch(new Request(`https://relay.test/room/${code}`, { headers: { Upgrade: 'websocket' } }), this.env);
    if (response.status !== 101) throw new Error(`Upgrade failed ${response.status}`);
    return this.room(code).ctx.sockets.at(-1)!;
  }
  async send(code: string, socket: ShimSocket, data: string | Uint8Array): Promise<void> {
    await this.room(code).relay.webSocketMessage(socket as never, typeof data === 'string' ? data : data.slice().buffer as ArrayBuffer);
  }
  async close(code: string, socket: ShimSocket): Promise<void> { await this.room(code).relay.webSocketClose(socket as never); }
  hibernate(code: string): void {
    const room = this.room(code);
    room.relay = new RoomRelay(room.ctx.asState(), this.env);
  }
  async list(): Promise<{ code: string; players: number }[]> {
    const response = await worker.fetch(new Request('https://relay.test/rooms'), this.env);
    return (await response.json() as { rooms: { code: string; players: number }[] }).rooms;
  }
}
