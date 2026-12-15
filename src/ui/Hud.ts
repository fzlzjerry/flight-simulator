/**
 * HUD overlay (Canvas 2D): pitch ladder, speed/Mach tape, altitude/VS tape, heading tape, G and AoA,
 * throttle/AB, fuel, aim circle (mouse aim direction), nose cross (actual nose), flight-path marker,
 * status flags. Units: metric (km/h, m, m/s) or imperial (kt, ft, ft/min).
 *
 * Layout (CSS px around the screen centre): speed tape left and altitude tape right at ±TAPE_X, each with
 * its value box on the tape's outboard side; the unit label above and the secondary readouts below the
 * tape's extent, so nothing shares a column with the tape scale.
 */
import * as THREE from 'three';
import type { Aircraft } from '../sim/Aircraft';
import { KMH, KT, FT, NM, LBM, RAD, DEG, smoothstep } from '../sim/units';
import type { NavigationStatus } from '../world/navigation';
import type { FlightCourse } from '../sim/FlightCourse';
import type { Landing } from '../sim/FlightTelemetry';
import { courseDebrief, courseHud } from './CourseHud';
import { localizeCanvas, tr } from '../i18n';
import type { IlsReading } from '../world/ils';
import { nedToThree } from '../render/frames';
import { Vec3 } from '../sim/math/vec3';
import { Quat } from '../sim/math/quat';
import type { AcmBoxSpec, SpotlightBoxSpec } from '../sim/combat/Sensors';
import type { Contact } from '../app/BattleView';
import { actionKey, actionKeys } from '../input/bindings';
import { TacticalDisplays, compactDisplaySizes, resolveAvionicsStyle, type AvionicsStyle, type RwrPicture, type TacticalPicture } from './TacticalDisplays';
import type { ThreatContact } from '../sim/combat/Defense';
import type { fuelStatus } from '../sim/FuelStatus';
import type { MissileCameraHud } from '../render/camera/MissileCamera';
import type { GroundServiceSnapshot } from '../sim/service/GroundService';
import type { HitCue } from '../sim/feedback/HitFeedback';
import type { RadioCall } from '../control/WingmanRadio';
import type { HudAperture } from '../render/aircraft/CockpitShell';
import { stallWarningState } from '../sim/stallWarning';

export type HudUnits = 'metric' | 'imperial';

export interface GroundPicture {
  active: boolean; bombCount: number; bombName: string; kills: number;
  /** the selected store's guidance state: UNGUIDED, GPS · IN RANGE 18 km, LASER ON, RADAR SILENT, LOCK… */
  weaponStatus?: string;
  bombMode?: 'ccip' | 'ccrp';
  harmMode?: 'too' | 'pb' | 'sp';
  incomingFire?: boolean;
  targets: { id: number; name: string; direction: Vec3; range: number; destroyed: boolean; health: number; selected: boolean; affiliation?: 'friendly' | 'unknown' }[];
  selected: GroundPicture['targets'][number] | null;
  impact: { direction: Vec3; time_s: number } | null;
  ccrp?: { targetDir: Vec3; ttr_s: number; tof_s: number; azError_rad: number; inAutoWindow: boolean; armed: boolean; loftCue_deg: number } | null;
  lar?: { rMin_m: number; rMax_m: number; range_m: number; inLar: boolean } | null;
  gunImpact?: { direction: Vec3; time_s: number } | null;
  home: { direction: Vec3; range: number; bearing: number };
  service: GroundServiceSnapshot;
}

export interface HudFrame {
  ac: Aircraft;
  navigation?: NavigationStatus | null;
  flightTest?: { canRetry: boolean };
  course?: FlightCourse | null;
  courseRecord?: boolean;
  courseLanding?: Landing | null;
  courseMarker?: THREE.Vector3 | null;
  camera: THREE.PerspectiveCamera;
  /** aircraft attitude (body → NED); falls back to ac.obs Euler angles when omitted */
  quat?: Quat | null;
  /** directions (NED unit vectors) */
  nose: Vec3;
  velocity: Vec3;
  aim: Vec3 | null;
  mode: 'MOUSE AIM' | 'FULL REAL';
  view: string;
  hudAperture?: HudAperture | null;
  lipY?: number | null;
  stallWarning?: boolean;
  highContrast?: boolean;
  unifiedHud?: boolean;
  hmdsOnly?: boolean;
  declutterMfd?: boolean;
  deck?: { height_m: number; forward_ms: number; right_ms: number } | null;
  fps: number;
  paused: boolean;
  timeScale?: number;
  limiterOn: boolean;
  parkingBrake: boolean;
  stickX: number;
  stickY: number;
  showStick: boolean;
  gMax: number;
  /** prominent message (crash) */
  message: string;
  /** small neutral hint (mouse capture) */
  hint: string;
  /** coaching line (STOVL, post-stall manoeuvres), above the hint, and its opacity (it is shown briefly) */
  coach: string;
  coachAlpha: number;
  /** other aircraft the player's sensors hold: boxed where they are, an arrow on a circle when off screen */
  contacts: readonly Contact[];
  /** the radar and situation pages (bottom left) and the radar warning receiver (bottom right) */
  radar: TacticalPicture | null;
  rwr: RwrPicture | null;
  combat?: CombatPicture | null;
  missile?: MissileCameraHud | null;
  /** gear down in the air: ILS deviations (null without a localizer) and the approach-α bracket (NED directions) */
  landing?: { ils: IlsReading | null; bracketTop: Vec3; bracketBottom: Vec3 } | null;
  /** the player has ejected: the jet's instruments are gone, the pilot's height and descent shown instead */
  ejected?: { altitude_m: number; descent_ms: number; open: boolean; landed: boolean } | null;
  fuel?: ReturnType<typeof fuelStatus>;
  notice?: string;
  ground?: GroundPicture | null;
  wingmen?: number;
  padlock?: string;
  hit?: HitCue | null;
  battleTime?: number;
  radio?: RadioCall | null;
  missionCue?: { name: string; range: number; bearing: number; affiliation?: 'friendly' | 'unknown' } | null;
  refuel?: RefuelPicture | null;
}

/** air-to-air refuelling: where the tanker is, the refuelling point and its state, and the move to the contact position */
export interface RefuelPicture {
  direction: Vec3; range: number;
  /** BOOM, DROGUE L or DROGUE R */
  point: string;
  /** e.g. 'PRE-CONTACT', 'CONTACT · 820 kg/min · +640 kg', 'LIMITS DISCONNECT' */
  status: string;
  contact: boolean;
  busy?: boolean;
  /** within 60 m: the director cue, e.g. 'UP 2.1 · FWD 4.3 · RIGHT 0.5 m · CLOSURE 0.6 m/s' */
  director: string;
}

export interface CombatPicture {
  masterArm?: 'arm' | 'safe';
  masterMode?: 'nav' | 'aa' | 'ag' | 'df';
  name: string; count: number; guidance: string; status: string; ready: boolean; target: string;
  flight: string; incoming: number; kills: number; notice: string;
  seekerState: 'off' | 'preparing' | 'search' | 'track' | 'locked';
  seekerProgress: number; seekerDir: Vec3 | null; seekerFov: number;
  range: number; rMin?: number; rMax: number; rNe: number; closure?: number; marginal: boolean;
  flares: number; chaff: number;
  cue: string; offAxis: number;
  /** the helmet sight: fitted and switched on, fitted and off, or not fitted */
  hmd: 'on' | 'off' | 'none';
  hmdDir: Vec3 | null; hmdLimit: number; hmdWithinLimit: boolean;
  gunRounds: number | null; gunFiring: boolean; gunLead: Vec3 | null;
  countermeasureMode: string; countermeasureProgram: string;
  defense: string; warningSource: string;
  defenseAdvice: string;
  launchMode: string; weaponWarning: string;
  primaryThreat: ThreatContact | null;
  warnings: readonly ThreatContact[];
  scenario: { title: string; goal: string; state: string; progress: string } | null;
}


const GREEN = '#86ff6a';
const HOSTILE = '#ff6a5a';
const FRIEND = '#6ad0ff';
const AMBER = '#ffcf4a';
const RED = '#ff5a4a';
const FONT = 'ui-monospace, "SF Mono", Menlo, monospace';
/** horizontal offset of the speed / altitude tapes from the screen centre (CSS px) */
const TAPE_X = 280;
/** half height of the tapes (CSS px) and spacing of their major marks */
const TAPE_H = 140;
const TAPE_PX = 36;
const RUNWAY_SERVICE_DISPLAY_RANGE = 2000;

