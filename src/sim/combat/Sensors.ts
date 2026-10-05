/** Swept game sensors, finite observation memory and explicit weapon support. */
import type { Aircraft } from '../Aircraft';
import { Vec3 } from '../math/vec3';
import { clamp, DEG } from '../units';
import { BASIC_COMBAT_SYSTEMS, type RadarMode } from '../data/combatSchema';
import type { AircraftEntity, Battlespace } from './Battlespace';
import { irToward, rcsToward } from './signature';

export const VISUAL_RANGE = 6000;
export type SensorSource = 'radar' | 'irst';
export interface Observation { position: Vec3; velocity: Vec3; time: number; }
export interface Track {
  /** Identity only; navigation consumers use the observation, not target.curr. */
  target: AircraftEntity; targetId: number;
  position: Vec3; velocity: Vec3; radarObservation: Observation | null;
  lastSeen: number; radarAt: number; irstAt: number; visualAt: number;
  radar: boolean; irst: boolean; visual: boolean;
  quality: number; state: 'tracking' | 'coasting';
  range: number; az: number; el: number; closure: number;
}
export interface GuidanceSupport {
  targetId: number; kind: 'tws' | 'stt'; position: Vec3; velocity: Vec3; age: number; quality: number;
}
export interface RwrThreat {
  from: AircraftEntity; az: number; locked: boolean; name: string;
  level: 'search' | 'track' | 'illumination' | 'jammer';
  /** seconds since this receiver first heard the emitter (a new threat is flagged) */
  age: number;
}
/** A hostile a teammate's radar or IRST holds, received over the network datalink (as the donor last saw it). */
export interface DatalinkTrack {
  target: AircraftEntity; targetId: number; donor: AircraftEntity;
  position: Vec3; velocity: Vec3;
  /** sensor clock of the donor's observation, on this suite's clock */
  time: number;
}
/** A teammate on the network: its own reported position (precise participant location) */
export interface Teammate { entity: AircraftEntity; position: Vec3; velocity: Vec3; time: number }
/** network datalink update interval (s): the shared picture refreshes in steps, as a time-slotted network does */
export const DATALINK_S = 1;

export function lineOfSight(ac: Aircraft, a: Vec3, b: Vec3): boolean {
  // both ends above the highest terrain: nothing can be in the way (most lines of sight, each up to 128 samples)
  const top = ac.world.terrain.maxHeight;
  if (top !== undefined && -a.z > top && -b.z > top) return true;
  const samples = Math.min(128, Math.max(8, Math.ceil(Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z) / 500)));
  for (let k = 1; k < samples; k++) {
    const t = k / samples;
    if (-(a.z + (b.z - a.z) * t) < ac.world.terrain.heightAt(a.x + (b.x - a.x) * t, a.y + (b.y - a.y) * t)) return false;
  }
  return true;
}
export function radarRange(radarAc: Aircraft, target: AircraftEntity, from: Vec3): number {
  const r = radarAc.data.sensors?.radar;
  if (!r) return 0;
  const d = target.curr.quat.rotateInverse(Vec3.sub(from, target.curr.pos).normalize());
  return r.range_km * 1000 * Math.pow(rcsToward(target.ac, d) / r.refRcs_m2, 0.25);
}

