import type { AircraftEntity, Battlespace } from './Battlespace';
import { Vec3 } from '../math/vec3';
import { clamp, DEG } from '../units';
import { lineOfSight } from './Sensors';
import { COMBAT } from './tuning';
import type { Decoy } from './Countermeasures';

/**
 * A receiver observation, not a missile's secret destination or exact target solution. MAWS and the eye also give
 * a rough range and closing speed (a MAWS estimates time to go from the plume); an RWR gives a bearing only.
 */
export interface ThreatContact {
  id: number; source: 'rwr' | 'maws' | 'visual'; az: number; el: number; direction: Vec3;
  /** m and m/s, NaN when only the RWR has it */
  range: number; closing: number;
  /** seconds since this receiver first reported it */
  age: number;
}
export class DefensiveSystems {
  jammerRequested = false;
  heat = 0;
  cooling = false;
  /** automatic dispensing on detected (RWR/MAWS) threats; off, the HUD advises instead */
  automatic: 'off' | 'auto' = 'off';
  towedRemaining = COMBAT.defense.towedCount;
  towed: Decoy | null = null;
  readonly threats: ThreatContact[] = [];
  private readonly dwell = new Map<number, number>();
  private autoCooldown = 0;
  constructor(readonly self: AircraftEntity) {}
  get config() { return this.self.sensors.config; }
  get jammerAvailable(): boolean { return this.config.jammer === 'standard' || this.self.ac.stores.stations.some((s) => s.equipment?.role === 'jammer'); }
  get jammerActive(): boolean { return this.self.alive && this.jammerAvailable && this.jammerRequested && !this.cooling; }
  get towedAvailable(): boolean { return this.config.towed && this.self.ac.stores.upgrades.towed; }
  get towedState(): string { return !this.towedAvailable ? 'NOT FITTED' : this.towed?.alive ? this.towed.age < COMBAT.defense.towedDeploy_s ? 'DEPLOYING' : 'ACTIVE' : this.towedRemaining ? 'STOWED' : 'EMPTY'; }
  get advice(): string { return this.automatic === 'off' && this.threats.length ? this.threats.every((t) => t.source === 'rwr') ? 'DISPENSE CHAFF · MANEUVER' : 'DISPENSE COUNTERMEASURES · MANEUVER' : ''; }
  toggleJammer(): void { if (this.jammerAvailable) this.jammerRequested = !this.jammerRequested; }
  toggleAutomatic(): void { this.automatic = this.automatic === 'off' ? 'auto' : 'off'; }
  radarFactor(range: number): number {
    if (!this.jammerActive || range > COMBAT.defense.jammerRange_m) return 1;
    return 1 - 0.68 * clamp((range - COMBAT.defense.burnThrough_m) / 14000, 0, 1);
  }
  toggleTowed(world: Battlespace): boolean {
    if (this.towed?.alive) { this.towed.age = this.towed.life; this.towed = null; return true; }
    if (!this.self.alive || !this.towedAvailable || !this.towedRemaining || this.self.ac.wow || this.self.ac.obs.V > COMBAT.defense.towedMaxSpeed_ms || world.decoys.length >= COMBAT.countermeasures.max) return false;
    this.towed = world.addDecoy(this.self, 'towed', 0); this.towedRemaining--; return true;
  }
  updateAwareness(world: Battlespace, dt: number): void {
    this.threats.length = 0;
    if (!this.self.alive) { this.dwell.clear(); return; }
    const me = this.self, nose = me.curr.quat.rotate(new Vec3(1, 0, 0)), ownVelocity = me.curr.quat.rotate(me.curr.vel);
    const seen = new Set<number>();
    for (const m of world.missiles) {
      // own side's launches are known (radio calls, datalink): no warning, no defence, no automatic dispensing against
      // a wingman's missile on its way past
      if (m.owner === me || m.owner.team === me.team || m.dead) continue;
      const direction = Vec3.sub(m.pos, me.curr.pos), range = direction.length(); direction.scale(1 / Math.max(range, 1));
      if (range > Math.max(12000, this.config.maws.range_m) || !lineOfSight(me.ac, me.curr.pos, m.pos)) continue;
      const closing = -Vec3.sub(m.vel, ownVelocity).dot(direction);
      if (closing < 30) continue;
      const toward = direction.clone().scale(-1), missileNose = m.quat.rotate(new Vec3(1, 0, 0));
      // an active radar seeker looking at us, or a semi-active round in flight while its launcher holds STT on us
      // (the receiver hears the illuminator's guidance signal)
      const rwr = !!me.ac.data.sensors?.rwr && range < 12000 && (m.data.seekerType === 'arh' ? m.active
        && missileNose.dot(toward) >= Math.cos(m.profile.gimbal_deg * DEG) && m.seekerDirection.dot(toward) >= Math.cos(m.profile.fov_deg * 1.5 * DEG)
        : m.data.seekerType === 'sarh' && m.owner.alive && m.owner.sensors.lock === me && m.owner.sensors.radarOn);
      const maws = range < this.config.maws.range_m * (m.motorOn ? 1 : 0.3) && nose.dot(direction) >= Math.cos(this.config.maws.coverage_deg * DEG);
      // the player sees what the view shows; a bot pilot checks around (to 120° off the nose), and is slower behind
      const view = me.controller ? nose : me.sensors.lookDirection;
      const visual = m.motorOn && range < 3000 && view.dot(direction) > Math.cos((me.controller ? 120 : 55) * DEG);
      if (!rwr && !maws && !visual) continue;
      seen.add(m.id);
      const age = (this.dwell.get(m.id) ?? 0) + dt; this.dwell.set(m.id, age);
      const behind = !maws && !rwr && me.controller !== null && nose.dot(direction) < Math.cos(55 * DEG);
      if (!rwr && age < (maws ? this.config.maws.dwell_s : behind ? 0.8 : 0.35)) continue;
      const body = me.curr.quat.rotateInverse(direction), ranged = maws || visual;
      this.threats.push({ id: m.id, source: rwr ? 'rwr' : maws ? 'maws' : 'visual', az: Math.atan2(body.y, body.x), el: Math.atan2(-body.z, Math.hypot(body.x, body.y)), direction,
        range: ranged ? range : NaN, closing: ranged ? closing : NaN, age });
    }
    for (const id of this.dwell.keys()) if (!seen.has(id)) this.dwell.delete(id);
  }
  step(dt: number, world: Battlespace): void {
    if (!this.self.alive) { this.jammerRequested = false; if (this.towed) this.towed.age = this.towed.life; return; }
    this.heat = clamp(this.heat + dt * (this.jammerActive ? 1 / COMBAT.defense.jammerWork_s : -1 / COMBAT.defense.jammerCool_s), 0, 1);
    if (this.heat >= 1) this.cooling = true;
    if (this.heat <= 0) this.cooling = false;
    if (this.towed && (!this.towed.alive || this.self.ac.obs.V > COMBAT.defense.towedMaxSpeed_ms || this.self.ac.wow)) { this.towed.age = this.towed.life; this.towed = null; }
    this.autoCooldown = Math.max(0, this.autoCooldown - dt);
    if (this.automatic === 'auto' && this.autoCooldown <= 0 && this.threats.some((t) => t.source !== 'visual')) {
      const radar = this.threats.every((t) => t.source === 'rwr');
      this.self.countermeasures.release(world, radar ? 'chaff' : 'mixed'); this.autoCooldown = 0.9;
    }
  }
  snapshot() { return { jammer: this.jammerActive, heat: this.heat, cooling: this.cooling, automatic: this.automatic, towed: this.towedState, towedRemaining: this.towedRemaining, threats: this.threats.map((t) => ({ id: t.id, source: t.source, az: t.az, el: t.el })) }; }
}
