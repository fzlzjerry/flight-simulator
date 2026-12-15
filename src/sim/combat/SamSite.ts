/**
 * Surface-to-air missile sites & air-defence radars (game estimates after public figures, not production performance):
 *  - SA-11 'Gadfly' (Buk-M1-2): search radar (~85 km S-band), TELAR + launcher (8× 9M317, 1 channel, mobile shoot-and-scoot);
 *  - SA-15 'Gauntlet' (Tor-M1): integrated search/track vehicle (8× 9M331, 1 channel, mobile shoot-and-scoot);
 *  - S-400 'Triumf': 92N6E radar + 2× 5P85 TELs (8× 48N6DM, 180 km S-band search, 145 km reach, 6 simultaneous channels, 45 km GNSS jamming);
 *  - S-300PMU2 'Favorit': radar + 2× 5P85 TELs (8× 48N6DM, 150 km search, 115 km reach, 4 simultaneous channels, 35 km GNSS jamming);
 *  - MIM-104 'Patriot': AN/MPQ-65 radar + 2× M901 TELs (8× MIM-104E, 150 km search, 120 km reach, 4 simultaneous channels);
 *  - 55Zh6 'Nebo-M': long-range VHF anti-stealth early-warning radar (320 km VHF search, exploits stealth bandFactor.vhf, feeds IADS);
 *  - 96K6 'Pantsir-S1': combined radar/EO short-range SAM (12× 57E6M, 20 km reach, 2 channels, mobile) + twin 30 mm autocannons (4 km);
 *  - 9K338 'Igla-S' MANPADS: passive IR-only shoulder-launched SAM (3× 9M342, 5.5 km reach, ZERO RWR emission).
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
import { irAtmosphericFactor, lineOfSight, radarHorizon } from './Sensors';
import { COMBAT } from './tuning';
import { irToward, rcsToward, type RadarBand } from './signature';
import { seededSample } from './random';
import { opticalTransmission } from '../CloudVisibility';
import { sojFactorFor } from './Defense';

export type SamSystemId = 'sa11' | 'sa15' | 's400' | 's300' | 'patriot' | 'nebo' | 'pantsir' | 'manpads' | 'ddg_burke' | 'ddg_055' | 'ffg_gorshkov';

export interface SamSystem {
  id: SamSystemId;
  name: string;
  /** what a radar warning receiver shows ('' for passive IR-only MANPADS) */
  rwr: string;
  /** weapon id fired ('' for search-only EW radars like Nebo-M) */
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
  /** simultaneous fire-control tracking & engagement channels (0 for search-only EW radars) */
  maxTracks: number;
  /** true for passive IR-only systems (MANPADS): zero RF emission, zero RWR warning */
  passiveIr?: boolean;
  /** true for self-propelled tactical SAMs capable of post-salvo / ARM-evasion shoot-and-scoot */
  canScoot?: boolean;
}

