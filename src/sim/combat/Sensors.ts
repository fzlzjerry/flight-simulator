/**
 * What an aircraft knows about the others: radar (search volume, detection range from the radar equation — a target
 * of RCS σ is seen out to R_ref·(σ/σ_ref)^¼ —, look-down clutter notch, track count, single-target lock), IRST (passive:
 * range ∝ √(IR intensity)), the eyes (6 km), and its radar warning receiver (radars painting it; LPI radars heard only
 * at a fraction of the usual range; a lock always). Terrain masks the line of sight. Updated at 10 Hz by the
 * Battlespace; pure data in and out, so the AI and a later network layer use the same results.
 */
import type { Aircraft } from '../Aircraft';
import { Vec3 } from '../math/vec3';
import { DEG } from '../units';
import type { AircraftEntity, Battlespace } from './Battlespace';
import { irToward, rcsToward } from './signature';

/** naked-eye detection range (m) */
export const VISUAL_RANGE = 6000;
/** a radar track is kept out to this factor beyond the detection range; a lock further still */
const TRACK_HOLD = 1.15;
const LOCK_HOLD = 1.25;
/** LPI radars: heard by RWRs at this fraction of the range an ordinary radar would be */
const LPI_FACTOR = 0.3;

export interface Track {
  target: AircraftEntity;
  radar: boolean;
  irst: boolean;
  visual: boolean;
  /** range (m), angles off the nose in the own body frame (rad: azimuth + right, elevation + up), closure (m/s) */
  range: number;
  az: number;
  el: number;
  closure: number;
}

export interface RwrThreat {
  from: AircraftEntity;
  /** bearing off the own nose (rad, + right) */
  az: number;
  locked: boolean;
  name: string;
}

const tmpA = new Vec3(),
  tmpB = new Vec3(),
  tmpV = new Vec3(),
  tmpW = new Vec3();

/** line of sight between two points (NED) clear of the terrain (eight samples) */
export function lineOfSight(ac: Aircraft, a: Vec3, b: Vec3): boolean {
  const T = ac.world.terrain;
  for (let k = 1; k < 8; k++) {
    const t = k / 8;
    const n = a.x + (b.x - a.x) * t,
      e = a.y + (b.y - a.y) * t,
      d = a.z + (b.z - a.z) * t;
    if (-d < T.heightAt(n, e)) return false;
  }
  return true;
}

/** radar detection range (m) of `target` by `radar` (data), toward the radar's position */
export function radarRange(radarAc: Aircraft, target: AircraftEntity, from: Vec3): number {
  const r = radarAc.data.sensors?.radar;
  if (!r) return 0;
  // direction from the target to the radar, in the target's body frame
  const d = target.curr.quat.rotateInverse(tmpW.copy(from).sub(target.curr.pos).normalize(), tmpW);
  return r.range_km * 1000 * Math.pow(rcsToward(target.ac, d) / r.refRcs_m2, 0.25);
}

export class SensorSuite {
  /** radar emitting (off: silent, unseen by RWRs, no radar tracks) */
  radarOn = true;
  /** single-target track (lock) */
  lock: AircraftEntity | null = null;
  readonly tracks: Track[] = [];
  readonly rwr: RwrThreat[] = [];

  constructor(readonly self: AircraftEntity) {}

