/**
 * Start menu: aircraft selection (auto-discovered data files), spawn parameters, key reference.
 */
import type { AircraftData } from '../sim/data/schema';
import { CONTROLS, actionKey } from '../input/bindings';
import type { OpponentChoice } from '../app/BattleView';

export interface SpawnChoice {
  id: string;
  start: 'air' | 'runway';
  alt: number; // m
  speedKmh: number;
  heading: number; // deg
  opponents: OpponentChoice;
}

const k = actionKey;
const KEY_HELP: [string, string][] = [
  ['Mouse', 'Mouse Aim: aim direction · Full Real: virtual stick'],
  [k('toggleMode'), 'toggle Mouse Aim / Full Real'],
  [`${k('throttleUp')} / ${k('throttleDown')}`, 'throttle up / down (beyond 100 % = afterburner)'],
  [`${k('rollLeft')} / ${k('rollRight')}`, 'roll'],
  [`${k('yawLeft')} / ${k('yawRight')}`, 'yaw'],
  [`${k('pitchDown')} / ${k('pitchUp')}`, 'stick forward / back (nose down / up)'],
  ['', 'Mouse Aim: a held key takes over its axis, the mouse keeps aiming (W/S, Q/E carry the aim with the nose)'],
  [`${k('freeLook')} (hold)`, 'free look'],
  [k('cycleView'), 'cycle view (chase / cockpit / fly-by)'],
  [`${k('gear')} · ${k('flaps')} · ${k('speedbrake')} · ${k('bays')}`, 'gear · flaps · speedbrake · weapon bays'],
  [`${k('lock')} · ${k('radar')}`, 'radar lock (nearest the nose; again: next, then off) · radar on / off (off: silent to RWRs)'],
  [k('alphaLimiter'), 'AoA limiter off / on (aircraft marked "AoA limiter switchable"): post-stall manoeuvres — Cobra: full aft stick at low speed (the HUD shows below which), centre the stick to recover (push if the nose stays up)'],
  [k('stovl'), 'STOVL mode (F-35B): lift fan, nozzle down, roll posts — slow, it hovers: W/S A/D move, R/F up / down, mouse or Q/E turn, let go = hold; hold W to fly out, K again above 300 km/h'],
  [k('brakes'), 'wheel brakes'],
  [k('debugPanel'), 'debug panel'],
  [`${k('pause')} · ${k('hudUnits')} · ${k('mute')}`, 'pause · HUD units · sound on/off'],
  [k('respawn'), 'respawn'],
  [k('menu'), 'this menu during a flight (another aircraft or spawn); again to go back'],
  [`Wheel / ${k('zoomIn')} ${k('zoomOut')}`, 'camera distance'],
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
        <span class="name">${a.name}</span><span class="desc">${a.origin} · ${(a.propulsion.engines.length > 1 ? 'twin' : 'single')}-engine${a.propulsion.engines.some((e) => e.tvc) ? ' · TVC' : ''}${a.fcs.limits.alphaLimiterSwitchable ? ` · AoA limiter switchable${a.fcs.limits.alphaLimiterSwitchGameOnly ? ' (game)' : ''}` : ''}</span></label>`,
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
            <h2>Opponents</h2>
            <div class="spawn">
              <label>Number <select name="opp"><option value="0">None</option><option value="1">1</option><option value="2">2</option><option value="4">4</option></select></label>
              <label>Aircraft <select name="oppType"><option value="same">Same as mine</option><option value="random">Random</option>${aircraft.map((a) => `<option value="${a.id}">${a.name}</option>`).join('')}</select></label>
              <label>They fly <select name="oppBehaviour"><option value="chase">at you (chase)</option><option value="patrol">a patrol orbit</option></select></label>
            </div>
            <button class="go">Fly</button>
            <p class="hint">Click the view after starting to capture the mouse. Esc releases it.</p>
            <p class="hint resume" style="display: none">${k('menu')}: back to the flight (paused)</p>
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
      const sel = (n: string) => this.el.querySelector<HTMLSelectElement>(`select[name="${n}"]`)!.value;
      this.onStart({
        id,
        start: (sel('start') as 'air' | 'runway') ?? 'air',
        alt: Number(q('alt').value),
        speedKmh: Number(q('speed').value),
        heading: Number(q('hdg').value),
        opponents: { count: Number(sel('opp')), type: sel('oppType'), behaviour: sel('oppBehaviour') === 'patrol' ? 'patrol' : 'chase' },
      });
    };
  }

  get visible(): boolean {
    return this.el.style.display !== 'none';
  }
  show(): void {
    this.el.style.display = '';
  }
  hide(): void {
    this.el.style.display = 'none';
  }
  /** show a spawn choice in the form (the flight under way, when the menu is opened from it) */
  select(c: SpawnChoice): void {
    const radio = this.el.querySelector<HTMLInputElement>(`input[name="ac"][value="${c.id}"]`);
    if (radio) radio.checked = true;
    this.el.querySelector<HTMLSelectElement>('select[name="start"]')!.value = c.start;
    const set = (n: string, v: number) => (this.el.querySelector<HTMLInputElement>(`[name="${n}"]`)!.value = String(v));
    set('alt', c.alt);
    set('speed', c.speedKmh);
    set('hdg', c.heading);
    const choose = (n: string, v: string) => (this.el.querySelector<HTMLSelectElement>(`select[name="${n}"]`)!.value = v);
    choose('opp', String(c.opponents.count));
    choose('oppType', c.opponents.type);
    choose('oppBehaviour', c.opponents.behaviour);
  }

  /** a flight is under way: say how to get back to it */
  setResumable(on: boolean): void {
    this.el.querySelector<HTMLElement>('.resume')!.style.display = on ? '' : 'none';
  }
}
