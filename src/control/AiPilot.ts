/**
 * AI pilot (bots): decides where to point the jet and how fast to fly, and flies it with the same Mouse-Aim
 * instructor and FCS the player uses — so a bot can only do what its aircraft can do.
 *
 * Behaviours:
 *  - `patrol`: an orbit about its home point at its altitude and cruise speed;
 *  - `chase`: the nearest hostile — lead pursuit, closing fast from afar, matching speed and easing to lag pursuit
 *    when close and overtaking (so it does not fly past).
 * Tactics (`combat`): inside ~3 km the basic fighter manoeuvres of `Bfm` (break, scissors, high and low yo-yo, lead
 * turn, two-circle); beyond visual range a pair bracketing one target splits ±30° to come at it from two sides, a long
 * radar-missile shot is lofted (a pull-up first), the support after it is flown on the crank (the target held near the
 * radar's gimbal limit), and an incoming missile still far off is dragged (turned cold, descending, full burner) before
 * the beam and the last-second break.
 * Always: terrain avoidance (it never aims below a climb that clears the ground within a few seconds).
 * Skill (rookie / regular / ace) sets reaction time, missile-break timing, shot pacing and range, and gun discipline;
 * a rookie neither drags nor lofts, and in BFM only breaks and pursues.
 */
import type { Aircraft } from '../sim/Aircraft';
import type { AircraftController, AircraftEntity, Battlespace } from '../sim/combat/Battlespace';
import type { ThreatContact } from '../sim/combat/Defense';
import { neutralCommand, type PilotCommand } from '../sim/control';
import { Vec3 } from '../sim/math/vec3';
import { DEG, clamp } from '../sim/units';
import { Instructor } from './Instructor';
import { COMBAT, missileProfile } from '../sim/combat/tuning';
import { seededSample } from '../sim/combat/random';
import type { Missile } from '../sim/combat/Missile';
import type { Track } from '../sim/combat/Sensors';
import { WingmanOrders, type WingmanOrderKind, type WingmanOrderReply } from './WingmanOrders';
import { AirRecovery, type RecoverySnapshot } from './AirRecovery';
import type { GroundServiceChoice } from '../sim/service/GroundService';
import type { WeaponCatalog } from '../sim/data/weaponSchema';
import { CloseCombat, type CloseCombatPhase } from './CloseCombat';
import { Bfm, type BfmPhase } from './Bfm';

export type AiBehaviour = 'patrol' | 'chase' | 'combat' | 'target';
export type AiSkill = keyof typeof COMBAT.ai.skill;
export const AI_SKILLS = Object.keys(COMBAT.ai.skill) as AiSkill[];

export interface AiPilotOptions {
  behaviour: AiBehaviour;
  /** patrol: orbit centre (N, E, m), radius (m), altitude (m) */
  home: [number, number];
  orbitRadius_m?: number;
  altitude_m: number;
  /** cruise speed (m/s) */
  speed_ms: number;
  heading?: number;
  skill?: AiSkill;
  /** Friendly recovery is opt-in through configureRecovery; mission objectives can prohibit it entirely. */
  allowRecovery?: boolean;
  /** An identity only: mission attackers still need their own valid, identified observation. */
  assignedMissionTargetId?: number;
}

export class AiPilot implements AircraftController {
  readonly instructor = new Instructor('track');
  /** the direction it aims (NED unit vector) and the speed it wants, for the debug view */
  readonly aim = new Vec3(1, 0, 0);
  speedWanted = 0;
  target: AircraftEntity | null = null;
  combatState: 'search' | 'intercept' | 'support' | 'caution' | 'defend' | 'disengage' | 'reengage' = 'search';
  supportingMissileId: number | null = null;
  decisionReason = 'SEARCHING';
  readonly orders = new WingmanOrders();
  readonly recovery = new AirRecovery();
  closeCombatPhase: CloseCombatPhase = 'none';
  private readonly closeCombat = new CloseCombat();
  /** the basic fighter manoeuvre being flown inside ~3 km */
  bfmPhase: BfmPhase = 'none';
  private readonly bfm = new Bfm();
  private loftUntil = 0;
  private readonly cmd: PilotCommand = neutralCommand();
  private thrInt = 0;
  private readonly tmp = new Vec3();
  private readonly vel = new Vec3();
  private readonly tVel = new Vec3();
  private readonly rel = new Vec3();
  private readonly relVel = new Vec3();
  private readonly away = new Vec3();
  readonly skill: (typeof COMBAT.ai.skill)[AiSkill];
  private nextShot: number;
  private defendFor = 0;
  private awarenessClock = 0;
  private decoyClock = 0;
  private committedTargetId: number | null = null;
  private committedUntil = 0;
  private lockExposure = 0;
  private retreatUntil = 0;
  private reengageUntil = 0;
  private battleSeed = 1;
  private readonly lockDirection = new Vec3();
  private readonly retreatDirection = new Vec3(1, 0, 0);
  private leaderCue: { position: Vec3; velocity: Vec3 } | null = null;
  private resourceReason = '';
  /**
   * The missile being defended against: `beam` while there is time (turn it onto the beam and descend — a radar
   * seeker loses the target in the clutter and chaff blooms beside it), `break` when it is about to arrive (a max-g
   * turn across its path with a burst of countermeasures).
   */
  readonly evade = { phase: 'beam' as 'drag' | 'beam' | 'break', missile: -1, direction: new Vec3(), radar: false };
  /** where the last hostile was last seen: after a merge the bot turns back toward it instead of resuming its patrol */
  private lastSeen: { target: AircraftEntity; pos: Vec3; vel: Vec3; time: number } | null = null;
  static readonly MEMORY_S = 25;

  constructor(readonly opts: AiPilotOptions) {
    this.skill = COMBAT.ai.skill[opts.skill ?? 'regular'];
    this.nextShot = this.skill.firstShot_s;
  }

