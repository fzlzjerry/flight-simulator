/**
 * The relay's rooms. Pure logic over injected sockets and an injected clock, so the same code runs in the Node server
 * (server/node.ts, LAN), in a Cloudflare Durable Object (internet) and in the tests (an in-memory loopback).
 *
 * A room relays the players' messages to each other and keeps what no single player should: who is in it (slots 0–7,
 * the host is the creator), the teams, the room clock the players synchronise to, the score (from the victims' own
 * reports of their losses) and the match (score and time limits, rounds). It never simulates anything.
 */
import {
  BIN_STATE, LIMITS, MAX_PLAYERS, PROTOCOL_VERSION, cleanName, cleanSettings, ownerOfId, teamsOf, validRoomCode,
  type ClientMessage, type KillFeedLine, type MatchState, type PeerInfo, type RoomSettings, type ScoreLine, type ServerMessage,
} from '../src/net/protocol';

export interface Socket {
  send(data: string | Uint8Array): void;
  close(code?: number, reason?: string): void;
}

interface Peer {
  slot: number;
  name: string;
  team: number;
  socket: Socket;
  build: string;
  ping: number;
  kills: number;
  groundKills: number;
  deaths: number;
  teamKills: number;
  pendingTeam?: number;
  deployed?: boolean;
  flewThisRound?: boolean;
  aircraftId?: number;
  /** rate limiting: messages in the current second, and when chat was last accepted */
  window: number;
  count: number;
  chatAt: number;
}
export type PeerBudget = Pick<Peer, 'window' | 'count' | 'chatAt' | 'ping'>;
export interface RoomSnapshot {
  code: string; settings: RoomSettings; createdAt: number; host: number; build: string; match: MatchState;
  aiKills?: number[]; groundLosses: string[]; peers: Omit<Peer, 'socket'>[];
  teamScore?: [number, number]; departed?: ScoreLine[]; resumeToken?: string;
  suspended?: { until: number; peer: Omit<Peer, 'socket'> };
}
const encoder = new TextEncoder();
export function messageBytes(data: string | Uint8Array): number { return typeof data === 'string' ? encoder.encode(data).byteLength : data.byteLength; }

/** seconds between an ended round and the next */
const ROUND_BREAK_S = 15;
const HOST_GRACE_MS = 15_000;
function withoutSocket({ socket: _socket, ...state }: Peer): Omit<Peer, 'socket'> { return state; }
function scoreLine(p: Omit<Peer, 'socket'>): ScoreLine {
  return { slot: p.slot, name: p.name, team: p.team, kills: p.kills, groundKills: p.groundKills, deaths: p.deaths, teamKills: p.teamKills, score: p.kills + p.groundKills - p.teamKills };
}

export class Room {
  readonly peers: (Peer | undefined)[] = new Array(MAX_PLAYERS).fill(undefined);
  host = -1;
  settings: RoomSettings;
  match: MatchState = { state: 'running', endsAt: null, winner: null, restartAt: null, round: 1 };
  closed = false;
  sortieRevision = 0;
  readonly teamScore: [number, number] = [0, 0];
  private departed: ScoreLine[] = [];
  private resumeToken?: string;
  private suspended?: RoomSnapshot['suspended'];
  get hostGraceUntil(): number | undefined { return this.suspended?.until; }
  private readonly groundLosses = new Set<string>();
  private readonly t0: number;
  private build = '';
  /** called when the room has emptied or closed (the hub forgets it) */
  onEmpty: (() => void) | null = null;

  constructor(readonly code: string, settings: RoomSettings, private readonly clock: () => number, createdAt = clock()) {
    this.settings = cleanSettings(settings);
    this.t0 = createdAt;
    this.startRound();
  }

  /** the room clock (ms since it was created) */
  now(): number { return this.clock() - this.t0; }
  get count(): number { return this.peers.filter(Boolean).length; }

