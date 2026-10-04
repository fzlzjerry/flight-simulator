/**
 * Application: wires input → control (instructor / mouse joystick) → simulation (fixed 240 Hz) →
 * interpolated visuals, camera rig + floating origin → sky, terrain, ocean, runway → HUD / debug panel.
 */
import * as THREE from 'three';
import { Aircraft } from '../sim/Aircraft';
import { Engine } from '../sim/propulsion/Engine';
import { Simulation } from '../sim/Simulation';
import { trimGround, trimLevel } from '../sim/trim';
import { neutralCommand, type PilotCommand } from '../sim/control';
import { defaultWorld, type World } from '../sim/World';
import type { AircraftData } from '../sim/data/schema';
import type { WeaponCatalog } from '../sim/data/weaponSchema';
import { newBodyState } from '../sim/body/RigidBody6DOF';
import { Vec3 } from '../sim/math/vec3';
import { DEG, KMH, clamp } from '../sim/units';
import { RUNWAY } from '../world/runway';
import { surfaceHeight, surfaceType } from '../world/terrainHeight';
import { InputManager } from '../input/InputManager';
import { CONTROLS, actionKey, type Action } from '../input/bindings';
import { CoachLine } from '../ui/CoachLine';
import { AudioEngine } from '../audio/AudioEngine';
import { Battlespace, type AircraftEntity } from '../sim/combat/Battlespace';
import { BattleView } from './BattleView';
import type { CombatPicture, RadarPicture } from '../ui/Hud';
import type { ListenerGeometry } from '../audio/soundModel';
import { AimState } from '../control/AimState';
import { MouseAimMixer, type KeyAxes, type MixedStick } from '../control/MouseAimMixer';
import { Instructor } from '../control/Instructor';
import { FloatingOrigin } from '../render/FloatingOrigin';
import { Sky } from '../render/sky/Sky';
import { SkyEnvironment } from '../render/sky/SkyEnvironment';
import { CloudField } from '../render/sky/Clouds';
import { TerrainLOD } from '../render/terrain/TerrainLOD';
import { createTerrainMaterial, updateTerrainDetail } from '../render/terrain/TerrainMaterial';
import { Ocean } from '../render/ocean/Ocean';
import { RunwayMesh } from '../render/runway/RunwayMesh';
import { CameraRig, VIEW_MODES } from '../render/camera/CameraRig';
import { AircraftVisual } from '../render/aircraft/AircraftVisual';
import { AircraftEffects } from '../render/effects/AircraftEffects';
import { CombatEffects } from '../render/weapons/CombatEffects';
import { COMBAT, missileProfile } from '../sim/combat/tuning';
import { pilotLook } from '../control/LookCue';
import { BattleScenario } from '../sim/combat/Scenario';
import { Hud } from '../ui/Hud';
import { DebugPanel } from '../ui/DebugPanel';
import { Menu, type SpawnChoice } from '../ui/Menu';

type Mode = 'mouseAim' | 'fullReal';

export class App {
  readonly renderer: THREE.WebGLRenderer;
  readonly scene = new THREE.Scene();
  readonly camera: THREE.PerspectiveCamera;
  readonly origin = new FloatingOrigin();
  readonly sky = new Sky();
  readonly skyEnv: SkyEnvironment;
  readonly clouds = new CloudField(this.sky);
  readonly terrain: TerrainLOD;
  readonly ocean: Ocean;
  readonly runway: RunwayMesh;
  readonly world: World;
  readonly input: InputManager;
  readonly aim = new AimState();
  readonly instructor = new Instructor();
  /** Mouse Aim with the keyboard mixed in (held flight keys take over their axis; the mouse always aims) */
  private readonly mixer = new MouseAimMixer(this.aim, this.instructor);
  readonly hud: Hud;
  readonly debug: DebugPanel;
  readonly menu: Menu;
  private readonly sun = new THREE.DirectionalLight(0xffffff, 3);
  private readonly hemi = new THREE.HemisphereLight(0xa0c0ff, 0x404030, 0.6);
  private readonly sunCentre = new THREE.Vector3();
  ac: Aircraft | null = null;
  sim: Simulation | null = null;
  visual: AircraftVisual | null = null;
  effects: AircraftEffects | null = null;
  rig: CameraRig | null = null;
  mode: Mode = 'mouseAim';
  private lastSpawn: SpawnChoice | null = null;
  private cmd: PilotCommand = neutralCommand();
  private keyRoll = 0;
  private keyYaw = 0;
  private keyPitch = 0;
  /** stick values of the held flight-key axes (null = no key of that axis held) */
  private readonly keyAxes: KeyAxes = { pitch: null, roll: null, yaw: null };
  private readonly mixed: MixedStick = { pitch: 0, roll: 0, yaw: 0, pitchByInstructor: true };
  private joy = { x: 0, y: 0 };
  private limiterOn = true;
  /** s left of the "switch the limiter off" hint (shown after a full aft pull against the limiter) */
  private postStallHint = 0;
  /** STOVL: conversion requested (K), hover-law climb input (R/F while it flies the power), a pitch key held across
   * the hand-over from the hover law (ignored until released: W held to accelerate must not become a push) */
  private stovlReq = false;
  private climb = 0;
  private pitchLatch = false;
  private wasHover = false;
  /** s left of the "accelerate before converting back" hint (K refused while slow and airborne) */
  private stovlRefused = 0;
  /** the HUD's coaching line (shown briefly), and whether the pilot just pressed the key it is about */
  private readonly coachLine = new CoachLine();
  private coachRenew = false;
  /** pause state to restore when the in-flight menu (M) closes */
  private pausedBeforeMenu = false;
  /** procedural sound; the listener is the camera */
  readonly audio = new AudioEngine();
  /** every aircraft in the world (the player's and the bots'), and the bots on screen */
  readonly battle = new Battlespace();
  private battleView!: BattleView;
  private playerEntity: AircraftEntity | null = null;
  private readonly combatEffects: CombatEffects;
  private lastCombatSound = 0;
  private readonly heard: { ac: Aircraft; L: ListenerGeometry }[] = [];
  private readonly botVel = new Vec3();
  private readonly botNose = new Vec3();
  private readonly listener: ListenerGeometry = { view: 'chase', dist: 15, cosAft: 1, pan: 0, rel: [0, 0, 15], relVel: [0, 0, 0] };
  /** camera position last frame and its velocity (NED) */
  private readonly prevCam = new Vec3();
  private readonly camVel = new Vec3();
  private readonly acVelNed = new Vec3();
  /** parking brake (set at a runway start, released by advancing the throttle or pressing the brake key) */
  private parkingBrake = false;
  private gMax = 1;
  private fps = 60;
  private frameTimes: number[] = [];
  /** dynamic resolution: drawing-buffer scale between 0.6× and 1× of the device pixel ratio (≤ 2) */
  private basePixelRatio = 1;
  private pixelRatio = 1;
  private resTimer = 0;
  private lastT = performance.now();
  private readonly interp = newBodyState();
  private readonly aimDir = new Vec3();
  private readonly noseDir = new Vec3();
  private readonly velDir = new Vec3();
  private time = 0;
  /** exposed for automated performance checks */
  readonly stats = { frameMsP95: 0, frameMsAvg: 0, physicsMs: 0, terrainChunks: 0, drawCalls: 0, triangles: 0, pixelRatio: 1 };

