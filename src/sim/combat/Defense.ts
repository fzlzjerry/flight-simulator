import type { AircraftEntity, Battlespace } from './Battlespace';
import { Vec3 } from '../math/vec3';
import { clamp, DEG } from '../units';
import { lineOfSight, radarHorizon } from './Sensors';
import { COMBAT } from './tuning';
import type { Decoy } from './Countermeasures';
import { missileVisibility } from './missileVisibility';
import { measureBearing } from './observations';
import { seededSample } from './random';
import { opticalTransmission } from '../CloudVisibility';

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
export interface JammingContext {
  /** Nominal detection range (m) of the illuminating radar against 1 m² (or missile seeker seekRange_m). */
  radarRange_m: number;
  /** Radar/seeker ECCM processing gain (1 = legacy MSA, 2.5–3.6 = modern AESA). */
  eccm: number;
  /** Target's actual RCS (m²) toward the illuminating radar in its operating band. */
  targetRcs_m2: number;
  /** Mode dwell/focus gain (search = 1.0, TWS = 1.15, STT = 1.45, missile monopulse = 3.0). */
  modeGain?: number;
  /** Unit vector in target body FRD pointing from target → illuminating radar (for directional jammer coverage). */
  aspectBody?: Vec3;
}

export interface LaserWarning {
  az: number;
  el: number;
  time: number;
  source: string;
}

/**
 * Stand-off / escort noise jamming (SOJ) range multiplier for an observer radar at `radarPos`
 * looking at `targetPos` (target id `targetId`). Any alive aircraft with an active jammer radiating
 * toward `radarPos` inside a ±12° azimuth/elevation cone of the radar→target LOS (within 160 km, clear LOS)
 * projects a noise curtain that degrades radar detection range (down to 0.45× depending on jammer ERP & radar ECCM).
 */
