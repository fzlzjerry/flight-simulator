import type { TacticalPicture } from './TacticalDisplays';
import type { SensorSource, SensorSuite } from '../sim/combat/Sensors';
import { actionKey } from '../input/bindings';

const escapePanels = new WeakMap<Window, Set<HTMLElement>>();

export function capturePanelEscape(el: HTMLElement, close: () => void): () => void {
  const win = window, panels = escapePanels.get(win) ?? new Set<HTMLElement>();
  escapePanels.set(win, panels); panels.add(el);
  const onKey = (event: KeyboardEvent) => {
    if (event.key !== 'Escape' || event.defaultPrevented) return;
    const active = document.activeElement;
    const stack = [...panels], focused = stack.find((panel) => panel.contains(active));
    if ((focused ?? stack.at(-1)) !== el) return;
    const overlays = document.querySelectorAll<HTMLElement>('.menu[data-open="true"], dialog[open], [role="dialog"]:not([hidden]), [aria-modal="true"]:not([hidden]), .chatform:not([hidden])');
    if ([...overlays].some((overlay) => overlay.checkVisibility()) || !focused && active?.closest('input, textarea, select, [contenteditable="true"]')) return;
    event.preventDefault(); event.stopImmediatePropagation();
    if (!event.repeat) close();
  };
  win.addEventListener('keydown', onKey, true);
  return () => { win.removeEventListener('keydown', onKey, true); panels.delete(el); };
}

export interface EngagementAssignment { name: string; targetId: number | null; status: string }
export interface EngagementRow {
  id: number; affiliation: 'unknown' | 'friendly' | 'hostile'; range: number | null;
  source: SensorSource; bearing: boolean; quality: number; memory: boolean; selected: boolean; locked: boolean;
  nctr?: string;
  missiles: string[]; wingmen: string[];
}

/** Merge already observed contacts; never resolve IDs back into live aircraft positions. */
export function engagementRows(picture: TacticalPicture, assignments: readonly EngagementAssignment[] = []): EngagementRow[] {
  const rows = new Map<number, EngagementRow>();
  for (const track of picture.tracks) {
    const nctr = track.nctr
      ? track.nctr.typeCode
        ? `${track.nctr.typeCode}${track.nctr.category ? ` · ${track.nctr.category}` : ''}${track.nctr.engines ? ` · ${track.nctr.engines}×ENG` : ''}`
        : track.nctr.category
          ? `${track.nctr.category} (${Math.round(track.nctr.progress * 100)}%)`
          : track.nctr.blockedReason
            ? `NCTR ${track.nctr.blockedReason}`
            : track.nctr.progress > 0
              ? `NCTR ${Math.round(track.nctr.progress * 100)}%`
              : undefined
      : undefined;
    const row: EngagementRow = { id: track.id, affiliation: track.affiliation, range: track.range,
      source: track.datalink ? 'datalink' : track.radar ? 'radar' : 'irst', bearing: false,
      quality: track.quality, memory: track.coasting, selected: track.selected, locked: track.locked, nctr, missiles: [], wingmen: [] };
    const old = rows.get(row.id);
    if (!old || row.selected && !old.selected || row.selected === old.selected && (old.memory && !row.memory || old.memory === row.memory && row.quality > old.quality)) { row.locked ||= old?.locked ?? false; rows.set(row.id, row); }
    else old.locked ||= row.locked;
  }
  for (const contact of picture.bearings) {
    if (rows.has(contact.targetId)) continue;
    rows.set(contact.targetId, { id: contact.targetId, affiliation: contact.identity.affiliation, range: null,
      source: contact.kind === 'jammer' ? 'emitter' : 'radar', bearing: true, quality: contact.quality,
      memory: false, selected: contact.selected, locked: false, missiles: [], wingmen: [] });
  }
  for (const row of rows.values()) {
    row.missiles = picture.missiles.filter((m) => m.targetId === row.id).map((m) => `${m.weapon} · ${m.state}`);
    row.wingmen = assignments.filter((a) => a.targetId === row.id).map((a) => `${a.name} · ${a.status}`);
  }
  return [...rows.values()].sort((a, b) => Number(a.memory) - Number(b.memory)
    || Number(b.affiliation === 'hostile') - Number(a.affiliation === 'hostile') || (a.range ?? Infinity) - (b.range ?? Infinity) || a.id - b.id);
}