  /** Transport-independent checkpoint: no sockets or simulation data. Used when an internet room hibernates. */
  snapshot(): RoomSnapshot {
    return structuredClone({ code: this.code, settings: this.settings, createdAt: this.t0, host: this.host, build: this.build, match: this.match,
      teamScore: this.teamScore, departed: this.departed, resumeToken: this.resumeToken, suspended: this.suspended, groundLosses: [...this.groundLosses],
      peers: this.peers.flatMap((p) => p ? [withoutSocket(p)] : []) });
  }
  static restore(s: RoomSnapshot, sockets: ReadonlyMap<number, Socket>, clock: () => number): Room {
    const room = new Room(s.code, s.settings, clock, s.createdAt);
    room.host = s.host; room.build = s.build; room.match = s.match;
    for (const team of [0, 1]) room.teamScore[team] = s.teamScore?.[team] ?? (s.aiKills?.[team] ?? 0) + s.peers.filter((p) => p.team === team).reduce((n, p) => n + scoreLine(p).score, 0);
    room.departed = s.departed ?? []; room.resumeToken = s.resumeToken; room.suspended = s.suspended;
    for (const key of s.groundLosses) room.groundLosses.add(key);
    for (const p of s.peers) {
      const socket = sockets.get(p.slot);
      if (socket) room.peers[p.slot] = { ...p, socket };
      else if (p.slot === room.host && room.resumeToken) room.suspended ??= { peer: p, until: room.now() + HOST_GRACE_MS };
      else room.archive(p);
    }
    // A sleeping room cannot elect a replacement for the host that owned its world.
    if (room.match.state === 'ended' && !room.match.lastRound) {
      room.match = { ...room.match, lastRound: { round: room.match.round, winner: room.match.winner, scores: room.scores(), teams: room.teamTotals() } };
    }
    if (!room.peers[room.host] && (!room.suspended || room.now() >= room.suspended.until)) room.close('THE HOST LEFT THE GAME');
    return room;
  }

  join(socket: Socket, hello: Extract<ClientMessage, { t: 'hello' }>): Peer | null {
    const refuse = (reason: string) => { send(socket, { t: 'refused', reason }); socket.close(4000, reason); return null; };
    if (this.closed) return refuse('THE ROOM HAS CLOSED');
    if (this.build && hello.build !== this.build) return refuse('DIFFERENT GAME VERSION — UPDATE TO PLAY IN THIS ROOM');
    if (this.suspended) {
      if (this.now() >= this.suspended.until) { this.close('THE HOST LEFT THE GAME'); return refuse('THE ROOM HAS CLOSED'); }
      if (!hello.resumeToken || hello.resumeToken !== this.resumeToken) return refuse('WAITING FOR HOST TO RECONNECT');
      const peer = { ...this.suspended.peer, socket };
      this.peers[peer.slot] = peer; this.suspended = undefined;
      this.welcome(peer); return peer;
    }
    if (hello.resumeToken) return refuse('HOST RESUME UNAVAILABLE');
    if (this.count >= this.settings.maxPlayers) return refuse('THE ROOM IS FULL');
    const slot = this.peers.findIndex((p) => !p);
    let name = cleanName(hello.name);
    for (let k = 2; this.peers.some((p) => p?.name === name); k++) name = `${cleanName(hello.name).slice(0, LIMITS.nameChars - 2)}-${k}`;
    const peer: Peer = { slot, name, team: this.teamFor(slot), socket, build: hello.build, ping: 0, kills: 0, groundKills: 0, deaths: 0, teamKills: 0, window: 0, count: 0, chatAt: -Infinity };
    this.peers[slot] = peer;
    if (this.host < 0) { this.host = slot; this.build = hello.build; if (hello.reconnect === true) this.resumeToken = crypto.randomUUID(); }
    this.welcome(peer);
    return peer;
  }
  private welcome(peer: Peer): void {
    send(peer.socket, { t: 'welcome', slot: peer.slot, room: this.code, host: this.host, settings: this.settings, roster: this.roster(), scores: this.scores(), teams: this.teamTotals(), match: this.match, now: this.now(), ...(peer.slot === this.host && { resumeToken: this.resumeToken }) });
    this.broadcast({ t: 'roster', roster: this.roster(), scores: this.scores(), host: this.host, joined: peer.slot }, peer.slot);
  }

  /** FFA and duels: a team each; team modes: the smaller side (the host's side when even) */
  private teamFor(slot: number): number {
    if (!teamsOf(this.settings.mode)) return slot + 1;
    if (this.settings.mode === 'coop') return 0;
    const sizes = [0, 0];
    for (const p of this.peers) if (p && p.team < 2) sizes[p.team]++;
    return sizes[1] < sizes[0] ? 1 : 0;
  }

