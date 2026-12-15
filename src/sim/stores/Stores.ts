/**
 * What an aircraft carries: the weapon on each station (single store or multi-rack adapter + N rounds), external
 * pylons (retaining residual RCS and Mach-scaled drag after release unless jettisoned with the store), bay doors,
 * built-in cannon or fitted gun pod, and ammunition. An aircraft starts clean — the game loads a loadout, tests fly
 * clean.
 */
import type { AircraftData } from '../data/schema';
import type { BombData, EquipmentData, GunData, MissileData, WeaponCatalog } from '../data/weaponSchema';
import { BASIC_COMBAT_SYSTEMS, type CombatSystems } from '../data/combatSchema';
import { COMBAT } from '../combat/tuning';
import { Vec3 } from '../math/vec3';
import type { StoreMass } from '../body/MassModel';
import { RACKS, parseStoreSpec, type RackDef, type RackId } from './racks';

type StoresData = NonNullable<AircraftData['stores']>;

export interface GunState {
  readonly type: string;
  readonly pos: Vec3;
  readonly capacity: number;
  data: GunData | null;
  rounds: number;
}

export interface Station {
  readonly id: string;
  /** store reference point (its centre), body frame (m) */
  readonly pos: Vec3;
  readonly bay: string | null;
  readonly launch: 'rail' | 'eject' | 'trapeze';
  readonly types: readonly string[];
  readonly pylonDragArea_m2: number;
  readonly pylonRcs_m2: number;
  weapon: MissileData | null;
  bomb: BombData | null;
  equipment: EquipmentData | null;
  /** optional multi-store adapter rack fitted to this station (TER, BRU-57, BRU-61, LAU-88, Sidekick, MBD3) */
  rack: RackDef | null;
  /** remaining rounds on this station (0 when empty; 1 for single store; up to rack.capacity or rocket-pod salvo rounds) */
  count: number;
  /** true while an external pylon/rail is mounted on this station (persists after release unless jettisonWithPylon) */
  pylonMounted: boolean;
  readonly store: MissileData | BombData | EquipmentData | null;
}

/** optional fits: a helmet-sight retrofit, a towed-decoy kit, a targeting pod (laser designation) where it is a pod */
export interface EquipmentFit { hmd: boolean; towed: boolean; tgp?: boolean; }

export type JettisonMode = 'all' | 'tanks' | 'a2g';

export interface JettisonedWeapon {
  stationId: string;
  weaponId: string;
  name: string;
  mass_kg: number;
  kind: 'missile' | 'bomb' | 'tank' | 'rack';
  count: number;
  rackId: RackId | null;
  pylonDropped: boolean;
  pos: Vec3;
  store: MissileData | BombData | EquipmentData | null;
}

export interface StationSnapshot {
  station: string;
  weapon: string | null;
  bomb: string | null;
  equipment: string | null;
  rack?: RackId | null;
  count?: number;
  pylon?: boolean;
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
  /** true for external stores/pylons that incur transonic/supersonic wave-drag growth; false for open bay cavity drag */
  external?: boolean;
}

export function stationMassKg(s: Station): number {
  let mass = s.rack ? s.rack.mass_kg : 0;
  if (s.weapon) mass += s.weapon.mass_kg * Math.max(1, s.count);
  else if (s.bomb) {
    if (s.bomb.salvo) {
      const frac = Math.max(0, Math.min(1, s.count / Math.max(1, s.bomb.salvo.rounds)));
      mass += s.bomb.mass_kg * (0.28 + 0.72 * frac);
    } else {
      mass += s.bomb.mass_kg * Math.max(1, s.count);
    }
  } else if (s.equipment) {
    mass += s.equipment.mass_kg;
  }
  return mass;
}

function stationExternalDrag(s: Station): number {
  if (s.bay !== null) return 0;
  if (s.store) {
    const mult = s.bomb?.salvo ? 1 : 1 + 0.55 * Math.max(0, s.count - 1);
    return (s.rack ? s.rack.dragArea_m2 : 0) + s.store.carriage.dragArea_m2 * mult;
  }
  if (s.pylonMounted) return (s.rack ? s.rack.dragArea_m2 : 0) + s.pylonDragArea_m2;
  return 0;
}

function stationExternalRcs(s: Station): number {
  if (s.bay !== null) return 0;
  if (s.store) {
    const mult = s.bomb?.salvo ? 1 : 1 + 0.45 * Math.max(0, s.count - 1);
    return Math.max(s.pylonRcs_m2, (s.rack ? s.rack.rcs_m2 : 0) + s.store.carriage.rcs_m2 * mult);
  }
  if (s.pylonMounted) return (s.rack ? s.rack.rcs_m2 : 0) + s.pylonRcs_m2;
  return 0;
}

