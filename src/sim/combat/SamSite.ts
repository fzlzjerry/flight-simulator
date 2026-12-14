/**
 * Surface-to-air missile sites (game estimates after public figures, not production performance):
 *  - SA-11 'Gadfly' (Buk-M1-2) battery: a search radar (a 1 m² fighter seen to ~85 km), a TELAR with its own tracking
 *    radar and four 9M317 (3–42 km, 15 m–22 km), and a launcher-loader with four more;
 *  - SA-15 'Gauntlet' (Tor-M1): one vehicle carrying a search radar (~25 km), a tracking radar and eight 9M331
 *    (1–12 km, 10 m–6 km).
 * The search radar rotates: each hostile gets a look per rotation, detected with the aircraft radars' probability
 * against its reach (scaled by the target's RCS toward the radar, shrunk by its jammer outside burn-through). It cannot
 * see through terrain or under the radar horizon (4/3 Earth radius), nor a target in its Doppler notch (radial speed
 * under ~25 m/s: beaming). A hostile inside the engagement zone is handed to the tracking radar, held for a reaction
 * time and engaged with a salvo of two, 3 s apart; the missiles are semi-active, guided only while the tracking radar
 * holds the target (chaff can break the track). Warned of an anti-radiation missile, the site goes silent for a while.
 * Each vehicle is a ground target: the tracking radar's loss ends guidance, the search radar's the early warning (the
 * SA-11 TELAR then searches its own sector, shorter), the launchers' the shooting.
 */
import { Vec3 } from '../math/vec3';
import { Quat } from '../math/quat';
import { newBodyState, type BodyState } from '../body/RigidBody6DOF';
import type { World } from '../World';
import type { MissileData } from '../data/weaponSchema';
import type { Station } from '../stores/Stores';
import { clamp, DEG } from '../units';
import type { AircraftEntity, Battlespace } from './Battlespace';
import type { GroundCombat, GroundTarget, GroundTargetKind } from './GroundCombat';
import type { MissileOwner } from './Missile';
import type { GuidanceSupport } from './Sensors';
import { lineOfSight } from './Sensors';
import { rcsToward, type RadarBand } from './signature';
import { seededSample } from './random';

export type SamSystemId = 'sa11' | 'sa15';
export interface SamSystem {
  id: SamSystemId;
  name: string;
  /** what a radar warning receiver shows */
  rwr: string;
  missile: string;
  searchRange_m: number;
  /** search antenna rotation period (s) */
  scan_s: number;
  trackRange_m: number;
  trackBeam_deg: number;
  /** from a detection to a launch-quality track (s) */
  reaction_s: number;
  minRange_m: number;
  maxRange_m: number;
  minAlt_m: number;
  maxAlt_m: number;
  salvo: number;
  salvoInterval_s: number;
  /** before a new salvo at the same target (s) */
  reengage_s: number;
  /** radial speed under which the Doppler radars reject the target with the ground clutter (m/s) */
  notch_ms: number;
  antennaHeight_m: number;
  /** vehicles, as offsets (m, along / across the site heading), with their roles and rounds */
  parts: { kind: GroundTargetKind; along: number; across: number; search?: boolean; track?: boolean; rounds?: number; name: string }[];
  /** launch elevation (deg): inclined rails, or vertical launch */
  launchElevation_deg: number;
  /** operating frequency bands of search and fire-control tracking radars */
  searchBand: RadarBand;
  trackBand: RadarBand;
  /** radar ECCM gain factor for burn-through calculation */
  eccm: number;
  /** GNSS jamming bubble radius around an active site (m; 0 = none) */
  gnssJamRadius_m: number;
}

