/**
 * Application: wires input → control (instructor / mouse joystick) → simulation (fixed 240 Hz) →
 * interpolated visuals, camera rig + floating origin → sky, terrain, ocean, runway → HUD / debug panel.
 */
import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { CockpitShell } from '../render/aircraft/CockpitShell';
import { Aircraft } from '../sim/Aircraft';
import { Engine } from '../sim/propulsion/Engine';
import { Simulation } from '../sim/Simulation';
import { trimGround, trimLevel } from '../sim/trim';
import { neutralCommand, type PilotCommand } from '../sim/control';
import { defaultWorld, type World } from '../sim/World';
import type { AircraftData } from '../sim/data/schema';
import type { RadarMode } from '../sim/data/combatSchema';
import type { WeaponCatalog } from '../sim/data/weaponSchema';
import { newBodyState, type BodyState } from '../sim/body/RigidBody6DOF';
import { Vec3 } from '../sim/math/vec3';
import { Quat } from '../sim/math/quat';
import { DEG, KMH, clamp, smoothstep } from '../sim/units';
import { AIRFIELDS, RUNWAY, airfieldAt } from '../world/runway';
import { groundHeight, surfaceHeight, surfaceType, TERRAIN_MAX_M } from '../world/terrainHeight';
import { InputManager } from '../input/InputManager';
import { CONTROLS, actionKey, withKeys, type Action } from '../input/bindings';
import { CoachLine } from '../ui/CoachLine';
import { AudioEngine } from '../audio/AudioEngine';
import { Battlespace, type AircraftEntity } from '../sim/combat/Battlespace';
import { BattleView } from './BattleView';
import type { CombatPicture } from '../ui/Hud';
import type { RwrPicture, TacTrack, TacticalPicture } from '../ui/TacticalDisplays';
import { AiPilot } from '../control/AiPilot';
import { warnings, type ListenerGeometry } from '../audio/soundModel';
import { AimState, zoomAimScale } from '../control/AimState';
import { FlightNavigation } from '../control/FlightNavigation';
import { COURSES } from '../sim/FlightCourse';
import { CourseGates } from '../render/CourseGates';
import { airStart, courseWeather, recordCourse } from './flightTest';
import type { PanelAction } from '../render/aircraft/FlightInstruments';
import { MouseAimMixer, type KeyAxes, type MixedStick } from '../control/MouseAimMixer';
import { Instructor } from '../control/Instructor';
import { FloatingOrigin } from '../render/FloatingOrigin';
import { ResolutionController } from '../render/ResolutionController';
import { OutputStage, canvasPixelRatio } from '../render/OutputStage';
import { GpuTimer } from '../render/GpuTimer';
import { TEXTURE_QUALITY } from '../render/textureQuality';
import { BloomOutputPass, GlowPass } from '../render/Bloom';
import { displayKey, loadAutoRatio, loadGraphics, saveAutoRatio, saveGraphics, type GraphicsSettings } from '../render/graphicsSettings';
import { Sky } from '../render/sky/Sky';
import { SkyEnvironment } from '../render/sky/SkyEnvironment';
import { CloudField } from '../render/sky/Clouds';
import { TerrainLOD } from '../render/terrain/TerrainLOD';
import { createTerrainMaterial, enhanceAtmosphereObject, updateTerrainDetail } from '../render/terrain/TerrainMaterial';
import { Ocean } from '../render/ocean/Ocean';
import { RunwayMesh } from '../render/runway/RunwayMesh';
import { CameraRig, VIEW_MODES } from '../render/camera/CameraRig';
import { CameraBuffet } from '../render/camera/Buffet';
import { Padlock } from '../render/camera/Padlock';
import { HitFeedback } from '../sim/feedback/HitFeedback';
import { WingmanRadio } from '../control/WingmanRadio';
import { lineOfSight } from '../sim/combat/Sensors';
import { isRadar } from '../sim/combat/GroundCombat';
import type { BombData } from '../sim/data/weaponSchema';
import { aircraftAeroFeedback } from '../sim/feedback/AeroFeedback';
import { MissileCamera } from '../render/camera/MissileCamera';
import { fuelStatus, resolveFuelSelection } from '../sim/FuelStatus';
import { AircraftVisual } from '../render/aircraft/AircraftVisual';
import { AircraftEffects } from '../render/effects/AircraftEffects';
import { CombatEffects } from '../render/weapons/CombatEffects';
import { GroundCombatView } from '../render/weapons/GroundCombatView';
import { GROUND_RANGE, setupGroundMission } from '../sim/combat/GroundMission';
import type { GroundPicture, RefuelPicture } from '../ui/Hud';
import { COMBAT, missileProfile } from '../sim/combat/tuning';
import { pilotLook } from '../control/LookCue';
import { BattleScenario } from '../sim/combat/Scenario';
import { isAirMissionId } from '../sim/combat/AirMission';
import { Hud, type HudFrame } from '../ui/Hud';
import { DebugPanel } from '../ui/DebugPanel';
import { Menu, type SpawnChoice } from '../ui/Menu';
import { StoresPanel } from '../ui/StoresPanel';
import { WingmanPanel, takeWingmanCommand, type WingmanCommand } from '../ui/WingmanPanel';
import { EngagementPanel, selectEngagementContact } from '../ui/EngagementPanel';
import { BattleReplayPanel } from '../ui/BattleReplayPanel';
import { ReplayTelemetry } from '../ui/ReplayTelemetry';
import { GamepadInput } from '../input/Gamepad';
import { updateUserControls, userControls } from '../input/userControls';
import { TankerView } from '../render/aircraft/TankerView';
import { SonicBoomDetector } from '../audio/SonicBoom';
import { PhotoCamera } from '../render/camera/PhotoCamera';
import { preloadPrivateModels, setPrivateModelBase } from '../render/privateModels';
import { Carrier, CarrierTerrain } from '../sim/Carrier';
import { CarrierView } from '../render/CarrierView';
import { ReplayMissiles } from '../render/weapons/ReplayMissiles';
import { CAMPAIGN, Sortie, emptyCareer, loadCareer, saveCareer } from './career';
import { isa } from '../sim/atmosphere';
import { ParachuteView } from '../render/effects/ParachuteView';
import { stallTable } from '../sim/stallWarning';
import { watchDom } from '../i18n';
import { CLOUD_COVER, loadWeather, roomWeather, saveWeather, sunPosition, windSettings, type WeatherSettings } from './weather';
import { SpatialWake, WindField } from '../sim/weather/Wind';
import { WeatherFront } from '../sim/weather/Weather';
import { WeatherEffects } from '../render/weather/WeatherEffects';
import { stallWarningState } from '../sim/stallWarning';
import { teamsOf } from '../net/protocol';
import { scenarioDefinition } from '../sim/combat/Scenario';
import type { ReplayEntity } from '../sim/combat/BattleRecorder';
import { PilotPhysiology } from '../sim/PilotPhysiology';
import { VisionOverlay } from '../ui/VisionOverlay';
import { RunwayLights } from '../render/runway/RunwayLights';
import { AirfieldView } from '../render/airfield/AirfieldView';
import { parkedType } from '../render/airfield/ParkedAircraft';
import { GroundEffects } from '../render/effects/GroundEffects';
import { artilleryCharge } from '../sim/combat/Artillery';
import { LAYOUTS } from '../world/airfieldLayout';
import { ilsReading } from '../world/ils';
import { Online } from './Online';
import { OnlineWorld } from './OnlineWorld';

type Mode = 'mouseAim' | 'fullReal';

/** combat events the HUD's notice line reports */
const SHOWN_EVENTS = new Set(['hit', 'critical', 'severe', 'kill', 'collision']);

export class App {
  readonly renderer: THREE.WebGLRenderer;
  readonly scene = new THREE.Scene();
  readonly camera: THREE.PerspectiveCamera;
  readonly origin = new FloatingOrigin();
  readonly sky = new Sky();
  private readonly weatherEffects = new WeatherEffects(this.sky);
  readonly skyEnv: SkyEnvironment;
  readonly clouds = new CloudField(this.sky);
  readonly terrain: TerrainLOD;
  readonly ocean: Ocean;
  /** every airfield's runway (the home base's first) and its lights */
  readonly runways: RunwayMesh[];
  get runway(): RunwayMesh { return this.runways[0]; }
  readonly world: World;
  private readonly seaTerrain: CarrierTerrain;
  readonly input: InputManager;
  readonly aim = new AimState();
  readonly instructor = new Instructor();
  /** Mouse Aim with the keyboard mixed in (held flight keys take over their axis; the mouse always aims) */
  private readonly mixer = new MouseAimMixer(this.aim, this.instructor);
  readonly nav = new FlightNavigation();
  private flightTest = false;
  private readonly courseGates = new CourseGates();
  private courseRecord: boolean | null = null;
  private navDx = 0;
  private navDy = 0;
  readonly hud: Hud;
  readonly debug: DebugPanel;
  readonly menu: Menu;
  readonly storesPanel: StoresPanel;
  readonly wingmanPanel: WingmanPanel;
  readonly engagementPanel: EngagementPanel;
  readonly replay: BattleReplayPanel;
  readonly padlock = new Padlock();
  readonly hitFeedback = new HitFeedback();
  readonly wingmanRadio = new WingmanRadio();
  private lastHitCall = 0;
  private combatPanelFrame = false;
  private panelInteractionPending = false;
  private lastMissionNotice = 0;
  readonly missileCamera = new MissileCamera();
  readonly cameraBuffet = new CameraBuffet();
  private jettisonConfirmUntil = 0;
  private flightNotice = '';
  private flightNoticeUntil = 0;
  private readonly sun = new THREE.DirectionalLight(0xffffff, 3);
  private readonly hemi = new THREE.HemisphereLight(0xa0c0ff, 0x404030, 0.6);
  private readonly sunCentre = new THREE.Vector3();
  private ambientSun: THREE.DirectionalLight | null = null;
  private shadowUpdated = -Infinity;
  private readonly cascadeCentre = new Vec3();
  private readonly wakes = new Map<string, SpatialWake>();
  private softTarget: THREE.WebGLRenderTarget | null = null;
  private observedGround: ReplayEntity[] = [];
  ac: Aircraft | null = null;
  sim: Simulation | null = null;
  visual: AircraftVisual | null = null;
  effects: AircraftEffects | null = null;
  rig: CameraRig | null = null;
  mode: Mode = userControls().mode ?? 'mouseAim';
  /** gamepads, joysticks, throttles (polled each frame) */
  readonly gamepad = new GamepadInput();
  private readonly parachuteView: ParachuteView;
  private readonly tankerView: TankerView;
  private readonly booms = new SonicBoomDetector();
  /** photo mode: the world paused, a camera to orbit any aircraft or fly anywhere, pictures saved as PNG */
  private readonly photo = new PhotoCamera();
  private photoWasPaused = false;
  private captureNext = false;
  private photoHint: HTMLElement | null = null;
  /** the career record and the sortie being flown (its tally joins the record when the next one starts) */
  private career = loadCareer();
  private sortie: Sortie | null = null;
  private careerEventId = 0;
  /** the 3D replay: playing the flight recorder back through the models, with the photo camera */
  private replay3d: { time: number; speed: number; playing: boolean; wasPaused: boolean } | null = null;
  private replayTelemetry: ReplayTelemetry | null = null;
  private replayMissiles!: ReplayMissiles;
  private carrierView!: CarrierView;
  /** the eject key was pressed once: a second press before this time ejects */
  private ejectConfirmUntil = 0;
  /** the weather chosen in the menu */
  private weather: WeatherSettings = loadWeather();
  private readonly front = new WeatherFront({ ...this.weather, ...CLOUD_COVER[this.weather.clouds] });
  private solarHour = NaN;
  /** the player's tolerance to g (grey-out, black-out, G-LOC) and what it does to the view */
  readonly physiology = new PilotPhysiology();
  private visionOverlay!: VisionOverlay;
  /** runway, threshold, approach and PAPI lights */
  private readonly runwayLights = AIRFIELDS.map((f) => new RunwayLights(f));
  /** each airfield's taxiways, shelters, hangars, tower … (built when first approached) */
  private readonly airfieldViews: AirfieldView[];
  /** the eye's exposure gain over daylight (adaptExposure) */
  private adaptedGain = 0;
  /** the uncontrolled jet's command after the player ejected */
  private ejectCommand: PilotCommand | null = null;
  private lastSpawn: SpawnChoice | null = null;
  private cmd: PilotCommand = neutralCommand();
  private keyRoll = 0;
  private keyYaw = 0;
  private keyPitch = 0;
  /** key axes held in the previous frame (a newly held axis starts from the applied stick) */
  private readonly keysHeld = { pitch: false, roll: false, yaw: false };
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
  /** a new aircraft's model is loading (`start`): the menu, respawn and flight keys wait for it */
  private starting = false;
  /** procedural sound; the listener is the camera */
  readonly audio = new AudioEngine();
  private combatSession = 0;
  /** every aircraft in the world (the player's and the bots'), and the bots on screen */
  readonly battle = new Battlespace();
  /** the multiplayer game (the menu's Online section, the scoreboard, the chat) */
  readonly online: Online;
  /** the host's part of it: the co-op mission, the AI aircraft in team games */
  private readonly onlineWorld: OnlineWorld;
  /** Tab went down at this app time (online: held, the scoreboard; a tap, the situation map) */
  private tabDown: number | null = null;
  private battleView!: BattleView;
  private playerEntity: AircraftEntity | null = null;
  private readonly combatEffects: CombatEffects;
  private readonly groundView: GroundCombatView;
  /** explosions, craters, burning wrecks and the battery's fire */
  private readonly groundEffects: GroundEffects;
  /** how many airfield-building falls the effects have seen */
  private structureEventsSeen = 0;
  private groundGenerationSeen = -1;
  groundMode = false;
  private groundTargetId: number | null = null;
  /** the air-to-ground store type selected in A/G mode (Z cycles), a release waiting for its bay, the pod's laser */
  private groundWeapon: string | null = null;
  private pendingGround: { stationId: string; type: string | undefined; targetId: number | null; until: number } | null = null;
  private laserOn = false;
  /** a bay opened for a release closes again a moment after it (battle time) */
  private bayClose: { bay: string; at: number } | null = null;
  private groundPreviewAt = -Infinity;
  private groundPreviewVersion = -1;
  private groundPreview: { pos: Vec3; time_s: number; steps: number } | null = null;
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
  /** right mouse button: the narrow zoom field of view (War Thunder's zoom toggle) */
  private zoomed = false;
  private gMax = 1;
  private fps = 60;
  private frameTimes: number[] = [];
  private statsFrame = 0;
  /** render pixel ratio: automatic (keeps up with the display's refresh rate) or fixed in the menu */
  readonly graphics: GraphicsSettings = loadGraphics();
  private readonly res: ResolutionController;
  /** the scene at the render resolution, upscaled and sharpened onto the canvas (null with bloom) */
  private readonly output: OutputStage | null;
  /** the GPU's time per frame, which drives the automatic resolution (null where the browser does not measure it) */
  private readonly gpuTimer: GpuTimer | null;
  private readonly gpuTimes: number[] = [];
  /** post-processing (bloom setting) */
  private composer: EffectComposer | null = null;
  private bloomOutput: BloomOutputPass | null = null;
  /** the MSAA setting the bloom target was made with */
  private bloomMsaa = false;
  private display = displayKey();
  private displayTimer = 0;
  private savedRatio = 0;
  private lastT = performance.now();
  private readonly interp = newBodyState();
  private readonly bufSize = new THREE.Vector2();
  /** the ejected pilot as the camera's subject */
  private readonly chuteState = newBodyState();
  private readonly aimDir = new Vec3();
  private readonly noseDir = new Vec3();
  private readonly velDir = new Vec3();
  private time = 0;
  /** the clock of what the world draws (effects, the bots' effects, the sea): it stops while the flight is paused */
  private worldTime = 0;
  /** exposed for automated performance checks */
  readonly stats = { frameMsP95: 0, frameMsAvg: 0, physicsMs: 0, terrainChunks: 0, drawCalls: 0, triangles: 0, pixelRatio: 1 };

