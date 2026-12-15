/**
 * Tactical displays drawn on the HUD canvas: the fire-control radar page (B-scope, bottom left), the situation page
 * (plan view of every track, the datalink picture, missiles in flight; beside it when the screen is wide enough) and
 * the radar warning receiver (bottom right).
 *
 * Symbology follows the conventions of Western fighter displays (F-16 FCR/HSD, ALR-56M RWR), simplified:
 *  - radar: search hits are bricks; track files triangles with a velocity vector and altitude; the bugged target is
 *    ringed; the STT lock is a filled circle in a diamond; IRST-only tracks open triangles; datalink tracks (a
 *    teammate's radar or IRST) half-domes; teammates circles; own missiles crosses with their time to active (A) or to
 *    impact (T); incoming missiles red chevrons;
 *  - RWR: an emitter's platform code with the airborne "hat", placed by lethality (search outer band, track middle,
 *    missile guidance inner); a lock is circled, a launch circled and flashing, the most lethal emitter in a diamond,
 *    a new emitter flashes for 3 s; an active radar missile seeker on us is a flashing M at the centre, a MAWS plume a
 *    chevron on the rim, a jammer a strobe line. Symbols closer than ~30 px are spread apart along their band.
 * Colours: green display furniture, red hostile, cyan friendly, white own missiles; RWR green/amber/red by level.
 */
import type { HudUnits } from './Hud';
import type { AcmBoxSpec, AgRadarMap, BearingContact, ContactIdentity, NctrCategory, NctrClassification, RadarScanPattern, SensorSource, SpotlightBoxSpec } from '../sim/combat/Sensors';
import { actionKey } from '../input/bindings';

export type AvionicsStyle = 'us' | 'f35' | 'ru-classic' | 'ru-modern' | 'cn';

/** Map an aircraft id to its authentic HUD/RWR avionics school (or unified modern 'us' when requested). */
export function resolveAvionicsStyle(aircraftId: string, unifiedHud = false): AvionicsStyle {
  if (unifiedHud) return 'us';
  if (aircraftId === 'f35a' || aircraftId === 'f35b') return 'f35';
  if (aircraftId === 'su27') return 'ru-classic';
  if (aircraftId === 'su57') return 'ru-modern';
  if (aircraftId === 'j20') return 'cn';
  return 'us';
}

export interface HtsEmitter {
  id: number;
  code: string;
  az: number;
  range: number;
  dn: number;
  de: number;
  level: 'search' | 'track' | 'launch';
  selected: boolean;
}

export interface TacTrack {
  id: number;
  /** bearing off the heading and horizon-relative elevation (rad); range (m); north/east offset (m) */
  az: number; el: number; range: number; dn: number; de: number;
  alt: number;
  /** true course (rad) and ground speed (m/s) */
  course: number; speed: number;
  /** closure (m/s, + closing) */
  closure: number;
  /** aspect angle (rad, 0 = its tail toward us, π = head on) and which side of it we are */
  aspect: number; side: 'L' | 'R';
  radar: boolean; irst: boolean; datalink: boolean;
  das?: boolean; lBand?: boolean;
  nctr?: NctrClassification;
  locked: boolean; selected: boolean; hostile: boolean;
  affiliation: ContactIdentity['affiliation'];
  quality: number; coasting: boolean;
  /** the teammate whose sensor holds it (datalink tracks) */
  donor?: string;
  /** own missile cue: time to active / to impact of the soonest missile on it */
  tof?: string;
}

export interface TacMissile {
  az: number; range: number; dn: number; de: number;
  positionKnown: boolean;
  targetId: number | null; weapon: string;
  /** DL (midcourse on the datalink), ACT (own seeker active), MEM, LOST, ILL (illuminated), NO ILL, IR */
  state: string;
  /** s; NaN when not applicable */
  tta: number; tti: number;
}

export interface TacThreat {
  az: number; dn: number; de: number;
  /** m, NaN when only the bearing is known (RWR) */
  range: number;
  source: 'rwr' | 'maws' | 'visual';
  kind: 'radar' | 'unknown'; stale: boolean;
}

export interface TacFriend { id: number; name: string; az: number; range: number; dn: number; de: number; alt: number; course: number; speed: number; datalink: boolean }

export interface TacticalPicture {
  style?: AvionicsStyle;
  groundObservation?: {
    label: string | null;
    source: 'briefing' | 'visual' | 'eo';
    affiliation?: 'friendly' | 'unknown' | 'hostile';
    status?: string;
    tgpCanvas?: CanvasImageSource | null;
    polarity?: 'whot' | 'bhot';
    zoom?: 'wide' | 'narrow' | 'z4';
    laserOn?: boolean;
    buddyLase?: string | null;
    masked?: boolean;
    range_m?: number;
    coords?: string;
    bombMode?: 'ccip' | 'ccrp';
    harmMode?: 'too' | 'pb' | 'sp';
    lar?: { rMin_m: number; rMax_m: number; range_m: number; inLar: boolean } | null;
  };
  /** Active air-to-ground radar map (RBM / GMTI / SEA) when in A/G mode with radar emitting. */
  agRadar?: AgRadarMap | null;
  /** Passive SAM emitter triangulations from F-16C AN/ASQ-213 HTS pod (HARM Attack Display). */
  htsEmitters?: HtsEmitter[];
  own: { heading: number; alt: number; speed: number; mach: number; pitch: number };
  radar: {
    name: string; on: boolean; lpi: boolean;
    radarType?: 'aesa' | 'msa';
    nctrOn?: boolean;
    nctrTier?: 'full' | 'basic' | 'none';
    acmBox?: AcmBoxSpec | null;
    scanPattern?: RadarScanPattern;
    spotlightBox?: SpotlightBoxSpec | null;
    burnThrough_m?: number | null;
    jammed?: boolean;
    /** STT, CRM, ACM, HMD — and the submode (RWS, SRC, TWS, 20, VS, ACQ) */
    mode: string; submode: string;
    source: SensorSource;
    /** display range scale (m), search volume half-angle in azimuth (rad), scan half-width (rad), bars */
    scale: number; az: number; scanWidth: number; bars: number;
    scanAz: number; scanEl: number; elevation: number; searchEl: number;
    /** scan centre azimuth off the heading (rad) and whether it follows the picked target (TGT) or was set by hand (MAN) */
    cueAz: number; follow: 'TGT' | 'MAN' | '';
    /** azimuth band the scan covers (cue ± width, clipped to the limit) */
    scanLo: number; scanHi: number;
    /** altitude covered by the scan at half the range scale (m) */
    coverTop: number; coverBottom: number;
    channels: number; maxChannels: number;
    lockStatus: { state: string; targetId: number | null; progress: number; reason: string };
  } | null;
  tracks: TacTrack[];
  bearings: (BearingContact & { selected: boolean })[];
  friends: TacFriend[];
  missiles: TacMissile[];
  threats: TacThreat[];
  /** launch zone of the selected missile against the target (m), with its range and closure */
  dlz: { weapon: string; rMin: number; rNe: number; rMax: number; range: number; closure: number } | null;
  /** network datalink name (null = none fitted) and the teammates on it */
  datalink: { name: string | null; members: number };
  /** False DRFM deception echoes (RGPO/VGPO ghost targets) visible on FCR & SA. */
  ghosts?: { az: number; el: number; range: number; dn: number; de: number }[];
  /** Authored briefing coordinates, not radar detections. */
  landmarks?: { name: string; kind: 'base' | 'ground' | 'mission'; dn: number; de: number; destroyed: boolean; selected: boolean; radius?: number; heading?: number; boundary?: boolean }[];
}

export interface RwrEmitter { id: number; az: number; code: string; level: 'search' | 'track' | 'launch' | 'jammer'; isNew: boolean; stale?: boolean; estRange_m?: number; category?: 'air' | 'sam' | 'awacs' | 'ew' }
export interface RwrPicture {
  name: string;
  style?: AvionicsStyle;
  emitters: RwrEmitter[];
  /** missiles the receiver hears (an active radar seeker on us) and the MAWS sees (motor plume) */
  missiles: { id: number; az: number; kind: 'radar' | 'unknown'; stale: boolean; estimatedTime: number | null }[];
  /** Active laser warning receiver alert (bearing rad + source label), if illuminated. */
  lwr?: { az: number; source: string } | null;
  /** True while Su-57M 101KS-O DIRCM laser dazzler is actively engaging an IR seeker. */
  dircm?: boolean;
}

/** A bounded list must never place ordinary search returns ahead of a fresh approaching missile. */
export function warningRows(w: RwrPicture) {
  const rank = { launch: 10, track: 20, jammer: 30, search: 40 };
  return [
    ...w.missiles.map((m) => ({ id: `m${m.id}`, code: m.kind === 'radar' ? 'M' : 'MSL', level: m.stale ? 'MEM' : 'MSL', az: m.az, color: RED, priority: m.stale ? 45 : 0, time: m.estimatedTime ?? Infinity })),
    ...w.emitters.map((e) => ({ id: `e${e.id}`, code: e.code, level: e.stale ? 'MEM' : e.level === 'launch' ? 'LNCH' : e.level === 'track' ? 'TRK' : e.level === 'jammer' ? 'JAM' : 'SRCH', az: e.az, color: e.level === 'launch' ? RED : e.level === 'search' ? GREEN : AMBER, priority: e.stale ? 50 : rank[e.level], time: Infinity })),
  ].sort((a, b) => a.priority - b.priority || a.time - b.time || a.id.localeCompare(b.id));
}

const GREEN = '#86ff6a';
const GREEN_DIM = 'rgba(134,255,106,0.42)';
const GREEN_FAINT = 'rgba(134,255,106,0.18)';
const HOSTILE = '#ff6a5a';
const FRIEND = '#6ad0ff';
const AMBER = '#ffcf4a';
const RED = '#ff4d3d';
const WHITE = '#f2f7f2';
const BG = 'rgba(2,14,6,0.62)';
const FONT = 'ui-monospace, "SF Mono", Menlo, monospace';
const DEG = Math.PI / 180;
const NCTR_SHORT: Record<NctrCategory, string> = { FIGHTER: 'FTR', STEALTH: 'STLH', AWACS: 'AWX', TANKER: 'TNK', LARGE: 'LRG' };

/** Compact bottom-corner FCR/SA square size (S) and RWR radius (R) scaled cleanly to both viewport axes. */
export function compactDisplaySizes(W: number, H: number): { S: number; R: number } {
  const S = Math.round(Math.min(Math.max(Math.min(H * 0.3, W * 0.26), 180), 420));
  const R = Math.round(Math.min(Math.max(Math.min(H * 0.115, W * 0.1), 72), 150));
  return { S, R };
}

export class TacticalDisplays {
  page: 'fcr' | 'sa' | 'eo' = 'fcr';
  private hasGroundPage = false;
  cyclePage(): void { this.page = this.page === 'fcr' ? this.hasGroundPage ? 'eo' : 'sa' : this.page === 'eo' ? 'sa' : 'fcr'; }
  private t = 0;
  /** text boxes already drawn on the page being drawn (labels that would overlap one are left out) */
  private labels: [number, number, number, number][] = [];
  constructor(private readonly g: CanvasRenderingContext2D) {}