export const SAM_SYSTEMS: Record<SamSystemId, SamSystem> = {
  sa11: {
    id: 'sa11', name: 'SA-11 Gadfly', rwr: '11', missile: '9m317', searchRange_m: 85000, scan_s: 4.5, trackRange_m: 42000, trackBeam_deg: 2,
    reaction_s: 8, minRange_m: 3000, maxRange_m: 35000, minAlt_m: 15, maxAlt_m: 22000, salvo: 2, salvoInterval_s: 3, reengage_s: 14, notch_ms: 25,
    antennaHeight_m: 8, launchElevation_deg: 55, searchBand: 's', trackBand: 'x', eccm: 1.15, gnssJamRadius_m: 25000,
    parts: [
      { kind: 'sam-radar', along: 0, across: 0, search: true, name: 'SA-11 search radar' },
      { kind: 'sam-telar', along: 160, across: 40, track: true, rounds: 4, name: 'SA-11 TELAR' },
      { kind: 'sam-launcher', along: 120, across: -150, rounds: 4, name: 'SA-11 launcher' },
    ],
  },
  sa15: {
    id: 'sa15', name: 'SA-15 Gauntlet', rwr: '15', missile: '9m331', searchRange_m: 25000, scan_s: 1, trackRange_m: 15000, trackBeam_deg: 3,
    reaction_s: 5, minRange_m: 1000, maxRange_m: 12000, minAlt_m: 10, maxAlt_m: 6000, salvo: 2, salvoInterval_s: 3, reengage_s: 8, notch_ms: 20,
    antennaHeight_m: 6, launchElevation_deg: 88, searchBand: 'x', trackBand: 'x', eccm: 1.25, gnssJamRadius_m: 0,
    parts: [{ kind: 'sam-tor', along: 0, across: 0, search: true, track: true, rounds: 8, name: 'SA-15 launcher' }],
  },
};

/** 4/3 Earth radius: the radar horizon of a refracted beam */
const EARTH_EFFECTIVE_M = 6.371e6 * (4 / 3);
const DETECTION_BAND = 0.15;
export interface SamRemoteState {
  track: number | null; silent: boolean; searchOn: boolean; trackOn: boolean; held: boolean; clock: number;
  pos: [number, number, number]; vel: [number, number, number]; rounds: number[];
}

export class SamSite implements MissileOwner {
  readonly curr: BodyState = newBodyState();
  readonly ac: { world: World; massModel: { cg: Vec3 } };
  readonly sensors: MissileOwner['sensors'];
  readonly weapons = { seekerDirection: new Vec3(1, 0, 0) };
  kills = 0;
  readonly parts: { target: GroundTarget; search: boolean; track: boolean; rounds: number }[] = [];
  /** the hostile the tracking radar holds, its last observation */
  track: AircraftEntity | null = null;
  private trackSeen = -Infinity;
  private trackSince = Infinity;
  private readonly trackPos = new Vec3();
  private readonly trackVel = new Vec3();
  /** hostiles the search radar has seen, and when */
  private readonly detected = new Map<number, { first: number; last: number }>();
  private clock = 0;
  private sample = 0;
  private lastLaunch = -Infinity;
  private salvoLeft = 0;
  private readonly engaged = new Map<number, number>();
  /** silent (all radars off) until then: an anti-radiation missile was seen coming */
  emconUntil = -Infinity;
  private readonly los = new Vec3();
  private remote: SamRemoteState | null = null;

  constructor(readonly id: number, readonly team: number, readonly system: SamSystem, readonly missile: MissileData, readonly north: number, readonly east: number, readonly heading: number, ground: GroundCombat, world: World, partIds?: number[]) {
    this.ac = { world, massModel: { cg: new Vec3() } };
    const c = Math.cos(heading), s = Math.sin(heading);
    for (const [i, p] of system.parts.entries()) {
      const target = ground.targets.find((t) => t.id === partIds?.[i]) ?? ground.addTarget({ kind: p.kind, north: north + p.along * c - p.across * s, east: east + p.along * s + p.across * c, name: p.name, team, heading }, world.terrain, partIds?.[i]);
      this.parts.push({ target, search: !!p.search, track: !!p.track, rounds: p.rounds ?? 0 });
    }
    this.sensors = Object.defineProperties({ guidanceSupport: (targetId: number) => this.support(targetId), config: { radar: { beam_deg: system.trackBeam_deg } } }, {
      lock: { get: () => (this.trackHeld ? this.track : null), enumerable: true },
      radarOn: { get: () => this.trackRadarOn, enumerable: true },
    }) as MissileOwner['sensors'];
    this.curr.pos.copy(this.trackPart?.target.pos ?? this.parts[0].target.pos);
  }

