/**
 * What an aircraft carries: the weapon on each station, its bay doors, the gun and its rounds. The store masses join
 * the mass model; external stores and open bays add drag where they are (so they also pitch and yaw the jet). An
 * aircraft starts clean — the game loads a loadout, the tests fly clean.
 */
import type { AircraftData } from '../data/schema';
import type { BombData, EquipmentData, GunData, MissileData, WeaponCatalog } from '../data/weaponSchema';
import { BASIC_COMBAT_SYSTEMS, type CombatSystems } from '../data/combatSchema';
import { COMBAT } from '../combat/tuning';
import { Vec3 } from '../math/vec3';
import type { StoreMass } from '../body/MassModel';

type StoresData = NonNullable<AircraftData['stores']>;

export interface Station {
  readonly id: string;
  /** store reference point (its centre), body frame (m) */
  readonly pos: Vec3;
  readonly bay: string | null;
  readonly launch: 'rail' | 'eject' | 'trapeze';
  readonly types: readonly string[];
  weapon: MissileData | null;
  bomb: BombData | null;
  equipment: EquipmentData | null;
  readonly store: MissileData | BombData | EquipmentData | null;
}
/** optional fits: a helmet-sight retrofit, a towed-decoy kit, a targeting pod (laser designation) where it is a pod */
export interface EquipmentFit { hmd: boolean; towed: boolean; tgp?: boolean; }
export interface JettisonedWeapon {
  stationId: string;
  weaponId: string;
  name: string;
  mass_kg: number;
  kind: 'missile' | 'bomb' | 'tank';
}
export interface StationSnapshot { station: string; weapon: string | null; bomb: string | null; equipment: string | null; }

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
  readonly masses: StoreMass[] = [];
  readonly drag: DragItem[] = [];
  version = 0;
  readonly upgrades: EquipmentFit = { hmd: false, towed: false };
  private gunMass: { id: string; mass: number; pos: Vec3 } | null = null;
  /**
   * where a targeting pod hangs: below the fuselage ahead of the CG (the average station position), on the centreline —
   * or 0.6 m to the right when a centreline station is there (the F-16's chin station 5R beside its centreline store)
   */
  get podPos(): Vec3 {
    const st = this.stations.filter((s) => !s.bay);
    const x = st.length ? st.reduce((a, s) => a + s.pos.x, 0) / st.length + 1.5 : 0;
    return new Vec3(x, st.some((s) => Math.abs(s.pos.y) < 0.3) ? 0.6 : 0, 1.2);
  }
  private readonly bayCentre = new Map<string, Vec3>();

  /** `tail`: where a towed-decoy kit sits (body frame, m): the aft fuselage, not the datum — the F-35's datum is its nose */
  constructor(readonly data: StoresData | undefined, readonly avionics: CombatSystems = BASIC_COMBAT_SYSTEMS, private readonly tail = new Vec3()) {
    this.stations = (data?.stations ?? []).map((s) => ({ id: s.id, pos: Vec3.from(s.pos_m), bay: s.bay ?? null, launch: s.launch, types: s.types, weapon: null, bomb: null, equipment: null, get store() { return this.weapon ?? this.bomb ?? this.equipment; } }));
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
  validate(loadout: string | Record<string, string> | undefined, catalog: WeaponCatalog, upgrades: EquipmentFit = { hmd: false, towed: false }): Record<string, string> {
    if (upgrades.hmd && this.avionics.hmd === 'none') throw new Error('This aircraft does not support a helmet sight');
    if (upgrades.towed && !this.avionics.towed) throw new Error('This aircraft does not support a towed decoy');
    if (upgrades.tgp && this.avionics.targetingPod !== 'pod') throw new Error('This aircraft does not carry a targeting pod');
    const map = typeof loadout === 'object' ? loadout : this.data?.loadouts[loadout ?? this.data.defaultLoadout];
    if (!map && loadout !== undefined) throw new Error(`Unknown loadout '${String(loadout)}'`);
    for (const [sid, wid] of Object.entries(map ?? {})) {
      const s = this.stations.find((x) => x.id === sid), w = catalog[wid];
      if (!s) throw new Error(`No station '${sid}'`);
      if (!w || w.kind === 'gun' || !s.types.includes(wid)) throw new Error(`Station '${sid}' cannot carry '${wid}'`);
      // guided stores go in weapon bays (JDAM in an F-22 or F-35); the falling game bomb has no bay release
      if (w.kind === 'bomb' && !w.guidance && s.bay !== null) throw new Error(`Game bombs require an external station ('${sid}' is internal)`);
    }
    if (this.gun && catalog[this.gun.type]?.kind !== 'gun') throw new Error(`Gun '${this.gun.type}' is not in the catalogue`);
    return { ...map };
  }

  load(loadout: string | Record<string, string> | undefined, catalog: WeaponCatalog, upgrades: EquipmentFit = { hmd: false, towed: false }): void {
    // Validate the entire proposal before touching ammunition, bays or installed stores.
    const map = this.validate(loadout, catalog, upgrades);
    for (const s of this.stations) { s.weapon = null; s.bomb = null; s.equipment = null; }
    for (const [sid, wid] of Object.entries(map)) {
      const s = this.stations.find((x) => x.id === sid)!, w = catalog[wid];
      if (w.kind === 'missile') s.weapon = w;
      else if (w.kind === 'bomb') s.bomb = w;
      else if (w.kind === 'equipment') s.equipment = w;
    }
    if (this.gun) {
      const g = catalog[this.gun.type];
      if (!g || g.kind !== 'gun') throw new Error(`stores: gun '${this.gun.type}' is not in the weapon catalogue`);
      this.gun.data = g;
      this.gun.rounds = this.gun.capacity;
    }
    for (const b of this.bays) b.open = b.want = 0;
    Object.assign(this.upgrades, { tgp: false }, upgrades);
    this.rebuild();
  }

  clear(): void {
    for (const s of this.stations) { s.weapon = null; s.bomb = null; s.equipment = null; }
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

  /** Bomb release is separate from missile launch and never arms a seeker. The aircraft owner updates its mass model. */
  releaseBomb(stationId: string): BombData | null {
    const s = this.stations.find((station) => station.id === stationId);
    if (!s?.bomb) return null;
    if (s.bay !== null) {
      if (!s.bomb.guidance) return null;
      const bay = this.bays.find((b) => b.id === s.bay);
      if (!bay || bay.want === 0 || bay.open < 0.99) return null;
    }
    const bomb = s.bomb;
    s.bomb = null; this.rebuild(); return bomb;
  }

  hasJammerPod(): boolean {
    return this.stations.some((s) => s.equipment?.role === 'jammer');
  }

  jettisonableExternalStores(): JettisonedWeapon[] {
    const items: JettisonedWeapon[] = [];
    for (const station of this.stations) {
      const tank = station.equipment?.role === 'fuel' ? station.equipment : null;
      const weapon = station.weapon ?? station.bomb ?? tank;
      if (station.bay !== null || !weapon) continue;
      items.push({ stationId: station.id, weaponId: weapon.id, name: weapon.name, mass_kg: weapon.mass_kg, kind: weapon.kind === 'equipment' ? 'tank' : weapon.kind });
    }
    return items;
  }

  /** Emergency removal of external missiles, bombs and drop tanks. Internal stores, pods and gun ammunition stay. */
  jettisonExternalWeapons(): JettisonedWeapon[] {
    const removed = this.jettisonableExternalStores();
    for (const item of removed) {
      const station = this.stations.find((s) => s.id === item.stationId)!;
      if (item.kind === 'tank') station.equipment = null;
      else if (item.kind === 'bomb') station.bomb = null;
      else station.weapon = null;
    }
    if (removed.length) this.rebuild();
    return removed;
  }

  drop(stationId: string): void {
    const s = this.stations.find((x) => x.id === stationId);
    if (s) { s.weapon = null; s.bomb = null; s.equipment = null; this.rebuild(); }
  }

  snapshot(): StationSnapshot[] {
    return this.stations.map((s) => ({ station: s.id, weapon: s.weapon?.id ?? null, bomb: s.bomb?.id ?? null, equipment: s.equipment?.id ?? null }));
  }

  /**
   * Multiplayer: what another machine's aircraft carries now (its launches, releases, jettison, a rearm), store by
   * store; unknown ids leave a station empty. The gun keeps its type and is refilled.
   */
  applySnapshot(snapshot: readonly StationSnapshot[], catalog: WeaponCatalog, upgrades?: EquipmentFit): void {
    const item = <K extends 'missile' | 'bomb' | 'equipment'>(id: string | null, kind: K) => {
      const w = id ? catalog[id] : undefined;
      return w && w.kind === kind ? w as Extract<WeaponCatalog[string], { kind: K }> : null;
    };
    for (const s of this.stations) {
      const snap = snapshot.find((x) => x.station === s.id);
      s.weapon = item(snap?.weapon ?? null, 'missile');
      s.bomb = item(snap?.bomb ?? null, 'bomb');
      s.equipment = item(snap?.equipment ?? null, 'equipment');
    }
    if (this.gun && !this.gun.data) {
      const g = catalog[this.gun.type];
      if (g?.kind === 'gun') this.gun.data = g;
    }
    if (this.gun) this.gun.rounds = this.gun.capacity;
    if (upgrades) Object.assign(this.upgrades, upgrades);
    this.rebuild();
  }

  consumeGunRound(): boolean {
    if (!this.gun?.data || this.gun.rounds <= 0) return false;
    this.gun.rounds--;
    if (this.gunMass) this.gunMass.mass = this.gun.rounds * this.gun.data.projectileMass_kg * COMBAT.guns.roundMassFactor;
    return true;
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

  /** the lowest carriage load-factor limit of what is carried (drop tanks), or Infinity */
  get limitG(): number {
    let g = Infinity;
    for (const s of this.stations) if (s.equipment?.limit_g) g = Math.min(g, s.equipment.limit_g);
    return g;
  }

  /** radar cross-section added by external stores and open bays (m², nominal omnidirectional sum) */
  get rcsAdded(): number {
    let r = 0;
    for (const s of this.stations) if (s.store && !s.bay) r += s.store.carriage.rcs_m2;
    if (this.upgrades.tgp) r += 0.4;
    for (const b of this.bays) r += b.rcsOpen * b.open;
    return r;
  }

  /**
   * Directional RCS added by external stores and open bays toward observer unit direction `d` (body FRD: x fwd,
   * y right, z down). Under-wing stores are partially masked from directly above; belly bays spike strongly from
   * below/front-below and are largely shielded from straight above; side bays expose primarily toward their own side.
   */
  rcsAddedToward(d: Vec3): number {
    const storeWeight = Math.max(0.45, Math.min(1, 0.45 + 0.55 * (1 - Math.max(-d.z, 0) ** 2)));
    let r = 0;
    for (const s of this.stations) if (s.store && !s.bay) r += s.store.carriage.rcs_m2 * storeWeight;
    if (this.upgrades.tgp) r += 0.4 * storeWeight;
    for (const b of this.bays) {
      if (b.open <= 0) continue;
      const c = this.bayCentre.get(b.id);
      let bayWeight: number;
      if (c && Math.abs(c.y) > 0.8) {
        const sideDir = c.y < 0 ? -d.y : d.y;
        bayWeight = Math.max(0.15, Math.min(1.15, 0.15 + 0.85 * Math.max(sideDir, 0) + 0.45 * Math.max(d.x, 0) + 0.35 * Math.max(d.z, 0)));
      } else {
        bayWeight = Math.max(0.12, Math.min(1.25, 0.12 + 0.58 * Math.max(d.x, 0) + 0.45 * Math.max(-d.x, 0) + 0.45 * Math.abs(d.y) + 1.13 * Math.max(d.z, 0)));
      }
      r += b.rcsOpen * b.open * bayWeight;
    }
    return r;
  }

  private rebuild(): void {
    this.masses.length = 0;
    for (const s of this.stations) if (s.store) this.masses.push({ id: s.id, mass: s.store.mass_kg, pos: s.pos, fuel_kg: s.equipment?.fuel_kg });
    this.gunMass = this.gun?.data ? { id: 'gun-ammunition', mass: this.gun.rounds * this.gun.data.projectileMass_kg * COMBAT.guns.roundMassFactor, pos: this.gun.pos } : null;
    if (this.gunMass) this.masses.push(this.gunMass);
    if (this.upgrades.towed) this.masses.push({ id: 'towed-kit', mass: 18, pos: this.tail });
    // a targeting pod under the intake / centreline, ~210 kg
    if (this.upgrades.tgp) this.masses.push({ id: 'targeting-pod', mass: 210, pos: this.podPos });
    this.rebuildDrag();
    this.version++;
  }

  private rebuildDrag(): void {
    this.drag.length = 0;
    for (const s of this.stations) if (s.store && !s.bay) this.drag.push({ pos: s.pos, area: s.store.carriage.dragArea_m2 });
    if (this.upgrades.tgp) this.drag.push({ pos: this.podPos, area: 0.05 });
    for (const b of this.bays) if (b.open > 0) this.drag.push({ pos: this.bayCentre.get(b.id)!, area: b.dragArea * b.open });
  }
}
