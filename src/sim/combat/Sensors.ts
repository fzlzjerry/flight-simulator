/** Swept game sensors, finite observation memory and explicit weapon support. */
import type { SamSite } from './SamSite';
import type { Awacs } from './Awacs';
import { isShip, type GroundTarget } from './GroundCombat';
import type { World } from '../World';
import type { Aircraft } from '../Aircraft';
import { Vec3 } from '../math/vec3';
import { clamp, DEG } from '../units';
import { BASIC_COMBAT_SYSTEMS, type DatalinkProtocol, type RadarMode, type RadarNctrConfig } from '../data/combatSchema';
import type { AircraftEntity, Battlespace } from './Battlespace';
import { irToward, rcsToward, type RadarBand } from './signature';
import { GAME_OBSERVATION_DEFAULTS, measureBearing } from './observations';
import { seededSample } from './random';
import { opticalTransmission } from '../CloudVisibility';
import { COMBAT } from './tuning';
import { sojFactorFor, type JammingContext } from './Defense';

/** 4/3 effective Earth radius (m) for standard atmospheric radar refraction. */
export const EARTH_EFFECTIVE_M = 6.371e6 * (4 / 3);

export const VISUAL_RANGE = 6000;
export type SensorSource = 'radar' | 'irst' | 'datalink' | 'emitter';
export type ObservationSource = 'radar' | 'irst' | 'visual' | 'datalink';
export type AgRadarMode = 'rbm' | 'gmti' | 'sea';
export type NctrCategory = 'FIGHTER' | 'STEALTH' | 'AWACS' | 'TANKER' | 'LARGE';
export type NctrBlockReason = 'RANGE' | 'ASPECT' | 'STT REQ' | 'JAMMED' | 'L-BAND';
export type AcmBoxKind = 'bore' | 'wide' | 'vertical' | 'hmd';
export type RadarScanPattern = 'wide' | 'narrow' | 'spotlight';

/** Stabilised narrow-beam Spotlight search cone projected on HUD, FCR, and SA. */
export interface SpotlightBoxSpec {
  /** Horizon-relative centre azimuth off heading (rad) */
  cueAz: number;
  /** Horizon-relative centre elevation (rad) */
  elevation: number;
  /** Half-azimuth cone width (rad, 5°) */
  azHalf: number;
  /** Half-elevation cone height (rad) */
  elHalf: number;
  /** Detection range multiplier (e.g. 1.52 for AESA, 1.32 for MSA) */
  rangeGain: number;
  /** Animated scan phase 0..1 */
  scanPhase: number;
}

/** Non-Cooperative Target Recognition (NCTR) JEM/HRR radar signature classification state. */
export interface NctrClassification {
  /** Integration progress 0..1 */
  progress: number;
  /** Coarse target class (resolved at >= 40%) */
  category: NctrCategory | null;
  /** Exact airframe designation code (resolved at 100%, e.g. 'SU-27SM3', 'F-22A', 'E-3A') */
  typeCode: string | null;
  /** Full airframe model name when fully resolved */
  modelName: string | null;
  /** Engine count inferred from JEM blade-passing harmonics when resolved */
  engines: number | null;
  /** Classification confidence 0..1 */
  confidence: number;
  /** Sensor clock time of last update */
  updatedAt: number;
  /** Active physical constraint preventing further NCTR resolution, if any */
  blockedReason?: NctrBlockReason;
}

/** Active close-combat radar acquisition box parameters (projected on HUD and FCR). */
export interface AcmBoxSpec {
  kind: AcmBoxKind;
  label: string;
  /** Half-azimuth extent in aircraft body frame (rad) */
  azHalf: number;
  /** Lower elevation bound in aircraft body frame (rad) */
  elMin: number;
  /** Upper elevation bound in aircraft body frame (rad) */
  elMax: number;
  /** Maximum close-combat acquisition range (m) */
  range_m: number;
  /** Current animated scan phase 0..1 */
  scanPhase: number;
  /** Target lock dwell progress 0..1 (> 0 while acquiring) */
  acquiring: number;
  /** World NED look direction for HMD box centering */
  centerDir?: Vec3;
}

/** Derive radar-observable airframe class, short designation and engine count from aircraft data. */
export function classifyAirframe(target: AircraftEntity): { category: NctrCategory; typeCode: string; modelName: string; engines: number } {
  const d = target.ac.data;
  const engines = Math.max(1, d.propulsion?.engines?.length ?? 1);
  const typeCode = (d.name.split(/\s+/)[0] || d.id).toUpperCase();
  let category: NctrCategory = 'FIGHTER';
  if (d.id.startsWith('awacs-') || /^(?:E-3|A-50|KJ-)/.test(typeCode)) category = 'AWACS';
  else if (d.id.startsWith('tanker') || /^KC-/.test(typeCode)) category = 'TANKER';
  else if ((d.signature?.rcs_m2.front ?? 1) <= 0.05) category = 'STEALTH';
  else if ((d.geometry?.span_m ?? 12) >= 25) category = 'LARGE';
  return { category, typeCode, modelName: d.name, engines };
}
export interface AgRadarReturn {
  id: number;
  name: string;
  kind: 'ground' | 'moving' | 'sea';
  az: number;
  range: number;
  dn: number;
  de: number;
  speed: number;
  course: number;
  selected: boolean;
}
export interface AgRadarMap {
  mode: AgRadarMode;
  cols: number;
  rows: number;
  /** Row-major 0..1 terrain/sea reflectivity grid (row 0 = farthest range, col 0 = left azimuth). */
  cells: number[];
  returns: AgRadarReturn[];
  scale: number;
}
export interface ContactIdentity {
  affiliation: 'unknown' | 'friendly' | 'hostile';
  source: 'none' | 'iff' | 'visual' | 'mission' | 'attack' | 'datalink';
  time: number;
}
export interface Observation { position: Vec3; velocity: Vec3; time: number; source: ObservationSource; quality: number; }
/** A direction-only observation. Absence of position/range is intentional and must survive every consumer. */
export interface BearingContact {
  targetId: number; kind: 'jammer' | 'velocity'; direction: Vec3; az: number; el: number;
  closure: number | null; time: number; quality: number; identity: ContactIdentity;
}
export interface Track {
  /** Identity only; navigation consumers use the observation, not target.curr. */
  target: AircraftEntity; targetId: number;
  position: Vec3; velocity: Vec3; radarObservation: Observation | null;
  irstObservation: Observation | null; visualObservation: Observation | null; identity: ContactIdentity;
  lastSeen: number; radarAt: number; irstAt: number; visualAt: number;
  radar: boolean; irst: boolean; visual: boolean;
  /** True when currently tracked via 360° spherical DAS / EODAS passive IR rather than narrow nose IRST. */
  das?: boolean;
  /** True when detected solely by a low-frequency L-band / VHF anti-stealth array (coarse angular/range cue). */
  lBand?: boolean;
  /** Non-Cooperative Target Recognition (NCTR) classification result when radar NCTR mode is active. */
  nctr?: NctrClassification;
  quality: number; state: 'tracking' | 'coasting';
  range: number; az: number; el: number; closure: number;
}
/** A false radar echo injected by a hostile aircraft's DRFM deception jammer (RGPO/VGPO ghost target). */
export interface RadarGhost {
  id: number;
  sourceId: number;
  position: Vec3;
  velocity: Vec3;
  range: number;
  az: number;
  el: number;
  time: number;
}
export interface GuidanceSupport {
  targetId: number; kind: 'tws' | 'stt' | 'datalink' | 'irst'; position: Vec3; velocity: Vec3; age: number; quality: number; donorId?: number;
}
/** what a radar warning receiver hears: an aircraft's radar or jammer, an AWACS, a SAM site's radars, or radar-directed AAA */
export type RwrSource = AircraftEntity | Awacs | SamSite | GroundTarget;
export interface RwrThreat {
  from: RwrSource; az: number; locked: boolean; name: string;
  level: 'search' | 'track' | 'illumination' | 'jammer';
  /** seconds since this receiver first heard the emitter (a new threat is flagged) */
  age: number;
  direction: Vec3; lastSeen: number; quality: number; state: 'fresh' | 'memory';
  /** Approximate range estimated from received signal strength (m; noisy, for RWR ring placement). */
  estRange_m?: number;
  /** Operating frequency band of the emitter. */
  band?: RadarBand;
}
/** A hostile a teammate's radar or IRST holds, received over the network datalink (as the donor last saw it). */
export interface DatalinkTrack {
  target: AircraftEntity; targetId: number; donor: AircraftEntity;
  position: Vec3; velocity: Vec3;
  /** sensor clock of the donor's observation, on this suite's clock */
  time: number;
  quality: number; identity: ContactIdentity; receivedAt: number;
  /** Shared NCTR classification from the donor when available. */
  nctr?: { category: NctrCategory | null; typeCode: string | null; engines: number | null };
}
/** A teammate on the network: its own reported position (precise participant location) */
export interface Teammate { entity: AircraftEntity; position: Vec3; velocity: Vec3; time: number }
/** network datalink update interval (s): the shared picture refreshes in steps, as a time-slotted network does */
export const DATALINK_S = 1;