  constructor(
    container: HTMLElement,
    private readonly aircraftList: AircraftData[],
    private readonly weapons: WeaponCatalog = {},
  ) {
    let renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance', reversedDepthBuffer: true });
    if (!renderer.capabilities.reversedDepthBuffer) {
      renderer.dispose();
      renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance', logarithmicDepthBuffer: true });
    }
    this.renderer = renderer;
    this.basePixelRatio = Math.min(window.devicePixelRatio, 2);
    this.pixelRatio = this.basePixelRatio;
    renderer.setPixelRatio(this.pixelRatio);
    renderer.setSize(window.innerWidth, window.innerHeight);
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 0.5;
    // aircraft shadows (self-shadowing + on the runway/terrain): the sun's shadow camera is a tight box
    // re-centred on the aircraft every frame, so the map resolves centimetres; the aircraft is the only caster
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFShadowMap;
    this.sun.castShadow = true;
    this.sun.shadow.mapSize.set(2048, 2048);
    // three r186's PCF lookup adds the bias without regard to a reversed depth buffer (compare = GreaterEqual
    // there), so the bias must point toward the light in that convention: + with reversed Z, − otherwise
    this.sun.shadow.bias = renderer.capabilities.reversedDepthBuffer ? 0.0002 : -0.0002;
    this.sun.shadow.normalBias = 0.02;
    this.sun.shadow.radius = 2;
    container.appendChild(renderer.domElement);
    this.camera = new THREE.PerspectiveCamera(CONTROLS.camera.fov, window.innerWidth / window.innerHeight, 0.3, 2.0e6);
    this.scene.add(this.camera);
    this.scene.add(this.sky.background);
    this.skyEnv = new SkyEnvironment(renderer, this.sky);
    this.scene.add(this.sun, this.sun.target, this.hemi);
    this.terrain = new TerrainLOD(createTerrainMaterial(this.sky, this.clouds, import.meta.env.BASE_URL));
    this.scene.add(this.terrain.group);
    this.ocean = new Ocean(this.sky, this.clouds);
    this.scene.add(this.ocean.mesh);
    this.runway = new RunwayMesh(this.sky, this.clouds, renderer);
    this.scene.add(this.clouds.mesh);
    this.scene.add(this.runway.group);
    this.world = defaultWorld({ heightAt: surfaceHeight, surfaceAt: surfaceType });
    this.input = new InputManager(renderer.domElement);
    this.input.onCombatRelease = () => this.stopCombatActions();
    this.hud = new Hud(container);
    this.hud.units = CONTROLS.hud.units === 'imperial' ? 'imperial' : 'metric';
    this.debug = new DebugPanel(this.sky, this.clouds);
    this.menu = new Menu(container, aircraftList, weapons);
    this.battleView = new BattleView(this.scene, this.sky, import.meta.env.BASE_URL);
    this.combatEffects = new CombatEffects(this.scene);
    this.menu.onStart = (c) => { void this.start(c).catch((error) => this.menu.showError(error instanceof Error ? error.message : String(error))); };
    renderer.domElement.addEventListener('click', () => {
      this.audio.resume();
      if (this.ac && !this.menu.visible) this.input.requestPointerLock();
    });
    this.audio.volume = CONTROLS.audio.volume;
    try {
      this.audio.muted = localStorage.getItem('flightsim.muted') === '1';
    } catch {
      /* storage unavailable: not muted */
    }
    window.addEventListener('resize', () => this.onResize());
    (window as unknown as { app: App }).app = this;
    renderer.setAnimationLoop(() => this.frame());
  }

  private onResize(): void {
    this.camera.aspect = window.innerWidth / window.innerHeight;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(window.innerWidth, window.innerHeight);
  }

  async start(c: SpawnChoice): Promise<void> {
    this.menu.validateChoice(c);
    this.stopCombatActions();
    this.menu.hide();
    // the Fly button is a user gesture: the browser lets audio start now
    this.audio.resume();
    const data = this.aircraftList.find((a) => a.id === c.id)!;
    this.lastSpawn = c;
    if (!this.ac || this.ac.data.id !== c.id) {
      // the new aircraft is built completely before it replaces the old one: frames keep running while its model
      // loads (the old aircraft, paused, or the menu backdrop), and they must never mix the two
      const visual = new AircraftVisual(data);
      await visual.load(import.meta.env.BASE_URL);
      this.visual?.dispose();
      this.ac = new Aircraft(data, this.world);
      this.sim = new Simulation(this.ac, 240);
      this.battle.clear();
      this.battleView.clear();
      this.playerEntity = this.battle.add(this.ac, 0, 'player', null);
      this.sim.battle = this.battle;
      this.visual = visual;
      this.scene.add(this.visual.root);
      const humidity = this.effects?.humidity;
      this.effects?.dispose();
      this.effects = new AircraftEffects(this.ac, this.visual, this.sky, this.scene);
      if (humidity !== undefined) this.effects.humidity = humidity;
      this.effects.precompile(this.renderer, this.scene, this.camera, this.visual.root);
      this.rig = new CameraRig(data.geometry.length_m, Vec3.from(data.geometry.pilotEye_m));
      this.rig.aimLag = CONTROLS.camera.aimLag;
      this.debug.bind(this.ac, this.sim, this.instructor, this.effects);
    }
    this.spawn(c);
    this.sim!.paused = false;
    this.menu.setResumable(true);
    this.menu.setBusy(false);
    this.input.requestPointerLock();
  }

  /** the default loadout (a data problem is reported, the jet then flies clean) */
  private arm(ac: Aircraft, choice?: SpawnChoice): void {
    if (ac.data.stores) ac.loadStores(choice?.loadout, this.weapons, choice?.equipment);
  }

  /** M: the start menu over the paused flight (another aircraft or spawn); M again goes back to the flight. */
  private toggleMenu(): void {
    const sim = this.sim;
    if (!sim) return;
    if (this.menu.visible) {
      this.menu.hide();
      sim.paused = this.pausedBeforeMenu;
      this.input.requestPointerLock();
    } else {
      this.pausedBeforeMenu = sim.paused;
      sim.paused = true;
      this.stopCombatActions();
      if (this.lastSpawn) this.menu.select(this.lastSpawn);
      this.menu.show();
      document.exitPointerLock?.();
    }
  }

