import { lang, tr } from '../../i18n';
import type { Aircraft } from '../../sim/Aircraft';
import { CRITICAL_FUEL_FRACTION, fuelStatus } from '../../sim/FuelStatus';
import { clamp, DEG, FT, KMH, KT, LBM, NM, RAD } from '../../sim/units';
import type { HudUnits } from '../../ui/Hud';
import type { NavigationStatus } from '../../world/navigation';

export type FlightPage = 'nav' | 'engine' | 'flight';
export type PanelAction = 'page' | 'destination' | 'autopilot';

const SIZE = 240, HEADER = 40;
const INK = '#010906', GREEN = '#86ff6a', CYAN = '#6ad0ff', WHITE = '#f2f7f2', AMBER = '#ffcf4a', DIM = '#95baaa';
const angle = (deg: number) => String((Math.round(deg) + 360) % 360).padStart(3, '0') + '°';
const two = (n: number) => String(Math.floor(n)).padStart(2, '0');
const duration = (s: number | null) => s === null ? '--:--' : `${two(s / 60)}:${two(s % 60)}`;

export function panelAction(page: FlightPage | 'sa', u: number, v: number): PanelAction {
  if (page === 'nav' && v >= 1 - HEADER / SIZE) {
    if (u >= 2 / 3) return 'autopilot';
    if (u >= 1 / 3) return 'destination';
  }
  return 'page';
}

export class FlightInstruments {
  constructor(private readonly g: CanvasRenderingContext2D) {}

  draw(page: FlightPage, ac: Aircraft, nav: NavigationStatus | null, units: HudUnits): void {
    const g = this.g;
    g.save();
    g.setTransform(g.canvas.width / SIZE, 0, 0, g.canvas.height / SIZE, 0, 0);
    g.fillStyle = INK;
    g.fillRect(0, 0, SIZE, SIZE);
    g.textBaseline = 'middle';
    this.key(0, { nav: 'NAV', engine: 'ENG', flight: 'FLT' }[page], false);
    const metric = units === 'metric';
    if (page === 'nav') this.navigation(ac, nav, metric);
    if (page === 'engine') this.engine(ac, metric);
    if (page === 'flight') this.flight(ac, metric);
    g.restore();
  }

  private text(value: string, x: number, y: number, size: number, color = WHITE, width = SIZE, align: CanvasTextAlign = 'center'): void {
    const g = this.g;
    g.font = `bold ${size}px ui-monospace, "SF Mono", Menlo, monospace`;
    g.fillStyle = color;
    g.textAlign = align;
    g.fillText(value, x, y, width);
  }

  private key(index: number, label: string, active: boolean): void {
    const g = this.g, x = index * SIZE / 3;
    g.fillStyle = active ? GREEN : '#123129';
    g.fillRect(x + 2, 2, 76, HEADER - 4);
    this.text(label, x + (index === 2 ? 40 : 33), HEADER / 2, 17, active ? INK : GREEN, index === 2 ? 72 : 53);
    if (index !== 2) {
      g.strokeStyle = GREEN;
      g.lineWidth = 2.5;
      g.beginPath(); g.moveTo(x + 62, 14); g.lineTo(x + 68, 20); g.lineTo(x + 62, 26); g.stroke();
    }
  }