  reset(lever: number): void {
    this.instructor.reset();
    this.thrInt = lever;
    this.cmd.throttle = lever;
    this.nextShot = this.skill.firstShot_s;
    this.defendFor = this.awarenessClock = this.decoyClock = 0;
    this.evade.missile = -1;
    this.lastSeen = null;
    this.target = null; this.supportingMissileId = this.committedTargetId = null;
    this.committedUntil = this.lockExposure = this.retreatUntil = this.reengageUntil = 0;
    this.combatState = 'search'; this.decisionReason = 'SEARCHING'; this.lockDirection.set(0, 0, 0);
    this.orders.reset(); this.leaderCue = null; this.resourceReason = '';
    this.recovery.reset(); this.closeCombat.reset(); this.closeCombatPhase = 'none';
    this.bfm.reset(); this.bfmPhase = 'none'; this.loftUntil = 0;
  }
  /** skill as a number: 0 rookie, 1 regular, 2 ace */
  private get skillLevel(): number { return this.opts.skill === 'ace' ? 2 : this.opts.skill === 'rookie' ? 0 : 1; }

  configureRecovery(self: AircraftEntity, choice: GroundServiceChoice, catalog: WeaponCatalog): boolean {
    return this.opts.behaviour === 'combat' && this.opts.allowRecovery !== false && self.controller === this && this.recovery.configure(self, choice, catalog);
  }
  requestReturn(self: AircraftEntity, reason = 'RETURN ORDER'): WingmanOrderReply {
    if (this.opts.behaviour !== 'combat' || this.opts.allowRecovery === false || self.controller !== this) return { accepted: false, message: 'RECOVERY UNAVAILABLE FOR THIS ROLE' };
    return this.recovery.request(self, reason);
  }
  recoverySnapshot(): RecoverySnapshot { return this.recovery.snapshot(); }

  issueOrder(self: AircraftEntity, leader: AircraftEntity, kind: WingmanOrderKind, targetId: number | null = null, issuedAt = 0): WingmanOrderReply {
    if (this.opts.behaviour !== 'combat' || self.controller !== this || self === leader || self.team !== leader.team || !self.alive || !leader.alive)
      return { accepted: false, message: 'WINGMAN UNAVAILABLE' };
    if (kind === 'attack' && (targetId === self.id || targetId === leader.id || self.sensors.track(targetId ?? -1)?.identity.affiliation === 'friendly'))
      return { accepted: false, message: 'FRIENDLY CONTACT — ATTACK REFUSED' };
    const reply = this.orders.issue(leader.id, kind, targetId, issuedAt);
    if (reply.accepted) {
      self.weapons.cancel('ORDER UPDATED'); self.gun.stop();
      this.committedUntil = 0;
      if (kind === 'rejoin' || kind === 'holdFire' || kind === 'cover') this.lastSeen = null;
    }
    return reply;
  }

