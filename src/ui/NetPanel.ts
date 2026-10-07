/**
 * The menu's Online section: a callsign and a relay server, then either a new room (its rules) or a room code to join;
 * once in a room, the room's code, rules and players, the teams, and (for its host) the limits.
 */
import { COOP_MISSIONS, GAME_MODES, cleanName, cleanSettings, teamsOf, type GameMode, type PeerInfo, type RoomSettings, type ScoreLine } from '../net/protocol';
import { roomsHttpUrl } from '../net/address';

const STORE_KEY = 'flightsim.online';
interface Stored { name?: string; server?: string; settings?: Partial<RoomSettings>; code?: string }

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
}

/** modes this version plays (the others come with the host-run world) */
const PLAYABLE: GameMode[] = ['ffa', 'duel', 'tdm', 'coop', 'pvp-ground'];

export class NetPanel {
  onCreate: (server: string, name: string, settings: RoomSettings) => void = () => {};
  onJoin: (server: string, name: string, code: string) => void = () => {};
  onLeave: () => void = () => {};
  onTeam: (team: number) => void = () => {};
  onSettings: (settings: RoomSettings) => void = () => {};
  private last = '';

  constructor(private readonly el: HTMLElement, defaultServer: string, aircraft: { id: string; name: string }[] = []) {
    let stored: Stored = {};
    try { stored = JSON.parse(localStorage.getItem(STORE_KEY) ?? '{}') as Stored; } catch { /* defaults */ }
    const s = cleanSettings(stored.settings);
    el.innerHTML = `
      <div class="spawn">
        <label>Callsign <input name="netName" type="text" maxlength="16" value="${escapeHtml(cleanName(stored.name ?? 'Pilot'))}"/></label>
        <label>Server <input name="netServer" type="text" value="${escapeHtml(stored.server ?? defaultServer)}"/></label>
      </div>
      <div class="net-desktop" ${window.flightSimHosting ? '' : 'hidden'}>
        <button class="net-button net-start-hosting" type="button">Start LAN hosting</button>
        <button class="net-button net-stop-hosting" type="button" hidden>Stop LAN hosting</button>
        <p class="hint net-hosting-info"></p>
      </div>
      <div class="net-offline">
        <h3>New room</h3>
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
          <label class="net-ai">AI skill <select name="netBotSkill"><option value="rookie">Rookie</option><option value="regular">Regular</option><option value="ace">Ace</option></select></label>
          <label class="net-ai">AI aircraft <select name="netBotType"><option value="random">Random</option>${aircraft.map((a) => `<option value="${escapeHtml(a.id)}">${escapeHtml(a.name)}</option>`).join('')}</select></label>
        </div>
        <p class="hint net-mode-note"></p>
        <p class="hint">The room flies in the weather and time of day set under Weather &amp; time. The room's creator hosts it: if the host leaves, the room ends.</p>
        <button class="net-button net-create" type="button">Create room</button>
        <h3>Join a room</h3>
        <div class="spawn">
          <label>Room code <input name="netCode" type="text" maxlength="6" value="${escapeHtml(stored.code ?? '')}" style="text-transform: uppercase"/></label>
          <label>&nbsp;<button class="net-button net-join" type="button">Join</button></label>
        </div>
        <div class="net-rooms"></div>
        <button class="net-button net-list" type="button">Rooms on this server</button>
      </div>
      <div class="net-online" hidden>
        <p class="net-room"></p>
        <div class="net-teams" hidden><button class="net-button" data-team="0" type="button">Join blue</button> <button class="net-button" data-team="1" type="button">Join red</button></div>
        <table class="keys net-roster"></table>
        <div class="net-host" hidden>
          <div class="spawn">
            <label>Kills to win <input name="netHostScore" type="number" min="0" max="999" step="1"/></label>
            <label>Time limit (min) <input name="netHostTime" type="number" min="0" max="240" step="5"/></label>
          </div>
          <button class="net-button net-apply" type="button">Apply to the room</button>
        </div>
        <button class="net-button net-leave" type="button">Leave the room</button>
      </div>
      <p class="hint net-status"></p>`;
    const set = (n: string, v: string | number) => { this.q<HTMLInputElement | HTMLSelectElement>(`[name="${n}"]`).value = String(v); };
    set('netMode', PLAYABLE.includes(s.mode) ? s.mode : 'ffa'); set('netMax', [2, 4, 6, 8].includes(s.maxPlayers) ? s.maxPlayers : 8);
    set('netScore', s.scoreLimit); set('netTime', s.timeLimit_min); set('netWeapons', s.weapons); set('netIdent', s.identification);
    set('netAlt', s.altitude_m); set('netRespawn', s.respawn_s);
    set('netMission', s.mission); set('netBots', s.bots); set('netBotSkill', s.botSkill); set('netBotType', aircraft.some((a) => a.id === s.botType) ? s.botType : 'random');
    this.q('[name="netMode"]').addEventListener('change', () => this.modeFields());
    this.modeFields();
    this.q('.net-create').addEventListener('click', () => { this.save(); this.onCreate(this.server, this.name, this.newSettings()); });
    this.q('.net-join').addEventListener('click', () => { this.save(); this.onJoin(this.server, this.name, this.code); });
    this.q('.net-leave').addEventListener('click', () => this.onLeave());
    this.q('.net-list').addEventListener('click', () => void this.listRooms());
    this.q('.net-start-hosting').addEventListener('click', () => void this.hostLocal());
    this.q('.net-stop-hosting').addEventListener('click', () => void this.stopLocal());
    this.q('.net-apply').addEventListener('click', () => {
      if (!this.view) return;
      const num = (n: string) => Number(this.q<HTMLInputElement>(`[name="${n}"]`).value);
      this.onSettings(cleanSettings({ ...this.view.settings, scoreLimit: num('netHostScore'), timeLimit_min: num('netHostTime') }));
    });
    el.querySelectorAll<HTMLButtonElement>('[data-team]').forEach((b) => b.addEventListener('click', () => this.onTeam(Number(b.dataset.team))));
  }