  private navigation(ac: Aircraft, nav: NavigationStatus | null, metric: boolean): void {
    const g = this.g, o = ac.obs;
    this.key(1, 'DEST', false);
    this.key(2, nav?.active ? 'AP ON' : 'AP OFF', !!nav?.active);
    const label = nav ? `${tr(nav.destination.name).toUpperCase()}  ${nav.next ? `→ ${tr(nav.next.name).toUpperCase()}` : nav.destination.numbers.join('/')}`
      : lang() === 'zh' ? '选择目的地' : 'SELECT DEST';
    this.text(label, 120, 56, 19, nav ? WHITE : DIM, 228);
    g.save();
    g.translate(56, 120);
    for (let i = 0; i < 36; i++) {
      const theta = i * 10 * DEG - o.heading;
      const x = Math.sin(theta), y = -Math.cos(theta);
      g.strokeStyle = i % 3 ? DIM : WHITE;
      g.lineWidth = i % 3 ? 1.5 : 2.5;
      const r = i % 3 ? 44 : 40;
      g.beginPath(); g.moveTo(x * r, y * r); g.lineTo(x * 48, y * 48); g.stroke();
      if (i % 9 === 0) this.text('NESW'[i / 9], x * 32, y * 32, 14, WHITE);
    }
    if (nav && !nav.arrived) {
      g.save();
      g.rotate(nav.bearing_deg * DEG - o.heading);
      g.strokeStyle = CYAN;
      g.lineWidth = 4;
      g.beginPath(); g.moveTo(0, 22); g.lineTo(0, -21); g.moveTo(-8, -12); g.lineTo(0, -22); g.lineTo(8, -12); g.stroke();
      g.restore();
    } else this.text(angle(o.heading * RAD), 0, 0, 17);
    g.fillStyle = AMBER;
    g.beginPath(); g.moveTo(-6, -51); g.lineTo(0, -42); g.lineTo(6, -51); g.fill();
    g.restore();
    const speed = metric ? KMH : KT, speedUnit = metric ? 'KM/H' : 'KT';
    const gs = Math.round(Math.hypot(o.vn, o.ve) / speed);
    if (!nav) {
      this.text('TRK', 174, 82, 15, DIM);
      this.text(angle(o.track * RAD), 174, 105, 24);
      this.text(`GS ${speedUnit}`, 174, 133, 15, DIM);
      this.text(String(gs), 174, 156, 24);
      this.text(`ALT ${Math.round(o.alt / (metric ? 1 : FT))} ${metric ? 'M' : 'FT'}`, 120, 188, 18, DIM);
      return;
    }
    this.text(`${(nav.distance_m / (metric ? 1000 : NM)).toFixed(1)} ${metric ? 'KM' : 'NM'}`, 174, 83, 22, CYAN, 120);
    this.text(nav.arrived ? (lang() === 'zh' ? '已抵达' : 'ARRIVED') : `HDG ${angle(nav.heading_deg)}`, 174, 109, 19, CYAN, 120);
    this.text(`ETE ${duration(nav.eta_s)}`, 174, 134, 18, WHITE, 120);
    const reserve = nav.reserve_kg === null ? '---' : Math.round(nav.reserve_kg / (metric ? 1 : LBM));
    this.text(`RES ${reserve} ${metric ? 'KG' : 'LB'}`, 174, 159, 17, nav.lowReserve ? AMBER : GREEN, 123);
    const wind = `${angle(nav.windFrom_deg)}/${Math.round(nav.windSpeed_ms / speed)}`;
    this.text(nav.windSpeed_ms < 0.5 ? 'WND 0' : `WND ${wind} ${speedUnit}`, 5, 188, 15, DIM, 131, 'left');
    const hold = nav.altitude_m === null ? null : Math.round(nav.altitude_m / (metric ? 1 : FT));
    this.text(hold === null ? `BRG ${angle(nav.bearing_deg)}` : `${hold} ${metric ? 'M' : 'FT'}`, 235, 188, 16, hold === null ? CYAN : GREEN, 93, 'right');
    this.text(`TRK ${angle(o.track * RAD)}`, 5, 219, 16, WHITE, 95, 'left');
    this.text(`GS ${gs} ${speedUnit}`, 235, 219, 16, WHITE, 126, 'right');
  }

