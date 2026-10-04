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
}

export function lineOfSight(ac: Aircraft, a: Vec3, b: Vec3): boolean {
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
  scanAz = 0;
  scanEl = 0;
  acquiringId: number | null = null;
  acquisition = 0;
  private locked: AircraftEntity | null = null;
  private clock = 0;
  private sweep = 0;
  private lockMiss = 0;
  private requestedId: number | null = null;
  private beforeHmd: RadarMode = 'pd';
  private readonly los = new Vec3();
  private readonly body = new Vec3();
  private readonly velocity = new Vec3();
  private readonly ownVelocity = new Vec3();
  private readonly observed = new Vec3();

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
    this.lock = null; this.radarOn = true; this.mode = 'pd'; this.source = 'radar'; this.selectedId = this.irstLockId = null;
    this.hmdOn = false; this.tracks.length = this.rwr.length = 0; this.clock = this.sweep = this.elevation = 0; this.rangeScale = 80000; this.narrow = false;
  }
  setRadar(on: boolean): void {
    this.radarOn = on;
    if (!on) { this.lock = null; for (const t of this.tracks) { t.radar = false; t.radarAt = -Infinity; t.radarObservation = null; } }
  }
  cycleMode(): void { const modes = this.modes; this.mode = modes[(modes.indexOf(this.mode) + 1) % modes.length]; this.lock = null; this.sweep = 0; if (this.mode === 'hmd') this.hmdOn = true; }
  cycleSource(): void { if (this.self.ac.data.sensors?.irst) { this.source = this.source === 'radar' ? 'irst' : 'radar'; this.requestedId = null; this.acquisition = 0; } }
  cycleRange(): void { const ranges = [10000, 20000, 40000, 80000, 160000, 320000]; this.rangeScale = ranges[(ranges.indexOf(this.rangeScale) + 1) % ranges.length]; }
  toggleHmd(): void {
    if (!this.hmdAvailable) return;
    this.hmdOn = !this.hmdOn;
    if (!this.hmdOn && this.mode === 'hmd') { this.mode = this.beforeHmd; this.requestedId = null; }
  }
  changeElevation(amount: number): void { this.elevation = clamp(this.elevation + amount, -45 * DEG, 45 * DEG); }
  selectNext(direction = 1): Track | null {
    const candidates = this.tracks.filter((t) => t[this.source]).sort((a, b) => Math.abs(a.az) - Math.abs(b.az) || a.targetId - b.targetId);
    if (!candidates.length) { this.selectedId = null; return null; }
    const i = candidates.findIndex((t) => t.targetId === this.selectedId);
    const next = candidates[(i + direction + candidates.length) % candidates.length]; this.selectedId = next.targetId; return next;
  }
  requestLock(): void {
    if (this.source === 'irst') {
      if (this.irstLockId !== null) { this.irstLockId = null; return; }
      const t = this.selected ?? this.selectNext(); if (t?.irst) this.irstLockId = t.targetId; return;
    }
    if (this.locked || this.requestedId !== null || this.acquiringId !== null) {
      this.lock = null;
      if (['acm', 'vertical', 'hmd'].includes(this.mode)) this.mode = 'pd';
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
    // sweep_s is the complete three-bar revisit period, not the duration of each bar.
    this.sweep += dt * 3 / (cfg.sweep_s * (this.narrow ? 0.45 : 1));
    const phase = this.sweep % 1, bar = Math.floor(this.sweep) % 3;
    this.scanAz = ((Math.floor(this.sweep) % 2 ? 1 - phase : phase) * 2 - 1) * width;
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
      const acm = ['acm', 'vertical', 'hmd'].includes(this.mode), beam = cfg.beam_deg * DEG;
      const oldAz = ((Math.floor(previous) % 2 ? 1 - previous % 1 : previous % 1) * 2 - 1) * width;
      const edge = Math.floor(previous) % 2 === 0 ? width : -width;
      const sweptAz = Math.floor(previous) === Math.floor(this.sweep) ? az >= Math.min(oldAz, this.scanAz) - beam && az <= Math.max(oldAz, this.scanAz) + beam : az >= Math.min(oldAz, this.scanAz, edge) - beam && az <= Math.max(oldAz, this.scanAz, edge) + beam;
      const scanHit = sweptAz && Math.abs(el - this.scanEl) <= cfg.searchElevation_deg / 6 * DEG + beam;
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
  }
  private newTrack(target: AircraftEntity): Track {
    const t: Track = { target, targetId: target.id, position: new Vec3(), velocity: new Vec3(), radarObservation: null, lastSeen: this.clock,
      radarAt: -Infinity, irstAt: -Infinity, visualAt: -Infinity, radar: false, irst: false, visual: false, quality: 1, state: 'tracking', range: 0, az: 0, el: 0, closure: 0 };
    this.tracks.push(t); return t;
  }
  updateRwr(world: Battlespace): void {
    this.rwr.length = 0;
    const me = this.self, sensitivity = me.ac.data.sensors?.rwr?.sensitivity;
    if (!me.alive || !sensitivity) return;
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
      this.rwr.push({ from: e, az: Math.atan2(this.body.y, this.body.x), locked, name: radar?.name ?? 'JAMMER', level: illuminating ? 'illumination' : locked ? 'track' : jammer ? 'jammer' : 'search' });
    }
  }
  snapshot() {
    return { radarOn: this.radarOn, mode: this.mode, source: this.source, lock: this.lock?.id ?? null, selectedId: this.selectedId, hmdOn: this.hmdOn, scanAz: this.scanAz, scanEl: this.scanEl, rangeScale: this.rangeScale,
      tracks: this.tracks.map((t) => ({ targetId: t.targetId, position: t.position.toArray(), velocity: t.velocity.toArray(), lastSeen: t.lastSeen, radar: t.radar, irst: t.irst, visual: t.visual, quality: t.quality, state: t.state })) };
  }
}