  command(self: AircraftEntity, world: Battlespace, dt: number): PilotCommand {
    const ac = self.ac;
    const o = ac.obs;
    const p = self.curr.pos;
    this.battleSeed = world.seed;
    this.leaderCue = this.observeLeader(self);
    self.curr.quat.rotate(self.curr.vel, this.vel); // NED velocity
    let speed = this.opts.speed_ms;
    this.target = null;
    if (this.opts.behaviour === 'combat') this.target = this.chooseTarget(self, world);
    else if (this.opts.behaviour === 'chase') {
      let best: AircraftEntity | null = null,
        bestD = Infinity;
      const candidates = world.hostiles(self.team);
      for (const h of candidates) {
        const d = Math.hypot(h.curr.pos.x - p.x, h.curr.pos.y - p.y, h.curr.pos.z - p.z);
        if (d < bestD) {
          bestD = d;
          best = h;
        }
      }
      this.target = best;
    }
    const t = this.target;
    if (this.opts.behaviour === 'combat') this.fight(self, world, dt);
    if (this.recovery.mayRequestAutomatically(world.time) && this.resourceReason) this.recovery.request(self, this.resourceReason);
    const recovering = this.recovery.command(self, world, dt, this.defendFor > 0 || this.supportingMissileId !== null);
    if (recovering) {
      this.target = null; this.aim.copy(this.recovery.aim); this.speedWanted = this.recovery.speedWanted;
      this.combatState = 'disengage'; this.decisionReason = this.recovery.reason;
      this.closeCombat.reset(); this.closeCombatPhase = 'none'; this.orders.report('RETURNING', this.recovery.reason);
      return recovering;
    }
    const followingOrder = this.orders.hasLeader && ['rejoin', 'holdFire', 'cover'].includes(this.orders.kind);
    const memory = !t && !followingOrder && this.opts.behaviour === 'combat' && this.lastSeen && world.time - this.lastSeen.time < AiPilot.MEMORY_S ? this.lastSeen : null;
    if (t) {
      const observation = this.opts.behaviour === 'combat' ? self.sensors.track(t.id) : null;
      if (observation) { this.tVel.copy(observation.velocity); self.sensors.observationPosition(observation, this.tmp); }
      else { t.curr.quat.rotate(t.curr.vel, this.tVel); this.tmp.copy(t.curr.pos); }
      if (observation) {
        const m = this.lastSeen?.target === t ? this.lastSeen : (this.lastSeen = { target: t, pos: new Vec3(), vel: new Vec3(), time: 0 });
        m.pos.copy(this.tmp); m.vel.copy(this.tVel); m.time = world.time;
      }
      const rel = this.tmp.sub(p);
      const range = rel.length();
      // closure rate (positive = closing)
      const closure = -((this.tVel.x - this.vel.x) * rel.x + (this.tVel.y - this.vel.y) * rel.y + (this.tVel.z - this.vel.z) * rel.z) / Math.max(range, 1);
      // lead pursuit: aim where the target will be after ~the time to close half the range; close in and
      // overtaking, the lead shrinks toward lag pursuit (aim behind it) so the bot slides in behind instead of past
      const tLead = clamp(range / Math.max(closure + 150, 150), 0.3, 2.5) * (range < 1500 && closure > 40 ? -0.3 : 1);
      this.aim.set(rel.x + this.tVel.x * tLead, rel.y + this.tVel.y * tLead, rel.z + this.tVel.z * tLead).normalize();
      // speed: close fast from afar, match the target (plus a little) inside 2 km, never slower than a turning speed
      const tSpeed = this.tVel.length();
      speed = range > 4000 ? Math.max(this.opts.speed_ms, tSpeed + 80) : Math.max(tSpeed + 0.02 * (range - 600), 150);
      if (this.supportingMissileId !== null && ['support', 'caution'].includes(this.combatState) && observation) this.supportRoute(self, observation);
      if (this.combatState === 'intercept' && observation) {
        // a bracket: two of us on one target beyond 15 km come at it from either side
        const partner = range > 15000 && range < 80000 ? world.aircraft.find((f) => f !== self && f.team === self.team && f.alive && f.controller instanceof AiPilot && f.controller.target === t) : undefined;
        if (partner) {
          const side = self.id < partner.id ? -1 : 1, c = Math.cos(side * 30 * DEG), s = Math.sin(side * 30 * DEG);
          this.aim.set(this.aim.x * c - this.aim.y * s, this.aim.x * s + this.aim.y * c, this.aim.z).normalize();
          this.decisionReason = 'BRACKETING WITH WINGMAN';
        }
        // the loft before a long radar-missile shot: ~20° nose up
        if (world.time < this.loftUntil) { this.aim.z = Math.min(this.aim.z, 0) - 0.36; this.aim.normalize(); this.decisionReason = 'LOFTING FOR A LONG SHOT'; }
      }
      if (this.combatState === 'disengage') { this.aim.scale(-1); this.aim.z = -0.08; this.aim.normalize(); this.retreatDirection.copy(this.aim); }
    } else if (followingOrder && this.leaderCue && this.supportingMissileId === null && !['defend', 'disengage', 'caution'].includes(this.combatState)) {
      speed = this.followLeader(self, this.leaderCue);
    } else if (memory && this.combatState === 'disengage') {
      // nothing left to fight with: keep running from where the opponent was last seen (turning back toward it, the
      // bot found it again, disengaged again, and so on for the rest of the fight)
      this.aim.copy(p).sub(memory.pos); this.aim.z = 0; this.aim.normalize(); this.aim.z = -0.08; this.aim.normalize();
      this.retreatDirection.copy(this.aim);
      speed = Math.max(this.opts.speed_ms, 250);
    } else if (memory) {
      // lost sight (typically past the merge): turn toward where it was, dead-reckoned a few seconds, to find it again
      this.aim.copy(memory.pos).addScaled(memory.vel, Math.min(world.time - memory.time, 6)).sub(p).normalize();
      speed = Math.max(this.opts.speed_ms, 200);
    } else if (this.combatState === 'disengage') {
      this.aim.copy(this.retreatDirection); speed = Math.max(this.opts.speed_ms, 250);
    } else if (this.opts.behaviour === 'target') {
      const heading = this.opts.heading ?? 0, elevation = clamp((this.opts.altitude_m - o.alt) / 3000, -0.15, 0.15);
      this.aim.set(Math.cos(heading) * Math.cos(elevation), Math.sin(heading) * Math.cos(elevation), -Math.sin(elevation));
    } else {
      // patrol orbit (clockwise seen from above): along the tangent, steered onto the circle
      const R = this.opts.orbitRadius_m ?? 6000;
      const dn = p.x - this.opts.home[0],
        de = p.y - this.opts.home[1];
      const r = Math.hypot(dn, de) || 1;
      const bearing = Math.atan2(de, dn);
      // outside the circle the heading turns inward (to the right of the tangent), inside outward
      const hdg = bearing + Math.PI / 2 + clamp((r - R) / R, -1, 1) * 0.9;
      const el = clamp((this.opts.altitude_m - o.alt) / 2500, -0.25, 0.25);
      this.aim.set(Math.cos(hdg) * Math.cos(el), Math.sin(hdg) * Math.cos(el), -Math.sin(el));
    }
    if (this.combatState === 'disengage' && this.resourceReason && this.resourceReason !== 'WEAPONS EMPTY') {
      const dn = this.opts.home[0] - p.x, de = this.opts.home[1] - p.y;
      if (Math.hypot(dn, de) > 1500) this.aim.set(dn, de, -this.opts.altitude_m - p.z).normalize();
      speed = this.opts.speed_ms;
    }
    if (this.combatState === 'caution' && this.supportingMissileId === null) {
      // A visible game response to sustained lock pressure, before a missile has been observed.
      const d = this.lockDirection;
      this.tmp.set(-d.y, d.x, 0).normalize();
      if (this.tmp.dot(this.vel) < 0) this.tmp.scale(-1);
      this.aim.scale(0.6).addScaled(this.tmp, 0.4).normalize();
    }
    // throttle ceiling: no afterburner while breaking a missile that may be heat-seeking, full burner against radar
    let afterburner: boolean | null = this.resourceReason ? false : null;
    if (this.defendFor > 0) {
      // Defence against a reported threat only (no knowledge of hidden IR locks): the beam on the side the jet is
      // already turning toward, descending when there is height for it; the break also turns into the missile.
      const d = this.evade.direction, h = Math.hypot(d.x, d.y);
      if (h > 0.2) this.tmp.set(-d.y / h, d.x / h, 0); else this.tmp.set(-this.vel.y, this.vel.x, 0).normalize();
      if (this.tmp.x * this.vel.x + this.tmp.y * this.vel.y < 0) this.tmp.scale(-1);
      // nobody holds the beam exactly: a repeatable per-missile error by skill. Off the beam the jet keeps a radial
      // speed, and a Doppler seeker tells it from its chaff (exactly on it, the two share the seeker's Doppler cell)
      const err = this.timingError(self.id + 17, this.evade.missile) * this.skill.beamError_deg * DEG, ce = Math.cos(err), se = Math.sin(err);
      this.tmp.set(this.tmp.x * ce - this.tmp.y * se, this.tmp.x * se + this.tmp.y * ce, 0);
      if (this.evade.phase === 'break') {
        if (h > 0.2) { this.tmp.x += 0.5 * d.x / h; this.tmp.y += 0.5 * d.y / h; }
        afterburner = this.evade.radar;
      } else if (this.evade.phase === 'drag') {
        // cold: straight away from the missile, a shallow dive into thicker air for it, full burner (a radar missile:
        // an IR one would see the plume)
        if (h > 0.2) this.tmp.set(-d.x / h, -d.y / h, 0);
        this.tmp.z = o.agl > 3000 ? Math.sin(6 * DEG) : 0;
        afterburner = this.evade.radar;
      } else this.tmp.z = o.agl > 2500 ? Math.sin(8 * DEG) : 0;
      this.aim.copy(this.tmp).normalize();
      speed = Math.max(speed, 250);
    }
    let speedbrake = false;
    const bfmTrack = t && this.opts.behaviour === 'combat' && this.defendFor <= 0 && !this.recovery.active && ['intercept', 'reengage', 'search', 'support'].includes(this.combatState) ? self.sensors.track(t.id) : null;
    const bfm = bfmTrack && bfmTrack.state === 'tracking' && bfmTrack.quality >= 0.3
      ? this.bfm.update({ time: world.time, position: p, velocity: this.vel, target: { id: t!.id, position: self.sensors.observationPosition(bfmTrack), velocity: bfmTrack.velocity }, skill: this.skillLevel })
      : (this.bfm.reset(), null);
    this.bfmPhase = bfm?.phase ?? 'none';
    if (bfm) {
      this.aim.copy(bfm.aim); speed = bfm.speed; this.decisionReason = bfm.reason; speedbrake = bfm.speedbrake;
      if (bfm.throttle === 'max') afterburner = true;
    }
    const closeAllowed = !bfm && this.opts.behaviour === 'combat' && this.orders.permitsNewAttack && !this.resourceReason && !this.recovery.active
      && this.supportingMissileId === null && ['intercept', 'reengage', 'search'].includes(this.combatState)
      && (!followingOrder || t !== null);
    if (closeAllowed) {
      const track = t ? self.sensors.track(t.id) : null;
      const close = this.closeCombat.update({ time: world.time, selfId: self.id, position: self.curr.pos, velocity: this.vel,
        forward: self.curr.quat.rotate(new Vec3(1, 0, 0)), observation: track ? { id: track.targetId, position: self.sensors.observationPosition(track), velocity: track.velocity, fresh: track.state === 'tracking' && track.quality >= 0.3 } : null });
      this.closeCombatPhase = this.closeCombat.phase;
      if (close) {
        this.aim.copy(close.aim); speed = close.speed; this.decisionReason = close.reason;
        if (!close.allowFire) { self.gun.stop(); self.weapons.cancel(close.reason); }
      }
    } else { this.closeCombat.reset(); this.closeCombatPhase = 'none'; }
    this.avoidTraffic(self, world, p);
    this.avoidTerrain(ac, p, this.aim);
    this.speedWanted = speed;
    const out = this.instructor.update(this.aim, ac, dt, true);
    // throttle: PI on airspeed; the afterburner only when far below the wanted speed
    const th = ac.data.propulsion.throttle;
    const e = speed - o.V;
    this.thrInt = clamp(this.thrInt + 0.02 * e * dt, 0.15, th.abDetent);
    const idle = bfm?.throttle === 'idle';
    if (idle) this.thrInt = Math.min(this.thrInt, 0.3);
    const lever = idle ? 0 : afterburner === true ? th.max : clamp(this.thrInt + 0.03 * e, 0, e > 60 && afterburner === null ? th.max : th.abDetent);
    const c = this.cmd;
    c.pitch = out.pitch;
    c.roll = out.roll;
    c.yaw = out.yaw;
    c.pitchByInstructor = true;
    c.throttle = lever;
    c.gearDown = false;
    c.alphaLimiter = true;
    // too fast close behind the target: speedbrake
    c.speedbrake = t && (e < -60 || speedbrake) ? 1 : 0;
    this.reportOrder(self);
    return c;
  }

