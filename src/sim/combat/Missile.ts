/** Game missile flight: finite motor impulse, atmospheric/turn losses and a rate-limited seeker. */
import type { MissileData } from '../data/weaponSchema';
import type { Station } from '../stores/Stores';
import { Vec3 } from '../math/vec3';
import { Quat } from '../math/quat';
import { clamp, DEG } from '../units';
import { isa, newAtmosphereState } from '../atmosphere';
import type { AircraftEntity, Battlespace } from './Battlespace';
import type { Decoy } from './Countermeasures';
import { lineOfSight } from './Sensors';
import { COMBAT, missileProfile, type MissileProfile } from './tuning';
import { heatSignal, radarSignal, seekerRange, slewDirection } from './seeker';

export type GuidanceState = 'ejected' | 'midcourse' | 'active' | 'infrared' | 'illuminated' | 'memory' | 'lost' | 'decoy';

export class Missile {
  readonly pos = new Vec3();
  readonly prevPos = new Vec3();
  readonly vel = new Vec3();
  readonly quat = new Quat();
  readonly prevQuat = new Quat();
  readonly targetPos = new Vec3();
  readonly targetVel = new Vec3();
  /** the target's acceleration, estimated from successive seeker observations (low-passed, bounded) */
  readonly targetAcc = new Vec3();
  readonly seekerDirection = new Vec3();
  readonly steering = new Vec3();
  age = 0;
  active = false;
  /** A timed-out midcourse link releases its reserved channel permanently. The onboard seeker may still acquire. */
  linkReleased = false;
  guidance: GuidanceState = 'ejected';
  dead = false;
  decoy: Decoy | null = null;
  private memoryAge = 0;
  private seekerClock = 0;
  /** what the last observation saw (target id, −decoy id, 0 = a datalink update) and when (missile age) */
  private observedSource = 0;
  private observedAt = -1;
  private readonly accSample = new Vec3();
  private decoyCandidate = -1;
  private decoyDwell = 0;
  readonly ignitionDelay: number;
  readonly profile: MissileProfile;
  private readonly forward = new Vec3();
  private readonly desired = new Vec3();
  private readonly accel = new Vec3();
  private readonly atmosphere = newAtmosphereState();

  constructor(readonly id: number, readonly owner: AircraftEntity, readonly target: AircraftEntity, readonly data: MissileData, station: Station) {
    this.profile = missileProfile(data);
    const s = owner.curr;
    s.quat.rotate(Vec3.sub(station.pos, owner.ac.massModel.cg), this.pos).add(s.pos);
    s.quat.rotate(s.vel, this.vel);
    this.ignitionDelay = station.launch === 'rail' ? 0 : COMBAT.launch.ejectDelay_s;
    const kick = station.launch === 'rail' ? new Vec3(COMBAT.launch.railSpeed_ms, 0, 0) : new Vec3(0, 0, COMBAT.launch.ejectSpeed_ms);
    this.vel.add(s.quat.rotate(kick));
    this.quat.copy(s.quat); this.prevQuat.copy(this.quat); this.prevPos.copy(this.pos);
    const support = data.seekerType === 'ir' ? null : owner.sensors.guidanceSupport(target.id);
    this.targetPos.copy(support?.position ?? target.curr.pos);
    if (support) { this.targetVel.copy(support.velocity); this.targetPos.addScaled(this.targetVel, support.age); }
    else target.curr.quat.rotate(target.curr.vel, this.targetVel);
    owner.curr.quat.rotate(owner.weapons.seekerDirection, this.seekerDirection);
  }

  get motorAcceleration(): number {
    let t = this.age - this.ignitionDelay;
    if (t < 0) return 0;
    for (const [duration, acceleration] of this.profile.motor) {
      if (t < duration) return acceleration;
      t -= duration;
    }
    return 0;
  }
  get motorOn(): boolean { return this.motorAcceleration > 0; }
  get armed(): boolean { return this.age >= this.ignitionDelay + this.data.fuze.armTime_s; }

