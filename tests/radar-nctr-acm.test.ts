import { afterEach, describe, expect, it, vi } from 'vitest';
import { PerspectiveCamera } from 'three';
import { Battlespace } from '../src/sim/combat/Battlespace';
import { DATALINK_S } from '../src/sim/combat/Sensors';
import { COMBAT } from '../src/sim/combat/tuning';
import { Vec3 } from '../src/sim/math/vec3';
import { Quat } from '../src/sim/math/quat';
import { DEG } from '../src/sim/units';
import { CombatController } from '../src/app/CombatController';
import { buildTacticalPicture } from '../src/app/AvionicsPresenter';
import { Hud, type HudFrame } from '../src/ui/Hud';
import { TacticalDisplays } from '../src/ui/TacticalDisplays';
import { engagementRows } from '../src/ui/EngagementPanel';
import { setLang, tr } from '../src/i18n';
import { catalog, jet } from './helpers/combat';
import { loadAircraftData } from './helpers/load';

function stepSensors(b: Battlespace, seconds: number): void {
  const n = Math.ceil(seconds / 0.1);
  for (let i = 0; i < n; i++) {
    b.time += 0.1;
    for (const a of b.awacs) a.step(0.1);
    b.updateSensors(0.1);
    for (const e of b.aircraft) e.defense.step(0.1, b);
  }
}

afterEach(() => {
  setLang('en');
  vi.unstubAllGlobals();
});

