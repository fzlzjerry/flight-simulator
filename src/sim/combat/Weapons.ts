import type { AircraftEntity, Battlespace } from './Battlespace';
import { stationMassKg, type JettisonMode, type JettisonedWeapon, type Station } from '../stores/Stores';
import type { RackId } from '../stores/racks';
import { Quat } from '../math/quat';
import { Vec3 } from '../math/vec3';
import { clamp, DEG } from '../units';
import { lineOfSight, type Track } from './Sensors';
import { COMBAT, missileProfile } from './tuning';
import { seekerRange, slewDirection } from './seeker';
import { launchZone } from './LaunchZone';
import type { LaunchCueSource, LaunchMode, MissileLaunchOptions } from './Missile';

export interface LaunchSolution {
  station: Station | null;
  target: AircraftEntity | null;
  designatedId: number | null;
  mode: LaunchMode;
  ready: boolean;
  reason: string;
  range: number;
  rMax: number;
  rNe: number;
  marginal: boolean;
  friendly: boolean;
  warning: string;
  offAxis?: number;
  cue?: LaunchCueSource;
  source?: LaunchCueSource;
  support?: 'tws' | 'stt' | 'datalink' | 'irst' | 'none';
  cuePosition?: Vec3 | null;
  cueVelocity?: Vec3 | null;
  cueDirection?: Vec3;
}
interface PendingLaunch {
  station: Station; target: AircraftEntity | null; designatedId: number | null; mode: LaunchMode; elapsed: number; autoBay: string | null;
  latchedCue?: { direction: Vec3; position: Vec3 | null; velocity: Vec3 | null; source: LaunchCueSource };
}
interface Cue { cue: LaunchCueSource; helmet: boolean; track: Track | undefined; direction: Vec3; }

export interface JettisonResult {
  count: number;
  mass_kg: number;
  items: readonly JettisonedWeapon[];
  reason: 'released' | 'empty' | 'ground' | 'disabled';
  message: string;
}
export interface WeaponStationStatus {
  id: string;
  storeId: string | null;
  name: string;
  kind: 'missile' | 'bomb' | 'equipment' | 'empty';
  external: boolean;
  /** The physical next-launch station, rather than every station carrying the selected weapon type. */
  selected: boolean;
  pending: boolean;
  bay: string | null;
  bayOpen: number | null;
  mass_kg: number;
  count: number;
  rackId: RackId | null;
  pylonMounted: boolean;
  launch: Station['launch'];
}

export class WeaponControl {
  selectedId: string | null = null;
  launchMode: LaunchMode = 'normal';
  cooldown = 0;
  pending: PendingLaunch | null = null;
  seekerOn = false;
  warmup = 0;
  lockProgress = 0;
  acquired: AircraftEntity | null = null;
  readonly seekerDirection = new Vec3(1, 0, 0);
  /** the airframe's attitude at the last step (the tracking head is held in space across the jet's rotation) */
  private readonly headAttitude = new Quat();
  private armedId: string | null = null;
  private activeFor = 0;
  private closeBay: { id: string; left: number } | null = null;
  private preparationBay: string | null = null;
  /** J-20 signature closed-door trapeze rail: once the side bay opens and swings the PL-10 out, the door closes behind the rail. */
  private trapezeExtendedBay: string | null = null;
  currentSolution: LaunchSolution = this.emptySolution('SEEKER OFF', null);
  message = '';
  messageFor = 0;
  private typesVersion = -1;
  private readonly cachedTypes: string[] = [];
  constructor(readonly self: AircraftEntity) {}

