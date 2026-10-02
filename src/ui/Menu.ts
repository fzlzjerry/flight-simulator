/**
 * Start menu: aircraft selection (auto-discovered data files), spawn parameters, key reference.
 */
import type { AircraftData } from '../sim/data/schema';
import { CONTROLS } from '../input/bindings';

export interface SpawnChoice {
  id: string;
  start: 'air' | 'runway';
  alt: number; // m
  speedKmh: number;
  heading: number; // deg
}

const KEY_HELP: [string, string][] = [
  ['Mouse', 'Mouse Aim: aim direction · Full Real: virtual stick'],
  ['Tab', 'toggle Mouse Aim / Full Real'],
  ['W / S', 'throttle (beyond 100 % = afterburner)'],
  ['A / D', 'roll'],
  ['Q / E', 'yaw'],
  ['C (hold)', 'free look'],
  ['V', 'cycle view (chase / cockpit / fly-by)'],
  ['G · F · H', 'gear · flaps · speedbrake'],
  ['L', 'AoA limiter (some aircraft)'],
  ['B', 'wheel brakes'],
  ['` (backquote)', 'debug panel'],
  ['P · R · U', 'pause · respawn · HUD units'],
  ['Wheel / + −', 'camera distance'],
];

export class Menu {
  readonly el: HTMLDivElement;
  onStart: (c: SpawnChoice) => void = () => {};

  constructor(parent: HTMLElement, aircraft: AircraftData[]) {
    this.el = document.createElement('div');
    this.el.className = 'menu';
    const opts = aircraft
      .map(
        (a, i) => `<label class="ac"><input type="radio" name="ac" value="${a.id}" ${i === 0 ? 'checked' : ''}/>
        <span class="name">${a.name}</span><span class="desc">${a.origin} · ${(a.propulsion.engines.length > 1 ? 'twin' : 'single')}-engine${a.propulsion.engines.some((e) => e.tvc) ? ' · TVC' : ''}${a.fcs.limits.alphaLimiterSwitchable ? ' · AoA limiter switchable' : ''}</span></label>`,
      )
      .join('');
    this.el.innerHTML = `
      <div class="panel">
        <h1>Jet Fighter Flight Simulator</h1>
        <p class="sub">6-DOF · data-driven aerodynamics · Mouse Aim &amp; Full Real</p>
        <div class="cols">
          <div>
            <h2>Aircraft</h2>
            <div class="aclist">${opts}</div>
            <h2>Spawn</h2>
            <div class="spawn">
              <label>Start <select name="start"><option value="air">Air start</option><option value="runway">Runway (take-off)</option></select></label>
              <label>Altitude (m) <input name="alt" type="number" value="3000" step="500" min="100" max="18000"/></label>
              <label>Speed (km/h) <input name="speed" type="number" value="800" step="50" min="300" max="2200"/></label>
              <label>Heading (°) <input name="hdg" type="number" value="0" step="15" min="0" max="359"/></label>
            </div>
            <button class="go">Fly</button>
            <p class="hint">Click the view after starting to capture the mouse. Esc releases it.</p>
          </div>
          <div>
            <h2>Controls</h2>
            <table class="keys">${KEY_HELP.map(([k, v]) => `<tr><td>${k}</td><td>${v}</td></tr>`).join('')}</table>
            <p class="hint">Rebind keys in <code>config/controls.json</code> (mouse sensitivity ${CONTROLS.mouse.aimSensitivity}).</p>
          </div>
        </div>
      </div>`;
    parent.appendChild(this.el);
    this.el.querySelector<HTMLButtonElement>('.go')!.onclick = () => {
      const q = (n: string) => this.el.querySelector<HTMLInputElement>(`[name="${n}"]`)!;
      const id = this.el.querySelector<HTMLInputElement>('input[name="ac"]:checked')!.value;
      this.hide();
      this.onStart({
        id,
        start: (this.el.querySelector<HTMLSelectElement>('select[name="start"]')!.value as 'air' | 'runway') ?? 'air',
        alt: Number(q('alt').value),
        speedKmh: Number(q('speed').value),
        heading: Number(q('hdg').value),
      });
    };
  }

  show(): void {
    this.el.style.display = '';
  }
  hide(): void {
    this.el.style.display = 'none';
  }
}
