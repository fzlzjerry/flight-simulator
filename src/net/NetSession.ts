/**
 * This machine in a multiplayer game: the room (who is in it, the score, the chat, the match) and the replication of
 * the battle. Headless — the socket comes in as a `Transport`, the time as a function — so two or three of these run in
 * one test process over an in-memory relay.
 *
 * Out: this machine's aircraft (the player's; the host's bots too) and its missiles, 24 states a second; their launches,
 * decoys, bursts and their own damage, stores and losses as events; hits on other machines' aircraft as claims to them.
 * In: the others' states drive their aircraft and missiles here (RemoteTrack.ts, played `playbackDelay` behind the
 * network clock, so their launches, decoys and bursts are replayed at the moment they happened); a claim on one of this
 * machine's aircraft is checked and applied by the battle (`applyDetonationClaim`); the victim reports every hit, so all
 * machines show the same damage and credit the same kills.
 */
import { Aircraft } from '../sim/Aircraft';
import type { AircraftData } from '../sim/data/schema';
import type { WeaponCatalog } from '../sim/data/weaponSchema';
import type { World } from '../sim/World';
import type { AircraftEntity, BattleObserver, Battlespace, ClaimSink, CombatEvent, DetonationClaim, GunHitClaim } from '../sim/combat/Battlespace';
import type { Missile, MissileLaunchOptions } from '../sim/combat/Missile';
import type { Station } from '../sim/stores/Stores';
import type { Decoy } from '../sim/combat/Countermeasures';
import { Vec3 } from '../sim/math/vec3';
import { Quat } from '../sim/math/quat';
import {
  DEFAULT_SETTINGS, PROTOCOL_VERSION, idBaseFor, ownerOfId,
  type ClientMessage, type KillFeedLine, type MatchState, type NetEvent, type PeerInfo, type RoomSettings, type ScoreLine, type ServerMessage,
} from './protocol';
import { decodeStates, encodeStates, FLAG, type AircraftRecord, type StateRecord } from './codec';
import { NetClock } from './clock';
import { GhostMissileTrack, RemoteAircraftTrack } from './RemoteTrack';
import type { Transport } from './transport';

/** physics steps between state frames (24 a second at 240 Hz) */
export const SEND_EVERY = 10;
const CHUTE_INDEX = { stowed: 0, deployed: 1, released: 2, failed: 3 } as const;

export interface SessionDeps {
  battle: Battlespace;
  catalog: WeaponCatalog;
  aircraft: (id: string) => AircraftData | undefined;
  world: World;
  /** local clock (ms) */
  now: () => number;
  /** this game's content hash: players in a room must fly the same data */
  build: string;
}
export interface ChatLine { from: number; name: string; text: string; team: boolean; time: number }
type SpawnEvent = Extract<NetEvent, { k: 'spawn' }>;
type Stripped = Omit<CombatEvent, 'id' | 'time'>;

export class NetSession implements ClaimSink, BattleObserver {
  state: 'connecting' | 'open' | 'closed' = 'connecting';
  closedReason = '';
  slot = -1;
  room = '';
  host = -1;
  settings: RoomSettings = DEFAULT_SETTINGS;
  roster: PeerInfo[] = [];
  scores: ScoreLine[] = [];
  match: MatchState = { state: 'running', endsAt: null, winner: null, restartAt: null, round: 1 };
  readonly clock = new NetClock();
  /** the latest chat lines and kill-feed lines (kept short); the counts are of all that came */
  readonly chat: ChatLine[] = [];
  readonly feed: KillFeedLine[] = [];
  chatCount = 0;
  feedCount = 0;
  noticeCount = 0;
  onSettings: ((s: RoomSettings) => void) | null = null;
  onClosed: ((reason: string) => void) | null = null;
  onMatch: ((m: MatchState) => void) | null = null;
  /** messages for the player's notice line (joins, leaves) */
  readonly notices: string[] = [];
  /** claims this machine refused (diagnostics) */
  refusedClaims = 0;