export const SAM_SYSTEMS: Record<SamSystemId, SamSystem> = {
  sa11: {
    id: 'sa11', name: 'SA-11 Gadfly', rwr: '11', missile: '9m317', searchRange_m: 85000, scan_s: 4.5, trackRange_m: 42000, trackBeam_deg: 2,
    reaction_s: 8, minRange_m: 3000, maxRange_m: 35000, minAlt_m: 15, maxAlt_m: 22000, salvo: 2, salvoInterval_s: 3, reengage_s: 14, notch_ms: 25,
    antennaHeight_m: 8, launchElevation_deg: 55, searchBand: 's', trackBand: 'x', eccm: 1.15, gnssJamRadius_m: 25000, maxTracks: 1, canScoot: true,
    parts: [
      { kind: 'sam-radar', along: 0, across: 0, search: true, name: 'SA-11 search radar' },
      { kind: 'sam-telar', along: 160, across: 40, track: true, rounds: 4, name: 'SA-11 TELAR' },
      { kind: 'sam-launcher', along: 120, across: -150, rounds: 4, name: 'SA-11 launcher' },
    ],
  },
  sa15: {
    id: 'sa15', name: 'SA-15 Gauntlet', rwr: '15', missile: '9m331', searchRange_m: 25000, scan_s: 1, trackRange_m: 15000, trackBeam_deg: 3,
    reaction_s: 5, minRange_m: 1000, maxRange_m: 12000, minAlt_m: 10, maxAlt_m: 6000, salvo: 2, salvoInterval_s: 3, reengage_s: 8, notch_ms: 20,
    antennaHeight_m: 6, launchElevation_deg: 88, searchBand: 'x', trackBand: 'x', eccm: 1.25, gnssJamRadius_m: 0, maxTracks: 1, canScoot: true,
    parts: [{ kind: 'sam-tor', along: 0, across: 0, search: true, track: true, rounds: 8, name: 'SA-15 launcher' }],
  },
  s400: {
    id: 's400', name: 'S-400 Triumf', rwr: '21', missile: '48n6', searchRange_m: 180000, scan_s: 5.5, trackRange_m: 155000, trackBeam_deg: 1.5,
    reaction_s: 7, minRange_m: 4000, maxRange_m: 145000, minAlt_m: 25, maxAlt_m: 30000, salvo: 2, salvoInterval_s: 2.5, reengage_s: 16, notch_ms: 18,
    antennaHeight_m: 10, launchElevation_deg: 89, searchBand: 's', trackBand: 'x', eccm: 2.6, gnssJamRadius_m: 45000, maxTracks: 6, canScoot: false,
    parts: [
      { kind: 'sam-s400-radar', along: 0, across: 0, search: true, track: true, name: 'S-400 92N6E radar' },
      { kind: 'sam-s400-tel', along: 140, across: 70, rounds: 4, name: 'S-400 TEL-1' },
      { kind: 'sam-s400-tel', along: 140, across: -70, rounds: 4, name: 'S-400 TEL-2' },
    ],
  },
  s300: {
    id: 's300', name: 'S-300PMU2 Favorit', rwr: '20', missile: '48n6', searchRange_m: 150000, scan_s: 6, trackRange_m: 125000, trackBeam_deg: 1.8,
    reaction_s: 8, minRange_m: 4000, maxRange_m: 115000, minAlt_m: 25, maxAlt_m: 27000, salvo: 2, salvoInterval_s: 3, reengage_s: 16, notch_ms: 22,
    antennaHeight_m: 10, launchElevation_deg: 89, searchBand: 's', trackBand: 'x', eccm: 2.0, gnssJamRadius_m: 35000, maxTracks: 4, canScoot: false,
    parts: [
      { kind: 'sam-s400-radar', along: 0, across: 0, search: true, track: true, name: 'S-300 30N6E2 radar' },
      { kind: 'sam-s300-tel', along: 130, across: 65, rounds: 4, name: 'S-300 TEL-1' },
      { kind: 'sam-s300-tel', along: 130, across: -65, rounds: 4, name: 'S-300 TEL-2' },
    ],
  },
  patriot: {
    id: 'patriot', name: 'MIM-104 Patriot', rwr: 'P', missile: 'mim104', searchRange_m: 150000, scan_s: 4.5, trackRange_m: 130000, trackBeam_deg: 1.6,
    reaction_s: 6.5, minRange_m: 3000, maxRange_m: 120000, minAlt_m: 30, maxAlt_m: 25000, salvo: 2, salvoInterval_s: 2.5, reengage_s: 15, notch_ms: 18,
    antennaHeight_m: 8, launchElevation_deg: 42, searchBand: 's', trackBand: 'x', eccm: 2.8, gnssJamRadius_m: 0, maxTracks: 4, canScoot: false,
    parts: [
      { kind: 'sam-s400-radar', along: 0, across: 0, search: true, track: true, name: 'Patriot AN/MPQ-65' },
      { kind: 'sam-patriot-tel', along: 120, across: 60, rounds: 4, name: 'Patriot TEL-1' },
      { kind: 'sam-patriot-tel', along: 120, across: -60, rounds: 4, name: 'Patriot TEL-2' },
    ],
  },
  nebo: {
    id: 'nebo', name: '55Zh6 Nebo-M VHF', rwr: 'EW', missile: '', searchRange_m: 460000, scan_s: 10, trackRange_m: 0, trackBeam_deg: 6,
    reaction_s: 10, minRange_m: 0, maxRange_m: 0, minAlt_m: 50, maxAlt_m: 40000, salvo: 0, salvoInterval_s: 10, reengage_s: 20, notch_ms: 15,
    antennaHeight_m: 22, launchElevation_deg: 0, searchBand: 'vhf', trackBand: 'vhf', eccm: 1.9, gnssJamRadius_m: 30000, maxTracks: 0, canScoot: false,
    parts: [{ kind: 'sam-nebo', along: 0, across: 0, search: true, name: 'Nebo-M VHF EW radar' }],
  },
  pantsir: {
    id: 'pantsir', name: '96K6 Pantsir-S1', rwr: '22', missile: '57e6', searchRange_m: 36000, scan_s: 2, trackRange_m: 24000, trackBeam_deg: 2.2,
    reaction_s: 4.5, minRange_m: 1200, maxRange_m: 20000, minAlt_m: 10, maxAlt_m: 15000, salvo: 2, salvoInterval_s: 2, reengage_s: 8, notch_ms: 18,
    antennaHeight_m: 6, launchElevation_deg: 45, searchBand: 's', trackBand: 'x', eccm: 1.6, gnssJamRadius_m: 0, maxTracks: 2, canScoot: true,
    parts: [{ kind: 'sam-pantsir', along: 0, across: 0, search: true, track: true, rounds: 12, name: 'Pantsir-S1 SPAAGM' }],
  },
  manpads: {
    id: 'manpads', name: '9K338 Igla-S MANPADS', rwr: '', missile: '9m342', searchRange_m: 6800, scan_s: 1.2, trackRange_m: 6000, trackBeam_deg: 8,
    reaction_s: 3.5, minRange_m: 500, maxRange_m: 5500, minAlt_m: 10, maxAlt_m: 3500, salvo: 1, salvoInterval_s: 4, reengage_s: 9, notch_ms: 0,
    antennaHeight_m: 2, launchElevation_deg: 35, searchBand: 'x', trackBand: 'x', eccm: 1, gnssJamRadius_m: 0, maxTracks: 1, passiveIr: true, canScoot: false,
    parts: [{ kind: 'sam-manpads', along: 0, across: 0, search: true, track: true, rounds: 3, name: 'Igla-S MANPADS team' }],
  },
  ddg_burke: {
    id: 'ddg_burke', name: 'Arleigh Burke DDG (Aegis)', rwr: 'AE', missile: 'mim104', searchRange_m: 220000, scan_s: 2.0, trackRange_m: 145000, trackBeam_deg: 1.5,
    reaction_s: 5.0, minRange_m: 3000, maxRange_m: 130000, minAlt_m: 18, maxAlt_m: 28000, salvo: 2, salvoInterval_s: 2.0, reengage_s: 12, notch_ms: 16,
    antennaHeight_m: 22, launchElevation_deg: 89, searchBand: 's', trackBand: 'x', eccm: 3.0, gnssJamRadius_m: 0, maxTracks: 6, canScoot: false,
    parts: [{ kind: 'ship-ddg-us', along: 0, across: 0, search: true, track: true, rounds: 16, name: 'Arleigh Burke DDG' }],
  },
  ddg_055: {
    id: 'ddg_055', name: 'Type 055 Renhai DDG', rwr: '55', missile: '48n6', searchRange_m: 240000, scan_s: 2.0, trackRange_m: 155000, trackBeam_deg: 1.4,
    reaction_s: 5.0, minRange_m: 3000, maxRange_m: 145000, minAlt_m: 18, maxAlt_m: 30000, salvo: 2, salvoInterval_s: 2.0, reengage_s: 12, notch_ms: 16,
    antennaHeight_m: 24, launchElevation_deg: 89, searchBand: 's', trackBand: 'x', eccm: 2.9, gnssJamRadius_m: 30000, maxTracks: 6, canScoot: false,
    parts: [{ kind: 'ship-ddg-cn', along: 0, across: 0, search: true, track: true, rounds: 16, name: 'Type 055 Renhai DDG' }],
  },
  ffg_gorshkov: {
    id: 'ffg_gorshkov', name: 'Admiral Gorshkov FFG', rwr: '22', missile: '9m317', searchRange_m: 160000, scan_s: 2.5, trackRange_m: 95000, trackBeam_deg: 1.8,
    reaction_s: 5.5, minRange_m: 2500, maxRange_m: 85000, minAlt_m: 18, maxAlt_m: 25000, salvo: 2, salvoInterval_s: 2.5, reengage_s: 14, notch_ms: 18,
    antennaHeight_m: 20, launchElevation_deg: 89, searchBand: 's', trackBand: 'x', eccm: 2.2, gnssJamRadius_m: 25000, maxTracks: 4, canScoot: false,
    parts: [{ kind: 'ship-ffg-ru', along: 0, across: 0, search: true, track: true, rounds: 12, name: 'Admiral Gorshkov FFG' }],
  },
};