  /**
   * A seeker (or datalink) observation. Successive seeker looks at the same object also give its acceleration: aiming
   * at the straight-line lead point, a missile trailed a target in a sustained hard turn by 10–15 m — outside the fuze —
   * so holding a max-g break was the one defence against everything. A turn reversal or a last-moment break still
   * beats the prediction (it reacts within the seeker and autopilot lag).
   */
  private observe(pos: Vec3, velocity: Vec3, source = 0): void {
    const gap = this.age - this.observedAt;
    if (source !== 0 && source === this.observedSource && gap > 0.02 && gap < 0.3) {
      this.accSample.copy(velocity).sub(this.targetVel).scale(1 / gap);
      this.targetAcc.addScaled(this.accSample.sub(this.targetAcc), 1 - Math.exp(-gap / 0.25));
      const a = this.targetAcc.length();
      if (a > Missile.MAX_TARGET_ACC) this.targetAcc.scale(Missile.MAX_TARGET_ACC / a);
    } else this.targetAcc.set(0, 0, 0);
    this.observedSource = source; this.observedAt = this.age;
    this.targetPos.copy(pos); this.targetVel.copy(velocity); this.memoryAge = 0;
  }
  static readonly MAX_TARGET_ACC = 12 * 9.81;

  private sense(world: Battlespace): void {
    const t = this.target, p = this.profile;
    const boresight = this.quat.rotate(new Vec3(1, 0, 0));
    const los = Vec3.sub(t.curr.pos, this.pos);
    const range = los.length(); los.scale(1 / Math.max(range, 1));
    const tv = t.curr.quat.rotate(t.curr.vel);
    const support = this.owner.alive && world.aircraft.includes(this.owner) ? this.owner.sensors.guidanceSupport(t.id) : null;
    const supported = t.alive && world.aircraft.includes(t) && support !== null;
    const midcourse = this.data.seekerType === 'arh' && !this.active && !this.linkReleased && supported && this.data.guidance.datalink;
    // Only an actual radar update may cue the seeker to a target outside its current view.
    const updatePosition = support ? support.position.clone().addScaled(support.velocity, support.age) : null;
    if (midcourse && updatePosition) slewDirection(this.seekerDirection, Vec3.sub(updatePosition, this.pos).normalize(), p.trackRate_degs * DEG * COMBAT.guidance.update_s);
    const gimbalOk = boresight.dot(los) >= Math.cos(p.gimbal_deg * DEG);
    const fovOk = this.seekerDirection.dot(los) >= Math.cos(p.fov_deg * DEG);
    const clutter = this.data.seekerType !== 'ir' && los.z > 0.04 && Math.abs(tv.dot(los)) < COMBAT.guidance.clutterSpeed_ms;
    const visible = t.alive && world.aircraft.includes(t) && range <= seekerRange(this.data, p, t, this.pos) * (this.data.seekerType === 'ir' ? 1 : t.defense.radarFactor(range))
      && gimbalOk && fovOk && !clutter && lineOfSight(this.owner.ac, this.pos, t.curr.pos);
    const illuminated = supported && support?.kind === 'stt';
    const sensorLive = this.data.seekerType === 'ir' || this.data.seekerType === 'arh' || illuminated;

    if (this.decoy && this.decoy.alive) {
      const d = Vec3.sub(this.decoy.pos, this.pos), distance = Math.max(d.length(), 1);
      d.scale(1 / distance);
      const inView = sensorLive && boresight.dot(d) >= Math.cos(p.gimbal_deg * DEG) && this.seekerDirection.dot(d) >= Math.cos(p.fov_deg * DEG);
      // a (non-imaging) infrared seeker tracks the brightness centroid: back to a target still in its view once the
      // flare has burned down below it; a radar seeker goes back once its Doppler filter can tell the target from the
      // chaff again (the cloud slows to the air mass and fades while the target flies on) — it used to stay on the chaff
      // until the cloud was gone and the target out of view, a certain miss
      const recovered = visible && (this.data.seekerType === 'ir'
        ? this.decoyExcess(this.decoy, heatSignal(t, this.pos), range, distance, d, tv, false) < 1
        : this.decoyExcess(this.decoy, radarSignal(t, this.pos), range, distance, d, tv, true) < this.decoyThreshold(this.decoy));
      if (inView && !recovered) {
        slewDirection(this.seekerDirection, d, p.trackRate_degs * DEG * COMBAT.guidance.update_s);
        this.observe(this.decoy.pos, this.decoy.vel, -this.decoy.id); this.guidance = 'decoy'; return;
      }
      this.decoy = null; this.decoyDwell = 0; this.decoyCandidate = -1;
    } else this.decoy = null;

    const imaging = this.data.seekerType === 'ir' && p.imaging;
    if (visible && sensorLive && imaging && this.flareOnImage(world, range, los)) {
      // An imaging seeker does not follow a flare: while a fresh one swamps the target's image it coasts on the
      // target's predicted track and takes it up again once they separate. Against a target flying on, that costs
      // nothing; a hard turn during the coast can leave the seeker looking at empty sky.
      slewDirection(this.seekerDirection, Vec3.sub(this.targetPos, this.pos).normalize(), p.trackRate_degs * DEG * COMBAT.guidance.update_s);
      this.guidance = this.memoryAge <= p.memory_s ? 'memory' : 'lost';
    } else if (visible && sensorLive) {
      if (this.data.seekerType === 'arh') this.active = true;
      slewDirection(this.seekerDirection, los, p.trackRate_degs * DEG * COMBAT.guidance.update_s);
      this.observe(t.curr.pos, tv, t.id);
      this.guidance = this.data.seekerType === 'ir' ? 'infrared' : this.data.seekerType === 'arh' ? 'active' : 'illuminated';
      if (!imaging) this.considerDecoys(world, range);
    } else if (midcourse && updatePosition && support) {
      this.observe(updatePosition, support.velocity); this.guidance = 'midcourse';
    } else {
      // out of sight (a notch, a decoy gone, a link lost): the seeker looks where the target should be by now — it used
      // to stay frozen on the last direction, so a target that flew on was never found again
      slewDirection(this.seekerDirection, Vec3.sub(this.targetPos, this.pos).normalize(), p.trackRate_degs * DEG * COMBAT.guidance.update_s);
      this.guidance = this.memoryAge <= p.memory_s ? 'memory' : 'lost';
      if (this.guidance === 'lost') {
        this.targetAcc.set(0, 0, 0);
        if (this.data.seekerType === 'arh') this.linkReleased = true;
      }
    }
  }

