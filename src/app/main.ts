import './style.css';
import { App } from './App';
import { parseAircraft } from '../sim/data/load';
import type { AircraftData } from '../sim/data/schema';

// Every data/aircraft/*.json is an aircraft — adding a new one needs no code changes. Each file is its own
// chunk (the aero tables are most of the download), fetched in parallel at start-up.
const loaders = import.meta.glob('/data/aircraft/*.json', { import: 'default' }) as Record<string, () => Promise<unknown>>;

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
  new App(document.getElementById('app')!, aircraft);
})();
