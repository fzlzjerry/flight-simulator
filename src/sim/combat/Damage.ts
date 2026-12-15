import type { AircraftData } from '../data/schema';
import { Vec3 } from '../math/vec3';
import { clamp } from '../units';
import { COMBAT } from './tuning';

export type DamageKind = 'hull' | 'cockpit' | 'wing' | 'tail' | 'engine' | 'controls' | 'fuel' | 'avionics';
export type DamageSeverity = 'intact' | 'hit' | 'critical' | 'severe' | 'destroyed';
export interface DamageModule {
  id: string;
  label: string;
  kind: DamageKind;
  /** Simple collision volumes in body coordinates, at the aircraft data datum. */
  pos: Vec3;
  half: Vec3;
  resistance: number;
  health: number;
  fire: number;
  detached: boolean;
}
export interface DamageSnapshot {
  severity: DamageSeverity;
  destroyed: boolean;
  modules: { id: string; health: number; fire: number; detached: boolean }[];
  extinguishers: number;
}

/** Spatial game modules. There is deliberately no shared aircraft HP pool. */
export class DamageState {
  readonly modules: DamageModule[] = [];
  private readonly byId = new Map<string, DamageModule>();
  extinguishers = 2;
  version = 0;
  hasDamage = false;
  private engineCount: number;
  private readonly nozzleEffectors = new Set<string>();

  constructor(data: AircraftData) {
    const cg = Vec3.from(data.mass.cgEmpty_m);
    const L = data.geometry.length_m, B = data.geometry.span_m;
    this.engineCount = data.propulsion.engines.length;
    for (const e of data.propulsion.engines) {
      if (e.tvc?.pitchEffector) this.nozzleEffectors.add(e.tvc.pitchEffector);
      if (e.tvc?.yawEffector) this.nozzleEffectors.add(e.tvc.yawEffector);
    }
    const add = (id: string, label: string, kind: DamageKind, pos: Vec3, half: Vec3, resistance: number) => {
      const m: DamageModule = { id, label, kind, pos, half, resistance, health: 1, fire: 0, detached: false };
      this.modules.push(m); this.byId.set(id, m);
    };
    add('fuselage', 'Fuselage', 'hull', cg.clone(), new Vec3(L * 0.26, B * 0.055, L * 0.035), 2.8);
    add('cockpit', 'Pilot', 'cockpit', Vec3.from(data.geometry.pilotEye_m), new Vec3(0.7, 0.4, 0.55), 0.75);
    const wing = data.geometry.planform?.surfaces.find((s) => s.kind === 'wing');
    const tail = data.geometry.planform?.surfaces.find((s) => s.kind === 'htail' || s.kind === 'canard');
    const vtail = data.geometry.planform?.surfaces.find((s) => s.kind === 'vtail');
    for (const side of [-1, 1]) {
      const wPos = wing ? Vec3.from(wing.rootLE_m).add(new Vec3(-wing.rootChord_m * 0.55, side * B * 0.3, 0)) : cg.clone().add(new Vec3(0, side * B * 0.3, 0));
      const tPos = tail ? Vec3.from(tail.rootLE_m).add(new Vec3(-tail.rootChord_m * 0.55, side * B * 0.18, 0)) : cg.clone().add(new Vec3(-L * 0.32, side * B * 0.18, 0));
      add(side < 0 ? 'leftWing' : 'rightWing', side < 0 ? 'Left wing' : 'Right wing', 'wing', wPos, new Vec3(L * 0.085, B * 0.17, 0.22), 0.95);
      add(side < 0 ? 'leftTail' : 'rightTail', side < 0 ? 'Left stabilizer' : 'Right stabilizer', 'tail', tPos, new Vec3(L * 0.055, B * 0.09, 0.2), 0.8);
    }
    const vPos = vtail
      ? new Vec3(vtail.rootLE_m[0] - vtail.rootChord_m * 0.5, 0, vtail.rootLE_m[2] - vtail.span_m * 0.45)
      : cg.clone().add(new Vec3(-L * 0.34, 0, -L * 0.08));
    add('verticalTail', 'Vertical tail', 'tail', vPos, new Vec3(L * 0.075, vtail?.mirrored ? B * 0.14 : 0.3, vtail ? Math.max(0.4, vtail.span_m * 0.45) : L * 0.08), 0.85);
    add('controls', 'Flight controls', 'controls', cg.clone().add(new Vec3(-L * 0.1, 0, 0)), new Vec3(L * 0.075, 0.35, 0.3), 0.85);
    const tanks = data.mass.fuelTanks;
    const fuelPos = tanks.length ? Vec3.from(tanks[0].pos_m) : cg.clone();
    add('fuel', 'Fuel system', 'fuel', fuelPos, new Vec3(L * 0.1, B * 0.065, 0.5), 1.1);
    data.propulsion.engines.forEach((e, i) => add(`engine${i}`, `Engine ${i + 1}`, 'engine', Vec3.from(e.pos_m).add(new Vec3(L * 0.09, 0, 0)), new Vec3(L * 0.09, 0.55, 0.6), 0.9));
    // Place radar/avionics volume inside the nose radome ahead of the cockpit (works for both CG-datum F-16 and nose-datum jets).
    const eye = Vec3.from(data.geometry.pilotEye_m);
    const nosePos = new Vec3(eye.x + L * 0.11, 0, cg.z);
    add('avionics', 'Avionics', 'avionics', nosePos, new Vec3(L * 0.06, B * 0.035, L * 0.025), 1);
  }