/** 4/3 Earth radius: the radar horizon of a refracted beam */
const EARTH_EFFECTIVE_M = 6.371e6 * (4 / 3);
const DETECTION_BAND = 0.15;

export interface SamRemoteState {
  track: number | null; silent: boolean; searchOn: boolean; trackOn: boolean; held: boolean; clock: number;
  pos: [number, number, number]; vel: [number, number, number]; rounds: number[];
}

export interface SamTrackChannel {
  target: AircraftEntity;
  seen: number;
  since: number;
  pos: Vec3;
  vel: Vec3;
  salvoLeft: number;
  lastLaunch: number;
}

export interface SamDetectedContact {
  target: AircraftEntity;
  pos: Vec3;
  vel: Vec3;
  first: number;
  last: number;
  cuedByIads?: boolean;
}

export class SamSite implements MissileOwner {
  readonly curr: BodyState = newBodyState();
  readonly ac: { world: World; massModel: { cg: Vec3 } };
  readonly sensors: MissileOwner['sensors'];
  readonly weapons = { seekerDirection: new Vec3(1, 0, 0) };
  kills = 0;
  readonly parts: { target: GroundTarget; search: boolean; track: boolean; rounds: number }[] = [];
  /** Simultaneous active fire-control tracking channels (1 for SA-11/SA-15, up to 6 for S-400). */
  readonly channels: SamTrackChannel[] = [];
  /** Hostiles the search radar (or IADS early-warning cue) has seen, and when. */
  private readonly detected = new Map<number, SamDetectedContact>();
  private clock = 0;
  private sample = 0;
  private readonly engaged = new Map<number, number>();
  /** Silent (all radars off) until then: an anti-radiation missile was seen coming, or IADS blinking ordered EMCON. */
  emconUntil = -Infinity;
  /** True while IadsNetwork holds this shooter's search radar silent waiting for a cued target to enter its pop-up ambush zone. */
  iadsAmbushHold = false;
  /** Number of tactical shoot-and-scoot relocations executed by this mobile site. */
  scootCount = 0;
  private lastScootAt = -Infinity;
  private pendingScootAt = Infinity;
  private readonly los = new Vec3();
  private remote: SamRemoteState | null = null;

