/**
 * Start menu: aircraft selection (auto-discovered data files), spawn parameters, key reference.
 */
import type { AircraftData } from '../sim/data/schema';
import { CONTROLS, actionKey, actionKeys, withKeys } from '../input/bindings';
import { ControlsSection, type ControlsHost } from './ControlsSection';
import { lang, setLang, type Lang } from '../i18n';
import type { CloudCover, WeatherSettings } from '../app/weather';
import type { OpponentChoice } from '../app/BattleView';
import type { AiSkill } from '../control/AiPilot';
import type { WeaponCatalog } from '../sim/data/weaponSchema';
import { Stores, stationMassKg, type EquipmentFit } from '../sim/stores/Stores';
import { isValidStoreSpec, parseStoreSpec } from '../sim/stores/racks';
import { SCENARIOS, scenarioDefinition, type ScenarioId } from '../sim/combat/Scenario';
import { AIRFIELDS } from '../world/runway';
import { CAMPAIGN, hoursMinutes, nextStage, stageOpen, type CareerRecord } from '../app/career';
import { isAirMissionId } from '../sim/combat/AirMission';
import type { RoomSettings } from '../net/protocol';
import { DESKTOP, SHARPEN_LEVELS, type GraphicsSettings } from '../render/graphicsSettings';
import { COMBAT, missileProfile } from '../sim/combat/tuning';
import type { ShotRecord } from '../sim/combat/Battlespace';
import { BINGO_FUEL_PERCENTAGES, START_FUEL_PERCENTAGES, fuelLoadSummary, resolveFuelSelection, type FuelSelection } from '../sim/FuelStatus';
import { COURSES, type CourseId } from '../sim/FlightCourse';
import { courseBest, soloChoice } from '../app/flightTest';
import { courseProfile } from './courseProfile';

/** the equipment fit a type starts with: an optional helmet sight retrofit (the F-22's) is fitted when the player's
 * helmet sight is on by default (config/combat.json `player.helmetSight`) */
const defaultEquipment = (): EquipmentFit => ({ hmd: COMBAT.player.helmetSight, towed: false, tgp: false });

/** what the graphics section shows: the settings, the ratio in use and the buffer size a ratio gives */
export interface GraphicsSource {
  settings: GraphicsSettings;
  info(): { ratio: number; max: number; size: (r: number) => string; msaaActive: boolean; bloomActive: boolean };
  apply(g: GraphicsSettings): void;
}
export interface WeatherSource { settings(): WeatherSettings; apply(w: WeatherSettings): void }
export interface AudioSettings { volume: number; voiceEnabled: boolean; voiceVolume: number; engineVolume: number; effectsVolume: number; warningVolume: number; musicVolume: number }
const MIX = ['engineVolume', 'effectsVolume', 'warningVolume', 'musicVolume'] as const;
export interface AudioSource {
  info(): AudioSettings & { voiceStatus: string };
  apply(settings: AudioSettings): void;
}

export interface SpawnChoice {
  id: string;
  /** air start, runway with the engines running, or runway cold and dark (engines off, canopy open) */
  start: 'air' | 'runway' | 'cold';
  alt: number; // m
  speedKmh: number;
  heading: number; // deg
  opponents: OpponentChoice;
  scenario?: ScenarioId;
  loadout?: Record<string, string>;
  equipment?: EquipmentFit;
  /** Initial internal fuel and reserve threshold, as fractions of the aircraft's internal capacity. */
  fuelFraction?: number;
  bingoFuelFraction?: number;
  /** a runway start's airfield (AIRFIELDS id; the home base by default) */
  airfield?: string;
  /** flown as this campaign stage (CAMPAIGN index) */
  campaignStage?: number;
  flightTest?: { via: string; course?: CourseId };
  /** When true, incompatible datalink protocols (IFDL/MADL/JIDS/Link 16/TKS-2) bridge freely without AWACS. */
  datalinkFreeBridge?: boolean;
}
/** the career the menu shows (App owns it) */
export interface CareerSource { record(): CareerRecord; reset(): void }

const k = actionKey;
/** the key reference, with the keys bound now (the player can rebind them) */
const keyHelp = (): [string, string][] => [
  ['Mouse', 'Mouse Aim: aim direction · Full Real: virtual stick'],
  [k('toggleMode'), 'toggle Mouse Aim / Full Real'],
  [`${k('throttleUp')} / ${k('throttleDown')}`, 'throttle up / down (beyond 100 % = afterburner)'],
  [`${k('rollLeft')} / ${k('rollRight')}`, 'roll'],
  [`${k('yawLeft')} / ${k('yawRight')}`, 'yaw'],
  [`${k('pitchDown')} / ${k('pitchUp')}`, 'stick forward / back (nose down / up)'],
  ['', `Mouse Aim: a held key takes over its axis, the mouse keeps aiming (${k('pitchDown')}/${k('pitchUp')}, ${k('yawLeft')}/${k('yawRight')} carry the aim with the nose)`],
  [`${k('freeLook')} (hold) · ${actionKey('zoomToggle')}`, 'free look · zoom in / out'],
  [k('cycleView'), 'cycle view (chase / cockpit / fly-by)'],
  [`${k('navDestination')} · ${k('navAutopilot')}`, 'select home or alternate airport · fly there at current altitude (manual throttle)'],
  [k('cockpitPage'), 'cycle cockpit pages, or click the display buttons with the pointer unlocked'],
  [k('flightRetry'), 'retry the last 10 seconds of solo free flight'],
  [`${k('replay3d')} · ${k('tacticalPage')}`, '3D replay · cycle flight traces and comparison'],
  [`${k('missileView')} · ${k('nextMissileView')} · ${k('cycleView')}`, 'follow own missile / return · next own missile · return to aircraft view'],
  [`${k('storesPage')} · ${k('jettisonTanks')} · ${k('jettison')}`, 'weapons & fuel inventory · jettison drop tanks · press twice within 3 s while airborne to jettison external stores'],
  [`${k('masterArm')} · ${k('dogfightMode')}`, 'Master Arm SAFE / ARM · Dogfight Override (instant ACM + IR missile + cannon)'],
  [`${k('groundMode')} · ${k('dropBomb')} · ${k('bombMode')}`, 'air / ground weapon mode · release bomb (or arm CCRP auto-release) · CCIP / CCRP bombing; 5 / ] and [ select ground targets'],
  [`${k('harmMode')} · ${k('agRadarMode')}`, 'HARM mode (TOO / PB / SP) · A/G radar mode (RBM / GMTI / SEA)'],
  [`${k('tgpPolarity')} · ${k('tgpZoom')} · ${k('tgpLaser')}`, 'TGP thermal polarity (WHOT / BHOT) · TGP zoom (1× / 2× / 4×) · manual laser designator'],
  [k('groundService'), 'ground service / cancel: stop on a friendly runway or HMS Queen Elizabeth carrier deck at idle. Refuel, rearm and repair over 30 seconds; flight and mission progress stay intact'],
  [k('wingmanMenu'), `wingman commands: ${k('panelPrevious')}/${k('panelNext')} choose a recipient, 0 all. Then 1 rejoin / 2 attack / 3 cover / 4 hold fire / 5 free engagement / 6 return & service / 7 strike ground/ship / 8 SEAD / 9 buddy-lase`],
  [k('engagementPage'), 'air contact management: observed tracks, own missiles and wingman assignments; click a contact or use left/right arrows'],
  [`${k('padlock')} (hold)`, 'track a visible aircraft with the camera; flight controls remain yours, release to return or reacquire after losing sight'],
  [`${k('gear')} · ${k('flaps')} · ${k('speedbrake')} · ${k('bays')}`, 'gear · flaps · speedbrake · weapon bays'],
  [actionKeys('fireGun'), 'hold to fire cannon; only after the mouse is captured'],
  [`${k('weapon')} · ${k('seeker')} · ${k('fireMissile')}`, `select missile · prepare/cage seeker · launch after LOCK (a tap; the first ${k('fireMissile')} also prepares). ARH uses TWS/STT; SARH needs STT until impact.`],
  [`${k('lock')} · ${actionKeys('targetNext')} · ${k('targetPrevious')} · ${k('radar')}`, 'lock / unlock · next contact · previous contact · radar on / off'],
  [`${k('radarRange')} · ${k('radarMode')} · ${k('radarAcm')} · ${k('radarScan')}`, 'radar range scale · mode · ACM in / out · wide / narrow / spotlight scan'],
  [`${k('radarNctr')} · ${k('radarAcmBox')}`, 'radar NCTR target ID (on / off) · ACM box (Bore / HUD Wide / Vertical / HMD)'],
  [`${k('launchMode')} · ${k('radarBars')} · ${k('tacticalPage')}`, 'explicit launch mode · scan bars · expand / close the situation map'],
  [`${k('sensorSource')} · ${k('hmd')}`, `designation source: radar / IRST / datalink / emitter · helmet sight on/off (hold ${k('freeLook')} to look without turning)`],
  [`${k('radarElevationUp')} ${k('radarAzimuthLeft')} ${k('radarElevationDown')} ${k('radarAzimuthRight')} · ${k('radarElevationReset')}`, 'radar scan centre up / left / down / right (stops it following the picked target) · recentre (follows again)'],
  [`${k('countermeasures')} · ${k('periodicCountermeasures')} · ${k('autoDefense')}`, 'flares and chaff (hold to repeat, limited supply) · periodic release on/off · automatic release on detected threats on/off'],
  [`${k('countermeasureType')} · ${k('countermeasureProgram')}`, 'mixed / flare / chaff · single / burst / periodic program'],
  [`${k('jammer')} · ${k('towedDecoy')} · ${k('extinguish')}`, 'ECM on/off · deploy / cut towed decoy · fire extinguisher (engine-out aircraft can still glide)'],
  [k('alphaLimiter'), 'AoA limiter off / on (aircraft marked "AoA limiter switchable"): post-stall manoeuvres — Cobra: full aft stick at low speed (the HUD shows below which), centre the stick to recover (push if the nose stays up)'],
  [k('stovl'), `STOVL mode (F-35B): lift fan, nozzle down, roll posts — slow, it hovers: ${k('pitchDown')}/${k('pitchUp')} ${k('rollLeft')}/${k('rollRight')} move, ${k('throttleUp')}/${k('throttleDown')} up / down, mouse or ${k('yawLeft')}/${k('yawRight')} turn, let go = hold; hold ${k('pitchDown')} to fly out, ${k('stovl')} again above 300 km/h`],
  [k('brakes'), 'wheel brakes'],
  [`${k('brakeL')} · ${k('brakeR')}`, 'left / right wheel brake'],
  [`${k('parkingBrake')} · ${k('dragChute')}`, 'parking brake · drag chute'],
  [`${k('engineStart')} · ${k('canopy')}`, 'engines start (about 30 s to idle; airstart above ~430 km/h) / shut down on the ground · canopy open / close at a standstill'],
  [k('debugPanel'), 'debug panel'],
  [`${k('pause')} · ${k('hudUnits')} · ${k('mute')}`, 'pause · HUD units · sound on/off'],
  [k('respawn'), 'respawn'],
  [actionKeys('menu'), 'this menu during a flight (another aircraft or spawn); again to go back'],
  ['F1', 'toggle in-flight quick reference card (live key bindings)'],
  [`Wheel / ${k('zoomIn')} ${k('zoomOut')}`, 'camera distance'],
  [k('eject'), 'eject: press twice within 2 s'],
];

