import type { Battlespace } from './Battlespace';
import type { Terrain, World } from '../World';
import type { ScenarioId } from './Scenario';
import type { MissileData, WeaponCatalog } from '../data/weaponSchema';
import { NORTHFIELD, SOUTHFIELD } from '../../world/runway';

/** Two airfields, each with a defended column. Humans enter 10 km in front of their own field, already airborne. */
export function setupGroundBattle(battle: Battlespace, env: World, catalog: WeaponCatalog): void {
  battle.ground.reset(); battle.sams.length = 0;
  for (const [team, field] of [[0, SOUTHFIELD], [1, NORTHFIELD]] as const) {
    battle.ground.structures.teams.set(field.id, team);
    const [n, e] = field.point(field.length / 2), direction = team === 0 ? 1 : -1, heading = team === 0 ? 0 : Math.PI;
    const missile = catalog['9m331'];
    if (missile?.kind === 'missile') battle.addSam('sa15', team, n + direction * 2000, e + 1200, heading, missile, env);
    for (const side of [-1, 1]) battle.ground.addTarget({ kind: 'aaa-gun', name: `${field.name} AAA`, north: n + direction * 1200, east: e + side * 650, team, heading }, env.terrain);
    const route: [number, number][] = [[n + direction * 20000, e + 2000], [direction * -10000, e + 4000]];
    for (const [i, kind] of (['tank', 'ifv', 'apc', 'truck-armoured', 'aaa'] as const).entries()) {
      battle.ground.addTarget({ kind, name: `${field.name} column ${i + 1}`, north: n + direction * (7000 - i * 60), east: e + 2000,
        team, heading, route, speed_ms: 7, variant: kind === 'tank' ? 't72b3' : undefined }, env.terrain);
    }
  }
}

/** Authored game range, away from the friendly runway. Coordinates are shared by briefing and spawn. */
export const GROUND_RANGE = { north: -5000, east: 2500, approachNorth: -8500, approachEast: 2500 } as const;

/** the player's start (north, east, heading rad) the SEAD and convoy objectives are placed ahead of */
export interface MissionStart { n: number; e: number; hdg: number }

export function setupGroundMission(world: Battlespace, terrain: Terrain, scenario: ScenarioId, start?: MissionStart, catalog?: WeaponCatalog, env?: World): void {
  if (scenario === 'sead' || scenario === 'convoy-strike') { if (start && catalog && env) setupSam(world, scenario, start, catalog, env); return; }
  if (scenario === 'iads-sead') { if (start && catalog && env) setupIadsSead(world, start, catalog, env); return; }
  if (scenario === 'naval-strike') { if (start && catalog && env) setupNavalStrike(world, start, catalog, env); return; }
  if (scenario === 'cas') { if (start && catalog && env) setupCas(world, start, catalog, env); return; }
  if (scenario !== 'ground-training' && scenario !== 'ground-strike') return;
  const { north, east } = GROUND_RANGE;
  world.ground.addTarget({ kind: 'warehouse', name: 'Depot Alpha', team: 1, north, east }, terrain);
  world.ground.addTarget({ kind: 'vehicle', name: 'Supply Vehicle', team: 1, north: north + 450, east: east + 90 }, terrain);
  if (scenario === 'ground-strike') world.ground.addTarget({ kind: 'aaa', name: 'Air-defence Truck', team: 1, north: north + 1050, east: east - 200, heading: Math.PI }, terrain);
}

/** a point `ahead` m along the start heading and `right` m to its right */
function at(s: MissionStart, ahead: number, right: number): [number, number] {
  const c = Math.cos(s.hdg), si = Math.sin(s.hdg);
  return [s.n + ahead * c - right * si, s.e + ahead * si + right * c];
}

function setupSam(world: Battlespace, scenario: 'sead' | 'convoy-strike', s: MissionStart, catalog: WeaponCatalog, env: World): void {
  const sa11 = catalog['9m317'] as MissileData | undefined, sa15 = catalog['9m331'] as MissileData | undefined;
  if (!sa11 || !sa15) return;
  if (scenario === 'sead') {
    // the battery faces the approach; the short-range system covers it from in front, the depot it protects behind
    const [n11, e11] = at(s, 50000, 2000), [n15, e15] = at(s, 45000, -2500), [nd, ed] = at(s, 53000, 0);
    world.addSam('sa11', 1, n11, e11, s.hdg + Math.PI, sa11, env);
    world.addSam('sa15', 1, n15, e15, s.hdg + Math.PI, sa15, env);
    world.ground.addTarget({ kind: 'warehouse', name: 'Depot Bravo', team: 1, north: nd, east: ed }, env.terrain);
    return;
  }
  // a convoy of four, 60 m apart, crossing the front from left to right at 54 km/h (~15 min to get through), an SA-15
  // over the route
  const route: [number, number][] = [at(s, 30000, 3000), at(s, 32500, 7500)];
  // its start 5 km left of the route, moved toward it while any of the four would stand in water or on the shore
  const wet = (right: number) => [0, 1, 2, 3].some((i) => {
    const [n, e] = at(s, 30000, right - i * 60);
    return env.terrain.surfaceAt?.(n, e) === 'water' || env.terrain.heightAt(n, e) < 6;
  });
  let start = -5000;
  while (start < 1500 && wet(start)) start += 250;
  if (start >= 1500) start = -5000; // no dry ground on the way (a flat test world): as planned
  for (let i = 0; i < 4; i++) {
    const [n, e] = at(s, 30000, start - i * 60);
    world.ground.addTarget({ kind: 'vehicle', name: `Convoy vehicle ${i + 1}`, team: 1, north: n, east: e, heading: s.hdg + Math.PI / 2, route, speed_ms: 15 }, env.terrain);
  }
  const [n15, e15] = at(s, 31500, 0);
  world.addSam('sa15', 1, n15, e15, s.hdg + Math.PI, sa15, env);
}

