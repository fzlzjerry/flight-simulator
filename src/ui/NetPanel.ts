/**
 * The menu's Online section: a callsign and a relay server, then either a new room (its rules) or a room code to join;
 * once in a room, the room's code, rules and players, the teams, and (for its host) the limits.
 */
import { COOP_MISSIONS, GAME_MODES, cleanName, cleanSettings, teamsOf, type GameMode, type PeerInfo, type RoomSettings, type RoundResult, type ScoreLine } from '../net/protocol';
import { relayUrl, roomsHttpUrl } from '../net/address';

const STORE_KEY = 'flightsim.online';
interface Stored { name?: string; server?: string; hostServer?: string; settings?: Partial<RoomSettings>; code?: string }

export interface NetPanelView {
  state: 'offline' | 'connecting' | 'open';
  status: string;
  room: string;
  /** this player hosts the room */
  host: boolean;
  hostSlot: number;
  slot: number;
  settings: RoomSettings;
  roster: PeerInfo[];
  scores: ScoreLine[];
  lastRound?: RoundResult;
  coopState?: 'running' | 'complete' | 'failed';
}

/** modes this version plays (the others come with the host-run world) */
const PLAYABLE: GameMode[] = ['ffa', 'duel', 'tdm', 'coop', 'pvp-ground'];
const usesBots = (mode: GameMode) => mode === 'tdm' || mode === 'pvp-ground';
const teamName = (team: number) => team === 0 ? 'Blue' : 'Red';

export class NetPanel {
  onCreate: (server: string, name: string, settings: RoomSettings) => void = () => {};
  onJoin: (server: string, name: string, code: string) => void = () => {};
  onLeave: () => void = () => {};
  onTeam: (team: number) => void = () => {};
  onSettings: (settings: RoomSettings) => void = () => {};
  onNextRound?: () => void;
  private entry: 'join' | 'host' = 'join';
  private connectedServer = '';
  private lan: { local: string; share: string } | null = null;
  private directoryRequest = 0;
  private last = '';
  private rulesKey = '';

