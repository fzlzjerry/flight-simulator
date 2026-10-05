/**
 * Mass properties: empty airframe + fixed point masses + fuel tanks.
 * Produces total mass, CG (body frame) and the inertia tensor about the CG.
 * Fuel tanks are point masses with an optional distributed inertia per kg (radius-of-gyration model).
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
}

export class MassModel {
  readonly emptyMass: number;
  readonly cgEmpty: Vec3;
  readonly inertiaEmpty: Mat3;
  readonly fixed: { id: string; mass: number; pos: Vec3 }[];
  readonly tanks: Tank[];
  /** carried stores (weapons), point masses */
  stores: readonly { id: string; mass: number; pos: Vec3 }[] = [];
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

  setFuelFraction(f: number): void {
    for (const t of this.tanks) t.mass = t.capacity * Math.min(Math.max(f, 0), 1);
    this.update();
  }

  /** Remove fuel proportionally from all tanks; returns mass actually removed. */
  burn(kg: number): number {
    const total = this.fuelMass;
    if (total <= 0 || kg <= 0) return 0;
    const take = Math.min(kg, total);
    const k = take / total;
    for (const t of this.tanks) t.mass -= t.mass * k;
    return take;
  }

  setStores(stores: readonly { id: string; mass: number; pos: Vec3 }[]): void {
    this.stores = stores.slice();
    this.update();
  }

  /** scratch vectors: update() runs every physics step while fuel burns */
  private readonly sumC = new Vec3();
  private readonly arm = new Vec3();

  update(): void {
    let m = this.emptyMass;
    const c = Vec3.scale(this.cgEmpty, this.emptyMass, this.sumC);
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