  constructor(
    container: HTMLElement,
    private readonly aircraftList: AircraftData[],
    private readonly weapons: WeaponCatalog = {},
    build?: string,
  ) {
    // the scene is drawn into a (multisampled) target and then onto the canvas — the output stage's, or the bloom's
    // HDR one: the canvas itself never needs MSAA
    let renderer = new THREE.WebGLRenderer({ antialias: false, powerPreference: 'high-performance', reversedDepthBuffer: true });
    if (!renderer.capabilities.reversedDepthBuffer) {
      renderer.dispose();
      renderer = new THREE.WebGLRenderer({ antialias: false, powerPreference: 'high-performance', logarithmicDepthBuffer: true });
    }
    this.renderer = renderer;
    TEXTURE_QUALITY.anisotropy = renderer.capabilities.getMaxAnisotropy();
    this.output = this.graphics.bloom ? null : new OutputStage(this.graphics.msaa ? 4 : 0);
    if (this.output) this.output.sharpness = this.graphics.sharpen;
    this.gpuTimer = GpuTimer.create(renderer.getContext() as WebGL2RenderingContext);
    // per-material clipping: the exterior model is cut away inside the cockpit in the cockpit view
    renderer.localClippingEnabled = true;
    // automatic resolution starts where it settled last time on this display, else at ~8 megapixels (4K)
    const [minRatio, maxRatio] = App.ratioLimits();
    const start = loadAutoRatio(this.display) ?? Math.sqrt(8.3e6 / (window.innerWidth * window.innerHeight));
    this.res = new ResolutionController(minRatio, maxRatio, start);
    if (this.graphics.resolution !== 'auto') this.res.setFixed(this.graphics.resolution);
    this.stats.pixelRatio = this.res.ratio;
    this.sizeBuffers();
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    // an 18 % grey card in full sun comes out near mid-grey (0.5 left paint, grass and cloud tops washed out)
    renderer.toneMappingExposure = 0.35;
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
    if (this.graphics.bloom) this.setupBloom();
    this.scene.add(this.sky.background);
    this.skyEnv = new SkyEnvironment(renderer, this.sky);
    this.scene.add(this.sun, this.sun.target, this.hemi);
    this.terrain = new TerrainLOD(createTerrainMaterial(this.sky, this.clouds, import.meta.env.BASE_URL));
    this.scene.add(this.terrain.group);
    this.ocean = new Ocean(this.sky, this.clouds);
    this.scene.add(this.ocean.mesh);
    this.runways = AIRFIELDS.map((f) => new RunwayMesh(this.sky, this.clouds, renderer, f));
    for (const lights of this.runwayLights) this.scene.add(lights.points);
    this.scene.add(this.clouds.mesh, this.weatherEffects.rain, this.courseGates.root);
    for (const r of this.runways) this.scene.add(r.group);
    const parked = (id: string) => { const d = this.aircraftList.find((a) => a.id === id); return d ? parkedType(d, import.meta.env.BASE_URL) : Promise.resolve(null); };
    this.airfieldViews = LAYOUTS.map((l) => new AirfieldView(l, this.sky, this.clouds, renderer.capabilities.getMaxAnisotropy(), parked, this.battle.ground.structures.ruins));
    for (const v of this.airfieldViews) { v.enableAtmosphere(); this.scene.add(v.group); }
    // the land and sea, with a carrier's deck on it when a mission has one
    this.seaTerrain = new CarrierTerrain({ heightAt: (n, e) => groundHeight(n, e, this.battle.ground.structures.ruins), surfaceAt: surfaceType, maxHeight: TERRAIN_MAX_M });
    this.world = defaultWorld(this.seaTerrain);
    this.world.weather = this.front;
    const cloudSettings = this.clouds.uniforms;
    this.world.clouds = { get base_m() { return cloudSettings.uCloudBase.value; }, get thickness_m() { return cloudSettings.uCloudThick.value; },
      get coverage() { return cloudSettings.uCloudCover.value; }, sampleCoverage: (n, e) => this.clouds.coverageAt(n, e, this.cloudClock) };
    this.input = new InputManager(renderer.domElement);
    this.input.onCombatRelease = () => this.stopCombatActions();
    this.hud = new Hud(container);
    this.hud.units = CONTROLS.hud.units === 'imperial' ? 'imperial' : 'metric';
    this.debug = new DebugPanel(this.sky, this.clouds);
    this.menu = new Menu(container, aircraftList, weapons);
    this.menu.onResume = () => this.toggleMenu(false);
    this.storesPanel = new StoresPanel(container);
    this.wingmanPanel = new WingmanPanel(container);
    this.engagementPanel = new EngagementPanel(container);
    this.replay = new BattleReplayPanel(container);
    this.battle.flight.groundObservations = this.battle.recorder.groundObservations = player =>
      player === this.playerEntity && player.alive && !this.menu.visible && this.groundMode ? this.observedGround : [];
    this.menu.onReplay = () => {
      const unlocked = this.battle.scenario.state !== 'running' || !this.playerEntity?.alive;
      const recording = this.battle.recorder.getRecording(unlocked);
      this.replay.setRecording(recording, this.battle.flight);
      if (recording && this.sim) { this.sim.paused = true; this.stopCombatActions(); document.exitPointerLock?.(); this.replay.show(); }
    };
    const panelInteraction = () => { this.panelInteractionPending = true; this.stopCombatActions(); };
    this.wingmanPanel.onInteraction = this.engagementPanel.onInteraction = panelInteraction;
    this.wingmanPanel.onCommand = (command) => { panelInteraction(); this.issueWingmanOrder(command); this.wingmanPanel.hide(); };
    this.engagementPanel.onSelect = (row) => {
      panelInteraction();
      const player = this.playerEntity;
      if (!player || !player.alive || !selectEngagementContact(player.sensors, row)) { this.notifyFlight('CONTACT NO LONGER AVAILABLE'); return; }
      this.groundMode = false;
      this.notifyFlight(`TN${row.id} SELECTED · ${row.source.toUpperCase()}`);
    };
    this.visionOverlay = new VisionOverlay(container, renderer.domElement);
    // the menu and panels in the interface language (the debug panel stays English)
    watchDom(container);
    this.menu.graphics = { settings: this.graphics, info: () => this.graphicsInfo(), apply: (g) => this.setGraphics(g) };
    this.applyWeather(this.weather, false);
    this.menu.weather = { settings: () => this.weather, apply: (w) => this.applyWeather(w, true) };
    this.menu.controls = {
      mode: () => this.mode, setMode: (mode) => this.setControlMode(mode),
      hudUnits: () => this.hud.units, setHudUnits: (units) => { this.hud.units = units; updateUserControls({ hudUnits: units }); },
      rebind: () => {
        this.input.rebuild();
        this.storesPanel.refreshKeys(); this.engagementPanel.refreshKeys(); this.wingmanPanel.refreshKeys();
      }, devices: () => this.gamepad.devices,
    };
    this.menu.refreshGraphics();
    this.battleView = new BattleView(this.scene, this.sky, import.meta.env.BASE_URL);
    // preload the tracked personal-use store models; procedural stand-ins stay until they load
    setPrivateModelBase(import.meta.env.BASE_URL); preloadPrivateModels();
    this.battleView.prepare = (root) => { enhanceAtmosphereObject(root, this.sky, this.clouds); return this.prepareObject(root); };
    this.combatEffects = new CombatEffects(this.scene, this.sky.shared);
    this.groundView = new GroundCombatView(this.scene);
    this.groundEffects = new GroundEffects(this.scene, this.sky.shared, (id) => {
      const w = this.weapons[id];
      return artilleryCharge(id) ?? (w && w.kind === 'bomb' ? w.gameplay.charge_kg ?? 50 : 50);
    }, surfaceHeight);
    this.applyEffectSettings();
    this.parachuteView = new ParachuteView(this.scene);
    this.parachuteView.prepare = (root) => this.prepareObject(root);
    this.tankerView = new TankerView(this.scene);
    this.replayMissiles = new ReplayMissiles(this.scene);
    this.carrierView = new CarrierView(this.scene, this.sky);
    this.tankerView.prepare = (root) => this.prepareObject(root);
    this.menu.onStart = (c) => {
      // fullscreen needs the click's user gesture: before anything is awaited
      this.enterFullscreen();
      const start = this.online.open ? this.startOnline(c) : this.start(c);
      void start.catch((error) => this.menu.showError(error instanceof Error ? error.message : String(error)));
    };
    this.online = new Online(container, this.menu.onlineBody, {
      build,
      battle: this.battle, world: this.world, weapons: this.weapons, aircraft: this.aircraftList,
      weather: () => roomWeather(this.weather),
      roomWeather: (w) => this.applyWeather(w ? { ...w, preset: 'manual', turbulence: Math.round(w.turbulence) as WeatherSettings['turbulence'] } : this.weather, false),
      resetBattle: () => this.leaveFlight(),
      joined: () => this.menu.setOnline('Fly online', this.online.session?.settings),
      nextCoopRound: () => {
        const c = this.lastSpawn, session = this.online.session;
        if (!c || this.starting || !session?.isHost || session.settings.mode !== 'coop' || this.battle.scenario.state === 'running') return;
        void this.startOnline(c, true).catch(error => this.menu.showError(error instanceof Error ? error.message : String(error)));
      },
      ended: (reason) => { this.leaveFlight(); this.menu.setOnline(null); this.menu.openOnline(); if (!this.menu.visible) this.menu.show(); if (reason) this.notifyFlight(reason, 6); },
      notify: (message, seconds) => this.notifyFlight(message, seconds),
    });
    this.onlineWorld = new OnlineWorld({ battle: this.battle, battleView: this.battleView, aircraft: this.aircraftList, world: this.world, weapons: this.weapons });
    // in fullscreen the keyboard is locked: browser shortcuts (⌘W closes the tab, ⌘T, ⌘N…) reach the game; holding Esc
    // leaves fullscreen
    document.addEventListener('fullscreenchange', () => {
      const kb = (navigator as Navigator & { keyboard?: { lock?: () => Promise<void>; unlock?: () => void } }).keyboard;
      if (document.fullscreenElement) void kb?.lock?.().catch(() => { /* not supported: shortcuts stay with the browser */ });
      else kb?.unlock?.();
    });
    // ⌘W and ⌘Q cannot be kept from the browser, and left ⌘ launches a missile while W is the stick: leaving a
    // flight asks first
    window.addEventListener('beforeunload', (e) => { if (this.ac && !this.menu.visible) { e.preventDefault(); e.returnValue = ''; } });
    // the audio context needs a gesture: any press in the page starts it (the menu music with it)
    document.addEventListener('pointerdown', () => { this.audio.resume(); if (this.menu.visible) this.audio.setMusicMood('menu'); }, { capture: true });
    const cockpitButton = (event: MouseEvent) => {
      if (this.input.pointerLocked || this.rig?.view !== 'cockpit' || this.missileCamera.active || this.photo.active || this.replay3d
        || this.menu.visible || this.panelOpen || this.online.chat.typing || !this.playerEntity?.alive) return null;
      const rect = renderer.domElement.getBoundingClientRect();
      return this.visual?.panel?.hitTest(this.camera, event.clientX - rect.left, event.clientY - rect.top, rect.width, rect.height);
    };
    renderer.domElement.addEventListener('mousemove', (event) => {
      if (!this.input.pointerLocked) renderer.domElement.style.cursor = cockpitButton(event) ? 'pointer' : '';
    });
    renderer.domElement.addEventListener('click', (event) => {
      this.audio.resume();
      if (!this.playerEntity || this.menu.visible || this.panelOpen || this.online.chat.typing) return;
      const action = cockpitButton(event);
      if (action) { this.panelAction(action); return; }
      this.enterFullscreen();
      this.input.requestPointerLock();
    });
    this.audio.volume = CONTROLS.audio.volume;
    this.audio.voiceEnabled = CONTROLS.audio.voiceEnabled;
    this.audio.voiceVolume = CONTROLS.audio.voiceVolume;
    this.menu.career = { record: () => this.career, reset: () => { this.career = emptyCareer(); saveCareer(this.career); } };
    window.addEventListener('pagehide', () => this.closeSortie());
    this.menu.audio = {
      info: () => ({ volume: this.audio.volume, voiceEnabled: this.audio.voiceEnabled, voiceVolume: this.audio.voiceVolume, voiceStatus: this.audio.voiceStatus,
        engineVolume: this.audio.engineVolume, effectsVolume: this.audio.effectsVolume, warningVolume: this.audio.warningVolume, musicVolume: this.audio.musicVolume }),
      apply: (settings) => {
        this.audio.volume = settings.volume; this.audio.voiceEnabled = settings.voiceEnabled; this.audio.voiceVolume = settings.voiceVolume;
        Object.assign(this.audio, { engineVolume: settings.engineVolume, effectsVolume: settings.effectsVolume, warningVolume: settings.warningVolume, musicVolume: settings.musicVolume });
        this.audio.applyMix(); this.audio.setMusicMood(this.menu.visible ? 'menu' : 'cruise');
        try { localStorage.setItem('flightsim.audio', JSON.stringify(settings)); } catch { /* session settings remain usable */ }
      },
    };
    try {
      this.audio.muted = localStorage.getItem('flightsim.muted') === '1';
      const settings = JSON.parse(localStorage.getItem('flightsim.audio') ?? 'null') as Record<string, unknown> | null;
      for (const key of ['engineVolume', 'effectsVolume', 'warningVolume', 'musicVolume'] as const) if (settings && typeof settings[key] === 'number') this.audio[key] = clamp(settings[key], 0, 1);
      if (settings && typeof settings.volume === 'number') this.audio.volume = clamp(settings.volume, 0, 1);
      if (settings && typeof settings.voiceEnabled === 'boolean') this.audio.voiceEnabled = settings.voiceEnabled;
      if (settings && typeof settings.voiceVolume === 'number') this.audio.voiceVolume = clamp(settings.voiceVolume, 0, 1);
    } catch {
      /* storage unavailable: not muted */
    }
    this.menu.refreshAudio();
    window.addEventListener('resize', () => this.onResize());
    document.addEventListener('visibilitychange', () => {
      this.audio.setPageHidden(document.hidden);
      if (!document.hidden) { this.lastT = performance.now(); this.gpuTimer?.reset(); this.res.reprobe(); }
    });
    (window as unknown as { app: App }).app = this;
    // the frame's own timestamp (vsync-aligned): intervals read in whole refresh periods, without the jitter of when
    // this callback happened to run
    renderer.setAnimationLoop((t: number) => this.frame(t));
  }

  /** Fullscreen (graphics setting): the document element, from a click's user gesture. */
  private enterFullscreen(): void {
    if (!this.graphics.fullscreen || document.fullscreenElement) return;
    try { void document.documentElement.requestFullscreen?.()?.catch(() => { /* refused: stays windowed */ }); } catch { /* unsupported */ }
  }

  private onResize(): void {
    this.camera.aspect = window.innerWidth / window.innerHeight;
    this.camera.updateProjectionMatrix();
    this.checkDisplay();
    this.sizeBuffers();
    this.menu.refreshGraphics();
  }

  /**
   * render pixel ratio limits: device pixels (at most 2) down to one per CSS pixel — the automatic resolution never
   * draws fewer pixels than the page has (on a Retina display that is already a 2× upscale); a fixed ratio may go lower
   */
  private static ratioLimits(): [number, number] {
    const max = Math.min(window.devicePixelRatio || 1, 2);
    return [Math.min(1, max), max];
  }

  /** the canvas at every device pixel (at most 2 per CSS pixel); the scene's target at the render ratio */
  private sizeBuffers(): void {
    const w = window.innerWidth, h = window.innerHeight;
    this.renderer.setPixelRatio(canvasPixelRatio(w, h, window.devicePixelRatio, this.renderer.capabilities.maxTextureSize));
    this.renderer.setSize(w, h);
    if (this.output) {
      this.output.setSize(Math.floor(w * this.res.ratio), Math.floor(h * this.res.ratio));
    } else {
      this.composer?.setPixelRatio(this.res.ratio);
      this.composer?.setSize(w, h);
    }
  }

  /** the size (device pixels) the scene is drawn at */
  private renderSize(out = new THREE.Vector2()): THREE.Vector2 {
    const target = this.output?.target ?? this.composer?.readBuffer;
    return target ? out.set(target.width, target.height) : this.renderer.getDrawingBufferSize(out);
  }

  /** the window moved to another display (or its scaling changed): new limits, measure the refresh rate again */
  private checkDisplay(): void {
    const key = displayKey();
    if (key === this.display) return;
    this.display = key;
    const [min, max] = App.ratioLimits();
    this.res.setLimits(min, max);
    const saved = this.res.fixed === null ? loadAutoRatio(key) : null;
    if (saved) this.res.ratio = Math.min(Math.max(saved, min), max);
    this.res.reprobe();
    this.gpuTimer?.reset();
    this.applyPixelRatio();
    // the HUD canvas follows the device pixels too (no resize event comes with a move between displays)
    this.hud.resize();
  }

  private applyPixelRatio(): void {
    this.sizeBuffers();
    this.stats.pixelRatio = this.res.ratio;
  }

  /**
   * Bloom (graphics setting): the scene renders linear HDR into a half-float target (4× MSAA when MSAA is on), a
   * glow pass picks out radiance above 9 — about twice a sunlit white surface (≈ 5 here): afterburner cores, the sun
   * disc, explosions, specular glints — and blurs it at half resolution, then the output pass adds the glow and
   * tone-maps (ACES, the renderer's exposure) to sRGB (render/Bloom.ts).
   */
  private setupBloom(): void {
    const size = this.renderer.getDrawingBufferSize(new THREE.Vector2());
    this.bloomMsaa = this.graphics.msaa;
    const target = new THREE.WebGLRenderTarget(size.x, size.y, { type: THREE.HalfFloatType, samples: this.graphics.msaa ? 4 : 0 });
    const composer = new EffectComposer(this.renderer, target);
    composer.setPixelRatio(this.res.ratio);
    composer.setSize(window.innerWidth, window.innerHeight);
    composer.addPass(new RenderPass(this.scene, this.camera));
    const glow = new GlowPass(0.5, 0.4, 9);
    composer.addPass(glow);
    this.bloomOutput = new BloomOutputPass(glow, this.graphics.sharpen);
    composer.addPass(this.bloomOutput);
    this.composer = composer;
    // the cockpit displays are tone-mapped with everything else now: brighter source values come out as before
    CockpitShell.displayGain = 2.6;
  }

  /** Menu: change the graphics settings (MSAA applies on the next page load). */
  setGraphics(g: GraphicsSettings): void {
    const changedCost = g.bloom !== this.graphics.bloom || g.msaa !== this.graphics.msaa || g.softParticles !== this.graphics.softParticles
      || g.shadowCascades !== this.graphics.shadowCascades || g.localLights !== this.graphics.localLights || g.trails !== this.graphics.trails;
    Object.assign(this.graphics, g);
    saveGraphics(this.graphics);
    this.gpuTimer?.reset();
    if (changedCost && g.resolution === 'auto') this.res.reprobe();
    this.applyEffectSettings();
    if (this.bloomOutput) this.bloomOutput.output.sharpness = g.sharpen;
    if (this.output) {
      this.output.sharpness = this.graphics.sharpen;
      // the MSAA of the scene's target changes at once (only the bloom's needs a reload)
      this.output.setSamples(this.graphics.msaa ? 4 : 0);
    }
    if (this.res.setFixed(g.resolution === 'auto' ? null : g.resolution)) this.applyPixelRatio();
  }

  /** Menu: the drawing-buffer size a ratio gives in the current window, and the ratio in use. */
  graphicsInfo(): { ratio: number; max: number; size: (r: number) => string; msaaActive: boolean; bloomActive: boolean } {
    const [, max] = App.ratioLimits();
    const size = (r: number) => `${Math.round(window.innerWidth * r)}×${Math.round(window.innerHeight * r)}`;
    // MSAA is active on the canvas or, with bloom, on its HDR target
    const msaaActive = this.composer ? this.bloomMsaa : (this.output?.target.samples ?? 0) > 0;
    return { ratio: this.res.ratio, max, size, msaaActive, bloomActive: this.composer !== null };
  }

  async start(c: SpawnChoice): Promise<void> {
    this.menu.validateChoice(c);
    this.stopCombatActions();
    this.menu.hide();
    // the Fly button is a user gesture: the browser lets audio start now
    this.audio.resume();
    const data = this.aircraftList.find((a) => a.id === c.id)!;
    this.starting = true;
    try {
      await this.swapAircraft(data);
      // the type's stall-warning α (its own maximum-lift α by Mach), once
      stallTable(data);
    } finally {
      this.starting = false;
    }
    // only now: a respawn during the load would have armed the old jet with the new type's loadout
    this.lastSpawn = { ...c, ...resolveFuelSelection(data.mass, c) };
    this.spawn(this.lastSpawn);
    this.sim!.paused = false;
    this.menu.setResumable(true);
    this.menu.setBusy(false);
    this.input.requestPointerLock();
  }

  /**
   * Online: the player enters the room's game (the first time, or again after a loss) in the aircraft chosen, at the
   * room's air start; the world is the room's and goes on meanwhile — nothing here pauses it or starts it over.
   */
  private async startOnline(c: SpawnChoice, nextRound = false): Promise<void> {
    this.online.check(c, { nextRound });
    if (nextRound) { this.updateSortie(0); this.closeSortie(); }
    this.stopCombatActions();
    this.menu.hide();
    this.audio.resume();
    const data = this.aircraftList.find((a) => a.id === c.id)!;
    this.starting = true;
    try {
      await this.swapAircraft(data, true);
      stallTable(data);
    } finally {
      this.starting = false;
    }
    if (!this.online.open) { this.menu.show(); this.menu.setBusy(false); return; }
    this.lastSpawn = { ...c, ...resolveFuelSelection(data.mass, c) };
    this.spawnOnline(this.lastSpawn);
    this.sim!.locked = true;
    this.sim!.paused = false;
    this.menu.setOnline('Respawn', this.online.session?.settings);
    this.menu.setResumable(true);
    this.menu.setBusy(false);
    this.input.requestPointerLock();
  }

  /** Online: the player's new aircraft at the room's air start; the previous one (if any) leaves the game. */
  private spawnOnline(c: SpawnChoice): void {
    const session = this.online.session!, ac = this.ac!, sim = this.sim!;
    if (this.playerEntity) { session.detachPlayer(); this.battle.remove(this.playerEntity); this.playerEntity = null; }
    this.closeSortie();
    this.resetPlayerState();
    this.groundMode = session.settings.mode === 'pvp-ground' || session.settings.mode === 'coop' && ['cas', 'sead', 'convoy-strike'].includes(session.settings.mission);
    this.arm(ac, c);
    ac.damage.reset();
    const fuelFraction = c.fuelFraction ?? ac.data.mass.defaultFuelFraction;
    ac.massModel.setFuelFraction(fuelFraction);
    const p = this.online.spawnPoint();
    const alt = Math.max(p.alt, surfaceHeight(p.n, p.e) + 300);
    const tr = trimLevel(ac, { alt, V: p.V, heading: p.heading, north: p.n, east: p.e, fuelFraction });
    ac.spawn({ pos: [p.n, p.e, -alt], V: p.V, heading: p.heading, alpha: tr.alpha, beta: tr.beta, power: tr.power, u: tr.u, fuelFraction });
    this.cmd = { ...neutralCommand(), throttle: tr.lever };
    this.parkingBrake = false;
    this.resetControls(p.heading, tr.alpha);
    this.flightTest = false;
    this.visual?.panel?.resetPages(false);
    this.nav.reset(c.airfield, c.bingoFuelFraction);
    ac.systems.malfunctions = false;
    sim.resync();
    this.rig!.reset(sim.curr);
    const e = this.battle.add(ac, session.team, session.name, null, { human: true });
    this.battle.player = this.playerEntity = e;
    e.service.configure({ fuelFraction, loadout: c.loadout, equipment: c.equipment }, this.weapons);
    e.service.configurePolicy({ structures: this.battle.ground.structures, neutral: teamsOf(session.settings.mode) ? 'none' : 'all', degradeFacilities: true });
    e.sensors.setSearchMode(COMBAT.player.radarMode as RadarMode);
    if (COMBAT.player.helmetSight && e.sensors.hmdAvailable) e.sensors.hmdOn = true;
    session.attachPlayer(e, session.name);
    if (session.isHost) this.onlineWorld.ensureGround(session);
    // co-op: the host entering while no mission runs starts the next run of the room's mission
    if (session.isHost && session.settings.mode === 'coop' && (this.battle.scenario.id === 'free' || this.battle.scenario.state !== 'running')) this.onlineWorld.startMission(session, e);
    this.sortie = new Sortie(c.id, session.settings.mode === 'coop' ? session.settings.mission : 'free', null);
    this.online.spawned();
    // what happened before this aircraft entered is not its own
    const latest = this.battle.events.at(-1)?.id ?? 0;
    this.lastCombatSound = this.careerEventId = latest;
    this.hitFeedback.reset(); this.padlock.reset(); this.lastHitCall = 0; this.panelInteractionPending = false;
    this.battleView.sync(this.battle, e);
    this.battle.updateSensors();
  }

  /** The flight is over for this machine (joining or leaving a room): an empty world, the menu over it. */
  private leaveFlight(): void {
    this.tabDown = null;
    this.clearWakes();
    if (document.pointerLockElement) document.exitPointerLock();
    this.stopCombatActions();
    this.closeSortie();
    this.battle.clear();
    this.battleView.clear();
    this.combatEffects.clear(); this.groundView.clear(); this.groundEffects.clear(); this.structureEventsSeen = 0;
    this.booms.clear();
    this.playerEntity = null;
    this.lastCombatSound = this.careerEventId = 0;
    if (this.sim) { this.sim.locked = false; this.sim.paused = true; this.sim.course = null; }
    this.menu.setResumable(false);
    this.menu.setOnline(this.online?.open ? 'Fly online' : null, this.online?.session?.settings);
  }