  private archive(peer: Omit<Peer, 'socket'>): void {
    this.departed.push({ ...scoreLine(peer), left: true });
    if (this.departed.length > 256) this.departed.shift();
  }
  leave(peer: Peer, deliberate = false): void {
    if (this.peers[peer.slot] !== peer) return;
    this.peers[peer.slot] = undefined;
    if (peer.slot === this.host) {
      if (!deliberate && this.resumeToken) {
        this.suspended = { until: this.now() + HOST_GRACE_MS, peer: withoutSocket(peer) };
        this.broadcast({ t: 'roster', roster: this.roster(), scores: this.scores(), host: this.host, left: peer.slot });
        return;
      }
      // the host runs the world: without it the game cannot go on
      this.close('THE HOST LEFT THE GAME');
      return;
    }
    this.archive(peer);
    this.broadcast({ t: 'roster', roster: this.roster(), scores: this.scores(), host: this.host, left: peer.slot });
    if (!this.count && !this.suspended) this.close('EMPTY');
  }

  close(reason: string): void {
    if (this.closed) return;
    this.closed = true;
    for (const p of this.peers) if (p) { send(p.socket, { t: 'closed', reason }); p.socket.close(1000, reason.slice(0, 120)); }
    this.peers.fill(undefined);
    this.onEmpty?.();
  }

  message(peer: Peer, data: string | Uint8Array): void {
    if (this.peers[peer.slot] !== peer) return;
    const size = messageBytes(data);
    if (size > LIMITS.messageBytes) return;
    const second = Math.floor(this.now() / 1000);
    if (peer.window !== second) { peer.window = second; peer.count = 0; }
    if (++peer.count > LIMITS.messagesPerSecond) return;
    if (typeof data !== 'string') {
      // a state frame: to everyone else, with the sender's slot in front
      if (data[0] !== BIN_STATE) return;
      const out = new Uint8Array(data.byteLength + 1);
      out[0] = peer.slot; out.set(data, 1);
      for (const p of this.peers) if (p && p !== peer) p.socket.send(out);
      return;
    }
    let m: ClientMessage;
    try { m = JSON.parse(data) as ClientMessage; } catch { return; }
    if (!m || typeof m !== 'object' || typeof m.t !== 'string') return;
    switch (m.t) {
      case 'leave':
        this.leave(peer, true);
        peer.socket.close(1000, 'LEFT THE GAME');
        break;
      case 'ping':
        if (typeof m.c === 'number') send(peer.socket, { t: 'pong', c: m.c, s: this.now() });
        if (typeof m.rtt === 'number' && Number.isFinite(m.rtt)) peer.ping = Math.round(Math.min(Math.max(m.rtt, 0), 9999));
        break;
      case 'relay': {
        if (!Array.isArray(m.list)) return;
        if (m.to === undefined) {
          for (const e of m.list) {
            if (e?.k === 'spawn' && e.human === true && Number.isSafeInteger(e.id) && ownerOfId(e.id) === peer.slot) {
              if (!peer.deployed || peer.aircraftId !== e.id) {
                this.sortieRevision++;
                if (this.applyPendingTeam(peer)) this.broadcast({ t: 'roster', roster: this.roster(), scores: this.scores(), host: this.host });
              }
              peer.deployed = true; peer.flewThisRound = true; peer.aircraftId = e.id;
              e.team = peer.team;
            } else if (e?.k === 'despawn' && e.id === peer.aircraftId) this.finishSortie(peer);
          }
        }
        const out = JSON.stringify({ t: 'relay', from: peer.slot, list: m.list } satisfies ServerMessage);
        const to = m.to === 'host' ? this.host : m.to;
        if (typeof to === 'number') { const p = this.peers[to]; if (p && p !== peer) p.socket.send(out); }
        else for (const p of this.peers) if (p && p !== peer) p.socket.send(out);
        break;
      }
      case 'chat': {
        // eslint-disable-next-line no-control-regex
        const text = String(m.text ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, LIMITS.chatChars);
        const t = this.now() / 1000;
        if (!text || t - peer.chatAt < LIMITS.chatInterval_s) return;
        peer.chatAt = t;
        const team = !!m.team && teamsOf(this.settings.mode);
        const out: ServerMessage = { t: 'chat', from: peer.slot, name: peer.name, text, team };
        for (const p of this.peers) if (p && (!team || p.team === peer.team)) send(p.socket, out);
        break;
      }
      case 'died':
        this.died(peer, typeof m.killer === 'number' ? m.killer : null, String(m.weapon ?? '').slice(0, 40), cleanAiName(m.killerName), m.killerTeam);
        this.finishSortie(peer);
        break;
      case 'aiLost': if (peer.slot === this.host) this.aiLost(typeof m.killer === 'number' ? m.killer : null, String(m.weapon ?? '').slice(0, 40), cleanAiName(m.name), m.team); break;
      case 'groundLost':
        if (peer.slot === this.host && (this.settings.mode === 'pvp-ground' || this.settings.mode === 'coop')) {
          const key = `${m.run}:${m.target}`;
          if (!this.groundLosses.has(key) && this.groundLosses.size < 4096) {
            this.groundLosses.add(key);
            this.aiLost(m.killer, String(m.weapon ?? '').slice(0, 40), cleanAiName(m.name), m.team, true);
          }
        }
        break;
      case 'settings':
        if (peer.slot !== this.host) return;
        this.settings = cleanSettings({ ...m.settings, mode: this.settings.mode });
        this.broadcast({ t: 'settings', settings: this.settings });
        break;
      case 'team': {
        if (!teamsOf(this.settings.mode) || this.settings.mode === 'coop' || (m.team !== 0 && m.team !== 1)) return;
        if ((peer.pendingTeam ?? peer.team) === m.team) return;
        if (peer.deployed || peer.flewThisRound) peer.pendingTeam = m.team === peer.team ? undefined : m.team;
        else peer.team = m.team;
        this.broadcast({ t: 'roster', roster: this.roster(), scores: this.scores(), host: this.host });
        break;
      }
      default: break;
    }
  }

