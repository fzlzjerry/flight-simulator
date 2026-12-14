/**
 * The flight recorder behind the 3D replay: every 0.1 s, each aircraft's position, attitude and gear and each missile's
 * position, for the last 10 minutes. Positions are NED metres, attitudes body→NED quaternions (w, x, y, z).
 */
import type { AircraftEntity, Battlespace } from './Battlespace';
import type { BodyState } from '../body/RigidBody6DOF';
import { flightPoint, interpolatePoint, LandingTracker, type FlightPoint } from '../FlightTelemetry';
import { Quat } from '../math/quat';
import { Vec3 } from '../math/vec3';
import { GroundReplaySampler, type GroundReplayFrame, type ReplayEntity, type ReplayEvent, type ReplayMode } from './BattleRecorder';

export interface FlightSample { id: number; p: [number, number, number]; q: [number, number, number, number]; gear: number; alive: boolean }
export interface FlightFrame { t: number; aircraft: FlightSample[]; missiles: { id: number; p: [number, number, number] }[]; ground?: GroundReplayFrame | null; pilot?: FlightPoint }

export class FlightRecorder {
  readonly frames: FlightFrame[] = [];
  readonly groundEvents: ReplayEvent[] = [];
  groundObservations?: (player: AircraftEntity) => readonly ReplayEntity[];
  private readonly groundSampler = new GroundReplaySampler();
  private nextGround = -Infinity;
  private finished = false;
  private next = -Infinity;
  readonly landing = new LandingTracker();
  private practiceKey: string | null = null;
  private previous: { key: string; points: FlightPoint[] } | null = null;
  comparison: readonly FlightPoint[] | null = null;
  constructor(readonly interval = 0.1, readonly keep_s = 600) {}

  clear(): void {
    this.previous = this.practiceKey && this.frames.length >= 10 ? { key: this.practiceKey, points: this.pilotTrace() } : null;
    this.practiceKey = this.comparison = null;
    this.landing.reset();
    this.frames.length = this.groundEvents.length = 0; this.next = this.nextGround = -Infinity; this.groundSampler.reset(); this.finished = false;
  }

  beginPractice(key: string | null): void {
    this.practiceKey = key;
    this.comparison = key && this.previous?.key === key ? this.previous.points : null;
    this.previous = null;
  }

  retry(from: number, now: number): void {
    const prefix = this.frames.filter(f => f.t < from);
    const shift = (p: FlightPoint) => ({ ...p, t: now + (p.t - from) });
    const trace = this.pilotTrace().filter(p => p.t >= from).map(shift);
    this.beginPractice(null);
    this.clear();
    for (const f of prefix) this.frames.push({ ...f, t: now + (f.t - from), pilot: f.pilot && shift(f.pilot) });
    this.comparison = trace;
  }

  pilotTrace(): FlightPoint[] { return this.frames.flatMap(f => f.pilot ?? []); }

  pilotAt(t: number): FlightPoint | null {
    const b = this.bracket(t);
    if (!b || !b[0].pilot) return null;
    return interpolatePoint(b[0].pilot, b[1].pilot ?? b[0].pilot, b[2]);
  }

  get start(): number { return this.frames[0]?.t ?? 0; }
  get end(): number { return this.frames.at(-1)?.t ?? 0; }