  private readonly tracks = new Map<number, RemoteAircraftTrack>();
  private readonly ghosts = new Map<number, GhostMissileTrack>();
  private readonly spawns = new Map<number, { from: number; ev: SpawnEvent; damage?: Extract<NetEvent, { k: 'damage' }>['d'] }>();
  private readonly timeline: { t: number; apply: () => void }[] = [];
  private outbox: NetEvent[] = [];
  private readonly direct = new Map<number, NetEvent[]>();
  private own: AircraftEntity | null = null;
  private ownName = '';
  private ownAlive = false;
  private steps = 0;
  private readonly sent = new Map<number, { damage: number; stores: number; burningAt: number }>();
  private readonly lastVel = new Map<number, { v: Vec3; t: number }>();
  private readonly launches = new Map<number, { station: string; options: MissileLaunchOptions }>();
  private pingAt = -Infinity;
  private pings = 0;
  private helloAt = 0;
  private joinWait: { resolve: () => void; reject: (e: Error) => void } | null = null;

  constructor(private readonly transport: Transport, private readonly deps: SessionDeps) {
    transport.onmessage = (d) => this.receive(d);
    transport.onclose = (reason) => this.lost(reason);
  }

  get battle(): Battlespace { return this.deps.battle; }
  get isHost(): boolean { return this.slot >= 0 && this.slot === this.host; }
  /** this player's team (the room assigns it) */
  get team(): number { return this.roster.find((p) => p.slot === this.slot)?.team ?? this.slot + 1; }
  get name(): string { return this.roster.find((p) => p.slot === this.slot)?.name ?? ''; }
  get player(): AircraftEntity | null { return this.own; }

  /** Join a room (or create it with `create`); resolves once the room has welcomed this player. */
  join(name: string, room: string, create?: RoomSettings): Promise<void> {
    return new Promise((resolve, reject) => {
      this.joinWait = { resolve, reject };
      const hello: ClientMessage = { t: 'hello', v: PROTOCOL_VERSION, build: this.deps.build, name, room, create };
      const go = () => { this.helloAt = this.deps.now(); this.sendJson(hello); };
      if (this.transport.ready) go(); else this.transport.onopen = go;
    });
  }

  /** Leave: the battle forgets the network (the app clears it). */
  close(): void {
    if (this.state !== 'closed') { this.state = 'closed'; this.transport.close(); }
    this.detach();
  }

  private detach(): void {
    const b = this.battle;
    if (b.claims === this) b.claims = null;
    if (b.observer === this) b.observer = null;
    b.idBase = 0; b.worldAuthority = true;
  }

  // ----------------------------------------------------------------------------------------------- the player

  /** this machine's player flies `e` now (a spawn or a respawn): the others are told */
  attachPlayer(e: AircraftEntity, name: string): void {
    if (this.own && this.own !== e) this.detachPlayer();
    this.own = e; this.ownName = name; e.human = true; this.ownAlive = e.alive;
    this.outbox.push(this.spawnEvent(e, name));
    this.sent.set(e.id, { damage: e.ac.damage.version, stores: e.ac.stores.version, burningAt: -Infinity });
    this.flush();
  }

  /** the player's aircraft leaves the game (a respawn, back to the menu) */
  detachPlayer(): void {
    if (!this.own) return;
    this.outbox.push({ k: 'despawn', id: this.own.id });
    this.sent.delete(this.own.id); this.lastVel.delete(this.own.id);
    this.own = null;
    this.flush();
  }

  private spawnEvent(e: AircraftEntity, name: string): SpawnEvent {
    return { k: 'spawn', id: e.id, type: e.ac.data.id, name, team: e.team, human: e.human, stores: e.ac.stores.snapshot(), upgrades: { ...e.ac.stores.upgrades }, t: this.battle.netTime };
  }

  sendChat(text: string, team: boolean): void { this.sendJson({ t: 'chat', text, team }); }
  sendSettings(settings: RoomSettings): void { if (this.isHost) this.sendJson({ t: 'settings', settings }); }
  switchTeam(team: number): void { this.sendJson({ t: 'team', team }); }