  private needsSupport(missile: Missile): boolean {
    return missile.supporting || missile.data.seekerType === 'sarh' && ['ILLUMINATING', 'SUPPORT LOST'].includes(missile.playerStatus().status);
  }

  /** Formation references come from this receiver's own picture, not the leader entity's current motion. */
  private observeLeader(self: AircraftEntity): { position: Vec3; velocity: Vec3 } | null {
    const id = this.orders.leaderId;
    if (id === null) return null;
    const own = self.sensors.track(id);
    if (own?.identity.affiliation === 'friendly' && own.quality > 0.15 && self.sensors.time - own.lastSeen <= 3)
      return { position: self.sensors.observationPosition(own), velocity: own.velocity.clone() };
    const report = self.sensors.teammates.find((t) => t.entity.id === id && self.sensors.time - t.time <= 3);
    return report ? { position: report.position.clone().addScaled(report.velocity, Math.max(0, self.sensors.time - report.time)), velocity: report.velocity.clone() } : null;
  }

  /** Generous game formation slots, stable per entity; every order keeps terrain/traffic avoidance enabled. */
  private followLeader(self: AircraftEntity, leader: { position: Vec3; velocity: Vec3 }): number {
    const forward = new Vec3(leader.velocity.x, leader.velocity.y, 0);
    if (forward.lengthSq() < 1) self.curr.quat.rotate(new Vec3(1, 0, 0), forward);
    forward.z = 0; forward.normalize();
    const slot = self.id % 6, side = slot % 2 === 0 ? -1 : 1, row = Math.floor(slot / 2);
    const desired = leader.position.clone().addScaled(forward, -(650 + row * 350));
    desired.add(new Vec3(-forward.y, forward.x, 0).scale(side * (650 + row * 300)));
    desired.z -= 60 + row * 40;
    const correction = desired.sub(self.curr.pos);
    const along = correction.dot(forward);
    correction.addScaled(forward, -along);
    this.aim.copy(leader.velocity).addScaled(correction, 0.2);
    if (this.aim.lengthSq() < 1) this.aim.copy(forward);
    this.aim.normalize();
    const closing = this.vel.dot(forward) - leader.velocity.dot(forward);
    return clamp(leader.velocity.length() + along * 0.08 - closing * 0.25, 170, Math.max(250, this.opts.speed_ms + 100));
  }

