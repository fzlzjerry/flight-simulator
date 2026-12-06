import { afterEach, describe, expect, it, vi } from 'vitest';
import { PerspectiveCamera } from 'three';
import { Aircraft } from '../src/sim/Aircraft';
import { fuelStatus } from '../src/sim/FuelStatus';
import { trimGround, trimLevel } from '../src/sim/trim';
import { Vec3 } from '../src/sim/math/vec3';
import { Battlespace } from '../src/sim/combat/Battlespace';
import { Hud, type GroundPicture, type HudFrame } from '../src/ui/Hud';
import { Menu, type SpawnChoice } from '../src/ui/Menu';
import { loadAircraftData, loadWeapons } from './helpers/load';

const weapons = loadWeapons();

afterEach(() => vi.unstubAllGlobals());

describe('trim internal fuel preservation with drop tanks', () => {
  it('keeps requested internal fuel fraction intact when ferry drop tanks are mounted', () => {
    const f16 = loadAircraftData('f16c');
    const ac = new Aircraft(f16);
    ac.loadStores(f16.stores!.loadouts['ferry'], weapons);
    const internalCap = f16.mass.fuelTanks.reduce((sum, tank) => sum + tank.capacity_kg, 0);
    const extBefore = ac.massModel.tanks.filter((t) => t.external).reduce((sum, t) => sum + t.mass, 0);
    expect(extBefore).toBeGreaterThan(0);

    const level = trimLevel(ac, { alt: 3000, V: 220, fuelFraction: 0.5 });
    expect(level.converged).toBe(true);
    const internalAfterLevel = ac.massModel.tanks.filter((t) => !t.external).reduce((sum, t) => sum + t.mass, 0);
    expect(internalAfterLevel).toBeCloseTo(internalCap * 0.5, 2);
    expect(ac.massModel.tanks.filter((t) => t.external).reduce((sum, t) => sum + t.mass, 0)).toBeGreaterThan(0);

    const ground = trimGround(ac, { north: 0, east: 0, heading: 0, fuelFraction: 0.4, power: 0 });
    expect(Number.isFinite(ground.alt)).toBe(true);
    const internalAfterGround = ac.massModel.tanks.filter((t) => !t.external).reduce((sum, t) => sum + t.mass, 0);
    expect(internalAfterGround).toBeCloseTo(internalCap * 0.4, 2);
  });
});

describe('airfield-strike validation and internal-bay A/G selection', () => {
  it('allows airfield-strike with zero opponents when armed with bombs or cannon, and rejects unarmed fits', () => {
    const f35a = loadAircraftData('f35a');
    const menu: Menu = Object.assign(Object.create(Menu.prototype), {
      aircraft: [f35a],
      weapons,
      fitAircraft: f35a.id,
      roomRules: null,
      fits: new Map(),
    });
    const base: SpawnChoice = {
      id: 'f35a',
      start: 'air',
      alt: 3000,
      speedKmh: 750,
      heading: 0,
      opponents: { type: 'same', count: 0, behaviour: 'combat' },
      loadout: f35a.stores!.loadouts['JDAM strike'],
      scenario: 'airfield-strike',
    };
    expect(() => menu.validateChoice(base)).not.toThrow();

    const f35b = loadAircraftData('f35b');
    const menuNoGun: Menu = Object.assign(Object.create(Menu.prototype), {
      aircraft: [f35b],
      weapons,
      fitAircraft: f35b.id,
      roomRules: null,
      fits: new Map(),
    });
    expect(() => menuNoGun.validateChoice({ ...base, id: 'f35b', loadout: {} })).toThrow(/bombs or a cannon/i);
  });

  it('releases internal guided A/G weapons on all five stealth aircraft once bay doors open', () => {
    const stealthPresets: [string, string][] = [
      ['f22a', 'JDAM strike'],
      ['f35a', 'JDAM strike'],
      ['f35b', 'JDAM strike'],
      ['j20', 'strike'],
      ['su57', 'strike'],
    ];
    for (const [id, preset] of stealthPresets) {
      const data = loadAircraftData(id);
      const ac = new Aircraft(data);
      ac.loadStores(data.stores!.loadouts[preset], weapons);
      const battle = new Battlespace();
      const entity = battle.add(ac, 0, id, null);
      const chosen = battle.ground.selectedBomb(entity);
      expect(chosen, `${id} should have an A/G bomb in preset ${preset}`).toBeDefined();
      expect(chosen!.bay).toBeTruthy();

      const bombId = chosen!.bomb!.id;
      ac.stores.setBay(chosen!.bay!, true);
      for (let i = 0; i < 60; i++) ac.stores.step(0.05);
      const released = ac.stores.releaseBomb(chosen!.id);
      expect(released?.id).toBe(bombId);
    }
  });
});

