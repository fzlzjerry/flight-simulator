import * as THREE from 'three';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { Battlespace } from '../src/sim/combat/Battlespace';
import { Carrier } from '../src/sim/Carrier';
import { Aircraft } from '../src/sim/Aircraft';
import { defaultWorld, type Terrain, type World } from '../src/sim/World';
import type { MissileData } from '../src/sim/data/weaponSchema';
import { neutralCommand } from '../src/sim/control';
import { trimLevel } from '../src/sim/trim';
import { Vec3 } from '../src/sim/math/vec3';
import { Quat } from '../src/sim/math/quat';
import { DEG } from '../src/sim/units';
import { CombatController } from '../src/app/CombatController';
import { buildCombatPicture, buildGroundPicture, buildRwrPicture, buildTacticalPicture } from '../src/app/AvionicsPresenter';
import { isTgpMasked, tgpZoomFov } from '../src/render/camera/TgpRenderer';
import { CockpitShell } from '../src/render/aircraft/CockpitShell';
import { TacticalDisplays, resolveAvionicsStyle, type RwrPicture, type TacticalPicture } from '../src/ui/TacticalDisplays';
import { Hud, type HudFrame } from '../src/ui/Hud';
import { allAircraftIds, loadAircraftData, loadWeapons } from './helpers/load';

const catalog = loadWeapons();

function spawnJet(
  b: Battlespace,
  id: string,
  opts: {
    name?: string;
    team?: number;
    north?: number;
    east?: number;
    alt?: number;
    speed?: number;
    heading?: number;
    stores?: Record<string, string>;
    world?: World;
  } = {},
) {
  const data = loadAircraftData(id);
  const world = opts.world ?? defaultWorld();
  const ac = new Aircraft(data, world);
  ac.loadStores(opts.stores, catalog);
  const alt = opts.alt ?? 4000;
  const speed = opts.speed ?? 240;
  const north = opts.north ?? 0;
  const east = opts.east ?? 0;
  const heading = opts.heading ?? 0;
  const tr = trimLevel(ac, { alt, V: speed, north, east, heading });
  ac.spawn({ pos: [north, east, -alt], V: speed, heading, alpha: tr.alpha, power: tr.power, u: tr.u });
  const cmd = { ...neutralCommand(), throttle: tr.lever };
  return b.add(ac, opts.team ?? 0, opts.name ?? id, { command: () => cmd });
}

function mockCanvasContext() {
  const text: string[] = [];
  const context = new Proxy(
    {
      canvas: { width: 1280, height: 720 },
      fillText: (s: string) => text.push(s),
      measureText: (s: string) => ({ width: s.length * 6 }),
      getImageData: () => ({ data: new Uint8ClampedArray() }),
    },
    {
      get: (target, key) => (key in target ? Reflect.get(target, key) : () => {}),
      set: (target, key, value) => Reflect.set(target, key, value),
    },
  ) as unknown as CanvasRenderingContext2D;
  return { context, text };
}

