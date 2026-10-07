/**
 * The battery's fire, for real: a 2S19 sends a 152 mm round every ~10 s and a BM-21 ripples its forty 122 mm rockets
 * at two a second and then reloads for seven minutes, at the point its fire mission names (`GroundTarget.fireAt`),
 * each round scattered about it (a round-to-round spread of ~60 m for the howitzer at these ranges, ~130 m for the
 * rockets). A round flies a ballistic arc with gravity over a realistic time of flight (the range over a mean ground
 * speed of 400–450 m/s — drag left out, the arc fitted to that time), bursts where it meets the ground and damages
 * whatever stands near by the explosive model (blast.ts) with its charge (an OF-45 shell ~7.65 kg TNT, a 9M22U rocket
 * ~6.4 kg). No kill is credited to anyone. Headless; the view draws the launches and the bursts from the events.
 */
import { Vec3 } from '../math/vec3';
import type { GroundTarget } from './GroundCombat';
import { seededSample } from './random';

export const ARTILLERY = {
  spg: { weapon: 'shell-152', charge_kg: 7.65, interval_s: [8, 12] as const, sigma_m: 60, groundSpeed_ms: 400, muzzle_m: 7.5, muzzleHeight_m: 2.6 },
  mlrs: { weapon: 'rocket-122', charge_kg: 6.4, ripple: 40, rippleSpacing_s: 0.5, reload_s: 420, sigma_m: 130, groundSpeed_ms: 450, muzzle_m: -2, muzzleHeight_m: 2.9 },
  gravity: 9.81, maxShells: 160,
} as const;
/** the explosive charge (kg TNT) of an artillery weapon id, if it is one */
export const artilleryCharge = (weapon: string): number | null =>
  weapon === ARTILLERY.spg.weapon ? ARTILLERY.spg.charge_kg : weapon === ARTILLERY.mlrs.weapon ? ARTILLERY.mlrs.charge_kg : null;

export class Shell {
  readonly pos = new Vec3();
  readonly prev = new Vec3();
  readonly vel = new Vec3();
  /** seconds in flight */
  age = 0;
  dead = false;
  constructor(readonly id: number, readonly source: GroundTarget, readonly weapon: string, readonly charge: number, pos: Vec3, vel: Vec3) {
    this.pos.copy(pos); this.prev.copy(pos); this.vel.copy(vel);
  }
}

interface Battery { next: number; rippleLeft: number; shots: number }
export interface ArtilleryHooks {
  /** a round leaves the muzzle / bursts */
  fired(source: GroundTarget, weapon: string, muzzle: Vec3, shell: Shell): void;
  burst(shell: Shell, at: Vec3): void;
}

export class Artillery {
  readonly shells: Shell[] = [];
  private readonly batteries = new Map<GroundTarget, Battery>();
  private nextShell = 4_000_000;

  reset(): void { this.shells.length = 0; this.batteries.clear(); this.nextShell = 4_000_000; }

  step(dt: number, time: number, targets: readonly GroundTarget[], seed: number, hooks: ArtilleryHooks): void {
    for (const t of targets) {
      if ((t.kind !== 'spg' && t.kind !== 'mlrs') || !t.fireAt || t.destroyed) { this.batteries.delete(t); continue; }
      let b = this.batteries.get(t);
      const r = (label: string, n: number) => seededSample(seed, `artillery:${label}`, t.id, n, 0);
      if (!b) { b = { next: time + 2 + 10 * r('start', 0), rippleLeft: 0, shots: 0 }; this.batteries.set(t, b); }
      // the turret laid on the target
      t.aimWant = Math.atan2(t.fireAt[1] - t.pos.y, t.fireAt[0] - t.pos.x);
      if (time < b.next || this.shells.length >= ARTILLERY.maxShells) continue;
      // the next round counted from when this one was due (the cadence does not drift with the step)
      if (t.kind === 'spg') {
        const [lo, hi] = ARTILLERY.spg.interval_s;
        b.next += lo + (hi - lo) * r('interval', b.shots);
      } else {
        if (b.rippleLeft === 0) b.rippleLeft = ARTILLERY.mlrs.ripple;
        b.rippleLeft--;
        b.next += b.rippleLeft > 0 ? ARTILLERY.mlrs.rippleSpacing_s : ARTILLERY.mlrs.reload_s;
      }
      this.fire(t, b.shots++, r, hooks);
    }
    for (const s of this.shells) {
      if (s.dead) continue;
      s.prev.copy(s.pos); s.age += dt;
      s.vel.z += ARTILLERY.gravity * dt;
      s.pos.addScaled(s.vel, dt);
      const ground = s.source.terrain.heightAt(s.pos.x, s.pos.y);
      if (s.vel.z > 0 && -s.pos.z <= ground) {
        // where it crossed the ground in this step
        const g0 = -s.prev.z - s.source.terrain.heightAt(s.prev.x, s.prev.y), g1 = -s.pos.z - ground;
        const f = g0 > 0 ? g0 / (g0 - g1) : 0;
        const at = Vec3.lerp(s.prev, s.pos, Math.min(1, Math.max(0, f)));
        at.z = -s.source.terrain.heightAt(at.x, at.y);
        s.dead = true;
        hooks.burst(s, at);
      }
    }
    for (let i = this.shells.length - 1; i >= 0; i--) if (this.shells[i].dead) this.shells.splice(i, 1);
  }

  private fire(t: GroundTarget, n: number, r: (label: string, n: number) => number, hooks: ArtilleryHooks): void {
    const p = t.kind === 'spg' ? ARTILLERY.spg : ARTILLERY.mlrs, fire = t.fireAt!;
    const c = Math.cos(t.aim), s = Math.sin(t.aim);
    const muzzle = new Vec3(t.pos.x + c * p.muzzle_m, t.pos.y + s * p.muzzle_m, t.pos.z + t.half.z - p.muzzleHeight_m);
    // the fall of shot: a normal scatter about the aim point (Box–Muller from two seeded samples)
    const u1 = Math.max(1e-6, r('u1', n)), u2 = r('u2', n), k = Math.sqrt(-2 * Math.log(u1)) * p.sigma_m;
    const an = fire[0] + k * Math.cos(2 * Math.PI * u2), ae = fire[1] + k * Math.sin(2 * Math.PI * u2);
    const aim = new Vec3(an, ae, -t.terrain.heightAt(an, ae));
    const d = Vec3.sub(aim, muzzle), T = Math.max(4, Math.hypot(d.x, d.y) / p.groundSpeed_ms);
    // the arc that reaches the aim point in T: v0 = (Δ − ½ g T² ẑ) / T
    const v0 = new Vec3(d.x / T, d.y / T, (d.z - 0.5 * ARTILLERY.gravity * T * T) / T);
    const shell = new Shell(this.nextShell++, t, p.weapon, p.charge_kg, muzzle, v0);
    this.shells.push(shell);
    hooks.fired(t, p.weapon, muzzle, shell);
  }
}