  private finishSortie(peer: Peer): void {
    if (peer.deployed) { this.sortieRevision++; peer.flewThisRound = true; }
    peer.deployed = false; peer.aircraftId = undefined;
  }

  private applyPendingTeam(peer: Peer): boolean {
    if (peer.pendingTeam === undefined) return false;
    peer.team = peer.pendingTeam; peer.pendingTeam = undefined;
    return true;
  }

  private credit(killer: Peer, teamKill: boolean, ground = false): void {
    if (teamKill) killer.teamKills++; else if (ground) killer.groundKills++; else killer.kills++;
    if (teamsOf(this.settings.mode) && (killer.team === 0 || killer.team === 1)) this.teamScore[killer.team] += teamKill ? -1 : 1;
  }

  /** a player's aircraft is lost: the kill to whoever its pilot's machine says hit it last (none for a crash) */
  private died(victim: Peer, killerId: number | null, weapon: string, killerName?: string, killerTeam?: unknown): void {
    if (this.match.state !== 'running') return;
    victim.deaths++;
    const owner = killerId === null ? null : ownerOfId(killerId);
    const killer = typeof owner === 'number' ? this.peers[owner] ?? null : null;
    let teamKill = false;
    if (killer && killer !== victim) {
      teamKill = killer.team === victim.team;
      this.credit(killer, teamKill);
    }
    // an AI aircraft's kill counts for its team (team modes)
    const ai = owner === 'world';
    if (ai && teamsOf(this.settings.mode) && (killerTeam === 0 || killerTeam === 1) && killerTeam !== victim.team) this.teamScore[killerTeam]++;
    const feed: KillFeedLine = { killer: killer && killer !== victim ? killer.slot : ai ? -1 : null, victim: victim.slot, weapon, teamKill, time: this.now() / 1000, ...(ai && killerName ? { killerName } : {}) };
    this.broadcast({ t: 'score', scores: this.scores(), teams: this.teamTotals(), feed });
    this.checkLimits();
  }