  module(id: string): DamageModule { return this.byId.get(id)!; }
  health(id: string): number { return this.module(id).health; }
  get destroyed(): boolean { return this.health('cockpit') <= 0 || this.health('fuselage') <= 0 || (this.module('leftWing').detached && this.module('rightWing').detached); }
  get severe(): boolean {
    return this.modules.some((m) => m.detached) || this.engines.every((h) => h <= 0.05)
      || this.health('controls') <= 0.05 || (this.health('leftTail') <= 0.05 && this.health('rightTail') <= 0.05);
  }
  get severity(): DamageSeverity {
    if (this.destroyed) return 'destroyed';
    if (this.severe) return 'severe';
    if (this.modules.some((m) => m.health < 0.45 || m.fire > 0)) return 'critical';
    return this.modules.some((m) => m.health < 0.99) ? 'hit' : 'intact';
  }
  get engines(): number[] { return Array.from({ length: this.engineCount }, (_, i) => this.health(`engine${i}`)); }
  get leftWing(): number { return this.module('leftWing').detached ? 0 : this.health('leftWing'); }
  get rightWing(): number { return this.module('rightWing').detached ? 0 : this.health('rightWing'); }
  get liftScale(): number { return 0.12 + 0.44 * (this.wingLift('leftWing') + this.wingLift('rightWing')); }
  private wingLift(id: string): number { const m = this.module(id); return m.detached ? 0 : 0.35 + 0.65 * m.health; }
  get controls(): number { return this.health('controls'); }
  get radarHealth(): number { return this.health('avionics'); }
  get avionicsDegraded(): boolean { return this.radarHealth < 0.99; }
  get fuelSystem(): number { return this.health('fuel'); }
  get leakRate(): number { return (1 - this.fuelSystem) ** 2 * COMBAT.damage.leak_kgs; }
  get fireFuelRate(): number { return this.modules.reduce((sum, m) => sum + m.fire * 0.7, 0); }
  get dragArea(): number { return this.hasDamage ? this.modules.reduce((sum, m) => sum + (1 - m.health) * (m.kind === 'wing' ? 0.6 : m.kind === 'avionics' ? 0 : 0.12), 0) : 0; }
  /** Non-wing airframe drag area (m²), applied at aerodynamic reference. */
  get bodyDragArea(): number { return this.hasDamage ? this.modules.reduce((sum, m) => sum + (m.kind === 'wing' || m.kind === 'avionics' ? 0 : (1 - m.health) * 0.12), 0) : 0; }
  /** Wing damage drag area (m²) for left or right wing, applied at that wing's lateral lever arm to produce realistic yaw. */
  wingDragArea(side: 'left' | 'right'): number {
    if (!this.hasDamage) return 0;
    const m = this.module(side === 'left' ? 'leftWing' : 'rightWing');
    return (1 - (m.detached ? 0 : m.health)) * 0.6;
  }
  /** Remaining horizontal-tail/canard pitch stability & damping multiplier (1 intact → 0.25 with both surfaces lost). */
  get pitchStabilityScale(): number {
    if (!this.hasDamage) return 1;
    const l = this.module('leftTail').detached ? 0 : this.health('leftTail');
    const r = this.module('rightTail').detached ? 0 : this.health('rightTail');
    return 0.25 + 0.375 * (l + r);
  }
  /** Remaining vertical-tail directional stability & damping multiplier (1 intact → 0.20 with fin lost). */
  get yawStabilityScale(): number {
    if (!this.hasDamage) return 1;
    const v = this.module('verticalTail').detached ? 0 : this.health('verticalTail');
    return 0.2 + 0.8 * v;
  }
  get smoke(): number { return Math.max(...this.modules.map((m) => m.fire || (m.kind === 'engine' ? (1 - m.health) * 0.5 : 0))); }
  engineScale(i: number): number { return this.health(`engine${i}`) ** 1.4; }