  private spawn(c: SpawnChoice): void {
    this.input.release();
    const ac = this.ac!,
      sim = this.sim!;
    // armed with the aircraft's default loadout before it is trimmed (the trim carries its mass and drag)
    this.arm(ac, c);
    ac.damage.reset();
    ac.massModel.setFuelFraction(ac.data.mass.defaultFuelFraction);
    let hdg = c.heading * DEG;
    // Mouse Aim starts where the nose points: level on the runway, at the trimmed attitude in the air (aimed at the
    // horizon, a slow start — α 7° at 400 km/h — pushed over into a 13 m/s descent)
    let aimEl = 0;
    // where the opponents gather around: the player's start (a runway start: 3 km up over the field)
    let start: { n: number; e: number; alt: number; hdg: number; V: number };
    if (c.start === 'runway') {
      // lined up on the runway centre line, 150 m past the threshold, at rest on the gear, idle, parking brake
      hdg = RUNWAY.heading;
      const n = 150 * Math.cos(hdg),
        e = 150 * Math.sin(hdg);
      trimGround(ac, { north: n, east: e, heading: hdg, fuelFraction: ac.data.mass.defaultFuelFraction, power: 0 });
      start = { n, e, alt: 3000, hdg, V: 220 };
      this.cmd = { ...neutralCommand(), throttle: 0, gearDown: true, brakeL: 1, brakeR: 1 };
      this.parkingBrake = true;
    } else {
      const V = c.speedKmh * KMH;
      // air start 12 km before the airfield, on the runway axis
      const n = -12000 * Math.cos(hdg),
        e = -12000 * Math.sin(hdg);
      const alt = Math.max(c.alt, surfaceHeight(n, e) + 300);
      const tr = trimLevel(ac, { alt, V, heading: hdg, north: n, east: e });
      ac.spawn({ pos: [n, e, -alt], V, heading: hdg, alpha: tr.alpha, beta: tr.beta, power: tr.power, u: tr.u });
      start = { n, e, alt, hdg, V };
      aimEl = tr.alpha;
      this.cmd = { ...neutralCommand(), throttle: tr.lever };
      this.parkingBrake = false;
    }
    this.limiterOn = true;
    this.cmd.alphaLimiter = true;
    this.coachLine.reset();
    this.joy = { x: 0, y: 0 };
    this.gMax = 1;
    this.instructor.reset();
    this.mixer.reset();
    this.aim.reset(hdg, aimEl);
    this.stovlReq = false;
    this.climb = 0;
    this.pitchLatch = false;
    this.wasHover = false;
    sim.resync();
    this.rig!.reset(sim.curr);
    // the opponents start over with the player
    this.battle.clear();
    this.battleView.clear();
    this.combatEffects.clear();
    this.lastCombatSound = 0;
    this.playerEntity = this.battle.add(ac, 0, 'player', null);
    this.battle.scenario = new BattleScenario(c.scenario ?? 'free', c.opponents.seed ?? 1);
    if (c.scenario === 'hmd-training') {
      this.playerEntity.sensors.setRadar(false);
      this.playerEntity.sensors.hmdOn = true;
      const ir = ac.stores.stations.find((s) => s.weapon?.seekerType === 'ir')?.weapon;
      if (ir) this.playerEntity.weapons.select(ir.id);
    }
    if (c.opponents.count > 0) this.battleView.spawnOpponents(this.battle, c.opponents, this.aircraftList, ac.data.id, this.world, start, (b) => this.arm(b));
    this.battleView.sync(this.battle, this.playerEntity);
    this.battle.updateSensors();
  }

  /** Per-physics-step command (instructor runs at the physics rate). */
  private commandFn = (): PilotCommand => {
    const ac = this.ac!;
    const c = this.cmd;
    c.stovl = this.stovlReq;
    c.climb = this.climb;
    if (this.mode === 'mouseAim' && ac.fcs.status.hoverMode) {
      // STOVL hover law: the keys command ground velocity, the mouse turns the jet toward the aim's heading
      c.pitch = this.keyAxes.pitch ?? 0;
      c.roll = this.keyAxes.roll ?? 0;
      const e = Math.atan2(Math.sin(this.aim.yaw - ac.obs.heading), Math.cos(this.aim.yaw - ac.obs.heading));
      c.yaw = this.keyAxes.yaw ?? clamp(1.5 * e, -1, 1);
      c.pitchByInstructor = false;
    } else if (this.mode === 'mouseAim') {
      const o = this.mixer.command(this.keyAxes, ac, this.sim!.dt, this.limiterOn, this.mixed);
      c.pitch = o.pitch;
      c.roll = o.roll;
      c.yaw = o.yaw;
      c.pitchByInstructor = o.pitchByInstructor;
    } else {
      c.pitchByInstructor = false;
      const m = CONTROLS.mouse;
      const shape = (v: number) => {
        const a = Math.max(0, (Math.abs(v) - m.joystickDeadzone) / (1 - m.joystickDeadzone));
        return Math.sign(v) * ((1 - m.joystickExpo) * a + m.joystickExpo * a * a * a);
      };
      // Full Real: held keys take over their axis from the mouse stick
      c.pitch = this.keyAxes.pitch ?? -shape(this.joy.y);
      c.roll = this.keyAxes.roll ?? shape(this.joy.x);
      c.yaw = this.keyAxes.yaw ?? 0;
    }
    c.alphaLimiter = this.limiterOn;
    const brake = this.parkingBrake || this.input.isHeld('brakes') ? 1 : 0;
    c.brakeL = c.brakeR = brake;
    return c;
  };