  record(world: Battlespace): void {
    if (world.time < this.end) this.clear();
    const player = world.playerEntity, finished = !!player && (!player.alive || world.scenario.state !== 'running');
    if (player && !world.carrier) this.landing.update(player.ac, world.time, player.curr.pos.x, player.curr.pos.y, player.alive);
    const terminal = finished && !this.finished;
    this.finished = finished;
    if (world.time < this.next && !terminal) return;
    this.next = world.time + this.interval;
    let ground: GroundReplayFrame | null | undefined;
    if (world.time + 1e-8 >= this.nextGround || terminal) {
      this.nextGround = world.time + Math.max(0.5, this.interval);
      ground = this.groundSampler.sample(world, player, 80, player && this.groundObservations ? this.groundObservations(player) : [],
        (e) => { this.groundEvents.push(e); if (this.groundEvents.length > 1024) this.groundEvents.shift(); }) ?? null;
    }
    this.frames.push({
      t: world.time,
      pilot: player ? flightPoint(player.ac, world.time) : undefined,
      ...(ground !== undefined && { ground }),
      aircraft: world.aircraft.map((e) => ({ id: e.id, p: e.curr.pos.toArray() as [number, number, number], q: [e.curr.quat.w, e.curr.quat.x, e.curr.quat.y, e.curr.quat.z], gear: e.ac.gearPos, alive: e.alive })),
      missiles: world.missiles.filter((m) => !m.dead).map((m) => ({ id: m.id, p: m.pos.toArray() as [number, number, number] })),
    });
    while (this.frames.length > 1 && this.end - this.frames[0].t > this.keep_s) this.frames.shift();
    while (this.groundEvents.length && this.groundEvents[0].time < this.start) this.groundEvents.shift();
  }

  groundAt(t: number, mode: ReplayMode = 'full'): readonly ReplayEntity[] {
    for (let i = this.frames.length - 1; i >= 0; i--) {
      const frame = this.frames[i];
      if (frame.t <= t && frame.ground !== undefined) return (mode === 'full' ? frame.ground?.entities : frame.ground?.observed) ?? [];
    }
    return [];
  }
  /** the frames either side of `t` and how far between them */
  private bracket(t: number): [FlightFrame, FlightFrame, number] | null {
    const f = this.frames;
    if (!f.length) return null;
    if (t <= f[0].t) return [f[0], f[0], 0];
    if (t >= f[f.length - 1].t) return [f[f.length - 1], f[f.length - 1], 0];
    let lo = 0, hi = f.length - 1;
    while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (f[mid].t <= t) lo = mid; else hi = mid; }
    return [f[lo], f[hi], (t - f[lo].t) / Math.max(f[hi].t - f[lo].t, 1e-6)];
  }

  /** each recorded aircraft's state at `t` (interpolated), with its gear; absent before it appears */
  aircraftAt(t: number): Map<number, { state: BodyState; gear: number; alive: boolean }> {
    const out = new Map<number, { state: BodyState; gear: number; alive: boolean }>();
    const b = this.bracket(t);
    if (!b) return out;
    const [a, c, k] = b;
    for (const sa of a.aircraft) {
      const sc = c.aircraft.find((x) => x.id === sa.id) ?? sa;
      const qa = new Quat(sa.q[0], sa.q[1], sa.q[2], sa.q[3]), qc = new Quat(sc.q[0], sc.q[1], sc.q[2], sc.q[3]);
      const pos = Vec3.lerp(Vec3.from(sa.p), Vec3.from(sc.p), k);
      // a velocity for the record (sound, the camera): the position change between the two samples, in body axes
      const quat = Quat.slerp(qa, qc, k);
      const dt = Math.max(c.t - a.t, 1e-6), velN = Vec3.sub(Vec3.from(sc.p), Vec3.from(sa.p)).scale(1 / dt);
      out.set(sa.id, { state: { pos, quat, vel: quat.rotateInverse(velN), omega: new Vec3() }, gear: sa.gear + (sc.gear - sa.gear) * k, alive: sa.alive });
    }
    return out;
  }

  /** missile positions over the last `trail_s` up to `t` (oldest first), per missile id */
  missileTrails(t: number, trail_s = 3): Map<number, Vec3[]> {
    const out = new Map<number, Vec3[]>();
    for (const f of this.frames) {
      if (f.t > t) break;
      if (f.t < t - trail_s) continue;
      for (const m of f.missiles) { let list = out.get(m.id); if (!list) out.set(m.id, (list = [])); list.push(Vec3.from(m.p)); }
    }
    // a missile last seen before the newest frame up to t has ended: no trail head left hanging
    const last = this.bracket(t)?.[0];
    for (const id of [...out.keys()]) if (last && !last.missiles.some((m) => m.id === id)) out.delete(id);
    return out;
  }
}