  constructor(
    readonly id: number,
    readonly team: number,
    readonly system: SamSystem,
    readonly missile: MissileData | null,
    readonly north: number,
    readonly east: number,
    readonly heading: number,
    ground: GroundCombat,
    world: World,
    partIds?: number[],
  ) {
    this.ac = { world, massModel: { cg: new Vec3() } };
    const c = Math.cos(heading), s = Math.sin(heading);
    for (const [i, p] of system.parts.entries()) {
      const target = ground.targets.find((t) => t.id === partIds?.[i]) ?? ground.addTarget(
        { kind: p.kind, north: north + p.along * c - p.across * s, east: east + p.along * s + p.across * c, name: p.name, team, heading },
        world.terrain,
        partIds?.[i],
      );
      this.parts.push({ target, search: !!p.search, track: !!p.track, rounds: p.rounds ?? 0 });
    }
    this.sensors = Object.defineProperties(
      { guidanceSupport: (targetId: number) => this.support(targetId), config: { radar: { beam_deg: system.trackBeam_deg } } },
      {
        lock: { get: () => (this.trackHeld ? this.track : null), enumerable: true },
        radarOn: { get: () => this.trackRadarOn, enumerable: true },
      },
    ) as MissileOwner['sensors'];
    this.curr.pos.copy(this.trackPart?.target.pos ?? this.parts[0].target.pos);
  }

  get name(): string { return this.system.name; }
  /** Primary tracked aircraft (first active fire-control channel), preserved for single-channel callers & remote sync. */
  get track(): AircraftEntity | null { return this.channels[0]?.target ?? null; }
  set track(value: AircraftEntity | null) {
    if (!value) { this.channels.length = 0; return; }
    const existing = this.channels.find((ch) => ch.target === value);
    if (existing) return;
    this.channels[0] = {
      target: value,
      seen: this.clock,
      since: this.clock,
      pos: value.curr.pos.clone(),
      vel: value.curr.quat.rotate(value.curr.vel),
      salvoLeft: 0,
      lastLaunch: -Infinity,
    };
  }

  private get searchPart() { return this.parts.find((p) => p.search && !p.target.destroyed) ?? null; }
  private get trackPart() { return this.parts.find((p) => p.track && !p.target.destroyed) ?? null; }
  /** The site can still perform its mission (search-only EW radar: searchPart alive; shooter SAM: trackPart alive). */
  get alive(): boolean { return this.system.maxTracks === 0 ? this.searchPart !== null : this.trackPart !== null; }
  get destroyed(): boolean { return this.parts.every((p) => p.target.destroyed); }
  get rounds(): number { return this.parts.reduce((n, p) => n + (p.target.destroyed ? 0 : p.rounds), 0); }
  get silent(): boolean { return this.remote?.silent ?? (this.clock < this.emconUntil || this.iadsAmbushHold); }
  /** The search radar (or, without it, a TELAR searching its sector) is transmitting RF energy. */
  get searchRadarOn(): boolean {
    if (this.system.passiveIr) return false;
    return this.remote?.searchOn ?? (!this.silent && (this.searchPart !== null || this.trackPart !== null));
  }
  get trackRadarOn(): boolean {
    if (this.system.passiveIr) return false;
    return this.remote?.trackOn ?? (!this.silent && this.trackPart !== null && this.channels.length > 0);
  }
  get trackHeld(): boolean {
    if (this.remote) return this.remote.held;
    if (this.system.passiveIr) return this.channels.some((c) => this.clock - c.seen <= 0.6);
    return this.trackRadarOn && this.channels.some((c) => this.clock - c.seen <= 0.6);
  }

  /** Current hostiles held by this site's own search radar (read by IadsNetwork for cross-battery cueing). */
  searchContacts(): readonly SamDetectedContact[] {
    const out: SamDetectedContact[] = [];
    for (const d of this.detected.values()) {
      if (!d.cuedByIads && d.target.alive && this.clock - d.last <= Math.max(2 * this.system.scan_s, 6)) out.push(d);
    }
    return out;
  }

  /** Inject an external early-warning track from IadsNetwork (e.g. Nebo-M VHF radar or friendly AWACS). */
  injectIadsCue(target: AircraftEntity, pos: Vec3, vel: Vec3): void {
    if (this.destroyed || this.system.maxTracks === 0 || !target.alive) return;
    const prev = this.detected.get(target.id);
    this.detected.set(target.id, {
      target,
      pos: pos.clone(),
      vel: vel.clone(),
      first: prev ? prev.first : this.clock - this.system.reaction_s * 0.4,
      last: this.clock,
      cuedByIads: true,
    });
  }

  /** Force a brief EMCON blink period (called by IadsNetwork when coordinating radar blinking against ARM threats). */
  forceEmcon(duration_s: number): void {
    this.emconUntil = Math.max(this.emconUntil, this.clock + duration_s);
    this.dropAllTracks();
  }