  private handleInput(dt: number): void {
    const inp = this.input;
    const ac = this.ac;
    if (inp.consume('debugPanel')) this.debug.setVisible(!this.debug.visible);
    if (inp.consume('menu')) this.toggleMenu();
    if (!ac || !this.sim || !this.rig || this.menu.visible) {
      inp.endFrame();
      return;
    }
    if (inp.consume('toggleMode')) {
      this.mode = this.mode === 'mouseAim' ? 'fullReal' : 'mouseAim';
      if (this.mode === 'mouseAim') {
        // continue from where the jet points
        this.sim.interpolated(1, this.interp);
        const f = this.interp.quat.rotate(new Vec3(1, 0, 0));
        this.aim.reset(Math.atan2(f.y, f.x), Math.asin(clamp(-f.z, -1, 1)));
        this.instructor.reset();
        this.mixer.reset();
      }
      this.joy = { x: 0, y: 0 };
    }
    if (inp.consume('cycleView')) this.rig.view = VIEW_MODES[(VIEW_MODES.indexOf(this.rig.view) + 1) % VIEW_MODES.length];
    if (inp.consume('gear')) this.cmd.gearDown = !this.cmd.gearDown;
    if (inp.consume('flaps')) this.cmd.flaps = this.cmd.flaps >= 1 ? 0 : this.cmd.flaps + 0.5;
    if (inp.consume('speedbrake')) this.cmd.speedbrake = this.cmd.speedbrake > 0 ? 0 : 1;
    if (inp.consume('alphaLimiter') && ac.data.fcs.limits.alphaLimiterSwitchable) {
      this.limiterOn = !this.limiterOn;
      this.coachRenew = true;
    }
    if (inp.consume('stovl') && ac.lift) {
      this.coachRenew = true;
      // converting back to conventional while hovering would stop the lift fan: only on the wheels or once flying fast
      const slowAirborne = ac.wow === 0 && ac.obs.V < (ac.data.fcs.stovl?.hoverBlend_ms[1] ?? 0);
      if (this.stovlReq && ac.lift.conv > 0 && slowAirborne) this.stovlRefused = 4;
      else this.stovlReq = !this.stovlReq;
    }
    // STOVL hover law: R/F become the climb input and the lever follows the power the law flies, so it hands back
    // where the engine is
    const hover = ac.fcs.status.hoverMode;
    if (inp.consume('pause')) { this.sim.paused = !this.sim.paused; if (this.sim.paused) this.stopCombatActions(); }
    if (inp.consume('respawn') && this.lastSpawn) this.spawn(this.lastSpawn);
    if (inp.consume('hudUnits')) this.hud.units = this.hud.units === 'metric' ? 'imperial' : 'metric';
    if (inp.consume('mute')) {
      this.audio.muted = !this.audio.muted;
      try {
        localStorage.setItem('flightsim.muted', this.audio.muted ? '1' : '0');
      } catch {
        /* storage unavailable */
      }
    }
    if (inp.isHeld('zoomIn')) this.rig.zoom = Math.max(0.4, this.rig.zoom * (1 - dt));
    if (inp.isHeld('zoomOut')) this.rig.zoom = Math.min(4, this.rig.zoom * (1 + dt));
    const wheel = inp.takeWheel();
    if (wheel) this.rig.zoom = clamp(this.rig.zoom * (1 + 0.1 * wheel), 0.4, 4);
    // throttle
    const th = ac.data.propulsion.throttle;
    const rate = CONTROLS.throttle.ratePerSecond;
    if (hover) {
      this.climb = (inp.isHeld('throttleUp') ? 1 : 0) - (inp.isHeld('throttleDown') ? 1 : 0);
      this.cmd.throttle = Engine.powerToLever(Math.min(ac.engines[ac.lift?.engineIndex ?? 0].power, 50), th.abDetent, th.max);
    } else {
      this.climb = 0;
      if (inp.isHeld('throttleUp')) this.cmd.throttle = Math.min(th.max, this.cmd.throttle + rate * dt);
      if (inp.isHeld('throttleDown')) this.cmd.throttle = Math.max(0, this.cmd.throttle - rate * dt);
    }
    // the parking brake releases when the throttle is advanced past ~70 % or the brake key is pressed
    if (this.parkingBrake && (this.cmd.throttle > 0.7 * th.abDetent || inp.isHeld('brakes'))) this.parkingBrake = false;
    // keyboard axes with ramp
    const ramp = dt / Math.max(CONTROLS.keyboard.rampTime, 1e-3);
    const axis = (cur: number, neg: boolean, pos: boolean) => {
      const tgt = (pos ? 1 : 0) - (neg ? 1 : 0);
      return cur + clamp(tgt - cur, -ramp, ramp);
    };
    this.keyRoll = axis(this.keyRoll, inp.isHeld('rollLeft'), inp.isHeld('rollRight'));
    this.keyYaw = axis(this.keyYaw, inp.isHeld('yawLeft'), inp.isHeld('yawRight'));
    this.keyPitch = axis(this.keyPitch, inp.isHeld('pitchDown'), inp.isHeld('pitchUp'));
    // mouse
    this.aim.freeLook = inp.isHeld('freeLook');
    if (!this.aim.freeLook && (this.aim.lookYaw !== 0 || this.aim.lookPitch !== 0)) {
      // return the free-look offset smoothly
      const k = 1 - Math.exp(-dt / 0.15);
      this.aim.lookYaw -= this.aim.lookYaw * k;
      this.aim.lookPitch -= this.aim.lookPitch * k;
      if (Math.abs(this.aim.lookYaw) < 1e-3 && Math.abs(this.aim.lookPitch) < 1e-3) this.aim.lookYaw = this.aim.lookPitch = 0;
    }
    const [dx, dy] = inp.takeMouse();
    const m = CONTROLS.mouse;
    // held flight keys take over their own stick axis (the ramped key value); the mouse keeps aiming
    const held = (a: Action, b: Action) => inp.isHeld(a) || inp.isHeld(b);
    // leaving the hover law with a pitch key held (W to accelerate out): ignore it until released
    const pitchHeld = held('pitchUp', 'pitchDown');
    if (this.wasHover && !hover && pitchHeld) this.pitchLatch = true;
    if (!pitchHeld) this.pitchLatch = false;
    if (this.wasHover && !hover && this.mode === 'mouseAim') {
      // hand-over to Mouse Aim: aim ahead in a climb-out attitude (the hover law flew the jet level, nose tilted down to
      // accelerate — aiming where the nose pointed flew it into the ground from a low hover; the nose is what Mouse Aim
      // points, and α grows as the lift fan's share fades, so the aim sits a take-off rotation above the horizon)
      this.sim.interpolated(1, this.interp);
      const f = this.interp.quat.rotate(new Vec3(1, 0, 0));
      this.aim.reset(Math.atan2(f.y, f.x), Math.max(Math.asin(clamp(-f.z, -1, 1)), ac.obs.gamma, 0) + 8 * DEG);
      this.instructor.reset();
      this.mixer.reset();
    }
    this.wasHover = hover;
    this.keyAxes.pitch = pitchHeld && !this.pitchLatch ? this.keyPitch : null;
    this.keyAxes.roll = held('rollLeft', 'rollRight') ? this.keyRoll : null;
    this.keyAxes.yaw = held('yawLeft', 'yawRight') ? this.keyYaw : null;
    if (this.mode === 'mouseAim' || this.aim.freeLook) {
      this.aim.applyMouse(dx, dy, m.aimSensitivity, m.invertY);
      if (this.mode === 'mouseAim' && !hover) this.mixer.frame(this.keyAxes, ac, dt);
    } else {
      this.joy.x = clamp(this.joy.x + dx / m.joystickRadiusPx, -1, 1);
      this.joy.y = clamp(this.joy.y + dy / m.joystickRadiusPx, -1, 1);
      const r = Math.hypot(this.joy.x, this.joy.y);
      if (r > 1) {
        this.joy.x /= r;
        this.joy.y /= r;
      }
      if (m.joystickAutoCenter && dx === 0 && dy === 0) {
        const k = 1 - Math.exp(-dt / 0.6);
        this.joy.x -= this.joy.x * k;
        this.joy.y -= this.joy.y * k;
      }
    }
    this.handleCombatInput(dt);
    inp.endFrame();
  }

