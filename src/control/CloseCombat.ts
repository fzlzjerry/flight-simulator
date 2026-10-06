/** Short-range game decisions over observed tracks, not a real-world manoeuvre or targeting model. */
import { Vec3 } from '../sim/math/vec3';
import { clamp } from '../sim/units';

export type CloseCombatPhase = 'none' | 'approach' | 'merge' | 'extend' | 'search';
export interface CloseCombatObservation { id: number; position: Vec3; velocity: Vec3; fresh: boolean; }
export interface CloseCombatInput {
  time: number; selfId: number; position: Vec3; velocity: Vec3; forward: Vec3;
  observation: CloseCombatObservation | null;
}
export interface CloseCombatAction { aim: Vec3; speed: number; allowFire: boolean; reason: string; }

export class CloseCombat {
  phase: CloseCombatPhase = 'none';
  private targetId: number | null = null;
  private lastAt = -Infinity;
  private lastRange = Infinity;
  private until = 0;
  private nextMergeAt = 0;
  private readonly lastPosition = new Vec3();
  private readonly lastVelocity = new Vec3();
  private readonly exitDirection = new Vec3(1, 0, 0);
  private readonly aim = new Vec3();
  private readonly relative = new Vec3();
  private readonly action: CloseCombatAction = { aim: this.aim, speed: 220, allowFire: false, reason: '' };

  reset(): void { this.phase = 'none'; this.targetId = null; this.lastAt = -Infinity; this.lastRange = Infinity; this.until = this.nextMergeAt = 0; }

  update(input: CloseCombatInput): CloseCombatAction | null {
    const { observation: seen, time } = input;
    const speed = input.velocity.length();
    if (seen?.fresh) {
      if (seen.id !== this.targetId) this.reset();
      this.targetId = seen.id; this.lastPosition.copy(seen.position); this.lastVelocity.copy(seen.velocity); this.lastAt = time;
      this.relative.copy(seen.position).sub(input.position);
      const range = this.relative.length(), direction = this.relative.clone().scale(1 / Math.max(range, 1));
      const closing = Vec3.sub(input.velocity, seen.velocity).dot(direction);
      if (range > 5000) { this.phase = 'none'; this.lastRange = range; return null; }
      if (this.phase === 'merge' && time >= this.until) { this.phase = 'extend'; this.until = time + 3.2; }
      if (this.phase === 'extend' && time >= this.until) { this.phase = 'approach'; this.nextMergeAt = time + 6; }
      const crossing = range < 900 && input.forward.dot(direction) < 0.55 || range < 1600 && closing < -50 && this.lastRange < 1100;
      if (!['merge', 'extend'].includes(this.phase) && time >= this.nextMergeAt && crossing) {
        this.phase = 'merge'; this.until = time + 0.8;
        this.exitDirection.copy(input.velocity.lengthSq() > 1 ? input.velocity : input.forward).normalize();
        const side = input.selfId % 2 ? 1 : -1;
        this.exitDirection.add(new Vec3(-this.exitDirection.y * side * 0.2, this.exitDirection.x * side * 0.2, -0.035)).normalize();
      }
      this.lastRange = range;
      if (this.phase === 'merge' || this.phase === 'extend') {
        this.aim.copy(this.exitDirection); this.action.speed = Math.max(220, Math.min(speed + 25, 290));
        this.action.reason = this.phase === 'merge' ? 'CLOSE MERGE · CREATING ROOM' : 'EXTENDING · REASSESSING CONTACT';
        return this.action;
      }
      this.phase = 'approach'; return null;
    }
    const age = time - this.lastAt;
    if (this.targetId !== null && age >= 0 && age < 25 && this.lastRange < 6000) {
      this.phase = 'search';
      this.aim.copy(this.lastPosition).addScaled(this.lastVelocity, Math.min(age, 3)).sub(input.position).normalize();
      const turn = Math.sin(age * Math.PI / 3) * 0.22 * (input.selfId % 2 ? 1 : -1), c = Math.cos(turn), s = Math.sin(turn);
      const x = this.aim.x, y = this.aim.y;
      this.aim.set(x * c - y * s, x * s + y * c, clamp(this.aim.z, -0.12, 0.12)).normalize();
      this.action.speed = clamp(speed, 190, 260); this.action.reason = 'SEARCHING LAST OBSERVED CONTACT'; return this.action;
    }
    this.reset(); return null;
  }
}
