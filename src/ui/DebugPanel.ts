/**
 * Debug panel (` key): live flight data, aero coefficient breakdown, forces/moments, effectors (cmd vs
 * actual), FCS internals, engine, and live tuning of FCS / instructor gains, aero knobs, physics rate
 * and time scale. Plus a small strip chart of α, Nz, q, p.
 */
import GUI from 'lil-gui';
import type { Aircraft } from '../sim/Aircraft';
import type { Simulation } from '../sim/Simulation';
import type { Instructor } from '../control/Instructor';
import type { Sky } from '../render/sky/Sky';
import type { AircraftEffects } from '../render/effects/AircraftEffects';
import type { CloudField } from '../render/sky/Clouds';
import { RAD } from '../sim/units';

export class DebugPanel {
  readonly gui: GUI;
  private readonly live: Record<string, number | string> = {};
  private readonly chart: HTMLCanvasElement;
  private chartVisible = true;
  private readonly hist: number[][] = [[], [], [], []];
  private acFolders: GUI[] = [];
  visible = false;

  constructor(
    private readonly sky: Sky,
    clouds?: CloudField,
  ) {
    this.gui = new GUI({ title: 'Flight debug  ( ` )', width: 330 });
    this.gui.domElement.style.maxHeight = '96vh';
    if (clouds) {
      const cf = this.gui.addFolder('Clouds');
      const u = clouds.uniforms;
      cf.add(u.uCloudCover, 'value', 0, 0.9, 0.01).name('coverage');
      cf.add(u.uCloudBase, 'value', 300, 6000, 50).name('base (m)');
      cf.add(u.uCloudThick, 'value', 200, 3000, 50).name('thickness (m)');
      cf.close();
    }
    this.chart = document.createElement('canvas');
    this.chart.className = 'debug-chart';
    this.chart.width = 330 * 2;
    this.chart.height = 120 * 2;
    const layout = { showChart: true, chartSide: 'Right' };
    const display = this.gui.addFolder('Panel layout');
    display.add(layout, 'showChart').name('Show strip chart').onChange((show: boolean) => {
      this.chartVisible = show; this.setVisible(this.visible);
    });
    const place = (side: string) => {
      this.chart.style.left = side === 'Left' ? '12px' : 'auto';
      this.chart.style.right = side === 'Right' ? '12px' : 'auto';
    };
    display.add(layout, 'chartSide', ['Left', 'Right']).name('Chart position').onChange(place);
    place(layout.chartSide);
    document.body.appendChild(this.chart);
    this.setVisible(false);
  }

  setVisible(v: boolean): void {
    this.visible = v;
    this.gui.domElement.style.display = v ? '' : 'none';
    this.chart.style.display = v && this.chartVisible ? '' : 'none';
  }