  private q<T extends HTMLElement = HTMLElement>(sel: string): T { return this.el.querySelector<T>(sel)!; }
  private async hostLocal(): Promise<void> {
    const api = window.flightSimHosting;
    if (!api) return;
    const button = this.q<HTMLButtonElement>('.net-start-hosting'); button.disabled = true;
    try {
      const server = await api.host();
      this.q<HTMLInputElement>('[name="netServer"]').value = `ws://localhost:${server.port}`;
      this.q('.net-hosting-info').textContent = `LAN server: ${server.addresses.map((ip) => `ws://${ip}:${server.port}`).join(' · ') || `ws://localhost:${server.port}`}`;
      button.hidden = true; this.q('.net-stop-hosting').hidden = false;
    } catch { this.q('.net-hosting-info').textContent = 'Cannot start LAN hosting.'; }
    finally { button.disabled = false; }
  }
  private async stopLocal(): Promise<void> {
    const button = this.q<HTMLButtonElement>('.net-stop-hosting'); button.disabled = true;
    try {
      await window.flightSimHosting?.stop();
      this.q('.net-hosting-info').textContent = 'LAN hosting stopped.';
      button.hidden = true; this.q('.net-start-hosting').hidden = false;
    } catch { this.q('.net-hosting-info').textContent = 'Cannot stop LAN hosting.'; }
    finally { button.disabled = false; }
  }

  /** the new room's fields its mode uses */
  private modeFields(): void {
    const mode = this.q<HTMLSelectElement>('[name="netMode"]').value as GameMode;
    this.el.querySelectorAll<HTMLElement>('.net-coop').forEach((e) => { e.hidden = mode !== 'coop'; });
    this.el.querySelectorAll<HTMLElement>('.net-bots').forEach((e) => { e.hidden = mode !== 'tdm' && mode !== 'pvp-ground'; });
    this.el.querySelectorAll<HTMLElement>('.net-ai').forEach((e) => { e.hidden = mode !== 'tdm' && mode !== 'coop' && mode !== 'pvp-ground'; });
    this.q('.net-mode-note').textContent = mode === 'coop'
      ? 'Everyone flies on one side against the host\'s AI. One aircraft each per mission run; the mission fails when every player is lost. When it ends, the host flies again to start the next run.'
      : mode === 'pvp-ground' ? 'Blue defends Southfield, red defends Northfield. Destroy enemy aircraft, columns and airfield buildings to score. Both sides have SAM and AAA cover.'
      : mode === 'tdm' ? 'Blue starts from the home base\'s side, red from Northfield\'s. The host\'s machine flies the AI aircraft.' : '';
  }
  get name(): string { return cleanName(this.q<HTMLInputElement>('[name="netName"]').value); }
  get server(): string { return this.q<HTMLInputElement>('[name="netServer"]').value.trim(); }
  get code(): string { return this.q<HTMLInputElement>('[name="netCode"]').value.trim().toUpperCase(); }