/** the last flight's choices and each type's fit and fuel, kept for the next session */
const LAST_KEY = 'flightsim.lastFlight';
const HUD_KEY = 'flightsim.hudDisplay';
const EFFECTS = { shadowCascades: 'Environment shadows', softParticles: 'Soft particles', localLights: 'Local dynamic lights' } as const;
const TABS = { quick: 'Quick Fly', mission: 'Loadout & Mission', online: 'Multiplayer', settings: 'Settings' } as const;
type MenuTab = keyof typeof TABS;
const SCENARIO_GROUPS: readonly { label: string; ids: readonly ScenarioId[] }[] = [
  { label: 'Air-to-Air Combat', ids: ['free', 'dogfight', 'intercept', 'awacs-bvr', 'wingman-combat', 'escort', 'airspace-defense', 'border-intercept', 'custom'] },
  { label: 'Strike & Air Defense Suppression', ids: ['sead', 'iads-sead', 'convoy-strike', 'cas', 'ground-strike', 'airfield-strike'] },
  { label: 'Maritime & Carrier Ops', ids: ['naval-strike', 'carrier-ops'] },
  { label: 'Flight & Combat Training', ids: ['radar-training', 'hmd-training', 'missile-training', 'gun-training', 'defense-training', 'datalink-training', 'launch-modes-training', 'awareness-training', 'ground-training', 'refuel-training'] },
];
const QUICK_SCENARIOS: readonly { id: ScenarioId; label: string }[] = [
  { id: 'free', label: 'Free flight' },
  { id: 'dogfight', label: 'Dogfight' },
  { id: 'intercept', label: 'BVR' },
  { id: 'awacs-bvr', label: 'AWACS BVR' },
  { id: 'iads-sead', label: 'IADS SEAD' },
  { id: 'naval-strike', label: 'Naval strike' },
  { id: 'carrier-ops', label: 'Carrier ops' },
];
function scenarioOptionsHtml(): string {
  const used = new Set<ScenarioId>();
  const groups = SCENARIO_GROUPS.map((g) => {
    const items = g.ids.flatMap((id) => {
      const s = SCENARIOS.find((item) => item.id === id);
      if (!s) return [];
      used.add(id);
      return [`<option value="${s.id}">${s.name}</option>`];
    });
    return items.length ? `<optgroup label="${g.label}">${items.join('')}</optgroup>` : '';
  }).join('');
  const rest = SCENARIOS.filter((s) => !used.has(s.id)).map((s) => `<option value="${s.id}">${s.name}</option>`).join('');
  return groups + rest;
}
function aircraftMeta(a: AircraftData): string {
  const tags: string[] = [a.origin];
  if ((a.signature?.rcs_m2.front ?? 5) < 0.2) tags.push('Stealth');
  if (a.sensors?.radar?.type === 'aesa') tags.push('AESA');
  if (a.propulsion.engines.some((e) => e.tvc)) tags.push('TVC');
  if (a.propulsion.stovl) tags.push('STOVL');
  if (a.avionics?.targetingPod === 'internal') tags.push('EOTS');
  if (a.fcs.limits.alphaLimiterSwitchable) tags.push(a.fcs.limits.alphaLimiterSwitchGameOnly ? 'AoA switch (game)' : 'Post-stall');
  return tags.join(' · ');
}
export interface HudPreferences { highContrast: boolean; hideCockpitMfds: boolean; unifiedHud: boolean }
type RoomRules = Pick<RoomSettings, 'mode' | 'mission' | 'weapons' | 'aircraft'>;
function storeSpecLabel(spec: string, catalog: WeaponCatalog): string {
  const p = parseStoreSpec(spec);
  const w = catalog[p.weaponId];
  if (!w) return spec;
  if (w.kind === 'gun') return w.name;
  const role = w.kind === 'equipment'
    ? w.role === 'fuel' ? 'Fuel tank'
      : w.role === 'gun-pod' ? 'Gun pod'
      : w.role === 'hts' ? 'HARM sensor'
      : w.role === 'irst-pod' ? 'IRST pod'
      : w.role === 'tgp' ? 'Targeting pod'
      : 'ECM'
    : w.kind === 'bomb' ? 'Air-to-ground' : 'Air-to-air';
  const totalKg = Math.round((p.rack ? p.rack.mass_kg : 0) + w.mass_kg * (w.kind === 'bomb' && w.salvo ? 1 : p.count));
  if (p.rack) return `${p.count}× ${w.name} (${p.rack.name}) · ${role} · ${totalKg} kg`;
  if (w.kind === 'bomb' && w.salvo) return `${w.name} (${w.salvo.rounds}×) · ${role} · ${totalKg} kg`;
  return `${w.name} · ${role} · ${totalKg} kg`;
}
const groundRoom = (r: RoomRules) => r.mode === 'pvp-ground' || r.mode === 'coop' && ['cas', 'sead', 'convoy-strike'].includes(r.mission);
function roomSummary(r: RoomRules | null): string {
  if (!r) return 'Multiplayer';
  return [r.mode === 'coop' ? `CO-OP · ${r.mission}` : r.mode.toUpperCase(),
    r.weapons === 'guns' ? groundRoom(r) ? 'A/A: CANNON ONLY' : 'CANNON ONLY' : r.weapons === 'ir' ? 'IR + CANNON' : null,
    groundRoom(r) ? 'AIR & GROUND' : 'AIR-TO-AIR'].filter(Boolean).join(' · ');
}
interface Remembered { choice?: SpawnChoice; fits?: Record<string, { loadout: Record<string, string>; equipment: EquipmentFit }>; fuel?: Record<string, FuelSelection> }

export class Menu {
  readonly el: HTMLDivElement;
  onStart: (c: SpawnChoice) => void = () => {};
  onReplay: () => void = () => {};
  onResume: (() => void) | null = null;
  readonly hudPreferences: HudPreferences = { highContrast: false, hideCockpitMfds: false, unifiedHud: false };
  private roomRules: RoomRules | null = null;
  /** set by the app: the graphics section reads and changes the settings through it */
  graphics: GraphicsSource | null = null;
  audio: AudioSource | null = null;
  private weatherSource: WeatherSource | null = null;
  /** set by the app: the weather section reads and changes the weather through it */
  set weather(source: WeatherSource) { this.weatherSource = source; this.refreshWeather(); }
  private controlsSection: ControlsSection | null = null;
  /** set by the app: the Controls section changes the running game through it */
  set controls(host: ControlsHost) {
    const body = this.el.querySelector<HTMLElement>('.controls-body')!;
    this.controlsSection = new ControlsSection(body, host, () => this.renderKeyHelp());
  }
  private fitAircraft = '';
  private scenarioAutoPreset = false;
  private scenarioAutoFuel = false;
  inspecting = false;
  private readonly fits = new Map<string, { loadout: Record<string, string>; equipment: EquipmentFit }>();
  private readonly fuelChoices = new Map<string, FuelSelection>();