  /** the chosen type, built completely before it replaces the current one (nothing to do if it is the same type); `online`:
   * the room's world stays (only the player's aircraft is replaced) */
  private async swapAircraft(data: AircraftData, online = false): Promise<void> {
    if (!this.ac || this.ac.data.id !== data.id) {
      // the new aircraft is built completely before it replaces the old one: frames keep running while its model
      // loads (the old aircraft, paused, or the menu backdrop), and they must never mix the two
      const visual = new AircraftVisual(data);
      await visual.load(import.meta.env.BASE_URL, { cockpit: true });
      this.visual?.dispose();
      if (online && this.playerEntity) { this.online.session?.detachPlayer(); this.battle.remove(this.playerEntity); this.playerEntity = null; }
      this.ac = new Aircraft(data, this.world);
      this.sim = new Simulation(this.ac, 240);
      if (!online) {
        this.battle.clear();
        this.battleView.clear();
        this.playerEntity = this.battle.add(this.ac, 0, 'player', null);
      }
      this.sim.battle = this.battle;
      this.visual = visual;
      this.scene.add(this.visual.root);
      enhanceAtmosphereObject(this.visual.root, this.sky, this.clouds);
      const humidity = this.effects?.humidity;
      this.effects?.dispose();
      this.effects = new AircraftEffects(this.ac, this.visual, this.sky, this.scene);
      this.effects.setLocalLightsEnabled(!!this.graphics.localLights);
      if (humidity !== undefined) this.effects.humidity = humidity;
      this.effects.precompile(this.renderer, this.scene, this.camera, this.visual.root);
      this.uploadTextures(this.visual.root);
      this.rig = new CameraRig(data.geometry.length_m, Vec3.from(data.geometry.pilotEye_m));
      this.rig.aimLag = CONTROLS.camera.aimLag;
      this.debug.bind(this.ac, this.sim, this.instructor, this.effects);
    }
  }

  /**
   * Before an object is first drawn: its shader programs compiled (in parallel where the driver can, its hidden effect
   * meshes included) and its textures uploaded — otherwise the frame that first draws it does both and stalls.
   */
  private async prepareObject(root: THREE.Object3D): Promise<void> {
    const shown: THREE.Object3D[] = [];
    root.traverse((o) => {
      if (!o.visible && /^(afterburner|vapour|navLight)/.test(o.name)) {
        o.visible = true;
        shown.push(o);
      }
    });
    try {
      await this.renderer.compileAsync(root, this.camera, this.scene);
    } finally {
      for (const o of shown) o.visible = false;
    }
    this.uploadTextures(root);
  }

  private uploadTextures(root: THREE.Object3D): void {
    const done = new Set<THREE.Texture>();
    root.traverse((o) => {
      const material = (o as THREE.Mesh).material;
      if (!material) return;
      for (const m of Array.isArray(material) ? material : [material])
        for (const v of Object.values(m)) if (v instanceof THREE.Texture && !done.has(v)) { done.add(v); this.renderer.initTexture(v); }
    });
  }

  /** the default loadout (a data problem is reported, the jet then flies clean) */
  private arm(ac: Aircraft, choice?: SpawnChoice): void {
    if (ac.data.stores) ac.loadStores(choice?.loadout, this.weapons, choice?.equipment);
  }

  /** M: the start menu over the paused flight (another aircraft or spawn); M again goes back to the flight. */
  private toggleMenu(open = !this.menu.visible): void {
    const sim = this.sim;
    if (!sim || open === this.menu.visible) return;
    // online the world goes on under the menu (the jet flies on as it was flying)
    const online = this.online.open && sim.locked;
    if (this.menu.visible) {
      // nothing to go back to (in a room before the first aircraft, or after leaving one)
      if (!this.playerEntity) return;
      this.replay.hide();
      this.menu.hide();
      this.input.setContext('flight');
      if (!online) sim.paused = this.pausedBeforeMenu;
      this.input.requestPointerLock();
    } else {
      this.tabDown = null;
      this.input.setContext('menu');
      this.pausedBeforeMenu = sim.paused;
      if (!online) sim.paused = true;
      this.stopCombatActions();
      this.online.chat.close();
      this.storesPanel.hide();
      this.wingmanPanel.hide();
      this.engagementPanel.hide();
      this.padlock.reset();
      if (this.lastSpawn && !this.lastSpawn.flightTest) this.menu.select(this.lastSpawn);
      if (online) this.menu.openOnline();
      this.menu.setDebrief(this.battle.shots.filter((s) => s.owner === this.playerEntity?.id), this.battle.scenario.state !== 'running' || !this.playerEntity?.alive);
      this.menu.setReplayAvailable(this.battle.recorder.getRecording(this.battle.scenario.state !== 'running' || !this.playerEntity?.alive) !== null);
      this.menu.show();
      this.menu.renderCareer();
      document.exitPointerLock?.();
    }
  }

  /** the sortie flown ends: its tally joins the career record */
  private closeSortie(): void {
    if (!this.sortie) return;
    this.sortie.close(this.career); saveCareer(this.career);
    this.sortie = null;
  }

  /** per frame while flying: airborne time, landings, the player's kills, the outcome, a completed mission */
  private updateSortie(dt: number): void {
    const sortie = this.sortie, p = this.playerEntity, ac = this.ac;
    if (!sortie || !p || !ac) return;
    const stopped = !!airfieldAt(p.curr.pos.x, p.curr.pos.y) && ac.wow >= 2 && ac.obs.V < 1;
    sortie.fly(dt, ac.wow === 0 && !ac.crashed && p.alive, stopped);
    for (const e of this.battle.events) {
      if (e.id <= this.careerEventId) continue;
      this.careerEventId = e.id;
      if (e.kind === 'kill' && e.source === p.id && e.target !== null) {
        const ground = this.battle.ground.targets.find(t => t.id === e.target);
        const victim = ground ?? this.battle.aircraft.find(a => a.id === e.target);
        sortie.kill(e.id, !!ground, victim?.team === p.team);
      }
    }
    if (sortie.outcome === 'flying') sortie.outcome = p.ejected ? 'ejected' : ac.ditched ? 'ditched' : ac.crashed || ac.damage.destroyed ? 'lost' : 'flying';
    if (this.battle.scenario.state === 'complete' && !sortie.completed) {
      sortie.complete(this.career, this.battle.time, sortie.rule); saveCareer(this.career);
      if (sortie.campaignStage !== null) {
        const next = CAMPAIGN[sortie.campaignStage + 1];
        this.notifyFlight(next ? `CAMPAIGN STAGE ${sortie.campaignStage + 1} COMPLETE · NEXT: ${next.title.toUpperCase()}` : 'CAMPAIGN COMPLETE · OPERATION NORTHERN SHIELD', 8);
      }
    }
  }

  /** a new aircraft for the player (a spawn, online or not): what the last flight left behind goes */
  private resetPlayerState(): void {
    this.courseRecord = null;
    this.ejectCommand = null; this.ejectConfirmUntil = 0; this.physiology.reset();
    this.input.release();
    this.playerEntity?.service.reset();
    this.missileCamera.reset();
    this.cameraBuffet.reset();
    this.effects?.reset();
    this.storesPanel.hide();
    this.wingmanPanel.hide();
    this.flightNotice = ''; this.flightNoticeUntil = 0;
    this.groundTargetId = null; this.groundPreview = null; this.groundPreviewAt = -Infinity; this.groundPreviewVersion = -1;
    this.groundWeapon = null; this.pendingGround = null; this.bayClose = null; this.laserOn = false;
  }

  /** the controls as a new flight starts them: Mouse Aim on the heading (`aimEl` above the horizon), limiter on, keys centred */
  private resetControls(hdg: number, aimEl: number): void {
    this.limiterOn = true;
    this.cmd.alphaLimiter = true;
    this.coachLine.reset();
    this.zoomed = false;
    this.joy = { x: 0, y: 0 };
    this.gMax = 1;
    this.instructor.reset();
    this.mixer.reset();
    this.aim.reset(hdg, aimEl);
    this.stovlReq = false;
    this.climb = 0;
    this.pitchLatch = false;
    this.wasHover = false;
    this.keyPitch = this.keyRoll = this.keyYaw = 0;
    this.keyAxes.pitch = this.keyAxes.roll = this.keyAxes.yaw = null;
    this.keysHeld.pitch = this.keysHeld.roll = this.keysHeld.yaw = false;
    this.ejectConfirmUntil = 0;
    this.nav.disconnect();
    this.navDx = this.navDy = 0;
  }

  private spawn(c: SpawnChoice): void {
    if (this.online.open) { this.spawnOnline(c); return; }
    const course = c.flightTest?.course;
    this.applyWeather(course ? courseWeather(course) : this.weather, false);
    this.closeSortie();
    this.clearWakes();
    this.sortie = new Sortie(c.id, c.scenario ?? 'free', c.campaignStage ?? null, this.sortieRule(c));
    this.careerEventId = Number.MAX_SAFE_INTEGER; // events of the previous battle are not this sortie's
    this.resetPlayerState();
    this.groundMode = c.scenario === 'ground-training' || c.scenario === 'ground-strike' || c.scenario === 'sead' || c.scenario === 'convoy-strike' || c.scenario === 'cas' || c.scenario === 'airfield-strike';
    // the range missions start over the authored range; SEAD and the convoy from an ordinary air start
    const onRange = c.scenario === 'ground-training' || c.scenario === 'ground-strike';
    const ac = this.ac!,
      sim = this.sim!;
    // armed with the aircraft's default loadout before it is trimmed (the trim carries its mass and drag)
    this.arm(ac, c);
    ac.damage.reset();
    const fuelFraction = c.fuelFraction ?? ac.data.mass.defaultFuelFraction;
    ac.massModel.setFuelFraction(fuelFraction);
    let hdg = c.heading * DEG;
    // Mouse Aim starts where the nose points: level on the runway, at the trimmed attitude in the air (aimed at the
    // horizon, a slow start — α 7° at 400 km/h — pushed over into a 13 m/s descent)
    let aimEl = 0;
    // where the opponents gather around: the player's start (a runway start: 3 km up over the field)
    let start: { n: number; e: number; alt: number; hdg: number; V: number };
    // the carrier qualification: a carrier steaming north 20 km off the coast, the F-35B on its deck
    const carrier = c.scenario === 'carrier-ops' ? new Carrier(-3000, -20000, 0) : null;
    this.seaTerrain.carrier = carrier;
    if (carrier) {
      // 240 m from the bow: the take-off run to the ski-jump
      const spot = carrier.spot(240);
      hdg = spot.heading;
      const r = trimGround(ac, { north: spot.north, east: spot.east, heading: hdg, fuelFraction, power: 0 });
      // moving with the deck
      ac.spawn({ pos: [spot.north, spot.east, -r.alt], V: carrier.speed, heading: hdg, pitch: r.pitch, alpha: r.pitch, gamma: 0, power: 0, gearDown: true, fuelFraction });
      start = { n: spot.north, e: spot.east, alt: 3000, hdg, V: 220 };
      this.cmd = { ...neutralCommand(), throttle: 0, gearDown: true, brakeL: 1, brakeR: 1 };
      this.parkingBrake = true;
    } else if (c.start === 'runway' || c.start === 'cold') {
      // lined up on the chosen airfield's runway centre line, 150 m past the threshold, at rest on the gear, idle,
      // parking brake
      const field = AIRFIELDS.find((f) => f.id === c.airfield) ?? RUNWAY;
      hdg = field.heading;
      const [n, e] = field.point(150);
      trimGround(ac, { north: n, east: e, heading: hdg, fuelFraction, power: 0, cold: c.start === 'cold' });
      start = { n, e, alt: 3000, hdg, V: 220 };
      this.cmd = { ...neutralCommand(), throttle: 0, gearDown: true, brakeL: 1, brakeR: 1 };
      this.parkingBrake = true;
      // cold and dark: engines stopped, canopy open (start them, close it, taxi)
      if (c.start === 'cold') { ac.canopyOpen = true; ac.canopy = 1; }
    } else {
      const V = c.speedKmh * KMH;
      const [n, e] = onRange ? [GROUND_RANGE.approachNorth, GROUND_RANGE.approachEast] : airStart(c, hdg);
      const alt = course ? COURSES[course].start.alt : Math.max(c.alt, surfaceHeight(n, e) + 300);
      const gamma = course ? COURSES[course].start.gamma : 0, gearDown = course === 'dusk';
      const tr = trimLevel(ac, { alt, V, heading: hdg, north: n, east: e, gamma, gearDown, fuelFraction });
      ac.spawn({ pos: [n, e, -alt], V, heading: hdg, gamma, gearDown, alpha: tr.alpha, beta: tr.beta, power: tr.power, u: tr.u, fuelFraction });
      start = { n, e, alt, hdg, V };
      aimEl = tr.alpha + gamma;
      this.cmd = { ...neutralCommand(), throttle: tr.lever, gearDown };
      this.parkingBrake = false;
    }
    this.resetControls(hdg, aimEl);
    this.flightTest = !!c.flightTest;
    this.visual?.panel?.resetPages(this.flightTest);
    this.nav.reset(c.airfield, c.bingoFuelFraction, course ? undefined : c.flightTest);
    sim.resync(course);
    if (course) sim.paused = false;
    this.rig!.reset(sim.curr);
    // the opponents start over with the player
    this.battle.clear();
    this.careerEventId = 0;
    this.battle.carrier = this.seaTerrain.carrier;
    this.padlock.reset(); this.hitFeedback.reset(); this.wingmanRadio.reset(); this.lastHitCall = this.lastMissionNotice = 0; this.panelInteractionPending = false;
    this.wingmanPanel.reset(); this.engagementPanel.reset();
    this.replay.setRecording(null); this.menu.setReplayAvailable(false);
    this.battle.seed = c.opponents.seed ?? 1;
    this.audio.resetCombatAudio(++this.combatSession);
    this.battleView.clear();
    this.booms.clear();
    this.combatEffects.clear();
    this.groundView.clear();
    this.groundEffects.clear();
    this.structureEventsSeen = 0;
    this.lastCombatSound = 0;
    this.playerEntity = this.battle.add(ac, 0, 'player', null, { human: true });
    this.battle.player = this.playerEntity;
    this.playerEntity.service.configure({ fuelFraction, loadout: c.loadout, equipment: c.equipment }, this.weapons);
    this.playerEntity.service.configurePolicy({ structures: this.battle.ground.structures, neutral: 'team-zero', degradeFacilities: true });
    // the player's avionics as config/combat.json `player` sets them: the radar's search mode, the helmet sight on
    const sensors = this.playerEntity.sensors;
    sensors.setSearchMode(COMBAT.player.radarMode as RadarMode);
    if (COMBAT.player.helmetSight && sensors.hmdAvailable) sensors.hmdOn = true;
    this.battle.scenario = new BattleScenario(c.scenario ?? 'free', c.opponents.seed ?? 1);
    setupGroundMission(this.battle, this.world.terrain, c.scenario ?? 'free', { n: start.n, e: start.e, hdg: start.hdg }, this.weapons, this.world);
    this.groundTargetId = this.battle.ground.targets[0]?.id ?? null;
    // the tanker 1.5 km ahead, 60 m up, at the player's speed
    if (c.scenario === 'refuel-training') this.battle.addTanker(0, start.n + 1500 * Math.cos(start.hdg), start.e + 1500 * Math.sin(start.hdg), start.alt + 60, start.hdg, start.V);
    if (c.scenario === 'hmd-training') {
      this.playerEntity.sensors.setRadar(false);
      this.playerEntity.sensors.hmdOn = true;
      const ir = ac.stores.stations.find((s) => s.weapon?.seekerType === 'ir')?.weapon;
      if (ir) this.playerEntity.weapons.select(ir.id);
    }
    if (isAirMissionId(c.scenario ?? 'free')) this.battleView.setupAirMission(this.battle, this.playerEntity, this.aircraftList, this.world, start, (b) => this.arm(b), c.opponents.type, c.opponents.skill);
    else if (c.opponents.count > 0) this.battleView.spawnOpponents(this.battle, c.opponents, this.aircraftList, ac.data.id, this.world, start, (b) => this.arm(b));
    const wingmen = c.scenario === 'datalink-training' ? Math.max(1, c.opponents.wingmen ?? 0) : this.battle.scenario.definition.training ? 0 : (c.opponents.wingmen ?? 0);
    if (wingmen > 0) this.battleView.spawnWingmen(this.battle, wingmen, ac.data, this.world, start, (b) => this.arm(b));
    for (const mate of this.availableWingmen()) (mate.controller as AiPilot).configureRecovery(mate, { fuelFraction: mate.ac.obs.fuelFraction }, this.weapons);
    if ((c.scenario ?? 'free') !== 'free' && c.scenario !== 'awareness-training') for (const e of this.battle.aircraft) this.battle.knownHostiles.add(e.id);
    if (c.scenario === 'datalink-training') {
      sensors.setRadar(false); sensors.source = 'datalink';
      const missile = ac.stores.stations.find((s) => s.weapon?.seekerType === 'arh')?.weapon;
      if (missile) this.playerEntity.weapons.select(missile.id);
      this.playerEntity.weapons.setLaunchMode('datalink');
      for (const mate of this.battle.aircraft.filter((e) => e.team === 0 && e !== this.playerEntity)) {
        mate.sensors.setSearchMode('tws');
        // The instructor supplies observations; it does not defeat the training target for the player.
        const instructor = new AiPilot({ behaviour: 'target', home: [mate.curr.pos.x, mate.curr.pos.y], altitude_m: -mate.curr.pos.z, speed_ms: mate.ac.obs.V, heading: start.hdg });
        instructor.reset(mate.ac.cmd.throttle); mate.controller = instructor;
      }
    }
    this.battleView.sync(this.battle, this.playerEntity);
    this.battle.updateSensors();
  }

  /** Per-physics-step command (instructor runs at the physics rate). */
  private handBack(ac: Aircraft): void {
    this.nav.disconnect();
    this.aim.yaw = ac.obs.heading;
    this.aim.pitch = ac.obs.pitch;
    this.mixer.reset();
    this.instructor.reset({ pitch: this.cmd.pitch, roll: this.cmd.roll, yaw: this.cmd.yaw });
    this.navDx = this.navDy = 0;
    this.notifyFlight(this.nav.status(ac)?.arrived ? 'ARRIVED · MANUAL CONTROL' : 'AUTOPILOT OFF', 2);
  }

  private panelAction(action: PanelAction): void {
    const ac = this.ac;
    if (!ac || !this.playerEntity?.alive || this.ejectCommand || this.physiology.vision.gloc) return;
    if (action === 'page') {
      const panel = this.visual?.panel;
      if (!panel || this.rig?.view !== 'cockpit') { this.notifyFlight('SWITCH TO COCKPIT VIEW FIRST', 2); return; }
      this.notifyFlight(`MFD · ${panel.cyclePage().toUpperCase()}`, 1.5);
    } else if (this.sim?.course) {
      this.notifyFlight('CHALLENGE · FOLLOW THE GATES MANUALLY', 2);
    } else if (action === 'destination') {
      if (this.nav.active) this.handBack(ac);
      const field = this.nav.cycleDestination();
      this.notifyFlight(field ? `NAV · ${field.name}` : 'NAV OFF', 2);
    } else if (this.nav.active) this.handBack(ac);
    else if (this.nav.toggleAutopilot(ac)) {
      this.navDx = this.navDy = this.joy.x = this.joy.y = 0;
      this.notifyFlight('AUTOPILOT ON · MANUAL THROTTLE', 3);
    } else this.notifyFlight('AUTOPILOT UNAVAILABLE · CHECK FLIGHT AND DESTINATION', 3);
  }

  private get practiceAllowed(): boolean {
    return !this.sim?.course && !this.online.open && !this.menu.visible && !this.panelOpen && !this.ejectCommand && !this.physiology.vision.gloc
      && this.sortie?.scenario === 'free' && this.sortie.campaignStage === null && this.sortie.outcome === 'flying' && !this.sortie.landed;
  }

  private retryFlight(ac: Aircraft, sim: Simulation): void {
    if (sim.course) { this.notifyFlight('CHALLENGE · REWIND UNAVAILABLE'); return; }
    const retry = this.practiceAllowed ? sim.retryPractice() : null;
    if (!retry) { this.notifyFlight('REQUIRES 10 S OF CLEAN SOLO FREE FLIGHT'); return; }
    this.input.release();
    this.resetControls(ac.obs.heading, ac.obs.pitch);
    this.cmd = { ...retry.command };
    this.limiterOn = this.cmd.alphaLimiter;
    this.parkingBrake = false;
    this.effects?.reset();
    this.cameraBuffet.reset();
    this.clearWakes();
    this.rig!.reset(sim.curr);
    sim.paused = false;
    this.notifyFlight('RETRY · 10 S BACK · YOU HAVE CONTROL', 3);
  }