  /** Draw a label unless it would overlap one already placed (or `force`). */
  private label(text: string, x: number, y: number, align: CanvasTextAlign, force = false): void {
    const g = this.g;
    const w = g.measureText(text).width, x0 = align === 'center' ? x - w / 2 : align === 'right' ? x - w : x;
    const box: [number, number, number, number] = [x0 - 1, y - 9, x0 + w + 1, y + 2];
    if (!force && this.labels.some((b) => box[0] < b[2] && box[2] > b[0] && box[1] < b[3] && box[3] > b[1])) return;
    this.labels.push(box);
    g.textAlign = align;
    g.fillText(text, x, y);
  }

  draw(pic: TacticalPicture | null, rwr: RwrPicture | null, W: number, H: number, units: HudUnits, hideCompact = false): void {
    this.t = performance.now() / 1000;
    const g = this.g;
    g.save();
    g.textBaseline = 'alphabetic';
    try {
      const margin = 16;
      const compact = compactDisplaySizes(W, H);
      let S = compact.S;
      const R = compact.R;
      // the situation page sits beside the radar page when both fit left of the speed tape (screen centre − 340 px)
      const room = W / 2 - 340 - margin - 10;
      const both = room >= 2 * 220;
      if (both) S = Math.min(S, Math.floor(room / 2));
      this.hasGroundPage = !!pic?.groundObservation;
      if (this.page === 'eo' && !this.hasGroundPage) this.page = 'fcr';
      if (pic) {
        if (this.page === 'eo' && pic.groundObservation) {
          this.groundPage(pic.groundObservation, margin, H - S - 14, S);
        } else if (this.page === 'sa') {
          // Tab must produce a visible change even when the compact FCR and SA already fit side by side.
          const size = Math.max(180, Math.min(720, W - 48, H - 140));
          const x = (W - size) / 2, y = (H - size) / 2;
          g.fillStyle = 'rgba(2,10,6,0.94)';
          g.fillRect(x - 12, y - 32, size + 24, size + 44);
          this.font(12, 700); g.fillStyle = GREEN; g.textAlign = 'left';
          g.fillText('SITUATION', x + 8, y - 12);
          g.textAlign = 'right'; g.fillStyle = AMBER;
          g.fillText(`${actionKey('tacticalPage')} · CLOSE`, x + size - 8, y - 12);
          this.sa(pic, x, y, size, units);
        } else if (!hideCompact) {
          this.fcr(pic, margin, H - S - 14, S, units);
          if (both && pic.groundObservation) this.groundPage(pic.groundObservation, margin + S + 10, H - S - 14, S);
          else if (both) this.sa(pic, margin + S + 10, H - S - 14, S, units);
          this.font(10); g.textAlign = 'left'; g.fillStyle = GREEN;
          g.fillText(`${actionKey('tacticalPage')} · ${this.hasGroundPage ? 'GROUND EO' : 'EXPAND SA'}`, margin + 7, H - S - 22);
        }
      }
      if (rwr) {
        // the threat list goes left of the scope, or above it where the altitude tape's readouts leave no room
        const cx = W - R - 28;
        this.rwr(rwr, cx, H - R - 50, R, cx - R - 14 - 100 >= W / 2 + 380 ? 'left' : 'above');
      }
    } finally {
      g.restore();
    }
  }

  /**
   * One page filling an S×S canvas of its own (a cockpit display): the radar page, the situation page or the RWR
   * scope (no threat list), on the display's black glass.
   */
  drawPage(kind: 'fcr' | 'sa' | 'rwr' | 'eo', pic: TacticalPicture | null, rwr: RwrPicture | null, S: number, units: HudUnits): void {
    this.t = performance.now() / 1000;
    const g = this.g;
    g.save();
    g.textBaseline = 'alphabetic';
    try {
      g.setTransform(g.canvas.width / S, 0, 0, g.canvas.height / S, 0, 0);
      g.fillStyle = '#010302';
      g.fillRect(0, 0, S, S);
      if (kind === 'rwr') { if (rwr) this.rwr(rwr, S / 2, S / 2 - 10, S * 0.34, 'none'); }
      else if (kind === 'eo') this.groundPage(pic?.groundObservation, 0, 0, S);
      else if (pic && kind === 'fcr') this.fcr(pic, 0, 0, S, units);
      else if (pic) this.sa(pic, 0, 0, S, units);
    } finally {
      g.restore();
    }
  }

  private groundPage(obs: TacticalPicture['groundObservation'], x: number, y: number, size: number): void {
    const g = this.g, inset = size * .065;
    g.save();
    this.panel(x, y, size, size);
    g.textAlign = 'left'; g.fillStyle = GREEN; this.font(12, 700);
    g.fillText('EO / GROUND OBSERVATION', x + inset, y + 23, size - inset * 2);
    g.fillStyle = GREEN_DIM;
    g.fillRect(x + inset, y + 33, size - 2 * inset, 1);

    const hasLivePod = !!(obs && (obs.tgpCanvas || obs.polarity));
    if (!hasLivePod) {
      const fields = [['OBJECT', obs?.label ?? 'No observation'], ['SOURCE', obs?.source.toUpperCase() ?? '—'],
        ['IDENTITY', obs?.affiliation?.toUpperCase() ?? 'UNKNOWN'], ['STATUS', obs?.status ?? '—']];
      fields.forEach(([label, value], i) => {
        const top = y + 47 + i * (size - 75) / fields.length;
        this.font(10); g.fillStyle = GREEN_DIM; g.fillText(label, x + inset, top);
        this.font(13, 700); g.fillStyle = label === 'IDENTITY' && obs?.affiliation === 'friendly' ? FRIEND : WHITE;
        g.fillText(value, x + inset, top + 16, size - inset * 2);
      });
      g.restore();
      return;
    }

    // Live FLIR / EOTS thermal viewport (upper half) + compact telemetry footer
    const vx = x + inset, vy = y + 38, vw = size - inset * 2, vh = Math.max(76, Math.round(size * 0.48));
    g.save();
    g.beginPath();
    g.rect(vx, vy, vw, vh);
    g.clip();
    g.fillStyle = obs.polarity === 'bhot' ? '#1e2420' : '#08100a';
    g.fillRect(vx, vy, vw, vh);
    if (obs.tgpCanvas && typeof g.drawImage === 'function') {
      try { g.drawImage(obs.tgpCanvas, vx, vy, vw, vh); } catch { /* headless canvas mock */ }
    } else {
      // Subtle grid fallback when rendered without WebGL canvas
      g.strokeStyle = 'rgba(134,255,106,0.14)';
      g.beginPath();
      for (let k = 1; k < 4; k++) {
        g.moveTo(vx + (vw * k) / 4, vy); g.lineTo(vx + (vw * k) / 4, vy + vh);
        g.moveTo(vx, vy + (vh * k) / 4); g.lineTo(vx + vw, vy + (vh * k) / 4);
      }
      g.stroke();
    }
    // FLIR crosshairs + tracking gate
    const cx = vx + vw / 2, cy = vy + vh / 2;
    const gate = obs.zoom === 'z4' ? 14 : obs.zoom === 'narrow' ? 11 : 8;
    const ink = obs.polarity === 'bhot' ? '#101812' : GREEN;
    g.strokeStyle = ink;
    g.lineWidth = 1.25;
    g.beginPath();
    g.moveTo(cx - 26, cy); g.lineTo(cx - gate - 2, cy);
    g.moveTo(cx + gate + 2, cy); g.lineTo(cx + 26, cy);
    g.moveTo(cx, cy - 22); g.lineTo(cx, cy - gate - 2);
    g.moveTo(cx, cy + gate + 2); g.lineTo(cx, cy + 22);
    // Corner brackets of tracking gate
    const b = 4;
    for (const [sx, sy] of [[-1, -1], [1, -1], [-1, 1], [1, 1]] as const) {
      g.moveTo(cx + sx * gate, cy + sy * (gate - b));
      g.lineTo(cx + sx * gate, cy + sy * gate);
      g.lineTo(cx + sx * (gate - b), cy + sy * gate);
    }
    g.stroke();
    // Polarity, Zoom, Laser, Mask badges inside FLIR frame
    this.font(9.5, 700);
    g.fillStyle = 'rgba(2,10,5,0.65)';
    g.fillRect(vx + 3, vy + 3, 36, 13);
    g.fillRect(vx + vw - 39, vy + 3, 36, 13);
    g.fillStyle = GREEN; g.textAlign = 'left';
    g.fillText((obs.polarity ?? 'whot').toUpperCase(), vx + 6, vy + 12.5);
    g.textAlign = 'right';
    g.fillText(obs.zoom === 'z4' ? 'Z4 8×' : obs.zoom === 'narrow' ? 'NARR' : 'WIDE', vx + vw - 6, vy + 12.5);
    const lsrText = obs.masked ? 'MASKED' : obs.laserOn ? 'LSR ON' : obs.buddyLase ? `BUDDY: ${obs.buddyLase}` : 'LSR STBY';
    const lsrCol = obs.masked ? RED : obs.laserOn ? (this.blink(2) ? AMBER : GREEN) : obs.buddyLase ? FRIEND : GREEN_DIM;
    g.fillStyle = 'rgba(2,10,5,0.72)';
    g.fillRect(vx + 3, vy + vh - 16, Math.min(vw - 24, 118), 13);
    g.fillStyle = lsrCol; g.textAlign = 'left';
    g.fillText(lsrText, vx + 6, vy + vh - 6, vw - 30);
    if (obs.masked) {
      g.fillStyle = 'rgba(20,4,4,0.78)';
      g.fillRect(cx - 34, cy - 10, 68, 20);
      g.strokeStyle = RED; g.strokeRect(cx - 34, cy - 10, 68, 20);
      g.fillStyle = RED; g.textAlign = 'center'; this.font(11, 800);
      g.fillText('MASKED', cx, cy + 4);
    }
    // Right-edge vertical LAR gauge inside FLIR viewport
    if (obs.lar && obs.lar.rMax_m > 0) {
      const lx = vx + vw - 10, ly0 = vy + 20, ly1 = vy + vh - 20, lh = Math.max(20, ly1 - ly0);
      const scale = Math.max(obs.lar.rMax_m * 1.25, obs.lar.range_m * 1.05, 1000);
      const Y = (r: number) => ly1 - Math.max(0, Math.min(1, r / scale)) * lh;
      g.strokeStyle = GREEN_DIM; g.lineWidth = 1;
      g.beginPath(); g.moveTo(lx, ly0); g.lineTo(lx, ly1); g.stroke();
      g.strokeStyle = obs.lar.inLar ? GREEN : AMBER; g.lineWidth = 3;
      g.beginPath(); g.moveTo(lx, Y(obs.lar.rMin_m)); g.lineTo(lx, Y(obs.lar.rMax_m)); g.stroke();
      const ty = Y(obs.lar.range_m);
      g.fillStyle = obs.lar.inLar ? GREEN : RED;
      g.beginPath(); g.moveTo(lx - 2, ty); g.lineTo(lx - 7, ty - 3); g.lineTo(lx - 7, ty + 3); g.closePath(); g.fill();
    }
    g.restore();
    g.strokeStyle = GREEN_DIM;
    g.strokeRect(vx + 0.5, vy + 0.5, vw - 1, vh - 1);

    // Compact metadata block below viewport (keeps exact labels testable)
    const fy = vy + vh + 14;
    const rowStep = Math.max(14, (y + size - fy - 6) / 3.4);
    this.font(10.5, 700); g.textAlign = 'left';
    g.fillStyle = WHITE;
    g.fillText(obs.label ?? 'No observation', vx, fy, vw * 0.65);
    g.textAlign = 'right'; g.fillStyle = obs.affiliation === 'friendly' ? FRIEND : AMBER;
    g.fillText(obs.affiliation?.toUpperCase() ?? 'UNKNOWN', vx + vw, fy, vw * 0.35);

    this.font(9.5, 600); g.textAlign = 'left'; g.fillStyle = GREEN;
    const modeBits = [obs.source.toUpperCase(), obs.bombMode?.toUpperCase(), obs.harmMode ? `HARM ${obs.harmMode.toUpperCase()}` : ''].filter(Boolean).join(' · ');
    g.fillText(modeBits, vx, fy + rowStep, vw * 0.62);
    g.textAlign = 'right'; g.fillStyle = GREEN_DIM;
    if (obs.range_m !== undefined && Number.isFinite(obs.range_m)) {
      g.fillText(`${(obs.range_m / 1000).toFixed(1)} km`, vx + vw, fy + rowStep);
    }

    this.font(9.5, 600); g.textAlign = 'left'; g.fillStyle = WHITE;
    g.fillText(obs.status ?? '—', vx, fy + rowStep * 2, vw);
    if (obs.coords) {
      this.font(8.5, 500); g.fillStyle = GREEN_DIM;
      g.fillText(obs.coords, vx, fy + rowStep * 3, vw);
    }
    g.restore();
  }