  constructor(parent: HTMLElement, private readonly aircraft: AircraftData[], private readonly weapons: WeaponCatalog) {
    this.el = document.createElement('div');
    this.el.className = 'menu';
    this.el.dataset.open = 'true';
    const opts = aircraft
      .map(
        (a, i) => `<label class="ac"><input type="radio" name="ac" value="${a.id}" ${i === 0 ? 'checked' : ''}/>
        <span class="name">${a.name}</span><span class="desc">${aircraftMeta(a)}</span></label>`,
      )
      .join('');
    const groupedScenarios = scenarioOptionsHtml();
    this.el.innerHTML = `
      <div class="panel">
        <label class="lang-select">Language / 语言 <select name="lang"><option value="en">English</option><option value="zh">中文</option></select></label>
        <h1>Jet Fighter Flight Simulator</h1>
        <p class="sub">6-DOF · data-driven aerodynamics · Mouse Aim &amp; Full Real</p>
        <nav class="menu-tabs" role="tablist" aria-label="Flight menu">${Object.entries(TABS).map(([id, title]) =>
          `<button type="button" role="tab" id="flight-tab-${id}" aria-controls="flight-page-${id}" data-tab="${id}">${title}</button>`).join('')}</nav>
        <div class="menu-pages">
        <section class="cols" data-page="quick" id="flight-page-quick" role="tabpanel" aria-labelledby="flight-tab-quick">
          <div>
            <h2>Aircraft</h2>
            <div class="aclist">${opts}
              <button type="button" class="inspect-model offline-only" aria-haspopup="dialog">
                <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m12 2 10 5-10 5L2 7Zm-10 9 10 5 10-5M2 15l10 5 10-5"/></svg>
                <span>Inspect interior</span>
              </button>
            </div>
            <h2 class="offline-only">Quick mission</h2>
            <div class="quick-pills offline-only" role="group" aria-label="Featured scenarios">${QUICK_SCENARIOS.map((q) => `<button type="button" data-quick-pill="${q.id}">${q.label}</button>`).join('')}</div>
            <div class="quick-selects offline-only">
              <label>Scenario <select data-quick-scenario>${groupedScenarios}</select></label>
              <label>Loadout preset <select data-quick-preset></select></label>
            </div>
            <h2 class="offline-only">Mission briefing</h2>
            <p class="hint scenario-goal offline-only"></p>
            <p class="hint campaign-briefing offline-only" hidden></p>
            <details class="career offline-only"><summary>Career &amp; campaign</summary>
              <p class="hint career-stats"></p>
              <h2>Campaign · Operation Northern Shield</h2>
              <ol class="campaign-stages"></ol>
              <button class="career-reset" type="button">Reset career</button>
            </details>
            <details class="debrief" hidden><summary>Encounter debrief</summary><p class="hint debrief-summary"></p><div class="debrief-rows"></div></details>
            <button class="replay-launch" type="button" hidden>Open tactical replay</button>
            <p class="hint">Click the view after starting to capture the mouse. Esc releases it · F1 opens in-flight quick help.</p>
          </div><div>
            <div class="courses offline-only">
              <h2 id="course-title">Flight challenges</h2>
              <div class="course-options" role="radiogroup" aria-labelledby="course-title">
                ${Object.entries(COURSES).map(([id, course]) => `<label><input type="radio" name="course" value="${id}" ${id === 'coast' ? 'checked' : ''}><span>${course.name}</span></label>`).join('')}
              </div>
              <div class="course-profile"></div>
              <p class="course-goal" id="course-goal" aria-live="polite"></p>
              <div class="test-launch">
                <div class="course-stats">
                  <span><b class="gate-count"></b> <span>gates</span> · <b class="course-limit"></b></span>
                  <span><span>Aircraft best</span> <b class="course-best"></b></span>
                </div>
                <button class="course-go" type="button" aria-describedby="course-goal">Start challenge</button>
              </div>
            </div>
            <div class="test-flight offline-only">
              <h2>Flight test &amp; review</h2>
              <p class="hint">Fly solo with the selected aircraft, start and weather. Compare runs from the same starting conditions.</p>
              <div class="test-launch">
                <label>Return route <select name="flightVia"><option value="">Direct to departure</option>${AIRFIELDS.map(f => `<option value="${f.id}">Via ${f.name}</option>`).join('')}</select></label>
                <button type="button" class="test-go">Start test flight</button>
              </div>
              <p class="hint test-keys"><kbd></kbd> Retry 10 s <kbd></kbd> Flight review</p>
            </div>
          </div>
        </section>
        <section class="cols" data-page="mission" id="flight-page-mission" role="tabpanel" aria-labelledby="flight-tab-mission" hidden>
          <div>
            <h2 class="offline-only">Encounter</h2>
            <label class="scenario-label offline-only">Scenario <select name="scenario">${groupedScenarios}</select></label>
            <p class="hint mission-config-note offline-only" hidden>Mission routes and reinforcement waves set the opponent count, starting range and behaviour. You can choose aircraft, skill, wingmen and seed.</p>
            <label class="scenario-label offline-only">Opponent skill <select name="oppSkill"><option value="rookie">Rookie — slow to react, shoots early</option><option value="regular" selected>Regular</option><option value="ace">Ace — times its defence, waits for the kill shot</option></select></label>
            <details class="encounter-options offline-only"><summary>Spawn &amp; opponents</summary>
            <h2>Spawn</h2>
            <div class="spawn">
              <label>Start <select name="start"><option value="air">Air start</option><option value="runway">Runway (take-off)</option><option value="cold">Runway · cold and dark</option></select></label>
              <label>Airfield <select name="airfield">${AIRFIELDS.map((f) => `<option value="${f.id}">${f.name} · ${f.numbers.join('/')}</option>`).join('')}</select></label>
              <label>Altitude (m) <input name="alt" type="number" value="3000" step="500" min="100" max="18000"/></label>
              <label>Speed (km/h) <input name="speed" type="number" value="800" step="50" min="300" max="2200"/></label>
              <label>Heading (°) <input name="hdg" type="number" value="0" step="15" min="0" max="359"/></label>
            </div>
            <h2>Opponents</h2>
            <div class="spawn">
              <label>Number <select name="opp"><option value="0">None</option><option value="1">1</option><option value="2">2</option><option value="4">4</option></select></label>
              <label>Wingmen <select name="wingmen"><option value="0">None</option><option value="1">1</option><option value="2">2</option><option value="3">3</option></select></label>
              <label>Aircraft <select name="oppType"><option value="same">Same as mine</option><option value="random">Random</option>${aircraft.map((a) => `<option value="${a.id}">${a.name}</option>`).join('')}</select></label>
              <label>They fly <select name="oppBehaviour"><option value="chase">at you (chase)</option><option value="patrol">a patrol orbit</option><option value="combat">armed combat</option><option value="target">non-firing training target</option></select></label>
              <label>Distance (km) <input name="distance" type="number" value="10" min="0.5" max="120" step="0.5"/></label>
              <label>Bearing (°) <input name="bearing" type="number" value="0" min="-90" max="90" step="5"/></label>
              <label>Target aspect <select name="aspect"><option value="headon">Head-on</option><option value="tail">Same heading</option><option value="crossing">Crossing</option></select></label>
              <label>Seed <input name="seed" type="number" value="1" min="1" max="999999" step="1"/></label>
            </div>
            <label class="equipment-fit"><input type="checkbox" name="datalinkFreeBridge"/> Cross-platform datalink bridge (bypass IFDL/MADL/JIDS/Link 16/TKS-2 isolation)</label>
            </details>
            <h2>Fuel</h2>
            <div class="spawn fuel-options">
              <label>Internal fuel <select name="fuel">${START_FUEL_PERCENTAGES.map((p) => `<option value="${p}">${p}%</option>`).join('')}</select></label>
              <label>Bingo reserve <select name="bingoFuel">${BINGO_FUEL_PERCENTAGES.map((p) => `<option value="${p}">${p ? `${p}% capacity` : 'Off'}</option>`).join('')}</select></label>
            </div>
            <p class="hint fuel-summary"></p>
            <p class="hint">Internal fuel only. Bingo is your reserve reminder; critical fuel still warns at 5%. Fuel and payload both change take-off mass.</p>
          </div><div>
            <h2>Weapons &amp; equipment</h2>
            <div class="loadout-editor"></div>
          </div>
        </section>
        <section data-page="online" id="flight-page-online" role="tabpanel" aria-labelledby="flight-tab-online" hidden>
          <details class="online-options" open><summary>Online battle</summary><div class="online-body"></div></details>
        </section>
        <section class="cols" data-page="settings" id="flight-page-settings" role="tabpanel" aria-labelledby="flight-tab-settings" hidden>
          <div>
            <details class="weather-options offline-only"><summary>Weather &amp; time</summary>
              <div class="spawn">
                <label>Weather pattern <select name="wxPreset"><option value="manual">Manual · fixed</option><option value="fog">Rolling fog</option><option value="showers">Passing showers</option><option value="storm">Gusty storm</option></select></label>
                <label>Time of day <select name="wxHour"><option value="5.75">05:45 · dawn</option><option value="7.5">07:30 · morning</option><option value="10">10:00</option><option value="12">12:00 · noon</option><option value="14.5">14:30 · afternoon</option><option value="17">17:00</option><option value="18">18:00 · sunset</option><option value="18.6">18:36 · dusk</option><option value="22">22:00 · night</option></select></label>
                <label>Clouds <select name="wxClouds"><option value="clear">Clear sky</option><option value="few">Few</option><option value="scattered">Scattered</option><option value="broken">Broken</option><option value="overcast">Overcast</option></select></label>
                <label>Cloud base (m) <input name="wxBase" type="number" min="300" max="8000" step="100"/></label>
                <label>Surface wind (m/s) <input name="wxWind" type="number" min="0" max="40" step="1"/></label>
                <label>Wind from (°) <input name="wxFrom" type="number" min="0" max="359" step="10"/></label>
                <label>Turbulence <select name="wxTurb"><option value="0">None</option><option value="1">Light</option><option value="2">Moderate</option><option value="3">Severe</option></select></label>
              </div>
              <p class="hint">Dynamic weather is offline only. The sun moves at 12× speed. Rain reduces visibility and runway grip. Watch for icing in cold clouds.</p>
              <p class="hint">The wind grows with height (≈ ×1.9 at 1 km, strongest near 11 km) and veers; the aircraft and parachutes fly in it and the clouds drift with it. Turbulence bumps the jet as real gusts do.</p>
            </details>
            <details class="controls-help"><summary>Flight &amp; combat controls</summary>
            <table class="keys key-help"></table>
            <p class="hint">Rebind keys and set up a gamepad or joystick under Controls.</p>
            </details>
            <details class="controls-settings"><summary>Controls</summary><div class="controls-body"></div></details>
          </div><div>
            <details class="graphics-options"><summary>Graphics</summary>
            <div class="spawn">
              <label>Resolution <select name="resolution"></select></label>
              <label>Anti-aliasing <select name="msaa"><option value="1">MSAA 4×</option><option value="0">Off</option></select></label>
              <label>Sharpening <select name="sharpen"><option value="0">Off</option><option value="0.4">Light</option><option value="0.7">Normal</option><option value="1">Strong</option></select></label>
              <label>Bloom <select name="bloom"><option value="0">Off</option><option value="1">On (costs frame rate, most with MSAA)</option></select></label>
              <label>Fullscreen <select name="fullscreen"><option value="1">On Fly (keys locked)</option><option value="0">Off</option></select></label>
              <label>Persistent trails <select name="trails"><option value="high">High</option><option value="low">Low</option><option value="off">Off</option></select></label>
              <label>Camera buffet <select name="cameraBuffet"><option value="1">On</option><option value="0">Off</option></select></label>
              ${Object.entries(EFFECTS).map(([id, title]) => `<label>${title}<select name="${id}"><option value="0">Off</option><option value="1">On</option></select></label>`).join('')}
            </div>
            <p class="hint">Auto adjusts resolution when GPU-limited. Contrast-adaptive sharpening works with or without bloom.</p>
            <p class="hint graphics-note"></p>
            </details>
            <details class="hud-options"><summary>Flight display</summary>
              <label class="equipment-fit"><input type="checkbox" name="highContrast"/> High contrast HUD</label>
              <label class="equipment-fit"><input type="checkbox" name="hideCockpitMfds"/> Hide duplicate 2D cockpit displays</label>
              <label class="equipment-fit"><input type="checkbox" name="unifiedHud"/> Unified simplified HUD / RWR (disable US/RU/CN school symbology)</label>
            </details>
            <details class="audio-options"><summary>Sound &amp; voice</summary>
              <div class="spawn">
                <label>Master volume <input name="audioVolume" type="range" min="0" max="1" step="0.05" value="${CONTROLS.audio.volume}"/></label>
                <label>Engines &amp; flight <input name="engineVolume" type="range" min="0" max="1" step="0.05" value="1"/></label>
                <label>Weapons &amp; effects <input name="effectsVolume" type="range" min="0" max="1" step="0.05" value="1"/></label>
                <label>Warning tones <input name="warningVolume" type="range" min="0" max="1" step="0.05" value="1"/></label>
                <label>Music <input name="musicVolume" type="range" min="0" max="1" step="0.05" value="0.35"/></label>
                <label>English voice <select name="voiceEnabled"><option value="1">On</option><option value="0">Off</option></select></label>
                <label>Voice volume <input name="voiceVolume" type="range" min="0" max="1" step="0.05" value="${CONTROLS.audio.voiceVolume}"/></label>
              </div>
              <p class="hint voice-status">English voice availability is checked on this device.</p>
            </details>
          </div>
        </section>
        </div>
        <footer class="flight-actions">
          <p class="setup-error" role="alert" hidden></p>
          <div class="launch-summary"><strong class="launch-fit"></strong><span class="launch-rule"></span></div>
          <button type="button" class="resume" style="display:none">Resume</button>
          <button type="button" class="go">Fly</button>
        </footer>
      </div>`;
    parent.appendChild(this.el);
    this.initTabs();
    const inspect = this.el.querySelector<HTMLButtonElement>('.inspect-model')!;
    inspect.onclick = async () => {
      if (this.inspecting || this.el.classList.contains('online')) return;
      this.inspecting = this.el.inert = true;
      try {
        const { openModelRoom } = await import('./ModelRoom');
        await openModelRoom(parent, aircraft, this.fitAircraft);
      } catch (error) {
        console.error(error);
        this.showError('Could not open the aircraft viewer. Close other 3D windows and try again.');
      } finally {
        this.inspecting = this.el.inert = false;
        inspect.focus({ preventScroll: true });
      }
    };
    this.onlineBody.addEventListener('room-rules', (e) => {
      this.roomRules = (e as CustomEvent<RoomRules | null>).detail;
      this.refreshLaunchSummary();
    });
    this.el.querySelector('.resume')!.addEventListener('click', () => this.onResume?.());
    let hud: Partial<HudPreferences> | null = null;
    try { hud = JSON.parse(localStorage.getItem(HUD_KEY) ?? 'null'); } catch { /* use defaults */ }
    for (const id of ['highContrast', 'hideCockpitMfds', 'unifiedHud'] as const) {
      const input = this.el.querySelector<HTMLInputElement>(`[name="${id}"]`)!;
      this.hudPreferences[id] = input.checked = hud?.[id] === true;
      input.onchange = () => {
        this.hudPreferences[id] = input.checked;
        try { localStorage.setItem(HUD_KEY, JSON.stringify(this.hudPreferences)); } catch { /* session only */ }
      };
    }
    const audioChanged = () => {
      const value = (name: string) => this.el.querySelector<HTMLInputElement>(`[name="${name}"]`)!.value;
      this.audio?.apply({ volume: Number(value('audioVolume')), voiceEnabled: value('voiceEnabled') === '1', voiceVolume: Number(value('voiceVolume')),
        engineVolume: Number(value('engineVolume')), effectsVolume: Number(value('effectsVolume')), warningVolume: Number(value('warningVolume')), musicVolume: Number(value('musicVolume')) });
      this.refreshAudio();
    };
    for (const name of ['audioVolume', 'voiceEnabled', 'voiceVolume', ...MIX]) this.el.querySelector(`[name="${name}"]`)!.addEventListener('change', audioChanged);
    this.el.querySelector('.audio-options')!.addEventListener('toggle', () => this.refreshAudio());
    this.el.querySelectorAll('select[name="fuel"], select[name="bingoFuel"]').forEach((el) => el.addEventListener('change', () => {
      if ((el as HTMLSelectElement).name === 'fuel') this.scenarioAutoFuel = false;
      this.fuelChoices.set(this.fitAircraft, this.readFuelSelection()); this.updateFitSummary();
    }));
    const start = (trial: boolean, course?: CourseId) => {
      const q = (n: string) => this.el.querySelector<HTMLInputElement>(`[name="${n}"]`)!;
      const id = this.el.querySelector<HTMLInputElement>('input[name="ac"]:checked')!.value;
      const sel = (n: string) => this.el.querySelector<HTMLSelectElement>(`select[name="${n}"]`)!.value;
      const fit = this.readFit();
      const online = this.el.classList.contains('online');
      if (trial && online) return;
      const scenario = online || trial ? 'free' : sel('scenario') as ScenarioId;
      const setup: SpawnChoice = {
        id,
        start: (sel('start') as SpawnChoice['start']) ?? 'air',
        airfield: sel('airfield'),
        alt: Number(q('alt').value),
        speedKmh: Number(q('speed').value),
        heading: Number(q('hdg').value),
        opponents: { count: Number(sel('opp')), type: sel('oppType'), behaviour: scenarioDefinition(scenario).training && scenario !== 'defense-training' ? 'target' : sel('oppBehaviour') as OpponentChoice['behaviour'], distance_m: Number(q('distance').value) * 1000, bearing_deg: Number(q('bearing').value), aspect: sel('aspect') as 'headon' | 'tail' | 'crossing', seed: Number(q('seed').value), skill: sel('oppSkill') as AiSkill, wingmen: Number(sel('wingmen')) },
        scenario, loadout: fit.loadout, equipment: fit.equipment, ...this.readFuelSelection(),
        datalinkFreeBridge: this.el.querySelector<HTMLInputElement>('[name="datalinkFreeBridge"]')?.checked ?? false,
        ...(!trial && this.campaignStage !== null && CAMPAIGN[this.campaignStage]?.scenario === scenario ? { campaignStage: this.campaignStage } : {}),
      };
      const choice = trial ? soloChoice(setup, sel('flightVia'), course) : setup;
      try { this.validateChoice(choice); if (!online && !trial) this.remember(choice); this.setBusy(true); this.onStart(choice); }
      catch (error) { this.showError(error instanceof Error ? error.message : String(error)); }
    };
    this.el.querySelector<HTMLButtonElement>('.go')!.onclick = () => start(false);
    this.el.querySelector<HTMLButtonElement>('.test-go')!.onclick = () => start(true);
    this.el.querySelector<HTMLButtonElement>('.course-go')!.onclick = () => start(true, this.selectedCourse);
    this.el.querySelector('.course-options')!.addEventListener('change', () => this.refreshCourse());
    this.el.querySelectorAll<HTMLInputElement>('input[name="ac"]').forEach((radio) => radio.addEventListener('change', () => {
      if (this.fitAircraft) this.fits.set(this.fitAircraft, this.readFit()); this.renderFit(radio.value);
    }));
    this.el.querySelector<HTMLSelectElement>('[name="scenario"]')!.addEventListener('change', () => { this.setCampaignStage(null); this.applyScenario(); });
    this.el.querySelector<HTMLSelectElement>('[data-quick-scenario]')?.addEventListener('change', (event) => {
      const id = (event.target as HTMLSelectElement).value;
      const canonical = this.el.querySelector<HTMLSelectElement>('[name="scenario"]')!;
      canonical.value = id;
      this.setCampaignStage(null);
      this.applyScenario();
    });
    this.el.querySelectorAll<HTMLButtonElement>('[data-quick-pill]').forEach((btn) => btn.addEventListener('click', () => {
      const canonical = this.el.querySelector<HTMLSelectElement>('[name="scenario"]')!;
      canonical.value = btn.dataset.quickPill!;
      this.setCampaignStage(null);
      this.applyScenario();
    }));
    this.el.querySelector<HTMLSelectElement>('[data-quick-preset]')?.addEventListener('change', (event) => {
      const name = (event.target as HTMLSelectElement).value;
      this.scenarioAutoPreset = false;
      this.applyPreset(name);
      this.updateFitSummary();
    });
    this.el.querySelector('.career')!.addEventListener('toggle', () => this.renderCareer());
    this.el.querySelector<HTMLButtonElement>('.career-reset')!.addEventListener('click', () => {
      if (!this.career || !window.confirm('Reset the career record and the campaign?')) return;
      this.career.reset(); this.renderCareer();
    });
    this.el.querySelector<HTMLButtonElement>('.replay-launch')!.addEventListener('click', () => this.onReplay());
    this.renderFit(aircraft[0].id); this.applyScenario(); this.renderKeyHelp();
    this.el.querySelector('.controls-settings')!.addEventListener('toggle', (e) => {
      if ((e.target as HTMLDetailsElement).open) this.controlsSection?.render(); else this.controlsSection?.cancel();
    });
    this.restore();
    const departure = this.el.querySelector<HTMLSelectElement>('[name="airfield"]')!;
    const via = this.el.querySelector<HTMLSelectElement>('[name="flightVia"]')!;
    const refreshRoute = () => {
      if (via.value === departure.value) via.value = '';
      for (const option of via.options) option.hidden = option.value === departure.value;
    };
    departure.addEventListener('change', refreshRoute);
    refreshRoute();
    const weatherChanged = () => {
      if (!this.weatherSource || this.el.classList.contains('online')) return;
      const sel = (n: string) => this.el.querySelector<HTMLInputElement | HTMLSelectElement>(`[name="${n}"]`)!.value;
      const num = (n: string, lo: number, hi: number, fallback: number) => { const v = Number(sel(n)); return Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : fallback; };
      const cur = this.weatherSource.settings();
      this.weatherSource.apply({ preset: sel('wxPreset') as WeatherSettings['preset'], hour: Number(sel('wxHour')), clouds: sel('wxClouds') as CloudCover, cloudBase_m: num('wxBase', 300, 8000, cur.cloudBase_m),
        windSpeed_ms: num('wxWind', 0, 40, cur.windSpeed_ms), windFrom_deg: ((num('wxFrom', -360, 720, cur.windFrom_deg) % 360) + 360) % 360, turbulence: Number(sel('wxTurb')) as WeatherSettings['turbulence'] });
    };
    this.el.querySelectorAll('[name^="wx"]').forEach((e) => e.addEventListener('change', weatherChanged));
    const langSelect = this.el.querySelector<HTMLSelectElement>('select[name="lang"]')!;
    langSelect.value = lang();
    langSelect.addEventListener('change', () => {
      setLang(langSelect.value as Lang);
      this.refreshLaunchSummary();
      // the parts the menu writes itself are rewritten (the DOM watcher translates what is written)
      this.refreshGraphics(); this.refreshAudio(); this.renderKeyHelp(); this.controlsSection?.render();
    });
    const graphicsChanged = () => {
      if (!this.graphics) return;
      const r = this.el.querySelector<HTMLSelectElement>('select[name="resolution"]')!.value;
      this.graphics.apply({ resolution: r === 'auto' ? 'auto' : Number(r), msaa: this.el.querySelector<HTMLSelectElement>('select[name="msaa"]')!.value === '1', sharpen: Number(this.el.querySelector<HTMLSelectElement>('select[name="sharpen"]')!.value), bloom: this.el.querySelector<HTMLSelectElement>('select[name="bloom"]')!.value === '1', fullscreen: this.el.querySelector<HTMLSelectElement>('select[name="fullscreen"]')!.value === '1',
        trails: this.el.querySelector<HTMLSelectElement>('select[name="trails"]')!.value as GraphicsSettings['trails'], cameraBuffet: this.el.querySelector<HTMLSelectElement>('select[name="cameraBuffet"]')!.value === '1',
        ...Object.fromEntries(Object.keys(EFFECTS).map((key) => [key, this.el.querySelector<HTMLSelectElement>(`[name="${key}"]`)!.value === '1'])) });
      this.refreshGraphics();
    };
    this.el.querySelector('.graphics-options')!.addEventListener('change', graphicsChanged);
  }