  private stopCombatActions(): void {
    const p = this.playerEntity;
    if (!p) return;
    p.gun.stop(); p.weapons.cancel(''); p.countermeasures.stop();
  }

  private handleCombatInput(dt: number): void {
    const p = this.playerEntity, rig = this.rig, sim = this.sim, input = this.input;
    if (!p || !rig || !sim) return;
    const sensors = p.sensors;
    pilotLook(sim.curr.quat, this.aim, rig.view, this.mode === 'mouseAim', sensors.lookDirection);
    sensors.viewAvailable = rig.view !== 'flyby';
    if (sim.paused || this.menu.visible || !p.alive) { p.gun.stop(); return; }
    if (input.consume('radar')) sensors.setRadar(!sensors.radarOn);
    if (input.consume('radarMode')) sensors.cycleMode();
    if (input.consume('radarRange')) sensors.cycleRange();
    if (input.consume('radarScan')) sensors.narrow = !sensors.narrow;
    if (input.consume('hmd')) sensors.toggleHmd();
    if (input.consume('sensorSource')) sensors.cycleSource();
    if (input.consume('targetPrevious')) sensors.selectNext(-1);
    if (input.consume('targetNext')) sensors.selectNext(1);
    if (input.consume('lock')) sensors.requestLock();
    if (input.isHeld('radarElevationUp')) sensors.changeElevation(dt * 15 * DEG);
    if (input.isHeld('radarElevationDown')) sensors.changeElevation(-dt * 15 * DEG);
    if (input.consume('radarElevationReset')) sensors.elevation = 0;
    if (input.consume('bays')) {
      const open = !p.ac.stores.bays.some((b) => b.want > 0);
      if (!open) p.weapons.cancel('LAUNCH CANCELLED');
      for (const b of p.ac.stores.bays) p.ac.stores.setBay(b.id, open);
    }
    if (input.consume('weapon')) p.weapons.cycle();
    if (input.consume('seeker')) p.weapons.toggleSeeker();
    if (input.consume('fireMissile')) p.weapons.request(this.battle);
    p.gun.trigger = input.isHeld('fireGun');
    if (input.consume('countermeasureType')) p.countermeasures.cycleMode();
    if (input.consume('countermeasureProgram')) p.countermeasures.cycleProgram();
    if (input.consume('countermeasures')) p.countermeasures.trigger(this.battle);
    else if (input.isHeld('countermeasures') && p.countermeasures.program === 'single') p.countermeasures.release(this.battle);
    if (input.consume('jammer')) p.defense.toggleJammer();
    if (input.consume('towedDecoy')) p.defense.toggleTowed(this.battle);
    if (input.consume('autoDefense')) p.defense.cycleAutomatic();
    if (input.consume('extinguish')) p.ac.damage.extinguish();
  }

  private frame(): void {
    const now = performance.now();
    const dtReal = Math.min((now - this.lastT) / 1000, 0.1);
    this.lastT = now;
    this.frameAt(dtReal);
  }

  /** Testing hook: advance `seconds` of app time in fixed frames (works even when the tab is hidden). */
  debugAdvance(seconds: number, fps = 60): void {
    const n = Math.max(1, Math.round(seconds * fps));
    for (let i = 0; i < n; i++) this.frameAt(1 / fps);
  }

  /**
   * Testing hook: average/p95 cost (ms) of full frames including GPU completion. Each frame ends with a one-pixel
   * readPixels, which has to wait for the GPU (Chrome's gl.finish() does not: it measured ~2 ms for ~8 ms frames).
   */
  benchmark(frames = 120): { avgMs: number; p95Ms: number; maxMs: number } {
    const gl = this.renderer.getContext();
    const px = new Uint8Array(4);
    const t: number[] = [];
    for (let i = 0; i < frames; i++) {
      const t0 = performance.now();
      this.frameAt(1 / 60);
      gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
      t.push(performance.now() - t0);
    }
    t.sort((a, b) => a - b);
    return { avgMs: t.reduce((a, b) => a + b, 0) / t.length, p95Ms: t[Math.floor(t.length * 0.95)], maxMs: t[t.length - 1] };
  }