  private font(size: number, weight = 600): void {
    this.g.font = `${weight} ${size}px ${FONT}`;
  }

  private blink(hz: number): boolean {
    return Math.floor(this.t * hz * 2) % 2 === 0;
  }

  private panel(x: number, y: number, w: number, h: number): void {
    const g = this.g;
    g.fillStyle = BG;
    g.fillRect(x, y, w, h);
    g.strokeStyle = GREEN_DIM;
    g.lineWidth = 1;
    g.strokeRect(x + 0.5, y + 0.5, w - 1, h - 1);
    // corner brackets: the bezel of a display
    g.strokeStyle = GREEN;
    g.beginPath();
    for (const [cx, cy, sx, sy] of [[x, y, 1, 1], [x + w, y, -1, 1], [x, y + h, 1, -1], [x + w, y + h, -1, -1]] as const) {
      g.moveTo(cx + sx * 10, cy + sy * 0.5);
      g.lineTo(cx + sx * 0.5, cy + sy * 0.5);
      g.lineTo(cx + sx * 0.5, cy + sy * 10);
    }
    g.stroke();
  }

  // ------------------------------------------------------------------ fire-control radar page

  private fcr(p: TacticalPicture, x: number, y: number, S: number, units: HudUnits): void {
    const g = this.g, r = p.radar;
    if (r && r.on && p.agRadar) { this.agFcr(p, p.agRadar, x, y, S, units); return; }
    if (r?.submode === 'VS' && r.mode !== 'STT' && r.source === 'radar') { this.velocitySearch(p, x, y, S, units); return; }
    this.labels = [];
    this.panel(x, y, S, S);
    const sx = x + 32, sy = y + 50, sw = S - 70, sh = S - 76;
    g.textBaseline = 'alphabetic';
    if (!r) return;
    // ---- top row: mode · submode · range scale · azimuth · bars …… datalink channels · source
    this.font(11, 700);
    g.textAlign = 'left';
    const scaleText = this.rangeNumber(r.scale, units);
    const widthTag: [string, string] = r.scanPattern === 'spotlight' && !r.acmBox
      ? ['SPOT', FRIEND]
      : [`A${Math.round(r.scanWidth / DEG / 10)}`, GREEN];
    const items: [string, string][] = [
      [r.mode, r.mode === 'STT' ? AMBER : GREEN],
      [r.submode, GREEN],
      ...(r.nctrOn ? [['NCTR', FRIEND] as [string, string]] : []),
      [scaleText, GREEN],
      widthTag,
      [`${r.bars}B`, r.scanPattern === 'spotlight' && !r.acmBox ? FRIEND : GREEN],
      [r.follow, r.follow === 'TGT' ? AMBER : GREEN],
    ];
    let cx = x + 8;
    for (const [text, color] of items) {
      if (!text) continue;
      g.fillStyle = color;
      g.fillText(text, cx, y + 15);
      cx += g.measureText(text).width + 10;
    }
    g.textAlign = 'right';
    g.fillStyle = r.channels > 0 ? AMBER : GREEN_DIM;
    g.fillText(`DL ${r.channels}/${r.maxChannels}`, x + S - 8, y + 15);
    g.fillStyle = r.source === 'irst' ? AMBER : GREEN;
    const dlw = g.measureText(`DL ${r.channels}/${r.maxChannels}`).width;
    const rdrTag = r.radarType === 'aesa' ? (r.lpi ? 'AESA LPI' : 'AESA') : (r.lpi ? 'LPI' : 'RDR');
    g.fillText(r.source === 'irst' ? 'IRST' : r.source === 'datalink' ? 'NET' : r.source === 'emitter' ? 'EMIT' : r.on ? rdrTag : 'OFF', x + S - 16 - dlw, y + 15);
    // ---- target data block: the lock, else the bugged track
    const focus = p.tracks.find((t) => t.locked) ?? p.tracks.find((t) => t.selected);
    if (focus) {
      // two lines: track number, aspect, course, Mach — closure, altitude, range (plus NCTR classification on right)
      this.font(10, 600);
      g.textAlign = 'left';
      g.fillStyle = focus.affiliation === 'unknown' ? AMBER : focus.hostile ? HOSTILE : FRIEND;
      const aspect = `${String(Math.round(focus.aspect / DEG / 10)).padStart(2, '0')}${focus.side}`;
      const mach = p.own.mach > 0.05 && p.own.speed > 1 ? focus.speed / (p.own.speed / p.own.mach) : 0;
      const nctrBadge = focus.nctr
        ? focus.nctr.typeCode
          ? `${focus.nctr.typeCode}${focus.nctr.engines ? ` ${focus.nctr.engines}E` : ''}`
          : focus.nctr.category
            ? `${focus.nctr.category} ${Math.round(focus.nctr.progress * 100)}%`
            : focus.nctr.blockedReason
              ? `NCTR ${focus.nctr.blockedReason}`
              : `ID ${Math.round(focus.nctr.progress * 100)}%`
        : '';
      g.fillText(
        `TN${String(focus.id).padStart(2, '0')} ${focus.affiliation === 'unknown' ? 'UNK' : focus.affiliation === 'friendly' ? 'FRD' : 'HOS'} ASP ${aspect} M${mach.toFixed(2)}`,
        x + 8,
        y + 30,
        nctrBadge ? Math.max(80, S - 108) : S - 16,
      );
      if (nctrBadge) {
        g.textAlign = 'right';
        g.fillStyle = focus.nctr?.typeCode ? FRIEND : AMBER;
        g.fillText(nctrBadge, x + S - 8, y + 30, 96);
        g.textAlign = 'left';
        g.fillStyle = focus.affiliation === 'unknown' ? AMBER : focus.hostile ? HOSTILE : FRIEND;
      }
      g.fillText(`Vc ${this.speed(focus.closure, units)}  ALT ${this.altitude(focus.alt, units)}  RNG ${this.rangeNumber(focus.range, units, 1)}`, x + 8, y + 42, S - 16);
    }
    const lock = r.lockStatus;
    if (lock.state !== 'idle' && lock.state !== 'locked') {
      this.font(9, 700); g.fillStyle = AMBER; g.textAlign = 'left';
      g.fillText(`${lock.state.toUpperCase()}${lock.targetId !== null ? ` TN${lock.targetId}` : ''}${lock.state === 'acquiring' ? ` ${Math.round(lock.progress * 100)}%` : ''}${lock.reason ? ` · ${lock.reason}` : ''}`, x + 8, y + S - 24, S - 16);
    }
    // ---- scope
    g.save();
    g.beginPath();
    g.rect(sx, sy, sw, sh);
    g.clip();
    g.fillStyle = 'rgba(0,8,3,0.35)';
    g.fillRect(sx, sy, sw, sh);
    const X = (az: number) => sx + sw / 2 + (az / r.az) * (sw / 2);
    const Y = (range: number) => sy + sh - (range / r.scale) * sh;
    for (const b of p.bearings.filter((b) => b.kind === 'jammer')) {
      const bx = X(b.az);
      g.strokeStyle = AMBER; g.setLineDash([3, 5]);
      g.beginPath(); g.moveTo(bx, sy); g.lineTo(bx, sy + sh); g.stroke(); g.setLineDash([]);
      this.font(9); g.fillStyle = AMBER; g.textAlign = 'center'; g.fillText(b.selected ? 'JAM ◇' : 'JAM', bx, sy + sh - 6);
    }
    if (r.on && r.source === 'radar' && r.burnThrough_m && r.burnThrough_m > 0 && r.burnThrough_m <= r.scale) {
      const by = Y(r.burnThrough_m);
      g.strokeStyle = 'rgba(255,207,74,0.45)'; g.setLineDash([4, 4]);
      g.beginPath(); g.moveTo(sx, by); g.lineTo(sx + sw, by); g.stroke(); g.setLineDash([]);
      this.font(9, 600); g.fillStyle = AMBER; g.textAlign = 'right';
      g.fillText(`BT ${this.rangeNumber(r.burnThrough_m, units, 1)}`, sx + sw - 4, Math.max(sy + 11, by - 3));
    }
    // azimuth grid: ±30° dashed, centre line
    g.strokeStyle = GREEN_FAINT;
    g.setLineDash([3, 5]);
    g.beginPath();
    for (const a of [-30, 0, 30]) if (Math.abs(a * DEG) < r.az) { g.moveTo(X(a * DEG), sy); g.lineTo(X(a * DEG), sy + sh); }
    for (const k of [0.25, 0.5, 0.75]) { g.moveTo(sx, sy + sh * k); g.lineTo(sx + sw, sy + sh * k); }
    g.stroke();
    g.setLineDash([]);
    if (r.on && r.source === 'radar') {
      if (r.acmBox) {
        const box = r.acmBox;
        const bx0 = X(-Math.min(box.azHalf, r.az));
        const bx1 = X(Math.min(box.azHalf, r.az));
        const byTop = Y(Math.min(box.range_m, r.scale));
        const byBot = sy + sh;
        g.fillStyle = box.acquiring > 0 ? 'rgba(255,207,74,0.16)' : 'rgba(134,255,106,0.11)';
        g.fillRect(bx0, byTop, Math.max(2, bx1 - bx0), Math.max(2, byBot - byTop));
        g.strokeStyle = box.acquiring > 0 ? AMBER : GREEN;
        g.setLineDash([4, 3]);
        g.strokeRect(bx0 + 0.5, byTop + 0.5, Math.max(1, bx1 - bx0 - 1), Math.max(1, byBot - byTop - 1));
        g.setLineDash([]);
        this.font(9, 700);
        g.fillStyle = box.acquiring > 0 ? AMBER : GREEN;
        g.textAlign = 'center';
        g.fillText(`${box.label} ${this.rangeNumber(box.range_m, units)}`, sx + sw / 2, Math.max(sy + 12, byTop - 4));
      }
      if (r.spotlightBox) {
        const bx0 = X(r.scanLo), bx1 = X(r.scanHi);
        g.fillStyle = 'rgba(106,208,255,0.16)';
        g.fillRect(bx0, sy, Math.max(2, bx1 - bx0), sh);
        g.strokeStyle = FRIEND;
        g.beginPath();
        g.moveTo(bx0, sy); g.lineTo(bx0, sy + sh);
        g.moveTo(bx1, sy); g.lineTo(bx1, sy + sh);
        g.stroke();
        this.font(9, 700);
        g.fillStyle = FRIEND;
        g.textAlign = 'center';
        g.fillText(`SPOT · +${Math.round((r.spotlightBox.rangeGain - 1) * 100)}% RNG`, sx + sw / 2, sy + 12);
      }
      // scan limits and the antenna's sweep line
      g.strokeStyle = r.spotlightBox ? FRIEND : GREEN_DIM;
      g.beginPath();
      for (const a of [r.scanLo, r.scanHi]) { g.moveTo(X(a), sy); g.lineTo(X(a), sy + sh); }
      g.stroke();
      // the scan centre (cue): a notch on the top edge
      g.strokeStyle = r.follow === 'TGT' ? AMBER : r.spotlightBox ? FRIEND : GREEN;
      g.beginPath(); g.moveTo(X(r.cueAz) - 5, sy + 1); g.lineTo(X(r.cueAz), sy + 7); g.lineTo(X(r.cueAz) + 5, sy + 1); g.stroke();
      if (r.mode !== 'STT') {
        g.strokeStyle = r.spotlightBox ? 'rgba(106,208,255,0.65)' : 'rgba(134,255,106,0.28)';
        g.beginPath(); g.moveTo(X(r.scanAz), sy); g.lineTo(X(r.scanAz), sy + sh); g.stroke();
      }
    }
    // tracks: farthest first, the focus on top
    const tracks = [...p.tracks].filter((t) => t.range <= r.scale * 1.02).sort((a, b) => Number(b.locked || b.selected) - Number(a.locked || a.selected) || a.range - b.range);
    const tracksMode = r.submode === 'TWS' || r.mode === 'STT';
    for (const t of tracks) {
      const px = X(t.az), py = Y(t.range);
      if (px < sx - 8 || px > sx + sw + 8) continue;
      this.trackSymbol(t, px, py, t.course - p.own.heading, tracksMode, units, true);
    }
    // DRFM false-target ghost echoes (flickering amber bricks)
    if (r.on && r.source === 'radar' && p.ghosts?.length) {
      g.strokeStyle = AMBER;
      g.globalAlpha = this.blink(4) ? 0.8 : 0.35;
      for (const gh of p.ghosts) {
        if (gh.range > r.scale * 1.02) continue;
        const gx = X(gh.az), gy = Y(gh.range);
        if (gx < sx - 8 || gx > sx + sw + 8) continue;
        g.strokeRect(gx - 4, gy - 2.5, 8, 5);
      }
      g.globalAlpha = 1;
    }
    // own missiles in flight
    for (const m of p.missiles) {
      if (!m.positionKnown || m.range > r.scale) continue;
      this.missileSymbol(X(m.az), Y(m.range));
    }
    // F-16C HTS / HAD passive SAM emitter triangulations on FCR
    if (p.htsEmitters?.length) {
      for (const hts of p.htsEmitters) {
        if (hts.range > r.scale * 1.02) continue;
        const hx = X(hts.az), hy = Y(hts.range);
        if (hx < sx - 10 || hx > sx + sw + 10) continue;
        this.htsSymbol(hts, hx, hy);
      }
    }
    if (!r.on && r.source === 'radar') {
      g.textAlign = 'center';
      g.fillStyle = AMBER;
      this.font(14, 700);
      g.fillText('STBY', sx + sw / 2, sy + sh / 2);
      this.font(10, 600);
      g.fillStyle = GREEN_DIM;
      g.fillText('RADAR SILENT', sx + sw / 2, sy + sh / 2 + 16);
    }
    // missile timers, top right of the scope (own missiles start at its bottom): time to active, to impact, state
    this.font(9.5, 600);
    g.textAlign = 'right';
    p.missiles.slice(0, 4).forEach((m, i) => {
      g.fillStyle = m.state === 'LOST' || m.state === 'NO ILL' ? AMBER : WHITE;
      const tta = Number.isFinite(m.tta) && m.tta > 0 ? `A${Math.ceil(m.tta)} ` : '';
      const tti = Number.isFinite(m.tti) ? `T${Math.ceil(m.tti)} ` : '';
      g.fillText(`${m.weapon} ${tta || tti ? '≈' : ''}${tta}${tti}${m.state}${m.targetId !== null ? ` TN${String(m.targetId).padStart(2, '0')}` : ''}`, sx + sw - 4, sy + 12 + i * 12);
    });
    g.restore();
    g.strokeStyle = GREEN_DIM;
    g.strokeRect(sx + 0.5, sy + 0.5, sw - 1, sh - 1);
    // ---- range scale (left): ticks at quarters, the scale and half scale written
    g.strokeStyle = GREEN;
    g.beginPath();
    for (const k of [0.25, 0.5, 0.75]) { g.moveTo(sx, sy + sh * k); g.lineTo(sx + 7, sy + sh * k); g.moveTo(sx + sw, sy + sh * k); g.lineTo(sx + sw - 7, sy + sh * k); }
    // azimuth ticks along the bottom: 10° minor, 30° major
    for (let a = -60; a <= 60; a += 10) {
      if (Math.abs(a * DEG) > r.az + 1e-6) continue;
      const len = a % 30 === 0 ? 7 : 3.5;
      g.moveTo(X(a * DEG), sy + sh); g.lineTo(X(a * DEG), sy + sh - len);
    }
    g.stroke();
    this.font(10, 600);
    g.fillStyle = GREEN;
    g.textAlign = 'right';
    g.fillText(scaleText, sx - 4, sy + 9);
    g.fillText(this.rangeNumber(r.scale / 2, units), sx - 4, sy + sh / 2 + 4);
    // antenna azimuth caret below the scope, elevation caret left of it (±60° scale, the scanned band bracketed)
    if (r.on && r.source === 'radar') {
      const ax = X(r.scanAz);
      g.fillStyle = GREEN;
      g.beginPath(); g.moveTo(ax, sy + sh + 2); g.lineTo(ax - 4, sy + sh + 8); g.lineTo(ax + 4, sy + sh + 8); g.closePath(); g.fill();
      const EY = (el: number) => sy + sh / 2 - (Math.max(-60 * DEG, Math.min(60 * DEG, el)) / (60 * DEG)) * (sh / 2);
      const ex = sx - 22;
      g.strokeStyle = GREEN_DIM;
      g.beginPath(); g.moveTo(ex, sy + 14); g.lineTo(ex, sy + sh - 4);
      for (const e of [-60, -30, 0, 30, 60]) { g.moveTo(ex - (e === 0 ? 5 : 3), EY(e * DEG)); g.lineTo(ex, EY(e * DEG)); }
      g.stroke();
      g.strokeStyle = GREEN;
      g.beginPath();
      const top = EY(r.elevation + r.searchEl / 2), bottom = EY(r.elevation - r.searchEl / 2);
      g.moveTo(ex + 3, top); g.lineTo(ex + 6, top); g.lineTo(ex + 6, bottom); g.lineTo(ex + 3, bottom);
      g.stroke();
      g.fillStyle = GREEN;
      const ey = EY(r.scanEl);
      g.beginPath(); g.moveTo(ex + 1, ey); g.lineTo(ex + 7, ey - 4); g.lineTo(ex + 7, ey + 4); g.closePath(); g.fill();
    }
    // ---- launch zone, right of the scope
    if (p.dlz) this.dlzScale(p.dlz, sx + sw + 8, sy, sh, r.scale, units);
    // ---- bottom row: antenna elevation · altitude coverage · datalink network
    const compact = S < 280;
    this.font(compact ? 9.5 : 10.5, 600);
    g.textAlign = 'left';
    g.fillStyle = GREEN;
    const el = Math.round(r.elevation / DEG), caz = Math.round(r.cueAz / DEG);
    g.fillText(`EL ${el >= 0 ? '+' : ''}${el} AZ ${caz === 0 ? '0' : `${caz > 0 ? 'R' : 'L'}${Math.abs(caz)}`}`, x + 8, y + S - 9);
    g.textAlign = 'center';
    g.fillText(`${compact ? '' : 'COV '}${this.altitudeShort(r.coverTop, units)}/${this.altitudeShort(r.coverBottom, units)}`, x + S * (compact ? 0.45 : 0.5), y + S - 9);
    g.textAlign = 'right';
    g.fillStyle = p.datalink.name ? (p.datalink.members ? GREEN : GREEN_DIM) : GREEN_DIM;
    g.fillText(p.datalink.name ? `${p.datalink.name.replace('Link 16', 'L16')} ${p.datalink.members}` : 'NO DL', x + S - 8, y + S - 9);
  }