  private initTabs(): void {
    const buttons = [...this.el.querySelectorAll<HTMLButtonElement>('[data-tab]')];
    buttons.forEach((b, i) => {
      b.onclick = () => this.openTab(b.dataset.tab as MenuTab);
      b.onkeydown = (e) => {
        const next = e.key === 'Home' ? 0 : e.key === 'End' ? buttons.length - 1
          : e.key === 'ArrowRight' ? (i + 1) % buttons.length : e.key === 'ArrowLeft' ? (i + buttons.length - 1) % buttons.length : -1;
        if (next < 0) return;
        e.preventDefault(); buttons[next].click(); buttons[next].focus();
      };
    });
    this.openTab('quick');
  }
  openTab(tab: MenuTab): void {
    this.controlsSection?.abortCapture();
    this.el.querySelectorAll<HTMLElement>('[data-page]').forEach((page) => { page.hidden = page.dataset.page !== tab; });
    this.el.querySelectorAll<HTMLButtonElement>('[data-tab]').forEach((b) => {
      const selected = b.dataset.tab === tab;
      b.setAttribute('aria-selected', String(selected)); b.tabIndex = selected ? 0 : -1;
    });
    this.el.querySelector('.menu-pages')!.scrollTop = 0;
  }
  private refreshLaunchSummary(): void {
    const ac = this.aircraft.find((a) => a.id === this.fitAircraft);
    const preset = this.el.querySelector<HTMLSelectElement>('[name="loadoutPreset"]')?.selectedOptions[0];
    this.el.querySelector('.launch-fit')!.textContent = [ac?.name, preset?.text].filter(Boolean).join(' · ');
    this.el.querySelector('.launch-rule')!.textContent = this.el.classList.contains('online')
      ? roomSummary(this.roomRules) : this.el.querySelector<HTMLSelectElement>('[name="scenario"]')!.selectedOptions[0]?.text ?? '';
  }

  private get selectedCourse(): CourseId {
    return this.el.querySelector<HTMLInputElement>('[name="course"]:checked')!.value as CourseId;
  }

  private refreshCourse(): void {
    const id = this.selectedCourse, route = COURSES[id], best = courseBest(id, this.fitAircraft);
    this.el.querySelector('.course-profile')!.innerHTML = courseProfile(id);
    this.el.querySelector('.course-goal')!.textContent = route.goal;
    this.el.querySelector('.gate-count')!.textContent = String(route.gates.length);
    this.el.querySelector('.course-limit')!.textContent = `${Math.floor(route.limit / 60)}:${String(route.limit % 60).padStart(2, '0')}`;
    this.el.querySelector('.course-best')!.textContent = best ? `${best.score} / 1000 · ${best.time.toFixed(1)} s` : '—';
  }