export function lineOfSight(ac: { readonly world: World }, a: Vec3, b: Vec3): boolean {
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
/** True when `a` and `b` are within the 4/3-Earth refracted radar horizon. */
export function radarHorizon(a: Vec3, b: Vec3): boolean {
  const ground = Math.hypot(b.x - a.x, b.y - a.y);
  const horizon = Math.sqrt(2 * EARTH_EFFECTIVE_M * Math.max(-a.z, 1)) + Math.sqrt(2 * EARTH_EFFECTIVE_M * Math.max(-b.z, 1));
  return ground <= horizon;
}

/**
 * Altitude-dependent MWIR/LWIR atmospheric transmission multiplier on IR detection range.
 * Anchored to 1.0 at 5 km mean altitude: humid sea-level air absorbs more (~0.78×), dry stratospheric air
 * transmits much farther (~1.35× at 12+ km).
 */
export function irAtmosphericFactor(from: Vec3, to: Vec3): number {
  const meanAlt = Math.max(0, -(from.z + to.z) * 0.5);
  return clamp(0.78 + 0.22 * (meanAlt / 5000) + 0.16 * clamp((meanAlt - 5000) / 7000, 0, 1.5), 0.78, 1.38);
}

/**
 * Unjammed radar detection range (m) accounting for:
 *  - fourth-root RCS scaling in the radar's operating band (X vs S/VHF),
 *  - planar AESA off-boresight aperture projection loss (cos θ)^0.625 (mechanically gimbaled MSA has no scan loss),
 *  - pulse-Doppler HPRF (head-on high closure) vs MPRF (receding tail-chase) sensitivity difference.
 */
export function radarRange(radarAc: Aircraft, target: AircraftEntity, from: Vec3, offBoresightRad = 0, closureMs?: number, pdMode = true): number {
  const r = radarAc.data.sensors?.radar;
  if (!r) return 0;
  const d = target.curr.quat.rotateInverse(Vec3.sub(from, target.curr.pos).normalize());
  const band = r.band ?? 'x';
  let range = r.range_km * 1000 * Math.pow(Math.max(rcsToward(target.ac, d, band), 1e-6) / r.refRcs_m2, 0.25);
  const isAesa = r.type === 'aesa';
  if (isAesa && offBoresightRad > 1e-4) {
    range *= Math.pow(Math.max(Math.cos(offBoresightRad), 0.15), 0.625);
  }
  if (pdMode && closureMs !== undefined) {
    // High closing (HPRF) = 1.0; cold/receding tail aspect (MPRF) reduces range (less on wideband AESA than legacy MSA)
    const coldFloor = isAesa ? 0.84 : 0.68;
    const t = clamp((closureMs + 60) / 140, 0, 1);
    range *= coldFloor + (1 - coldFloor) * t;
  }
  return range;
}

export class SensorSuite {
  radarOn = true;
  mode: RadarMode = 'pd';
  agMode: AgRadarMode = 'rbm';
  source: SensorSource = 'radar';
  selectedId: number | null = null;
  irstLockId: number | null = null;
  /** Search azimuth pattern: 'wide' (±60°), 'narrow' (±20°), or 'spotlight' (±5° high-dwell long-range pencil beam). */
  scanPattern: RadarScanPattern = 'wide';
  bars: 1 | 3 | 5 = 3;
  elevation = 0;
  rangeScale = 160000;
  hmdOn = false;
  /** Radar NCTR (Non-Cooperative Target Recognition / "开盒") interrogation mode. */
  nctrOn = false;
  /** Wide HUD close-combat acquisition box when in ACM mode (false = 16°×16° Bore, true = 36°×26° HUD Wide). */
  acmWide = false;
  viewAvailable = true;
  readonly lookDirection = new Vec3(1, 0, 0);
  readonly tracks: Track[] = [];
  readonly rwr: RwrThreat[] = [];
  readonly bearingContacts: BearingContact[] = [];
  /** False target echoes injected by hostile DRFM deception jammers (RGPO/VGPO). */
  readonly ghostTracks: RadarGhost[] = [];
  /** Target ids currently denying own-radar range via self-screening jamming outside burn-through. */
  readonly jammedIds = new Set<number>();
  /** Estimated physical burn-through range (m) against the currently locked or selected jamming target, or null. */
  lastBurnThrough_m: number | null = null;
  /** network datalink picture: hostiles held by teammates (not by this aircraft's own radar/IRST), and the teammates */
  readonly datalink: DatalinkTrack[] = [];
  readonly teammates: Teammate[] = [];
  private datalinkTimer = 0;
  private readonly heard = new Map<number, number>();
  private readonly rwrLast = new Map<number, number>();
  private readonly rwrMemory = new Map<number, RwrThreat>();
  private readonly identities = new Map<number, ContactIdentity>();
  private readonly emittedAt = new Set<number>();
  private readonly linkSupport = new Map<number, DatalinkTrack>();
  private readonly nctrCache = new Map<number, NctrClassification>();
  private sampleIndex = 0;
  private dropReason = '';
  private dropAt = -Infinity;
  private droppedId: number | null = null;
  /** Explicit mission briefings may identify contacts; an absent briefing never makes all other teams hostile. */
  readonly missionHostiles = new Set<number>();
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

  constructor(readonly self: AircraftEntity) { this.bars = this.config.radar.scanBars?.includes(3) === false ? this.config.radar.scanBars[0] : 3; }
  get config() { return this.self.ac.data.avionics ?? BASIC_COMBAT_SYSTEMS; }
  private get avionicsHealth(): number { return this.self.ac.damage.radarHealth; }
  private get radarOperable(): boolean { return this.avionicsHealth > 0.15; }
  get radarType(): 'msa' | 'aesa' { return this.self.ac.data.sensors?.radar?.type ?? (this.config.radar.interleavedSearch ? 'aesa' : 'msa'); }
  get observationConfig() { return { ...GAME_OBSERVATION_DEFAULTS, ...this.config.observation }; }
  get hmdAvailable(): boolean { return this.config.hmd === 'standard' || (this.config.hmd === 'optional' && this.self.ac.stores.upgrades.hmd); }
  get modes(): RadarMode[] {
    const modes = this.config.radar.modes.filter((m) => m !== 'hmd' || this.hmdAvailable);
    if (this.config.radar.velocitySearch !== false && !modes.includes('vs')) modes.push('vs');
    return modes;
  }
  get nctrConfig(): RadarNctrConfig | null {
    if (!this.self.ac.data.sensors?.radar) return null;
    const cfg = this.config.radar.nctr;
    if (cfg) return cfg.tier === 'none' ? null : cfg;
    return this.radarType === 'aesa'
      ? { tier: 'full', range_km: 115, dwell_s: 0.75, aspect_deg: 90, twsCapable: true }
      : { tier: 'basic', range_km: 65, dwell_s: 1.2, aspect_deg: 55, twsCapable: true };
  }
  get nctrAvailable(): boolean { return !!this.nctrConfig; }
  get inAcmMode(): boolean { return this.mode === 'acm' || this.mode === 'vertical' || this.mode === 'hmd'; }
  get acmBoxKind(): AcmBoxKind | null {
    if (this.mode === 'acm') return this.acmWide ? 'wide' : 'bore';
    if (this.mode === 'vertical') return 'vertical';
    if (this.mode === 'hmd') return 'hmd';
    return null;
  }
  get acmRange_m(): number {
    if (this.mode === 'acm' && !this.acmWide) return 12000;
    return 15000;
  }
  get acmBox(): AcmBoxSpec | null {
    if (!this.radarOn || !this.radarOperable || !this.self.ac.data.sensors?.radar || this.locked || !this.inAcmMode) return null;
    const acquiring = this.acquiringId !== null ? this.acquisition : 0;
    const scanPhase = this.sweep % 1;
    if (this.mode === 'hmd') {
      if (!this.hmdAvailable || !this.viewAvailable) return null;
      return { kind: 'hmd', label: 'HMD ACQ', azHalf: 6 * DEG, elMin: -6 * DEG, elMax: 6 * DEG, range_m: 15000, scanPhase, acquiring, centerDir: this.lookDirection.clone() };
    }
    if (this.mode === 'vertical') {
      return { kind: 'vertical', label: 'ACM VERT', azHalf: 5 * DEG, elMin: -8 * DEG, elMax: 50 * DEG, range_m: 15000, scanPhase, acquiring };
    }
    if (this.acmWide) {
      return { kind: 'wide', label: 'ACM HUD', azHalf: 18 * DEG, elMin: -8 * DEG, elMax: 18 * DEG, range_m: 15000, scanPhase, acquiring };
    }
    return { kind: 'bore', label: 'ACM BORE', azHalf: 8 * DEG, elMin: -8 * DEG, elMax: 8 * DEG, range_m: 12000, scanPhase, acquiring };
  }
  get acmNotice(): string {
    if (!this.inAcmMode) return `ACM OFF · ${this.modeLabel}`;
    if (this.mode === 'vertical') return 'ACM BOX · VERTICAL (15 km)';
    if (this.mode === 'hmd') return 'ACM BOX · HMD (15 km)';
    return this.acmWide ? 'ACM BOX · HUD WIDE (15 km)' : 'ACM BOX · BORE (12 km)';
  }
  get modeLabel(): string {
    return this.locked
      ? `STT ${this.mode === 'src' ? 'SRC' : 'PD'}`
      : { src: 'SRC', pd: 'SRC PD', tws: 'TWS', acm: this.acmWide ? 'ACM HUD' : 'ACM BORE', vertical: 'ACM V', hmd: 'HMD ACQ', vs: 'VS' }[this.mode];
  }
  get narrow(): boolean { return this.scanPattern !== 'wide'; }
  set narrow(v: boolean) { this.scanPattern = v ? 'narrow' : 'wide'; }
  get spotlight(): boolean { return this.scanPattern === 'spotlight'; }
  /** Detection range gain from scan-sector energy concentration (Spotlight > Narrow > Wide). */
  get scanRangeGain(): number {
    const aesa = this.radarType === 'aesa';
    if (this.scanPattern === 'spotlight') return aesa ? 1.52 : 1.32;
    if (this.scanPattern === 'narrow') return aesa ? 1.1 : 1.07;
    return 1.0;
  }
  get effectiveBars(): 1 | 3 | 5 { return this.scanPattern === 'spotlight' ? 1 : this.bars; }
  get spotlightBox(): SpotlightBoxSpec | null {
    if (!this.radarOn || !this.radarOperable || !this.self.ac.data.sensors?.radar || this.locked || this.inAcmMode || !this.spotlight || this.source !== 'radar') {
      return null;
    }
    const elHalf = Math.max(4 * DEG, this.config.radar.beam_deg * 0.65 * DEG);
    return {
      cueAz: this.cueAz,
      elevation: this.elevation,
      azHalf: this.scanWidth,
      elHalf,
      rangeGain: this.scanRangeGain,
      scanPhase: this.sweep % 1,
    };
  }
  get scanPatternNotice(): string {
    if (this.scanPattern === 'spotlight') {
      return `RADAR SPOTLIGHT · ±5° (+${Math.round((this.scanRangeGain - 1) * 100)}% RNG)`;
    }
    return this.scanPattern === 'narrow' ? 'RADAR SCAN · NARROW (±20°)' : 'RADAR SCAN · WIDE (±60°)';
  }
  cycleScanPattern(): RadarScanPattern {
    const order: readonly RadarScanPattern[] = ['wide', 'narrow', 'spotlight'];
    this.scanPattern = order[(order.indexOf(this.scanPattern) + 1) % order.length];
    this.sweep = 0;
    return this.scanPattern;
  }
  get scanWidth(): number {
    const deg = this.scanPattern === 'spotlight' ? 5 : this.scanPattern === 'narrow' ? 20 : 60;
    return Math.min(this.self.ac.data.sensors?.radar?.az_deg ?? 60, deg) * DEG;
  }
  get selected(): Track | null { return this.tracks.find((t) => t.targetId === this.selectedId) ?? null; }
  /** Selectable cooperative observations, including contacts correlated with an own sensor for display. */
  get cooperativeTracks(): readonly DatalinkTrack[] { return [...this.linkSupport.values()].filter((t) => this.cooperativeEligible(t)); }
  get selectedDatalink(): DatalinkTrack | null {
    const t = this.linkSupport.get(this.selectedId ?? -1);
    return t && this.cooperativeEligible(t) ? t : null;
  }
  private cooperativeEligible(t: DatalinkTrack): boolean {
    return this.self.alive && this.radarOperable && !!this.config.datalink && this.clock - t.time <= this.observationConfig.datalinkMemory_s
      && this.clock - t.receivedAt <= DATALINK_S * 1.5;
  }
  get selectedBearing(): BearingContact | null {
    const kind = this.source === 'emitter' ? 'jammer' : this.source === 'radar' && this.mode === 'vs' ? 'velocity' : undefined;
    return this.bearingContact(this.selectedId ?? -1, kind) ?? null;
  }
  get selectedObservation(): Observation | null {
    if (this.source === 'emitter' || this.mode === 'vs' && this.source === 'radar') return null;
    if (this.source === 'datalink') {
      const t = this.selectedDatalink;
      return t ? { position: t.position, velocity: t.velocity, time: t.time, source: 'datalink', quality: t.quality } : null;
    }
    const t = this.selected;
    return this.source === 'irst' ? t?.irst ? t.irstObservation : null : t?.radar ? t.radarObservation : null;
  }
  bearingContact(id: number, kind?: BearingContact['kind']): BearingContact | undefined {
    return this.bearingContacts.find((c) => c.targetId === id && c.kind === (kind ?? 'jammer'))
      ?? (kind ? undefined : this.bearingContacts.find((c) => c.targetId === id));
  }
  identity(targetId: number): ContactIdentity { return this.identities.get(targetId) ?? { affiliation: 'unknown', source: 'none', time: this.clock }; }
  /** Shared by FCR altitude coverage and the sensor's scan. Elevation is horizon-relative. */
  get scanBounds() {
    const half = this.spotlight
      ? Math.max(4 * DEG, this.config.radar.beam_deg * 0.65 * DEG)
      : this.config.radar.searchElevation_deg / 6 * DEG * this.bars + this.config.radar.beam_deg * DEG;
    return { azMin: this.scanLo, azMax: this.scanHi, elMin: this.elevation - half, elMax: this.elevation + half };
  }
  get lockStatus(): { state: 'idle' | 'searching' | 'acquiring' | 'locked' | 'lost'; targetId: number | null; progress: number; reason: string } {
    if (this.locked) return { state: 'locked', targetId: this.locked.id, progress: 1, reason: '' };
    if (this.acquiringId !== null) return { state: 'acquiring', targetId: this.acquiringId, progress: this.acquisition, reason: '' };
    if (this.requestedId !== null) return { state: 'searching', targetId: this.requestedId >= 0 ? this.requestedId : null, progress: 0, reason: 'WAITING FOR CONTACT' };
    if (this.clock - this.dropAt <= 3) return { state: 'lost', targetId: this.droppedId, progress: 0, reason: this.dropReason };
    return { state: 'idle', targetId: null, progress: 0, reason: '' };
  }
  /**
   * Multiplayer: another machine's radar as its owner reports it — on or off, its single-target track, and which aircraft
   * its beam swept in its last sample (what the receivers here hear). Its scan is not run here.
   */
  applyRemote(radarOn: boolean, lock: AircraftEntity | null, illuminated: Iterable<number>): void {
    this.radarOn = radarOn;
    this.locked = radarOn ? lock : null;
    this.emittedAt.clear();
    if (radarOn) for (const id of illuminated) this.emittedAt.add(id);
  }
  /**
   * Multiplayer: another machine's player's own radar and IRST tracks, as its machine reports them once a second (ages
   * on this suite's clock, which another machine's aircraft never advances) — what this machine's teammates' datalink
   * reads from it. Contacts not in this battle are left out.
   */
  applyRemoteTracks(list: readonly { target: number; pos: [number, number, number]; vel: [number, number, number]; age: number; quality: number; affiliation: ContactIdentity['affiliation']; radar: boolean }[], aircraft: readonly AircraftEntity[]): void {
    this.tracks.length = 0;
    for (const r of list) {
      const target = aircraft.find((e) => e.id === r.target);
      if (!target || target === this.self) continue;
      const o: Observation = { position: Vec3.from(r.pos), velocity: Vec3.from(r.vel), time: this.clock - Math.max(0, r.age), source: r.radar ? 'radar' : 'irst', quality: r.quality };
      const t = this.newTrack(target);
      t.identity = { affiliation: r.affiliation, source: r.affiliation === 'unknown' ? 'none' : 'datalink', time: this.clock };
      if (r.radar) { t.radar = true; t.radarAt = o.time; t.radarObservation = o; } else { t.irst = true; t.irstAt = o.time; t.irstObservation = o; }
      t.position.copy(o.position); t.velocity.copy(o.velocity); t.lastSeen = o.time; t.quality = r.quality;
    }
  }
  /** the aircraft the last sample's beam swept (sent to the other machines in a multiplayer game) */
  get emitted(): ReadonlySet<number> { return this.emittedAt; }
  /** This receiver was inside the emitted search/acquisition/track beam during the last sensor sample. */
  illuminated(id: number): boolean { return this.radarOn && this.emittedAt.has(id); }
  get lock(): AircraftEntity | null { return this.locked; }
  /** a lock request is waiting for detection or acquisition (requestLock again would cancel it) */
  get lockPending(): boolean { return this.requestedId !== null || this.acquiringId !== null; }
  /** Scenario/test setup hook; player and AI use requestLock and acquisition dwell. */
  set lock(value: AircraftEntity | null) { this.locked = value; this.lockMiss = 0; this.requestedId = this.acquiringId = null; this.acquisition = 0; if (value) { this.selectedId = value.id; this.dropAt = -Infinity; } }
  private loseLock(reason: string): void {
    this.droppedId = this.locked?.id ?? this.requestedId; this.dropReason = reason; this.dropAt = this.clock; this.lock = null;
  }
  reset(): void {
    this.lock = null; this.radarOn = true; this.mode = this.searchMode; this.agMode = 'rbm'; this.source = 'radar'; this.selectedId = this.irstLockId = null;
    this.hmdOn = false; this.nctrOn = false; this.acmWide = false; this.scanPattern = 'wide';
    this.tracks.length = this.rwr.length = 0; this.clock = this.sweep = this.elevation = 0; this.rangeScale = 160000;
    this.cueAz = 0; this.follow = true; this.bars = this.config.radar.scanBars?.includes(3) === false ? this.config.radar.scanBars[0] : 3; this.sampleIndex = 0;
    this.datalink.length = this.teammates.length = this.bearingContacts.length = this.ghostTracks.length = 0; this.datalinkTimer = 0; this.heard.clear();
    this.rwrLast.clear(); this.rwrMemory.clear(); this.identities.clear(); this.emittedAt.clear(); this.linkSupport.clear(); this.nctrCache.clear(); this.missionHostiles.clear();
    this.jammedIds.clear(); this.lastBurnThrough_m = null;
    this.dropAt = -Infinity; this.dropReason = ''; this.droppedId = null;
  }
  /** start in (and return to) this search mode, if the radar has it */
  setSearchMode(mode: RadarMode): void {
    if (!this.modes.includes(mode)) return;
    this.searchMode = this.mode = this.beforeAcm = this.beforeHmd = mode;
  }
  setRadar(on: boolean): void {
    this.radarOn = on;
    if (!on) {
      if (this.locked || this.lockPending) this.loseLock('RADAR OFF');
      this.emittedAt.clear();
      this.nctrCache.clear();
      for (const t of this.tracks) { t.radar = false; t.radarAt = -Infinity; t.radarObservation = null; t.nctr = undefined; }
    }
  }
  /** Toggle Non-Cooperative Target Recognition (NCTR / radar "开盒") interrogation mode. */
  toggleNctr(): { on: boolean; message: string } {
    const cfg = this.nctrConfig;
    if (!cfg) {
      this.nctrOn = false;
      return { on: false, message: 'RADAR NCTR · UNAVAILABLE' };
    }
    this.nctrOn = !this.nctrOn;
    if (!this.nctrOn) {
      this.nctrCache.clear();
      for (const t of this.tracks) t.nctr = undefined;
      return { on: false, message: 'RADAR NCTR · OFF' };
    }
    return { on: true, message: cfg.tier === 'full' ? 'RADAR NCTR · ON (AESA HRR)' : cfg.twsCapable ? 'RADAR NCTR · ON (JEM · TWS/STT)' : 'RADAR NCTR · ON (JEM · STT)' };
  }
  cycleMode(): void {
    const modes = this.modes;
    this.mode = modes[(modes.indexOf(this.mode) + 1) % modes.length];
    if (this.mode !== 'acm') this.acmWide = false;
    this.lock = null; this.sweep = 0;
    if (this.mode === 'hmd') this.hmdOn = true;
  }
  /** the ACM switch (as in War Thunder): straight into close-combat search, and back to the search mode it left */
  toggleAcm(): void {
    const modes = this.modes;
    if (this.inAcmMode) {
      this.mode = modes.includes(this.beforeAcm) ? this.beforeAcm : modes[0];
      this.acmWide = false;
    } else if (modes.includes('acm')) {
      if (this.mode !== 'hmd') this.beforeAcm = this.mode;
      this.mode = 'acm';
      this.acmWide = false;
    } else return;
    this.lock = null; this.sweep = 0;
  }
  /** Enter ACM or cycle close-combat acquisition box geometry: Bore (16°×16°) → HUD Wide (36°×26°) → Vertical (10°×58°) → HMD. */
  cycleAcmBox(): AcmBoxKind | null {
    const modes = this.modes;
    const order: AcmBoxKind[] = [];
    if (modes.includes('acm')) order.push('bore', 'wide');
    if (modes.includes('vertical')) order.push('vertical');
    if (modes.includes('hmd')) order.push('hmd');
    if (!order.length) return null;
    let next: AcmBoxKind;
    if (!this.inAcmMode) {
      this.beforeAcm = this.mode;
      next = order[0];
    } else {
      const idx = this.acmBoxKind ? order.indexOf(this.acmBoxKind) : -1;
      next = order[(idx + 1) % order.length];
    }
    if (next === 'bore') { this.mode = 'acm'; this.acmWide = false; }
    else if (next === 'wide') { this.mode = 'acm'; this.acmWide = true; }
    else if (next === 'vertical') { this.mode = 'vertical'; this.acmWide = false; }
    else { this.mode = 'hmd'; this.acmWide = false; this.hmdOn = true; }
    this.lock = null; this.sweep = 0;
    return next;
  }
  private get effectiveIrst() {
    return this.self.ac.data.sensors?.irst ?? (this.self.ac.stores.hasIrstPod()
      ? { name: 'Stealth IRST Pod', range_km: 75, az_deg: 55, el_deg: 45, laserRange_km: 18 }
      : undefined);
  }
  get availableSources(): SensorSource[] {
    const sources: SensorSource[] = [];
    if (this.self.ac.data.sensors?.radar) sources.push('radar');
    if (this.effectiveIrst || this.config.das?.trackAir) sources.push('irst');
    if (this.config.datalink) sources.push('datalink');
    if (this.self.ac.data.sensors?.rwr) sources.push('emitter');
    return sources;
  }
  /** Source/list selection cancels unfinished acquisition, without discarding an established radar or IRST lock. */
  setSource(source: SensorSource): boolean {
    if (!this.availableSources.includes(source)) return false;
    this.source = source;
    this.requestedId = this.acquiringId = null; this.acquisition = 0;
    return true;
  }
  cycleSource(): void {
    const sources = this.availableSources;
    if (sources.length) this.setSource(sources[(sources.indexOf(this.source) + 1) % sources.length]);
  }
  cycleBars(): void {
    const bars = this.config.radar.scanBars ?? [1, 3, 5];
    this.bars = bars[(bars.indexOf(this.bars) + 1) % bars.length]; this.sweep = 0;
  }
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
    const directional = this.source === 'emitter' || this.source === 'radar' && this.mode === 'vs';
    const candidates = directional
      ? this.bearingContacts.filter((t) => t.kind === (this.source === 'emitter' ? 'jammer' : 'velocity'))
      : this.source === 'datalink' ? [...this.cooperativeTracks]
        : this.tracks.filter((t) => this.source === 'irst' ? t.irst : t.radar);
    candidates.sort((a, b) => a.targetId - b.targetId);
    if (!candidates.length) { this.selectedId = null; return null; }
    const i = candidates.findIndex((t) => t.targetId === this.selectedId);
    const next = candidates[(i < 0 ? direction < 0 ? candidates.length - 1 : 0 : (i + direction + candidates.length) % candidates.length)]; this.selectedId = next.targetId;
    this.follow = true;
    return this.track(next.targetId) ?? null;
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
      const t = this.selected?.irst ? this.selected : this.selectNext(); if (t?.irst) this.irstLockId = t.targetId; return;
    }
    if (this.locked || this.requestedId !== null || this.acquiringId !== null) {
      this.lock = null;
      if (['acm', 'vertical', 'hmd'].includes(this.mode)) this.mode = this.searchMode;
      return;
    }
    if (!this.radarOn || !this.radarOperable) { this.dropReason = !this.radarOperable ? 'RADAR DAMAGED' : 'RADAR OFF'; this.dropAt = this.clock; this.droppedId = this.selectedId; return; }
    if (this.source === 'datalink' || this.source === 'emitter' || this.mode === 'vs') {
      if (!this.selectedDatalink && !this.selectedBearing) this.selectNext();
      if (this.selectedId === null) return;
      this.source = 'radar'; this.mode = this.searchMode === 'vs' ? 'pd' : this.searchMode;
      this.requestedId = this.selectedId; this.follow = true; this.acquisition = 0; return;
    }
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
  guidanceSupport(targetId: number, allowDatalink = false, allowIrst = false): GuidanceSupport | null {
    if (!this.self.alive) return null;
    const t = this.track(targetId), o = t?.radarObservation;
    const interleaved = !!this.config.radar.interleavedSearch || this.radarType === 'aesa';
    if (this.radarOn && this.radarOperable && t?.radar && o && (this.locked?.id === targetId || (!this.locked || interleaved) && this.mode === 'tws')) {
      const age = Math.max(0, this.clock - o.time);
      if (age <= this.config.radar.memory_s) return { targetId, kind: this.locked?.id === targetId ? 'stt' : 'tws', position: o.position, velocity: o.velocity, age, quality: o.quality * clamp(1 - age / this.config.radar.memory_s, 0, 1) };
    }
    if (allowIrst && t?.irst && t.irstObservation) {
      const io = t.irstObservation;
      const age = Math.max(0, this.clock - io.time);
      if (age <= 1.2) return { targetId, kind: 'irst', position: io.position, velocity: io.velocity, age, quality: io.quality * clamp(1 - age / 1.2, 0, 1) };
    }
    if (allowDatalink && this.config.datalink) {
      const d = this.linkSupport.get(targetId);
      if (d) {
        const age = Math.max(0, this.clock - d.time);
        if (this.cooperativeEligible(d))
          return { targetId, kind: 'datalink', donorId: d.donor.id, position: d.position, velocity: d.velocity, age, quality: d.quality * clamp(1 - age / Math.max(this.observationConfig.datalinkMemory_s, 0.01), 0, 1) };
      }
    }
    return null;
  }
  observationPosition(t: Track, out = new Vec3()): Vec3 {
    return out.copy(t.position).addScaled(t.velocity, t.state === 'coasting' || this.mode === 'tws' || t.target === this.locked ? Math.min(this.clock - t.lastSeen, this.config.radar.memory_s) : 0);
  }
  private identify(world: Battlespace, target: AircraftEntity, radar: boolean, visual: boolean): ContactIdentity {
    const old = this.identity(target.id);
    const mission = this.missionHostiles.has(target.id) || (world as Battlespace & { knownHostiles?: Set<number> }).knownHostiles?.has(target.id);
    let next: ContactIdentity = old;
    if (target.team === this.self.team && (radar || visual)) next = { affiliation: 'friendly', source: radar ? 'iff' : 'visual', time: this.clock };
    else if (target.team !== this.self.team && mission) next = { affiliation: 'hostile', source: 'mission', time: this.clock };
    else if (visual) next = { affiliation: target.team === this.self.team ? 'friendly' : 'hostile', source: 'visual', time: this.clock };
    else if (world.events.some((e) => e.source === target.id && e.target === this.self.id && world.time - e.time <= 3 && ['launch', 'hit'].includes(e.kind))) next = { affiliation: 'hostile', source: 'attack', time: this.clock };
    this.identities.set(target.id, next); return next;
  }
  private observe(
    world: Battlespace,
    target: AircraftEntity,
    velocity: Vec3,
    source: Exclude<ObservationSource, 'datalink'>,
    range: number,
    losUnit?: Vec3,
    drfm = false,
    opts?: { das?: boolean; lBand?: boolean; triangulated?: boolean; drfmBurnThrough?: number },
  ): Observation {
    const seed = (world as Battlespace & { seed?: number }).seed ?? 1, noise = this.observationConfig.noiseScale;
    const n = (axis: string) => (seededSample(seed, `${source}:${axis}`, this.self.id, target.id, this.sampleIndex) * 2 - 1);
    if (source === 'irst') {
      // FPA IRST/EOTS & 360° DAS: milliradian-class angular precision, but passive ranging degrades beyond LRF reach
      // unless triangulated via multi-ship datalink baseline.
      const laserMax = opts?.das ? 0 : (this.effectiveIrst?.laserRange_km ?? 12) * 1000;
      const crossSpread = ((opts?.das ? 14 : 3) + range * (opts?.das ? 0.0022 : 0.00045)) * noise;
      const baseRadial = range <= laserMax ? (6 + range * 0.001) * noise : (12 + (range - laserMax) * (opts?.das ? 0.16 : 0.12)) * noise;
      const radialSpread = opts?.triangulated && range > laserMax ? Math.max(crossSpread, baseRadial * 0.25) : baseRadial;
      const pos = target.curr.pos.clone().add(new Vec3(n('px'), n('py'), n('pz')).scale(crossSpread));
      if (losUnit && radialSpread > crossSpread) pos.addScaled(losUnit, n('pr') * (radialSpread - crossSpread));
      const velScale = range <= laserMax ? 1.0 : opts?.triangulated ? 1.8 : 3.5;
      return {
        position: pos,
        velocity: velocity.clone().add(new Vec3(n('vx'), n('vy'), n('vz')).scale(velScale * noise)),
        time: this.clock,
        source,
        quality: clamp(range <= laserMax ? 0.94 - 0.06 * noise : opts?.triangulated ? 0.84 - 0.08 * noise : (opts?.das ? 0.62 : 0.72) - 0.12 * noise, 0.25, 0.98),
      };
    }
    const dmgNoise = source === 'radar' ? 1 + 2.5 * (1 - this.avionicsHealth) : 1;
    const lBandPenalty = opts?.lBand ? 4.5 : 1;
    const drfmStrong = drfm && source === 'radar' && range > (opts?.drfmBurnThrough ?? 0) * 0.65;
    const weight = (source === 'visual' ? 0.08 : this.locked === target ? 0.2 : 1) * (drfm ? (COMBAT.defense.drfmNoiseFactor ?? 1.8) : 1) * dmgNoise * lBandPenalty;
    const spread = (8 + range * (opts?.lBand ? 0.012 : 0.001)) * noise * weight;
    const pos = target.curr.pos.clone().add(new Vec3(n('px'), n('py'), n('pz')).scale(spread));
    const vel = velocity.clone().add(new Vec3(n('vx'), n('vy'), n('vz')).scale(1.5 * noise * weight));
    // True DRFM Range-Gate Pull-Off (RGPO) & Velocity-Gate Pull-Off (VGPO) coherent walk-off outside burn-through
    if (drfmStrong && losUnit) {
      const cycle = (this.clock * 0.55 + (target.id % 7) * 0.37) % 1;
      const rgpoPull = Math.sin(cycle * Math.PI) * clamp(range * 0.045, 350, 2800);
      const vgpoPull = Math.sin(cycle * Math.PI) * 55;
      pos.addScaled(losUnit, rgpoPull);
      vel.addScaled(losUnit, vgpoPull);
    }
    return { position: pos, velocity: vel,
      time: this.clock, source, quality: clamp((opts?.lBand ? 0.55 : 1) - 0.1 * noise * weight, 0.2, 1) };
  }
  private bearing(world: Battlespace, target: AircraftEntity, kind: BearingContact['kind'], direction: Vec3, closure: number | null, identity: ContactIdentity): void {
    const seed = (world as Battlespace & { seed?: number }).seed ?? 1;
    const observed = measureBearing(direction, seed, this.self.id, target.id, this.sampleIndex, this.observationConfig.rwrError_deg, kind);
    const body = this.self.curr.quat.rotateInverse(observed);
    const c = this.bearingContact(target.id, kind) ?? { targetId: target.id, kind, direction: new Vec3(), az: 0, el: 0, closure, time: this.clock, quality: 1, identity };
    c.direction.copy(observed); c.az = Math.atan2(body.y, body.x); c.el = Math.atan2(-body.z, Math.hypot(body.x, body.y));
    c.closure = closure; c.time = this.clock; c.quality = 0.8; c.identity = identity;
    if (!this.bearingContacts.includes(c)) this.bearingContacts.push(c);
  }
  update(world: Battlespace, dt = 0.1): void {
    this.clock += dt; this.sampleIndex++; this.emittedAt.clear(); this.jammedIds.clear(); this.lastBurnThrough_m = null;
    if (!this.self.alive) { this.lock = null; this.tracks.length = 0; this.bearingContacts.length = 0; this.ghostTracks.length = 0; return; }
    const me = this.self, cfg = this.config.radar, rh = this.avionicsHealth, radarOp = this.radarOperable;
    const radar = this.radarOn && radarOp ? me.ac.data.sensors?.radar : undefined, irst = this.effectiveIrst, das = this.config.das;
    const isAesa = this.radarType === 'aesa', interleaved = !!cfg.interleavedSearch || isAesa;
    const seed = (world as Battlespace & { seed?: number }).seed ?? 1;
    const airTargets = world.airTargets();
    me.curr.quat.rotate(me.curr.vel, this.ownVelocity);
    const width = this.scanWidth, previous = this.sweep, beam = cfg.beam_deg * DEG;
    const acmMode = ['acm', 'vertical', 'hmd'].includes(this.mode);
    const followed = this.locked ? this.track(this.locked.id) : this.selected;
    const linkCue = this.selectedDatalink, bearingCue = this.selectedBearing;
    if (this.follow && radar && !acmMode && (followed || linkCue || bearingCue)) {
      const d = followed ? this.observationPosition(followed, this.observed).sub(me.curr.pos)
        : linkCue ? this.datalinkPosition(linkCue, this.observed).sub(me.curr.pos) : this.observed.copy(bearingCue!.direction);
      const st = this.stabilised(d.scale(1 / Math.max(d.length(), 1)), this.stab);
      const step = (cfg.slewRate_degs ?? (isAesa ? 1800 : 90)) * DEG * dt;
      this.cueAz = clamp(this.cueAz + clamp(st.az - this.cueAz, -step, step), -this.cueAzLimit, this.cueAzLimit);
      this.elevation = clamp(this.elevation + clamp(st.el - this.elevation, -step, step), -45 * DEG, 45 * DEG);
    }
    this.cueAz = clamp(this.cueAz, -this.cueAzLimit, this.cueAzLimit);
    const centre = acmMode ? 0 : this.cueAz;
    const lo = Math.max(-this.cueAzLimit, centre - width), hi = Math.min(this.cueAzLimit, centre + width);
    this.scanLo = lo; this.scanHi = hi;
    const along = (u: number) => lo + u * (hi - lo);
    const activeBars = this.effectiveBars;
    const barElevation = (bar: number) => this.elevation + (bar % activeBars - (activeBars - 1) / 2) * cfg.searchElevation_deg / 3 * DEG;
    // A bar takes the same time at every setting; narrower sectors revisit faster. Spotlight dwells tightly on 1 bar.
    const periodScale = this.scanPattern === 'spotlight' ? 0.22 : this.scanPattern === 'narrow' ? 0.45 : 1;
    this.sweep += dt * 3 * (0.5 + 0.5 * rh) / (cfg.sweep_s * periodScale);
    const phase = this.sweep % 1, bar = Math.floor(this.sweep);
    this.scanAz = along(bar % 2 ? 1 - phase : phase); this.scanEl = barElevation(bar);
    const spotActive = this.spotlight && !acmMode;
    const sliceBeam = spotActive ? 1.5 * DEG : beam;
    const slices: { lo: number; hi: number; el: number }[] = [];
    for (let k = Math.floor(previous); k <= bar && slices.length < 64; k++) {
      const f0 = Math.max(previous, k) - k, f1 = Math.min(this.sweep, k + 1) - k;
      if (f1 <= f0) continue;
      const a0 = along(k % 2 ? 1 - f0 : f0), a1 = along(k % 2 ? 1 - f1 : f1);
      slices.push({ lo: Math.min(a0, a1) - sliceBeam, hi: Math.max(a0, a1) + sliceBeam, el: barElevation(k) });
    }
    const elGate = spotActive ? Math.max(4 * DEG, cfg.beam_deg * 0.65 * DEG) : cfg.searchElevation_deg / 6 * DEG + beam;
    let bestAcquire: AircraftEntity | null = null, bestAngle = Infinity, lockObserved = false, lockFailure = 'CONTACT LOST';
    for (const target of airTargets) {
      if (target === me || !target.alive) continue;
      this.los.copy(target.curr.pos).sub(me.curr.pos); const range = this.los.length(); if (range < 1) continue;
      this.los.scale(1 / range); me.curr.quat.rotateInverse(this.los, this.body);
      const az = Math.atan2(this.body.y, this.body.x), el = Math.atan2(-this.body.z, Math.hypot(this.body.x, this.body.y));
      target.curr.quat.rotate(target.curr.vel, this.velocity);
      const had = this.track(target.id), bodyAngle = Math.acos(clamp(this.body.x, -1, 1)), cueAngle = this.los.dot(this.lookDirection);
      const inHmd = this.hmdAvailable && this.hmdOn && this.viewAvailable && bodyAngle < this.config.hmdLimit_deg * DEG && cueAngle > Math.cos(6 * DEG);
      const inAcq = this.mode === 'hmd'
        ? inHmd
        : this.mode === 'vertical'
          ? Math.abs(az) <= 5 * DEG && el >= -8 * DEG && el <= 50 * DEG
          : this.acmWide
            ? Math.abs(az) <= 18 * DEG && el >= -8 * DEG && el <= 18 * DEG
            : Math.abs(az) <= 8 * DEG && Math.abs(el) <= 8 * DEG;
      const st = this.stabilised(this.los, this.stab), saz = st.az, sel = st.el;
      const scanHit = slices.some((s) => saz >= s.lo && saz <= s.hi && Math.abs(sel - s.el) <= elGate);
      const isLock = target === this.locked;
      const noseLimits = !!radar && Math.abs(az) <= radar.az_deg * DEG && Math.abs(el) <= radar.el_deg * DEG;
      // Su-57 N036B side-looking cheek AESA arrays extend azimuth coverage up to ±cheekAz_deg for wide-angle cranking
      const cheekLimits = !!radar?.cheekAz_deg && !noseLimits && Math.abs(az) <= radar.cheekAz_deg * DEG && Math.abs(el) <= radar.el_deg * DEG;
      const inLimits = noseLimits || cheekLimits;
      const cueAcquire = this.requestedId === target.id && Math.hypot(saz - this.cueAz, sel - this.elevation) < 12 * DEG;
      const adaptiveTrack = isAesa && !acmMode && !spotActive && this.mode === 'tws' && !!had?.radar && (this.sampleIndex % 4 === 0);
      const cheekScan = cheekLimits && !acmMode && !spotActive && (isLock || !!had?.radar || (this.sampleIndex % 6 === 0));
      const interrogated = inLimits && (isLock || cheekScan || (!this.locked || interleaved) && (acmMode ? range <= this.acmRange_m && inAcq : scanHit || cueAcquire || adaptiveTrack || this.requestedId === -1 && inAcq));
      if (interrogated) this.emittedAt.add(target.id);
      if (isLock && !inLimits) lockFailure = 'OUTSIDE SCAN LIMIT';
      let onRadar = false;
      let viaLBand = false;
      let targetBurnThrough = Infinity;
      let targetAspectBody: Vec3 | null = null;
      let targetRcsVal = 1;
      let targetJammed = false;
      let targetDrfmActive = false;
      const visible = lineOfSight(me.ac, me.curr.pos, target.curr.pos);
      const withinHorizon = radarHorizon(me.curr.pos, target.curr.pos);
      if (radar && interrogated && range >= cfg.minRange_m) {
        const clutter = this.mode === 'src' ? this.los.z > 0.08 && target.ac.obs.agl < 1800 : this.los.z > Math.sin(2 * DEG) && Math.abs(this.velocity.dot(this.los)) < radar.notch_ms;
        const closure = -Vec3.sub(this.velocity, this.ownVelocity).dot(this.los);
        const patternGain = acmMode ? 1 : this.scanRangeGain;
        const vsGain = this.mode === 'vs' && !isLock ? 1.2 : 1;
        const baseDwell = isLock ? Math.max(1.25, patternGain) : had?.radar ? Math.max(1.15, patternGain) : (this.locked && interleaved ? 0.92 * patternGain : patternGain);
        const dwellScale = baseDwell * vsGain;
        const effectiveOffBore = cheekLimits ? Math.abs(Math.abs(az) - 90 * DEG) : bodyAngle;
        const cheekScale = cheekLimits ? (radar.cheekRangeScale ?? 0.68) : 1;
        const unjammed = radarRange(me.ac, target, me.curr.pos, effectiveOffBore, closure, this.mode !== 'src') * cheekScale * dwellScale * (0.35 + 0.65 * rh);
        const aspectBody = target.curr.quat.rotateInverse(this.los.clone().scale(-1));
        const targetRcs = rcsToward(target.ac, aspectBody, radar.band ?? 'x');
        targetAspectBody = aspectBody;
        targetRcsVal = targetRcs;
        const jamCtx: JammingContext = {
          radarRange_m: radar.range_km * 1000 * cheekScale * (spotActive ? patternGain : 1),
          eccm: radar.eccm ?? (isAesa ? 3.0 : 1.0),
          targetRcs_m2: targetRcs,
          modeGain: spotActive ? (isAesa ? 2.4 : 1.75) : isLock ? 1.45 : had?.radar ? 1.15 : this.scanPattern === 'narrow' ? 1.12 : 1.0,
          aspectBody,
        };
        const sojScale = sojFactorFor(me.curr.pos, target.curr.pos, target.id, radar.range_km * 1000, jamCtx.eccm, world, me.ac.world);
        const detectionRange = (target.defense ? target.defense.jammedRange(unjammed, jamCtx) : unjammed) * sojScale;
        const jammed = !!target.defense?.jammerActive && target.defense.jammerRadiatesToward(me.curr.pos) && detectionRange < unjammed * 0.96;
        targetJammed = jammed;
        if (target.defense?.jammerActive && target.defense.jammerRadiatesToward(me.curr.pos)) {
          targetBurnThrough = target.defense.burnThroughRange(jamCtx);
          targetDrfmActive = !!target.defense.drfmActive && range > targetBurnThrough * 0.65;
          if (jammed && (isLock || target.id === this.selectedId)) this.lastBurnThrough_m = targetBurnThrough;
        }
        const band = this.observationConfig.detectionUncertainty, ratio = range / Math.max(detectionRange, 1);
        const chance = band === 0 ? Number(ratio <= 1) : clamp((1 + band - ratio) / (2 * band), 0, 1);
        const look = isLock || this.requestedId !== null ? this.sampleIndex : bar;
        onRadar = withinHorizon && !clutter && seededSample(seed, 'radar:detect', me.id, target.id, look) < chance;
        // Su-57M wing-root N036L L-band / VHF anti-stealth array: coarse early detection exploiting low-band RCS degradation
        if (!onRadar && radar.lBand && !acmMode && !clutter && withinHorizon && Math.abs(az) <= radar.lBand.az_deg * DEG && Math.abs(el) <= radar.lBand.el_deg * DEG) {
          const lRcs = Math.max(rcsToward(target.ac, aspectBody, radar.lBand.band), 1e-6);
          const lUnjammed = radar.lBand.range_km * 1000 * Math.pow(lRcs / radar.refRcs_m2, 0.25) * (0.35 + 0.65 * rh);
          const lReach = (target.defense ? target.defense.jammedRange(lUnjammed, { ...jamCtx, radarRange_m: radar.lBand.range_km * 1000, targetRcs_m2: lRcs }) : lUnjammed) * sojScale;
          const lRatio = range / Math.max(lReach, 1);
          const lChance = band === 0 ? Number(lRatio <= 1) : clamp((1 + band - lRatio) / (2 * band), 0, 1);
          if (seededSample(seed, 'radar:lband', me.id, target.id, bar) < lChance) {
            onRadar = true;
            viaLBand = true;
          }
        }
        if (!onRadar && jammed && visible && withinHorizon && !clutter) {
          this.jammedIds.add(target.id);
          this.bearing(world, target, 'jammer', this.los, null, this.identify(world, target, false, false));
          if (isLock) lockFailure = 'JAMMED';
        }
        // Chaff interference requires a cloud physically near the target inside the radar beam/range gate, weighted by Doppler alignment.
        const gateRange = Math.max(800, range * 0.035);
        const gateCos = Math.cos(Math.max(beam, 4 * DEG));
        const cloud = world.decoys.find((d) => {
          if (!d.alive || d.kind !== 'chaff' || d.owner.id !== target.id) return false;
          if (Vec3.sub(d.pos, target.curr.pos).length() > gateRange) return false;
          const dLos = Vec3.sub(d.pos, me.curr.pos);
          const dDist = dLos.length();
          return dDist > 1 && dLos.dot(this.los) / dDist >= gateCos;
        });
        const drfmBoost = target.defense?.drfmActive ? (COMBAT.defense.drfmDecoyBoost ?? 1.5) : 1;
        if (onRadar && cloud) {
          const relRadial = Math.abs(this.velocity.dot(this.los) - cloud.vel.dot(this.los));
          // Freshly blooming chaff (age < 0.7 s) spans velocities from target speed down to air-stationary; settled clouds are Doppler-filtered by PD radar.
          const bloomSpread = cloud.age < 0.7 ? 1.0 - 0.5 * (cloud.age / 0.7) : 0;
          const dopplerFactor = this.mode === 'src' ? 1.0 : Math.max(bloomSpread, clamp(1.15 - relRadial / 180, 0.2, 1.0));
          const chaffChance = clamp(this.observationConfig.interferenceChance * dopplerFactor * drfmBoost, 0, 1);
          if (seededSample(seed, 'radar:interference', me.id, cloud.id, this.sampleIndex) < chaffChance) {
            onRadar = false; if (isLock) lockFailure = 'INTERFERENCE';
          }
        }
        // Active deployed towed RF decoy moves at target Doppler speed (bypasses PD velocity rejection) and degrades/seduces fire-control radar.
        const towed = world.decoys.find((d) => d.alive && d.kind === 'towed' && d.owner.id === target.id && d.age >= COMBAT.defense.towedDeploy_s);
        if (onRadar && towed) {
          const towedChance = clamp((isLock ? 0.22 : 0.12) * drfmBoost, 0, 0.75);
          if (seededSample(seed, 'radar:towed', me.id, towed.id, this.sampleIndex) < towedChance) {
            onRadar = false; if (isLock) lockFailure = 'DECOY INTERFERENCE';
          }
        }
        // True DRFM false-target ghost generation: outside 0.65× burn-through, spawn 2 deceptive radar ghosts near the jammer
        if ((onRadar || jammed) && visible && withinHorizon && !clutter && target.defense?.drfmActive && target.defense.jammerRadiatesToward(me.curr.pos) && range > targetBurnThrough * 0.65) {
          const rightVec = new Vec3(-this.los.y, this.los.x, 0);
          if (rightVec.lengthSq() > 1e-4) rightVec.normalize(); else rightVec.set(0, 1, 0);
          for (let g = 0; g < 2; g++) {
            const phase = this.clock * (0.4 + g * 0.25) + target.id * 1.7 + g * 2.1;
            const rOff = (g === 0 ? 1 : -1) * (1600 + 2200 * Math.abs(Math.sin(phase)));
            const latOff = Math.cos(phase * 1.3) * clamp(range * 0.035, 600, 3200);
            const gPos = target.curr.pos.clone().addScaled(this.los, rOff).addScaled(rightVec, latOff);
            const gRel = Vec3.sub(gPos, me.curr.pos);
            const gRange = gRel.length();
            const gBody = me.curr.quat.rotateInverse(gRel.clone().scale(1 / Math.max(gRange, 1)));
            const gId = -(target.id * 10 + g + 1);
            const ghost: RadarGhost = {
              id: gId,
              sourceId: target.id,
              position: gPos,
              velocity: this.velocity.clone(),
              range: gRange,
              az: Math.atan2(gBody.y, gBody.x),
              el: Math.atan2(-gBody.z, Math.hypot(gBody.x, gBody.y)),
              time: this.clock,
            };
            const existingIdx = this.ghostTracks.findIndex((x) => x.id === gId);
            if (existingIdx >= 0) this.ghostTracks[existingIdx] = ghost; else this.ghostTracks.push(ghost);
          }
        }
        if (isLock && clutter) lockFailure = 'OBSERVATION INTERRUPTED';
        if (isLock && !withinHorizon) lockFailure = 'BELOW HORIZON';
      }
      // Passive IR sensing: forward nose IRST/EOTS + 360° spherical DAS / EODAS (F-35 AN/AAQ-37, J-20 EODAS)
      let onIrst = false;
      let viaDas = false;
      const sun = me.ac.world.sunDirection;
      const skyClear = me.ac.world.clouds ? clamp(1 - me.ac.world.clouds.coverage * 0.7, 0.2, 1) : 1;
      const solarBlinded = !!sun && sun[2] < -0.02 && skyClear > 0.45 && (this.los.x * sun[0] + this.los.y * sun[1] + this.los.z * sun[2]) > Math.cos(10 * DEG);
      const irFovNose = !!irst && Math.abs(az) <= irst.az_deg * DEG && Math.abs(el) <= irst.el_deg * DEG;
      const irFovDas = !!das?.trackAir;
      if (!solarBlinded && (irFovNose || irFovDas)) {
        const toward = target.curr.quat.rotateInverse(this.los.clone().scale(-1));
        const lookDownPenalty = this.los.z > 0.05 ? 0.85 : 1.0;
        let fire = 0;
        for (const m of target.ac.damage.modules) fire = Math.max(fire, m.fire);
        const heat = Math.max(irToward(target.ac, toward) + fire * 2, 0);
        const atmo = irAtmosphericFactor(me.curr.pos, target.curr.pos);
        if (irFovNose && irst) {
          const irstRange = irst.range_km * 1000 * Math.sqrt(heat) * atmo * lookDownPenalty;
          onIrst = range <= irstRange;
        }
        if (!onIrst && irFovDas && das) {
          const dasRange = das.range_km * 1000 * Math.sqrt(heat) * atmo * lookDownPenalty;
          if (range <= dasRange) { onIrst = true; viaDas = true; }
        }
      }
      const visualDirection = me.controller ? me.curr.quat.rotate(new Vec3(1, 0, 0)) : this.lookDirection;
      let visual = range <= VISUAL_RANGE && this.los.dot(visualDirection) > Math.cos((me.controller ? 150 : 80) * DEG);
      if (onIrst) onIrst &&= opticalTransmission(me.ac.world, me.curr.pos, target.curr.pos, 'ir') >= 0.2;
      if (visual) visual &&= opticalTransmission(me.ac.world, me.curr.pos, target.curr.pos, 'visual') >= 0.35;
      if (isLock && !visible) lockFailure = 'TERRAIN MASKED';
      if (!(onRadar || onIrst || visual) || !visible) continue;
      // Nose IRST laser rangefinder alerts hostile LWR when actively ranging an enemy target inside LRF reach
      if (onIrst && !viaDas && irst && range <= (irst.laserRange_km ?? 12) * 1000 && target.team !== me.team && (this.irstLockId === target.id || this.selectedId === target.id)) {
        target.defense?.notifyLaser?.(me.curr.pos, 'IRST LRF');
      }
      const identity = this.identify(world, target, onRadar, visual);
      if (onRadar && this.mode === 'vs' && !isLock) {
        const closing = -Vec3.sub(this.velocity, this.ownVelocity).dot(this.los);
        this.bearing(world, target, 'velocity', this.los, Math.round(closing / 10) * 10, identity);
        onRadar = false;
      }
      if (!(onRadar || onIrst || visual)) continue;
      const t = had ?? this.newTrack(target); t.identity = identity;
      if (onRadar) {
        t.radarAt = this.clock;
        t.lBand = viaLBand;
        t.radarObservation = this.observe(world, target, this.velocity, 'radar', range, this.los, !!target.defense?.drfmActive, { lBand: viaLBand, drfmBurnThrough: targetBurnThrough });
        if (isLock) lockObserved = true;
        const want = this.requestedId === target.id || (!this.locked && (acmMode || this.requestedId === -1) && inAcq);
        const angle = this.mode === 'hmd' ? 1 - cueAngle : Math.hypot(az, el);
        if (want && angle < bestAngle) { bestAcquire = target; bestAngle = angle; }
        if (this.source === 'datalink' && this.selectedId === target.id) this.source = 'radar';
        if (this.nctrOn && targetAspectBody) {
          this.updateNctrFor(t, target, range, targetRcsVal, targetAspectBody, isLock, viaLBand, targetJammed, targetDrfmActive, dt, isAesa, rh);
        }
      }
      if (onIrst) {
        t.irstAt = this.clock;
        t.das = viaDas;
        // Multi-ship passive triangulation: when a datalink donor sees the same contact from ≥ 8° baseline angle
        const dl = this.linkSupport.get(target.id);
        let triangulated = false;
        if (dl && this.cooperativeEligible(dl)) {
          const donorLos = Vec3.sub(target.curr.pos, dl.donor.curr.pos).normalize();
          triangulated = Math.abs(this.los.dot(donorLos)) <= Math.cos(8 * DEG);
        }
        t.irstObservation = this.observe(world, target, this.velocity, 'irst', range, this.los, false, { das: viaDas, triangulated });
      }
      if (visual) { t.visualAt = this.clock; t.visualObservation = this.observe(world, target, this.velocity, 'visual', range); }
    }
    if (this.locked) {
      this.lockMiss = lockObserved ? 0 : this.lockMiss + dt;
      if (!radar || this.lockMiss > 0.7) this.loseLock(!radarOp ? 'RADAR DAMAGED' : !radar ? 'RADAR OFF' : lockFailure);
    } else if (bestAcquire) {
      if (this.acquiringId !== bestAcquire.id) { this.acquiringId = bestAcquire.id; this.acquisition = 0; }
      this.acquisition += dt / cfg.acquire_s;
      if (this.acquisition >= 1) this.lock = bestAcquire;
    } else { this.acquiringId = null; this.acquisition = 0; }
    for (let i = this.tracks.length - 1; i >= 0; i--) {
      const t = this.tracks[i];
      t.radar = !!radar && this.mode !== 'vs' && this.clock - t.radarAt <= cfg.memory_s;
      t.irst = this.clock - t.irstAt <= 0.4; t.visual = this.clock - t.visualAt <= 0.3;
      if ((!t.radar && !t.irst && !t.visual) || !airTargets.includes(t.target)) { this.tracks.splice(i, 1); continue; }
      const observations = [t.radar ? t.radarObservation : null, t.irst ? t.irstObservation : null, t.visual ? t.visualObservation : null].filter((o): o is Observation => o !== null);
      const o = observations.sort((a, b) => b.time - a.time || b.quality - a.quality)[0];
      if (!o) { this.tracks.splice(i, 1); continue; }
      t.position.copy(o.position); t.velocity.copy(o.velocity); t.lastSeen = o.time;
      const age = this.clock - o.time;
      t.quality = o.quality * clamp(1 - age / cfg.memory_s, 0, 1); t.state = age > 0.25 ? 'coasting' : 'tracking';
      if (this.nctrOn && t.radar) {
        const cached = this.nctrCache.get(t.targetId);
        t.nctr = cached ? { ...cached } : undefined;
      } else {
        t.nctr = undefined;
      }
      this.observationPosition(t, this.observed).sub(me.curr.pos); t.range = this.observed.length(); this.observed.scale(1 / Math.max(t.range, 1));
      me.curr.quat.rotateInverse(this.observed, this.body); t.az = Math.atan2(this.body.y, this.body.x); t.el = Math.atan2(-this.body.z, Math.hypot(this.body.x, this.body.y));
      t.closure = -Vec3.sub(t.velocity, this.ownVelocity).dot(this.observed);
    }
    const tracked = this.tracks.filter((t) => t.radar).sort((a, b) => a.target === this.locked ? -1 : b.target === this.locked ? 1 : a.range - b.range);
    for (const t of tracked.slice(radar?.tracks ?? 0)) { t.radar = false; t.radarAt = -Infinity; t.radarObservation = null; t.nctr = undefined; }
    for (const [id, cached] of this.nctrCache) {
      if (!this.nctrOn || !radar || this.clock - cached.updatedAt > cfg.memory_s * 2.5 || !airTargets.some((a) => a.id === id && a.alive)) {
        this.nctrCache.delete(id);
      }
    }
    for (let i = this.bearingContacts.length - 1; i >= 0; i--) {
      const c = this.bearingContacts[i], age = this.clock - c.time;
      if (age > (c.kind === 'jammer' ? this.observationConfig.rwrMemory_s : cfg.memory_s)) this.bearingContacts.splice(i, 1);
      else {
        const body = me.curr.quat.rotateInverse(c.direction); c.az = Math.atan2(body.y, body.x); c.el = Math.atan2(-body.z, Math.hypot(body.x, body.y));
        c.quality = 0.8 * clamp(1 - age / Math.max(c.kind === 'jammer' ? this.observationConfig.rwrMemory_s : cfg.memory_s, 0.01), 0, 1);
      }
    }
    for (let i = this.ghostTracks.length - 1; i >= 0; i--) {
      if (!radar || this.clock - this.ghostTracks[i].time > cfg.memory_s) this.ghostTracks.splice(i, 1);
    }
    if (this.irstLockId !== null && !this.track(this.irstLockId)?.irst) this.irstLockId = null;
    const selectedExists = this.selected || this.selectedDatalink || this.selectedBearing;
    if (this.selectedId !== null && !selectedExists) this.selectedId = null;
    if (this.requestedId !== null && this.requestedId >= 0 && !this.track(this.requestedId) && !this.datalink.some((t) => t.targetId === this.requestedId) && !this.bearingContact(this.requestedId)) this.loseLock('CONTACT EXPIRED');
  }
  private updateNctrFor(
    t: Track,
    target: AircraftEntity,
    range: number,
    targetRcs: number,
    aspectBody: Vec3,
    isLock: boolean,
    viaLBand: boolean,
    jammed: boolean,
    drfmActive: boolean,
    dt: number,
    isAesa: boolean,
    radarHealth: number,
  ): void {
    const ncfg = this.nctrConfig;
    if (!ncfg) return;
    const prev = this.nctrCache.get(target.id);
    const entry: NctrClassification = prev
      ? { ...prev, updatedAt: this.clock, blockedReason: undefined }
      : { progress: 0, category: null, typeCode: null, modelName: null, engines: null, confidence: 0, updatedAt: this.clock };

    const rcsScale = clamp(Math.pow(Math.max(targetRcs, 1e-4), 0.18), 0.45, 1.8);
    const spotNctrGain = this.spotlight && !this.inAcmMode ? 1.35 : this.scanPattern === 'narrow' && !this.inAcmMode ? 1.1 : 1.0;
    const maxRange = ncfg.range_km * 1000 * rcsScale * Math.max(isLock ? 1.25 : 1.0, spotNctrGain) * (0.5 + 0.5 * radarHealth);
    const offAxisAspectDeg = Math.acos(clamp(Math.abs(aspectBody.x), 0, 1)) / DEG;
    const revisitDt = isLock
      ? dt * 1.6
      : this.spotlight && !this.inAcmMode
        ? Math.max(dt * 1.5, 0.55)
        : isAesa && this.mode === 'tws'
          ? Math.max(dt, 0.42)
          : Math.max(dt, this.config.radar.sweep_s * (this.narrow ? 0.25 : 0.42));

    if (viaLBand) {
      entry.blockedReason = 'L-BAND';
    } else if (jammed || (drfmActive && ncfg.tier !== 'full')) {
      entry.blockedReason = 'JAMMED';
    } else if (!isLock && !ncfg.twsCapable) {
      entry.blockedReason = 'STT REQ';
    } else if (range > maxRange) {
      entry.blockedReason = 'RANGE';
    } else if (offAxisAspectDeg > ncfg.aspect_deg) {
      // MSA JEM needs intake/exhaust aspect for full model ID; close/medium tracks still resolve coarse class ("小开盒").
      entry.blockedReason = 'ASPECT';
      if (range <= maxRange * 0.85 && entry.progress < 0.55) {
        entry.progress = clamp(entry.progress + (revisitDt * 0.85) / ncfg.dwell_s, 0, 0.55);
      }
    } else {
      const aspectBonus = offAxisAspectDeg <= 35 ? 1.2 : 0.9;
      const rangeFactor = clamp(1.15 - 0.45 * (range / Math.max(maxRange, 1)), 0.6, 1.15);
      const drfmPenalty = drfmActive ? 0.5 : 1.0;
      entry.progress = clamp(entry.progress + (revisitDt * aspectBonus * rangeFactor * drfmPenalty) / ncfg.dwell_s, 0, 1);
    }

    const info = classifyAirframe(target);
    if (entry.progress >= 0.4) entry.category = info.category;
    if (entry.progress >= 1) {
      entry.typeCode = info.typeCode;
      entry.modelName = info.modelName;
      entry.engines = info.engines;
      entry.blockedReason = undefined;
    }
    entry.confidence = clamp(entry.progress * (0.65 + 0.35 * t.quality), 0, 0.99);
    this.nctrCache.set(target.id, entry);
    t.nctr = { ...entry };
  }

  private newTrack(target: AircraftEntity): Track {
    const t: Track = { target, targetId: target.id, position: new Vec3(), velocity: new Vec3(), radarObservation: null, irstObservation: null, visualObservation: null, identity: this.identity(target.id), lastSeen: this.clock,
      radarAt: -Infinity, irstAt: -Infinity, visualAt: -Infinity, radar: false, irst: false, visual: false, quality: 1, state: 'tracking', range: 0, az: 0, el: 0, closure: 0 };
    this.tracks.push(t); return t;
  }
  /** sensor clock (s) */
  get time(): number { return this.clock; }

  /** A datalink track's position now: the donor's observation run on with its velocity. */
  datalinkPosition(t: DatalinkTrack, out = new Vec3()): Vec3 {
    return out.copy(t.position).addScaled(t.velocity, Math.min(this.observationConfig.datalinkMemory_s, Math.max(0, this.clock - t.time)));
  }

  /** True when two teammates' datalinks can exchange tracks (same protocol, free-bridge toggle, or via friendly AWACS gateway). */
  private canExchangeDatalink(
    world: Battlespace,
    mate: AircraftEntity,
    meProto: DatalinkProtocol,
    mateProto: DatalinkProtocol,
    meLpi: boolean,
    mateLpi: boolean,
  ): { ok: boolean; viaAwacs: boolean } {
    const awacsBridged = world.awacs.some(
      (a) => a.canRelayFor(this.self) && a.canRelayFor(mate) && a.bridgesProtocols(meProto, mateProto, world.datalinkFreeBridge),
    );
    if (meProto === mateProto) {
      if (meLpi && mateLpi) {
        const directLos = radarHorizon(this.self.curr.pos, mate.curr.pos) && lineOfSight(this.self.ac, this.self.curr.pos, mate.curr.pos);
        return { ok: directLos || awacsBridged, viaAwacs: !directLos && awacsBridged };
      }
      return { ok: true, viaAwacs: false };
    }
    if (world.datalinkFreeBridge) return { ok: true, viaAwacs: awacsBridged };
    return { ok: awacsBridged, viaAwacs: awacsBridged };
  }

  /** The network transmits the donor's observations, including their original age and identity evidence. */
  updateDatalink(world: Battlespace, dt = 0.1): void {
    this.datalinkTimer -= dt;
    if (this.datalinkTimer > 0) return;
    this.datalinkTimer = DATALINK_S;
    const previous = [...this.datalink];
    this.datalink.length = this.teammates.length = 0; this.linkSupport.clear();
    const me = this.self, link = this.config.datalink, memory = this.observationConfig.datalinkMemory_s;
    if (!me.alive || !link || !this.radarOperable) return;
    const meProto: DatalinkProtocol = link.protocol ?? 'link16';
    const meLpi = !!link.lpi;
    // Broadcast links (Link 16, TKS-2) suffer range degradation under strong nearby hostile ECM jamming; directional LPI links resist it.
    let commsJamScale = 1;
    if (!meLpi) {
      for (const e of world.aircraft) {
        if (e.team === me.team || !e.alive || !e.defense?.jammerActive) continue;
        const d = Vec3.sub(e.curr.pos, me.curr.pos).length();
        if (d < 90000 && lineOfSight(me.ac, me.curr.pos, e.curr.pos)) {
          const atten = clamp(0.45 * (1 - d / 90000) * (e.defense.jammerProfile.erp / 1.4), 0, 0.45);
          commsJamScale = Math.min(commsJamScale, 1 - atten);
        }
      }
    }
    const own = new Set(this.tracks.filter((t) => t.radar || t.irst).map((t) => t.targetId));
    for (const mate of world.aircraft) {
      const ml = mate.sensors.config.datalink;
      if (mate === me || mate.team !== me.team || !mate.alive || !ml || mate.ac.damage.radarHealth <= 0.15) continue;
      const mateProto: DatalinkProtocol = ml.protocol ?? 'link16';
      const mateLpi = !!ml.lpi;
      const exchange = this.canExchangeDatalink(world, mate, meProto, mateProto, meLpi, mateLpi);
      if (!exchange.ok) continue;
      const maxRange = Math.min(link.range_km, ml.range_km) * 1000 * (meLpi && mateLpi ? 1 : commsJamScale);
      if (!exchange.viaAwacs && Vec3.sub(mate.curr.pos, me.curr.pos).length() > maxRange) continue;
      this.teammates.push({ entity: mate, position: mate.curr.pos.clone(), velocity: mate.curr.quat.rotate(mate.curr.vel), time: this.clock });
      if (this.identity(mate.id).source === 'none' || this.identity(mate.id).source === 'datalink')
        this.identities.set(mate.id, { affiliation: 'friendly', source: 'datalink', time: this.clock });
      for (const t of mate.sensors.tracks) {
        if (!(t.radar || t.irst) || t.identity.affiliation === 'friendly') continue;
        const candidates = [t.radar ? t.radarObservation : null, t.irst ? t.irstObservation : null].filter((o): o is Observation => o !== null);
        const o = candidates.sort((a, b) => b.time - a.time || b.quality - a.quality)[0];
        if (!o) continue;
        const time = this.clock - (mate.sensors.clock - o.time);
        if (this.clock - time > memory) continue;
        const have = this.linkSupport.get(t.targetId);
        if (have && have.time >= time) continue;
        const localIdentity = this.identity(t.targetId);
        const identity: ContactIdentity = localIdentity.source !== 'none' && localIdentity.source !== 'datalink' ? localIdentity
          : { affiliation: t.identity.affiliation, source: t.identity.affiliation === 'unknown' ? 'none' : 'datalink', time: this.clock };
        this.identities.set(t.targetId, identity);
        const local = this.track(t.targetId); if (local) local.identity = identity;
        const entry: DatalinkTrack = {
          target: t.target, targetId: t.targetId, donor: mate, position: o.position.clone(), velocity: o.velocity.clone(),
          time, quality: o.quality, identity, receivedAt: this.clock,
          nctr: t.nctr && (t.nctr.typeCode || t.nctr.category)
            ? { category: t.nctr.category, typeCode: t.nctr.typeCode, engines: t.nctr.engines }
            : undefined,
        };
        this.linkSupport.set(t.targetId, entry);
      }
    }
    // Alive friendly AWACS surveillance feed: pushes wide-area S-band tracks to all compatible friendly fighters
    for (const awacs of world.awacs) {
      if (!awacs.canRelayFor(me)) continue;
      if (!world.datalinkFreeBridge && !awacs.system.protocols.includes(meProto)) continue;
      this.teammates.push({ entity: awacs.asTarget, position: awacs.pos.clone(), velocity: awacs.vel.clone(), time: this.clock });
      if (this.identity(awacs.id).source === 'none' || this.identity(awacs.id).source === 'datalink')
        this.identities.set(awacs.id, { affiliation: 'friendly', source: 'datalink', time: this.clock });
      for (const at of awacs.tracks) {
        if (!at.target.alive) continue;
        const have = this.linkSupport.get(at.targetId);
        if (have && have.quality >= at.quality && this.clock - have.time < 2) continue;
        const localIdentity = this.identity(at.targetId);
        const identity: ContactIdentity = localIdentity.source !== 'none' && localIdentity.source !== 'datalink' ? localIdentity
          : { affiliation: 'hostile', source: 'datalink', time: this.clock };
        this.identities.set(at.targetId, identity);
        const local = this.track(at.targetId); if (local) local.identity = identity;
        this.linkSupport.set(at.targetId, {
          target: at.target,
          targetId: at.targetId,
          donor: awacs.asTarget,
          position: at.position.clone(),
          velocity: at.velocity.clone(),
          time: this.clock,
          quality: at.quality,
          identity,
          receivedAt: this.clock,
        });
      }
    }
    for (const t of this.linkSupport.values()) if (!own.has(t.targetId)) this.datalink.push(t);
    // A dropped network contact remains a visibly ageing observation, but cannot keep supporting a launch.
    for (const t of previous) if (!own.has(t.targetId) && !this.linkSupport.has(t.targetId) && this.clock - t.time <= memory) this.datalink.push(t);
  }

  updateRwr(world: Battlespace): void {
    this.rwr.length = 0;
    const me = this.self, rh = this.avionicsHealth, rwrCfg = me.ac.data.sensors?.rwr, baseSensitivity = rwrCfg?.sensitivity;
    if (!me.alive || !baseSensitivity || rh <= 0.15) { this.heard.clear(); this.rwrMemory.clear(); return; }
    const sensitivity = baseSensitivity * (0.35 + 0.65 * rh);
    const rwrErr = this.observationConfig.rwrError_deg * (1 + 2 * (1 - rh));
    const elLimit = (rwrCfg.elLimit_deg ?? 60) * DEG;
    const allowedBands: readonly RadarBand[] = rwrCfg.bands ?? ['x', 's', 'vhf'];
    const seed = (world as Battlespace & { seed?: number }).seed ?? 1;
    const withinBlindCone = (dir: Vec3): boolean => {
      const b = me.curr.quat.rotateInverse(dir);
      const el = Math.atan2(-b.z, Math.hypot(b.x, b.y));
      return Math.abs(el) > elLimit;
    };
    const estimateRange = (trueRange: number, emitterId: number): number => {
      const err = 1 + (seededSample(seed, 'rwr:rng', me.id, emitterId, this.sampleIndex) * 2 - 1) * 0.2;
      return Math.max(500, trueRange * err);
    };
    for (const e of world.aircraft) {
      if (e === me || !e.alive) continue;
      const radar = e.ac.data.sensors?.radar;
      const emitterBand: RadarBand = radar?.band ?? 'x';
      this.los.copy(e.curr.pos).sub(me.curr.pos); const range = this.los.length(); this.los.scale(1 / Math.max(range, 1));
      if (withinBlindCone(this.los)) continue;
      const locked = e.sensors.radarOn && e.sensors.lock === me;
      const lpi = radar?.lpiFactor ?? (radar?.lpi ? 0.3 : 1.0);
      const esm = rwrCfg.lpiIntercept ?? 1.0;
      const nctrEmit = e.sensors.nctrOn && !locked ? 1.15 : 1.0;
      const spotEmit = e.sensors.spotlight && !e.sensors.inAcmMode ? 1.85 : e.sensors.scanPattern === 'narrow' && !e.sensors.inAcmMode ? 1.08 : 1.0;
      const rwrFactor = radar?.lpi
        ? (locked ? Math.max(1.2, lpi * 4.0) : e.sensors.spotlight && !e.sensors.inAcmMode ? Math.min(1.4, Math.max(0.9, lpi * esm * 2.4)) : Math.min(1.0, lpi * esm * nctrEmit * spotEmit))
        : 1.5 * spotEmit;
      const withinHorizon = radarHorizon(me.curr.pos, e.curr.pos);
      const bandOk = allowedBands.includes(emitterBand);
      const heard = bandOk && withinHorizon && !!radar && e.sensors.illuminated(me.id) && range <= radar.range_km * 1000 * sensitivity * rwrFactor;
      const jammer = withinHorizon && !!e.defense?.jammerActive && e.defense.jammerRadiatesToward(me.curr.pos) && range < (COMBAT.defense.jammerRange_m ?? 150000);
      if ((!heard && !jammer) || !lineOfSight(me.ac, me.curr.pos, e.curr.pos)) continue;
      const direction = measureBearing(this.los, seed, me.id, e.id, this.sampleIndex, rwrErr, 'rwr');
      const body = me.curr.quat.rotateInverse(direction);
      const illuminating = heard && locked && world.missiles.some((m) => m.owner === e && m.target === me && m.data.seekerType === 'sarh');
      if (!this.heard.has(e.id)) this.heard.set(e.id, this.clock);
      const entry: RwrThreat = { from: e, az: Math.atan2(body.y, body.x), locked: heard && locked, name: radar?.name ?? 'JAMMER',
        level: illuminating ? 'illumination' : heard && locked ? 'track' : jammer ? 'jammer' : 'search', age: this.clock - this.heard.get(e.id)!,
        direction, lastSeen: this.clock, quality: 0.85, state: 'fresh', estRange_m: estimateRange(range, e.id), band: emitterBand };
      this.rwrMemory.set(e.id, entry); this.rwrLast.set(e.id, this.clock);
      if (jammer) this.bearing(world, e, 'jammer', this.los, null, this.identify(world, e, false, false));
    }
    // Hostile AWACS high-power S-band surveillance radars
    for (const awacs of world.awacs) {
      if (!allowedBands.includes(awacs.system.band)) continue;
      const level = awacs.emissionAt(me, sensitivity);
      if (!level) continue;
      this.los.copy(awacs.pos).sub(me.curr.pos);
      const range = this.los.length();
      this.los.scale(1 / Math.max(range, 1));
      if (withinBlindCone(this.los)) continue;
      const direction = measureBearing(this.los, seed, me.id, awacs.id, this.sampleIndex, rwrErr, 'rwr');
      const body = me.curr.quat.rotateInverse(direction);
      if (!this.heard.has(awacs.id)) this.heard.set(awacs.id, this.clock);
      const entry: RwrThreat = {
        from: awacs, az: Math.atan2(body.y, body.x), locked: false, name: awacs.system.rwr,
        level: 'search', age: this.clock - this.heard.get(awacs.id)!, direction, lastSeen: this.clock,
        quality: 0.9, state: 'fresh', estRange_m: estimateRange(range, awacs.id), band: awacs.system.band,
      };
      this.rwrMemory.set(awacs.id, entry); this.rwrLast.set(awacs.id, this.clock);
    }
    // SAM sites: the search radar's sweep, the tracking radar on this aircraft, its missile being guided
    for (const site of world.sams) {
      const level = site.emissionAt(me, sensitivity);
      const radar = site.radarPos;
      if (!level || !radar) continue;
      const samBand = level === 'track' ? site.system.trackBand : site.system.searchBand;
      if (!allowedBands.includes(samBand)) continue;
      this.los.copy(radar).sub(me.curr.pos);
      const range = this.los.length();
      this.los.scale(1 / Math.max(range, 1));
      if (withinBlindCone(this.los)) continue;
      const direction = measureBearing(this.los, seed, me.id, site.id, this.sampleIndex, rwrErr, 'rwr');
      const body = me.curr.quat.rotateInverse(direction);
      const illuminating = level === 'track' && world.missiles.some((m) => m.owner === site && m.designatedId === me.id && !m.dead);
      if (!this.heard.has(site.id)) this.heard.set(site.id, this.clock);
      const entry: RwrThreat = { from: site, az: Math.atan2(body.y, body.x), locked: level === 'track', name: site.system.name,
        level: illuminating ? 'illumination' : level, age: this.clock - this.heard.get(site.id)!, direction, lastSeen: this.clock,
        quality: 0.85, state: 'fresh', estRange_m: estimateRange(range, site.id), band: samBand };
      this.rwrMemory.set(site.id, entry); this.rwrLast.set(site.id, this.clock);
    }
    // Radar-directed AAA (Shilka RPK-2 Gun Dish): optical ZU-23-2 stays silent on RWR.
    for (const target of world.ground.targets) {
      if (target.kind !== 'aaa' || target.destroyed || target.team === me.team) continue;
      if (!allowedBands.includes('x')) continue;
      this.los.copy(target.pos).sub(me.curr.pos);
      const range = this.los.length();
      if (range > 6000 * sensitivity || !radarHorizon(me.curr.pos, target.pos) || !lineOfSight(me.ac, me.curr.pos, target.pos)) continue;
      this.los.scale(1 / Math.max(range, 1));
      if (withinBlindCone(this.los)) continue;
      const direction = measureBearing(this.los, seed, me.id, target.id, this.sampleIndex, rwrErr, 'rwr');
      const body = me.curr.quat.rotateInverse(direction);
      const trackingMe = world.ground.trackedTargetId(target) === me.id;
      if (!this.heard.has(target.id)) this.heard.set(target.id, this.clock);
      const entry: RwrThreat = {
        from: target,
        az: Math.atan2(body.y, body.x),
        locked: trackingMe,
        name: target.name,
        level: trackingMe ? 'track' : 'search',
        age: this.clock - this.heard.get(target.id)!,
        direction,
        lastSeen: this.clock,
        quality: 0.8,
        state: 'fresh',
        estRange_m: estimateRange(range, target.id),
        band: 'x',
      };
      this.rwrMemory.set(target.id, entry); this.rwrLast.set(target.id, this.clock);
    }
    for (const [id, entry] of this.rwrMemory) {
      const age = this.clock - entry.lastSeen;
      if (age > this.observationConfig.rwrMemory_s) { this.rwrMemory.delete(id); continue; }
      const body = me.curr.quat.rotateInverse(entry.direction);
      entry.az = Math.atan2(body.y, body.x); entry.age = this.clock - (this.heard.get(id) ?? this.clock);
      entry.state = age > 0.001 ? 'memory' : 'fresh'; entry.quality = 0.85 * clamp(1 - age / Math.max(this.observationConfig.rwrMemory_s, 0.01), 0, 1);
      this.rwr.push(entry);
    }
    for (const id of [...this.heard.keys()]) if (this.clock - (this.rwrLast.get(id) ?? this.clock) > 10) { this.heard.delete(id); this.rwrLast.delete(id); }
  }
  /** Cycle air-to-ground radar sub-mode: Real Beam Map → Ground Moving Target Indicator → Maritime Search. */
  cycleAgMode(): AgRadarMode {
    const order: readonly AgRadarMode[] = ['rbm', 'gmti', 'sea'];
    this.agMode = order[(order.indexOf(this.agMode) + 1) % order.length];
    return this.agMode;
  }

  /**
   * Sample air-to-ground radar picture (RBM terrain reflectivity + static targets, GMTI moving vehicles,
   * or SEA surface vessels/carrier) within the radar's forward azimuth cone and 4/3-Earth horizon.
   */
  sampleAgRadar(world: Battlespace, selectedGroundId: number | null = null): AgRadarMap | null {
    const radar = this.self.ac.data.sensors?.radar;
    if (!radar || !this.radarOn || !this.radarOperable) return null;
    const scale = Math.min(this.rangeScale, Math.max(40000, radar.range_km * 1000 * 0.75));
    const azMax = radar.az_deg * DEG;
    const me = this.self.curr;
    const hdg = this.self.ac.obs.heading;
    const terrain = this.self.ac.world.terrain;
    const cols = 20, rows = 20;
    const cells = new Array<number>(cols * rows).fill(0);

    if (this.agMode === 'rbm') {
      const sampleStep = Math.max(80, scale / (rows * 2));
      for (let r = 0; r < rows; r++) {
        // r = 0 is farthest (top of B-scope), r = rows - 1 is nearest (bottom)
        const dist = scale * (1 - (r + 0.5) / rows);
        for (let c = 0; c < cols; c++) {
          const az = ((c + 0.5) / cols * 2 - 1) * azMax;
          const brg = hdg + az;
          const n = me.pos.x + Math.cos(brg) * dist;
          const e = me.pos.y + Math.sin(brg) * dist;
          const surf = terrain.surfaceAt?.(n, e);
          if (surf === 'water') {
            cells[r * cols + c] = 0.03;
            continue;
          }
          const h0 = terrain.heightAt(n, e);
          const hN = terrain.heightAt(n + Math.cos(brg) * sampleStep, e + Math.sin(brg) * sampleStep);
          const slope = (hN - h0) / sampleStep;
          const elevTone = clamp(h0 / 1600, 0, 0.45);
          // Facing slopes reflect radar energy strongly; back-slopes fall into radar shadow
          const slopeReturn = clamp(0.28 + slope * 1.9, 0.06, 0.92);
          const runwayBoost = surf === 'runway' ? 0.12 : 0;
          cells[r * cols + c] = clamp(slopeReturn * 0.75 + elevTone * 0.35 + runwayBoost, 0.05, 0.98);
        }
      }
    }

    const returns: AgRadarReturn[] = [];
    const rel = new Vec3();
    const stab = { az: 0, el: 0 };
    for (const t of world.ground.targets) {
      if (t.destroyed) continue;
      Vec3.sub(t.pos, me.pos, rel);
      const range = rel.length();
      if (range < 50 || range > scale) continue;
      if (!radarHorizon(me.pos, t.pos)) continue;
      this.stabilised(rel.clone().scale(1 / range), stab);
      if (Math.abs(stab.az) > azMax) continue;
      const spd = Math.hypot(t.vel.x, t.vel.y);
      const isWater = isShip(t) || terrain.surfaceAt?.(t.pos.x, t.pos.y) === 'water';
      if (this.agMode === 'gmti' && spd < 1.5) continue;
      if (this.agMode === 'sea' && !isWater) continue;
      returns.push({
        id: t.id,
        name: t.name,
        kind: this.agMode === 'sea' || isShip(t) ? 'sea' : spd >= 1.5 ? 'moving' : 'ground',
        az: stab.az,
        range,
        dn: rel.x,
        de: rel.y,
        speed: spd,
        course: spd >= 0.5 ? Math.atan2(t.vel.y, t.vel.x) : t.heading,
        selected: t.id === selectedGroundId,
      });
    }

    // Surface ships / aircraft carrier on maritime SEA radar (and strong metallic return on RBM)
    if (world.carrier && (this.agMode === 'sea' || this.agMode === 'rbm')) {
      const cPos = new Vec3(world.carrier.north, world.carrier.east, -12);
      Vec3.sub(cPos, me.pos, rel);
      const range = rel.length();
      if (range >= 100 && range <= scale && radarHorizon(me.pos, cPos)) {
        this.stabilised(rel.clone().scale(1 / range), stab);
        if (Math.abs(stab.az) <= azMax) {
          returns.push({
            id: -100,
            name: 'HMS QUEEN ELIZABETH',
            kind: 'sea',
            az: stab.az,
            range,
            dn: rel.x,
            de: rel.y,
            speed: world.carrier.speed,
            course: world.carrier.heading,
            selected: false,
          });
        }
      }
    }

    return { mode: this.agMode, cols, rows, cells, returns, scale };
  }

  snapshot() {
    return { radarOn: this.radarOn, mode: this.mode, nctrOn: this.nctrOn, acmWide: this.acmWide, scanPattern: this.scanPattern, source: this.source, lock: this.lock?.id ?? null, selectedId: this.selectedId, hmdOn: this.hmdOn, scanAz: this.scanAz, scanEl: this.scanEl, rangeScale: this.rangeScale, bars: this.effectiveBars, sampleIndex: this.sampleIndex, lockStatus: this.lockStatus,
      bearings: this.bearingContacts.map((c) => ({ targetId: c.targetId, kind: c.kind, direction: c.direction.toArray(), closure: c.closure, time: c.time, identity: c.identity })),
      tracks: this.tracks.map((t) => ({ targetId: t.targetId, position: t.position.toArray(), velocity: t.velocity.toArray(), lastSeen: t.lastSeen, radar: t.radar, irst: t.irst, visual: t.visual, quality: t.quality, state: t.state, identity: t.identity, nctr: t.nctr ?? null, radarAt: Number.isFinite(t.radarAt) ? t.radarAt : null, irstAt: Number.isFinite(t.irstAt) ? t.irstAt : null, visualAt: Number.isFinite(t.visualAt) ? t.visualAt : null })) };
  }
}
