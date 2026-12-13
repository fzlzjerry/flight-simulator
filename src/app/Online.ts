/**
 * The game online: connecting to a room (the menu's Online section), the overlays (scoreboard on Tab, chat on Enter,
 * the kill feed), the respawn timer and the room's rules for the player's choice. The replication itself is
 * net/NetSession.ts; the App asks this for spawn points and hands it its frames.
 */
import type { Battlespace } from '../sim/combat/Battlespace';
import type { AircraftData } from '../sim/data/schema';
import type { WeaponCatalog } from '../sim/data/weaponSchema';
import type { World } from '../sim/World';
import { Stores } from '../sim/stores/Stores';
import { COMBAT } from '../sim/combat/tuning';
import { NetSession } from '../net/NetSession';
import type { Transport } from '../net/transport';
import { DEFAULT_SETTINGS, contentHash, randomRoomCode, spawnPoint, teamsOf, validRoomCode, type NetWeather, type RoomSettings, type SpawnPoint } from '../net/protocol';
import { NetPanel } from '../ui/NetPanel';
import { Scoreboard } from '../ui/Scoreboard';
import { ChatBox, chatLine, type ChatEntry } from '../ui/ChatBox';
import { escapeHtml } from '../ui/NetPanel';
import type { SpawnChoice } from '../ui/Menu';
import { webSocketTransport } from './netTransport';
import { roomSocketUrl } from '../net/address';
export { relayUrl } from '../net/address';

export interface OnlineHost {
  /** Hash of every raw aircraft/combat/weapon file and the combat configuration, computed at startup. */
  readonly build?: string;
  readonly battle: Battlespace;
  readonly world: World;
  readonly weapons: WeaponCatalog;
  readonly aircraft: AircraftData[];
  /** the menu's weather (a new room flies in it) */
  weather(): NetWeather;
  /** the room's weather here (null: the menu's again) */
  roomWeather(w: NetWeather | null): void;
  /** discard the old flight when the room has accepted this player */
  resetBattle(): void;
  nextCoopRound?(): void;
  /** this machine is in the room now (the menu offers its game) */
  joined(): void;
  /** the room ended or was left: the app goes back to the menu */
  ended(reason: string): void;
  notify(message: string, seconds?: number): void;
}

export class Online {
  session: NetSession | null = null;
  readonly panel: NetPanel;
  readonly scoreboard: Scoreboard;
  readonly chat: ChatBox;
  private readonly latency: HTMLDivElement;
  private status = '';
  private connecting = false;
  private readonly resume = new Map<string, { token: string; until: number }>();
  private roomUrl = '';
  /** network time the player's aircraft was lost (null: flying, or not yet in) */
  lostAt: number | null = null;
  /** the menu has been brought up for the respawn after this loss */
  respawnOffered = false;
  /** co-op: the mission run this player last entered */
  private flewRun = -2;
  private readonly hash: string;
  private readonly chatEntries: ChatEntry[] = [];
  private readonly feedEntries: ChatEntry[] = [];
  private chatSeen = 0;
  private feedSeen = 0;
  private noticeSeen = 0;

  constructor(container: HTMLElement, panelEl: HTMLElement, private readonly host: OnlineHost) {
    const page = typeof location !== 'undefined' && location.hostname ? location.hostname : 'localhost';
    // a hosted build names its public relay (VITE_RELAY_URL, e.g. wss://….workers.dev); otherwise the page's own machine on a LAN
    const relay = import.meta.env.VITE_RELAY_URL as string | undefined;
    this.panel = new NetPanel(panelEl, relay || `ws://${page}:8787`, host.aircraft.map((a) => ({ id: a.id, name: a.name })));
    this.scoreboard = new Scoreboard(container);
    this.chat = new ChatBox(container);
    this.latency = document.createElement('div'); this.latency.className = 'net-latency'; this.latency.hidden = true; container.appendChild(this.latency);
    this.hash = host.build ?? contentHash(host.aircraft, host.weapons, COMBAT);
    this.panel.onCreate = (server, name, settings) => void this.connect(server, name, randomRoomCode(), { ...settings, weather: host.weather() });
    this.panel.onJoin = (server, name, code) => {
      if (!validRoomCode(code)) { this.status = 'A room code is 4–6 letters and digits.'; return; }
      void this.connect(server, name, code);
    };
    this.panel.onLeave = () => this.leave('YOU LEFT THE ROOM');
    this.panel.onNextRound = () => this.host.nextCoopRound?.();
    this.panel.onTeam = (team) => this.session?.switchTeam(team);
    this.panel.onSettings = (s) => this.session?.sendSettings(s);
    this.chat.onSend = (text, team) => this.session?.sendChat(text, team);
  }

  get open(): boolean { return this.session?.state === 'open'; }
  get settings(): RoomSettings | null { return this.session?.settings ?? null; }