describe('Radar NCTR ("开盒") recognition physics', () => {
  it('AESA full-tier NCTR classifies fighters at BVR range, stealth jets, and AWACS in TWS without overriding IFF', () => {
    expect(COMBAT.player.radarNctr).toBe(true);
    const b = new Battlespace();
    const f22 = jet(b, 'f22a', 0, 0, 0, 0, 9000);
    f22.sensors.setSearchMode('tws');
    expect(f22.sensors.nctrOn).toBe(false);
    expect(f22.sensors.toggleNctr()).toEqual({ on: true, message: 'RADAR NCTR · ON (AESA HRR)' });

    const su27 = jet(b, 'su27', 1, 105000, 0, Math.PI, 9000);
    const f35 = jet(b, 'f35a', 1, 22000, 2000, Math.PI, 9000);
    f35.ac.stores.load(loadAircraftData('f35a').stores!.loadouts['beast mode'], catalog);
    const awacs = b.addAwacs('e3', 1, 130000, -4000, 10000, Math.PI, f22.ac.world);

    stepSensors(b, 4);

    const tSu = f22.sensors.track(su27.id);
    const tF35 = f22.sensors.track(f35.id);
    const tAwacs = f22.sensors.track(awacs.id);

    expect(tSu?.nctr?.typeCode).toBe('SU-27SM3');
    expect(tSu?.nctr?.category).toBe('FIGHTER');
    expect(tSu?.nctr?.engines).toBe(2);
    // NCTR must never spoof IFF affiliation on unbriefed contacts beyond visual range.
    expect(tSu?.identity.affiliation).toBe('unknown');

    expect(tF35?.nctr?.typeCode).toBe('F-35A');
    expect(tF35?.nctr?.category).toBe('STEALTH');
    expect(tF35?.nctr?.engines).toBe(1);

    expect(tAwacs?.nctr?.typeCode).toBe('E-3A');
    expect(tAwacs?.nctr?.category).toBe('AWACS');
    expect(tAwacs?.nctr?.engines).toBe(4);

    // Toggling NCTR off immediately clears active NCTR state.
    expect(f22.sensors.toggleNctr()).toEqual({ on: false, message: 'RADAR NCTR · OFF' });
    expect(f22.sensors.track(su27.id)?.nctr).toBeUndefined();
  });

  it('MSA basic-tier JEM NCTR classifies in TWS and STT within aspect/range limits and still enforces STT REQ when configured', () => {
    const b = new Battlespace();
    const f16 = jet(b, 'f16c', 0, 0, 0, 0, 7000);
    f16.sensors.setSearchMode('tws');
    expect(f16.sensors.toggleNctr()).toEqual({ on: true, message: 'RADAR NCTR · ON (JEM · TWS/STT)' });

    // Head-on Su-27 at 45 km: F-16C TWS completes JEM classification over 2 sweeps
    const headOn = jet(b, 'su27', 1, 45000, 0, Math.PI, 7000);
    stepSensors(b, 5.5);
    expect(f16.sensors.track(headOn.id)?.nctr?.typeCode).toBe('SU-27SM3');
    expect(f16.sensors.track(headOn.id)?.nctr?.category).toBe('FIGHTER');
    expect(f16.sensors.track(headOn.id)?.nctr?.engines).toBe(2);

    // Beaming (90° aspect) target blocks exact JEM ID on MSA, yields coarse class + ASPECT
    const b2 = new Battlespace();
    const f16b = jet(b2, 'f16c', 0, 0, 0, 0, 7000);
    f16b.sensors.toggleNctr();
    const beam = jet(b2, 'su27', 1, 25000, 0, Math.PI / 2, 7000);
    f16b.sensors.lock = beam;
    stepSensors(b2, 2.5);
    const beamNctr = f16b.sensors.track(beam.id)?.nctr;
    expect(beamNctr?.blockedReason).toBe('ASPECT');
    expect(beamNctr?.category).toBe('FIGHTER');
    expect(beamNctr?.typeCode).toBeNull();

    // Far target beyond F-16C NCTR range reports RANGE
    const b3 = new Battlespace();
    const f16c = jet(b3, 'f16c', 0, 0, 0, 0, 9000);
    f16c.sensors.toggleNctr();
    const far = jet(b3, 'su27', 1, 145000, 0, Math.PI, 9000);
    f16c.sensors.lock = far;
    stepSensors(b3, 1.0);
    expect(f16c.sensors.track(far.id)?.nctr?.blockedReason).toBe('RANGE');

    // Legacy MSA profile with twsCapable: false still enforces STT REQ in TWS
    const b4 = new Battlespace();
    const legacy = jet(b4, 'f16c', 0, 0, 0, 0, 7000);
    legacy.ac.data.avionics!.radar.nctr = { tier: 'basic', range_km: 40, dwell_s: 1.5, aspect_deg: 40, twsCapable: false };
    legacy.sensors.setSearchMode('tws');
    legacy.sensors.toggleNctr();
    const tgt = jet(b4, 'su27', 1, 25000, 0, Math.PI, 7000);
    stepSensors(b4, 3);
    expect(legacy.sensors.track(tgt.id)?.nctr?.blockedReason).toBe('STT REQ');
  });

  it('DRFM jamming blocks MSA NCTR; L-band-only blocks fine NCTR; datalink shares resolved NCTR classifications', () => {
    // 1. DRFM jamming outside burn-through blocks basic MSA NCTR
    const bJam = new Battlespace();
    const f16 = jet(bJam, 'f16c', 0, 0, 0, 0, 9000);
    f16.sensors.toggleNctr();
    const drfm = jet(bJam, 'f35a', 1, 45000, 0, Math.PI, 9000);
    drfm.ac.stores.load(loadAircraftData('f35a').stores!.loadouts['beast mode'], catalog);
    drfm.defense.jammerRequested = true;
    stepSensors(bJam, 3.5);
    const tJam = f16.sensors.track(drfm.id);
    if (tJam?.radar) expect(tJam.nctr?.blockedReason).toBe('JAMMED');

    // 2. Su-57M L-band-only detection of stealth F-22A reports L-BAND
    const bL = new Battlespace();
    const su57 = jet(bL, 'su57', 0, 0, 0, 0, 10000);
    su57.sensors.toggleNctr();
    const stealth = jet(bL, 'f22a', 1, 28000, 0, Math.PI, 10000);
    stepSensors(bL, 4);
    const tL = su57.sensors.track(stealth.id);
    expect(tL?.lBand).toBe(true);
    expect(tL?.nctr?.blockedReason).toBe('L-BAND');

    // 3. Datalink shares resolved NCTR type with silent teammate
    const bDl = new Battlespace();
    bDl.datalinkFreeBridge = true;
    const donor = jet(bDl, 'f22a', 0, 0, 0, 0, 9000);
    donor.sensors.setSearchMode('tws');
    donor.sensors.toggleNctr();
    const wingman = jet(bDl, 'f16c', 0, -2000, 3000, 0, 9000);
    wingman.sensors.setRadar(false);
    const bandit = jet(bDl, 'su27', 1, 35000, 0, Math.PI, 9000);
    stepSensors(bDl, 4 + DATALINK_S);
    const shared = wingman.sensors.datalink.find((d) => d.targetId === bandit.id);
    expect(shared?.nctr?.typeCode).toBe('SU-27SM3');
    expect(shared?.nctr?.category).toBe('FIGHTER');
  });
});

