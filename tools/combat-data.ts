import profiles from '../data/combat/aircraft.json';
import { CombatSystemsS } from '../src/sim/data/combatSchema';
import type { AircraftInput } from '../src/sim/data/schema';

/** The same game equipment fits survive both aircraft generation paths. */
export function applyCombatData(data: AircraftInput): AircraftInput {
  const profile = profiles[data.id as keyof typeof profiles];
  if (profile) data.avionics = CombatSystemsS.parse(profile);
  for (const station of data.stores?.stations ?? []) {
    const podMount = data.id === 'f16c' ? ['midL', 'midR'].includes(station.id) : data.id === 'su27' && ['tipL', 'tipR'].includes(station.id);
    if (podMount && !station.types.includes('ecm-pod')) station.types.push('ecm-pod');
  }
  return applyGameBombStores(data);
}

/** Fictional external game fits only. Both aircraft generators call this through applyCombatData. */
export function applyGameBombStores(data: AircraftInput): AircraftInput {
  const pair = data.id === 'f16c' ? ['midL', 'midR'] : data.id === 'su27' ? ['innerL', 'innerR'] : null;
  const stores = data.stores;
  if (!pair || !stores || !pair.every((id) => stores.stations.some((s) => s.id === id && !s.bay))) return data;
  for (const station of stores.stations) if (pair.includes(station.id) && !station.types.includes('game-bomb-250')) station.types.push('game-bomb-250');
  stores.loadouts['ground-attack'] ??= { ...stores.loadouts[stores.defaultLoadout], [pair[0]]: 'game-bomb-250', [pair[1]]: 'game-bomb-250' };
  if (!stores.source.includes('fictional game bomb')) stores.source += '; the ground-attack option mounts a fictional game bomb on the existing external stations, not a production-aircraft capability claim';
  return data;
}