  private async connect(server: string, name: string, room: string, create?: RoomSettings): Promise<void> {
    if (this.connecting || this.session) return;
    let url: string;
    try { url = roomSocketUrl(server, room); } catch { this.status = 'Not a server address.'; return; }
    this.connecting = true; this.status = `Connecting to ${url} …`;
    let transport: Transport | undefined, candidate: NetSession | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      transport = webSocketTransport(url);
      const session = candidate = new NetSession(transport, {
        battle: this.host.battle, catalog: this.host.weapons, world: this.host.world, build: this.hash,
        aircraft: (id) => this.host.aircraft.find((a) => a.id === id), now: () => performance.now(),
      });
      for (const [key, entry] of this.resume) if (entry.until <= performance.now()) this.resume.delete(key);
      await Promise.race([
        session.join(name, room, create, create ? undefined : this.resume.get(url)?.token),
        new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('ROOM HANDSHAKE TIMED OUT')), 10_000); }),
      ]);
      if (session.state !== 'open') throw new Error(session.closedReason || 'DISCONNECTED');
      this.host.resetBattle();
      this.resume.delete(url);
      this.roomUrl = url;
      this.session = session;
      session.onClosed = (reason) => {
        if (this.session !== session) return;
        if (session.resumeToken) this.resume.set(url, { token: session.resumeToken, until: performance.now() + 15_000 });
        transport?.close();
        this.disconnect(reason || 'DISCONNECTED');
      };
      session.onSettings = (s) => this.host.roomWeather(s.weather);
      session.onMatch = (m) => this.host.notify(m.state === 'ended' ? 'ROUND OVER · HOLD TAB FOR THE SCORE' : `ROUND ${m.round} · SCORES RESET`, 6);
      this.status = create ? `Room ${room} created: give the others its code and this server address.` : `Joined room ${room}.`;
      this.host.roomWeather(session.settings.weather);
      this.host.joined();
      this.lostAt = null; this.respawnOffered = false;
      this.chatSeen = this.feedSeen = this.noticeSeen = 0; this.chatEntries.length = this.feedEntries.length = 0;
    } catch (error) {
      this.status = error instanceof Error ? error.message : String(error);
      this.session = null;
      if (!candidate || candidate.state === 'closed') transport?.close();
      candidate?.close();
    } finally {
      clearTimeout(timer); this.connecting = false;
    }
  }

  /** leave the room (or it ended): the battle back to this machine alone */
  leave(reason: string): void {
    this.resume.delete(this.roomUrl);
    this.disconnect(reason);
  }

  private disconnect(reason: string): void {
    const session = this.session;
    if (!session) return;
    this.session = null;
    session.close();
    this.status = reason;
    this.scoreboard.visible = false; this.chat.close();
    this.host.roomWeather(null);
    this.host.ended(reason);
  }

  /** once a frame: the session's clock and pings, what came in, the overlays */
  frame(flying: boolean, menuOpen = false): void {
    const s = this.session;
    if (menuOpen) this.scoreboard.visible = false;
    this.latency.hidden = !s || s.state !== 'open' || !flying;
    if (s?.state === 'open') this.latency.textContent = `PING ${Math.round(s.clock.rtt)} ms`;
    this.panel.update(s ? {
      state: s.state === 'open' ? 'open' : 'connecting', status: this.status, room: s.room, host: s.isHost, hostSlot: s.host, slot: s.slot,
      settings: s.settings, roster: s.roster, scores: s.scores, lastRound: s.match.lastRound,
      coopState: s.settings.mode === 'coop' ? this.host.battle.scenario.state : undefined,
    } : { state: this.connecting ? 'connecting' : 'offline', status: this.status, room: '', host: false, hostSlot: -1, slot: -1, settings: DEFAULT_SETTINGS, roster: [], scores: [] });
    if (!s || s.state !== 'open') { this.chat.update([], [], 0); return; }
    s.frame();
    const now = s.battle.netTime, teams = teamsOf(s.settings.mode);
    const name = (slot: number | null) => slot === null ? '' : slot < 0 ? 'AI' : s.roster.find((p) => p.slot === slot)?.name ?? s.scores.find((x) => x.slot === slot)?.name ?? `#${slot}`;
    const cls = (slot: number | null) => { const p = slot === null ? undefined : s.roster.find((x) => x.slot === slot); return !p ? '' : p.slot === s.slot ? 'me' : teams ? (p.team === 0 ? 'blue' : 'red') : p.team === s.team ? 'blue' : 'red'; };
    const fresh = <T>(list: T[], count: number, seen: number) => list.slice(list.length - Math.min(count - seen, list.length));
    for (const c of fresh(s.chat, s.chatCount, this.chatSeen)) this.chatEntries.push({ key: `c${this.chatEntries.length}`, html: chatLine(c.name, c.text, c.team, cls(c.from)), time: now });
    for (const f of fresh(s.feed, s.feedCount, this.feedSeen)) {
      const weapon = this.host.weapons[f.weapon]?.name ?? f.weapon;
      const who = (slot: number | null, ai?: string) => slot === -1 ? `<span class="ai">${escapeHtml(ai ?? 'AI')}</span>` : `<span class="${cls(slot)}">${escapeHtml(name(slot))}</span>`;
      const victim = who(f.victim, f.victimName);
      this.feedEntries.push({ key: `k${this.feedSeen}`, time: now, html: f.killer === null
        ? `${victim}<span class="what">${f.weapon === 'ejected' ? 'ejected' : 'crashed'}</span>`
        : `${who(f.killer, f.killerName)}<span class="weapon">${escapeHtml(weapon.toUpperCase())}</span>${f.teamKill ? '<span class="what">(TEAM)</span>' : ''}${victim}` });
    }
    for (const n of fresh(s.notices, s.noticeCount, this.noticeSeen)) this.host.notify(n, 4);
    this.chatSeen = s.chatCount; this.feedSeen = s.feedCount; this.noticeSeen = s.noticeCount;
    if (this.chatEntries.length > 50) this.chatEntries.splice(0, this.chatEntries.length - 50);
    if (this.feedEntries.length > 20) this.feedEntries.splice(0, this.feedEntries.length - 20);
    this.chat.update(this.chatEntries, this.feedEntries, now);
    const sc = this.host.battle.scenario;
    this.scoreboard.update(s.room, s.settings, s.scores, s.roster, s.match, s.slot, now, s.teamScores,
      s.settings.mode === 'coop' && sc.id !== 'free' ? `${sc.definition.name.toUpperCase()} · ${sc.state === 'running' ? sc.progress : sc.state === 'complete' ? `MISSION COMPLETE · ${sc.progress}` : `MISSION FAILED · ${sc.progress}`}` : '');
    // the player's loss starts the respawn clock
    const me = s.player;
    if (flying && me && !me.alive && this.lostAt === null) { this.lostAt = now; this.respawnOffered = false; }
  }

  /** seconds left before the next aircraft (0: now) */
  respawnIn(): number {
    const s = this.session;
    if (!s || this.lostAt === null) return 0;
    return Math.max(0, this.lostAt + s.settings.respawn_s - s.battle.netTime);
  }

  /** this player's next air start */
  spawnPoint(): SpawnPoint {
    const s = this.session!;
    const mates = s.roster.filter((p) => p.team === s.team).map((p) => p.slot).sort((a, b) => a - b);
    return spawnPoint(s.settings, s.team, s.slot, Math.max(0, mates.indexOf(s.slot)));
  }

  /** the room's rules for the aircraft and stores chosen (thrown as the menu shows errors) */
  check(c: SpawnChoice, opts?: { nextRound?: boolean }): void {
    const s = this.session;
    if (!s) throw new Error('Not in a room.');
    const data = this.host.aircraft.find((a) => a.id === c.id);
    if (!data) throw new Error('Choose an aircraft.');
    if (s.settings.aircraft && !s.settings.aircraft.includes(c.id)) throw new Error(`This room does not allow the ${data.name}.`);
    const stores = new Stores(data.stores, data.avionics); stores.load(c.loadout, this.host.weapons, c.equipment);
    const missiles = stores.stations.flatMap((st) => st.weapon ? [st.weapon] : []);
    if (s.settings.weapons === 'guns' && missiles.length) throw new Error('This room is cannon only: take the missiles off (preset "Cannon only / clean").');
    if (s.settings.weapons === 'ir' && missiles.some((m) => m.seekerType !== 'ir')) throw new Error('This room allows IR missiles and the cannon only (preset "IR missiles").');
    const coopEnded = s.settings.mode === 'coop' && this.host.battle.scenario.state !== 'running';
    const wait = this.respawnIn();
    if (wait > 0 && !(coopEnded && s.isHost && opts?.nextRound)) throw new Error(`Respawn in ${Math.ceil(wait)} s.`);
    const me = s.player;
    const blocked = this.missionBlocks();
    if (blocked) throw new Error(blocked);
    const nextRound = coopEnded && (s.isHost || opts?.nextRound);
    if (!nextRound && me?.alive && !(me.ac.wow > 0 && me.ac.obs.V < 3)) throw new Error('You can take another aircraft once yours is lost, or stopped on the ground.');
  }

  /** co-op: one aircraft each per mission run (the host starts the next run once this one is over) — why not now, or null */
  missionBlocks(): string | null {
    const s = this.session, me = s?.player;
    if (!s || s.settings.mode !== 'coop' || !me || me.alive || this.host.battle.scenario.state !== 'running' || this.flewRun !== s.currentRun) return null;
    return s.isHost ? 'The mission is still running: the others fly on. Fly again when it ends.' : 'The mission is still running: you can fly again when it ends (the host starts the next run).';
  }

  /** a new aircraft has entered: the respawn clock stops */
  spawned(): void { this.lostAt = null; this.respawnOffered = false; this.flewRun = this.session?.currentRun ?? -2; }
}