  /**
   * How far a decoy outshines the target, over the margin the seeker needs to be fooled (above 1 it can take the
   * seeker). With `discriminate` the margin grows with what the seeker can tell them apart by: a radar seeker by Doppler
   * (radial speed) — its velocity gate rejects a return outside it by tens of dB (radarRejection_dB at full separation
   * for the best seeker), so chaff works on a target flying across the line of sight and hardly on one flying along it,
   * unless the target's own return is tiny; an infrared seeker by motion, so a flare that has slowed away from the
   * target is easier to reject than a fresh one.
   */
  private decoyExcess(d: Decoy, signal: number, targetRange: number, distance: number, direction: Vec3, targetVel: Vec3, discriminate: boolean): number {
    const cm = COMBAT.countermeasures, ir = d.kind === 'flare';
    let margin = 1;
    if (discriminate) {
      const mismatch = Vec3.sub(targetVel, d.vel, this.accSample);
      const separation = Math.min(1, (ir ? mismatch.length() : Math.abs(mismatch.dot(direction))) / (ir ? cm.discrimination_ms : cm.radarDiscrimination_ms));
      margin = ir ? 1 + cm.irRejection * this.profile.rejection * separation : 10 ** (cm.radarRejection_dB * this.profile.rejection * separation / 10);
    }
    return d.signal / Math.max(signal, 1e-6) * (targetRange / distance) ** 2 / margin;
  }

  /**
   * Whether a flare overlaps the target's image for an imaging seeker: inside its track gate around the target (just
   * released, not yet resolved from it) and beating the target by the discrimination margin.
   */
  private flareOnImage(world: Battlespace, targetRange: number, los: Vec3): boolean {
    const gate = Math.cos(COMBAT.countermeasures.imagingGate_deg * DEG), signal = heatSignal(this.target, this.pos);
    for (const d of world.decoys) {
      if (d.kind !== 'flare' || !d.alive) continue;
      const v = Vec3.sub(d.pos, this.pos), distance = Math.max(v.length(), 1);
      v.scale(1 / distance);
      if (v.dot(los) >= gate && this.decoyExcess(d, signal, targetRange, distance, v, this.targetVel, true) > 1 && lineOfSight(this.owner.ac, this.pos, d.pos)) return true;
    }
    return false;
  }