  // ----------------------------------------------------------------------------------------------- per frame

  /** once a frame before the physics: pings, the network clock, what is waiting to go out */
  frame(): void {
    if (this.state !== 'open') return;
    const now = this.deps.now();
    if (now - this.pingAt > (this.pings < 5 ? 150 : 1000)) {
      this.sendJson({ t: 'ping', c: now, rtt: this.clock.rtt });
      this.pingAt = now; this.pings++;
    }
    // the battle's network time kept on the room's clock: a drift is slewed out; a stall (a hidden tab stops the frames)
    // is jumped, and every remote aircraft and missile takes its next state at once
    const b = this.battle, target = this.clock.now(now) / 1000, error = target - b.netTime;
    if (Math.abs(error) > 0.5) {
      b.netTime = target;
      for (const t of this.tracks.values()) t.snapNext = true;
      for (const g of this.ghosts.values()) g.snapNext = true;
    } else b.netTime += error * 0.1;
    // missiles whose launch never came (this player joined after it), long gone
    for (const [id, g] of this.ghosts) if (b.netTime - g.latest > 10 && !b.missiles.some((m) => m.id === id)) this.ghosts.delete(id);
    this.flush();
  }

  // ----------------------------------------------------------------------------------------------- the battle's hooks

  stepped(): void {
    this.applyTimeline();
    this.watchPlayer();
    if (++this.steps % SEND_EVERY === 0) this.sendTick();
  }

  launched(m: Missile, station: Station, options: MissileLaunchOptions): void {
    if (this.mine(m.id)) this.launches.set(m.id, { station: station.id, options });
  }

  decoy(d: Decoy): void {
    if (!this.mine(d.id)) return;
    this.outbox.push({ k: 'decoy', id: d.id, owner: d.owner.id, kind: d.kind, pos: d.pos.toArray(), vel: d.vel.toArray(), t: this.battle.netTime });
  }

  event(e: CombatEvent): void {
    if (e.net) return;
    const { id: _id, time: _time, net: _net, ...ev } = e;
    if (e.kind === 'launch' && e.missile !== undefined) {
      const l = this.launches.get(e.missile);
      if (!l) return;
      this.launches.delete(e.missile);
      const m = this.battle.missiles.find((x) => x.id === e.missile);
      this.outbox.push({ k: 'launch', id: e.missile, owner: e.source, weapon: e.weapon, station: l.station, mode: e.launchMode ?? 'normal',
        designated: m?.designatedId ?? null, target: m?.target?.id ?? null, cue: m ? m.initialDirection.toArray() : null, t: this.battle.netTime, event: ev });
      return;
    }
    if ((e.kind === 'detonation' || e.kind === 'expired') && e.missile !== undefined && this.mine(e.missile)) { this.outbox.push({ k: 'ev', e: ev, t: this.battle.netTime }); return; }
    // what happened to this machine's own aircraft (the victim's machine decides): hit, critical, severe, lost
    if (['hit', 'critical', 'severe', 'kill'].includes(e.kind) && e.target !== null && this.mine(e.target)) this.outbox.push({ k: 'ev', e: ev, t: this.battle.netTime });
  }

  detonation(c: DetonationClaim): void { this.claim(c.target, { k: 'det', c }); }
  gunHit(c: GunHitClaim): void { this.claim(c.target, { k: 'gun', c }); }
  private claim(target: number, ev: NetEvent): void {
    const to = this.ownerSlot(target);
    if (to < 0 || to === this.slot) return;
    const list = this.direct.get(to);
    if (list) list.push(ev); else this.direct.set(to, [ev]);
  }

  // ----------------------------------------------------------------------------------------------- receiving

