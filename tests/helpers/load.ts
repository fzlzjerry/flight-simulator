import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseAircraft } from '../../src/sim/data/load';
import type { AircraftData } from '../../src/sim/data/schema';
import { parseWeapon, type WeaponCatalog } from '../../src/sim/data/weaponSchema';

const DIR = resolve(__dirname, '../../data/aircraft');
export const loadAircraftData = (id: string): AircraftData =>
  parseAircraft(JSON.parse(readFileSync(`${DIR}/${id}.json`, 'utf8')), id);
export const allAircraftIds = (): string[] =>
  readdirSync(DIR)
    .filter((f) => f.endsWith('.json'))
    .map((f) => f.replace(/\.json$/, ''));

const WDIR = resolve(__dirname, '../../data/weapons');
/** every data/weapons/*.json, by id */
export const loadWeapons = (): WeaponCatalog =>
  Object.fromEntries(
    readdirSync(WDIR)
      .filter((f) => f.endsWith('.json'))
      .map((f) => {
        const w = parseWeapon(JSON.parse(readFileSync(`${WDIR}/${f}`, 'utf8')), f);
        return [w.id, w];
      }),
  );
