/**
 * AI pilot (bots): decides where to point the jet and how fast to fly, and flies it with the same Mouse-Aim
 * instructor and FCS the player uses — so a bot can only do what its aircraft can do.
 *
 * Behaviours:
 *  - `patrol`: an orbit about its home point at its altitude and cruise speed;
 *  - `chase`: the nearest hostile — lead pursuit, closing fast from afar, matching speed and easing to lag pursuit
 *    when close and overtaking (so it does not fly past).
 * Always: terrain avoidance (it never aims below a climb that clears the ground within a few seconds).
 * Skill (rookie / regular / ace) sets reaction time, missile-break timing, shot pacing and range, and gun discipline.
 */
import type { Aircraft } from '../sim/Aircraft';
import type { AircraftController, AircraftEntity, Battlespace } from '../sim/combat/Battlespace';
import type { ThreatContact } from '../sim/combat/Defense';
import { neutralCommand, type PilotCommand } from '../sim/control';
import { Vec3 } from '../sim/math/vec3';
import { DEG, clamp } from '../sim/units';
import { Instructor } from './Instructor';
import { COMBAT } from '../sim/combat/tuning';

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
}

export class AiPilot implements AircraftController {
  readonly instructor = new Instructor();
  /** the direction it aims (NED unit vector) and the speed it wants, for the debug view */
  readonly aim = new Vec3(1, 0, 0);
  speedWanted = 0;
  target: AircraftEntity | null = null;
  combatState: 'search' | 'intercept' | 'support' | 'defend' | 'disengage' = 'search';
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
  /**
   * The missile being defended against: `beam` while there is time (turn it onto the beam and descend — a radar
   * seeker loses the target in the clutter and chaff blooms beside it), `break` when it is about to arrive (a max-g
   * turn across its path with a burst of countermeasures).
   */
  readonly evade = { phase: 'beam' as 'beam' | 'break', missile: -1, direction: new Vec3(), radar: false };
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
  }

  command(self: AircraftEntity, world: Battlespace, dt: number): PilotCommand {
    const ac = self.ac;
    const o = ac.obs;
    const p = self.curr.pos;
    self.curr.quat.rotate(self.curr.vel, this.vel); // NED velocity
    let speed = this.opts.speed_ms;
    this.target = null;
    if (this.opts.behaviour !== 'patrol' && this.opts.behaviour !== 'target') {
      let best: AircraftEntity | null = null,
        bestD = Infinity;
      const candidates = this.opts.behaviour === 'combat' ? self.sensors.tracks.filter((t) => t.target.team !== self.team).map((t) => t.target) : world.hostiles(self.team);
      for (const h of candidates) {
        const track = self.sensors.track(h.id);
        const d = this.opts.behaviour === 'combat' ? track!.range : Math.hypot(h.curr.pos.x - p.x, h.curr.pos.y - p.y, h.curr.pos.z - p.z);
        if (d < bestD) {
          bestD = d;
          best = h;
        }
      }
      this.target = best;
    }
    const t = this.target;
    if (this.opts.behaviour === 'combat') this.fight(self, world, dt);
    const memory = !t && this.opts.behaviour === 'combat' && this.lastSeen && this.lastSeen.target.alive && world.time - this.lastSeen.time < AiPilot.MEMORY_S ? this.lastSeen : null;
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
      if (this.combatState === 'support' && range > 10000) {
        const side = new Vec3(-this.aim.y, this.aim.x, 0).normalize(); this.aim.addScaled(side, self.id % 2 ? 0.35 : -0.35).normalize();
      }
      if (this.combatState === 'disengage') { this.aim.scale(-1); this.aim.z = -0.08; this.aim.normalize(); }
    } else if (memory && this.combatState === 'disengage') {
      // nothing left to fight with: keep running from where the opponent was last seen (turning back toward it, the
      // bot found it again, disengaged again, and so on for the rest of the fight)
      this.aim.copy(p).sub(memory.pos); this.aim.z = 0; this.aim.normalize(); this.aim.z = -0.08; this.aim.normalize();
      speed = Math.max(this.opts.speed_ms, 250);
    } else if (memory) {
      // lost sight (typically past the merge): turn toward where it was, dead-reckoned a few seconds, to find it again
      this.aim.copy(memory.pos).addScaled(memory.vel, Math.min(world.time - memory.time, 6)).sub(p).normalize();
      speed = Math.max(this.opts.speed_ms, 200);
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
    // throttle ceiling: no afterburner while breaking a missile that may be heat-seeking, full burner against radar
    let afterburner: boolean | null = null;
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
      } else this.tmp.z = o.agl > 2500 ? Math.sin(8 * DEG) : 0;
      this.aim.copy(this.tmp).normalize();
      speed = Math.max(speed, 250);
    }
    this.avoidTraffic(self, world, p);
    this.avoidTerrain(ac, p, this.aim);
    this.speedWanted = speed;
    const out = this.instructor.update(this.aim, ac, dt, true);
    // throttle: PI on airspeed; the afterburner only when far below the wanted speed
    const th = ac.data.propulsion.throttle;
    const e = speed - o.V;
    this.thrInt = clamp(this.thrInt + 0.02 * e * dt, 0.15, th.abDetent);
    const lever = afterburner === true ? th.max : clamp(this.thrInt + 0.03 * e, 0, e > 60 && afterburner === null ? th.max : th.abDetent);
    const c = this.cmd;
    c.pitch = out.pitch;
    c.roll = out.roll;
    c.yaw = out.yaw;
    c.pitchByInstructor = true;
    c.throttle = lever;
    c.gearDown = false;
    c.alphaLimiter = true;
    // too fast close behind the target: speedbrake
    c.speedbrake = t && e < -60 ? 1 : 0;
    return c;
  }

  /** Deliberate, paced shots through exactly the player's launch path; patrol/chase stay unarmed exercises. */
  private fight(self: AircraftEntity, world: Battlespace, dt: number): void {
    this.nextShot = Math.max(0, this.nextShot - dt);
    this.defendFor = Math.max(0, this.defendFor - dt);
    this.awarenessClock -= dt; this.decoyClock -= dt;
    if (this.awarenessClock <= 0) {
      this.awarenessClock = 0.2;
      this.assessThreats(self);
    }
    if (this.defendFor > 0 && this.decoyClock <= 0) {
      // the break: a countermeasure pair every dispenser cycle; on the beam, chaff now and then against a radar seeker
      if (this.evade.phase === 'break') { if (self.countermeasures.release(world, this.evade.radar ? 'chaff' : 'mixed')) this.decoyClock = COMBAT.countermeasures.cooldown_s; }
      else if (this.evade.radar && self.countermeasures.release(world, 'chaff')) this.decoyClock = this.skill.chaff_s;
      if (this.evade.radar && self.defense.towedAvailable && !self.defense.towed?.alive) self.defense.toggleTowed(world);
    }
    const target = this.target;
    self.gun.trigger = false;
    self.defense.jammerRequested = this.defendFor > 0;
    // out of missiles and rounds: it disengages, also once the opponent is out of sight
    const unarmed = !self.ac.stores.stations.some((s) => s.weapon) && !(self.ac.stores.gun?.rounds ?? 0);
    this.combatState = this.defendFor > 0 ? 'defend' : unarmed ? 'disengage' : target ? 'intercept' : 'search';
    if (!target) { self.sensors.lock = null; return; }
    const track = self.sensors.track(target.id);
    if (!track) return;
    self.sensors.selectedId = target.id;
    const weapons = self.ac.stores.stations.flatMap((s) => s.weapon ? [s.weapon] : []);
    const weapon = (track.range < 5000 ? weapons.find((w) => w.seekerType === 'ir') : null) ?? weapons.find((w) => w.seekerType === 'arh') ?? weapons.find((w) => w.seekerType === 'sarh') ?? weapons[0];
    if (weapon) {
      self.weapons.select(weapon.id);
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
    const supporting = world.missiles.some((m) => m.owner === self && !m.active && !m.linkReleased && m.guidance !== 'lost' && m.data.seekerType !== 'ir');
    if (this.defendFor <= 0 && supporting) this.combatState = 'support';
    if (!weapon && !(self.ac.stores.gun?.rounds ?? 0)) this.combatState = 'disengage';
    // no head-on snapshots (closure above ~300 m/s): a merge pass killed the player in a second, before any fight
    if (this.defendFor <= 0 && track.range < 1000 && track.closure < 300 && track.state === 'tracking') {
      const nose = self.curr.quat.rotate(new Vec3(1, 0, 0));
      const direction = self.gun.leadValid ? self.gun.leadDirection : self.sensors.observationPosition(track).sub(self.curr.pos).normalize();
      self.gun.trigger = nose.dot(direction) > Math.cos(this.skill.gunCone_deg * DEG);
    }
    if (self.weapons.pending || this.defendFor > 0 || world.missiles.some((m) => m.owner === self && m.target === target && m.guidance !== 'lost')) return;
    if (!self.weapons.seekerOn && weapon) self.weapons.toggleSeeker();
    const solution = self.weapons.solution(world);
    // where in the launch zone it shoots: 0 = waits for the no-escape range, 1 = fires at maximum range
    const inZone = solution.range <= solution.rNe + (solution.rMax - solution.rNe) * this.skill.shotZone;
    if (this.nextShot <= 0 && solution.ready && inZone && solution.target?.team !== self.team && self.weapons.request(world)) this.nextShot = this.skill.shotInterval_s;
  }

  /**
   * The most urgent reported missile and the defence phase for it. Time to go comes from range for a MAWS or visual
   * contact, from how long the warning has been on for an RWR one (an active seeker is typically ~7 s out). The
   * reaction delay and a per-missile error in the break timing come from the pilot's skill; once breaking it keeps
   * breaking until that missile is gone.
   */
  private assessThreats(self: AircraftEntity): void {
    let urgent: ThreatContact | null = null, tgo = Infinity;
    for (const t of self.defense.threats) {
      if (t.age < this.skill.reaction_s) continue;
      const time = Number.isFinite(t.range) ? t.range / Math.max(t.closing, 100) : Math.max(0.5, COMBAT.ai.rwrTimeToGo_s - t.age);
      if (time < tgo) { tgo = time; urgent = t; }
    }
    if (!urgent) return;
    const e = this.evade;
    const breakAt = COMBAT.ai.breakTimeToGo_s + this.timingError(self.id, urgent.id) * this.skill.breakTiming_s;
    const breaking = e.phase === 'break' && e.missile === urgent.id && this.defendFor > 0;
    e.phase = breaking || tgo <= breakAt ? 'break' : 'beam';
    e.missile = urgent.id; e.direction.copy(urgent.direction);
    e.radar = self.defense.threats.every((t) => t.source === 'rwr');
    this.defendFor = 1;
  }

  /** a repeatable error in −1…1 per (pilot, missile): the same encounter replays the same way */
  private timingError(self: number, missile: number): number {
    const x = Math.sin(self * 127.1 + missile * 311.7) * 43758.5453;
    return 2 * (x - Math.floor(x)) - 1;
  }

  /**
   * Collision avoidance over the attack and the defence: another jet whose closest approach comes within 150 m in the
   * next 4 s turns the bot away from where that jet will be (up or down when they meet head-on), the harder the closer
   * and sooner.
   */
  private avoidTraffic(self: AircraftEntity, world: Battlespace, p: Vec3): void {
    let urgency = 0;
    for (const e of world.aircraft) {
      if (e === self || e.ac.crashed) continue;
      const r = Vec3.sub(e.curr.pos, p, this.rel);
      if (r.lengthSq() > 2500 * 2500) continue;
      const w = e.curr.quat.rotate(e.curr.vel, this.relVel).sub(this.vel);
      const t = clamp(-r.dot(w) / Math.max(w.lengthSq(), 1), 0, 4);
      const vertical = r.z;
      const d = r.addScaled(w, t), miss = d.length();
      const u = clamp(2 * (1 - miss / AiPilot.TRAFFIC_M) * (1 - t / 4), 0, 1);
      if (u <= urgency) continue;
      urgency = u;
      if (miss > 10) this.away.copy(d).scale(-1 / miss);
      else this.away.set(0, 0, vertical > 5 || (Math.abs(vertical) <= 5 && self.id < e.id) ? -1 : 1);
    }
    if (urgency > 0) this.aim.scale(1 - urgency).addScaled(this.away, 3 * urgency).normalize();
  }
  static readonly TRAFFIC_M = 150;

  /**
   * Never aim lower than the climb that keeps it clear of the ground: the terrain under the next ~6 s of flight path
   * (and 2 km ahead) plus 300 m; within 150 m of the ground, a firm climb.
   */
  private avoidTerrain(ac: Aircraft, p: Vec3, aim: Vec3): void {
    const o = ac.obs;
    const T = ac.world.terrain;
    let ground = T.heightAt(p.x, p.y);
    const vh = Math.hypot(o.vn, o.ve) || 1;
    for (const s of [2, 4, 6]) ground = Math.max(ground, T.heightAt(p.x + o.vn * s, p.y + o.ve * s));
    ground = Math.max(ground, T.heightAt(p.x + (o.vn / vh) * 2000, p.y + (o.ve / vh) * 2000));
    const clearance = o.alt - ground;
    // the lowest aim elevation allowed: level at 600 m clearance, a 25° climb at 150 m and below
    const minEl = clearance > 600 ? -Math.PI / 2 : clamp(((600 - clearance) / 450) * 25 * DEG, 0, 25 * DEG) - (clearance > 300 ? 10 * DEG : 0);
    const el = Math.asin(clamp(-aim.z, -1, 1));
    if (el >= minEl) return;
    const h = Math.hypot(aim.x, aim.y) || 1;
    aim.set((aim.x / h) * Math.cos(minEl), (aim.y / h) * Math.cos(minEl), -Math.sin(minEl));
  }
}