  private receive(data: string | Uint8Array): void {
    if (typeof data !== 'string') { this.states(data); return; }
    let m: ServerMessage;
    try { m = JSON.parse(data) as ServerMessage; } catch { return; }
    switch (m.t) {
      case 'welcome': this.welcome(m); break;
      case 'refused':
        this.closedReason = m.reason; this.state = 'closed';
        this.joinWait?.reject(new Error(m.reason)); this.joinWait = null;
        break;
      case 'pong': this.clock.add(m.c, this.deps.now(), m.s); break;
      case 'roster': this.rosterChange(m); break;
      case 'relay': for (const ev of m.list) this.handle(m.from, ev); break;
      case 'chat':
        this.chat.push({ from: m.from, name: m.name, text: m.text, team: m.team, time: this.battle.netTime }); this.chatCount++;
        if (this.chat.length > 50) this.chat.shift();
        break;
      case 'score':
        this.scores = m.scores;
        if (m.feed) { this.feed.push(m.feed); this.feedCount++; if (this.feed.length > 20) this.feed.shift(); }
        break;
      case 'match': this.match = m.match; this.scores = m.scores; this.onMatch?.(m.match); break;
      case 'settings': this.settings = m.settings; this.refreshIdentities(); this.onSettings?.(m.settings); break;
      case 'closed': this.lost(m.reason); break;
      default: break;
    }
  }

  private welcome(m: Extract<ServerMessage, { t: 'welcome' }>): void {
    this.slot = m.slot; this.room = m.room; this.host = m.host; this.settings = m.settings;
    this.roster = m.roster; this.scores = m.scores; this.match = m.match;
    this.state = 'open';
    this.clock.add(this.helloAt, this.deps.now(), m.now);
    const b = this.battle;
    b.idBase = idBaseFor(m.slot); b.claims = this; b.observer = this;
    b.worldAuthority = m.slot === m.host;
    b.netTime = this.clock.now(this.deps.now()) / 1000;
    this.joinWait?.resolve(); this.joinWait = null;
  }

  private lost(reason: string): void {
    if (this.state === 'closed' && this.closedReason) return;
    this.closedReason = this.closedReason || reason;
    const wasOpen = this.state === 'open';
    this.state = 'closed';
    this.joinWait?.reject(new Error(this.closedReason)); this.joinWait = null;
    if (wasOpen) this.onClosed?.(this.closedReason);
  }

  private rosterChange(m: Extract<ServerMessage, { t: 'roster' }>): void {
    const before = new Map(this.roster.map((p) => [p.slot, p]));
    this.roster = m.roster; this.scores = m.scores; this.host = m.host;
    if (m.joined !== undefined && m.joined !== this.slot) {
      this.notice(`PLAYER JOINED: ${m.roster.find((p) => p.slot === m.joined)?.name ?? '?'}`);
      this.resendTo(m.joined);
    }
    if (m.left !== undefined) {
      this.notice(`PLAYER LEFT: ${before.get(m.left)?.name ?? '?'}`);
      for (const e of [...this.battle.aircraft]) if (e.driver && ownerOfId(e.id) === m.left) this.removeEntity(e.id);
    }
    this.refreshIdentities();
  }

  private notice(text: string): void { this.notices.push(text); this.noticeCount++; if (this.notices.length > 20) this.notices.shift(); }

  /** a player joined after this machine's aircraft entered: tell it what is here */
  private resendTo(slot: number): void {
    const list: NetEvent[] = [];
    for (const e of this.battle.aircraft) {
      if (e.driver || !this.mine(e.id)) continue;
      list.push(this.spawnEvent(e, e === this.own ? this.ownName : e.name));
      list.push({ k: 'damage', id: e.id, d: e.ac.damage.snapshot() });
    }
    if (list.length) this.direct.set(slot, [...(this.direct.get(slot) ?? []), ...list]);
  }