  /** Clear ambush silence immediately when IadsNetwork cues a hostile entering this battery's pop-up engagement zone. */
  setAmbushHold(hold: boolean): void {
    this.iadsAmbushHold = hold;
    if (hold) this.dropAllTracks();
  }

  /** Command mobile launchers (`sa11`, `sa15`, `pantsir`) to relocate ~250 m across terrain (shoot-and-scoot). */
  triggerScoot(world: Battlespace, tag = 0): boolean {
    if (!this.system.canScoot || this.destroyed || this.clock - this.lastScootAt < 25) return false;
    const angle = seededSample(world.seed, 'sam:scoot-dir', this.id, this.scootCount, tag) * Math.PI * 2;
    const dist = 220 + 160 * seededSample(world.seed, 'sam:scoot-dist', this.id, this.scootCount, tag + 1);
    const dn = Math.cos(angle) * dist, de = Math.sin(angle) * dist;
    let moved = false;
    for (const p of this.parts) {
      if (p.target.destroyed) continue;
      p.target.setRoute([[p.target.pos.x + dn, p.target.pos.y + de]], 11);
      moved = true;
    }
    if (moved) {
      this.scootCount++;
      this.lastScootAt = this.clock;
      this.pendingScootAt = Infinity;
    }
    return moved;
  }

  remoteState(): SamRemoteState {
    const ch = this.channels[0];
    return {
      track: ch?.target.id ?? null,
      silent: this.silent,
      searchOn: this.searchRadarOn,
      trackOn: this.trackRadarOn,
      held: this.trackHeld,
      clock: this.clock,
      pos: (ch?.pos ?? this.curr.pos).toArray(),
      vel: (ch?.vel ?? new Vec3()).toArray(),
      rounds: this.parts.map((p) => p.rounds),
    };
  }
  applyRemote(s: SamRemoteState, aircraft: readonly AircraftEntity[]): void {
    this.remote = s; this.clock = s.clock;
    const t = aircraft.find((e) => e.id === s.track) ?? null;
    if (t) {
      this.channels.length = 1;
      this.channels[0] = { target: t, seen: s.clock, since: s.clock, pos: Vec3.from(s.pos), vel: Vec3.from(s.vel), salvoLeft: 0, lastLaunch: -Infinity };
    } else this.channels.length = 0;
    this.parts.forEach((p, i) => { p.rounds = s.rounds[i] ?? 0; });
  }

  /** This vehicle's radar is transmitting RF now (passive IR MANPADS never emit RF). */
  isEmitting(target: GroundTarget): boolean {
    if (this.system.passiveIr) return false;
    const part = this.parts.find((p) => p.target === target);
    if (!part || target.destroyed || this.silent) return false;
    if (part.search) return this.searchRadarOn;
    return part.track && (this.trackRadarOn || (this.searchPart === null && this.searchRadarOn));
  }

  /** Where the radar a receiver hears stands (null for passive IR MANPADS). */
  get radarPos(): Vec3 | null {
    if (this.system.passiveIr) return null;
    return (this.searchPart ?? this.trackPart)?.target.pos ?? null;
  }
  /** The RF radar vehicles (what an anti-radiation missile homes on), live. */
  get emitters(): GroundTarget[] {
    if (this.system.passiveIr) return [];
    return this.parts.filter((p) => (p.search || p.track) && !p.target.destroyed).map((p) => p.target);
  }

  private support(targetId: number): GuidanceSupport | null {
    if (this.silent) return null;
    const ch = this.channels.find((c) => c.target.id === targetId && this.clock - c.seen <= 0.6);
    if (!ch) return null;
    return { targetId, kind: 'stt', position: ch.pos.clone(), velocity: ch.vel.clone(), age: this.clock - ch.seen, quality: 1 };
  }

  /** True when this site's electronic-warfare GNSS jammer covers world point `pos` (silent during EMCON). */
  gnssJammedAt(pos: Vec3): boolean {
    if (this.silent) return false;
    const r = this.system.gnssJamRadius_m;
    const part = this.searchPart ?? this.trackPart;
    if (r <= 0 || !part) return false;
    return Math.hypot(pos.x - part.target.pos.x, pos.y - part.target.pos.y) <= r;
  }

  /** The site's radar reach against this aircraft (m): frequency-band RCS, self-screening burn-through & SOJ escort jamming. */
  private reach(e: AircraftEntity, from: Vec3, base: number, band: RadarBand, modeGain: number, world: Battlespace): number {
    const toward = e.curr.quat.rotateInverse(Vec3.sub(from, e.curr.pos).normalize());
    const rcs = Math.max(rcsToward(e.ac, toward, band), 1e-6);
    const unjammed = base * Math.pow(rcs, 0.25);
    const selfJammed = e.defense
      ? e.defense.jammedRange(unjammed, { radarRange_m: base, eccm: this.system.eccm, targetRcs_m2: rcs, modeGain, aspectBody: toward })
      : unjammed;
    const soj = sojFactorFor(from, e.curr.pos, e.id, base, this.system.eccm, world, this.ac.world);
    return selfJammed * soj;
  }