  /** (Re)build aircraft-dependent folders. */
  bind(ac: Aircraft, sim: Simulation, instructor: Instructor, effects?: AircraftEffects | null): void {
    for (const f of this.acFolders) f.destroy();
    this.acFolders = [];
    const L = this.live;
    const add = (folder: GUI, key: string) => {
      L[key] = 0;
      folder.add(L, key).listen().disable();
    };
    const state = this.gui.addFolder('State');
    for (const k of ['α °', 'β °', 'Mach', 'q̄ kPa', 'TAS m/s', 'alt m', 'Nz g', 'p °/s', 'q °/s', 'r °/s', 'γ °', 'mass kg', 'CG x m', 'data weight']) add(state, k);
    const co = this.gui.addFolder('Aero coefficients');
    for (const k of ['CX', 'CY', 'CZ', 'Cl', 'Cm', 'Cn', 'CL', 'CD', 'L/D']) add(co, k);
    co.close();
    const fm = this.gui.addFolder('Forces / moments (body, kN / kN·m)');
    for (const k of ['Fa x', 'Fa y', 'Fa z', 'Ma l', 'Ma m', 'Ma n', 'Thrust x', 'Thrust m', 'Grav z']) add(fm, k);
    fm.close();
    const ef = this.gui.addFolder('Effectors (cmd → pos °)');
    for (const id of ac.effectorIds) add(ef, id);
    ef.close();
    const fc = this.gui.addFolder('FCS');
    for (const k of ['Nz cmd', 'Nz limit', 'α limit °', 'p cmd °/s', 'q cmd °/s', 'r cmd °/s', 'β cmd °', 'u roll', 'u pitch', 'u yaw', 'limiter']) add(fc, k);
    fc.add(ac.fcs, 'mode', ['fbw', 'direct']);
    const gains = fc.addFolder('FCS gains');
    for (const k of Object.keys(ac.fcs.gains)) gains.add(ac.fcs.gains as Record<string, number>, k, 0, 12, 0.01);
    gains.close();
    const en = this.gui.addFolder('Engine');
    for (const k of ['power', 'thrust kN', 'fuel flow kg/s', 'AB']) add(en, k);
    const ins = this.gui.addFolder('Instructor');
    for (const k of ['θ err °', 'roll err °', 'regime w', 'nz des']) add(ins, k);
    const ig = ins.addFolder('Gains');
    for (const [k, v] of Object.entries(instructor.gains)) ig.add(instructor.gains as Record<string, number>, k, 0, Math.max(v * 4, 1), Math.max(v / 100, 0.001));
    ig.close();
    ins.close();
    const kn = this.gui.addFolder('Aero / thrust knobs');
    for (const k of Object.keys(ac.aero.knobs)) kn.add(ac.aero.knobs, k, 0, 3, 0.01);
    kn.add(ac.engines[0], 'thrustScale', 0.5, 1.5, 0.01).name('thrust scale (all)').onChange((v: number) => ac.engines.forEach((e) => (e.thrustScale = v)));
    kn.close();
    const ph = this.gui.addFolder('Simulation');
    ph.add(sim, 'timeScale', 0, 4, 0.05);
    ph.add(sim, 'paused');
    const step = { 'single step (P to pause)': () => (sim.paused ? sim.stepOnce(ac.cmd) : undefined) };
    ph.add(step, 'single step (P to pause)');
    ph.add(this.sky, 'sunElevation', -0.2, 1.5, 0.01).name('sun elevation (rad)');
    ph.add(this.sky, 'sunAzimuth', 0, 6.283, 0.01).name('sun azimuth (rad)');
    ph.add(this.sky, 'sunIntensity', 5, 60, 0.5);
    this.acFolders.push(state, co, fm, ef, fc, en, ins, kn, ph);
    if (effects) {
      const fx = this.gui.addFolder('Effects');
      fx.add(effects, 'humidity', 0, 1, 0.01).name('humidity (sea level)');
      fx.add(effects, 'contrailHumidity', 0, 1, 0.01).name('humidity (cold upper air)');
      for (const k of Object.keys(effects.level)) fx.add(effects.level, k as keyof typeof effects.level).listen().disable();
      this.acFolders.push(fx);
    }
  }

