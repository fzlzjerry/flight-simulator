import './style.css';
import { App } from './App';
import { parseAircraft } from '../sim/data/load';
import type { AircraftData } from '../sim/data/schema';

// Every data/aircraft/*.json is an aircraft — adding a new one needs no code changes.
const files = import.meta.glob('/data/aircraft/*.json', { eager: true, import: 'default' }) as Record<string, unknown>;
const aircraft: AircraftData[] = Object.entries(files)
  .map(([path, json]) => {
    try {
      return parseAircraft(json, path);
    } catch (e) {
      console.error(e);
      return null;
    }
  })
  .filter((a): a is AircraftData => a !== null)
  .sort((a, b) => (a.id === 'f16c' ? -1 : b.id === 'f16c' ? 1 : a.name.localeCompare(b.name)));

new App(document.getElementById('app')!, aircraft);