  constructor(private readonly el: HTMLElement, defaultServer: string, aircraft: { id: string; name: string }[] = []) {
    let stored: Stored = {};
    try { stored = JSON.parse(localStorage.getItem(STORE_KEY) ?? '{}') as Stored; } catch { /* defaults */ }
    const s = cleanSettings(stored.settings);
    el.innerHTML = `
      <div class="net-offline">
        <div class="spawn">
        <label>Callsign <input name="netName" type="text" maxlength="16" value="${escapeHtml(cleanName(stored.name ?? 'Pilot'))}"/></label>
        </div>
        <div role="group" aria-label="Room entry">
          <button type="button" class="net-button net-join-entry" aria-pressed="true">Join a room</button>
          <button type="button" class="net-button net-host-entry" aria-pressed="false">Host a room</button>
        </div>
        <div class="net-join-fields">
          <div class="spawn">
            <label>Join server address <input name="netServer" type="text" value="${escapeHtml(stored.server ?? defaultServer)}"/></label>
            <label>Room code <input name="netCode" type="text" maxlength="6" value="${escapeHtml(stored.code ?? '')}" style="text-transform: uppercase"/></label>
          </div>
          <button class="net-button net-join" type="button">Join room</button>
          <button class="net-button net-list" type="button">Rooms on this server</button>
          <div class="net-rooms"></div>
        </div>
        <div class="net-host-fields" hidden>
        <div class="spawn">
          <label>Host server address <input name="netHostServer" type="text" value="${escapeHtml(stored.hostServer ?? stored.server ?? defaultServer)}"/></label>
        </div>
      <div class="net-desktop" ${window.flightSimHosting ? '' : 'hidden'}>
        <button class="net-button net-start-hosting" type="button">Start LAN hosting</button>
        <button class="net-button net-stop-hosting" type="button" hidden>Stop LAN hosting</button>
        <p class="hint net-hosting-info"></p>
      </div>
        <h3>Room rules</h3>
        <div class="spawn">
          <label>Mode <select name="netMode">${GAME_MODES.map((m) => `<option value="${m.id}" ${PLAYABLE.includes(m.id) ? '' : 'disabled'}>${m.label}</option>`).join('')}</select></label>
          <label>Players <select name="netMax">${[2, 4, 6, 8].map((n) => `<option value="${n}">${n}</option>`).join('')}</select></label>
          <label>Kills to win <input name="netScore" type="number" min="0" max="999" step="1"/></label>
          <label>Time limit (min) <input name="netTime" type="number" min="0" max="240" step="5"/></label>
          <label>Air-to-air weapons <select name="netWeapons"><option value="all">All</option><option value="ir">IR missiles and cannon</option><option value="guns">Cannon only</option></select></label>
          <label>Identification <select name="netIdent"><option value="briefed">Briefed (hostiles known)</option><option value="realistic">Realistic (IFF, eyes, attacks)</option></select></label>
          <label>Start altitude (m) <input name="netAlt" type="number" min="300" max="15000" step="500"/></label>
          <label>Respawn delay (s) <input name="netRespawn" type="number" min="0" max="120" step="1"/></label>
          <label class="net-coop">Co-op mission <select name="netMission">${COOP_MISSIONS.map((m) => `<option value="${m.id}">${m.label}</option>`).join('')}</select></label>
          <label class="net-bots">AI aircraft per team <select name="netBots">${[0, 1, 2, 3, 4].map((n) => `<option value="${n}">${n || 'None'}</option>`).join('')}</select></label>
          <label class="net-bots"><span>Balance teams with AI</span><input name="netBalanceBots" type="checkbox"/></label>
          <label class="net-ai">AI skill <select name="netBotSkill"><option value="rookie">Rookie</option><option value="regular">Regular</option><option value="ace">Ace</option></select></label>
          <label class="net-ai">AI aircraft <select name="netBotType"><option value="random">Random</option>${aircraft.map((a) => `<option value="${escapeHtml(a.id)}">${escapeHtml(a.name)}</option>`).join('')}</select></label>
        </div>
        <p class="hint net-mode-note"></p>
        <p class="hint">The room flies in the weather and time of day set under Weather &amp; time. The room's creator hosts it: if the host leaves, the room ends.</p>
        <button class="net-button net-create" type="button">Create room</button>
        </div>
      </div>
      <div class="net-online" hidden>
        <p class="net-room"></p>
        <button class="net-button net-copy" type="button">Copy invitation</button>
        <input class="net-invitation" aria-label="Room invitation" type="text" size="52" style="max-width:100%;box-sizing:border-box" readonly hidden/>
        <span class="hint net-copy-status" role="status"></span>
        <div class="net-teams" hidden><button class="net-button" data-team="0" type="button">Join blue</button> <button class="net-button" data-team="1" type="button">Join red</button></div>
        <table class="keys net-roster"></table>
        <details class="net-last-round" hidden>
          <summary class="net-round-summary"></summary>
          <table class="keys net-round-scores"></table>
        </details>
        <div class="net-host" hidden>
          <div class="spawn">
            <label>Kills to win <input name="netHostScore" type="number" min="0" max="999" step="1"/></label>
            <label>Time limit (min) <input name="netHostTime" type="number" min="0" max="240" step="5"/></label>
            <label class="net-host-balance"><span>Balance teams with AI</span><input name="netHostBalance" type="checkbox"/></label>
          </div>
          <button class="net-button net-apply" type="button">Apply to the room</button>
          <button class="net-button net-next-round" type="button" hidden>Start next co-op round</button>
        </div>
        <button class="net-button net-leave" type="button">Leave the room</button>
      </div>
      <p class="hint net-status"></p>`;
    const set = (n: string, v: string | number) => { this.q<HTMLInputElement | HTMLSelectElement>(`[name="${n}"]`).value = String(v); };
    set('netMode', PLAYABLE.includes(s.mode) ? s.mode : 'ffa'); set('netMax', [2, 4, 6, 8].includes(s.maxPlayers) ? s.maxPlayers : 8);
    set('netScore', s.scoreLimit); set('netTime', s.timeLimit_min); set('netWeapons', s.weapons); set('netIdent', s.identification);
    set('netAlt', s.altitude_m); set('netRespawn', s.respawn_s);
    set('netMission', s.mission); set('netBots', s.bots); set('netBotSkill', s.botSkill); set('netBotType', aircraft.some((a) => a.id === s.botType) ? s.botType : 'random');
    this.q<HTMLInputElement>('[name="netBalanceBots"]').checked = !!s.balanceBots;
    this.q('.net-host-entry').addEventListener('click', () => this.selectEntry('host'));
    this.q('.net-join-entry').addEventListener('click', () => this.selectEntry('join'));
    this.q('[name="netServer"]').addEventListener('input', () => { this.directoryRequest++; this.q('.net-rooms').textContent = ''; });
    this.q('[name="netMode"]').addEventListener('change', () => this.modeFields());
    this.modeFields();
    this.q('.net-create').addEventListener('click', () => {
      this.connectedServer = this.address('host'); this.save(); this.onCreate(this.connectedServer, this.name, this.newSettings());
    });
    this.q('.net-join').addEventListener('click', () => {
      this.connectedServer = this.address('join'); this.save(); this.onJoin(this.connectedServer, this.name, this.code);
    });
    this.q('.net-leave').addEventListener('click', () => this.onLeave());
    this.q('.net-list').addEventListener('click', () => void this.listRooms());
    this.q('.net-copy').addEventListener('click', () => void this.copyInvitation());
    this.q('.net-next-round').addEventListener('click', () => { if (this.canStartNext(this.view)) this.onNextRound?.(); });
    this.q('.net-start-hosting').addEventListener('click', () => void this.hostLocal());
    this.q('.net-stop-hosting').addEventListener('click', () => void this.stopLocal());
    this.q('.net-apply').addEventListener('click', () => {
      if (this.view?.state !== 'open' || !this.view.host) return;
      const num = (n: string) => Number(this.q<HTMLInputElement>(`[name="${n}"]`).value);
      this.onSettings(cleanSettings({ ...this.view.settings, scoreLimit: num('netHostScore'), timeLimit_min: num('netHostTime'),
        balanceBots: usesBots(this.view.settings.mode) && this.q<HTMLInputElement>('[name="netHostBalance"]').checked }));
    });
    el.querySelectorAll<HTMLButtonElement>('[data-team]').forEach((b) => b.addEventListener('click', () => this.onTeam(Number(b.dataset.team))));
  }