  /** The weather section from the current weather. */
  refreshWeather(): void {
    const w = this.weatherSource?.settings();
    if (!w) return;
    const set = (n: string, v: string) => { this.el.querySelector<HTMLInputElement | HTMLSelectElement>(`[name="${n}"]`)!.value = v; };
    const hours = [...this.el.querySelectorAll<HTMLOptionElement>('select[name="wxHour"] option')].map((o) => Number(o.value));
    set('wxPreset', w.preset);
    set('wxHour', String(hours.reduce((a, b) => (Math.abs(b - w.hour) < Math.abs(a - w.hour) ? b : a))));
    set('wxClouds', w.clouds); set('wxBase', String(w.cloudBase_m)); set('wxWind', String(w.windSpeed_ms)); set('wxFrom', String(w.windFrom_deg)); set('wxTurb', String(w.turbulence));
  }

  renderKeyHelp(): void {
    this.el.querySelector('.test-keys kbd:first-child')!.textContent = k('flightRetry');
    this.el.querySelector('.test-keys kbd:last-child')!.textContent = k('replay3d');
    this.el.querySelector('.key-help')!.innerHTML = keyHelp().map(([key, v]) => `<tr><td>${key}</td><td>${v}</td></tr>`).join('');
  }

  /** Keep the flight's choices (and every type's fit and fuel) for the next session. */
  private remember(choice: SpawnChoice): void {
    this.fits.set(this.fitAircraft, this.readFit());
    const r: Remembered = { choice, fits: Object.fromEntries(this.fits), fuel: Object.fromEntries(this.fuelChoices) };
    try { localStorage.setItem(LAST_KEY, JSON.stringify(r)); } catch { /* not kept: the next session starts from the defaults */ }
  }

  /** The last session's choices in the form (a type that is gone, or a fit that no longer loads, is left at its default). */
  private restore(): void {
    let r: Remembered;
    try { r = JSON.parse(localStorage.getItem(LAST_KEY) ?? 'null') as Remembered; } catch { return; }
    if (!r || typeof r !== 'object') return;
    for (const [id, fit] of Object.entries(r.fits ?? {})) {
      const data = this.aircraft.find((a) => a.id === id);
      if (!data || !fit || typeof fit.loadout !== 'object') continue;
      try { new Stores(data.stores, data.avionics).load(fit.loadout, this.weapons, fit.equipment); this.fits.set(id, { loadout: { ...fit.loadout }, equipment: { hmd: !!fit.equipment?.hmd, towed: !!fit.equipment?.towed, tgp: !!fit.equipment?.tgp } }); } catch { /* a fit that no longer loads */ }
    }
    for (const [id, fuel] of Object.entries(r.fuel ?? {})) {
      const data = this.aircraft.find((a) => a.id === id);
      if (data && fuel) try { this.fuelChoices.set(id, resolveFuelSelection(data.mass, fuel)); } catch { /* out of range */ }
    }
    const c = r.choice;
    if (!c || !this.aircraft.some((a) => a.id === c.id) || !c.opponents || !SCENARIOS.some((s) => s.id === (c.scenario ?? 'free'))) { this.renderFit(this.fitAircraft); return; }
    try {
      const { loadout: _loadout, equipment: _equipment, ...rest } = c;
      this.select({ ...rest, ...this.fits.get(c.id) });
    } catch { /* the stored choice does not fit this version: defaults */ }
  }

  /** Rebuild the graphics section (resolution choices are drawing-buffer sizes for the current window). */
  refreshGraphics(): void {
    const g = this.graphics;
    if (!g || !this.visible) return;
    const { ratio, max, size, msaaActive, bloomActive } = g.info();
    const ratios = [...new Set([2, 1.5, 1.25, 1, 0.75, max].filter((r) => r <= max + 1e-6))].sort((a, b) => b - a);
    const current = g.settings.resolution;
    if (current !== 'auto' && !ratios.includes(current)) ratios.push(current);
    const select = this.el.querySelector<HTMLSelectElement>('select[name="resolution"]')!;
    select.innerHTML = `<option value="auto">Auto — keeps up with the display (now ${size(ratio)})</option>${ratios.map((r) => `<option value="${r}">${size(r)} (${r}×)</option>`).join('')}`;
    select.value = String(current);
    this.el.querySelector<HTMLSelectElement>('select[name="msaa"]')!.value = g.settings.msaa ? '1' : '0';
    const sharpen = this.el.querySelector<HTMLSelectElement>('select[name="sharpen"]')!;
    sharpen.value = String(SHARPEN_LEVELS.reduce((a, b) => (Math.abs(b - g.settings.sharpen) < Math.abs(a - g.settings.sharpen) ? b : a)));
    sharpen.disabled = false;
    this.el.querySelector<HTMLSelectElement>('select[name="fullscreen"]')!.value = g.settings.fullscreen ? '1' : '0';
    this.el.querySelector<HTMLSelectElement>('select[name="bloom"]')!.value = g.settings.bloom ? '1' : '0';
    this.el.querySelector<HTMLSelectElement>('select[name="trails"]')!.value = g.settings.trails;
    this.el.querySelector<HTMLSelectElement>('select[name="cameraBuffet"]')!.value = g.settings.cameraBuffet ? '1' : '0';
    for (const key of Object.keys(EFFECTS) as (keyof typeof EFFECTS)[]) this.el.querySelector<HTMLSelectElement>(`[name="${key}"]`)!.value = g.settings[key] ? '1' : '0';
    this.el.querySelector<HTMLElement>('.graphics-note')!.textContent =
      (g.settings.msaa !== msaaActive || g.settings.bloom !== bloomActive ? 'Reload the page to apply the anti-aliasing / bloom change. ' : '') +
      (DESKTOP ? 'Desktop app: every key reaches the game, fullscreen is optional (Ctrl+⌘F). ' : 'Fullscreen locks the keyboard so ⌘W (radar cue up) reaches the game — outside it the browser closes the tab; hold Esc to leave fullscreen. ') +
      `${max}× draws every device pixel. A monitor in a scaled ("looks like") mode may show fewer pixels than that: on a 3440×1440 panel, 1× is already full detail, and higher only costs frame rate.`;
  }

  career: CareerSource | null = null;
  private campaignStage: number | null = null;

