/**
 * An ejected pilot: the seat is fired up the jet's vertical axis (~18 m/s on top of the jet's velocity), falls with
 * the seat's drag, separates and opens the canopy after 1.6 s (below 4.5 km: a seat's barometric release opens it
 * there, a high ejection free-falls to it), then descends at ~5–6 m/s at sea level, drifting with the wind, until it
 * lands. Visual and camera only: it does not collide or fight.
 */
import { Vec3 } from '../math/vec3';
import { isa } from '../atmosphere';
import type { World } from '../World';
import { G0 } from '../units';

/** seat + pilot: mass (kg), drag area (m²) */
const SEAT = { mass: 190, cdA: 0.9 };
/** pilot under canopy */
const CANOPY = { mass: 100, cdA: 45 };
const SEAT_KICK_MS = 18;
const OPEN_AFTER_S = 1.6;
const OPEN_BELOW_M = 4500;

export class Parachute {
  readonly pos: Vec3;
  readonly vel: Vec3;
  age = 0;
  /** canopy open (0…1 while it inflates) */
  open = 0;
  landed = false;
  /** s since it landed */
  landedFor = 0;

  constructor(readonly ownerId: number, pos: Vec3, velNED: Vec3, jetUpNED: Vec3, private readonly world: World) {
    this.pos = pos.clone().addScaled(jetUpNED, 1.5);
    this.vel = velNED.clone().addScaled(jetUpNED, SEAT_KICK_MS);
  }

  step(dt: number): void {
    const world = this.world;
    this.age += dt;
    if (this.landed) { this.landedFor += dt; return; }
    const alt = -this.pos.z;
    if (this.open === 0 && this.age >= OPEN_AFTER_S && alt < OPEN_BELOW_M) this.open = 1e-3;
    if (this.open > 0) this.open = Math.min(1, this.open + dt / 1.2);
    const seat = this.open === 0, k = seat ? SEAT : CANOPY;
    const cdA = seat ? k.cdA : SEAT.cdA + (k.cdA - SEAT.cdA) * this.open;
    const [wn, we, wd] = world.windNED;
    const ax = this.vel.x - wn, ay = this.vel.y - we, az = this.vel.z - wd;
    const v = Math.hypot(ax, ay, az), q = (0.5 * isa(Math.max(alt, 0)).rho * v * cdA) / k.mass;
    this.vel.x -= q * ax * dt; this.vel.y -= q * ay * dt; this.vel.z += (G0 - q * az) * dt;
    this.pos.addScaled(this.vel, dt);
    const ground = Math.max(world.terrain.heightAt(this.pos.x, this.pos.y), 0);
    if (-this.pos.z <= ground) { this.pos.z = -ground; this.vel.set(0, 0, 0); this.landed = true; }
  }
}
