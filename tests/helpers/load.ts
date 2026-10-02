import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseAircraft } from '../../src/sim/data/load';
import type { AircraftData } from '../../src/sim/data/schema';

const DIR = resolve(__dirname, '../../data/aircraft');
export const loadAircraftData = (id: string): AircraftData =>
  parseAircraft(JSON.parse(readFileSync(`${DIR}/${id}.json`, 'utf8')), id);
export const allAircraftIds = (): string[] =>
  readdirSync(DIR)
    .filter((f) => f.endsWith('.json'))
    .map((f) => f.replace(/\.json$/, ''));