/**
 * Full layered IADS: a long-range 55Zh6 Nebo-M VHF anti-stealth early-warning radar behind the sector cues
 * an S-400 strategic SAM battery in pop-up ambush EMCON, guarded by a 96K6 Pantsir-S1 (57E6M + 30 mm) and
 * a passive IR Igla-S MANPADS ambush team forward.
 */
function setupIadsSead(world: Battlespace, s: MissionStart, catalog: WeaponCatalog, env: World): void {
  const m48n6 = catalog['48n6'] as MissileData | undefined;
  const m57e6 = catalog['57e6'] as MissileData | undefined;
  const m9m342 = catalog['9m342'] as MissileData | undefined;
  const back = s.hdg + Math.PI;
  const [nEw, eEw] = at(s, 78000, -4500);
  world.addSam('nebo', 1, nEw, eEw, back, null, env);
  if (m48n6) {
    const [n400, e400] = at(s, 70000, 2500);
    world.addSam('s400', 1, n400, e400, back, m48n6, env);
  }
  if (m57e6) {
    const [nPan, ePan] = at(s, 64000, -1500);
    world.addSam('pantsir', 1, nPan, ePan, back, m57e6, env);
  }
  if (m9m342) {
    const [nMan, eMan] = at(s, 58000, 1200);
    world.addSam('manpads', 1, nMan, eMan, back, m9m342, env);
  }
  const [nb, eb] = at(s, 74000, 0);
  world.ground.addTarget({ kind: 'bunker', name: 'IADS Command Post', team: 1, north: nb, east: eb, heading: back }, env.terrain);
}

/**
 * Naval Strike / Carrier Strike Group battle over open water:
 *  - Hostile Surface Action Group (~65 km ahead): Type 055 Renhai DDG flagship + 2× Admiral Gorshkov FFG escorts
 *    steaming in diamond screen with active phased-array SAMs and point-defense CIWS.
 *  - Friendly Aegis escort: Arleigh Burke Flight III DDG steaming ahead-starboard of HMS Queen Elizabeth.
 */
function setupNavalStrike(world: Battlespace, s: MissionStart, catalog: WeaponCatalog, env: World): void {
  const m48n6 = catalog['48n6'] as MissileData | undefined;
  const m9m317 = catalog['9m317'] as MissileData | undefined;
  const mim104 = catalog['mim104'] as MissileData | undefined;
  const back = s.hdg + Math.PI;
  const [nFlag, eFlag] = at(s, 65000, 0);
  const [nFlagEnd, eFlagEnd] = at(s, 5000, 0);
  const flag = world.addSam('ddg_055', 1, nFlag, eFlag, back, m48n6 ?? null, env);
  flag.parts[0]?.target.setRoute([[nFlagEnd, eFlagEnd]], 11);

  const [nEscL, eEscL] = at(s, 63200, -2400);
  const [nEscLEnd, eEscLEnd] = at(s, 3200, -2400);
  const escL = world.addSam('ffg_gorshkov', 1, nEscL, eEscL, back, m9m317 ?? null, env);
  escL.parts[0]?.target.setRoute([[nEscLEnd, eEscLEnd]], 11);

  const [nEscR, eEscR] = at(s, 63200, 2400);
  const [nEscREnd, eEscREnd] = at(s, 3200, 2400);
  const escR = world.addSam('ffg_gorshkov', 1, nEscR, eEscR, back, m9m317 ?? null, env);
  escR.parts[0]?.target.setRoute([[nEscREnd, eEscREnd]], 11);

  const [nAegis, eAegis] = at(s, -800, 1400);
  const [nAegisEnd, eAegisEnd] = at(s, 95000, 1400);
  const aegis = world.addSam('ddg_burke', 0, nAegis, eAegis, s.hdg, mim104 ?? null, env);
  aegis.parts[0]?.target.setRoute([[nAegisEnd, eAegisEnd]], 12);
}

/**
 * Close air support: a mechanised battalion's column on the move toward the front (three tanks leading, the BMPs, a
 * Shilka, three more tanks, the BTRs, the trucks at the tail, 45 m apart at 25 km/h) at the friendly line (three dug-in
 * positions, four trucks), and behind it the battery shelling that line (three 2S19 and three BM-21 in two lines, two
 * command bunkers — see Artillery), under three ZU-23 gun pits and an SA-15.
 * The whole layout is slid sideways off water and the shore.
 */