  /** Air-to-ground fire-control radar page: RBM terrain map, GMTI moving vehicles, or SEA maritime surface radar. */
  private agFcr(p: TacticalPicture, ag: AgRadarMap, x: number, y: number, S: number, units: HudUnits): void {
    const g = this.g, r = p.radar!;
    this.labels = [];
    this.panel(x, y, S, S);
    const sx = x + 32, sy = y + 40, sw = S - 46, sh = S - 64;
    g.textBaseline = 'alphabetic';
    this.font(11, 700);
    g.textAlign = 'left';
    g.fillStyle = AMBER;
    g.fillText('A/G', x + 8, y + 15);
    g.fillStyle = GREEN;
    g.fillText(`${ag.mode.toUpperCase()}  ${this.rangeNumber(ag.scale, units)}`, x + 38, y + 15);
    g.textAlign = 'right';
    g.fillStyle = p.htsEmitters ? AMBER : GREEN_DIM;
    g.fillText(p.htsEmitters ? `HTS ${p.htsEmitters.length}` : r.radarType === 'aesa' ? 'AESA' : 'RDR', x + S - 8, y + 15);
    this.font(9.5, 600); g.textAlign = 'left'; g.fillStyle = GREEN_DIM;
    const subDesc = ag.mode === 'rbm' ? 'REAL BEAM TERRAIN MAP' : ag.mode === 'gmti' ? 'MOVING TARGET INDICATOR' : 'MARITIME SURFACE SEARCH';
    g.fillText(`${subDesc} · ${ag.returns.length} RET`, x + 8, y + 30);

    g.save();
    g.beginPath();
    g.rect(sx, sy, sw, sh);
    g.clip();
    g.fillStyle = 'rgba(0,10,4,0.55)';
    g.fillRect(sx, sy, sw, sh);

    // RBM terrain reflectivity phosphor grid
    if (ag.mode === 'rbm' && ag.cells.length >= ag.cols * ag.rows) {
      const cw = sw / ag.cols, ch = sh / ag.rows;
      for (let row = 0; row < ag.rows; row++) {
        for (let col = 0; col < ag.cols; col++) {
          const v = ag.cells[row * ag.cols + col];
          if (v <= 0.04) continue;
          g.fillStyle = `rgba(92,235,108,${(v * 0.42).toFixed(3)})`;
          g.fillRect(sx + col * cw, sy + row * ch, cw + 0.5, ch + 0.5);
        }
      }
    }

    const X = (az: number) => sx + sw / 2 + (az / r.az) * (sw / 2);
    const Y = (range: number) => sy + sh - (range / ag.scale) * sh;
    // Grid & radar sweep
    g.strokeStyle = GREEN_FAINT;
    g.setLineDash([3, 5]);
    g.beginPath();
    for (const a of [-30, 0, 30]) if (Math.abs(a * DEG) < r.az) { g.moveTo(X(a * DEG), sy); g.lineTo(X(a * DEG), sy + sh); }
    for (const k of [0.25, 0.5, 0.75]) { g.moveTo(sx, sy + sh * k); g.lineTo(sx + sw, sy + sh * k); }
    g.stroke();
    g.setLineDash([]);
    g.strokeStyle = 'rgba(134,255,106,0.32)';
    g.beginPath(); g.moveTo(X(r.scanAz), sy); g.lineTo(X(r.scanAz), sy + sh); g.stroke();

    // Ground / moving / maritime returns
    for (const ret of ag.returns) {
      const px = X(ret.az), py = Y(ret.range);
      if (px < sx - 6 || px > sx + sw + 6 || py < sy - 6 || py > sy + sh + 6) continue;
      g.strokeStyle = g.fillStyle = ret.selected ? AMBER : ret.kind === 'sea' ? FRIEND : ret.kind === 'moving' ? HOSTILE : GREEN;
      g.lineWidth = ret.selected ? 2 : 1.25;
      if (ret.kind === 'moving') {
        g.beginPath(); g.moveTo(px, py - 4.5); g.lineTo(px + 4.5, py + 3.5); g.lineTo(px - 4.5, py + 3.5); g.closePath(); g.fill();
        this.vector(px, py, ret.course - p.own.heading, ret.speed * 18, 4);
      } else if (ret.kind === 'sea') {
        g.beginPath(); g.moveTo(px, py - 5); g.lineTo(px + 5, py); g.lineTo(px, py + 5); g.lineTo(px - 5, py); g.closePath(); g.stroke();
        if (ret.speed > 1) this.vector(px, py, ret.course - p.own.heading, ret.speed * 18, 5);
      } else {
        g.fillRect(px - 3, py - 3, 6, 6);
      }
      if (ret.selected) {
        g.strokeStyle = AMBER;
        g.strokeRect(px - 7, py - 7, 14, 14);
      }
    }
    // HTS passive SAM emitter overlay on A/G FCR
    for (const hts of p.htsEmitters ?? []) {
      if (hts.range > ag.scale * 1.02) continue;
      const hx = X(hts.az), hy = Y(hts.range);
      if (hx < sx - 10 || hx > sx + sw + 10) continue;
      this.htsSymbol(hts, hx, hy);
    }
    g.restore();
    g.strokeStyle = GREEN_DIM;
    g.strokeRect(sx + 0.5, sy + 0.5, sw - 1, sh - 1);

    // Left range scale labels
    this.font(10, 600); g.fillStyle = GREEN; g.textAlign = 'right';
    g.fillText(this.rangeNumber(ag.scale, units), sx - 4, sy + 9);
    g.fillText(this.rangeNumber(ag.scale / 2, units), sx - 4, sy + sh / 2 + 4);
    g.textAlign = 'left';
    g.fillText(`${actionKey('agRadarMode')} MODE · ${actionKey('bombMode')} CCIP/CCRP`, x + 8, y + S - 9, S - 16);
  }