  private q<T extends HTMLElement = HTMLElement>(sel: string): T { return this.el.querySelector<T>(sel)!; }
  private selectEntry(entry: 'join' | 'host'): void {
    this.entry = entry;
    for (const kind of ['host', 'join']) {
      this.q(`.net-${kind}-fields`).hidden = kind !== entry;
      this.q(`.net-${kind}-entry`).setAttribute('aria-pressed', String(kind === entry));
    }
  }
  private canStartNext(v: NetPanelView | null): boolean {
    return !!this.onNextRound && v?.state === 'open' && v.host && v.settings.mode === 'coop' && (v.coopState === 'complete' || v.coopState === 'failed');
  }
  private async copyInvitation(): Promise<void> {
    const view = this.view;
    if (view?.state !== 'open') return;
    const relay = new URL(relayUrl(this.connectedServer || this.server)).origin;
    const address = this.lan?.local === relay ? this.lan.share : relay;
    const invitation = `Server: ${address} · Room code: ${view.room}`;
    const field = this.q<HTMLInputElement>('.net-invitation'), status = this.q('.net-copy-status');
    try {
      await navigator.clipboard.writeText(invitation);
      if (this.view?.state !== 'open' || this.view.room !== view.room) return;
      field.hidden = true; status.textContent = 'Invitation copied.';
    } catch {
      if (this.view?.state !== 'open' || this.view.room !== view.room) return;
      field.value = invitation; field.hidden = false; field.focus(); field.select();
      status.textContent = 'Copy the selected invitation.';
    }
  }
  private async hostLocal(): Promise<void> {
    const api = window.flightSimHosting;
    if (!api) return;
    const button = this.q<HTMLButtonElement>('.net-start-hosting'); button.disabled = true;
    try {
      const server = await api.host();
      const local = `ws://localhost:${server.port}`;
      this.lan = { local, share: server.addresses.length ? `ws://${server.addresses[0]}:${server.port}` : local };
      this.q<HTMLInputElement>('[name="netHostServer"]').value = local;
      this.q('.net-hosting-info').textContent = `LAN server: ${server.addresses.map((ip) => `ws://${ip}:${server.port}`).join(' · ') || `ws://localhost:${server.port}`}`;
      button.hidden = true; this.q('.net-stop-hosting').hidden = false;
    } catch { this.q('.net-hosting-info').textContent = 'Cannot start LAN hosting.'; }
    finally { button.disabled = false; }
  }
  private async stopLocal(): Promise<void> {
    const button = this.q<HTMLButtonElement>('.net-stop-hosting'); button.disabled = true;
    try {
      await window.flightSimHosting?.stop();
      this.lan = null;
      this.q('.net-hosting-info').textContent = 'LAN hosting stopped.';
      button.hidden = true; this.q('.net-start-hosting').hidden = false;
    } catch { this.q('.net-hosting-info').textContent = 'Cannot stop LAN hosting.'; }
    finally { button.disabled = false; }
  }