  private reportOrder(self: AircraftEntity): void {
    if (!self.alive) { this.orders.report('UNAVAILABLE', 'AIRCRAFT DISABLED'); return; }
    if (this.combatState === 'defend' || this.combatState === 'caution') { this.orders.report('DEFENDING', this.decisionReason); return; }
    if (this.combatState === 'disengage') { this.orders.report('RETURNING', this.decisionReason); return; }
    if (this.supportingMissileId !== null) {
      this.orders.report('SUPPORTING', this.target ? `${this.resourceReason || 'EXISTING SHOT'} · FINISHING SUPPORT` : 'REACQUIRING EXISTING SHOT'); return;
    }
    if (this.orders.kind === 'attack') {
      this.orders.report(this.target ? 'ATTACKING' : 'WAITING', this.target ? this.decisionReason : 'DESIGNATED CONTACT NOT IDENTIFIED OR NOT OBSERVED'); return;
    }
    if (this.orders.hasLeader && ['rejoin', 'holdFire', 'cover'].includes(this.orders.kind)) {
      if (!this.leaderCue) { this.orders.report('WAITING', 'LEADER CONTACT LOST · HOLDING LOCAL ROUTE'); return; }
      if (this.orders.kind === 'cover') this.orders.report('COVERING', this.target ? this.decisionReason : 'FOLLOWING LEADER · NO IDENTIFIED THREAT NEARBY');
      else this.orders.report(this.orders.kind === 'holdFire' ? 'HOLDING FIRE' : 'FOLLOWING', 'FOLLOWING OBSERVED LEADER · NO NEW ATTACKS');
      return;
    }
    const leaderMissing = this.orders.hasLeader && !this.leaderCue;
    this.orders.report(this.target ? 'ATTACKING' : leaderMissing ? 'WAITING' : 'READY', `${this.decisionReason}${leaderMissing ? ' · LEADER CONTACT LOST' : ''}`);
  }

  /** Shared friendly intentions, not hidden seeker captures, spread ordinary free engagements across contacts. */
  private allocationLoads(self: AircraftEntity, world: Battlespace): Map<number, number> {
    const loads = new Map<number, number>();
    const add = (id: number, count: number) => loads.set(id, (loads.get(id) ?? 0) + count);
    for (const friend of world.aircraft) if (friend !== self && friend.team === self.team && friend.alive
      && friend.controller instanceof AiPilot && friend.controller.target) add(friend.controller.target.id, 1);
    for (const missile of world.missiles) if (missile.owner !== self && missile.owner.team === self.team && !missile.dead
      && missile.designatedId !== null && missile.playerStatus().tracking !== 'lost') add(missile.designatedId, 2);
    return loads;
  }

  /** A conservative observed-friendly obstruction check, shared by gun and new missile release decisions. */
  private friendlyInShotPath(self: AircraftEntity, track: Track): boolean {
    const line = self.sensors.observationPosition(track).sub(self.curr.pos), range = line.length();
    if (range <= 1) return true;
    line.scale(1 / range);
    const positions = self.sensors.tracks.filter((t) => t.targetId !== track.targetId && t.identity.affiliation === 'friendly').map((t) => self.sensors.observationPosition(t));
    positions.push(...self.sensors.teammates.filter((t) => self.sensors.time - t.time <= 3).map((t) => t.position.clone().addScaled(t.velocity, Math.max(0, self.sensors.time - t.time))));
    return positions.some((position) => {
      const rel = position.sub(self.curr.pos), along = rel.dot(line);
      return along > 0 && along < range && rel.addScaled(line, -along).length() < AiPilot.TRAFFIC_M;
    });
  }

  /** Keep an observed, identified assignment instead of changing targets on every nearest-range crossing. */
  private chooseTarget(self: AircraftEntity, world: Battlespace): AircraftEntity | null {
    const candidates = self.sensors.tracks.filter((t) => t.identity.affiliation === 'hostile' && t.quality > 0.15)
      .sort((a, b) => a.range - b.range || a.targetId - b.targetId);
    const tasks = world.missiles.filter((m) => m.owner === self && !m.dead && m.designatedId !== null && this.needsSupport(m));
    const task = tasks.find((m) => m.id === this.supportingMissileId) ?? tasks.find((m) => candidates.some((t) => t.targetId === m.designatedId)) ?? tasks[0] ?? null;
    this.supportingMissileId = task?.id ?? null;
    const assigned = task ? candidates.find((t) => t.targetId === task.designatedId) : undefined;
    if (task && !assigned) return null;
    if (assigned) return assigned.target;
    if (!this.orders.permitsNewAttack) return null;
    if (this.orders.kind === 'attack') return candidates.find((t) => t.targetId === this.orders.targetId)?.target ?? null;
    if (this.orders.kind === 'engage' && this.opts.assignedMissionTargetId !== undefined) {
      const mission = candidates.find((t) => t.targetId === this.opts.assignedMissionTargetId);
      if (mission) return mission.target;
    }
    let available = candidates;
    if (this.orders.kind === 'cover') {
      if (!this.leaderCue) return null;
      available = candidates.filter((t) => self.sensors.observationPosition(t).sub(this.leaderCue!.position).length() <= 20000);
    }
    const loads = this.allocationLoads(self, world), load = (t: Track) => loads.get(t.targetId) ?? 0;
    const distance = (t: Track) => this.orders.kind === 'cover' && this.leaderCue ? self.sensors.observationPosition(t).sub(this.leaderCue.position).length() : t.range;
    available.sort((a, b) => load(a) - load(b) || distance(a) - distance(b) || a.targetId - b.targetId);
    const current = available.find((t) => t.targetId === this.committedTargetId), nearest = available[0];
    const keep = current && (world.time < this.committedUntil || !nearest || load(current) <= load(nearest) && distance(nearest) > distance(current) * 0.7);
    const choice = keep ? current : nearest;
    if (!choice) return null;
    if (choice.targetId !== this.committedTargetId) { this.committedTargetId = choice.targetId; this.committedUntil = world.time + 4; }
    return choice.target;
  }