  /** Passive SAM emitter symbol from the F-16C AN/ASQ-213 HTS pod (HARM Attack Display). */
  private htsSymbol(hts: HtsEmitter, x: number, y: number): void {
    const g = this.g;
    const col = hts.level === 'launch' ? RED : AMBER;
    g.save();
    g.strokeStyle = g.fillStyle = col;
    g.lineWidth = hts.selected ? 2 : 1.2;
    g.setLineDash([2, 2]);
    g.beginPath(); g.arc(x, y, 10, 0, Math.PI * 2); g.stroke();
    g.setLineDash([]);
    g.beginPath(); g.moveTo(x, y - 6); g.lineTo(x + 6, y); g.lineTo(x, y + 6); g.lineTo(x - 6, y); g.closePath(); g.stroke();
    this.font(8.5, 800); g.textAlign = 'center';
    g.fillText(hts.code, x, y - 12);
    g.restore();
  }

  /** Launch zone: Rmin–Rmax line, the no-escape band thick, the target's range caret and closure. */
  private dlzScale(z: NonNullable<TacticalPicture['dlz']>, x: number, sy: number, sh: number, scale: number, units: HudUnits): void {
    const g = this.g;
    const Y = (r: number) => sy + sh - Math.min(r / scale, 1) * sh;
    g.strokeStyle = GREEN;
    g.lineWidth = 1;
    g.beginPath();
    g.moveTo(x + 4, Y(z.rMin)); g.lineTo(x + 4, Y(z.rMax));
    g.moveTo(x, Y(z.rMax)); g.lineTo(x + 9, Y(z.rMax));
    g.moveTo(x, Y(z.rMin)); g.lineTo(x + 9, Y(z.rMin));
    g.stroke();
    g.lineWidth = 4;
    g.beginPath(); g.moveTo(x + 4, Y(z.rMin)); g.lineTo(x + 4, Y(z.rNe)); g.stroke();
    g.lineWidth = 1;
    if (z.rMax > scale) { g.fillStyle = GREEN; g.beginPath(); g.moveTo(x + 4, sy - 4); g.lineTo(x, sy + 2); g.lineTo(x + 8, sy + 2); g.closePath(); g.fill(); }
    const ty = Y(z.range), inside = z.range <= z.rMax && z.range >= z.rMin;
    g.fillStyle = z.range <= z.rNe && z.range >= z.rMin ? RED : inside ? AMBER : GREEN;
    g.beginPath(); g.moveTo(x + 10, ty); g.lineTo(x + 17, ty - 4); g.lineTo(x + 17, ty + 4); g.closePath(); g.fill();
    this.font(9, 600);
    g.textAlign = 'left';
    g.fillText(this.speed(z.closure, units, false), x + 2, Math.min(sy + sh + 14, ty + 15));
  }

  // ------------------------------------------------------------------ situation page