  /** What a radar at `from` can see of this aircraft: line of sight over terrain & curved Earth, not notched. */
  private visible(e: AircraftEntity, from: Vec3): { range: number; radial: number } | null {
    this.los.copy(e.curr.pos).sub(from);
    const range = this.los.length(), ground = Math.hypot(this.los.x, this.los.y);
    const horizon = Math.sqrt(2 * EARTH_EFFECTIVE_M * Math.max(-from.z, 1)) + Math.sqrt(2 * EARTH_EFFECTIVE_M * Math.max(-e.curr.pos.z, 0));
    if (ground > horizon) return null;
    if (!lineOfSight(this.ac, from, e.curr.pos)) return null;
    const v = e.curr.quat.rotate(e.curr.vel);
    const radial = v.dot(this.los) / Math.max(range, 1);
    return this.system.notch_ms > 0 && Math.abs(radial) < this.system.notch_ms ? null : { range, radial };
  }

  /** Passive IR visibility check for optical/IR-only MANPADS (Igla-S). */
  private visiblePassiveIr(e: AircraftEntity, from: Vec3): { range: number } | null {
    this.los.copy(e.curr.pos).sub(from);
    const range = this.los.length();
    if (range > this.system.searchRange_m * 1.4 || range < 100) return null;
    if (!lineOfSight(this.ac, from, e.curr.pos)) return null;
    const tx = opticalTransmission(this.ac.world, from, e.curr.pos, 'ir');
    if (tx < 0.2) return null;
    const toward = e.curr.quat.rotateInverse(this.los.clone().scale(-1 / range));
    const heat = Math.max(0.1, irToward(e.ac, toward));
    const irReach = this.system.searchRange_m * Math.pow(heat * tx, 0.25) * irAtmosphericFactor(from, e.curr.pos);
    return range <= irReach ? { range } : null;
  }

  /** Once per sensor step (10 Hz): search, multi-channel track, engage & shoot-and-scoot. */
  update(world: Battlespace, dt: number): void {
    this.clock += dt; this.sample++;
    // Keep site reference position synced to moving warships or scooting launchers
    const anchor = this.trackPart?.target ?? this.parts[0]?.target;
    if (anchor) this.curr.pos.copy(anchor.pos);
    this.showState();
    const sys = this.system, seed = world.seed;
    if (this.destroyed) { this.dropAllTracks(); return; }
    // Execute scheduled post-salvo / post-EMCON shoot-and-scoot once our SARH missiles & inbound ARM threat clear
    const armInbound = world.ground.bombs.some((b) => !b.dead && b.data.guidance?.type === 'arm' && this.parts.some((p) => p.target === b.locked));
    if (this.clock >= this.pendingScootAt && !this.silent && !armInbound && !world.missiles.some((m) => m.owner === this && !m.dead && m.data.seekerType === 'sarh')) {
      this.triggerScoot(world, this.sample);
    }
    if (sys.passiveIr) {
      this.updatePassiveIr(world);
      return;
    }
    if (this.silent || !this.searchRadarOn) { this.dropAllTracks(); return; }
    const search = this.searchPart, antenna = (search ?? this.trackPart)!.target.pos.clone();
    antenna.z -= sys.antennaHeight_m;
    const searchRange = search ? sys.searchRange_m : sys.trackRange_m * 0.8;
    const turn0 = (this.clock - dt) / sys.scan_s, turn1 = this.clock / sys.scan_s;
    for (const e of world.airTargets()) {
      if (e.team === this.team || !e.alive) continue;
      const az = Math.atan2(e.curr.pos.y - antenna.y, e.curr.pos.x - antenna.x) / (2 * Math.PI);
      const phase = az - Math.floor(az);
      if (Math.floor(turn1 - phase) === Math.floor(turn0 - phase)) continue;
      const seen = this.visible(e, antenna);
      if (!seen) continue;
      const ratio = seen.range / Math.max(this.reach(e, antenna, searchRange, search ? sys.searchBand : sys.trackBand, 1.0, world), 1);
      const chance = clamp((1 + DETECTION_BAND - ratio) / (2 * DETECTION_BAND), 0, 1);
      if (seededSample(seed, 'sam:search', this.id, e.id, Math.floor(turn1)) >= chance) continue;
      const d = this.detected.get(e.id);
      this.detected.set(e.id, {
        target: e,
        pos: e.curr.pos.clone(),
        vel: e.curr.quat.rotate(e.curr.vel),
        first: d && this.clock - d.last < 3 * sys.scan_s ? d.first : this.clock,
        last: this.clock,
        cuedByIads: false,
      });
    }
    for (const [id, d] of this.detected) if (this.clock - d.last > 4 * sys.scan_s + 2 || !d.target.alive) this.detected.delete(id);
    // Non-omniscient ARM warning: detect incoming anti-radiation missiles once they enter radar horizon + LOS + search reach.
    for (const bomb of world.ground.bombs) {
      if (bomb.dead || bomb.data.guidance?.type !== 'arm' || !bomb.locked) continue;
      if (!this.parts.some((p) => p.target === bomb.locked)) continue;
      const dist = Vec3.sub(bomb.pos, antenna).length();
      if (dist <= searchRange * 0.75 && radarHorizon(antenna, bomb.pos) && lineOfSight(this.ac, antenna, bomb.pos)) {
        this.warnArm(world, bomb.id, 0.7, bomb.pos);
        if (this.silent) { this.dropAllTracks(); return; }
      }
    }
    if (sys.maxTracks > 0) {
      this.updateTracks(world, antenna);
      this.engage(world);
    }
  }

