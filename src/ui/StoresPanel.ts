import type { AircraftEntity } from '../sim/combat/Battlespace';
import type { JettisonMode } from '../sim/stores/Stores';
import { fuelStatus } from '../sim/FuelStatus';
import type { GroundServiceSnapshot } from '../sim/service/GroundService';
import { actionKey } from '../input/bindings';
import { capturePanelEscape } from './EngagementPanel';

/** On-demand inventory: the actual fit, not the preflight proposal. */
export class StoresPanel {
  readonly el = document.createElement('section');
  onJettison: ((mode: JettisonMode) => void) | null = null;
  onInteraction: () => void = () => {};
  private readonly title = document.createElement('h2');
  private readonly hint = document.createElement('p');
  private readonly summary = document.createElement('p');
  private readonly actions = document.createElement('div');
  private readonly jettisonButtons = new Map<JettisonMode, HTMLButtonElement>();
  private readonly rows = document.createElement('tbody');
  private readonly stocks = document.createElement('p');
  private readonly service = document.createElement('p');
  private serviceStatus: GroundServiceSnapshot | null = null;
  private releaseEscape?: () => void;
  private stamp = '';
  private nextUpdate = 0;

  constructor(parent: HTMLElement) {
    this.el.className = 'stores-panel';
    this.el.setAttribute('aria-label', 'Weapons and fuel');
    this.el.hidden = true;
    this.el.tabIndex = -1;
    this.el.addEventListener('pointerdown', () => this.onInteraction());
    const close = document.createElement('button');
    close.type = 'button';
    close.className = 'panel-close';
    close.textContent = 'Close';
    close.addEventListener('click', () => { this.onInteraction(); this.hide(); });
    this.summary.className = 'stores-summary';
    this.actions.className = 'stores-actions';
    for (const [mode, label] of [['tanks', 'JETT TANKS'], ['a2g', 'JETT A/G'], ['all', 'JETT ALL']] as const) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.dataset.jettison = mode;
      btn.textContent = label;
      btn.addEventListener('click', () => { this.onInteraction(); this.onJettison?.(mode); });
      this.jettisonButtons.set(mode, btn);
      this.actions.append(btn);
    }
    const table = document.createElement('table');
    const head = document.createElement('thead');
    const row = document.createElement('tr');
    for (const text of ['STATION', 'STORE', 'STATE']) {
      const cell = document.createElement('th'); cell.textContent = text; row.append(cell);
    }
    head.append(row); table.append(head, this.rows);
    this.stocks.className = 'stores-stock';
    this.service.className = 'stores-note';
    const scrollHint = document.createElement('p'); scrollHint.className = 'stores-note';
    scrollHint.textContent = 'Mouse wheel scrolls this panel.';
    this.hint.className = 'stores-note';
    this.refreshKeys();
    this.el.append(close, this.title, this.summary, this.actions, scrollHint, table, this.stocks, this.service, this.hint);
    parent.append(this.el);
  }

  refreshKeys(): void {
    this.title.textContent = `WEAPONS & FUEL · ${actionKey('storesPage')} CLOSE`;
    const btnTanks = this.jettisonButtons.get('tanks');
    if (btnTanks) btnTanks.title = `${actionKey('jettisonTanks')}`;
    const btnAll = this.jettisonButtons.get('all');
    if (btnAll) btnAll.title = `${actionKey('jettison')} ×2`;
    this.hint.textContent = `${actionKey('weapon')} selects missile type · ${actionKey('groundMode')} air/ground mode · ${actionKey('dropBomb')} drops the next bomb in A/G · ${actionKey('bays')} bay doors. ${actionKey('jettisonTanks')} drops fuel tanks; ${actionKey('jettison')} twice within 3s jettisons external missiles, bombs and fuel tanks; internal stores, pods and gun ammunition stay aboard.`;
    this.renderService();
  }

  get visible(): boolean { return !this.el.hidden; }
  toggle(): void {
    if (this.visible) { this.hide(); return; }
    this.el.hidden = false; this.releaseEscape = capturePanelEscape(this.el, () => this.hide());
    this.el.focus({ preventScroll: true }); this.nextUpdate = 0; this.stamp = '';
  }
  hide(): void {
    this.releaseEscape?.(); this.releaseEscape = undefined;
    this.el.hidden = true; if (this.el.contains(document.activeElement)) (document.activeElement as HTMLElement).blur();
  }
  scroll(pixels: number): void { this.el.scrollTop += pixels; }

  update(player: AircraftEntity | null, bingoFraction: number | undefined, time: number, groundMode = false, selectedBombStationId?: string | null): void {
    if (!this.visible || !player || time < this.nextUpdate) return;
    this.nextUpdate = time + 0.2;
    const ac = player.ac, fuel = fuelStatus(ac, bingoFraction);
    const stations = player.weapons.stationStatus(), service = player.service.snapshot();
    const bombs = stations.filter((s) => s.kind === 'bomb');
    const nextBomb = selectedBombStationId === undefined ? bombs.find((s) => s.external) ?? bombs[0] : bombs.find((s) => s.id === selectedBombStationId);
    const tankFuel = new Map(ac.massModel.tanks.filter((t) => t.external).map((t) => [t.id, Math.round(t.mass)]));
    const kg = (mass: number) => Math.round(mass).toLocaleString();
    const fuelSummary = `FUEL ${kg(fuel.fuelKg)} / ${kg(fuel.capacityKg)} kg · ${Math.round(fuel.fraction * 100)}% · ${fuel.level.toUpperCase()}\nINTERNAL ${kg(fuel.internalFuelKg)} kg · EXTERNAL ${kg(fuel.externalFuelKg)} kg\nGROSS ${kg(ac.massModel.mass)} kg · BINGO ${kg(fuel.bingoKg)} kg`;
    const canJett = {
      tanks: ac.stores.jettisonableExternalStores('tanks').length > 0,
      a2g: ac.stores.jettisonableExternalStores('a2g').length > 0,
      all: ac.stores.jettisonableExternalStores('all').length > 0,
    };
    const payload = JSON.stringify([stations, groundMode, nextBomb?.id, service.state, Math.round(service.progress * 100), Math.ceil(service.remaining_s), service.message, service.availability,
      fuelSummary, [...tankFuel], ac.stores.gun?.rounds, canJett,
      player.countermeasures.flares, player.countermeasures.chaff]);
    if (payload === this.stamp) return;
    this.stamp = payload;
    for (const mode of ['tanks', 'a2g', 'all'] as const) {
      const btn = this.jettisonButtons.get(mode);
      if (btn) btn.disabled = !canJett[mode] || ac.wow > 0 || !player.alive;
    }
    this.summary.textContent = `${fuelSummary}\n${groundMode ? `A/G · ${nextBomb ? `NEXT BOMB ${nextBomb.id}` : bombs.length ? 'NO BOMB SELECTED' : 'NO BOMBS'}` : 'A/A · MISSILE SELECTION'}`;
    const rows = stations.map((station) => {
      const row = document.createElement('tr');
      const selected = groundMode ? station.id === nextBomb?.id : station.selected;
      row.className = selected ? 'selected' : station.kind === 'empty' ? 'empty' : '';
      const tankKg = tankFuel.get(`store:${station.id}`);
      const state = station.pending ? 'QUEUED'
        : station.kind === 'empty' ? (station.external && station.pylonMounted ? 'EMPTY PYLON' : 'EMPTY')
        : tankKg !== undefined ? `FUEL ${tankKg} kg`
        : station.kind === 'equipment' ? 'FITTED'
        : selected ? (groundMode ? 'NEXT DROP' : 'SELECTED')
        : 'LOADED';
      const location = station.external ? 'EXT' : `INT ${Math.round((station.bayOpen ?? 0) * 100)}%`;
      const qty = station.count > 1 ? `${station.count}× ` : '';
      const rackTag = station.rackId ? ` [${station.rackId.toUpperCase()}]` : '';
      for (const text of [station.id, `${qty}${station.name || '—'}${rackTag}\n${location}${station.mass_kg ? ` · ${Math.round(station.mass_kg)} kg` : ''}`, state]) {
        const cell = document.createElement('td'); cell.textContent = text; row.append(cell);
      }
      return row;
    });
    this.rows.replaceChildren(...rows);
    const totalMissiles = stations.reduce((n, s) => n + (s.kind === 'missile' ? Math.max(1, s.count) : 0), 0);
    const totalBombs = stations.reduce((n, s) => n + (s.kind === 'bomb' ? Math.max(1, s.count) : 0), 0);
    this.stocks.textContent = `MISSILES ${totalMissiles} · BOMBS ${totalBombs} · ${ac.stores.gun ? `GUN ${ac.stores.gun.rounds} / ${ac.stores.gun.capacity}` : 'NO CANNON'} · FLR ${player.countermeasures.flares} · CHAFF ${player.countermeasures.chaff}`;
    this.serviceStatus = service;
    this.renderService();
  }

  private renderService(): void {
    const service = this.serviceStatus;
    if (!service) return;
    this.service.textContent = service.active
      ? `GROUND SERVICE ${Math.round(service.progress * 100)}% · ${Math.ceil(service.remaining_s)}s LEFT · ${actionKey('groundService')} CANCEL`
      : `SERVICE ${service.state.toUpperCase()} · ${service.availability.ready ? `${actionKey('groundService')} REFUEL / REARM / REPAIR` : service.availability.reason}`;
  }
}
