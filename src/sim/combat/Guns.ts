/** Game cannon projectiles. Fixed-step point particles and continuous part-box collision. */
import type { AircraftEntity, Battlespace } from './Battlespace';
import type { GunData } from '../data/weaponSchema';
import { Vec3 } from '../math/vec3';
import { isa, newAtmosphereState } from '../atmosphere';
import { sweptBox } from './Missile';
import { COMBAT } from './tuning';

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
    const density = isa(-this.pos.z, this.atmosphere).rho;
    const speed = this.vel.length(), radius = this.data.calibre_mm / 2000;
    const drag = 0.5 * density * this.data.cd * Math.PI * radius * radius * speed / this.data.projectileMass_kg;
    this.vel.scale(Math.max(0, 1 - drag * dt)); this.vel.z += 9.81 * dt; this.pos.addScaled(this.vel, dt);
    let entry = Infinity, hit: AircraftEntity | null = null, partId: string | null = null;
    const distance = Vec3.sub(this.pos, this.prevPos).length(), steps = Math.max(1, Math.ceil(distance / 15));
    for (let k = 0; k <= steps; k++) {
      const point = Vec3.lerp(this.prevPos, this.pos, k / steps);
      if (-point.z <= this.owner.ac.world.terrain.heightAt(point.x, point.y)) { entry = k / steps; break; }
    }
    for (const target of world.aircraft) {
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
    if (entry < Infinity) {
      this.pos.copy(Vec3.lerp(this.prevPos, this.pos, entry)); this.dead = true;
      if (hit && partId) {
        const part = hit.ac.damage.module(partId);
        const damage = this.data.damage * COMBAT.guns.damageScale / part.resistance;
        if (hit.ac.damage.hitModule(partId, damage)) world.recordGunHit(this.owner, hit, this.data.id, this.pos, partId);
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
  private clock = 0;
  readonly leadDirection = new Vec3();
  leadValid = false;
  constructor(readonly self: AircraftEntity) {}
  stop(): void { this.trigger = this.firing = false; this.clock = 0; }
  step(dt: number, world: Battlespace): void {
    const gun = this.self.ac.stores.gun;
    this.firing = this.trigger && this.self.alive && this.self.ac.wow === 0 && !!gun?.data && gun.rounds > 0;
    if (!this.firing || !gun?.data) { this.clock = 0; return; }
    this.clock -= dt;
    while (this.clock <= 0) {
      if (world.shells.length >= COMBAT.guns.maxShells || !this.self.ac.stores.consumeGunRound()) { this.clock = 0; break; }
      world.fireShell(this.self, gun.data, ++this.fired);
      this.clock += 60 / gun.data.rate_rpm;
    }
    this.self.ac.massModel.update();
  }
  updateSight(): void {
    this.leadValid = false;
    const gun = this.self.ac.stores.gun?.data, sensors = this.self.sensors;
    const track = sensors.track(sensors.lock?.id ?? sensors.irstLockId ?? sensors.selectedId ?? -1);
    if (!gun || !track || track.state !== 'tracking' || track.range > COMBAT.guns.leadRange_m || track.quality < 0.8) return;
    const relative = sensors.observationPosition(track).sub(this.self.curr.pos);
    const velocity = track.velocity.clone().sub(this.self.curr.quat.rotate(this.self.curr.vel));
    const time = relative.length() / gun.muzzleVelocity_ms;
    this.leadDirection.copy(relative).addScaled(velocity, time); this.leadDirection.z -= 4.905 * time * time;
    this.leadDirection.normalize(); this.leadValid = true;
  }
  snapshot() { return { rounds: this.self.ac.stores.gun?.rounds ?? 0, firing: this.firing, fired: this.fired }; }
}