  /** the host's AI aircraft is lost: a kill for the player who downed it (its own team's: a team kill) */
  private aiLost(killerId: number | null, weapon: string, name: string, team: unknown, ground = false): void {
    if (this.match.state !== 'running') return;
    const owner = killerId === null ? null : ownerOfId(killerId);
    const killer = typeof owner === 'number' ? this.peers[owner] ?? null : null;
    let teamKill = false;
    if (killer) {
      teamKill = teamsOf(this.settings.mode) && killer.team === team;
      this.credit(killer, teamKill, ground);
    } else if (owner === 'world' && teamsOf(this.settings.mode) && (team === 0 || team === 1)) this.teamScore[1 - team]++;
    const feed: KillFeedLine = { killer: killer ? killer.slot : owner === 'world' ? -1 : null, victim: -1, victimName: name, weapon, teamKill, time: this.now() / 1000 };
    this.broadcast({ t: 'score', scores: this.scores(), teams: this.teamTotals(), feed });
    this.checkLimits();
  }

  private startRound(round = this.match.round): void {
    const t = this.now() / 1000;
    this.match = { ...this.match, round, state: 'running', endsAt: this.settings.timeLimit_min > 0 ? t + this.settings.timeLimit_min * 60 : null, winner: null, restartAt: null };
  }

  /** each team's kills: its players' (less team kills) and its AI aircraft's */
  teamTotals(): number[] {
    return [...this.teamScore];
  }

  /** a team's score in team modes, a player's otherwise */
  private standings(): { id: number; score: number }[] {
    if (teamsOf(this.settings.mode)) {
      const team = this.teamTotals().map((score, id) => ({ id, score }));
      return team.sort((a, b) => b.score - a.score);
    }
    return this.scores().filter((s) => !s.left).map((s) => ({ id: s.slot, score: s.score })).sort((a, b) => b.score - a.score);
  }

  private checkLimits(): void {
    if (this.match.state !== 'running' || this.settings.mode === 'coop') return;
    const t = this.now() / 1000, standings = this.standings();
    const byScore = this.settings.scoreLimit > 0 && (standings[0]?.score ?? 0) >= this.settings.scoreLimit;
    const byTime = this.match.endsAt !== null && t >= this.match.endsAt;
    if (!byScore && !byTime) return;
    const draw = standings.length > 1 && standings[0].score === standings[1].score;
    const winner = draw ? null : standings[0]?.id ?? null;
    this.match = { ...this.match, state: 'ended', winner, restartAt: t + ROUND_BREAK_S,
      lastRound: { round: this.match.round, winner, scores: this.scores(), teams: this.teamTotals() } };
    this.broadcast({ t: 'match', match: this.match, scores: this.scores(), teams: this.teamTotals() });
  }

  /** about once a second: the time limit, the next round */
  tick(): void {
    if (this.closed) return;
    if (this.suspended) {
      if (this.now() >= this.suspended.until) this.close('THE HOST LEFT THE GAME');
      return;
    }
    const t = this.now() / 1000;
    if (this.match.state === 'running') this.checkLimits();
    else if (this.match.restartAt !== null && t >= this.match.restartAt) {
      for (const p of this.peers) if (p) {
        p.kills = p.groundKills = p.deaths = p.teamKills = 0;
        p.flewThisRound = !!p.deployed;
        if (!p.deployed) this.applyPendingTeam(p);
      }
      this.groundLosses.clear();
      this.departed = [];
      this.teamScore[0] = this.teamScore[1] = 0;
      this.startRound(this.match.round + 1);
      this.broadcast({ t: 'match', match: this.match, scores: this.scores(), teams: this.teamTotals() });
    }
    this.broadcast({ t: 'roster', roster: this.roster(), scores: this.scores(), host: this.host });
  }

  roster(): PeerInfo[] { return this.peers.filter((p): p is Peer => !!p).map((p) => ({ slot: p.slot, name: p.name, team: p.team, ping: p.ping, pendingTeam: p.pendingTeam })); }
  scores(): ScoreLine[] {
    return [...this.peers.flatMap((p) => p ? [scoreLine(p)] : []), ...(this.suspended ? [{ ...scoreLine(this.suspended.peer), left: true }] : []), ...this.departed.map((s) => ({ ...s }))];
  }
  private broadcast(m: ServerMessage, except = -1): void {
    const out = JSON.stringify(m);
    for (const p of this.peers) if (p && p.slot !== except) p.socket.send(out);
  }
}