export class Stores {
  readonly stations: Station[];
  readonly bays: Bay[];
  private readonly builtInGun: GunState | null;
  private podGun: GunState | null = null;
  /** point masses for the mass model, and the drag items; rebuilt when the stores change (`version` counts changes) */
  readonly masses: StoreMass[] = [];
  readonly drag: DragItem[] = [];
  version = 0;
  readonly upgrades: EquipmentFit = { hmd: false, towed: false };
  private gunMass: { id: string; mass: number; pos: Vec3 } | null = null;

  /** Built-in cannon if the airframe has one, else an active fitted gun pod (e.g. F-35B GPU-9/A 25 mm). */
  get gun(): GunState | null {
    return this.builtInGun ?? this.podGun;
  }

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
    this.stations = (data?.stations ?? []).map((s) => ({
      id: s.id,
      pos: Vec3.from(s.pos_m),
      bay: s.bay ?? null,
      launch: s.launch,
      types: s.types,
      pylonDragArea_m2: s.pylonDragArea_m2 ?? (s.bay ? 0 : s.pylon_m ? 0.012 : 0),
      pylonRcs_m2: s.pylonRcs_m2 ?? (s.bay ? 0 : s.pylon_m ? 0.14 : 0),
      weapon: null,
      bomb: null,
      equipment: null,
      rack: null,
      count: 0,
      pylonMounted: false,
      get store() { return this.weapon ?? this.bomb ?? this.equipment; },
    }));
    this.bays = (data?.bays ?? []).map((b) => ({ id: b.id, open_s: b.open_s, dragArea: b.dragArea_m2, rcsOpen: b.rcsOpen_m2, open: 0, want: 0 }));
    // a bay's drag acts at the middle of its stations
    for (const b of this.bays) {
      const st = this.stations.filter((s) => s.bay === b.id);
      const c = new Vec3();
      for (const s of st) c.add(s.pos);
      this.bayCentre.set(b.id, st.length ? c.scale(1 / st.length) : c);
    }
    this.builtInGun = data?.gun ? { type: data.gun.type, pos: Vec3.from(data.gun.pos_m), capacity: data.gun.rounds, data: null, rounds: 0 } : null;
    this.rebuild();
  }

  /** names of the loadouts in the data */
  get loadoutNames(): string[] {
    return Object.keys(this.data?.loadouts ?? {});
  }

  /**
   * Arm: a named loadout (or the default) or an explicit station → store-spec map; the gun (or fitted gun pod) is filled.
   * Weapons a station cannot carry, invalid rack specs, or ids missing from the catalogue throw.
   */
  validate(loadout: string | Record<string, string> | undefined, catalog: WeaponCatalog, upgrades: EquipmentFit = { hmd: false, towed: false }): Record<string, string> {
    if (upgrades.hmd && this.avionics.hmd === 'none') throw new Error('This aircraft does not support a helmet sight');
    if (upgrades.towed && !this.avionics.towed) throw new Error('This aircraft does not support a towed decoy');
    if (upgrades.tgp && this.avionics.targetingPod !== 'pod') throw new Error('This aircraft does not carry a targeting pod');
    const map = typeof loadout === 'object' ? loadout : this.data?.loadouts[loadout ?? this.data.defaultLoadout];
    if (!map && loadout !== undefined) throw new Error(`Unknown loadout '${String(loadout)}'`);
    for (const [sid, spec] of Object.entries(map ?? {})) {
      const s = this.stations.find((x) => x.id === sid);
      if (!s) throw new Error(`No station '${sid}'`);
      const parsed = parseStoreSpec(spec);
      const w = catalog[parsed.weaponId];
      if (spec.includes(':') && (!parsed.rack || parsed.count > parsed.rack.capacity)) {
        throw new Error(`Invalid rack spec '${spec}' on station '${sid}'`);
      }
      if (!w || w.kind === 'gun' || !s.types.includes(spec)) throw new Error(`Station '${sid}' cannot carry '${spec}'`);
      if (parsed.rack && w.kind === 'equipment') throw new Error(`Station '${sid}' cannot rack equipment '${spec}'`);
      // guided stores go in weapon bays (JDAM/SDB in F-22/F-35/J-20/Su-57); unguided bombs require an external station
      if (w.kind === 'bomb' && !w.guidance && s.bay !== null) throw new Error(`Game bombs require an external station ('${sid}' is internal)`);
      if (w.kind === 'equipment' && w.role === 'gun-pod' && (!w.gun || catalog[w.gun.type]?.kind !== 'gun')) {
        throw new Error(`Gun pod '${w.id}' references missing gun '${w.gun?.type ?? ''}'`);
      }
    }
    if (this.builtInGun && catalog[this.builtInGun.type]?.kind !== 'gun') throw new Error(`Gun '${this.builtInGun.type}' is not in the catalogue`);
    return { ...map };
  }

  load(loadout: string | Record<string, string> | undefined, catalog: WeaponCatalog, upgrades: EquipmentFit = { hmd: false, towed: false }): void {
    // Validate the entire proposal before touching ammunition, bays or installed stores.
    const map = this.validate(loadout, catalog, upgrades);
    for (const s of this.stations) {
      s.weapon = null; s.bomb = null; s.equipment = null; s.rack = null; s.count = 0; s.pylonMounted = false;
    }
    this.podGun = null;
    for (const [sid, spec] of Object.entries(map)) {
      const s = this.stations.find((x) => x.id === sid)!;
      const parsed = parseStoreSpec(spec);
      const w = catalog[parsed.weaponId];
      s.rack = parsed.rack;
      if (s.bay === null) s.pylonMounted = true;
      if (w.kind === 'missile') {
        s.weapon = w;
        s.count = parsed.count;
      } else if (w.kind === 'bomb') {
        s.bomb = w;
        s.count = w.salvo ? w.salvo.rounds : parsed.count;
      } else if (w.kind === 'equipment') {
        s.equipment = w;
        s.count = 1;
        if (!this.builtInGun && w.role === 'gun-pod' && w.gun) {
          const g = catalog[w.gun.type];
          if (g?.kind === 'gun') {
            this.podGun = { type: w.gun.type, pos: s.pos.clone(), capacity: w.gun.rounds, data: g, rounds: w.gun.rounds };
          }
        }
      }
    }
    if (this.builtInGun) {
      const g = catalog[this.builtInGun.type];
      if (!g || g.kind !== 'gun') throw new Error(`stores: gun '${this.builtInGun.type}' is not in the weapon catalogue`);
      this.builtInGun.data = g;
      this.builtInGun.rounds = this.builtInGun.capacity;
    }
    for (const b of this.bays) b.open = b.want = 0;
    Object.assign(this.upgrades, { tgp: false }, upgrades);
    this.rebuild();
  }

  clear(): void {
    for (const s of this.stations) {
      s.weapon = null; s.bomb = null; s.equipment = null; s.rack = null; s.count = 0; s.pylonMounted = false;
    }
    if (this.builtInGun) this.builtInGun.rounds = 0;
    this.podGun = null;
    this.rebuild();
  }

  /** Take one missile off a station (decrements multi-rack count; empty external pylon/rack remains). Null if empty. */
  release(stationId: string): MissileData | null {
    const s = this.stations.find((x) => x.id === stationId);
    if (!s || !s.weapon || s.count <= 0) return null;
    const w = s.weapon;
    s.count = Math.max(0, s.count - 1);
    if (s.count === 0) s.weapon = null;
    this.rebuild();
    return w;
  }

  /** Bomb/rocket release is separate from missile launch and never arms a seeker. Decrements multi-rack or salvo count. */
  releaseBomb(stationId: string): BombData | null {
    const s = this.stations.find((station) => station.id === stationId);
    if (!s?.bomb || s.count <= 0) return null;
    if (s.bay !== null) {
      if (!s.bomb.guidance) return null;
      const bay = this.bays.find((b) => b.id === s.bay);
      if (!bay || bay.want === 0 || bay.open < 0.99) return null;
    }
    const bomb = s.bomb;
    s.count = Math.max(0, s.count - 1);
    if (s.count === 0) s.bomb = null;
    this.rebuild();
    return bomb;
  }

  hasJammerPod(): boolean {
    return this.stations.some((s) => s.equipment?.role === 'jammer');
  }
  hasHtsPod(): boolean {
    return this.stations.some((s) => s.equipment?.role === 'hts');
  }
  hasIrstPod(): boolean {
    return this.stations.some((s) => s.equipment?.role === 'irst-pod');
  }
  hasExternalTgp(): boolean {
    return !!this.upgrades.tgp || this.stations.some((s) => s.equipment?.role === 'tgp');
  }

  jettisonableExternalStores(mode: JettisonMode = 'all'): JettisonedWeapon[] {
    const items: JettisonedWeapon[] = [];
    for (const station of this.stations) {
      if (station.bay !== null) continue;
      const tank = station.equipment?.role === 'fuel' ? station.equipment : null;
      if (mode === 'tanks') {
        if (!tank) continue;
        items.push({
          stationId: station.id, weaponId: tank.id, name: tank.name, mass_kg: tank.mass_kg,
          kind: 'tank', count: 1, rackId: null, pylonDropped: !!tank.jettisonWithPylon, pos: station.pos.clone(), store: tank,
        });
        continue;
      }
      if (mode === 'a2g') {
        if (station.bomb) {
          items.push({
            stationId: station.id, weaponId: station.bomb.id, name: station.bomb.name, mass_kg: stationMassKg(station),
            kind: 'bomb', count: station.count, rackId: station.rack?.id ?? null, pylonDropped: false, pos: station.pos.clone(), store: station.bomb,
          });
        } else if (!station.store && station.rack) {
          items.push({
            stationId: station.id, weaponId: `rack:${station.rack.id}`, name: station.rack.name, mass_kg: station.rack.mass_kg,
            kind: 'rack', count: 1, rackId: station.rack.id, pylonDropped: false, pos: station.pos.clone(), store: null,
          });
        }
        continue;
      }
      // Emergency 'all': external missiles, bombs, drop tanks and empty multi-racks (pods & internal stores stay)
      const store = station.weapon ?? station.bomb ?? tank;
      if (store) {
        const pylonDropped = store.kind === 'equipment' && !!store.jettisonWithPylon;
        items.push({
          stationId: station.id, weaponId: store.id, name: store.name, mass_kg: stationMassKg(station),
          kind: store.kind === 'equipment' ? 'tank' : store.kind, count: Math.max(1, station.count),
          rackId: station.rack?.id ?? null, pylonDropped, pos: station.pos.clone(), store,
        });
      } else if (station.rack) {
        items.push({
          stationId: station.id, weaponId: `rack:${station.rack.id}`, name: station.rack.name, mass_kg: station.rack.mass_kg,
          kind: 'rack', count: 1, rackId: station.rack.id, pylonDropped: false, pos: station.pos.clone(), store: null,
        });
      }
    }
    return items;
  }

  /** Selective or emergency removal of external stores. Internal stores, pods (ECM/HTS/IRST/TGP/gun pod) and gun ammo stay. */
  jettisonExternalWeapons(mode: JettisonMode = 'all'): JettisonedWeapon[] {
    const removed = this.jettisonableExternalStores(mode);
    for (const item of removed) {
      const station = this.stations.find((s) => s.id === item.stationId)!;
      if (item.kind === 'tank') station.equipment = null;
      else if (item.kind === 'bomb') station.bomb = null;
      else if (item.kind === 'missile') station.weapon = null;
      station.rack = null;
      station.count = 0;
      if (item.pylonDropped) station.pylonMounted = false;
    }
    if (removed.length) this.rebuild();
    return removed;
  }

  drop(stationId: string): void {
    const s = this.stations.find((x) => x.id === stationId);
    if (!s) return;
    if (s.equipment?.role === 'gun-pod' && !this.builtInGun) this.podGun = null;
    s.weapon = null; s.bomb = null; s.equipment = null; s.rack = null; s.count = 0; s.pylonMounted = false;
    this.rebuild();
  }

  snapshot(): StationSnapshot[] {
    return this.stations.map((s) => ({
      station: s.id,
      weapon: s.weapon?.id ?? null,
      bomb: s.bomb?.id ?? null,
      equipment: s.equipment?.id ?? null,
      ...(s.rack ? { rack: s.rack.id } : {}),
      ...(s.count > 1 ? { count: s.count } : {}),
      ...(s.pylonMounted ? { pylon: true } : {}),
    }));
  }

  /**
   * Multiplayer: what another machine's aircraft carries now (its launches, releases, jettison, a rearm), store by
   * store; unknown ids leave a station empty. Backward compatible with snapshots without rack/count/pylon fields.
   */
  applySnapshot(snapshot: readonly StationSnapshot[], catalog: WeaponCatalog, upgrades?: EquipmentFit): void {
    const item = <K extends 'missile' | 'bomb' | 'equipment'>(id: string | null, kind: K) => {
      const w = id ? catalog[id] : undefined;
      return w && w.kind === kind ? w as Extract<WeaponCatalog[string], { kind: K }> : null;
    };
    this.podGun = null;
    for (const s of this.stations) {
      const snap = snapshot.find((x) => x.station === s.id);
      s.weapon = item(snap?.weapon ?? null, 'missile');
      s.bomb = item(snap?.bomb ?? null, 'bomb');
      s.equipment = item(snap?.equipment ?? null, 'equipment');
      s.rack = snap?.rack && RACKS[snap.rack] ? RACKS[snap.rack] : null;
      s.count = s.store ? (snap?.count ?? (s.bomb?.salvo ? s.bomb.salvo.rounds : 1)) : 0;
      s.pylonMounted = s.bay === null ? (snap?.pylon ?? !!s.store) : false;
      if (!this.builtInGun && s.equipment?.role === 'gun-pod' && s.equipment.gun) {
        const g = catalog[s.equipment.gun.type];
        if (g?.kind === 'gun') {
          this.podGun = { type: s.equipment.gun.type, pos: s.pos.clone(), capacity: s.equipment.gun.rounds, data: g, rounds: s.equipment.gun.rounds };
        }
      }
    }
    if (this.builtInGun && !this.builtInGun.data) {
      const g = catalog[this.builtInGun.type];
      if (g?.kind === 'gun') this.builtInGun.data = g;
    }
    if (this.builtInGun) this.builtInGun.rounds = this.builtInGun.capacity;
    if (upgrades) Object.assign(this.upgrades, upgrades);
    this.rebuild();
  }

  consumeGunRound(): boolean {
    const g = this.gun;
    if (!g?.data || g.rounds <= 0) return false;
    g.rounds--;
    if (this.gunMass) this.gunMass.mass = g.rounds * g.data.projectileMass_kg * COMBAT.guns.roundMassFactor;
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

  /** radar cross-section added by external stores, empty mounted pylons/racks and open bays (m², omnidirectional sum) */
  get rcsAdded(): number {
    let r = 0;
    for (const s of this.stations) r += stationExternalRcs(s);
    if (this.upgrades.tgp && !this.stations.some((s) => s.equipment?.role === 'tgp')) r += 0.4;
    for (const b of this.bays) r += b.rcsOpen * b.open;
    return r;
  }

  /**
   * Directional RCS added by external stores, empty mounted pylons and open bays toward observer unit direction `d`
   * (body FRD: x fwd, y right, z down). Under-wing stores/pylons are partially masked from directly above; belly bays
   * spike strongly from below/front-below and are largely shielded from straight above; side bays expose primarily
   * toward their own side.
   */
  rcsAddedToward(d: Vec3): number {
    const storeWeight = Math.max(0.45, Math.min(1, 0.45 + 0.55 * (1 - Math.max(-d.z, 0) ** 2)));
    let r = 0;
    for (const s of this.stations) r += stationExternalRcs(s) * storeWeight;
    if (this.upgrades.tgp && !this.stations.some((s) => s.equipment?.role === 'tgp')) r += 0.4 * storeWeight;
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
    for (const s of this.stations) {
      const m = stationMassKg(s);
      if (m > 0) this.masses.push({ id: s.id, mass: m, pos: s.pos, fuel_kg: s.equipment?.fuel_kg });
    }
    const g = this.gun;
    this.gunMass = g?.data ? { id: 'gun-ammunition', mass: g.rounds * g.data.projectileMass_kg * COMBAT.guns.roundMassFactor, pos: g.pos } : null;
    if (this.gunMass) this.masses.push(this.gunMass);
    if (this.upgrades.towed) this.masses.push({ id: 'towed-kit', mass: 18, pos: this.tail });
    // a targeting pod under the intake / centreline, ~210 kg (skip if an explicit TGP pod is already loaded on a station)
    if (this.upgrades.tgp && !this.stations.some((s) => s.equipment?.role === 'tgp')) this.masses.push({ id: 'targeting-pod', mass: 210, pos: this.podPos });
    this.rebuildDrag();
    this.version++;
  }

  private rebuildDrag(): void {
    this.drag.length = 0;
    for (const s of this.stations) {
      const area = stationExternalDrag(s);
      if (area > 0) this.drag.push({ pos: s.pos, area, external: true });
    }
    if (this.upgrades.tgp && !this.stations.some((s) => s.equipment?.role === 'tgp')) this.drag.push({ pos: this.podPos, area: 0.05, external: true });
    for (const b of this.bays) if (b.open > 0) this.drag.push({ pos: this.bayCentre.get(b.id)!, area: b.dragArea * b.open, external: false });
  }
}
