/**
 * The airfields' buildings under fire: every burst near one (a bomb, a missile, an artillery round) damages it by the
 * explosive model (blast.ts) against its construction — a hardened aircraft shelter is built to take a near miss and
 * falls only to a heavy direct hit; hangars, the tower, the offices and the fire station are ordinary structures (one
 * 500 lb bomb wrecks part of one, a 2000 lb bomb the whole); a fuel tank, the radar or a parked jet is soft. A building brought to
 * nothing is a ruin: its rubble is what the physics meets from then on (this world's Ruins), and the view and the
 * effects learn of it from `events`. Headless.
 */
import type { Vec3 } from '../math/vec3';
import { LAYOUTS, buildingKey, Ruins, type Building } from '../../world/airfieldLayout';
import { blastDamage, gunEffect, type Armour, type Warhead } from './blast';

const PROTECTION: Record<Building['kind'], Armour | null> = {
  has: 'hardened', hangar: 'structure', tower: 'structure', ops: 'structure', fire: 'structure', tank: 'soft', radar: 'soft', berm: null, parked: 'soft',
};

export interface StructureCredit { id: number; team: number; weapon: string }
export interface StructureEvent { key: string; time: number; field: string; index: number; pos: [number, number, number]; kind: Building['kind']; source?: number; team?: number; weapon?: string }
export interface StructureSnapshot { health: [string, number][]; teams: [string, number][] }
export interface FieldIntegrity {
  fieldId: string; fuel: number; hangars: number; tower: number;
  fuelDegraded: boolean; repairDegraded: boolean;
}

export class AirfieldStructures {
  readonly ruins = new Ruins();
  /** airfields assigned to a side in a ground battle; other fields are neutral */
  readonly teams = new Map<string, number>();
  /** the remaining strength (0..1) of each damaged building, by key */
  private readonly health = new Map<string, number>();
  readonly events: StructureEvent[] = [];

  reset(): void { this.health.clear(); this.events.length = 0; this.ruins.clear(); this.teams.clear(); }
  snapshot(): StructureSnapshot { return { health: [...this.health], teams: [...this.teams] }; }
  apply(s: StructureSnapshot): void {
    const keys = new Set(s.health.filter(([, health]) => health <= 0).map(([key]) => key));
    for (const key of this.ruins.keys) if (!keys.has(key)) this.ruins.set(key, false);
    for (const key of keys) this.ruins.set(key, true);
    this.health.clear(); for (const [key, health] of s.health) this.health.set(key, health);
    this.teams.clear(); for (const [key, team] of s.teams) this.teams.set(key, team);
  }

  /** a burst of `charge` kg TNT at `pos` (NED); returns the keys of the buildings it brought down */
  burst(pos: Vec3, charge: number, warhead: Warhead, time: number, credit?: StructureCredit): string[] {
    const down: string[] = [];
    const reach = 12 * Math.cbrt(charge);
    for (const l of LAYOUTS) {
      const [u, v] = l.field.toFrame(pos.x, pos.y), [u0, u1, v0, v1] = l.site;
      if (u < u0 - reach || u > u1 + reach || v < v0 - reach || v > v1 + reach) continue;
      const alt = -pos.z - l.field.elevation;
      l.buildings.forEach((b, i) => {
        const armour = PROTECTION[b.kind], key = buildingKey(l, i);
        if (!armour || (this.health.get(key) ?? 1) <= 0) return;
        const du = u < b.u0 ? b.u0 - u : u > b.u1 ? u - b.u1 : 0, dv = v < b.v0 ? b.v0 - v : v > b.v1 ? v - b.v1 : 0;
        const dh = alt > b.height ? alt - b.height : alt < 0 ? -alt : 0;
        const distance = Math.hypot(du, dv, dh);
        if (distance >= reach) return;
        // a shelter was built to take a 500 lb bomb on its roof: one direct hit takes a quarter of it, a 2000 lb one all
        const share = Math.min(blastDamage(distance, charge, armour, warhead, distance < 0.5), b.kind === 'has' ? charge / 400 : 1);
        if (share < 1e-3) return;
        const left = Math.max(0, (this.health.get(key) ?? 1) - share);
        this.setHealth(key, left, time, credit);
        if (left <= 0) down.push(key);
      });
    }
    return down;
  }

  /** A shell stopped by the solid building. Returns its key, allowing a replica to claim the hit. */
  at(pos: Vec3, allowance = 0): string | null {
    for (const l of LAYOUTS) {
      const [u, v] = l.field.toFrame(pos.x, pos.y), alt = -pos.z - l.field.elevation;
      for (let i = 0; i < l.buildings.length; i++) {
        const b = l.buildings[i], key = buildingKey(l, i);
        if (PROTECTION[b.kind] && this.strength(key) > 0 && u >= b.u0 - allowance && u <= b.u1 + allowance && v >= b.v0 - allowance && v <= b.v1 + allowance && alt >= -allowance && alt <= b.height + allowance) return key;
      }
    }
    return null;
  }
  gunHit(key: string, points: number, calibre: number, time: number, credit: StructureCredit): void {
    const l = LAYOUTS.find((l) => key.startsWith(l.field.id + ':')), i = Number(key.split(':')[1]);
    const b = l?.buildings[i];
    if (!b || !PROTECTION[b.kind] || this.strength(key) <= 0) return;
    const share = points * gunEffect(PROTECTION[b.kind]!, calibre) / 100;
    this.setHealth(key, Math.max(0, this.strength(key) - share), time, credit);
  }
  private setHealth(key: string, left: number, time: number, credit?: StructureCredit): void {
    const before = this.strength(key);
    this.health.set(key, left);
    if (left > 0 || before <= 0) return;
    this.ruins.set(key, true);
    const l = LAYOUTS.find((l) => key.startsWith(l.field.id + ':'))!, i = Number(key.split(':')[1]), b = l.buildings[i];
    const [n, e] = l.field.point((b.u0 + b.u1) / 2, (b.v0 + b.v1) / 2);
    this.events.push({ key, time, field: l.field.id, index: i, pos: [n, e, -(l.field.elevation + b.height)], kind: b.kind,
      source: credit?.id, team: this.teams.get(l.field.id), weapon: credit?.weapon });
  }

  /** the strength left in a building (1 untouched, 0 a ruin) */
  strength(key: string): number { return this.health.get(key) ?? 1; }

  fieldIntegrity(fieldId: string): FieldIntegrity | null {
    const layout = LAYOUTS.find((l) => l.field.id === fieldId);
    if (!layout) return null;
    const mean = (kind: Building['kind']) => {
      let total = 0, count = 0;
      layout.buildings.forEach((b, i) => { if (b.kind === kind) { total += this.strength(buildingKey(layout, i)); count++; } });
      return count ? total / count : 1;
    };
    const fuel = mean('tank'), hangars = mean('hangar');
    return { fieldId, fuel, hangars, tower: mean('tower'), fuelDegraded: fuel === 0, repairDegraded: hangars === 0 };
  }
}