describe('HUD cockpit spacing and CAS friendly shape', () => {
  it('separates ENDUR above ALT, places Ground Service below PAUSED, and draws friendly CAS targets as diamonds', () => {
    const texts: { label: string; x: number; y: number }[] = [];
    const rects: number[][] = [];
    const strokeRects: number[][] = [];
    const polyPaths: number[][][] = [];
    let currentPath: number[][] = [];
    const context = new Proxy({
      canvas: { width: 1280, height: 720 },
      fillStyle: '',
      strokeStyle: '',
      lineWidth: 1,
      beginPath() { currentPath = []; },
      moveTo(x: number, y: number) { currentPath.push([x, y]); },
      lineTo(x: number, y: number) { currentPath.push([x, y]); },
      closePath() { polyPaths.push([...currentPath]); },
      fillRect(x: number, y: number, w: number, h: number) { rects.push([x, y, w, h]); },
      strokeRect(x: number, y: number, w: number, h: number) { strokeRects.push([x, y, w, h]); },
      fillText(label: string, x: number, y: number) { texts.push({ label, x, y }); },
      measureText(label: string) { return { width: label.length * 7 }; },
    }, { get: (target, key) => key in target ? Reflect.get(target, key) : () => {} });
    vi.stubGlobal('document', { createElement: () => ({ getContext: () => context }) });
    vi.stubGlobal('window', { innerWidth: 1280, innerHeight: 720, devicePixelRatio: 2, addEventListener: () => {} });

    const hud = new Hud({ appendChild() {} } as unknown as HTMLElement);
    const ac = new Aircraft(loadAircraftData('f16c'));
    ac.cmd.gearDown = true;
    ac.wow = 3;
    const nose = new Vec3(1, 0, 0);
    const ground: GroundPicture = {
      active: true,
      bombName: 'GBU-32',
      bombCount: 2,
      kills: 0,
      targets: [
        { id: 1, name: 'Friendly Convoy', direction: new Vec3(1, 0.05, 0), range: 1500, selected: false, health: 1, destroyed: false, affiliation: 'friendly' },
        { id: 2, name: 'Hostile AAA', direction: new Vec3(1, -0.05, 0), range: 1800, selected: false, health: 1, destroyed: false, affiliation: 'unknown' },
      ],
      selected: null,
      impact: null,
      home: { direction: nose, range: 150, bearing: 0 },
      service: {
        active: false,
        state: 'idle',
        progress: 0,
        remaining_s: 0,
        message: '',
        duration_s: 30,
        availability: { ready: true, reason: 'ON BASE RUNWAY · IDLE · STOPPED' },
        fieldIntegrity: null,
      },
    };
    const frame: HudFrame = {
      ac,
      camera: new PerspectiveCamera(70, 1280 / 720, 0.1, 40000),
      nose,
      velocity: nose,
      aim: null,
      mode: 'MOUSE AIM',
      view: 'cockpit',
      fps: 60,
      paused: true,
      limiterOn: true,
      parkingBrake: true,
      stickX: 0,
      stickY: 0,
      showStick: false,
      gMax: 1,
      message: '',
      hint: '',
      coach: '',
      coachAlpha: 0,
      contacts: [],
      radar: null,
      rwr: null,
      ground,
      fuel: fuelStatus(ac, 0.2),
    };
    hud.draw(frame);

    const endur = texts.find((t) => t.label.startsWith('ENDUR'));
    const altLabel = texts.find((t) => t.label === 'ALT m');
    expect(endur).toBeDefined();
    expect(altLabel).toBeDefined();
    expect(altLabel!.y - endur!.y).toBeGreaterThanOrEqual(14);

    const paused = texts.find((t) => t.label === 'PAUSED');
    const svcBox = rects.find((r) => r[2] >= 400 && r[3] === 67);
    expect(paused).toBeDefined();
    expect(svcBox).toBeDefined();
    expect(svcBox![1]).toBeGreaterThan(paused!.y + 10);

    expect(polyPaths.some((p) => p.length === 4)).toBe(true);
    expect(strokeRects.some((r) => r[2] === 16 && r[3] === 16)).toBe(true);
  });
});
