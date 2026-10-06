import type { AircraftEntity, Battlespace } from './Battlespace';
import { Vec3 } from '../math/vec3';
import { clamp, DEG } from '../units';
import { lineOfSight } from './Sensors';
import { COMBAT } from './tuning';
import type { Decoy } from './Countermeasures';
import { missileVisibility } from './missileVisibility';
import { measureBearing } from './observations';
import { cloudTransmission } from '../CloudVisibility';

export type ThreatSource = 'rwr' | 'maws' | 'visual';
/** Short display memory bridges missed observations without keeping a firing decision alive. */
export const THREAT_HOLD_S = 0.8;

/**
 * A receiver observation, not a missile's secret destination or exact target solution. MAWS and the eye also give
 * a rough range and closing speed (a MAWS estimates time to go from the plume); an RWR gives a bearing only.
 */
export interface ThreatContact {
  id: number; source: ThreatSource; sources: ThreatSource[]; az: number; el: number; direction: Vec3;
  /** A plume/visual sighting alone does not identify a missile's guidance. */
  kind: 'radar' | 'unknown';
  state: 'fresh' | 'stale';
  lastSeen: number;
  /** m and m/s, NaN when only the RWR has it */
  range: number; closing: number;
  /** seconds since this receiver first reported it */
  age: number;
  /** Approximate seconds from a ranged observation; never inferred from a hidden missile target or RWR age. */
  estimatedTime: number | null;
}

export function compareThreats(a: ThreatContact, b: ThreatContact): number {
  return Number(a.state === 'stale') - Number(b.state === 'stale')
    || (a.estimatedTime ?? Infinity) - (b.estimatedTime ?? Infinity)
    || Number(a.sources.every((s) => s === 'visual')) - Number(b.sources.every((s) => s === 'visual')) || a.id - b.id;
}

