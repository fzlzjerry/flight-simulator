/** Game recovery controller. It commands the existing airframe/FCS; it never writes a live motion state. */
import { Aircraft } from '../sim/Aircraft';
import type { AircraftEntity, Battlespace } from '../sim/combat/Battlespace';
import type { WeaponCatalog } from '../sim/data/weaponSchema';
import type { GroundServiceChoice, GroundServicePolicy } from '../sim/service/GroundService';
import { neutralCommand, type PilotCommand } from '../sim/control';
import { trimLevel } from '../sim/trim';
import { Vec3 } from '../sim/math/vec3';
import { DEG, G0, clamp, wrapPi } from '../sim/units';
import { AIRFIELDS, RUNWAY, type Airfield } from '../world/runway';
import { Instructor, alphaOneG } from './Instructor';

export type RecoveryPhase = 'idle' | 'pending' | 'transit' | 'holding' | 'approach' | 'final' | 'go-around' | 'rollout' | 'servicing' | 'taxi-turn' | 'taxi-align' | 'takeoff' | 'climb' | 'aborted';
export interface RecoverySnapshot { phase: RecoveryPhase; reason: string; cycles: number; attempts: number; configured: boolean; baseId?: string; }
interface Plan { choice: GroundServiceChoice; catalog: WeaponCatalog; fuel: number; }
interface RunwayLease { owner: AircraftEntity; expires: number; }
const leases = new WeakMap<Battlespace, Map<string, RunwayLease>>();
const homeTeams: ReadonlyMap<string, number> = new Map([[RUNWAY.id, 0]]);

export class AirRecovery {
  phase: RecoveryPhase = 'idle';
  reason = '';
  cycles = 0;
  attempts = 0;
  readonly aim = new Vec3(1, 0, 0);
  speedWanted = 0;
  private owner: AircraftEntity | null = null;
  private world: Battlespace | null = null;
  private plan: Plan | null = null;
  baseTeams: ReadonlyMap<string, number> = homeTeams;
  servicePolicy?: Omit<GroundServicePolicy, 'teams'>;
  private base: Airfield = RUNWAY;
  private began = 0;
  private stoppedFor = 0;
  private retryAfter = 0;
  private landingSpeed = 85;
  private throttle = 0.4;
  private entryStage = 0;
  private entrySide = 1;
  private departureSign = 1;
  private departureHeading = RUNWAY.heading;
  private taxiTurnSign = 1;
  private readonly instructor = new Instructor('track');
  private readonly output = neutralCommand();
  static readonly MAX_ATTEMPTS = 3;
  static readonly MAX_FLIGHT_S = 900;

  get configured(): boolean { return this.plan !== null; }
  get active(): boolean { return this.phase !== 'idle' && this.phase !== 'aborted'; }
  get lowFuelThreshold(): number { return Math.min(0.2, Math.max(0.035, (this.plan?.fuel ?? 0.5) * 0.6)); }
  snapshot(): RecoverySnapshot { return { phase: this.phase, reason: this.reason, cycles: this.cycles, attempts: this.attempts, configured: this.configured, baseId: this.plan ? this.base.id : undefined }; }

