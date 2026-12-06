/** The room's score while Tab is held (as in War Thunder): every pilot's kills and losses, the teams, the clock. */
import { GAME_MODES, teamsOf, type MatchState, type PeerInfo, type RoomSettings, type ScoreLine } from '../net/protocol';
import { escapeHtml } from './NetPanel';

export class Scoreboard {
  readonly el: HTMLDivElement;
  private last = '';
  private readonly menu: HTMLElement | null;
  constructor(parent: HTMLElement) {
    this.el = document.createElement('div');
    this.el.className = 'scoreboard';
    this.el.hidden = true;
    this.menu = parent.querySelector('.menu');
    parent.appendChild(this.el);
  }
  get visible(): boolean { return !this.el.hidden && this.menu?.dataset.open !== 'true'; }
  set visible(v: boolean) { this.el.hidden = !v || this.menu?.dataset.open === 'true'; }

  /** `time`: the room clock (s) */
  update(room: string, settings: RoomSettings, scores: ScoreLine[], roster: PeerInfo[], match: MatchState, me: number, time: number, teamScores: number[] = [0, 0], mission = ''): void {
    if (this.el.hidden && match.state === 'running') return;
    const left = match.endsAt !== null ? Math.max(0, match.endsAt - time) : null;
    const clock = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
    const ping = new Map(roster.map((p) => [p.slot, p.ping]));
    const teams = teamsOf(settings.mode);
    const ground = settings.mode === 'pvp-ground' || settings.mode === 'coop';
    const row = (s: ScoreLine) => `<tr class="${s.slot === me ? 'me' : ''} ${teams ? (s.team === 0 ? 'blue' : 'red') : ''}"><td>${escapeHtml(s.name)}</td><td>${s.kills}</td>${ground ? `<td>${s.groundKills}</td>` : ''}<td>${s.deaths}</td>${teams ? `<td>${s.teamKills}</td>` : ''}<td>${s.score}</td><td>${ping.get(s.slot) ?? 0}</td></tr>`;
    const head = `<tr><th>Pilot</th><th>Kills</th>${ground ? '<th>Ground targets</th>' : ''}<th>Losses</th>${teams ? '<th>Team kills</th>' : ''}<th>Score</th><th>Ping</th></tr>`;
    const sorted = [...scores].sort((a, b) => b.score - a.score || a.deaths - b.deaths);
    let body: string;
    if (teams) {
      body = [0, 1].map((t) => {
        const list = sorted.filter((s) => s.team === t), total = teamScores[t] ?? list.reduce((a, s) => a + s.score, 0);
        return `<h3 class="${t === 0 ? 'blue' : 'red'}">${t === 0 ? 'Blue' : 'Red'} · ${total}</h3><table>${head}${list.map(row).join('')}</table>`;
      }).join('');
    } else body = `<table>${head}${sorted.map(row).join('')}</table>`;
    const winner = match.state === 'ended'
      ? `<p class="result">${match.winner === null ? 'DRAW' : teams ? `${match.winner === 0 ? 'BLUE' : 'RED'} TEAM WINS` : `${escapeHtml(scores.find((s) => s.slot === match.winner)?.name ?? '')} WINS`}${match.restartAt !== null ? ` · NEXT ROUND IN ${Math.max(0, Math.ceil(match.restartAt - time))} s` : ''}</p>` : '';
    const html = `${mission ? `<p class="result">${escapeHtml(mission)}</p>` : ''}<h2>Room ${escapeHtml(room)} · ${GAME_MODES.find((m) => m.id === settings.mode)?.label ?? settings.mode} · round ${match.round}${left !== null ? ` · ${clock(left)} left` : ''}${settings.scoreLimit ? ` · ${settings.scoreLimit} to win` : ''}</h2>${winner}${body}`;
    if (html !== this.last) { this.el.innerHTML = html; this.last = html; }
  }
}