/** A friendly launch can be nearby without approaching the receiver. Only an observed collision course warns. */
function dangerousFriendly(relativePosition: Vec3, relativeVelocity: Vec3): boolean {
  const speedSq = relativeVelocity.lengthSq();
  if (speedSq < 1) return false;
  const ahead = -relativePosition.dot(relativeVelocity) / speedSq;
  return ahead > 0 && ahead < 12 && relativePosition.clone().addScaled(relativeVelocity, ahead).length() < 25;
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
  private readonly dwell = new Map<number, { duration: number; lastSeen: number }>();
  private readonly contacts = new Map<number, ThreatContact>();
  private clock = 0;
  private sampleIndex = 0;
  private autoCooldown = 0;
  constructor(readonly self: AircraftEntity) {}
  get config() { return this.self.sensors.config; }
  get jammerAvailable(): boolean { return this.config.jammer === 'standard' || this.self.ac.stores.stations.some((s) => s.equipment?.role === 'jammer'); }
  get jammerActive(): boolean { return this.self.alive && this.jammerAvailable && this.jammerRequested && !this.cooling; }
  get towedAvailable(): boolean { return this.config.towed && this.self.ac.stores.upgrades.towed; }
  get towedState(): string { return !this.towedAvailable ? 'NOT FITTED' : this.towed?.alive ? this.towed.age < COMBAT.defense.towedDeploy_s ? 'DEPLOYING' : 'ACTIVE' : this.towedRemaining ? 'STOWED' : 'EMPTY'; }
  get primaryThreat(): ThreatContact | null { return this.threats[0] ?? null; }
  get advice(): string { const active = this.threats.filter((t) => t.state === 'fresh'); return this.automatic === 'off' && active.length ? active.every((t) => t.kind === 'radar') ? 'DISPENSE CHAFF · MANEUVER' : 'DISPENSE COUNTERMEASURES · MANEUVER' : ''; }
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
    this.clock += dt;
    this.sampleIndex++;
    this.threats.length = 0;
    if (!this.self.alive) { this.dwell.clear(); this.contacts.clear(); return; }
    const me = this.self, nose = me.curr.quat.rotate(new Vec3(1, 0, 0)), ownVelocity = me.curr.quat.rotate(me.curr.vel);
    const seen = new Set<number>();
    for (const m of world.missiles) {
      if (m.dead) continue;
      const direction = Vec3.sub(m.pos, me.curr.pos), range = direction.length(); direction.scale(1 / Math.max(range, 1));
      if (range > Math.max(12000, this.config.maws.range_m) || !lineOfSight(me.ac, me.curr.pos, m.pos)) continue;
      const relativeVelocity = Vec3.sub(m.vel, ownVelocity), closing = -relativeVelocity.dot(direction);
      if (closing < 30) continue;
      if (m.owner.team === me.team && !dangerousFriendly(Vec3.sub(m.pos, me.curr.pos), relativeVelocity)) continue;
      const toward = direction.clone().scale(-1), missileNose = m.quat.rotate(new Vec3(1, 0, 0));
      // an active radar seeker looking at us, or a semi-active round in flight while its launcher holds STT on us
      // (the receiver hears the illuminator's guidance signal)
      const rwr = !!me.ac.data.sensors?.rwr && range < 12000 && (m.data.seekerType === 'arh' ? m.active
        && missileNose.dot(toward) >= Math.cos(m.profile.gimbal_deg * DEG) && m.seekerDirection.dot(toward) >= Math.cos(m.profile.fov_deg * 1.5 * DEG)
        : m.data.seekerType === 'sarh' && m.owner.alive && m.owner.sensors.lock === me && m.owner.sensors.radarOn);
      let maws = range < this.config.maws.range_m * (m.motorOn ? 1 : 0.3) && nose.dot(direction) >= Math.cos(this.config.maws.coverage_deg * DEG);
      // the player sees what the view shows; a bot pilot checks around (to 120° off the nose), and is slower behind
      const view = me.controller ? nose : me.sensors.lookDirection;
      const visibility = missileVisibility(m.data.motor.smoke);
      let visual = m.motorOn && range < 3000 * visibility.visualRangeScale && view.dot(direction) > Math.cos((me.controller ? 120 : 55) * DEG);
      if (maws || visual) {
        const transmission = cloudTransmission(me.ac.world.clouds, me.curr.pos, m.pos);
        maws &&= transmission >= 0.2; visual &&= transmission >= 0.35;
      }
      if (!rwr && !maws && !visual) continue;
      const dwell = this.dwell.get(m.id) ?? { duration: 0, lastSeen: this.clock };
      dwell.duration += dt; dwell.lastSeen = this.clock; this.dwell.set(m.id, dwell);
      const age = dwell.duration;
      const behind = !maws && !rwr && me.controller !== null && nose.dot(direction) < Math.cos(55 * DEG);
      if (!rwr && age < (maws ? this.config.maws.dwell_s : (behind ? 0.8 : 0.35) * visibility.visualDwellScale)) continue;
      seen.add(m.id);
      const ranged = maws || visual;
      const observedDirection = ranged ? direction : measureBearing(direction, world.seed, me.id, m.id, this.sampleIndex,
        me.sensors.observationConfig.rwrError_deg, 'missile-rwr');
      const body = me.curr.quat.rotateInverse(observedDirection);
      const sources: ThreatSource[] = [];
      if (rwr) sources.push('rwr'); if (maws) sources.push('maws'); if (visual) sources.push('visual');
      const previous = this.contacts.get(m.id);
      this.contacts.set(m.id, { id: m.id, source: sources[0], sources, kind: rwr || previous?.kind === 'radar' ? 'radar' : 'unknown', state: 'fresh', lastSeen: this.clock,
        az: Math.atan2(body.y, body.x), el: Math.atan2(-body.z, Math.hypot(body.x, body.y)), direction: observedDirection,
        range: ranged ? range : NaN, closing: ranged ? closing : NaN, age,
        estimatedTime: ranged ? Math.max(1, Math.round(range / closing)) : null });
    }
    for (const [id, contact] of this.contacts) {
      if (!seen.has(id)) {
        if (this.clock - contact.lastSeen > THREAT_HOLD_S) { this.contacts.delete(id); continue; }
        contact.state = 'stale'; contact.estimatedTime = null;
        // Preserve the last observed direction in the world, re-expressed against our current attitude only.
        const body = me.curr.quat.rotateInverse(contact.direction);
        contact.az = Math.atan2(body.y, body.x); contact.el = Math.atan2(-body.z, Math.hypot(body.x, body.y));
      }
      this.threats.push(contact);
    }
    this.threats.sort(compareThreats);
    for (const [id, dwell] of this.dwell) if (this.clock - dwell.lastSeen > THREAT_HOLD_S) this.dwell.delete(id);
  }
  step(dt: number, world: Battlespace): void {
    if (!this.self.alive) { this.jammerRequested = false; if (this.towed) this.towed.age = this.towed.life; return; }
    this.heat = clamp(this.heat + dt * (this.jammerActive ? 1 / COMBAT.defense.jammerWork_s : -1 / COMBAT.defense.jammerCool_s), 0, 1);
    if (this.heat >= 1) this.cooling = true;
    if (this.heat <= 0) this.cooling = false;
    if (this.towed && (!this.towed.alive || this.self.ac.obs.V > COMBAT.defense.towedMaxSpeed_ms || this.self.ac.wow)) { this.towed.age = this.towed.life; this.towed = null; }
    this.autoCooldown = Math.max(0, this.autoCooldown - dt);
    const active = this.threats.filter((t) => t.state === 'fresh' && t.sources.some((s) => s !== 'visual'));
    if (this.automatic === 'auto' && this.autoCooldown <= 0 && active.length) {
      const radar = active.every((t) => t.kind === 'radar');
      this.self.countermeasures.release(world, radar ? 'chaff' : 'mixed'); this.autoCooldown = 0.9;
    }
  }
  snapshot() { return { jammer: this.jammerActive, heat: this.heat, cooling: this.cooling, automatic: this.automatic, towed: this.towedState, towedRemaining: this.towedRemaining, threats: this.threats.map((t) => ({ id: t.id, source: t.source, sources: t.sources, kind: t.kind, state: t.state, estimatedTime: t.estimatedTime, az: t.az, el: t.el })) }; }
}
