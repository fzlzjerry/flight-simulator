/**
 * Online: the chat (Enter to the team, ⇧Enter to everyone, as in War Thunder) and the kill feed. Lines fade after a
 * while; typing goes to the input box, never to the flight controls.
 */
import { escapeHtml } from './NetPanel';

export interface ChatEntry { key: string; html: string; time: number }

export class ChatBox {
  readonly el: HTMLDivElement;
  private readonly log: HTMLDivElement;
  private readonly feed: HTMLDivElement;
  private readonly form: HTMLFormElement;
  private readonly input: HTMLInputElement;
  private readonly label: HTMLSpanElement;
  private team = true;
  onSend: (text: string, team: boolean) => void = () => {};
  onClose: () => void = () => {};

  constructor(parent: HTMLElement) {
    this.el = document.createElement('div');
    this.el.className = 'chatbox';
    this.el.innerHTML = `<div class="killfeed"></div><div class="chatpane"><div class="chatlog"></div><form class="chatform" hidden><span class="chatto"></span><input type="text" maxlength="200" autocomplete="off"/></form></div>`;
    parent.appendChild(this.el);
    this.feed = this.el.querySelector('.killfeed')!;
    this.log = this.el.querySelector('.chatlog')!;
    this.form = this.el.querySelector('.chatform')!;
    this.input = this.el.querySelector('input')!;
    this.label = this.el.querySelector('.chatto')!;
    this.form.addEventListener('submit', (e) => {
      e.preventDefault();
      const text = this.input.value.trim();
      if (text) this.onSend(text, this.team);
      this.close();
    });
    this.input.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.preventDefault(); this.close(); } e.stopPropagation(); });
    this.input.addEventListener('blur', () => { if (!this.form.hidden) this.close(); });
  }

  get typing(): boolean { return !this.form.hidden; }

  open(team: boolean): void {
    this.team = team;
    this.label.textContent = team ? '[TEAM]' : '[ALL]';
    this.form.hidden = false;
    this.input.value = '';
    this.input.focus();
  }
  close(): void {
    if (this.form.hidden) return;
    this.form.hidden = true;
    this.input.blur();
    this.onClose();
  }

  private shownLog = '';
  private shownFeed = '';
  /** the latest lines (each fades 12 s after it came; all shown while typing) */
  update(chat: ChatEntry[], feed: ChatEntry[], now: number): void {
    const keep = (list: ChatEntry[], n: number, age: number) => list.filter((l) => this.typing || now - l.time < age).slice(-n);
    const log = keep(chat, 8, 12).map((l) => `<p>${l.html}</p>`).join('');
    const kills = keep(feed, 5, 10).map((l) => `<p>${l.html}</p>`).join('');
    if (log !== this.shownLog) { this.log.innerHTML = log; this.shownLog = log; }
    if (kills !== this.shownFeed) { this.feed.innerHTML = kills; this.shownFeed = kills; }
  }
}

export const chatLine = (name: string, text: string, team: boolean, teamClass: string): string =>
  `<span class="who ${teamClass}">${team ? '[TEAM] ' : ''}<span data-no-i18n="true">${escapeHtml(name)}</span>:</span> <span data-no-i18n="true">${escapeHtml(text)}</span>`;