  /** Abstract lateral support route stays inside this sensor's current scan with a beam-sized display margin. */
  private supportRoute(self: AircraftEntity, track: Track): void {
    const bounds = self.sensors.scanBounds;
    const limit = (self.ac.data.sensors?.radar?.az_deg ?? 0) * DEG;
    const lo = Math.max(-limit, bounds.azMin), hi = Math.min(limit, bounds.azMax), span = Math.max(0, hi - lo);
    const margin = Math.min(Math.max(self.sensors.config.radar.beam_deg * DEG, span * 0.1), span * 0.45);
    const preferred = seededSample(this.battleSeed, 'ai-support-side', self.id, track.targetId, 0) < 0.5 ? 0.25 : 0.75;
    const offset = -(lo + margin + Math.max(0, span - margin * 2) * preferred);
    self.sensors.observationPosition(track, this.tmp).sub(self.curr.pos).normalize();
    const c = Math.cos(offset), s = Math.sin(offset);
    this.aim.set(this.tmp.x * c - this.tmp.y * s, this.tmp.x * s + this.tmp.y * c, this.tmp.z).normalize();
  }

  /** Deliberate, paced shots through exactly the player's launch path; patrol/chase stay unarmed exercises. */
  private fight(self: AircraftEntity, world: Battlespace, dt: number): void {
    const previousState = this.combatState;
    this.nextShot = Math.max(0, this.nextShot - dt);
    this.defendFor = Math.max(0, this.defendFor - dt);
    this.awarenessClock -= dt; this.decoyClock -= dt;
    if (this.awarenessClock <= 0) {
      this.awarenessClock = 0.2;
      this.assessThreats(self);
    }
    if (!self.defense.threats.some((t) => t.state === 'fresh')) this.defendFor = 0;
    const locking = self.sensors.rwr.filter((r) => r.state === 'fresh' && (r.level === 'track' || r.level === 'illumination'))
      .sort((a, b) => Number(b.level === 'illumination') - Number(a.level === 'illumination') || a.from.id - b.from.id)[0];
    this.lockExposure = locking ? this.lockExposure + dt : 0;
    if (locking) this.lockDirection.copy(locking.direction);
    if (this.defendFor > 0 && this.decoyClock <= 0) {
      // the break: a countermeasure pair every dispenser cycle; on the beam, chaff now and then against a radar seeker
      if (this.evade.phase === 'break') { if (self.countermeasures.release(world, this.evade.radar ? 'chaff' : 'mixed')) this.decoyClock = COMBAT.countermeasures.cooldown_s; }
      else if (this.evade.radar && self.countermeasures.release(world, 'chaff')) this.decoyClock = this.skill.chaff_s;
      if (this.evade.radar && self.defense.towedAvailable && !self.defense.towed?.alive) self.defense.toggleTowed(world);
    }
    const target = this.target;
    self.gun.trigger = false;
    // out of missiles and rounds: it disengages, also once the opponent is out of sight
    const unarmed = !self.ac.stores.stations.some((s) => s.weapon) && !(self.ac.stores.gun?.rounds ?? 0);
    const fuel = self.ac.massModel.fuelMass / Math.max(1, self.ac.massModel.fuelCapacity);
    const damaged = self.ac.damage.severity === 'critical' || self.ac.damage.severity === 'severe' || self.ac.damage.destroyed;
    const lowFuel = this.recovery.configured ? this.recovery.lowFuelThreshold : 0.2;
    this.resourceReason = damaged ? 'DAMAGED AIRCRAFT' : fuel <= Math.min(0.05, lowFuel) ? 'FUEL CRITICAL' : fuel <= lowFuel ? 'LOW FUEL' : unarmed ? 'WEAPONS EMPTY' : '';
    const mustLeave = damaged || fuel <= 0.05 || this.resourceReason !== '' && this.supportingMissileId === null;
    const caution = this.lockExposure >= 1 + this.skill.reaction_s;
    const pressure = this.lockExposure >= 6 + this.skill.reaction_s;
    if (this.defendFor > 0) {
      this.combatState = 'defend'; this.decisionReason = 'OBSERVED MISSILE'; this.retreatUntil = world.time + 4 + this.skill.reaction_s;
    } else if (mustLeave) { this.combatState = 'disengage'; this.decisionReason = this.resourceReason; }
    else if (pressure) {
      this.combatState = 'disengage'; this.decisionReason = 'SUSTAINED LOCK'; this.retreatUntil = world.time + 4 + this.skill.reaction_s;
    } else if (world.time < this.retreatUntil) { this.combatState = 'disengage'; this.decisionReason = 'LEAVING THREAT'; }
    else if (caution) { this.combatState = 'caution'; this.decisionReason = 'RADAR LOCK'; }
    else if (previousState === 'caution') {
      this.combatState = 'disengage'; this.decisionReason = 'LEAVING THREAT'; this.retreatUntil = world.time + 4 + this.skill.reaction_s;
    } else {
      if (previousState === 'disengage') this.reengageUntil = world.time + 3;
      this.combatState = target ? world.time < this.reengageUntil ? 'reengage' : this.supportingMissileId !== null ? 'support' : 'intercept' : 'search';
      this.decisionReason = this.combatState === 'reengage' ? 'REASSESSING CONTACT' : this.combatState === 'support' ? 'SUPPORTING ASSIGNED SHOT' : target ? 'IDENTIFIED CONTACT' : this.supportingMissileId !== null ? 'REACQUIRING ASSIGNED CONTACT' : 'SEARCHING';
    }
    if (this.combatState === 'disengage' && previousState !== 'disengage') {
      const track = target ? self.sensors.track(target.id) : null;
      if (track) this.retreatDirection.copy(self.curr.pos).sub(self.sensors.observationPosition(track));
      else if (this.lockDirection.lengthSq() > 0) this.retreatDirection.copy(this.lockDirection).scale(-1);
      else this.retreatDirection.copy(this.vel);
      this.retreatDirection.z = 0; this.retreatDirection.normalize(); this.retreatDirection.z = -0.08; this.retreatDirection.normalize();
    }
    self.defense.jammerRequested = this.defendFor > 0 || caution;
    const supporting = this.combatState === 'support' || this.combatState === 'caution' && this.supportingMissileId !== null;
    const engaging = (this.combatState === 'intercept' || this.combatState === 'support') && this.orders.permitsNewAttack && !this.resourceReason && !this.recovery.active;
    if (self.weapons.pending && (!engaging || self.weapons.pending.designatedId !== target?.id)) self.weapons.cancel('ATTACK CANCELLED');
    if (!target) { self.sensors.lock = null; return; }
    const track = self.sensors.track(target.id);
    if (!track) return;
    if (!engaging && !supporting) return;
    self.sensors.selectedId = target.id;
    const weapons = self.ac.stores.stations.flatMap((s) => s.weapon ? [s.weapon] : []);
    const loalIr = weapons.find((w) => w.seekerType === 'ir' && missileProfile(w).modes.includes('loal'));
    const bvr = weapons.find((w) => w.seekerType === 'arh') ?? weapons.find((w) => w.seekerType === 'sarh');
    const useLoalIr = !!loalIr && track.range >= 5000 && track.range < 11000 && (!bvr || (track.range < 8500 && !track.radar && track.irst));
    const weapon = (track.range < 5000 ? weapons.find((w) => w.seekerType === 'ir') : null) ?? (useLoalIr ? loalIr : null) ?? bvr ?? weapons[0];
    if (weapon) {
      self.weapons.select(weapon.id);
      const wantMode = useLoalIr && weapon === loalIr ? 'loal' : 'normal';
      if (self.weapons.launchMode !== wantMode && !self.weapons.pending) self.weapons.setLaunchMode(wantMode);
      self.sensors.source = track.radar ? 'radar' : 'irst';
      // requestLock toggles (a lock on another aircraft is dropped first, then the target requested next step); called
      // while a request is pending it would cancel it again, every physics step
      if (weapon.seekerType === 'sarh' && track.radar && self.sensors.lock !== target && !self.sensors.lockPending) self.sensors.requestLock();
      if (weapon.seekerType === 'arh' && !self.sensors.lock) self.sensors.mode = 'tws';
      if (weapon.seekerType === 'ir' && self.sensors.hmdAvailable) {
        self.sensors.hmdOn = true;
        self.sensors.observationPosition(track, self.sensors.lookDirection).sub(self.curr.pos).normalize();
      }
    }
    const friendlyObstruction = this.friendlyInShotPath(self, track);
    if (friendlyObstruction && engaging) this.decisionReason = 'FRIENDLY IN FIRE PATH';
    // no head-on snapshots (closure above ~300 m/s): a merge pass killed the player in a second, before any fight
    if (engaging && !friendlyObstruction && track.range < 1000 && track.closure < 300 && track.state === 'tracking') {
      const nose = self.curr.quat.rotate(new Vec3(1, 0, 0));
      const direction = self.gun.leadValid ? self.gun.leadDirection : self.sensors.observationPosition(track).sub(self.curr.pos).normalize();
      self.gun.trigger = nose.dot(direction) > Math.cos(this.skill.gunCone_deg * DEG);
    }
    const friendlyShot = world.missiles.some((m) => m.owner.team === self.team && !m.dead && m.designatedId === target.id && m.playerStatus().tracking !== 'lost');
    if (self.weapons.pending && (friendlyObstruction || friendlyShot)) self.weapons.cancel(friendlyObstruction ? 'FRIENDLY IN FIRE PATH' : 'FRIENDLY SHOT IN FLIGHT');
    if (friendlyShot && engaging) this.decisionReason = 'FRIENDLY SHOT IN FLIGHT';
    if (self.weapons.pending || !engaging || friendlyObstruction || friendlyShot) return;
    if (!self.weapons.seekerOn && weapon) self.weapons.toggleSeeker();
    const solution = self.weapons.solution(world);
    // where in the launch zone it shoots: 0 = waits for the no-escape range, 1 = fires at maximum range
    const inZone = solution.range <= solution.rNe + (solution.rMax - solution.rNe) * this.skill.shotZone;
    const identified = solution.target && solution.target.team !== self.team && self.sensors.track(solution.target.id)?.identity.affiliation === 'hostile';
    // a long radar-missile shot is lofted: pull up first (~20°), launch climbing
    const long = weapon && weapon.seekerType !== 'ir' && this.skillLevel >= 1 && solution.range > solution.rNe + (solution.rMax - solution.rNe) * 0.6;
    if (long && this.nextShot <= 0 && solution.ready && inZone && identified && self.ac.obs.gamma < 10 * DEG) {
      if (world.time >= this.loftUntil + 6) this.loftUntil = world.time + 4;
      if (world.time < this.loftUntil) return;
    }
    if (this.nextShot <= 0 && solution.ready && inZone && identified && self.weapons.request(world)) this.nextShot = this.skill.shotInterval_s;
  }