  private emptySolution(reason: string, station: Station | null = this.station): LaunchSolution {
    return { station, target: null, designatedId: null, mode: this.launchMode, ready: false, reason, range: 0, rMax: 0, rNe: 0, marginal: false, friendly: false, warning: '' };
  }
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
    const typeId = (this.selectedId && stations.some((s) => s.weapon?.id === this.selectedId))
      ? this.selectedId
      : stations.find((s) => s.weapon !== null)?.weapon?.id ?? null;
    if (!typeId) return null;
    const candidates = stations.filter((s) => s.weapon?.id === typeId);
    if (candidates.length <= 1) return candidates[0] ?? null;
    // SMS balanced alternating release: outboard-first when symmetric (ignoring mm-scale model offset),
    // exact opposite side to restore lateral CG when asymmetric.
    let lateralMoment = 0;
    for (const s of stations) {
      const m = stationMassKg(s);
      if (m > 0) lateralMoment += m * s.pos.y;
    }
    const absMoment = Math.abs(lateralMoment);
    if (absMoment < 25) return candidates[0];
    let best = candidates[0], bestResidual = Infinity;
    for (const s of candidates) {
      const residual = Math.abs(lateralMoment - s.weapon!.mass_kg * s.pos.y);
      if (residual < bestResidual - 1e-4) { bestResidual = residual; best = s; }
    }
    return bestResidual < absMoment ? best : candidates[0];
  }
  get count(): number {
    const id = this.station?.weapon?.id;
    return id ? this.self.ac.stores.stations.reduce((sum, s) => sum + (s.weapon?.id === id ? Math.max(1, s.count) : 0), 0) : 0;
  }
  /** Own-aircraft inventory, in the stable station order from the aircraft data. No mutable store references escape. */
  stationStatus(): readonly WeaponStationStatus[] {
    const stores = this.self.ac.stores, selected = this.station;
    return stores.stations.map((station) => ({
      id: station.id, storeId: station.store?.id ?? null, name: station.store?.name ?? (station.rack ? `${station.rack.name} (Empty)` : 'Empty'),
      kind: station.store?.kind ?? 'empty',
      external: station.bay === null, selected: station === selected, pending: station === this.pending?.station,
      bay: station.bay, bayOpen: station.bay === null ? null : stores.bays.find((bay) => bay.id === station.bay)?.open ?? 0,
      mass_kg: stationMassKg(station), count: station.count, rackId: station.rack?.id ?? null, pylonMounted: station.pylonMounted,
      launch: station.launch,
    }));
  }

  /** Cancels the attack before removing stores, so a queued release can never launch a jettisoned missile. */
  jettisonExternal(mode: JettisonMode = 'all', world?: Battlespace): JettisonResult {
    const stores = this.self.ac.stores;
    const refuse = (reason: Exclude<JettisonResult['reason'], 'released'>, message: string): JettisonResult => {
      this.notify(message); return { count: 0, mass_kg: 0, items: [], reason, message };
    };
    if (!this.self.alive) return refuse('disabled', 'JETTISON UNAVAILABLE — AIRCRAFT DISABLED');
    if (this.self.ac.wow > 0) return refuse('ground', 'JETTISON INHIBITED — ON GROUND');
    if (!stores.jettisonableExternalStores(mode).length) {
      const label = mode === 'tanks' ? 'DROP TANKS' : mode === 'a2g' ? 'A/G STORES' : 'EXTERNAL STORES';
      return refuse('empty', `NO JETTISONABLE ${label}`);
    }
    const previousType = this.station?.weapon?.id;
    const cgBefore = this.self.ac.massModel.cg.clone();
    this.cancel(''); this.disableSeeker();
    if (this.closeBay) { stores.setBay(this.closeBay.id, false); this.closeBay = null; }
    const items = stores.jettisonExternalWeapons(mode);
    this.self.ac.massModel.setStores(stores.masses);
    if (world) {
      for (const item of items) world.ground.addDebris(this.self, item, cgBefore);
    }
    this.selectedId = previousType && this.types.includes(previousType) ? previousType : this.types[0] ?? null;
    this.normalForSelectedWeapon();
    this.currentSolution = this.emptySolution(this.station ? 'SEEKER OFF' : 'NO MISSILES');
    const mass_kg = items.reduce((sum, item) => sum + item.mass_kg, 0);
    const label = mode === 'tanks' ? 'DROP TANKS' : mode === 'a2g' ? 'A/G STORES' : 'EXTERNAL STORES';
    const message = `JETTISONED ${items.length} ${label}`;
    this.notify(message);
    return { count: items.length, mass_kg, items, reason: 'released', message };
  }
  get launchModes(): readonly LaunchMode[] {
    const station = this.station;
    return station?.weapon ? missileProfile(station.weapon).modes.filter((mode) => mode !== 'datalink' || !!this.self.sensors.config.datalink) : ['normal'];
  }
  cycleLaunchMode(): void {
    const modes = this.launchModes;
    this.setLaunchMode(modes[(modes.indexOf(this.launchMode) + 1) % modes.length]);
  }
  setLaunchMode(mode: LaunchMode): boolean {
    if (!this.launchModes.includes(mode)) return false;
    if (mode === this.launchMode) return true;
    this.cancel(''); this.disableSeeker(); this.launchMode = mode;
    if (mode === 'datalink') this.self.sensors.source = 'datalink';
    else if (mode === 'hoj') this.self.sensors.source = 'emitter';
    else if (mode === 'normal') this.normalForSelectedWeapon();
    this.notify(`${mode.toUpperCase()} MODE`); return true;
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
    this.normalForSelectedWeapon(); this.messageFor = 0;
  }
  select(id: string): void {
    if (id === this.station?.weapon?.id || !this.types.includes(id)) return;
    this.cancel(''); this.disableSeeker(); this.selectedId = id; this.normalForSelectedWeapon();
  }
  private normalForSelectedWeapon(): void {
    this.launchMode = 'normal';
    const weapon = this.station?.weapon;
    // A weapon change is explicit. Radar rounds leave special cue sources; IR retains the pilot's passive/HMD cue.
    if (weapon && weapon.seekerType !== 'ir') this.self.sensors.source = 'radar';
  }
  reset(): void {
    this.cancel(''); this.disableSeeker(); this.selectedId = null; this.launchMode = 'normal';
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
    if (w.seekerType === 'ir' && this.launchMode === 'normal' && bay && bay.want === 0) {
      this.preparationBay = bay.id; this.self.ac.stores.setBay(bay.id, true);
    }
  }
  private disableSeeker(): void {
    if (this.preparationBay) this.self.ac.stores.setBay(this.preparationBay, false);
    if (this.trapezeExtendedBay) this.self.ac.stores.setBay(this.trapezeExtendedBay, false);
    this.preparationBay = null;
    this.trapezeExtendedBay = null;
    this.seekerOn = false; this.armedId = null; this.acquired = null; this.lockProgress = this.warmup = this.activeFor = 0;
    this.seekerDirection.set(1, 0, 0);
  }

  /** All modes pass the same hardware interlocks. Loss of a cue never changes the chosen mode. */
  candidate(world: Battlespace, station = this.station, target?: AircraftEntity | null, designatedId?: number | null): LaunchSolution {
    const no = (reason: string): LaunchSolution => ({ ...this.emptySolution(reason, station), target: target ?? null, designatedId: designatedId ?? target?.id ?? null });
    const self = this.self;
    if (!self.alive) return no('AIRCRAFT DISABLED');
    if (!station?.weapon) return no('NO MISSILES');
    if (self.ac.wow > 0 || self.ac.obs.agl < 20) return no('LAUNCH INHIBITED — ON GROUND');
    if (world.missiles.length >= COMBAT.launch.maxMissiles) return no('LAUNCH INHIBITED');
    const w = station.weapon, p = missileProfile(w), mode = this.launchMode, sensors = self.sensors;
    if (!p.modes.includes(mode) || mode === 'datalink' && !sensors.config.datalink) return no('MODE UNAVAILABLE');
    const nose = self.curr.quat.rotate(new Vec3(1, 0, 0));
    const aimed = this.cueing(w.seekerType);
    let source: LaunchCueSource = aimed.cue, direction = aimed.direction;
    let position: Vec3 | null = null, velocity: Vec3 | null = null;
    let support: ReturnType<typeof sensors.guidanceSupport> = null;
    let id: number | null = designatedId ?? target?.id ?? null;

    if (mode === 'boresight') {
      target = null; id = null; source = 'nose'; direction = nose;
    } else if (mode === 'hoj') {
      const bearing = designatedId !== undefined && designatedId !== null ? sensors.bearingContact(designatedId, 'jammer') : sensors.selectedBearing;
      if (sensors.source !== 'emitter' || !bearing || bearing.kind !== 'jammer') return no('JAMMER BEARING REQUIRED');
      target = null; id = bearing.targetId; source = 'emitter'; direction = bearing.direction.clone();
    } else if (mode === 'datalink') {
      id = designatedId ?? target?.id ?? sensors.selectedId;
      if (id === null) return no('TEAM TRACK REQUIRED');
      target = world.airTargets().find((e) => e.id === id) ?? null;
      support = sensors.guidanceSupport(id, true);
      if (!support) return no('TEAM CUE EXPIRED');
      position = support.position.clone().addScaled(support.velocity, support.age); velocity = support.velocity.clone();
      direction = Vec3.sub(position, self.curr.pos).normalize(); source = support.kind === 'datalink' ? 'datalink' : 'radar';
    } else if (mode === 'loal') {
      const linkId = designatedId ?? target?.id ?? (sensors.source === 'datalink' ? sensors.selectedId : null);
      const linkSupport = linkId !== null && sensors.config.datalink ? sensors.guidanceSupport(linkId, true, false) : null;
      const track = designatedId !== undefined && designatedId !== null ? sensors.track(designatedId) : aimed.track;
      const trackPos = track && (track.radar || track.irst) ? sensors.observationPosition(track) : null;
      const trackDir = trackPos ? Vec3.sub(trackPos, self.curr.pos).normalize() : null;
      if (sensors.source === 'datalink' && linkSupport) {
        position = linkSupport.position.clone().addScaled(linkSupport.velocity, linkSupport.age);
        velocity = linkSupport.velocity.clone();
        id = linkSupport.targetId;
        target = world.airTargets().find((e) => e.id === id) ?? null;
        direction = Vec3.sub(position, self.curr.pos).normalize();
        source = linkSupport.kind === 'datalink' ? 'datalink' : 'radar';
        support = linkSupport;
      } else if (track && trackPos && trackDir && (!aimed.helmet || trackDir.dot(aimed.direction) >= Math.cos(15 * DEG))) {
        position = trackPos; velocity = track.velocity.clone(); id = track.targetId; target = track.target;
        direction = trackDir;
        source = aimed.helmet ? 'hmd' : track.radar ? 'radar' : 'irst';
        support = sensors.guidanceSupport(id, !!sensors.config.datalink, true);
      } else if (aimed.helmet) {
        target = null; id = null; source = 'hmd';
      } else if (linkSupport) {
        position = linkSupport.position.clone().addScaled(linkSupport.velocity, linkSupport.age);
        velocity = linkSupport.velocity.clone();
        id = linkSupport.targetId;
        target = world.airTargets().find((e) => e.id === id) ?? null;
        direction = Vec3.sub(position, self.curr.pos).normalize();
        source = 'datalink';
        support = linkSupport;
      } else return no('LOAL CUE REQUIRED');
    } else {
      const searchDirection = this.seekerOn && station === this.station ? self.curr.quat.rotate(this.seekerDirection) : direction;
      if (w.seekerType === 'ir' && station.bay) {
        const bay = self.ac.stores.bays.find((b) => b.id === station.bay);
        const extendedOutside = this.trapezeExtendedBay === station.bay && station.launch === 'trapeze';
        if (bay && !extendedOutside && (bay.want === 0 || bay.open < 0.99)) return no('OPEN BAY FOR IR ACQUISITION');
      }
      if (!target) {
        if (w.seekerType !== 'ir') target = sensors.source === 'radar' ? sensors.lock ?? sensors.selected?.target : undefined;
        else {
          const candidates = world.airTargets().filter((e) => e !== self && e.alive).map((e) => {
            const v = Vec3.sub(e.curr.pos, self.curr.pos), range = v.length(); v.scale(1 / Math.max(range, 1));
            return { e, range, dot: searchDirection.dot(v), noseDot: nose.dot(v) };
          }).filter((t) => t.range <= seekerRange(w, p, t.e, self.curr.pos)
            && t.noseDot >= Math.cos(Math.min(p.gimbal_deg, aimed.helmet && t.e !== this.acquired ? sensors.config.hmdLimit_deg : p.gimbal_deg) * DEG)
            && (t.e === this.acquired || t.dot >= Math.cos(p.scan_deg * DEG)) && lineOfSight(self.ac, self.curr.pos, t.e.curr.pos));
          candidates.sort((a, b) => a.e === aimed.track?.target ? -1 : b.e === aimed.track?.target ? 1 : a.e === this.acquired ? -1 : b.e === this.acquired ? 1 : b.dot - a.dot);
          target = candidates[0]?.e;
        }
      }
      if (!target || !target.alive || !world.airTargets().includes(target)) return no(w.seekerType === 'ir' ? 'SEEKER SEARCH' : 'RADAR LOCK REQUIRED');
      id = target.id; support = sensors.guidanceSupport(id);
      if (w.seekerType !== 'ir' && (!support || sensors.source !== 'radar')) return no('RADAR LOCK REQUIRED');
      if (w.seekerType === 'sarh' && support?.kind !== 'stt') return no('STT ILLUMINATION REQUIRED');
      position = w.seekerType !== 'ir' && support ? support.position.clone().addScaled(support.velocity, support.age) : target.curr.pos.clone();
      velocity = w.seekerType !== 'ir' && support ? support.velocity.clone() : target.curr.quat.rotate(target.curr.vel);
      direction = Vec3.sub(position, self.curr.pos).normalize();
      if (w.seekerType === 'ir' && Vec3.sub(position, self.curr.pos).length() > seekerRange(w, p, target, self.curr.pos)) return no('NO IR ACQUISITION');
    }

    if (w.seekerType === 'arh' && ['normal', 'datalink'].includes(mode) && id !== null) {
      const channels = new Set(world.missiles.filter((m) => m.owner === self && m.supporting).map((m) => m.designatedId));
      if (!channels.has(id) && channels.size >= sensors.config.radar.supportChannels) return no('DATALINK CHANNELS FULL');
    }
    const offAxis = Math.acos(clamp(nose.dot(direction), -1, 1)) / DEG;
    const launchLimit = mode === 'loal' && w.seekerType === 'ir' && p.navigation !== 'none' ? Math.max(p.gimbal_deg, 150) : p.gimbal_deg;
    if (offAxis > launchLimit) return no('OUTSIDE SEEKER LIMIT');
    const friendly = id !== null && sensors.identity(id).affiliation === 'friendly';
    const warning = friendly ? 'FRIENDLY TARGET' : mode === 'boresight' ? 'UNLOCKED SEARCH' : mode === 'hoj' ? 'BEARING ONLY' : '';
    let range = 0, rMax = 0, rNe = 0;
    if (position && velocity) {
      range = Vec3.sub(position, self.curr.pos).length();
      if (range < p.minRange_m) return no('TOO CLOSE');
      if (!lineOfSight(self.ac, self.curr.pos, position)) return no('TERRAIN MASKED');
      const zone = launchZone(w, -(self.curr.pos.z + position.z) / 2, self.ac.obs.V, velocity.dot(direction), velocity.length(), station.launch === 'eject');
      const offBore = clamp(1 - offAxis / 150, 0.4, 1); rMax = zone.rMax * offBore; rNe = zone.rNe * offBore;
    }
    const marginal = range > rMax && rMax > 0;
    return { station, target: target ?? null, designatedId: id, mode, ready: true, reason: marginal ? 'RANGE MARGINAL' : mode === 'normal' ? 'LOCK' : `${mode.toUpperCase()} READY`, range, rMax, rNe, marginal, friendly, warning, offAxis, cue: source, source, support: support?.kind ?? 'none', cuePosition: position, cueVelocity: velocity, cueDirection: direction.clone() };
  }

  private cueing(seekerType: string): Cue {
    const self = this.self, sensors = self.sensors;
    const helmet = seekerType === 'ir' && sensors.hmdOn && sensors.hmdAvailable && sensors.viewAvailable;
    const track = sensors.source === 'irst' ? sensors.track(sensors.irstLockId ?? sensors.selectedId ?? -1)
      : sensors.source === 'radar' ? sensors.track(sensors.lock?.id ?? (sensors.mode === 'tws' ? sensors.selectedId : null) ?? -1) : undefined;
    if (this.launchMode === 'boresight') return { cue: 'nose', helmet: false, track: undefined, direction: self.curr.quat.rotate(new Vec3(1, 0, 0)) };
    if (this.launchMode === 'hoj' && sensors.selectedBearing?.kind === 'jammer') return { cue: 'emitter', helmet: false, track: undefined, direction: sensors.selectedBearing.direction.clone() };
    if (this.launchMode === 'datalink' && sensors.selectedDatalink) return { cue: 'datalink', helmet: false, track: undefined, direction: sensors.datalinkPosition(sensors.selectedDatalink).sub(self.curr.pos).normalize() };
    if (helmet) return { cue: 'hmd', helmet, track, direction: sensors.lookDirection.clone() };
    if (track) return { cue: sensors.source === 'irst' ? 'irst' : 'radar', helmet, track, direction: sensors.observationPosition(track).sub(self.curr.pos).normalize() };
    return { cue: 'nose', helmet, track, direction: self.curr.quat.rotate(new Vec3(1, 0, 0)) };
  }
  private slaveSeeker(seekerType: string, p: ReturnType<typeof missileProfile>, dt: number): void {
    const { helmet, direction } = this.cueing(seekerType), desired = this.self.curr.quat.rotateInverse(direction);
    const loalIr = this.launchMode === 'loal' && seekerType === 'ir' && p.navigation !== 'none';
    const limitDeg = loalIr ? Math.max(p.gimbal_deg, 150) : Math.min(p.gimbal_deg, helmet ? this.self.sensors.config.hmdLimit_deg : p.gimbal_deg);
    if (!toGimbal(desired, limitDeg * DEG)) return;
    slewDirection(this.seekerDirection, desired, (loalIr ? Math.max(p.trackRate_degs, 180) : p.trackRate_degs) * DEG * dt);
  }
  solution(world: Battlespace, station = this.station, target?: AircraftEntity | null, designatedId?: number | null): LaunchSolution {
    if (!this.self.alive) return this.emptySolution('AIRCRAFT DISABLED', station);
    if (!station?.weapon) return this.emptySolution('NO MISSILES', station);
    if (this.cooldown > 0) return this.emptySolution('LAUNCHER CYCLING', station);
    if (!this.seekerOn) return this.emptySolution('SEEKER OFF', station);
    if (this.warmup < 1) return this.emptySolution('SEEKER PREPARING', station);
    const c = this.candidate(world, station, target, designatedId);
    if (!c.ready) return c;
    if (this.launchMode === 'normal' && (this.acquired !== c.target || this.lockProgress < 1)) return { ...c, ready: false, reason: 'ACQUIRING' };
    return c;
  }
  request(world: Battlespace): boolean {
    if (this.pending) return false;
    if (!this.seekerOn && this.self.alive && this.station) { this.toggleSeeker(); return false; }
    const s = this.solution(world);
    if (!s.ready || !s.station) {
      this.notify(s.reason); world.recordRejectedLaunch(this.self, s.station?.weapon?.id ?? 'none', s.reason); return false;
    }
    const bay = this.self.ac.stores.bays.find((b) => b.id === s.station!.bay);
    const extendedOutside = this.trapezeExtendedBay === s.station.bay && s.station.launch === 'trapeze';
    const autoBay = bay && !extendedOutside && (bay.want === 0 || this.preparationBay === bay.id) ? bay.id : null;
    if (bay && !extendedOutside) this.self.ac.stores.setBay(bay.id, true);
    const latchedCue = this.launchMode === 'loal' && s.cueDirection
      ? { direction: s.cueDirection.clone(), position: s.cuePosition?.clone() ?? null, velocity: s.cueVelocity?.clone() ?? null, source: s.source ?? 'hmd' }
      : undefined;
    this.pending = { station: s.station, target: s.target, designatedId: s.designatedId, mode: this.launchMode, elapsed: 0, autoBay, latchedCue };
    this.notify(bay && !extendedOutside && bay.open < 1 ? 'OPENING BAY' : 'LAUNCH QUEUED'); return true;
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
      // J-20 side bay closed-door trapeze: once the bay opens completely, latch the rail outside and close the door for stealth.
      const st = this.station;
      if (this.self.ac.data.id === 'j20' && st?.launch === 'trapeze' && st.bay && this.launchMode === 'normal' && this.trapezeExtendedBay !== st.bay) {
        const sideBay = this.self.ac.stores.bays.find((b) => b.id === st.bay);
        if (sideBay && sideBay.open >= 0.99) {
          this.trapezeExtendedBay = st.bay;
          this.preparationBay = null;
          this.self.ac.stores.setBay(st.bay, false);
        }
      }
      const profile = missileProfile(weapon);
      this.activeFor += dt; this.warmup = Math.min(1, this.warmup + dt / profile.warmup_s);
      if (this.activeFor > COMBAT.guidance.seekerTimeout_s) { this.cancel('SEEKER TIMEOUT'); this.disableSeeker(); }
      else if (this.launchMode !== 'normal') { this.acquired = null; this.lockProgress = 0; this.slaveSeeker(weapon.seekerType, profile, dt); }
      else {
        const c = this.warmup >= 1 ? this.candidate(world) : null;
        if (c?.ready && c.target && c.cueDirection) {
          const direction = this.self.curr.quat.rotateInverse(c.cueDirection);
          if (this.acquired !== c.target) { this.lockProgress = 0; this.acquired = c.target; }
          // a tracking head is gyro-stabilised: it holds its direction in space while the airframe turns about it, and
          // its track rate goes to the line of sight's own motion. Held in the airframe, the jet's roll swept it off the
          // target at the airframe's rate — rolling with a radar-locked target 20° off the nose dropped an AIM-120's
          // lock for the whole roll, and launch waited for the re-lock
          else toGimbal(this.headAttitude.rotate(this.seekerDirection, this.seekerDirection), profile.gimbal_deg * DEG, this.self.curr.quat);
          slewDirection(this.seekerDirection, direction, profile.trackRate_degs * DEG * dt);
          const inView = this.seekerDirection.dot(direction) >= Math.cos(profile.fov_deg * DEG);
          this.lockProgress = clamp(this.lockProgress + (inView ? dt / profile.lock_s : -dt * 4), 0, 1);
        } else { this.acquired = null; this.lockProgress = 0; this.slaveSeeker(weapon.seekerType, profile, dt); }
      }
      this.headAttitude.copy(this.self.curr.quat);
    }
    if (this.closeBay) {
      this.closeBay.left -= dt;
      if (this.closeBay.left <= 0 && this.pending?.station.bay !== this.closeBay.id) { this.self.ac.stores.setBay(this.closeBay.id, false); this.closeBay = null; }
    }
    this.currentSolution = this.solution(world);
    const pending = this.pending;
    if (!pending) return;
    pending.elapsed += dt;
    if (pending.mode !== this.launchMode) { this.cancel('LAUNCH CANCELLED'); return; }
    const solution = this.solution(world, pending.station, pending.target, pending.designatedId);
    const useLatched = !solution.ready && pending.mode === 'loal' && !!pending.latchedCue && this.self.alive && this.self.ac.wow === 0 && this.self.ac.obs.agl >= 20;
    if ((!solution.ready && !useLatched) || pending.elapsed > COMBAT.launch.queueTimeout_s) { this.cancel(solution.ready ? 'LAUNCH CANCELLED' : solution.reason); return; }
    const bay = this.self.ac.stores.bays.find((b) => b.id === pending.station.bay);
    const extendedOutside = this.trapezeExtendedBay === pending.station.bay && pending.station.launch === 'trapeze';
    if (bay && !extendedOutside && (bay.want === 0 || bay.open < 0.99)) { if (bay.want === 0) this.cancel('LAUNCH CANCELLED'); return; }
    const weaponReleased = this.self.ac.releaseStore(pending.station.id);
    if (weaponReleased) {
      const loalUseLatched = pending.mode === 'loal' && pending.designatedId === null && !!pending.latchedCue;
      const cueDirection = loalUseLatched
        ? pending.latchedCue!.direction.clone()
        : (this.launchMode === 'loal' && solution.cueDirection ? solution.cueDirection.clone() : this.self.curr.quat.rotate(this.seekerDirection));
      const cuePosition = useLatched ? pending.latchedCue!.position : solution.cuePosition;
      const cueVelocity = useLatched ? pending.latchedCue!.velocity : solution.cueVelocity;
      const source = useLatched || loalUseLatched ? pending.latchedCue!.source : solution.source;
      const options: MissileLaunchOptions = { controlled: true, mode: this.launchMode, designatedId: pending.designatedId ?? solution.designatedId, source, cuePosition, cueVelocity, cueDirection };
      world.launch(this.self, pending.target, weaponReleased, pending.station, options);
      this.cooldown = COMBAT.launch.cooldown_s; this.notify(`${weaponReleased.id.toUpperCase()} AWAY`);
      if (pending.autoBay) this.closeBay = { id: pending.autoBay, left: COMBAT.launch.bayCloseDelay_s };
      this.preparationBay = null; this.disableSeeker();
    }
    this.pending = null;
  }
  private notify(message: string): void { this.message = message; this.messageFor = 2.5; }
}

/**
 * A head direction past the gimbal limit put on it (in place). With `attitude`, `dir` is a world direction, brought into
 * that airframe first. False for a direction straight behind (no side to put it on).
 */
function toGimbal(dir: Vec3, limit: number, attitude?: Quat): boolean {
  if (attitude) attitude.rotateInverse(dir, dir);
  if (dir.x >= Math.cos(limit)) return true;
  const side = Math.hypot(dir.y, dir.z);
  if (side < 1e-6) return false;
  dir.set(Math.cos(limit), Math.sin(limit) * dir.y / side, Math.sin(limit) * dir.z / side);
  return true;
}