  private commandFn = (): PilotCommand => {
    this.front.step(this.sim!.dt);
    const ac = this.ac!;
    if (this.ejectCommand) return this.ejectCommand;
    // unconscious (G-LOC): the hand is off the stick; the throttle stays where it was
    if (this.physiology.vision.gloc) {
      if (this.nav.active) this.handBack(ac);
      return { ...this.cmd, pitch: 0, roll: 0, yaw: 0, pitchByInstructor: false, alphaLimiter: this.limiterOn };
    }
    const c = this.cmd;
    c.stovl = this.stovlReq;
    c.climb = this.climb;
    const navigating = this.nav.active;
    const ap = this.nav.command(ac, this.sim!.dt);
    if (navigating && !ap) this.handBack(ac);
    if (ap) {
      c.pitch = ap.pitch;
      c.roll = ap.roll;
      c.yaw = ap.yaw;
      c.pitchByInstructor = true;
    } else if (this.mode === 'mouseAim' && ac.fcs.status.hoverMode) {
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
    // the brake key, or (as in War Thunder) the throttle-down key held on the wheels with the throttle already at idle
    const idleBrake = ac.wow > 0 && c.throttle <= 0 && this.input.isHeld('throttleDown');
    const brake = this.parkingBrake || this.input.isHeld('brakes') || idleBrake || this.playerEntity?.service.active ? 1 : 0;
    c.brakeL = c.brakeR = brake;
    return c;
  };

  private handleInput(dt: number): void {
    const inp = this.input;
    this.syncInputContext();
    if (this.online.chat.typing) { this.stopCombatActions(); inp.endFrame(); return; }
    this.gamepad.poll(inp);
    const ac = this.ac;
    this.combatPanelFrame = this.panelInteractionPending || this.panelOpen;
    this.panelInteractionPending = false;
    if (this.replay.visible) {
      if (inp.consume('menu')) this.replay.hide();
      inp.endFrame(); return;
    }
    if (this.starting) {
      // keys pressed while the new model loads would act on the old flight (or reopen the menu behind the start)
      inp.endFrame();
      return;
    }
    if (inp.consume('debugPanel')) this.debug.setVisible(!this.debug.visible);
    if (this.replay3d) { this.replayInput(); return; }
    if (this.photo.active) { this.photoInput(); return; }
    if (inp.consume('menu')) {
      if (this.panelOpen) {
        this.wingmanPanel.hide(); this.engagementPanel.hide(); this.storesPanel.hide();
        this.syncInputContext(); inp.endFrame(); return;
      }
      this.toggleMenu();
    }
    if (!ac || !this.sim || !this.rig || this.menu.visible) {
      inp.endFrame();
      return;
    }
    if (inp.consume('toggleMode')) this.setControlMode(this.mode === 'mouseAim' ? 'fullReal' : 'mouseAim');
    if (inp.consume('cycleView')) {
      if (this.missileCamera.active) this.missileCamera.exit();
      else this.rig.view = VIEW_MODES[(VIEW_MODES.indexOf(this.rig.view) + 1) % VIEW_MODES.length];
    }
    if (inp.consume('missileView') && this.playerEntity) {
      if (this.missileCamera.active) this.missileCamera.exit();
      else if (this.missileCamera.enter(this.battle, this.playerEntity)) {
        this.stopCombatActions(); this.storesPanel.hide();
      } else this.notifyFlight('NO OWN MISSILES IN FLIGHT');
    }
    if (inp.consume('nextMissileView') && this.playerEntity) {
      if (this.missileCamera.cycle(this.battle, this.playerEntity)) { this.stopCombatActions(); this.storesPanel.hide(); }
      else this.notifyFlight('NO OWN MISSILES IN FLIGHT');
    }
    if (inp.consume('storesPage')) {
      this.storesPanel.toggle(); this.wingmanPanel.hide(); this.engagementPanel.hide(); this.stopCombatActions();
      if (this.storesPanel.visible) document.exitPointerLock?.();
    }
    if (inp.consume('wingmanMenu')) {
      this.wingmanPanel.toggle(); this.storesPanel.hide(); this.engagementPanel.hide(); this.stopCombatActions();
      if (this.wingmanPanel.visible) document.exitPointerLock?.();
    }
    if (inp.consume('engagementPage')) {
      this.engagementPanel.toggle(); this.storesPanel.hide(); this.wingmanPanel.hide(); this.stopCombatActions();
      if (this.engagementPanel.visible) document.exitPointerLock?.();
    }
    this.syncInputContext();
    this.combatPanelFrame ||= this.panelOpen;
    if (this.wingmanPanel.visible) {
      const direction = Number(inp.consume('panelNext')) - Number(inp.consume('panelPrevious'));
      if (direction) this.wingmanPanel.cycleRecipient(direction);
      if (inp.consume('countermeasureType')) this.wingmanPanel.selectAll();
      const command = takeWingmanCommand((action) => inp.consume(action));
      if (command) { this.issueWingmanOrder(command); this.wingmanPanel.hide(); }
    } else if (this.engagementPanel.visible) {
      const direction = Number(inp.consume('panelNext')) - Number(inp.consume('panelPrevious'));
      if (direction) this.engagementPanel.cycle(direction);
    }
    if (inp.consume('groundMode')) {
      this.groundMode = !this.groundMode;
      this.pendingGround = null;
      this.groundPreviewAt = -Infinity;
      this.stopCombatActions();
      if (this.groundMode && this.playerEntity?.weapons.seekerOn) this.playerEntity.weapons.toggleSeeker();
      this.notifyFlight(this.groundMode ? `${actionKey('dropBomb')} BOMB · ${actionKey('targetNext')} GROUND TARGET` : 'AIR-TO-AIR MODE');
    }
    if (this.online.open && this.sim.locked) {
      // online (War Thunder's keys): Tab held shows the score, a tap still turns the situation map's page
      if (inp.consume('tacticalPage')) this.tabDown = this.time;
      if (this.tabDown !== null && !inp.isHeld('tacticalPage')) {
        if (this.time - this.tabDown < 0.25) { this.storesPanel.hide(); this.wingmanPanel.hide(); this.engagementPanel.hide(); this.hud.cycleTacticalPage(); }
        this.tabDown = null;
      }
    } else if (inp.consume('tacticalPage')) { this.storesPanel.hide(); this.wingmanPanel.hide(); this.engagementPanel.hide(); this.hud.cycleTacticalPage(); }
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
    if (inp.consume('navDestination')) this.panelAction('destination');
    if (inp.consume('navAutopilot')) this.panelAction('autopilot');
    if (inp.consume('cockpitPage')) this.panelAction('page');
    if (inp.consume('flightRetry')) { this.retryFlight(ac, this.sim); inp.endFrame(); return; }
    if (this.sim.locked) {
      // online: the world cannot stop for one player; Enter talks (⇧Enter to everyone), a new aircraft comes from the menu
      if (inp.consume('pause') || inp.consume('photoMode') || inp.consume('replay3d')) this.notifyFlight('NOT AVAILABLE IN AN ONLINE GAME');
      if (inp.consume('respawn') && !this.combatPanelFrame) {
        const team = !inp.pressedWith('respawn', 'Shift');
        inp.release(); this.online.chat.open(team); this.syncInputContext(); inp.endFrame(); return;
      }
    } else {
      if (inp.consume('pause') && !this.sim.course?.finished) { this.sim.paused = !this.sim.paused; if (this.sim.paused) this.stopCombatActions(); }
      if (inp.consume('photoMode')) { this.setPhotoMode(true); inp.endFrame(); return; }
      if (inp.consume('replay3d')) { this.startReplay3d(); inp.endFrame(); return; }
      if (inp.consume('respawn') && this.lastSpawn && !this.combatPanelFrame) this.spawn(this.lastSpawn);
    }
    if (inp.consume('screenshot')) this.captureNext = true;
    if (inp.consume('hudUnits')) { this.hud.units = this.hud.units === 'metric' ? 'imperial' : 'metric'; updateUserControls({ hudUnits: this.hud.units }); }
    if (inp.consume('canopy') && this.playerEntity?.alive) {
      const stopped = ac.wow > 0 && Math.hypot(ac.obs.vn, ac.obs.ve) < 15;
      if (!stopped) this.notifyFlight('CANOPY: STOP ON THE GROUND FIRST');
      else { ac.canopyOpen = !ac.canopyOpen; this.notifyFlight(ac.canopyOpen ? 'CANOPY OPENING' : 'CANOPY CLOSING'); }
    }
    if (inp.consume('engineStart') && this.playerEntity?.alive) this.engineSwitch(ac);
    if (inp.consume('eject') && this.playerEntity?.alive && !this.combatPanelFrame) {
      // a deliberate act: the second press within 2 s fires the seat
      if (this.ejectConfirmUntil > this.time) { this.ejectConfirmUntil = 0; this.ejectPlayer(); }
      else { this.ejectConfirmUntil = this.time + 2; this.notifyFlight(`${actionKey('eject')} AGAIN TO EJECT`, 2); }
    }
    if (inp.consume('mute')) {
      this.audio.muted = !this.audio.muted;
      try {
        localStorage.setItem('flightsim.muted', this.audio.muted ? '1' : '0');
      } catch {
        /* storage unavailable */
      }
    }
    if (inp.consume('zoomToggle')) this.zoomed = !this.zoomed;
    if (inp.isHeld('zoomIn')) this.rig.zoom = Math.max(0.4, this.rig.zoom * (1 - dt));
    if (inp.isHeld('zoomOut')) this.rig.zoom = Math.min(4, this.rig.zoom * (1 + dt));
    const wheel = inp.takeWheel();
    // ×1.1 per ~100 px (a mouse-wheel notch); a trackpad's many small events add up to the same travel
    if (wheel) {
      if (this.wingmanPanel.visible) this.wingmanPanel.scroll(wheel);
      else if (this.engagementPanel.visible) this.engagementPanel.scroll(wheel);
      else if (this.storesPanel.visible) this.storesPanel.scroll(wheel);
      else this.rig.zoom = clamp(this.rig.zoom * Math.exp(0.00095 * wheel), 0.4, 4);
    }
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
      // a throttle lever (gamepad axis) is taken when it moves: its travel spans idle to full afterburner
      if (this.gamepad.axes.throttle !== null) this.cmd.throttle = this.gamepad.axes.throttle * th.max;
    }
    // the parking brake releases when the throttle is advanced past ~70 % or the brake key is pressed
    if (this.parkingBrake && (this.cmd.throttle > 0.7 * th.abDetent || inp.isHeld('brakes'))) this.parkingBrake = false;
    // keyboard axes with ramp
    const ramp = dt / Math.max(CONTROLS.keyboard.rampTime, 1e-3);
    const axis = (cur: number, neg: boolean, pos: boolean) => {
      const tgt = (pos ? 1 : 0) - (neg ? 1 : 0);
      return cur + clamp(tgt - cur, -ramp, ramp);
    };
    // a key taking over its axis ramps from the stick already applied (the mouse's or the instructor's), not from
    // centre: pressing S in a hard Mouse-Aim turn first unloaded the jet by ~1 g for a few tenths of a second
    const left = inp.axisKey('rollLeft'), right = inp.axisKey('rollRight');
    const yawLeft = inp.axisKey('yawLeft'), yawRight = inp.axisKey('yawRight');
    const down = inp.axisKey('pitchDown'), up = inp.axisKey('pitchUp');
    const rollKeys = left || right, yawKeys = yawLeft || yawRight, pitchKeys = down || up;
    if (rollKeys && !this.keysHeld.roll) this.keyRoll = this.cmd.roll;
    if (yawKeys && !this.keysHeld.yaw) this.keyYaw = this.cmd.yaw;
    if (pitchKeys && !this.keysHeld.pitch) this.keyPitch = this.cmd.pitch;
    this.keysHeld.roll = rollKeys;
    this.keysHeld.yaw = yawKeys;
    this.keysHeld.pitch = pitchKeys;
    this.keyRoll = axis(this.keyRoll, left, right);
    this.keyYaw = axis(this.keyYaw, yawLeft, yawRight);
    this.keyPitch = axis(this.keyPitch, down, up);
    // mouse; a gamepad's head axes look around for as long as they are deflected (the head angle follows the stick)
    const pad = this.gamepad.axes, padLook = pad.lookX !== null || pad.lookY !== null;
    this.aim.freeLook = inp.isHeld('freeLook') || padLook;
    if (!this.aim.freeLook && (this.aim.lookYaw !== 0 || this.aim.lookPitch !== 0)) {
      // return the free-look offset smoothly
      const k = 1 - Math.exp(-dt / 0.15);
      this.aim.lookYaw -= this.aim.lookYaw * k;
      this.aim.lookPitch -= this.aim.lookPitch * k;
      if (Math.abs(this.aim.lookYaw) < 1e-3 && Math.abs(this.aim.lookPitch) < 1e-3) this.aim.lookYaw = this.aim.lookPitch = 0;
    }
    if (padLook) { this.aim.lookYaw = (pad.lookX ?? 0) * 150 * DEG; this.aim.lookPitch = clamp((pad.lookY ?? 0) * 80 * DEG, -1.45, 1.45); }
    const [mx, my, lookX, lookY] = inp.takeFlightMouse();
    // Observing a missile keeps the aircraft's existing mouse aim/stick; keys still fly the aircraft.
    const blocked = this.missileCamera.active || this.panelOpen || this.padlock.active;
    let dx = blocked ? 0 : mx, dy = blocked ? 0 : my;
    const m = CONTROLS.mouse;
    if (!blocked && (lookX || lookY)) this.aim.look(lookX, lookY, m.aimSensitivity, m.invertY);
    // leaving the hover law with a pitch key held (W to accelerate out): ignore it until released
    // a deflected gamepad axis takes over its stick axis as a held key does (the keys first)
    const pitchHeld = pitchKeys || pad.pitch !== null;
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
    this.keyAxes.pitch = pitchHeld && !this.pitchLatch ? (pitchKeys ? this.keyPitch : pad.pitch) : null;
    this.keyAxes.roll = rollKeys ? this.keyRoll : pad.roll;
    this.keyAxes.yaw = yawKeys ? this.keyYaw : pad.yaw;
    if (this.nav.active) {
      this.aim.yaw = ac.obs.heading;
      this.aim.pitch = ac.obs.pitch;
      if (!this.aim.freeLook) {
        this.navDx += dx; this.navDy += dy;
        dx = dy = 0;
      }
      const moved = Math.hypot(this.navDx, this.navDy) > 2;
      if (moved || hover || pitchHeld || this.keyAxes.roll !== null || this.keyAxes.yaw !== null) {
        if (moved) { dx = this.navDx; dy = this.navDy; }
        this.handBack(ac);
      }
    }
    if (this.mode === 'mouseAim' || this.aim.freeLook) {
      const scale = m.scaleWithZoom && !this.aim.freeLook && !hover ? zoomAimScale(this.camera.fov, CONTROLS.camera.fov) : 1;
      this.aim.applyMouse(dx, dy, m.aimSensitivity * scale, m.invertY);
      if (this.mode === 'mouseAim' && !hover && !this.nav.active) {
        this.mixer.stabilized = m.stabilized;
        this.mixer.frame(this.keyAxes, ac, dt * (this.sim.locked || this.sim.course ? 1 : this.sim.timeScale));
      }
    } else {
      const sensitivity = (m.fullRealSensitivity ?? 1) / m.joystickRadiusPx;
      this.joy.x = clamp(this.joy.x + dx * sensitivity, -1, 1);
      this.joy.y = clamp(this.joy.y + dy * sensitivity * (m.fullRealInvertY ? -1 : 1), -1, 1);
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
    this.handleCombatInput();
    inp.endFrame();
  }

  /**
   * The eye's adaptation: as the light fades (dusk, night) the exposure rises with the scene's illumination to the
   * power 0.75 (up to ×1500, a moonlit night); to brighter light in ~0.5 s, to darker over ~4 s (as an eye adapts);
   * a sunlit scene keeps the daylight exposure. A change of the time of day starts over from the new light.
   */
  private adaptExposure(dt: number): void {
    const up = this.sky.shared.uAmbientUp.value, sun = this.sky.shared.uSunColor.value;
    const lum = (v: THREE.Vector3) => 0.2126 * v.x + 0.7152 * v.y + 0.0722 * v.z;
    const scene = lum(up) + 0.15 * lum(sun);
    const target = clamp(Math.pow(1.15 / Math.max(scene, 1e-9), 0.75), 1, 1500);
    // adapt in log space (from a dark start at once)
    const k = this.adaptedGain === 0 ? 1 : 1 - Math.exp(-dt / (target < this.adaptedGain ? 0.5 : 4));
    this.adaptedGain = Math.exp(Math.log(this.adaptedGain || target) + (Math.log(target) - Math.log(this.adaptedGain || target)) * k);
    this.renderer.toneMappingExposure = 0.35 * this.adaptedGain;
  }

  /** The weather: the sun for the time of day, the cloud layer, the wind (the aircraft fly in it) and turbulence. */
  private applyWeather(w: WeatherSettings, save: boolean): void {
    if (save) { this.weather = w; saveWeather(w); }
    if (save && this.sim?.course) return;
    this.front.reset({ ...w, ...CLOUD_COVER[w.clouds] });
    this.weatherEffects.reset();
    if (this.solarHour !== this.front.hour) { this.adaptedGain = 0; this.sky.invalidateIrradiance(); }
    this.updateWeatherSky();
    const wind = this.world.wind ??= new WindField();
    wind.settings = windSettings(w);
    if (w.preset === 'storm') wind.registerSource('storm', this.front);
    else wind.removeSource('storm');
    const seaWind = wind.meanAt(10, 10);
    this.ocean.setWind(seaWind.x, seaWind.y);
    // the drifting effects (trails, parachutes) use the wind 1 km up; the cloud field moves with the wind at its base
    const aloft = wind.meanAt(1000, 1000);
    this.world.windNED = [aloft.x, aloft.y, 0];
    const atBase = wind.meanAt(Math.max(w.cloudBase_m - 200, 10), w.cloudBase_m);
    this.clouds.wind.set(atBase.x, atBase.y);
  }

  private updateWeatherSky(): void {
    const f = this.front, u = this.clouds.uniforms;
    if (this.solarHour !== f.hour) {
      this.solarHour = f.hour;
      const sun = sunPosition(f.hour);
      this.sky.sunElevation = sun.elevation; this.sky.sunAzimuth = sun.azimuth;
      const ce = Math.cos(sun.elevation);
      this.world.sunDirection = [ce * Math.cos(sun.azimuth), ce * Math.sin(sun.azimuth), -Math.sin(sun.elevation)];
    }
    u.uCloudCover.value = f.coverage; u.uCloudBase.value = f.base_m; u.uCloudThick.value = f.thickness_m;
  }

  /**
   * The engine start switch: stopped engines with fuel start (on the ground, or an airstart from ~430 km/h with the
   * windmilling engine); running ones are shut down — only on the ground at idle, stopped.
   */
  private engineSwitch(ac: Aircraft): void {
    const fuel = ac.massModel.fuelMass > 0;
    const stopped = ac.engines.map((e, i) => !e.running && Number.isNaN(e.starting) && ac.damage.engineScale(i) > 0);
    if (stopped.some(Boolean)) {
      if (ac.wow === 0 && ac.obs.V < 120) { this.notifyFlight('AIRSTART NEEDS 430 KM/H OR MORE'); return; }
      if (!fuel) { this.notifyFlight('NO FUEL TO START'); return; }
      let n = 0;
      ac.engines.forEach((e, i) => { if (stopped[i] && e.start(fuel)) n++; });
      this.notifyFlight(n ? (ac.wow > 0 ? 'ENGINE START' : 'AIRSTART') : 'ENGINE START UNAVAILABLE');
      return;
    }
    if (ac.wow > 0 && Math.hypot(ac.obs.vn, ac.obs.ve) < 5 && this.cmd.throttle < 0.05) {
      for (const e of ac.engines) e.shutdown();
      this.notifyFlight('ENGINES SHUT DOWN');
    } else this.notifyFlight(ac.wow > 0 ? 'SHUT DOWN AT IDLE, STOPPED' : 'ENGINES RUNNING');
  }

  /** Mouse Aim or Full Real (the key, or the menu): kept as the player's choice for the next session. */
  private setControlMode(mode: Mode): void {
    updateUserControls({ mode });
    if (mode === this.mode) return;
    this.mode = mode;
    if (this.mode === 'mouseAim' && this.sim) {
      // continue from where the jet points
      this.sim.interpolated(1, this.interp);
      const f = this.interp.quat.rotate(new Vec3(1, 0, 0));
      this.aim.reset(Math.atan2(f.y, f.x), Math.asin(clamp(-f.z, -1, 1)));
      this.instructor.reset();
      this.mixer.reset();
    }
    this.joy = { x: 0, y: 0 };
  }

  /** Approach cues with the gear down: ILS deviations for the runway end ahead, the approach-AoA bracket. */
  private landingPicture(): HudFrame['landing'] {
    const ac = this.ac;
    if (!ac || ac.gearPos < 0.5 || ac.wow > 0 || ac.crashed || this.playerEntity?.ejected) return null;
    const s = this.sim!.curr, o = ac.obs;
    const ils = ilsReading(s.pos.x, s.pos.y, o.alt, o.track);
    // the bracket spans the on-speed α ± 1.5°, below the nose in the body's vertical plane: the flight-path marker sits
    // in it when the jet flies at the approach α
    const a = (ac.data.fcs.limits.approachAlpha_deg ?? 12) * DEG;
    const dir = (x: number) => s.quat.rotate(new Vec3(Math.cos(x), 0, Math.sin(x)));
    return { ils: ils && ils.locValid ? ils : null, bracketTop: dir(a - 1.5 * DEG), bracketBottom: dir(a + 1.5 * DEG) };
  }

  private ejectedPicture(): HudFrame['ejected'] {
    const p = this.playerEntity, c = p?.ejected ? this.battle.chutes.find((x) => x.ownerId === p.id) : undefined;
    if (!c) return null;
    return { altitude_m: -c.pos.z - Math.max(this.world.terrain.heightAt(c.pos.x, c.pos.y), 0), descent_ms: c.vel.z, open: c.open > 0, landed: c.landed };
  }

  /** The seat fires: the jet flies on uncontrolled (idle, rolling off) and the camera follows the pilot down. */
  private ejectPlayer(): void {
    const p = this.playerEntity;
    if (!p?.alive) return;
    this.nav.disconnect();
    this.stopCombatActions();
    this.battle.eject(p);
    this.ejectCommand = { ...p.ac.cmd };
    if (this.missileCamera.active) this.missileCamera.exit();
    if (this.rig?.view === 'cockpit') this.rig.view = 'chase';
    this.zoomed = false;
    this.notifyFlight('EJECTED', 4);
  }

  /** Release the selected air-to-ground store at the selected target (an internal one opens its bay first). */
  private releaseGround(p: AircraftEntity, stationId?: string, type = this.groundWeapon ?? undefined, targetId = this.groundTargetId): void {
    const target = this.battle.ground.targets.find((t) => t.id === targetId) ?? null;
    const release = this.battle.ground.release(p, stationId, type, target);
    if (!release.ok && release.reason === 'BAY NOT OPEN') {
      const st = stationId ? p.ac.stores.stations.find((s) => s.id === stationId) ?? null : this.battle.ground.selectedBomb(p, type);
      if (st?.bay) {
        p.ac.stores.setBay(st.bay, true);
        this.pendingGround = { stationId: st.id, type, targetId, until: this.time + 4 };
        this.notifyFlight('OPENING BAY');
        return;
      }
    }
    this.notifyFlight(release.ok ? `${release.bomb!.data.name.toUpperCase()} AWAY` : release.reason);
    this.groundPreviewAt = -Infinity;
  }

  /**
   * Each frame: a release waiting for its bay; the targeting pod's laser on the selected target while one of the
   * player's laser-guided stores is falling (the pod sees it: in range, line of sight, below the jet's upper hemisphere).
   */
  private updateGroundAttack(p: AircraftEntity): void {
    if (this.pendingGround) {
      if (!this.groundMode || this.panelOpen || this.menu.visible || this.missileCamera.active) {
        this.pendingGround = null;
      } else {
        const queued = this.pendingGround;
        const st = p.ac.stores.stations.find((s) => s.id === queued.stationId && s.bomb && (queued.type === undefined || s.bomb.id === queued.type)) ?? null;
        const bay = st?.bay ? p.ac.stores.bays.find((b) => b.id === st.bay) : null;
        if (bay && bay.open >= 0.99) {
          this.pendingGround = null;
          this.releaseGround(p, queued.stationId, queued.type, queued.targetId);
          this.closeBayLater(p, bay.id);
        } else if (this.time > queued.until || !st || !bay) {
          this.pendingGround = null;
          this.notifyFlight('RELEASE CANCELLED');
        }
      }
    }
    if (this.bayClose && this.battle.time >= this.bayClose.at) { p.ac.stores.setBay(this.bayClose.bay, false); this.bayClose = null; }
    const ground = this.battle.ground;
    const target = ground.targets.find((t) => t.id === this.groundTargetId);
    const designating = !!target && !target.destroyed && this.designation(p, target.pos);
    const falling = ground.bombs.some((b) => b.owner === p && b.data.guidance?.type === 'laser');
    this.laserOn = designating && falling;
    if (this.laserOn) ground.lasers.set(p.id, target!.pos.clone()); else ground.lasers.delete(p.id);
  }

  /** The pod can mark this point: fitted, within 40 km, in sight, not above the jet (its turret looks down and around). */
  private designation(p: AircraftEntity, point: Vec3): boolean {
    const tgp = p.ac.data.avionics?.targetingPod;
    if (!(tgp === 'internal' || (tgp === 'pod' && p.ac.stores.upgrades.tgp))) return false;
    const rel = Vec3.sub(point, p.curr.pos), range = rel.length();
    if (range > 40000 || !lineOfSight(p.ac, p.curr.pos, point)) return false;
    const body = p.curr.quat.rotateInverse(rel.scale(1 / Math.max(range, 1)));
    return body.z > -Math.sin(10 * DEG);
  }

  private closeBayLater(_p: AircraftEntity, bay: string): void { this.bayClose = { bay, at: this.battle.time + 2.5 }; }

  private stopCombatActions(): void {
    this.observedGround = [];
    this.pendingGround = null;
    this.jettisonConfirmUntil = 0;
    const p = this.playerEntity;
    if (!p) return;
    p.gun.stop(); p.weapons.cancel(''); p.countermeasures.stop();
  }

  private notifyFlight(message: string, seconds = 4): void {
    this.flightNotice = message; this.flightNoticeUntil = this.time + seconds;
  }

  private get panelOpen(): boolean {
    return this.wingmanPanel.visible || this.engagementPanel.visible || this.storesPanel.visible || this.replay.visible;
  }

  private syncInputContext(): void {
    this.input.setContext(this.online.chat.typing ? 'chat' : this.replay.visible ? 'panel' : this.menu.visible || this.starting || !this.playerEntity ? 'menu' : this.panelOpen ? 'panel' : 'flight');
  }

  private sortieRule(c: SpawnChoice): 'standard' | 'assisted' {
    const def = scenarioDefinition(c.scenario ?? 'free'), opp = c.opponents;
    if (def.id === 'free') return 'standard';
    const expectedWingmen = def.id === 'datalink-training' || def.id === 'wingman-combat' || isAirMissionId(def.id) ? 1 : 0;
    const assisted = def.id === 'custom' || c.start !== 'air' || c.alt !== def.altitude || opp.count !== def.count
      || (opp.distance_m ?? def.distance) !== def.distance || (opp.bearing_deg ?? def.bearing) !== def.bearing
      || (opp.aspect ?? def.aspect) !== def.aspect || (opp.wingmen ?? 0) !== expectedWingmen
      || opp.type !== (def.id === 'defense-training' ? 'f16c' : 'su27') || (opp.skill ?? 'regular') !== 'regular'
      || opp.behaviour !== (def.training && def.id !== 'defense-training' ? 'target' : 'combat');
    return assisted ? 'assisted' : 'standard';
  }

  private clearWakes(): void {
    for (const id of this.wakes.keys()) this.world.wind?.removeSource(id);
    this.wakes.clear();
  }

  private updateWakes(): void {
    const wind = this.world.wind;
    if (!wind || !(this.battle.carrier || this.battle.tankers.length || this.wakes.size)) return;
    const active = new Set<string>();
    const update = (id: string, n: number, e: number, d: number, heading: number, width: number, length: number, downwash: number) => {
      active.add(id);
      let wake = this.wakes.get(id);
      if (!wake) {
        wake = new SpatialWake({ origin: new Vec3(), heading, width, length, downwash, turbulence: 0.6 });
        this.wakes.set(id, wake); wind.registerSource(id, wake);
      }
      wake.settings.origin.set(n, e, d); wake.settings.heading = heading;
    };
    for (const t of this.battle.tankers) update(`tanker:${t.id}`, t.pos.x, t.pos.y, t.pos.z, t.heading, 20, 200, 1.6);
    const ship = this.battle.carrier;
    if (ship) Carrier.ISLANDS.forEach((island, index) => {
      const [n, e] = ship.toWorld(island.x0, (island.y0 + island.y1) / 2);
      update(`island:${index}`, n, e, -(Carrier.DECK + island.h / 2), ship.heading, 12, 75, 0.8);
    });
    for (const id of this.wakes.keys()) if (!active.has(id)) { wind.removeSource(id); this.wakes.delete(id); }
  }

  private deckDrift(ac: Aircraft) {
    const ship = this.battle.carrier;
    if (!ship || !ac.lift || !this.sim) return null;
    const pos = this.sim.curr.pos, [x, y] = ship.toShip(pos.x, pos.y);
    if (Math.hypot(x, y) > 500 || -pos.z - Carrier.DECK > 300) return null;
    const c = Math.cos(ship.heading), s = Math.sin(ship.heading);
    return { height_m: -pos.z - Carrier.DECK - (ship.onDeck(pos.x, pos.y) ? Carrier.rise(x) : 0),
      forward_ms: ac.obs.vn * c + ac.obs.ve * s - ship.speed, right_ms: ac.obs.ve * c - ac.obs.vn * s };
  }

  private applyEffectSettings(): void {
    const lights = !!this.graphics.localLights;
    this.effects?.setLocalLightsEnabled(lights);
    this.combatEffects.setLocalLightsEnabled(lights); this.groundEffects.setLocalLightsEnabled(lights);
    if (this.graphics.shadowCascades && !this.ambientSun) {
      const light = new THREE.DirectionalLight();
      light.castShadow = true;
      light.shadow.mapSize.set(1024, 1024);
      Object.assign(light.shadow.camera, { left: -250, right: 250, top: 250, bottom: -250, near: 1, far: 1100 });
      light.shadow.camera.updateProjectionMatrix(); light.shadow.autoUpdate = false;
      light.shadow.bias = this.sun.shadow.bias;
      this.ambientSun = light; this.shadowUpdated = -Infinity;
      this.scene.add(light, light.target);
    } else if (!this.graphics.shadowCascades && this.ambientSun) {
      this.scene.remove(this.ambientSun, this.ambientSun.target);
      this.ambientSun.dispose(); this.ambientSun = null;
    }
    if (!this.graphics.softParticles || this.graphics.msaa) {
      this.softTarget?.dispose(); this.softTarget = null;
      this.groundEffects.setSoftDepthSource(null, this.camera);
    }
  }

  private updateCascade(irradiance: number): void {
    const light = this.ambientSun;
    if (!light) return;
    const n = this.origin.n, e = this.origin.e;
    if (this.time - this.shadowUpdated >= 0.25 || Math.hypot(n - this.cascadeCentre.x, e - this.cascadeCentre.y) > 100) {
      this.cascadeCentre.set(n, e, -surfaceHeight(n, e)); this.shadowUpdated = this.time;
      light.shadow.needsUpdate = true;
    }
    this.origin.place(this.cascadeCentre.x, this.cascadeCentre.y, this.cascadeCentre.z, light.target.position);
    light.position.copy(this.sky.shared.uSunDir.value).multiplyScalar(530).add(light.target.position);
    light.color.copy(this.sun.color);
    light.intensity = irradiance * 0.25; this.sun.intensity -= light.intensity;
    light.updateMatrixWorld(); light.target.updateMatrixWorld(); light.shadow.updateMatrices(light);
  }

  private renderSoftDepth(): void {
    const target = this.output?.target ?? this.composer?.readBuffer;
    this.groundEffects.setSoftDepthSource(null, this.camera);
    if (!this.graphics.softParticles || !target || target.samples > 0 || !this.groundEffects.hasSoftParticles) return;
    const depth = this.softTarget ??= new THREE.WebGLRenderTarget(target.width, target.height, {
      depthTexture: new THREE.DepthTexture(target.width, target.height, THREE.UnsignedIntType),
    });
    depth.setSize(target.width, target.height);
    const hidden = new Set<THREE.Material>(), renderer = this.renderer;
    const previous = renderer.getRenderTarget(), autoShadow = renderer.shadowMap.autoUpdate, needsShadow = renderer.shadowMap.needsUpdate;
    try {
      this.scene.traverseVisible(object => {
        const material = (object as THREE.Mesh).material;
        if (!material) return;
        for (const m of Array.isArray(material) ? material : [material]) {
          if (m.visible && (m.transparent || !m.depthWrite || (m as THREE.MeshPhysicalMaterial).transmission > 0)) { hidden.add(m); m.visible = false; }
        }
      });
      renderer.shadowMap.autoUpdate = renderer.shadowMap.needsUpdate = false;
      renderer.setRenderTarget(depth); renderer.clear(); renderer.render(this.scene, this.camera);
      this.groundEffects.setSoftDepthSource(depth, this.camera);
    } finally {
      for (const material of hidden) material.visible = true;
      renderer.shadowMap.autoUpdate = autoShadow; renderer.shadowMap.needsUpdate = needsShadow;
      renderer.setRenderTarget(previous);
    }
  }

  private handleCombatInput(): void {
    const p = this.playerEntity, rig = this.rig, sim = this.sim, input = this.input;
    if (!p || !rig || !sim) return;
    const sensors = p.sensors;
    pilotLook(sim.curr.quat, this.aim, rig.view, this.mode === 'mouseAim', sensors.lookDirection);
    if (input.isHeld('padlock') && this.padlock.active && !this.missileCamera.active && rig.view !== 'flyby') sensors.lookDirection.copy(this.padlock.direction);
    sensors.viewAvailable = rig.view !== 'flyby' && !this.missileCamera.active;
    if (!this.menu.visible && p.alive && input.consume('groundService')) {
      if (p.service.active) p.service.cancel();
      else if (p.service.request()) this.parkingBrake = true;
      this.notifyFlight(p.service.message);
    }
    if (sim.paused || this.menu.visible || !p.alive || this.physiology.vision.gloc) { p.gun.stop(); return; }
    this.updateGroundAttack(p);
    if (input.consume('dropBomb')) {
      if (p.service.active) { p.service.cancel('SERVICE CANCELLED — WEAPON REQUEST'); this.notifyFlight(p.service.message); }
      else if (this.combatPanelFrame) this.notifyFlight('CLOSE THE COMMAND OR CONTACT PANEL BEFORE FIRING');
      else if (!this.groundMode) this.notifyFlight(`${actionKey('groundMode')} SELECT A/G MODE TO RELEASE BOMBS`);
      else if (this.missileCamera.active) this.notifyFlight(`${actionKey('missileView')} RETURN TO AIRCRAFT BEFORE RELEASE`);
      else {
        this.releaseGround(p);
      }
    }
    if (input.consume('jettison')) {
      const external = p.ac.stores.jettisonableExternalStores();
      if (this.jettisonConfirmUntil > this.time) {
        this.jettisonConfirmUntil = 0;
        this.notifyFlight(p.weapons.jettisonExternal().message);
      } else if (external.length) {
        this.jettisonConfirmUntil = this.time + 3;
        const kinds = new Set(external.map(item => item.kind === 'tank' ? 'DROP TANKS' : item.kind === 'bomb' ? 'BOMBS' : 'MISSILES'));
        this.notifyFlight(`${actionKey('jettison')} AGAIN WITHIN 3s: DROP ${[...kinds].join(' / ')}`, 3);
      } else this.notifyFlight('NO EXTERNAL STORES TO JETTISON');
    }
    if (input.consume('radar')) sensors.setRadar(!sensors.radarOn);
    if (input.consume('radarMode')) sensors.cycleMode();
    if (input.consume('radarAcm')) sensors.toggleAcm();
    if (input.consume('radarRange')) sensors.cycleRange();
    if (input.consume('radarScan')) sensors.narrow = !sensors.narrow;
    if (input.consume('radarBars')) sensors.cycleBars();
    if (input.consume('hmd')) sensors.toggleHmd();
    if (input.consume('sensorSource')) sensors.cycleSource();
    if (input.consume('targetPrevious')) { if (this.groundMode) this.selectGroundTarget(-1); else sensors.selectNext(-1); }
    if (input.consume('targetNext')) { if (this.groundMode) this.selectGroundTarget(1); else sensors.selectNext(1); }
    if (input.consume('lock')) sensors.requestLock();
    // the radar cue (scan centre): a step per key-down and per auto-repeat (⌘W/S elevation, ⌘A/D azimuth); moving it
    // by hand stops the follow, Home recentres it and the follow resumes
    const up = input.takeRepeats('radarElevationUp') - input.takeRepeats('radarElevationDown');
    const right = input.takeRepeats('radarAzimuthRight') - input.takeRepeats('radarAzimuthLeft');
    if (up || right) sensors.slewCue(right * 2 * DEG, up * 1.5 * DEG);
    if (input.consume('radarElevationReset')) sensors.centerCue();
    if (input.consume('bays')) {
      const open = !p.ac.stores.bays.some((b) => b.want > 0);
      if (!open) p.weapons.cancel('LAUNCH CANCELLED');
      for (const b of p.ac.stores.bays) p.ac.stores.setBay(b.id, open);
    }
    if (input.consume('weapon')) {
      if (this.groundMode) {
        const types = [...new Set(p.ac.stores.stations.flatMap((s) => (s.bomb ? [s.bomb.id] : [])))];
        this.groundWeapon = types.length ? types[(types.indexOf(this.groundWeapon ?? '') + 1) % types.length] : null;
        this.groundPreviewAt = -Infinity;
        const st = this.battle.ground.selectedBomb(p, this.groundWeapon ?? undefined);
        this.notifyFlight(st?.bomb ? st.bomb.name.toUpperCase() : 'NO AIR-TO-GROUND STORES');
      } else p.weapons.cycle();
    }
    if (input.consume('launchMode')) p.weapons.cycleLaunchMode();
    if (input.consume('seeker') && !this.groundMode) p.weapons.toggleSeeker();
    if (input.consume('fireMissile') && !this.missileCamera.active && !this.combatPanelFrame) {
      if (p.service.active) { p.service.cancel('SERVICE CANCELLED — WEAPON REQUEST'); this.notifyFlight(p.service.message); }
      else if (this.groundMode) this.notifyFlight(`${actionKey('dropBomb')} BOMB · ${actionKey('groundMode')} AIR-TO-AIR MODE`);
      else p.weapons.request(this.battle);
    }
    p.gun.trigger = input.isHeld('fireGun') && !this.missileCamera.active && !this.combatPanelFrame;
    if (input.consume('countermeasureType')) p.countermeasures.cycleMode();
    if (input.consume('countermeasureProgram')) p.countermeasures.cycleProgram();
    if (input.consume('periodicCountermeasures')) p.countermeasures.togglePeriodic();
    if (input.consume('countermeasures')) p.countermeasures.trigger(this.battle);
    else if (input.isHeld('countermeasures') && p.countermeasures.program === 'single') p.countermeasures.release(this.battle);
    if (input.consume('jammer')) p.defense.toggleJammer();
    if (input.consume('towedDecoy')) p.defense.toggleTowed(this.battle);
    if (input.consume('autoDefense')) p.defense.toggleAutomatic();
    if (input.consume('extinguish')) {
      const damage = p.ac.damage;
      this.notifyFlight(`${damage.extinguish() ? 'EXTINGUISHER DISCHARGED' : 'NO DISCHARGE'} · ${damage.extinguishers} BOTTLES REMAINING`);
    }
  }

  private frame(now = performance.now()): void {
    // measuring the display's refresh period: nothing is drawn (or simulated) for these ~0.25 s
    if (this.res.probing) {
      this.res.probe(now - this.lastT);
      this.lastT = now;
      return;
    }
    // (a frame timestamp can precede a performance.now() read just before it: never negative)
    const rawForegroundMs = Math.max(now - this.lastT, 0);
    const dtReal = Math.min(rawForegroundMs / 1000, 0.1);
    this.lastT = now;
    this.frameAt(dtReal, rawForegroundMs);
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

  private frameAt(dtReal: number, rawForegroundMs = dtReal * 1000): void {
    if (this.menu.inspecting) return;
    this.time += dtReal;
    if (!this.sim?.paused) this.worldTime += dtReal;
    this.trackFps(dtReal);
    if (!document.hidden) this.adaptResolution(rawForegroundMs);
    this.handleInput(dtReal);
    this.onlineFrame();
    const ac = this.ac,
      sim = this.sim,
      rig = this.rig,
      visual = this.visual;
    if (ac && sim && rig && visual) {
      ac.systems.malfunctions = !sim.course && !sim.locked && !this.online.open && !!userControls().malfunctions;
      const wasServicing = this.playerEntity?.service.active;
      this.updateWakes();
      const gateCount = sim.course?.splits.length;
      const alpha = sim.advance(dtReal, this.commandFn);
      if (sim.course && gateCount !== undefined && gateCount < sim.course.splits.length) this.audio.courseChime(sim.course.splits[gateCount].points > 0);
      const mission = this.battle.scenario.airMission?.snapshot();
      if (mission && mission.noticeSerial !== this.lastMissionNotice) {
        this.lastMissionNotice = mission.noticeSerial;
        if (mission.notice) this.notifyFlight(mission.notice, 6);
      }
      if (wasServicing && this.playerEntity?.service.state === 'complete') { this.parkingBrake = true; this.notifyFlight(this.playerEntity.service.message); }
      // what the landing did: hard landing, gear collapse, a strike, a ditching
      if (ac.landingEvents.length) { this.notifyFlight(ac.landingEvents.join(' · '), 5); ac.landingEvents.length = 0; }
      if (!sim.paused && (!this.menu.visible || sim.locked)) this.updateSortie(sim.lastSteps * sim.dt);
      if (sim.course?.finished && this.courseRecord === null) {
        this.courseRecord = recordCourse(sim.course, ac.data.id);
        sim.paused = true;
        this.input.release();
      }
      this.stats.physicsMs = sim.lastPhysicsMs;
      // the 3D replay plays the recorded states (the live world stays paused under it)
      const replayStates = this.replay3d ? this.advanceReplay(dtReal) : null;
      const replayMe = replayStates && this.playerEntity ? replayStates.get(this.playerEntity.id) : undefined;
      const s = replayMe ? replayMe.state : sim.interpolated(alpha, this.interp);
      rig.cg.copy(ac.massModel.cg);
      rig.distanceScale = CONTROLS.camera.chaseDistance;
      rig.cockpitPitch = this.flightTest ? -4.5 * DEG * smoothstep(CONTROLS.camera.zoomFov, 60, this.camera.fov) : 0;
      // after an ejection the chase camera follows the pilot down (the fly-by view keeps watching the jet)
      const chute = this.playerEntity?.ejected ? this.battle.chutes.find((c) => c.ownerId === this.playerEntity!.id) : undefined;
      rig.subjectLength = chute && rig.view !== 'flyby' ? 4 : null;
      if (chute && rig.view !== 'flyby') {
        this.chuteState.pos.copy(chute.pos);
        Quat.fromEuler(this.aim.yaw, 0, 0, this.chuteState.quat);
        rig.update(dtReal, this.chuteState, this.aim, true);
      } else rig.update(dtReal, s, this.aim, this.mode === 'mouseAim');
      visual.setPilotAboard(!this.playerEntity?.ejected);
      // the pilot's g tolerance (sim time: it stops while paused); off after an ejection or when switched off
      const pilotIn = !!this.playerEntity?.alive && !this.playerEntity.ejected && userControls().gEffects !== false;
      if (pilotIn && !sim.paused) this.physiology.step(ac.obs.nz, sim.lastSteps * sim.dt);
      else if (!pilotIn) this.physiology.reset();
      this.visionOverlay.update(pilotIn ? this.physiology.vision : null);
      const observer = this.playerEntity;
      this.padlock.update({ held: this.input.isHeld('padlock'), permitted: !!observer?.alive && !this.menu.visible && !this.panelOpen && !this.missileCamera.active && rig.view !== 'flyby',
        time: observer?.sensors.time ?? this.battle.time, dt: dtReal, selectedId: observer?.sensors.selectedId ?? null,
        eye: rig.pos, look: rig.fwd, contacts: observer?.sensors.tracks.map((track) => ({ id: track.targetId, visible: track.visual, observation: track.visualObservation })) ?? [] });
      if (this.padlock.active) {
        rig.fwd.copy(this.padlock.direction);
        rig.up.addScaled(rig.fwd, -rig.up.dot(rig.fwd));
        if (rig.up.lengthSq() < 1e-6) { rig.up.set(0, 0, -1).addScaled(rig.fwd, rig.fwd.z); if (rig.up.lengthSq() < 1e-6) rig.up.set(0, 1, 0); }
        rig.up.normalize();
      }
      if (this.playerEntity && this.missileCamera.update(sim.paused ? 0 : dtReal, this.battle, this.playerEntity, alpha)) {
        rig.pos.copy(this.missileCamera.pos); rig.fwd.copy(this.missileCamera.fwd); rig.up.copy(this.missileCamera.up);
      }
      if (this.photo.active) {
        const subjects = replayStates ? [...replayStates.values()].map((r) => r.state.pos.clone()) : this.photoSubjects(s.pos);
        const i = this.photo.subject % Math.max(1, subjects.length);
        const held = (a: Action) => (this.input.isHeld(a) ? 1 : 0);
        this.photo.update(dtReal, subjects[i] ?? null, { forward: held('pitchDown') - held('pitchUp'), right: held('rollRight') - held('rollLeft'), up: held('yawRight') - held('yawLeft'), fast: this.input.isHeld('throttleUp') });
        rig.pos.copy(this.photo.pos); rig.fwd.copy(this.photo.fwd); rig.up.copy(this.photo.up);
      }
      this.origin.set(rig.pos.x, rig.pos.y, rig.pos.z);
      rig.applyTo(this.camera);
      this.cameraBuffet.update(aircraftAeroFeedback(ac), ac.obs.time, this.graphics.cameraBuffet);
      if (!this.missileCamera.active) this.cameraBuffet.applyTo(this.camera, rig.view);
      // spinning parts (a lift fan) stop with the world
      const dtWorld = sim.paused ? 0 : dtReal;
      const liveGear = ac.gearPos;
      if (replayMe) ac.gearPos = replayMe.gear;
      visual.root.visible = !replayStates || !!replayMe;
      visual.update(ac, s, this.origin, dtWorld);
      ac.gearPos = liveGear;
      const inCockpit = rig.view === 'cockpit' && !this.missileCamera.active && !this.photo.active;
      visual.setCockpitView(inCockpit);
      const near = inCockpit ? 0.05 : 0.3;
      // the zoom eases in and out over ~0.1 s
      const fov = this.zoomed ? CONTROLS.camera.zoomFov : CONTROLS.camera.fov;
      if (this.camera.near !== near || this.camera.fov !== fov) {
        this.camera.near = near;
        this.camera.fov = Math.abs(fov - this.camera.fov) < 0.05 ? fov : this.camera.fov + (fov - this.camera.fov) * (1 - Math.exp(-dtReal / 0.1));
        this.camera.updateProjectionMatrix();
      }
      // position lights: on in free flight and training, off when there is someone to fight (lights out)
      const pe = this.playerEntity;
      const lights = this.battle.scenario.definition.training || !this.battle.aircraft.some((e) => e.alive && pe !== null && e.team !== pe.team);
      const playerLights = lights && !ac.systems.electricalLow && !ac.crashed && !replayStates;
      if (this.effects) { this.effects.navLights.on = playerLights; this.effects.contrailQuality = this.graphics.trails; }
      this.battleView.navLights = lights;
      this.battleView.contrailQuality = this.graphics.trails;
      this.effects?.setVisible(!replayStates);
      if (!replayStates) this.effects?.update(ac, this.camera, this.origin, this.worldTime);
      visual.updateExteriorLights(playerLights && !inCockpit, this.worldTime);
      this.gMax = Math.max(this.gMax, ac.obs.nz);
      // HUD directions
      s.quat.rotate(this.noseDir.set(1, 0, 0), this.noseDir);
      s.quat.rotate(s.vel, this.velDir).normalize();
      s.quat.rotate(s.vel, this.acVelNed);
      // bots: crashed ones leave after a while; models, effects, HUD contacts
      // (an abandoned or shot-up jet still in the air is kept until it hits the ground, at most 45 s)
      for (const e of [...this.battle.aircraft]) if (e.controller && e.crashedFor > COMBAT.effects.wreck_s && (e.ac.crashed || e.crashedFor > 45)) this.battle.remove(e);
      this.battleView.sync(this.battle, this.playerEntity);
      this.battleView.update(alpha, this.origin, this.camera, rig.pos, this.playerEntity, this.worldTime, dtWorld, replayStates ?? undefined);
      this.combatEffects.setVisible(!replayStates);
      if (!replayStates) this.combatEffects.update(this.battle, alpha, this.origin);
      this.replayMissiles.update(this.replay3d ? this.battle.flight.missileTrails(this.replay3d.time) : null, this.origin);
      if (this.groundGenerationSeen !== this.battle.ground.generation) {
        this.groundGenerationSeen = this.battle.ground.generation;
        this.groundView.clear(); this.groundEffects.clear(); this.structureEventsSeen = 0;
      }
      this.groundView.update(this.battle.ground, alpha, this.origin);
      const wind = this.world.windNED ?? [0, 0, 0];
      // the airfield buildings brought down since last frame
      const fallen = this.battle.ground.structures.events;
      for (; this.structureEventsSeen < fallen.length; this.structureEventsSeen++) {
        const ev = fallen[this.structureEventsSeen], f = AIRFIELDS.find((x) => x.id === ev.field)!;
        this.groundEffects.structureDown(ev.key, ev.kind, ev.pos[0], ev.pos[1], -ev.pos[2], f.elevation);
      }
      this.groundEffects.update(this.battle.ground, this.sim?.paused ? 0 : dtReal, this.origin, [wind[0] * 0.6, wind[1] * 0.6]);
      this.parachuteView.update(this.battle, this.origin, this.worldTime);
      this.tankerView.update(this.battle.tankers, alpha, this.origin);
      this.carrierView.update(this.battle.carrier, this.origin);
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
      // sonic booms: the bots' cones sweeping over the camera, and the player's own only from a fixed camera (a camera
      // carried with the jet rides inside its cone)
      if (!sim.paused && !this.menu.visible) {
        const fixedCamera = rig.view === 'flyby' || this.missileCamera.active;
        for (const e of this.battle.aircraft) {
          if (e === this.playerEntity && !fixedCamera) { this.booms.forget(e); continue; }
          const vel = e.curr.quat.rotate(e.curr.vel, this.botVel);
          const boom = this.booms.update(e, e.curr.pos, vel, isa(Math.max(0, -e.curr.pos.z)).a, rig.pos);
          if (boom) this.audio.boom(boom);
        }
      }
      // the music's mood: combat with hostiles near, missiles in the air or a warning; the menu; a quiet cruise
      const me = this.playerEntity;
      const fighting = !!me && (me.defense.threats.some(t => t.state === 'fresh') || me.sensors.rwr.some(r => r.level !== 'search' && r.state === 'fresh')
        || me.sensors.tracks.some(t => t.identity.affiliation === 'hostile' && t.state === 'tracking')
        || me.sensors.datalink.some(t => me.sensors.identity(t.targetId).affiliation === 'hostile' && me.sensors.time - t.time < 1.5)
        || me.gun.firing || mission?.phase === 'DEFEND AIRSPACE' || mission?.phase === 'INTERCEPT RAIDERS');
      this.audio.setMusicMood(this.menu.visible ? 'menu' : fighting ? 'combat' : 'cruise');
      const player = this.playerEntity;
      const active = !sim.paused && !this.menu.visible;
      const wingmanCalls = this.wingmanRadio.update(this.battle.time, active && !document.hidden, this.availableWingmen().map((mate) => {
        const order = (mate.controller as AiPilot).orders.snapshot();
        return { id: mate.id, name: mate.name, connected: this.wingmanRadioAvailable(mate), status: order.status, reason: order.reason,
          contacts: mate.sensors.tracks.map((track) => ({ id: track.targetId, hostile: track.identity.affiliation === 'hostile', fresh: track.state === 'tracking' && mate.sensors.time - track.lastSeen < 0.5 })) };
      }));
      if (player) {
        const hit = this.hitFeedback.update(this.battle.events, player.id, player.curr, this.battle.time, new Map(ac.damage.modules.map((module) => [module.id, module.label])));
        if (hit && hit.eventId !== this.lastHitCall) {
          this.lastHitCall = hit.eventId;
          if (active) wingmanCalls.push({ key: `impact:${hit.eventId}`, group: 'impact', priority: 65, expiresAt: this.battle.time + 2,
            text: hit.labels.length ? `${hit.labels.slice(0, 2).join(' and ')} hit.` : 'Aircraft hit.' });
        }
      }
      this.audio.updateCombatAudio({
        sessionId: this.combatSession, time: this.battle.time, active: active && !document.hidden,
        irSeeker: player?.weapons.station?.weapon?.seekerType === 'ir' ? { state: player.weapons.seekerState, progress: player.weapons.lockProgress } : null,
        threats: player?.defense.threats ?? [],
        rwr: player?.sensors.rwr.map((r) => ({ id: r.from.id, level: r.level, age: r.age, state: r.state })) ?? [],
        countermeasures: { flares: player?.countermeasures.flares ?? 0, chaff: player?.countermeasures.chaff ?? 0 },
        fuelLevel: fuelStatus(ac, this.lastSpawn?.bingoFuelFraction).level,
        terrain: player?.alive ? { pullUp: warnings(ac).pullUp, altitude: ac.gearPos === 0 && ac.wow === 0 && ac.obs.agl < 150 && ac.obs.vs < -3 } : undefined,
      }, wingmanCalls);
      const right = Vec3.cross(rig.fwd, rig.up).normalize();
      const soundAt = (position: Vec3) => {
        const offset = Vec3.sub(position, rig.pos);
        return { distance: offset.length(), azimuth: Math.atan2(offset.dot(right), offset.dot(rig.fwd)) };
      };
      const guns = this.battle.aircraft.filter(e => e.gun.firing).map(e => ({ ...soundAt(e.curr.pos), family: 'cannon' as 'cannon' | 'ground' }));
      const firingGround = new Set(this.battle.ground.events.filter((event) => event.kind === 'ground-fire' && this.battle.ground.time - event.time < 0.22).map((event) => event.source));
      for (const target of this.battle.ground.targets) if (firingGround.has(target.id) && !target.destroyed) guns.push({ ...soundAt(target.pos), family: 'ground' });
      const nearest = guns.sort((a, b) => a.distance - b.distance)[0];
      this.audio.gunSound(active && !!nearest, nearest?.distance ?? Infinity, this.battle.time, nearest?.azimuth, nearest?.family);
      for (const event of this.battle.events) {
        if (event.id <= this.lastCombatSound) continue;
        this.lastCombatSound = event.id;
        if (!active || this.battle.time - event.time > 0.5) continue;
        if (event.kind === 'launch' || event.kind === 'detonation' || event.kind === 'collision') {
          const sound = soundAt(Vec3.from(event.pos));
          this.audio.combatEvent(event.kind === 'launch' ? 'launch' : 'detonation', sound.distance, sound.azimuth,
            event.weaponKind === 'gun' ? 'cannon' : event.weaponKind === 'missile' ? 'missile' : 'ground');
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
    if (this.front.preset !== 'manual') {
      this.updateWeatherSky();
      this.weatherEffects.update(this.front, this.origin, this.world, this.ac ? this.front.time : this.time);
    }
    // the GPU time of everything drawn from here to the canvas
    this.gpuTimer?.begin();
    this.sky.update(this.renderer, this.camera, camAlt, dtReal);
    this.adaptExposure(dtReal);
    if (this.skyEnv.update(this.renderer, camAlt, this.sky.shared.uSunDir.value, dtReal)) this.scene.environment = this.skyEnv.texture;
    this.updateLights();
    if (this.terrain.material instanceof THREE.ShaderMaterial) {
      (this.terrain.material.uniforms.uOriginNE.value as THREE.Vector2).set(this.origin.n, this.origin.e);
      updateTerrainDetail(this.terrain.material, this.origin.n, this.origin.e);
    }
    this.terrain.update(this.origin.n, this.origin.e, camAlt, this.origin);
    this.ocean.update(this.worldTime, camAlt, this.origin.n, this.origin.e, this.camera, this.renderSize(this.bufSize).y);
    for (const r of this.runways) r.update(this.origin.n, this.origin.e, this.origin.d);
    this.courseGates.update(this.photo.active ? null : sim?.course, this.origin, this.adaptedGain);
    const wx = this.world.wind!.settings;
    // the buildings' windows light up as the sun goes down (fully lit 6° below the horizon)
    const night = Math.min(1, Math.max(0, (0.05 - this.sky.sunElevation) / 0.155));
    for (const v of this.airfieldViews) v.update(this.origin, this.origin.n, this.origin.e, dtReal, wx.from_deg * DEG, wx.speed_ms, night);
    for (const lights of this.runwayLights) lights.update(this.origin, this.origin.n, this.origin.e, -this.origin.d, this.res.ratio);
    this.clouds.update(this.sim?.paused ? 0 : dtReal, this.origin.n, this.origin.e, camAlt, this.ac ? this.cloudClock : this.time);
    // the player's aircraft is never hidden by the cloud it flies in (cloud depth is one mean distance per pixel)
    const g = this.ac?.data.geometry;
    const keepClear = this.missileCamera.active ? 22 : this.visual && g ? this.visual.root.position.length() + 0.6 * Math.max(g.length_m, g.span_m) : 0;
    this.clouds.render(this.renderer, this.camera, keepClear, this.renderSize(this.bufSize), { mode: this.photo.active || this.rig?.view === 'flyby' || this.missileCamera.active ? 'free' : 'attached' });
    this.renderSoftDepth();
    if (this.composer) this.composer.render(dtReal);
    else if (this.output) this.output.render(this.renderer, this.scene, this.camera);
    else this.renderer.render(this.scene, this.camera);
    this.gpuTimer?.end();
    if (this.captureNext) { this.captureNext = false; this.savePicture(); }
    const info = this.output ?? this.renderer.info.render;
    this.stats.drawCalls = info.calls;
    this.stats.triangles = info.triangles;
    this.stats.terrainChunks = this.terrain.visibleCount;
    if (ac && sim && rig) {
      this.coachLine.update(this.coachText(ac, dtReal), dtReal, this.coachRenew);
      this.coachRenew = false;
      const radarPic = this.tacticalPicture(), rwrPic = this.rwrPicture();
      const navigation = this.nav.status(ac);
      if (rig.view === 'cockpit' && !this.missileCamera.active) {
        visual?.panel?.setNavigation(navigation);
        visual?.updateCockpit(ac, radarPic, rwrPic, this.hud.units);
      }
      const selectedStation = this.playerEntity && this.battle.ground.selectedBomb(this.playerEntity, this.groundWeapon ?? undefined);
      this.storesPanel.update(this.playerEntity, this.lastSpawn?.bingoFuelFraction, this.time, this.groundMode, selectedStation?.id ?? null);
      const wingmen = this.availableWingmen();
      this.wingmanPanel.update(wingmen.map((wingman) => {
        const pilot = wingman.controller as AiPilot, recovery = pilot.recoverySnapshot();
        if (!this.wingmanRadioAvailable(wingman)) return { id: wingman.id, name: wingman.name, connected: false, fuel: null, missiles: null, gun: null, order: null };
        return { id: wingman.id, name: wingman.name, fuel: wingman.ac.obs.fuelFraction,
          missiles: wingman.ac.stores.stations.filter((station) => station.weapon).length, gun: wingman.ac.stores.gun?.rounds ?? 0,
          order: pilot.orders.snapshot(), connected: this.wingmanRadioAvailable(wingman),
          activity: recovery.phase !== 'idle' ? recovery.phase.toUpperCase() : pilot.closeCombatPhase === 'none' ? '' : pilot.closeCombatPhase.toUpperCase() };
      }), this.wingmanAttackTarget()?.name ?? null, this.wingmanRadio.history, this.wingmanPanel.recipients.pick(wingmen).some(mate => (mate.controller as AiPilot).recovery.configured));
      this.engagementPanel.update(radarPic, wingmen.filter((wingman) => this.wingmanRadioAvailable(wingman)).map((wingman) => {
        const pilot = wingman.controller as AiPilot, order = pilot.orders.snapshot();
        return { name: wingman.name, targetId: order.targetId ?? pilot.target?.id ?? null, status: order.status };
      }), this.time);
      this.hud.draw({
        ac,
        navigation,
        flightTest: this.flightTest ? { canRetry: this.practiceAllowed && sim.canRetryPractice } : undefined,
        course: sim.course,
        courseRecord: this.courseRecord === true,
        courseLanding: this.battle.flight.landing.latest,
        courseMarker: this.courseGates.marker,
        camera: this.camera,
        stallWarning: stallWarningState(ac).active,
        highContrast: this.menu.hudPreferences.highContrast,
        declutterMfd: this.flightTest || (rig.view === 'cockpit' && this.menu.hudPreferences.hideCockpitMfds),
        hudAperture: rig.view === 'cockpit' ? visual?.projectHudAperture(this.camera, window.innerWidth, window.innerHeight) : undefined,
        lipY: rig.view === 'cockpit' ? window.innerHeight / 2 * (1 + Math.tan(13 * DEG + rig.cockpitPitch + Math.min(0, this.aim.lookPitch)) / Math.tan(this.camera.fov * DEG / 2)) : undefined,
        deck: this.deckDrift(ac),
        nose: this.noseDir,
        velocity: this.velDir,
        aim: this.mode === 'mouseAim' ? this.aim.direction(this.aimDir) : null,
        mode: this.mode === 'mouseAim' ? 'MOUSE AIM' : 'FULL REAL',
        view: this.missileCamera.active ? 'missile' : rig.view,
        missile: this.missileCamera.hud,
        ejected: this.ejectedPicture(),
        landing: this.landingPicture(),
        fuel: fuelStatus(ac, this.lastSpawn?.bingoFuelFraction),
        notice: this.time < this.flightNoticeUntil ? this.flightNotice : '',
        fps: this.fps,
        paused: sim.paused,
        limiterOn: this.limiterOn,
        parkingBrake: this.parkingBrake,
        stickX: this.joy.x,
        stickY: this.joy.y,
        showStick: this.mode === 'fullReal',
        gMax: this.gMax,
        message: sim.locked && this.playerEntity && !this.playerEntity.alive ? (this.online.missionBlocks() ? 'AIRCRAFT LOST — THE MISSION GOES ON WITHOUT YOU' : this.online.respawnIn() > 0 ? `AIRCRAFT LOST — NEW AIRCRAFT IN ${Math.ceil(this.online.respawnIn())} s` : `AIRCRAFT LOST — ${actionKey('menu')}: CHOOSE AN AIRCRAFT AND RESPAWN`)
          : this.playerEntity?.ejected ? `EJECTED — ${actionKey('respawn')} to respawn` : ac.ditched ? `DITCHED · PILOT SURVIVED — ${actionKey('respawn')} to respawn` : ac.damage.destroyed ? `AIRCRAFT DESTROYED — ${actionKey('respawn')} to respawn` : ac.crashed ? `CRASHED (${ac.crashReason}) — press ${actionKey('respawn')} to respawn` : '',
        hint: !ac.crashed && !this.input.pointerLocked ? (rig.view === 'cockpit' ? 'Click a display, or outside it to steer' : 'click to capture the mouse') : '',
        coach: this.coachLine.text,
        coachAlpha: this.coachLine.alpha,
        contacts: this.battleView.contacts,
        radar: radarPic,
        rwr: rwrPic,
        combat: this.flightTest ? null : this.combatPicture(),
        ground: this.groundPicture(),
        wingmen: wingmen.length,
        padlock: this.padlock.status,
        hit: this.hitFeedback.at(this.battle.time),
        battleTime: this.battle.time,
        radio: this.wingmanRadio.latest(this.battle.time),
        missionCue: this.missionCue(),
        refuel: this.refuelPicture(),
      });
      this.debug.update(ac, this.mode === 'mouseAim' ? this.instructor : null);
    }
  }

  /** the clouds drift with the wind on this clock: the battle's, or online the room's (every player sees the same sky) */
  private get cloudClock(): number { return this.battle.claims ? this.battle.netTime : this.battle.time; }

  /** online, once a frame: the room's clock and messages, the score on Tab, the menu for a new aircraft after a loss */
  private onlineFrame(): void {
    const online = this.online;
    const flying = !!this.playerEntity && !!this.sim?.locked;
    if (!flying || !this.playerEntity?.alive || this.menu.visible || this.online.chat.typing || this.panelOpen) this.tabDown = null;
    online.frame(flying, this.menu.visible);
    if (!online.open) { online.scoreboard.visible = false; return; }
    const ended = online.session?.match.state === 'ended';
    online.scoreboard.visible = !this.menu.visible && flying && !this.online.chat.typing && !this.panelOpen && ((this.tabDown !== null && this.time - this.tabDown >= 0.25) || ended);
    if (online.session?.isHost && this.sim?.locked) this.onlineWorld.updateBots(online.session);
    const p = this.playerEntity;
    if (p && !p.alive && this.sim?.locked && online.respawnIn() === 0 && !online.respawnOffered && !this.menu.visible && !online.missionBlocks()) {
      online.respawnOffered = true;
      this.toggleMenu();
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
      // the camera's own velocity (a jump — a new fly-by spot, a view change — is not a velocity), smoothed over
      // ~0.25 s: a per-frame difference carries the frame-time jitter, and the delay line turned it into a pitch
      // wobble of the jet's own sound in the chase view (±40 cents); a fly-by's Doppler changes over seconds
      const vx = (rig.pos.x - this.prevCam.x) / dt,
        vy = (rig.pos.y - this.prevCam.y) / dt,
        vz = (rig.pos.z - this.prevCam.z) / dt;
      if (Math.hypot(vx, vy, vz) < 2000) {
        const k = 1 - Math.exp(-dt / 0.25);
        this.camVel.set(this.camVel.x + (vx - this.camVel.x) * k, this.camVel.y + (vy - this.camVel.y) * k, this.camVel.z + (vz - this.camVel.z) * k);
      }
      this.prevCam.copy(rig.pos);
    }
    const c = this.camVel;
    L.rel = [dx, dy, dz];
    L.relVel = [acVel.x - c.x, acVel.y - c.y, acVel.z - c.z];
    const d = Math.hypot(dx, dy, dz);
    const inv = d > 1e-6 ? 1 / d : 0;
    // camera right (three x column) in NED: (N, E, D) = (−z, x, −y)
    const e = this.camera.matrixWorld.elements;
    L.view = this.missileCamera.active ? 'flyby' : rig.view;
    L.dist = d;
    // the exhaust points along −nose: the listener is behind the jet when the jet is ahead of it along its nose
    L.cosAft = d > 1e-6 ? (dx * nose.x + dy * nose.y + dz * nose.z) * inv : 1;
    L.pan = (dx * -e[2] + dy * e[0] + dz * -e[1]) * inv;
    return L;
  }

  /** Compact player weapon, damage feedback and incoming-threat readout. */
  private selectGroundTarget(direction: number): void {
    const targets = this.battle.ground.targets.filter((target) => !target.destroyed);
    const current = targets.findIndex((target) => target.id === this.groundTargetId);
    const index = current < 0 ? direction > 0 ? 0 : targets.length - 1 : (current + direction + targets.length) % targets.length;
    this.groundTargetId = targets[index]?.id ?? null;
  }

  private availableWingmen(): AircraftEntity[] {
    const player = this.playerEntity;
    return player ? this.battle.aircraft.filter((entity) => entity !== player && entity.alive && entity.team === player.team && entity.controller instanceof AiPilot && entity.controller.opts.behaviour === 'combat') : [];
  }

  private wingmanAttackTarget(): { id: number; name: string } | null {
    const sensors = this.playerEntity?.sensors, id = sensors?.selectedId;
    if (this.groundMode || !sensors || id === null || id === undefined || !(sensors.selected || sensors.selectedDatalink) || sensors.identity(id).affiliation !== 'hostile') return null;
    return { id, name: `TN${id}` };
  }

  private wingmanRadioAvailable(mate: AircraftEntity): boolean {
    const player = this.playerEntity;
    return !!player?.alive && mate.alive && mate.team === player.team && Vec3.sub(player.curr.pos, mate.curr.pos).length() <= 60000
      && lineOfSight(player.ac, player.curr.pos, mate.curr.pos);
  }

  private issueWingmanOrder(kind: WingmanCommand): void {
    const player = this.playerEntity, wingmen = this.wingmanPanel.recipients.pick(this.availableWingmen());
    if (!player || !wingmen.length) { this.notifyFlight(this.wingmanPanel.recipients.selectedId !== null ? 'SELECTED WINGMAN IS UNAVAILABLE' : 'NO AVAILABLE WINGMEN · ADD WINGMEN IN SETUP'); return; }
    const target = this.wingmanAttackTarget();
    if (kind === 'attack' && !target) { this.notifyFlight('SELECT AN IDENTIFIED HOSTILE AIR CONTACT FIRST'); return; }
    const replies = wingmen.map((wingman) => {
      if (!this.wingmanRadioAvailable(wingman)) return { accepted: false, message: `${wingman.name}: RADIO UNAVAILABLE` };
      const pilot = wingman.controller as AiPilot;
      if (kind === 'return' && !pilot.recovery.configured) return { accepted: false, message: `${wingman.name}: NO RECOVERY BASE AVAILABLE` };
      const reply = kind === 'return' ? pilot.requestReturn(wingman, 'ORDERED RETURN') : pilot.issueOrder(wingman, player, kind, target?.id ?? null, this.battle.time);
      if (reply.accepted) this.wingmanRadio.acknowledge(this.battle.time, wingman.id, wingman.name, reply.message.replaceAll(' · ', '. '));
      return reply;
    });
    const accepted = replies.filter((reply) => reply.accepted).length;
    this.notifyFlight(accepted ? `WINGMEN ${accepted}: ${replies.find((reply) => reply.accepted)!.message}` : replies[0].message);
  }

  /** What the selected air-to-ground store's guidance has now (the HUD's second weapon line). */
  private guidanceStatus(p: AircraftEntity, data: BombData | null): string {
    const g = data?.guidance;
    if (!data || !g) return 'UNGUIDED · IMPACT ESTIMATE';
    const ground = this.battle.ground, target = ground.targets.find((t) => t.id === this.groundTargetId && !t.destroyed) ?? null;
    const km = target ? Vec3.sub(target.pos, p.curr.pos).length() / 1000 : 0;
    // a glide store's reach grows with release height and speed; a missile's is its motor's
    const reach = data.motor ? g.range_m : g.range_m * clamp(p.ac.obs.alt / 9000, 0.35, 1.25) * clamp(p.ac.obs.V / 250, 0.6, 1.4);
    const range = target ? ` · ${km.toFixed(1)} km${km * 1000 <= reach ? ' · IN RANGE' : ' · OUT OF RANGE'}` : '';
    switch (g.type) {
      case 'gps': {
        if (!target) return 'GPS · SELECT TARGET';
        const gnssJammed = this.battle.gnssJammedAt(target.pos) || this.battle.gnssJammedAt(p.curr.pos);
        return `${gnssJammed ? 'GPS (GNSS JAM · INS)' : 'GPS'}${range}`;
      }
      case 'laser': {
        const tgp = p.ac.data.avionics?.targetingPod, fitted = tgp === 'internal' || (tgp === 'pod' && p.ac.stores.upgrades.tgp);
        if (!fitted) return 'LASER · NO TARGETING POD';
        if (!target) return 'LASER · SELECT TARGET';
        return `${this.laserOn ? 'LASER ON' : this.designation(p, target.pos) ? 'TGP TRACK' : 'TGP NO TRACK'}${range}`;
      }
      case 'arm': return target && isRadar(target) ? `${ground.emitting(target) ? 'RADAR EMITTING' : 'RADAR SILENT'}${range}` : 'ARM · SELECT A RADAR';
      case 'tv': return target ? `TV${range}` : 'TV · SELECT TARGET';
    }
  }

  private groundPicture(): GroundPicture | null {
    const p = this.playerEntity, rig = this.rig;
    if (!p || !rig) return null;
    const all = p.ac.stores.stations.filter((station) => station.bomb);
    if (this.groundWeapon && !all.some((s) => s.bomb?.id === this.groundWeapon)) this.groundWeapon = null;
    const activeStation = this.battle.ground.selectedBomb(p, this.groundWeapon ?? undefined);
    const activeType = activeStation?.bomb?.id ?? this.groundWeapon ?? undefined;
    const bombs = activeType ? all.filter((s) => s.bomb?.id === activeType) : [];
    if (this.groundMode && (this.battle.time - this.groundPreviewAt >= 0.05 || this.groundPreviewVersion !== p.ac.stores.version)) {
      this.groundPreviewAt = this.battle.time; this.groundPreviewVersion = p.ac.stores.version;
      this.groundPreview = this.battle.ground.predictImpact(p, undefined, activeType);
    }
    const direction = (position: Vec3) => Vec3.sub(position, rig.pos).normalize();
    const targets = this.battle.ground.targets.map((target) => ({ id: target.id, name: target.name,
      affiliation: target.team === p.team ? 'friendly' as const : undefined,
      direction: direction(target.pos), range: Vec3.sub(target.pos, p.curr.pos).length(), destroyed: target.destroyed,
      health: target.health / target.maxHealth, selected: target.id === this.groundTargetId }));
    const home = new Vec3(RUNWAY.north0 + RUNWAY.length * 0.5 * Math.cos(RUNWAY.heading), RUNWAY.east0 + RUNWAY.length * 0.5 * Math.sin(RUNWAY.heading), -RUNWAY.elevation);
    const offset = Vec3.sub(home, p.curr.pos);
    const briefed = this.groundMode && !this.menu.visible && !this.photo.active && !this.replay3d && p.alive
      ? this.battle.ground.targets.find(t => t.id === this.groundTargetId) : undefined;
    this.observedGround = briefed ? [{ id: `g:${briefed.id}`, kind: 'ground', label: briefed.name, team: briefed.team,
      pos: briefed.pos.toArray(), alive: !briefed.destroyed }] : [];
    return {
      active: this.groundMode, bombCount: bombs.length, bombName: bombs[0]?.bomb?.name ?? 'NO BOMBS', weaponStatus: this.guidanceStatus(p, bombs[0]?.bomb ?? null),
      targets, selected: targets.find((target) => target.selected) ?? null,
      impact: this.groundMode && this.groundPreview ? { direction: direction(this.groundPreview.pos), time_s: this.groundPreview.time_s } : null,
      kills: this.battle.ground.killsFor(p.id),
      incomingFire: this.battle.ground.incomingFire(p),
      home: { direction: direction(home), range: Math.hypot(offset.x, offset.y), bearing: ((Math.atan2(offset.y, offset.x) / DEG) + 360) % 360 },
      service: p.service.snapshot(),
    };
  }

  /** Photo mode on or off: pause (remembering whether it was), hide the HUD and panels, show the photo keys. */
  private setPhotoMode(on: boolean): void {
    const sim = this.sim, rig = this.rig;
    if (!sim || !rig) return;
    if (on) {
      this.photoWasPaused = sim.paused; sim.paused = true; this.stopCombatActions();
      this.storesPanel.hide(); this.wingmanPanel.hide(); this.engagementPanel.hide();
      this.photo.enter(rig.pos, rig.fwd, this.photoSubjects(sim.curr.pos)[0] ?? rig.pos);
      this.hud.canvas.style.visibility = 'hidden';
      if (!this.photoHint) {
        this.photoHint = document.createElement('div'); this.photoHint.className = 'photo-hint';
        this.hud.canvas.parentElement?.appendChild(this.photoHint);
      }
      this.photoHint.hidden = false;
      this.updatePhotoHint();
    } else {
      this.photo.exit(); sim.paused = this.photoWasPaused;
      this.hud.canvas.style.visibility = '';
      if (this.photoHint) this.photoHint.hidden = true;
    }
  }

  private updatePhotoHint(): void {
    if (!this.photoHint) return;
    const k = actionKey;
    this.photoHint.textContent = `PHOTO MODE · ${this.photo.mode === 'orbit' ? 'ORBIT' : 'FREE CAMERA'} · mouse: look · ${this.photo.mode === 'orbit' ? `wheel: distance · ${k('targetNext')} next aircraft` : `${k('pitchDown')}/${k('pitchUp')} ${k('rollLeft')}/${k('rollRight')} move · ${k('yawLeft')}/${k('yawRight')} down/up · hold ${k('throttleUp')} fast`} · ${k('cycleView')} orbit/free · ${k('screenshot')} save picture · ${k('photoMode')} or Esc exit`;
  }

  /** the 3D replay: from 60 s before the end of the recording (or its start), the world paused, the photo camera */
  private startReplay3d(): void {
    const sim = this.sim, rig = this.rig, rec = this.battle.flight;
    if (!sim || !rig) return;
    if (rec.frames.length < 10) { this.notifyFlight('NOTHING RECORDED YET'); return; }
    this.replay3d = { time: Math.max(rec.start, rec.end - 60), speed: 1, playing: true, wasPaused: sim.paused };
    sim.paused = true; this.stopCombatActions();
    this.storesPanel.hide(); this.wingmanPanel.hide(); this.engagementPanel.hide();
    this.effects?.setVisible(false);
    this.combatEffects.setVisible(false);
    const me = this.playerEntity ? rec.aircraftAt(this.replay3d.time).get(this.playerEntity.id) : undefined;
    this.photo.enter(rig.pos, rig.fwd, me?.state.pos ?? rig.pos);
    this.photo.distance = 40;
    this.hud.canvas.style.visibility = 'hidden';
    const parent = this.hud.canvas.parentElement;
    if (parent && rec.frames.some(f => f.pilot)) this.replayTelemetry = new ReplayTelemetry(parent, rec, this.hud.units === 'metric');
    if (!this.photoHint) {
      this.photoHint = document.createElement('div'); this.photoHint.className = 'photo-hint';
      this.hud.canvas.parentElement?.appendChild(this.photoHint);
    }
    this.photoHint.hidden = false;
  }

  private stopReplay3d(): void {
    if (!this.replay3d || !this.sim) return;
    this.sim.paused = this.replay3d.wasPaused; this.replay3d = null;
    this.replayTelemetry?.dispose(); this.replayTelemetry = null;
    this.effects?.setVisible(true);
    this.combatEffects.setVisible(true);
    this.photo.exit(); this.hud.canvas.style.visibility = '';
    if (this.photoHint) this.photoHint.hidden = true;
  }

  /** the replay clock: playing at its speed, held at the ends; the hint shows where it is */
  private advanceReplay(dt: number): Map<number, { state: BodyState; gear: number; alive: boolean }> {
    const r = this.replay3d!, rec = this.battle.flight;
    if (r.playing) r.time += dt * r.speed;
    if (r.time >= rec.end) { r.time = rec.end; r.playing = false; }
    r.time = Math.max(rec.start, r.time);
    this.replayTelemetry?.update(r.time);
    if (this.photoHint) {
      const k = actionKey, mmss = (t: number) => `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, '0')}`;
      this.photoHint.textContent = `3D REPLAY · ${mmss(r.time - rec.start)} / ${mmss(rec.end - rec.start)} · ×${r.speed} · ${r.playing ? 'PLAYING' : 'HELD'}${this.replayTelemetry?.hint ?? ''} · ${k('pause')} play/hold · ← / → seek 5 s · ${k('zoomOut')} / ${k('zoomIn')} speed · ${k('targetNext')} next aircraft · ${k('cycleView')} orbit/free · ${k('screenshot')} save picture · ${k('replay3d')} or Esc exit`;
    }
    return rec.aircraftAt(r.time);
  }

  private replayInput(): void {
    const inp = this.input, r = this.replay3d!, rec = this.battle.flight;
    if (inp.consume('menu') || inp.consume('replay3d')) { this.stopReplay3d(); inp.endFrame(); return; }
    if (inp.consume('pause')) { if (r.time >= rec.end) r.time = rec.start; r.playing = !r.playing; }
    if (inp.consume('panelPrevious')) r.time = Math.max(rec.start, r.time - 5);
    if (inp.consume('panelNext')) r.time = Math.min(rec.end, r.time + 5);
    if (inp.consume('tacticalPage')) this.replayTelemetry?.cycle();
    const speeds = [0.25, 0.5, 1, 2, 4];
    if (inp.consume('zoomIn')) r.speed = speeds[Math.min(speeds.length - 1, speeds.indexOf(r.speed) + 1)];
    if (inp.consume('zoomOut')) r.speed = speeds[Math.max(0, speeds.indexOf(r.speed) - 1)];
    if (inp.consume('cycleView')) this.photo.toggleMode();
    if (inp.consume('targetNext')) this.photo.subject++;
    if (inp.consume('screenshot')) this.captureNext = true;
    const [dx, dy] = inp.takeMouse();
    this.photo.look(dx, dy);
    this.photo.zoom(inp.takeWheel());
    inp.endFrame();
  }

  /** photo-mode keys and mouse (the flight keys are the free camera's then) */
  private photoInput(): void {
    const inp = this.input;
    if (inp.consume('menu') || inp.consume('photoMode')) { this.setPhotoMode(false); inp.endFrame(); return; }
    if (inp.consume('cycleView')) { this.photo.toggleMode(); this.updatePhotoHint(); }
    if (inp.consume('targetNext')) this.photo.subject++;
    if (inp.consume('screenshot')) this.captureNext = true;
    const [dx, dy] = inp.takeMouse();
    this.photo.look(dx, dy);
    this.photo.zoom(inp.takeWheel());
    inp.endFrame();
  }

  /** what the orbit can circle: the player's jet, the other aircraft in the air, the tankers */
  private photoSubjects(player: Vec3): Vec3[] {
    const out = [player.clone()];
    for (const e of this.battle.aircraft) {
      if (e === this.playerEntity || e.ac.crashed) continue;
      const bs = this.battleView.stateOf(e);
      if (bs) out.push(bs.pos.clone());
    }
    for (const t of this.battle.tankers) out.push(t.pos.clone());
    return out;
  }

  /** the frame just drawn, as a PNG download (no HUD in photo mode) */
  private savePicture(): void {
    const canvas = this.renderer.domElement, stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    canvas.toBlob((blob) => {
      if (!blob) { this.notifyFlight('PICTURE NOT SAVED'); return; }
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob); a.download = `flight-${stamp}.png`; a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 2000);
      if (this.photo.active && this.photoHint) { this.photoHint.textContent = 'PICTURE SAVED'; setTimeout(() => this.updatePhotoHint(), 1500); }
      else this.notifyFlight('PICTURE SAVED');
    }, 'image/png');
  }

  /** the nearest tanker within 30 km and the player's refuelling state with it */
  private refuelPicture(): RefuelPicture | null {
    const p = this.playerEntity, fit = p?.ac.data.avionics?.refuelling;
    if (!p || !fit || fit.type === 'none' || !p.alive) return null;
    const tanker = this.battle.tankers.filter((t) => t.team === p.team).sort((a, b) => Vec3.sub(a.pos, p.curr.pos).length() - Vec3.sub(b.pos, p.curr.pos).length())[0];
    const range = tanker ? Vec3.sub(tanker.pos, p.curr.pos).length() : Infinity;
    if (!tanker || range > 30000) return null;
    const link = tanker.links.get(p.id), direction = Vec3.sub(tanker.pos, p.curr.pos).normalize();
    const point = !link ? (fit.type === 'boom' ? 'BOOM' : 'DROGUE') : link.point === 'boom' ? 'BOOM' : link.point === 'left' ? 'DROGUE L' : 'DROGUE R';
    if (!link) return { direction, range, point, status: 'JOIN BEHIND THE TANKER', contact: false, director: '' };
    const near = Math.hypot(link.forward, link.right, link.up) < 60;
    const status = link.state === 'contact' ? `CONTACT · ${Math.round(link.rate * 60)} kg/min · +${Math.round(link.received)} kg`
      : link.state === 'full' ? `FUEL FULL · +${Math.round(link.total)} kg · DISCONNECT`
      : link.state === 'disconnect' ? link.reason
      : near ? link.reason || (link.point === 'boom' ? link.stableFor > 0 ? 'STABILISED · STAND BY FOR CONTACT' : 'PRE-CONTACT' : 'PRE-CONTACT · FLY THE PROBE INTO THE BASKET') : 'CLOSE TO PRE-CONTACT';
    const cue = (v: number, plus: string, minus: string) => Math.abs(v) < 0.3 ? '' : `${v > 0 ? plus : minus} ${Math.abs(v).toFixed(1)}`;
    const moves = [cue(link.up, 'UP', 'DOWN'), cue(link.forward, 'FWD', 'AFT'), cue(link.right, 'RIGHT', 'LEFT')].filter(Boolean);
    const director = near && link.state !== 'full' ? `${moves.length ? `${moves.join(' · ')} m` : 'ON POSITION'} · CLOSURE ${link.closure.toFixed(1)} m/s` : '';
    return { direction, range, point, status, contact: link.state === 'contact', busy: link.state === 'busy', director };
  }

  private missionCue(): { name: string; range: number; bearing: number } | null {
    const player = this.playerEntity, marker = this.battle.scenario.airMission?.snapshot().markers[0];
    if (!player || !marker || this.battle.scenario.state !== 'running') return null;
    const north = marker.position[0] - player.curr.pos.x, east = marker.position[1] - player.curr.pos.y;
    return { name: marker.label, range: Math.hypot(north, east), bearing: (Math.atan2(east, north) / DEG + 360) % 360 };
  }

  private combatPicture(): CombatPicture | null {
    const p = this.playerEntity;
    if (!p) return null;
    const w = p.weapons;
    const weapon = w.station?.weapon;
    const solution = w.currentSolution;
    const event = this.battle.events.findLast((e) => SHOWN_EVENTS.has(e.kind) && (e.source === p.id || e.target === p.id) && this.battle.time - e.time < COMBAT.events.display_s);
    const inFlight = this.battle.missiles.filter((m) => m.owner === p).length;
    const profile = weapon ? missileProfile(weapon) : null;
    const hitTarget = this.battle.aircraft.find((e) => e.id === event?.target);
    const groundHitTarget = this.battle.ground.targets.find((target) => target.id === event?.target);
    const labels = { hit: 'HIT', critical: 'CRITICAL HIT', severe: 'SEVERE DAMAGE', kill: 'TARGET DESTROYED' } as const;
    return {
      name: weapon?.id.toUpperCase() ?? 'NO MISSILES', count: w.count,
      guidance: weapon?.seekerType.toUpperCase() ?? '',
      status: w.pending ? 'OPENING BAY' : w.messageFor > 0 && /AWAY|CANCELLED|TIMEOUT/.test(w.message) ? w.message : solution.reason,
      ready: solution.ready && !w.pending,
      target: solution.designatedId !== null && solution.designatedId !== undefined ? `TN${solution.designatedId}` : '',
      flight: inFlight ? this.battle.missiles.filter((m) => m.owner === p).slice(-2).map((m) => {
        return `${m.data.id.toUpperCase()} ${m.playerStatus().status}`;
      }).join(' · ') : '',
      incoming: p.defense.threats.length,
      kills: p.kills,
      notice: event ? event.kind === 'collision' ? 'MID-AIR COLLISION' : event.target === p.id ? 'AIRCRAFT HIT' : hitTarget?.team === p.team || groundHitTarget?.team === p.team ? 'FRIENDLY FIRE' : event.ejected ? 'KILL · PILOT EJECTED' : labels[event.kind as keyof typeof labels] : '',
      seekerState: w.seekerState,
      seekerProgress: w.warmup < 1 ? w.warmup : w.lockProgress,
      seekerDir: w.seekerOn ? p.curr.quat.rotate(w.seekerDirection) : null,
      seekerFov: profile?.fov_deg ?? 5,
      range: solution.range, rMax: solution.rMax, rNe: solution.rNe, marginal: solution.marginal,
      flares: p.countermeasures.flares, chaff: p.countermeasures.chaff,
      cue: solution.cue ?? 'nose',
      offAxis: Math.acos(clamp(p.curr.quat.rotate(new Vec3(1, 0, 0)).dot(p.sensors.lookDirection), -1, 1)) / DEG,
      hmd: !p.sensors.hmdAvailable ? 'none' : p.sensors.hmdOn ? 'on' : 'off',
      hmdDir: p.sensors.hmdOn && p.sensors.hmdAvailable && p.sensors.viewAvailable ? p.sensors.lookDirection : null,
      ...(() => {
        const loalIr = w.launchMode === 'loal' && weapon?.seekerType === 'ir' && profile?.navigation !== 'none';
        const hmdLimit = loalIr ? Math.max(p.sensors.config.hmdLimit_deg, 150) : Math.min(p.sensors.config.hmdLimit_deg, profile?.gimbal_deg ?? p.sensors.config.hmdLimit_deg);
        return {
          hmdLimit,
          hmdWithinLimit: p.curr.quat.rotate(new Vec3(1, 0, 0)).dot(p.sensors.lookDirection) >= Math.cos(hmdLimit * DEG),
        };
      })(),
      gunRounds: p.ac.stores.gun?.rounds ?? null, gunFiring: p.gun.firing, gunLead: p.gun.leadValid ? p.gun.leadDirection : null,
      countermeasureMode: p.countermeasures.mode.toUpperCase(), countermeasureProgram: `${p.countermeasures.program.toUpperCase()}${p.countermeasures.periodic ? ' RUNNING' : ''}`,
      defense: `ECM ${p.defense.jammerAvailable ? p.defense.cooling ? 'COOL' : p.defense.jammerActive ? `${p.defense.drfmActive ? 'DRFM ' : ''}${Math.round(p.defense.heat * 100)}%` : 'OFF' : 'N/A'} · TOW ${p.defense.towedState} ${p.defense.towedAvailable ? p.defense.towedRemaining : ''} · AUTO ${p.defense.automatic.toUpperCase()}`,
      warningSource: [...new Set(p.defense.threats.flatMap((t) => t.sources.map((s) => s.toUpperCase())))].join('/'), warnings: p.defense.threats,
      defenseAdvice: p.defense.advice,
      launchMode: w.launchMode.toUpperCase(), weaponWarning: solution.warning ?? '', primaryThreat: p.defense.primaryThreat,
      scenario: this.battle.scenario.id === 'free' ? null : { title: this.battle.scenario.definition.name, goal: withKeys(this.battle.scenario.definition.goal), state: this.battle.scenario.state, progress: this.battle.scenario.progress },
    };
  }

  /**
   * What the radar and situation pages show: own radar/IRST tracks (with course, speed, altitude, aspect, closure),
   * datalink tracks and teammates, own missiles with their time to active and to impact (from the missile's own
   * estimate of its target — what the launcher's computer models), incoming missiles the player's receivers report,
   * and the launch zone of the selected missile.
   */
  private tacticalPicture(): TacticalPicture | null {
    const p = this.playerEntity;
    if (!p) return null;
    const s = p.sensors, me = p.curr, o = p.ac.obs;
    const radarData = p.ac.data.sensors?.radar;
    const ownVel = me.quat.rotate(me.vel);
    const rel = new Vec3(), stab = { az: 0, el: 0 };
    const geometry = (pos: Vec3, vel: Vec3) => {
      Vec3.sub(pos, me.pos, rel);
      const range = Math.max(rel.length(), 1);
      // the B-scope works in the radar's stabilised frame: bearing off the heading, elevation above the horizon
      s.stabilised(rel.clone().scale(1 / range), stab);
      const u = rel.clone().scale(1 / range);
      const sp = Math.hypot(vel.x, vel.y);
      const h = sp > 1 ? new Vec3(vel.x / sp, vel.y / sp, 0) : new Vec3(1, 0, 0);
      const uh = Math.hypot(u.x, u.y) > 1e-6 ? new Vec3(u.x, u.y, 0).normalize() : h;
      // aspect: 0 when the target flies straight away from us (we are at its tail); our side of it
      const aspect = Math.acos(Math.max(-1, Math.min(1, h.dot(uh))));
      const side: 'L' | 'R' = -uh.x * -h.y + -uh.y * h.x >= 0 ? 'R' : 'L';
      return {
        az: stab.az, el: stab.el, range, dn: rel.x, de: rel.y,
        alt: -pos.z, course: Math.atan2(vel.y, vel.x), speed: sp, aspect, side,
        closure: -Vec3.sub(vel, ownVel).dot(u),
      };
    };
    // own missiles: time to active (ARH: until its seeker range) and to impact, from its target estimate
    const missiles = this.battle.missiles.filter((m) => m.owner === p).map((m) => {
      const status = m.playerStatus();
      const g = status.positionKnown ? geometry(m.pos, m.vel) : { az: NaN, range: NaN, dn: NaN, de: NaN };
      return { az: g.az, range: g.range, dn: g.dn, de: g.de, positionKnown: status.positionKnown, targetId: status.targetId, weapon: m.data.id.replace(/^aim/, '').toUpperCase(), state: status.status,
        tta: status.timeToActive ?? NaN, tti: status.timeToImpact ?? NaN };
    });
    const tofFor = (id: number) => {
      const ms = missiles.filter((m) => m.targetId === id && Number.isFinite(m.tti)).sort((a, b) => a.tti - b.tti)[0];
      if (!ms) return undefined;
      return Number.isFinite(ms.tta) && ms.tta > 0 ? `A${Math.ceil(ms.tta)}` : `T${Math.ceil(ms.tti)}`;
    };
    const tracks: TacTrack[] = s.tracks.filter((t) => t.radar || t.irst).map((t) => {
      const link = s.source === 'datalink' && s.selectedId === t.targetId ? s.selectedDatalink : null;
      const identity = link?.identity ?? t.identity;
      return {
        id: t.targetId, ...geometry(link ? s.datalinkPosition(link) : s.observationPosition(t), link?.velocity ?? t.velocity),
        radar: t.radar, irst: t.irst, datalink: !!link, donor: link?.donor.name,
        locked: s.lock === t.target || s.irstLockId === t.targetId, selected: s.selectedId === t.targetId,
        hostile: identity.affiliation === 'hostile', affiliation: identity.affiliation, quality: link?.quality ?? t.quality,
        coasting: link ? s.time - link.time > 1.5 : t.state === 'coasting', tof: tofFor(t.targetId),
      };
    });
    for (const d of s.datalink) {
      const age = s.time - d.time;
      tracks.push({ id: d.targetId, ...geometry(s.datalinkPosition(d), d.velocity), radar: false, irst: false, datalink: true, locked: false, selected: s.source === 'datalink' && s.selectedId === d.targetId,
        hostile: d.identity.affiliation === 'hostile', affiliation: d.identity.affiliation, quality: d.quality, coasting: age > 1.5, donor: d.donor.name, tof: tofFor(d.targetId) });
    }
    const friends = s.teammates.map((t) => {
      const pos = t.position.clone().addScaled(t.velocity, s.time - t.time);
      const g = geometry(pos, t.velocity);
      return { id: t.entity.id, name: t.entity.name, az: g.az, range: g.range, dn: g.dn, de: g.de, alt: g.alt, course: g.course, speed: g.speed, datalink: true };
    });
    const threats = p.defense.threats.map((t) => ({ az: s.stabilised(t.direction, { az: 0, el: 0 }).az,
      dn: t.direction.x * (Number.isFinite(t.range) ? t.range : 0), de: t.direction.y * (Number.isFinite(t.range) ? t.range : 0), range: t.range, source: t.source, kind: t.kind, stale: t.state === 'stale' }));
    const sol = p.weapons.currentSolution, weapon = p.weapons.station?.weapon;
    const target = sol.target ? tracks.find((t) => t.id === sol.target!.id) : undefined;
    const dlz = weapon && sol.target && sol.rMax > 0 ? { weapon: weapon.id, rMin: missileProfile(weapon).minRange_m, rNe: sol.rNe, rMax: sol.rMax, range: sol.range, closure: target?.closure ?? 0 } : null;
    let radar: TacticalPicture['radar'] = null;
    if (radarData) {
      const cfg = s.config.radar;
      const sub = { src: 'SRC', pd: 'RWS', tws: 'TWS', acm: '20', vertical: 'VERT', hmd: 'ACQ', vs: 'VS' }[s.mode];
      const mode = s.lock ? 'STT' : s.mode === 'acm' || s.mode === 'vertical' ? 'ACM' : s.mode === 'hmd' ? 'HMD' : 'CRM';
      // altitude covered at half the range scale by the horizon-stabilised scanned band
      const half = s.rangeScale / 2, bounds = s.scanBounds;
      const cover = (a: number) => -me.pos.z + half * Math.tan(Math.max(-1.4, Math.min(1.4, a)));
      radar = {
        name: radarData.name, on: s.radarOn, lpi: !!radarData.lpi, radarType: s.radarType,
        burnThrough_m: s.lastBurnThrough_m, jammed: s.jammedIds.size > 0,
        mode, submode: s.lock ? (s.mode === 'tws' ? 'TWS' : '') : sub,
        source: s.source, scale: s.rangeScale, az: radarData.az_deg * DEG, scanWidth: s.scanWidth, bars: s.bars,
        scanAz: s.scanAz, scanEl: s.scanEl, elevation: s.elevation, searchEl: bounds.elMax - bounds.elMin,
        cueAz: s.mode === 'acm' || s.mode === 'vertical' || s.mode === 'hmd' ? 0 : s.cueAz,
        follow: s.follow && (s.lock || s.selected) ? 'TGT' : !s.follow ? 'MAN' : '',
        scanLo: s.scanLo, scanHi: s.scanHi,
        coverTop: cover(bounds.elMax), coverBottom: Math.max(0, cover(bounds.elMin)),
        channels: new Set(this.battle.missiles.filter((m) => m.owner === p && m.supporting).map((m) => m.designatedId)).size,
        maxChannels: cfg.supportChannels,
        lockStatus: s.lockStatus,
      };
    }
    return {
      own: { heading: o.heading, alt: -me.pos.z, speed: o.V, mach: o.mach, pitch: o.pitch },
      radar, tracks, friends, missiles, threats, dlz,
      bearings: s.bearingContacts.map((c) => ({ ...c, ...s.stabilised(c.direction, { az: 0, el: 0 }), selected: c.targetId === s.selectedId })),
      datalink: { name: s.config.datalink?.name ?? null, members: s.teammates.length },
      groundObservation: this.groundMode ? (() => {
        const t = this.battle.ground.targets.find((x) => x.id === this.groundTargetId) ?? null;
        const st = this.battle.ground.selectedBomb(p, this.groundWeapon ?? undefined);
        const eoSight = !!t && !t.destroyed && this.designation(p, t.pos);
        return {
          label: t ? t.name : null,
          source: eoSight ? 'eo' as const : 'briefing' as const,
          affiliation: !t ? undefined : t.team === p.team ? 'friendly' as const : 'hostile' as const,
          status: this.guidanceStatus(p, st?.bomb ?? null),
        };
      })() : undefined,
      landmarks: [
        { name: 'BASE', kind: 'base' as const, dn: RUNWAY.north0 + RUNWAY.length / 2 * Math.cos(RUNWAY.heading) - me.pos.x,
          de: RUNWAY.east0 + RUNWAY.length / 2 * Math.sin(RUNWAY.heading) - me.pos.y, destroyed: false, selected: false },
        ...this.battle.ground.targets.map((target) => ({ name: target.name, kind: 'ground' as const,
          dn: target.pos.x - me.pos.x, de: target.pos.y - me.pos.y, destroyed: target.destroyed, selected: target.id === this.groundTargetId })),
        ...(this.battle.scenario.airMission?.snapshot().markers ?? []).map((marker) => ({ name: marker.label, kind: 'mission' as const,
          dn: marker.position[0] - me.pos.x, de: marker.position[1] - me.pos.y, radius: marker.radius_m, heading: marker.heading,
          boundary: marker.kind === 'border', destroyed: false, selected: false })),
      ],
    };
  }

  /** The radar warning receiver: emitters by platform code and level, missiles heard (active seeker) or seen (MAWS). */
  private rwrPicture(): RwrPicture | null {
    const p = this.playerEntity, rwr = p?.ac.data.sensors?.rwr;
    if (!p || !rwr) return null;
    const code = (id: string) => (/\d+/.exec(id)?.[0] ?? id.slice(0, 2)).toUpperCase();
    return {
      name: rwr.name ?? 'RWR',
      emitters: p.sensors.rwr.map((r) => ({ id: r.from.id, az: r.az, code: 'system' in r.from ? r.from.system.rwr : r.level === 'jammer' && !r.from.ac.data.sensors?.radar ? 'J' : code(r.from.ac.data.id),
        level: r.level === 'illumination' ? 'launch' : r.level === 'track' ? 'track' : r.level === 'jammer' ? 'jammer' : 'search', isNew: r.age < 3, stale: r.state === 'memory' })),
      missiles: p.defense.threats.filter((t) => t.source !== 'visual').map((t) => ({ id: t.id, az: t.az, kind: t.kind, stale: t.state === 'stale', estimatedTime: t.estimatedTime })),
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
    this.sun.intensity = m;
    this.updateCascade(m);
    const au = sh.uAmbientUp.value;
    const ma = Math.max(au.x, au.y, au.z, 1e-6);
    this.hemi.color.setRGB(au.x / ma, au.y / ma, au.z / ma);
    const ah = sh.uAmbientHorizon.value;
    this.hemi.groundColor.setRGB(ah.x * 0.35, ah.y * 0.32, ah.z * 0.25).multiplyScalar(1 / ma);
    // with the sky environment map the aircraft gets its sky light from image-based lighting instead
    this.hemi.intensity = this.scene.environment ? 0 : ma * Math.PI;
  }

  /**
   * Dynamic resolution (ResolutionController): fed the real frame intervals and the GPU's frame times; the ratio it
   * settles on is remembered for this display once it has held for 10 s. Moving the window to another display is
   * noticed within a second.
   */
  adaptResolution(rawForegroundMs: number): void {
    this.gpuTimes.length = 0;
    const epoch = this.gpuTimer?.epoch;
    this.gpuTimer?.poll(this.gpuTimes);
    if (this.gpuTimer?.epoch !== epoch && this.res.fixed === null) this.res.reprobe();
    if (this.res.frame(rawForegroundMs, this.gpuTimes, true)) {
      this.applyPixelRatio();
      this.menu.refreshGraphics();
    }
    if (this.res.fixed === null && this.res.stableFor >= 10 && Math.abs(this.savedRatio - this.res.ratio) > 1e-3) {
      this.savedRatio = this.res.ratio;
      saveAutoRatio(this.display, this.res.ratio);
    }
    this.displayTimer += rawForegroundMs / 1000;
    if (this.displayTimer > 1) {
      this.displayTimer = 0;
      this.checkDisplay();
    }
  }

  private trackFps(dt: number): void {
    this.frameTimes.push(dt * 1000);
    if (this.frameTimes.length > 240) this.frameTimes.shift();
    // the readouts twice a second (sorting the 240 samples every frame was work for a number nobody reads that often)
    if (++this.statsFrame % 30 !== 0) return;
    const avg = this.frameTimes.reduce((a, b) => a + b, 0) / this.frameTimes.length;
    this.fps = 1000 / Math.max(avg, 1e-3);
    const sorted = [...this.frameTimes].sort((a, b) => a - b);
    this.stats.frameMsAvg = avg;
    this.stats.frameMsP95 = sorted[Math.floor(sorted.length * 0.95)] ?? avg;
  }
}
