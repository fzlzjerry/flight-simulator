/**
 * Mass properties: empty airframe + fixed point masses + fuel tanks.
 * Produces total mass, CG (body frame) and the inertia tensor about the CG.
 * Fuel tanks are point masses with an optional distributed inertia per kg (radius-of-gyration model). External tanks
 * (drop tanks on stations) join the fuel system while carried and feed first; jettisoned, their fuel goes with them.
 */
import { Vec3 } from '../math/vec3';
import { Mat3 } from '../math/mat3';
import type { AircraftData } from '../data/schema';

export interface Tank {
  id: string;
  capacity: number;
  pos: Vec3;
  /** distributed inertia per kg of fuel (kg·m² per kg) */
  inertiaPerKg: Vec3;
  mass: number;
  /** a drop tank on a station */
  external?: boolean;
}
/** a carried store: a point mass, and the fuel it holds when it is a drop tank */
export interface StoreMass { id: string; mass: number; pos: Vec3; fuel_kg?: number }

export class MassModel {
  readonly emptyMass: number;
  readonly cgEmpty: Vec3;
  readonly inertiaEmpty: Mat3;
  readonly fixed: { id: string; mass: number; pos: Vec3 }[];
  readonly tanks: Tank[];
  /** carried stores (weapons), point masses */
  stores: readonly StoreMass[] = [];
  private shed: { mass: number; pos: Vec3 }[] = [];
  private wingMask = 0;
  /** outputs */
  mass = 0;
  readonly cg = new Vec3();
  readonly inertia = new Mat3();
  readonly inertiaInv = new Mat3();

  constructor(data: AircraftData['mass']) {
    this.emptyMass = data.empty_kg;
    this.cgEmpty = Vec3.from(data.cgEmpty_m);
    const I = data.inertiaEmpty_kgm2;
    this.inertiaEmpty = Mat3.inertia(I.Ixx, I.Iyy, I.Izz, I.Ixz);
    this.fixed = data.fixed.map((f) => ({ id: f.id, mass: f.mass_kg, pos: Vec3.from(f.pos_m) }));
    this.tanks = data.fuelTanks.map((t) => {
      const ipk = t.inertiaPerKg_m2;
      return {
        id: t.id,
        capacity: t.capacity_kg,
        pos: Vec3.from(t.pos_m),
        inertiaPerKg: ipk ? Vec3.from(ipk) : new Vec3(),
        mass: t.capacity_kg * data.defaultFuelFraction,
      };
    });
    this.update();
  }

  get fuelMass(): number {
    let m = 0;
    for (const t of this.tanks) m += t.mass;
    return m;
  }

  get fuelCapacity(): number {
    let m = 0;
    for (const t of this.tanks) m += t.capacity;
    return m;
  }

  /** The internal tanks to a fraction of their capacity; drop tanks are loaded full (a crew fills what it hangs). */
  setFuelFraction(f: number): void {
    for (const t of this.tanks) t.mass = t.capacity * (t.external ? 1 : Math.min(Math.max(f, 0), 1));
    this.update();
  }

  /** Every tank, drop tanks included, to the same fraction (refuelling on the ground to a total). */
  setTotalFuelFraction(f: number): void {
    for (const t of this.tanks) t.mass = t.capacity * Math.min(Math.max(f, 0), 1);
    this.update();
  }

  /** Take on fuel (air-to-air refuelling): every tank fills pro rata to its space; returns the mass taken. */
  addFuel(kg: number): number {
    const space = this.fuelCapacity - this.fuelMass;
    if (kg <= 0 || space <= 0) return 0;
    const take = Math.min(kg, space), k = take / space;
    for (const t of this.tanks) t.mass += (t.capacity - t.mass) * k;
    return take;
  }

  /** fuel in the drop tanks (kg) */
  get externalFuel(): number {
    let m = 0;
    for (const t of this.tanks) if (t.external) m += t.mass;
    return m;
  }

  /** Remove fuel: the drop tanks first (proportionally), then the internal tanks proportionally; returns mass removed. */
  burn(kg: number): number {
    if (kg <= 0) return 0;
    let left = kg;
    for (const external of [true, false]) {
      let total = 0;
      for (const t of this.tanks) if (!!t.external === external) total += t.mass;
      if (total <= 0 || left <= 0) continue;
      const take = Math.min(left, total), k = take / total;
      for (const t of this.tanks) if (!!t.external === external) t.mass -= t.mass * k;
      left -= take;
    }
    return kg - left;
  }

  /** The carried stores; a drop tank among them joins the fuel system (full when newly hung), one gone leaves it. */
  setStores(stores: readonly StoreMass[]): void {
    this.stores = stores.slice();
    for (let i = this.tanks.length - 1; i >= 0; i--) {
      const t = this.tanks[i];
      if (t.external && !stores.some((s) => `store:${s.id}` === t.id && s.fuel_kg)) this.tanks.splice(i, 1);
    }
    for (const s of stores) {
      if (!s.fuel_kg || this.tanks.some((t) => t.id === `store:${s.id}`)) continue;
      this.tanks.push({ id: `store:${s.id}`, capacity: s.fuel_kg, pos: s.pos, inertiaPerKg: new Vec3(), mass: s.fuel_kg, external: true });
    }
    this.update();
  }

  /** scratch vectors: update() runs every physics step while fuel burns */
  private readonly sumC = new Vec3();
  private readonly arm = new Vec3();

  setDetachedWings(left: Vec3 | null, right: Vec3 | null): void {
    const mask = Number(!!left) + 2 * Number(!!right);
    if (this.wingMask === mask) return;
    this.wingMask = mask;
    this.shed = [];
    for (const pos of [left, right]) if (pos) {
      const arm = Vec3.sub(pos, this.cgEmpty);
      const mass = Math.min(this.emptyMass * 0.06, 0.28 * this.inertiaEmpty.e[0] / Math.max(arm.y ** 2 + arm.z ** 2, 1));
      this.shed.push({ pos, mass });
    }
    this.update();
  }

  update(): void {
    let m = this.emptyMass;
    const c = Vec3.scale(this.cgEmpty, this.emptyMass, this.sumC);
    for (const part of this.shed) { m -= part.mass; c.addScaled(part.pos, -part.mass); }
    for (const f of this.fixed) {
      m += f.mass;
      c.addScaled(f.pos, f.mass);
    }
    for (const f of this.stores) {
      m += f.mass;
      c.addScaled(f.pos, f.mass);
    }
    for (const t of this.tanks) {
      m += t.mass;
      c.addScaled(t.pos, t.mass);
    }
    this.mass = m;
    this.cg.copy(c.scale(1 / m));
    // inertia about the current CG (parallel-axis theorem)
    const I = this.inertia.copy(this.inertiaEmpty);
    const r = this.arm;
    I.addPointMass(this.emptyMass, Vec3.sub(this.cgEmpty, this.cg, r));
    for (const part of this.shed) I.addPointMass(-part.mass, Vec3.sub(part.pos, this.cg, r));
    for (const f of this.fixed) I.addPointMass(f.mass, Vec3.sub(f.pos, this.cg, r));
    for (const f of this.stores) I.addPointMass(f.mass, Vec3.sub(f.pos, this.cg, r));
    for (const t of this.tanks) {
      I.addPointMass(t.mass, Vec3.sub(t.pos, this.cg, r));
      I.e[0] += t.mass * t.inertiaPerKg.x;
      I.e[4] += t.mass * t.inertiaPerKg.y;
      I.e[8] += t.mass * t.inertiaPerKg.z;
    }
    I.invert(this.inertiaInv);
  }
}