function send(socket: Socket, m: ServerMessage): void { socket.send(JSON.stringify(m)); }
/** an AI aircraft's name as a player's machine reported it */
function cleanAiName(name: unknown): string {
  // eslint-disable-next-line no-control-regex
  return typeof name === 'string' ? name.replace(/[\u0000-\u001f\u007f<>]/g, '').trim().slice(0, 48) || 'AI' : 'AI';
}

/** One connection: its first message must be a hello naming the room (to create, or to join). */
export class Connection {
  private peer: Peer | null = null;
  private room: Room | null = null;
  constructor(private readonly hub: Hub, private readonly socket: Socket) {}
  get identity(): { code: string; slot: number } | null { return this.room && this.peer && this.room.peers[this.peer.slot] === this.peer ? { code: this.room.code, slot: this.peer.slot } : null; }
  get budget(): PeerBudget | null { const p = this.peer; return p ? { window: p.window, count: p.count, chatAt: p.chatAt, ping: p.ping } : null; }
  get sortieRevision(): number { return this.room?.sortieRevision ?? 0; }
  restore(room: Room, slot: number, budget?: PeerBudget): void {
    const peer = room.peers[slot];
    if (!peer || peer.socket !== this.socket) throw new Error('No matching room socket');
    this.room = room; this.peer = peer;
    if (budget) Object.assign(peer, budget);
  }

  message(data: string | Uint8Array): void {
    if (this.room && this.peer) { this.room.message(this.peer, data); return; }
    if (typeof data !== 'string' || messageBytes(data) > LIMITS.messageBytes) return;
    let m: ClientMessage;
    try { m = JSON.parse(data) as ClientMessage; } catch { return; }
    if (!m || typeof m !== 'object') return;
    if (m.t !== 'hello') return;
    const refuse = (reason: string) => { send(this.socket, { t: 'refused', reason }); this.socket.close(4000, reason); };
    if (m.v !== PROTOCOL_VERSION) return refuse('DIFFERENT GAME VERSION — UPDATE TO PLAY');
    if (typeof m.build !== 'string' || !m.build || m.build.length > 128) return refuse('DIFFERENT GAME VERSION — UPDATE TO PLAY');
    if (typeof m.name !== 'string') m.name = 'Pilot';
    const code = String(m.room ?? '').toUpperCase();
    if (!validRoomCode(code)) return refuse('NOT A ROOM CODE');
    let room = this.hub.rooms.get(code);
    if (m.create) {
      if (m.resumeToken) return refuse('CANNOT CREATE WITH A RESUME TOKEN');
      if (room) return refuse('THAT ROOM CODE IS TAKEN');
      room = this.hub.create(code, m.create);
    } else if (!room) return refuse('NO SUCH ROOM');
    this.peer = room.join(this.socket, m);
    if (this.peer) this.room = room;
  }

  close(deliberate = false): void {
    if (this.room && this.peer) this.room.leave(this.peer, deliberate);
    this.room = null; this.peer = null;
  }
}

/** the rooms of one relay */
export class Hub {
  readonly rooms = new Map<string, Room>();
  constructor(readonly clock: () => number = () => Date.now()) {}
  connect(socket: Socket): Connection { return new Connection(this, socket); }
  create(code: string, settings: RoomSettings): Room {
    const room = new Room(code, settings, this.clock);
    this.adopt(room);
    return room;
  }
  adopt(room: Room): void {
    const code = room.code;
    room.onEmpty = () => { if (this.rooms.get(code) === room) this.rooms.delete(code); };
    if (!room.closed) this.rooms.set(code, room);
  }
  tick(): void { for (const room of this.rooms.values()) room.tick(); }
  /** the open rooms (the LAN server lists them) */
  list(): { code: string; mode: string; players: number; max: number; host: string }[] {
    return [...this.rooms.values()].filter((r) => !r.closed && r.hostGraceUntil === undefined).map((r) => ({ code: r.code, mode: r.settings.mode, players: r.count, max: r.settings.maxPlayers, host: r.peers[r.host]?.name ?? '' }));
  }
}