describe('Phase 4: TGP/EOTS, Buddy Lasing, A/G Radar, CCRP/LAR, HARM/HTS & 3-School HUD/Cockpits', () => {
  it('computes TGP zoom FOVs, airframe masking cone, and friendly wingman Buddy Lasing', () => {
    expect(tgpZoomFov('wide')).toBe(18);
    expect(tgpZoomFov('narrow')).toBe(6);
    expect(tgpZoomFov('z4')).toBeCloseTo(2.2);

    const pos = new Vec3(0, 0, -4000);
    const level = new Quat(1, 0, 0, 0);
    // Ground target below horizon is unmasked; target above nose mask (+10° body) is masked
    expect(isTgpMasked(pos, level, new Vec3(8000, 0, 0))).toBe(false);
    expect(isTgpMasked(pos, level, new Vec3(4000, 0, -6500))).toBe(true);

    // Buddy lasing: F-16C without TGP drops GBU-12 while F-35A wingman with internal EOTS designates
    const battle = new Battlespace();
    const world = defaultWorld();
    const shooter = spawnJet(battle, 'f16c', {
      name: 'Viper 1',
      team: 0,
      alt: 5000,
      speed: 230,
      stores: { midL: 'gbu12' },
      world,
    });
    const wingman = spawnJet(battle, 'f35a', {
      name: 'Lightning 2',
      team: 0,
      north: 1000,
      east: 2500,
      alt: 5000,
      speed: 230,
      world,
    });
    const tank = battle.ground.addTarget({ kind: 'tank', north: 11000, east: 0, team: 1, name: 'T-90' }, world.terrain);

    const combat = new CombatController();
    combat.groundMode = true;
    combat.groundTargetId = tank.id;
    combat.tgpManualLaser = false;
    expect(combat.hasTargetingPod(shooter)).toBe(false);
    expect(combat.hasTargetingPod(wingman)).toBe(true);

    // Wingman buddy-lases for shooter (who has laser bomb selected)
    combat.updateGroundAttack(battle, shooter, 1, false, () => {});
    expect(combat.laserOn).toBe(false);
    expect(combat.buddyLaseActive).toBe(true);
    expect(combat.buddyLaseDonor).toBe('Lightning 2');
    expect(battle.ground.lasers.has(wingman.id)).toBe(true);
    expect(battle.ground.laserTeams.get(wingman.id)).toBe(0);

    // Shooter drops GBU-12; bomb acquires teammate's laser spot via Buddy Lasing
    const rel = battle.ground.release(shooter, 'midL', 'gbu12', tank);
    expect(rel.ok).toBe(true);
    for (let i = 0; i < 40; i++) {
      combat.updateGroundAttack(battle, shooter, 1 + i * 0.05, false, () => {});
      battle.ground.step(0.05, battle.aircraft);
    }
    expect(rel.bomb!.seeing).toBe(true);
  });

  it('samples A/G radar in RBM (terrain + static), GMTI (moving only), and SEA (water + carrier)', () => {
    const seaTerrain: Terrain = {
      heightAt: (n, e) => (n > 15000 && e > 0 ? 0 : 120 + 80 * Math.sin(n / 1500)),
      surfaceAt: (n, e) => (n > 15000 && e > 0 ? 'water' : 'ground'),
      maxHeight: 250,
    };
    const world = defaultWorld(seaTerrain);
    const battle = new Battlespace();
    battle.carrier = new Carrier(22000, 4000, 0, 12);
    const jet = spawnJet(battle, 'f16c', { name: 'Viper', team: 0, alt: 4000, speed: 250, world });
    const bunker = battle.ground.addTarget({ kind: 'bunker', north: 10000, east: -500, team: 1, name: 'Bunker' }, seaTerrain);
    const convoy = battle.ground.addTarget(
      { kind: 'tank', north: 12000, east: -1000, team: 1, name: 'Convoy 1', route: [[20000, -1000]], speed_ms: 14 },
      seaTerrain,
    );
    convoy.drive(0.1); // populate velocity vector

    // RBM: terrain reflectivity cells non-zero + both static and moving targets + carrier
    jet.sensors.agMode = 'rbm';
    const rbm = jet.sensors.sampleAgRadar(battle, bunker.id)!;
    expect(rbm.mode).toBe('rbm');
    expect(rbm.cells.some((c) => c > 0.2)).toBe(true);
    expect(rbm.returns.some((r) => r.id === bunker.id && r.selected)).toBe(true);
    expect(rbm.returns.some((r) => r.id === convoy.id)).toBe(true);

    // GMTI: ONLY moving convoy passes speed threshold (static bunker excluded)
    expect(jet.sensors.cycleAgMode()).toBe('gmti');
    const gmti = jet.sensors.sampleAgRadar(battle, convoy.id)!;
    expect(gmti.returns.map((r) => r.id)).toEqual([convoy.id]);
    expect(gmti.returns[0].kind).toBe('moving');
    expect(gmti.returns[0].speed).toBeGreaterThan(10);

    // SEA: detects carrier on water and excludes inland bunker/convoy
    expect(jet.sensors.cycleAgMode()).toBe('sea');
    const sea = jet.sensors.sampleAgRadar(battle, null)!;
    expect(sea.returns.some((r) => r.kind === 'sea' && r.name === 'HMS QUEEN ELIZABETH')).toBe(true);
    expect(sea.returns.some((r) => r.id === bunker.id)).toBe(false);
    expect(sea.returns.some((r) => r.id === convoy.id)).toBe(false);
  });

  it('computes CCRP release solution, Guided LAR envelope, and A-G Gun CCIP terrain impact', () => {
    const world = defaultWorld();
    const battle = new Battlespace();
    const jet = spawnJet(battle, 'f16c', {
      name: 'Viper',
      team: 0,
      alt: 3000,
      speed: 250,
      stores: { midL: 'mk82', innerR: 'gbu31' },
      world,
    });
    const target = battle.ground.addTarget({ kind: 'warehouse', north: 12000, east: 0, team: 1, name: 'Depot' }, world.terrain);

    const ccrp = battle.ground.predictCcrp(jet, target.pos, 'midL', 'mk82')!;
    expect(ccrp).not.toBeNull();
    expect(ccrp.releaseRange_m).toBeGreaterThan(2000);
    expect(ccrp.ttr_s).toBeGreaterThan(5);
    expect(Math.abs(ccrp.azError_rad)).toBeLessThan(0.05);

    // Position right at computed release range -> inAutoWindow becomes true
    jet.curr.pos.set(target.pos.x - ccrp.releaseRange_m, 0, -3000);
    const ccrpNow = battle.ground.predictCcrp(jet, target.pos, 'midL', 'mk82')!;
    expect(ccrpNow.inAutoWindow).toBe(true);

    // Guided LAR for JDAM: in-range at 6 km from 6 km altitude, out-of-range at 60 km
    jet.curr.pos.set(0, 0, -6000);
    jet.ac.obs.alt = 6000;
    jet.ac.obs.V = 250;
    const larNear = battle.ground.predictLar(jet, new Vec3(6000, 0, 0), 'innerR', 'gbu31')!;
    expect(larNear.inLar).toBe(true);
    const larFar = battle.ground.predictLar(jet, new Vec3(60000, 0, 0), 'innerR', 'gbu31')!;
    expect(larFar.inLar).toBe(false);

    // A-G Gun CCIP when diving 20° toward ground
    jet.curr.pos.set(0, 0, -600);
    Quat.fromEuler(0, -20 * DEG, 0, jet.curr.quat);
    const gunImpact = battle.ground.predictGunGroundImpact(jet);
    expect(gunImpact).not.toBeNull();
    expect(gunImpact!.time_s).toBeGreaterThan(0.2);
    expect(gunImpact!.pos.x).toBeGreaterThan(500);
  });

  it('enforces HARM TOO / PB / SP modes and F-16C HTS pod passive SAM triangulation', () => {
    const world = defaultWorld();
    const battle = new Battlespace();
    const f16 = spawnJet(battle, 'f16c', {
      name: 'Weasel 1',
      team: 0,
      alt: 6000,
      speed: 250,
      stores: { midL: 'agm88', midR: 'agm88', chinL: 'hts-pod' },
      world,
    });
    const su27 = spawnJet(battle, 'su27', {
      name: 'Flanker',
      team: 0,
      east: 500,
      alt: 6000,
      speed: 250,
      world,
    });
    const site = battle.addSam('sa11', 1, 30000, 0, Math.PI, catalog['9m317'] as MissileData, world);
    const radar = site.parts.find((p) => p.search)!.target;

    // Force site into silent EMCON
    site.emconUntil = 999;
    expect(battle.ground.emitting(radar)).toBe(false);

    // TOO mode rejects silent radar
    const tooSilent = battle.ground.release(f16, 'midL', 'agm88', radar, { harmMode: 'too' });
    expect(tooSilent.ok).toBe(false);
    expect(tooSilent.reason).toBe('RADAR SILENT (TOO)');

    // PB mode allows firing on silent briefed radar
    const pbSilent = battle.ground.release(f16, 'midL', 'agm88', radar, { harmMode: 'pb' });
    expect(pbSilent.ok).toBe(true);

    // SP mode rejects when no RWR threat is active
    const spNone = battle.ground.release(f16, 'midR', 'agm88', null, { harmMode: 'sp', rwrTarget: null });
    expect(spNone.ok).toBe(false);
    expect(spNone.reason).toBe('NO RWR SAM THREAT');

    // Bring radar online -> HTS pod triangulates SAM and SP mode auto-slaves via RWR
    site.emconUntil = -Infinity;
    expect(battle.ground.emitting(radar)).toBe(true);
    const combat = new CombatController();
    combat.groundMode = true;
    combat.groundTargetId = radar.id;

    // F-16C carrying HTS pod sees passive SAM emitter; Su-27 without HTS does not
    const f16Pic = buildTacticalPicture(battle, f16, combat);
    const su27Pic = buildTacticalPicture(battle, su27, combat);
    expect(f16Pic.htsEmitters?.length).toBeGreaterThanOrEqual(1);
    expect(f16Pic.htsEmitters?.[0].code).toBe('11');
    expect(su27Pic.htsEmitters).toBeUndefined();

    // Inject fresh RWR threat from the emitting SAM site and verify SP release auto-slaves
    f16.sensors.rwr.push({
      from: site,
      az: 0,
      locked: true,
      name: site.system.name,
      level: 'track',
      age: 0.5,
      direction: new Vec3(1, 0, 0),
      lastSeen: 0,
      quality: 0.9,
      state: 'fresh',
    });
    const spTarget = combat.rwrSamTarget(battle, f16);
    expect(spTarget).not.toBeNull();
    // Advance ground clock past release cooldown (0.4 s) before firing second HARM
    battle.ground.step(0.6, battle.aircraft);
    const spOk = battle.ground.release(f16, 'midR', 'agm88', null, { harmMode: 'sp', rwrTarget: spTarget });
    expect(spOk.ok).toBe(true);
    expect(spOk.bomb!.locked).toBe(spTarget);
  });

  it('enforces Master Arm SAFE interlock and Dogfight Override (DF) mode switching', () => {
    const world = defaultWorld();
    const battle = new Battlespace();
    const jet = spawnJet(battle, 'f22a', {
      name: 'Raptor 1',
      team: 0,
      alt: 5000,
      speed: 250,
      stores: { sideL: 'aim9x', mainL1: 'aim120d', mainR1: 'gbu39' },
      world,
    });
    const target = battle.ground.addTarget({ kind: 'warehouse', north: 10000, east: 0, team: 1 }, world.terrain);
    const combat = new CombatController();
    const notices: string[] = [];

    // Master Arm SAFE inhibits ground release and marks combat solution not ready
    combat.groundMode = true;
    combat.groundTargetId = target.id;
    combat.toggleMasterArm(jet, (m) => notices.push(m));
    expect(combat.masterArm).toBe('safe');
    combat.releaseGround(battle, jet, 1, (m) => notices.push(m));
    expect(notices[notices.length - 1]).toBe('MASTER ARM SAFE');
    expect(battle.ground.bombs).toHaveLength(0);
    expect(buildCombatPicture(battle, jet, combat).masterArm).toBe('safe');

    // Dogfight override leaves A/G, picks IR missile (AIM-9X), activates ACM radar
    combat.toggleMasterArm(jet, () => {});
    expect(combat.toggleDogfightMode(jet, (m) => notices.push(m))).toBe('df');
    expect(combat.groundMode).toBe(false);
    expect(jet.weapons.selectedId).toBe('aim9x');
    expect(jet.sensors.mode).toBe('acm');
    expect(buildCombatPicture(battle, jet, combat).masterMode).toBe('df');
  });

  it('renders 3-school HUD/RWR symbology (Su-27 SPO-15, unified toggle) and A/G MFD pages', () => {
    expect(resolveAvionicsStyle('f16c')).toBe('us');
    expect(resolveAvionicsStyle('f35a')).toBe('f35');
    expect(resolveAvionicsStyle('f35b')).toBe('f35');
    expect(resolveAvionicsStyle('su27')).toBe('ru-classic');
    expect(resolveAvionicsStyle('su57')).toBe('ru-modern');
    expect(resolveAvionicsStyle('j20')).toBe('cn');
    for (const id of allAircraftIds()) {
      expect(resolveAvionicsStyle(id, true)).toBe('us');
    }

    // Su-27 SPO-15 Beryoza RWR vs unified Western RWR
    const spoCanvas = mockCanvasContext();
    const disp = new TacticalDisplays(spoCanvas.context);
    const rwr: RwrPicture = {
      name: 'SPO-15',
      style: 'ru-classic',
      emitters: [{ id: 1, az: 0.2, code: '16', level: 'launch', isNew: false }],
      missiles: [],
    };
    disp.draw(null, rwr, 1280, 720, 'metric');
    expect(spoCanvas.text).toContain('SPO-15 BERYOZA');
    expect(spoCanvas.text).toContain('П');
    expect(spoCanvas.text).toContain('З');

    // Switching to unified ('us') renders standard Western RWR lamps
    spoCanvas.text.length = 0;
    disp.draw(null, { ...rwr, style: 'us' }, 1280, 720, 'metric');
    expect(spoCanvas.text).not.toContain('SPO-15 BERYOZA');
    expect(spoCanvas.text).toContain('SRCH');

    // A/G FCR (GMTI + HTS) & live EO/TGP viewport badges
    const agCanvas = mockCanvasContext();
    const agDisp = new TacticalDisplays(agCanvas.context);
    const pic: TacticalPicture = {
      style: 'us',
      own: { heading: 0, alt: 4000, speed: 240, mach: 0.75, pitch: 0 },
      radar: {
        name: 'APG-83', on: true, lpi: false, radarType: 'aesa', mode: 'CRM', submode: 'RWS', source: 'radar',
        scale: 40000, az: 1, scanWidth: 1, bars: 3, scanAz: 0, scanEl: 0, elevation: 0, searchEl: 0.3,
        cueAz: 0, follow: '', scanLo: -1, scanHi: 1, coverTop: 8000, coverBottom: 0, channels: 0, maxChannels: 4,
        lockStatus: { state: 'idle', targetId: null, progress: 0, reason: '' },
      },
      agRadar: {
        mode: 'gmti',
        cols: 20,
        rows: 20,
        cells: [],
        scale: 40000,
        returns: [{ id: 1, name: 'Convoy 1', kind: 'moving', az: 0.1, range: 12000, dn: 12000, de: 1200, speed: 15, course: 0, selected: true }],
      },
      htsEmitters: [{ id: 2, code: '11', az: -0.2, range: 25000, dn: 24500, de: -5000, level: 'track', selected: false }],
      groundObservation: {
        label: 'SA-11 Radar',
        source: 'eo',
        affiliation: 'hostile',
        status: 'ARM TOO · RADAR EMITTING',
        polarity: 'bhot',
        zoom: 'z4',
        laserOn: true,
        masked: false,
        range_m: 14500,
        coords: 'N 14.50 E 0.00 km',
        bombMode: 'ccrp',
        harmMode: 'too',
        lar: { rMin_m: 1500, rMax_m: 45000, range_m: 14500, inLar: true },
      },
      tracks: [], bearings: [], friends: [], missiles: [], threats: [], dlz: null,
      datalink: { name: 'Link 16', members: 1 },
    };
    agDisp.drawPage('fcr', pic, null, 300, 'metric');
    expect(agCanvas.text).toContain('A/G');
    expect(agCanvas.text).toContain('HTS 1');
    expect(agCanvas.text).toContain('11');

    agCanvas.text.length = 0;
    agDisp.drawPage('eo', pic, null, 300, 'metric');
    expect(agCanvas.text).toEqual(expect.arrayContaining(['EO / GROUND OBSERVATION', 'BHOT', 'Z4 8×', 'LSR ON', 'SA-11 Radar']));

    // Verify buildRwrPicture applies unifiedHud toggle cleanly
    const battle = new Battlespace();
    const su27 = spawnJet(battle, 'su27', { name: 'Flanker', team: 0, alt: 5000, speed: 240 });
    expect(buildRwrPicture(su27, false)?.style).toBe('ru-classic');
    expect(buildRwrPicture(su27, true)?.style).toBe('us');
  });

  describe('CockpitShell & HUD integration', () => {
    beforeAll(() => {
      const { context } = mockCanvasContext();
      vi.stubGlobal('window', { innerWidth: 1280, innerHeight: 720, devicePixelRatio: 1, addEventListener: () => {} });
      vi.stubGlobal('document', { createElement: () => ({ getContext: () => context, width: 1280, height: 720, className: '' }) });
    });
    afterAll(() => vi.unstubAllGlobals());

    it('omits physical HUD glass on F-35A/B (HMDS-only) and equips J-20A with panoramic glass cockpit', () => {
      for (const f35Id of ['f35a', 'f35b'] as const) {
        const data = loadAircraftData(f35Id);
        const shell = new CockpitShell(data);
        expect(shell.hasPhysicalHud).toBe(false);
        expect(shell.group.getObjectByName('hud:aperture')).toBeUndefined();
        const cam = new THREE.PerspectiveCamera(65, 16 / 9, 0.05, 100);
        const eye = new THREE.Vector3(...data.geometry.pilotEye_m);
        cam.position.copy(eye);
        cam.up.set(0, 0, -1);
        cam.lookAt(eye.clone().add(new THREE.Vector3(1, 0, 0)));
        shell.group.add(cam);
        expect(shell.projectHudAperture(cam, 1280, 720)).toBeNull();
      }

      const j20Data = loadAircraftData('j20');
      const j20Shell = new CockpitShell(j20Data);
      expect(j20Shell.hasPhysicalHud).toBe(true);
      expect(j20Data.cockpit?.stick).toBe('side');
      expect(j20Shell.group.getObjectByName('mfd:panoramic-bezel')).toBeDefined();
      expect(j20Shell.group.getObjectByName('hud:aperture')).toBeDefined();
    });

    it('draws HUD CCRP cue, LAR bar, Russian ПР launch authorization, and Master Arm SAFE caution', () => {
      const drawn: string[] = [];
      const ctx = new Proxy(
        {
          canvas: { width: 1280, height: 720 },
          fillText: (s: string) => drawn.push(s),
          measureText: (s: string) => ({ width: s.length * 6 }),
        },
        {
          get: (t, k) => (k in t ? Reflect.get(t, k) : () => {}),
          set: (t, k, v) => Reflect.set(t, k, v),
        },
      );
      vi.stubGlobal('document', { createElement: () => ({ getContext: () => ctx, width: 1280, height: 720, className: '' }) });
      const parent = { appendChild: () => {} } as unknown as HTMLElement;
      const hud = new Hud(parent);
      const cam = new THREE.PerspectiveCamera(65, 16 / 9, 0.1, 50000);
      cam.position.set(0, 0, 0);
      cam.lookAt(0, 0, -1000);
      cam.updateMatrixWorld(true);

      const world = defaultWorld();
      const battle = new Battlespace();
      const su27 = spawnJet(battle, 'su27', { name: 'Su-27', team: 0, alt: 3000, speed: 240, stores: { tunnelF: 'fab500' }, world });
      const target = battle.ground.addTarget({ kind: 'warehouse', north: 10000, east: 0, team: 1 }, world.terrain);
      const combat = new CombatController();
      combat.groundMode = false;
      combat.masterArm = 'arm';

      const baseFrame: HudFrame = {
        ac: new Aircraft(loadAircraftData('su27')),
        camera: cam,
        nose: new Vec3(1, 0, 0),
        velocity: new Vec3(1, 0, 0),
        aim: null,
        mode: 'MOUSE AIM',
        view: 'chase',
        fps: 60,
        paused: false,
        limiterOn: true,
        parkingBrake: false,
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
        combat: {
          masterArm: 'arm',
          masterMode: 'aa',
          name: 'R-77-1',
          count: 4,
          guidance: 'ARH',
          status: 'READY',
          ready: true,
          target: 'TN1',
          flight: '',
          incoming: 0,
          kills: 0,
          notice: '',
          seekerState: 'locked',
          seekerProgress: 1,
          seekerDir: null,
          seekerFov: 5,
          range: 15000,
          rMin: 800,
          rMax: 50000,
          rNe: 22000,
          closure: 400,
          marginal: false,
          flares: 60,
          chaff: 60,
          cue: 'radar',
          offAxis: 0,
          hmd: 'on',
          hmdDir: null,
          hmdLimit: 60,
          hmdWithinLimit: true,
          gunRounds: 150,
          gunFiring: false,
          gunLead: new Vec3(1, 0, 0),
          countermeasureMode: 'BOTH',
          countermeasureProgram: 'SINGLE',
          defense: 'ECM OFF',
          warningSource: '',
          defenseAdvice: '',
          launchMode: 'NORMAL',
          weaponWarning: '',
          primaryThreat: null,
          warnings: [],
          scenario: null,
        },
      };

      hud.draw(baseFrame);
      expect(drawn).toContain('ПР');
      expect(drawn.some((s) => s.includes('[ARM · ДВБ]'))).toBe(true);

      // Master Arm SAFE flag + CCRP / LAR drawing in A/G mode
      drawn.length = 0;
      combat.groundMode = true;
      combat.bombMode = 'ccrp';
      combat.groundTargetId = target.id;
      const gp = buildGroundPicture(battle, su27, su27.curr.pos, combat, { menuVisible: false, photoActive: false, replayActive: false, appTime: 1 });
      hud.draw({
        ...baseFrame,
        combat: { ...baseFrame.combat!, masterArm: 'safe', ready: false },
        ground: { ...gp, lar: { rMin_m: 1500, rMax_m: 25000, range_m: 10000, inLar: true } },
      });
      expect(drawn).toContain('MASTER ARM SAFE');
      expect(drawn.some((s) => s.startsWith('CCRP'))).toBe(true);
      expect(drawn).toContain('IN LAR');
    });
  });
});
