/**
 * Environment the aircraft flies in: terrain height (MSL, m) as a function of NED north/east position,
 * plus the runway definition. Physics uses the exact function (no mesh), the renderer samples the same one.
 */
import type { CloudLayer } from './CloudVisibility';

export interface Terrain {
  /** terrain/sea surface height above MSL (m) at north/east (m); sea = 0 */
  heightAt(north: number, east: number): number;
  /** surface type for ground contact friction: 'runway' | 'grass' | 'water' | … */
  surfaceAt?(north: number, east: number): 'runway' | 'ground' | 'water';
  /** an upper bound of `heightAt` anywhere (m): line-of-sight and crash checks above it need no terrain samples */
  maxHeight?: number;
}

export const flatTerrain = (h = 0): Terrain => ({ heightAt: () => h, surfaceAt: () => 'runway', maxHeight: h });

export interface World {
  terrain: Terrain;
  /** wind in NED (m/s); zero by default, interface reserved */
  windNED: [number, number, number];
  /** Optional shared cloud field for optical game sensors. Absent means clear air in headless scenarios. */
  clouds?: CloudLayer;
}

export const defaultWorld = (terrain: Terrain = flatTerrain()): World => ({ terrain, windNED: [0, 0, 0] });
