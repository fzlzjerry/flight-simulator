import { afterEach, describe, expect, it, vi } from 'vitest';
import { PerspectiveCamera } from 'three';
import { Aircraft } from '../src/sim/Aircraft';
import { Vec3 } from '../src/sim/math/vec3';
import { stallTable, stallWarningState } from '../src/sim/stallWarning';
import { Hud, type HudFrame, type CombatPicture, type GroundPicture } from '../src/ui/Hud';
import type { TacticalPicture } from '../src/ui/TacticalDisplays';
import { loadAircraftData } from './helpers/load';

const data = loadAircraftData('f16c');
const nose = new Vec3(1, 0, 0);

const radar = (): TacticalPicture => ({ own: { heading: 0, alt: 1000, speed: 100, mach: 0.3, pitch: 0 }, radar: null,
  tracks: [], bearings: [], friends: [], missiles: [], threats: [], dlz: null, datalink: { name: null, members: 0 } });

function ground(marker: GroundPicture['targets'][number]): GroundPicture {
  return { active: true, bombName: '', bombCount: 0, kills: 0, targets: [marker], selected: marker,
    impact: null, home: { direction: nose, range: 4000, bearing: 0 },
    service: { active: false, state: 'idle', progress: 0, remaining_s: 0, message: '',
      duration_s: 30, availability: { ready: false, reason: '' }, fieldIntegrity: null } };
}

function setup(width = 1280, height = 720, fov = 70) {
  const text: { label: string; x: number; y: number; clip: number | null; color: string }[] = [];
  const outlines: string[] = [];
  const paths: number[][][] = [];
  let clip: number | null = null, path: number[][] = [];
  const saved: (number | null)[] = [];
  const context = new Proxy({
    canvas: { width, height }, fillStyle: '', strokeStyle: '',
    beginPath() { path = []; },
    moveTo(...p: number[]) { path.push(p); }, lineTo(...p: number[]) { path.push(p); },
    rect(...r: number[]) { path.push(r); },
    clip() { clip = paths.length; paths.push(path); },
    save() { saved.push(clip); }, restore() { clip = saved.pop() ?? null; },
    fillText(label: string, x: number, y: number) { text.push({ label, x, y, clip, color: this.fillStyle }); },
    strokeText(label: string) { outlines.push(label); },
    measureText(label: string) { return { width: label.length * 7 }; },
  }, { get: (target, key) => key in target ? Reflect.get(target, key) : () => {} });
  vi.stubGlobal('document', { createElement: () => ({ getContext: () => context }) });
  vi.stubGlobal('window', { innerWidth: width, innerHeight: height, devicePixelRatio: 2, addEventListener: () => {} });
  const hud = new Hud({ appendChild() {} } as unknown as HTMLElement);
  const camera = new PerspectiveCamera(fov, width / height, 0.1, 40000);
  const frame: HudFrame = {
    ac: new Aircraft(data), camera, nose, velocity: nose, aim: null, mode: 'MOUSE AIM', view: 'cockpit',
    fps: 60, paused: false, limiterOn: true, parkingBrake: false, stickX: 0, stickY: 0,
    showStick: false, gMax: 1, message: '', hint: '', coach: '', coachAlpha: 0, contacts: [], radar: null, rwr: null,
  };
  const draw = (extra: Partial<HudFrame> = {}) => {
    text.length = outlines.length = paths.length = 0;
    hud.draw({ ...frame, ...extra });
    expect(saved).toHaveLength(0);
    return text.map((t) => t.label);
  };
  return { draw, frame, text, paths, outlines, hud };
}

function mission(): CombatPicture {
  return {
    name: '', count: 0, guidance: '', status: '', ready: false, target: '', flight: '', incoming: 0, kills: 0, notice: '',
    seekerState: 'off', seekerProgress: 0, seekerDir: null, seekerFov: 0, range: 0, rMax: 0, rNe: 0, marginal: false,
    flares: 0, chaff: 0, cue: '', offAxis: 0, hmd: 'none', hmdDir: null, hmdLimit: 0, hmdWithinLimit: false,
    gunRounds: null, gunFiring: false, gunLead: null, countermeasureMode: '', countermeasureProgram: '',
    defense: '', warningSource: '', defenseAdvice: '', launchMode: '', weaponWarning: '', primaryThreat: null, warnings: [],
    scenario: { state: 'running', title: 'Patrol route', progress: 'Leg 1', goal: '' },
  };
}

afterEach(() => vi.unstubAllGlobals());