/** Revalidate on interaction because a displayed row can expire before it is clicked. Selection never fires. */
export function selectEngagementContact(sensors: SensorSuite, row: Pick<EngagementRow, 'id' | 'source' | 'bearing'>): boolean {
  const track = sensors.track(row.id);
  const available = row.bearing ? sensors.bearingContacts.some((c) => c.targetId === row.id && c.kind === (row.source === 'emitter' ? 'jammer' : 'velocity'))
    : row.source === 'datalink' ? sensors.cooperativeTracks.some((t) => t.targetId === row.id)
      : row.source === 'irst' ? !!track?.irst : !!track?.radar;
  if (!available) return false;
  if (!sensors.setSource(row.source)) return false;
  if (row.source === 'radar' && row.bearing && sensors.mode !== 'vs') sensors.setSearchMode('vs');
  else if (row.source === 'radar' && !row.bearing && sensors.mode === 'vs') sensors.setSearchMode('tws');
  sensors.selectedId = row.id; sensors.follow = true;
  return true;
}

export class EngagementPanel {
  readonly el = document.createElement('section');
  onSelect: (row: EngagementRow) => void = () => {};
  onInteraction: () => void = () => {};
  private readonly title = document.createElement('h2');
  private readonly hint = document.createElement('p');
  private readonly body = document.createElement('tbody');
  private readonly summary = document.createElement('p');
  private readonly flights = document.createElement('p');
  private readonly filter = document.createElement('select');
  private rows: EngagementRow[] = [];
  private visibleRows: EngagementRow[] = [];
  private lastStamp = '';
  private time = -Infinity;
  private releaseEscape?: () => void;

