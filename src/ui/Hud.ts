/**
 * HUD overlay (Canvas 2D): speed/Mach tape, altitude/VS tape, heading tape, G and AoA, throttle/AB,
 * fuel, aim circle (mouse aim direction), nose cross (actual nose), flight-path marker, status flags.
 * Units: metric (km/h, m, m/s) or imperial (kt, ft, ft/min).
 */
import * as THREE from 'three';
import type { Aircraft } from '../sim/Aircraft';
import { KMH, KT, FT, RAD } from '../sim/units';
import { nedToThree } from '../render/frames';
import type { Vec3 } from '../sim/math/vec3';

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
  message: string;
}

const GREEN = '#86ff6a';
const AMBER = '#ffcf4a';
const RED = '#ff5a4a';

export class Hud {
  readonly canvas: HTMLCanvasElement;
  private readonly g: CanvasRenderingContext2D;
  units: HudUnits = 'metric';
  private dpr = 1;
  private readonly v = new THREE.Vector3();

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

  draw(f: HudFrame): void {
    const g = this.g;
    const W = window.innerWidth,
      H = window.innerHeight;
    g.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    g.clearRect(0, 0, W, H);
    g.lineWidth = 1.5;
    g.font = '600 14px ui-monospace, "SF Mono", Menlo, monospace';
    g.textBaseline = 'middle';
    g.shadowColor = 'rgba(0,0,0,0.55)';
    g.shadowBlur = 3;
    const o = f.ac.obs;
    const cx = W / 2,
      cy = H / 2;
    const met = this.units === 'metric';

    // ---- markers ----
    const nose = this.project(f.nose, f.camera);
    if (nose) this.cross(nose[0], nose[1], 12, GREEN);
    const fpm = this.project(f.velocity, f.camera);
    if (fpm && o.V > 5) this.fpm(fpm[0], fpm[1], GREEN);
    if (f.aim) {
      const a = this.project(f.aim, f.camera);
      if (a) this.circle(a[0], a[1], 14, '#ffffff');
    }
    if (f.showStick) {
      g.strokeStyle = 'rgba(255,255,255,0.35)';
      g.beginPath();
      g.arc(cx, cy, 90, 0, Math.PI * 2);
      g.stroke();
      this.circle(cx + f.stickX * 90, cy + f.stickY * 90, 6, '#ffffff');
    }

    // ---- speed (left) ----
    const ias = o.cas;
    const spd = met ? ias / KMH : ias / KT;
    this.box(cx - 330, cy, `${Math.round(spd)}`, met ? 'IAS km/h' : 'IAS kt', GREEN);
    g.fillStyle = GREEN;
    g.textAlign = 'right';
    g.fillText(`M ${o.mach.toFixed(2)}`, cx - 288, cy + 36);
    g.fillText(`TAS ${Math.round(met ? o.tas / KMH : o.tas / KT)}`, cx - 288, cy + 56);
    this.tape(cx - 300, cy, spd, met ? 50 : 20, true);

    // ---- altitude (right) ----
    const alt = met ? o.alt : o.alt / FT;
    this.box(cx + 330, cy, `${Math.round(alt)}`, met ? 'ALT m' : 'ALT ft', GREEN);
    const vs = met ? o.vs : (o.vs / FT) * 60;
    g.textAlign = 'left';
    g.fillStyle = GREEN;
    g.fillText(`VS ${vs >= 0 ? '+' : ''}${Math.round(vs)}${met ? ' m/s' : ' fpm'}`, cx + 288, cy + 36);
    g.fillText(`AGL ${Math.round(met ? o.agl : o.agl / FT)}`, cx + 288, cy + 56);
    this.tape(cx + 300, cy, alt, met ? 200 : 500, false);

    // ---- heading (top) ----
    this.headingTape(cx, 46, o.heading * RAD);

    // ---- G / AoA (bottom-left) ----
    const gCol = o.nz > f.ac.data.fcs.limits.nzMax + 0.05 || o.nz < f.ac.data.fcs.limits.nzMin - 0.05 ? RED : GREEN;
    g.textAlign = 'left';
    g.fillStyle = gCol;
    g.font = '600 18px ui-monospace, "SF Mono", Menlo, monospace';
    g.fillText(`G  ${o.nz.toFixed(1)}`, cx - 330, cy + 150);
    g.font = '600 14px ui-monospace, "SF Mono", Menlo, monospace';
    g.fillStyle = GREEN;
    g.fillText(`max ${f.gMax.toFixed(1)}`, cx - 330, cy + 172);
    const aoa = o.alpha * RAD;
    g.fillStyle = aoa > f.ac.fcs.alphaLimit(o.mach, f.limiterOn) * RAD - 1 ? AMBER : GREEN;
    g.font = '600 18px ui-monospace, "SF Mono", Menlo, monospace';
    g.fillText(`α  ${aoa.toFixed(1)}°`, cx - 330, cy + 200);
    g.font = '600 14px ui-monospace, "SF Mono", Menlo, monospace';
    g.fillStyle = GREEN;
    g.fillText(`β ${(o.beta * RAD).toFixed(1)}°`, cx - 330, cy + 222);

    // ---- throttle / fuel (bottom-right) ----
    const lever = f.ac.cmd.throttle;
    const th = f.ac.data.propulsion.throttle;
    const pct = Math.round(Math.min(lever, th.abDetent) / th.abDetent * 100);
    const ab = lever > th.abDetent + 1e-6;
    const abPct = ab ? Math.round(((lever - th.abDetent) / (th.max - th.abDetent)) * 100) : 0;
    g.textAlign = 'right';
    g.fillStyle = ab ? AMBER : GREEN;
    g.font = '600 18px ui-monospace, "SF Mono", Menlo, monospace';
    g.fillText(ab ? `THR AB ${abPct}%` : `THR ${pct}%`, cx + 330, cy + 150);
    g.font = '600 14px ui-monospace, "SF Mono", Menlo, monospace';
    g.fillStyle = GREEN;
    const pw = f.ac.engines[0].power;
    g.fillText(`N ${Math.round(pw <= 50 ? 70 + 0.6 * pw : 100)}%  T ${(o.thrust / 1000).toFixed(0)} kN`, cx + 330, cy + 172);
    const fuelCol = o.fuelFraction < 0.1 ? RED : o.fuelFraction < 0.2 ? AMBER : GREEN;
    g.fillStyle = fuelCol;
    g.fillText(`FUEL ${Math.round(met ? o.fuel : o.fuel / 0.45359237)} ${met ? 'kg' : 'lb'} ${Math.round(o.fuelFraction * 100)}%`, cx + 330, cy + 200);

    // ---- status ----
    const flags: [string, string][] = [];
    flags.push([f.mode, GREEN]);
    if (!f.limiterOn) flags.push(['AOA LIM OFF', AMBER]);
    if (f.ac.cmd.gearDown || f.ac.gearPos > 0) flags.push([f.ac.gearPos >= 1 ? 'GEAR DN' : 'GEAR TRANS', f.ac.gearPos >= 1 ? GREEN : AMBER]);
    if (f.ac.cmd.flaps > 0) flags.push([`FLAPS ${Math.round(f.ac.cmd.flaps * 100)}%`, GREEN]);
    if (f.ac.cmd.speedbrake > 0) flags.push(['SPD BRK', AMBER]);
    if (f.parkingBrake) flags.push(['PARK BRK', AMBER]);
    else if (f.ac.cmd.brakeL > 0 || f.ac.cmd.brakeR > 0) flags.push(['BRAKES', AMBER]);
    if (f.ac.wow > 0) flags.push(['WOW', GREEN]);
    // α is meaningless while rolling slowly on the wheels: no AoA/stall cautions there
    const alphaValid = !(f.ac.wow > 0 && o.V < 40);
    if (alphaValid && f.ac.fcs.status.alphaLimiting) flags.push(['AOA LIMIT', AMBER]);
    if (f.ac.fcs.status.gLimiting) flags.push(['G LIMIT', AMBER]);
    if (alphaValid && o.alpha * RAD > 30 && o.V < 150) flags.push(['STALL', RED]);
    if (f.paused) flags.push(['PAUSED', AMBER]);
    g.textAlign = 'center';
    flags.forEach(([t, c], i) => {
      g.fillStyle = c;
      g.fillText(t, cx, H - 90 + i * 0 - (flags.length - 1 - i) * 20);
    });
    if (f.message) {
      g.font = '700 22px ui-monospace, "SF Mono", Menlo, monospace';
      g.fillStyle = RED;
      g.fillText(f.message, cx, cy - 140);
      g.font = '600 14px ui-monospace, "SF Mono", Menlo, monospace';
    }
    g.textAlign = 'right';
    g.fillStyle = 'rgba(255,255,255,0.75)';
    g.fillText(`${f.fps.toFixed(0)} FPS  ${f.view.toUpperCase()}`, W - 14, 18);
    g.shadowBlur = 0;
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

  private fpm(x: number, y: number, c: string) {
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
    g.stroke();
  }

  private box(x: number, y: number, text: string, label: string, c: string) {
    const g = this.g;
    g.strokeStyle = c;
    g.fillStyle = 'rgba(0,0,0,0.25)';
    g.fillRect(x - 46, y - 16, 92, 32);
    g.strokeRect(x - 46, y - 16, 92, 32);
    g.fillStyle = c;
    g.textAlign = 'center';
    g.font = '700 18px ui-monospace, "SF Mono", Menlo, monospace';
    g.fillText(text, x, y + 1);
    g.font = '600 11px ui-monospace, "SF Mono", Menlo, monospace';
    g.fillText(label, x, y - 26);
    g.font = '600 14px ui-monospace, "SF Mono", Menlo, monospace';
  }

  private tape(x: number, y: number, value: number, step: number, left: boolean) {
    const g = this.g;
    const pxPer = 40 / step;
    g.strokeStyle = 'rgba(134,255,106,0.8)';
    g.fillStyle = 'rgba(134,255,106,0.8)';
    g.textAlign = left ? 'right' : 'left';
    g.font = '500 12px ui-monospace, "SF Mono", Menlo, monospace';
    const base = Math.floor(value / step) * step;
    for (let k = -5; k <= 5; k++) {
      const v = base + k * step;
      const yy = y - (v - value) * pxPer;
      if (Math.abs(yy - y) < 20 || Math.abs(yy - y) > 150) continue;
      g.beginPath();
      g.moveTo(x, yy);
      g.lineTo(x + (left ? -8 : 8), yy);
      g.stroke();
      g.fillText(`${Math.round(v)}`, x + (left ? -12 : 12), yy);
    }
    g.font = '600 14px ui-monospace, "SF Mono", Menlo, monospace';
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
    g.strokeRect(x - 26, y - 20, 52, 0.01);
    g.font = '700 16px ui-monospace, "SF Mono", Menlo, monospace';
    g.fillText(`${Math.round(((hdg % 360) + 360) % 360)}`.padStart(3, '0'), x, y + 30);
    g.font = '600 14px ui-monospace, "SF Mono", Menlo, monospace';
  }
}