  private sa(p: TacticalPicture, x: number, y: number, S: number, units: HudUnits): void {
    const g = this.g;
    this.labels = [[x + S / 2 + 4 - 8, y + S * 0.64 - 9, x + S / 2 + 8, y + S * 0.64 + 9]];
    this.panel(x, y, S, S);
    // its own range: the smallest standard scale that holds every track, teammate, missile and ranged threat
    const far = Math.max(0, ...p.tracks.map((t) => t.range), ...p.friends.map((f) => f.range), ...p.missiles.filter((m) => m.positionKnown).map((m) => m.range), ...p.threats.filter((t) => Number.isFinite(t.range)).map((t) => t.range), ...(p.landmarks ?? []).map((point) => Math.hypot(point.dn, point.de) + (point.radius ?? 0)));
    const scale = [10000, 20000, 40000, 80000, 160000, 320000].find((sc) => far * 1.15 <= sc) ?? 320000;
    const cx = x + S / 2, cy = y + S * 0.64, R = S * 0.56;
    const k = R / scale;
    const ch = Math.cos(p.own.heading), sh = Math.sin(p.own.heading);
    const P = (dn: number, de: number): [number, number] => [cx + (-dn * sh + de * ch) * k, cy - (dn * ch + de * sh) * k];
    // header
    this.font(11, 700);
    g.textAlign = 'left';
    g.fillStyle = GREEN;
    g.fillText('SA', x + 8, y + 15);
    this.font(10.5, 600);
    g.fillText(this.rangeNumber(scale, units), x + 30, y + 15);
    g.textAlign = 'right';
    g.fillStyle = p.datalink.name ? (p.datalink.members ? GREEN : GREEN_DIM) : GREEN_DIM;
    g.fillText(p.datalink.name ? `${p.datalink.name} · ${p.datalink.members} MBR` : 'NO DATALINK', x + S - 8, y + 15);
    g.save();
    g.beginPath();
    g.rect(x + 2, y + 22, S - 4, S - 40);
    g.clip();
    // range rings and compass ticks every 30°, north marked
    g.strokeStyle = GREEN_FAINT;
    g.setLineDash([2, 4]);
    g.beginPath(); g.arc(cx, cy, R / 2, 0, Math.PI * 2); g.stroke();
    g.setLineDash([]);
    g.strokeStyle = GREEN_DIM;
    g.beginPath(); g.arc(cx, cy, R, 0, Math.PI * 2);
    for (let b = 0; b < 360; b += 30) {
      const a = b * DEG - p.own.heading;
      g.moveTo(cx + Math.sin(a) * R, cy - Math.cos(a) * R);
      g.lineTo(cx + Math.sin(a) * (R - (b % 90 === 0 ? 8 : 4)), cy - Math.cos(a) * (R - (b % 90 === 0 ? 8 : 4)));
    }
    g.stroke();
    this.font(10, 700);
    g.textAlign = 'center';
    g.fillStyle = GREEN;
    const na = -p.own.heading;
    g.fillText('N', cx + Math.sin(na) * (R - 16), cy - Math.cos(na) * (R - 16) + 4);
    this.font(9, 600);
    g.fillStyle = GREEN_DIM;
    g.fillText(this.rangeNumber(scale / 2, units), cx + R / 2 * 0.71 + 12, cy - R / 2 * 0.71);
    // radar coverage: the search volume and the scan
    const r = p.radar;
    if (r && r.on && r.source === 'radar') {
      g.fillStyle = r.spotlightBox ? 'rgba(106,208,255,0.22)' : 'rgba(134,255,106,0.06)';
      g.beginPath(); g.moveTo(cx, cy); g.arc(cx, cy, R, -Math.PI / 2 + r.scanLo, -Math.PI / 2 + r.scanHi); g.closePath(); g.fill();
      if (r.spotlightBox) {
        g.strokeStyle = FRIEND;
        g.beginPath();
        for (const a of [r.scanLo, r.scanHi]) { g.moveTo(cx, cy); g.lineTo(cx + Math.sin(a) * R, cy - Math.cos(a) * R); }
        g.stroke();
      }
      g.strokeStyle = GREEN_FAINT;
      g.beginPath();
      for (const a of [-r.az, r.az]) { g.moveTo(cx, cy); g.lineTo(cx + Math.sin(a) * R, cy - Math.cos(a) * R); }
      g.stroke();
      if (r.mode !== 'STT') {
        g.strokeStyle = r.spotlightBox ? 'rgba(106,208,255,0.7)' : 'rgba(134,255,106,0.3)';
        g.beginPath(); g.moveTo(cx, cy); g.lineTo(cx + Math.sin(r.scanAz) * R, cy - Math.cos(r.scanAz) * R); g.stroke();
      }
    }
    for (const point of p.landmarks ?? []) {
      const [px, py] = P(point.dn, point.de);
      g.strokeStyle = g.fillStyle = point.kind === 'base' ? FRIEND : point.destroyed ? GREEN_DIM : AMBER;
      g.lineWidth = point.selected ? 2 : 1;
      if (point.kind === 'mission' && point.radius) {
        g.setLineDash([5, 5]); g.beginPath();
        if (point.boundary) {
          const dn = Math.cos(point.heading ?? 0) * point.radius, de = Math.sin(point.heading ?? 0) * point.radius;
          g.moveTo(...P(point.dn - dn, point.de - de)); g.lineTo(...P(point.dn + dn, point.de + de));
        } else g.arc(px, py, point.radius * k, 0, Math.PI * 2);
        g.stroke(); g.setLineDash([]);
      }
      g.strokeRect(px - 5, py - 5, 10, 10);
      if (point.destroyed) { g.beginPath(); g.moveTo(px - 5, py - 5); g.lineTo(px + 5, py + 5); g.stroke(); }
      this.font(9, 600); this.label(point.name, px + 8, py + 4, 'left'); g.lineWidth = 1;
    }
    // incoming missiles: plotted where ranged, a bearing spoke where only heard
    for (const t of p.threats) {
      g.strokeStyle = g.fillStyle = RED;
      g.globalAlpha = t.stale ? 0.35 : 1;
      g.setLineDash(t.stale ? [2, 3] : []);
      if (Number.isFinite(t.range)) {
        const [px, py] = P(t.dn, t.de);
        this.chevron(px, py, Math.atan2(cx - px, -(cy - py)));
        this.font(9, 700);
        g.textAlign = 'left';
        g.fillText(`${t.kind === 'radar' ? 'M' : t.source === 'visual' ? 'V' : 'MSL'}${t.stale ? ' ?' : ''}`, px + 6, py - 4);
      } else {
        g.setLineDash([4, 4]);
        g.beginPath(); g.moveTo(cx, cy); g.lineTo(cx + Math.sin(t.az) * R, cy - Math.cos(t.az) * R); g.stroke();
        g.setLineDash([]);
      }
      g.setLineDash([]); g.globalAlpha = 1;
    }
    // own missiles with a line to their target estimate
    for (const m of p.missiles) {
      if (!m.positionKnown) continue;
      const [px, py] = P(m.dn, m.de);
      const t = p.tracks.find((tt) => tt.id === m.targetId);
      if (t) {
        const [tx, ty] = P(t.dn, t.de);
        g.strokeStyle = 'rgba(242,247,242,0.35)';
        g.setLineDash([2, 3]);
        g.beginPath(); g.moveTo(px, py); g.lineTo(tx, ty); g.stroke();
        g.setLineDash([]);
      }
      this.missileSymbol(px, py);
    }
    // teammates (their reported positions)
    for (const f of p.friends) {
      const [px, py] = P(f.dn, f.de);
      g.strokeStyle = g.fillStyle = FRIEND;
      g.lineWidth = 1.5;
      g.beginPath(); g.arc(px, py, 5, 0, Math.PI * 2); g.stroke();
      this.vector(px, py, f.course - p.own.heading, f.speed, 5);
      g.lineWidth = 1;
      this.font(9, 600);
      this.label(`${f.name.replace(/^Wingman /, 'W')} ${this.altitudeShort(f.alt, units)}`, px + 7, py + 12, 'left');
    }
    // tracks (own sensors and datalink); a teammate already shown by its datalink position is not repeated
    const mates = new Set(p.friends.map((f) => f.id));
    const tracks = [...p.tracks].filter((t) => t.hostile || !mates.has(t.id)).sort((a, b) => Number(b.locked || b.selected) - Number(a.locked || a.selected));
    for (const t of tracks) {
      const [px, py] = P(t.dn, t.de);
      this.trackSymbol(t, px, py, t.course - p.own.heading, true, units, false);
    }
    // F-16C HTS / HAD passive SAM emitter triangulations on SA page
    for (const hts of p.htsEmitters ?? []) {
      const [hx, hy] = P(hts.dn, hts.de);
      this.htsSymbol(hts, hx, hy);
    }
    // ownship
    g.strokeStyle = GREEN;
    g.lineWidth = 1.5;
    g.beginPath();
    g.moveTo(cx, cy - 7); g.lineTo(cx, cy + 7);
    g.moveTo(cx - 7, cy - 1); g.lineTo(cx + 7, cy - 1);
    g.moveTo(cx - 3, cy + 6); g.lineTo(cx + 3, cy + 6);
    g.stroke();
    g.lineWidth = 1;
    g.restore();
    // footer: heading, the counts of what the page holds
    this.font(10.5, 600);
    g.textAlign = 'left';
    g.fillStyle = GREEN;
    g.fillText(`HDG ${String(Math.round(((p.own.heading / DEG) % 360 + 360) % 360)).padStart(3, '0')}`, x + 8, y + S - 9);
    const own = p.tracks.filter((t) => !t.datalink).length, dl = p.tracks.filter((t) => t.datalink).length;
    g.textAlign = 'right';
    g.fillText(`TRK ${own}  DL ${dl}  MSL ${p.missiles.length}`, x + S - 8, y + S - 9);
    if (p.threats.length) {
      g.textAlign = 'center';
      g.fillStyle = RED;
      g.fillText(`MSL WARN ${p.threats.length}`, x + S / 2, y + S - 22);
    }
  }

  // ------------------------------------------------------------------ symbols

  /** velocity vector from (x, y): screen angle rel (0 = up), length by speed */
  private vector(x: number, y: number, rel: number, speed: number, from: number): void {
    const g = this.g;
    const len = from + Math.min(speed / 600, 1.4) * 16;
    g.beginPath();
    g.moveTo(x + Math.sin(rel) * from, y - Math.cos(rel) * from);
    g.lineTo(x + Math.sin(rel) * len, y - Math.cos(rel) * len);
    g.stroke();
  }

  private trackSymbol(t: TacTrack, x: number, y: number, rel: number, trackFiles: boolean, units: HudUnits, bscope: boolean): void {
    const g = this.g;
    const color = t.affiliation === 'unknown' ? AMBER : t.hostile ? HOSTILE : FRIEND;
    g.strokeStyle = g.fillStyle = color;
    g.globalAlpha = Math.max(0.3, t.coasting ? 0.55 * t.quality : t.quality);
    g.setLineDash(t.coasting ? [2, 2] : []);
    g.lineWidth = 1.5;
    const filed = trackFiles || t.locked || t.selected || t.datalink || !bscope;
    if (t.datalink) {
      // half-dome: a datalink track
      g.beginPath(); g.arc(x, y + 2, 5.5, Math.PI, 0); g.closePath(); g.stroke();
      this.vector(x, y, rel, t.speed, 4);
    } else if (t.locked) {
      g.beginPath(); g.moveTo(x, y - 9); g.lineTo(x + 9, y); g.lineTo(x, y + 9); g.lineTo(x - 9, y); g.closePath(); g.stroke();
      g.beginPath(); g.arc(x, y, 3.5, 0, Math.PI * 2); g.fill();
      this.vector(x, y, rel, t.speed, 9);
    } else if (!t.radar && t.irst) {
      g.beginPath(); g.moveTo(x, y - 5); g.lineTo(x + 5, y + 4); g.lineTo(x - 5, y + 4); g.closePath(); g.stroke();
      if (filed) this.vector(x, y, rel, t.speed, 5);
    } else if (filed) {
      g.beginPath(); g.moveTo(x, y - 5.5); g.lineTo(x + 5, y + 3.5); g.lineTo(x - 5, y + 3.5); g.closePath(); g.fill();
      this.vector(x, y, rel, t.speed, 5);
    } else {
      g.fillRect(x - 4, y - 2, 8, 4); // search brick
    }
    if (t.selected && !t.locked) { g.beginPath(); g.arc(x, y, 9.5, 0, Math.PI * 2); g.stroke(); }
    g.setLineDash([]);
    g.lineWidth = 1;
    if (filed) {
      this.font(9, 600);
      const focus = t.locked || t.selected;
      if (t.affiliation === 'unknown') this.label('?', x - 10, y - 7, 'right', focus);
      const nctrShort = t.nctr?.typeCode ?? (t.nctr?.category ? NCTR_SHORT[t.nctr.category] : null);
      if (nctrShort) {
        g.fillStyle = t.nctr?.typeCode ? FRIEND : AMBER;
        this.label(nctrShort, x, y - 11, 'center', focus);
        g.fillStyle = color;
      }
      this.label(this.altitudeShort(t.alt, units), x, y + 18, 'center', focus);
      if (t.tof) { g.fillStyle = WHITE; this.label(t.tof, x + 10, y - 7, 'left', focus); }
    }
    g.globalAlpha = 1;
  }

  private missileSymbol(x: number, y: number): void {
    const g = this.g;
    g.strokeStyle = WHITE;
    g.lineWidth = 1.5;
    g.beginPath(); g.moveTo(x - 3.5, y - 3.5); g.lineTo(x + 3.5, y + 3.5); g.moveTo(x + 3.5, y - 3.5); g.lineTo(x - 3.5, y + 3.5); g.stroke();
    g.lineWidth = 1;
  }

