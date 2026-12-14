/**
 * Environment the aircraft flies in: terrain height (MSL, m) as a function of NED north/east position,
 * plus the runway definition. Physics uses the exact function (no mesh), the renderer samples the same one.
 */
import type { CloudLayer } from './CloudVisibility';
import type { WindField } from './weather/Wind';
import type { WeatherFront } from './weather/Weather';
import { Vec3 } from './math/vec3';

export const SURFACE_UP = Object.freeze(new Vec3(0, 0, -1));
export type TerrainSurface = 'runway' | 'grass' | 'dirt' | 'mud' | 'ground' | 'water';

export interface Terrain {
  /** terrain/sea surface height above MSL (m) at north/east (m); sea = 0 */
  heightAt(north: number, east: number): number;
  /** Outward unit normal in NED, borrowed; absent = level surface. */
  normalAt?(north: number, east: number): Vec3;
  /** surface type for ground contact friction: 'runway' | 'grass' | 'water' | … */
  surfaceAt?(north: number, east: number): TerrainSurface;
  /** an upper bound of `heightAt` anywhere (m): line-of-sight and crash checks above it need no terrain samples */
  maxHeight?: number;
  /** the ground's own velocity north/east (m/s) where it moves (a ship's deck); absent or null = still */
  surfaceVelocity?(north: number, east: number): [number, number] | null;
  /** the velocity a STOVL hover holds relative to near a moving deck (null = the ground's) */
  hoverReference?(north: number, east: number, alt: number): [number, number] | null;
}

export const flatTerrain = (h = 0): Terrain => ({ heightAt: () => h, surfaceAt: () => 'runway', maxHeight: h });

export interface World {
  terrain: Terrain;
  /** a constant wind in NED (m/s) for the effects that drift with the air (trails, parachutes); the weather's surface
   * wind when one is set */
  windNED: [number, number, number];
  /** the weather's wind by height and its turbulence (absent = still air); the aircraft fly in it */
  wind?: WindField;
  weather?: WeatherFront;
  /** Optional shared cloud field for optical game sensors. Absent means clear air in headless scenarios. */
  clouds?: CloudLayer;
  /** Optional unit NED direction vector toward the sun for IR solar glare physics. Absent in headless tests unless set. */
  sunDirection?: [number, number, number];
}

export const defaultWorld = (terrain: Terrain = flatTerrain()): World => ({ terrain, windNED: [0, 0, 0] });
