/** Game cannon projectiles. Fixed-step point particles and continuous part-box collision. */
import type { AircraftEntity, Battlespace } from './Battlespace';
import type { GunData } from '../data/weaponSchema';
import { Vec3 } from '../math/vec3';
import { isa, newAtmosphereState } from '../atmosphere';
import { sweptBox } from './Missile';
import { COMBAT } from './tuning';
import { clamp } from '../units';

/** Transonic / supersonic projectile drag factor relative to nominal ballistic Cd. */
function shellMachDragFactor(mach: number): number {
  if (mach < 0.8) return 0.78;
  if (mach < 1.05) return 0.78 + ((mach - 0.8) / 0.25) * 0.57;
  if (mach < 1.35) return 1.35 - ((mach - 1.05) / 0.3) * 0.18;
  return Math.max(0.88, 1.17 - (mach - 1.35) * 0.1);
}

export class Shell {
  id = 0;
  owner!: AircraftEntity;
  data!: GunData;
  readonly pos = new Vec3();
  readonly prevPos = new Vec3();
  readonly vel = new Vec3();
  age = 0;
  dead = false;
  tracer = false;
  /** multiplayer: another machine's round, a tracer to see (its owner's machine decides what it hits) */
  cosmetic = false;
  private readonly atmosphere = newAtmosphereState();
  reset(id: number, owner: AircraftEntity, data: GunData, sequence: number): this {
    this.id = id; this.owner = owner; this.data = data; this.age = 0; this.dead = false; this.tracer = sequence % data.tracerEvery === 0;
    owner.curr.quat.rotate(Vec3.sub(owner.ac.stores.gun!.pos, owner.ac.massModel.cg), this.pos).add(owner.curr.pos);
    this.prevPos.copy(this.pos);
    // Stable pseudo-random dispersion: reproducible across render frame rates.
    const a = noise(id * 2 + 17), b = noise(id * 2 + 18), radius = Math.sqrt(-2 * Math.log(Math.max(a, 1e-6))) * data.dispersion_mrad / 1000;
    const direction = new Vec3(1, Math.cos(2 * Math.PI * b) * radius, Math.sin(2 * Math.PI * b) * radius).normalize();
    owner.curr.quat.rotate(direction.scale(data.muzzleVelocity_ms).add(owner.curr.vel), this.vel);
    return this;
  }
  step(dt: number, world: Battlespace): void {
    this.prevPos.copy(this.pos); this.age += dt;
    const atm = isa(-this.pos.z, this.atmosphere);
    const speed = this.vel.length(), radius = this.data.calibre_mm / 2000;
    const mach = speed / Math.max(atm.a, 200);
    const cd = this.data.cd * shellMachDragFactor(mach);
    const drag = 0.5 * atm.rho * cd * Math.PI * radius * radius * speed / this.data.projectileMass_kg;
    this.vel.scale(Math.max(0, 1 - drag * dt)); this.vel.z += 9.81 * dt; this.pos.addScaled(this.vel, dt);
    let entry = Infinity, hit: AircraftEntity | null = null, partId: string | null = null;
    const distance = Vec3.sub(this.pos, this.prevPos).length(), steps = Math.max(1, Math.ceil(distance / 15));
    for (let k = 0; k <= steps; k++) {
      const point = Vec3.lerp(this.prevPos, this.pos, k / steps);
      if (-point.z <= this.owner.ac.world.terrain.heightAt(point.x, point.y)) { entry = k / steps; break; }
    }
    if (!this.cosmetic) for (const target of world.airTargets()) {
      if (target === this.owner || !target.alive) continue;
      // Cheap broad phase before transforming the segment into every aircraft.
      if (Vec3.sub(target.curr.pos, this.pos).lengthSq() > (target.ac.data.geometry.length_m + distance + target.ac.obs.V * dt) ** 2) continue;
      const start = target.prev.quat.rotateInverse(Vec3.sub(this.prevPos, target.prev.pos)).add(target.ac.massModel.cg);
      const end = target.curr.quat.rotateInverse(Vec3.sub(this.pos, target.curr.pos)).add(target.ac.massModel.cg);
      for (const part of target.ac.damage.modules) {
        if (part.detached) continue;
        const t = sweptBox(start, end, part.pos, part.half);
        if (t !== null && t < entry) { entry = t; hit = target; partId = part.id; }
      }
    }
    // Ground collision competes with terrain and aircraft for the first intersection on this segment.
    const groundHit = this.cosmetic ? null : world.ground.sweptHit(this.prevPos, this.pos, Math.min(entry, 1));
    if (groundHit && groundHit.fraction < entry) { entry = groundHit.fraction; hit = null; partId = null; }
    if (entry < Infinity) {
      this.pos.copy(Vec3.lerp(this.prevPos, this.pos, entry)); this.dead = true;
      if (hit && partId) {
        const part = hit.ac.damage.module(partId);
        // Kinetic energy impact scaling: close high-velocity hits hit harder than distant spent shells
        const relVel = Vec3.sub(this.vel, hit.curr.quat.rotate(hit.curr.vel)).length();
        const keScale = clamp(relVel / Math.max(this.data.muzzleVelocity_ms, 300), 0.45, 1.25);
        const damage = this.data.damage * COMBAT.guns.damageScale * keScale / part.resistance;
        if (hit.driver) {
          // another machine's aircraft: the round's hit goes to its owner, who decides
          const local = hit.curr.quat.rotateInverse(Vec3.sub(this.pos, Vec3.lerp(hit.prev.pos, hit.curr.pos, entry))).add(hit.ac.massModel.cg);
          world.claims?.gunHit({ target: hit.id, owner: this.owner.id, ownerTeam: this.owner.team, weapon: this.data.id, time: world.netTime - world.playbackDelay - (1 - entry) * dt,
            pos: this.pos.toArray(), local: local.toArray(), part: partId, dose: damage });
        } else if (hit.ac.damage.hitModule(partId, damage)) world.recordGunHit(this.owner, hit, this.data.id, this.pos, partId);
      } else if (groundHit && groundHit.fraction === entry) {
        world.ground.resolveDamage(groundHit, this.owner, this.data.id, this.data.damage * 12, this.data.calibre_mm);
      } else if (!this.cosmetic) {
        world.ground.resolveStructureHit(this.pos, this.owner, this.data.id, this.data.damage * 12, this.data.calibre_mm);
      }
    }
    if (this.age >= COMBAT.guns.life_s || !Number.isFinite(this.pos.lengthSq())) this.dead = true;
  }
  snapshot() { return { id: this.id, owner: this.owner.id, weapon: this.data.id, pos: this.pos.toArray(), vel: this.vel.toArray(), age: this.age, tracer: this.tracer }; }
}
function noise(seed: number): number { let x = Math.imul(seed ^ 0x9e3779b9, 0x45d9f3b); x = Math.imul(x ^ x >>> 16, 0x45d9f3b); return ((x ^ x >>> 16) >>> 0) / 4294967296; }