  private updatePassiveIr(world: Battlespace): void {
    const part = this.trackPart;
    if (!part) { this.dropAllTracks(); return; }
    const origin = part.target.pos.clone();
    origin.z -= this.system.antennaHeight_m;
    for (const e of world.airTargets()) {
      if (e.team === this.team || !e.alive) continue;
      const seen = this.visiblePassiveIr(e, origin);
      if (!seen) continue;
      const d = this.detected.get(e.id);
      this.detected.set(e.id, {
        target: e,
        pos: e.curr.pos.clone(),
        vel: e.curr.quat.rotate(e.curr.vel),
        first: d && this.clock - d.last < 3 ? d.first : this.clock,
        last: this.clock,
        cuedByIads: false,
      });
    }
    for (const [id, d] of this.detected) if (this.clock - d.last > 4 || !d.target.alive) this.detected.delete(id);
    this.updateTracks(world, origin);
    this.engage(world);
  }

  /** The vehicles' look: search antennas turning while they transmit, turrets on primary track, rounds left. */
  private showState(): void {
    const primary = this.channels[0];
    for (const p of this.parts) {
      p.target.rounds = p.rounds;
      if (p.search && this.searchRadarOn) p.target.spin = ((this.clock / this.system.scan_s) % 1) * 2 * Math.PI;
      if (primary && (p.track || p.rounds > 0)) p.target.aim = Math.atan2(primary.pos.y - p.target.pos.y, primary.pos.x - p.target.pos.x);
    }
  }

  private dropAllTracks(): void { this.channels.length = 0; }

  private updateTracks(world: Battlespace, antenna: Vec3): void {
    const sys = this.system, part = this.trackPart;
    if (!part) { this.dropAllTracks(); return; }
    const radar = part.target.pos.clone(); radar.z -= sys.antennaHeight_m;
    // Maintain existing active tracking channels (up to sys.maxTracks)
    for (let i = this.channels.length - 1; i >= 0; i--) {
      const ch = this.channels[i], e = ch.target;
      let held = false;
      if (e.alive) {
        if (sys.passiveIr) {
          const seen = this.visiblePassiveIr(e, radar);
          held = !!seen && seen.range <= sys.trackRange_m * 1.1;
        } else {
          const seen = this.visible(e, radar);
          const inReach = !!seen && seen.range <= this.reach(e, radar, sys.trackRange_m * 1.15, sys.trackBand, 1.45, world);
          const chaff = world.decoys.some((d) => d.alive && d.kind === 'chaff' && d.owner === e && Vec3.sub(d.pos, e.curr.pos).length() < 400);
          const towed = world.decoys.some((d) => d.alive && d.kind === 'towed' && d.owner === e && d.age >= COMBAT.defense.towedDeploy_s);
          const drfmBoost = e.defense?.drfmActive ? (COMBAT.defense.drfmDecoyBoost ?? 1.5) : 1;
          const breakChance = (chaff ? 0.18 : 0) + (towed ? 0.24 : 0);
          const broken = breakChance > 0 && seededSample(world.seed, 'sam:chaff', this.id, e.id, this.sample) < clamp(breakChance * drfmBoost, 0, 0.85);
          held = inReach && !broken;
        }
      }
      if (held) {
        ch.seen = this.clock;
        ch.pos.copy(e.curr.pos);
        e.curr.quat.rotate(e.curr.vel, ch.vel);
      }
      if (this.clock - ch.seen > 2.5 || !e.alive) this.channels.splice(i, 1);
    }
    if (this.channels.length >= sys.maxTracks) return;
    // Fill free fire-control channels with nearest detected hostiles inside the engagement envelope
    const candidates: { e: AircraftEntity; range: number }[] = [];
    for (const e of world.airTargets()) {
      if (!e.alive || e.team === this.team || this.channels.some((c) => c.target === e)) continue;
      const d = this.detected.get(e.id);
      if (!d || this.clock - d.last > Math.max(2 * sys.scan_s + 0.5, 4)) continue;
      const range = Vec3.sub(e.curr.pos, antenna).length(), alt = -e.curr.pos.z;
      if (range > sys.trackRange_m || alt > sys.maxAlt_m * 1.1 || this.clock - d.first < sys.reaction_s * 0.5) continue;
      candidates.push({ e, range });
    }
    candidates.sort((a, b) => a.range - b.range);
    for (const { e } of candidates) {
      if (this.channels.length >= sys.maxTracks) break;
      const ok = sys.passiveIr ? !!this.visiblePassiveIr(e, radar) : !!this.visible(e, radar);
      if (!ok) continue;
      this.channels.push({
        target: e,
        since: this.clock,
        seen: this.clock,
        pos: e.curr.pos.clone(),
        vel: e.curr.quat.rotate(e.curr.vel),
        salvoLeft: 0,
        lastLaunch: -Infinity,
      });
    }
  }

