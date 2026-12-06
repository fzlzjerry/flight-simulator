/**
 * Where another machine's aircraft and missiles are, from the states it sends (24 per second, each stamped with the
 * network time it was simulated at). The battle plays them `playbackDelay` behind the network clock, so a state is
 * usually drawn between two that have arrived (cubic Hermite on position with the velocities at both ends, slerp on the
 * attitude); when they stop arriving it is dead-reckoned for at most 200 ms, then held. A path that changes under it —
 * a late state, the end of a dead-reckoned
 * stretch — is blended in over ~0.25 s rather than jumped to; only a correction beyond 30 m (or a resynchronised
 * clock) is taken at once, and then reported as a jump.
 */
import type { AircraftEntity, Battlespace, GhostDriver, RemoteDriver } from '../sim/combat/Battlespace';
import type { Missile } from '../sim/combat/Missile';
import type { RemoteAircraftState } from '../sim/Aircraft';
import type { ChuteState } from '../sim/gear/DragChute';
import { newBodyState } from '../sim/body/RigidBody6DOF';
import { Vec3 } from '../sim/math/vec3';
import { Quat } from '../sim/math/quat';
import { FLAG, type AircraftRecord, type MissileRecord } from './codec';

const CHUTE_STATES: ChuteState[] = ['stowed', 'deployed', 'released', 'failed'];
/** A stale peer freezes after this much dead reckoning. */
const DR_FULL_S = 0.2;
const BLEND_S = 0.25;
const SNAP_M = 30;
/** states kept (s) */
const KEEP_S = 2;

interface Pose { pos: Vec3; vel: Vec3; quat: Quat; omega: Vec3 }

/** position, velocity and attitude at time t from timed samples (shared by aircraft and missiles) */
function poseAt<T extends { t: number; pos: number[]; vel: number[] }>(samples: T[], t: number, out: Pose, quatOf: (s: T, out: Quat) => Quat, omegaOf: (s: T, out: Vec3) => Vec3, accOf: (s: T) => number[] | null): T {
  const n = samples.length;
  let i = n - 1;
  while (i > 0 && samples[i].t > t) i--;
  const a = samples[i];
  if (t <= a.t || i === n - 1) {
    // before the first (hold) or past the last (dead reckoning)
    const tau = Math.max(0, t - a.t), ta = Math.min(tau, DR_FULL_S), tv = ta;
    const acc = accOf(a), p = [0, 0, 0], v = [0, 0, 0];
    for (let k = 0; k < 3; k++) {
      const ak = acc ? acc[k] : 0;
      p[k] = a.pos[k] + a.vel[k] * tv + 0.5 * ak * ta * ta + ak * ta * (tv - ta);
      v[k] = a.vel[k] + ak * ta;
    }
    out.pos.set(p[0], p[1], p[2]); out.vel.set(v[0], v[1], v[2]);
    quatOf(a, out.quat); omegaOf(a, out.omega);
    if (ta > 0) integrateAttitude(out.quat, out.omega, ta);
    return a;
  }
  const b = samples[i + 1], h = Math.max(b.t - a.t, 1e-6), s = (t - a.t) / h;
  const s2 = s * s, s3 = s2 * s;
  const h00 = 2 * s3 - 3 * s2 + 1, h10 = s3 - 2 * s2 + s, h01 = -2 * s3 + 3 * s2, h11 = s3 - s2;
  // derivative of the Hermite basis (for the velocity along the curve)
  const d00 = (6 * s2 - 6 * s) / h, d10 = 3 * s2 - 4 * s + 1, d01 = (-6 * s2 + 6 * s) / h, d11 = 3 * s2 - 2 * s;
  const p = [0, 0, 0], v = [0, 0, 0];
  for (let k = 0; k < 3; k++) {
    p[k] = h00 * a.pos[k] + h10 * h * a.vel[k] + h01 * b.pos[k] + h11 * h * b.vel[k];
    v[k] = d00 * a.pos[k] + d10 * a.vel[k] + d01 * b.pos[k] + d11 * b.vel[k];
  }
  out.pos.set(p[0], p[1], p[2]); out.vel.set(v[0], v[1], v[2]);
  const qa = quatOf(a, new Quat()), qb = quatOf(b, new Quat());
  Quat.slerp(qa, qb, s, out.quat);
  const wa = omegaOf(a, new Vec3()), wb = omegaOf(b, new Vec3());
  Vec3.lerp(wa, wb, s, out.omega);
  return s < 0.5 ? a : b;
}

