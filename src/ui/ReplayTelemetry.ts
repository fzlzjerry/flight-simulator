import { lang } from '../i18n';
import { actionKey } from '../input/bindings';
import { assessLanding, LANDING_GOALS, type FlightPoint, type Landing } from '../sim/FlightTelemetry';
import type { FlightRecorder } from '../sim/combat/FlightRecorder';
import { FT, KMH, KT, RAD } from '../sim/units';
import './ReplayTelemetry.css';

const text = (en: string, zh: string) => lang() === 'zh' ? zh : en;
const clock = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;

function landingSummary(l: Landing, elapsed: number, metric: boolean): string {
  const { passed, advice } = assessLanding(l);
  const distance = (m: number, digits = 0) => `${(metric ? m : m / FT).toFixed(digits)} ${metric ? 'm' : 'ft'}`;
  const sink = (v: number) => metric ? `${v.toFixed(1)} m/s` : `${(v * 60 / FT).toFixed()} ft/min`;
  const goal = LANDING_GOALS, zone = `${Math.round(goal.zoneStart / (metric ? 1 : FT))}–${distance(goal.zoneEnd)}`;
  const side = Math.abs(l.offset) < 0.05 ? '' : l.offset < 0 ? text('L ', '左 ') : text('R ', '右 ');
  const tip = {
    flare: text('Flare earlier to reduce sink.', '稍早拉平，减小接地下沉率。'),
    align: text('Align with the centreline before the flare.', '拉平前对准跑道中线。'),
    aim: text('Aim for the broad white touchdown marks.', '瞄准接地区的白色宽标线。'),
    goAround: text('Go around if you cannot stay on the runway.', '若无法保持在跑道内，请复飞。'),
    brake: text('Keep straight and brake to a full stop.', '保持方向，刹车至完全停止。'),
    touchAndGo: text('Touch and go. No full stop recorded.', '触地复飞，未在跑道上停稳。'),
    good: text('Soft, centred touchdown and a full stop.', '接地柔和，对正中线并在跑道内停稳。'),
  }[advice];
  const status = {
    stopped: text('Stopped', '停稳'), rolling: text('Rolling', '滑跑中'), excursion: text('Off runway', '偏出跑道'),
    interrupted: text('Interrupted', '中断'), goAround: text('Airborne', '再次离地'),
  }[l.status];
  return `<section>
    <header><strong>${text('Last landing', '上次着陆')} · ${text('RWY', '跑道')} ${l.runway} · ${clock(elapsed)}</strong>
    <span>${status} · ${passed}/4</span></header>
    <div class="landing-data">
      <span>${text('Sink', '下沉率')} <b>${sink(l.sink)}</b></span>
      <span>${text('Centreline', '中线偏差')} <b>${side}${distance(Math.abs(l.offset), 1)}</b></span>
      <span>${text('From threshold', '距入口')} <b>${distance(l.along)}</b></span>
      <span>${text('Rollout', '滑跑距离')} <b>${distance(l.rollout)}</b></span>
    </div>
    <div class="landing-goals">${text('Goals', '目标')} · ≤${sink(goal.sink)} · ±${distance(goal.offset)} · ${zone} · ${text('Full stop', '停稳')}</div>
    <p>${tip}</p>
  </section>`;
}

type Channel = [key: Exclude<keyof FlightPoint, 't'>, label: string, multiplier: number, digits: number, unit: string, span: number];

export class ReplayTelemetry {
  private readonly el = document.createElement('aside');
  private readonly points;
  private readonly reference;
  private readonly channels: Channel[];
  private readonly values;
  private readonly cursor;
  private readonly time;
  private comparing = false;