  /** the new room's fields its mode uses */
  private modeFields(): void {
    const mode = this.q<HTMLSelectElement>('[name="netMode"]').value as GameMode;
    this.el.querySelectorAll<HTMLElement>('.net-coop').forEach((e) => { e.hidden = mode !== 'coop'; });
    this.el.querySelectorAll<HTMLElement>('.net-bots').forEach((e) => { e.hidden = !usesBots(mode); });
    this.el.querySelectorAll<HTMLElement>('.net-ai').forEach((e) => { e.hidden = mode !== 'tdm' && mode !== 'coop' && mode !== 'pvp-ground'; });
    this.q('.net-mode-note').textContent = mode === 'coop'
      ? 'Everyone flies on one side against the host\'s AI. One aircraft each per mission run; the mission fails when every player is lost. When it ends, the host flies again to start the next run.'
      : mode === 'pvp-ground' ? 'Blue defends Southfield, red defends Northfield. Destroy enemy aircraft, columns and airfield buildings to score. Both sides have SAM and AAA cover.'
      : mode === 'tdm' ? 'Blue starts from the home base\'s side, red from Northfield\'s. The host\'s machine flies the AI aircraft.' : '';
  }
  get name(): string { return cleanName(this.q<HTMLInputElement>('[name="netName"]').value); }
  private address(entry: 'join' | 'host'): string { return this.q<HTMLInputElement>(entry === 'join' ? '[name="netServer"]' : '[name="netHostServer"]').value.trim(); }
  get server(): string { return this.address(this.entry); }
  get code(): string { return this.q<HTMLInputElement>('[name="netCode"]').value.trim().toUpperCase(); }

  /** the new room's rules (`weather`: the menu's) */
  private newSettings(): RoomSettings {
    const v = (n: string) => this.q<HTMLInputElement | HTMLSelectElement>(`[name="${n}"]`).value;
    const mode = v('netMode') as GameMode;
    return cleanSettings({ mode, maxPlayers: mode === 'duel' ? 2 : Number(v('netMax')), scoreLimit: Number(v('netScore')), timeLimit_min: Number(v('netTime')),
      weapons: v('netWeapons') as RoomSettings['weapons'], identification: v('netIdent') as RoomSettings['identification'], altitude_m: Number(v('netAlt')), respawn_s: Number(v('netRespawn')),
      mission: v('netMission') as RoomSettings['mission'], bots: Number(v('netBots')), balanceBots: usesBots(mode) && this.q<HTMLInputElement>('[name="netBalanceBots"]').checked,
      botSkill: v('netBotSkill') as RoomSettings['botSkill'], botType: v('netBotType') });
  }

  private save(): void {
    try { localStorage.setItem(STORE_KEY, JSON.stringify({ name: this.name, server: this.address('join'), hostServer: this.address('host'), settings: this.newSettings(), code: this.code } satisfies Stored)); } catch { /* not kept */ }
  }

  /** the LAN relay's open rooms (GET /rooms on the server's http address) */
  private async listRooms(): Promise<void> {
    const box = this.q('.net-rooms'), server = this.address('join'), request = ++this.directoryRequest;
    box.textContent = 'Looking for rooms…';
    try {
      const url = roomsHttpUrl(server);
      const res = await fetch(url);
      if (!res.ok) throw new Error('Room directory unavailable');
      const { rooms } = await res.json() as { rooms: { code: string; mode: string; players: number; max: number; host: string }[] };
      if (request !== this.directoryRequest) return;
      box.innerHTML = rooms.length ? `<table class="keys">${rooms.map((r) => `<tr><td><button class="net-button" data-code="${escapeHtml(r.code)}" type="button">${escapeHtml(r.code)}</button></td><td>${escapeHtml(GAME_MODES.find((m) => m.id === r.mode)?.label ?? r.mode)} · ${Number(r.players)}/${Number(r.max)} · ${escapeHtml(r.host)}</td></tr>`).join('')}</table>` : '<p class="hint">No open rooms on this server.</p>';
      box.querySelectorAll<HTMLButtonElement>('[data-code]').forEach((b) => b.addEventListener('click', () => {
        this.q<HTMLInputElement>('[name="netServer"]').value = server;
        this.q<HTMLInputElement>('[name="netCode"]').value = b.dataset.code!;
        this.q('.net-join').focus();
      }));
    } catch { if (request === this.directoryRequest) box.textContent = 'Cannot list rooms. Check the server address, or join with a room code.'; }
  }