  private handle(from: number, ev: NetEvent): void {
    const b = this.battle;
    switch (ev.k) {
      case 'spawn':
        if (this.ownerSlot(ev.id) !== from) return;
        this.spawns.set(ev.id, { from, ev, damage: this.spawns.get(ev.id)?.damage });
        this.materialize(ev.id);
        break;
      case 'despawn': if (this.ownerSlot(ev.id) === from) this.removeEntity(ev.id); break;
      case 'launch': if (this.ownerSlot(ev.id) === from) this.schedule(ev.t, () => this.ghostLaunch(ev)); break;
      case 'decoy':
        if (this.ownerSlot(ev.id) !== from) return;
        this.schedule(ev.t, () => {
          const owner = b.aircraft.find((x) => x.id === ev.owner);
          if (owner && !b.decoys.some((d) => d.id === ev.id)) b.addRemoteDecoy(ev.id, owner, ev.kind, Vec3.from(ev.pos), Vec3.from(ev.vel));
        });
        break;
      case 'ev': this.remoteEvent(from, ev); break;
      case 'det': if (!b.applyDetonationClaim(ev.c)) this.refusedClaims++; break;
      case 'gun': if (!b.applyGunHitClaim(ev.c)) this.refusedClaims++; break;
      case 'damage': {
        if (this.ownerSlot(ev.id) !== from) return;
        const e = b.aircraft.find((x) => x.id === ev.id);
        if (e?.driver) e.ac.damage.apply(ev.d);
        else { const s = this.spawns.get(ev.id); if (s) s.damage = ev.d; }
        break;
      }
      case 'stores': {
        if (this.ownerSlot(ev.id) !== from) return;
        const e = b.aircraft.find((x) => x.id === ev.id);
        if (e?.driver) { e.ac.stores.applySnapshot(ev.s, this.deps.catalog, ev.u); e.ac.massModel.setStores(e.ac.stores.masses); }
        else { const s = this.spawns.get(ev.id); if (s) { s.ev.stores = ev.s; s.ev.upgrades = ev.u; } }
        break;
      }
      default: break;
    }
  }

  /** a missile, decoy or burst of another machine's, replayed at its moment; a hit or a loss as it is reported */
  private remoteEvent(from: number, ev: Extract<NetEvent, { k: 'ev' }>): void {
    const b = this.battle, e = ev.e as Stripped;
    if ((e.kind === 'detonation' || e.kind === 'expired') && e.missile !== undefined) {
      if (this.ownerSlot(e.missile) !== from) return;
      const g = this.ghosts.get(e.missile);
      if (g) g.end = { t: ev.t, pos: Vec3.from(e.pos) };
      this.schedule(ev.t, () => b.injectEvent(e));
      return;
    }
    if (e.target === null || this.ownerSlot(e.target) !== from) return;
    b.injectEvent(e);
    if (e.kind === 'kill') {
      // the victim's machine credits the kill: the shooter's tally here if the shooter is this machine's
      const shooter = b.aircraft.find((x) => x.id === e.source && !x.driver), victim = b.aircraft.find((x) => x.id === e.target);
      if (shooter && victim && shooter.team !== victim.team) shooter.kills++;
    }
  }

  private ghostLaunch(ev: Extract<NetEvent, { k: 'launch' }>): void {
    const b = this.battle;
    if (b.missiles.some((m) => m.id === ev.id)) return;
    const owner = b.aircraft.find((x) => x.id === ev.owner);
    const data = this.deps.catalog[ev.weapon];
    if (!owner || !data || data.kind !== 'missile') return;
    const station = owner.ac.stores.stations.find((s) => s.id === ev.station) ?? owner.ac.stores.stations[0];
    if (!station) return;
    const target = ev.target !== null ? b.aircraft.find((x) => x.id === ev.target) ?? null : null;
    let track = this.ghosts.get(ev.id);
    if (!track) this.ghosts.set(ev.id, track = new GhostMissileTrack(b));
    b.addGhostMissile(ev.id, owner, target, data, station, { mode: ev.mode, designatedId: ev.designated, cueDirection: ev.cue ? Vec3.from(ev.cue) : undefined }, track);
    b.injectEvent(ev.event);
  }