function setupCas(world: Battlespace, s0: MissionStart, catalog: WeaponCatalog, env: World): void {
  const sa15 = catalog['9m331'] as MissileData | undefined;
  const dry = (n: number, e: number) => env.terrain.surfaceAt?.(n, e) !== 'water' && env.terrain.heightAt(n, e) >= 6;
  // the first sideways offset where the column's route and the battery stand on dry ground
  const probe = (s: MissionStart) => [[42000, -3500], [40000, -3000], [36000, -1500], [31000, 0], [29500, 0], [29300, -380], [29450, 420], [46000, -2000], [47200, -1600]].every(([a, r]) => dry(...at(s, a, r)));
  let s = s0;
  for (const off of [0, 2000, -2000, 4000, -4000, 6000, -6000]) {
    const c = at(s0, 0, off), cand = { n: c[0], e: c[1], hdg: s0.hdg };
    if (probe(cand)) { s = cand; break; }
  }
  const back = s.hdg + Math.PI;
  // ---- the column
  const route: [number, number][] = [at(s, 40000, -3000), at(s, 36000, -1500), at(s, 31000, 0)];
  const [rn, re] = route[0], [fn, fe] = at(s, 42000, -3500);
  const dn = rn - fn, de = re - fe, len = Math.hypot(dn, de), un = dn / len, ue = de / len;
  const order: { kind: 'tank' | 'ifv' | 'apc' | 'aaa' | 'truck-armoured' | 'vehicle'; variant?: string; name: string }[] = [
    { kind: 'tank', variant: 't90am', name: 'Tank 1' }, { kind: 'tank', variant: 't72b3', name: 'Tank 2' }, { kind: 'tank', variant: 't72b3', name: 'Tank 3' },
    { kind: 'ifv', name: 'BMP 1' }, { kind: 'ifv', name: 'BMP 2' }, { kind: 'aaa', name: 'Shilka' }, { kind: 'ifv', name: 'BMP 3' }, { kind: 'ifv', name: 'BMP 4' },
    { kind: 'tank', variant: 't80u', name: 'Tank 4' }, { kind: 'tank', variant: 't72b3', name: 'Tank 5' }, { kind: 'tank', variant: 't90am', name: 'Tank 6' },
    { kind: 'apc', name: 'BTR 1' }, { kind: 'apc', name: 'BTR 2' }, { kind: 'truck-armoured', name: 'Supply truck 1' }, { kind: 'vehicle', name: 'Supply truck 2' },
  ];
  const heading = Math.atan2(ue, un);
  order.forEach((v, i) => {
    world.ground.addTarget({ kind: v.kind, variant: v.variant, name: v.name, team: 1, north: rn - un * 45 * i, east: re - ue * 45 * i, heading, route, speed_ms: 7 }, env.terrain);
  });
  // ---- the friendly line the column is driving at: dug-in positions and their trucks, under the battery's fire
  const line = at(s, 29500, 0);
  for (const [a, r, kind, name] of [[29600, -250, 'bunker', 'Friendly position 1'], [29550, 120, 'bunker', 'Friendly position 2'], [29450, 420, 'bunker', 'Friendly position 3'],
    [29300, -120, 'vehicle', 'Friendly truck 1'], [29280, 60, 'vehicle', 'Friendly truck 2'], [29250, 250, 'vehicle', 'Friendly truck 3'], [29320, -380, 'vehicle', 'Friendly truck 4']] as const) {
    world.ground.addTarget({ kind, name, team: 0, north: at(s, a, r)[0], east: at(s, a, r)[1], heading: s.hdg }, env.terrain);
  }
  // ---- the battery behind the column, facing the front, shelling the friendly line, with its command bunkers
  for (let i = 0; i < 3; i++) world.ground.addTarget({ kind: 'spg', name: `Howitzer ${i + 1}`, team: 1, north: at(s, 46000, -2600 + i * 90)[0], east: at(s, 46000, -2600 + i * 90)[1], heading: back, fireAt: line }, env.terrain);
  for (let i = 0; i < 3; i++) world.ground.addTarget({ kind: 'mlrs', name: `Grad ${i + 1}`, team: 1, north: at(s, 46600, -1100 + i * 70)[0], east: at(s, 46600, -1100 + i * 70)[1], heading: back, fireAt: line }, env.terrain);
  for (const [a, r] of [[47200, -1900], [47250, -1500]]) world.ground.addTarget({ kind: 'bunker', name: 'Command bunker', team: 1, north: at(s, a, r)[0], east: at(s, a, r)[1], heading: back }, env.terrain);
  // ---- air defence: gun pits round the battery, an SA-15 between it and the column
  for (const [a, r] of [[45400, -3300], [45500, 300], [47100, -700]]) world.ground.addTarget({ kind: 'aaa-gun', name: 'ZU-23', team: 1, north: at(s, a, r)[0], east: at(s, a, r)[1], heading: back }, env.terrain);
  if (sa15) { const [n, e] = at(s, 43500, -1200); world.addSam('sa15', 1, n, e, back, sa15, env); }
}