  private view: NetPanelView | null = null;
  private showRound(round: RoundResult | undefined, teams: boolean): void {
    const section = this.q<HTMLDetailsElement>('.net-last-round');
    section.hidden = !round;
    if (!round) { section.open = false; return; }
    const winner = round.winner === null ? 'Draw' : teams ? `${teamName(round.winner)} won`
      : `${round.scores.find((p) => p.slot === round.winner)?.name ?? `Pilot #${round.winner}`} won`;
    this.q('.net-round-summary').textContent = `Round ${round.round}: ${winner}${teams ? ` · Blue ${round.teams[0] ?? 0} / Red ${round.teams[1] ?? 0}` : ''}`;
    this.q('.net-round-scores').innerHTML = '<tr><th>Pilot</th><th>Score</th><th>Losses</th></tr>' +
      [...round.scores].sort((a, b) => b.score - a.score || a.deaths - b.deaths).map((p) =>
        `<tr><td>${escapeHtml(p.name)}${p.left ? ' (left)' : ''}</td><td>${p.score}</td><td>${p.deaths}</td></tr>`).join('');
  }
  /** redrawn when something changed */
  update(view: NetPanelView): void {
    const next = this.canStartNext(view);
    const key = JSON.stringify(view) + next;
    if (key === this.last) return;
    const previous = this.view;
    this.last = key; this.view = view;
    const open = view.state === 'open';
    const rules = open ? view.settings : null, rulesKey = JSON.stringify(rules);
    if (rulesKey !== this.rulesKey) {
      this.rulesKey = rulesKey;
      this.el.dispatchEvent(new CustomEvent('room-rules', { detail: rules, bubbles: true }));
    }
    const changedRoom = previous?.state !== 'open' || previous.room !== view.room;
    if (!open || changedRoom) {
      this.q('.net-invitation').hidden = true; this.q('.net-copy-status').textContent = '';
      this.q<HTMLDetailsElement>('.net-last-round').open = false;
    }
    this.q('.net-offline').hidden = open;
    this.q('.net-online').hidden = !open;
    this.q('.net-status').textContent = view.status;
    this.q<HTMLButtonElement>('.net-create').disabled = this.q<HTMLButtonElement>('.net-join').disabled = view.state === 'connecting';
    this.q('.net-next-round').hidden = !next;
    if (!open) return;
    const s = view.settings, mode = GAME_MODES.find((m) => m.id === s.mode);
    const extra = s.mode === 'coop' ? COOP_MISSIONS.find((m) => m.id === s.mission)?.label ?? s.mission
      : `${s.scoreLimit ? `${s.scoreLimit} kills to win` : 'no kill limit'} · ${s.timeLimit_min ? `${s.timeLimit_min} min` : 'no time limit'}${usesBots(s.mode) && s.bots ? s.balanceBots ? ` · ${2 * s.bots} AI balance the teams` : ` · ${s.bots} AI a side` : ''}`;
    this.q('.net-room').textContent = `Room ${view.room} · ${mode?.label ?? s.mode} · ${view.roster.length}/${s.maxPlayers} players · ${extra} · ${s.weapons === 'all' ? 'all weapons' : s.weapons === 'ir' ? 'IR missiles and cannon' : 'cannon only'}`;
    this.q('.net-teams').hidden = !teamsOf(s.mode) || s.mode === 'coop';
    const score = new Map(view.scores.map((x) => [x.slot, x]));
    this.q('.net-roster').innerHTML = `<tr><td>Pilot</td><td>Team</td><td>Kills</td><td>Deaths</td><td>Ping</td></tr>` + view.roster.map((p) =>
      `<tr><td>${escapeHtml(p.name)}${p.slot === view.slot ? ' (you)' : ''}${p.slot === view.hostSlot ? ' · host' : ''}</td><td>${teamsOf(s.mode) ? teamName(p.team) + (p.pendingTeam !== undefined ? ` → ${teamName(p.pendingTeam)} (queued)` : '') : '—'}</td><td>${score.get(p.slot)?.kills ?? 0}</td><td>${score.get(p.slot)?.deaths ?? 0}</td><td>${p.ping} ms</td></tr>`).join('');
    this.showRound(view.lastRound, teamsOf(s.mode));
    this.q('.net-host').hidden = !view.host;
    this.q('.net-host-balance').hidden = !usesBots(s.mode);
    if (view.host) {
      const prev = changedRoom || !previous?.host ? undefined : previous.settings;
      if (s.scoreLimit !== prev?.scoreLimit) this.q<HTMLInputElement>('[name="netHostScore"]').value = String(s.scoreLimit);
      if (s.timeLimit_min !== prev?.timeLimit_min) this.q<HTMLInputElement>('[name="netHostTime"]').value = String(s.timeLimit_min);
      if (!prev || s.balanceBots !== prev.balanceBots) this.q<HTMLInputElement>('[name="netHostBalance"]').checked = !!s.balanceBots;
    }
  }
}

export function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}