  get name(): string { return this.system.name; }
  private get searchPart() { return this.parts.find((p) => p.search && !p.target.destroyed) ?? null; }
  private get trackPart() { return this.parts.find((p) => p.track && !p.target.destroyed) ?? null; }
  /** the site can still guide a missile (its tracking radar stands) */
  get alive(): boolean { return this.trackPart !== null; }
  get destroyed(): boolean { return this.parts.every((p) => p.target.destroyed); }
  get rounds(): number { return this.parts.reduce((n, p) => n + (p.target.destroyed ? 0 : p.rounds), 0); }
  get silent(): boolean { return this.remote?.silent ?? this.clock < this.emconUntil; }
  /** the search radar (or, without it, a TELAR searching its sector) is transmitting */
  get searchRadarOn(): boolean { return this.remote?.searchOn ?? (!this.silent && (this.searchPart !== null || this.trackPart !== null)); }
  get trackRadarOn(): boolean { return this.remote?.trackOn ?? (!this.silent && this.trackPart !== null && this.track !== null); }
  get trackHeld(): boolean { return this.remote?.held ?? (this.trackRadarOn && this.clock - this.trackSeen <= 0.6); }
  remoteState(): SamRemoteState {
    return { track: this.track?.id ?? null, silent: this.silent, searchOn: this.searchRadarOn, trackOn: this.trackRadarOn, held: this.trackHeld,
      clock: this.clock, pos: this.trackPos.toArray(), vel: this.trackVel.toArray(), rounds: this.parts.map((p) => p.rounds) };
  }
  applyRemote(s: SamRemoteState, aircraft: readonly AircraftEntity[]): void {
    this.remote = s; this.clock = s.clock;
    this.track = aircraft.find((e) => e.id === s.track) ?? null;
    this.trackSeen = s.clock;
    this.trackPos.set(...s.pos); this.trackVel.set(...s.vel);
    this.parts.forEach((p, i) => { p.rounds = s.rounds[i] ?? 0; });
  }
  /** this vehicle's radar is transmitting now (the search radar sweeping; the tracking radar on a target or searching) */
  isEmitting(target: GroundTarget): boolean {
    const part = this.parts.find((p) => p.target === target);
    if (!part || target.destroyed || this.silent) return false;
    if (part.search) return this.searchRadarOn;
    return part.track && (this.trackRadarOn || (this.searchPart === null && this.searchRadarOn));
  }

  /** where the radar a receiver hears stands (the search radar, else the tracking radar) */
  get radarPos(): Vec3 | null { return (this.searchPart ?? this.trackPart)?.target.pos ?? null; }
  /** the radar vehicles (what an anti-radiation missile homes on), live */
  get emitters(): GroundTarget[] { return this.parts.filter((p) => (p.search || p.track) && !p.target.destroyed).map((p) => p.target); }

  private support(targetId: number): GuidanceSupport | null {
    if (!this.trackHeld || this.track?.id !== targetId) return null;
    return { targetId, kind: 'stt', position: this.trackPos.clone(), velocity: this.trackVel.clone(), age: this.clock - this.trackSeen, quality: 1 };
  }

  /** True when this site's electronic-warfare GNSS jammer covers world point `pos`. */
  gnssJammedAt(pos: Vec3): boolean {
    const r = this.system.gnssJamRadius_m;
    const part = this.searchPart ?? this.trackPart;
    if (r <= 0 || !part) return false;
    return Math.hypot(pos.x - part.target.pos.x, pos.y - part.target.pos.y) <= r;
  }

  /** The site's radar reach against this aircraft (m): frequency-band RCS toward the radar and physical S/J burn-through. */
  private reach(e: AircraftEntity, from: Vec3, base: number, band: RadarBand, modeGain: number): number {
    const toward = e.curr.quat.rotateInverse(Vec3.sub(from, e.curr.pos).normalize());
    const rcs = Math.max(rcsToward(e.ac, toward, band), 1e-6);
    const unjammed = base * Math.pow(rcs, 0.25);
    return e.defense ? e.defense.jammedRange(unjammed, { radarRange_m: base, eccm: this.system.eccm, targetRcs_m2: rcs, modeGain, aspectBody: toward }) : unjammed;
  }

  /** What a radar at `from` can see of this aircraft: line of sight over the terrain and the curved Earth, not notched. */
  private visible(e: AircraftEntity, from: Vec3): { range: number; radial: number } | null {
    this.los.copy(e.curr.pos).sub(from);
    const range = this.los.length(), ground = Math.hypot(this.los.x, this.los.y);
    // beyond the radar horizon the Earth's bulge hides it: d ≤ √(2kR·h_radar) + √(2kR·h_target), heights above sea level
    const horizon = Math.sqrt(2 * EARTH_EFFECTIVE_M * Math.max(-from.z, 1)) + Math.sqrt(2 * EARTH_EFFECTIVE_M * Math.max(-e.curr.pos.z, 0));
    if (ground > horizon) return null;
    if (!lineOfSight(this.ac, from, e.curr.pos)) return null;
    const v = e.curr.quat.rotate(e.curr.vel);
    const radial = v.dot(this.los) / Math.max(range, 1);
    return Math.abs(radial) < this.system.notch_ms ? null : { range, radial };
  }