  /** the career totals and the campaign's stages (done, open, locked) */
  renderCareer(): void {
    const record = this.career?.record();
    if (!record) return;
    const stats = this.el.querySelector<HTMLElement>('.career-stats')!;
    const totals = document.createElement('span');
    totals.textContent = `${record.sorties} sorties · ${hoursMinutes(record.time_s)} airborne · ${record.airKills} air kills · ${record.groundKills} ground kills · ${record.friendlyKills} friendly kills · ${record.losses} aircraft lost · ${record.ejections} ejections · ${record.landings} landings`;
    const best = (rules: CareerRecord['campaignByRule'][number]) => (['standard', 'assisted'] as const).map((rule) => {
      const t = rules?.[rule]?.best_s;
      return `${rule}: ${t === undefined ? '—' : `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, '0')}`}`;
    }).join(' / ');
    // each completed mission its own element (mission names contain the " · " a translated line is split at)
    const missions = (Object.entries(record.missions) as [ScenarioId, { completed: number; best_s: number }][]).filter(([, m]) => m.completed > 0)
      .map(([id, m]) => { const s = document.createElement('span'); s.className = 'career-mission'; s.textContent = `${scenarioDefinition(id).name} ×${m.completed} · ${best(record.missionsByRule[id])}`; return s; });
    const done = document.createElement('span'); done.textContent = missions.length ? 'Missions completed:' : '';
    const types = Object.entries(record.types).map(([id, r]) => {
      const row = document.createElement('span'); row.className = 'career-type';
      row.textContent = `${this.aircraft.find((a) => a.id === id)?.name ?? id} · ${r.sorties} sorties · ${r.airKills} air / ${r.groundKills} ground / ${r.friendlyKills} friendly kills · ${r.losses} losses`;
      return row;
    });
    stats.replaceChildren(totals, document.createElement('br'), done, ...missions, ...types);
    const list = this.el.querySelector<HTMLOListElement>('.campaign-stages')!;
    list.replaceChildren(...CAMPAIGN.map((stage, i) => {
      const li = document.createElement('li'), done = record.campaign.includes(i), open = stageOpen(record, i);
      const button = document.createElement('button'); button.type = 'button'; button.disabled = !open;
      const title = document.createElement('b'), mission = document.createElement('span');
      title.textContent = stage.title; mission.textContent = scenarioDefinition(stage.scenario).name;
      button.append(title, ' — ', mission);
      button.addEventListener('click', () => this.chooseStage(i));
      const state = document.createElement('span'); state.className = 'stage-state';
      state.textContent = done ? 'Completed' : open ? i === nextStage(record) ? 'Next' : 'Open' : 'Locked';
      const times = document.createElement('small'); times.textContent = best(record.campaignByRule[i]);
      li.append(button, state, times);
      return li;
    }));
  }

  /** fly a campaign stage: its scenario, its aircraft, its briefing */
  private chooseStage(i: number): void {
    const stage = CAMPAIGN[i];
    const radio = this.el.querySelector<HTMLInputElement>(`input[name="ac"][value="${stage.aircraft}"]`);
    if (radio && !radio.checked) { if (this.fitAircraft) this.fits.set(this.fitAircraft, this.readFit()); radio.checked = true; this.renderFit(stage.aircraft); }
    this.el.querySelector<HTMLSelectElement>('[name="scenario"]')!.value = stage.scenario;
    this.applyScenario();
    this.setCampaignStage(i);
  }

  private setCampaignStage(i: number | null): void {
    this.campaignStage = i;
    const p = this.el.querySelector<HTMLElement>('.campaign-briefing')!;
    p.hidden = i === null;
    if (i !== null) p.textContent = `Campaign ${i + 1} / ${CAMPAIGN.length} · ${CAMPAIGN[i].title}: ${CAMPAIGN[i].briefing}`;
  }

  refreshAudio(): void {
    if (!this.audio) return;
    const settings = this.audio.info();
    const set = (name: string, value: string) => { this.el.querySelector<HTMLInputElement>(`[name="${name}"]`)!.value = value; };
    set('audioVolume', String(settings.volume)); set('voiceEnabled', settings.voiceEnabled ? '1' : '0'); set('voiceVolume', String(settings.voiceVolume));
    for (const name of MIX) set(name, String(settings[name]));
    this.el.querySelector<HTMLElement>('.voice-status')!.textContent = settings.voiceStatus === 'unavailable'
      ? 'No local English voice available. Warning tones and HUD messages remain enabled.'
      : settings.voiceStatus === 'disabled' ? 'Voice off. Warning tones remain enabled.' : 'Local English voice ready. Urgent warnings take priority.';
  }

  setDebrief(shots: readonly ShotRecord[], complete: boolean): void {
    const section = this.el.querySelector<HTMLDetailsElement>('.debrief')!;
    section.hidden = !shots.length;
    const rows = this.el.querySelector<HTMLElement>('.debrief-rows')!;
    rows.replaceChildren();
    const summary = this.el.querySelector<HTMLElement>('.debrief-summary')!;
    if (!complete) { summary.textContent = 'Full shot outcomes are available after the encounter.'; return; }
    const released = shots.filter((s) => s.missile !== null), hits = released.filter((s) => s.result === 'hit');
    summary.textContent = `${released.length} launched · ${hits.length} hit · ${shots.length - released.length} not launched`;
    const table = document.createElement('table'); table.className = 'keys';
    const resultLabels: Record<string, string> = { hit: 'HIT', expired: 'EXPIRED · NO CONFIRMED HIT', terrain: 'IMPACTED TERRAIN', detonation: 'BURST · NO CONFIRMED HIT', 'invalid-state': 'SIMULATION ERROR', unknown: 'RESULT UNKNOWN', 'in-flight': 'IN FLIGHT' };
    for (const shot of shots.slice(-32)) {
      const tr = document.createElement('tr');
      const events = [shot.metrics?.decoyCaptures ? 'FOLLOWED DECOY' : '', shot.metrics?.targetChanges ? 'CHANGED CONTACT' : '', shot.transitions.some((t) => t.to === 'lost') ? 'LOST OBSERVATION' : ''].filter(Boolean);
      const outcome = resultLabels[shot.result] ?? shot.result.replace(/^not-launched:/, 'NOT LAUNCHED:').toUpperCase();
      for (const value of [`${shot.started.toFixed(1)}s`, `${shot.weapon.toUpperCase()} · ${shot.mode.toUpperCase()}`,
        `${outcome}${shot.impacts.length ? ` · TN${shot.impacts.join(', TN')}` : ''}${events.length ? `; EVENTS: ${events.join(', ')}` : ''}`]) {
        const td = document.createElement('td'); td.textContent = value; tr.appendChild(td);
      }
      table.appendChild(tr);
    }
    rows.appendChild(table);
  }

  setReplayAvailable(available: boolean): void { this.el.querySelector<HTMLButtonElement>('.replay-launch')!.hidden = !available; }

  /** the Fly button's label (online: "Fly online", "Respawn") */
  private flyLabel = 'Fly';
  /** in a room: the encounter's settings give way to the room's, and Fly enters the room's game */
  setOnline(label: string | null, settings?: RoomRules | null): void {
    this.el.classList.toggle('online', label !== null);
    if (settings !== undefined || label === null) this.roomRules = settings ?? null;
    this.flyLabel = label ?? 'Fly';
    const button = this.el.querySelector<HTMLButtonElement>('.go')!;
    if (!button.disabled) button.textContent = this.flyLabel;
    this.refreshLaunchSummary();
  }
  /** the Online section's container (app/Online.ts fills it) */
  get onlineBody(): HTMLElement { return this.el.querySelector<HTMLElement>('.online-body')!; }
  openOnline(): void { this.openTab('online'); this.el.querySelector<HTMLDetailsElement>('.online-options')!.open = true; }

  setBusy(busy: boolean): void {
    this.el.querySelector<HTMLButtonElement>('.inspect-model')!.disabled = busy;
    this.el.querySelector<HTMLButtonElement>('.test-go')!.disabled = busy;
    this.el.querySelector<HTMLButtonElement>('.course-go')!.disabled = busy;
    const button = this.el.querySelector<HTMLButtonElement>('.go')!;
    button.disabled = busy; button.textContent = busy ? 'Starting…' : this.flyLabel;
    if (busy) this.el.querySelector<HTMLElement>('.setup-error')!.hidden = true;
  }
  showError(message: string): void {
    this.show(); this.setBusy(false);
    const error = this.el.querySelector<HTMLElement>('.setup-error')!; error.textContent = message; error.hidden = false;
  }
  validateChoice(choice: SpawnChoice): void {
    const data = this.aircraft.find((a) => a.id === choice.id);
    if (!data) throw new Error('Choose an aircraft.');
    resolveFuelSelection(data.mass, choice);
    const stores = new Stores(data.stores, data.avionics); stores.load(choice.loadout, this.weapons, choice.equipment);
    if (this.el?.classList?.contains('online') ?? !!this.roomRules) {
      Menu.prototype.validateRoom.call(this, choice, stores);
    } else Menu.prototype.validateEncounter.call(this, choice, data, stores);
  }
  private validateRoom(choice: SpawnChoice, stores: Stores): void {
    const r = this.roomRules;
    if (!r) return;
    if (r.aircraft && !r.aircraft.includes(choice.id)) throw new Error('This aircraft is not allowed in this room.');
    if (!groundRoom(r) && stores.stations.some((s) => s.bomb)) throw new Error('This is an air-to-air room. Remove air-to-ground stores.');
    if (r.weapons === 'guns' && stores.stations.some((s) => s.weapon)) throw new Error('This room is cannon only for air-to-air stores. Remove the missiles.');
    if (r.weapons === 'ir' && stores.stations.some((s) => s.weapon && s.weapon.seekerType !== 'ir')) throw new Error('This room allows IR missiles and cannon only.');
  }
  private validateEncounter(choice: SpawnChoice, data: AircraftData, stores: Stores): void {
    if (![choice.alt, choice.speedKmh, choice.heading, choice.opponents.distance_m ?? 10000, choice.opponents.bearing_deg ?? 0, choice.opponents.seed ?? 1].every(Number.isFinite)) throw new Error('Enter finite values for the encounter.');
    const seed = choice.opponents.seed ?? 1;
    if (!Number.isInteger(seed) || seed < 1 || seed > 999999) throw new Error('Seed must be an integer from 1 to 999999.');
    if (![0, 1, 2, 4].includes(choice.opponents.count)) throw new Error('Choose 0, 1, 2 or 4 opponents.');
    if (![0, 1, 2, 3].includes(choice.opponents.wingmen ?? 0)) throw new Error('Choose 0 to 3 wingmen.');
    if (Math.abs(choice.opponents.bearing_deg ?? 0) > 90) throw new Error('Opponent bearing must be between -90° and 90°.');
    if (choice.alt < 100 || choice.alt > 18000 || choice.speedKmh < 300 || choice.speedKmh > 2200) throw new Error('Altitude must be 100–18000 m and speed 300–2200 km/h.');
    if ((choice.opponents.distance_m ?? 10000) < 500 || (choice.opponents.distance_m ?? 10000) > 120000) throw new Error('Opponent distance must be 0.5–120 km.');
    const strikeMission = choice.scenario === 'sead' || choice.scenario === 'iads-sead' || choice.scenario === 'naval-strike' || choice.scenario === 'convoy-strike' || choice.scenario === 'cas' || choice.scenario === 'airfield-strike' || choice.scenario === 'refuel-training' || choice.scenario === 'carrier-ops';
    if ((choice.scenario ?? 'free') !== 'free' && !choice.scenario?.startsWith('ground-') && !strikeMission && !isAirMissionId(choice.scenario ?? '') && choice.opponents.count < 1) throw new Error('This encounter needs at least one opponent.');
    if (isAirMissionId(choice.scenario ?? '') && choice.start !== 'air') throw new Error('This timed air mission uses an air start.');
    const missiles = stores.stations.flatMap((s) => s.weapon ? [s.weapon] : []);
    const bombs = stores.stations.filter((s) => s.bomb).length;
    if (choice.scenario === 'ground-training' && !bombs) throw new Error('Ground-attack training needs bombs. Choose the ground-attack preset on F-16C or Su-27S.');
    if (choice.scenario === 'ground-strike' && !bombs && !stores.gun) throw new Error('Ground strike needs bombs or a cannon.');
    if (choice.scenario === 'airfield-strike' && !bombs && !stores.gun) throw new Error('Northfield facility challenge needs bombs or a cannon.');
    const guided = stores.stations.flatMap((s) => s.bomb?.guidance ? [s.bomb.guidance.type] : []);
    if ((choice.scenario === 'sead' || choice.scenario === 'iads-sead') && !guided.length) throw new Error('SEAD needs anti-radiation missiles or guided bombs. Choose the SEAD preset on F-16C, Su-27S or Su-57.');
    if (choice.scenario === 'naval-strike' && !guided.length && !bombs) throw new Error('Naval strike needs anti-ship missiles or guided bombs. Choose an anti-ship or strike preset.');
    if (choice.scenario === 'convoy-strike' && !bombs && !stores.gun) throw new Error('The convoy strike needs air-to-ground stores or a cannon.');
    if (choice.scenario === 'cas' && !bombs) throw new Error('Close air support needs air-to-ground stores: Mavericks, guided or unguided bombs.');
    if (guided.includes('laser') && !(data.avionics?.targetingPod === 'internal' || stores.hasExternalTgp())) throw new Error('Laser-guided bombs need a targeting pod to designate.');
    if (choice.scenario === 'carrier-ops' && !data.propulsion.stovl) throw new Error('Carrier qualification is for a STOVL jet: the F-35B (the carrier has no catapult or arresting wires).');
    if (choice.scenario === 'refuel-training' && (data.avionics?.refuelling?.type ?? 'none') === 'none') throw new Error(`The ${data.name} has no air-to-air refuelling. Choose a receiver with a boom receptacle or a probe.`);
    if (choice.scenario === 'gun-training' && !stores.gun) throw new Error('Cannon training needs an aircraft with a cannon.');
    if (choice.scenario === 'hmd-training' && (!missiles.some((m) => m.seekerType === 'ir') || !(data.avionics?.hmd === 'standard' || choice.equipment?.hmd))) throw new Error('Helmet training needs a helmet sight and an IR missile.');
    if (choice.scenario === 'missile-training' && !missiles.some((m) => m.seekerType !== 'ir')) throw new Error('Radar missile training needs an ARH or SARH missile.');
    if (choice.scenario === 'datalink-training' && (!data.avionics?.datalink || !missiles.some((m) => missileProfile(m).modes.includes('datalink')))) throw new Error('Datalink training needs a network-equipped aircraft and an active radar missile. One instructor wingman is included.');
    if (choice.scenario === 'launch-modes-training' && !stores.stations.some((s) => s.weapon && missileProfile(s.weapon).modes.some((m) => m !== 'normal'))) throw new Error('Launch-mode training needs an active radar missile or an internal IR missile.');
    if (choice.scenario === 'awareness-training' && (!data.sensors?.radar || !data.sensors.rwr)) throw new Error('Awareness training needs radar and a radar warning receiver.');
  }
  private readFit(): { loadout: Record<string, string>; equipment: EquipmentFit } {
    const loadout: Record<string, string> = {};
    this.el.querySelectorAll<HTMLSelectElement>('[data-station]').forEach((s) => { if (s.value) loadout[s.dataset.station!] = s.value; });
    return { loadout, equipment: { hmd: this.el.querySelector<HTMLInputElement>('[name="fitHmd"]')?.checked ?? false, towed: this.el.querySelector<HTMLInputElement>('[name="fitTowed"]')?.checked ?? false, tgp: this.el.querySelector<HTMLInputElement>('[name="fitTgp"]')?.checked ?? false } };
  }
  private readFuelSelection(): FuelSelection {
    const value = (name: string) => Number(this.el.querySelector<HTMLSelectElement>(`select[name="${name}"]`)!.value) / 100;
    return { fuelFraction: value('fuel'), bingoFuelFraction: value('bingoFuel') };
  }
  private renderFit(id: string): void {
    this.fitAircraft = id;
    this.refreshCourse();
    const data = this.aircraft.find((a) => a.id === id)!, stores = data.stores;
    const fuel = this.fuelChoices.get(id) ?? resolveFuelSelection(data.mass);
    this.el.querySelector<HTMLSelectElement>('select[name="fuel"]')!.value = String(Math.round(fuel.fuelFraction * 100));
    this.el.querySelector<HTMLSelectElement>('select[name="bingoFuel"]')!.value = String(Math.round(fuel.bingoFuelFraction * 100));
    const fit = this.fits.get(id) ?? { loadout: stores?.loadouts[stores.defaultLoadout] ?? {}, equipment: defaultEquipment() };
    const editor = this.el.querySelector<HTMLElement>('.loadout-editor')!;
    const presetOptions = `<option value="custom">Custom</option>${Object.keys(stores?.loadouts ?? {}).map((name) => `<option value="${name}">${name}</option>`).join('')}<option value="ir-only">IR missiles</option><option value="bvr-only">Radar missiles</option><option value="gun-only">Cannon only / clean</option>`;
    editor.innerHTML = `<label class="scenario-label">Preset <select name="loadoutPreset">${presetOptions}</select></label>
      <div class="station-list">${(stores?.stations ?? []).map((station) => `<label><span>${station.id}<small>${station.bay ? `Bay ${station.bay}` : 'External'}</small></span><select data-station="${station.id}" aria-label="Station ${station.id}" aria-describedby="fit-delta-${station.id}"><option value="">Empty</option>${station.types.filter((spec) => isValidStoreSpec(spec, this.weapons)).map((spec) => `<option value="${spec}" ${fit.loadout[station.id] === spec ? 'selected' : ''}>${storeSpecLabel(spec, this.weapons)}</option>`).join('')}</select><small class="station-delta" id="fit-delta-${station.id}"></small></label>`).join('')}</div>
      ${data.avionics?.hmd === 'optional' ? `<label class="equipment-fit"><input type="checkbox" name="fitHmd" ${fit.equipment.hmd ? 'checked' : ''}/> Helmet sight retrofit (game)</label>` : ''}
      ${data.avionics?.towed ? `<label class="equipment-fit"><input type="checkbox" name="fitTowed" ${fit.equipment.towed ? 'checked' : ''}/> Towed decoy kit · 2 decoys (game)</label>` : ''}
      ${data.avionics?.targetingPod === 'pod' ? `<label class="equipment-fit"><input type="checkbox" name="fitTgp" ${fit.equipment.tgp ? 'checked' : ''}/> Targeting pod · laser designation (210 kg)</label>` : ''}
      <p class="fit-summary"></p><p class="hint fit-comparison"></p><p class="hint">Equipment capabilities are game estimates; optional fits are game modifications. External stores add weight, drag and radar reflection.</p>`;
    const quickPreset = this.el.querySelector<HTMLSelectElement>('[data-quick-preset]');
    if (quickPreset) quickPreset.innerHTML = presetOptions;
    editor.querySelector<HTMLSelectElement>('[name="loadoutPreset"]')!.addEventListener('change', (event) => {
      this.scenarioAutoPreset = false;
      this.applyPreset((event.target as HTMLSelectElement).value); this.updateFitSummary();
    });
    editor.querySelectorAll('select[data-station], input').forEach((e) => e.addEventListener('change', () => {
      this.scenarioAutoPreset = false;
      this.fits.set(id, this.readFit()); this.syncPreset(); this.updateFitSummary();
    }));
    this.syncPreset(stores?.defaultLoadout);
    this.updateFitSummary();
  }
  private presetFit(name: string): Record<string, string> {
    const data = this.aircraft.find((a) => a.id === this.fitAircraft)!.stores;
    if (data?.loadouts[name]) return data.loadouts[name];
    if (name === 'gun-only' || !data) return {};
    return Object.fromEntries(data.stations.flatMap((s) => {
      const item = s.types.find((spec) => {
        const p = parseStoreSpec(spec);
        if (p.rack) return false;
        const w = this.weapons[p.weaponId]; return w?.kind === 'missile' && (name === 'ir-only' ? w.seekerType === 'ir' : w.seekerType !== 'ir');
      });
      return item ? [[s.id, item]] : [];
    }));
  }
  private syncPreset(preferred?: string): void {
    const select = this.el.querySelector<HTMLSelectElement>('[name="loadoutPreset"]')!;
    const fit = this.readFit().loadout;
    select.value = [preferred ?? select.value, ...Array.from(select.options, (o) => o.value)].find((key) => {
      if (key === 'custom') return false;
      const p = this.presetFit(key);
      return Object.keys(fit).length === Object.keys(p).length && Object.keys(fit).every((id) => fit[id] === p[id]);
    }) ?? 'custom';
    const quickPreset = this.el.querySelector<HTMLSelectElement>('[data-quick-preset]');
    if (quickPreset) quickPreset.value = select.value;
  }
  private syncQuickMission(id: ScenarioId): void {
    const quickSel = this.el.querySelector<HTMLSelectElement>('[data-quick-scenario]');
    if (quickSel) quickSel.value = id;
    this.el.querySelectorAll<HTMLButtonElement>('[data-quick-pill]').forEach((btn) => {
      btn.setAttribute('aria-pressed', String(btn.dataset.quickPill === id));
    });
  }
  private applyPreset(name: string): void {
    if (name === 'custom') return;
    const map = this.presetFit(name);
    this.el.querySelectorAll<HTMLSelectElement>('[data-station]').forEach((select) => {
      select.value = map[select.dataset.station!] ?? '';
    });
    // laser bombs come with the pod that designates for them (unless an explicit TGP pod is already loaded on a station)
    const tgp = this.el.querySelector<HTMLInputElement>('[name="fitTgp"]');
    const hasStationTgp = Object.values(map ?? {}).some((spec) => { const w = this.weapons[parseStoreSpec(spec).weaponId]; return w?.kind === 'equipment' && w.role === 'tgp'; });
    if (tgp && !hasStationTgp && Object.values(map ?? {}).some((spec) => { const w = this.weapons[parseStoreSpec(spec).weaponId]; return w?.kind === 'bomb' && w.guidance?.type === 'laser'; })) tgp.checked = true;
    this.fits.set(this.fitAircraft, this.readFit());
    this.syncPreset(name);
  }
  private updateFitSummary(): void {
    const data = this.aircraft.find((a) => a.id === this.fitAircraft)!, fit = this.readFit(), stores = new Stores(data.stores, data.avionics);
    const summary = this.el.querySelector<HTMLElement>('.fit-summary')!;
    const fuelSummary = this.el.querySelector<HTMLElement>('.fuel-summary')!;
    const comparison = this.el.querySelector<HTMLElement>('.fit-comparison')!;
    this.refreshLaunchSummary();
    try {
      stores.load(fit.loadout, this.weapons, fit.equipment);
      const fuel = resolveFuelSelection(data.mass, this.readFuelSelection());
      const mass = fuelLoadSummary(data.mass, fuel.fuelFraction, stores.masses.reduce((sum, item) => sum + item.mass, 0));
      const dropFuel = stores.masses.reduce((sum, m) => sum + (m.fuel_kg ?? 0), 0);
      fuelSummary.textContent = `${Math.round(mass.fuelKg)} / ${Math.round(mass.capacityKg)} kg internal fuel${dropFuel ? ` · ${Math.round(dropFuel)} kg in drop tanks` : ''} · ${Math.round(mass.takeoffMassKg + dropFuel)} kg take-off mass · Bingo ${fuel.bingoFuelFraction ? `${Math.round(mass.capacityKg * fuel.bingoFuelFraction)} kg` : 'off'}${fuel.bingoFuelFraction > 0 && fuel.fuelFraction <= fuel.bingoFuelFraction ? ' · already at reserve' : ''}`;
      const missiles = stores.stations.reduce((n, s) => n + (s.weapon ? Math.max(1, s.count) : 0), 0);
      const ecm = data.avionics?.jammer === 'standard' || stores.hasJammerPod();
      const bombs = stores.stations.reduce((n, s) => n + (s.bomb ? Math.max(1, s.count) : 0), 0);
      const tgpState = data.avionics?.targetingPod === 'internal' ? 'internal' : stores.hasExternalTgp() ? 'fitted' : 'none';
      summary.textContent = `${missiles} missiles${bombs ? ` · ${bombs} air-to-ground` : ''} · ${stores.gun ? `${stores.gun.rounds} cannon rounds` : 'No cannon'} · ${Math.round(stores.masses.reduce((sum, m) => sum + m.mass, 0))} kg payload\nHMD ${data.avionics?.hmd === 'standard' || fit.equipment.hmd ? 'fitted' : 'not fitted'} · MAWS ${data.avionics?.maws.range_m ? 'fitted' : 'none'} · ECM ${ecm ? 'fitted' : 'not fitted'} · TGP ${tgpState}`;
      const base = new Stores(data.stores, data.avionics);
      base.load(data.stores?.loadouts['air-to-air'] ?? data.stores?.loadouts[data.stores.defaultLoadout], this.weapons, defaultEquipment());
      const baseMass = fuelLoadSummary(data.mass, fuel.fuelFraction, base.masses.reduce((s, m) => s + m.mass + (m.fuel_kg ?? 0), 0)).takeoffMassKg;
      const currentMass = mass.takeoffMassKg + dropFuel;
      const signed = (n: number, precision: number) => `${n >= 0 ? '+' : ''}${n.toFixed(precision)}`;
      const drag = (s: Stores) => s.drag.reduce((n, d) => n + d.area, 0);
      const relative = (n: number) => Math.abs(n) < 1e-8 ? 'unchanged' : n > 0 ? 'higher' : 'lower';
      comparison.textContent = `Compared with baseline air-to-air fit at the same internal fuel: ${signed(currentMass - baseMass, 0)} kg · thrust/weight ${signed((baseMass / currentMass - 1) * 100, 1)}% · simulated store drag ${relative(drag(stores) - drag(base))} · game RCS ${relative(stores.rcsAdded - base.rcsAdded)}`;
      this.el.querySelectorAll<HTMLSelectElement>('select[data-station]').forEach((select) => {
        const baseline = base.stations.find((s) => s.id === select.dataset.station)!;
        const baseSpec = baseline.rack && baseline.store ? `${baseline.rack.id}:${baseline.count}x${baseline.store.id}` : baseline.store?.id ?? '';
        const baseStationMass = stationMassKg(baseline) + (baseline.equipment?.fuel_kg ?? 0);
        const specStats = (spec: string) => {
          if (!spec) return { kg: 0, drag: 0, rcs: 0 };
          const p = parseStoreSpec(spec), w = this.weapons[p.weaponId];
          if (!w || w.kind === 'gun') return { kg: 0, drag: 0, rcs: 0 };
          const kg = (p.rack ? p.rack.mass_kg : 0) + w.mass_kg * (w.kind === 'bomb' && w.salvo ? 1 : p.count) + (w.kind === 'equipment' ? w.fuel_kg ?? 0 : 0);
          const dragMult = w.kind === 'bomb' && w.salvo ? 1 : 1 + 0.55 * Math.max(0, p.count - 1);
          const rcsMult = w.kind === 'bomb' && w.salvo ? 1 : 1 + 0.45 * Math.max(0, p.count - 1);
          return {
            kg,
            drag: (p.rack ? p.rack.dragArea_m2 : 0) + w.carriage.dragArea_m2 * dragMult,
            rcs: (p.rack ? p.rack.rcs_m2 : 0) + w.carriage.rcs_m2 * rcsMult,
          };
        };
        const baseStats = specStats(baseSpec);
        const describe = (spec: string) => {
          if (spec === baseSpec) return 'Baseline fit';
          const cur = specStats(spec);
          const kg = cur.kg - baseStationMass;
          const dDrag = baseline.bay ? 0 : cur.drag - baseStats.drag;
          const dRcs = baseline.bay ? 0 : cur.rcs - baseStats.rcs;
          return `vs baseline: ${signed(kg, 0)} kg · T/W ${signed((baseMass / (baseMass + kg) - 1) * 100, 1)}% · drag ${relative(dDrag)} · game RCS ${relative(dRcs)}`;
        };
        for (const option of select.options) option.title = describe(option.value);
        const caption = this.el.querySelector<HTMLElement>(`#fit-delta-${baseline.id}`)!;
        caption.textContent = describe(select.value);
      });
    } catch (error) { summary.textContent = error instanceof Error ? error.message : String(error); fuelSummary.textContent = comparison.textContent = ''; }
  }
  private applyScenario(): void {
    const id = this.el.querySelector<HTMLSelectElement>('[name="scenario"]')!.value as ScenarioId, scenario = scenarioDefinition(id);
    this.syncQuickMission(id);
    this.updateMissionFields(id);
    this.refreshLaunchSummary();
    this.el.querySelector<HTMLElement>('.scenario-goal')!.textContent = withKeys(scenario.goal);
    const set = (name: string, value: string) => { this.el.querySelector<HTMLInputElement | HTMLSelectElement>(`[name="${name}"]`)!.value = value; };
    this.el.querySelector<HTMLDetailsElement>('.encounter-options')!.open = id === 'custom';
    const data = this.aircraft.find((a) => a.id === this.fitAircraft)!;
    const restoreDefaultFuel = () => {
      if (!this.scenarioAutoFuel) return;
      const def = resolveFuelSelection(data.mass);
      set('fuel', String(Math.round(def.fuelFraction * 100)));
      this.fuelChoices.set(this.fitAircraft, this.readFuelSelection());
      this.scenarioAutoFuel = false;
    };
    const restoreAirDefaultIfNeeded = (forceWhenCarryingBombs: boolean) => {
      const defPreset = data.stores?.defaultLoadout;
      if (!defPreset) return;
      const carriesBombs = forceWhenCarryingBombs && Object.values(this.readFit().loadout).some((spec) => this.weapons[parseStoreSpec(spec).weaponId]?.kind === 'bomb');
      if (this.scenarioAutoPreset || carriesBombs) {
        this.applyPreset(defPreset);
        this.scenarioAutoPreset = false;
      }
    };
    if (id === 'custom') return;
    if (id === 'free') {
      restoreDefaultFuel();
      restoreAirDefaultIfNeeded(false);
      this.updateFitSummary();
      return;
    }
    set('start', 'air'); set('alt', String(scenario.altitude)); set('distance', String(scenario.distance / 1000));
    set('bearing', String(scenario.bearing)); set('aspect', scenario.aspect); set('opp', String(scenario.count));
    set('wingmen', id === 'datalink-training' || id === 'wingman-combat' || id === 'awacs-bvr' || id === 'naval-strike' || isAirMissionId(id) ? '1' : '0');
    set('oppType', id === 'defense-training' ? 'f16c' : 'su27'); set('oppBehaviour', scenario.training && id !== 'defense-training' ? 'target' : 'combat');
    if (id !== 'carrier-ops' && id !== 'refuel-training') restoreDefaultFuel();
    if (id === 'ground-training' || id === 'ground-strike') {
      if (!data.stores?.loadouts['ground-attack']) {
        this.fits.set(this.fitAircraft, this.readFit());
        this.el.querySelector<HTMLInputElement>('input[name="ac"][value="f16c"]')!.checked = true; this.renderFit('f16c');
      }
      set('speed', '650'); set('hdg', '0'); this.applyPreset('ground-attack'); this.scenarioAutoPreset = true; this.updateFitSummary(); return;
    }
    if (id === 'carrier-ops') {
      if (!data.propulsion.stovl) {
        this.fits.set(this.fitAircraft, this.readFit());
        this.el.querySelector<HTMLInputElement>('input[name="ac"][value="f35b"]')!.checked = true; this.renderFit('f35b');
      } else {
        restoreAirDefaultIfNeeded(false);
      }
      set('fuel', '60'); this.scenarioAutoFuel = true; this.fuelChoices.set(this.fitAircraft, this.readFuelSelection()); this.updateFitSummary(); return;
    }
    if (id === 'refuel-training') {
      if ((data.avionics?.refuelling?.type ?? 'none') === 'none') {
        this.fits.set(this.fitAircraft, this.readFit());
        this.el.querySelector<HTMLInputElement>('input[name="ac"][value="f16c"]')!.checked = true; this.renderFit('f16c');
      } else {
        restoreAirDefaultIfNeeded(false);
      }
      set('speed', '720'); set('hdg', '0'); set('fuel', '30'); this.scenarioAutoFuel = true; this.fuelChoices.set(this.fitAircraft, this.readFuelSelection()); this.updateFitSummary(); return;
    }
    if (id === 'sead' || id === 'iads-sead' || id === 'naval-strike' || id === 'convoy-strike' || id === 'cas' || id === 'airfield-strike') {
      // the first preset this aircraft has for the job; the F-16C's otherwise
      const wanted = id === 'sead' || id === 'iads-sead'
        ? ['SEAD', 'SEAD · AARGM-ER', 'SEAD · LD-10']
        : id === 'naval-strike'
          ? ['anti-ship · Harpoon', 'anti-ship · JSM', 'anti-ship · YJ-83K', 'anti-ship · Kh-31A', 'anti-ship · Kh-35U', 'SDB II stealth', 'JDAM strike', 'strike']
          : id === 'airfield-strike'
            ? ['JDAM strike', 'laser strike', 'strike', 'ground-attack']
            : ['Maverick', 'laser strike', 'strike', 'JDAM strike', 'ground-attack'];
      let preset = wanted.find((name) => data.stores?.loadouts[name]);
      if (!preset) {
        this.fits.set(this.fitAircraft, this.readFit());
        this.el.querySelector<HTMLInputElement>('input[name="ac"][value="f16c"]')!.checked = true; this.renderFit('f16c');
        preset = wanted[0];
      }
      set('speed', id === 'sead' || id === 'iads-sead' || id === 'naval-strike' ? '850' : '750'); set('hdg', '0'); this.applyPreset(preset); this.scenarioAutoPreset = true; this.updateFitSummary(); return;
    }
    const hasIr = data.stores?.stations.some((s) => s.types.some((type) => this.weapons[type]?.kind === 'missile' && this.weapons[type].seekerType === 'ir'));
    if (id === 'gun-training' && !data.stores?.gun || id === 'hmd-training' && !hasIr) {
      this.fits.set(this.fitAircraft, this.readFit());
      this.el.querySelector<HTMLInputElement>('input[name="ac"][value="f16c"]')!.checked = true; this.renderFit('f16c');
    }
    if (id === 'hmd-training') { const hmd = this.el.querySelector<HTMLInputElement>('[name="fitHmd"]'); if (hmd) hmd.checked = true; this.applyPreset('ir-only'); this.scenarioAutoPreset = true; }
    else if (id === 'gun-training') { this.applyPreset('gun-only'); this.scenarioAutoPreset = true; }
    else if (id === 'missile-training') { this.applyPreset('bvr-only'); this.scenarioAutoPreset = true; }
    else restoreAirDefaultIfNeeded(true);
    this.updateFitSummary();
  }

  private updateMissionFields(id: ScenarioId): void {
    const scripted = isAirMissionId(id);
    this.el.querySelector<HTMLElement>('.mission-config-note')!.hidden = !scripted;
    for (const name of ['start', 'opp', 'oppBehaviour', 'distance', 'bearing', 'aspect']) {
      this.el.querySelector<HTMLInputElement | HTMLSelectElement>(`[name="${name}"]`)!.disabled = scripted;
    }
  }

  get visible(): boolean {
    return this.el.style.display !== 'none';
  }
  show(): void {
    this.el.style.display = '';
    this.el.dataset.open = 'true';
    this.refreshGraphics();
    this.refreshAudio();
    this.refreshCourse();
  }
  hide(): void {
    this.controlsSection?.abortCapture();
    this.el.dataset.open = 'false';
    this.el.style.display = 'none';
  }
  /** show a spawn choice in the form (the flight under way, when the menu is opened from it) */
  select(c: SpawnChoice): void {
    const radio = this.el.querySelector<HTMLInputElement>(`input[name="ac"][value="${c.id}"]`);
    if (radio) radio.checked = true;
    this.el.querySelector<HTMLSelectElement>('select[name="start"]')!.value = c.start;
    if (c.airfield && AIRFIELDS.some((f) => f.id === c.airfield)) this.el.querySelector<HTMLSelectElement>('select[name="airfield"]')!.value = c.airfield;
    const set = (n: string, v: number) => (this.el.querySelector<HTMLInputElement>(`[name="${n}"]`)!.value = String(v));
    set('alt', c.alt);
    set('speed', c.speedKmh);
    set('hdg', c.heading);
    const choose = (n: string, v: string) => (this.el.querySelector<HTMLSelectElement>(`select[name="${n}"]`)!.value = v);
    choose('opp', String(c.opponents.count));
    choose('oppType', c.opponents.type);
    choose('oppBehaviour', c.opponents.behaviour);
    choose('scenario', c.scenario ?? 'free');
    this.syncQuickMission(c.scenario ?? 'free');
    this.updateMissionFields(c.scenario ?? 'free');
    choose('oppSkill', c.opponents.skill ?? 'regular');
    choose('wingmen', String(c.opponents.wingmen ?? 0));
    set('distance', (c.opponents.distance_m ?? 10000) / 1000); set('bearing', c.opponents.bearing_deg ?? 0); set('seed', c.opponents.seed ?? 1); choose('aspect', c.opponents.aspect ?? 'headon');
    const dlBridge = this.el.querySelector<HTMLInputElement>('[name="datalinkFreeBridge"]');
    if (dlBridge) dlBridge.checked = !!c.datalinkFreeBridge;
    if (c.loadout) this.fits.set(c.id, { loadout: { ...c.loadout }, equipment: c.equipment ?? defaultEquipment() });
    const data = this.aircraft.find((a) => a.id === c.id);
    if (data) this.fuelChoices.set(c.id, resolveFuelSelection(data.mass, c));
    this.renderFit(c.id);
    this.el.querySelector<HTMLElement>('.scenario-goal')!.textContent = withKeys(scenarioDefinition(c.scenario ?? 'free').goal);
  }

  /** a flight is under way: say how to get back to it */
  setResumable(on: boolean): void {
    const b = this.el.querySelector<HTMLButtonElement>('.resume')!;
    b.style.display = on ? '' : 'none';
    b.textContent = this.onResume ? 'Resume' : `${k('menu')} · Resume`;
    b.disabled = !this.onResume;
  }
}