function fuelTime(seconds: number | null): string {
  if (seconds === null || !Number.isFinite(seconds)) return '—';
  const s = Math.max(0, Math.floor(seconds));
  return s >= 3600 ? `${(s / 3600).toFixed(1)}h` : `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

export class Hud {
  readonly canvas: HTMLCanvasElement;
  private readonly g: CanvasRenderingContext2D;
  units: HudUnits = 'metric';
  private dpr = 1;
  private readonly v = new THREE.Vector3();
  private readonly d = new Vec3();
  private readonly qInv = new THREE.Quaternion();
  private readonly qScratch = new Quat();
  private readonly acmScratch = new Vec3();
  private readonly displays: TacticalDisplays;
  private highContrast = false;
  private hudInk = GREEN;
  private avionicsStyle: AvionicsStyle = 'us';

  constructor(parent: HTMLElement) {
    this.canvas = document.createElement('canvas');
    this.canvas.className = 'hud';
    parent.appendChild(this.canvas);
    this.g = this.canvas.getContext('2d')!;
    localizeCanvas(this.g);
    const g = this.g, fill = g.fillText.bind(g);
    g.fillText = (text, x, y, maxWidth) => {
      if (this.highContrast) {
        g.save();
        g.lineWidth = 3.5; g.lineJoin = 'round'; g.strokeStyle = '#080b08';
        g.strokeText(text, x, y, maxWidth);
        g.restore();
      }
      fill(text, x, y, maxWidth);
    };
    this.displays = new TacticalDisplays(this.g);
    this.resize();
    window.addEventListener('resize', () => this.resize());
  }

  resize(): void {
    this.dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.canvas.width = Math.floor(window.innerWidth * this.dpr);
    this.canvas.height = Math.floor(window.innerHeight * this.dpr);
  }
  cycleTacticalPage(): void { this.displays.cyclePage(); }

  /** Screen position (CSS px) of a world direction, or null if behind the camera. */
  private project(dir: Vec3, cam: THREE.PerspectiveCamera): [number, number] | null {
    // camera space first (three looks along −z): with the reversed depth buffer a point behind the camera projects
    // to a depth just below 0, inside [−1, 1], and would be drawn mirrored through the screen centre
    nedToThree(dir.x, dir.y, dir.z, this.v).multiplyScalar(1e4).applyMatrix4(cam.matrixWorldInverse);
    if (!(this.v.z < 0)) return null;
    this.v.applyMatrix4(cam.projectionMatrix);
    if (!Number.isFinite(this.v.x) || !Number.isFinite(this.v.y)) return null;
    return [((this.v.x + 1) / 2) * window.innerWidth, ((1 - this.v.y) / 2) * window.innerHeight];
  }

  private font(size: number, weight = 600): void {
    this.g.font = `${weight} ${size}px ${FONT}`;
  }

  draw(f: HudFrame): void {
    const g = this.g;
    const W = window.innerWidth,
      H = window.innerHeight;
    g.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    g.clearRect(0, 0, W, H);
    this.highContrast = !!f.highContrast;
    this.avionicsStyle = resolveAvionicsStyle(f.ac.data.id, !!f.unifiedHud);
    this.hudInk = this.avionicsStyle === 'f35'
      ? '#6ef7c8'
      : this.avionicsStyle === 'cn'
        ? '#64ffb8'
        : this.avionicsStyle === 'ru-classic'
          ? '#5eff7a'
          : this.avionicsStyle === 'ru-modern'
            ? '#72ffa8'
            : GREEN;
    g.lineWidth = 1.5;
    g.lineCap = 'round';
    this.font(14);
    g.textBaseline = 'middle';
    g.shadowColor = 'rgba(0,0,0,0.55)';
    g.shadowBlur = 3;
    if (f.course?.finished) {
      courseDebrief(g, f.course, !!f.courseRecord, W, H, f.courseLanding ?? null, this.units === 'metric');
      g.shadowBlur = 0;
      return;
    }
    if (f.missile) { this.missileView(f, W, H); g.shadowBlur = 0; return; }
    if (f.ejected) { this.ejectedView(f, W, H); g.shadowBlur = 0; return; }
    const o = f.ac.obs;
    const cx = W / 2,
      cy = H / 2;
    const met = this.units === 'metric';
    // Keep room for the instrument labels above and below each tape before the glareshield lip.
    const cockpit = f.view === 'cockpit';
    const lip = f.lipY != null && Number.isFinite(f.lipY) ? f.lipY : cy + cy * Math.tan(13 * DEG) / Math.tan(f.camera.getEffectiveFOV() * DEG / 2);
    const lipY = Math.max(0, Math.min(H, lip));
    const { S: compactS, R: compactR } = compactDisplaySizes(W, H);
    const leftDeckEdge = f.declutterMfd ? 125 : compactS + 86;
    const rightDeckEdge = f.declutterMfd ? 125 : Math.max(compactR * 2 + 96, 220);
    const clearTapeX = Math.min(cx - leftDeckEdge, cx - rightDeckEdge);
    const tapeX = cockpit
      ? Math.max(120, Math.min(TAPE_X, clearTapeX >= 145 ? clearTapeX : Math.min(190, cx - 125)))
      : Math.max(30, Math.min(TAPE_X, cx - 125));
    const mfdOverlap = cockpit && !f.declutterMfd && H >= 520 && (cx - tapeX - 68 < 16 + compactS || cx + tapeX + 68 > W - 28 - compactR * 2);
    const panelTop = lipY < 100 ? lipY : 0;
    const mfdTop = mfdOverlap ? H - Math.max(compactS + 32, compactR * 2 + 72) : H;
    const panelBottom = Math.min(lipY < 100 ? H : lipY, mfdTop);
    const tapeH = cockpit ? Math.max(24, Math.min(100, (panelBottom - panelTop - 216) / 2)) : TAPE_H;
    const minTapeY = panelBottom - panelTop >= 300 ? panelTop + tapeH + 124 : panelTop + tapeH + 28;
    const tapeY = cockpit ? Math.min(panelBottom - tapeH - 42, Math.max(Math.min(cy, panelBottom - tapeH - 42), minTapeY)) : cy;
    if (cockpit) {
      g.save();
      g.beginPath();
      if (f.hudAperture === undefined) g.rect(0, 0, W, lipY);
      else if (f.hudAperture?.every(([x, y]) => Number.isFinite(x) && Number.isFinite(y))) {
        const [start, ...rest] = f.hudAperture;
        g.moveTo(...start);
        for (const point of rest) g.lineTo(...point);
        g.closePath();
      }
      g.clip();
    }

    this.ladder(f, cx, cy, H);
    if (this.avionicsStyle === 'ru-classic' || this.avionicsStyle === 'ru-modern') {
      this.russianBankArc(cx, cy, Math.min(tapeH, 105), o.roll);
    } else if (this.avionicsStyle === 'cn') {
      this.chineseDiffractionFrame(cx, cy, Math.min(tapeX - 30, 210), Math.min(tapeH + 22, 130));
    }
    if (f.landing) this.approach(f, cx, cy);

    // ---- markers ----
    const nose = this.project(f.nose, f.camera);
    if (nose) this.cross(nose[0], nose[1], 12, this.hudInk);
    const fpm = this.project(f.velocity, f.camera);
    if (fpm && o.V > 5) {
      // limited to the field between the tapes, as a real HUD limits it to its glass: in a hard turn the lagging chase
      // view put it on the readouts below the speed tape. Held at the edge, it is crossed out
      const dx = fpm[0] - cx,
        dy = fpm[1] - cy;
      const k = Math.max(Math.abs(dx) / Math.max(16, tapeX - 40), Math.abs(dy) / (tapeH + 10), 1);
      this.fpm(cx + dx / k, cy + dy / k, this.hudInk, k > 1);
    }
    if (cockpit) g.restore();
    this.contacts(f, cx, cy, W, H);
    const acmBox = !f.ground?.active && f.radar?.radar?.on && f.radar.radar.source === 'radar' ? f.radar.radar.acmBox ?? null : null;
    if (acmBox) this.drawAcmBox(f, acmBox, W, H, met, !!f.radar?.radar?.nctrOn);
    const spotlightBox = !f.ground?.active && !acmBox && f.radar?.radar?.on && f.radar.radar.source === 'radar' ? f.radar.radar.spotlightBox ?? null : null;
    if (spotlightBox) this.drawSpotlightBox(f, spotlightBox, W, H);
    if (f.aim) {
      const a = this.project(f.aim, f.camera);
      if (a) this.circle(a[0], a[1], 14, '#ffffff');
    }
    const seeker = f.ground?.active ? null : f.combat;
    // helmet sight: a small box where the pilot looks. In Mouse Aim it sits on the aim circle until the head is turned
    // (free look), so it is drawn only once it leaves it; past the helmet's limit it turns amber
    const hmdBoxActive = acmBox?.kind === 'hmd';
    if (seeker?.hmdDir && (hmdBoxActive || !(f.aim && f.aim.dot(seeker.hmdDir) > Math.cos(1.5 * DEG)))) {
      const point = this.project(seeker.hmdDir, f.camera);
      if (point) {
        const colour = seeker.hmdWithinLimit ? (this.avionicsStyle === 'f35' ? this.hudInk : '#ffffff') : AMBER;
        if (!hmdBoxActive) {
          g.strokeStyle = colour; g.strokeRect(point[0] - 10, point[1] - 10, 20, 20);
          this.font(10); g.fillStyle = colour; g.textAlign = 'center';
          // above the box: a contact under the sight has its own labels below
          if (!seeker.hmdWithinLimit) g.fillText(`LIMIT ${seeker.hmdLimit.toFixed(0)}°`, point[0], point[1] - 15);
          else if (seeker.offAxis >= 10) g.fillText(`${seeker.offAxis.toFixed(0)}°`, point[0], point[1] - 15);
        }
        // Full-sphere HMD / F-35 HMDS off-boresight flight data (avoids tape regex prefixes)
        if (seeker.offAxis >= 12 || this.avionicsStyle === 'f35') {
          const hmdSpd = Math.round(met ? o.cas / KMH : o.cas / KT);
          const hmdAlt = Math.round(met ? o.alt : o.alt / FT);
          const pad = hmdBoxActive ? 34 : 14;
          this.font(9.5, 600);
          g.fillStyle = colour;
          g.textAlign = 'right';
          g.fillText(`${hmdSpd}`, point[0] - pad, point[1] + 1);
          g.textAlign = 'left';
          g.fillText(`${hmdAlt}`, point[0] + pad, point[1] + 1);
          g.textAlign = 'center';
          g.fillText(`${o.nz.toFixed(1)}G`, point[0], point[1] + (hmdBoxActive ? 38 : 20));
        }
      }
    }
    if (seeker) this.drawCannonSight(f, seeker, nose, W, H);
    if (seeker && seeker.rMax > 0 && seeker.range > 0) {
      this.drawHudDlz(seeker, cx + tapeX - 42, tapeY, Math.min(tapeH * 0.78, 92), met);
    }
    if (seeker && seeker.ready && seeker.masterArm !== 'safe' && (this.avionicsStyle === 'ru-classic' || this.avionicsStyle === 'ru-modern')) {
      this.font(16, 800); g.textAlign = 'center'; g.fillStyle = this.hudInk;
      g.fillText('ПР', cx, cy + Math.min(tapeH, 100) + 18);
    }
    if (seeker?.seekerDir) {
      const p = this.project(seeker.seekerDir, f.camera);
      if (p) {
        const radius = Math.min(100, Math.max(18, H / 2 * Math.tan(seeker.seekerFov * DEG) / Math.tan(f.camera.fov * DEG / 2)));
        const colour = seeker.seekerState === 'locked' ? HOSTILE : seeker.seekerState === 'preparing' ? '#c8c8c8' : AMBER;
        g.setLineDash(seeker.seekerState === 'search' ? [5, 5] : []);
        this.circle(p[0], p[1], radius, colour); g.setLineDash([]);
        if (seeker.seekerState !== 'locked') {
          g.strokeStyle = colour; g.beginPath();
          g.arc(p[0], p[1], radius + 4, -Math.PI / 2, -Math.PI / 2 + 2 * Math.PI * seeker.seekerProgress); g.stroke();
        } else this.circle(p[0], p[1], radius - 5, colour);
      }
    }
    if (f.showStick) {
      g.strokeStyle = 'rgba(255,255,255,0.35)';
      g.beginPath();
      g.arc(cx, cy, 90, 0, Math.PI * 2);
      g.stroke();
      this.circle(cx + f.stickX * 90, cy + f.stickY * 90, 6, '#ffffff');
    }

    // ---- speed (left) ----
    if (cockpit) { g.save(); g.globalAlpha *= smoothstep(0.35, 0.49, lipY / H); }
    const xs = cx - tapeX;
    const spd = met ? o.cas / KMH : o.cas / KT;
    this.tape(xs, tapeY, spd, met ? 50 : 20, -1, tapeH, 0);
    this.valueBox(xs, tapeY, `${Math.round(spd)}`, -1);
    g.fillStyle = this.hudInk;
    g.textAlign = 'right';
    this.font(11);
    g.fillText(met ? 'IAS km/h' : 'IAS kt', xs, tapeY - tapeH - 14);
    this.font(14);
    const secondarySpeed = o.onGround
      ? `${o.refVn || o.refVe ? 'DECK' : 'GS'} ${Math.round(o.surfaceSpeed / (met ? KMH : KT))}`
      : `M ${o.mach.toFixed(2)}`;
    g.fillText(secondarySpeed, xs, tapeY + tapeH + 16);
    g.fillText(`TAS ${Math.round(met ? o.tas / KMH : o.tas / KT)}`, xs, tapeY + tapeH + 34);

    // ---- altitude (right) ----
    const xa = cx + tapeX;
    const alt = met ? o.alt : o.alt / FT;
    this.tape(xa, tapeY, alt, met ? 100 : 500, 1, tapeH, 0);
    this.valueBox(xa, tapeY, `${Math.round(alt)}`, 1);
    g.fillStyle = this.hudInk;
    g.textAlign = 'left';
    this.font(11);
    g.fillText(met ? 'ALT m' : 'ALT ft', xa, tapeY - tapeH - 14);
    this.font(14);
    const vs = met ? o.vs : (o.vs / FT) * 60;
    g.fillText(`VS ${vs >= 0 ? '+' : ''}${Math.round(vs)}${met ? ' m/s' : ' fpm'}`, xa, tapeY + tapeH + 16);
    g.fillText(`AGL ${Math.round(met ? o.agl : o.agl / FT)}`, xa, tapeY + tapeH + 34);

    // ---- heading (top) ----
    this.headingTape(cx, 46, o.heading * RAD);

    // ---- G / AoA (left, below the speed readouts; above the tape label in the cockpit or when compact MFDs would collide) ----
    const topSafe = 50;
    const chaseMfdCollision =
      !cockpit &&
      !f.declutterMfd &&
      !f.flightTest &&
      cy + tapeH + 66 + 88 > H - Math.max(compactS + 32, compactR * 2 + 74) &&
      (xs - 130 < 16 + compactS || xa + 145 > W - 28 - compactR * 2);
    const yb = cockpit
      ? tapeY - tapeH >= topSafe + 108
        ? Math.max(topSafe, tapeY - tapeH - 124)
        : Math.max(topSafe, panelTop + 8)
      : chaseMfdCollision
        ? Math.max(topSafe, cy - tapeH - 122)
        : cy + tapeH + 66;
    const gCol = o.nz > f.ac.data.fcs.limits.nzMax + 0.05 || o.nz < f.ac.data.fcs.limits.nzMin - 0.05 ? RED : GREEN;
    g.textAlign = 'right';
    g.fillStyle = gCol;
    this.font(18);
    g.fillText(`G ${o.nz.toFixed(1)}`, xs, yb);
    this.font(13);
    g.fillStyle = GREEN;
    g.fillText(`max ${f.gMax.toFixed(1)}`, xs, yb + 20);
    // α and β need airflow: blank below 15 m/s (a hovering STOVL jet, a slow taxi)
    const taxi = o.onGround && o.surfaceSpeed < 40;
    const airData = o.V >= 15 && !taxi;
    const aoa = o.alpha * RAD;
    g.fillStyle = airData && aoa > f.ac.fcs.alphaLimit(o.mach, f.limiterOn) * RAD - 1 ? AMBER : GREEN;
    this.font(18);
    let angleText = airData ? `α ${aoa.toFixed(1)}°` : 'α —';
    if (taxi) {
      const steer = f.ac.gear.steeringAngle;
      const degrees = Math.round((steer ?? 0) * RAD);
      angleText = steer === null ? 'NWS —' : `NWS ${degrees > 0 ? '+' : ''}${degrees}°`;
    }
    g.fillText(angleText, xs, yb + 46);
    this.font(13);
    g.fillStyle = GREEN;
    const brakeL = Math.round(f.ac.gearCmd.brakeL * 100), brakeR = Math.round(f.ac.gearCmd.brakeR * 100);
    const brakeReadout = `BRK L ${brakeL}% R ${brakeR}%`;
    g.fillText(taxi ? brakeReadout : airData ? `β ${(o.beta * RAD).toFixed(1)}°` : 'β —', xs, yb + 66, Math.max(60, xs - 8));

    // ---- throttle / fuel (right, below the altitude readouts) ----
    const lever = f.ac.cmd.throttle;
    const th = f.ac.data.propulsion.throttle;
    const pct = Math.round((Math.min(lever, th.abDetent) / th.abDetent) * 100);
    const ab = lever > th.abDetent + 1e-6;
    const abPct = ab ? Math.round(((lever - th.abDetent) / (th.max - th.abDetent)) * 100) : 0;
    g.textAlign = 'left';
    g.fillStyle = ab ? AMBER : GREEN;
    this.font(18);
    g.fillText(ab ? `AB ${abPct}%` : `THR ${pct}%`, xa, yb);
    this.font(13);
    g.fillStyle = GREEN;
    g.fillText(`N ${Math.round(100 * f.ac.engines[0].spoolFraction)}%  T ${(o.thrust / 1000).toFixed(0)} kN`, xa, yb + 20);
    g.fillStyle = f.fuel?.level === 'empty' || f.fuel?.level === 'critical' ? RED : f.fuel?.level === 'bingo' ? AMBER : GREEN;
    this.font(14);
    g.fillText(`FUEL ${Math.round(met ? o.fuel : o.fuel / 0.45359237)} ${met ? 'kg' : 'lb'}`, xa, yb + 46);
    this.font(13);
    g.fillText(`${Math.round(o.fuelFraction * 100)}%${f.fuel ? ` · ${(f.fuel.totalFlowKgS * 60 / (met ? 1 : 0.45359237)).toFixed(0)} ${met ? 'kg' : 'lb'}/min` : ''}`, xa, yb + 66);
    if (f.fuel) {
      this.font(11);
      g.fillText(`ENDUR ≈${fuelTime(f.fuel.remainingSeconds)}`, xa, yb + 85);
    }

    // ---- status ----
    if (cockpit) g.restore();
    const flags: [string, string][] = [];
    flags.push([f.navigation?.active ? 'AUTOPILOT · MANUAL THROTTLE' : f.mode, this.hudInk]);
    if (f.combat?.masterArm === 'safe') flags.push(['MASTER ARM SAFE', AMBER]);
    if (f.hmdsOnly) flags.push(['HMDS · HELMET DISPLAY', this.hudInk]);
    const systems = f.ac.systems;
    if (systems.overG) flags.push(['AIRFRAME OVER G', RED]);
    if (systems.overspeed) flags.push(['OVERSPEED', RED]);
    if (systems.wear >= 0.01) flags.push([`${tr('AIRFRAME WEAR')} ${Math.round(systems.wear * 100)}%`, AMBER]);
    if (systems.overheat) flags.push(['ENGINE OVERHEAT', RED]);
    if (systems.compressorStall) flags.push(['COMPRESSOR STALL', RED]);
    if (systems.electricalLow) flags.push(['LOW ELECTRICAL POWER', AMBER]);
    if (systems.hydraulicLow) flags.push(['LOW HYDRAULIC PRESSURE', AMBER]);
    if (f.ac.wingIce.amount >= 0.05) flags.push([`${tr('WING ICE')} ${Math.round(f.ac.wingIce.amount * 100)}%`, AMBER]);
    if (f.fuel && f.fuel.level !== 'normal') flags.push([f.fuel.level === 'empty' ? 'FUEL EMPTY · FLAMEOUT' : f.fuel.level === 'critical' ? 'FUEL CRITICAL' : 'BINGO FUEL · RETURN TO BASE', f.fuel.level === 'bingo' ? AMBER : RED]);
    if (!f.limiterOn) flags.push(['AOA LIM OFF', AMBER]);
    const ls = f.ac.lift;
    if (ls && ls.conv > 0) {
      const sw = f.ac.data.propulsion.engines[ls.engineIndex].tvc?.pitchEffector;
      const noz = sw ? Math.round(f.ac.effPos[f.ac.effectorIds.indexOf(sw)] * RAD) : 0;
      flags.push(ls.conv >= 1 ? [`STOVL · NOZ ${noz}°`, GREEN] : [`STOVL ${Math.round(ls.conv * 100)}% · NOZ ${noz}°`, AMBER]);
      if (f.ac.fcs.status.hoverMode) flags.push([o.refVn || o.refVe ? 'HOVER · SHIP REL' : 'HOVER', GREEN]);
    }
    if (f.ac.cmd.gearDown || f.ac.gearPos > 0) flags.push([f.ac.gearPos >= 1 ? 'GEAR DN' : 'GEAR TRANS', f.ac.gearPos >= 1 ? GREEN : AMBER]);
    if (f.ac.cmd.flaps > 0) flags.push([`FLAPS ${Math.round(f.ac.cmd.flaps * 100)}%`, GREEN]);
    const extension = Math.round(f.ac.speedbrakePos * 100);
    if (f.ac.cmd.speedbrake > 0 || extension > 0) flags.push([extension === 100 ? 'SPD BRK' : `SPD BRK ${extension}%`, AMBER]);
    if (f.ac.stores.bays.some((b) => b.open > 0)) flags.push(['BAYS OPEN', AMBER]);
    if (f.ac.chute?.state === 'deployed') flags.push(['DRAG CHUTE', GREEN]);
    if (f.parkingBrake) flags.push(['PARK BRK', AMBER]);
    else if (brakeL || brakeR) flags.push([!taxi && brakeL !== brakeR ? brakeReadout : 'BRAKES', AMBER]);
    // α is meaningless while rolling slowly on the wheels, and no stall threatens a jet held up by its lift system (STOVL
    // hover law): no AoA/stall cautions there
    const alphaValid = airData && !(f.ac.wow > 0 && o.V < 40) && !f.ac.fcs.status.hoverMode;
    if (alphaValid && f.ac.fcs.status.alphaLimiting) flags.push(['AOA LIMIT', AMBER]);
    if (f.ac.fcs.status.gLimiting) flags.push(['G LIMIT', AMBER]);
    if (f.ac.fcs.cat3) flags.push(['CAT III', AMBER]);
    const storesG = f.ac.stores.limitG;
    if (Number.isFinite(storesG) && o.nz > storesG) flags.push([`OVER G · STORES ${storesG} G`, RED]);
    if (f.stallWarning ?? stallWarningState(f.ac).active) flags.push(['STALL', RED]);
    if (f.ac.damage.avionicsDegraded) {
      flags.push(['AVIONICS DEGRADED', AMBER]);
      if (f.ac.data.sensors?.radar) flags.push(['RADAR DAMAGED', AMBER]);
    }
    const fires = f.ac.damage.modules.filter((m) => m.fire > 0);
    if (fires.length) {
      flags.push(['AIRFRAME FIRE', RED]);
      for (const zone of fires) flags.push([`${zone.label.toUpperCase()} FIRE`, RED]);
    }
    if (f.radar?.radar?.on && f.radar.radar.spotlightBox) {
      flags.push([`SPOTLIGHT · +${Math.round((f.radar.radar.spotlightBox.rangeGain - 1) * 100)}% RNG`, FRIEND]);
    }
    if (f.radar?.radar?.on && f.radar.radar.nctrOn) {
      flags.push([f.radar.radar.nctrTier === 'full' ? 'NCTR · AESA HRR' : 'NCTR · JEM', FRIEND]);
    }
    if (f.paused) flags.push(['PAUSED', AMBER]);
    if (f.timeScale && f.timeScale > 1.01) flags.push([`TIME ${f.timeScale}×`, GREEN]);
    const showRwr = !f.declutterMfd || f.rwr?.missiles.length || f.rwr?.emitters.some((e) => e.level === 'track' || e.level === 'launch');
    let picture = f.radar;
    if (picture && f.ground?.active && !picture.groundObservation) {
      const marker = f.ground.selected;
      picture = { ...picture, groundObservation: { source: 'briefing', label: marker?.name ?? null, affiliation: marker?.affiliation } };
    }
    if (!f.flightTest) this.displays.draw(picture, showRwr ? f.rwr : null, W, H, this.units, !!f.declutterMfd);
    g.textAlign = 'center';
    this.font(14);
    const flagWidth = Math.min(620, W - 32);
    const columns = !cockpit && flags.length >= 5 ? Math.max(1, Math.min(3, Math.floor(flagWidth / 170))) : 1;
    const rows = Math.ceil(flags.length / columns);
    const hasCoach = !!(f.coach && f.coachAlpha > 0);
    const flagBottom = hasCoach ? H - 86 : H - 70;
    const flagTop = flagBottom - (rows - 1) * 19;
    const navHeight = f.navigation ? 21 : 0;
    const missionOffset = cockpit ? 0 : Math.max(0, H - 110 - flagTop + 18 + navHeight);
    const cockpitFlagTop = (f.combat?.incoming ? 136 : f.padlock ? 102 : 92) + navHeight;
    const topFlagsBottom = cockpit ? cockpitFlagTop + flags.length * 19 : 92;
    flags.forEach(([t, c], i) => {
      g.fillStyle = c;
      const row = Math.floor(i / columns), count = Math.min(columns, flags.length - row * columns);
      const x = cx + (i % columns - (count - 1) / 2) * flagWidth / columns;
      g.fillText(t, x, cockpit ? cockpitFlagTop + i * 19 : flagTop + row * 19, flagWidth / columns - 8);
    });
    if (f.navigation) {
      const n = f.navigation;
      const heading = String(Math.round(n.heading_deg) % 360).padStart(3, '0');
      const distance = `${(n.distance_m / (met ? 1000 : NM)).toFixed(1)} ${met ? 'km' : 'NM'}`;
      const reserve = n.reserve_kg === null ? '' : ` · ${tr('ARRIVAL FUEL')} ${Math.round(n.reserve_kg / (met ? 1 : LBM))} ${met ? 'kg' : 'lb'}`;
      const leg = n.arrived ? tr('ARRIVED') : `${heading}° · ${distance}`;
      g.fillStyle = n.lowReserve ? AMBER : FRIEND;
      this.font(13, 700);
      const route = tr(n.destination.name) + (n.next ? ` → ${tr(n.next.name)}` : '');
      g.fillText(`NAV · ${route} · ${leg}${reserve}`, cx, (cockpit ? cockpitFlagTop : flagTop) - navHeight, Math.min(flagWidth, W * 0.64));
    }
    if (f.message) {
      this.font(22, 700);
      g.fillStyle = RED;
      g.fillText(f.message, cx, cy - 150);
    }
    if (f.hint) {
      this.font(12, 500);
      const isSafe = f.hint.startsWith('MASTER ARM SAFE');
      if (f.flightTest && cockpit) {
        g.fillStyle = 'rgba(255,255,255,0.75)';
        g.textAlign = 'right';
        g.fillText(f.hint, W - 14, 43, W * 0.27);
        g.textAlign = 'center';
      } else {
        const maxW = Math.min(820, W - 36);
        this.textPill(f.hint, cx, H - 36, maxW, isSafe ? 'rgba(42,24,6,0.82)' : 'rgba(6,13,19,0.68)', isSafe ? 'rgba(255,207,74,0.45)' : 'rgba(255,255,255,0.12)');
        g.fillStyle = isSafe ? AMBER : 'rgba(232,237,242,0.88)';
        g.fillText(f.hint, cx, H - 36, maxW);
      }
    }
    if (f.coach && f.coachAlpha > 0) {
      this.font(14, 600);
      const maxW = Math.min(820, W - 36);
      g.globalAlpha = f.coachAlpha;
      this.textPill(f.coach, cx, H - 58, maxW, 'rgba(10,16,22,0.74)', 'rgba(255,207,74,0.32)');
      g.fillStyle = AMBER;
      g.fillText(f.coach, cx, H - 58, maxW);
      g.globalAlpha = 1;
    }
    this.font(14);
    g.textAlign = 'right';
    g.fillStyle = 'rgba(255,255,255,0.75)';
    g.fillText(`${f.fps.toFixed(0)} FPS  ${f.view.toUpperCase()}`, W - 14, 18);
    this.combatStatus(f, W, H, missionOffset, topFlagsBottom);
    this.groundStatus(f, W, H, missionOffset, topFlagsBottom);
    if (f.wingmen) { this.font(11); g.textAlign = 'left'; g.fillStyle = FRIEND; g.fillText(`${actionKey('wingmanMenu')} WINGMEN · ${f.wingmen} AVAILABLE`, 18, 235); }
    if (f.course) {
      courseHud(g, f.course, f.ac, f.camera, f.courseMarker ?? null, W, H, met);
    } else if (f.flightTest) {
      const seconds = Math.floor(f.battleTime ?? 0);
      const elapsed = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
      const width = Math.min(290, W * 0.27);
      g.textAlign = 'left'; g.fillStyle = GREEN; this.font(14, 700);
      g.fillText(`${tr('FLIGHT TEST')} · ${f.ac.data.id.toUpperCase()} · ${elapsed}`, 18, 22, width);
      this.font(12);
      g.fillStyle = '#e8edf2';
      g.fillText(`${actionKey('replay3d')}  ${tr('Flight review')}`, 18, 44, width);
      g.fillStyle = f.flightTest.canRetry ? FRIEND : '#becbd5';
      g.fillText(f.flightTest.canRetry ? `${actionKey('flightRetry')}  ${tr('Retry 10 s')}` : tr('Recording flight'), 18, 63, width);
      if (W >= 850) {
        g.fillStyle = '#e8edf2';
        g.fillText(`${actionKey('navAutopilot')}  ${tr('Autopilot')}  ·  ${actionKey('cockpitPage')}  MFD`, 18, 82, width);
      }
    } else {
      this.font(10); g.textAlign = 'left'; g.fillStyle = GREEN;
      g.fillText(`${actionKey('engagementPage')} AIR CONTACTS · HOLD ${actionKey('padlock')} TARGET VIEW`, 18, 253, Math.max(180, W / 2 - 35));
    }
    if (f.padlock) { g.textAlign = 'center'; g.fillStyle = f.padlock.includes('TN') ? FRIEND : AMBER; g.fillText(f.padlock, W / 2, 82, W * 0.6); }
    if (f.radio) {
      const top = H - compactS - 14;
      const maxWidth = Math.min(355, Math.max(220, W / 2 - 305));
      g.textAlign = 'left'; g.fillStyle = FRIEND; this.font(10);
      // translated whole, then wrapped: at spaces, or anywhere in a line without them (Chinese)
      const text = tr(`${f.radio.name}: ${f.radio.text}`), lines: string[] = [''];
      for (const piece of /\s/.test(text) ? text.split(/(?<=\s)/) : [...text]) {
        const current = lines.length - 1, next = lines[current] + piece;
        if (g.measureText(next).width > maxWidth && current === 0 && lines[current]) lines.push(piece.trimStart());
        else lines[current] = next;
      }
      lines.forEach((line, i) => g.fillText(line.trimEnd(), 18, top - 57 + i * 14, maxWidth));
    }
    if (f.refuel) this.refuelCue(f, f.refuel, W, H);
    if (f.deck && [f.deck.height_m, f.deck.forward_ms, f.deck.right_ms].every(Number.isFinite)) {
      const speed = (v: number) => `${v < 0 ? '−' : '+'}${Math.abs(met ? v : v / KT).toFixed(1)}`;
      const deckText = `DECK ${Math.round(met ? f.deck.height_m : f.deck.height_m / FT)} ${met ? 'm' : 'ft'} · FWD ${speed(f.deck.forward_ms)} · RIGHT ${speed(f.deck.right_ms)} ${met ? 'm/s' : 'kt'}`;
      const deckY = H * 0.62 + (f.refuel ? 38 : 0);
      g.textAlign = 'center'; this.font(12, 600);
      this.textPill(deckText, cx, deckY, W - 36, 'rgba(6,13,19,0.72)', 'rgba(106,208,255,0.32)');
      g.fillStyle = FRIEND;
      g.fillText(deckText, cx, deckY, W - 36);
    }
    if (f.missionCue) {
      const cue = f.missionCue;
      g.textAlign = 'center'; g.fillStyle = cue.affiliation === 'friendly' ? FRIEND : AMBER; this.font(10);
      g.fillText(`${cue.name}${cue.affiliation ? ` · ${cue.affiliation.toUpperCase()}` : ''} · ${Math.round(cue.bearing).toString().padStart(3, '0')}° · ${(cue.range / 1000).toFixed(1)} km · ${actionKey('tacticalPage')} MAP`, W / 2, H - 110 - missionOffset, Math.min(W - 48, 650));
    }
    this.impactFeedback(f, W, H);
    this.flightNotice(f, W, H, missionOffset);
    g.shadowBlur = 0;
  }

  /** the tanker boxed where it is, the refuelling state and the director cue under the flight-path marker */
  private refuelCue(f: HudFrame, r: RefuelPicture, W: number, H: number): void {
    const g = this.g, p = this.project(r.direction, f.camera);
    const busy = r.busy ?? r.status === 'BUSY';
    g.strokeStyle = g.fillStyle = r.contact && !busy ? GREEN : AMBER; g.lineWidth = 1.5; g.textAlign = 'center';
    if (p && r.range > 150) {
      g.strokeRect(p[0] - 14, p[1] - 9, 28, 18);
      this.font(10, 600); g.fillText(`TANKER ${r.range >= 1000 ? `${(r.range / 1000).toFixed(1)} km` : `${Math.round(r.range)} m`}`, p[0], p[1] - 14);
    }
    const statusText = `${r.point} · ${busy ? 'BUSY' : r.status}`;
    this.font(13, 700);
    this.textPill(statusText, W / 2, H * 0.62, W - 36, 'rgba(6,13,19,0.72)', r.contact && !busy ? 'rgba(134,255,106,0.35)' : 'rgba(255,207,74,0.35)');
    g.fillStyle = r.contact && !busy ? GREEN : AMBER;
    g.fillText(statusText, W / 2, H * 0.62);
    if (!busy && r.director) {
      this.font(12, 600);
      this.textPill(r.director, W / 2, H * 0.62 + 20, W - 36, 'rgba(6,13,19,0.72)', 'rgba(255,255,255,0.14)');
      g.fillStyle = r.contact ? GREEN : AMBER;
      g.fillText(r.director, W / 2, H * 0.62 + 20);
    }
  }

  /** Subtle dark frosted pill behind floating HUD text so alerts stay legible over bright clouds and ocean glare. */
  private textPill(text: string, cx: number, baselineY: number, maxW: number, fill = 'rgba(6,13,19,0.72)', stroke = 'rgba(255,255,255,0.12)'): void {
    const g = this.g;
    const measured = Math.min(maxW, g.measureText(text).width);
    const padX = 10, h = 20;
    const x = cx - measured / 2 - padX;
    const y = baselineY - 14;
    const w = measured + padX * 2;
    g.fillStyle = fill;
    g.fillRect(x, y, w, h);
    g.strokeStyle = stroke;
    g.lineWidth = 1;
    g.strokeRect(x + 0.5, y + 0.5, w - 1, h - 1);
  }

  private flightNotice(f: HudFrame, W: number, H: number, missionOffset = 0): void {
    if (!f.notice) return;
    const g = this.g;
    const maxW = Math.min(760, W - 36);
    const y = f.flightTest && f.view === 'cockpit' ? Math.max(145, H * 0.2) : H - 185 - missionOffset;
    this.font(13, 700); g.textAlign = 'center';
    this.textPill(f.notice, W / 2, y, maxW, 'rgba(10,16,22,0.78)', 'rgba(255,207,74,0.38)');
    g.fillStyle = AMBER;
    g.fillText(f.notice, W / 2, y, maxW);
  }

  private impactFeedback(f: HudFrame, W: number, H: number): void {
    const hit = f.hit;
    if (!hit) return;
    const g = this.g, age = Math.max(0, (f.battleTime ?? hit.time) - hit.time), opacity = Math.max(0, 1 - age / 2.5);
    g.save(); g.globalAlpha = opacity; g.fillStyle = RED;
    this.font(11, 700); g.textAlign = 'right';
    g.fillText(`${hit.side.toUpperCase()} AIRFRAME HIT`, W - 18, 290, Math.min(310, W / 2 - 30));
    this.font(10); g.fillStyle = AMBER;
    g.fillText(hit.labels.join(' · ').toUpperCase(), W - 18, 307, Math.min(310, W / 2 - 30));
    // This is a body-side impact cue, labelled as such; it does not point at an attacker.
    g.strokeStyle = `rgba(255,100,65,${0.45 * opacity})`; g.lineWidth = 5;
    g.beginPath();
    if (hit.side === 'left') { g.moveTo(4, H * 0.25); g.lineTo(4, H * 0.75); }
    else if (hit.side === 'right') { g.moveTo(W - 4, H * 0.25); g.lineTo(W - 4, H * 0.75); }
    else if (hit.side === 'front') { g.moveTo(W * 0.3, 4); g.lineTo(W * 0.7, 4); }
    else if (hit.side === 'rear') { g.moveTo(W * 0.3, H - 4); g.lineTo(W * 0.7, H - 4); }
    g.stroke(); g.restore();
  }

  private groundStatus(f: HudFrame, W: number, H: number, missionOffset: number, topFlagsBottom = 140): void {
    const picture = f.ground;
    if (!picture) return;
    const g = this.g;
    if (picture.incomingFire) {
      this.font(15, 700); g.fillStyle = AMBER; g.textAlign = 'center';
      g.fillText('GROUND FIRE · VISIBLE TRACERS', W / 2, f.combat?.incoming ? 219 : 105, W * 0.6);
    }
    if (picture.active) {
      for (const target of picture.targets) {
        const point = this.project(target.direction, f.camera);
        if (!point || point[0] < 28 || point[0] > W - 28 || point[1] < 70 || point[1] > H - 80) continue;
        const size = target.selected ? 13 : 8;
        g.strokeStyle = g.fillStyle = target.destroyed ? '#96a49b' : target.affiliation === 'friendly' ? FRIEND : AMBER;
        g.lineWidth = target.selected ? 2 : 1;
        if (target.affiliation === 'friendly') {
          g.beginPath();
          g.moveTo(point[0], point[1] - size); g.lineTo(point[0] + size, point[1]);
          g.lineTo(point[0], point[1] + size); g.lineTo(point[0] - size, point[1]);
          g.closePath(); g.stroke();
        } else {
          g.strokeRect(point[0] - size, point[1] - size, size * 2, size * 2);
        }
        if (target.destroyed) { g.beginPath(); g.moveTo(point[0] - size, point[1] - size); g.lineTo(point[0] + size, point[1] + size); g.stroke(); }
        this.font(10, 600); g.textAlign = 'center';
        if (target.selected) g.fillText(`${target.name}${target.affiliation ? ` · ${target.affiliation.toUpperCase()}` : ''} · ${(target.range / 1000).toFixed(1)} km${target.destroyed ? ' · DESTROYED' : ''}`, point[0], point[1] - size - 10);
      }
      if (picture.impact) {
        const point = this.project(picture.impact.direction, f.camera);
        if (point && point[0] > 24 && point[0] < W - 24 && point[1] > 70 && point[1] < H - 50) {
          this.circle(point[0], point[1], 15, this.hudInk); this.cross(point[0], point[1], 5, this.hudInk);
          this.font(10, 700); g.textAlign = 'center'; g.fillStyle = this.hudInk;
          g.fillText(`IMPACT ≈${picture.impact.time_s.toFixed(1)}s`, point[0], point[1] + 28);
        } else {
          this.font(11); g.textAlign = 'center'; g.fillStyle = AMBER;
          g.fillText('BOMB IMPACT CUE OUTSIDE VIEW', W / 2, H - 209 - missionOffset);
        }
      }
      // CCRP Azimuth Steering Line (ASL), descending release cue bar, countdown & loft cue
      if (picture.ccrp) {
        const ccrp = picture.ccrp;
        const tPt = this.project(ccrp.targetDir, f.camera);
        const aslX = tPt ? Math.max(80, Math.min(W - 80, tPt[0])) : Math.max(80, Math.min(W - 80, W / 2 + ccrp.azError_rad * 320));
        const topY = Math.max(86, H * 0.16), botY = Math.min(H - 120, H * 0.78);
        g.save();
        g.strokeStyle = ccrp.inAutoWindow ? HOSTILE : ccrp.armed ? AMBER : this.hudInk;
        g.lineWidth = 1.5;
        g.setLineDash([6, 5]);
        g.beginPath(); g.moveTo(aslX, topY); g.lineTo(aslX, botY); g.stroke();
        g.setLineDash([]);
        // Descending release cue horizontal tick approaching screen center as ttr_s → 0
        const frac = Math.max(0, Math.min(1, ccrp.ttr_s / 10));
        const cueY = H / 2 - frac * Math.min(130, H * 0.22);
        g.lineWidth = 2.5;
        g.beginPath(); g.moveTo(aslX - 18, cueY); g.lineTo(aslX + 18, cueY); g.stroke();
        this.font(11, 700); g.textAlign = 'center';
        g.fillStyle = ccrp.inAutoWindow ? HOSTILE : ccrp.armed ? AMBER : this.hudInk;
        const ccrpLabel = ccrp.inAutoWindow
          ? 'CCRP RELEASE'
          : `${ccrp.armed ? 'CCRP ARMED' : 'CCRP'} · TTR ${Math.max(0, ccrp.ttr_s).toFixed(1)}s`;
        g.fillText(ccrpLabel, aslX, topY - 12);
        if (ccrp.loftCue_deg > 0) {
          g.fillStyle = AMBER;
          g.fillText(`PULL UP · LOFT ${ccrp.loftCue_deg}°`, aslX, topY - 27);
        }
        g.restore();
      }
      // Guided air-to-ground Launch Acceptability Region (LAR) bar on inner-right HUD
      if (picture.lar && picture.lar.rMax_m > 0) {
        const lar = picture.lar;
        const lx = Math.min(W - 70, W / 2 + Math.min(TAPE_X, W / 2 - 125) - 42);
        const ly = H / 2, hh = 76;
        const scale = Math.max(lar.rMax_m * 1.25, lar.range_m * 1.05, 1000);
        const Y = (r: number) => ly + hh - Math.max(0, Math.min(1, r / scale)) * (hh * 2);
        g.save();
        g.strokeStyle = this.hudInk; g.lineWidth = 1.2;
        g.beginPath(); g.moveTo(lx, ly - hh); g.lineTo(lx, ly + hh); g.stroke();
        g.strokeStyle = lar.inLar ? this.hudInk : AMBER; g.lineWidth = 4;
        g.beginPath(); g.moveTo(lx, Y(lar.rMin_m)); g.lineTo(lx, Y(lar.rMax_m)); g.stroke();
        const ty = Y(lar.range_m);
        g.fillStyle = lar.inLar ? this.hudInk : RED;
        g.beginPath(); g.moveTo(lx - 4, ty); g.lineTo(lx - 11, ty - 4); g.lineTo(lx - 11, ty + 4); g.closePath(); g.fill();
        this.font(9.5, 700); g.textAlign = 'right';
        g.fillText(lar.inLar ? 'IN LAR' : 'OUT LAR', lx - 14, ty + 1);
        g.restore();
      }
      // A-G Gun CCIP strafing pipper
      if (picture.gunImpact) {
        const gp = this.project(picture.gunImpact.direction, f.camera);
        if (gp && gp[0] > 24 && gp[0] < W - 24 && gp[1] > 70 && gp[1] < H - 50) {
          this.circle(gp[0], gp[1], 7, FRIEND);
          this.cross(gp[0], gp[1], 3, FRIEND);
          this.font(9, 700); g.textAlign = 'center'; g.fillStyle = FRIEND;
          g.fillText('GUN', gp[0], gp[1] + 15);
        }
      }
    }
    // The airfield is a known map coordinate; this marker does not claim a radar detection.
    if (!f.flightTest && (picture.active || f.ac.wow > 0 || (f.fuel && f.fuel.level !== 'normal'))) {
      const home = picture.home, point = this.project(home.direction, f.camera);
      if (point && home.range > 500 && point[0] > 26 && point[0] < W - 26 && point[1] > 80 && point[1] < H - 120) {
        g.strokeStyle = FRIEND; g.lineWidth = 1.5;
        g.beginPath(); g.moveTo(point[0], point[1] - 8); g.lineTo(point[0] + 8, point[1]);
        g.lineTo(point[0], point[1] + 8); g.lineTo(point[0] - 8, point[1]); g.closePath(); g.stroke();
      }
      g.fillStyle = FRIEND; this.font(11); g.textAlign = 'center';
      g.fillText(`BASE ${(home.range / 1000).toFixed(1)} km · HDG ${String(Math.round(home.bearing)).padStart(3, '0')} · ${actionKey('tacticalPage')} MAP`, W / 2, picture.active && f.ac.wow === 0 ? 196 : H - 166 - missionOffset);
    }
    const service = picture.service;
    if (service.active || !f.flightTest && f.ac.wow > 0 && (service.availability.ready || picture.home.range < RUNWAY_SERVICE_DISPLAY_RANGE)) {
      const width = Math.min(520, W - 36), x = (W - width) / 2, y = Math.max(146, topFlagsBottom + 6);
      g.fillStyle = 'rgba(7,17,22,.85)'; g.fillRect(x, y, width, 67);
      this.font(13, 700); g.textAlign = 'center'; g.fillStyle = service.active ? AMBER : GREEN;
      g.fillText(service.active ? `GROUND SERVICE ${Math.round(service.progress * 100)}% · ${Math.ceil(service.remaining_s)}s${f.paused ? ' · PAUSED' : ''}` : `${actionKey('groundService')} GROUND SERVICE`, W / 2, y + 18, width - 16);
      this.font(11, 500); g.fillStyle = '#c4d1d7';
      g.fillText(service.active ? `${actionKey('groundService')} CANCEL · IDLE AND STAY STOPPED` : service.state === 'complete' || service.state === 'cancelled' ? service.message : service.availability.reason, W / 2, y + 40, width - 16);
      if (service.active) { g.fillStyle = 'rgba(134,255,106,.2)'; g.fillRect(x + 8, y + 58, width - 16, 3); g.fillStyle = GREEN; g.fillRect(x + 8, y + 58, (width - 16) * service.progress, 3); }
    }
  }

  /** Observer telemetry has its own layout: aircraft tapes would describe the wrong vehicle here. */
  /** Approach symbology: the ILS cross-pointers about the HUD centre (bars toward the course and the glide path) and the
   * approach-α bracket beside the flight-path marker. */
  private approach(f: HudFrame, cx: number, cy: number): void {
    const g = this.g, l = f.landing!, R = 90;
    const top = this.project(l.bracketTop, f.camera), bottom = this.project(l.bracketBottom, f.camera);
    if (top && bottom) {
      const x = top[0] - 26;
      g.strokeStyle = GREEN; g.beginPath();
      g.moveTo(x + 6, top[1]); g.lineTo(x, top[1]); g.lineTo(x, bottom[1]); g.lineTo(x + 6, bottom[1]);
      g.moveTo(x, (top[1] + bottom[1]) / 2); g.lineTo(x + 4, (top[1] + bottom[1]) / 2);
      g.stroke();
    }
    const ils = l.ils;
    if (!ils) return;
    g.strokeStyle = 'rgba(134,255,106,0.55)';
    for (const k of [-1, -0.5, 0.5, 1]) { g.beginPath(); g.arc(cx + k * R, cy + R + 22, 2, 0, Math.PI * 2); g.stroke(); g.beginPath(); g.arc(cx + R + 22, cy - k * R, 2, 0, Math.PI * 2); g.stroke(); }
    g.strokeStyle = GREEN; g.lineWidth = 2;
    const lx = cx + ils.loc * R;
    g.beginPath(); g.moveTo(lx, cy - R * 0.8); g.lineTo(lx, cy + R * 0.8); g.stroke();
    if (ils.gsValid) { const gy = cy - ils.gs * R; g.beginPath(); g.moveTo(cx - R * 0.8, gy); g.lineTo(cx + R * 0.8, gy); g.stroke(); }
    g.lineWidth = 1.5;
    this.font(12); g.fillStyle = GREEN; g.textAlign = 'center';
    const met = this.units === 'metric';
    const dist = met ? `${(ils.distance_m / 1000).toFixed(1)} km` : `${(ils.distance_m / 1852).toFixed(1)} NM`;
    g.fillText(`ILS ${ils.runway} · ${dist}${ils.gsValid ? '' : ' · NO GS'}`, cx, cy + R + 40);
  }

  private ejectedView(f: HudFrame, W: number, H: number): void {
    const g = this.g, e = f.ejected!, met = this.units === 'metric';
    g.textAlign = 'center'; this.font(20, 700); g.fillStyle = AMBER;
    g.fillText(f.message, W / 2, H * 0.1, W - 36);
    this.font(14); g.fillStyle = GREEN;
    const alt = met ? `${Math.round(e.altitude_m)} m` : `${Math.round(e.altitude_m / FT)} ft`;
    const rate = met ? `${e.descent_ms.toFixed(1)} m/s` : `${Math.round((e.descent_ms / FT) * 60)} ft/min`;
    g.fillText(e.landed ? 'ON THE GROUND' : `${e.open ? 'CANOPY OPEN' : 'SEAT SEPARATING'} · ${alt} · DESCENT ${rate}`, W / 2, H * 0.1 + 30, W - 36);
    if (f.notice) { g.fillStyle = '#e8edf2'; g.fillText(f.notice, W / 2, H * 0.1 + 56, W - 36); }
    g.textAlign = 'right'; this.font(12); g.fillStyle = '#e8edf2';
    g.fillText(`${f.fps.toFixed(0)} FPS${f.paused ? ' · PAUSED' : ''}`, W - 18, 26);
  }

  private missileView(f: HudFrame, W: number, H: number): void {
    const g = this.g, m = f.missile!;
    const panelWidth = Math.min(320, W - 36);
    g.fillStyle = 'rgba(7,17,22,.82)'; g.fillRect(18, 18, panelWidth, 139);
    g.textAlign = 'left'; this.font(16, 700); g.fillStyle = GREEN;
    g.fillText(`${m.weapon.toUpperCase()} · ${m.index}/${m.count}`, 32, 41, panelWidth - 28);
    this.font(11); g.fillStyle = '#c2d0d8';
    g.fillText('MISSILE FOLLOW · OBSERVER CAMERA', 32, 64, panelWidth - 28);
    g.fillText(`M ${m.mach.toFixed(2)} · ${Math.round(m.speed_ms * 3.6)} km/h · ${m.age_s.toFixed(1)}s`, 32, 87, panelWidth - 28);
    g.fillStyle = AMBER;
    g.fillText(m.ending ? 'FLIGHT ENDED · RETURNING TO AIRCRAFT' : m.status, 32, 110, panelWidth - 28);
    g.fillStyle = '#c2d0d8';
    g.fillText(m.targetRange_m === null ? 'TARGET RANGE UNAVAILABLE' : `TARGET ≈${(m.targetRange_m / 1000).toFixed(1)} km`, 32, 133, panelWidth - 28);
    g.textAlign = 'right'; this.font(12); g.fillStyle = '#e8edf2';
    g.fillText(`${f.fps.toFixed(0)} FPS · MISSILE${f.paused ? ' · PAUSED' : ''}`, W - 18, 26);
    g.textAlign = 'left'; this.font(12); g.fillStyle = '#e8edf2';
    g.fillText(`YOUR AIRCRAFT · ${f.paused ? 'PAUSED' : 'CONTINUES FLYING'}`, 18, H - 102);
    g.fillText(`${Math.round(f.ac.obs.alt)} m · ${Math.round(f.ac.obs.tas * 3.6)} km/h · FUEL ${Math.round(f.ac.obs.fuel)} kg`, 18, H - 81);
    if (f.fuel && f.fuel.level !== 'normal') {
      g.fillStyle = f.fuel.level === 'bingo' ? AMBER : RED;
      g.fillText(`FUEL ${f.fuel.level.toUpperCase()}`, 18, H - 60);
    }
    const combat = f.combat;
    if (combat?.incoming) {
      const eta = combat.primaryThreat?.state === 'fresh' ? combat.primaryThreat.estimatedTime : null;
      g.textAlign = 'center'; this.font(15, 700); g.fillStyle = RED;
      g.fillText(`YOUR AIRCRAFT — ${combat.primaryThreat?.state === 'stale' ? 'LAST CONTACT' : 'MISSILE'} ×${combat.incoming}${eta != null ? ` · ≈${Math.ceil(eta)}s` : ''}`, W / 2, 183, W - 36);
      this.font(11); g.fillStyle = AMBER;
      g.fillText(`${actionKey('missileView')} RETURN · ${actionKey('countermeasures')} COUNTERMEASURES`, W / 2, 204, W - 36);
    }
    if (f.message) { g.textAlign = 'center'; this.font(16, 700); g.fillStyle = RED; g.fillText(f.message, W / 2, H / 2 - 100, W - 36); }
    g.textAlign = 'center'; this.font(12); g.fillStyle = '#e8edf2';
    g.fillText(`${actionKey('missileView')} / ${actionKey('cycleView')} RETURN · ${actionKey('nextMissileView')} NEXT MISSILE · ${actionKey('pause')} PAUSE`, W / 2, H - 28, W - 36);
    this.flightNotice(f, W, H);
  }

  private combatStatus(f: HudFrame, W: number, H: number, missionOffset: number, topFlagsBottom = 140): void {
    const c = f.combat;
    if (!c) return;
    const g = this.g;
    const cockpit = f.view === 'cockpit';
    const { S: compactS, R: compactR } = compactDisplaySizes(W, H);
    const leftEdge = f.declutterMfd ? 125 : compactS + 86;
    const rightEdge = f.declutterMfd ? 125 : Math.max(compactR * 2 + 96, 220);
    const clearX = Math.min(W / 2 - leftEdge, W / 2 - rightEdge);
    const tx = cockpit ? Math.max(120, Math.min(TAPE_X, clearX >= 145 ? clearX : Math.min(190, W / 2 - 125))) : TAPE_X;
    const maxWidth = cockpit ? Math.min(320, Math.max(150, W / 2 - tx - 92)) : Math.min(340, Math.max(180, W / 2 - 250));
    g.textAlign = 'left';
    this.font(14);
    g.fillStyle = GREEN;
    const ground = f.ground?.active ? f.ground : null;
    const armTag = c.masterArm === 'safe' ? 'SAFE' : 'ARM';
    const modeTag = ground
      ? `A/G · ${(ground.bombMode ?? 'ccip').toUpperCase()}`
      : c.masterMode === 'df'
        ? 'DF'
        : this.avionicsStyle === 'ru-classic' || this.avionicsStyle === 'ru-modern'
          ? 'ДВБ'
          : 'A-A';
    g.fillStyle = c.masterArm === 'safe' ? AMBER : this.hudInk;
    g.fillText(
      ground
        ? `[${armTag} · ${modeTag}] ${ground.bombName} ×${ground.bombCount}`
        : `[${armTag} · ${modeTag}] ${c.name} ×${c.count} ${c.guidance} · ${c.launchMode}${c.hmd === 'none' ? '' : ` · HMD ${c.hmd.toUpperCase()}`}`,
      18,
      28,
      maxWidth,
    );
    this.font(12);
    g.fillStyle = c.weaponWarning ? RED : c.ready ? GREEN : AMBER;
    g.fillText(ground ? ground.bombCount ? ground.weaponStatus ?? 'UNGUIDED · IMPACT ESTIMATE' : 'BOMBS EMPTY · USE CANNON OR RETURN TO BASE' : `${c.weaponWarning || c.status}${c.ready && c.target ? ` · ${c.target}` : ''}`, 18, 49, maxWidth);
    g.fillStyle = 'rgba(255,255,255,0.8)';
    g.fillText(ground ? `${actionKey('dropBomb')} BOMB · ${actionKey('groundMode')} A/A · ${actionKey('targetNext')} GROUND TARGET` : this.seekerHint(c), 18, 69, maxWidth);
    g.fillStyle = AMBER;
    if (ground) {
      const target = ground.selected;
      g.fillText(target ? `BRIEF ${target.name} · ${(target.range / 1000).toFixed(1)} km${target.destroyed ? ' · DESTROYED' : ''}` : 'NO BRIEFED GROUND TARGET', 18, 89, maxWidth);
    } else if (c.range > 0 && c.rMax > 0) {
      // launch zone: inside Rne the target cannot outrun the missile; between Rne and Rmax only if it holds course
      const km = (m: number) => (m / 1000).toFixed(m < 10000 ? 1 : 0);
      g.fillStyle = c.marginal ? AMBER : c.range <= c.rNe ? HOSTILE : GREEN;
      g.fillText(`≈ ${km(c.range)} km · RNE ${km(c.rNe)} · RMAX ${km(c.rMax)}${c.marginal ? ' — MARGINAL' : ''}`, 18, 89, maxWidth);
    }
    g.fillStyle = 'rgba(255,255,255,0.8)';
    g.fillText(`${actionKey('countermeasures')}  FLR ${c.flares} · CHAFF ${c.chaff}`, 18, 109, maxWidth);
    g.fillText(`${c.countermeasureMode} · ${c.countermeasureProgram}`, 18, 126, maxWidth);
    g.fillStyle = c.gunFiring ? AMBER : GREEN;
    g.fillText(c.gunRounds === null ? 'NO CANNON' : `GUN ${c.gunRounds} · ${actionKeys('fireGun')}`, 18, 146, maxWidth);
    this.font(10); g.fillStyle = '#d0d8df'; g.fillText(c.defense, 18, 164, maxWidth);
    if (c.flight) { g.fillStyle = AMBER; g.fillText(`${c.flight} · ${actionKey('missileView')} VIEW`, 18, 184, maxWidth); }
    if (c.notice) { this.font(17, 700); g.fillStyle = c.notice === 'TARGET DESTROYED' || c.notice.startsWith('KILL') ? HOSTILE : AMBER; g.fillText(c.notice, 18, 211, maxWidth); }
    this.font(12);
    g.textAlign = 'right';
    const d = f.ac.damage;
    g.fillStyle = GREEN;
    g.fillText(ground ? `AIR ${c.kills} · GROUND ${ground.kills}` : `KILLS ${c.kills}`, W - 18, 43, maxWidth);
    this.damageDiagram(f.ac, W - 86, 118, f.hit ?? null);
    g.textAlign = 'right'; this.font(11);
    const alerts = d.modules.filter((m) => m.detached || m.fire > 0 || m.health < 0.35).map((m) => `${m.label.toUpperCase()} ${m.detached ? 'LOST' : m.fire > 0 ? 'FIRE' : m.health <= 0 ? 'OUT' : 'DAMAGED'}`);
    if (d.leakRate > 0.1) alerts.push('FUEL LEAK');
    g.fillStyle = AMBER;
    alerts.slice(0, 4).forEach((t, i) => g.fillText(t, W - 18, 190 + i * 17, maxWidth));
    if (d.modules.some((m) => m.fire > 0)) g.fillText(`${actionKey('extinguish')} EXTINGUISH · ${d.extinguishers}`, W - 18, 266, maxWidth);
    if (c.incoming) {
      g.textAlign = 'center'; g.fillStyle = RED; this.font(18, 700);
      const primary = c.primaryThreat;
      const eta = primary?.estimatedTime != null && primary.state === 'fresh' ? ` · ≈${Math.ceil(primary.estimatedTime)}s` : ' · TIME UNKNOWN';
      g.fillText(`${c.warningSource} — ${primary?.state === 'stale' ? 'LAST CONTACT' : 'MISSILE'} ×${c.incoming}${eta}`, W / 2, 105, W * 0.5);
      if (c.defenseAdvice) { this.font(11); g.fillStyle = AMBER; g.fillText(`${actionKey('countermeasures')} · ${c.defenseAdvice}`, W / 2, 124, W * 0.5); }
    }
    // incoming missiles around the screen centre, at their bearing off the nose (ahead = up): a chevron pointing out
    // toward each, red for a radar seeker on us or a MAWS plume, amber for one only seen
    const rr = Math.min(W, H) * 0.24;
    for (const warning of c.warnings) {
      const a = warning.az, x = W / 2 + Math.sin(a) * rr, y = H / 2 - Math.cos(a) * rr;
      const color = warning.source === 'visual' ? AMBER : RED;
      g.globalAlpha = warning.state === 'stale' ? 0.4 : 1;
      g.strokeStyle = g.fillStyle = color; g.lineWidth = 2.5;
      const ca = Math.cos(a), sa = Math.sin(a);
      const pt = (fx: number, fy: number): [number, number] => [x + fx * ca - fy * sa, y + fx * sa + fy * ca];
      g.beginPath(); g.moveTo(...pt(-9, 4)); g.lineTo(...pt(0, -7)); g.lineTo(...pt(9, 4)); g.stroke();
      g.lineWidth = 1.5; g.textAlign = 'center'; this.font(10, 700);
      const label = warning.kind === 'radar' ? 'M' : warning.source === 'visual' ? 'V' : 'MSL';
      const height = Math.abs(warning.el) > 0.2 ? warning.el > 0 ? ' ↑' : ' ↓' : '';
      g.fillText(`${label}${height}${warning.state === 'stale' ? ' ?' : ''}`, x - Math.sin(a) * 14, y + Math.cos(a) * 14 + 4);
      g.globalAlpha = 1;
    }
    if (c.scenario) {
      const mission = c.scenario;
      g.textAlign = 'center'; this.font(11, 600); g.fillStyle = mission.state === 'failed' ? RED : mission.state === 'complete' ? GREEN : '#e8edf2';
      const title = mission.state === 'running' ? mission.title : `${mission.state.toUpperCase()} · ${actionKey('respawn')} retry · ${actionKey('menu')} setup`;
      const missionY = f.ground?.active && f.ac.wow === 0 ? Math.max(154, cockpit ? topFlagsBottom + 12 : 154) : H - 146 - missionOffset;
      const missionWidth = Math.max(W * 0.45, W - 460);
      g.fillText(title, W / 2, missionY, Math.min(650, missionWidth));
      this.font(10, 500); g.fillText(mission.progress || mission.goal, W / 2, missionY + 19, Math.min(760, missionWidth));
    }
    // A brief hit flash, with opacity capped so the flight scene stays readable.
    if (c.notice === 'AIRCRAFT HIT' && !f.ac.damage.destroyed) {
      g.strokeStyle = 'rgba(255,80,45,0.45)'; g.lineWidth = 5;
      g.strokeRect(3, 3, W - 6, H - 6); g.lineWidth = 1.5;
    }
  }

  /** What to press next for the selected missile (the helmet sight steps spelled out, as they are the least obvious). */
  private seekerHint(c: CombatPicture): string {
    const k = actionKey;
    if (c.launchMode === 'DATALINK' && /TEAM TRACK|SEEKER OFF/.test(c.status)) return `${k('sensorSource')} DL · ${k('targetNext')} select shared track · ${k('seeker')} prepare`;
    if (c.launchMode === 'HOJ' && /EMITTER|SEEKER OFF/.test(c.status)) return `${k('sensorSource')} emitter · ${k('targetNext')} select bearing · ${k('seeker')} prepare`;
    if (c.launchMode === 'BORESIGHT') return c.ready ? `${k('fireMissile')} launch searching ahead · ${k('launchMode')} mode` : `${k('seeker')} prepare · searches ahead after launch`;
    if (c.launchMode === 'LOAL') return c.ready ? `${k('fireMissile')} release, then capture · ${k('launchMode')} mode` : `${k('seeker')} prepare · cue with helmet, radar, IRST or datalink`;
    const helmet = c.guidance === 'IR' && c.hmd === 'on';
    // radar-guided rounds need a radar track first (STT, or a TWS pick for ARH), which the circle alone does not give
    const radar = c.guidance !== 'IR' && /RADAR LOCK|STT/.test(c.status);
    if (c.seekerState === 'off') {
      if (c.guidance === 'IR' && c.hmd === 'off') return `${k('seeker')} seeker · ${k('hmd')} helmet sight · ${k('weapon')} select`;
      if (c.guidance !== 'IR') return `${k('lock')} radar lock · ${k('seeker')} seeker · ${k('weapon')} select`;
      return `${k('seeker')} seeker · ${k('fireMissile')} launch · ${k('weapon')} select`;
    }
    if (c.seekerState === 'locked') return `${k('fireMissile')} launch${helmet ? ` (${k('freeLook')} may be released)` : ''} · ${k('seeker')} seeker off`;
    if (c.ready && c.launchMode !== 'NORMAL') return `${k('fireMissile')} launch · ${k('launchMode')} mode`;
    if (radar) return `${k('lock')} radar lock (or TWS + [ / ] for ARH) · ${k('weapon')} select`;
    if (helmet) return `look at the target (hold ${k('freeLook')} + mouse): the circle follows`;
    return `put the target in the circle · ${k('seeker')} seeker off`;
  }

  /** A module silhouette replaces the old whole-aircraft health percentage. */
  private damageDiagram(ac: Aircraft, x: number, y: number, hit: HitCue | null = null): void {
    const g = this.g, d = ac.damage;
    const part = (id: string, points: number[][]) => {
      const m = d.module(id);
      g.fillStyle = m.detached || m.health <= 0 ? '#151915' : m.fire > 0 ? '#ff783e' : m.health < 0.35 ? '#e95543' : m.health < 0.75 ? '#edbf52' : 'rgba(120,220,150,0.15)';
      g.strokeStyle = m.health < 0.75 ? '#ffc888' : 'rgba(165,220,180,0.8)';
      g.lineWidth = 1;
      if (hit?.modules.includes(id)) { g.strokeStyle = '#fff2c2'; g.fillStyle = 'rgba(255,175,75,.7)'; g.lineWidth = 2; }
      g.beginPath(); points.forEach(([px, py], i) => i ? g.lineTo(x + px, y + py) : g.moveTo(x + px, y + py));
      g.closePath(); g.fill(); g.stroke();
    };
    part('fuselage', [[0, -49], [8, -30], [11, 31], [0, 39], [-11, 31], [-8, -30]]);
    part('avionics', [[0, -49], [5, -35], [-5, -35]]);
    part('leftWing', [[-7, -13], [-57, 22], [-49, 31], [-8, 15]]);
    part('rightWing', [[7, -13], [57, 22], [49, 31], [8, 15]]);
    part('leftTail', [[-9, 21], [-29, 40], [-12, 36]]);
    part('rightTail', [[9, 21], [29, 40], [12, 36]]);
    part('verticalTail', [[-2, 22], [2, 22], [2, 38], [-2, 38]]);
    part('cockpit', [[-4, -31], [4, -31], [5, -17], [-5, -17]]);
    part('fuel', [[-5, -10], [5, -10], [5, 4], [-5, 4]]);
    part('controls', [[-5, 7], [5, 7], [5, 13], [-5, 13]]);
    ac.engines.forEach((_, i) => {
      const px = (i - (ac.engines.length - 1) / 2) * 9;
      part(`engine${i}`, [[px - 3, 19], [px + 3, 19], [px + 3, 34], [px - 3, 34]]);
    });
    g.lineWidth = 1.5;
  }

  /**
   * Other aircraft: a box and "TYPE range" where one is on screen; off screen (or behind), an arrow on a circle about
   * the centre pointing the way to turn the view.
   */
  private contacts(f: HudFrame, cx: number, cy: number, W: number, H: number): void {
    const g = this.g;
    const qi = this.qInv.copy(f.camera.quaternion).invert();
    const R = 0.36 * Math.min(W, H);
    this.font(11, 600);
    g.textAlign = 'center';
    for (const c of f.contacts) {
      const col = c.affiliation === 'unknown' ? AMBER : c.hostile ? HOSTILE : FRIEND;
      g.setLineDash(c.coasting ? [4, 4] : []);
      g.strokeStyle = col;
      g.fillStyle = col;
      const km = c.range >= 10000 ? (c.range / 1000).toFixed(0) : (c.range / 1000).toFixed(1);
      // camera space (three looks along −z)
      nedToThree(c.dir.x, c.dir.y, c.dir.z, this.v).applyQuaternion(qi);
      const p = this.v.z < 0 ? this.project(c.dir, f.camera) : null;
      if (p && p[0] > 8 && p[0] < W - 8 && p[1] > 8 && p[1] < H - 8) {
        const s = c.locked ? 13 : 9;
        g.beginPath();
        if (c.locked) {
          // the lock: a diamond, range and closure
          g.moveTo(p[0], p[1] - s);
          g.lineTo(p[0] + s, p[1]);
          g.lineTo(p[0], p[1] + s);
          g.lineTo(p[0] - s, p[1]);
          g.closePath();
        } else g.rect(p[0] - s, p[1] - s, 2 * s, 2 * s);
        g.stroke();
        if (c.selected && !c.locked) g.strokeRect(p[0] - s - 4, p[1] - s - 4, 2 * s + 8, 2 * s + 8);
        g.setLineDash([]);
        g.fillText(`${c.label} ${km}${c.via ? ' ' + c.via : ''}`, p[0], p[1] + s + 10);
        const hasLine2 = c.locked || c.selected || c.coasting;
        if (hasLine2) g.fillText(`${c.coasting ? 'MEM' : c.locked ? 'LOCK' : 'SELECT'}  Vc ${Math.round(c.closure * 3.6)}`, p[0], p[1] + s + 23);
        const showDetailedNctr = (c.locked || c.selected) && (c.nctrType || c.nctrCategory || c.nctrBlocked || (c.nctrProgress ?? 0) > 0);
        const showCompactNctr = !showDetailedNctr && !c.nctrType && (!!c.nctrBlocked || (c.nctrProgress ?? 0) > 0);
        if (showDetailedNctr || showCompactNctr) {
          const nctrLine = c.nctrType
            ? `NCTR · ${c.nctrCategory ?? 'AIR'}${c.nctrEngines ? ` · ${c.nctrEngines}×ENG` : ''}`
            : c.nctrBlocked
              ? `NCTR · ${c.nctrBlocked}${c.nctrCategory ? ` (${c.nctrCategory})` : ''}`
              : c.nctrCategory
                ? `NCTR · ${c.nctrCategory} ${Math.round((c.nctrProgress ?? 0) * 100)}%`
                : `NCTR SCAN ${Math.round((c.nctrProgress ?? 0) * 100)}%`;
          this.font(9.5, 700);
          g.fillStyle = c.nctrType ? FRIEND : AMBER;
          g.fillText(nctrLine, p[0], p[1] + s + (hasLine2 ? 35 : 22));
          this.font(11, 600);
          g.fillStyle = col;
        }
      } else {
        const a = Math.atan2(-this.v.y, this.v.x);
        const x = cx + R * Math.cos(a),
          y = cy + R * Math.sin(a);
        g.beginPath();
        g.moveTo(x + 12 * Math.cos(a), y + 12 * Math.sin(a));
        g.lineTo(x + 6 * Math.cos(a + 2.3), y + 6 * Math.sin(a + 2.3));
        g.lineTo(x + 6 * Math.cos(a - 2.3), y + 6 * Math.sin(a - 2.3));
        g.closePath();
        g.fill();
        g.fillText(km, x - 14 * Math.cos(a), y - 14 * Math.sin(a) + 4);
      }
    }
    g.setLineDash([]);
  }



  /**
   * Close-combat radar acquisition box ("ACM 格斗框") projected onto the HUD:
   *  - Bore (16°×16°), HUD Wide (36°×26°), Vertical Scan (10°×58° rising along the lift vector) in aircraft body frame;
   *  - HMD Acquisition (12°×12°) slaved to the pilot's helmet look direction.
   */
  private drawAcmBox(f: HudFrame, box: AcmBoxSpec, W: number, H: number, met: boolean, nctrOn: boolean): void {
    const g = this.g;
    const rangeStr = met ? `${Math.round(box.range_m / 1000)} km` : `${Math.round(box.range_m / NM)} NM`;
    const acquiring = box.acquiring > 0;
    const hmdLimited = box.kind === 'hmd' && f.combat != null && !f.combat.hmdWithinLimit;
    const col = hmdLimited || acquiring ? AMBER : this.hudInk;
    const pingPong = box.scanPhase < 0.5 ? box.scanPhase * 2 : 2 - box.scanPhase * 2;
    const header = `${box.label} · ${rangeStr}${nctrOn ? ' · NCTR' : ''}`;
    const footer = `${actionKey('radarAcmBox')} BOX · ${actionKey('radarAcm')} EXIT`;

    g.save();
    if (box.kind === 'hmd') {
      const centerDir = box.centerDir ?? f.combat?.hmdDir ?? f.nose;
      const pt = this.project(centerDir, f.camera);
      if (!pt) { g.restore(); return; }
      const halfPx = Math.min(Math.min(W, H) * 0.2, Math.max(24, (H / 2) * Math.tan(box.azHalf) / Math.tan((f.camera.fov * DEG) / 2)));
      const x0 = pt[0] - halfPx, y0 = pt[1] - halfPx, size = halfPx * 2;
      g.strokeStyle = col;
      g.lineWidth = acquiring ? 2.1 : 1.4;
      g.setLineDash(acquiring ? [] : [6, 5]);
      g.strokeRect(x0, y0, size, size);
      g.setLineDash([]);
      // Corner brackets
      const leg = Math.min(12, halfPx * 0.42);
      g.lineWidth = 2.2;
      g.beginPath();
      for (const [sx, sy] of [[-1, -1], [1, -1], [-1, 1], [1, 1]] as const) {
        const cx = pt[0] + sx * halfPx, cy = pt[1] + sy * halfPx;
        g.moveTo(cx - sx * leg, cy); g.lineTo(cx, cy); g.lineTo(cx, cy - sy * leg);
      }
      g.stroke();
      // Animated scan bar inside HMD box
      g.globalAlpha = 0.42;
      g.lineWidth = 1.25;
      const sx = x0 + 3 + pingPong * Math.max(2, size - 6);
      g.beginPath(); g.moveTo(sx, y0 + 3); g.lineTo(sx, y0 + size - 3); g.stroke();
      g.globalAlpha = 1;
      // Labels
      this.font(10.5, 700); g.textAlign = 'center'; g.fillStyle = col;
      g.fillText(hmdLimited ? `LIMIT ${f.combat!.hmdLimit.toFixed(0)}°` : header, pt[0], y0 - 10);
      if (acquiring) {
        g.fillText(`ACQUIRING ${Math.round(box.acquiring * 100)}%`, pt[0], y0 + size + 14);
        this.drawAcqBar(pt[0], y0 + size + 23, Math.min(76, size), box.acquiring, AMBER);
      } else {
        this.font(9, 600); g.globalAlpha = 0.75;
        g.fillText(footer, pt[0], y0 + size + 13);
      }
      g.restore();
      return;
    }

    const q = f.quat ?? Quat.fromEuler(f.ac.obs.heading, f.ac.obs.pitch, f.ac.obs.roll, this.qScratch);
    const projectAngle = (az: number, el: number): [number, number] | null => {
      const ce = Math.cos(el);
      this.acmScratch.set(ce * Math.cos(az), ce * Math.sin(az), -Math.sin(el));
      q.rotate(this.acmScratch, this.acmScratch);
      return this.project(this.acmScratch, f.camera);
    };
    const drawCurve = (pts: ([number, number] | null)[]) => {
      g.beginPath();
      let open = false;
      let prev: [number, number] | null = null;
      for (const p of pts) {
        if (!p || Math.abs(p[0]) > W * 4 || Math.abs(p[1]) > H * 4) { open = false; prev = null; continue; }
        if (open && prev && Math.hypot(p[0] - prev[0], p[1] - prev[1]) > Math.max(W, H) * 1.5) open = false;
        if (!open) { g.moveTo(p[0], p[1]); open = true; }
        else g.lineTo(p[0], p[1]);
        prev = p;
      }
      g.stroke();
    };
    const azSteps = box.kind === 'wide' ? 12 : 6;
    const elSteps = box.kind === 'vertical' ? 18 : 8;
    const sampleAz = (el: number) => Array.from({ length: azSteps + 1 }, (_, i) => projectAngle(-box.azHalf + (i / azSteps) * 2 * box.azHalf, el));
    const sampleEl = (az: number) => Array.from({ length: elSteps + 1 }, (_, i) => projectAngle(az, box.elMin + (i / elSteps) * (box.elMax - box.elMin)));

    // Perimeter (dashed when searching, solid when acquiring)
    g.strokeStyle = col;
    g.lineWidth = acquiring ? 2.1 : 1.4;
    g.setLineDash(acquiring ? [] : [8, 5]);
    drawCurve(sampleAz(box.elMax));
    drawCurve(sampleAz(box.elMin));
    drawCurve(sampleEl(-box.azHalf));
    drawCurve(sampleEl(box.azHalf));
    g.setLineDash([]);

    // Solid L-shaped corner brackets aligned with the projected box edges
    const dAz = Math.min(box.azHalf * 0.45, 2.5 * DEG);
    const dEl = Math.min((box.elMax - box.elMin) * 0.25, 2.5 * DEG);
    g.lineWidth = 2.4;
    for (const [azC, elC, sAz, sEl] of [
      [-box.azHalf, box.elMax, 1, -1],
      [box.azHalf, box.elMax, -1, -1],
      [-box.azHalf, box.elMin, 1, 1],
      [box.azHalf, box.elMin, -1, 1],
    ] as const) {
      const c = projectAngle(azC, elC);
      const h = projectAngle(azC + sAz * dAz, elC);
      const v = projectAngle(azC, elC + sEl * dEl);
      if (!c || c[0] < -40 || c[0] > W + 40 || c[1] < -40 || c[1] > H + 40) continue;
      g.beginPath();
      if (h) { g.moveTo(h[0], h[1]); g.lineTo(c[0], c[1]); }
      if (v) { g.moveTo(c[0], c[1]); g.lineTo(v[0], v[1]); }
      g.stroke();
    }

    // Animated radar scan bar sweeping inside the box
    g.globalAlpha = 0.42;
    g.lineWidth = 1.25;
    if (box.kind === 'vertical') {
      const elScan = box.elMin + pingPong * (box.elMax - box.elMin);
      drawCurve(sampleAz(elScan));
    } else {
      const azScan = -box.azHalf + pingPong * 2 * box.azHalf;
      drawCurve(sampleEl(azScan));
    }
    g.globalAlpha = 1;

    // Header label anchored to the top visible centerline of the box
    let topPt: [number, number] | null = null;
    for (let i = elSteps; i >= 0; i--) {
      const candidate = projectAngle(0, box.elMin + (i / elSteps) * (box.elMax - box.elMin));
      if (candidate && candidate[0] > 40 && candidate[0] < W - 40 && candidate[1] > 66 && candidate[1] < H - 100) {
        topPt = candidate;
        break;
      }
    }
    const botPt = projectAngle(0, box.elMin);
    if (topPt) {
      const lx = Math.max(90, Math.min(W - 90, topPt[0]));
      const ly = Math.max(68, Math.min(H - 130, topPt[1] - 12));
      this.font(10.5, 700); g.textAlign = 'center'; g.fillStyle = col;
      g.fillText(header, lx, ly);
      if (acquiring) {
        g.fillText(`ACQUIRING ${Math.round(box.acquiring * 100)}%`, lx, ly + 15);
        this.drawAcqBar(lx, ly + 24, 76, box.acquiring, AMBER);
      }
    }
    if (!acquiring && botPt && botPt[0] > 60 && botPt[0] < W - 60 && botPt[1] > 80 && botPt[1] < H - 90) {
      this.font(9, 600); g.textAlign = 'center'; g.fillStyle = col; g.globalAlpha = 0.75;
      g.fillText(footer, Math.max(90, Math.min(W - 90, botPt[0])), botPt[1] + 13);
    }
    g.restore();
  }

  /**
   * Narrow-beam high-dwell Spotlight search corridor projected in horizon-stabilised coordinates on the HUD.
   */
  private drawSpotlightBox(f: HudFrame, spot: SpotlightBoxSpec, W: number, H: number): void {
    const g = this.g;
    const hdg = Math.atan2(f.nose.y, f.nose.x);
    const projectStab = (azOff: number, el: number): [number, number] | null => {
      const brg = hdg + azOff;
      const ce = Math.cos(el);
      this.acmScratch.set(ce * Math.cos(brg), ce * Math.sin(brg), -Math.sin(el));
      return this.project(this.acmScratch, f.camera);
    };
    const azLo = spot.cueAz - spot.azHalf;
    const azHi = spot.cueAz + spot.azHalf;
    const elLo = spot.elevation - spot.elHalf;
    const elHi = spot.elevation + spot.elHalf;
    const steps = 6;
    const sampleAz = (el: number) => Array.from({ length: steps + 1 }, (_, i) => projectStab(azLo + (i / steps) * (azHi - azLo), el));
    const sampleEl = (az: number) => Array.from({ length: steps + 1 }, (_, i) => projectStab(az, elLo + (i / steps) * (elHi - elLo)));
    const drawCurve = (pts: ([number, number] | null)[]) => {
      g.beginPath();
      let open = false;
      for (const p of pts) {
        if (!p || Math.abs(p[0]) > W * 4 || Math.abs(p[1]) > H * 4) { open = false; continue; }
        if (!open) { g.moveTo(p[0], p[1]); open = true; }
        else g.lineTo(p[0], p[1]);
      }
      g.stroke();
    };

    const gainPct = Math.round((spot.rangeGain - 1) * 100);
    const header = `SPOTLIGHT · ±${Math.round(spot.azHalf / DEG)}° · +${gainPct}% RNG`;
    const footer = `${actionKey('radarScan')} WIDTH · ${actionKey('radarElevationReset')} CENTER`;
    const pingPong = spot.scanPhase < 0.5 ? spot.scanPhase * 2 : 2 - spot.scanPhase * 2;

    g.save();
    g.strokeStyle = FRIEND;
    g.fillStyle = FRIEND;
    g.lineWidth = 1.4;
    g.setLineDash([5, 4]);
    drawCurve(sampleAz(elHi));
    drawCurve(sampleAz(elLo));
    drawCurve(sampleEl(azLo));
    drawCurve(sampleEl(azHi));
    g.setLineDash([]);

    // Crisp L-shaped corner brackets
    const dAz = spot.azHalf * 0.42;
    const dEl = spot.elHalf * 0.42;
    g.lineWidth = 2.2;
    for (const [azC, elC, sAz, sEl] of [
      [azLo, elHi, 1, -1],
      [azHi, elHi, -1, -1],
      [azLo, elLo, 1, 1],
      [azHi, elLo, -1, 1],
    ] as const) {
      const c = projectStab(azC, elC);
      const h = projectStab(azC + sAz * dAz, elC);
      const v = projectStab(azC, elC + sEl * dEl);
      if (!c || c[0] < -40 || c[0] > W + 40 || c[1] < -40 || c[1] > H + 40) continue;
      g.beginPath();
      if (h) { g.moveTo(h[0], h[1]); g.lineTo(c[0], c[1]); }
      if (v) { g.moveTo(c[0], c[1]); g.lineTo(v[0], v[1]); }
      g.stroke();
    }

    // Animated concentrated scan bar sweeping across the spotlight corridor
    g.globalAlpha = 0.5;
    g.lineWidth = 1.25;
    drawCurve(sampleEl(azLo + pingPong * (azHi - azLo)));
    g.globalAlpha = 1;

    const topPt = projectStab(spot.cueAz, elHi);
    const botPt = projectStab(spot.cueAz, elLo);
    if (topPt && topPt[0] > 40 && topPt[0] < W - 40 && topPt[1] > 60 && topPt[1] < H - 100) {
      this.font(10.5, 700); g.textAlign = 'center';
      g.fillText(header, Math.max(96, Math.min(W - 96, topPt[0])), Math.max(66, topPt[1] - 11));
    }
    if (botPt && botPt[0] > 40 && botPt[0] < W - 40 && botPt[1] > 80 && botPt[1] < H - 90) {
      this.font(9, 600); g.textAlign = 'center'; g.globalAlpha = 0.78;
      g.fillText(footer, Math.max(96, Math.min(W - 96, botPt[0])), botPt[1] + 13);
    }
    g.restore();
  }

  private drawAcqBar(cx: number, y: number, width: number, progress: number, color: string): void {
    const g = this.g;
    const x = cx - width / 2;
    g.fillStyle = 'rgba(0,0,0,0.45)';
    g.fillRect(x, y, width, 4);
    g.fillStyle = color;
    g.fillRect(x, y, width * Math.max(0, Math.min(1, progress)), 4);
  }

  /**
   * Pitch ladder: a bar every 5° of pitch along the nose heading, drawn where that world direction projects,
   * so bank and the camera view fall out of the projection. Climb bars solid with ticks toward the horizon,
   * dive bars dashed; only near the screen centre.
   */
  private ladder(f: HudFrame, cx: number, cy: number, H: number): void {
    const g = this.g;
    const hdg = Math.atan2(f.nose.y, f.nose.x);
    const R = 0.4 * H;
    const dir = (h: number, p: number) => this.d.set(Math.cos(p) * Math.cos(h), Math.cos(p) * Math.sin(h), -Math.sin(p));
    g.save();
    g.strokeStyle = this.hudInk;
    g.fillStyle = this.hudInk;
    this.font(12);
    g.textAlign = 'center';
    for (let deg = -85; deg <= 85; deg += 5) {
      const p = deg * DEG;
      const a = this.project(dir(hdg, p), f.camera);
      if (!a) continue;
      const b = this.project(dir(hdg + 0.01, p), f.camera);
      if (!b) continue;
      const dc = Math.hypot(a[0] - cx, a[1] - cy);
      if (dc > R) continue;
      let ux = b[0] - a[0],
        uy = b[1] - a[1];
      const len = Math.hypot(ux, uy);
      if (len < 1e-6) continue;
      ux /= len;
      uy /= len;
      // screen "up" (toward higher pitch)
      const nx = uy,
        ny = -ux;
      g.globalAlpha = 1 - smoothstep(0.7 * R, R, dc);
      const gap = 36;
      const L = deg === 0 ? 150 : 64;
      g.setLineDash(deg < 0 ? [7, 5] : []);
      g.beginPath();
      for (const s of [-1, 1]) {
        const x0 = a[0] + s * ux * gap,
          y0 = a[1] + s * uy * gap;
        const x1 = a[0] + s * ux * (gap + L),
          y1 = a[1] + s * uy * (gap + L);
        g.moveTo(x0, y0);
        g.lineTo(x1, y1);
        if (deg !== 0) {
          // end tick toward the horizon
          const t = deg > 0 ? -9 : 9;
          g.moveTo(x1, y1);
          g.lineTo(x1 + nx * t, y1 + ny * t);
        }
      }
      g.stroke();
      if (deg !== 0) {
        g.setLineDash([]);
        const ang = Math.atan2(uy, ux);
        for (const s of [-1, 1]) {
          g.save();
          g.translate(a[0] + s * ux * (gap + L + 15), a[1] + s * uy * (gap + L + 15));
          g.rotate(ang);
          g.fillText(`${Math.abs(deg)}`, 0, 0);
          g.restore();
        }
      }
    }
    g.restore();
  }

  private cross(x: number, y: number, s: number, c: string) {
    const g = this.g;
    g.strokeStyle = c;
    g.beginPath();
    g.moveTo(x - s, y);
    g.lineTo(x - 4, y);
    g.moveTo(x + 4, y);
    g.lineTo(x + s, y);
    g.moveTo(x, y - s);
    g.lineTo(x, y - 4);
    g.moveTo(x, y + 4);
    g.lineTo(x, y + s);
    g.stroke();
  }

  private circle(x: number, y: number, r: number, c: string) {
    const g = this.g;
    g.strokeStyle = c;
    g.beginPath();
    g.arc(x, y, r, 0, Math.PI * 2);
    g.stroke();
  }

  private fpm(x: number, y: number, c: string, limited = false) {
    const g = this.g;
    g.strokeStyle = c;
    g.beginPath();
    g.arc(x, y, 7, 0, Math.PI * 2);
    g.moveTo(x - 7, y);
    g.lineTo(x - 18, y);
    g.moveTo(x + 7, y);
    g.lineTo(x + 18, y);
    g.moveTo(x, y - 7);
    g.lineTo(x, y - 14);
    if (limited) {
      g.moveTo(x - 6, y - 6);
      g.lineTo(x + 6, y + 6);
      g.moveTo(x + 6, y - 6);
      g.lineTo(x - 6, y + 6);
    }
    g.stroke();
  }

  /** Current-value box on the tape's outboard side (side −1 = left of the tape, +1 = right), pointer inward. */
  private valueBox(x: number, y: number, text: string, side: -1 | 1) {
    const g = this.g;
    const w = 74,
      h = 28;
    const x0 = side < 0 ? x - 10 - w : x + 10;
    const xp = side < 0 ? x - 2 : x + 2; // pointer tip on the tape line
    g.beginPath();
    if (side < 0) {
      g.moveTo(x0, y - h / 2);
      g.lineTo(x0 + w, y - h / 2);
      g.lineTo(xp, y);
      g.lineTo(x0 + w, y + h / 2);
      g.lineTo(x0, y + h / 2);
    } else {
      g.moveTo(x0 + w, y - h / 2);
      g.lineTo(x0, y - h / 2);
      g.lineTo(xp, y);
      g.lineTo(x0, y + h / 2);
      g.lineTo(x0 + w, y + h / 2);
    }
    g.closePath();
    g.fillStyle = 'rgba(0,0,0,0.35)';
    g.fill();
    g.strokeStyle = this.hudInk;
    g.stroke();
    g.fillStyle = this.hudInk;
    g.textAlign = 'center';
    this.font(18, 700);
    g.fillText(text, x0 + w / 2, y + 1);
    this.font(14);
  }

  /** Vertical tape: line at x, ticks and labels on the outboard side (side −1 = left, +1 = right). */
  /** scale marks around `value`; the scale ends at `min` (no negative speeds) */
  private tape(x: number, y: number, value: number, step: number, side: -1 | 1, halfH = TAPE_H, min = -Infinity) {
    const g = this.g;
    const pxPer = TAPE_PX / step;
    g.strokeStyle = 'rgba(134,255,106,0.8)';
    g.fillStyle = 'rgba(134,255,106,0.8)';
    g.textAlign = side < 0 ? 'right' : 'left';
    this.font(12, 500);
    g.beginPath();
    g.moveTo(x, y - halfH);
    g.lineTo(x, Math.max(Math.min(y + halfH, y + (value - min) * pxPer), y - halfH));
    const half = step / 2;
    const base = Math.floor(value / half) * half;
    for (let k = -10; k <= 10; k++) {
      const v = base + k * half;
      const yy = y - (v - value) * pxPer;
      if (Math.abs(yy - y) > halfH || v < min - 1e-9) continue;
      const major = Math.abs(v / step - Math.round(v / step)) < 1e-6;
      g.moveTo(x, yy);
      g.lineTo(x + side * (major ? 10 : 5), yy);
      // the value box covers the labels next to the centre
      if (major && Math.abs(yy - y) > 22) g.fillText(`${Math.round(v)}`, x + side * 14, yy);
    }
    g.stroke();
    this.font(14);
  }

  private headingTape(x: number, y: number, hdg: number) {
    const g = this.g;
    g.strokeStyle = this.hudInk;
    g.fillStyle = this.hudInk;
    g.textAlign = 'center';
    const pxPerDeg = 6;
    for (let d = Math.floor(hdg / 5) * 5 - 40; d <= hdg + 40; d += 5) {
      const xx = x + (d - hdg) * pxPerDeg;
      const dd = ((d % 360) + 360) % 360;
      g.beginPath();
      g.moveTo(xx, y + 10);
      g.lineTo(xx, y + (dd % 10 === 0 ? 2 : 6));
      g.stroke();
      if (dd % 10 === 0) g.fillText(dd === 0 ? 'N' : dd === 90 ? 'E' : dd === 180 ? 'S' : dd === 270 ? 'W' : `${dd / 10}`.padStart(2, '0'), xx, y - 8);
    }
    g.fillRect(x - 1, y + 12, 2, 8);
    this.font(16, 700);
    const hdgStr = `${Math.round(((hdg % 360) + 360) % 360)}`.padStart(3, '0');
    if (this.avionicsStyle === 'cn' || this.avionicsStyle === 'f35') {
      g.strokeStyle = this.hudInk;
      g.strokeRect(x - 24, y + 19, 48, 22);
    }
    g.fillText(hdgStr, x, y + 30);
    this.font(14);
  }

  /** HUD graphical Dynamic Launch Zone (DLZ) bar: Rmax, thick Rne no-escape zone, Rmin, sliding range caret & closure. */
  private drawHudDlz(c: CombatPicture, x: number, cy: number, halfH: number, met: boolean): void {
    const g = this.g;
    const rMin = c.rMin ?? 500;
    const scale = Math.max(c.rMax * 1.2, c.range * 1.05, 5000);
    const Y = (r: number) => cy + halfH - Math.max(0, Math.min(1, r / scale)) * (halfH * 2);
    g.save();
    g.strokeStyle = this.hudInk;
    g.lineWidth = 1.25;
    g.beginPath();
    g.moveTo(x, Y(rMin)); g.lineTo(x, Y(c.rMax));
    g.moveTo(x - 5, Y(c.rMax)); g.lineTo(x + 4, Y(c.rMax));
    g.moveTo(x - 5, Y(rMin)); g.lineTo(x + 4, Y(rMin));
    g.stroke();
    // Thick Rne no-escape band
    g.lineWidth = 4;
    g.beginPath(); g.moveTo(x, Y(rMin)); g.lineTo(x, Y(c.rNe)); g.stroke();
    // Target range caret
    const ty = Y(c.range);
    const inNe = c.range <= c.rNe && c.range >= rMin;
    const inMax = c.range <= c.rMax && c.range >= rMin;
    g.fillStyle = inNe ? HOSTILE : inMax ? AMBER : this.hudInk;
    g.beginPath(); g.moveTo(x - 4, ty); g.lineTo(x - 11, ty - 4); g.lineTo(x - 11, ty + 4); g.closePath(); g.fill();
    if (c.closure !== undefined && Number.isFinite(c.closure)) {
      this.font(9.5, 600); g.textAlign = 'right';
      const vc = Math.round(met ? c.closure * 3.6 : c.closure * 1.94384);
      g.fillText(`${vc >= 0 ? '+' : ''}${vc}`, x - 14, ty + 1);
    }
    g.restore();
  }

  /**
   * Air-to-air cannon sight:
   * - Locked target: LCOS lead pipper with range arc (0..1200 m) and SHOOT cue inside range.
   * - Unlocked: perspective EEGS 12 m wingspan funnel curving with ownship G / roll rate.
   */
  private drawCannonSight(f: HudFrame, c: CombatPicture, nosePt: [number, number] | null, W: number, H: number): void {
    if (!c.gunRounds || c.gunRounds <= 0) return;
    const g = this.g;
    if (c.gunLead) {
      const pt = this.project(c.gunLead, f.camera);
      if (pt) {
        const inRange = c.range > 0 && c.range <= 1200;
        const col = inRange ? this.hudInk : FRIEND;
        const r = 13;
        g.save();
        this.circle(pt[0], pt[1], r, col);
        // Inner dot
        g.fillStyle = col;
        g.beginPath(); g.arc(pt[0], pt[1], 2, 0, Math.PI * 2); g.fill();
        // Shrinking clock-face range arc (0..1200 m)
        if (c.range > 0) {
          const frac = Math.max(0.05, Math.min(1, c.range / 1200));
          g.strokeStyle = inRange ? HOSTILE : FRIEND;
          g.lineWidth = 2.2;
          g.beginPath();
          g.arc(pt[0], pt[1], r + 3, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * frac);
          g.stroke();
        }
        if (inRange) {
          this.font(9.5, 700); g.textAlign = 'center'; g.fillStyle = HOSTILE;
          g.fillText('SHOOT', pt[0], pt[1] + r + 13);
        }
        g.restore();
      }
      return;
    }
    // EEGS 12 m wingspan cannon funnel (shown when airborne in DF mode or unlocked close-in A-A)
    if (!nosePt || f.ac.wow > 0) return;
    const gun = f.ac.stores.gun?.data;
    if (!gun) return;
    const showFunnel = c.masterMode === 'df' || (f.ac.obs.V > 60 && !c.seekerDir);
    if (!showFunnel) return;
    const vMuzzle = gun.muzzleVelocity_ms;
    const focalPx = (H / 2) / Math.tan((f.camera.fov * DEG) / 2);
    const wingSpan = 12; // standard fighter 12 m reference wingspan
    const gTurn = (f.ac.obs.nz - 1) * 9.81;
    const roll = f.ac.obs.roll;
    const leftPts: [number, number][] = [];
    const rightPts: [number, number][] = [];
    for (let i = 0; i <= 7; i++) {
      const t = 0.22 + (i / 7) * 0.95; // 0.22s..1.17s time of flight (~220m..1100m)
      const dist = Math.max(120, (vMuzzle + f.ac.obs.V * 0.35) * t);
      const halfPx = ((wingSpan * 0.5) / dist) * focalPx;
      // Gravity drop + ownship acceleration curve shifts funnel tail smoothly
      const dropRad = (0.5 * 9.81 * t * t) / dist;
      const pullRad = (0.5 * gTurn * t * t) / dist;
      const dy = (dropRad + pullRad * Math.cos(roll)) * focalPx;
      const dx = -pullRad * Math.sin(roll) * focalPx;
      const cx = nosePt[0] + dx;
      const cy = nosePt[1] + dy;
      if (cx < 20 || cx > W - 20 || cy < 40 || cy > H - 40) continue;
      leftPts.push([cx - halfPx, cy]);
      rightPts.push([cx + halfPx, cy]);
    }
    if (leftPts.length >= 2) {
      g.save();
      g.strokeStyle = this.hudInk;
      g.globalAlpha = c.masterMode === 'df' ? 0.78 : 0.42;
      g.lineWidth = 1.2;
      for (const pts of [leftPts, rightPts]) {
        g.beginPath();
        pts.forEach(([px, py], i) => (i ? g.lineTo(px, py) : g.moveTo(px, py)));
        g.stroke();
      }
      g.restore();
    }
  }

  /** Russian ILS-31 / ShKAI semicircular roll/bank scale arc below HUD center. */
  private russianBankArc(cx: number, cy: number, radius: number, roll: number): void {
    const g = this.g;
    g.save();
    g.strokeStyle = this.hudInk;
    g.globalAlpha = 0.7;
    g.lineWidth = 1.25;
    g.beginPath();
    g.arc(cx, cy, radius, Math.PI / 2 - 60 * DEG, Math.PI / 2 + 60 * DEG);
    g.stroke();
    for (const deg of [-60, -45, -30, -15, 0, 15, 30, 45, 60]) {
      const a = Math.PI / 2 + deg * DEG;
      const len = deg % 30 === 0 ? 8 : 4.5;
      g.beginPath();
      g.moveTo(cx + Math.cos(a) * radius, cy + Math.sin(a) * radius);
      g.lineTo(cx + Math.cos(a) * (radius + len), cy + Math.sin(a) * (radius + len));
      g.stroke();
    }
    const clampedRoll = Math.max(-60 * DEG, Math.min(60 * DEG, roll));
    const ra = Math.PI / 2 + clampedRoll;
    const px = cx + Math.cos(ra) * (radius - 2), py = cy + Math.sin(ra) * (radius - 2);
    g.fillStyle = this.hudInk;
    g.beginPath();
    g.moveTo(px, py);
    g.lineTo(cx + Math.cos(ra - 0.05) * (radius - 10), cy + Math.sin(ra - 0.05) * (radius - 10));
    g.lineTo(cx + Math.cos(ra + 0.05) * (radius - 10), cy + Math.sin(ra + 0.05) * (radius - 10));
    g.closePath();
    g.fill();
    g.restore();
  }

  /** Chinese J-20 wide-angle diffraction HUD framing brackets. */
  private chineseDiffractionFrame(cx: number, cy: number, rx: number, ry: number): void {
    const g = this.g;
    g.save();
    g.strokeStyle = this.hudInk;
    g.globalAlpha = 0.35;
    g.lineWidth = 1.4;
    const len = 14;
    g.beginPath();
    for (const [sx, sy] of [[-1, -1], [1, -1], [-1, 1], [1, 1]] as const) {
      const x = cx + sx * rx, y = cy + sy * ry;
      g.moveTo(x - sx * len, y); g.lineTo(x, y); g.lineTo(x, y - sy * len);
    }
    g.stroke();
    g.restore();
  }
}