  /**
   * Only current reported threats drive defence. A bearing-only missile warning is an urgent game category,
   * not a fabricated countdown. Ranged observations may select the less urgent route while there is time.
   */
  private assessThreats(self: AircraftEntity): void {
    let urgent: ThreatContact | null = null, priority = Infinity;
    for (const t of self.defense.threats) {
      const reaction = this.skill.reaction_s * (1 + this.timingError(self.id, t.id) * 0.15);
      if (t.state !== 'fresh' || t.age < reaction) continue;
      const rank = t.estimatedTime ?? -1; // unknown arrival time is an urgent category, not an elapsed-time estimate
      if (rank < priority) { priority = rank; urgent = t; }
    }
    if (!urgent) return;
    const e = this.evade;
    const breakAt = COMBAT.ai.breakTimeToGo_s + this.timingError(self.id, urgent.id) * this.skill.breakTiming_s;
    const breaking = e.phase === 'break' && e.missile === urgent.id && this.defendFor > 0;
    // far off, drag it (a regular or an ace): cold until it is ~12 s out, then the beam, then the break
    const dragging = this.skillLevel >= 1 && urgent.estimatedTime !== null && urgent.estimatedTime > 12 + this.timingError(self.id + 5, urgent.id) * 2;
    e.phase = breaking || urgent.estimatedTime === null || urgent.estimatedTime <= breakAt ? 'break' : dragging ? 'drag' : 'beam';
    e.missile = urgent.id; e.direction.copy(urgent.direction);
    e.radar = self.defense.threats.filter((t) => t.state === 'fresh').every((t) => t.kind === 'radar');
    this.defendFor = 1;
  }

