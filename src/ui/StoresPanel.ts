import type { AircraftEntity } from '../sim/combat/Battlespace';
import { fuelStatus } from '../sim/FuelStatus';
import { actionKey } from '../input/bindings';

/** On-demand inventory: the actual fit, not the preflight proposal. */
export class StoresPanel {
  readonly el = document.createElement('section');
  private readonly summary = document.createElement('p');
  private readonly rows = document.createElement('tbody');
  private readonly stocks = document.createElement('p');
  private readonly service = document.createElement('p');
  private stamp = '';
  private nextUpdate = 0;

  constructor(parent: HTMLElement) {
    this.el.className = 'stores-panel';
    this.el.setAttribute('aria-label', 'Weapons and fuel');
    this.el.hidden = true;
    const title = document.createElement('h2');
    title.textContent = `WEAPONS & FUEL · ${actionKey('storesPage')} CLOSE`;
    this.summary.className = 'stores-summary';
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
    const hint = document.createElement('p'); hint.className = 'stores-note';
    hint.textContent = `${actionKey('weapon')} selects missile type · ${actionKey('groundMode')} air/ground mode · ${actionKey('dropBomb')} drops the next bomb in A/G · ${actionKey('bays')} bay doors. ${actionKey('jettison')} twice within 3s drops external ordnance; internal stores and equipment stay aboard.`;
    this.el.append(title, this.summary, scrollHint, table, this.stocks, this.service, hint);
    parent.append(this.el);
  }

  get visible(): boolean { return !this.el.hidden; }
  toggle(): void { this.el.hidden = !this.el.hidden; this.nextUpdate = 0; this.stamp = ''; }
  hide(): void { this.el.hidden = true; }
  scroll(pixels: number): void { this.el.scrollTop += pixels; }

  update(player: AircraftEntity | null, bingoFraction: number | undefined, time: number, groundMode = false): void {
    if (!this.visible || !player || time < this.nextUpdate) return;
    this.nextUpdate = time + 0.2;
    const ac = player.ac, fuel = fuelStatus(ac, bingoFraction);
    const stations = player.weapons.stationStatus(), service = player.service.snapshot();
    const nextBomb = stations.find((s) => s.kind === 'bomb' && s.external);
    const payload = JSON.stringify([stations, groundMode, service.state, Math.round(service.progress * 100), Math.ceil(service.remaining_s), service.message, service.availability,
      Math.round(fuel.fuelKg), fuel.level, ac.stores.gun?.rounds,
      player.countermeasures.flares, player.countermeasures.chaff, Math.round(ac.massModel.mass)]);
    if (payload === this.stamp) return;
    this.stamp = payload;
    this.summary.textContent = `FUEL ${Math.round(fuel.fuelKg).toLocaleString()} / ${Math.round(fuel.capacityKg).toLocaleString()} kg · ${Math.round(fuel.fraction * 100)}%\nGROSS ${Math.round(ac.massModel.mass).toLocaleString()} kg · BINGO ${Math.round(fuel.bingoKg).toLocaleString()} kg\n${groundMode ? `A/G · ${nextBomb ? `NEXT BOMB ${nextBomb.id}` : 'NO BOMBS'}` : 'A/A · MISSILE SELECTION'}`;
    const rows = stations.map((station) => {
      const row = document.createElement('tr');
      const selected = groundMode ? station.id === nextBomb?.id : station.selected;
      row.className = selected ? 'selected' : station.kind === 'empty' ? 'empty' : '';
      const tank = station.kind === 'equipment' ? ac.massModel.tanks.find((t) => t.id === `store:${station.id}`) : undefined;
      const state = station.pending ? 'QUEUED' : station.kind === 'empty' ? 'EMPTY' : tank ? `FUEL ${Math.round(tank.mass)} kg` : station.kind === 'equipment' ? 'FITTED' : selected ? groundMode ? 'NEXT DROP' : 'SELECTED' : 'LOADED';
      const location = station.external ? 'EXT' : `INT ${Math.round((station.bayOpen ?? 0) * 100)}%`;
      for (const text of [station.id, `${station.name || '—'}\n${location}${station.mass_kg ? ` · ${station.mass_kg} kg` : ''}`, state]) {
        const cell = document.createElement('td'); cell.textContent = text; row.append(cell);
      }
      return row;
    });
    this.rows.replaceChildren(...rows);
    this.stocks.textContent = `MISSILES ${stations.filter((s) => s.kind === 'missile').length} · BOMBS ${stations.filter((s) => s.kind === 'bomb').length} · ${ac.stores.gun ? `GUN ${ac.stores.gun.rounds} / ${ac.stores.gun.capacity}` : 'NO CANNON'} · FLR ${player.countermeasures.flares} · CHAFF ${player.countermeasures.chaff}`;
    this.service.textContent = service.active
      ? `GROUND SERVICE ${Math.round(service.progress * 100)}% · ${Math.ceil(service.remaining_s)}s LEFT · ${actionKey('groundService')} CANCEL`
      : `SERVICE ${service.state.toUpperCase()} · ${service.availability.ready ? `${actionKey('groundService')} REFUEL / REARM / REPAIR` : service.availability.reason}`;
  }
}
