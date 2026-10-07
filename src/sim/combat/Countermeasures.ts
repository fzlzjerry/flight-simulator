import { Vec3 } from '../math/vec3';
import type { AircraftEntity, Battlespace } from './Battlespace';
import { COMBAT } from './tuning';

export type DecoyKind = 'flare' | 'chaff' | 'towed';
export type CountermeasureMode = 'mixed' | 'flare' | 'chaff';
export class Decoy {
  readonly pos = new Vec3();
  readonly prevPos = new Vec3();
  readonly vel = new Vec3();
  age = 0;
  readonly life: number;
  /** `at`: where and how fast it left (multiplayer: another machine's release, as it reported it) */
  constructor(readonly id: number, readonly owner: AircraftEntity, readonly kind: DecoyKind, side: number, at?: { pos: Vec3; vel: Vec3 }) {
    const s = owner.curr;
    if (at) { this.pos.copy(at.pos); this.vel.copy(at.vel); } else {
      s.quat.rotate(new Vec3(-3, side, 0.7), this.pos).add(s.pos);
      s.quat.rotate(s.vel, this.vel).add(s.quat.rotate(new Vec3(-15, side * 22, 6)));
    }
    this.prevPos.copy(this.pos);
    this.life = kind === 'towed' ? COMBAT.defense.towedLife_s : kind === 'flare' ? COMBAT.countermeasures.flareLife_s : COMBAT.countermeasures.chaffLife_s;
  }
  get alive(): boolean { return this.age < this.life; }
  get signal(): number { return this.kind === 'towed' ? this.alive && this.age >= COMBAT.defense.towedDeploy_s ? COMBAT.defense.towedSignal : 0 : (this.kind === 'flare' ? 7 : 4) * Math.max(0, 1 - this.age / this.life); }
  step(dt: number): void {
    this.prevPos.copy(this.pos); this.age += dt;
    if (this.kind === 'towed') {
      if (!this.owner.alive) { this.age = this.life; return; }
      this.owner.curr.quat.rotate(this.owner.curr.vel, this.vel);
      const back = this.vel.clone().normalize().scale(-COMBAT.defense.towedLength_m * Math.min(1, this.age / COMBAT.defense.towedDeploy_s));
      this.pos.copy(this.owner.curr.pos).add(back); this.pos.z += 5;
      return;
    }
    this.vel.scale(Math.exp(-(this.kind === 'flare' ? 1.5 : 3) * dt));
    this.vel.z += 5 * dt; this.pos.addScaled(this.vel, dt);
  }
  snapshot() { return { id: this.id, owner: this.owner.id, kind: this.kind, pos: this.pos.toArray(), age: this.age }; }
}

export class CountermeasureDispenser {
  flares = COMBAT.countermeasures.flares;
  chaff = COMBAT.countermeasures.chaff;
  cooldown = 0;
  mode: CountermeasureMode = 'mixed';
  program: 'single' | 'burst' | 'periodic' = 'single';
  periodic = false;
  private remaining = 0;
  private next = 0;
  constructor(readonly self: AircraftEntity) {
    const config = self.ac.data.avionics?.countermeasures;
    if (config) { this.flares = config.flares; this.chaff = config.chaff; }
  }
  cycleMode(): void { this.mode = this.mode === 'mixed' ? 'flare' : this.mode === 'flare' ? 'chaff' : 'mixed'; }
  cycleProgram(): void { this.stop(); this.program = this.program === 'single' ? 'burst' : this.program === 'burst' ? 'periodic' : 'single'; }
  stop(): void { this.periodic = false; this.remaining = 0; }
  /** the periodic-flares switch (as in War Thunder): releases on a timer until switched off, whatever the program */
  togglePeriodic(): void { this.remaining = 0; this.periodic = !this.periodic; this.next = 0; }
  trigger(world: Battlespace): void {
    if (this.program === 'periodic') { this.periodic = !this.periodic; this.next = 0; }
    else if (this.program === 'burst') { if (!this.remaining && this.release(world)) { this.remaining = 2; this.next = 0.4; } }
    else this.release(world);
  }
  release(world: Battlespace, mode: CountermeasureMode = this.mode): boolean {
    if (!this.self.alive || this.cooldown > 0 || (!this.flares && !this.chaff) || world.decoys.length > COMBAT.countermeasures.max - 4) return false;
    if (mode === 'flare' && !this.flares || mode === 'chaff' && !this.chaff) return false;
    for (const side of [-1, 1]) {
      if (mode !== 'chaff' && this.flares > 0) { this.flares--; world.addDecoy(this.self, 'flare', side); }
      if (mode !== 'flare' && this.chaff > 0) { this.chaff--; world.addDecoy(this.self, 'chaff', side); }
    }
    this.cooldown = COMBAT.countermeasures.cooldown_s;
    return true;
  }
  step(dt: number, world?: Battlespace): void {
    this.cooldown = Math.max(0, this.cooldown - dt); this.next -= dt;
    if (!this.self.alive) this.stop();
    if (world && (this.periodic || this.remaining > 0) && this.next <= 0) {
      if (this.release(world)) { this.remaining = Math.max(0, this.remaining - 1); this.next = this.periodic ? 1.2 : 0.4; }
      else if (this.mode === 'flare' ? !this.flares : this.mode === 'chaff' ? !this.chaff : !this.flares && !this.chaff) this.stop();
      else this.next = 0.1;
    }
  }
}