  /**
   * How far a chaff cloud must outshine the target (after the seeker's Doppler rejection) to take this seeker: the same
   * cloud does not always do the same — how it blooms, where it sits in the seeker's range and Doppler cells, the target's
   * glint — so each cloud gets its own repeatable factor, log-uniform within ±spread/2 decades of 1 (a cloud near the
   * balance takes some missiles and not others; one far stronger or far weaker always does or never does). Flares and
   * towed decoys (a repeater) are what their signal says.
   */
  private decoyThreshold(d: Decoy): number {
    if (d.kind !== 'chaff') return 1;
    const x = Math.sin(this.id * 12.9898 + d.id * 78.233) * 43758.5453;
    return 10 ** ((x - Math.floor(x) - 0.5) * COMBAT.countermeasures.chaffSpread_log10);
  }

  /**
   * A decoy in view that beats the target (`decoyExcess` > 1) for the seeker's dwell takes a non-imaging seeker (it
   * sees everything in its field of view). The dwell runs on while any decoy qualifies (a stream of flares, the two
   * of a pair), not per decoy.
   */
  private considerDecoys(world: Battlespace, targetRange: number): void {
    const p = this.profile;
    const kind = this.data.seekerType === 'ir' ? 'flare' : 'chaff';
    const signal = kind === 'flare' ? heatSignal(this.target, this.pos) : radarSignal(this.target, this.pos);
    let best: Decoy | null = null, bestExcess = 1;
    for (const d of world.decoys) {
      if ((d.kind !== kind && !(kind === 'chaff' && d.kind === 'towed')) || !d.alive) continue;
      const v = Vec3.sub(d.pos, this.pos), distance = Math.max(v.length(), 1);
      v.scale(1 / distance);
      if (this.seekerDirection.dot(v) < Math.cos(p.fov_deg * DEG)) continue;
      const excess = this.decoyExcess(d, signal, targetRange, distance, v, this.targetVel, true) / this.decoyThreshold(d);
      if (excess > bestExcess && lineOfSight(this.owner.ac, this.pos, d.pos)) { bestExcess = excess; best = d; }
    }
    if (!best) { this.decoyDwell = 0; this.decoyCandidate = -1; return; }
    this.decoyDwell = this.decoyCandidate !== -1 ? this.decoyDwell + COMBAT.guidance.update_s : 0;
    this.decoyCandidate = best.id;
    if (this.decoyDwell >= 0.1 + p.rejection * 0.2) {
      this.decoy = best; this.observe(best.pos, best.vel, -best.id); this.guidance = 'decoy';
    }
  }