  /** own detections (radar, IRST, eyes) and the lock */
  update(world: Battlespace): void {
    const me = this.self;
    const prev = this.tracks.slice();
    this.tracks.length = 0;
    if (!me.alive) {
      this.lock = null;
      return;
    }
    const ac = me.ac;
    const radar = this.radarOn ? ac.data.sensors?.radar : undefined;
    const irst = ac.data.sensors?.irst;
    const p = me.curr.pos;
    const myVel = me.curr.quat.rotate(me.curr.vel, tmpV);
    let radarTracks = 0;
    const candidates: Track[] = [];
    for (const t of world.aircraft) {
      if (t === me || !t.alive) continue;
      const los = tmpA.copy(t.curr.pos).sub(p);
      const range = los.length();
      if (range < 1) continue;
      const u = los.scale(1 / range);
      const b = me.curr.quat.rotateInverse(u, tmpB);
      const az = Math.atan2(b.y, b.x),
        el = Math.atan2(-b.z, Math.hypot(b.x, b.y));
      if (!lineOfSight(ac, p, t.curr.pos)) continue;
      const tv = t.curr.quat.rotate(t.curr.vel, tmpW);
      const closure = -((tv.x - myVel.x) * u.x + (tv.y - myVel.y) * u.y + (tv.z - myVel.z) * u.z);
      const had = prev.find((x) => x.target === t);
      let onRadar = false;
      if (radar && Math.abs(az) <= radar.az_deg * DEG && Math.abs(el) <= radar.el_deg * DEG && !this.notched(radar.notch_ms, u, tv)) {
        const R = radarRange(ac, t, p) * (had?.radar ? TRACK_HOLD : 1);
        onRadar = range <= R;
      }
      let onIrst = false;
      if (irst && Math.abs(az) <= irst.az_deg * DEG && Math.abs(el) <= irst.el_deg * DEG) {
        const d = t.curr.quat.rotateInverse(tmpW.copy(u).scale(-1), tmpW);
        onIrst = range <= irst.range_km * 1000 * Math.sqrt(Math.max(irToward(t.ac, d), 0));
      }
      const visual = range <= VISUAL_RANGE;
      if (!onRadar && !onIrst && !visual) continue;
      candidates.push({ target: t, radar: onRadar, irst: onIrst, visual, range, az, el, closure });
    }
    // the radar holds only so many tracks: the nearest
    candidates.sort((x, y) => x.range - y.range);
    for (const c of candidates) {
      if (c.radar && radar && radarTracks >= radar.tracks) c.radar = false;
      if (c.radar) radarTracks++;
      if (c.radar || c.irst || c.visual) this.tracks.push(c);
    }
    // the lock holds while the target stays in the volume and range (a lock gets more power on it than a scan)
    if (this.lock) {
      const L = this.lock;
      const ok =
        !!radar &&
        L.alive &&
        (() => {
          const los = tmpA.copy(L.curr.pos).sub(p);
          const range = los.length();
          const u = los.scale(1 / Math.max(range, 1));
          const b = me.curr.quat.rotateInverse(u, tmpB);
          const az = Math.atan2(b.y, b.x),
            el = Math.atan2(-b.z, Math.hypot(b.x, b.y));
          const tv = L.curr.quat.rotate(L.curr.vel, tmpW);
          return Math.abs(az) <= radar.az_deg * DEG && Math.abs(el) <= radar.el_deg * DEG && !this.notched(radar.notch_ms, u, tv) && lineOfSight(ac, p, L.curr.pos) && range <= radarRange(ac, L, p) * LOCK_HOLD;
        })();
      if (!ok) this.lock = null;
    }
  }

  /** looking down into ground clutter, a target moving across the beam (low ground-relative radial speed) is lost */
  private notched(notch_ms: number, u: Vec3, targetVelNed: Vec3): boolean {
    const lookDown = -u.z < -Math.sin(2 * DEG);
    if (!lookDown) return false;
    const vr = targetVelNed.x * u.x + targetVelNed.y * u.y + targetVelNed.z * u.z;
    return Math.abs(vr) < notch_ms;
  }

  /**
   * Lock (or move the lock to) the radar track nearest the nose; pressed on the target already locked with no other
   * nearer the nose, the lock is dropped. Returns the new lock.
   */
  cycleLock(): AircraftEntity | null {
    const cands = this.tracks.filter((t) => t.radar).sort((a, b) => Math.hypot(a.az, a.el) - Math.hypot(b.az, b.el));
    if (!cands.length) return (this.lock = null);
    const i = cands.findIndex((t) => t.target === this.lock);
    this.lock = i < 0 ? cands[0].target : i + 1 < cands.length ? cands[i + 1].target : null;
    return this.lock;
  }

  /** the radar warning receiver: who is painting us */
  updateRwr(world: Battlespace): void {
    this.rwr.length = 0;
    const me = this.self;
    const sens = me.ac.data.sensors?.rwr?.sensitivity;
    if (!sens || !me.alive) return;
    for (const e of world.aircraft) {
      if (e === me || !e.alive || !e.sensors.radarOn) continue;
      const radar = e.ac.data.sensors?.radar;
      if (!radar) continue;
      const locked = e.sensors.lock === me;
      const los = tmpA.copy(me.curr.pos).sub(e.curr.pos);
      const range = los.length();
      const u = los.scale(1 / Math.max(range, 1));
      const b = e.curr.quat.rotateInverse(u, tmpB);
      const inVolume = Math.abs(Math.atan2(b.y, b.x)) <= radar.az_deg * DEG && Math.abs(Math.atan2(-b.z, Math.hypot(b.x, b.y))) <= radar.el_deg * DEG;
      const heard = locked || (inVolume && range <= radarRange(e.ac, me, e.curr.pos) * sens * (radar.lpi ? LPI_FACTOR : 1) && lineOfSight(me.ac, me.curr.pos, e.curr.pos));
      if (!heard) continue;
      // bearing of the emitter off our nose
      const back = me.curr.quat.rotateInverse(tmpW.copy(u).scale(-1), tmpW);
      this.rwr.push({ from: e, az: Math.atan2(back.y, back.x), locked, name: radar.name });
    }
  }
}
