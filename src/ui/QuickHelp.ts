import { actionKey, actionKeys } from '../input/bindings';
import { capturePanelEscape } from './EngagementPanel';

interface HelpGroup {
  title: string;
  rows: readonly [string, string][];
}

function buildGroups(): readonly HelpGroup[] {
  const k = actionKey;
  return [
    {
      title: 'Flight & Deck',
      rows: [
        [k('toggleMode'), 'Mouse Aim / Full Real'],
        [`${k('throttleUp')} / ${k('throttleDown')}`, 'Throttle / Afterburner'],
        [`${k('gear')} · ${k('flaps')} · ${k('speedbrake')}`, 'Gear · Flaps · Speedbrake'],
        [`${k('brakes')} · ${k('parkingBrake')} · ${k('dragChute')}`, 'Brakes · Park · Drag chute'],
        [`${k('stovl')} · ${k('alphaLimiter')}`, 'STOVL (F-35B) · AoA limiter'],
        [k('groundService'), 'Runway / Carrier deck service'],
        [`${k('engineStart')} · ${k('canopy')}`, 'Engine start/stop · Canopy'],
      ],
    },
    {
      title: 'Air-to-Air & Radar',
      rows: [
        [`${k('masterArm')} · ${k('dogfightMode')}`, 'Master Arm · Dogfight override'],
        [actionKeys('fireGun'), 'Fire cannon'],
        [`${k('weapon')} · ${k('seeker')} · ${k('fireMissile')}`, 'Weapon · Seeker · Fire missile'],
        [`${k('lock')} · ${k('targetNext')} / ${k('targetPrevious')}`, 'Lock · Next / Prev contact'],
        [`${k('radar')} · ${k('radarMode')} · ${k('radarAcm')}`, 'Radar on/off · Mode · ACM'],
        [`${k('radarNctr')} · ${k('radarAcmBox')}`, 'NCTR target ID · ACM box'],
        [`${k('radarRange')} · ${k('radarScan')} · ${k('radarBars')}`, 'Range · Wide/Narrow/Spotlight · Bars'],
        [`${k('sensorSource')} · ${k('hmd')} · ${k('launchMode')}`, 'Source · HMD · Launch mode'],
      ],
    },
    {
      title: 'Air-to-Ground, TGP & Sea',
      rows: [
        [`${k('groundMode')} · ${k('dropBomb')}`, 'A/G mode · Release / Arm CCRP'],
        [k('bombMode'), 'CCIP / CCRP bombing mode'],
        [k('harmMode'), 'HARM mode (TOO / PB / SP)'],
        [k('agRadarMode'), 'A/G radar (RBM / GMTI / SEA)'],
        [`${k('tgpPolarity')} · ${k('tgpZoom')}`, 'TGP WHOT/BHOT · Zoom 1×/2×/4×'],
        [k('tgpLaser'), 'Manual TGP laser designator'],
        [`${k('jettisonTanks')} · ${k('jettison')} ×2`, 'Drop tanks · Jettison all'],
      ],
    },
    {
      title: 'Defense, Wingman & Views',
      rows: [
        [`${k('countermeasures')} · ${k('countermeasureType')} · ${k('autoDefense')}`, 'Flares/Chaff · Type · Auto'],
        [`${k('jammer')} · ${k('towedDecoy')} · ${k('extinguish')}`, 'ECM · Towed decoy · Fire ext.'],
        [k('wingmanMenu'), 'Wingman menu (1–6 Air · 7–9 A/G)'],
        [`${k('storesPage')} · ${k('engagementPage')}`, 'Stores & fuel · Air contacts'],
        [`${k('tacticalPage')} · ${k('cycleView')} · ${k('padlock')}`, 'SA Map · View · Padlock'],
        [`${k('missileView')} · ${k('replay3d')} · ${k('photoMode')}`, 'Missile cam · 3D replay · Photo'],
        [`${k('pause')} · ${k('hudUnits')} · ${k('menu')}`, 'Pause · Units · Main menu'],
      ],
    },
  ];
}

/** Instant in-flight key reference overlay (F1). Opens/closes in 0 ms per design-engineering speed rules. */
export class QuickHelp {
  readonly el = document.createElement('section');
  onInteraction: () => void = () => {};
  private readonly title = document.createElement('h2');
  private readonly grid = document.createElement('div');
  private releaseEscape?: () => void;

  constructor(parent: HTMLElement) {
    this.el.className = 'quick-help';
    this.el.hidden = true;
    this.el.tabIndex = -1;
    this.el.setAttribute('role', 'dialog');
    this.el.setAttribute('aria-label', 'In-flight quick reference');
    this.el.addEventListener('pointerdown', () => this.onInteraction());

    const header = document.createElement('div');
    header.className = 'quick-help-header';
    const close = document.createElement('button');
    close.type = 'button';
    close.className = 'panel-close';
    close.textContent = 'Close';
    close.addEventListener('click', () => { this.onInteraction(); this.hide(); });
    header.append(this.title, close);

    this.grid.className = 'quick-help-grid';
    const foot = document.createElement('p');
    foot.className = 'quick-help-foot';
    foot.textContent = 'Press F1 or Esc to close · Customize any binding in Settings → Controls.';

    this.refreshKeys();
    this.el.append(header, this.grid, foot);
    parent.append(this.el);
  }

  refreshKeys(): void {
    this.title.textContent = 'QUICK CONTROLS · F1 CLOSE';
    const cards = buildGroups().map((group) => {
      const card = document.createElement('div');
      card.className = 'quick-help-group';
      const h3 = document.createElement('h3');
      h3.textContent = group.title;
      const table = document.createElement('table');
      const tbody = document.createElement('tbody');
      for (const [keys, label] of group.rows) {
        const tr = document.createElement('tr');
        const tdKey = document.createElement('td');
        tdKey.textContent = keys;
        const tdLabel = document.createElement('td');
        tdLabel.textContent = label;
        tr.append(tdKey, tdLabel);
        tbody.append(tr);
      }
      table.append(tbody);
      card.append(h3, table);
      return card;
    });
    this.grid.replaceChildren(...cards);
  }

  get visible(): boolean { return !this.el.hidden; }

  toggle(): void {
    if (this.visible) { this.hide(); return; }
    this.refreshKeys();
    this.el.hidden = false;
    this.releaseEscape = capturePanelEscape(this.el, () => { this.onInteraction(); this.hide(); });
    this.el.focus({ preventScroll: true });
  }

  hide(): void {
    this.releaseEscape?.();
    this.releaseEscape = undefined;
    this.el.hidden = true;
    if (this.el.contains(document.activeElement)) (document.activeElement as HTMLElement).blur();
  }
}
