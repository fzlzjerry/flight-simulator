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
import { isRadar, isShip, type GroundTarget } from '../sim/combat/GroundCombat';
import { SamSite } from '../sim/combat/SamSite';
import { Tanker, type RefuelPoint } from '../sim/combat/Tanker';
import type { DatalinkTrack } from '../sim/combat/Sensors';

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
  /** True when a 5th-gen stealth fighter holds its radar silent (EMCON) while cued by datalink/AWACS/IRST. */
  emconSilent = false;
  /** Active air-to-ground / SEAD / anti-ship / buddy-lase target, if executing a surface task. */
  groundTarget: GroundTarget | null = null;
  /** Friendly tanker ID when executing autonomous air-to-air refuelling (AAR). */
  aarTankerId: number | null = null;
  private loftUntil = 0;
  private marPumpUntil = 0;
  private lastPumpMissileId = -1;
  private a2gCooldown = 0;
  private a2gBayId: string | null = null;
  private readonly samAvoid = new Vec3();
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
    this.emconSilent = false; this.groundTarget = null; this.aarTankerId = null;
    this.marPumpUntil = 0; this.lastPumpMissileId = -1; this.a2gCooldown = 0; this.a2gBayId = null;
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
      if (kind !== 'attackGround' && kind !== 'sead' && kind !== 'buddyLase') this.groundTarget = null;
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
    const groundOrder = this.orders.kind === 'attackGround' || this.orders.kind === 'sead' || this.orders.kind === 'buddyLase';
    const memory = !t && !followingOrder && !groundOrder && this.opts.behaviour === 'combat' && this.lastSeen && world.time - this.lastSeen.time < AiPilot.MEMORY_S ? this.lastSeen : null;
    const aarActive = this.opts.behaviour === 'combat' && this.defendFor <= 0 && this.supportingMissileId === null && !this.recovery.active && this.updateAar(self, world);
    let groundSteering = false;
    if (aarActive) {
      speed = this.speedWanted;
      this.groundTarget = null;
      world.ground.clearDesignation(self.id);
    } else if (t && !(groundOrder && this.combatState !== 'defend' && this.supportingMissileId === null)) {
      const obs = this.opts.behaviour === 'combat' ? this.resolveTrack(self, t.id) : null;
      if (obs) { this.tVel.copy(obs.velocity); this.tmp.copy(obs.position); }
      else { t.curr.quat.rotate(t.curr.vel, this.tVel); this.tmp.copy(t.curr.pos); }
      if (obs) {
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
      if (this.supportingMissileId !== null && ['support', 'caution'].includes(this.combatState) && obs?.own) this.supportRoute(self, obs.own);
      if (this.combatState === 'intercept' && obs) {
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
      // MAR Pump / Skate: after an active ARH missile goes pitbull inside 24 km, pump cold briefly before recommitting
      if (world.time < this.marPumpUntil && this.supportingMissileId === null && this.combatState !== 'defend') {
        this.aim.set(p.x - (p.x + rel.x), p.y - (p.y + rel.y), 0);
        if (this.aim.lengthSq() < 1) this.aim.set(-this.vel.x, -this.vel.y, 0);
        this.aim.normalize(); this.aim.z = -0.06; this.aim.normalize();
        speed = Math.max(this.opts.speed_ms, 280);
        this.decisionReason = 'MAR PUMP · SKATING AFTER PITBULL';
      }
      if (this.combatState === 'disengage') { this.aim.scale(-1); this.aim.z = -0.08; this.aim.normalize(); this.retreatDirection.copy(this.aim); }
    } else if (this.opts.behaviour === 'combat' && !aarActive && this.defendFor <= 0 && this.supportingMissileId === null && !this.resourceReason && !this.recovery.active && (groundOrder || (this.orders.kind === 'engage' && !t && world.ground.targets.length > 0 && self.ac.stores.stations.some((s) => !!s.bomb)))) {
      const gSpeed = this.updateGroundStrike(self, world, dt);
      if (gSpeed !== null) { speed = gSpeed; groundSteering = true; }
      else if (followingOrder && this.leaderCue) speed = this.followLeader(self, this.leaderCue);
      else {
        const R = this.opts.orbitRadius_m ?? 6000;
        const dn = p.x - this.opts.home[0], de = p.y - this.opts.home[1];
        const r = Math.hypot(dn, de) || 1;
        const bearing = Math.atan2(de, dn);
        const hdg = bearing + Math.PI / 2 + clamp((r - R) / R, -1, 1) * 0.9;
        const el = clamp((this.opts.altitude_m - o.alt) / 2500, -0.25, 0.25);
        this.aim.set(Math.cos(hdg) * Math.cos(el), Math.sin(hdg) * Math.cos(el), -Math.sin(el));
      }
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
    if (!groundSteering) {
      this.groundTarget = null;
      if (this.a2gBayId) { self.ac.stores.setBay(this.a2gBayId, false); this.a2gBayId = null; }
      if (this.orders.kind !== 'buddyLase' && !world.ground.bombs.some((b) => b.owner === self && b.data.guidance?.type === 'laser')) {
        world.ground.clearDesignation(self.id);
      }
    }
    if (!aarActive && this.combatState === 'disengage' && this.resourceReason && this.resourceReason !== 'WEAPONS EMPTY') {
      const dn = this.opts.home[0] - p.x, de = this.opts.home[1] - p.y;
      if (Math.hypot(dn, de) > 1500) this.aim.set(dn, de, -this.opts.altitude_m - p.z).normalize();
      speed = this.opts.speed_ms;
    }
    if (!aarActive && this.combatState === 'caution' && this.supportingMissileId === null) {
      // A visible game response to sustained lock pressure, before a missile has been observed.
      const d = this.lockDirection;
      this.tmp.set(-d.y, d.x, 0).normalize();
      if (this.tmp.dot(this.vel) < 0) this.tmp.scale(-1);
      this.aim.scale(0.6).addScaled(this.tmp, 0.4).normalize();
    }
    // Auto-jettison empty external drop tanks when maneuvering in combat or defending
    if (this.opts.behaviour === 'combat' && ac.wow === 0 && (this.defendFor > 0 || (t && Vec3.sub(t.curr.pos, p, this.rel).lengthSq() < 22000 * 22000))) {
      const hasTanks = ac.stores.jettisonableExternalStores('tanks').length > 0;
      const internalFuel = Math.max(0, ac.massModel.fuelMass - ac.massModel.externalFuel);
      const internalCap = Math.max(1, ac.massModel.fuelCapacity - ac.massModel.tanks.filter((tk) => tk.external).reduce((s, tk) => s + tk.capacity, 0));
      if (hasTanks && (ac.massModel.externalFuel <= 5 || (this.defendFor > 0 && internalFuel / internalCap > 0.45))) {
        self.weapons.jettisonExternal('tanks', world);
      }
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
    const hasTvc = ac.data.propulsion.engines.some((eng) => !!eng.tvc);
    const hasGun = (ac.stores.gun?.rounds ?? 0) > 0;
    const maxThrustN = ac.data.propulsion.engines.reduce((sum, eng) => sum + (eng.thrust.model === 'lapse' ? eng.thrust.sls.max_N : 145000), 0);
    const twr = maxThrustN / Math.max(ac.massModel.mass * 9.81, 1);
    const bfmTrack = !aarActive && !groundSteering && t && this.opts.behaviour === 'combat' && this.defendFor <= 0 && !this.recovery.active && ['intercept', 'reengage', 'search', 'support'].includes(this.combatState) ? self.sensors.track(t.id) : null;
    const bfm = bfmTrack && bfmTrack.state === 'tracking' && bfmTrack.quality >= 0.3
      ? this.bfm.update({ time: world.time, position: p, velocity: this.vel, target: { id: t!.id, position: self.sensors.observationPosition(bfmTrack), velocity: bfmTrack.velocity }, skill: this.skillLevel, hasTvc, hasGun, twr, agl: o.agl })
      : (this.bfm.reset(), null);
    this.bfmPhase = bfm?.phase ?? 'none';
    if (bfm) {
      this.aim.copy(bfm.aim); speed = bfm.speed; this.decisionReason = bfm.reason; speedbrake = bfm.speedbrake;
      if (bfm.throttle === 'max') afterburner = true;
    }
    const closeAllowed = !aarActive && !groundSteering && !bfm && this.opts.behaviour === 'combat' && this.orders.permitsNewAttack && !this.resourceReason && !this.recovery.active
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
    if (this.opts.behaviour === 'combat' && !aarActive && this.defendFor <= 0 && !bfm && this.orders.kind !== 'sead') {
      this.avoidSamZones(self, p);
    }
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
    const tvcSnap = !!(bfm?.alphaLimiterOff && ac.fcs.canSwitchLimiterOff && o.agl > 800);
    c.pitchByInstructor = !tvcSnap;
    c.throttle = lever;
    c.gearDown = false;
    c.alphaLimiter = !tvcSnap;
    // too fast close behind the target: speedbrake
    c.speedbrake = (t || aarActive) && (e < -60 || speedbrake) ? 1 : 0;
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
    if (this.aarTankerId !== null) { this.orders.report('REFUELLING', this.decisionReason); return; }
    if (this.combatState === 'disengage') { this.orders.report('RETURNING', this.decisionReason); return; }
    if (this.supportingMissileId !== null) {
      this.orders.report('SUPPORTING', this.target ? `${this.resourceReason || 'EXISTING SHOT'} · FINISHING SUPPORT` : 'REACQUIRING EXISTING SHOT'); return;
    }
    if (this.orders.kind === 'buddyLase') {
      this.orders.report(this.groundTarget ? 'LASING' : 'WAITING', this.decisionReason); return;
    }
    if (this.orders.kind === 'sead') {
      this.orders.report(this.groundTarget ? 'SEAD' : 'WAITING', this.decisionReason); return;
    }
    if (this.orders.kind === 'attackGround') {
      this.orders.report(this.groundTarget ? 'STRIKING' : 'WAITING', this.decisionReason); return;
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
    const activeStatus = this.groundTarget ? 'STRIKING' : this.target ? 'ATTACKING' : leaderMissing ? 'WAITING' : 'READY';
    this.orders.report(activeStatus, `${this.decisionReason}${leaderMissing ? ' · LEADER CONTACT LOST' : ''}`);
  }

  private isStealthAirframe(self: AircraftEntity): boolean {
    return (self.ac.data.signature?.rcs_m2.front ?? 5) < 0.2;
  }

  private hasTargetingPod(self: AircraftEntity): boolean {
    return self.ac.data.avionics?.targetingPod === 'internal' || self.ac.stores.hasExternalTgp();
  }

  /** Resolve best available track for `targetId`: own sensor observation first, else cooperative datalink / AWACS track. */
  private resolveTrack(self: AircraftEntity, targetId: number): {
    target: AircraftEntity;
    targetId: number;
    position: Vec3;
    velocity: Vec3;
    range: number;
    own: Track | null;
    dl: DatalinkTrack | null;
  } | null {
    const own = self.sensors.track(targetId);
    if (own && own.quality > 0.15) {
      const position = self.sensors.observationPosition(own);
      return { target: own.target, targetId: own.targetId, position, velocity: own.velocity, range: own.range, own, dl: null };
    }
    if (self.sensors.config.datalink) {
      const dl = self.sensors.cooperativeTracks.find((d) => d.targetId === targetId && d.identity.affiliation === 'hostile' && d.quality > 0.15 && d.target.alive);
      if (dl) {
        const age = Math.max(0, self.sensors.time - dl.time);
        const position = dl.position.clone().addScaled(dl.velocity, age);
        const range = position.clone().sub(self.curr.pos).length();
        return { target: dl.target, targetId: dl.targetId, position, velocity: dl.velocity, range, own: null, dl };
      }
    }
    return null;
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
  private friendlyInShotPath(self: AircraftEntity, targetId: number, targetPosition: Vec3): boolean {
    const line = targetPosition.clone().sub(self.curr.pos), range = line.length();
    if (range <= 1) return true;
    line.scale(1 / range);
    const positions = self.sensors.tracks.filter((t) => t.targetId !== targetId && t.identity.affiliation === 'friendly').map((t) => self.sensors.observationPosition(t));
    positions.push(...self.sensors.teammates.filter((t) => self.sensors.time - t.time <= 3).map((t) => t.position.clone().addScaled(t.velocity, Math.max(0, self.sensors.time - t.time))));
    return positions.some((position) => {
      const rel = position.sub(self.curr.pos), along = rel.dot(line);
      return along > 0 && along < range && rel.addScaled(line, -along).length() < AiPilot.TRAFFIC_M;
    });
  }

  /** Keep an observed, identified assignment instead of changing targets on every nearest-range crossing. */
  private chooseTarget(self: AircraftEntity, world: Battlespace): AircraftEntity | null {
    const ownTracks = self.sensors.tracks.filter((t) => t.identity.affiliation === 'hostile' && t.quality > 0.15);
    const seenIds = new Set(ownTracks.map((t) => t.targetId));
    const candidates: { target: AircraftEntity; targetId: number; position: Vec3; range: number; own: Track | null }[] = ownTracks.map((t) => ({
      target: t.target, targetId: t.targetId, position: self.sensors.observationPosition(t), range: t.range, own: t,
    }));
    // Cooperative AWACS / teammate datalink picture supplements own sensors when datalink is fitted
    if (self.sensors.config.datalink) {
      for (const dl of self.sensors.cooperativeTracks) {
        if (seenIds.has(dl.targetId) || dl.identity.affiliation !== 'hostile' || dl.quality <= 0.15 || !dl.target.alive) continue;
        const age = Math.max(0, self.sensors.time - dl.time);
        const position = dl.position.clone().addScaled(dl.velocity, age);
        candidates.push({ target: dl.target, targetId: dl.targetId, position, range: position.clone().sub(self.curr.pos).length(), own: null });
        seenIds.add(dl.targetId);
      }
    }
    candidates.sort((a, b) => a.range - b.range || a.targetId - b.targetId);
    const tasks = world.missiles.filter((m) => m.owner === self && !m.dead && m.designatedId !== null && this.needsSupport(m));
    const task = tasks.find((m) => m.id === this.supportingMissileId) ?? tasks.find((m) => candidates.some((t) => t.targetId === m.designatedId)) ?? tasks[0] ?? null;
    this.supportingMissileId = task?.id ?? null;
    const assigned = task ? candidates.find((t) => t.targetId === task.designatedId) : undefined;
    if (task && !assigned) return null;
    if (assigned) return assigned.target;
    if (!this.orders.permitsNewAttack) return null;
    if (this.orders.kind === 'attackGround' || this.orders.kind === 'sead' || this.orders.kind === 'buddyLase') return null;
    if (this.orders.kind === 'attack') return candidates.find((t) => t.targetId === this.orders.targetId)?.target ?? null;
    if (this.orders.kind === 'engage' && this.opts.assignedMissionTargetId !== undefined) {
      const mission = candidates.find((t) => t.targetId === this.opts.assignedMissionTargetId);
      if (mission) return mission.target;
    }
    let available = candidates;
    if (this.orders.kind === 'cover') {
      if (!this.leaderCue) return null;
      available = candidates.filter((t) => t.position.clone().sub(this.leaderCue!.position).length() <= 20000);
    }
    const loads = this.allocationLoads(self, world), load = (t: { targetId: number }) => loads.get(t.targetId) ?? 0;
    const distance = (t: { position: Vec3; range: number }) => this.orders.kind === 'cover' && this.leaderCue ? t.position.clone().sub(this.leaderCue.position).length() : t.range;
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
    // out of missiles and rounds: it disengages, also once the opponent is out of sight (unless tasked with A-G / Buddy Lase)
    const hasA2gTask = this.orders.kind === 'attackGround' || this.orders.kind === 'sead' || this.orders.kind === 'buddyLase'
      || (self.ac.stores.stations.some((s) => !!s.bomb) && world.ground.targets.some((gt) => !gt.destroyed && gt.team !== self.team));
    const unarmed = !self.ac.stores.stations.some((s) => s.weapon) && !(self.ac.stores.gun?.rounds ?? 0) && !hasA2gTask;
    const fuel = self.ac.massModel.fuelMass / Math.max(1, self.ac.massModel.fuelCapacity);
    const damaged = self.ac.damage.severity === 'critical' || self.ac.damage.severity === 'severe' || self.ac.damage.destroyed;
    const baseLowFuel = this.recovery.configured ? this.recovery.lowFuelThreshold : 0.2;
    const homeDistKm = Math.hypot(this.opts.home[0] - self.curr.pos.x, this.opts.home[1] - self.curr.pos.y) / 1000;
    const lowFuel = Math.min(0.45, baseLowFuel + Math.max(0, homeDistKm - 35) * 0.0022);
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
      const obs = target ? this.resolveTrack(self, target.id) : null;
      if (obs) this.retreatDirection.copy(self.curr.pos).sub(obs.position);
      else if (this.lockDirection.lengthSq() > 0) this.retreatDirection.copy(this.lockDirection).scale(-1);
      else this.retreatDirection.copy(this.vel);
      this.retreatDirection.z = 0; this.retreatDirection.normalize(); this.retreatDirection.z = -0.08; this.retreatDirection.normalize();
    }
    self.defense.jammerRequested = this.defendFor > 0 || caution;
    const supporting = this.combatState === 'support' || this.combatState === 'caution' && this.supportingMissileId !== null;
    const engaging = (this.combatState === 'intercept' || this.combatState === 'support') && this.orders.permitsNewAttack && !this.resourceReason && !this.recovery.active;
    if (self.weapons.pending && (!engaging || self.weapons.pending.designatedId !== target?.id)) self.weapons.cancel('ATTACK CANCELLED');

    // 5th-generation stealth EMCON: stay radar-silent when cooperative datalink / AWACS / passive IRST holds the target beyond 28 km
    const obs = target ? this.resolveTrack(self, target.id) : null;
    const needsSarh = this.supportingMissileId !== null && world.missiles.some((m) => m.id === this.supportingMissileId && m.data.seekerType === 'sarh');
    if (this.skillLevel >= 1 && this.isStealthAirframe(self)) {
      const passiveLinkCue = !needsSarh && (
        (obs !== null && obs.range > 28000 && (obs.dl !== null || !!obs.own?.irst || self.sensors.cooperativeTracks.some((d) => d.targetId === obs.targetId)))
        || (!target && self.sensors.cooperativeTracks.some((d) => d.identity.affiliation === 'hostile' && d.quality > 0.15))
      );
      if (passiveLinkCue && this.defendFor <= 0) {
        this.emconSilent = true;
        if (self.sensors.radarOn) self.sensors.setRadar(false);
      } else {
        this.emconSilent = false;
        if (!self.sensors.radarOn) self.sensors.setRadar(true);
      }
    } else {
      this.emconSilent = false;
    }

    if (!target || !obs) { if (!target) self.sensors.lock = null; return; }
    // MAR Pump / Skate: once our active ARH missile goes pitbull inside 24 km, skate cold briefly
    if (this.skillLevel >= 1 && obs.range < 24000 && this.supportingMissileId === null && world.time >= this.marPumpUntil) {
      const pitbull = world.missiles.find((m) => m.owner === self && !m.dead && m.data.seekerType === 'arh'
        && m.designatedId === target.id && m.active && !m.supporting && m.id !== this.lastPumpMissileId);
      if (pitbull) {
        this.lastPumpMissileId = pitbull.id;
        this.marPumpUntil = world.time + 7;
      }
    }
    if (!engaging && !supporting) return;
    self.sensors.selectedId = target.id;
    const ownTrack = obs.own;
    const weapons = self.ac.stores.stations.flatMap((s) => s.weapon ? [s.weapon] : []);
    const loalIr = weapons.find((w) => w.seekerType === 'ir' && missileProfile(w).modes.includes('loal'));
    const bvr = weapons.find((w) => w.seekerType === 'arh') ?? weapons.find((w) => w.seekerType === 'sarh');
    const useLoalIr = !!loalIr && obs.range >= 5000 && obs.range < 11000 && (!bvr || (obs.range < 8500 && !ownTrack?.radar && !!ownTrack?.irst));
    const weapon = (obs.range < 5000 ? weapons.find((w) => w.seekerType === 'ir') : null) ?? (useLoalIr ? loalIr : null) ?? bvr ?? weapons[0];
    const hasDatalinkCue = obs.dl !== null || (this.emconSilent && self.sensors.cooperativeTracks.some((d) => d.targetId === target.id));
    const jammerBearing = !ownTrack?.radar ? self.sensors.bearingContact(target.id, 'jammer') : undefined;
    if (weapon) {
      self.weapons.select(weapon.id);
      const modes = self.weapons.launchModes;
      let wantMode: 'normal' | 'loal' | 'datalink' | 'hoj' = 'normal';
      if (hasDatalinkCue && modes.includes('datalink')) wantMode = 'datalink';
      else if (jammerBearing && modes.includes('hoj')) wantMode = 'hoj';
      else if (useLoalIr && weapon === loalIr && modes.includes('loal')) wantMode = 'loal';
      else if (hasDatalinkCue && modes.includes('loal')) wantMode = 'loal';
      if (self.weapons.launchMode !== wantMode && !self.weapons.pending) self.weapons.setLaunchMode(wantMode);
      if (wantMode === 'datalink') self.sensors.source = 'datalink';
      else if (wantMode === 'hoj') self.sensors.source = 'emitter';
      else self.sensors.source = ownTrack?.radar ? 'radar' : ownTrack?.irst ? 'irst' : hasDatalinkCue ? 'datalink' : 'radar';
      // requestLock toggles (a lock on another aircraft is dropped first, then the target requested next step); called
      // while a request is pending it would cancel it again, every physics step
      if (weapon.seekerType === 'sarh' && ownTrack?.radar && self.sensors.lock !== target && !self.sensors.lockPending) self.sensors.requestLock();
      if (weapon.seekerType === 'arh' && !self.sensors.lock && wantMode === 'normal') self.sensors.mode = 'tws';
      if (weapon.seekerType === 'ir' && self.sensors.hmdAvailable) {
        self.sensors.hmdOn = true;
        self.sensors.lookDirection.copy(obs.position).sub(self.curr.pos).normalize();
      }
    }
    const friendlyObstruction = this.friendlyInShotPath(self, target.id, obs.position);
    if (friendlyObstruction && engaging) this.decisionReason = 'FRIENDLY IN FIRE PATH';
    // Gunless discipline: only pull trigger when cannon rounds exist; no head-on snapshots (closure above ~300 m/s)
    const hasGun = (self.ac.stores.gun?.rounds ?? 0) > 0;
    if (hasGun && engaging && !friendlyObstruction && ownTrack && ownTrack.range < 1000 && ownTrack.closure < 300 && ownTrack.state === 'tracking') {
      const nose = self.curr.quat.rotate(new Vec3(1, 0, 0));
      const direction = self.gun.leadValid ? self.gun.leadDirection : obs.position.clone().sub(self.curr.pos).normalize();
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
    const identified = solution.target && solution.target.team !== self.team && (
      self.sensors.track(solution.target.id)?.identity.affiliation === 'hostile'
      || self.sensors.cooperativeTracks.some((d) => d.targetId === solution.target!.id && d.identity.affiliation === 'hostile')
    );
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
   * not a fabricated countdown. When a non-MAWS aircraft hears a radar missile with an RWR signal-strength range
   * estimate, it infers a standoff drag/beam phase instead of breaking immediately at 35 km; against SARH CW
   * illumination it beams perpendicular to the illuminating shooter to break Doppler lock.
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
    const rwrList = self.sensors?.rwr ?? [];
    let effectiveTgo = urgent.estimatedTime;
    if (effectiveTgo === null && urgent.kind === 'radar' && rwrList.length > 0) {
      // Only infer standoff drag/beam timing from RWR signal-strength range for CW SARH illuminators (which paint
      // immediately at launch) or long-range radar/SAM emitters (>= 18 km); close-in ARH pitbulls stay urgent breaks.
      let bestDot = 0.45;
      let estRange = NaN;
      for (const r of rwrList) {
        if (r.state !== 'fresh' || r.estRange_m === undefined || !Number.isFinite(r.estRange_m)) continue;
        if (r.level !== 'illumination' && r.estRange_m < 18000) continue;
        const dot = r.direction.dot(urgent.direction);
        if (dot > bestDot) { bestDot = dot; estRange = r.estRange_m; }
      }
      if (!Number.isFinite(estRange)) {
        const cwRanged = rwrList.find((r) => r.state === 'fresh' && r.level === 'illumination' && r.estRange_m !== undefined && Number.isFinite(r.estRange_m));
        if (cwRanged) estRange = cwRanged.estRange_m!;
      }
      if (Number.isFinite(estRange)) {
        effectiveTgo = clamp(estRange / 900, 1.5, 45);
      }
    }
    const breakAt = COMBAT.ai.breakTimeToGo_s + this.timingError(self.id, urgent.id) * this.skill.breakTiming_s;
    const breaking = e.phase === 'break' && e.missile === urgent.id && this.defendFor > 0;
    // far off, drag it (a regular or an ace): cold until it is ~12 s out, then the beam, then the break
    const dragging = this.skillLevel >= 1 && effectiveTgo !== null && effectiveTgo > 12 + this.timingError(self.id + 5, urgent.id) * 2;
    e.phase = breaking || effectiveTgo === null || effectiveTgo <= breakAt ? 'break' : dragging ? 'drag' : 'beam';
    e.missile = urgent.id;
    e.direction.copy(urgent.direction);
    // Counter-SARH: while beaming a radar threat, notch perpendicular to the CW illuminating radar
    if (e.phase === 'beam' && urgent.kind === 'radar') {
      const cw = rwrList.find((r) => r.state === 'fresh' && r.level === 'illumination');
      if (cw) e.direction.copy(cw.direction);
    }
    e.radar = self.defense.threats.filter((t) => t.state === 'fresh').every((t) => t.kind === 'radar');
    this.defendFor = 1;
  }

  /** Autonomous or ordered Air-to-Ground strike, SEAD, Anti-Ship, and Wingman Buddy Lasing. */
  private updateGroundStrike(self: AircraftEntity, world: Battlespace, dt: number): number | null {
    this.a2gCooldown = Math.max(0, this.a2gCooldown - dt);
    const ground = world.ground;
    const hostiles = ground.targets.filter((gt) => !gt.destroyed && gt.team !== self.team);
    if (!hostiles.length) {
      this.groundTarget = null;
      this.decisionReason = this.orders.kind === 'sead' ? 'NO HOSTILE RADARS' : 'NO GROUND TARGETS';
      return null;
    }
    const order = this.orders.kind;
    const designated = this.orders.targetId !== null ? hostiles.find((gt) => gt.id === this.orders.targetId) ?? null : null;
    const dist = (gt: GroundTarget) => Math.hypot(gt.pos.x - self.curr.pos.x, gt.pos.y - self.curr.pos.y);

    // ---- Wingman Buddy Lasing ----
    if (order === 'buddyLase') {
      if (!this.hasTargetingPod(self)) {
        this.groundTarget = null;
        this.decisionReason = 'NO TARGETING POD FOR BUDDY LASE';
        return null;
      }
      const target = designated ?? hostiles.slice().sort((a, b) => dist(a) - dist(b))[0];
      this.groundTarget = target;
      const dn = self.curr.pos.x - target.pos.x, de = self.curr.pos.y - target.pos.y;
      const r = Math.hypot(dn, de) || 1;
      const orbitR = 11000;
      const bearing = Math.atan2(de, dn);
      const hdg = bearing + Math.PI / 2 + clamp((r - orbitR) / orbitR, -1, 1) * 0.85;
      const targetAlt = Math.max(4800, this.opts.altitude_m);
      const el = clamp((targetAlt - self.ac.obs.alt) / 2200, -0.22, 0.22);
      this.aim.set(Math.cos(hdg) * Math.cos(el), Math.sin(hdg) * Math.cos(el), -Math.sin(el)).normalize();
      if (r <= 28000) {
        ground.setDesignation(self, target.pos);
        this.decisionReason = `BUDDY LASING · ${target.name}`;
      } else {
        ground.clearDesignation(self.id);
        this.decisionReason = `CLOSING TO LASE · ${target.name}`;
      }
      return Math.max(210, this.opts.speed_ms);
    }

    // ---- Select Ground/Naval Target & Best A-G Store ----
    const bombStations = self.ac.stores.stations.filter((s) => !!s.bomb);
    if (!bombStations.length) {
      this.groundTarget = null;
      this.decisionReason = 'NO A/G ORDNANCE';
      return null;
    }
    const pickStore = (gt: GroundTarget) => {
      const score = (gType: string | undefined): number => {
        if (order === 'sead' || isRadar(gt)) {
          if (gType === 'arm') return 100;
          if (isShip(gt) && gType === 'antiship') return 95;
          if (gType === 'cruise') return 80;
          if (gType === 'tri-mode' || gType === 'gps') return 70;
          if (gType === 'laser' || gType === 'tv') return 55;
          return 20;
        }
        if (isShip(gt)) {
          if (gType === 'antiship') return 100;
          if (gType === 'cruise') return 90;
          if (gType === 'tri-mode' || gType === 'gps') return 65;
          if (gType === 'laser' || gType === 'tv') return 55;
          return 20;
        }
        if (gType === 'tri-mode' || gType === 'tv') return 90;
        if (gType === 'laser' && this.hasTargetingPod(self)) return 85;
        if (gType === 'gps' || gType === 'cruise') return 80;
        if (gType === 'laser') return 60;
        if (gType === 'arm') return 10;
        return 40;
      };
      return bombStations.slice().sort((a, b) => score(b.bomb?.guidance?.type) - score(a.bomb?.guidance?.type))[0];
    };

    let target: GroundTarget | null;
    if (order === 'sead') {
      const radars = hostiles.filter((gt) => isRadar(gt));
      const emittingRadars = radars.filter((gt) => ground.emitting(gt));
      target = (designated && isRadar(designated) ? designated : null)
        ?? emittingRadars.sort((a, b) => dist(a) - dist(b))[0]
        ?? radars.sort((a, b) => dist(a) - dist(b))[0]
        ?? null;
    } else if (designated) {
      target = designated;
    } else {
      const hasAntiShip = bombStations.some((s) => s.bomb?.guidance?.type === 'antiship');
      const hasArm = bombStations.some((s) => s.bomb?.guidance?.type === 'arm');
      const ships = hasAntiShip ? hostiles.filter((gt) => isShip(gt)) : [];
      const radars = hasArm ? hostiles.filter((gt) => isRadar(gt)) : [];
      const pool = ships.length ? ships : radars.length ? radars : hostiles;
      target = pool.sort((a, b) => dist(a) - dist(b))[0] ?? null;
    }
    if (!target) {
      this.groundTarget = null;
      this.decisionReason = order === 'sead' ? 'NO HOSTILE RADARS' : 'NO GROUND TARGETS';
      return null;
    }
    this.groundTarget = target;
    const station = pickStore(target);
    const bomb = station.bomb!;
    const g = bomb.guidance;

    // Maintain laser spot for own in-flight LGBs
    const activeLgb = ground.bombs.some((b) => b.owner === self && b.data.guidance?.type === 'laser');
    if (activeLgb && this.hasTargetingPod(self)) ground.setDesignation(self, target.pos);

    const rel = Vec3.sub(target.pos, self.curr.pos, this.tmp);
    const horiz = Math.hypot(rel.x, rel.y) || 1;
    const attackAlt = g?.type === 'arm' || g?.type === 'cruise' || g?.type === 'antiship'
      ? Math.max(4500, this.opts.altitude_m)
      : g ? Math.max(3200, this.opts.altitude_m) : 1800;

    // Offset / egress turn briefly after dropping ordnance
    if (this.a2gCooldown > 0) {
      const side = self.id % 2 === 0 ? 1 : -1;
      const brg = Math.atan2(rel.y, rel.x) + side * 65 * DEG;
      const el = clamp((attackAlt - self.ac.obs.alt) / 2000, -0.2, 0.2);
      this.aim.set(Math.cos(brg) * Math.cos(el), Math.sin(brg) * Math.cos(el), -Math.sin(el)).normalize();
      this.decisionReason = activeLgb ? `LASING LGB · ${target.name}` : `EGRESSING · ${target.name}`;
      return Math.max(230, this.opts.speed_ms);
    }

    // Steer toward attack run
    const el = clamp((attackAlt - self.ac.obs.alt) / 2400, -0.22, 0.22);
    const hdg = Math.atan2(rel.y, rel.x);
    this.aim.set(Math.cos(hdg) * Math.cos(el), Math.sin(hdg) * Math.cos(el), -Math.sin(el)).normalize();
    const nose = self.curr.quat.rotate(new Vec3(1, 0, 0));
    const aligned = (nose.x * (rel.x / horiz) + nose.y * (rel.y / horiz)) > Math.cos(25 * DEG);

    if (g) {
      const lar = ground.predictLar(self, target.pos, station.id);
      if (station.bay && lar && lar.range_m <= lar.rMax_m * 1.15) {
        self.ac.stores.setBay(station.bay, true);
        this.a2gBayId = station.bay;
      }
      this.decisionReason = order === 'sead' ? `SEAD RUN · ${target.name}` : isShip(target) ? `ANTI-SHIP RUN · ${target.name}` : `STRIKE RUN · ${target.name}`;
      if (lar?.inLar && aligned) {
        if (g.type === 'laser' && this.hasTargetingPod(self)) ground.setDesignation(self, target.pos);
        const harmMode = g.type === 'arm' ? (ground.emitting(target) ? 'too' : 'pb') : undefined;
        const res = ground.release(self, station.id, bomb.id, target, harmMode ? { harmMode } : undefined);
        if (res.ok) {
          this.a2gCooldown = g.type === 'laser' ? 12 : 5;
          if (this.a2gBayId) { self.ac.stores.setBay(this.a2gBayId, false); this.a2gBayId = null; }
          this.decisionReason = `${bomb.name} AWAY · ${target.name}`;
        }
      }
    } else {
      const ccrp = ground.predictCcrp(self, target.pos, station.id);
      this.decisionReason = `CCRP RUN · ${target.name}`;
      if (ccrp?.inAutoWindow) {
        const res = ground.release(self, station.id, bomb.id, target);
        if (res.ok) {
          this.a2gCooldown = 5;
          this.decisionReason = `${bomb.name} AWAY · ${target.name}`;
        }
      }
    }
    return Math.max(220, this.opts.speed_ms);
  }

  /** Autonomous Air-to-Air Refuelling (AAR) join on an alive friendly tanker when fuel reaches Bingo. */
  private updateAar(self: AircraftEntity, world: Battlespace): boolean {
    const fit = self.ac.data.avionics?.refuelling;
    if (!fit || fit.type === 'none') { this.aarTankerId = null; return false; }
    const fuel = self.ac.massModel.fuelMass / Math.max(1, self.ac.massModel.fuelCapacity);
    const damaged = self.ac.damage.severity === 'critical' || self.ac.damage.severity === 'severe' || self.ac.damage.destroyed;
    if (damaged || fuel <= 0.04) { this.aarTankerId = null; return false; }

    let tanker: Tanker | null = null;
    if (this.aarTankerId !== null) {
      tanker = world.tankers.find((tk) => tk.id === this.aarTankerId && tk.alive && tk.team === self.team) ?? null;
      if (!tanker || fuel >= 0.85) { this.aarTankerId = null; return false; }
    } else {
      const baseLowFuel = this.recovery.configured ? this.recovery.lowFuelThreshold : 0.2;
      const homeDistKm = Math.hypot(this.opts.home[0] - self.curr.pos.x, this.opts.home[1] - self.curr.pos.y) / 1000;
      const bingo = Math.min(0.45, baseLowFuel + Math.max(0, homeDistKm - 35) * 0.0022);
      if (fuel > bingo) return false;
      let bestDist = 75000;
      for (const tk of world.tankers) {
        if (!tk.alive || tk.team !== self.team) continue;
        const d = Vec3.sub(tk.pos, self.curr.pos, this.tmp).length();
        if (d < bestDist) { bestDist = d; tanker = tk; }
      }
      if (!tanker) return false;
      this.aarTankerId = tanker.id;
    }

    self.weapons.cancel('AERIAL REFUELLING');
    self.gun.stop();
    const point: RefuelPoint = fit.type === 'boom' ? 'boom' : (self.id % 2 === 0 ? 'left' : 'right');
    const contactLocal = Tanker.contactPoint(point, new Vec3());
    const probeOffset = Vec3.sub(Vec3.from(fit.pos_m), self.ac.massModel.cg);
    const contactWorld = tanker.toWorld(contactLocal, new Vec3()).sub(tanker.quat.rotate(probeOffset));
    const toContact = Vec3.sub(contactWorld, self.curr.pos);
    const dist = toContact.length();
    const tFwd = tanker.vel.clone().normalize();
    // Approach astern first when > 220 m away, then fly smoothly into the boom/drogue envelope
    if (dist > 220) {
      const preContact = contactWorld.clone().addScaled(tFwd, -150);
      preContact.z += 12;
      this.aim.copy(preContact).sub(self.curr.pos).normalize();
      this.speedWanted = clamp(tanker.speed + Math.min(45, dist * 0.025), 160, 260);
      this.decisionReason = `JOINING ${tanker.name.toUpperCase()} FOR AAR`;
    } else {
      const along = toContact.dot(tFwd);
      const lateral = toContact.clone().addScaled(tFwd, -along);
      this.aim.copy(tanker.vel).addScaled(lateral, 0.35).normalize();
      this.speedWanted = clamp(tanker.speed + clamp(along * 0.08, -8, 10), 150, 240);
      const link = tanker.links.get(self.id);
      this.decisionReason = link?.state === 'contact' ? 'AAR CONTACT · TAKING FUEL' : 'AAR PRE-CONTACT · CLOSING';
    }
    return true;
  }

  /** Gently route tangentially around known hostile SAM threat rings during transit/patrol. */
  private avoidSamZones(self: AircraftEntity, p: Vec3): void {
    const rwrList = self.sensors?.rwr ?? [];
    for (const r of rwrList) {
      if (r.state !== 'fresh' || !(r.from instanceof SamSite)) continue;
      const site = r.from;
      const threatRadius = site.system.maxRange_m;
      if (threatRadius <= 0) continue;
      const rel = Vec3.sub(site.curr.pos, p, this.samAvoid);
      const dist = Math.hypot(rel.x, rel.y);
      if (dist > threatRadius * 1.15 || dist < 100) continue;
      const dirN = rel.x / dist, dirE = rel.y / dist;
      const closingIntoRing = this.aim.x * dirN + this.aim.y * dirE;
      if (closingIntoRing <= 0.25) continue;
      // Steer tangentially around the SAM engagement ring on whichever side aligns with current velocity
      const tangN = -dirE, tangE = dirN;
      const sign = tangN * this.vel.x + tangE * this.vel.y >= 0 ? 1 : -1;
      const weight = clamp(1 - dist / (threatRadius * 1.15), 0.2, 0.75);
      this.aim.x = this.aim.x * (1 - weight) + tangN * sign * weight;
      this.aim.y = this.aim.y * (1 - weight) + tangE * sign * weight;
      this.aim.normalize();
      return;
    }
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
