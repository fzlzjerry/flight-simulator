/**
 * AI pilot (bots): decides where to point the jet and how fast to fly, and flies it with the same Mouse-Aim
 * instructor and FCS the player uses — so a bot can only do what its aircraft can do.
 *
 * Behaviours:
 *  - `patrol`: an orbit about its home point at its altitude and cruise speed;
 *  - `chase`: the nearest hostile — lead pursuit, closing fast from afar, matching speed and easing to lag pursuit
 *    when close and overtaking (so it does not fly past).
 * Always: terrain avoidance (it never aims below a climb that clears the ground within a few seconds).
 */
import type { Aircraft } from '../sim/Aircraft';
import type { AircraftController, AircraftEntity, Battlespace } from '../sim/combat/Battlespace';
import { neutralCommand, type PilotCommand } from '../sim/control';
import { Vec3 } from '../sim/math/vec3';
import { DEG, clamp } from '../sim/units';
import { Instructor } from './Instructor';

export type AiBehaviour = 'patrol' | 'chase';

export interface AiPilotOptions {
  behaviour: AiBehaviour;
  /** patrol: orbit centre (N, E, m), radius (m), altitude (m) */
  home: [number, number];
  orbitRadius_m?: number;
  altitude_m: number;
  /** cruise speed (m/s) */
  speed_ms: number;
}

export class AiPilot implements AircraftController {
  readonly instructor = new Instructor();
  /** the direction it aims (NED unit vector) and the speed it wants, for the debug view */
  readonly aim = new Vec3(1, 0, 0);
  speedWanted = 0;
  target: AircraftEntity | null = null;
  private readonly cmd: PilotCommand = neutralCommand();
  private thrInt = 0;
  private readonly tmp = new Vec3();
  private readonly vel = new Vec3();
  private readonly tVel = new Vec3();

  constructor(readonly opts: AiPilotOptions) {}

  reset(lever: number): void {
    this.instructor.reset();
    this.thrInt = lever;
    this.cmd.throttle = lever;
  }

  command(self: AircraftEntity, world: Battlespace, dt: number): PilotCommand {
    const ac = self.ac;
    const o = ac.obs;
    const p = self.curr.pos;
    self.curr.quat.rotate(self.curr.vel, this.vel); // NED velocity
    let speed = this.opts.speed_ms;
    this.target = null;
    if (this.opts.behaviour === 'chase') {
      let best: AircraftEntity | null = null,
        bestD = Infinity;
      for (const h of world.hostiles(self.team)) {
        const d = Math.hypot(h.curr.pos.x - p.x, h.curr.pos.y - p.y, h.curr.pos.z - p.z);
        if (d < bestD) {
          bestD = d;
          best = h;
        }
      }
      this.target = best;
    }
    const t = this.target;
    if (t) {
      t.curr.quat.rotate(t.curr.vel, this.tVel);
      const rel = this.tmp.copy(t.curr.pos).sub(p);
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
    this.avoidTerrain(ac, p, this.aim);
    this.speedWanted = speed;
    const out = this.instructor.update(this.aim, ac, dt, true);
    // throttle: PI on airspeed; the afterburner only when far below the wanted speed
    const th = ac.data.propulsion.throttle;
    const e = speed - o.V;
    this.thrInt = clamp(this.thrInt + 0.02 * e * dt, 0.15, th.abDetent);
    const lever = clamp(this.thrInt + 0.03 * e, 0, e > 60 ? th.max : th.abDetent);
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
