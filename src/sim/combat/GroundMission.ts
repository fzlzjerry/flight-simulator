import type { Battlespace } from './Battlespace';
import type { Terrain } from '../World';
import type { ScenarioId } from './Scenario';

/** Authored game range, away from the friendly runway. Coordinates are shared by briefing and spawn. */
export const GROUND_RANGE = { north: -5000, east: 2500, approachNorth: -8500, approachEast: 2500 } as const;

export function setupGroundMission(world: Battlespace, terrain: Terrain, scenario: ScenarioId): void {
  if (scenario !== 'ground-training' && scenario !== 'ground-strike') return;
  const { north, east } = GROUND_RANGE;
  world.ground.addTarget({ kind: 'warehouse', name: 'Depot Alpha', team: 1, north, east }, terrain);
  world.ground.addTarget({ kind: 'vehicle', name: 'Supply Vehicle', team: 1, north: north + 450, east: east + 90 }, terrain);
  if (scenario === 'ground-strike') world.ground.addTarget({ kind: 'aaa', name: 'Air-defence Truck', team: 1, north: north + 1050, east: east - 200, heading: Math.PI }, terrain);
}