describe('HUD layout and telemetry', () => {
  it.each([[640, 360, 110], [1280, 720, 80], [1920, 1080, 42]])('keeps six readouts above the lip at %i×%i and %i°', (width, height, fov) => {
    const c = setup(width, height, fov);
    c.draw();
    const lip = Math.min(height, height / 2 * (1 + Math.tan(13 * Math.PI / 180) / Math.tan(fov * Math.PI / 360)));
    const readings = c.text.filter((t) => /^(IAS |M |ALT |VS |AGL |TAS )/.test(t.label));
    expect(readings).toHaveLength(6);
    for (const t of readings) {
      expect(t.y - 7).toBeGreaterThan(0);
      expect(t.y + 7).toBeLessThan(lip);
      expect(t.x).toBeGreaterThan(75);
      expect(t.x).toBeLessThan(width - 75);
    }
    for (const x of new Set(readings.map((t) => t.x))) {
      const ys = readings.filter((t) => t.x === x).map((t) => t.y).sort((a, b) => a - b);
      expect(ys).toHaveLength(3);
      expect(Math.min(ys[1] - ys[0], ys[2] - ys[1])).toBeGreaterThanOrEqual(18);
    }
  });

  it('clips the flight ladder to the projected glass but never clips contacts, tapes or notifications', () => {
    const c = setup(), glass = [[490, 260], [742, 262], [758, 429], [481, 430]] as const;
    const overlays = { contacts: [{ dir: new Vec3(1, 0.55, 0), label: 'Escort', range: 2000, hostile: false,
      affiliation: 'friendly' as const, locked: false, closure: 0, via: '', selected: false, coasting: false }], message: 'Game notice' };
    c.draw({ hudAperture: glass, ...overlays });
    expect(c.paths).toEqual([glass]);
    expect(c.text.some((t) => t.label === '5' && t.clip === 0)).toBe(true);
    const game = c.text.filter((t) => /^(Escort |IAS |Game notice$)/.test(t.label));
    expect(game).toHaveLength(3);
    expect(game.every((t) => t.clip === null)).toBe(true);
    c.draw({ hudAperture: null, ...overlays });
    expect(c.paths).toEqual([[]]);
    expect(c.text.find((t) => t.label === 'Game notice')?.clip).toBeNull();
    c.draw({ view: 'chase', hudAperture: glass });
    expect(c.paths).toHaveLength(0);
  });

  it('places cockpit instruments relative to a supplied CSS-pixel lip, not the default FOV estimate', () => {
    const c = setup();
    c.draw();
    const baseline = c.text.find((t) => t.label.startsWith('AGL '))!.y;
    const lipY = 218;
    c.draw({ lipY });
    expect(c.paths).toEqual([[[0, 0, 1280, lipY]]]);
    const readings = c.text.filter((t) => /^(IAS |M |ALT |VS |AGL |TAS )/.test(t.label));
    expect(readings).toHaveLength(6);
    for (const t of readings) {
      expect(t.y).toBeGreaterThan(7);
      expect(t.y + 7).toBeLessThan(lipY);
    }
    expect(baseline).toBeGreaterThan(lipY);
    c.draw({ lipY: NaN });
    expect(c.text.find((t) => t.label.startsWith('AGL '))!.y).toBe(baseline);
  });

  it.each([420, 1280])('reserves separate positions for mission title, progress, waypoint and six flags at %ipx', (width) => {
    const c = setup(width, 720);
    c.frame.ac.cmd.gearDown = true;
    c.frame.ac.cmd.flaps = 0.5;
    c.frame.ac.cmd.speedbrake = 1;
    c.draw({ view: 'chase', limiterOn: false, parkingBrake: true, paused: true, combat: mission(),
      missionCue: { name: 'Waypoint', range: 2000, bearing: 250, affiliation: 'friendly' } });
    const flags = c.text.filter((t) => /^(MOUSE AIM|GEAR |AOA LIM OFF|FLAPS |SPD BRK|PARK BRK|PAUSED)/.test(t.label));
    expect(flags.length).toBeGreaterThanOrEqual(6);
    expect(new Set(flags.map((t) => `${t.x},${t.y}`)).size).toBe(flags.length);
    const missions = c.text.filter((t) => /^(Patrol route|Leg 1|Waypoint · FRIENDLY)/.test(t.label));
    expect(missions).toHaveLength(3);
    expect(Math.max(...missions.map((t) => t.y)) + 15).toBeLessThan(Math.min(...flags.map((t) => t.y)));
  });

  it('uses only supplied affiliations on existing markers and keeps them outside the combiner clip', () => {
    const c = setup();
    const marker = { id: 1, name: 'Site', direction: nose, range: 1200, selected: true, health: 1, destroyed: false };
    c.frame.ground = ground(marker);
    expect(c.draw({ hudAperture: null })).toContain('Site · 1.2 km');
    for (const affiliation of ['unknown', 'friendly'] as const) {
      c.frame.ground.targets = [{ ...marker, affiliation }];
      c.draw({ hudAperture: null });
      expect(c.text.find((t) => t.label.startsWith('Site'))).toMatchObject({
        label: `Site · ${affiliation.toUpperCase()} · 1.2 km`, clip: null,
        color: affiliation === 'friendly' ? '#6ad0ff' : '#ffcf4a',
      });
    }
  });

  it('cycles hidden FCR → briefing card → map in A/G without inferring identity or measuring a sensor return', () => {
    const c = setup(), marker = { id: 1, name: 'Supply depot', direction: nose, range: 1200, selected: true, health: 1, destroyed: false };
    c.frame.radar = radar();
    c.frame.ground = ground(marker);
    const compact = { declutterMfd: true };
    expect(c.draw(compact)).not.toContain('EO / GROUND OBSERVATION');
    c.hud.cycleTacticalPage();
    expect(c.draw(compact)).toEqual(expect.arrayContaining(['EO / GROUND OBSERVATION', marker.name, 'BRIEFING', 'UNKNOWN']));
    expect(c.frame.radar.groundObservation).toBeUndefined();
    c.frame.ground.selected = null;
    expect(c.draw(compact)).toEqual(expect.arrayContaining(['No observation', 'BRIEFING']));
    c.hud.cycleTacticalPage();
    expect(c.draw(compact)).toContain('SITUATION');
    c.hud.cycleTacticalPage();
    c.frame.ground.active = false;
    c.draw(compact);
    c.hud.cycleTacticalPage();
    expect(c.draw(compact)).toContain('SITUATION');
  });

  it('matches the type-specific stall warning instead of requiring a fixed airspeed, and honors an explicit frame value', () => {
    const c = setup(), ac = c.frame.ac;
    stallTable(ac.data);
    ac.obs.V = 190; ac.obs.mach = 0.65; ac.obs.alpha = stallWarningState(ac).threshold + 0.01;
    expect(stallWarningState(ac).active).toBe(true);
    expect(c.draw()).toContain('STALL');
    expect(c.draw({ stallWarning: false })).not.toContain('STALL');
    ac.obs.alpha = 0;
    expect(c.draw()).not.toContain('STALL');
    expect(c.draw({ stallWarning: true })).toContain('STALL');
  });

  it('declutters routine displays, preserving explicit map access and RWR, damage and fire alerts', () => {
    const c = setup(), ac = c.frame.ac;
    ac.damage.hitModule('avionics', 0.2);
    ac.damage.hitModule('fuel', 0.6);
    ac.damage.hitModule('engine0', 0.6);
    c.frame.radar = radar();
    c.frame.rwr = { name: 'SIM RWR', emitters: [], missiles: [] };
    expect(c.draw()).toContain('SIM RWR');
    const quiet = c.draw({ declutterMfd: true, highContrast: true });
    expect(quiet).not.toContain('SIM RWR');
    expect(quiet.some((t) => t.includes('EXPAND SA'))).toBe(false);
    expect(quiet).toEqual(expect.arrayContaining(['AVIONICS DEGRADED', 'RADAR DAMAGED', 'AIRFRAME FIRE', 'FUEL SYSTEM FIRE', 'ENGINE 1 FIRE']));
    expect(quiet).not.toContain('RIGHT WING FIRE');
    expect(c.outlines).toContain('AIRFRAME FIRE');
    c.frame.rwr.emitters.push({ id: 1, az: 0, level: 'launch', code: 'SIM', isNew: true });
    c.hud.cycleTacticalPage();
    expect(c.draw({ declutterMfd: true })).toEqual(expect.arrayContaining(['SIM RWR', 'SITUATION']));
    expect(c.outlines).toHaveLength(0);
    ac.damage.extinguish('fuel');
    expect(c.draw()).not.toContain('FUEL SYSTEM FIRE');
    expect(c.draw()).toContain('AIRFRAME FIRE');
    ac.damage.extinguish('engine0');
    expect(c.draw()).not.toContain('AIRFRAME FIRE');
  });

  it('suppresses the director while a refuelling point is busy and formats only valid deck telemetry', () => {
    const c = setup();
    const refuel = { direction: nose, point: 'BOOM', contact: false, range: 100, status: 'PRE-CONTACT', director: 'ON POSITION' };
    expect(c.draw({ refuel })).toContain('ON POSITION');
    const deck = { height_m: 30.48, forward_ms: -2.57, right_ms: 0 };
    c.hud.units = 'imperial';
    const labels = c.draw({ refuel: { ...refuel, busy: true }, deck });
    expect(labels).toEqual(expect.arrayContaining(['BOOM · BUSY', 'DECK 100 ft · FWD −5.0 · RIGHT +0.0 kt']));
    expect(labels).not.toContain('ON POSITION');
    expect(c.draw({ refuel: { ...refuel, status: 'BUSY' }, deck: { ...deck, forward_ms: NaN } }).some((t) => t.startsWith('DECK') || t === refuel.director)).toBe(false);
  });
});
