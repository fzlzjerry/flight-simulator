import './style.css';
import { App } from './App';
import { parseAircraft } from '../sim/data/load';
import type { AircraftData } from '../sim/data/schema';
import { parseWeapon, type WeaponCatalog } from '../sim/data/weaponSchema';

// Every data/aircraft/*.json is an aircraft — adding a new one needs no code changes. Each file is its own
// chunk (the aero tables are most of the download), fetched in parallel at start-up.
const loaders = import.meta.glob('/data/aircraft/*.json', { import: 'default' }) as Record<string, () => Promise<unknown>>;
// weapons (missiles, guns) are small: bundled
const weaponFiles = import.meta.glob('/data/weapons/*.json', { import: 'default', eager: true }) as Record<string, unknown>;

void (async () => {
  const parsed = await Promise.all(
    Object.entries(loaders).map(async ([path, load]) => {
      try {
        return parseAircraft(await load(), path);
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
  new App(document.getElementById('app')!, aircraft, weapons);
})();
