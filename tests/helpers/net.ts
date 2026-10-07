/**
 * Multiplayer in one process: the relay's rooms (server/room.ts) over in-memory sockets with a manual clock and a
 * one-way latency, and players — each a Battlespace with its own NetSession — stepped in frames as the game does.
 */
import { Hub } from '../../server/room';
import { Aircraft } from '../../src/sim/Aircraft';
import { Battlespace, type AircraftEntity } from '../../src/sim/combat/Battlespace';
import { neutralCommand, type PilotCommand } from '../../src/sim/control';
import { trimLevel } from '../../src/sim/trim';
import { defaultWorld, type World } from '../../src/sim/World';
import { NetSession } from '../../src/net/NetSession';
import type { Transport } from '../../src/net/transport';
import type { RoomSettings } from '../../src/net/protocol';
import { catalog, DT } from './combat';
import { loadAircraftData } from './load';

export class Loopback {
  /** ms */
  now = 1000;
  /** one way, ms */
  latency = 25;
  jitter = 0;
  /** drop binary frames from a slot (a network gap) */
  dropFrom = new Set<number>();
  readonly hub = new Hub(() => this.now);
  private queue: { at: number; seq: number; run: () => void }[] = [];
  private seq = 0;
  private random = 1;

  private later(run: () => void, after = -Infinity): number {
    this.random = (this.random * 16807) % 2147483647;
    const at = Math.max(after, this.now + this.latency + this.jitter * (this.random / 2147483647));
    this.queue.push({ at, seq: this.seq++, run });
    return at;
  }

  connect(): Transport {
    let open = true;
    // TCP/WebSocket preserves each direction's message order even when the transport jitters.
    let up = -Infinity, down = -Infinity;
    const client: Transport = {
      get ready() { return open; },
      send: (data) => {
        if (!open) return;
        const copy = typeof data === 'string' ? data : data.slice();
        // a slot's frames dropped: the relay prepends the slot to what it passes on
        up = this.later(() => connection.message(copy), up);
      },
      close: () => { if (open) { open = false; up = this.later(() => connection.close(), up); } },
      onopen: null, onmessage: null, onclose: null,
    };
    const connection = this.hub.connect({
      send: (data) => {
        if (typeof data !== 'string' && this.dropFrom.has(data[0])) return;
        const copy = typeof data === 'string' ? data : data.slice();
        down = this.later(() => { if (open) client.onmessage?.(copy); }, down);
      },
      close: (_code, reason) => { down = this.later(() => { if (open) { open = false; client.onclose?.(reason ?? 'CLOSED'); } }, down); },
    });
    return client;
  }

  /** deliver everything due by now (in order of arrival) */
  deliver(): void {
    for (;;) {
      const due = this.queue.filter((q) => q.at <= this.now).sort((a, b) => a.at - b.at || a.seq - b.seq);
      if (!due.length) return;
      this.queue = this.queue.filter((q) => !due.includes(q));
      for (const q of due) q.run();
    }
  }
}

export interface Player { battle: Battlespace; world: World; session: NetSession; jet: AircraftEntity | null; cmd: PilotCommand }

export function player(loop: Loopback): Player {
  const battle = new Battlespace(), world = defaultWorld();
  const session = new NetSession(loop.connect(), {
    battle, catalog, world, now: () => loop.now, build: 'test',
    aircraft: (id) => { try { return loadAircraftData(id); } catch { return undefined; } },
  });
  return { battle, world, session, jet: null, cmd: neutralCommand() };
}

/** join (or create) and wait for the welcome */
export async function join(loop: Loopback, p: Player, name: string, room: string, create?: Partial<RoomSettings>): Promise<void> {
  const joined = p.session.join(name, room, create as RoomSettings | undefined);
  for (let i = 0; i < 20; i++) { loop.now += 10; loop.deliver(); }
  await joined;
}

/** the player's jet, trimmed level, flown by a fixed command (or `controller`) */
export function fly(p: Player, type: string, n: number, e: number, heading: number, alt = 3000, V = 220): AircraftEntity {
  const ac = new Aircraft(loadAircraftData(type), p.world);
  ac.loadStores(undefined, catalog);
  const tr = trimLevel(ac, { alt, V, north: n, east: e, heading });
  ac.spawn({ pos: [n, e, -alt], V, heading, alpha: tr.alpha, power: tr.power, u: tr.u });
  p.cmd = { ...neutralCommand(), throttle: tr.lever };
  const jet = p.battle.add(ac, p.session.team, `${type} ${p.session.slot}`, { command: () => p.cmd }, { human: true });
  p.battle.player = jet;
  p.session.attachPlayer(jet, jet.name);
  p.jet = jet;
  return jet;
}

/** game frames of 1/60 s: the relay delivers, each session keeps its clock, each battle steps four physics steps */
export function frames(loop: Loopback, players: Player[], seconds: number, each?: () => void): void {
  const n = Math.round(seconds * 60);
  for (let i = 0; i < n; i++) {
    loop.now += 1000 / 60;
    loop.deliver();
    for (const p of players) p.session.frame();
    for (const p of players) for (let k = 0; k < 4; k++) { p.battle.step(DT); each?.(); }
  }
}

/** the same aircraft as another machine sees it */
export const seen = (p: Player, id: number) => p.battle.aircraft.find((e) => e.id === id) ?? null;