  configure(self: AircraftEntity, choice: GroundServiceChoice, catalog: WeaponCatalog, teams = this.baseTeams): boolean {
    this.reset();
    this.baseTeams = teams;
    const base = AIRFIELDS.filter((f) => teams.get(f.id) === self.team)
      .sort((a, b) => a.distance(self.curr.pos.x, self.curr.pos.y) - b.distance(self.curr.pos.x, self.curr.pos.y))[0];
    if (!base) { this.reason = 'NO FRIENDLY RECOVERY BASE'; return false; }
    if (!self.ac.data.gear || self.ac.gear.units.length < 3) { this.reason = 'RECOVERY UNAVAILABLE'; return false; }
    this.base = base;
    const fuel = choice.fuelFraction ?? self.ac.massModel.fuelMass / Math.max(1, self.ac.massModel.fuelCapacity);
    const loadout = choice.loadout ?? Object.fromEntries(self.ac.stores.stations.filter((s) => s.store).map((s) => [s.id, s.store!.id]));
    const saved = { ...choice, fuelFraction: fuel, loadout, equipment: { ...(choice.equipment ?? self.ac.stores.upgrades) } };
    if (teams !== homeTeams || this.servicePolicy) self.service.configurePolicy({ neutral: 'none', ...this.servicePolicy, teams });
    self.service.configure(saved, catalog);
    this.owner = self; this.plan = { choice: saved, catalog, fuel }; return true;
  }
  request(self: AircraftEntity, reason = 'RETURN ORDER'): { accepted: boolean; message: string } {
    if (self !== this.owner || !this.plan || !self.alive) return { accepted: false, message: this.reason || 'RECOVERY UNAVAILABLE' };
    if (this.baseTeams.get(this.base.id) !== self.team) return { accepted: false, message: 'NO FRIENDLY RECOVERY BASE' };
    if (self.ac.damage.modules.some((m) => m.detached)) return { accepted: false, message: 'STRUCTURAL DAMAGE · CANNOT AUTO-RECOVER' };
    if (this.active) return { accepted: true, message: this.reason || 'RETURN ALREADY REQUESTED' };
    this.phase = 'pending'; this.reason = reason; this.attempts = 0; this.stoppedFor = 0;
    return { accepted: true, message: 'RETURN QUEUED · FINISHING CURRENT SUPPORT/DEFENCE' };
  }
  mayRequestAutomatically(time: number): boolean { return this.configured && this.phase === 'idle' && time >= this.retryAfter; }
  reset(): void {
    if (this.owner?.service.active) this.owner.service.cancel('RECOVERY RESET');
    this.releaseLease(); this.owner = null; this.plan = null;
    this.phase = 'idle'; this.reason = ''; this.cycles = this.attempts = this.stoppedFor = this.retryAfter = this.began = 0;
    this.instructor.reset(); this.entryStage = 0;
  }