export class SensorSuite {
  radarOn = true;
  mode: RadarMode = 'pd';
  source: SensorSource = 'radar';
  selectedId: number | null = null;
  irstLockId: number | null = null;
  narrow = false;
  elevation = 0;
  rangeScale = 80000;
  hmdOn = false;
  viewAvailable = true;
  readonly lookDirection = new Vec3(1, 0, 0);
  readonly tracks: Track[] = [];
  readonly rwr: RwrThreat[] = [];
  /** network datalink picture: hostiles held by teammates (not by this aircraft's own radar/IRST), and the teammates */
  readonly datalink: DatalinkTrack[] = [];
  readonly teammates: Teammate[] = [];
  private datalinkTimer = 0;
  private readonly heard = new Map<number, number>();
  private readonly rwrLast = new Map<number, number>();
  scanAz = 0;
  scanEl = 0;
  /**
   * Scan centre (the cue) in azimuth, off the aircraft's heading (rad); `elevation` is its elevation above the horizon.
   * The search scan is stabilised: referenced to the horizon and the heading, so banking or pitching does not tilt it.
   */
  cueAz = 0;
  /** the scan centre follows the bugged (or locked) target; manual slewing stops it, a new pick or recentring resumes */
  follow = true;
  acquiringId: number | null = null;
  acquisition = 0;
  private locked: AircraftEntity | null = null;
  private clock = 0;
  private sweep = 0;
  private lockMiss = 0;
  private requestedId: number | null = null;
  private beforeHmd: RadarMode = 'pd';
  private beforeAcm: RadarMode = 'pd';
  /** the search mode the radar starts in and goes back to when an ACM or helmet lock is released */
  searchMode: RadarMode = 'pd';
  private readonly los = new Vec3();
  private readonly body = new Vec3();
  private readonly velocity = new Vec3();
  private readonly ownVelocity = new Vec3();
  private readonly observed = new Vec3();
  private readonly fwd = new Vec3();
  private readonly stab = { az: 0, el: 0 };