  private frameAt(dtReal: number): void {
    this.time += dtReal;
    this.trackFps(dtReal);
    this.handleInput(dtReal);
    const ac = this.ac,
      sim = this.sim,
      rig = this.rig,
      visual = this.visual;
    if (ac && sim && rig && visual) {
      const alpha = sim.advance(dtReal, this.commandFn);
      this.stats.physicsMs = sim.lastPhysicsMs;
      const s = sim.interpolated(alpha, this.interp);
      rig.cg.copy(ac.massModel.cg);
      rig.update(dtReal, s, this.aim, this.mode === 'mouseAim');
      this.origin.set(rig.pos.x, rig.pos.y, rig.pos.z);
      rig.applyTo(this.camera);
      visual.update(ac, s, this.origin, dtReal);
      const inCockpit = rig.view === 'cockpit';
      visual.setCockpitView(inCockpit);
      const near = inCockpit ? 0.05 : 0.3;
      if (this.camera.near !== near) {
        this.camera.near = near;
        this.camera.updateProjectionMatrix();
      }
      this.effects?.update(ac, this.camera, this.origin, this.time);
      this.gMax = Math.max(this.gMax, ac.obs.nz);
      // HUD directions
      s.quat.rotate(this.noseDir.set(1, 0, 0), this.noseDir);
      s.quat.rotate(s.vel, this.velDir).normalize();
      s.quat.rotate(s.vel, this.acVelNed);
      // bots: crashed ones leave after a while; models, effects, HUD contacts
      for (const e of [...this.battle.aircraft]) if (e.controller && e.crashedFor > COMBAT.effects.wreck_s) this.battle.remove(e);
      this.battleView.sync(this.battle, this.playerEntity);
      this.battleView.update(alpha, this.origin, this.camera, rig.pos, this.playerEntity, this.time, dtReal);
      this.combatEffects.update(this.battle, alpha, this.origin);
      this.heard.length = 0;
      this.heard.push({ ac, L: { ...this.hearing(s.pos, this.acVelNed, this.noseDir, rig, dtReal) } });
      for (const e of this.battle.aircraft) {
        const bs = e === this.playerEntity ? null : this.battleView.stateOf(e);
        if (!bs) continue;
        bs.quat.rotate(bs.vel, this.botVel);
        bs.quat.rotate(this.botNose.set(1, 0, 0), this.botNose);
        this.heard.push({ ac: e.ac, L: { ...this.hearing(bs.pos, this.botVel, this.botNose, rig, 0) } });
      }
      this.audio.update(this.heard, ac, !sim.paused && !this.menu.visible, this.time);
      const player = this.playerEntity;
      const active = !sim.paused && !this.menu.visible;
      this.audio.rwr(active ? this.playerEntity?.sensors.rwr ?? [] : [], this.time);
      const gunDistances = this.battle.aircraft.filter((e) => e.gun.firing).map((e) => Vec3.sub(e.curr.pos, rig.pos).length());
      this.audio.gunSound(active && gunDistances.length > 0, Math.min(...gunDistances), this.battle.time);
      this.audio.missileTone(active && !!player && player.defense.threats.some((t) => t.source !== 'visual'),
        active && !!player && player.weapons.station?.weapon?.seekerType === 'ir' && player.weapons.currentSolution.ready, this.battle.time);
      for (const event of this.battle.events) {
        if (event.id <= this.lastCombatSound) continue;
        this.lastCombatSound = event.id;
        if (!active || this.battle.time - event.time > 0.5) continue;
        if (event.kind === 'launch' || event.kind === 'detonation') {
          const distance = Math.hypot(event.pos[0] - rig.pos.x, event.pos[1] - rig.pos.y, event.pos[2] - rig.pos.z);
          this.audio.combatEvent(event.kind, distance);
        }
      }
    } else {
      this.audio.update([], null, false, this.time);
      // menu backdrop: slow orbit over the airfield
      const a = this.time * 0.03;
      this.origin.set(-6000 * Math.cos(a), -6000 * Math.sin(a), -1500);
      const f = new Vec3(Math.cos(a), Math.sin(a), 0.12).normalize();
      this.camera.quaternion.setFromRotationMatrix(
        new THREE.Matrix4().lookAt(new THREE.Vector3(0, 0, 0), new THREE.Vector3(f.y, -f.z, -f.x), new THREE.Vector3(0, 1, 0)),
      );
      this.camera.position.set(0, 0, 0);
      this.camera.updateMatrixWorld(true);
    }
    const camAlt = -this.origin.d;
    this.sky.update(this.renderer, this.camera, camAlt, dtReal);
    if (this.skyEnv.update(this.renderer, camAlt, this.sky.shared.uSunDir.value, dtReal)) this.scene.environment = this.skyEnv.texture;
    this.updateLights();
    if (this.terrain.material instanceof THREE.ShaderMaterial) {
      (this.terrain.material.uniforms.uOriginNE.value as THREE.Vector2).set(this.origin.n, this.origin.e);
      updateTerrainDetail(this.terrain.material, this.origin.n, this.origin.e);
    }
    this.terrain.update(this.origin.n, this.origin.e, camAlt, this.origin);
    this.ocean.update(this.time, camAlt, this.origin.n, this.origin.e, this.camera, this.renderer.domElement.height);
    this.runway.update(this.origin.n, this.origin.e, this.origin.d);
    this.clouds.update(dtReal, this.origin.n, this.origin.e, camAlt);
    // the player's aircraft is never hidden by the cloud it flies in (cloud depth is one mean distance per pixel)
    const g = this.ac?.data.geometry;
    const keepClear = this.visual && g ? this.visual.root.position.length() + 0.6 * Math.max(g.length_m, g.span_m) : 0;
    this.clouds.render(this.renderer, this.camera, keepClear);
    this.renderer.render(this.scene, this.camera);
    const info = this.renderer.info.render;
    this.stats.drawCalls = info.calls;
    this.stats.triangles = info.triangles;
    this.stats.terrainChunks = this.terrain.visibleCount;
    if (ac && sim && rig) {
      this.coachLine.update(this.coachText(ac, dtReal), dtReal, this.coachRenew);
      this.coachRenew = false;
      this.hud.draw({
        ac,
        camera: this.camera,
        nose: this.noseDir,
        velocity: this.velDir,
        aim: this.mode === 'mouseAim' ? this.aim.direction(this.aimDir) : null,
        mode: this.mode === 'mouseAim' ? 'MOUSE AIM' : 'FULL REAL',
        view: rig.view,
        fps: this.fps,
        paused: sim.paused,
        limiterOn: this.limiterOn,
        parkingBrake: this.parkingBrake,
        stickX: this.joy.x,
        stickY: this.joy.y,
        showStick: this.mode === 'fullReal',
        gMax: this.gMax,
        message: ac.damage.destroyed ? `AIRCRAFT DESTROYED — ${actionKey('respawn')} to respawn` : ac.crashed ? `CRASHED (${ac.crashReason}) — press ${actionKey('respawn')} to respawn` : '',
        hint: !ac.crashed && !this.input.pointerLocked ? 'click to capture the mouse' : '',
        coach: this.coachLine.text,
        coachAlpha: this.coachLine.alpha,
        contacts: this.battleView.contacts,
        radar: this.radarPicture(),
        rwr: (this.playerEntity?.sensors.rwr ?? []).map((r) => ({ az: r.az, locked: r.locked, name: `${r.level === 'illumination' ? 'ILL ' : r.level === 'jammer' ? 'JAM ' : ''}${r.from.ac.data.id.toUpperCase()}` })),
        combat: this.combatPicture(),
      });
      this.debug.update(ac, this.mode === 'mouseAim' ? this.instructor : null);
    }
  }

  /**
   * Where the camera hears an aircraft from (NED). `dt` > 0 (once per frame, the player's call) also updates the
   * camera's velocity; the other aircraft use it as it is.
   */
  private hearing(acPos: Vec3, acVel: Vec3, nose: Vec3, rig: CameraRig, dt: number): ListenerGeometry {
    const L = this.listener;
    const dx = acPos.x - rig.pos.x,
      dy = acPos.y - rig.pos.y,
      dz = acPos.z - rig.pos.z;
    if (dt > 0) {
      // the camera's own velocity (a jump — a new fly-by spot, a view change — is not a velocity)
      const v = this.camVel.set((rig.pos.x - this.prevCam.x) / dt, (rig.pos.y - this.prevCam.y) / dt, (rig.pos.z - this.prevCam.z) / dt);
      if (v.length() > 2000) v.set(0, 0, 0);
      this.prevCam.copy(rig.pos);
    }
    const c = this.camVel;
    L.rel = [dx, dy, dz];
    L.relVel = [acVel.x - c.x, acVel.y - c.y, acVel.z - c.z];
    const d = Math.hypot(dx, dy, dz);
    const inv = d > 1e-6 ? 1 / d : 0;
    // camera right (three x column) in NED: (N, E, D) = (−z, x, −y)
    const e = this.camera.matrixWorld.elements;
    L.view = rig.view;
    L.dist = d;
    // the exhaust points along −nose: the listener is behind the jet when the jet is ahead of it along its nose
    L.cosAft = d > 1e-6 ? (dx * nose.x + dy * nose.y + dz * nose.z) * inv : 1;
    L.pan = (dx * -e[2] + dy * e[0] + dz * -e[1]) * inv;
    return L;
  }

