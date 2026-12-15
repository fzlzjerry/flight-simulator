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
 * Peak-configuration air-to-ground, multi-rack, SEAD, standoff cruise, anti-ship and specialized pod carriage
 * across all 7 fighters. Internal bays accept only weapons sized to fit them.
 */
type NewStation = { id: string; pos_m: [number, number, number]; launch: 'rail' | 'eject'; types: string[]; pylon_m?: number; pylonRcs_m2?: number };
const F16_INNER = [
  'tank370', 'gbu31', 'gbu32', 'gbu38', 'gbu54', 'gbu12', 'mk82', 'mk84', 'cbu105',
  'agm154', 'agm158', 'agm84', 'agm65', 'agm88', 'agm88g', 'hydra70',
  'ter:3xmk82', 'ter:3xgbu12', 'bru57:2xgbu38', 'bru57:2xgbu54', 'bru57:2xcbu105',
  'bru61:4xgbu39', 'bru61:4xgbu53', 'lau88:3xagm65',
];
const F16_MID = [
  'gbu12', 'gbu31', 'gbu32', 'gbu38', 'gbu54', 'mk82', 'mk84', 'cbu105', 'hydra70',
  'agm88', 'agm88g', 'agm65', 'agm154', 'agm84',
  'ter:3xmk82', 'ter:3xgbu12', 'bru57:2xgbu38', 'bru57:2xgbu54', 'bru57:2xcbu105',
  'bru61:4xgbu39', 'bru61:4xgbu53', 'lau88:3xagm65',
];
const F16_OUTER = ['agm88', 'agm88g', 'agm65', 'hydra70', 'mk82'];