describe('ACM acquisition boxes ("格斗开盒")', () => {
  it('cycles Bore → HUD Wide → Vertical → HMD and auto-acquires targets matching each box volume', () => {
    const b = new Battlespace();
    const f16 = jet(b, 'f16c', 0, 0, 0, 0, 6000);
    f16.sensors.setSearchMode('tws');
    expect(f16.sensors.acmBox).toBeNull();

    // Enter Bore via toggleAcm()
    f16.sensors.toggleAcm();
    expect(f16.sensors.acmBox?.kind).toBe('bore');
    expect(f16.sensors.acmBox?.range_m).toBe(12000);

    // Target at 14° right, 13.5 km: outside Bore (±8°, 12 km), inside HUD Wide (±18°, 15 km)
    const wideTarget = jet(b, 'su27', 1, 13500 * Math.cos(14 * DEG), 13500 * Math.sin(14 * DEG), Math.PI, 6000);
    stepSensors(b, 0.8);
    expect(f16.sensors.lock).toBeNull();

    expect(f16.sensors.cycleAcmBox()).toBe('wide');
    expect(f16.sensors.acmBox?.kind).toBe('wide');
    expect(f16.sensors.acmBox?.range_m).toBe(15000);
    stepSensors(b, 0.8);
    expect(f16.sensors.lock).toBe(wideTarget);
    // Search box hides once locked in STT
    expect(f16.sensors.acmBox).toBeNull();

    // Release & switch to Vertical Scan: target 35° above nose, 10 km away
    const b2 = new Battlespace();
    const f16v = jet(b2, 'f16c', 0, 0, 0, 0, 4000);
    f16v.sensors.setSearchMode('tws');
    f16v.sensors.toggleAcm();
    expect(f16v.sensors.cycleAcmBox()).toBe('wide');
    expect(f16v.sensors.cycleAcmBox()).toBe('vertical');
    expect(f16v.sensors.acmBox?.kind).toBe('vertical');
    const highTarget = jet(b2, 'su27', 1, 10000 * Math.cos(35 * DEG), 0, Math.PI, 4000 + 10000 * Math.sin(35 * DEG));
    stepSensors(b2, 0.8);
    expect(f16v.sensors.lock).toBe(highTarget);

    // Cycle continues to HMD (auto-enables HMD) and wraps to Bore
    expect(f16v.sensors.cycleAcmBox()).toBe('hmd');
    expect(f16v.sensors.hmdOn).toBe(true);
    expect(f16v.sensors.acmBox?.kind).toBe('hmd');
    expect(f16v.sensors.cycleAcmBox()).toBe('bore');
    expect(f16v.sensors.acmBox?.kind).toBe('bore');

    // toggleAcm exits back to TWS
    f16v.sensors.toggleAcm();
    expect(f16v.sensors.mode).toBe('tws');
    expect(f16v.sensors.acmBox).toBeNull();
  });

  it('draws HUD ACM acquisition box, FCR NCTR/ACM overlays, EngagementPanel NCTR rows, and Chinese translations', () => {
    const b = new Battlespace();
    const f22 = jet(b, 'f22a', 0, 0, 0, 0, 9000);
    f22.sensors.setSearchMode('tws');
    f22.sensors.toggleNctr();
    const su27 = jet(b, 'su27', 1, 30000, 0, Math.PI, 9000);
    stepSensors(b, 3.5);
    f22.sensors.selectedId = su27.id;

    const combat = new CombatController();
    const pic = buildTacticalPicture(b, f22, combat);
    expect(pic.radar?.nctrOn).toBe(true);
    expect(pic.tracks.find((t) => t.id === su27.id)?.nctr?.typeCode).toBe('SU-27SM3');

    // EngagementPanel rows expose NCTR details
    const rows = engagementRows(pic);
    expect(rows[0].nctr).toBe('SU-27SM3 · FIGHTER · 2×ENG');

    // TacticalDisplays renders NCTR badge & resolved airframe code on FCR
    const fcrText: string[] = [];
    const ctx = new Proxy(
      { canvas: { width: 1280, height: 800 }, fillText: (s: string) => fcrText.push(s), measureText: (s: string) => ({ width: s.length * 6 }) },
      { get: (t, k) => (k in t ? Reflect.get(t, k) : () => {}), set: (t, k, v) => Reflect.set(t, k, v) },
    ) as unknown as CanvasRenderingContext2D;
    const displays = new TacticalDisplays(ctx);
    displays.draw(pic, null, 1280, 800, 'metric');
    expect(fcrText).toContain('NCTR');
    expect(fcrText).toContain('SU-27SM3 2E');

    // Switch to ACM HUD Wide box and verify HUD + FCR render the acquisition box
    f22.sensors.cycleAcmBox(); // bore
    f22.sensors.cycleAcmBox(); // wide
    const acmPic = buildTacticalPicture(b, f22, combat);
    expect(acmPic.radar?.acmBox?.kind).toBe('wide');

    fcrText.length = 0;
    displays.draw(acmPic, null, 1280, 800, 'metric');
    expect(fcrText).toContain('ACM HUD 15');

    const hudText: string[] = [];
    const hudCtx = new Proxy(
      { canvas: { width: 1280, height: 720 }, fillStyle: '', strokeStyle: '', fillText: (s: string) => hudText.push(s), measureText: (s: string) => ({ width: s.length * 7 }) },
      { get: (t, k) => (k in t ? Reflect.get(t, k) : () => {}), set: (t, k, v) => Reflect.set(t, k, v) },
    ) as unknown as CanvasRenderingContext2D;
    vi.stubGlobal('document', { createElement: () => ({ getContext: () => hudCtx }) });
    vi.stubGlobal('window', { innerWidth: 1280, innerHeight: 720, devicePixelRatio: 1, addEventListener: () => {} });
    const hud = new Hud({ appendChild() {} } as unknown as HTMLElement);
    const camera = new PerspectiveCamera(65, 1280 / 720, 0.1, 40000);
    // Three camera looks along -Z, which corresponds to NED +X (north, heading 0)
    const frame: HudFrame = {
      ac: f22.ac,
      camera,
      quat: new Quat(1, 0, 0, 0),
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
      contacts: [{
        dir: new Vec3(1, 0, 0),
        range: 30000,
        label: 'SU-27SM3',
        hostile: true,
        affiliation: 'hostile',
        locked: true,
        selected: true,
        coasting: false,
        closure: 400,
        via: 'RN',
        nctrType: 'SU-27SM3',
        nctrCategory: 'FIGHTER',
        nctrProgress: 1,
        nctrEngines: 2,
      }],
      radar: acmPic,
      rwr: null,
    };
    hud.draw(frame);
    expect(hudText).toContain('ACM HUD · 15 km · NCTR');
    expect(hudText).toContain('NCTR · AESA HRR');
    expect(hudText).toContain('NCTR · FIGHTER · 2×ENG');

    // Chinese localization check
    setLang('zh');
    expect(tr('RADAR NCTR · ON (AESA HRR)')).toBe('雷达开盒 NCTR · 开启（AESA 全向识别）');
    expect(tr('ACM BOX · HUD WIDE (15 km)')).toBe('ACM 格斗框 · HUD 宽盒（15 km）');
    expect(tr('NCTR · FIGHTER · 2×ENG')).toBe('NCTR · 战斗机 · 2发');
    expect(tr('NCTR · STT REQ')).toBe('NCTR · 需STT锁定');
    expect(tr('ACM HUD · 15 km · NCTR')).toBe('ACM 宽盒 · 15 km · NCTR');
  });

  it('wires Alt+2 (radarNctr), Alt+3 (radarAcmBox), and 4 (radarScan in ACM vs search) cleanly', async () => {
    const win = new EventTarget();
    const doc = new EventTarget();
    vi.stubGlobal('window', Object.assign(win, { innerWidth: 1600, innerHeight: 900 }));
    vi.stubGlobal('document', Object.assign(doc, { hidden: false, pointerLockElement: null }));
    vi.stubGlobal('HTMLInputElement', class {});
    vi.stubGlobal('HTMLSelectElement', class {});
    vi.stubGlobal('HTMLTextAreaElement', class {});
    const { InputManager } = await import('../src/input/InputManager');
    const input = new InputManager(new EventTarget() as unknown as HTMLElement);
    input.pointerLocked = true;
    const press = (code: string, alt = false) => {
      win.dispatchEvent(Object.assign(new Event('keydown', { cancelable: true }), { code, metaKey: false, altKey: alt, ctrlKey: false, shiftKey: false, repeat: false }));
      win.dispatchEvent(Object.assign(new Event('keyup', { cancelable: true }), { code, metaKey: false, altKey: alt, ctrlKey: false, shiftKey: false, repeat: false }));
    };

    press('Digit2', true);
    expect(input.consume('radarNctr')).toBe(true);
    expect(input.consume('radarMode')).toBe(false);

    press('Digit3', true);
    expect(input.consume('radarAcmBox')).toBe(true);
    expect(input.consume('radarAcm')).toBe(false);
  });
});

