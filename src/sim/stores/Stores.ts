/**
 * What an aircraft carries: the weapon on each station, its bay doors, the gun and its rounds. The store masses join
 * the mass model; external stores and open bays add drag where they are (so they also pitch and yaw the jet). An
 * aircraft starts clean — the game loads a loadout, the tests fly clean.
 */
import type { AircraftData } from '../data/schema';
import type { GunData, MissileData, WeaponCatalog } from '../data/weaponSchema';
import { Vec3 } from '../math/vec3';

type StoresData = NonNullable<AircraftData['stores']>;

export interface Station {
  readonly id: string;
  /** store reference point (its centre), body frame (m) */
  readonly pos: Vec3;
  readonly bay: string | null;
  readonly launch: 'rail' | 'eject' | 'trapeze';
  readonly types: readonly string[];
  weapon: MissileData | null;
}

export interface Bay {
  readonly id: string;
  readonly open_s: number;
  readonly dragArea: number;
  readonly rcsOpen: number;
  /** door position 0 (closed) … 1 (open), and where it is going */
  open: number;
  want: number;
}

export interface DragItem {
  pos: Vec3;
  /** drag area (m²) */
  area: number;
}

export class Stores {
  readonly stations: Station[];
  readonly bays: Bay[];
  readonly gun: { readonly type: string; readonly pos: Vec3; readonly capacity: number; data: GunData | null; rounds: number } | null;
  /** point masses for the mass model, and the drag items; rebuilt when the stores change (`version` counts changes) */
  readonly masses: { id: string; mass: number; pos: Vec3 }[] = [];
  readonly drag: DragItem[] = [];
  version = 0;
  private readonly bayCentre = new Map<string, Vec3>();

  constructor(readonly data: StoresData | undefined) {
    this.stations = (data?.stations ?? []).map((s) => ({ id: s.id, pos: Vec3.from(s.pos_m), bay: s.bay ?? null, launch: s.launch, types: s.types, weapon: null }));
    this.bays = (data?.bays ?? []).map((b) => ({ id: b.id, open_s: b.open_s, dragArea: b.dragArea_m2, rcsOpen: b.rcsOpen_m2, open: 0, want: 0 }));
    // a bay's drag acts at the middle of its stations
    for (const b of this.bays) {
      const st = this.stations.filter((s) => s.bay === b.id);
      const c = new Vec3();
      for (const s of st) c.add(s.pos);
      this.bayCentre.set(b.id, st.length ? c.scale(1 / st.length) : c);
    }
    this.gun = data?.gun ? { type: data.gun.type, pos: Vec3.from(data.gun.pos_m), capacity: data.gun.rounds, data: null, rounds: 0 } : null;
    this.rebuild();
  }

  /** names of the loadouts in the data */
  get loadoutNames(): string[] {
    return Object.keys(this.data?.loadouts ?? {});
  }

  /**
   * Arm: a named loadout (or the default) or an explicit station → weapon map; the gun is filled. Weapons a station
   * cannot carry, or that are not in the catalogue, throw.
   */
  load(loadout: string | Record<string, string> | undefined, catalog: WeaponCatalog): void {
    const map = typeof loadout === 'object' ? loadout : (this.data?.loadouts[loadout ?? this.data.defaultLoadout] ?? {});
    for (const s of this.stations) s.weapon = null;
    for (const [sid, wid] of Object.entries(map)) {
      const s = this.stations.find((x) => x.id === sid);
      if (!s) throw new Error(`stores: no station '${sid}'`);
      const w = catalog[wid];
      if (!w || w.kind !== 'missile') throw new Error(`stores: '${wid}' is not a missile in the weapon catalogue`);
      if (!s.types.includes(wid)) throw new Error(`stores: station '${sid}' cannot carry '${wid}'`);
      s.weapon = w;
    }
    if (this.gun) {
      const g = catalog[this.gun.type];
      if (!g || g.kind !== 'gun') throw new Error(`stores: gun '${this.gun.type}' is not in the weapon catalogue`);
      this.gun.data = g;
      this.gun.rounds = this.gun.capacity;
    }
    for (const b of this.bays) b.open = b.want = 0;
    this.rebuild();
  }

  clear(): void {
    for (const s of this.stations) s.weapon = null;
    if (this.gun) this.gun.rounds = 0;
    this.rebuild();
  }

  /** Take the weapon off a station (it is being launched); null if empty. */
  release(stationId: string): MissileData | null {
    const s = this.stations.find((x) => x.id === stationId);
    if (!s || !s.weapon) return null;
    const w = s.weapon;
    s.weapon = null;
    this.rebuild();
    return w;
  }

  /** command a bay's doors open or closed */
  setBay(id: string, open: boolean): void {
    const b = this.bays.find((x) => x.id === id);
    if (b) b.want = open ? 1 : 0;
  }

  /** doors move at their own rate; returns true when a door moved (the drag changed) */
  step(dt: number): boolean {
    let moved = false;
    for (const b of this.bays) {
      if (b.open === b.want) continue;
      const d = dt / Math.max(b.open_s, 1e-3);
      b.open = b.want > b.open ? Math.min(b.want, b.open + d) : Math.max(b.want, b.open - d);
      moved = true;
    }
    if (moved) this.rebuildDrag();
    return moved;
  }

  /** radar cross-section added by external stores and open bays (m²) */
  get rcsAdded(): number {
    let r = 0;
    for (const s of this.stations) if (s.weapon && !s.bay) r += s.weapon.carriage.rcs_m2;
    for (const b of this.bays) r += b.rcsOpen * b.open;
    return r;
  }

  private rebuild(): void {
    this.masses.length = 0;
    for (const s of this.stations) if (s.weapon) this.masses.push({ id: s.id, mass: s.weapon.mass_kg, pos: s.pos });
    this.rebuildDrag();
    this.version++;
  }

  private rebuildDrag(): void {
    this.drag.length = 0;
    for (const s of this.stations) if (s.weapon && !s.bay) this.drag.push({ pos: s.pos, area: s.weapon.carriage.dragArea_m2 });
    for (const b of this.bays) if (b.open > 0) this.drag.push({ pos: this.bayCentre.get(b.id)!, area: b.dragArea * b.open });
  }
}