  private engage(world: Battlespace): void {
    const sys = this.system;
    if (!this.missile || sys.salvo <= 0) return;
    for (const ch of this.channels) {
      const e = ch.target;
      if (this.clock - ch.seen > 0.6 || this.clock - ch.since < sys.reaction_s * 0.5) continue;
      const launcher = this.parts.find((p) => !p.target.destroyed && p.rounds > 0);
      if (!launcher) return;
      const rel = Vec3.sub(ch.pos, launcher.target.pos), range = rel.length(), alt = -ch.pos.z;
      const receding = clamp(ch.vel.dot(rel) / Math.max(range, 1) / 300, 0, 1);
      const maxRange = sys.maxRange_m * (1 - 0.45 * receding);
      if (range < sys.minRange_m || range > maxRange || alt < sys.minAlt_m || alt > sys.maxAlt_m) { ch.salvoLeft = 0; continue; }
      if (ch.salvoLeft === 0) {
        if (this.clock - (this.engaged.get(e.id) ?? -Infinity) < sys.reengage_s) continue;
        if (world.missiles.some((m) => m.owner === this && m.designatedId === e.id && !m.dead)) continue;
        ch.salvoLeft = sys.salvo; this.engaged.set(e.id, this.clock);
      }
      if (this.clock - ch.lastLaunch < sys.salvoInterval_s) continue;
      const az = Math.atan2(rel.y, rel.x), el = sys.launchElevation_deg * DEG;
      this.curr.pos.copy(launcher.target.pos); this.curr.pos.z -= launcher.target.half.z + 1;
      this.curr.vel.set(0, 0, 0);
      Quat.fromEuler(az, el, 0, this.curr.quat);
      const station = { id: `${this.id}`, pos: new Vec3(), launch: 'rail' } as unknown as Station;
      world.launch(this, e, this.missile, station, {
        designatedId: e.id,
        cuePosition: ch.pos,
        cueVelocity: ch.vel,
        source: sys.passiveIr ? 'irst' : 'radar',
        cueDirection: rel.clone().normalize(),
      });
      launcher.rounds--; ch.salvoLeft--; ch.lastLaunch = this.clock;
      // Mobile SAM batteries schedule shoot-and-scoot relocation after completing a salvo
      if (sys.canScoot && ch.salvoLeft === 0) this.pendingScootAt = Math.min(this.pendingScootAt, this.clock + 8);
    }
  }

  /**
   * An anti-radiation missile is observed coming at the site: the radars go silent for a while (seeded),
   * and mobile launchers schedule a shoot-and-scoot move.
   */
  warnArm(world: Battlespace, missileId: number, discipline = 0.7, threatPos?: Vec3): void {
    if (this.system.passiveIr || this.silent || !this.searchRadarOn) return;
    if (threatPos) {
      const part = this.searchPart ?? this.trackPart;
      if (!part) return;
      const antenna = part.target.pos.clone(); antenna.z -= this.system.antennaHeight_m;
      const reach = (this.searchPart ? this.system.searchRange_m : this.system.trackRange_m * 0.8) * 1.1;
      if (Vec3.sub(threatPos, antenna).length() > reach || !radarHorizon(antenna, threatPos) || !lineOfSight(this.ac, antenna, threatPos)) return;
    }
    if (seededSample(world.seed, 'sam:emcon', this.id, missileId, 0) < discipline) {
      this.emconUntil = this.clock + 25 + 20 * seededSample(world.seed, 'sam:emcon-time', this.id, missileId, 1);
      // Mobile launchers pack up and relocate after surviving the EMCON window
      if (this.system.canScoot) this.pendingScootAt = Math.min(this.pendingScootAt, this.emconUntil + 5);
    }
  }

  /** What a receiver at this aircraft hears from the site: its search sweep, its tracking radar on it (null for MANPADS). */
  emissionAt(e: AircraftEntity, sensitivity: number): 'search' | 'track' | null {
    if (this.system.passiveIr || this.silent) return null;
    if (this.trackRadarOn && this.channels.some((c) => c.target === e && this.clock - c.seen <= 0.6)) return 'track';
    const radar = (this.searchPart ?? this.trackPart)?.target;
    if (!radar || !this.searchRadarOn) return null;
    const range = Vec3.sub(e.curr.pos, radar.pos).length();
    return range <= (this.searchPart ? this.system.searchRange_m : this.system.trackRange_m) * 1.6 * sensitivity
      && radarHorizon(radar.pos, e.curr.pos)
      && lineOfSight(this.ac, radar.pos, e.curr.pos) ? 'search' : null;
  }

  snapshot() {
    return {
      id: this.id,
      system: this.system.id,
      team: this.team,
      parts: this.parts.map((p) => ({ target: p.target.id, rounds: p.rounds })),
      track: this.track?.id ?? null,
      tracks: this.channels.map((c) => c.target.id),
      silent: this.silent,
      scootCount: this.scootCount,
      kills: this.kills,
    };
  }
}