  /** Compact player weapon, damage feedback and incoming-threat readout. */
  private combatPicture(): CombatPicture | null {
    const p = this.playerEntity;
    if (!p) return null;
    const w = p.weapons;
    const weapon = w.station?.weapon;
    const solution = w.currentSolution;
    const event = [...this.battle.events].reverse().find((e) => ['hit', 'critical', 'severe', 'kill'].includes(e.kind) && (e.source === p.id || e.target === p.id) && this.battle.time - e.time < COMBAT.events.display_s);
    const inFlight = this.battle.missiles.filter((m) => m.owner === p).length;
    const profile = weapon ? missileProfile(weapon) : null;
    const hitTarget = this.battle.aircraft.find((e) => e.id === event?.target);
    const labels = { hit: 'HIT', critical: 'CRITICAL HIT', severe: 'SEVERE DAMAGE', kill: 'TARGET DESTROYED' } as const;
    return {
      name: weapon?.id.toUpperCase() ?? 'NO MISSILES', count: w.count,
      guidance: weapon?.seekerType.toUpperCase() ?? '',
      status: w.pending ? 'OPENING BAY' : w.messageFor > 0 && /AWAY|CANCELLED|TIMEOUT/.test(w.message) ? w.message : solution.reason,
      ready: solution.ready && !w.pending,
      target: solution.target?.ac.data.id.toUpperCase() ?? '',
      flight: inFlight ? this.battle.missiles.filter((m) => m.owner === p).slice(-2).map((m) => {
        const status = m.data.seekerType === 'ir' ? 'AWAY' : m.data.seekerType === 'sarh' ? p.sensors.guidanceSupport(m.target.id)?.kind === 'stt' ? 'ILLUMINATING' : 'SUPPORT LOST' : m.active ? 'ACTIVE' : m.linkReleased ? 'LINK LOST' : m.guidance === 'midcourse' ? 'MIDCOURSE' : 'MEMORY';
        return `${m.data.id.toUpperCase()} ${status}`;
      }).join(' · ') : '',
      incoming: p.defense.threats.length,
      kills: p.kills,
      notice: event ? event.target === p.id ? 'AIRCRAFT HIT' : hitTarget?.team === p.team ? 'FRIENDLY FIRE' : labels[event.kind as keyof typeof labels] : '',
      seekerState: w.seekerState,
      seekerProgress: w.warmup < 1 ? w.warmup : w.lockProgress,
      seekerDir: w.seekerOn ? p.curr.quat.rotate(w.seekerDirection) : null,
      seekerFov: profile?.fov_deg ?? 5,
      range: solution.range, suggestedRange: solution.suggestedRange, marginal: solution.marginal,
      flares: p.countermeasures.flares, chaff: p.countermeasures.chaff,
      cue: solution.cue ?? 'nose',
      offAxis: Math.acos(clamp(p.curr.quat.rotate(new Vec3(1, 0, 0)).dot(p.sensors.lookDirection), -1, 1)) / DEG,
      hmd: !p.sensors.hmdAvailable ? 'none' : p.sensors.hmdOn ? 'on' : 'off',
      hmdDir: p.sensors.hmdOn && p.sensors.hmdAvailable && p.sensors.viewAvailable ? p.sensors.lookDirection : null,
      hmdLimit: Math.min(p.sensors.config.hmdLimit_deg, profile?.gimbal_deg ?? p.sensors.config.hmdLimit_deg),
      hmdWithinLimit: p.curr.quat.rotate(new Vec3(1, 0, 0)).dot(p.sensors.lookDirection) >= Math.cos(Math.min(p.sensors.config.hmdLimit_deg, profile?.gimbal_deg ?? 90) * DEG),
      gunRounds: p.ac.stores.gun?.rounds ?? null, gunFiring: p.gun.firing, gunLead: p.gun.leadValid ? p.gun.leadDirection : null,
      countermeasureMode: p.countermeasures.mode.toUpperCase(), countermeasureProgram: `${p.countermeasures.program.toUpperCase()}${p.countermeasures.periodic ? ' RUNNING' : ''}`,
      defense: `ECM ${p.defense.jammerAvailable ? p.defense.cooling ? 'COOL' : p.defense.jammerActive ? `${Math.round(p.defense.heat * 100)}%` : 'OFF' : 'N/A'} · TOW ${p.defense.towedState} ${p.defense.towedAvailable ? p.defense.towedRemaining : ''} · AUTO ${p.defense.automatic.toUpperCase()}`,
      warningSource: [...new Set(p.defense.threats.map((t) => t.source.toUpperCase()))].join('/'), warnings: p.defense.threats,
      defenseAdvice: p.defense.advice,
      scenario: this.battle.scenario.id === 'free' ? null : { title: this.battle.scenario.definition.name, goal: this.battle.scenario.definition.goal, state: this.battle.scenario.state, progress: this.battle.scenario.progress },
    };
  }

  /** the player's radar for the B-scope: tracks (radar and IRST), the lock, a range scale that fits them */
  private radarPicture(): RadarPicture | null {
    const p = this.playerEntity;
    const r = p?.ac.data.sensors?.radar;
    if (!p || !r) return null;
    const s = p.sensors;
    return {
      name: r.name,
      on: s.radarOn,
      az: r.az_deg * DEG,
      scale: s.rangeScale, mode: s.modeLabel, source: s.source, scanAz: s.scanAz, scanEl: s.scanEl, scanWidth: s.scanWidth, elevation: s.elevation, narrow: s.narrow,
      channels: new Set(this.battle.missiles.filter((m) => m.owner === p && m.data.seekerType === 'arh' && !m.active && !m.linkReleased).map((m) => m.target.id)).size,
      maxChannels: s.config.radar.supportChannels,
      tracks: s.tracks
        .filter((t) => t.radar || t.irst)
        .map((t) => ({ az: t.az, range: t.range, radar: t.radar, irst: t.irst, locked: s.lock === t.target || s.irstLockId === t.targetId, hostile: t.target.team !== p.team, selected: s.selectedId === t.targetId, quality: t.quality, coasting: t.state === 'coasting' })),
    };
  }

  /** a speed in the HUD's units, rounded */
  private speedText(v: number): string {
    return this.hud.units === 'metric' ? `${Math.round((v * 3.6) / 10) * 10} km/h` : `${Math.round((v * 1.94384) / 5) * 5} kt`;
  }

  /** The coaching line: a STOVL phase, else post-stall manoeuvres, else the offer of STOVL mode (all run: timers). */
  private coachText(ac: Aircraft, dt: number): string {
    const stovl = this.stovlCoach(ac, dt);
    const postStall = this.postStallCoach(ac, dt);
    return stovl || postStall || this.stovlOffer(ac);
  }