  /** a repeatable error in −1…1 per (pilot, missile): the same encounter replays the same way */
  private timingError(self: number, missile: number): number {
    return 2 * seededSample(this.battleSeed, 'ai-reaction', self, missile, 0) - 1;
  }

  private avoidTraffic(self: AircraftEntity, world: Battlespace, p: Vec3): void {
    const horizon = 6, responseTime = 0.15;
    let urgency = 0;
    for (const e of world.aircraft) {
      if (e === self || e.ac.crashed) continue;
      const observed = this.opts.behaviour === 'combat' ? self.sensors.track(e.id) : null;
      const friend = this.opts.behaviour === 'combat' ? self.sensors.teammates.find((t) => t.entity === e) : null;
      if (this.opts.behaviour === 'combat' && !observed && !friend) continue;
      const position = observed ? self.sensors.observationPosition(observed, this.tmp) : friend?.position ?? e.curr.pos;
      const r = Vec3.sub(position, p, this.rel);
      if (r.lengthSq() > 3000 * 3000) continue;
      const w = (observed ? this.relVel.copy(observed.velocity) : friend ? this.relVel.copy(friend.velocity) : e.curr.quat.rotate(e.curr.vel, this.relVel)).sub(this.vel);
      const relativeSpeedSq = w.lengthSq();
      const t = clamp(-r.dot(w) / Math.max(relativeSpeedSq, 1), 0, horizon);
      const vertical = r.z;
      const d = r.addScaled(w, t), miss = d.length();
      const responseMargin = Math.min(75, Math.min(t, responseTime) * Math.sqrt(relativeSpeedSq));
      const u = (1 - miss / (AiPilot.TRAFFIC_M + responseMargin)) * (1 - t / horizon);
      if (u <= urgency) continue;
      urgency = u;
      const sameLevel = Math.abs(vertical) < 50 && Math.abs(d.z) < 50;
      if (sameLevel && w.x * w.x + w.y * w.y > 1) {
        this.away.set(w.y, -w.x, 0).normalize();
        if (this.away.dot(d) > 40) this.away.negate();
      } else if (miss > 10) this.away.copy(d).scale(-1 / miss);
      else this.away.set(0, 0, vertical > 5 || (Math.abs(vertical) <= 5 && self.id < e.id) ? -1 : 1);
    }
    if (urgency > 0) this.aim.addScaled(this.away, Math.min(0.4, 3 * urgency)).normalize();
  }
  static readonly TRAFFIC_M = 150;

  private avoidTerrain(ac: Aircraft, p: Vec3, aim: Vec3): void {
    const o = ac.obs;
    const T = ac.world.terrain;
    if (T.maxHeight !== undefined && o.alt - T.maxHeight > 600) return;
    const vh = Math.hypot(o.vn, o.ve) || 1;
    const step = Math.max(2, 600 / vh), pullUpTime = 1.5;
    let clearance = o.agl, climb = -Math.PI / 2;
    for (let i = 1; i <= 5; i++) {
      const t = i * step;
      const gap = o.alt - T.heightAt(p.x + o.vn * t, p.y + o.ve * t);
      if (i <= 3) clearance = Math.min(clearance, gap);
      if (gap < 300) {
        const availableDistance = Math.max(400, vh * (t - pullUpTime));
        climb = Math.max(climb, Math.atan2(300 - gap, availableDistance));
      }
    }
    const floor = clearance > 600 ? -Math.PI / 2 : clamp(((600 - clearance) / 450) * 25 * DEG, 0, 25 * DEG) - (clearance > 300 ? 10 * DEG : 0);
    const minEl = clamp(climb, floor, 40 * DEG);
    const el = Math.asin(clamp(-aim.z, -1, 1));
    if (el >= minEl) return;
    const h = Math.hypot(aim.x, aim.y) || 1;
    aim.set((aim.x / h) * Math.cos(minEl), (aim.y / h) * Math.cos(minEl), -Math.sin(minEl));
  }
}
