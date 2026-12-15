import type { WingmanOrderKind, WingmanOrderSnapshot } from '../control/WingmanOrders';
import { WingmanRecipients } from '../control/WingmanOrders';
import type { RadioCall } from '../control/WingmanRadio';
import { actionKey } from '../input/bindings';
import type { Action } from '../input/bindings';
import { capturePanelEscape } from './EngagementPanel';

export type WingmanCommand = WingmanOrderKind | 'return';
export const WINGMAN_COMMANDS: readonly { action: Action; kind: WingmanCommand; label: string }[] = [
  { action: 'radarRange', kind: 'rejoin', label: 'Rejoin formation' }, { action: 'radarMode', kind: 'attack', label: 'Attack selected air contact' },
  { action: 'radarAcm', kind: 'cover', label: 'Cover me' }, { action: 'radarScan', kind: 'holdFire', label: 'Hold fire' }, { action: 'targetNext', kind: 'engage', label: 'Free engagement' },
  { action: 'sensorSource', kind: 'return', label: 'Return, service and rejoin' },
  { action: 'hmd', kind: 'attackGround', label: 'Attack ground / ship target' },
  { action: 'jammer', kind: 'sead', label: 'Suppress enemy SAMs (SEAD)' },
  { action: 'towedDecoy', kind: 'buddyLase', label: 'Buddy-lase my ground target' },
];
/** Drain all command presses so a second key in this frame cannot leak into the radar after the panel closes. */
export function takeWingmanCommand(consume: (action: Action) => boolean): WingmanCommand | null {
  let picked: WingmanCommand | null = null;
  for (const command of WINGMAN_COMMANDS) if (consume(command.action) && picked === null) picked = command.kind;
  return picked;
}
export interface WingmanRow { id: number; name: string; fuel: number | null; missiles: number | null; bombs?: number | null; gun: number | null; order: WingmanOrderSnapshot | null; connected?: boolean; activity?: string }