const STRIKE: Record<string, { stations: Record<string, string[]>; newStations?: NewStation[]; loadouts: Record<string, Record<string, string>> }> = {
  f16c: {
    stations: { outerL: F16_OUTER, midL: F16_MID, midR: F16_MID, outerR: F16_OUTER },
    // Wet & heavy inner wing stations 4 / 6, centreline 5, plus chin stations 5L (HTS) & 5R (Sniper TGP)
    newStations: [
      { id: 'innerL', pos_m: [-0.3, -2, 1.03], launch: 'eject', types: F16_INNER, pylon_m: 0.25 },
      { id: 'chinL', pos_m: [1.35, -0.52, 1.05], launch: 'eject', types: ['hts-pod'], pylon_m: 0.1, pylonRcs_m2: 0.08 },
      { id: 'centre', pos_m: [-0.2, 0, 1.2], launch: 'eject', types: ['tank300', 'ecm-pod'], pylon_m: 0.15 },
      { id: 'chinR', pos_m: [1.35, 0.52, 1.05], launch: 'eject', types: ['tgp'], pylon_m: 0.1, pylonRcs_m2: 0.08 },
      { id: 'innerR', pos_m: [-0.3, 2, 1.03], launch: 'eject', types: F16_INNER, pylon_m: 0.25 },
    ],
    loadouts: {
      SEAD: { tipL: 'aim120c', outerL: 'aim9x', midL: 'agm88', innerL: 'tank370', chinL: 'hts-pod', centre: 'ecm-pod', innerR: 'tank370', midR: 'agm88', outerR: 'aim9x', tipR: 'aim120c' },
      'laser strike': { tipL: 'aim120c', outerL: 'aim9x', midL: 'gbu12', innerL: 'tank370', centre: 'ecm-pod', innerR: 'tank370', midR: 'gbu12', outerR: 'aim9x', tipR: 'aim120c' },
      'JDAM strike': { tipL: 'aim120c', outerL: 'aim9x', midL: 'gbu31', innerL: 'tank370', centre: 'ecm-pod', innerR: 'tank370', midR: 'gbu31', outerR: 'aim9x', tipR: 'aim120c' },
      'SDB strike': { tipL: 'aim120d', outerL: 'aim9x', midL: 'bru61:4xgbu39', innerL: 'tank370', centre: 'ecm-pod', chinR: 'tgp', innerR: 'tank370', midR: 'bru61:4xgbu39', outerR: 'aim9x', tipR: 'aim120d' },
      Maverick: { tipL: 'aim120c', outerL: 'agm65', midL: 'agm65', innerL: 'tank370', centre: 'ecm-pod', chinR: 'tgp', innerR: 'tank370', midR: 'agm65', outerR: 'agm65', tipR: 'aim120c' },
      'CAS · multi-rack': { tipL: 'aim120c', outerL: 'hydra70', midL: 'lau88:3xagm65', innerL: 'ter:3xmk82', centre: 'ecm-pod', chinR: 'tgp', innerR: 'ter:3xmk82', midR: 'lau88:3xagm65', outerR: 'hydra70', tipR: 'aim120c' },
      'cluster · CBU-105': { tipL: 'aim120c', outerL: 'aim9x', midL: 'bru57:2xcbu105', innerL: 'tank370', centre: 'ecm-pod', chinR: 'tgp', innerR: 'tank370', midR: 'bru57:2xcbu105', outerR: 'aim9x', tipR: 'aim120c' },
      'JASSM standoff': { tipL: 'aim120d', outerL: 'aim9x', midL: 'aim120d', innerL: 'agm158', centre: 'tank300', chinR: 'tgp', innerR: 'agm158', midR: 'aim120d', outerR: 'aim9x', tipR: 'aim120d' },
      'anti-ship · Harpoon': { tipL: 'aim120d', outerL: 'aim9x', midL: 'agm84', innerL: 'tank370', centre: 'ecm-pod', innerR: 'tank370', midR: 'agm84', outerR: 'aim9x', tipR: 'aim120d' },
      'air-to-air · tanks': { tipL: 'aim120c', outerL: 'aim9x', midL: 'aim120c', innerL: 'tank370', centre: 'ecm-pod', innerR: 'tank370', midR: 'aim120c', outerR: 'aim9x', tipR: 'aim120c' },
      ferry: { tipL: 'aim9x', innerL: 'tank370', centre: 'tank300', innerR: 'tank370', tipR: 'aim9x' },
    },
  },
  f22a: {
    stations: {
      mainL1: ['gbu32', 'gbu38', 'gbu39', 'bru61:4xgbu39'],
      mainR1: ['gbu32', 'gbu38', 'gbu39', 'bru61:4xgbu39'],
    },
    loadouts: {
      'JDAM strike': { mainL3: 'aim120d', mainL1: 'gbu32', mainR1: 'gbu32', mainR3: 'aim120d', sideL: 'aim9x', sideR: 'aim9x' },
      'SDB stealth': { mainL3: 'aim260', mainL1: 'bru61:4xgbu39', mainR1: 'bru61:4xgbu39', mainR3: 'aim260', sideL: 'aim9x', sideR: 'aim9x' },
    },
  },
  f35a: {
    stations: {
      bayLO: ['gbu32', 'gbu12', 'gbu31', 'gbu38', 'gbu54', 'bru61:4xgbu53', 'bru61:4xgbu39', 'agm154', 'agm88g', 'jsm'],
      bayRO: ['gbu32', 'gbu12', 'gbu31', 'gbu38', 'gbu54', 'bru61:4xgbu53', 'bru61:4xgbu39', 'agm154', 'agm88g', 'jsm'],
    },
    loadouts: {
      'JDAM strike': { bayLO: 'gbu32', bayLI: 'aim120d', bayRI: 'aim120d', bayRO: 'gbu32' },
      'laser strike': { bayLO: 'gbu12', bayLI: 'aim120d', bayRI: 'aim120d', bayRO: 'gbu12' },
      'SDB II stealth': { bayLO: 'bru61:4xgbu53', bayLI: 'aim120d', bayRI: 'aim120d', bayRO: 'bru61:4xgbu53' },
      'SEAD · AARGM-ER': { bayLO: 'agm88g', bayLI: 'aim120d', bayRI: 'aim120d', bayRO: 'agm88g' },
      'anti-ship · JSM': { bayLO: 'jsm', bayLI: 'aim120d', bayRI: 'aim120d', bayRO: 'jsm' },
      'beast mode · strike': {
        bayLO: 'bru61:4xgbu53', bayLI: 'aim120d', bayRI: 'aim120d', bayRO: 'bru61:4xgbu53',
        extTipL: 'aim9x', extMidL: 'ter:3xgbu12', extInnerL: 'gbu31', extInnerR: 'gbu31', extMidR: 'ter:3xgbu12', extTipR: 'aim9x',
      },
    },
  },
  f35b: {
    stations: {
      bayLO: ['gbu32', 'gbu12', 'gbu38', 'gbu54', 'bru61:4xgbu53', 'bru61:4xgbu39'],
      bayRO: ['gbu32', 'gbu12', 'gbu38', 'gbu54', 'bru61:4xgbu53', 'bru61:4xgbu39'],
    },
    loadouts: {
      'JDAM strike': { bayLO: 'gbu32', bayLI: 'aim120d', bayRI: 'aim120d', bayRO: 'gbu32' },
      'laser strike': { bayLO: 'gbu12', bayLI: 'aim120d', bayRI: 'aim120d', bayRO: 'gbu12' },
      'SDB II stealth': { bayLO: 'bru61:4xgbu53', bayLI: 'aim120d', bayRI: 'aim120d', bayRO: 'bru61:4xgbu53' },
      'CAS · gun pod': {
        bayLO: 'bru61:4xgbu53', bayLI: 'aim120d', bayRI: 'aim120d', bayRO: 'bru61:4xgbu53',
        centre: 'gpu9a', extTipL: 'aim9x', extTipR: 'aim9x',
      },
    },
  },
  j20: {
    stations: {
      mainL1: ['ls6', 'lt2', 'ld10'],
      mainR1: ['ls6', 'lt2', 'ld10'],
      mainL2: ['ld10'],
      mainR2: ['ld10'],
    },
    loadouts: {
      strike: { mainL2: 'pl15', mainL1: 'ls6', mainR1: 'ls6', mainR2: 'pl15', sideL: 'pl10', sideR: 'pl10' },
      'laser strike · LT-2': { mainL2: 'pl15', mainL1: 'lt2', mainR1: 'lt2', mainR2: 'pl15', sideL: 'pl10', sideR: 'pl10' },
      'SEAD · LD-10': { mainL2: 'pl15', mainL1: 'ld10', mainR1: 'ld10', mainR2: 'pl15', sideL: 'pl10', sideR: 'pl10' },
      'anti-ship · YJ-83K': {
        mainL3: 'pl15', mainL2: 'pl15', mainL1: 'pl15', mainR1: 'pl15', mainR2: 'pl15', mainR3: 'pl15',
        sideL: 'pl10', sideR: 'pl10', extOuterL: 'j20-tank', extInnerL: 'yj83k', extInnerR: 'yj83k', extOuterR: 'j20-tank',
      },
    },
  },
  su27: {
    stations: {
      outerL: ['kh31p', 'kh31a', 's8', 's13', 'fab250', 'mbd3:2xfab250'],
      innerL: ['kab500l', 'kh31p', 'kh31a', 'kh29t', 'fab500', 'fab250', 'rbk500', 's8', 's13', 'mbd3:2xfab250', 'mbd3:2xfab500'],
      nacelleL: ['fab500', 'fab250', 'rbk500', 'mbd3:2xfab250'],
      tunnelF: ['fab500', 'rbk500'],
      tunnelR: ['fab500', 'rbk500'],
      nacelleR: ['fab500', 'fab250', 'rbk500', 'mbd3:2xfab250'],
      innerR: ['kab500l', 'kh31p', 'kh31a', 'kh29t', 'fab500', 'fab250', 'rbk500', 's8', 's13', 'mbd3:2xfab250', 'mbd3:2xfab500'],
      outerR: ['kh31p', 'kh31a', 's8', 's13', 'fab250', 'mbd3:2xfab250'],
    },
    loadouts: {
      SEAD: { tipL: 'sorbtsiya', outerL: 'kh31p', innerL: 'kh31p', nacelleL: 'r27er', tunnelF: 'r77', tunnelR: 'r77', nacelleR: 'r27er', innerR: 'kh31p', outerR: 'kh31p', tipR: 'sorbtsiya' },
      'laser strike': { tipL: 'r73', outerL: 'r73', innerL: 'kab500l', nacelleL: 'r27er', tunnelF: 'r77', tunnelR: 'r77', nacelleR: 'r27er', innerR: 'kab500l', outerR: 'r73', tipR: 'r73' },
      'heavy strike · Kh-29T': { tipL: 'sorbtsiya', outerL: 'r73', innerL: 'kh29t', nacelleL: 'r27et', tunnelF: 'r77', tunnelR: 'r77', nacelleR: 'r27et', innerR: 'kh29t', outerR: 'r73', tipR: 'sorbtsiya' },
      'CAS · rockets & FAB': { tipL: 'r73', outerL: 's8', innerL: 's13', nacelleL: 'mbd3:2xfab250', tunnelF: 'rbk500', tunnelR: 'rbk500', nacelleR: 'mbd3:2xfab250', innerR: 's13', outerR: 's8', tipR: 'r73' },
      'anti-ship · Kh-31A': { tipL: 'sorbtsiya', outerL: 'r73', innerL: 'kh31a', nacelleL: 'r77', tunnelF: 'r77', tunnelR: 'r77', nacelleR: 'r77', innerR: 'kh31a', outerR: 'r73', tipR: 'sorbtsiya' },
    },
  },
  su57: {
    stations: {
      // Authentic Su-57 internal bays: folding-fin Kh-58UShK(E) ARM, Kh-69 stealth cruise, Kh-38M, KAB-500Kr, KAB-250LG (no ahistorical internal Kh-31P)
      mainFrontL: ['kh58ushk', 'kh69', 'kh38m', 'kab500s', 'kab250lg'],
      mainFrontC: ['kab250lg'],
      mainFrontR: ['kh58ushk', 'kh69', 'kh38m', 'kab500s', 'kab250lg'],
      mainRearL:  ['kh58ushk', 'kh69', 'kh38m', 'kab500s', 'kab250lg'],
      mainRearC:  ['kab250lg'],
      mainRearR:  ['kh58ushk', 'kh69', 'kh38m', 'kab500s', 'kab250lg'],
    },
    loadouts: {
      SEAD: { mainFrontL: 'kh58ushk', mainFrontR: 'kh58ushk', mainRearL: 'r77m', mainRearR: 'r77m', sideL: 'r74m2', sideR: 'r74m2' },
      strike: { mainFrontL: 'kab500s', mainFrontR: 'kab500s', mainRearL: 'r77m', mainRearR: 'r77m', sideL: 'r74m2', sideR: 'r74m2' },
      'stealth cruise · Kh-69': { mainFrontL: 'kh69', mainFrontR: 'kh69', mainRearL: 'r77m', mainRearR: 'r77m', sideL: 'r74m2', sideR: 'r74m2' },
      'laser strike · 101KS-N': {
        mainFrontL: 'kab250lg', mainFrontR: 'kab250lg', mainRearL: 'kab250lg', mainRearR: 'kab250lg',
        sideL: 'r74m2', sideR: 'r74m2', extMidR: '101ks-n',
      },
      'anti-ship · Kh-35U': {
        mainFrontL: 'r77m', mainFrontR: 'r77m', mainRearL: 'r77m', mainRearR: 'r77m', sideL: 'r74m2', sideR: 'r74m2',
        extMidL: 'kh31a', extInnerL: 'kh35u', extInnerR: 'kh35u', extMidR: 'kh31a',
      },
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