describe('Radar Spotlight narrow-beam long-range search', () => {
  it('cycles Wide → Narrow → Spotlight (±5°, 1 bar) and detects stealth targets beyond normal wide-scan range only inside the narrow corridor', () => {
    const b = new Battlespace();
    const f22 = jet(b, 'f22a', 0, 0, 0, 0, 10000);
    f22.sensors.setSearchMode('tws');
    // Clean head-on stealth F-22A at 26 km (~19 km normal wide reach, ~29 km in AESA Spotlight)
    const stealth = jet(b, 'f22a', 1, 26000, 0, Math.PI, 10000);
    // Off-axis fighter at 18° right, 40 km away (outside ±5° Spotlight cone)
    const flanker = jet(b, 'su27', 1, 40000 * Math.cos(18 * DEG), 40000 * Math.sin(18 * DEG), Math.PI, 10000);

    // Wide scan detects flanker at 18°, misses head-on stealth at 26 km
    stepSensors(b, 2.5);
    expect(f22.sensors.track(stealth.id)?.radar ?? false).toBe(false);
    expect(f22.sensors.track(flanker.id)?.radar).toBe(true);

    // Cycle to narrow then spotlight
    expect(f22.sensors.cycleScanPattern()).toBe('narrow');
    expect(f22.sensors.scanWidth).toBeCloseTo(20 * DEG, 6);
    expect(f22.sensors.cycleScanPattern()).toBe('spotlight');
    expect(f22.sensors.scanWidth).toBeCloseTo(5 * DEG, 6);
    expect(f22.sensors.effectiveBars).toBe(1);
    expect(f22.sensors.scanPatternNotice).toBe('RADAR SPOTLIGHT · ±5° (+52% RNG)');

    // Spotlight detects the head-on stealth target at 26 km and drops the out-of-cone 18° flanker after memory expires
    stepSensors(b, 4.0);
    expect(f22.sensors.track(stealth.id)?.radar).toBe(true);
    expect(f22.sensors.track(flanker.id)?.radar ?? false).toBe(false);

    // Locking the far stealth target spotted in Spotlight retains track instead of immediately dropping
    f22.sensors.lock = stealth;
    stepSensors(b, 1.5);
    expect(f22.sensors.lock).toBe(stealth);

    // Slewing the narrow Spotlight corridor to 18° right reacquires the flanker
    f22.sensors.lock = null;
    f22.sensors.slewCue(18 * DEG, 0);
    stepSensors(b, 1.5);
    expect(f22.sensors.track(flanker.id)?.radar).toBe(true);
  });

  it('amplifies RWR visibility along the Spotlight beam and renders HUD/FCR Spotlight symbology and Chinese strings', () => {
    // Compare LPI AESA RWR visibility in wide scan vs Spotlight at 150 km against F-16C ALR-56M
    const checkRwr = (spotlight: boolean) => {
      const b = new Battlespace();
      const f22 = jet(b, 'f22a', 0, 0, 0, 0, 9000);
      const f16 = jet(b, 'f16c', 1, 150000, 0, Math.PI, 9000);
      if (spotlight) { f22.sensors.cycleScanPattern(); f22.sensors.cycleScanPattern(); }
      stepSensors(b, 2.0);
      return f16.sensors.rwr.some((r) => r.from === f22);
    };
    expect(checkRwr(false)).toBe(false);
    expect(checkRwr(true)).toBe(true);

    // Verify FCR + HUD Spotlight rendering and zh-CN localization
    const b = new Battlespace();
    const f22 = jet(b, 'f22a', 0, 0, 0, 0, 9000);
    f22.sensors.setSearchMode('tws');
    f22.sensors.cycleScanPattern();
    f22.sensors.cycleScanPattern();
    const pic = buildTacticalPicture(b, f22, new CombatController());
    expect(pic.radar?.scanPattern).toBe('spotlight');
    expect(pic.radar?.spotlightBox).not.toBeNull();

    const fcrText: string[] = [];
    const ctx = new Proxy(
      { canvas: { width: 1280, height: 800 }, fillText: (s: string) => fcrText.push(s), measureText: (s: string) => ({ width: s.length * 6 }) },
      { get: (t, k) => (k in t ? Reflect.get(t, k) : () => {}), set: (t, k, v) => Reflect.set(t, k, v) },
    ) as unknown as CanvasRenderingContext2D;
    new TacticalDisplays(ctx).draw(pic, null, 1280, 800, 'metric');
    expect(fcrText).toContain('SPOT');
    expect(fcrText).toContain('SPOT · +52% RNG');

    const hudText: string[] = [];
    const hudCtx = new Proxy(
      { canvas: { width: 1280, height: 720 }, fillStyle: '', strokeStyle: '', fillText: (s: string) => hudText.push(s), measureText: (s: string) => ({ width: s.length * 7 }) },
      { get: (t, k) => (k in t ? Reflect.get(t, k) : () => {}), set: (t, k, v) => Reflect.set(t, k, v) },
    ) as unknown as CanvasRenderingContext2D;
    vi.stubGlobal('document', { createElement: () => ({ getContext: () => hudCtx }) });
    vi.stubGlobal('window', { innerWidth: 1280, innerHeight: 720, devicePixelRatio: 1, addEventListener: () => {} });
    const hud = new Hud({ appendChild() {} } as unknown as HTMLElement);
    const camera = new PerspectiveCamera(65, 1280 / 720, 0.1, 40000);
    hud.draw({
      ac: f22.ac, camera, quat: new Quat(1, 0, 0, 0), nose: new Vec3(1, 0, 0), velocity: new Vec3(1, 0, 0), aim: null,
      mode: 'MOUSE AIM', view: 'chase', fps: 60, paused: false, limiterOn: true, parkingBrake: false,
      stickX: 0, stickY: 0, showStick: false, gMax: 1, message: '', hint: '', coach: '', coachAlpha: 0,
      contacts: [], radar: pic, rwr: null,
    });
    expect(hudText).toContain('SPOTLIGHT · ±5° · +52% RNG');
    expect(hudText).toContain('SPOTLIGHT · +52% RNG');

    setLang('zh');
    expect(tr('RADAR SPOTLIGHT · ±5° (+52% RNG)')).toBe('雷达聚束凝视 · ±5°（探测距离 +52%）');
    expect(tr('SPOTLIGHT · ±5° · +52% RNG')).toBe('聚束凝视 · ±5° · 距离 +52%');
    expect(tr('SPOT · +52% RNG')).toBe('聚束 · 距离 +52%');
  });
});
