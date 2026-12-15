/**
 * Multi-store carriage racks (TER-9A, BRU-57, BRU-61 4× SDB, LAU-88 3× Maverick, F-35A Sidekick 2× AMRAAM, MBD3 twin
 * bomb rack). Encoded in station `types` and `loadouts` strings as `<rackId>:<count>x<weaponId>` (e.g. `bru61:4xgbu39`,
 * `ter:3xmk82`, `sidekick:2xaim120d`) so existing aircraft schemas and loadout maps remain fully backward compatible.
 */
import type { WeaponCatalog } from '../data/weaponSchema';

export type RackId = 'ter' | 'bru57' | 'bru61' | 'lau88' | 'sidekick' | 'mbd3';

export interface RackDef {
  readonly id: RackId;
  readonly name: string;
  readonly capacity: number;
  readonly mass_kg: number;
  readonly dragArea_m2: number;
  readonly rcs_m2: number;
  /** Sub-store offsets relative to the station reference point, body FRD (x fwd, y right, z down, m). */
  readonly slots: readonly [number, number, number][];
}

export const RACKS: Record<RackId, RackDef> = {
  ter: {
    id: 'ter',
    name: 'TER-9A',
    capacity: 3,
    mass_kg: 55,
    dragArea_m2: 0.032,
    rcs_m2: 0.25,
    slots: [[0, 0, 0.24], [0, -0.26, 0.08], [0, 0.26, 0.08]],
  },
  bru57: {
    id: 'bru57',
    name: 'BRU-57/A',
    capacity: 2,
    mass_kg: 95,
    dragArea_m2: 0.038,
    rcs_m2: 0.3,
    slots: [[0, -0.28, 0.12], [0, 0.28, 0.12]],
  },
  bru61: {
    id: 'bru61',
    name: 'BRU-61/A',
    capacity: 4,
    mass_kg: 146,
    dragArea_m2: 0.03,
    rcs_m2: 0.22,
    slots: [[0.92, -0.15, 0.1], [0.92, 0.15, 0.1], [-0.92, -0.15, 0.1], [-0.92, 0.15, 0.1]],
  },
  lau88: {
    id: 'lau88',
    name: 'LAU-88/A',
    capacity: 3,
    mass_kg: 211,
    dragArea_m2: 0.055,
    rcs_m2: 0.45,
    slots: [[0, 0, 0.28], [0, -0.35, 0.08], [0, 0.35, 0.08]],
  },
  sidekick: {
    id: 'sidekick',
    name: 'Sidekick',
    capacity: 2,
    mass_kg: 28,
    dragArea_m2: 0.01,
    rcs_m2: 0.05,
    slots: [[0, -0.13, 0.02], [0, 0.13, 0.02]],
  },
  mbd3: {
    id: 'mbd3',
    name: 'MBD3-U6',
    capacity: 2,
    mass_kg: 85,
    dragArea_m2: 0.042,
    rcs_m2: 0.35,
    slots: [[0, -0.27, 0.12], [0, 0.27, 0.12]],
  },
};

export interface ParsedStoreSpec {
  readonly raw: string;
  readonly rackId: RackId | null;
  readonly rack: RackDef | null;
  readonly count: number;
  readonly weaponId: string;
}

const RACK_RE = /^([a-z0-9]+):(\d+)x([a-z0-9-]+)$/i;

/** Parse either a plain weapon id (`gbu12`) or a multi-rack spec (`bru61:4xgbu39`). */
export function parseStoreSpec(spec: string): ParsedStoreSpec {
  const m = RACK_RE.exec(spec);
  if (!m) return { raw: spec, rackId: null, rack: null, count: 1, weaponId: spec };
  const rid = m[1].toLowerCase() as RackId;
  const rack = RACKS[rid] ?? null;
  const count = Math.max(1, Number(m[2]));
  return { raw: spec, rackId: rack ? rid : null, rack, count, weaponId: m[3] };
}

export function formatStoreSpec(rackId: RackId | null, count: number, weaponId: string): string {
  return rackId ? `${rackId}:${count}x${weaponId}` : weaponId;
}

export function storeSpecWeaponId(spec: string): string {
  return parseStoreSpec(spec).weaponId;
}

export function isValidStoreSpec(spec: string, catalog: WeaponCatalog): boolean {
  const p = parseStoreSpec(spec);
  if (spec.includes(':') && (!p.rack || p.count > p.rack.capacity)) return false;
  const w = catalog[p.weaponId];
  return !!w && w.kind !== 'gun' && (!p.rack || w.kind !== 'equipment');
}