  update(ac: Aircraft, instructor: Instructor | null): void {
    const o = ac.obs,
      c = ac.coeffs,
      F = ac.forces,
      L = this.live,
      s = ac.fcs.status;
    if (this.visible) {
      L['α °'] = +(o.alpha * RAD).toFixed(2);
      L['β °'] = +(o.beta * RAD).toFixed(2);
      L['Mach'] = +o.mach.toFixed(3);
      L['q̄ kPa'] = +(o.qbar / 1000).toFixed(2);
      L['TAS m/s'] = +o.tas.toFixed(1);
      L['alt m'] = +o.alt.toFixed(0);
      L['Nz g'] = +o.nz.toFixed(2);
      L['p °/s'] = +(o.p * RAD).toFixed(1);
      L['q °/s'] = +(o.q * RAD).toFixed(1);
      L['r °/s'] = +(o.r * RAD).toFixed(1);
      L['γ °'] = +(o.gamma * RAD).toFixed(2);
      L['mass kg'] = +o.mass.toFixed(0);
      L['CG x m'] = +ac.massModel.cg.x.toFixed(3);
      L['data weight'] = +c.dataWeight.toFixed(2);
      for (const k of ['CX', 'CY', 'CZ', 'Cl', 'Cm', 'Cn', 'CL', 'CD'] as const) L[k] = +c[k].toFixed(4);
      L['L/D'] = +(c.CL / Math.max(c.CD, 1e-4)).toFixed(2);
      L['Fa x'] = +(F.aeroF.x / 1000).toFixed(1);
      L['Fa y'] = +(F.aeroF.y / 1000).toFixed(1);
      L['Fa z'] = +(F.aeroF.z / 1000).toFixed(1);
      L['Ma l'] = +(F.aeroM.x / 1000).toFixed(1);
      L['Ma m'] = +(F.aeroM.y / 1000).toFixed(1);
      L['Ma n'] = +(F.aeroM.z / 1000).toFixed(1);
      L['Thrust x'] = +(F.thrustF.x / 1000).toFixed(1);
      L['Thrust m'] = +(F.thrustM.y / 1000).toFixed(1);
      L['Grav z'] = +(F.gravF.z / 1000).toFixed(1);
      ac.effectorIds.forEach((id, i) => (L[id] = `${(ac.fcs.cmd[i] * RAD).toFixed(1)} → ${(ac.effPos[i] * RAD).toFixed(1)}`));
      L['Nz cmd'] = +s.nzCmd.toFixed(2);
      L['Nz limit'] = +s.nzLimit.toFixed(2);
      L['α limit °'] = +(s.alphaLimit * RAD).toFixed(1);
      L['p cmd °/s'] = +(s.pCmd * RAD).toFixed(1);
      L['q cmd °/s'] = +(s.qCmd * RAD).toFixed(1);
      L['r cmd °/s'] = +(s.rCmd * RAD).toFixed(1);
      L['β cmd °'] = +(s.betaCmd * RAD).toFixed(2);
      L['u roll'] = +s.u[0].toFixed(2);
      L['u pitch'] = +s.u[1].toFixed(2);
      L['u yaw'] = +s.u[2].toFixed(2);
      L['limiter'] = s.alphaLimiting ? 'AoA' : s.gLimiting ? 'G' : '—';
      const e = ac.engines[0];
      L['power'] = +e.power.toFixed(1);
      L['thrust kN'] = +(o.thrust / 1000).toFixed(1);
      L['fuel flow kg/s'] = +ac.engines.reduce((a, en) => a + en.fuelFlow, 0).toFixed(3);
      L['AB'] = e.abFraction > 0 ? 'ON' : 'off';
      if (instructor) {
        L['θ err °'] = +(instructor.debug.thetaErr * RAD).toFixed(2);
        L['roll err °'] = +(instructor.debug.rollErr * RAD).toFixed(1);
        L['regime w'] = +instructor.debug.weight.toFixed(2);
        L['nz des'] = +instructor.debug.nzDes.toFixed(2);
      }
    }
    // strip chart history (always recorded, drawn when visible)
    const vals = [o.alpha * RAD, o.nz, o.q * RAD, o.p * RAD];
    vals.forEach((v, i) => {
      this.hist[i].push(v);
      if (this.hist[i].length > 330) this.hist[i].shift();
    });
    if (this.visible && this.chartVisible) this.drawChart();
  }

  private drawChart(): void {
    const g = this.chart.getContext('2d')!;
    const W = this.chart.width,
      H = this.chart.height;
    g.clearRect(0, 0, W, H);
    g.fillStyle = 'rgba(10,14,20,0.75)';
    g.fillRect(0, 0, W, H);
    const cols = ['#ffb347', '#7cf', '#9f9', '#f9f'];
    const names = ['α°', 'Nz', 'q°/s', 'p°/s'];
    const scale = [40, 12, 60, 360];
    for (let i = 0; i < 4; i++) {
      g.strokeStyle = cols[i];
      g.lineWidth = 2;
      g.beginPath();
      this.hist[i].forEach((v, k) => {
        const x = (k / 330) * W;
        const y = H / 2 - (v / scale[i]) * (H / 2 - 6);
        if (k === 0) g.moveTo(x, y);
        else g.lineTo(x, y);
      });
      g.stroke();
      g.fillStyle = cols[i];
      g.font = '22px monospace';
      g.fillText(`${names[i]} ${this.hist[i].at(-1)?.toFixed(1) ?? ''}`, 8 + i * 160, 24);
    }
    g.strokeStyle = 'rgba(255,255,255,0.2)';
    g.beginPath();
    g.moveTo(0, H / 2);
    g.lineTo(W, H / 2);
    g.stroke();
  }
}