  private states(data: Uint8Array): void {
    const d = decodeStates(data, true);
    if (!d) return;
    for (const r of d.records) {
      if (this.ownerSlot(r.id) !== d.slot) continue;
      if (r.kind === 'aircraft') {
        let track = this.tracks.get(r.id);
        if (!track) this.tracks.set(r.id, track = new RemoteAircraftTrack(this.battle));
        track.push(r);
        if (!this.battle.aircraft.some((x) => x.id === r.id)) this.materialize(r.id, r);
      } else {
        let g = this.ghosts.get(r.id);
        if (!g) this.ghosts.set(r.id, g = new GhostMissileTrack(this.battle));
        g.push(r);
      }
    }
  }

  /** another machine's aircraft enters this battle once both its spawn and a first state are here */
  private materialize(id: number, first?: AircraftRecord): void {
    const b = this.battle, s = this.spawns.get(id), track = this.tracks.get(id);
    if (!s || !track || b.aircraft.some((x) => x.id === id)) return;
    const r = first ?? track.first;
    const data = this.deps.aircraft(s.ev.type);
    if (!r || !data) return;
    const ac = new Aircraft(data, this.deps.world);
    ac.stores.applySnapshot(s.ev.stores, this.deps.catalog, s.ev.upgrades);
    ac.massModel.setStores(ac.stores.masses);
    const q = new Quat(r.quat[0], r.quat[1], r.quat[2], r.quat[3]).normalize(), euler = q.toEuler();
    ac.spawn({ pos: r.pos, V: Math.hypot(r.vel[0], r.vel[1], r.vel[2]), heading: euler.psi, pitch: euler.theta, roll: euler.phi, alpha: 0, power: r.engines[0]?.power ?? 50, gearDown: r.gear > 0.5 });
    if (s.damage) ac.damage.apply(s.damage);
    const e = b.add(ac, s.ev.team, s.ev.name, null, { id, driver: track, human: s.ev.human });
    // its first state at once (no blend from the spawn pose)
    track.snapNext = true;
    this.briefIdentity(e);
  }

  private removeEntity(id: number): void {
    const e = this.battle.aircraft.find((x) => x.id === id);
    if (e?.driver) this.battle.remove(e);
    this.tracks.delete(id); this.spawns.delete(id);
    this.battle.knownHostiles.delete(id);
  }

  /** 'briefed' rooms: the other side's aircraft are known hostiles (FFA: everyone else) */
  private briefIdentity(e: AircraftEntity): void {
    if (!e.driver) return;
    if (this.settings.identification === 'briefed' && e.team !== this.team) this.battle.knownHostiles.add(e.id);
    else this.battle.knownHostiles.delete(e.id);
  }
  private refreshIdentities(): void { for (const e of this.battle.aircraft) this.briefIdentity(e); }

  private schedule(t: number, apply: () => void): void {
    if (t <= this.battle.netTime - this.battle.playbackDelay) { apply(); return; }
    let i = this.timeline.length;
    while (i > 0 && this.timeline[i - 1].t > t) i--;
    this.timeline.splice(i, 0, { t, apply });
  }
  private applyTimeline(): void {
    const now = this.battle.netTime - this.battle.playbackDelay;
    while (this.timeline.length && this.timeline[0].t <= now) this.timeline.shift()!.apply();
  }

  /** the player's loss, as the room's score needs it: who gets the kill (this machine's battle credited it) */
  private watchPlayer(): void {
    const own = this.own;
    if (!own) return;
    if (this.ownAlive && !own.alive) {
      const kill = [...this.battle.events].reverse().find((ev) => ev.kind === 'kill' && ev.target === own.id);
      this.sendJson({ t: 'died', killer: kill ? kill.source : null, weapon: kill?.weapon ?? (own.ejected ? 'ejected' : 'crash') });
    }
    this.ownAlive = own.alive;
  }

  // ----------------------------------------------------------------------------------------------- sending