/** q ← q ⊗ exp(ω t / 2) (body rates) */
function integrateAttitude(q: Quat, omega: Vec3, t: number): void {
  const angle = omega.length() * t;
  if (angle < 1e-9) return;
  const axis = omega.clone().scale(1 / omega.length()), h = angle / 2, sn = Math.sin(h);
  const dq = new Quat(Math.cos(h), axis.x * sn, axis.y * sn, axis.z * sn);
  q.copy(Quat.multiply(q, dq)).normalize();
}

/** the blend of a path change: the offset between where it was going and where the new path puts it, decaying */
class Blend {
  readonly offset = new Vec3();
  private readonly last = new Vec3();
  private has = false;
  /** where to place it this step given the path's position and velocity; true when it jumped */
  apply(pos: Vec3, vel: Vec3, dt: number, snap: boolean): boolean {
    let jumped = false;
    if (!this.has || snap) { this.offset.set(0, 0, 0); jumped = this.has; }
    else {
      // expected: last placed + velocity·dt; the difference to the new path's point is a change of path
      const expected = this.last.clone().addScaled(vel, dt);
      const diff = expected.sub(pos).sub(this.offset);
      if (diff.length() > SNAP_M) { this.offset.set(0, 0, 0); jumped = true; }
      else this.offset.add(diff);
      this.offset.scale(Math.exp(-dt / BLEND_S));
    }
    pos.add(this.offset);
    this.last.copy(pos); this.has = true;
    return jumped;
  }
}

const quatOfRecord = (s: { quat: number[] }, out: Quat) => out.set(s.quat[0], s.quat[1], s.quat[2], s.quat[3]).normalize();

/** another machine's aircraft */
export class RemoteAircraftTrack implements RemoteDriver {
  private readonly samples: AircraftRecord[] = [];
  private readonly blend = new Blend();
  private readonly pose: Pose = { pos: new Vec3(), vel: new Vec3(), quat: new Quat(), omega: new Vec3() };
  private readonly remote: RemoteAircraftState;
  /** set by the session when the network clock was resynchronised: take the next state at once */
  snapNext = false;
  /** network time of the newest state */
  get latest(): number { return this.samples.length ? this.samples[this.samples.length - 1].t : -Infinity; }
  /** the oldest state kept */
  get first(): AircraftRecord | undefined { return this.samples[0]; }

  constructor(private readonly battle: Battlespace) {
    this.remote = { state: newBodyState(), effPos: [], gear: 0, canopy: 0, canopyJettisoned: false, engines: [], conv: 0, chute: null, bays: [], throttle: 0, speedbrake: 0, gearDown: false, crashed: false, fuel: 0 };
  }

  push(r: AircraftRecord): void {
    // out of order (a resend, a reordered relay): slot it in; a duplicate time replaces
    let i = this.samples.length;
    while (i > 0 && this.samples[i - 1].t > r.t) i--;
    if (i > 0 && this.samples[i - 1].t === r.t) this.samples[i - 1] = r; else this.samples.splice(i, 0, r);
    const newest = this.samples[this.samples.length - 1].t;
    while (this.samples.length > 2 && this.samples[0].t < newest - KEEP_S) this.samples.shift();
  }