  constructor(parent: HTMLElement) {
    this.el.hidden = true; this.el.className = 'engagement-panel'; this.el.tabIndex = -1; this.el.setAttribute('aria-label', 'Air engagement management');
    const close = document.createElement('button'); close.type = 'button'; close.className = 'panel-close'; close.textContent = 'Close'; close.addEventListener('click', () => { this.onInteraction(); this.hide(); });
    const label = document.createElement('label'); label.textContent = 'Show '; this.filter.setAttribute('aria-label', 'Contact filter');
    for (const [value, text] of [['all', 'All contacts'], ['hostile', 'Hostile'], ['assigned', 'Engaged / assigned']]) { const option = document.createElement('option'); option.value = value; option.textContent = text; this.filter.append(option); }
    this.filter.addEventListener('change', () => { this.renderRows(); this.el.focus({ preventScroll: true }); }); label.append(this.filter);
    this.hint.className = 'panel-note';
    const table = document.createElement('table'), head = document.createElement('thead'), header = document.createElement('tr');
    for (const text of ['CONTACT', 'OBSERVATION', 'OUR MISSILES', 'WINGMEN']) { const cell = document.createElement('th'); cell.textContent = text; header.append(cell); }
    head.append(header); table.append(head, this.body);
    this.flights.className = 'engagement-flight';
    this.el.addEventListener('pointerdown', () => this.onInteraction());
    this.el.addEventListener('keydown', (event) => {
      if (event.target instanceof HTMLButtonElement && (event.key === 'Enter' || event.key === ' ')) { event.stopPropagation(); this.onInteraction(); }
    });
    this.refreshKeys();
    this.el.append(close, this.title, label, this.summary, this.hint, table, this.flights); parent.append(this.el);
  }
  refreshKeys(): void {
    this.title.textContent = `AIR CONTACTS · ${actionKey('engagementPage')} CLOSE`;
    this.hint.textContent = `${actionKey('panelPrevious')} / ${actionKey('panelNext')} select a contact, or click its row. Selection switches observation source and cancels unfinished acquisition. An established STT stays on its LOCKED contact; ${actionKey('lock')} releases it. Weapons are inhibited while this panel is open.`;
  }
  get visible(): boolean { return !this.el.hidden; }
  toggle(): void {
    if (this.visible) { this.hide(); return; }
    this.el.hidden = false; this.releaseEscape = capturePanelEscape(this.el, () => { this.onInteraction(); this.hide(); });
    this.el.focus({ preventScroll: true }); this.time = -Infinity; this.lastStamp = '';
  }
  hide(): void {
    this.releaseEscape?.(); this.releaseEscape = undefined;
    this.el.hidden = true; if (this.el.contains(document.activeElement)) (document.activeElement as HTMLElement).blur();
  }
  reset(): void { this.hide(); this.rows = this.visibleRows = []; this.lastStamp = ''; this.time = -Infinity; }
  scroll(pixels: number): void { this.el.scrollTop += pixels; }
  cycle(direction: number): void {
    const rows = this.visibleRows;
    if (!rows.length) return;
    const index = rows.findIndex((r) => r.selected);
    this.onSelect(rows[(index < 0 ? direction < 0 ? rows.length - 1 : 0 : index + direction + rows.length) % rows.length]);
    this.time = -Infinity;
  }
  update(picture: TacticalPicture | null, assignments: readonly EngagementAssignment[], time: number): void {
    if (!this.visible || !picture || time < this.time) return;
    this.time = time + 0.2;
    const rows = engagementRows(picture, assignments);
    const stamp = JSON.stringify([rows.map((r) => ({ ...r, range: r.range === null ? null : Math.round(r.range / 100), quality: Math.round(r.quality * 10) })), picture.missiles, picture.radar?.lockStatus, picture.radar?.channels]);
    if (stamp === this.lastStamp) return;
    this.lastStamp = stamp; this.rows = rows;
    this.summary.textContent = `${rows.length} observed contacts · ${picture.missiles.length} own missiles in flight · ${picture.radar?.channels ?? 0} / ${picture.radar?.maxChannels ?? 0} radar support channels${picture.radar?.nctrOn ? ' · NCTR ON' : ''}${picture.radar?.lockStatus.state === 'locked' ? `\nSTT HELD ON TN${picture.radar.lockStatus.targetId}` : ''}`;
    this.renderRows();
    const unassigned = picture.missiles.filter((m) => m.targetId === null || !rows.some((r) => r.id === m.targetId));
    this.flights.textContent = unassigned.length ? `OTHER OWN MISSILES\n${unassigned.map((m) => `${m.weapon} · ${m.state}${m.targetId !== null ? ` · TN${m.targetId}, no current contact` : ''}`).join('\n')}` : '';
  }
  private renderRows(): void {
    const focusedId = this.body.contains(document.activeElement) ? (document.activeElement as HTMLElement).dataset.contact : undefined;
    let focusTarget: HTMLElement = this.el;
    this.visibleRows = this.rows.filter((row) => this.filter.value === 'hostile' ? row.affiliation === 'hostile' : this.filter.value === 'assigned' ? row.missiles.length > 0 || row.wingmen.length > 0 : true);
    this.body.replaceChildren(...this.visibleRows.map((row) => {
      const tr = document.createElement('tr'); tr.className = row.selected ? 'selected' : row.affiliation;
      const td = document.createElement('td'), button = document.createElement('button'); button.type = 'button';
      button.dataset.contact = String(row.id);
      if (button.dataset.contact === focusedId) focusTarget = button;
      button.textContent = `TN${row.id}${row.locked ? ' · LOCKED' : ''}\n${row.affiliation.toUpperCase()}${row.nctr ? `\n${row.nctr}` : ''}`; button.setAttribute('aria-pressed', String(row.selected));
      button.addEventListener('click', () => { this.onSelect(row); this.time = -Infinity; }); td.append(button); tr.append(td);
      for (const text of [`${row.source.toUpperCase()}${row.memory ? ' · MEMORY' : ''}\n${row.range === null ? 'RANGE UNKNOWN' : `≈${(row.range / 1000).toFixed(1)} km`} · Q ${Math.round(row.quality * 100)}%`, row.missiles.join('\n') || '—', row.wingmen.join('\n') || '—']) {
        const cell = document.createElement('td'); cell.textContent = text; tr.append(cell);
      }
      return tr;
    }));
    if (!this.visibleRows.length) { const row = document.createElement('tr'), td = document.createElement('td'); td.colSpan = 4; td.textContent = 'No contacts match this filter.'; row.append(td); this.body.append(row); }
    if (focusedId !== undefined) focusTarget.focus({ preventScroll: true });
  }
}