  constructor(parent: HTMLElement, private readonly tape: FlightRecorder, metric: boolean) {
    this.points = tape.pilotTrace();
    this.reference = tape.comparison?.filter(p => p.t >= tape.start && p.t <= tape.end) ?? [];
    this.channels = [
      ['tas', text('TAS', '真空速'), 1 / (metric ? KMH : KT), 0, metric ? ' km/h' : ' kt', 10],
      ['alt', text('Altitude', '海拔'), 1 / (metric ? 1 : FT), 0, metric ? ' m' : ' ft', 20],
      ['alpha', text('AoA', '迎角'), RAD, 1, '°', 5 / RAD],
      ['nz', text('Load', '过载'), 1, 2, ' g', 1],
      ['throttle', text('Throttle', '油门'), 100, 0, '%', 1],
      ['pitch', text('Pitch stick', '俯仰杆'), 100, 0, '%', 2],
      ['roll', text('Roll stick', '横滚杆'), 100, 0, '%', 2],
    ];
    const landing = tape.landing.latest;
    this.el.className = 'replay-telemetry';
    this.el.dataset.noI18n = '';
    this.el.innerHTML = `<header><strong>${text('Your flight', '本机飞行数据')}</strong>
      <span class="previous" hidden>${text('Previous run', '上次飞行')}</span><time></time></header>
      <div class="flight-traces">
        <div>${this.channels.map(([, label]) => `<div>${label}<b></b></div>`).join('')}</div>
        <div class="plots"><canvas width="500" height="350" aria-hidden="true"></canvas><i></i></div>
      </div>
      ${landing && landing.t >= tape.start ? landingSummary(landing, landing.t - tape.start, metric) : ''}`;
    this.values = this.el.querySelectorAll('.flight-traces b');
    this.cursor = this.el.querySelector('i')!;
    this.time = this.el.querySelector('time')!;
    parent.append(this.el);
    this.draw();
  }

  get hint(): string {
    const action = this.el.hidden ? text('show curves', '显示曲线')
      : this.reference.length > 1 && !this.comparing ? text('compare previous run', '对比上次飞行') : text('hide curves', '隐藏曲线');
    return ` · ${actionKey('tacticalPage')} ${action}`;
  }

  cycle(): void {
    if (this.el.hidden) { this.el.hidden = false; this.comparing = false; }
    else if (this.reference.length > 1 && !this.comparing) this.comparing = true;
    else { this.el.hidden = true; return; }
    this.draw();
  }

  private fraction(t: number): number {
    return (t - this.tape.start) / Math.max(this.tape.end - this.tape.start, 1e-6);
  }

  private draw(): void {
    this.el.querySelector<HTMLElement>('.previous')!.hidden = !this.comparing;
    const canvas = this.el.querySelector('canvas')!, g = canvas.getContext('2d');
    if (!g) return;
    const { width, height } = canvas, row = height / this.channels.length;
    g.clearRect(0, 0, width, height);
    const reference = this.comparing ? this.reference : [];
    this.channels.forEach(([key, , , , , span], i) => {
      let lo = Infinity, hi = -Infinity;
      for (const trace of [this.points, reference]) for (const p of trace) {
        lo = Math.min(lo, p[key]); hi = Math.max(hi, p[key]);
      }
      const mid = key === 'pitch' || key === 'roll' ? 0 : key === 'throttle' ? Math.max(1, hi) / 2 : (lo + hi) / 2;
      const scale = (row / 2 - 6) / Math.max(span / 2, mid - lo, hi - mid, key === 'throttle' ? mid : 0);
      g.fillStyle = '#79959c38';
      g.fillRect(0, (i + 0.5) * row, width, 2);
      for (const trace of [this.points, reference]) {
        if (!trace.length) continue;
        g.strokeStyle = trace === reference ? '#ffcf4a' : '#a4dcbe';
        g.setLineDash(trace === reference ? [8, 6] : []);
        g.lineWidth = 3;
        g.beginPath();
        for (const p of trace) g.lineTo(width * this.fraction(p.t), (i + 0.5) * row - (p[key] - mid) * scale);
        g.stroke();
      }
    });
    const landing = this.tape.landing.latest;
    if (landing) {
      g.fillStyle = '#ffcf4a';
      g.fillRect(this.fraction(landing.t) * width, 0, 2, height);
    }
  }

  update(t: number): void {
    if (this.el.hidden) return;
    const p = this.tape.pilotAt(t);
    if (!p) return;
    this.channels.forEach(([key, , multiplier, digits, unit], i) => {
      const scaled = p[key] * multiplier;
      const value = `${(Math.abs(scaled) < 0.5 * 10 ** -digits ? 0 : scaled).toFixed(digits)}${unit}`;
      if (this.values[i].textContent !== value) this.values[i].textContent = value;
    });
    this.cursor.style.left = `${100 * this.fraction(t)}%`;
    const value = `${clock(t - this.tape.start)} / ${clock(this.tape.end - this.tape.start)}`;
    if (this.time.textContent !== value) this.time.textContent = value;
  }

  dispose(): void { this.el.remove(); }
}
