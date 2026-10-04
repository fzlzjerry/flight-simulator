import type { AircraftEntity, Battlespace } from './Battlespace';
import type { Station } from '../stores/Stores';
import { Vec3 } from '../math/vec3';
import { clamp, DEG } from '../units';
import { lineOfSight, type Track } from './Sensors';
import { COMBAT, missileProfile } from './tuning';
import { seekerRange, slewDirection } from './seeker';
import { launchZone } from './LaunchZone';

export interface LaunchSolution {
  station: Station | null;
  target: AircraftEntity | null;
  ready: boolean;
  reason: string;
  range: number;
  /**
   * Advisory only (a lock outside it may still be launched, at the pilot's risk): the launch zone for the present
   * geometry — the reach against a target holding course, and the no-escape range against one that turns and runs.
   */
  rMax: number;
  rNe: number;
  /** beyond rMax */
  marginal: boolean;
  offAxis?: number;
  cue?: 'nose' | 'hmd' | 'radar' | 'irst';
  support?: 'tws' | 'stt' | 'none';
}
interface PendingLaunch { station: Station; target: AircraftEntity; elapsed: number; autoBay: string | null; }

export class WeaponControl {
  selectedId: string | null = null;
  cooldown = 0;
  pending: PendingLaunch | null = null;
  seekerOn = false;
  warmup = 0;
  lockProgress = 0;
  acquired: AircraftEntity | null = null;
  /** Seeker direction in the launching aircraft's body axes. */
  readonly seekerDirection = new Vec3(1, 0, 0);
  private armedId: string | null = null;
  private activeFor = 0;
  private closeBay: { id: string; left: number } | null = null;
  private preparationBay: string | null = null;
  currentSolution: LaunchSolution = { station: null, target: null, ready: false, reason: 'SEEKER OFF', range: 0, rMax: 0, rNe: 0, marginal: false };
  message = '';
  messageFor = 0;
  private typesVersion = -1;
  private readonly cachedTypes: string[] = [];
  constructor(readonly self: AircraftEntity) {}

  get types(): readonly string[] {
    const stores = this.self.ac.stores;
    if (this.typesVersion !== stores.version) {
      this.typesVersion = stores.version; this.cachedTypes.length = 0;
      for (const s of stores.stations) if (s.weapon && !this.cachedTypes.includes(s.weapon.id)) this.cachedTypes.push(s.weapon.id);
    }
    return this.cachedTypes;
  }
  get station(): Station | null {
    const stations = this.self.ac.stores.stations;
    return (this.selectedId ? stations.find((s) => s.weapon?.id === this.selectedId) : null) ?? stations.find((s) => s.weapon !== null) ?? null;
  }
  get count(): number {
    const id = this.station?.weapon?.id;
    return id ? this.self.ac.stores.stations.filter((s) => s.weapon?.id === id).length : 0;
  }
  get seekerState(): 'off' | 'preparing' | 'search' | 'track' | 'locked' {
    if (!this.seekerOn) return 'off';
    if (this.warmup < 1) return 'preparing';
    return this.lockProgress >= 1 ? 'locked' : this.acquired ? 'track' : 'search';
  }

  cycle(): void {
    this.cancel(''); this.disableSeeker();
    const types = this.types;
    this.selectedId = types[(types.indexOf(this.station?.weapon?.id ?? '') + 1) % types.length] ?? null;
    this.messageFor = 0;
  }
  select(id: string): void {
    if (id === this.station?.weapon?.id || !this.types.includes(id)) return;
    this.cancel(''); this.disableSeeker(); this.selectedId = id;
  }
  reset(): void {
    this.cancel(''); this.disableSeeker(); this.selectedId = null;
    this.cooldown = this.messageFor = 0; this.message = ''; this.closeBay = null;
  }
  toggleSeeker(): void {
    if (this.seekerOn) { this.cancel('LAUNCH CANCELLED'); this.disableSeeker(); return; }
    const w = this.station?.weapon;
    if (!w || !this.self.alive) return;
    this.selectedId = w.id;
    this.seekerOn = true; this.armedId = w.id; this.warmup = this.activeFor = this.lockProgress = 0;
    this.seekerDirection.set(1, 0, 0); this.acquired = null; this.messageFor = 0;
    const bay = this.self.ac.stores.bays.find((b) => b.id === this.station?.bay);
    if (w.seekerType === 'ir' && bay && bay.want === 0) { this.preparationBay = bay.id; this.self.ac.stores.setBay(bay.id, true); }
  }
  private disableSeeker(): void {
    if (this.preparationBay) this.self.ac.stores.setBay(this.preparationBay, false);
    this.preparationBay = null;
    this.seekerOn = false; this.armedId = null; this.acquired = null; this.lockProgress = this.warmup = this.activeFor = 0;
    this.seekerDirection.set(1, 0, 0);
  }