  /** Each control channel fails separately; the healthy engine and healthy surfaces remain useful. */
  effectorScale(id: string): number {
    if (!this.hasDamage) return 1;
    if (this.destroyed) return 0;
    const hydraulic = this.health('controls');
    const left = /_L$/.test(id), right = /_R$/.test(id);
    if (/^(ail|flaperon|lef|levcon)/.test(id)) return hydraulic * (left ? this.leftWing : right ? this.rightWing : (this.leftWing + this.rightWing) / 2);
    if (/^(stab|elev|canard)/.test(id)) return hydraulic * (left ? this.health('leftTail') : right ? this.health('rightTail') : Math.max(this.health('leftTail'), this.health('rightTail')));
    if (/^(rudder|vtail)/.test(id)) {
      const vtail = this.module('verticalTail').detached ? 0 : this.health('verticalTail');
      const sideTail = left ? 0.35 + 0.65 * this.health('leftTail') : right ? 0.35 + 0.65 * this.health('rightTail') : 1;
      return hydraulic * vtail * sideTail;
    }
    if (this.nozzleEffectors.has(id)) return hydraulic;
    return 1;
  }

  reset(): void {
    for (const m of this.modules) { m.health = 1; m.fire = 0; m.detached = false; }
    this.extinguishers = 2; this.hasDamage = false; this.version++;
  }

  hitModule(id: string, damage: number): boolean {
    if (!Number.isFinite(damage) || damage <= 0) return false;
    const m = this.module(id);
    if (m.health <= 0) return false;
    this.hasDamage = true;
    m.health = clamp(m.health - damage, 0, 1);
    if ((m.kind === 'wing' || m.kind === 'tail') && m.health <= 0.02) m.detached = true;
    if ((m.kind === 'engine' || m.kind === 'fuel') && damage > 0.18 && m.health < 0.5) m.fire = Math.max(m.fire, 0.45);
    this.version++;
    return true;
  }

  /** Distance to each module's collision box, not to a single sphere around the whole plane. */
  blast(local: Vec3, radius: number, power: number): string[] {
    const hit: string[] = [];
    for (const m of this.modules) {
      const distance = Math.hypot(Math.max(0, Math.abs(local.x - m.pos.x) - m.half.x), Math.max(0, Math.abs(local.y - m.pos.y) - m.half.y), Math.max(0, Math.abs(local.z - m.pos.z) - m.half.z));
      const dose = power * Math.max(0, 1 - distance / radius) ** 2 / m.resistance;
      if (dose > 0.025 && this.hitModule(m.id, dose)) hit.push(m.id);
    }
    return hit;
  }

  step(dt: number, fuel: number, throttle: number, speed: number): void {
    if (!this.hasDamage) return;
    for (const m of this.modules) {
      if (m.fire <= 0) continue;
      if (fuel <= 0) { m.fire = 0; continue; }
      m.fire = clamp(m.fire + dt * (m.kind === 'engine' && throttle < 0.12 && speed > 100 ? -0.12 : 0.025), 0, 1);
      m.health = Math.max(0, m.health - dt * m.fire * 0.04);
      this.module('fuselage').health = Math.max(0, this.health('fuselage') - dt * m.fire * 0.006);
      this.module('controls').health = Math.max(0, this.controls - dt * m.fire * 0.008);
    }
  }

  extinguish(moduleId?: string): boolean {
    const zone = moduleId !== undefined ? this.byId.get(moduleId) : this.modules.reduce((a, b) => a.fire >= b.fire ? a : b);
    if (this.extinguishers <= 0 || !zone || zone.fire <= 0) return false;
    this.extinguishers--;
    zone.fire = 0;
    this.version++;
    return true;
  }

  /** Multiplayer: the damage another machine's aircraft has (its owner decides it); the caches keyed on `version` follow. */
  apply(snapshot: DamageSnapshot): void {
    for (const s of snapshot.modules) {
      const m = this.byId.get(s.id);
      if (!m) continue;
      m.health = clamp(s.health, 0, 1); m.fire = Math.max(0, s.fire); m.detached = s.detached;
    }
    this.extinguishers = snapshot.extinguishers;
    this.hasDamage = this.modules.some((m) => m.health < 1 || m.fire > 0 || m.detached);
    this.version++;
  }

  snapshot(): DamageSnapshot {
    return { severity: this.severity, destroyed: this.destroyed, modules: this.modules.map((m) => ({ id: m.id, health: m.health, fire: m.fire, detached: m.detached })), extinguishers: this.extinguishers };
  }
}
