import { afterEach, describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import { Aircraft } from '../src/sim/Aircraft';
import { Carrier } from '../src/sim/Carrier';
import { fuelStatus } from '../src/sim/FuelStatus';
import { Vec3 } from '../src/sim/math/vec3';
import { Battlespace } from '../src/sim/combat/Battlespace';
import { Awacs } from '../src/sim/combat/Awacs';
import { Tanker } from '../src/sim/combat/Tanker';
import { InputManager } from '../src/input/InputManager';
import { CombatController } from '../src/app/CombatController';
import { buildCombatPicture, buildGroundPicture, buildRefuelPicture } from '../src/app/AvionicsPresenter';
import { buildProceduralAircraft } from '../src/render/aircraft/ProceduralAircraft';
import { bombMesh } from '../src/render/weapons/BombMesh';
import { CarrierView } from '../src/render/CarrierView';
import { FloatingOrigin } from '../src/render/FloatingOrigin';
import { TacticalDisplays, compactDisplaySizes, type RwrPicture, type TacticalPicture } from '../src/ui/TacticalDisplays';
import { Hud, type HudFrame } from '../src/ui/Hud';
import { setLang, tr } from '../src/i18n';
import { loadAircraftData, loadWeapons } from './helpers/load';

const f16 = loadAircraftData('f16c');
const f22a = loadAircraftData('f22a');
const f35a = loadAircraftData('f35a');
const weapons = loadWeapons();
const nose = new Vec3(1, 0, 0);

afterEach(() => {
  setLang('en');
  vi.unstubAllGlobals();
});

describe('Batch 1 · Input, Combat & Avionics bugfixes', () => {
  it('InputManager permits Wingman keys 7/8/9 (hmd, jammer, towedDecoy) in panel context', () => {
    const targetListeners = new Map<string, ((e: unknown) => void)[]>();
    const winListeners = new Map<string, ((e: unknown) => void)[]>();
    const docListeners = new Map<string, ((e: unknown) => void)[]>();
    const target = {
      isConnected: true,
      addEventListener: (t: string, fn: (e: unknown) => void) => {
        targetListeners.set(t, [...(targetListeners.get(t) ?? []), fn]);
      },
    } as unknown as HTMLElement;
    vi.stubGlobal('window', {
      addEventListener: (t: string, fn: (e: unknown) => void) => {
        winListeners.set(t, [...(winListeners.get(t) ?? []), fn]);
      },
    });
    vi.stubGlobal('HTMLInputElement', class {});
    vi.stubGlobal('HTMLSelectElement', class {});
    vi.stubGlobal('HTMLTextAreaElement', class {});
    vi.stubGlobal('document', {
      hidden: false,
      pointerLockElement: null,
      addEventListener: (t: string, fn: (e: unknown) => void) => {
        docListeners.set(t, [...(docListeners.get(t) ?? []), fn]);
      },
    });
    const input = new InputManager(target);
    input.setContext('panel');
    const dispatchKey = (code: string) => {
      for (const fn of winListeners.get('keydown') ?? []) {
        fn({
          code,
          repeat: false,
          metaKey: false,
          altKey: false,
          ctrlKey: false,
          shiftKey: false,
          target: null,
          preventDefault() {},
        });
      }
    };
    dispatchKey('Digit7');
    dispatchKey('Digit8');
    dispatchKey('Digit9');
    expect(input.consume('hmd')).toBe(true);
    expect(input.consume('jammer')).toBe(true);
    expect(input.consume('towedDecoy')).toBe(true);
  });

  it('CombatController gates radar/CM/defense inputs while panelOpen is true', () => {
    const battle = new Battlespace();
    const ac = new Aircraft(f16);
    ac.loadStores(f16.stores!.loadouts['air-to-air'], weapons);
    ac.spawn({ pos: [0, 0, -3000], V: 240, heading: 0 });
    const player = battle.add(ac, 0, 'Viper 1', null);
    const combat = new CombatController();
    const initialRadar = player.sensors.radarOn;
    const initialMode = player.sensors.mode;
    const initialCm = player.countermeasures.mode;

    const fakeInput = {
      isHeld: () => false,
      consume: (a: string) => ['radar', 'radarMode', 'countermeasureType', 'jammer', 'hmd'].includes(a),
      takeRepeats: () => 0,
    };
    combat.handleInput({
      battle,
      player,
      sim: { paused: false, curr: player.curr } as never,
      rig: { view: 'chase' } as never,
      input: fakeInput as never,
      aim: { freeLook: false, viewDirection: (out: Vec3) => out.set(1, 0, 0) } as never,
      mouseAim: true,
      padlock: { active: false, direction: nose } as never,
      missileCamera: { active: false } as never,
      menuVisible: false,
      panelOpen: true,
      combatPanelFrame: true,
      gloc: false,
      appTime: 10,
      notify: () => {},
      onParkingBrake: () => {},
    });
    expect(player.sensors.radarOn).toBe(initialRadar);
    expect(player.sensors.mode).toBe(initialMode);
    expect(player.countermeasures.mode).toBe(initialCm);
  });

  it('Dogfight override keeps ACM active from vertical scan and resets ARH launchMode via weapons.select', () => {
    const battle = new Battlespace();
    const ac = new Aircraft(f16);
    ac.loadStores(f16.stores!.loadouts['air-to-air'], weapons);
    ac.spawn({ pos: [0, 0, -3000], V: 240, heading: 0 });
    const player = battle.add(ac, 0, 'Viper 1', null);
    player.weapons.select('aim120c');
    player.weapons.launchMode = 'datalink';
    player.sensors.toggleAcm(); // -> acm
    player.sensors.cycleMode(); // -> vertical (ACM V)
    expect(player.sensors.mode).toBe('vertical');

    const combat = new CombatController();
    combat.toggleDogfightMode(player, () => {});
    expect(combat.masterMode).toBe('df');
    expect(player.weapons.station?.weapon?.seekerType).toBe('ir');
    expect(player.weapons.launchMode).toBe('normal');
    expect(player.sensors.mode === 'acm' || player.sensors.mode === 'vertical').toBe(true);
  });

  it('AvionicsPresenter sums multi-rack bombCount, filters dead tankers, and flags friendly AWACS kills', () => {
    const battle = new Battlespace();
    const ac = new Aircraft(f16);
    ac.loadStores(f16.stores!.loadouts['CAS · multi-rack'], weapons);
    ac.spawn({ pos: [0, 0, -3000], V: 220, heading: 0 });
    const player = battle.add(ac, 0, 'Viper 1', null);
    const combat = new CombatController();
    combat.groundMode = true;
    const gpic = buildGroundPicture(battle, player, player.curr.pos, combat, {
      menuVisible: false,
      photoActive: false,
      replayActive: false,
      appTime: 0,
    });
    const expectedBombs = ac.stores.stations
      .filter((s) => s.bomb && s.bomb.id === (combat.groundWeapon ?? battle.ground.selectedBomb(player)?.bomb?.id))
      .reduce((n, s) => n + Math.max(1, s.count), 0);
    expect(gpic.bombCount).toBe(expectedBombs);
    expect(gpic.bombCount).toBeGreaterThan(2);

    // Dead tanker must not generate a refuel cue
    const tanker = new Tanker(901, 0, 500, 0, 3000, 0, 200, 40000, ac.world);
    battle.tankers.push(tanker);
    expect(buildRefuelPicture(battle, player)).not.toBeNull();
    tanker.crashed = true;
    expect(buildRefuelPicture(battle, player)).toBeNull();

    // Friendly AWACS kill must be reported as FRIENDLY FIRE, not TARGET DESTROYED
    const awacs = new Awacs(902, 0, 'e3', 10000, 0, 9000, 0, ac.world, 210, 40000);
    battle.awacs.push(awacs);
    battle.events.push({
      id: 1,
      time: battle.time,
      kind: 'kill',
      source: player.id,
      target: awacs.id,
      weapon: 'aim120c',
      pos: [10000, 0, -9000],
      strength: 1,
      modules: [],
    });
    const cpic = buildCombatPicture(battle, player, combat);
    expect(cpic.notice).toBe('FRIENDLY FIRE');
  });

  it('pre-opens stealth internal weapon bay before CCRP auto-release window', () => {
    const battle = new Battlespace();
    const ac = new Aircraft(f35a);
    ac.loadStores(f35a.stores!.loadouts['JDAM strike'], weapons);
    ac.spawn({ pos: [0, 0, -3000], V: 250, heading: 0 });
    const player = battle.add(ac, 0, 'Lightning 1', null);
    const target = battle.ground.addTarget({
      kind: 'warehouse',
      name: 'Depot',
      team: 1,
      north: 6800,
      east: 0,
      heading: 0,
    }, ac.world.terrain, 50);
    const combat = new CombatController();
    combat.groundMode = true;
    combat.bombMode = 'ccrp';
    combat.groundTargetId = target.id;
    const ccrp = battle.ground.predictCcrp(player, target.pos);
    expect(ccrp).not.toBeNull();
    // Position aircraft ~2s before release point
    const distToRelease = Math.max(200, ccrp!.ttr_s * 250 - 400);
    ac.spawn({ pos: [distToRelease, 0, -3000], V: 250, heading: 0 });
    player.curr.pos.set(distToRelease, 0, -3000);
    combat.ccrpArmedUntil = 20;
    const st = battle.ground.selectedBomb(player)!;
    expect(st.bay).toBeTruthy();
    const bay = ac.stores.bays.find((b) => b.id === st.bay)!;
    expect(bay.want).toBe(0);

    combat.updateGroundAttack(battle, player, 10, false, () => {});
    expect(bay.want).toBe(1);
  });
});

describe('Batch 2 & 3 · Carrier lifecycle and 3D rendering bugfixes', () => {
  it('Battlespace.clear resets battle.carrier to null', () => {
    const battle = new Battlespace();
    battle.carrier = new Carrier(0, 0, 0, 12, 1.5);
    expect(battle.carrier).not.toBeNull();
    battle.clear();
    expect(battle.carrier).toBeNull();
  });

  it('ProceduralAircraft bay doors open outward instead of inward into fuselage', () => {
    const built = buildProceduralAircraft(f22a);
    expect(built.nodes['bayDoor_main_L']?.angle_deg).toBeGreaterThan(0);
    expect(built.nodes['bayDoor_main_R']?.angle_deg).toBeLessThan(0);
    expect(built.nodes['bayDoor_sideL']?.angle_deg).toBeGreaterThan(0);
    expect(built.nodes['bayDoor_sideR']?.angle_deg).toBeLessThan(0);
  });

  it('BombMesh caches glide-wing geometries so repeated spawns reuse shared BufferGeometries', () => {
    const ls6 = weapons['ls6'];
    expect(ls6 && ls6.kind === 'bomb').toBe(true);
    if (!ls6 || ls6.kind !== 'bomb') return;
    const a = bombMesh(ls6, 0, 'free');
    const b = bombMesh(ls6, 0, 'free');
    const wingsA = a.children.filter((c) => c.name === 'glide-wing') as THREE.Mesh[];
    const wingsB = b.children.filter((c) => c.name === 'glide-wing') as THREE.Mesh[];
    expect(wingsA).toHaveLength(2);
    expect(wingsA[0].geometry).toBe(wingsB[0].geometry);
  });

  it('CarrierView keeps foam wake on a level yaw-only sea group independent of hull pitch/roll', () => {
    vi.stubGlobal('HTMLInputElement', class {});
    vi.stubGlobal('HTMLSelectElement', class {});
    vi.stubGlobal('HTMLTextAreaElement', class {});
    vi.stubGlobal('document', {
      createElement: () => ({
        width: 0,
        height: 0,
        getContext: () => ({
          createLinearGradient: () => ({ addColorStop() {} }),
          beginPath() {},
          moveTo() {},
          lineTo() {},
          closePath() {},
          fill() {},
        }),
      }),
    });
    const scene = new THREE.Scene();
    const view = new CarrierView(scene, {} as never);
    const carrier = new Carrier(0, 0, 0.3, 12, 2.0);
    carrier.pitch = 0.08;
    carrier.roll = -0.06;
    view.update(carrier, new FloatingOrigin());
    const hull = scene.getObjectByName('carrier')!;
    const wakeRoot = scene.getObjectByName('carrier-wake')!;
    expect(hull.rotation.x).toBeCloseTo(0.08);
    expect(hull.rotation.z).toBeCloseTo(-0.06);
    expect(wakeRoot.rotation.x).toBe(0);
    expect(wakeRoot.rotation.z).toBe(0);
    expect(wakeRoot.rotation.y).toBeCloseTo(-0.3);
    view.update(null, new FloatingOrigin());
    expect(hull.visible).toBe(false);
    expect(wakeRoot.visible).toBe(false);
  });
});

describe('Batch 4 · HUD, TacticalDisplays & SPO-15 layout bugfixes', () => {
  function mockCanvas(width: number, height: number) {
    const text: { label: string; x: number; y: number; color: string; baseline: string }[] = [];
    const baselineStack: string[] = [];
    const ctx = new Proxy({
      canvas: { width, height },
      fillStyle: '',
      strokeStyle: '',
      textBaseline: 'middle',
      textAlign: 'left',
      globalAlpha: 1,
      lineWidth: 1,
      save() { baselineStack.push(this.textBaseline); },
      restore() { this.textBaseline = baselineStack.pop() ?? 'middle'; },
      fillText(label: string, x: number, y: number) {
        text.push({ label: String(label), x, y, color: String(this.fillStyle), baseline: this.textBaseline });
      },
      measureText(label: string) { return { width: String(label).length * 7 }; },
    }, { get: (target, key) => (key in target ? Reflect.get(target, key) : () => {}) });
    return { ctx: ctx as unknown as CanvasRenderingContext2D, text };
  }

  it('TacticalDisplays preserves textBaseline, places LWR below lamps, and classifies SPO-15 emitters accurately', () => {
    const { ctx, text } = mockCanvas(1015, 1202);
    const displays = new TacticalDisplays(ctx);
    const pic: TacticalPicture = {
      own: { heading: 0, alt: 3000, speed: 240, mach: 0.72, pitch: 0 },
      radar: null,
      tracks: [],
      bearings: [],
      friends: [],
      missiles: [],
      threats: [],
      dlz: null,
      datalink: { name: null, members: 0 },
    };
    const rwr: RwrPicture = {
      name: 'AN/ASQ-239',
      emitters: [{ id: 1, az: 0.4, code: '27', level: 'track', isNew: false }],
      missiles: [],
      lwr: { az: 0.2, source: 'LASER' },
    };
    ctx.textBaseline = 'middle';
    displays.draw(pic, rwr, 1015, 1202, 'metric');
    expect(ctx.textBaseline).toBe('middle');
    const srch = text.find((t) => t.label === 'SRCH')!;
    const lwr = text.find((t) => t.label === 'LWR');
    if (lwr) expect(lwr.y - srch.y).toBeGreaterThanOrEqual(12);

    // SPO-15 Beryoza threat-class lamps: E-3 -> F, Patriot 'P' -> З, SA-15 ('15' sam) -> Н, F-22 ('22' air) -> П
    const checkSpo = (emitter: RwrPicture['emitters'][number], expectedLit: string) => {
      text.length = 0;
      displays.draw(null, { name: 'SPO-15', style: 'ru-classic', emitters: [emitter], missiles: [] }, 1280, 720, 'metric');
      const lit = text.filter((t) => ['П', 'З', 'Х', 'Н', 'F', 'С'].includes(t.label) && t.color === '#ffcf4a').map((t) => t.label);
      expect(lit).toEqual([expectedLit]);
    };
    checkSpo({ id: 1, az: 0, code: 'E-3', category: 'awacs', level: 'search', isNew: false }, 'F');
    checkSpo({ id: 2, az: 0, code: 'P', category: 'sam', level: 'track', isNew: false }, 'З');
    checkSpo({ id: 3, az: 0, code: 'AE', category: 'sam', level: 'track', isNew: false }, 'З');
    checkSpo({ id: 4, az: 0, code: '15', category: 'sam', level: 'track', isNew: false }, 'Н');
    checkSpo({ id: 5, az: 0, code: '22', category: 'sam', level: 'track', isNew: false }, 'Н');
    checkSpo({ id: 6, az: 0, code: '22', category: 'air', level: 'track', isNew: false }, 'П');
  });

  it('Hud keeps flags above coach pill and keeps telemetry/fuel clear of compact Radar/RWR at 1015×1202', () => {
    const { ctx, text } = mockCanvas(1015, 1202);
    vi.stubGlobal('HTMLInputElement', class {});
    vi.stubGlobal('HTMLSelectElement', class {});
    vi.stubGlobal('HTMLTextAreaElement', class {});
    vi.stubGlobal('document', { createElement: () => ({ getContext: () => ctx }) });
    vi.stubGlobal('window', { innerWidth: 1015, innerHeight: 1202, devicePixelRatio: 2, addEventListener: () => {} });
    const hud = new Hud({ appendChild() {} } as unknown as HTMLElement);
    const camera = new THREE.PerspectiveCamera(70, 1015 / 1202, 0.1, 40000);
    const ac = new Aircraft(f16);
    const frame: HudFrame = {
      ac,
      camera,
      nose,
      velocity: nose,
      aim: null,
      mode: 'MOUSE AIM',
      view: 'chase',
      fps: 60,
      paused: false,
      limiterOn: true,
      parkingBrake: true,
      stickX: 0,
      stickY: 0,
      showStick: false,
      gMax: 1,
      message: '',
      hint: 'B BRAKES · F1 HELP',
      coach: 'K: STOVL mode — vertical take-off and landing (below 463 km/h)',
      coachAlpha: 1,
      contacts: [],
      radar: {
        own: { heading: 0, alt: 20, speed: 0, mach: 0, pitch: 0 },
        radar: null,
        tracks: [],
        bearings: [],
        friends: [],
        missiles: [],
        threats: [],
        dlz: null,
        datalink: { name: null, members: 0 },
      },
      rwr: { name: 'AN/ASQ-239', emitters: [], missiles: [] },
      fuel: fuelStatus(ac, 0.2),
    };
    hud.draw(frame);
    const parkBrk = text.find((t) => t.label === 'PARK BRK')!;
    const coach = text.find((t) => t.label.startsWith('K: STOVL'))!;
    expect(coach.y - parkBrk.y).toBeGreaterThanOrEqual(24);

    const endur = text.find((t) => t.label.startsWith('ENDUR '))!;
    const rwrTitle = text.find((t) => t.label === 'AN/ASQ-239')!;
    const { S } = compactDisplaySizes(1015, 1202);
    const radarTop = 1202 - S - 14;
    expect(rwrTitle.y - endur.y).toBeGreaterThanOrEqual(24);
    expect(radarTop - endur.y).toBeGreaterThanOrEqual(24);
  });
});

describe('Batch 6 · Chinese localization bugfixes', () => {
  it('translates Photo mode, StoresPanel summary, dynamic jettison, presets, and A/G HUD cleanly', () => {
    setLang('zh');
    expect(tr('Photo mode')).toBe('拍照模式');
    expect(tr('3D replay')).toBe('3D 回放');
    expect(tr('Join room')).toBe('加入房间');
    expect(tr('Baseline fit')).toBe('基准配置');
    expect(tr('Cruise time scale (1× / 2× / 4×)')).toBe('巡航时间倍率（1× / 2× / 4×）');
    expect(tr('F-16C Block 50 · anti-ship · Harpoon')).toBe('F-16C Block 50 · 反舰 · 鱼叉');
    expect(tr('NO EXTERNAL STORES TO JETTISON')).toBe('无可抛弃的外挂');
    expect(tr('Alt+J AGAIN WITHIN 3s: DROP DROP TANKS / BOMBS')).toBe('3 秒内再按 Alt+J：抛弃副油箱 / 炸弹');
    expect(tr('ANTI-SHIP · SELECT TARGET')).toBe('反舰 · 选择目标');
    expect(tr('⇧R MODE')).toBe('⇧R 模式');
    expect(tr('SOURCE')).toBe('来源');
    expect(tr('STATUS')).toBe('状态');
    expect(tr('HOSTILE')).toBe('敌方');
    expect(tr('vs baseline: +450 kg · T/W -2.1% · drag higher · game RCS higher')).toContain('较基准：+450 kg');
    const summary = tr('FUEL 3,249 / 3,249 kg · 100% · NORMAL\nINTERNAL 3,249 kg · EXTERNAL 0 kg\nGROSS 13,500 kg · BINGO 650 kg\nA/A · MISSILE SELECTION');
    expect(summary).toContain('燃油 3,249 / 3,249 kg · 100% · 正常');
    expect(summary).toContain('机内 3,249 kg · 外挂 0 kg');
    expect(summary).toContain('导弹选择');
    const wingHelp = tr('wingman commands: [/] choose a recipient, 0 all. Then 1 rejoin / 2 attack / 3 cover / 4 hold fire / 5 free engagement / 6 return & service / 7 strike ground/ship / 8 SEAD / 9 buddy-lase');
    expect(wingHelp).toContain('7 攻击对地与舰艇');
    expect(wingHelp).toContain('9 激光协同照射');
  });
});