  /** Sensor geometry and launch interlocks, without the preparation/acquisition timers. */
  candidate(world: Battlespace, station = this.station, target?: AircraftEntity): LaunchSolution {
    const no = (reason: string): LaunchSolution => ({ station, target: target ?? null, ready: false, reason, range: 0, rMax: 0, rNe: 0, marginal: false });
    const self = this.self;
    if (!self.alive) return no('AIRCRAFT DISABLED');
    if (!station?.weapon) return no('NO MISSILES');
    if (self.ac.wow > 0 || self.ac.obs.agl < 20) return no('LAUNCH INHIBITED — ON GROUND');
    if (world.missiles.length >= COMBAT.launch.maxMissiles) return no('LAUNCH INHIBITED');
    const w = station.weapon, p = missileProfile(w);
    const sensors = self.sensors;
    const nose = self.curr.quat.rotate(new Vec3(1, 0, 0));
    const { cue, helmet, track: cueTrack, direction } = this.cueing(w.seekerType);
    // A running seeker searches where it actually points (the HUD circle), not where it is being slewed to.
    const searchDirection = this.seekerOn && station === this.station ? self.curr.quat.rotate(this.seekerDirection) : direction;
    if (w.seekerType === 'ir' && station.bay) {
      const bay = self.ac.stores.bays.find((b) => b.id === station.bay);
      if (bay && (bay.want === 0 || bay.open < 0.99)) return no('OPEN BAY FOR IR ACQUISITION');
    }
    if (!target) {
      if (w.seekerType !== 'ir') target = sensors.source === 'radar' ? sensors.lock ?? sensors.selected?.target : undefined;
      else {
        const candidates = world.aircraft.filter((e) => e !== self && e.alive).map((e) => {
          const v = Vec3.sub(e.curr.pos, self.curr.pos), range = v.length();
          v.scale(1 / Math.max(range, 1));
          return { e, range, dot: searchDirection.dot(v), noseDot: nose.dot(v) };
        }).filter((t) => t.range <= seekerRange(w, p, t.e, self.curr.pos)
          && t.noseDot >= Math.cos(Math.min(p.gimbal_deg, helmet && t.e !== this.acquired ? sensors.config.hmdLimit_deg : p.gimbal_deg) * DEG)
          && (t.e === this.acquired || t.dot >= Math.cos(p.scan_deg * DEG))
          && lineOfSight(self.ac, self.curr.pos, t.e.curr.pos));
        candidates.sort((a, b) => a.e === cueTrack?.target ? -1 : b.e === cueTrack?.target ? 1 : a.e === this.acquired ? -1 : b.e === this.acquired ? 1 : b.dot - a.dot);
        target = candidates[0]?.e;
      }
    }
    if (!target || !target.alive || !world.aircraft.includes(target)) return no(w.seekerType === 'ir' ? 'SEEKER SEARCH' : 'RADAR LOCK REQUIRED');
    const support = sensors.guidanceSupport(target.id);
    if (w.seekerType !== 'ir' && (!support || sensors.source !== 'radar')) return no('RADAR LOCK REQUIRED');
    if (w.seekerType === 'sarh' && support?.kind !== 'stt') return no('STT ILLUMINATION REQUIRED');
    if (w.seekerType === 'arh') {
      const channels = new Set(world.missiles.filter((m) => m.owner === self && m.data.seekerType === 'arh' && !m.active && !m.linkReleased && !m.dead).map((m) => m.target.id));
      if (!channels.has(target.id) && channels.size >= sensors.config.radar.supportChannels) return no('DATALINK CHANNELS FULL');
    }
    const targetPosition = w.seekerType !== 'ir' && support ? support.position.clone().addScaled(support.velocity, support.age) : target.curr.pos;
    const los = Vec3.sub(targetPosition, self.curr.pos), range = los.length();
    if (range < p.minRange_m) return no('TOO CLOSE');
    if (w.seekerType === 'ir' && range > seekerRange(w, p, target, self.curr.pos)) return no('NO IR ACQUISITION');
    if (nose.dot(los.scale(1 / Math.max(range, 1))) < Math.cos(p.gimbal_deg * DEG)) return no('OUTSIDE SEEKER LIMIT');
    if (!lineOfSight(self.ac, self.curr.pos, targetPosition)) return no('TERRAIN MASKED');
    const targetVelocity = support && w.seekerType !== 'ir' ? support.velocity : target.curr.quat.rotate(target.curr.vel);
    const offAxis = Math.acos(clamp(nose.dot(los), -1, 1)) / DEG;
    // the missile flies between the two altitudes; an off-boresight launch spends energy turning onto the target
    const zone = launchZone(w, -(self.curr.pos.z + targetPosition.z) / 2, self.ac.obs.V, targetVelocity.dot(los), targetVelocity.length(), station.launch !== 'rail');
    const offBore = clamp(1 - offAxis / 150, 0.4, 1), rMax = zone.rMax * offBore, rNe = zone.rNe * offBore;
    return { station, target, ready: true, reason: range > rMax ? 'RANGE MARGINAL' : 'LOCK', range, rMax, rNe, marginal: range > rMax, offAxis, cue, support: support?.kind ?? 'none' };
  }