  /** Once per sensor step (10 Hz): search, track, engage. */
  update(world: Battlespace, dt: number): void {
    this.clock += dt; this.sample++;
    this.showState();
    const sys = this.system, seed = world.seed;
    if (this.silent || !this.searchRadarOn) { this.dropTrack(); return; }
    const search = this.searchPart, antenna = (search ?? this.trackPart)!.target.pos.clone();
    antenna.z -= sys.antennaHeight_m;
    const searchRange = search ? sys.searchRange_m : sys.trackRange_m * 0.8;
    // the antenna's sweep this step (as a fraction of a turn)
    const turn0 = (this.clock - dt) / sys.scan_s, turn1 = this.clock / sys.scan_s;
    for (const e of world.aircraft) {
      if (e.team === this.team || !e.alive) continue;
      const az = Math.atan2(e.curr.pos.y - antenna.y, e.curr.pos.x - antenna.x) / (2 * Math.PI);
      const phase = az - Math.floor(az);
      // swept past its bearing this step
      if (Math.floor(turn1 - phase) === Math.floor(turn0 - phase)) continue;
      const seen = this.visible(e, antenna);
      if (!seen) continue;
      const ratio = seen.range / Math.max(this.reach(e, antenna, searchRange, search ? sys.searchBand : sys.trackBand, 1.0), 1);
      const chance = clamp((1 + DETECTION_BAND - ratio) / (2 * DETECTION_BAND), 0, 1);
      if (seededSample(seed, 'sam:search', this.id, e.id, Math.floor(turn1)) >= chance) continue;
      const d = this.detected.get(e.id);
      this.detected.set(e.id, { first: d && this.clock - d.last < 3 * sys.scan_s ? d.first : this.clock, last: this.clock });
    }
    for (const [id, d] of this.detected) if (this.clock - d.last > 4 * sys.scan_s + 2) this.detected.delete(id);
    this.updateTrack(world, antenna);
    this.engage(world);
  }

  /** the vehicles' look: search antennas turning while they transmit, turrets on the track, rounds left */
  private showState(): void {
    for (const p of this.parts) {
      p.target.rounds = p.rounds;
      if (p.search && this.searchRadarOn) p.target.spin = ((this.clock / this.system.scan_s) % 1) * 2 * Math.PI;
      if (this.track && (p.track || p.rounds > 0)) p.target.aim = Math.atan2(this.trackPos.y - p.target.pos.y, this.trackPos.x - p.target.pos.x);
    }
  }

  private dropTrack(): void { this.track = null; this.trackSince = Infinity; this.salvoLeft = 0; }

  private updateTrack(world: Battlespace, antenna: Vec3): void {
    const sys = this.system, part = this.trackPart;
    if (!part) { this.dropTrack(); return; }
    const radar = part.target.pos.clone(); radar.z -= sys.antennaHeight_m;
    // keep the track while the tracking radar sees it (chaff from it can break the track)
    if (this.track) {
      const e = this.track, seen = e.alive ? this.visible(e, radar) : null;
      const inReach = seen && seen.range <= this.reach(e, radar, sys.trackRange_m * 1.15, sys.trackBand, 1.45);
      const chaff = world.decoys.some((d) => d.alive && d.kind === 'chaff' && d.owner === e && Vec3.sub(d.pos, e.curr.pos).length() < 400);
      const broken = chaff && seededSample(world.seed, 'sam:chaff', this.id, e.id, this.sample) < 0.18;
      if (inReach && !broken) { this.trackSeen = this.clock; this.trackPos.copy(e.curr.pos); e.curr.quat.rotate(e.curr.vel, this.trackVel); }
      if (this.clock - this.trackSeen > 2.5 || !e.alive) this.dropTrack();
      return;
    }
    // a new track: the nearest hostile the search radar holds inside the engagement zone, seen for the reaction time
    let best: AircraftEntity | null = null, bestRange = Infinity;
    for (const e of world.aircraft) {
      const d = this.detected.get(e.id);
      if (!d || !e.alive || e.team === this.team || this.clock - d.last > 2 * sys.scan_s + 0.5) continue;
      const range = Vec3.sub(e.curr.pos, antenna).length(), alt = -e.curr.pos.z;
      if (range > sys.trackRange_m || alt > sys.maxAlt_m * 1.1 || this.clock - d.first < sys.reaction_s * 0.5) continue;
      if (range < bestRange) { best = e; bestRange = range; }
    }
    if (best && this.visible(best, radar)) {
      this.track = best; this.trackSince = this.clock; this.trackSeen = this.clock;
      this.trackPos.copy(best.curr.pos); best.curr.quat.rotate(best.curr.vel, this.trackVel);
    }
  }