/** An on-demand command card. Its numbers are routed before the radar controls while it is open. */
export class WingmanPanel {
  readonly el = document.createElement('section');
  readonly recipients = new WingmanRecipients();
  onCommand: (command: WingmanCommand) => void = () => {};
  onInteraction: () => void = () => {};
  private readonly title = document.createElement('h2');
  private readonly note = document.createElement('p');
  private readonly commandButtons = new Map<WingmanCommand, HTMLButtonElement>();
  private returnAvailable = true;
  private releaseEscape?: () => void;
  private readonly target = document.createElement('p');
  private readonly roster = document.createElement('div');
  private readonly recipientButtons = document.createElement('div');
  private readonly radio = document.createElement('div');
  private rows: readonly WingmanRow[] = [];
  private recipientsStamp = '';
  private stamp = '';
  constructor(parent: HTMLElement) {
    this.el.className = 'wingman-panel'; this.el.hidden = true; this.el.tabIndex = -1; this.el.setAttribute('aria-label', 'Wingman commands');
    this.el.addEventListener('pointerdown', () => this.onInteraction());
    this.el.addEventListener('keydown', (event) => {
      if (event.target instanceof HTMLButtonElement && (event.key === 'Enter' || event.key === ' ')) { event.stopPropagation(); this.onInteraction(); }
    });
    const close = document.createElement('button'); close.type = 'button'; close.className = 'panel-close'; close.textContent = 'Close'; close.addEventListener('click', () => { this.onInteraction(); this.hide(); });
    this.recipientButtons.className = 'wingman-recipients'; this.recipientButtons.setAttribute('aria-label', 'Command recipients');
    const commands = document.createElement('ol');
    for (const command of WINGMAN_COMMANDS) {
      const row = document.createElement('li'), button = document.createElement('button'); button.type = 'button';
      this.commandButtons.set(command.kind, button);
      button.addEventListener('click', () => this.onCommand(command.kind)); row.append(button); commands.append(row);
    }
    this.note.className = 'wingman-note';
    this.radio.className = 'wingman-radio';
    this.refreshKeys();
    this.el.append(close, this.title, this.note, this.recipientButtons, this.target, commands, this.roster, this.radio); parent.append(this.el);
  }
  refreshKeys(): void {
    this.title.textContent = `WINGMEN · ${actionKey('wingmanMenu')} CLOSE`;
    this.note.textContent = `${actionKey('panelPrevious')} / ${actionKey('panelNext')} choose a recipient; ${actionKey('countermeasureType')} selects all. Defence and support of missiles already launched take priority.`;
    for (const command of WINGMAN_COMMANDS) {
      const button = this.commandButtons.get(command.kind)!;
      button.disabled = command.kind === 'return' && !this.returnAvailable;
      button.textContent = `${actionKey(command.action)}  ${command.label}${button.disabled ? ' · UNAVAILABLE' : ''}`;
    }
  }
  get visible(): boolean { return !this.el.hidden; }
  toggle(): void {
    if (this.visible) { this.hide(); return; }
    this.el.hidden = false; this.releaseEscape = capturePanelEscape(this.el, () => { this.onInteraction(); this.hide(); });
    this.el.focus({ preventScroll: true }); this.stamp = '';
  }
  hide(): void {
    this.releaseEscape?.(); this.releaseEscape = undefined;
    this.el.hidden = true; if (this.el.contains(document.activeElement)) (document.activeElement as HTMLElement).blur();
  }
  reset(): void { this.hide(); this.recipients.reset(); this.rows = []; this.stamp = this.recipientsStamp = ''; }
  cycleRecipient(direction: number): void { this.recipients.cycle(this.rows.map((row) => row.id), direction); this.renderRecipients(); }
  selectAll(): void { this.recipients.reset(); this.renderRecipients(); }
  scroll(pixels: number): void { this.el.scrollTop += pixels; }
  update(rows: readonly WingmanRow[], targetName: string | null, history: readonly RadioCall[] = [], returnAvailable = true, groundTargetName: string | null = null): void {
    this.rows = rows;
    if (returnAvailable !== this.returnAvailable) { this.returnAvailable = returnAvailable; this.refreshKeys(); }
    if (!this.visible) return;
    this.renderRecipients();
    const stamp = JSON.stringify([rows.map((row) => ({ ...row, fuel: row.fuel === null ? null : Math.round(row.fuel * 100) })), targetName, groundTargetName, history.at(-1)?.id]);
    if (stamp === this.stamp) return;
    this.stamp = stamp;
    const parts: string[] = [];
    if (targetName) parts.push(`AIR: ${targetName}`);
    if (groundTargetName) parts.push(`GROUND: ${groundTargetName}`);
    this.target.textContent = parts.length
      ? `SELECTED TARGETS · ${parts.join(' · ')}`
      : 'NEXT ATTACK: select an identified air contact (or A/G target for strike/SEAD/lase).';
    if (!rows.length) this.roster.textContent = 'No available wingmen. Choose Wingman combat, or add Wingmen under Spawn & opponents.';
    else this.roster.replaceChildren(...rows.map((row) => {
      const block = document.createElement('p'); block.className = 'wingman-status';
      const name = document.createElement('strong'); name.textContent = `${row.name} · ${row.connected === false ? 'RADIO UNAVAILABLE' : row.order?.status ?? 'UNAVAILABLE'}`;
      if (row.connected === false || !row.order) {
        const state = document.createElement('span'); state.textContent = 'No current status report.\nFUEL — · MSL — · GUN —'; block.append(name, state); return block;
      }
      const order = row.order;
      const intent = WINGMAN_COMMANDS.find((command) => command.kind === order.kind)?.label.toUpperCase() ?? order.kind.toUpperCase();
      const bombText = row.bombs ? ` · A/G ${row.bombs}` : '';
      const targetSuffix = order.targetId !== null && order.kind === 'attack' ? ` TN${order.targetId}` : '';
      const state = document.createElement('span'); state.textContent = `ORDER: ${intent}${targetSuffix}\n${row.order.reason}${row.activity ? ` · ${row.activity}` : ''}\nFUEL ${row.fuel === null ? '—' : `${Math.round(row.fuel * 100)}%`} · MSL ${row.missiles ?? '—'}${bombText} · GUN ${row.gun ?? '—'}`;
      block.append(name, state); return block;
    }));
    this.radio.replaceChildren(...history.slice(-6).map((call) => { const line = document.createElement('p'); line.textContent = `${Math.floor(call.time)}s · ${call.name}: ${call.text}`; return line; }));
  }
  private renderRecipients(): void {
    const stamp = JSON.stringify([this.rows.map((row) => [row.id, row.name]), this.recipients.selectedId]);
    if (stamp === this.recipientsStamp) return;
    this.recipientsStamp = stamp;
    const choices: { id: number | null; name: string }[] = [{ id: null, name: 'All wingmen' }, ...this.rows];
    if (this.recipients.selectedId !== null && !this.rows.some((row) => row.id === this.recipients.selectedId)) choices.push({ id: this.recipients.selectedId, name: 'Unavailable recipient' });
    const focusedId = this.recipientButtons.contains(document.activeElement) ? (document.activeElement as HTMLElement).dataset.recipient : undefined;
    const buttons = choices.map((choice) => {
      const button = document.createElement('button'); button.type = 'button'; button.textContent = choice.name;
      button.dataset.recipient = String(choice.id ?? 'all');
      button.setAttribute('aria-pressed', String(choice.id === this.recipients.selectedId));
      button.addEventListener('click', () => { this.recipients.select(choice.id); this.renderRecipients(); }); return button;
    });
    this.recipientButtons.replaceChildren(...buttons);
    if (focusedId !== undefined) (buttons.find((button) => button.dataset.recipient === focusedId) ?? buttons[0]).focus({ preventScroll: true });
  }
}