  /**
   * Where the seeker is cued (world direction): the helmet line for an IR seeker when the helmet sight is on, else a
   * designated radar/IRST track, else the boresight.
   */
  private cueing(seekerType: string): { cue: 'nose' | 'hmd' | 'radar' | 'irst'; helmet: boolean; track: Track | undefined; direction: Vec3 } {
    const self = this.self, sensors = self.sensors;
    const helmet = seekerType === 'ir' && sensors.hmdOn && sensors.hmdAvailable && sensors.viewAvailable;
    const track = sensors.source === 'irst' ? sensors.track(sensors.irstLockId ?? sensors.selectedId ?? -1) : sensors.track(sensors.lock?.id ?? (sensors.mode === 'tws' ? sensors.selectedId : null) ?? -1);
    if (helmet) return { cue: 'hmd', helmet, track, direction: sensors.lookDirection.clone() };
    if (track) return { cue: sensors.source, helmet, track, direction: sensors.observationPosition(track).sub(self.curr.pos).normalize() };
    return { cue: 'nose', helmet, track, direction: self.curr.quat.rotate(new Vec3(1, 0, 0)) };
  }

  /** With nothing acquired, the seeker slews toward its cue, held inside its gimbal (and the helmet's) limit. */
  private slaveSeeker(seekerType: string, p: ReturnType<typeof missileProfile>, dt: number): void {
    const { helmet, direction } = this.cueing(seekerType);
    const desired = this.self.curr.quat.rotateInverse(direction);
    const limit = Math.min(p.gimbal_deg, helmet ? this.self.sensors.config.hmdLimit_deg : p.gimbal_deg) * DEG;
    if (desired.x < Math.cos(limit)) {
      const side = Math.hypot(desired.y, desired.z);
      if (side < 1e-6) return;
      desired.set(Math.cos(limit), Math.sin(limit) * desired.y / side, Math.sin(limit) * desired.z / side);
    }
    slewDirection(this.seekerDirection, desired, p.trackRate_degs * DEG * dt);
  }

  solution(world: Battlespace, station = this.station, target?: AircraftEntity): LaunchSolution {
    // Idle/cooling hardware has no fire-control solution. Avoid scanning the world at 240 Hz for an off seeker.
    const idle = (reason: string): LaunchSolution => ({ station, target: null, ready: false, reason, range: 0, rMax: 0, rNe: 0, marginal: false });
    if (!this.self.alive) return idle('AIRCRAFT DISABLED');
    if (!station?.weapon) return idle('NO MISSILES');
    if (this.cooldown > 0) return idle('LAUNCHER CYCLING');
    if (!this.seekerOn) return idle('SEEKER OFF');
    if (this.warmup < 1) return idle('SEEKER PREPARING');
    const c = this.candidate(world, station, target);
    const no = (reason: string): LaunchSolution => ({ ...c, ready: false, reason });
    if (!c.ready) return c;
    if (this.acquired !== c.target || this.lockProgress < 1) return no('ACQUIRING');
    return c;
  }