  /** the new room's rules (`weather`: the menu's) */
  private newSettings(): RoomSettings {
    const v = (n: string) => this.q<HTMLInputElement | HTMLSelectElement>(`[name="${n}"]`).value;
    const mode = v('netMode') as GameMode;
    return cleanSettings({ mode, maxPlayers: mode === 'duel' ? 2 : Number(v('netMax')), scoreLimit: Number(v('netScore')), timeLimit_min: Number(v('netTime')),
      weapons: v('netWeapons') as RoomSettings['weapons'], identification: v('netIdent') as RoomSettings['identification'], altitude_m: Number(v('netAlt')), respawn_s: Number(v('netRespawn')),
      mission: v('netMission') as RoomSettings['mission'], bots: Number(v('netBots')), botSkill: v('netBotSkill') as RoomSettings['botSkill'], botType: v('netBotType') });
  }

  private save(): void {
    try { localStorage.setItem(STORE_KEY, JSON.stringify({ name: this.name, server: this.server, settings: this.newSettings(), code: this.code } satisfies Stored)); } catch { /* not kept */ }
  }

  /** the LAN relay's open rooms (GET /rooms on the server's http address) */
  private async listRooms(): Promise<void> {
    const box = this.q('.net-rooms');
    try {
      const url = roomsHttpUrl(this.server);
      const res = await fetch(url);
      if (!res.ok) throw new Error('Room directory unavailable');
      const { rooms } = await res.json() as { rooms: { code: string; mode: string; players: number; max: number; host: string }[] };
      box.innerHTML = rooms.length ? `<table class="keys">${rooms.map((r) => `<tr><td><button class="net-button" data-code="${escapeHtml(r.code)}" type="button">${escapeHtml(r.code)}</button></td><td>${escapeHtml(GAME_MODES.find((m) => m.id === r.mode)?.label ?? r.mode)} · ${r.players}/${r.max} · ${escapeHtml(r.host)}</td></tr>`).join('')}</table>` : '<p class="hint">No open rooms on this server.</p>';
      box.querySelectorAll<HTMLButtonElement>('[data-code]').forEach((b) => b.addEventListener('click', () => { this.q<HTMLInputElement>('[name="netCode"]').value = b.dataset.code!; }));
    } catch { box.innerHTML = '<p class="hint">Cannot list the rooms (no LAN relay at that address).</p>'; }
  }

  private view: NetPanelView | null = null;
  /** redrawn when something changed */
  update(view: NetPanelView): void {
    const key = JSON.stringify(view);
    if (key === this.last) return;
    this.last = key; this.view = view;
    const open = view.state === 'open';
    this.q('.net-offline').hidden = open;
    this.q('.net-online').hidden = !open;
    this.q('.net-status').textContent = view.status;
    this.q<HTMLButtonElement>('.net-create').disabled = this.q<HTMLButtonElement>('.net-join').disabled = view.state === 'connecting';
    if (!open) return;
    const s = view.settings, mode = GAME_MODES.find((m) => m.id === s.mode);
    const extra = s.mode === 'coop' ? COOP_MISSIONS.find((m) => m.id === s.mission)?.label ?? s.mission
      : `${s.scoreLimit ? `${s.scoreLimit} kills to win` : 'no kill limit'} · ${s.timeLimit_min ? `${s.timeLimit_min} min` : 'no time limit'}${(s.mode === 'tdm' || s.mode === 'pvp-ground') && s.bots ? ` · ${s.bots} AI a side` : ''}`;
    this.q('.net-room').textContent = `Room ${view.room} · ${mode?.label ?? s.mode} · ${view.roster.length}/${s.maxPlayers} players · ${extra} · ${s.weapons === 'all' ? 'all weapons' : s.weapons === 'ir' ? 'IR missiles and cannon' : 'cannon only'}`;
    this.q('.net-teams').hidden = !teamsOf(s.mode) || s.mode === 'coop';
    const score = new Map(view.scores.map((x) => [x.slot, x]));
    this.q('.net-roster').innerHTML = `<tr><td>Pilot</td><td>Team</td><td>Kills</td><td>Deaths</td><td>Ping</td></tr>` + view.roster.map((p) =>
      `<tr><td>${escapeHtml(p.name)}${p.slot === view.slot ? ' (you)' : ''}${p.slot === view.hostSlot ? ' · host' : ''}</td><td>${teamsOf(s.mode) ? (p.team === 0 ? 'Blue' : 'Red') : '—'}</td><td>${score.get(p.slot)?.kills ?? 0}</td><td>${score.get(p.slot)?.deaths ?? 0}</td><td>${p.ping} ms</td></tr>`).join('');
    this.q('.net-host').hidden = !view.host;
    if (view.host) {
      const set = (n: string, v: number) => { const e = this.q<HTMLInputElement>(`[name="${n}"]`); if (document.activeElement !== e) e.value = String(v); };
      set('netHostScore', s.scoreLimit); set('netHostTime', s.timeLimit_min);
    }
  }
}

export function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}