  place(e: AircraftEntity, dt: number, t: number): boolean {
    if (!this.samples.length) { e.ac.readState(e.curr); return false; }
    const p = this.pose;
    const near = poseAt(this.samples, t, p, quatOfRecord, (s, out) => out.set(s.omega[0], s.omega[1], s.omega[2]), (s) => s.acc);
    const jumped = this.blend.apply(p.pos, p.vel, dt, this.snapNext || t - this.latest > DR_FULL_S);
    this.snapNext = false;
    const r = this.remote, st = r.state;
    st.pos.copy(p.pos); st.quat.copy(p.quat); st.omega.copy(p.omega);
    p.quat.rotateInverse(p.vel, st.vel);
    r.effPos = near.eff; r.gear = near.gear; r.canopy = near.canopy; r.canopyJettisoned = (near.flags & FLAG.canopyJettisoned) !== 0;
    r.engines = near.engines; r.conv = near.conv;
    r.chute = { state: CHUTE_STATES[near.chute] ?? 'stowed', inflation: near.chuteInflation };
    r.bays = near.bays; r.throttle = near.throttle; r.speedbrake = near.speedbrake; r.gearDown = (near.flags & FLAG.gearDown) !== 0;
    r.crashed = (near.flags & FLAG.crashed) !== 0; r.fuel = near.fuel;
    e.ac.applyRemote(r, dt);
    e.ac.readState(e.curr);
    // its radar, jammer and gun as its owner reports them
    const lock = near.lock ? this.battle.aircraft.find((x) => x.id === near.lock) ?? null : null;
    e.sensors.applyRemote((near.flags & FLAG.radarOn) !== 0, lock, near.illuminated);
    e.defense.jammerRequested = (near.flags & FLAG.jammer) !== 0; e.defense.cooling = false;
    e.gun.trigger = (near.flags & FLAG.gunFiring) !== 0;
    if ((near.flags & FLAG.ejected) !== 0 && !e.ejected) this.battle.eject(e);
    return jumped;
  }
}

/** another machine's missile */
export class GhostMissileTrack implements GhostDriver {
  private readonly samples: MissileRecord[] = [];
  private readonly blend = new Blend();
  private readonly pose: Pose = { pos: new Vec3(), vel: new Vec3(), quat: new Quat(), omega: new Vec3() };
  /** its end as its owner reported it (burst or expiry): network time and where */
  end: { t: number; pos: Vec3 } | null = null;
  expiresAt: number | null = null;
  snapNext = false;
  get latest(): number { return this.samples.length ? this.samples[this.samples.length - 1].t : -Infinity; }

  constructor(private readonly battle: Battlespace) {}

  push(r: MissileRecord, replace = true): void {
    let i = this.samples.length;
    while (i > 0 && this.samples[i - 1].t > r.t) i--;
    if (i > 0 && this.samples[i - 1].t === r.t) {
      if (replace) this.samples[i - 1] = r;
    } else this.samples.splice(i, 0, r);
    const newest = this.samples[this.samples.length - 1].t;
    while (this.samples.length > 2 && this.samples[0].t < newest - KEEP_S) this.samples.shift();
  }

  place(m: Missile, dt: number, t: number): void {
    m.prevPos.copy(m.pos); m.prevQuat.copy(m.quat);
    if (this.end && t >= this.end.t) { m.pos.copy(this.end.pos); m.dead = true; return; }
    // its owner stopped reporting it (left the game): gone
    if (this.expiresAt !== null ? t >= this.expiresAt : this.samples.length && t - this.latest > 3) { m.dead = true; return; }
    if (!this.samples.length) { m.age += dt; return; }
    const p = this.pose;
    const near = poseAt(this.samples, t, p, (_s, out) => out.set(1, 0, 0, 0), (_s, out) => out.set(0, 0, 0), () => null);
    const jumped = this.blend.apply(p.pos, p.vel, dt, this.snapNext || t - this.latest > DR_FULL_S);
    this.snapNext = false;
    m.pos.copy(p.pos); m.vel.copy(p.vel);
    const speed = p.vel.length();
    if (speed > 1) Quat.fromTo(new Vec3(1, 0, 0), p.vel.clone().scale(1 / speed), m.quat);
    if (jumped) { m.prevPos.copy(m.pos); m.prevQuat.copy(m.quat); }
    m.age = near.age + (t - near.t);
    m.active = near.active;
    m.seekerDirection.set(near.seeker[0], near.seeker[1], near.seeker[2]);
    m.target = near.target ? this.battle.aircraft.find((x) => x.id === near.target) ?? null : null;
  }
}
