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
  return applyStrikeStores(applyGameBombStores(data));
}

/**
 * Precision air-to-ground stores (anti-radiation and TV missiles, GPS and laser bombs) on the stations that carry them
 * in service, and the loadouts the strike missions preset. Internal bays take only the bombs that fit them.
 */
type NewStation = { id: string; pos_m: [number, number, number]; launch: 'rail' | 'eject'; types: string[]; pylon_m?: number };
const STRIKE: Record<string, { stations: Record<string, string[]>; newStations?: NewStation[]; loadouts: Record<string, Record<string, string>> }> = {
  f16c: {
    stations: { outerL: ['agm88', 'agm65'], midL: ['gbu12', 'gbu31', 'agm88', 'agm65'], midR: ['gbu12', 'gbu31', 'agm88', 'agm65'], outerR: ['agm88', 'agm65'] },
    // the wet stations 4 / 6 (370 gal wing tanks) and 5 (300 gal centreline tank or the ECM pod), inserted after station 3
    newStations: [
      { id: 'innerL', pos_m: [-0.3, -2, 1.03], launch: 'eject', types: ['tank370'], pylon_m: 0.25 },
      { id: 'centre', pos_m: [-0.2, 0, 1.2], launch: 'eject', types: ['tank300', 'ecm-pod'], pylon_m: 0.15 },
      { id: 'innerR', pos_m: [-0.3, 2, 1.03], launch: 'eject', types: ['tank370'], pylon_m: 0.25 },
    ],
    loadouts: {
      SEAD: { tipL: 'aim120c', outerL: 'aim9x', midL: 'agm88', innerL: 'tank370', centre: 'ecm-pod', innerR: 'tank370', midR: 'agm88', outerR: 'aim9x', tipR: 'aim120c' },
      'laser strike': { tipL: 'aim120c', outerL: 'aim9x', midL: 'gbu12', innerL: 'tank370', centre: 'ecm-pod', innerR: 'tank370', midR: 'gbu12', outerR: 'aim9x', tipR: 'aim120c' },
      'JDAM strike': { tipL: 'aim120c', outerL: 'aim9x', midL: 'gbu31', innerL: 'tank370', centre: 'ecm-pod', innerR: 'tank370', midR: 'gbu31', outerR: 'aim9x', tipR: 'aim120c' },
      Maverick: { tipL: 'aim120c', outerL: 'agm65', midL: 'agm65', innerL: 'tank370', centre: 'ecm-pod', innerR: 'tank370', midR: 'agm65', outerR: 'agm65', tipR: 'aim120c' },
      'air-to-air · tanks': { tipL: 'aim120c', outerL: 'aim9x', midL: 'aim120c', innerL: 'tank370', centre: 'ecm-pod', innerR: 'tank370', midR: 'aim120c', outerR: 'aim9x', tipR: 'aim120c' },
      ferry: { tipL: 'aim9x', innerL: 'tank370', centre: 'tank300', innerR: 'tank370', tipR: 'aim9x' },
    },
  },
  f22a: {
    stations: { mainL1: ['gbu32'], mainR1: ['gbu32'] },
    loadouts: { 'JDAM strike': { mainL3: 'aim120c', mainL1: 'gbu32', mainR1: 'gbu32', mainR3: 'aim120c', sideL: 'aim9x', sideR: 'aim9x' } },
  },
  f35a: {
    stations: { bayLO: ['gbu32', 'gbu12', 'gbu31'], bayRO: ['gbu32', 'gbu12', 'gbu31'] },
    loadouts: { 'JDAM strike': { bayLO: 'gbu32', bayLI: 'aim120c', bayRI: 'aim120c', bayRO: 'gbu32' }, 'laser strike': { bayLO: 'gbu12', bayLI: 'aim120c', bayRI: 'aim120c', bayRO: 'gbu12' } },
  },
  f35b: {
    stations: { bayLO: ['gbu32', 'gbu12'], bayRO: ['gbu32', 'gbu12'] },
    loadouts: { 'JDAM strike': { bayLO: 'gbu32', bayLI: 'aim120c', bayRI: 'aim120c', bayRO: 'gbu32' }, 'laser strike': { bayLO: 'gbu12', bayLI: 'aim120c', bayRI: 'aim120c', bayRO: 'gbu12' } },
  },
  j20: {
    stations: { mainL1: ['ls6'], mainR1: ['ls6'] },
    loadouts: { strike: { mainL2: 'pl15', mainL1: 'ls6', mainR1: 'ls6', mainR2: 'pl15', sideL: 'pl10', sideR: 'pl10' } },
  },
  su27: {
    stations: { midL: ['kh31p'], innerL: ['kab500l', 'kh31p'], innerR: ['kab500l', 'kh31p'], midR: ['kh31p'] },
    loadouts: {
      SEAD: { tipL: 'r73', outerL: 'r73', midL: 'kh31p', innerL: 'kh31p', nacelleL: 'r27er', nacelleR: 'r27er', innerR: 'kh31p', midR: 'kh31p', outerR: 'r73', tipR: 'r73' },
      'laser strike': { tipL: 'r73', outerL: 'r73', midL: 'r27er', innerL: 'kab500l', nacelleL: 'r27er', nacelleR: 'r27er', innerR: 'kab500l', midR: 'r27er', outerR: 'r73', tipR: 'r73' },
    },
  },
  su57: {
    stations: { mainFrontL: ['kh31p', 'kab500s'], mainFrontR: ['kh31p', 'kab500s'], mainRearL: ['kab500s'], mainRearR: ['kab500s'] },
    loadouts: {
      SEAD: { mainFrontL: 'kh31p', mainFrontR: 'kh31p', mainRearL: 'r77m', mainRearR: 'r77m', sideL: 'r74m2', sideR: 'r74m2' },
      strike: { mainFrontL: 'kab500s', mainFrontR: 'kab500s', mainRearL: 'r77m', mainRearR: 'r77m', sideL: 'r74m2', sideR: 'r74m2' },
    },
  },
};
export function applyStrikeStores(data: AircraftInput): AircraftInput {
  const fit = STRIKE[data.id], stores = data.stores;
  if (!fit || !stores) return data;
  if (fit.newStations && !stores.stations.some((s) => s.id === fit.newStations![0].id)) {
    const after = stores.stations.findIndex((s) => s.id === 'midL') + 1;
    stores.stations.splice(after, 0, ...fit.newStations.map((s) => ({ ...s, types: [...s.types] })));
  }
  for (const station of stores.stations) for (const type of fit.stations[station.id] ?? []) if (!station.types.includes(type)) station.types.push(type);
  for (const [name, map] of Object.entries(fit.loadouts)) stores.loadouts[name] ??= { ...map };
  return data;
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