  request(world: Battlespace): boolean {
    if (this.pending) return false;
    // First press prepares, it does not silently queue a future shot.
    if (!this.seekerOn && this.self.alive && this.station) { this.toggleSeeker(); return false; }
    const s = this.solution(world);
    if (!s.ready || !s.station || !s.target) { this.notify(s.reason); return false; }
    const bay = this.self.ac.stores.bays.find((b) => b.id === s.station!.bay);
    const autoBay = bay && (bay.want === 0 || this.preparationBay === bay.id) ? bay.id : null;
    if (bay) this.self.ac.stores.setBay(bay.id, true);
    this.pending = { station: s.station, target: s.target, elapsed: 0, autoBay };
    this.notify(bay && bay.open < 1 ? 'OPENING BAY' : 'LAUNCH QUEUED'); return true;
  }
  cancel(reason: string): void {
    if (this.pending?.autoBay) this.self.ac.stores.setBay(this.pending.autoBay, false);
    this.pending = null; if (reason) this.notify(reason);
  }

  step(dt: number, world: Battlespace): void {
    this.cooldown = Math.max(0, this.cooldown - dt); this.messageFor = Math.max(0, this.messageFor - dt);
    const weapon = this.station?.weapon;
    if (this.seekerOn && (!weapon || weapon.id !== this.armedId || !this.self.alive)) this.disableSeeker();
    if (this.seekerOn && weapon) {
      const p = missileProfile(weapon);
      this.activeFor += dt; this.warmup = Math.min(1, this.warmup + dt / p.warmup_s);
      if (this.activeFor > COMBAT.guidance.seekerTimeout_s) { this.cancel('SEEKER TIMEOUT'); this.disableSeeker(); }
      else {
        const c = this.warmup >= 1 ? this.candidate(world) : null;
        if (c?.ready && c.target) {
          const support = weapon.seekerType === 'ir' ? null : this.self.sensors.guidanceSupport(c.target.id);
          const observed = support ? support.position.clone().addScaled(support.velocity, support.age) : c.target.curr.pos;
          const direction = this.self.curr.quat.rotateInverse(Vec3.sub(observed, this.self.curr.pos).normalize());
          if (this.acquired !== c.target) { this.lockProgress = 0; this.acquired = c.target; }
          slewDirection(this.seekerDirection, direction, p.trackRate_degs * DEG * dt);
          const inView = this.seekerDirection.dot(direction) >= Math.cos(p.fov_deg * DEG);
          this.lockProgress = clamp(this.lockProgress + (inView ? dt / p.lock_s : -dt * 4), 0, 1);
        } else { this.acquired = null; this.lockProgress = 0; this.slaveSeeker(weapon.seekerType, p, dt); }
      }
    }
    if (this.closeBay) {
      this.closeBay.left -= dt;
      if (this.closeBay.left <= 0 && this.pending?.station.bay !== this.closeBay.id) {
        this.self.ac.stores.setBay(this.closeBay.id, false); this.closeBay = null;
      }
    }
    this.currentSolution = this.solution(world);
    const p = this.pending;
    if (!p) return;
    p.elapsed += dt;
    const s = this.solution(world, p.station, p.target);
    if (!s.ready || p.elapsed > COMBAT.launch.queueTimeout_s) { this.cancel(s.ready ? 'LAUNCH CANCELLED' : s.reason); return; }
    const bay = this.self.ac.stores.bays.find((b) => b.id === p.station.bay);
    if (bay && (bay.want === 0 || bay.open < 0.99)) { if (bay.want === 0) this.cancel('LAUNCH CANCELLED'); return; }
    const weaponReleased = this.self.ac.releaseStore(p.station.id);
    if (weaponReleased) {
      world.launch(this.self, p.target, weaponReleased, p.station);
      this.cooldown = COMBAT.launch.cooldown_s; this.notify(`${weaponReleased.id.toUpperCase()} AWAY`);
      if (p.autoBay) this.closeBay = { id: p.autoBay, left: COMBAT.launch.bayCloseDelay_s };
      this.preparationBay = null;
      this.disableSeeker();
    }
    this.pending = null;
  }
  private notify(message: string): void { this.message = message; this.messageFor = 2.5; }
}