  constructor(readonly self: AircraftEntity) {}
  get config() { return this.self.ac.data.avionics ?? BASIC_COMBAT_SYSTEMS; }
  get hmdAvailable(): boolean { return this.config.hmd === 'standard' || (this.config.hmd === 'optional' && this.self.ac.stores.upgrades.hmd); }
  get modes(): RadarMode[] { return this.config.radar.modes.filter((m) => m !== 'hmd' || this.hmdAvailable); }
  get modeLabel(): string { return this.locked ? `STT ${this.mode === 'src' ? 'SRC' : 'PD'}` : { src: 'SRC', pd: 'SRC PD', tws: 'TWS', acm: 'ACM', vertical: 'ACM V', hmd: 'HMD ACQ' }[this.mode]; }
  get scanWidth(): number { return Math.min(this.self.ac.data.sensors?.radar?.az_deg ?? 60, this.narrow ? 20 : 60) * DEG; }
  get selected(): Track | null { return this.tracks.find((t) => t.targetId === this.selectedId) ?? null; }
  get lock(): AircraftEntity | null { return this.locked; }
  /** a lock request is waiting for detection or acquisition (requestLock again would cancel it) */
  get lockPending(): boolean { return this.requestedId !== null || this.acquiringId !== null; }
  /** Scenario/test setup hook; player and AI use requestLock and acquisition dwell. */
  set lock(value: AircraftEntity | null) { this.locked = value; this.lockMiss = 0; this.requestedId = this.acquiringId = null; this.acquisition = 0; if (value) this.selectedId = value.id; }
  reset(): void {
    this.lock = null; this.radarOn = true; this.mode = this.searchMode; this.source = 'radar'; this.selectedId = this.irstLockId = null;
    this.hmdOn = false; this.tracks.length = this.rwr.length = 0; this.clock = this.sweep = this.elevation = 0; this.rangeScale = 80000; this.narrow = false;
    this.cueAz = 0; this.follow = true;
    this.datalink.length = this.teammates.length = 0; this.datalinkTimer = 0; this.heard.clear();
  }
  /** start in (and return to) this search mode, if the radar has it */
  setSearchMode(mode: RadarMode): void {
    if (!this.modes.includes(mode)) return;
    this.searchMode = this.mode = this.beforeAcm = this.beforeHmd = mode;
  }
  setRadar(on: boolean): void {
    this.radarOn = on;
    if (!on) { this.lock = null; for (const t of this.tracks) { t.radar = false; t.radarAt = -Infinity; t.radarObservation = null; } }
  }
  cycleMode(): void { const modes = this.modes; this.mode = modes[(modes.indexOf(this.mode) + 1) % modes.length]; this.lock = null; this.sweep = 0; if (this.mode === 'hmd') this.hmdOn = true; }
  /** the ACM switch (as in War Thunder): straight into close-combat search, and back to the search mode it left */
  toggleAcm(): void {
    const modes = this.modes;
    if (this.mode === 'acm' || this.mode === 'vertical') this.mode = modes.includes(this.beforeAcm) ? this.beforeAcm : modes[0];
    else if (modes.includes('acm')) { if (this.mode !== 'hmd') this.beforeAcm = this.mode; this.mode = 'acm'; }
    else return;
    this.lock = null; this.sweep = 0;
  }
  cycleSource(): void { if (this.self.ac.data.sensors?.irst) { this.source = this.source === 'radar' ? 'irst' : 'radar'; this.requestedId = null; this.acquisition = 0; } }
  cycleRange(): void { const ranges = [10000, 20000, 40000, 80000, 160000, 320000]; this.rangeScale = ranges[(ranges.indexOf(this.rangeScale) + 1) % ranges.length]; }
  toggleHmd(): void {
    if (!this.hmdAvailable) return;
    this.hmdOn = !this.hmdOn;
    if (!this.hmdOn && this.mode === 'hmd') { this.mode = this.beforeHmd; this.requestedId = null; }
  }
  changeElevation(amount: number): void { this.elevation = clamp(this.elevation + amount, -45 * DEG, 45 * DEG); }
  /** largest scan-centre azimuth: the radar's azimuth limit (the scan is clipped to it, as a real antenna's is) */
  get cueAzLimit(): number { return (this.self.ac.data.sensors?.radar?.az_deg ?? 60) * DEG; }
  /** the azimuth band the search scan covers now: cue ± scan width, clipped to the azimuth limit (rad) */
  scanLo = -Math.PI / 3;
  scanHi = Math.PI / 3;
  /** Move the scan centre by hand (⌘A/⌘D, ⌘W/⌘S): the follow stops until a target is picked again or the scan recentred. */
  slewCue(dAz: number, dEl: number): void {
    this.follow = false;
    this.cueAz = clamp(this.cueAz + dAz, -this.cueAzLimit, this.cueAzLimit);
    this.changeElevation(dEl);
  }
  /** Scan centre back ahead on the horizon; the follow resumes. */
  centerCue(): void { this.cueAz = 0; this.elevation = 0; this.follow = true; }
  selectNext(direction = 1): Track | null {
    const candidates = this.tracks.filter((t) => t[this.source]).sort((a, b) => Math.abs(a.az) - Math.abs(b.az) || a.targetId - b.targetId);
    if (!candidates.length) { this.selectedId = null; return null; }
    const i = candidates.findIndex((t) => t.targetId === this.selectedId);
    const next = candidates[(i + direction + candidates.length) % candidates.length]; this.selectedId = next.targetId;
    this.follow = true;
    return next;
  }
  /**
   * Bearing off the aircraft's heading and elevation above the horizon of a world direction (unit, NED): the
   * stabilised frame the search scan works in. Nose near the vertical (no heading): body axes.
   */
  stabilised(dir: Vec3, out: { az: number; el: number }): { az: number; el: number } {
    const f = this.self.curr.quat.rotate(this.fwd.set(1, 0, 0), this.fwd);
    if (Math.abs(f.z) > 0.95) {
      this.self.curr.quat.rotateInverse(dir, this.fwd);
      out.az = Math.atan2(this.fwd.y, this.fwd.x); out.el = Math.atan2(-this.fwd.z, Math.hypot(this.fwd.x, this.fwd.y));
      return out;
    }
    const a = Math.atan2(dir.y, dir.x) - Math.atan2(f.y, f.x);
    out.az = Math.atan2(Math.sin(a), Math.cos(a));
    out.el = Math.asin(clamp(-dir.z, -1, 1));
    return out;
  }
  requestLock(): void {
    if (this.source === 'irst') {
      if (this.irstLockId !== null) { this.irstLockId = null; return; }
      const t = this.selected ?? this.selectNext(); if (t?.irst) this.irstLockId = t.targetId; return;
    }
    if (this.locked || this.requestedId !== null || this.acquiringId !== null) {
      this.lock = null;
      if (['acm', 'vertical', 'hmd'].includes(this.mode)) this.mode = this.searchMode;
      return;
    }
    if (!this.radarOn) return;
    // a contact picked with [ / ] is locked as such; with none picked, the helmet sight slaves the radar to the pilot's view
    if (this.hmdOn && this.hmdAvailable && this.viewAvailable && !this.selected?.radar) { if (this.mode !== 'hmd') this.beforeHmd = this.mode; this.mode = 'hmd'; this.requestedId = -1; }
    else this.requestedId = (this.selected ?? this.selectNext())?.targetId ?? -1;
    this.acquisition = 0;
  }
  cycleLock(): AircraftEntity | null {
    const c = this.tracks.filter((t) => t.radar).sort((a, b) => Math.hypot(a.az, a.el) - Math.hypot(b.az, b.el));
    const i = c.findIndex((t) => t.target === this.locked); this.lock = c[i + 1]?.target ?? null; return this.locked;
  }
  track(id: number): Track | undefined { return this.tracks.find((t) => t.targetId === id); }
  guidanceSupport(targetId: number): GuidanceSupport | null {
    if (!this.radarOn || !this.self.alive || (this.locked?.id !== targetId && (this.locked || this.mode !== 'tws'))) return null;
    const t = this.track(targetId), o = t?.radarObservation;
    if (!t?.radar || !o) return null;
    const age = this.clock - o.time;
    if (age > this.config.radar.memory_s) return null;
    return { targetId, kind: this.locked?.id === targetId ? 'stt' : 'tws', position: o.position, velocity: o.velocity, age, quality: t.quality };
  }
  observationPosition(t: Track, out = new Vec3()): Vec3 {
    return out.copy(t.position).addScaled(t.velocity, t.state === 'coasting' || this.mode === 'tws' || t.target === this.locked ? Math.min(this.clock - t.lastSeen, this.config.radar.memory_s) : 0);
  }
  update(world: Battlespace, dt = 0.1): void {
    this.clock += dt;
    if (!this.self.alive) { this.lock = null; this.tracks.length = 0; return; }
    const me = this.self, cfg = this.config.radar, radar = this.radarOn ? me.ac.data.sensors?.radar : undefined, irst = me.ac.data.sensors?.irst;
    me.curr.quat.rotate(me.curr.vel, this.ownVelocity);
    const width = this.scanWidth, previous = this.sweep;
    const acmMode = ['acm', 'vertical', 'hmd'].includes(this.mode);
    // follow: the scan centre slews (≤ 90°/s) onto the lock, else the bugged track, where it is now
    const followed = this.locked ? this.track(this.locked.id) : this.selected;
    if (this.follow && radar && !acmMode && followed) {
      const d = this.observationPosition(followed, this.observed).sub(me.curr.pos);
      const st = this.stabilised(d.scale(1 / Math.max(d.length(), 1)), this.stab), step = 90 * DEG * dt;
      this.cueAz = clamp(this.cueAz + clamp(st.az - this.cueAz, -step, step), -this.cueAzLimit, this.cueAzLimit);
      this.elevation = clamp(this.elevation + clamp(st.el - this.elevation, -step, step), -45 * DEG, 45 * DEG);
    }
    this.cueAz = clamp(this.cueAz, -this.cueAzLimit, this.cueAzLimit);
    const centre = acmMode ? 0 : this.cueAz;
    const lo = Math.max(-this.cueAzLimit, centre - width), hi = Math.min(this.cueAzLimit, centre + width);
    this.scanLo = lo; this.scanHi = hi;
    const along = (u: number) => lo + u * (hi - lo);
    // sweep_s is the complete three-bar revisit period, not the duration of each bar.
    this.sweep += dt * 3 / (cfg.sweep_s * (this.narrow ? 0.45 : 1));
    const phase = this.sweep % 1, bar = Math.floor(this.sweep) % 3;
    this.scanAz = along(Math.floor(this.sweep) % 2 ? 1 - phase : phase);
    this.scanEl = this.elevation + (bar - 1) * cfg.searchElevation_deg / 3 * DEG;
    let bestAcquire: AircraftEntity | null = null, bestAngle = Infinity, lockObserved = false;
    for (const target of world.aircraft) {
      if (target === me || !target.alive) continue;
      this.los.copy(target.curr.pos).sub(me.curr.pos); const range = this.los.length(); if (range < 1) continue;
      this.los.scale(1 / range); me.curr.quat.rotateInverse(this.los, this.body);
      const az = Math.atan2(this.body.y, this.body.x), el = Math.atan2(-this.body.z, Math.hypot(this.body.x, this.body.y));
      target.curr.quat.rotate(target.curr.vel, this.velocity);
      const had = this.track(target.id), bodyAngle = Math.acos(clamp(this.body.x, -1, 1)), cueAngle = this.los.dot(this.lookDirection);
      const inHmd = this.hmdAvailable && this.hmdOn && this.viewAvailable && bodyAngle < this.config.hmdLimit_deg * DEG && cueAngle > Math.cos(6 * DEG);
      const inAcq = this.mode === 'hmd' ? inHmd : this.mode === 'vertical' ? Math.abs(az) < 5 * DEG && el > -8 * DEG && el < 50 * DEG : Math.hypot(az, el) < 8 * DEG;
      const acm = acmMode, beam = cfg.beam_deg * DEG;
      // the search scan works in the stabilised frame (bearing off the heading, elevation above the horizon)
      const st = this.stabilised(this.los, this.stab), saz = st.az, sel = st.el;
      const oldAz = along(Math.floor(previous) % 2 ? 1 - previous % 1 : previous % 1);
      const edge = Math.floor(previous) % 2 === 0 ? hi : lo;
      const sweptAz = Math.floor(previous) === Math.floor(this.sweep) ? saz >= Math.min(oldAz, this.scanAz) - beam && saz <= Math.max(oldAz, this.scanAz) + beam : saz >= Math.min(oldAz, this.scanAz, edge) - beam && saz <= Math.max(oldAz, this.scanAz, edge) + beam;
      const scanHit = sweptAz && Math.abs(sel - this.scanEl) <= cfg.searchElevation_deg / 6 * DEG + beam;
      const isLock = target === this.locked;
      let onRadar = false;
      if (radar && range >= cfg.minRange_m && Math.abs(az) <= radar.az_deg * DEG && Math.abs(el) <= radar.el_deg * DEG) {
        const interrogated = isLock || (!this.locked && (acm ? range <= 12000 && inAcq : scanHit || this.requestedId === target.id || this.requestedId === -1 && inAcq));
        if (interrogated) {
          const clutter = this.mode === 'src' ? this.los.z > 0.08 && target.ac.obs.agl < 1800 : this.los.z > Math.sin(2 * DEG) && Math.abs(this.velocity.dot(this.los)) < radar.notch_ms;
          const detectionRange = radarRange(me.ac, target, me.curr.pos) * (isLock ? 1.25 : had?.radar ? 1.15 : 1) * (target.defense?.radarFactor(range) ?? 1);
          onRadar = !clutter && range <= detectionRange;
        }
      }
      let onIrst = false;
      if (irst && Math.abs(az) <= irst.az_deg * DEG && Math.abs(el) <= irst.el_deg * DEG) {
        const toward = target.curr.quat.rotateInverse(this.los.clone().scale(-1));
        onIrst = range <= irst.range_km * 1000 * Math.sqrt(Math.max(irToward(target.ac, toward), 0));
      }
      // the player's eyes follow the view; a bot pilot also checks over the shoulder (all round but a blind cone aft) —
      // with only the 80° ahead it lost its opponent at every merge
      const visualDirection = me.controller ? me.curr.quat.rotate(new Vec3(1, 0, 0)) : this.lookDirection;
      const visual = range <= VISUAL_RANGE && this.los.dot(visualDirection) > Math.cos((me.controller ? 150 : 80) * DEG);
      if (!(onRadar || onIrst || visual) || !lineOfSight(me.ac, me.curr.pos, target.curr.pos)) continue;
      const t = had ?? this.newTrack(target);
      t.position.copy(target.curr.pos); t.velocity.copy(this.velocity); t.lastSeen = this.clock;
      if (onRadar) {
        t.radarAt = this.clock;
        const o = t.radarObservation ?? { position: new Vec3(), velocity: new Vec3(), time: 0 };
        o.position.copy(target.curr.pos); o.velocity.copy(this.velocity); o.time = this.clock; t.radarObservation = o;
        if (isLock) lockObserved = true;
        const want = this.requestedId === target.id || (!this.locked && (acm || this.requestedId === -1) && inAcq);
        const angle = this.mode === 'hmd' ? 1 - cueAngle : Math.hypot(az, el);
        if (want && angle < bestAngle) { bestAcquire = target; bestAngle = angle; }
      }
      if (onIrst) t.irstAt = this.clock;
      if (visual) t.visualAt = this.clock;
    }
    if (this.locked) {
      this.lockMiss = lockObserved ? 0 : this.lockMiss + dt;
      if (!radar || !this.locked.alive || !world.aircraft.includes(this.locked) || this.lockMiss > 0.7) this.lock = null;
    } else if (bestAcquire) {
      if (this.acquiringId !== bestAcquire.id) { this.acquiringId = bestAcquire.id; this.acquisition = 0; }
      this.acquisition += dt / cfg.acquire_s;
      if (this.acquisition >= 1) this.lock = bestAcquire;
    } else { this.acquiringId = null; this.acquisition = 0; }
    for (let i = this.tracks.length - 1; i >= 0; i--) {
      const t = this.tracks[i];
      t.radar = !!radar && this.clock - t.radarAt <= cfg.memory_s; t.irst = this.clock - t.irstAt <= 0.4; t.visual = this.clock - t.visualAt <= 0.3;
      if ((!t.radar && !t.irst && !t.visual) || !t.target.alive || !world.aircraft.includes(t.target)) { this.tracks.splice(i, 1); continue; }
      const age = this.clock - t.lastSeen;
      t.quality = clamp(1 - age / cfg.memory_s, 0, 1); t.state = age > 0.25 ? 'coasting' : 'tracking';
      this.observationPosition(t, this.observed).sub(me.curr.pos); t.range = this.observed.length(); this.observed.scale(1 / Math.max(t.range, 1));
      me.curr.quat.rotateInverse(this.observed, this.body); t.az = Math.atan2(this.body.y, this.body.x); t.el = Math.atan2(-this.body.z, Math.hypot(this.body.x, this.body.y));
      t.closure = -(t.velocity.x - this.ownVelocity.x) * this.observed.x - (t.velocity.y - this.ownVelocity.y) * this.observed.y - (t.velocity.z - this.ownVelocity.z) * this.observed.z;
    }
    const tracked = this.tracks.filter((t) => t.radar).sort((a, b) => a.target === this.locked ? -1 : b.target === this.locked ? 1 : a.range - b.range);
    for (const t of tracked.slice(radar?.tracks ?? 0)) { t.radar = false; t.radarAt = -Infinity; t.radarObservation = null; }
    if (this.irstLockId !== null && !this.track(this.irstLockId)?.irst) this.irstLockId = null;
    if (this.selectedId !== null && !this.track(this.selectedId)) this.selectedId = null;
    // a lock requested on a contact that is gone (shot down, out of memory) is no longer pending: kept, it blocked every
    // later request (a bot's lockPending stayed true for the rest of the fight)
    if (this.requestedId !== null && this.requestedId >= 0 && !this.track(this.requestedId)) this.requestedId = null;
  }
  private newTrack(target: AircraftEntity): Track {
    const t: Track = { target, targetId: target.id, position: new Vec3(), velocity: new Vec3(), radarObservation: null, lastSeen: this.clock,
      radarAt: -Infinity, irstAt: -Infinity, visualAt: -Infinity, radar: false, irst: false, visual: false, quality: 1, state: 'tracking', range: 0, az: 0, el: 0, closure: 0 };
    this.tracks.push(t); return t;
  }
  /** sensor clock (s) */
  get time(): number { return this.clock; }

