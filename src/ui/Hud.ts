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
import { KMH, KT, FT, RAD, DEG, smoothstep } from '../sim/units';
import { nedToThree } from '../render/frames';
import { Vec3 } from '../sim/math/vec3';
import type { Contact } from '../app/BattleView';
import { actionKey } from '../input/bindings';

export type HudUnits = 'metric' | 'imperial';

export interface HudFrame {
  ac: Aircraft;
  camera: THREE.PerspectiveCamera;
  /** directions (NED unit vectors) */
  nose: Vec3;
  velocity: Vec3;
  aim: Vec3 | null;
  mode: 'MOUSE AIM' | 'FULL REAL';
  view: string;
  fps: number;
  paused: boolean;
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
  /** the player's radar picture (B-scope, bottom left) and radar warning receiver (bottom right) */
  radar: RadarPicture | null;
  rwr: readonly { az: number; locked: boolean; name: string }[];
  combat?: CombatPicture | null;
}

export interface CombatPicture {
  name: string; count: number; guidance: string; status: string; ready: boolean; target: string;
  flight: string; incoming: number; kills: number; notice: string;
  seekerState: 'off' | 'preparing' | 'search' | 'track' | 'locked';
  seekerProgress: number; seekerDir: Vec3 | null; seekerFov: number;
  range: number; suggestedRange: number; marginal: boolean;
  flares: number; chaff: number;
  cue: string; offAxis: number;
  /** the helmet sight: fitted and switched on, fitted and off, or not fitted */
  hmd: 'on' | 'off' | 'none';
  hmdDir: Vec3 | null; hmdLimit: number; hmdWithinLimit: boolean;
  gunRounds: number | null; gunFiring: boolean; gunLead: Vec3 | null;
  countermeasureMode: string; countermeasureProgram: string;
  defense: string; warningSource: string;
  defenseAdvice: string;
  warnings: readonly { az: number; source: string }[];
  scenario: { title: string; goal: string; state: string; progress: string } | null;
}

export interface RadarPicture {
  name: string;
  on: boolean;
  /** search volume half-angle (rad) and the display's range scale (m) */
  az: number;
  scale: number;
  mode: string; source: string; scanAz: number; scanEl: number; scanWidth: number; elevation: number; narrow: boolean;
  channels: number; maxChannels: number;
  tracks: readonly { az: number; range: number; radar: boolean; irst: boolean; locked: boolean; hostile: boolean; selected: boolean; quality: number; coasting: boolean }[];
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

export class Hud {
  readonly canvas: HTMLCanvasElement;
  private readonly g: CanvasRenderingContext2D;
  units: HudUnits = 'metric';
  private dpr = 1;
  private readonly v = new THREE.Vector3();
  private readonly d = new Vec3();
  private readonly qInv = new THREE.Quaternion();

  constructor(parent: HTMLElement) {
    this.canvas = document.createElement('canvas');
    this.canvas.className = 'hud';
    parent.appendChild(this.canvas);
    this.g = this.canvas.getContext('2d')!;
    this.resize();
    window.addEventListener('resize', () => this.resize());
  }

  resize(): void {
    this.dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.canvas.width = Math.floor(window.innerWidth * this.dpr);
    this.canvas.height = Math.floor(window.innerHeight * this.dpr);
  }