  /** an incoming missile: a chevron pointing along `dir` (screen angle, 0 = up) */
  private chevron(x: number, y: number, dir: number): void {
    const g = this.g;
    const c = Math.cos(dir), s = Math.sin(dir);
    const pt = (fx: number, fy: number): [number, number] => [x + fx * c - fy * s, y + fx * s + fy * c];
    g.lineWidth = 2;
    g.beginPath();
    g.moveTo(...pt(-5, 3)); g.lineTo(...pt(0, -5)); g.lineTo(...pt(5, 3));
    g.stroke();
    g.lineWidth = 1;
  }

  // ------------------------------------------------------------------ radar warning receiver

  private rwr(w: RwrPicture, cx: number, cy: number, R: number, list: 'left' | 'above' | 'none'): void {
    if (w.style === 'ru-classic') {
      this.rwrSpo15(w, cx, cy, R, list);
      return;
    }
    const g = this.g;
    g.fillStyle = BG;
    g.beginPath(); g.arc(cx, cy, R + 6, 0, Math.PI * 2); g.fill();
    // bands by lethality, outside in: search, track (dashed boundary), missile guidance (dashed), missiles on us
    // (faint inner circle); 30° ticks
    g.strokeStyle = GREEN_DIM;
    g.lineWidth = 1;
    g.beginPath(); g.arc(cx, cy, R, 0, Math.PI * 2); g.stroke();
    g.setLineDash([3, 4]);
    g.beginPath(); g.arc(cx, cy, R * 0.74, 0, Math.PI * 2); g.stroke();
    g.beginPath(); g.arc(cx, cy, R * 0.51, 0, Math.PI * 2); g.stroke();
    g.setLineDash([]);
    g.strokeStyle = 'rgba(134,255,106,0.3)';
    g.beginPath(); g.arc(cx, cy, R * 0.28, 0, Math.PI * 2); g.stroke();
    g.strokeStyle = GREEN_DIM;
    g.beginPath();
    for (let b = 0; b < 360; b += 30) {
      const a = b * DEG, len = b % 90 === 0 ? 9 : 5;
      g.moveTo(cx + Math.sin(a) * R, cy - Math.cos(a) * R);
      g.lineTo(cx + Math.sin(a) * (R + len * (b % 90 === 0 ? 0.6 : 0.6)), cy - Math.cos(a) * (R + len * 0.6));
    }
    g.stroke();
    // ownship
    g.strokeStyle = GREEN;
    g.beginPath(); g.moveTo(cx, cy - 6); g.lineTo(cx, cy + 6); g.moveTo(cx - 6, cy - 1); g.lineTo(cx + 6, cy - 1); g.moveTo(cx - 2.5, cy + 5); g.lineTo(cx + 2.5, cy + 5); g.stroke();
    // title
    this.font(10, 700);
    g.textAlign = 'center';
    g.fillStyle = GREEN;
    g.fillText(w.name, cx, cy - R - 12);
    // emitters by lethality; the most lethal gets the diamond
    const rank = { launch: 3, track: 2, jammer: 1, search: 0 } as const;
    const emitters = [...w.emitters].sort((a, b) => rank[b.level] - rank[a.level]);
    const ringOf = (lvl: RwrEmitter['level']) => (lvl === 'launch' ? 0.4 : lvl === 'track' ? 0.62 : 0.87);
    // symbol separation: emitters on the same ring closer than ~30 px are spread apart along it (displayed bearing
    // only; the threat list keeps the true one)
    const shown = new Map<RwrEmitter, number>();
    for (const ring of [0.4, 0.62, 0.87]) {
      const on = emitters.filter((e) => ringOf(e.level) === ring).sort((a, b) => a.az - b.az);
      const gap = 30 / (R * ring);
      const az = on.map((e) => e.az);
      for (let pass = 0; pass < 6; pass++)
        for (let k = 1; k < az.length; k++) {
          const d = az[k] - az[k - 1];
          if (d < gap) { az[k - 1] -= (gap - d) / 2; az[k] += (gap - d) / 2; }
        }
      on.forEach((e, k) => shown.set(e, az[k]));
    }
    emitters.forEach((e, i) => {
      const rr = ringOf(e.level), daz = shown.get(e) ?? e.az;
      const x = cx + Math.sin(daz) * R * rr, y = cy - Math.cos(daz) * R * rr;
      const color = e.level === 'launch' ? RED : e.level === 'track' ? AMBER : e.level === 'jammer' ? AMBER : GREEN;
      if (e.level === 'jammer') {
        // a jamming strobe along the bearing
        g.strokeStyle = AMBER;
        g.setLineDash([2, 3]);
        g.beginPath(); g.moveTo(cx + Math.sin(e.az) * 10, cy - Math.cos(e.az) * 10); g.lineTo(cx + Math.sin(e.az) * R, cy - Math.cos(e.az) * R); g.stroke();
        g.setLineDash([]);
      }
      // a new emitter and a launch flash (bright / dim, never gone)
      const bright = !e.stale && !(e.isNew && !this.blink(2)) && !(e.level === 'launch' && !this.blink(3));
      g.strokeStyle = g.fillStyle = color;
      g.lineWidth = 1.5;
      this.font(12, 800);
      g.textAlign = 'center';
      g.globalAlpha = bright ? 1 : 0.4;
      g.fillText(e.code, x, y + 4.5);
      // airborne "hat"
      g.beginPath(); g.moveTo(x - 7, y - 7); g.lineTo(x, y - 12); g.lineTo(x + 7, y - 7); g.stroke();
      if (e.level === 'track' || e.level === 'launch') { g.beginPath(); g.arc(x, y, 12.5, 0, Math.PI * 2); g.stroke(); }
      g.globalAlpha = 1;
      if (i === 0 && e.level !== 'search') { g.beginPath(); g.moveTo(x, y - 17); g.lineTo(x + 17, y); g.lineTo(x, y + 17); g.lineTo(x - 17, y); g.closePath(); g.stroke(); }
      g.lineWidth = 1;
    });
    // Laser Warning Receiver (LWR) strobe & DIRCM active badge (positioned cleanly below the SRCH/TRK/LNCH/MSL lamp bar)
    const allRowsForBadge = warningRows(w);
    const hasOverflow = list !== 'none' && allRowsForBadge.length > 6;
    const badgeX = hasOverflow ? cx - R : cx;
    const badgeAlign: CanvasTextAlign = hasOverflow ? 'left' : 'center';
    if (w.lwr) {
      g.strokeStyle = g.fillStyle = RED;
      g.lineWidth = 1.5;
      g.setLineDash([4, 2]);
      g.beginPath();
      g.moveTo(cx + Math.sin(w.lwr.az) * 10, cy - Math.cos(w.lwr.az) * 10);
      g.lineTo(cx + Math.sin(w.lwr.az) * R, cy - Math.cos(w.lwr.az) * R);
      g.stroke();
      g.setLineDash([]);
      this.font(9.5, 800);
      g.textAlign = badgeAlign;
      if (this.blink(4)) g.fillText('LWR', badgeX, cy + R + 41);
      g.lineWidth = 1;
    } else if (w.dircm) {
      this.font(9.5, 800);
      g.fillStyle = GREEN;
      g.textAlign = badgeAlign;
      g.fillText('DIRCM', badgeX, cy + R + 41);
    }
    // missiles: an active radar seeker on us (M, inner ring, spread apart like the emitters), a MAWS plume detection
    // (chevron on the rim)
    const radarMissiles = w.missiles.filter((m) => m.kind === 'radar').sort((a, b) => a.az - b.az);
    const mAz = radarMissiles.map((m) => m.az), mGap = 26 / (R * 0.17);
    for (let pass = 0; pass < 6; pass++) for (let k = 1; k < mAz.length; k++) { const d = mAz[k] - mAz[k - 1]; if (d < mGap) { mAz[k - 1] -= (mGap - d) / 2; mAz[k] += (mGap - d) / 2; } }
    for (const m of w.missiles) {
      g.strokeStyle = g.fillStyle = RED;
      g.globalAlpha = m.stale ? 0.35 : 1;
      if (m.kind === 'radar') {
        const az = mAz[radarMissiles.indexOf(m)];
        const x = cx + Math.sin(az) * R * 0.17, y = cy - Math.cos(az) * R * 0.17;
        g.globalAlpha = this.blink(3) ? 1 : 0.4;
        this.font(13, 800);
        g.textAlign = 'center';
        g.fillText('M', x, y + 5);
        g.lineWidth = 1.5;
        g.beginPath(); g.arc(x, y, 11, 0, Math.PI * 2); g.stroke();
        g.lineWidth = 1;
        g.globalAlpha = 1;
      } else {
        const a = m.az, x = cx + Math.sin(a) * (R + 2), y = cy - Math.cos(a) * (R + 2);
        this.chevron(x, y, a + Math.PI);
      }
      g.globalAlpha = 1;
    }
    // status lamps
    const lamps: [string, boolean, string][] = [
      ['SRCH', w.emitters.some((e) => e.level === 'search' && !e.stale), GREEN],
      ['TRK', w.emitters.some((e) => e.level === 'track' && !e.stale), AMBER],
      ['LNCH', (w.emitters.some((e) => e.level === 'launch' && !e.stale) || w.missiles.some((m) => m.kind === 'radar' && !m.stale)) && this.blink(2), RED],
      ['MSL', w.missiles.some((m) => m.kind === 'unknown' && !m.stale) && this.blink(2), RED],
    ];
    const lw = 38, gap = 5, total = lamps.length * lw + (lamps.length - 1) * gap;
    let lx = cx - total / 2;
    const ly = cy + R + 14;
    this.font(9.5, 700);
    g.textAlign = 'center';
    for (const [label, lit, color] of lamps) {
      g.strokeStyle = lit ? color : GREEN_FAINT;
      g.strokeRect(lx + 0.5, ly + 0.5, lw - 1, 15);
      if (lit) { g.fillStyle = color; g.globalAlpha = 0.25; g.fillRect(lx + 1, ly + 1, lw - 2, 14); g.globalAlpha = 1; }
      g.fillStyle = lit ? color : GREEN_FAINT;
      g.fillText(label, lx + lw / 2, ly + 11.5);
      lx += lw + gap;
    }
    // threat list, left of the scope: code, level, relative bearing
    const allRows = warningRows(w), rows = allRows.slice(0, 6);
    this.font(10.5, 700);
    g.textAlign = 'right';
    if (list !== 'none') rows.forEach((row, i) => {
      const deg = Math.round(row.az / DEG);
      g.fillStyle = row.color;
      const text = `${row.code.padEnd(2)} ${row.level.padEnd(4)} ${deg >= 0 ? 'R' : 'L'}${String(Math.abs(deg)).padStart(3, '0')}`;
      if (list === 'left') g.fillText(text, cx - R - 14, cy - R + 14 + i * 14);
      else g.fillText(text, cx + R, cy - R - 28 - (rows.length - 1 - i) * 14);
    });
    if (list !== 'none' && allRows.length > rows.length) { g.fillStyle = AMBER; g.fillText(`+${allRows.length - rows.length} OTHER CONTACTS`, cx + R, cy + R + 42); }
  }