  /** A datalink track's position now: the donor's observation run on with its velocity. */
  datalinkPosition(t: DatalinkTrack, out = new Vec3()): Vec3 {
    return out.copy(t.position).addScaled(t.velocity, Math.max(0, this.clock - t.time));
  }

  /**
   * Network datalink (every DATALINK_S): teammates fitted with a datalink, within both sets' range, report their
   * own position and the hostiles their radar or IRST holds; those this aircraft's own radar/IRST already hold are
   * left out (correlated). The picture is for awareness only — it gives no missile support.
   */
  updateDatalink(world: Battlespace, dt = 0.1): void {
    this.datalinkTimer -= dt;
    if (this.datalinkTimer > 0) return;
    this.datalinkTimer += DATALINK_S;
    this.datalink.length = this.teammates.length = 0;
    const me = this.self, link = this.config.datalink;
    if (!me.alive || !link) return;
    const own = new Set(this.tracks.filter((t) => t.radar || t.irst).map((t) => t.targetId));
    for (const mate of world.aircraft) {
      const ml = mate.sensors.config.datalink;
      if (mate === me || mate.team !== me.team || !mate.alive || !ml) continue;
      if (Vec3.sub(mate.curr.pos, me.curr.pos).length() > Math.min(link.range_km, ml.range_km) * 1000) continue;
      this.teammates.push({ entity: mate, position: mate.curr.pos.clone(), velocity: mate.curr.quat.rotate(mate.curr.vel), time: this.clock });
      for (const t of mate.sensors.tracks) {
        if (!(t.radar || t.irst) || t.target.team === me.team || !t.target.alive || own.has(t.targetId)) continue;
        const time = this.clock - (mate.sensors.clock - t.lastSeen);
        const have = this.datalink.find((d) => d.targetId === t.targetId);
        if (have && have.time >= time) continue;
        const entry = have ?? { target: t.target, targetId: t.targetId, donor: mate, position: new Vec3(), velocity: new Vec3(), time };
        entry.donor = mate; entry.time = time; entry.position.copy(t.position); entry.velocity.copy(t.velocity);
        if (!have) this.datalink.push(entry);
      }
    }
  }