  /** Screen position (CSS px) of a world direction, or null if behind the camera. */
  private project(dir: Vec3, cam: THREE.PerspectiveCamera): [number, number] | null {
    nedToThree(dir.x, dir.y, dir.z, this.v).multiplyScalar(1e4);
    this.v.project(cam);
    if (this.v.z > 1 || this.v.z < -1) return null;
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
    g.lineWidth = 1.5;
    g.lineCap = 'round';
    this.font(14);
    g.textBaseline = 'middle';
    g.shadowColor = 'rgba(0,0,0,0.55)';
    g.shadowBlur = 3;
    const o = f.ac.obs;
    const cx = W / 2,
      cy = H / 2;
    const met = this.units === 'metric';
    // cockpit view: symbology stays above the glareshield (its lip is ~14° below the boresight), the readouts
    // that normally sit below the tapes move above them, the status flags under the heading tape
    const cockpit = f.view === 'cockpit';
    const lipY = cy + (H / 2) * (Math.tan(13 * DEG) / Math.tan(((f.camera.fov / 2) * Math.PI) / 180));
    const tapeH = cockpit ? 110 : TAPE_H;
    if (cockpit) {
      g.save();
      g.beginPath();
      g.rect(0, 0, W, lipY);
      g.clip();
    }

    this.ladder(f, cx, cy, H);
    this.contacts(f, cx, cy, W, H);

    // ---- markers ----
    const nose = this.project(f.nose, f.camera);
    if (nose) this.cross(nose[0], nose[1], 12, GREEN);
    const fpm = this.project(f.velocity, f.camera);
    if (fpm && o.V > 5) {
      // limited to the field between the tapes, as a real HUD limits it to its glass: in a hard turn the lagging chase
      // view put it on the readouts below the speed tape. Held at the edge, it is crossed out
      const dx = fpm[0] - cx,
        dy = fpm[1] - cy;
      const k = Math.max(Math.abs(dx) / (TAPE_X - 40), Math.abs(dy) / (tapeH + 10), 1);
      this.fpm(cx + dx / k, cy + dy / k, GREEN, k > 1);
    }
    if (f.aim) {
      const a = this.project(f.aim, f.camera);
      if (a) this.circle(a[0], a[1], 14, '#ffffff');
    }
    const seeker = f.combat;
    // helmet sight: a small box where the pilot looks. In Mouse Aim it sits on the aim circle until the head is turned
    // (free look), so it is drawn only once it leaves it; past the helmet's limit it turns amber
    if (seeker?.hmdDir && !(f.aim && f.aim.dot(seeker.hmdDir) > Math.cos(1.5 * DEG))) {
      const point = this.project(seeker.hmdDir, f.camera);
      if (point) {
        const colour = seeker.hmdWithinLimit ? '#ffffff' : AMBER;
        g.strokeStyle = colour; g.strokeRect(point[0] - 10, point[1] - 10, 20, 20);
        this.font(10); g.fillStyle = colour; g.textAlign = 'center';
        // above the box: a contact under the sight has its own labels below
        if (!seeker.hmdWithinLimit) g.fillText(`LIMIT ${seeker.hmdLimit.toFixed(0)}°`, point[0], point[1] - 15);
        else if (seeker.offAxis >= 10) g.fillText(`${seeker.offAxis.toFixed(0)}°`, point[0], point[1] - 15);
      }
    }
    if (seeker?.gunLead) {
      const point = this.project(seeker.gunLead, f.camera);
      if (point) { this.circle(point[0], point[1], 8, FRIEND); this.cross(point[0], point[1], 3, FRIEND); }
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
    const xs = cx - TAPE_X;
    const spd = met ? o.cas / KMH : o.cas / KT;
    this.tape(xs, cy, spd, met ? 50 : 20, -1, tapeH, 0);
    this.valueBox(xs, cy, `${Math.round(spd)}`, -1);
    g.fillStyle = GREEN;
    g.textAlign = 'right';
    this.font(11);
    g.fillText(met ? 'IAS km/h' : 'IAS kt', xs, cy - tapeH - 14);
    this.font(14);
    g.fillText(`M ${o.mach.toFixed(2)}`, xs, cy + tapeH + 16);
    g.fillText(`TAS ${Math.round(met ? o.tas / KMH : o.tas / KT)}`, xs, cy + tapeH + 34);

    // ---- altitude (right) ----
    const xa = cx + TAPE_X;
    const alt = met ? o.alt : o.alt / FT;
    this.tape(xa, cy, alt, met ? 100 : 500, 1, tapeH, 0);
    this.valueBox(xa, cy, `${Math.round(alt)}`, 1);
    g.fillStyle = GREEN;
    g.textAlign = 'left';
    this.font(11);
    g.fillText(met ? 'ALT m' : 'ALT ft', xa, cy - tapeH - 14);
    this.font(14);
    const vs = met ? o.vs : (o.vs / FT) * 60;
    g.fillText(`VS ${vs >= 0 ? '+' : ''}${Math.round(vs)}${met ? ' m/s' : ' fpm'}`, xa, cy + tapeH + 16);
    g.fillText(`AGL ${Math.round(met ? o.agl : o.agl / FT)}`, xa, cy + tapeH + 34);

    // ---- heading (top) ----
    this.headingTape(cx, 46, o.heading * RAD);

    // ---- G / AoA (left, below the speed readouts; above the tape label in the cockpit) ----
    const yb = cockpit ? cy - tapeH - 116 : cy + tapeH + 66;
    const gCol = o.nz > f.ac.data.fcs.limits.nzMax + 0.05 || o.nz < f.ac.data.fcs.limits.nzMin - 0.05 ? RED : GREEN;
    g.textAlign = 'right';
    g.fillStyle = gCol;
    this.font(18);
    g.fillText(`G ${o.nz.toFixed(1)}`, xs, yb);
    this.font(13);
    g.fillStyle = GREEN;
    g.fillText(`max ${f.gMax.toFixed(1)}`, xs, yb + 20);
    // α and β need airflow: blank below 15 m/s (a hovering STOVL jet, a slow taxi)
    const airData = o.V >= 15;
    const aoa = o.alpha * RAD;
    g.fillStyle = airData && aoa > f.ac.fcs.alphaLimit(o.mach, f.limiterOn) * RAD - 1 ? AMBER : GREEN;
    this.font(18);
    g.fillText(airData ? `α ${aoa.toFixed(1)}°` : 'α —', xs, yb + 46);
    this.font(13);
    g.fillStyle = GREEN;
    g.fillText(airData ? `β ${(o.beta * RAD).toFixed(1)}°` : 'β —', xs, yb + 66);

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
    const pw = f.ac.engines[0].power;
    g.fillText(`N ${Math.round(pw <= 50 ? 70 + 0.6 * pw : 100)}%  T ${(o.thrust / 1000).toFixed(0)} kN`, xa, yb + 20);
    g.fillStyle = o.fuelFraction < 0.1 ? RED : o.fuelFraction < 0.2 ? AMBER : GREEN;
    this.font(14);
    g.fillText(`FUEL ${Math.round(met ? o.fuel : o.fuel / 0.45359237)} ${met ? 'kg' : 'lb'}`, xa, yb + 46);
    this.font(13);
    g.fillText(`${Math.round(o.fuelFraction * 100)}%`, xa, yb + 66);

    // ---- status ----
    const flags: [string, string][] = [];
    flags.push([f.mode, GREEN]);
    if (!f.limiterOn) flags.push(['AOA LIM OFF', AMBER]);
    const ls = f.ac.lift;
    if (ls && ls.conv > 0) {
      const sw = f.ac.data.propulsion.engines[ls.engineIndex].tvc?.pitchEffector;
      const noz = sw ? Math.round(f.ac.effPos[f.ac.effectorIds.indexOf(sw)] * RAD) : 0;
      flags.push(ls.conv >= 1 ? [`STOVL · NOZ ${noz}°`, GREEN] : [`STOVL ${Math.round(ls.conv * 100)}% · NOZ ${noz}°`, AMBER]);
      if (f.ac.fcs.status.hoverMode) flags.push(['HOVER', GREEN]);
    }
    if (f.ac.cmd.gearDown || f.ac.gearPos > 0) flags.push([f.ac.gearPos >= 1 ? 'GEAR DN' : 'GEAR TRANS', f.ac.gearPos >= 1 ? GREEN : AMBER]);
    if (f.ac.cmd.flaps > 0) flags.push([`FLAPS ${Math.round(f.ac.cmd.flaps * 100)}%`, GREEN]);
    if (f.ac.cmd.speedbrake > 0) flags.push(['SPD BRK', AMBER]);
    if (f.ac.stores.bays.some((b) => b.open > 0)) flags.push(['BAYS OPEN', AMBER]);
    if (f.parkingBrake) flags.push(['PARK BRK', AMBER]);
    else if (f.ac.cmd.brakeL > 0 || f.ac.cmd.brakeR > 0) flags.push(['BRAKES', AMBER]);
    // α is meaningless while rolling slowly on the wheels, and no stall threatens a jet held up by its lift system (STOVL
    // hover law): no AoA/stall cautions there
    const alphaValid = airData && !(f.ac.wow > 0 && o.V < 40) && !f.ac.fcs.status.hoverMode;
    if (alphaValid && f.ac.fcs.status.alphaLimiting) flags.push(['AOA LIMIT', AMBER]);
    if (f.ac.fcs.status.gLimiting) flags.push(['G LIMIT', AMBER]);
    if (alphaValid && o.alpha * RAD > 30 && o.V < 150) flags.push(['STALL', RED]);
    if (f.paused) flags.push(['PAUSED', AMBER]);
    if (cockpit) g.restore();
    this.radarScope(f.radar, H);
    this.rwrScope(f.rwr, W, H);
    g.textAlign = 'center';
    this.font(14);
    flags.forEach(([t, c], i) => {
      g.fillStyle = c;
      g.fillText(t, cx, cockpit ? (f.combat?.incoming ? 136 : 92) + i * 19 : H - 70 - (flags.length - 1 - i) * 19);
    });
    if (f.message) {
      this.font(22, 700);
      g.fillStyle = RED;
      g.fillText(f.message, cx, cy - 150);
    }
    if (f.hint) {
      this.font(12, 500);
      g.fillStyle = 'rgba(255,255,255,0.7)';
      g.fillText(f.hint, cx, H - 36);
    }
    if (f.coach && f.coachAlpha > 0) {
      this.font(14, 600);
      g.fillStyle = AMBER;
      g.globalAlpha = f.coachAlpha;
      g.fillText(f.coach, cx, H - 54);
      g.globalAlpha = 1;
    }
    this.font(14);
    g.textAlign = 'right';
    g.fillStyle = 'rgba(255,255,255,0.75)';
    g.fillText(`${f.fps.toFixed(0)} FPS  ${f.view.toUpperCase()}`, W - 14, 18);
    this.combatStatus(f, W, H);
    g.shadowBlur = 0;
  }

  private combatStatus(f: HudFrame, W: number, H: number): void {
    const c = f.combat;
    if (!c) return;
    const g = this.g;
    const maxWidth = Math.min(340, W * 0.4);
    g.textAlign = 'left';
    this.font(14);
    g.fillStyle = GREEN;
    g.fillText(`${c.name} ×${c.count}  ${c.guidance}${c.hmd === 'none' ? '' : `  HMD ${c.hmd.toUpperCase()}`}`, 18, 28, maxWidth);
    this.font(12);
    g.fillStyle = c.ready ? GREEN : AMBER;
    g.fillText(`${c.status}${c.ready && c.target ? ` · ${c.target}` : ''}`, 18, 49, maxWidth);
    g.fillStyle = 'rgba(255,255,255,0.8)';
    g.fillText(this.seekerHint(c), 18, 69, maxWidth);
    g.fillStyle = AMBER;
    if (c.range > 0 && c.suggestedRange > 0) {
      g.fillStyle = c.marginal ? AMBER : GREEN;
      g.fillText(`${(c.range / 1000).toFixed(1)} km / EST ${(c.suggestedRange / 1000).toFixed(1)} km${c.marginal ? ' — LONG SHOT' : ''}`, 18, 89, maxWidth);
    }
    g.fillStyle = 'rgba(255,255,255,0.8)';
    g.fillText(`${actionKey('countermeasures')}  FLR ${c.flares} · CHAFF ${c.chaff}`, 18, 109, maxWidth);
    g.fillText(`${c.countermeasureMode} · ${c.countermeasureProgram}`, 18, 126, maxWidth);
    g.fillStyle = c.gunFiring ? AMBER : GREEN;
    g.fillText(c.gunRounds === null ? 'NO CANNON' : `GUN ${c.gunRounds} · Mouse left / Ctrl`, 18, 146, maxWidth);
    this.font(10); g.fillStyle = '#d0d8df'; g.fillText(c.defense, 18, 164, maxWidth);
    if (c.flight) { g.fillStyle = AMBER; g.fillText(c.flight, 18, 184, maxWidth); }
    if (c.notice) { this.font(17, 700); g.fillStyle = c.notice === 'TARGET DESTROYED' ? HOSTILE : AMBER; g.fillText(c.notice, 18, 211, maxWidth); }
    this.font(12);
    g.textAlign = 'right';
    const d = f.ac.damage;
    g.fillStyle = GREEN;
    g.fillText(`KILLS ${c.kills}`, W - 18, 43, maxWidth);
    this.damageDiagram(f.ac, W - 86, 118);
    g.textAlign = 'right'; this.font(11);
    const alerts = d.modules.filter((m) => m.detached || m.fire > 0 || m.health < 0.35).map((m) => `${m.label.toUpperCase()} ${m.detached ? 'LOST' : m.fire > 0 ? 'FIRE' : m.health <= 0 ? 'OUT' : 'DAMAGED'}`);
    if (d.leakRate > 0.1) alerts.push('FUEL LEAK');
    g.fillStyle = AMBER;
    alerts.slice(0, 4).forEach((t, i) => g.fillText(t, W - 18, 190 + i * 17, maxWidth));
    if (d.modules.some((m) => m.fire > 0)) g.fillText(`${actionKey('extinguish')} EXTINGUISH · ${d.extinguishers}`, W - 18, 266, maxWidth);
    if (c.incoming) {
      g.textAlign = 'center'; g.fillStyle = RED; this.font(18, 700);
      g.fillText(`${c.warningSource} — MISSILE ×${c.incoming}`, W / 2, 105, W * 0.5);
      if (c.defenseAdvice) { this.font(11); g.fillStyle = AMBER; g.fillText(`${actionKey('countermeasures')} · ${c.defenseAdvice}`, W / 2, 124, W * 0.5); }
    }
    for (const warning of c.warnings) {
      const cx = W - 104, cy = H - 128, x = cx + Math.sin(warning.az) * 65, y = cy - Math.cos(warning.az) * 65;
      g.fillStyle = warning.source === 'rwr' ? RED : AMBER; g.textAlign = 'center'; this.font(12, 700); g.fillText('▲', x, y);
    }
    if (c.scenario) {
      const mission = c.scenario;
      g.textAlign = 'center'; this.font(11, 600); g.fillStyle = mission.state === 'failed' ? RED : mission.state === 'complete' ? GREEN : '#e8edf2';
      const title = mission.state === 'running' ? mission.title : `${mission.state.toUpperCase()} · ${actionKey('respawn')} retry · ${actionKey('menu')} setup`;
      g.fillText(title, W / 2, H - 146, Math.min(650, W - 460));
      this.font(10, 500); g.fillText(mission.progress || mission.goal, W / 2, H - 127, Math.min(760, W - 460));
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
    const helmet = c.guidance === 'IR' && c.hmd === 'on';
    // radar-guided rounds need a radar track first (STT, or a TWS pick for ARH), which the circle alone does not give
    const radar = c.guidance !== 'IR' && /RADAR LOCK|STT/.test(c.status);
    if (c.seekerState === 'off') {
      if (c.guidance === 'IR' && c.hmd === 'off') return `${k('seeker')} seeker · ${k('hmd')} helmet sight · ${k('weapon')} select`;
      if (c.guidance !== 'IR') return `${k('lock')} radar lock · ${k('seeker')} seeker · ${k('weapon')} select`;
      return `${k('seeker')} seeker · ${k('fireMissile')} launch · ${k('weapon')} select`;
    }
    if (c.seekerState === 'locked') return `${k('fireMissile')} launch${helmet ? ` (${k('freeLook')} may be released)` : ''} · ${k('seeker')} seeker off`;
    if (radar) return `${k('lock')} radar lock (or TWS + [ / ] for ARH) · ${k('weapon')} select`;
    if (helmet) return `look at the target (hold ${k('freeLook')} + mouse): the circle follows`;
    return `put the target in the circle · ${k('seeker')} seeker off`;
  }

  /** A module silhouette replaces the old whole-aircraft health percentage. */
  private damageDiagram(ac: Aircraft, x: number, y: number): void {
    const g = this.g, d = ac.damage;
    const part = (id: string, points: number[][]) => {
      const m = d.module(id);
      g.fillStyle = m.detached || m.health <= 0 ? '#151915' : m.fire > 0 ? '#ff783e' : m.health < 0.35 ? '#e95543' : m.health < 0.75 ? '#edbf52' : 'rgba(120,220,150,0.15)';
      g.strokeStyle = m.health < 0.75 ? '#ffc888' : 'rgba(165,220,180,0.8)';
      g.lineWidth = 1;
      g.beginPath(); points.forEach(([px, py], i) => i ? g.lineTo(x + px, y + py) : g.moveTo(x + px, y + py));
      g.closePath(); g.fill(); g.stroke();
    };
    part('fuselage', [[0, -49], [8, -30], [11, 31], [0, 39], [-11, 31], [-8, -30]]);
    part('leftWing', [[-7, -13], [-57, 22], [-49, 31], [-8, 15]]);
    part('rightWing', [[7, -13], [57, 22], [49, 31], [8, 15]]);
    part('leftTail', [[-9, 21], [-29, 40], [-12, 36]]);
    part('rightTail', [[9, 21], [29, 40], [12, 36]]);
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
      const col = c.hostile ? HOSTILE : FRIEND;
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
        if (c.locked || c.selected || c.coasting) g.fillText(`${c.coasting ? 'MEM' : c.locked ? 'LOCK' : 'SELECT'}  Vc ${Math.round(c.closure * 3.6)}`, p[0], p[1] + s + 23);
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
   * The radar's B-scope, bottom left: azimuth across (± the search volume), range up (the scale in km at the top).
   * Radar tracks are filled squares, IRST-only ones open triangles, the lock a diamond.
   */
  private radarScope(r: RadarPicture | null, H: number): void {
    if (!r) return;
    const g = this.g;
    const x0 = 16,
      y0 = H - 236,
      w = 216,
      h = 182;
    g.fillStyle = 'rgba(0,12,4,0.35)';
    g.fillRect(x0, y0, w, h);
    g.strokeStyle = 'rgba(134,255,106,0.55)';
    g.lineWidth = 1;
    g.strokeRect(x0, y0, w, h);
    g.beginPath();
    for (const k of [0.25, 0.5, 0.75]) {
      g.moveTo(x0, y0 + h * k);
      g.lineTo(x0 + 6, y0 + h * k);
      g.moveTo(x0 + w * k, y0 + h);
      g.lineTo(x0 + w * k, y0 + h - 6);
    }
    g.stroke();
    this.font(10, 600);
    g.fillStyle = GREEN;
    g.textAlign = 'left';
    g.fillText(`${r.name}  ${Math.round(r.scale / 1000)} km`, x0 + 4, y0 - 26);
    g.fillText(`${r.source.toUpperCase()} · ${r.mode} · ${r.narrow ? 'NARROW' : 'WIDE'}`, x0 + 4, y0 - 10);
    g.fillText(`EL ${(r.elevation / DEG).toFixed(0)}° · DL ${r.channels}/${r.maxChannels} · 1/2/3`, x0 + 4, y0 + h + 13);
    if (r.on && !r.mode.startsWith('STT')) {
      const x = x0 + w / 2 + r.scanAz / r.az * w / 2;
      g.strokeStyle = 'rgba(134,255,106,.35)'; g.beginPath(); g.moveTo(x, y0); g.lineTo(x, y0 + h); g.stroke();
      const edge = r.scanWidth / r.az * w / 2;
      g.strokeRect(x0 + w / 2 - edge, y0, edge * 2, h);
    }
    if (!r.on) {
      g.textAlign = 'center';
      g.fillStyle = AMBER;
      this.font(13, 700);
      g.fillText('RADAR OFF', x0 + w / 2, y0 + h / 2);
    }
    for (const t of r.tracks) {
      if (t.range > r.scale) continue;
      const x = x0 + w / 2 + (t.az / r.az) * (w / 2),
        y = y0 + h - (t.range / r.scale) * h;
      if (x < x0 || x > x0 + w) continue;
      g.fillStyle = g.strokeStyle = t.hostile ? HOSTILE : FRIEND;
      g.globalAlpha = Math.max(0.25, t.quality); g.setLineDash(t.coasting ? [3, 3] : []);
      g.beginPath();
      if (t.locked) {
        g.moveTo(x, y - 7);
        g.lineTo(x + 7, y);
        g.lineTo(x, y + 7);
        g.lineTo(x - 7, y);
        g.closePath();
        g.stroke();
        g.fillRect(x - 2, y - 2, 4, 4);
      } else if (t.radar) g.fillRect(x - 3, y - 3, 6, 6);
      else {
        g.moveTo(x, y - 4);
        g.lineTo(x + 4, y + 3);
        g.lineTo(x - 4, y + 3);
        g.closePath();
        g.stroke();
      }
      if (t.selected) { g.strokeRect(x - 8, y - 8, 16, 16); }
      g.globalAlpha = 1; g.setLineDash([]);
    }
    g.lineWidth = 1.5;
    this.font(14);
  }

  /** The radar warning receiver, bottom right: emitters at their bearing off the nose (ahead = up); a lock in red. */
  private rwrScope(threats: HudFrame['rwr'], W: number, H: number): void {
    const g = this.g;
    const cx = W - 104,
      cy = H - 128,
      R = 78;
    g.fillStyle = 'rgba(0,12,4,0.35)';
    g.beginPath();
    g.arc(cx, cy, R, 0, Math.PI * 2);
    g.fill();
    g.strokeStyle = 'rgba(134,255,106,0.45)';
    g.lineWidth = 1;
    g.beginPath();
    g.arc(cx, cy, R, 0, Math.PI * 2);
    g.moveTo(cx - 5, cy);
    g.lineTo(cx + 5, cy);
    g.moveTo(cx, cy - 5);
    g.lineTo(cx, cy + 5);
    g.stroke();
    this.font(10, 600);
    g.textAlign = 'center';
    g.fillStyle = GREEN;
    g.fillText('RWR', cx, cy + R + 14);
    const placed: { az: number; r: number }[] = [];
    for (const t of threats) {
      // emitters close in bearing are stacked inward so their labels stay readable
      let rr = 0.72;
      while (placed.some((p) => Math.abs(Math.atan2(Math.sin(p.az - t.az), Math.cos(p.az - t.az))) < 0.35 && Math.abs(p.r - rr) < 0.1) && rr > 0.2) rr -= 0.22;
      placed.push({ az: t.az, r: rr });
      const x = cx + rr * R * Math.sin(t.az),
        y = cy - rr * R * Math.cos(t.az);
      g.fillStyle = t.locked ? RED : AMBER;
      g.fillText(t.name, x, y + 4);
      if (t.locked) {
        g.strokeStyle = RED;
        g.beginPath();
        g.arc(x, y, 12, 0, Math.PI * 2);
        g.stroke();
      }
    }
    if (threats.some((t) => t.locked)) {
      g.fillStyle = RED;
      this.font(13, 700);
      g.fillText('LOCK', cx, cy - R - 10);
    }
    g.lineWidth = 1.5;
    this.font(14);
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
    g.strokeStyle = GREEN;
    g.fillStyle = GREEN;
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
    g.strokeStyle = GREEN;
    g.stroke();
    g.fillStyle = GREEN;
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
    g.strokeStyle = GREEN;
    g.fillStyle = GREEN;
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
    g.fillText(`${Math.round(((hdg % 360) + 360) % 360)}`.padStart(3, '0'), x, y + 30);
    this.font(14);
  }
}