  private sendTick(): void {
    const b = this.battle, t = b.netTime, records: StateRecord[] = [];
    for (const e of b.aircraft) {
      if (e.driver || !this.mine(e.id)) continue;
      records.push({ kind: 'aircraft', ...this.aircraftRecord(e, t) });
      const v = this.sent.get(e.id) ?? { damage: -1, stores: -1, burningAt: -Infinity };
      const burning = e.ac.damage.modules.some((m) => m.fire > 0);
      if (e.ac.damage.version !== v.damage || (burning && t - v.burningAt >= 1)) {
        this.outbox.push({ k: 'damage', id: e.id, d: e.ac.damage.snapshot() });
        v.damage = e.ac.damage.version; v.burningAt = t;
      }
      if (e.ac.stores.version !== v.stores) {
        this.outbox.push({ k: 'stores', id: e.id, s: e.ac.stores.snapshot(), u: { ...e.ac.stores.upgrades } });
        v.stores = e.ac.stores.version;
      }
      this.sent.set(e.id, v);
    }
    for (const m of b.missiles) {
      if (m.ghost || m.dead || !this.mine(m.id)) continue;
      records.push({ kind: 'missile', id: m.id, t, pos: m.pos.toArray(), vel: m.vel.toArray(), seeker: m.seekerDirection.toArray(), age: m.age, active: m.active, target: m.target?.id ?? 0 });
    }
    if (records.length && this.state === 'open') this.transport.send(encodeStates(records));
    this.flush();
  }

  private aircraftRecord(e: AircraftEntity, t: number): AircraftRecord {
    const ac = e.ac, s = e.curr;
    const vel = s.quat.rotate(s.vel);
    const last = this.lastVel.get(e.id);
    const acc = last && t - last.t > 1e-3 ? Vec3.sub(vel, last.v).scale(1 / (t - last.t)) : new Vec3();
    const a = acc.length();
    if (a > 15 * 9.81) acc.scale(15 * 9.81 / a);
    this.lastVel.set(e.id, { v: vel, t });
    let flags = (ac.crashed ? FLAG.crashed : 0) | (e.ejected ? FLAG.ejected : 0) | (e.gun.firing ? FLAG.gunFiring : 0)
      | (e.sensors.radarOn ? FLAG.radarOn : 0) | (e.defense.jammerActive ? FLAG.jammer : 0) | (ac.canopyJettisoned ? FLAG.canopyJettisoned : 0)
      | (ac.cmd.gearDown ? FLAG.gearDown : 0) | (e.service.active ? FLAG.service : 0);
    ac.engines.forEach((en, k) => { if (en.running) flags |= FLAG.engineRunning << k; });
    return {
      id: e.id, t, pos: s.pos.toArray(), vel: vel.toArray(), acc: acc.toArray(), quat: [s.quat.w, s.quat.x, s.quat.y, s.quat.z], omega: s.omega.toArray(),
      eff: Array.from(ac.effPos), gear: ac.gearPos, canopy: ac.canopy,
      engines: ac.engines.map((en) => ({ power: en.power, ab: en.abFraction, running: en.running, thrust: en.thrust })),
      conv: ac.lift?.conv ?? 0, chute: ac.chute ? CHUTE_INDEX[ac.chute.state] : 0, chuteInflation: ac.chute?.inflation ?? 0,
      bays: ac.stores.bays.map((bay) => bay.open), throttle: ac.cmd.throttle, speedbrake: ac.cmd.speedbrake, fuel: ac.massModel.fuelMass,
      flags, lock: e.sensors.lock?.id ?? 0, illuminated: e.sensors.radarOn ? [...e.sensors.emitted] : [],
    };
  }

  private flush(): void {
    if (this.state !== 'open') return;
    if (this.outbox.length) { this.sendJson({ t: 'relay', list: this.outbox }); this.outbox = []; }
    for (const [to, list] of this.direct) this.sendJson({ t: 'relay', to, list });
    this.direct.clear();
  }

  private sendJson(m: ClientMessage): void { this.transport.send(JSON.stringify(m)); }

  /** the slot that owns an entity id (the host for the world's), -1 for none */
  ownerSlot(id: number): number {
    const o = ownerOfId(id);
    return o === 'world' ? this.host : o ?? -1;
  }
  /** this machine's entity (its player's, or the world's on the host) */
  mine(id: number): boolean { return this.slot >= 0 && this.ownerSlot(id) === this.slot; }
}