  /** STOVL (aircraft with a lift system): what to press in each phase. */
  private stovlCoach(ac: Aircraft, dt: number): string {
    const ls = ac.lift;
    const law = ac.data.fcs.stovl;
    if (!ls || !law || ac.crashed) return '';
    this.stovlRefused = Math.max(this.stovlRefused - dt, 0);
    const k = actionKey('stovl');
    if (this.stovlRefused > 0) return `${k}: accelerate past ${this.speedText(law.hoverBlend_ms[1])} before converting back to conventional (the lift fan would stop)`;
    if (ac.fcs.status.hoverMode)
      return `hover: ${actionKey('pitchDown')}/${actionKey('pitchUp')} ${actionKey('rollLeft')}/${actionKey('rollRight')} move · ${actionKey('throttleUp')}/${actionKey('throttleDown')} up / down · mouse or ${actionKey('yawLeft')}/${actionKey('yawRight')} turn · let go = hold · hold ${actionKey('pitchDown')} to fly out`;
    if (ls.conv > 0 && ls.conv < 1) return this.stovlReq ? 'converting to STOVL…' : 'converting to conventional…';
    if (ls.conv >= 1)
      return `STOVL: throttle back (${actionKey('throttleDown')}) — below ${this.speedText(law.hoverBlend_ms[0])} the hover law takes over and stops the jet · ${k}: conventional`;
    return '';
  }

  /** STOVL mode exists: say so while slow enough to convert. */
  private stovlOffer(ac: Aircraft): string {
    const ls = ac.lift;
    if (!ls || !ac.data.fcs.stovl || ac.crashed || ls.conv > 0 || ac.obs.V >= ls.data.convertMaxSpeed_ms) return '';
    return `${actionKey('stovl')}: STOVL mode — vertical take-off and landing (below ${this.speedText(ls.data.convertMaxSpeed_ms)})`;
  }

  /**
   * Post-stall manoeuvres are behind the α-limiter switch and a speed window: say so. With the limiter off, how to
   * fly the Cobra; with it on, after the pilot's own full aft pull has been held against the α or G limit, that the
   * switch exists (switchable aircraft only).
   */
  private postStallCoach(ac: Aircraft, dt: number): string {
    if (!ac.data.fcs.limits.alphaLimiterSwitchable || ac.crashed || ac.wow > 0) return '';
    const below = this.speedText(ac.fcs.postStallEntrySpeed(ac.obs));
    // centred, the stick asks for 1 g again: once slow, that holds the normal α limit (50–60° on some jets)
    if (!this.limiterOn) return `post-stall: full aft stick below ${below} — Cobra · centre the stick to recover, push if the nose stays up`;
    const c = this.cmd,
      st = ac.fcs.status;
    if (!c.pitchByInstructor && c.pitch > 0.9 && (st.alphaLimiting || st.gLimiting)) this.postStallHint = 6;
    this.postStallHint = Math.max(this.postStallHint - dt, 0);
    return this.postStallHint > 0 ? `${actionKey('alphaLimiter')}: AoA limiter off for post-stall manoeuvres (Cobra: full aft stick below ${below})` : '';
  }

  /** three.js lights in the same radiometric units as the sky (BRDF_Lambert divides by π). */
  private updateLights(): void {
    const sh = this.sky.shared;
    // directional light along the sun, its shadow box centred on the aircraft (camera-relative three space)
    const v = this.visual;
    const centre = this.sunCentre.set(0, 0, 0);
    if (v && this.ac) {
      centre.copy(v.root.position);
      const R = 0.6 * Math.max(this.ac.data.geometry.length_m, this.ac.data.geometry.span_m) + 2;
      const cam = this.sun.shadow.camera;
      if (cam.right !== R) {
        cam.left = -R;
        cam.right = R;
        cam.top = R;
        cam.bottom = -R;
        cam.near = 1;
        cam.far = 250;
        cam.updateProjectionMatrix();
      }
    }
    this.sun.target.position.copy(centre);
    this.sun.position.copy(sh.uSunDir.value).multiplyScalar(100).add(centre);
    const E = this.sky.sunIrradiance;
    const m = Math.max(E.x, E.y, E.z, 1e-6);
    this.sun.color.setRGB(E.x / m, E.y / m, E.z / m);
    // the aircraft flies in and out of cloud shadows
    const ac = this.ac;
    const cs = ac && this.sim ? this.clouds.shadowAt(this.sim.curr.pos.x, this.sim.curr.pos.y, -this.sim.curr.pos.z, sh.uSunDir.value) : 1;
    this.sun.intensity = m * cs;
    const au = sh.uAmbientUp.value;
    const ma = Math.max(au.x, au.y, au.z, 1e-6);
    this.hemi.color.setRGB(au.x / ma, au.y / ma, au.z / ma);
    const ah = sh.uAmbientHorizon.value;
    this.hemi.groundColor.setRGB(ah.x * 0.35, ah.y * 0.32, ah.z * 0.25).multiplyScalar(1 / ma);
    // with the sky environment map the aircraft gets its sky light from image-based lighting instead
    this.hemi.intensity = this.scene.environment ? 0 : ma * Math.PI;
  }

  /**
   * Dynamic-resolution fallback: if frames take clearly longer than a 60 Hz refresh for ~2 s, render fewer
   * pixels (down to 0.6× the device ratio); recover in steps once frames are back at the refresh rate.
   * Stalls (hidden tab, > 100 ms) are ignored.
   */
  private adaptResolution(dt: number): void {
    if (dt > 0.1) return;
    this.resTimer += dt;
    if (this.resTimer < 2) return;
    this.resTimer = 0;
    const recent = this.frameTimes.slice(-90);
    const avg = recent.reduce((a, b) => a + b, 0) / Math.max(recent.length, 1);
    let next = this.pixelRatio;
    if (avg > 19) next = Math.max(this.pixelRatio * 0.85, 0.6 * this.basePixelRatio);
    else if (avg < 17.2 && this.pixelRatio < this.basePixelRatio) next = Math.min(this.pixelRatio / 0.85, this.basePixelRatio);
    if (Math.abs(next - this.pixelRatio) > 1e-3) {
      this.pixelRatio = next;
      this.renderer.setPixelRatio(next);
      this.renderer.setSize(window.innerWidth, window.innerHeight);
    }
    this.stats.pixelRatio = this.pixelRatio;
  }

  private trackFps(dt: number): void {
    this.frameTimes.push(dt * 1000);
    if (this.frameTimes.length > 240) this.frameTimes.shift();
    this.adaptResolution(dt);
    const avg = this.frameTimes.reduce((a, b) => a + b, 0) / this.frameTimes.length;
    this.fps = 1000 / Math.max(avg, 1e-3);
    const sorted = [...this.frameTimes].sort((a, b) => a - b);
    this.stats.frameMsAvg = avg;
    this.stats.frameMsP95 = sorted[Math.floor(sorted.length * 0.95)] ?? avg;
  }
}