  step(dt: number, world: Battlespace): void {
    this.prevPos.copy(this.pos); this.prevQuat.copy(this.quat);
    this.age += dt; this.memoryAge += dt; this.targetPos.addScaled(this.targetVel, dt);
    this.seekerClock -= dt;
    if (this.age >= this.ignitionDelay && this.seekerClock <= 0) {
      this.sense(world); this.seekerClock = COMBAT.guidance.update_s;
    }
    const p = this.profile;
    const atm = isa(-this.pos.z, this.atmosphere);
    const density = atm.rho / 1.225;
    const speed = this.vel.length();
    this.forward.copy(this.vel).scale(1 / Math.max(speed, 1));
    this.accel.set(0, 0, COMBAT.guidance.gravity_ms2);
    const transonic = 1 + 0.65 * Math.exp(-(((speed / atm.a - 1) / 0.22) ** 2));
    const drag = p.drag * density * speed * speed * transonic;
    this.accel.addScaled(this.forward, -drag);
    if (this.age < this.ignitionDelay) this.guidance = 'ejected';
    else {
      const thrustDirection = speed < 80 ? this.quat.rotate(new Vec3(1, 0, 0)) : this.forward;
      this.accel.addScaled(thrustDirection, this.motorAcceleration);
      this.desired.set(0, 0, 0);
      // without the target in sight the missile flies on to where it should be (the estimate run forward, as an inertial
      // midcourse would) while its seeker searches there; it used to stop steering and fly straight
      {
        const range = Vec3.sub(this.targetPos, this.pos, this.desired).length();
        // time to go at the closing speed (not the missile's own speed: 25 % too much lead head-on, too little from behind)
        const closing = (this.vel.dot(this.desired) - this.targetVel.dot(this.desired)) / Math.max(range, 1);
        const lead = Math.min(COMBAT.guidance.lead_s, range / Math.max(closing, 150));
        this.desired.addScaled(this.targetVel, lead).addScaled(this.targetAcc, 0.5 * lead * lead);
        if (this.guidance === 'midcourse') this.desired.z -= p.loft_m * clamp((range - p.seekRange_m) / p.launchRange_m, 0, 1);
        this.desired.normalize().scale(speed).sub(this.vel).scale(1 / p.response_s);
        this.desired.addScaled(this.forward, -this.desired.dot(this.forward));
        // Maneuver authority falls at low energy. These are game response curves, not fin/autopilot coefficients.
        // Fins need airspeed; thrust vectoring (catalogue aero.tvc_deg) keeps the full turn rate off the rail while the motor burns.
        const lowSpeed = this.data.aero.tvc_deg > 0 && this.motorOn ? 1 : Math.min(1, (speed / 320) ** 2);
        const authority = lowSpeed * Math.min(1, 650 / Math.max(speed, 1)) * density ** 0.2;
        const limit = speed * p.turnRate_degs * DEG * authority;
        const demand = this.desired.length();
        if (demand > limit) this.desired.scale(limit / Math.max(demand, 1));
      }
      Vec3.lerp(this.steering, this.desired, 1 - Math.exp(-dt / p.response_s), this.steering);
      this.steering.addScaled(this.forward, -this.steering.dot(this.forward));
      this.accel.add(this.steering);
      // Pulling bleeds kinetic energy; coasting missiles cannot sustain unlimited hard turns.
      const turnRate = this.steering.length() / Math.max(speed, 1);
      this.accel.addScaled(this.forward, -p.turnLoss * speed * turnRate * turnRate);
      if (speed >= 80) Quat.fromTo(new Vec3(1, 0, 0), this.forward, this.quat);
    }
    this.vel.addScaled(this.accel, dt); this.pos.addScaled(this.vel, dt);
  }

  snapshot() {
    return { id: this.id, owner: this.owner.id, target: this.target.id, weapon: this.data.id, pos: this.pos.toArray(), vel: this.vel.toArray(), age: this.age, guidance: this.guidance, active: this.active, linkReleased: this.linkReleased, decoy: this.decoy?.id ?? null, motor: this.motorOn };
  }
}

/** Relative segment/sphere entry time, including both objects' motion; prevents high-speed tunnelling. */
export function sweptHit(a0: Vec3, a1: Vec3, b0: Vec3, b1: Vec3, radius: number): number | null {
  const r = Vec3.sub(a0, b0);
  const d = Vec3.sub(a1, a0).sub(Vec3.sub(b1, b0));
  const c = r.lengthSq() - radius * radius;
  if (c <= 0) return 0;
  const aa = d.lengthSq();
  if (aa < 1e-12) return null;
  const b = r.dot(d);
  const disc = b * b - aa * c;
  if (disc < 0) return null;
  const t = (-b - Math.sqrt(disc)) / aa;
  return t >= 0 && t <= 1 ? t : null;
}

/** Distance from a point to a local-space part box (0 inside). */
export function boxDistance(p: Vec3, centre: Vec3, half: Vec3): number {
  return Math.hypot(Math.max(0, Math.abs(p.x - centre.x) - half.x), Math.max(0, Math.abs(p.y - centre.y) - half.y), Math.max(0, Math.abs(p.z - centre.z) - half.z));
}

/** Segment entry into a local-space part box (the shape moves with the target aircraft). */
export function sweptBox(a: Vec3, b: Vec3, centre: Vec3, half: Vec3, padding = 0): number | null {
  let enter = 0, exit = 1;
  for (const axis of ['x', 'y', 'z'] as const) {
    const d = b[axis] - a[axis], start = a[axis] - centre[axis], extent = half[axis] + padding;
    if (Math.abs(d) < 1e-9) { if (Math.abs(start) > extent) return null; continue; }
    const x = (-extent - start) / d, y = (extent - start) / d;
    enter = Math.max(enter, Math.min(x, y)); exit = Math.min(exit, Math.max(x, y));
    if (enter > exit) return null;
  }
  return enter;
}