  private engine(ac: Aircraft, metric: boolean): void {
    const g = this.g, fuel = fuelStatus(ac), unit = metric ? 'KG' : 'LB', mass = metric ? 1 : LBM;
    const fuelColor = fuel.fraction <= CRITICAL_FUEL_FRACTION ? AMBER : GREEN;
    this.text(`FUEL ${Math.round(fuel.fuelKg / mass)} ${unit}`, 235, 21, 19, fuelColor, 151, 'right');
    g.fillStyle = '#244638'; g.fillRect(7, 45, 226, 8);
    g.fillStyle = fuelColor; g.fillRect(7, 45, 226 * fuel.fraction, 8);
    const width = SIZE / ac.engines.length;
    ac.engines.forEach((e, i) => {
      const x = width * (i + 0.5), start = Math.PI * 0.8, span = Math.PI * 1.4;
      const power = Number.isFinite(e.starting) ? e.starting : e.power / 100;
      g.lineWidth = 6;
      g.strokeStyle = '#244638'; g.beginPath(); g.arc(x, 106, 40, start, start + span); g.stroke();
      g.strokeStyle = e.running ? GREEN : AMBER;
      g.beginPath(); g.arc(x, 106, 40, start, start + span * clamp(power, 0, 1)); g.stroke();
      this.text(Number.isFinite(e.starting) ? 'START' : `PWR ${i + 1}`, x, 91, 14, DIM);
      this.text(e.running || Number.isFinite(e.starting) ? `${Math.round(power * 100)}%` : 'OFF', x, 113, 22, e.running ? WHITE : AMBER);
      this.text(`${(e.thrust / 1000).toFixed(1)} kN`, x, 141, 16, WHITE, width - 8);
    });
    this.text(`FF ${Math.round(fuel.totalFlowKgS * 60 / mass)} ${unit}/MIN`, 7, 169, 17, WHITE, 147, 'left');
    this.text(`${Math.round(fuel.fraction * 100)}%`, 233, 169, 18, fuelColor, 70, 'right');
    this.text(`END ${duration(fuel.remainingSeconds)}`, 7, 191, 16, DIM, 139, 'left');
    this.text('MIN:SEC', 233, 191, 14, DIM, 80, 'right');
    const systems = ac.systems;
    const indicators = [['ELEC', systems.electrical, systems.electricalLow], ['HYD', systems.hydraulic, systems.hydraulicLow], ['TEMP', systems.heat, systems.overheat]] as const;
    indicators.forEach(([name, value, warning], i) => {
      const x = i * 80 + 6;
      this.text(name, x + 34, 215, 13, warning ? AMBER : DIM);
      g.fillStyle = '#244638'; g.fillRect(x, 226, 68, 6);
      g.fillStyle = warning ? AMBER : GREEN; g.fillRect(x, 226, 68 * clamp(value, 0, 1), 6);
    });
  }

  private flight(ac: Aircraft, metric: boolean): void {
    const g = this.g, o = ac.obs;
    this.text(angle(o.heading * RAD), 119, 21, 21);
    this.text(`M${o.mach.toFixed(2)}`, 234, 21, 17, CYAN, 74, 'right');
    g.save();
    g.beginPath(); g.rect(2, 43, 236, 131); g.clip();
    g.translate(120, 108); g.rotate(-o.roll); g.translate(0, o.pitch * RAD * 3);
    g.fillStyle = '#23598a'; g.fillRect(-200, -460, 400, 460);
    g.fillStyle = '#704527'; g.fillRect(-200, 0, 400, 460);
    g.fillStyle = WHITE; g.fillRect(-180, -1.5, 360, 3);
    for (let p = -90; p <= 90; p += 10) {
      if (!p || Math.abs(p - o.pitch * RAD) > 47) continue;
      const y = -p * 3;
      g.fillRect(-20, y - 1, 40, 2);
      this.text(String(Math.abs(p)), 32, y, 12);
    }
    g.restore();
    g.fillStyle = AMBER; g.fillRect(83, 106, 25, 4); g.fillRect(132, 106, 25, 4); g.fillRect(117, 105, 6, 6);
    const height = metric ? 1 : FT;
    g.fillStyle = INK; g.fillRect(2, 78, 70, 55); g.fillRect(168, 78, 70, 55);
    this.text(metric ? 'KM/H' : 'KT', 37, 91, 14, DIM);
    this.text(metric ? 'M' : 'FT', 203, 91, 14, DIM);
    this.text(String(Math.round(o.cas / (metric ? KMH : KT))), 37, 116, 22, WHITE, 66);
    this.text(String(Math.round(o.alt / height)), 203, 116, 22, WHITE, 66);
    this.text(`VS ${Math.round(o.vs * (metric ? 1 : 60 / FT))} ${metric ? 'M/S' : 'FPM'}`, 6, 194, 17, GREEN, 141, 'left');
    this.text(`${o.nz.toFixed(1)} G`, 234, 194, 17, WHITE, 82, 'right');
    this.text(`AGL ${Math.round(o.agl / height)} ${metric ? 'M' : 'FT'}`, 6, 221, 17, o.agl < 120 ? AMBER : WHITE, 138, 'left');
    this.text(`α ${(o.alpha * RAD).toFixed(1)}°`, 234, 221, 17, CYAN, 85, 'right');
  }
}