  command(self: AircraftEntity, world: Battlespace, dt: number, blocked: boolean): PilotCommand | null {
    if (this.phase === 'aborted' && self === this.owner && self.alive && self.ac.wow > 0) {
      self.gun.stop(); self.weapons.cancel('RECOVERY STOPPED');
      this.groundCommands(self, self.ac.obs.heading, 0, this.output); return this.output;
    }
    if (!this.active || !this.plan || self !== this.owner) return null;
    if (!self.alive || world.time < this.began) { this.abort('RECOVERY ENDED'); return null; }
    if (this.baseTeams.get(this.base.id) !== self.team) { this.abort('NO FRIENDLY RECOVERY BASE'); return null; }
    if (this.phase === 'pending') {
      if (blocked) return null;
      this.world = world; this.began = world.time; this.throttle = self.ac.cmd.throttle; this.instructor.reset();
      this.landingSpeed = this.estimateLandingSpeed(self);
      this.phase = self.ac.wow > 0 && this.base.contains(self.curr.pos.x, self.curr.pos.y) ? 'rollout' : 'transit';
      const [along, across] = this.base.toFrame(self.curr.pos.x, self.curr.pos.y);
      this.entryStage = 0; this.entrySide = across < 0 ? -1 : 1;
      if (this.phase === 'transit' && along < -1800 && along > -9500 && Math.abs(across) < 400
        && Math.abs(wrapPi(self.ac.obs.track - this.base.heading)) < 30 * DEG && self.ac.obs.V < 170) this.entryStage = 2;
    }
    if (world.time - this.began > AirRecovery.MAX_FLIGHT_S) { this.abort('RECOVERY TIME LIMIT'); return null; }
    if (blocked && ['transit', 'holding', 'approach'].includes(this.phase)) { this.reason = 'RETURN HELD · CURRENT DEFENCE'; return null; }
    const ac = self.ac, o = ac.obs, [along, across] = this.base.toFrame(self.curr.pos.x, self.curr.pos.y);
    const heading = this.base.heading, c = this.output;
    Object.assign(c, neutralCommand(), { throttle: 0, gearDown: true, brakeL: 0, brakeR: 0, pitchByInstructor: true });
    self.gun.stop(); self.weapons.cancel('RETURN TO BASE');
    if (self.weapons.seekerOn) self.weapons.toggleSeeker();
    const occupied = this.runwayOccupied(world, self);
    if (occupied && (this.phase === 'approach' || this.phase === 'final') && ac.wow === 0) this.goAround(self, c);
    if (this.phase === 'transit' || this.phase === 'holding') {
      const entry = this.entryStage === 0 ? this.runwayPoint(-12000, this.entrySide * 3500, this.base.elevation + 550)
        : this.entryStage === 1 ? this.runwayPoint(-9500, 0, this.base.elevation + 400) : this.runwayPoint(-6500, 0, this.base.elevation + 310);
      const distance = Vec3.sub(entry, self.curr.pos).length();
      const lease = leases.get(world)?.get(this.base.id), available = !occupied && (!lease || lease.owner === self || !lease.owner.alive || !world.aircraft.includes(lease.owner) || lease.expires < world.time);
      if (available && distance < 13000) this.refreshLease(world, self);
      const reserved = !occupied && leases.get(world)?.get(this.base.id)?.owner === self;
      if (!reserved) {
        this.phase = 'holding'; this.reason = 'HOLDING · RUNWAY OCCUPIED';
        const side = self.id % 2 ? 1 : -1;
        const centre = this.runwayPoint(-7500, side * 3000, this.base.elevation + 550 + (self.id % 3) * 150);
        const dx = self.curr.pos.x - centre.x, dy = self.curr.pos.y - centre.y, bearing = Math.atan2(dy, dx);
        const orbit = bearing + Math.PI / 2 + clamp((Math.hypot(dx, dy) - 1700) / 1700, -1, 1) * 0.7;
        this.fly(self, dt, orbit, clamp((-centre.z - o.alt) / 20, -12, 12), 145, false, c);
      } else {
        this.phase = 'transit'; this.reason = `RETURNING TO BASE · ENTRY ${this.entryStage + 1}/3`;
        const delta = Vec3.sub(entry, self.curr.pos);
        const pathHeading = this.entryStage === 2 ? heading + clamp(Math.atan2(-across, 2200), -0.7, 0.7) : Math.atan2(delta.y, delta.x);
        const entryHeight = this.entryStage === 2 ? this.base.elevation + 20 + Math.max(300 - along, 0) * 0.044 : -entry.z;
        const wantedAlt = Math.max(entryHeight, this.forwardTerrain(self) + 180);
        this.fly(self, dt, pathHeading, clamp((wantedAlt - o.alt) / 18, -18, 18), 135, false, c);
        if (distance < 900 || this.entryStage === 2 && along < -1800 && along > -15000) {
          if (this.entryStage < 2) this.entryStage++;
          else if (Math.abs(across) < 400 && Math.abs(wrapPi(o.track - heading)) < 40 * DEG && o.V < 160) {
            this.phase = 'approach'; this.attempts++; this.instructor.reset();
          }
        }
      }
    } else if (this.phase === 'go-around') {
      this.refreshLease(world, self); this.reason = 'GO AROUND · CLIMBING';
      this.fly(self, dt, heading, 12, 160, false, c); c.throttle = ac.data.propulsion.throttle.max;
      if (o.agl > 250) { this.phase = 'transit'; this.entryStage = 0; this.instructor.reset(); }
    } else if (this.phase === 'approach' || this.phase === 'final') {
      this.refreshLease(world, self);
      this.reason = this.phase === 'final' ? 'FINAL APPROACH' : 'ALIGNING WITH RUNWAY';
      const correction = clamp(-across / (this.phase === 'final' ? 900 : 1400), -0.3, 0.3);
      const gearHeight = Math.max(...ac.gear.units.map((u) => u.p0.z - ac.massModel.cg.z)) - 0.08;
      const referenceAlt = this.base.elevation + gearHeight + Math.max(300 - along, 0) * 0.044;
      let descent = -o.V * 0.044 + clamp((referenceAlt - o.alt) * 0.13, -5, 5);
      if (o.alt - this.base.elevation < 9) descent = Math.max(descent, -1.1);
      this.fly(self, dt, heading + correction, descent, this.landingSpeed, true, c);
      c.speedbrake = o.V > this.landingSpeed + 12 ? 1 : 0;
      if (along > -2300) this.phase = 'final';
      if (ac.wow > 0) { this.phase = 'rollout'; this.stoppedFor = 0; this.groundCommands(self, heading, across, c); }
      else if (along > this.base.length - 600 || along > -700 && (Math.abs(across) > 35 || o.alt - referenceAlt > 70 || o.V > this.landingSpeed + 30)) this.goAround(self, c);
    } else if (this.phase === 'rollout') {
      this.refreshLease(world, self); this.reason = 'BRAKING ON RUNWAY'; this.groundCommands(self, heading, across, c);
      this.stoppedFor = this.base.contains(self.curr.pos.x, self.curr.pos.y) && Math.hypot(o.vn, o.ve) < 0.4 && ac.wow >= 2 ? this.stoppedFor + dt : 0;
      if (this.stoppedFor > 1) {
        if (self.service.request()) { this.phase = 'servicing'; this.reason = 'GROUND SERVICE'; }
        else if (this.stoppedFor > 3) this.abort(self.service.message || 'SERVICE UNAVAILABLE');
      }
    } else if (this.phase === 'servicing') {
      this.refreshLease(world, self); this.groundCommands(self, heading, across, c); this.reason = self.service.message;
      if (self.service.state === 'complete') {
        if (ac.massModel.fuelMass <= 0) this.abort('REARMED · NO TAKEOFF FUEL');
        else {
          this.departureSign = along > this.base.length / 2 ? -1 : 1;
          this.departureHeading = heading + (this.departureSign < 0 ? Math.PI : 0);
          this.taxiTurnSign = Math.sign(wrapPi(this.departureHeading - o.heading)) || 1;
          this.phase = this.departureSign < 0 ? 'taxi-turn' : 'takeoff'; this.reason = this.departureSign < 0 ? 'TAXI · TURNING FOR DEPARTURE' : 'TAKING OFF'; this.instructor.reset();
        }
      } else if (!self.service.active) this.abort(self.service.message || 'SERVICE CANCELLED');
    } else if (this.phase === 'taxi-turn' || this.phase === 'taxi-align') {
      this.refreshLease(world, self);
      if (occupied) { this.reason = 'TAXI HELD · RUNWAY OCCUPIED'; this.groundCommands(self, o.heading, 0, c); }
      else {
        const groundSpeed = Math.hypot(o.vn, o.ve), turning = this.phase === 'taxi-turn';
        const desiredHeading = this.departureHeading + (turning ? 0 : this.departureSign * clamp(-across / 70, -0.5, 0.5));
        const error = wrapPi(desiredHeading - o.heading);
        this.reason = turning ? 'TAXI · TURNING FOR DEPARTURE' : 'TAXI · ALIGNING ON RUNWAY';
        this.speedWanted = turning ? 3 : 5; this.aim.set(Math.cos(desiredHeading), Math.sin(desiredHeading), 0);
        c.throttle = groundSpeed < (turning ? 2.5 : 4.5) ? 0.28 : 0;
        c.brakeL = c.brakeR = groundSpeed > (turning ? 4 : 6) ? 0.6 : 0;
        c.yaw = turning && Math.abs(error) > 30 * DEG ? this.taxiTurnSign : clamp(error * 3, -1, 1);
        c.pitch = c.roll = 0; c.gearDown = true;
        if (turning && Math.abs(error) < 12 * DEG) this.phase = 'taxi-align';
        if (!turning && Math.abs(across) < 3 && Math.abs(wrapPi(this.departureHeading - o.heading)) < 5 * DEG) { this.phase = 'takeoff'; this.instructor.reset(); }
      }
    } else if (this.phase === 'takeoff') {
      this.refreshLease(world, self); this.reason = 'TAKING OFF';
      if (occupied) { this.reason = 'DEPARTURE HELD · RUNWAY OCCUPIED'; this.groundCommands(self, this.departureHeading, across * this.departureSign, c); return c; }
      c.throttle = ac.data.propulsion.throttle.max; c.gearDown = true;
      c.yaw = clamp(wrapPi(this.departureHeading - o.heading) * 2 - across * this.departureSign * 0.02, -0.5, 0.5);
      c.pitch = o.cas > Math.max(75, this.landingSpeed) ? 0.4 : 0; c.pitchByInstructor = false;
      if (ac.wow === 0 && o.agl > 8) { this.phase = 'climb'; this.instructor.reset(); }
      else if ((this.departureSign > 0 ? this.base.length - along : along) < 50 && ac.wow > 0) { this.abort('TAKEOFF RUNWAY LIMIT'); this.groundCommands(self, this.departureHeading, across * this.departureSign, c); }
    } else if (this.phase === 'climb') {
      this.refreshLease(world, self); this.reason = 'CLIMBING · REJOINING';
      this.fly(self, dt, this.departureHeading, 12, 175, false, c); c.throttle = ac.data.propulsion.throttle.max;
      c.gearDown = o.agl < 40;
      if (o.agl > 250 && o.V > 140) {
        this.cycles++; this.phase = 'idle'; this.reason = 'RECOVERED · SORTIE READY'; this.retryAfter = world.time + 60; this.releaseLease();
      }
    }
    if (this.phase === 'aborted') { if (ac.wow > 0) this.groundCommands(self, heading, across, c); else return null; }
    return c;
  }