export function sojFactorFor(
  radarPos: Vec3,
  targetPos: Vec3,
  targetId: number,
  radarRange_m: number,
  eccm: number,
  world: Battlespace,
  observerWorld: AircraftEntity['ac']['world'],
): number {
  const los = Vec3.sub(targetPos, radarPos);
  const targetRange = los.length();
  if (targetRange < 500) return 1;
  los.scale(1 / targetRange);
  const coneCos = Math.cos(12 * DEG);
  let bestSuppression = 0;
  for (const j of world.aircraft) {
    if (!j.alive || j.id === targetId || !j.defense?.jammerActive) continue;
    if (!j.defense.jammerRadiatesToward(radarPos)) continue;
    const toJ = Vec3.sub(j.curr.pos, radarPos);
    const jDist = toJ.length();
    if (jDist < 500 || jDist > 160000) continue;
    toJ.scale(1 / jDist);
    const align = los.dot(toJ);
    if (align < coneCos) continue;
    if (!radarHorizon(radarPos, j.curr.pos) || !lineOfSight({ world: observerWorld }, radarPos, j.curr.pos)) continue;
    const aspect = j.curr.quat.rotateInverse(toJ.clone().scale(-1));
    const erp = j.defense.jammerErpToward(aspect);
    const angularWeight = clamp((align - coneCos) / Math.max(1 - coneCos, 1e-6), 0, 1);
    const rangeWeight = clamp(1.2 - jDist / Math.max(radarRange_m * 1.4, 80000), 0.25, 1.0);
    const strength = (erp / Math.max(eccm, 0.5)) * (0.45 + 0.55 * angularWeight) * rangeWeight;
    const suppression = clamp(0.55 * (strength / (strength + 0.65)), 0, 0.55);
    if (suppression > bestSuppression) bestSuppression = suppression;
  }
  return 1 - bestSuppression;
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
  /** Latest laser warning (LWR) received from a hostile rangefinder, TGP designator, or DIRCM. */
  laserWarning: LaserWarning | null = null;
  /** Timestamp of the most recent active 101KS-O DIRCM laser dazzle pulse. */
  private dircmLastAt = -Infinity;
  private readonly dwell = new Map<number, { duration: number; lastSeen: number }>();
  private readonly contacts = new Map<number, ThreatContact>();
  private clock = 0;
  private sampleIndex = 0;
  private autoCooldown = 0;
  constructor(readonly self: AircraftEntity) {}
  get config() { return this.self.sensors.config; }
  get jammerAvailable(): boolean { return this.config.jammer === 'standard' || this.self.ac.stores.stations.some((s) => s.equipment?.role === 'jammer'); }
  get jammerActive(): boolean { return this.self.alive && this.self.ac.damage.radarHealth > 0.15 && this.jammerAvailable && this.jammerRequested && !this.cooling; }
  get dircmAvailable(): boolean { return !!this.config.dircm && this.self.alive && this.self.ac.damage.radarHealth > 0.15; }
  get dircmActive(): boolean { return this.dircmAvailable && this.clock - this.dircmLastAt <= 1.2; }
  get lwrAvailable(): boolean { return !!this.config.lwr && this.self.alive && this.self.ac.damage.radarHealth > 0.15; }
  get towedAvailable(): boolean { return this.config.towed && this.self.ac.stores.upgrades.towed; }
  get towedState(): string { return !this.towedAvailable ? 'NOT FITTED' : this.towed?.alive ? this.towed.age < COMBAT.defense.towedDeploy_s ? 'DEPLOYING' : 'ACTIVE' : this.towedRemaining ? 'STOWED' : 'EMPTY'; }
  get primaryThreat(): ThreatContact | null { return this.threats[0] ?? null; }
  get advice(): string { const active = this.threats.filter((t) => t.state === 'fresh'); return this.automatic === 'off' && active.length ? active.every((t) => t.kind === 'radar') ? 'DISPENSE CHAFF · MANEUVER' : 'DISPENSE COUNTERMEASURES · MANEUVER' : ''; }
  toggleJammer(): void { if (this.jammerAvailable) this.jammerRequested = !this.jammerRequested; }
  toggleAutomatic(): void { this.automatic = this.automatic === 'off' ? 'auto' : 'off'; }
  /** Record a hostile laser illumination (TGP designator, IRST laser rangefinder, or DIRCM) on LWR-equipped aircraft. */
  notifyLaser(fromPos: Vec3, source: string): void {
    if (!this.lwrAvailable) return;
    const dir = Vec3.sub(fromPos, this.self.curr.pos).normalize();
    const body = this.self.curr.quat.rotateInverse(dir);
    this.laserWarning = {
      az: Math.atan2(body.y, body.x),
      el: Math.atan2(-body.z, Math.hypot(body.x, body.y)),
      time: this.clock,
      source,
    };
  }
  /**
   * Su-57M 101KS-O DIRCM laser dazzler evaluation against an approaching IR seeker.
   * Effective inside configured turret range with clear optical transmission; dual-band imaging FPA seekers
   * reduce dazzle probability compared to legacy single-band reticle seekers.
   */
  dircmTryDazzle(missilePos: Vec3, missileId: number, imaging: boolean, dualBand: boolean, seed: number, sample: number): boolean {
    const cfg = this.config.dircm;
    if (!cfg || !this.dircmAvailable) return false;
    const dist = Vec3.sub(missilePos, this.self.curr.pos).length();
    if (dist > cfg.range_m || dist < 120) return false;
    if (!lineOfSight(this.self.ac, this.self.curr.pos, missilePos)) return false;
    const tx = opticalTransmission(this.self.ac.world, this.self.curr.pos, missilePos, 'ir');
    if (tx < 0.25) return false;
    this.dircmLastAt = this.clock;
    const seekerResistance = dualBand ? 0.45 : imaging ? 0.68 : 1.0;
    const rangeFactor = clamp(1.15 - (dist / cfg.range_m) * 0.45, 0.55, 1.0);
    const chance = clamp(cfg.jamRate * seekerResistance * rangeFactor * tx, 0, 0.85);
    return seededSample(seed, 'dircm:dazzle', this.self.id, missileId, sample) < chance;
  }
  get jammerProfile() {
    return this.config.jammerProfile ?? { erp: 1.0, technique: 'noise' as const, coverage: 'fore-aft' as const };
  }
  get drfmActive(): boolean {
    return this.jammerActive && this.jammerProfile.technique === 'drfm';
  }
  /** Effective jammer radiated power (relative) toward `aspectBody` (unit FRD, aircraft → observer). */
  jammerErpToward(aspectBody?: Vec3): number {
    if (!this.jammerActive) return 0;
    const p = this.jammerProfile;
    if (!aspectBody || p.coverage === 'omni') return p.erp;
    if (p.coverage === 'forward-aesa') {
      // AESA electronic attack concentrates power inside ±65° forward array FOV; minimal rear/beam spill
      return p.erp * (aspectBody.x >= 0.42 ? 1.0 : aspectBody.x > 0 ? 0.15 + 0.85 * (aspectBody.x / 0.42) : 0.15);
    }
    // Pod jammer: strongest in forward and aft cones, weaker directly abeam
    return p.erp * (0.45 + 0.55 * clamp(Math.abs(aspectBody.x) / 0.5, 0, 1));
  }
  /** True when this aircraft's active jammer radiates significant power toward world point `from`. */
  jammerRadiatesToward(from: Vec3): boolean {
    if (!this.jammerActive) return false;
    const aspect = this.self.curr.quat.rotateInverse(Vec3.sub(from, this.self.curr.pos).normalize());
    return this.jammerErpToward(aspect) >= 0.25;
  }
  /**
   * Physical self-screening burn-through range (m) from the S/J radar equation:
   *   R_bt ∝ (R_radar / R_ref)^1.35 · √σ · √(ECCM · modeGain / ERP_j)
   * Returns Infinity when no active jamming covers this direction.
   */
  burnThroughRange(ctx: JammingContext): number {
    const erp = this.jammerErpToward(ctx.aspectBody);
    if (erp <= 1e-4) return Infinity;
    const refBt = COMBAT.defense.burnThroughRef_m ?? 15000;
    const refRadar = COMBAT.defense.burnThroughRefRadar_m ?? 72000;
    const radarScale = Math.pow(Math.max(ctx.radarRange_m, 1000) / refRadar, 1.35);
    const rcsScale = Math.sqrt(Math.max(ctx.targetRcs_m2, 1e-5));
    const gainScale = Math.sqrt(Math.max(ctx.eccm, 0.2) * (ctx.modeGain ?? 1) / erp);
    return refBt * radarScale * rcsScale * gainScale;
  }
  /**
   * Exact combined thermal-noise + self-screening-jamming effective detection range (m):
   * solves (R / R_0)^4 + (R / R_bt)^2 = 1 smoothly across all ranges (no artificial distance cutoff).
   */
  jammedRange(unjammedRange: number, ctx: JammingContext): number {
    if (!this.jammerActive || unjammedRange <= 0) return unjammedRange;
    const rBt = this.burnThroughRange(ctx);
    if (!Number.isFinite(rBt) || rBt <= 0) return unjammedRange;
    const ratio = rBt / Math.max(unjammedRange, 1);
    if (ratio > 100) return unjammedRange;
    const r4 = ratio * ratio * ratio * ratio;
    const u = (unjammedRange * unjammedRange) / (2 * ratio * ratio) * (Math.sqrt(1 + 4 * r4) - 1);
    return Math.sqrt(Math.max(0, u));
  }
  /**
   * Jamming attenuation factor on radar detection range. With full `JammingContext`, uses the physical S/J
   * burn-through equation; single-argument fallback preserves legacy callers without any 45 km unphysical cutoff.
   */
  radarFactor(range: number, ctx?: JammingContext, unjammedRange?: number): number {
    if (!this.jammerActive) return 1;
    if (ctx) {
      const r0 = unjammedRange ?? Math.max(range, ctx.radarRange_m);
      return clamp(this.jammedRange(r0, ctx) / Math.max(r0, 1), 0.01, 1);
    }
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
    if (this.laserWarning && this.clock - this.laserWarning.time > 2.5) this.laserWarning = null;
    if (!this.self.alive) { this.dwell.clear(); this.contacts.clear(); this.laserWarning = null; return; }
    const me = this.self, nose = me.curr.quat.rotate(new Vec3(1, 0, 0)), ownVelocity = me.curr.quat.rotate(me.curr.vel);
    const seen = new Set<number>();
    for (const m of world.missiles) {
      if (m.dead) continue;
      const direction = Vec3.sub(m.pos, me.curr.pos), range = direction.length(); direction.scale(1 / Math.max(range, 1));
      const isSarh = m.data.seekerType === 'sarh';
      const arhRwrRange = Math.max(12000, m.profile.seekRange_m * 1.25);
      const maxCheckRange = isSarh ? 150000 : Math.max(arhRwrRange, this.config.maws.range_m);
      if (range > maxCheckRange || !lineOfSight(me.ac, me.curr.pos, m.pos)) continue;
      const relativeVelocity = Vec3.sub(m.vel, ownVelocity), closing = -relativeVelocity.dot(direction);
      if (closing < 30) continue;
      if (m.owner.team === me.team && !dangerousFriendly(Vec3.sub(m.pos, me.curr.pos), relativeVelocity)) continue;
      const toward = direction.clone().scale(-1), missileNose = m.quat.rotate(new Vec3(1, 0, 0));
      // Active radar seeker looking at us (terminal), or a semi-active round while its illuminator holds STT on us
      // (the RWR hears the continuous-wave guidance illumination across full engagement range, not capped at 12 km).
      const rwr = !!me.ac.data.sensors?.rwr && me.ac.damage.radarHealth > 0.15 && (isSarh
        ? m.owner.alive && m.owner.sensors.lock === me && m.owner.sensors.radarOn && radarHorizon(me.curr.pos, m.owner.curr.pos)
        : range < arhRwrRange && m.active
          && missileNose.dot(toward) >= Math.cos(m.profile.gimbal_deg * DEG) && m.seekerDirection.dot(toward) >= Math.cos(m.profile.fov_deg * 1.5 * DEG));
      let maws = range < this.config.maws.range_m * (m.motorOn ? 1 : 0.3) && nose.dot(direction) >= Math.cos(this.config.maws.coverage_deg * DEG);
      // the player sees what the view shows; a bot pilot checks around (to 120° off the nose), and is slower behind
      const view = me.controller ? nose : me.sensors.lookDirection;
      const visibility = missileVisibility(m.data.motor.smoke);
      let visual = m.motorOn && range < 3000 * visibility.visualRangeScale && view.dot(direction) > Math.cos((me.controller ? 120 : 55) * DEG);
      if (maws) maws &&= opticalTransmission(me.ac.world, me.curr.pos, m.pos, 'ir') >= 0.2;
      if (visual) visual &&= opticalTransmission(me.ac.world, me.curr.pos, m.pos, 'visual') >= 0.35;
      if (!rwr && !maws && !visual) continue;
      const dwell = this.dwell.get(m.id) ?? { duration: 0, lastSeen: this.clock };
      dwell.duration += dt; dwell.lastSeen = this.clock; this.dwell.set(m.id, dwell);
      const age = dwell.duration;
      const behind = !maws && !rwr && me.controller !== null && nose.dot(direction) < Math.cos(55 * DEG);
      if (!rwr && age < (maws ? this.config.maws.dwell_s : (behind ? 0.8 : 0.35) * visibility.visualDwellScale)) continue;
      seen.add(m.id);
      const ranged = maws || visual;
      const observedDirection = visual
        ? direction
        : maws
          ? measureBearing(direction, world.seed, me.id, m.id, this.sampleIndex, 2.5, 'maws')
          : measureBearing(direction, world.seed, me.id, m.id, this.sampleIndex, me.sensors.observationConfig.rwrError_deg, 'missile-rwr');
      const mawsRange = maws && !visual ? range * (1 + (seededSample(world.seed, 'maws:range', me.id, m.id, this.sampleIndex) * 2 - 1) * 0.12) : range;
      const mawsClosing = maws && !visual ? Math.max(30, closing * (1 + (seededSample(world.seed, 'maws:closing', me.id, m.id, this.sampleIndex) * 2 - 1) * 0.1)) : closing;
      const body = me.curr.quat.rotateInverse(observedDirection);
      const sources: ThreatSource[] = [];
      if (rwr) sources.push('rwr'); if (maws) sources.push('maws'); if (visual) sources.push('visual');
      const previous = this.contacts.get(m.id);
      this.contacts.set(m.id, { id: m.id, source: sources[0], sources, kind: rwr || previous?.kind === 'radar' ? 'radar' : 'unknown', state: 'fresh', lastSeen: this.clock,
        az: Math.atan2(body.y, body.x), el: Math.atan2(-body.z, Math.hypot(body.x, body.y)), direction: observedDirection,
        range: ranged ? mawsRange : NaN, closing: ranged ? mawsClosing : NaN, age,
        estimatedTime: ranged ? Math.max(1, Math.round(mawsRange / mawsClosing)) : null });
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
    // Towed decoy cable + body aerodynamic drag while streamed
    this.self.ac.towedDragArea = this.towed?.alive && this.towed.age >= COMBAT.defense.towedDeploy_s ? 0.04 : 0;
    this.autoCooldown = Math.max(0, this.autoCooldown - dt);
    const active = this.threats.filter((t) => t.state === 'fresh' && t.sources.some((s) => s !== 'visual'));
    if (this.automatic === 'auto' && this.autoCooldown <= 0 && active.length) {
      const radar = active.every((t) => t.kind === 'radar');
      this.self.countermeasures.release(world, radar ? 'chaff' : 'mixed'); this.autoCooldown = 0.9;
    }
  }
  snapshot() { return { jammer: this.jammerActive, dircm: this.dircmActive, lwr: this.laserWarning ? { az: this.laserWarning.az, source: this.laserWarning.source } : null, heat: this.heat, cooling: this.cooling, automatic: this.automatic, towed: this.towedState, towedRemaining: this.towedRemaining, threats: this.threats.map((t) => ({ id: t.id, source: t.source, sources: t.sources, kind: t.kind, state: t.state, estimatedTime: t.estimatedTime, az: t.az, el: t.el })) }; }
}