  updateRwr(world: Battlespace): void {
    this.rwr.length = 0;
    const me = this.self, sensitivity = me.ac.data.sensors?.rwr?.sensitivity;
    if (!me.alive || !sensitivity) { this.heard.clear(); return; }
    for (const e of world.aircraft) {
      if (e === me || !e.alive) continue;
      const radar = e.ac.data.sensors?.radar;
      this.los.copy(me.curr.pos).sub(e.curr.pos); const range = this.los.length(); this.los.scale(1 / Math.max(range, 1));
      e.curr.quat.rotateInverse(this.los, this.body);
      const az = Math.atan2(this.body.y, this.body.x), el = Math.atan2(-this.body.z, Math.hypot(this.body.x, this.body.y));
      const locked = e.sensors.radarOn && e.sensors.lock === me;
      const emitting = !!radar && e.sensors.radarOn && (locked || (!e.sensors.lock && Math.abs(az) <= radar.az_deg * DEG && Math.abs(el) <= radar.el_deg * DEG));
      const heard = emitting && range <= radar!.range_km * 1000 * sensitivity * (radar!.lpi && !locked ? 0.3 : 1.5);
      const jammer = e.defense?.jammerActive && range < 60000;
      if (!heard && !jammer) continue;
      if (!lineOfSight(me.ac, me.curr.pos, e.curr.pos)) continue;
      me.curr.quat.rotateInverse(this.los.scale(-1), this.body);
      const illuminating = locked && world.missiles.some((m) => m.owner === e && m.target === me && m.data.seekerType === 'sarh');
      if (!this.heard.has(e.id)) this.heard.set(e.id, this.clock);
      this.rwr.push({ from: e, az: Math.atan2(this.body.y, this.body.x), locked, name: radar?.name ?? 'JAMMER', level: illuminating ? 'illumination' : locked ? 'track' : jammer ? 'jammer' : 'search', age: this.clock - this.heard.get(e.id)! });
    }
    // an emitter silent for 10 s is new again when it comes back
    for (const r of this.rwr) this.rwrLast.set(r.from.id, this.clock);
    for (const id of [...this.heard.keys()]) if (this.clock - (this.rwrLast.get(id) ?? this.clock) > 10) { this.heard.delete(id); this.rwrLast.delete(id); }
  }
  snapshot() {
    return { radarOn: this.radarOn, mode: this.mode, source: this.source, lock: this.lock?.id ?? null, selectedId: this.selectedId, hmdOn: this.hmdOn, scanAz: this.scanAz, scanEl: this.scanEl, rangeScale: this.rangeScale,
      tracks: this.tracks.map((t) => ({ targetId: t.targetId, position: t.position.toArray(), velocity: t.velocity.toArray(), lastSeen: t.lastSeen, radar: t.radar, irst: t.irst, visual: t.visual, quality: t.quality, state: t.state })) };
  }
}