  private fly(self: AircraftEntity, dt: number, heading: number, verticalSpeed: number, speed: number, gear: boolean, c: PilotCommand): void {
    const ac = self.ac, o = ac.obs;
    this.speedWanted = speed;
    const gamma = clamp(Math.atan2(verticalSpeed, Math.max(o.V, 45)), -10 * DEG, 10 * DEG);
    const alpha = alphaOneG(o, Math.max(ac.nzPerAlpha(), 0.5));
    const elevation = gamma + alpha;
    this.aim.set(Math.cos(elevation) * Math.cos(heading), Math.cos(elevation) * Math.sin(heading), -Math.sin(elevation));
    const controls = this.instructor.update(this.aim, ac, dt, true);
    c.roll = controls.roll; c.yaw = controls.yaw;
    if (this.phase === 'transit' || this.phase === 'holding') {
      // Recovery navigation stays upright, rather than using the combat director's loop-to-a-point behaviour.
      const bank = clamp(wrapPi(heading - o.track) * 0.9, -45 * DEG, 45 * DEG);
      const rollRate = clamp((bank - o.roll) * 2 - o.p * 0.3, -40 * DEG, 40 * DEG);
      c.roll = ac.fcs.stickForRollRate(rollRate, o); c.yaw = 0;
    }
    // A flight-path hold through the existing FCS, as used by the model's landing regressions.
    const nz = Math.cos(o.gamma) / Math.max(0.3, Math.cos(o.roll)) + 0.55 * (gamma - o.gamma) * o.V / G0;
    c.pitch = ac.fcs.stickForNz(clamp(nz, 0, 3), o);
    this.throttle = clamp(this.throttle + (speed - o.V) * dt * 0.012, 0, ac.data.propulsion.throttle.abDetent);
    c.throttle = clamp(this.throttle + (speed - o.V) * 0.06, 0, ac.data.propulsion.throttle.abDetent);
    c.gearDown = gear; c.flaps = gear ? 1 : 0;
    c.speedbrake = o.V > speed + 15 ? 1 : 0;
  }
  private groundCommands(self: AircraftEntity, heading: number, across: number, c: PilotCommand): void {
    Object.assign(c, neutralCommand(), { throttle: 0, gearDown: true, brakeL: 1, brakeR: 1, pitch: 0, roll: 0, speedbrake: 1, flaps: 1 });
    c.yaw = clamp(wrapPi(heading - self.ac.obs.heading) * 2 - across * 0.02, -0.4, 0.4);
  }
  private goAround(self: AircraftEntity, c: PilotCommand): void {
    if (this.attempts >= AirRecovery.MAX_ATTEMPTS) { this.abort('APPROACH ATTEMPTS EXHAUSTED'); return; }
    this.phase = 'go-around'; this.reason = 'GO AROUND'; this.instructor.reset();
    c.throttle = self.ac.data.propulsion.throttle.max; c.pitch = 0.25; c.gearDown = false;
  }
  private runwayPoint(along: number, across: number, altitude: number): Vec3 {
    const [n, e] = this.base.point(along, across);
    return new Vec3(n, e, -altitude);
  }
  private forwardTerrain(self: AircraftEntity): number {
    const o = self.ac.obs, terrain = self.ac.world.terrain;
    let h = terrain.heightAt(self.curr.pos.x, self.curr.pos.y);
    for (const t of [2, 4, 6]) h = Math.max(h, terrain.heightAt(self.curr.pos.x + o.vn * t, self.curr.pos.y + o.ve * t));
    return h;
  }
  private estimateLandingSpeed(self: AircraftEntity): number {
    // Bounded setup on a separate copy of this game's airframe; no live spawn/trim/teleport occurs.
    const copy = new Aircraft(self.ac.data, self.ac.world);
    copy.loadStores(Object.fromEntries(self.ac.stores.stations.filter((s) => s.store).map((s) => [s.id, s.store!.id])), this.plan!.catalog);
    const fuel = self.ac.massModel.fuelMass / Math.max(1, self.ac.massModel.fuelCapacity);
    let lo = 60, hi = 125;
    for (let i = 0; i < 9; i++) {
      const speed = (lo + hi) / 2;
      const tr = trimLevel(copy, { alt: this.base.elevation + 40, V: speed, gamma: -2.5 * DEG, gearDown: true, fuelFraction: fuel });
      if (!tr.converged || tr.alpha > 10.5 * DEG) lo = speed; else hi = speed;
    }
    return clamp(hi + 3, 70, 125);
  }
  private refreshLease(world: Battlespace, self: AircraftEntity): void {
    let fields = leases.get(world);
    if (!fields) leases.set(world, fields = new Map());
    fields.set(this.base.id, { owner: self, expires: world.time + 3 });
  }
  private runwayOccupied(world: Battlespace, self: AircraftEntity): boolean {
    return world.aircraft.some((other) => {
      if (other === self) return false;
      const [along, across] = this.base.toFrame(other.curr.pos.x, other.curr.pos.y);
      return along >= -100 && along <= this.base.length + 100 && Math.abs(across) <= this.base.width / 2 + other.ac.data.geometry.span_m * 0.5
        && (other.ac.wow > 0 || other.ac.crashed || other.ac.obs.agl < 80);
    });
  }
  private releaseLease(): void {
    const fields = this.world && leases.get(this.world);
    if (fields?.get(this.base.id)?.owner === this.owner) fields.delete(this.base.id);
    this.world = null;
  }
  private abort(reason: string): void {
    if (this.owner?.service.active) this.owner.service.cancel(reason);
    this.phase = 'aborted'; this.reason = reason; this.releaseLease();
  }
}