export class GunControl {
  trigger = false;
  firing = false;
  fired = 0;
  /** Barrel thermal load 0..1; sustained bursts overheat above 1 and cool down to 0.55 before resuming. */
  heat = 0;
  overheated = false;
  /** Rotary cannon (M61 / GAU-22) barrel spin-up progress 0..1. */
  private spinUp = 0;
  /** Instantaneous average recoil force (N) while firing, applied at gun mount by Aircraft. */
  recoilForce_N = 0;
  private clock = 0;
  readonly leadDirection = new Vec3();
  leadValid = false;
  /** the last sensor sample of the sighted target (10 Hz), extrapolated every step: position, velocity, acceleration */
  private sightId = -1;
  private sightTime = 0;
  private readonly sightPos = new Vec3();
  private readonly sightVel = new Vec3();
  private readonly sightAcc = new Vec3();
  private readonly atmosphere = newAtmosphereState();
  private readonly muzzle = new Vec3();
  private readonly aimPoint = new Vec3();
  private readonly ownVel = new Vec3();
  constructor(readonly self: AircraftEntity) {}
  stop(): void { this.trigger = this.firing = false; this.clock = 0; this.recoilForce_N = 0; this.spinUp = 0; }
  /** Multiplayer: another machine's gun, `trigger` set from its state: tracers at its rate of fire, nothing counted. */
  stepCosmetic(dt: number, world: Battlespace): void {
    const gun = this.self.ac.stores.gun;
    this.firing = this.trigger && this.self.alive && !!gun?.data;
    if (!this.firing || !gun?.data) { this.clock = 0; return; }
    this.clock -= dt;
    while (this.clock <= 0) {
      if (world.shells.length >= COMBAT.guns.maxShells) { this.clock = 0; break; }
      world.fireShell(this.self, gun.data, ++this.fired, true);
      this.clock += 60 / gun.data.rate_rpm;
    }
  }
  step(dt: number, world: Battlespace): void {
    this.lead(world.time);
    const gun = this.self.ac.stores.gun;
    const wantFire = this.trigger && this.self.alive && this.self.ac.wow === 0 && !!gun?.data && gun.rounds > 0 && !this.overheated;
    const isRotary = !!gun?.data && gun.data.rate_rpm >= 3000;
    if (wantFire) {
      this.spinUp = isRotary ? Math.min(1, this.spinUp + dt / 0.08) : 1;
    } else {
      this.spinUp = Math.max(0, this.spinUp - dt / 0.25);
    }
    this.firing = wantFire && this.spinUp >= 0.99;
    if (!this.firing || !gun?.data) {
      this.clock = 0;
      this.recoilForce_N = 0;
      this.heat = Math.max(0, this.heat - dt * 0.14);
      if (this.overheated && this.heat <= 0.55) this.overheated = false;
      this.self.ac.gunRecoil_N = 0;
      return;
    }
    this.heat = Math.min(1.05, this.heat + dt * 0.18);
    if (this.heat >= 1) this.overheated = true;
    // Average recoil thrust F = m * v_muzzle * rate_hz
    this.recoilForce_N = gun.data.projectileMass_kg * gun.data.muzzleVelocity_ms * (gun.data.rate_rpm / 60);
    this.self.ac.gunRecoil_N = this.recoilForce_N;
    this.clock -= dt;
    while (this.clock <= 0) {
      if (world.shells.length >= COMBAT.guns.maxShells || !this.self.ac.stores.consumeGunRound()) { this.clock = 0; break; }
      world.fireShell(this.self, gun.data, ++this.fired);
      this.clock += 60 / gun.data.rate_rpm;
    }
    this.self.ac.massModel.update();
  }
  /** New sensor sample (10 Hz): the target's observed state, and its acceleration from the change since the last one. */
  updateSight(time = 0): void {
    const gun = this.self.ac.stores.gun?.data, sensors = this.self.sensors;
    const track = sensors.track(sensors.lock?.id ?? sensors.irstLockId ?? sensors.selectedId ?? -1);
    if (!gun || !track || track.state !== 'tracking' || track.range > COMBAT.guns.leadRange_m || track.quality < 0.8) { this.sightId = -1; this.leadValid = false; return; }
    const pos = sensors.observationPosition(track);
    const gap = time - this.sightTime;
    if (track.targetId === this.sightId && gap > 0.02 && gap < 0.5) {
      // turning targets: a straight-line lead misses a 6 g turn by ~10 m at 600 m. Low-passed, bounded to 12 g
      this.aimPoint.copy(track.velocity).sub(this.sightVel).scale(1 / gap);
      this.sightAcc.addScaled(this.aimPoint.sub(this.sightAcc), 1 - Math.exp(-gap / 0.2));
      const a = this.sightAcc.length();
      if (a > 12 * 9.81) this.sightAcc.scale(12 * 9.81 / a);
    } else this.sightAcc.set(0, 0, 0);
    this.sightId = track.targetId; this.sightTime = time;
    this.sightPos.copy(pos); this.sightVel.copy(track.velocity);
    this.lead(time);
  }
  /**
   * Where the gun line (the nose) must point for the shells to meet the target: from the muzzle, at the shells' time
   * of flight with drag (1-D, along the line: airspeed v₀/(1 + k v₀ t)), the target extrapolated with its estimated
   * acceleration, plus the shells' gravity drop. Shells leave at the muzzle velocity relative to the jet.
   */
  private lead(time: number): void {
    const gun = this.self.ac.stores.gun;
    if (this.sightId < 0 || !gun?.data) { this.leadValid = false; return; }
    const g = gun.data, self = this.self;
    const age = Math.min(time - this.sightTime, 0.5);
    self.curr.quat.rotate(Vec3.sub(gun.pos, self.ac.massModel.cg, this.muzzle), this.muzzle).add(self.curr.pos);
    self.curr.quat.rotate(self.curr.vel, this.ownVel);
    const rho = isa(-self.curr.pos.z, this.atmosphere).rho, r = g.calibre_mm / 2000;
    const k = 0.5 * rho * g.cd * Math.PI * r * r / g.projectileMass_kg; // 1/m: dv/ds = −k v
    const v0 = g.muzzleVelocity_ms + self.ac.obs.V, vOwn = self.ac.obs.V;
    let t = Vec3.sub(this.sightPos, this.muzzle).length() / g.muzzleVelocity_ms;
    for (let i = 0; i < 4; i++) {
      const tt = age + t;
      this.aimPoint.copy(this.sightPos).addScaled(this.sightVel, tt).addScaled(this.sightAcc, 0.5 * tt * tt).sub(this.muzzle).addScaled(this.ownVel, -t);
      const R = this.aimPoint.length();
      // relative range of a shell after t: ln(1 + k v₀ t)/k − v_own t; Newton steps on t
      for (let j = 0; j < 3; j++) {
        const rt = Math.log(1 + k * v0 * t) / k - vOwn * t, drt = v0 / (1 + k * v0 * t) - vOwn;
        if (drt <= 1) break;
        t = Math.min(Math.max(t - (rt - R) / drt, 0), COMBAT.guns.life_s);
      }
    }
    // the aim point is relative to where the jet will be (own motion removed: shells inherit it); aim above the drop
    this.leadDirection.copy(this.aimPoint); this.leadDirection.z -= 4.905 * t * t;
    this.leadDirection.normalize(); this.leadValid = true;
  }
  snapshot() { return { rounds: this.self.ac.stores.gun?.rounds ?? 0, firing: this.firing, fired: this.fired, heat: this.heat, overheated: this.overheated }; }
}