  private engage(world: Battlespace): void {
    const sys = this.system, e = this.track;
    if (!e || !this.trackHeld || this.clock - this.trackSince < sys.reaction_s * 0.5) return;
    const launcher = this.parts.find((p) => !p.target.destroyed && p.rounds > 0);
    if (!launcher) return;
    const rel = Vec3.sub(this.trackPos, launcher.target.pos), range = rel.length(), alt = -this.trackPos.z;
    // the zone shrinks against a receding target (the missile has to run it down)
    const receding = clamp(this.trackVel.dot(rel) / Math.max(range, 1) / 300, 0, 1);
    const maxRange = sys.maxRange_m * (1 - 0.45 * receding);
    if (range < sys.minRange_m || range > maxRange || alt < sys.minAlt_m || alt > sys.maxAlt_m) { this.salvoLeft = 0; return; }
    if (this.salvoLeft === 0) {
      if (this.clock - (this.engaged.get(e.id) ?? -Infinity) < sys.reengage_s) return;
      // still a round of ours in the air at it: wait for it
      if (world.missiles.some((m) => m.owner === this && m.designatedId === e.id && !m.dead)) return;
      this.salvoLeft = sys.salvo; this.engaged.set(e.id, this.clock);
    }
    if (this.clock - this.lastLaunch < sys.salvoInterval_s) return;
    // the launcher's state: on its rails (inclined toward the target's bearing, or vertical)
    const az = Math.atan2(rel.y, rel.x), el = sys.launchElevation_deg * DEG;
    this.curr.pos.copy(launcher.target.pos); this.curr.pos.z -= launcher.target.half.z + 1;
    this.curr.vel.set(0, 0, 0);
    Quat.fromEuler(az, el, 0, this.curr.quat);
    const station = { id: `${this.id}`, pos: new Vec3(), launch: 'rail' } as unknown as Station;
    world.launch(this, e, this.missile, station, { designatedId: e.id, cuePosition: this.trackPos, cueVelocity: this.trackVel, source: 'radar', cueDirection: rel.clone().normalize() });
    launcher.rounds--; this.salvoLeft--; this.lastLaunch = this.clock;
  }

  /** An anti-radiation missile is seen coming at the site: the radars go silent for a while (seeded). */
  warnArm(world: Battlespace, missileId: number, discipline = 0.7): void {
    if (this.silent) return;
    if (seededSample(world.seed, 'sam:emcon', this.id, missileId, 0) < discipline)
      this.emconUntil = this.clock + 25 + 20 * seededSample(world.seed, 'sam:emcon-time', this.id, missileId, 1);
  }

  /** What a receiver at this aircraft hears from the site: its search sweep, its tracking radar on it. */
  emissionAt(e: AircraftEntity, sensitivity: number): 'search' | 'track' | null {
    if (this.silent) return null;
    if (this.trackHeld && this.track === e) return 'track';
    const radar = (this.searchPart ?? this.trackPart)?.target;
    if (!radar || !this.searchRadarOn) return null;
    const range = Vec3.sub(e.curr.pos, radar.pos).length();
    return range <= (this.searchPart ? this.system.searchRange_m : this.system.trackRange_m) * 1.6 * sensitivity && lineOfSight(this.ac, radar.pos, e.curr.pos) ? 'search' : null;
  }

  snapshot() {
    return { id: this.id, system: this.system.id, team: this.team, parts: this.parts.map((p) => ({ target: p.target.id, rounds: p.rounds })), track: this.track?.id ?? null, silent: this.silent, kills: this.kills };
  }
}
