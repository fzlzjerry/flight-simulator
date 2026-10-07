import './style.css';
import { App } from './App';
import { loadUserControls } from '../input/userControls';
import { langTag, onLangChange } from '../i18n';
import { parseAircraft } from '../sim/data/load';
import type { AircraftData } from '../sim/data/schema';
import { parseWeapon, type WeaponCatalog } from '../sim/data/weaponSchema';
import { contentHash } from '../net/protocol';
import combatSettings from '../../config/combat.json';

// Every data/aircraft/*.json is an aircraft — adding a new one needs no code changes. Each file is its own
// chunk (the aero tables are most of the download), fetched in parallel at start-up.
const loaders = import.meta.glob('/data/aircraft/*.json', { import: 'default' }) as Record<string, () => Promise<unknown>>;
// weapons (missiles, guns) are small: bundled
const weaponFiles = import.meta.glob('/data/weapons/*.json', { import: 'default', eager: true }) as Record<string, unknown>;
const combatFiles = import.meta.glob('/data/combat/*.json', { import: 'default', eager: true }) as Record<string, unknown>;

/** a start-up failure shown on the page (it used to leave it blank, the reason only in the console) */
function fatal(message: string, error?: unknown): void {
  console.error(error ?? message);
  const box = document.createElement('div');
  box.className = 'fatal';
  box.textContent = message;
  document.getElementById('app')!.replaceChildren(box);
}

void (async () => {
  const aircraftFiles: Record<string, unknown> = {};
  const parsed = await Promise.all(
    Object.entries(loaders).map(async ([path, load]) => {
      try {
        const raw = await load(); aircraftFiles[path] = raw;
        return parseAircraft(raw, path);
      } catch (e) {
        console.error(e);
        return null;
      }
    }),
  );
  const aircraft = parsed
    .filter((a): a is AircraftData => a !== null)
    .sort((a, b) => (a.id === 'f16c' ? -1 : b.id === 'f16c' ? 1 : a.name.localeCompare(b.name)));
  const weapons: WeaponCatalog = {};
  for (const [path, raw] of Object.entries(weaponFiles)) {
    try {
      const w = parseWeapon(raw, path);
      weapons[w.id] = w;
    } catch (e) {
      console.error(e);
    }
  }
  if (aircraft.length === 0) {
    fatal('No aircraft data file could be read (data/aircraft/*.json) — the console has the details.');
    return;
  }
  // the player's own bindings and settings over config/controls.json, before the input reads them
  loadUserControls();
  document.documentElement.lang = langTag();
  onLangChange(() => { document.documentElement.lang = langTag(); });
  try {
    const ordered = (files: Record<string, unknown>) => Object.entries(files).sort(([a], [b]) => a.localeCompare(b));
    const build = contentHash(ordered(aircraftFiles), ordered(combatFiles), ordered(weaponFiles), combatSettings);
    new App(document.getElementById('app')!, aircraft, weapons, build);
  } catch (e) {
    fatal(`The simulator could not start: ${e instanceof Error ? e.message : String(e)}. It needs WebGL 2 with hardware acceleration enabled in the browser.`, e);
  }
})();
