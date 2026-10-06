import type { Battlespace } from './Battlespace';
import type { Terrain, World } from '../World';
import type { ScenarioId } from './Scenario';
import type { MissileData, WeaponCatalog } from '../data/weaponSchema';

/** Authored game range, away from the friendly runway. Coordinates are shared by briefing and spawn. */
export const GROUND_RANGE = { north: -5000, east: 2500, approachNorth: -8500, approachEast: 2500 } as const;

/** the player's start (north, east, heading rad) the SEAD and convoy objectives are placed ahead of */
export interface MissionStart { n: number; e: number; hdg: number }

export function setupGroundMission(world: Battlespace, terrain: Terrain, scenario: ScenarioId, start?: MissionStart, catalog?: WeaponCatalog, env?: World): void {
  if (scenario === 'sead' || scenario === 'convoy-strike') { if (start && catalog && env) setupSam(world, scenario, start, catalog, env); return; }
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