  /**
   * Soviet / Russian Su-27 SPO-15LM "Beryoza" RWR:
   * semicircular azimuth sector lamps (±10°/±30°/±50°/±90°/rear), concentric signal-strength LED arc,
   * emitter-type lamps (П/З/Х/Н/F/С), and lock (ЗАХВАТ) / launch (ПУСК) warning lamps.
   */
  private rwrSpo15(w: RwrPicture, cx: number, cy: number, R: number, list: 'left' | 'above' | 'none'): void {
    const g = this.g;
    g.save();
    g.fillStyle = 'rgba(10,12,11,0.82)';
    g.beginPath(); g.arc(cx, cy, R + 6, 0, Math.PI * 2); g.fill();
    g.strokeStyle = 'rgba(255,180,64,0.45)';
    g.lineWidth = 1.5;
    g.beginPath(); g.arc(cx, cy, R + 4, 0, Math.PI * 2); g.stroke();
    this.font(9.5, 700); g.textAlign = 'center'; g.fillStyle = AMBER;
    g.fillText('SPO-15 BERYOZA', cx, cy - R - 12);

    const rank = { launch: 3, track: 2, jammer: 1, search: 0 } as const;
    const emitters = [...w.emitters].filter((e) => !e.stale).sort((a, b) => rank[b.level] - rank[a.level]);
    const primary = emitters[0] ?? null;

    // Semicircular azimuth sector LEDs (10°, 30°, 50°, 90°, rear L/R)
    const sectors: readonly [number, number][] = [
      [-10, 0], [10, 0], [-30, 0], [30, 0], [-50, 0], [50, 0], [-90, 0], [90, 0], [-145, 1], [145, 1],
    ];
    for (const [deg, isRear] of sectors) {
      const a = deg * DEG;
      const litPrimary = !!primary && Math.abs(Math.atan2(Math.sin(primary.az - a), Math.cos(primary.az - a))) <= (isRear ? 38 : 14) * DEG;
      const litAny = emitters.some((e) => Math.abs(Math.atan2(Math.sin(e.az - a), Math.cos(e.az - a))) <= (isRear ? 38 : 14) * DEG);
      const sx = cx + Math.sin(a) * R * 0.78;
      const sy = cy - Math.cos(a) * R * 0.78;
      g.fillStyle = litPrimary ? (primary.level === 'launch' ? RED : AMBER) : litAny ? GREEN : 'rgba(90,110,92,0.22)';
      g.beginPath(); g.arc(sx, sy, litPrimary ? 5.2 : 3.8, 0, Math.PI * 2); g.fill();
    }

    // Concentric signal-strength LED ring (12 bars, filled proportionally to primary threat power/range)
    const strength = !primary
      ? 0
      : primary.level === 'launch'
        ? 12
        : primary.level === 'track'
          ? Math.max(7, Math.min(11, Math.round(12 - (primary.estRange_m ?? 40000) / 14000)))
          : Math.max(2, Math.min(8, Math.round(10 - (primary.estRange_m ?? 80000) / 20000)));
    for (let i = 0; i < 12; i++) {
      const a = (-115 + (i / 11) * 230) * DEG;
      const lx = cx + Math.sin(a) * R * 0.48;
      const ly = cy - Math.cos(a) * R * 0.48;
      const lit = i < strength;
      g.fillStyle = lit ? (i >= 9 ? RED : AMBER) : 'rgba(95,105,85,0.22)';
      g.fillRect(lx - 2.2, ly - 2.2, 4.4, 4.4);
    }

    // Center ownship silhouette + Lock (ring) & Launch (red center) lamps
    const locked = emitters.some((e) => e.level === 'track' || e.level === 'launch');
    const launching = (emitters.some((e) => e.level === 'launch') || w.missiles.some((m) => !m.stale)) && this.blink(3);
    g.strokeStyle = launching ? RED : locked ? AMBER : GREEN;
    g.lineWidth = 1.5;
    g.beginPath();
    g.moveTo(cx, cy - 8); g.lineTo(cx, cy + 8);
    g.moveTo(cx - 8, cy); g.lineTo(cx + 8, cy);
    g.moveTo(cx - 3.5, cy + 6.5); g.lineTo(cx + 3.5, cy + 6.5);
    g.stroke();
    if (locked) {
      g.strokeStyle = launching ? RED : AMBER;
      g.beginPath(); g.arc(cx, cy, 13, 0, Math.PI * 2); g.stroke();
    }

    // Bottom threat-class lamps: П (Fighter/AI), З (Long SAM), Х (Med SAM), Н (Short SAM), F (AWACS), С (EW)
    const primaryCode = primary?.code ?? '';
    const cat = primary?.category;
    const isSam = cat === 'sam';
    const isAir = cat === 'air';
    const isAwacs = cat === 'awacs';
    const isEw = cat === 'ew';
    const classes: [string, boolean][] = [
      ['П', isAir || (!cat && /^(15|16|18|22|35|20|27|57|AI|AA)$/.test(primaryCode))],
      ['З', (isSam && /^(10|20|21|P|PA|S4|S3|AE|55)$/.test(primaryCode)) || (!cat && /^(10|21|P|PA|S4|S3|AE|55)$/.test(primaryCode))],
      ['Х', (isSam || !cat) && /^(11|17|6|3)$/.test(primaryCode)],
      ['Н', (isSam && /^(15|22|SH|SA|9K)$/.test(primaryCode)) || (!cat && /^(SH|SA|9K)$/.test(primaryCode))],
      ['F', isAwacs || /^(E-?3|KJ-?500|KJ|A-?50|A5|AW)$/.test(primaryCode)],
      ['С', isEw || /^(EW|NB|VH)$/.test(primaryCode)],
    ];
    const lw = 19, gap = 3, total = classes.length * lw + (classes.length - 1) * gap;
    let lx = cx - total / 2;
    const ly = cy + R + 12;
    this.font(9.5, 800); g.textAlign = 'center';
    for (const [sym, lit] of classes) {
      g.strokeStyle = lit ? AMBER : 'rgba(134,255,106,0.22)';
      g.strokeRect(lx + 0.5, ly + 0.5, lw - 1, 15);
      g.fillStyle = lit ? AMBER : 'rgba(134,255,106,0.28)';
      g.fillText(sym, lx + lw / 2, ly + 11.5);
      lx += lw + gap;
    }
    // Launch/Lock Russian status caption
    if (launching || locked) {
      this.font(9.5, 800);
      g.fillStyle = launching ? RED : AMBER;
      g.fillText(launching ? 'ПУСК · LAUNCH' : 'ЗАХВАТ · LOCK', cx, ly + 28);
    }

    // Keep standard threat list beside/above when requested so pilots still see exact codes/bearings
    const allRows = warningRows(w), rows = allRows.slice(0, 6);
    this.font(10.5, 700);
    g.textAlign = 'right';
    if (list !== 'none') rows.forEach((row, i) => {
      const deg = Math.round(row.az / DEG);
      g.fillStyle = row.color;
      const text = `${row.code.padEnd(2)} ${row.level.padEnd(4)} ${deg >= 0 ? 'R' : 'L'}${String(Math.abs(deg)).padStart(3, '0')}`;
      if (list === 'left') g.fillText(text, cx - R - 14, cy - R + 14 + i * 14);
      else g.fillText(text, cx + R, cy - R - 28 - (rows.length - 1 - i) * 14);
    });
    if (list !== 'none' && allRows.length > rows.length) { g.fillStyle = AMBER; g.fillText(`+${allRows.length - rows.length} OTHER CONTACTS`, cx + R, cy + R + 42); }
    g.restore();
  }

  /** Velocity search intentionally has no range axis, DLZ, target position or missile intercept timer. */
  private velocitySearch(p: TacticalPicture, x: number, y: number, S: number, units: HudUnits): void {
    const g = this.g, r = p.radar!;
    this.panel(x, y, S, S); this.font(11, 700); g.fillStyle = GREEN; g.textAlign = 'left';
    g.fillText(`VS · ${r.bars}B · ${r.on ? 'SEARCH' : 'OFF'}`, x + 8, y + 16);
    this.font(9); g.fillStyle = AMBER; g.fillText('BEARING / CLOSURE · RANGE UNKNOWN', x + 8, y + 32);
    const sx = x + 42, sy = y + 48, sw = S - 58, sh = S - 80;
    const X = (az: number) => sx + sw / 2 + az / Math.max(r.az, 0.1) * sw / 2;
    const Y = (v: number) => sy + sh / 2 - Math.max(-1200, Math.min(1200, v)) / 1200 * sh / 2;
    g.strokeStyle = GREEN_DIM; g.strokeRect(sx, sy, sw, sh);
    for (const speed of [-1000, 0, 1000]) {
      g.beginPath(); g.moveTo(sx, Y(speed)); g.lineTo(sx + sw, Y(speed)); g.stroke();
      g.fillStyle = GREEN; g.textAlign = 'right'; g.fillText(this.speed(speed, units), sx - 3, Y(speed) + 3);
    }
    g.save(); g.beginPath(); g.rect(sx, sy, sw, sh); g.clip();
    for (const b of p.bearings.filter((b) => b.kind === 'velocity' && b.closure !== null)) {
      const bx = X(b.az), by = Y(b.closure!);
      g.strokeStyle = g.fillStyle = b.identity.affiliation === 'friendly' ? FRIEND : b.identity.affiliation === 'hostile' ? HOSTILE : AMBER;
      g.fillRect(bx - 3, by - 2, 6, 4);
      if (b.selected) { g.beginPath(); g.arc(bx, by, 9, 0, 2 * Math.PI); g.stroke(); }
      g.textAlign = 'left'; g.fillText(`TN${b.targetId}`, bx + 7, by + 3);
    }
    g.restore(); this.font(9); g.textAlign = 'left'; g.fillStyle = GREEN;
    g.fillText(`${actionKey('targetNext')} select · ${actionKey('lock')} acquire position`, x + 8, y + S - 11);
  }

  // ------------------------------------------------------------------ units

  private rangeNumber(m: number, units: HudUnits, decimals = 0): string {
    return units === 'metric' ? (m / 1000).toFixed(decimals) : (m / 1852).toFixed(decimals);
  }

  private speed(ms: number, units: HudUnits, label = true): string {
    const v = units === 'metric' ? Math.round(ms * 3.6) : Math.round(ms * 1.94384);
    return `${v >= 0 ? '+' : ''}${v}${label ? (units === 'metric' ? '' : '') : ''}`;
  }

  private altitude(m: number, units: HudUnits): string {
    return units === 'metric' ? `${(m / 1000).toFixed(1)}km` : `${Math.round(m * 3.28084 / 1000)}kft`;
  }

  /** altitude in km with one decimal (metric) or thousands of feet (imperial), no unit */
  private altitudeShort(m: number, units: HudUnits): string {
    return units === 'metric' ? (m / 1000).toFixed(1) : String(Math.round(m * 3.28084 / 1000));
  }
}
