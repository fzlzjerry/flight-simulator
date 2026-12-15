/**
 * Aircraft data file schema (data/aircraft/<id>.json).
 *
 * Conventions (see docs/data-format.md):
 *  - Body frame FRD (x forward, y right, z down), origin = the file's datum point, metres.
 *  - SI units everywhere; angles in DEGREES in the file (keys end with _deg / _degs), converted at load.
 *  - Control sign convention (classic NASA): positive deflection gives a NEGATIVE moment —
 *    dh+ (TE down) → nose down, da+ (right TE down / left TE up) → left roll, dr+ (TE left) → nose left.
 *  - Every table and estimated parameter carries a `source` (id into `sources[]` or free text) and
 *    `estimated: true` when it is not taken from published data.
 */
import { z } from 'zod';
import { CombatSystemsS } from './combatSchema';

export const Vec3S = z.tuple([z.number(), z.number(), z.number()]);
const Num = z.number();
const Src = z.string().describe('source id (see sources[]) or free text');

export const SourceS = z.object({
  id: z.string(),
  title: z.string(),
  url: z.string().optional(),
  license: z.string().optional(),
  notes: z.string().optional(),
});

/** Gridded table. Data in C order (last arg varies fastest). */
export const TableS = z.object({
  args: z.array(z.string()).min(1).describe('variable names of each dimension, e.g. alpha_deg, beta_deg, mach'),
  bp: z.array(z.array(Num).min(1)).min(1),
  data: z.array(Num),
  extrapolate: z.array(z.boolean()).optional(),
  units: z.string().optional(),
  source: Src.optional(),
  estimated: z.boolean().optional(),
  notes: z.string().optional(),
});
export type TableData = z.infer<typeof TableS>;

/** Multiplier of a build-up term: variable name, linear map of a variable, or 1-D..N-D table reference. */
export const MultiplierS = z.union([
  z.string(),
  z.object({ var: z.string(), scale: Num.default(1), offset: Num.default(0) }),
  z.object({ table: z.string() }),
]);

export const TermS = z.object({
  id: z.string().optional(),
  table: z.string().optional().describe('table id; omitted → constant term'),
  constant: Num.optional(),
  scale: Num.optional(),
  mul: z.array(MultiplierS).optional(),
  /** 'static' (default) or 'rate' (depends on angular rates; tracked separately for energy diagnostics) */
  kind: z.enum(['static', 'rate', 'control']).optional(),
  source: Src.optional(),
  estimated: z.boolean().optional(),
  notes: z.string().optional(),
});
export type TermData = z.infer<typeof TermS>;

const CoefNames = ['CX', 'CY', 'CZ', 'CD', 'CL', 'CYw', 'Cl', 'Cm', 'Cn'] as const;
export const CoefNameS = z.enum(CoefNames);
export type CoefName = (typeof CoefNames)[number];

export const AeroS = z.object({
  ref: z.object({ S_m2: Num, b_m: Num, cbar_m: Num }),
  /** effector-position → aero-input mixing: aero variable = Σ gain·effector_deg */
  inputs: z.record(z.string(), z.record(z.string(), Num)),
  build: z.partialRecord(CoefNameS, z.array(TermS)),
  tables: z.record(z.string(), TableS),
  /** smooth blending to a ±180° flat-plate model outside the data range */
  highAlpha: z.object({
    validAlpha_deg: z.tuple([Num, Num]),
    validBeta_deg: z.tuple([Num, Num]),
    blend_deg: Num,
    flatPlate: z.object({
      CNmax: Num.describe('normal-force coefficient at α=90°'),
      CYmax: Num.describe('side-force coefficient at β=90°'),
      CA0: Num.describe('axial force coefficient at α=0 (skin friction)'),
      xcp_frac_cbar: z
        .union([z.tuple([Num, Num]), z.tuple([Num, Num, Num])])
        .describe('centre of pressure aft of ref point in cbar at α = 0, 90° and (optional) 180° — the reversed-flow aerodynamic centre; default mirrored about the 90° value'),
      Cmq: Num,
      Clp: Num,
      Cnr: Num,
    }),
    source: Src.optional(),
    estimated: z.boolean().optional(),
  }),
  /** global scaling knobs (calibration); defaults 1 */
  knobs: z.record(z.string(), Num).optional(),
  source: Src.optional(),
});
export type AeroData = z.infer<typeof AeroS>;

export const EffectorS = z.object({
  id: z.string(),
  kind: z.enum([
    'stabilator',
    'aileron',
    'flaperon',
    'rudder',
    'vtail',
    'canard',
    'lef',
    'tef',
    'levcon',
    'speedbrake',
    'tvc',
    'other',
  ]),
  min_deg: Num,
  max_deg: Num,
  rate_degs: Num,
  tau_s: Num,
  source: Src.optional(),
  estimated: z.boolean().optional(),
});

const ThrustTableS = z.object({
  model: z.literal('table'),
  idle: z.string(),
  mil: z.string(),
  max: z.string(),
  source: Src.optional(),
  estimated: z.boolean().optional(),
});
const ThrustLapseS = z.object({
  model: z.literal('lapse'),
  sls: z.object({ idle_N: Num, mil_N: Num, max_N: Num }),
  throttleRatio: Num,
  installFactor: Num,
  source: Src.optional(),
  estimated: z.boolean().optional(),
});

export const EngineS = z.object({
  id: z.string(),
  pos_m: Vec3S.describe('thrust application point (nozzle exit), body frame'),
  axis: Vec3S.describe('thrust direction with zero TVC, body frame'),
  thrust: z.discriminatedUnion('model', [ThrustTableS, ThrustLapseS]),
  /** Stevens & Lewis style power-level dynamics */
  spool: z.object({
    model: z.literal('stevens-lewis'),
    /** time-constant scale (1 = F-16 F100 behaviour); >1 slower */
    timeScale: Num.default(1),
    /** throttle lever position that maps to MIL power (power level 50). Reserved: the engine maps MIL to
     * `propulsion.throttle.abDetent` (every file has 1 here) */
    milLever: Num.default(1),
  }),
  /** `minStage` is reserved (not read: the afterburner model is continuous from light-off) */
  afterburner: z.object({ lightOffDelay_s: Num, minStage: Num.default(0) }),
  tsfc: z.object({
    dry_kgPerNs: Num,
    ab_kgPerNs: Num,
    machSlope: Num.describe('fractional TSFC increase per unit Mach'),
    thetaExp: Num.describe('exponent on temperature ratio θ'),
    source: Src.optional(),
    estimated: z.boolean().optional(),
  }),
  nozzle: z.object({
    radius_m: Num,
    areaRatio: z.object({ idle: Num, mil: Num, maxAB: Num }).describe('exit area relative to max (visual)'),
  }),
  tvc: z
    .object({
      /** effector id of the actuator deflecting the nozzle in its (canted) pitch plane */
      pitchEffector: z.string(),
      /** effector id of the second (yaw) axis, if any */
      yawEffector: z.string().nullable(),
      /** vectoring plane cant about the thrust axis (Su-57 style canted single-plane nozzles), deg; 0 = pure pitch */
      planeCant_deg: Num.default(0),
      /**
       * swivel pivot (body frame): the thrust point `pos_m` rotates about it with the pitch deflection — a swivelling
       * nozzle whose exit moves (F-35B three-bearing swivel module); absent = the deflection only turns the thrust
       */
      pivot_m: Vec3S.optional(),
      source: Src.optional(),
      estimated: z.boolean().optional(),
    })
    .nullable(),
  rotorH_kgm2s: Num.describe('engine rotor angular momentum at MIL, along thrust axis'),
  source: Src.optional(),
});

/**
 * STOVL lift system (F-35B style): when converted, the engine's power drives a lift fan behind the cockpit, its main
 * nozzle swivels down (the engine's TVC pitch effector) and bleed air feeds two roll posts. Total vertical thrust at
 * MIL power is `lift_N` × (engine dry thrust / its sea-level-static MIL thrust), split by `shares`; no afterburner
 * while converted.
 */
export const StovlS = z.object({
  engine: z.string().describe('id of the engine driving the lift system (its TVC pitch effector is the swivel nozzle)'),
  lift_N: Num.describe('total vertical thrust of the converted system at MIL power, sea level static'),
  shares: z.object({ fan: Num, main: Num, rollPosts: Num }).describe('fractions of the total from the lift fan, the swivelled main nozzle and both roll posts'),
  liftFan_m: Vec3S.describe('lift-fan thrust point (body frame); thrust along body −z'),
  rollPost_m: Vec3S.describe('right roll post (body frame; the left one mirrored in y); thrust along body −z'),
  splitEffector: z.string().describe('pitch control: moves thrust between the lift fan and the main nozzle (+ = more fan, nose up)'),
  splitGain: Num.describe('share of the total moved from the main nozzle to the fan at the split effector’s positive limit'),
  rollPostEffector: z.string().describe('roll control: differential roll-post thrust (+ = more on the left post, right wing down; ±limit = all on one post)'),
  conversion_s: Num.describe('time to convert either way (doors, clutch)'),
  convertMaxSpeed_ms: Num.describe('conversion either way allowed below this true airspeed'),
  source: Src.optional(),
  estimated: z.boolean().optional(),
});

export const PropulsionS = z.object({
  engines: z.array(EngineS).min(1),
  throttle: z.object({ abDetent: Num, max: Num }),
  tables: z.record(z.string(), TableS).optional(),
  stovl: StovlS.optional(),
});

export const MassS = z.object({
  empty_kg: Num,
  cgEmpty_m: Vec3S,
  inertiaEmpty_kgm2: z.object({ Ixx: Num, Iyy: Num, Izz: Num, Ixz: Num }),
  fixed: z.array(z.object({ id: z.string(), mass_kg: Num, pos_m: Vec3S })),
  fuelTanks: z.array(
    z.object({
      id: z.string(),
      capacity_kg: Num,
      pos_m: Vec3S,
      /** distributed inertia per kg of fuel about the tank centroid (kg·m²/kg) */
      inertiaPerKg_m2: Vec3S.optional(),
    }),
  ),
  defaultFuelFraction: Num,
  source: Src.optional(),
  estimated: z.boolean().optional(),
  notes: z.string().optional(),
});

/** Linear schedule δ = Σ k_i·x_i + bias, optionally through a first-order lead/lag, clamped. */
export const ScheduleS = z.object({
  effectors: z.array(z.string()),
  type: z.enum(['linear', 'table']),
  terms: z.record(z.string(), Num).optional().describe('variable → gain (linear type)'),
  bias_deg: Num.optional(),
  table: z.string().optional(),
  leadLag: z.object({ lead_s: Num, lag_s: Num }).optional().describe('(lead·s+1)/(lag·s+1) on the alpha term'),
  min_deg: Num,
  max_deg: Num,
  groundValue_deg: Num.optional(),
  source: Src.optional(),
  estimated: z.boolean().optional(),
});

export const FcsS = z.object({
  type: z.enum(['fbw-ndi']),
  limits: z.object({
    nzMax: Num,
    nzMin: Num,
    alphaMax_deg: Num,
    /** optional α limit vs Mach (args: mach) overriding alphaMax_deg */
    alphaMaxTable: z.string().optional(),
    /** g-command reduction above α thresholds: Nz_lim(α) = nzMax − Σ slope·max(0, α−α0) */
    alphaGReduction: z.array(z.object({ alpha_deg: Num, slope_g_per_deg: Num })).optional(),
    alphaLimiterSwitchable: z.boolean(),
    /** the switch is a game feature: the real FCS cannot turn its AoA limiter off (menu label only) */
    alphaLimiterSwitchGameOnly: z.boolean().optional(),
    alphaMaxLimiterOff_deg: Num,
    /** pitch-rate limit (deg/s) with the α limiter switched off (post-stall manoeuvres); default pitch.qMax_degs */
    qMaxLimiterOff_degs: Num.optional(),
    /** positive load-factor limit with the gear down (stick gradient and G limiter blend with gear position) */
    nzMaxGearDown: Num.optional(),
    /** α the Mouse-Aim instructor plans to (default: the FCS limit); post-stall flight is left to Full Real */
    mouseAimAlphaMax_deg: Num.optional(),
    /** on-speed approach α (deg): the centre of the HUD's approach bracket with the gear down (default 12) */
    approachAlpha_deg: Num.optional(),
    betaMax_deg: Num,
    source: Src.optional(),
  }),
  pitch: z.object({
    /** inner loop (pitch-rate) bandwidth rad/s */
    kq: Num,
    /** outer loop (Nz / G-limiter) closed-loop bandwidth, rad/s — gain is scheduled from the current lift slope */
    wnz: Num,
    /** α-limiter proportional gain (rad/s per rad) */
    kalpha: Num,
    /** max commanded pitch rate (deg/s) */
    qMax_degs: Num,
    /** C*-like velocity floor for g→q conversion (m/s) */
    vMin_ms: Num,
  }),
  roll: z.object({
    kp: Num,
    pMax_degs: Num,
    /** optional pMax scaling vs dynamic pressure (args: qbar) */
    pMaxQbarTable: z.string().optional(),
    /** optional pMax scaling vs alpha (args: alpha_deg) */
    pMaxAlphaTable: z.string().optional(),
  }),
  yaw: z.object({
    kr: Num,
    kbeta: Num,
    /** pedal → β command (deg at full pedal) */
    betaCmdMax_deg: Num,
    /** pilot yaw authority fades between these α (deg) */
    pedalFade_deg: z.tuple([Num, Num]).optional(),
  }),
  /** virtual channel → effector gains (deg of effector per unit channel command) */
  allocation: z.object({
    roll: z.record(z.string(), Num),
    pitch: z.record(z.string(), Num),
    yaw: z.record(z.string(), Num),
    speedbrake: z.record(z.string(), Num).optional(),
    flap: z.record(z.string(), Num).optional(),
  }),
  /** virtual channel limits in channel units */
  channelLimits: z.object({ roll: z.tuple([Num, Num]), pitch: z.tuple([Num, Num]), yaw: z.tuple([Num, Num]) }),
  schedules: z.array(ScheduleS).optional(),
  /** descriptive only: the allocation uses every thrust-vectoring effector the file defines, all the time ('always'
   * where TVC exists, 'none' where it does not); 'whenSaturated' is not implemented */
  tvcBlend: z.enum(['none', 'always', 'whenSaturated']).optional(),
  /**
   * STOVL hover law (aircraft with `propulsion.stovl`): converted and slow, the stick commands ground velocity
   * (forward/back, sideways; centred = hold position) flown by tilting the jet, the pedals yaw rate (centred = hold
   * heading), the `climb` input vertical speed flown by the engine power (the pilot's throttle is then ignored);
   * it hands over to the conventional law across `hoverBlend_ms`. The main nozzle angle is scheduled with airspeed.
   */
  stovl: z
    .object({
      hoverBlend_ms: z.tuple([Num, Num]).describe('hover mode entered below the first true airspeed, left above the second (the laws blend over ~1 s)'),
      vFwdMax_ms: Num.describe('forward ground speed commanded at full forward stick'),
      vBackMax_ms: Num.describe('backward ground speed at full aft stick'),
      vLatMax_ms: Num.describe('sideways ground speed at full roll stick'),
      kVel: Num.describe('velocity error → acceleration (1/s)'),
      accelMax_ms2: Num.describe('horizontal acceleration limit (sets the largest tilt)'),
      kAtt: Num.describe('attitude error → body rate (rad/s per rad)'),
      yawRateMax_degs: Num,
      kHeading: Num.describe('heading error → yaw rate (1/s) while the pedals are centred'),
      vsMax_ms: Num.describe('vertical speed at full climb input'),
      stopDist_m: Num.describe('full descent input: the sink rate that 60 % of the thrust margin stops in this distance, or in a quarter of the height if more (let go, the jet stops within about it)'),
      kVs: Num.describe('vertical speed error → vertical acceleration (1/s)'),
      kiVs: Num.describe('integral of the vertical speed error (1/s²)'),
      touchdown_ms: Num.describe('sink rate at the wheels (near the ground the descent eases to it)'),
      swivel: z.object({ v_ms: z.tuple([Num, Num]), deg: z.tuple([Num, Num]) }).describe('main nozzle angle vs true airspeed (converted)'),
      source: Src.optional(),
      estimated: z.boolean().optional(),
    })
    .optional(),
  source: Src.optional(),
  notes: z.string().optional(),
});

export const GearUnitS = z.object({
  id: z.string(),
  attach_m: Vec3S.describe('strut top / attachment point, body frame'),
  stroke_m: Num,
  length_m: Num.describe('uncompressed length from attach point to wheel contact'),
  k_Npm: Num,
  c_Nspm: Num,
  tireRadius_m: Num,
  steerMax_deg: Num.default(0),
  brake: z.boolean(),
  rollingFriction: Num,
  brakeFriction: Num,
  lateralFriction: Num,
});

/** a brake parachute (or a pair streamed together): see sim/gear/DragChute */
export const DragChuteS = z.object({
  /** canopy area of one parachute (m²) and how many are streamed together */
  area_m2: Num,
  count: z.number().int().positive().default(1),
  /** drag coefficient on the canopy area (cruciform ≈ 0.6) */
  cd: Num,
  /** the highest speed it may be streamed at (m/s); beyond it the chute tears away */
  maxSpeed_ms: Num,
  /** where the risers attach (body frame, datum-relative, m) and how far behind it the canopy rides */
  attach_m: Vec3S,
  riser_m: Num.default(12),
  source: Src.optional(),
  estimated: z.boolean().optional(),
});
export type DragChuteData = z.infer<typeof DragChuteS>;

export const GearS = z.object({
  units: z.array(GearUnitS),
  retractTime_s: Num,
  /** touchdown sink rate (m/s) above which the landing counts as a crash (gear structural limit) */
  maxSinkRate_ms: Num.default(4),
  /** nose-wheel steering authority: full below fade[0] m/s ground speed, `nwsHighSpeed` above fade[1] */
  nwsFade_ms: z.tuple([Num, Num]).default([8, 40]),
  nwsHighSpeed: Num.default(0.15),
  dragArea_m2: Num.describe('ΔCD·S when fully extended'),
  dragChute: DragChuteS.optional(),
  source: Src.optional(),
  estimated: z.boolean().optional(),
});

export const ModelNodeS = z.object({
  node: z.union([z.string(), z.array(z.string())]).describe('node name(s) in the GLB'),
  /** hinge axis as two points (model space) — the mesh is re-parented under a pivot on this line */
  hinge: z.tuple([Vec3S, Vec3S]).optional(),
  /**
   * what drives it: effector id, 'gear', 'gearDoor', 'nozzleArea', 'tvcPitch', 'tvcYaw', 'canopy', 'stovl' (lift
   * system conversion 0..1), 'liftFan' (lift fan speed 0..1: converted × engine spool), or
   * 'gearCompression:<gear unit id>' (strut compression in metres, for a `translate_m` along the strut)
   */
  drive: z.string(),
  /** gain from drive value to rotation (deg per deg for effectors, deg per unit for 0..1 drives) */
  gain: Num.default(1),
  /** drive sub-range mapped to [0,1] for staged animations (gear legs, doors) */
  range: z.tuple([Num, Num]).optional(),
  /**
   * for 0..1 drives: rotation (deg) away from the modelled pose. Gear parts are modelled EXTENDED, so the
   * rotation is angle·(1 − t) (zero at gear = 1); every other 0..1 drive (canopy, …) uses angle·t.
   */
  angle_deg: Num.optional(),
  /** translation drive (model space metres at drive=1) instead of rotation */
  translate_m: Vec3S.optional(),
  /** scale drive (nozzle): uniform scale at drive 0 and 1 (the hinge, if any, is then only the scale axis) */
  scale: z.tuple([Num, Num]).optional(),
  /** continuous rotation about the hinge (a fan) at this rate (deg/s) × the drive value; hidden while the drive is 0 */
  spinRate_degs: Num.optional(),
});

/**
 * Where a visual model draws a planform surface when that differs from the (estimated) aero planform: geometry
 * fields replacing the planform's, and/or an offset of the root leading edge (m, body frame). Vapour sheets and
 * wingtip vortices follow the drawn surface; the flight model always uses the planform as is.
 */
export const DrawnSurfaceS = z.object({
  rootLE_m: Vec3S.optional(),
  rootChord_m: Num.optional(),
  tipChord_m: Num.optional(),
  span_m: Num.optional(),
  sweepLE_deg: Num.optional(),
  dihedral_deg: Num.optional(),
  offset_m: Vec3S.optional(),
  source: z.string().optional(),
});

export const ModelS = z.object({
  path: z.string(),
  license: z.string(),
  source: z.string().optional(),
  /**
   * model space → body FRD. `axes[i]` names the model axis (with sign) that becomes body axis i,
   * e.g. ["-x","-z","-y"] for FlightGear AC3D (x aft, y up, z left). Then scale, then offset (body, m).
   */
  transform: z.object({
    axes: z.tuple([z.string(), z.string(), z.string()]),
    scale: Num,
    offset_m: Vec3S,
  }),
  nodes: z.record(z.string(), ModelNodeS),
  hide: z.array(z.string()).optional().describe('nodes to hide (e.g. cockpit interior, pilot, external stores)'),
  /**
   * nozzle petals without authored hinges: each listed node is hinged at load on its forward edge about the
   * ring tangent and opens outward by `openDeg` with the nozzle-area drive (0 = MIL-closed … 1 = full AB)
   */
  petals: z.object({ nodes: z.array(z.string()), openDeg: Num, source: z.string().optional() }).optional(),
  /** the materials carry their own PBR values (skip the heuristic pass made for converted AC3D materials) */
  authoredPbr: z.boolean().optional(),
  /**
   * paint (converted models whose textures were drawn for looks, not reflectance): the texture is scaled to the real
   * paint's mean reflectance (`albedoScale` = target ÷ the texture's mean linear luminance) and given its roughness
   */
  paint: z.object({ albedoScale: Num, roughness: Num.optional(), maxAlbedo: Num.optional(), source: Src }).optional(),
  /** canopy glazing: tint (linear rgb — gold for the ITO-coated, radar-reflective canopies) */
  canopy: z.object({ tint: z.tuple([Num, Num, Num]), source: Src }).optional(),
  /** where this model draws planform surfaces (effects tied to a surface follow it; see DrawnSurfaceS) */
  drawnSurfaces: z.record(z.string(), DrawnSurfaceS).optional(),
});

const SurfaceS = z.object({
  id: z.string(),
  kind: z.enum(['wing', 'htail', 'vtail', 'canard', 'lex', 'levcon', 'ventral']),
  rootLE_m: Vec3S.describe('root chord leading edge (body frame), right-side surface'),
  rootChord_m: Num,
  tipChord_m: Num,
  span_m: Num.describe('semi-span (paired) or height (vertical)'),
  sweepLE_deg: Num,
  dihedral_deg: Num.describe('dihedral for horizontal surfaces; cant from vertical for vtails'),
  thickness: Num.describe('t/c'),
  mirrored: z.boolean(),
  controls: z
    .array(
      z.object({
        effector: z.string(),
        side: z.enum(['R', 'L']),
        span: z.tuple([Num, Num]).describe('fraction of span'),
        chord: Num.describe('chord fraction of the control (TE: from TE; LE: from LE; 1 = all-moving)'),
        edge: z.enum(['te', 'le', 'all']),
      }),
    )
    .optional(),
});

export const PlanformS = z.object({
  surfaces: z.array(SurfaceS),
  fuselage: z.object({
    stations: z.array(z.object({ x_m: Num, width_m: Num, height_m: Num, zc_m: Num, n: Num.default(2.5) })),
  }),
  nozzles: z.array(z.object({ pos_m: Vec3S, radius_m: Num, length_m: Num })),
  intakes: z.array(z.object({ pos_m: Vec3S, width_m: Num, height_m: Num, length_m: Num })).optional(),
  canopy: z.object({ pos_m: Vec3S, length_m: Num, width_m: Num, height_m: Num }).optional(),
});

export const GeometryS = z.object({
  length_m: Num,
  span_m: Num,
  height_m: Num,
  wingArea_m2: Num,
  mac_m: Num,
  aeroRefPoint_m: Vec3S,
  pilotEye_m: Vec3S,
  /** points checked against terrain for crash detection (nose, tails, wingtips, nozzles, belly) */
  contactPoints_m: z.array(Vec3S),
  planform: PlanformS.optional(),
  source: Src.optional(),
});

const ProcSectionS = z.object({
  x_m: Num,
  /** section points [y, z] (body frame, m); see ProcBodyS.form for their order */
  pts: z.array(z.tuple([Num, Num])).min(2),
});

const ProcBodyS = z.object({
  id: z.string(),
  /**
   * 'half': points run from the top centreline (y = 0) round the right side (y ≥ 0) to the bottom centreline
   * and are mirrored — a body symmetric about y = 0 (fuselage). 'loop': a closed loop of points (pods, booms).
   */
  form: z.enum(['half', 'loop']).default('half'),
  /** point indices that are sharp edges (chines) along the whole body; every section has the same number of points */
  creases: z.array(z.number().int()).default([]),
  /** also build a copy mirrored to the left (y → −y): paired pods */
  mirrored: z.boolean().default(false),
  material: z.enum(['paint', 'panel', 'dark', 'metal']).default('paint'),
  sections: z.array(ProcSectionS).min(2),
});

/**
 * Procedural visual model (visual only — nothing here reaches the flight model): lofted bodies with chines,
 * canopy, open intakes, nozzle styling, paint, and per-surface placement offsets of the planform surfaces
 * (where the estimated aero planform and the reference drawing disagree on a surface's position).
 */
export const ProceduralS = z.object({
  source: Src.optional(),
  bodies: z.array(ProcBodyS),
  canopy: z
    .object({
      /** half sections from the top centreline down to the sill (open at the bottom) */
      sections: z.array(ProcSectionS).min(2),
      /** frame bows across the canopy at these stations (m) */
      frames_m: z.array(Num).default([]),
    })
    .optional(),
  intakes: z
    .array(
      z.object({
        /** inlet lip polygon, right side, [x, y, z] per vertex in order round the opening (swept/slanted lips) */
        lip: z.array(Vec3S).min(3),
        /** lip wall thickness, visible duct depth, outer shell length aft of the lip (m) */
        wall_m: Num,
        depth_m: Num,
        aft_m: Num,
        mirrored: z.boolean().default(true),
      }),
    )
    .optional(),
  nozzles: z
    .object({
      /** number of external petals (serrated trailing edge), serration depth (m), exit radius / planform radius */
      petals: z.number().int().min(6),
      serration_m: Num,
      exitScale: Num.default(1),
    })
    .optional(),
  /** visual placement offsets (m, body frame) per planform surface id */
  surfaceOffsets_m: z.record(z.string(), Vec3S).optional(),
  paint: z
    .object({
      base: z.string(),
      panel: z.string().optional(),
      metalness: Num.default(0.1),
      roughness: Num.default(0.55),
      /** canopy tint (hex) and opacity */
      glass: z.string().optional(),
      glassOpacity: Num.default(0.55),
    })
    .optional(),
});

export const PerfTargetS = z.object({
  id: z.string(),
  metric: z.enum(['vmaxLevel', 'stallAlpha', 'sustainedTurnRate', 'instantTurnRate', 'climbRate', 'supercruise', 'alphaLimit']),
  level: z.enum(['A', 'R']).describe('A = hard ≤15% acceptance, R = report only'),
  alt_m: Num.optional(),
  mach: Num.optional(),
  value: Num,
  unit: z.string(),
  condition: z
    .object({
      mass_kg: Num.optional(),
      fuelFraction: Num.optional(),
      throttle: z.enum(['max', 'mil']).optional(),
      loadFactor: Num.optional(),
    })
    .optional(),
  tol: Num.default(0.15),
  /** 'value': |model/target − 1| ≤ tol; 'atLeast': model ≥ (1 − tol)·target (published figure is a minimum) */
  compare: z.enum(['value', 'atLeast']).default('value'),
  source: Src,
  notes: z.string().optional(),
});

/**
 * Weapon stations (where each store sits and how it leaves), bays (their doors open for a launch: drag and radar
 * cross-section while open), named loadouts (station → weapon id, weapons in data/weapons/) and the gun.
 */
const StoresS = z.object({
  stations: z.array(
    z.object({
      id: z.string(),
      /** the store's reference point (its centre), body frame (m) */
      pos_m: Vec3S,
      /** internal carriage: the bay it is in */
      bay: z.string().optional(),
      /** off a rail (forward), ejected downward, or swung out of a side bay on a trapeze arm first */
      launch: z.enum(['rail', 'eject', 'trapeze']),
      /** weapon ids (or `<rack>:<n>x<id>` multi-rack specs) it can carry */
      types: z.array(z.string()),
      /** drawn pylon above the store up to the wing (m), for stations the 3-D model has no pylon for */
      pylon_m: Num.optional(),
      /** residual drag area (m²) when an external pylon remains mounted after releasing its store */
      pylonDragArea_m2: Num.optional(),
      /** residual radar cross-section (m²) when an external pylon remains mounted after releasing its store */
      pylonRcs_m2: Num.optional(),
    }),
  ),
  bays: z
    .array(
      z.object({
        id: z.string(),
        /** time to open or close (s) */
        open_s: Num,
        /** drag area (m²) and radar cross-section added (m²) while fully open */
        dragArea_m2: Num,
        rcsOpen_m2: Num,
      }),
    )
    .default([]),
  /** named loadouts: station id → weapon id */
  loadouts: z.record(z.string(), z.record(z.string(), z.string())),
  defaultLoadout: z.string(),
  gun: z.object({ type: z.string(), pos_m: Vec3S, rounds: z.number().int() }).optional(),
  source: Src,
  estimated: z.boolean().optional(),
});

/**
 * Signatures: radar cross-section by aspect (m², interpolated in log between the six principal directions; stores and
 * open bays add theirs) and infrared intensity relative to a single-engine fighter at military power seen from
 * behind (the reference the IR seekers' and IRSTs' ranges are given for).
 */
const SignatureS = z.object({
  rcs_m2: z.object({ front: Num, side: Num, rear: Num, top: Num, bottom: Num }),
  /** Optional stealth edge-alignment specular spikes (azimuth deg off nose, Gaussian half-width deg, dB boost). */
  lobes: z.array(z.object({ az_deg: Num, width_deg: Num, gain_dB: Num })).optional(),
  /** RCS multiplier by radar frequency band relative to X-band (1.0); stealth shaping/RAM degrades in S/VHF bands. */
  bandFactor: z.object({ x: Num.default(1), s: Num.default(1), vhf: Num.default(1) }).optional(),
  ir: z.object({
    /** per engine at military power from behind, relative; idle and full afterburner relative to that */
    mil: Num,
    idle: Num,
    ab: Num,
    /** seen from ahead / abeam relative to from behind (nozzles hidden by the airframe, cooler) */
    front: Num,
    side: Num,
    /** aerodynamic skin-heating emissivity factor (1 = standard airframe; <1 = IR-suppressed coating) */
    skinScale: Num.optional(),
  }),
  source: Src,
  estimated: z.boolean().optional(),
});

/** Sensors: the radar (detection range for a reference RCS, scan limits, low-probability-of-intercept), IRST, RWR. */
const SensorsS = z.object({
  radar: z
    .object({
      name: z.string(),
      /** antenna architecture: mechanically scanned (MSA) or active electronically scanned array (AESA) */
      type: z.enum(['msa', 'aesa']).optional(),
      /** operating frequency band (X-band for fighter FCRs; S/VHF for low-band search radars) */
      band: z.enum(['x', 's', 'vhf']).optional(),
      /** detection range (km) of a target of `refRcs_m2`; other targets scale with (σ/σref)^¼ */
      range_km: Num,
      refRcs_m2: Num,
      /** search volume half-angles (deg) */
      az_deg: Num,
      el_deg: Num,
      /** pulse-Doppler clutter notch: looking down, targets with a ground-relative radial speed below this are lost (m/s) */
      notch_ms: Num,
      /** how many targets track-while-scan holds */
      tracks: z.number().int(),
      /** low probability of intercept (AESA): RWRs hear it only at a fraction of the usual range */
      lpi: z.boolean(),
      /** continuous LPI emission reduction factor for RWR detection (1 = conventional MSA, ~0.2–0.45 = AESA LPI) */
      lpiFactor: Num.optional(),
      /** electronic counter-countermeasures processing gain factor (1 = legacy MSA, 2–4 = modern frequency-agile AESA) */
      eccm: Num.optional(),
      /** optional side-looking cheek AESA arrays (Su-57 N036B): extended azimuth half-angle (deg) and range scale */
      cheekAz_deg: Num.optional(),
      cheekRangeScale: Num.optional(),
      /** optional low-frequency wing-root L-band / VHF anti-stealth radar array (Su-57 N036L) */
      lBand: z.object({
        name: z.string(),
        range_km: Num,
        az_deg: Num,
        el_deg: Num.default(30),
        band: z.enum(['s', 'vhf']).default('vhf'),
      }).optional(),
    })
    .optional(),
  irst: z
    .object({
      name: z.string(),
      /** detection range (km) of the reference IR source (single-engine fighter, military power, from behind) */
      range_km: Num,
      az_deg: Num,
      el_deg: Num,
      /** laser rangefinder reach (km); beyond this, passive angular/TMA ranging carries larger range uncertainty */
      laserRange_km: Num.optional(),
    })
    .optional(),
  /** radar warning receiver: hears a radar out to `sensitivity` × that radar's own detection range of it (LPI: less) */
  rwr: z.object({
    name: z.string().optional(),
    sensitivity: Num,
    lpiIntercept: Num.optional(),
    /** max elevation magnitude (deg) before fuselage/wing blind cone masks emissions */
    elLimit_deg: Num.optional(),
    /** radar frequency bands the receiver can intercept */
    bands: z.array(z.enum(['x', 's', 'vhf'])).optional(),
  }).optional(),
  source: Src,
  estimated: z.boolean().optional(),
});

export const AircraftS = z.object({
  $schema: z.string().optional(),
  id: z.string(),
  name: z.string(),
  origin: z.string(),
  description: z.string().optional(),
  sources: z.array(SourceS),
  geometry: GeometryS,
  mass: MassS,
  propulsion: PropulsionS,
  effectors: z.array(EffectorS),
  aero: AeroS,
  fcs: FcsS,
  gear: GearS,
  model: ModelS.optional(),
  /**
   * the generic cockpit's type details (cockpit view): stick, windscreen frame, panel colour (linear rgb); the
   * helmet colour of the pilot figure seen through the canopy from outside (linear rgb)
   */
  cockpit: z.object({
    stick: z.enum(['side', 'center']),
    windscreenFrame: z.boolean(),
    panel: z.tuple([Num, Num, Num]),
    helmet: z.tuple([Num, Num, Num]).optional(),
    source: Src,
  }).optional(),
  /** procedural visual model description (aircraft without a licensable 3-D model) */
  procedural: ProceduralS.optional(),
  effects: z
    .object({
      wingtips_m: z.array(Vec3S).optional(),
      vaporSurfaces: z.array(z.string()).optional(),
      /** the white rear position light (body frame, m); default just behind the nozzles on the centre line */
      tailLight_m: Vec3S.optional(),
    })
    .optional(),
  hud: z.object({ units: z.enum(['metric', 'imperial']).optional() }).optional(),
  stores: StoresS.optional(),
  signature: SignatureS.optional(),
  sensors: SensorsS.optional(),
  avionics: CombatSystemsS.optional(),
  performanceTargets: z.array(PerfTargetS),
  calibration: z
    .object({ knobs: z.record(z.string(), Num), notes: z.string().optional(), tool: z.string().optional() })
    .optional(),
});
export type AircraftData = z.infer<typeof AircraftS>;
/** what a data file may contain before defaults are applied (tools that write data files use this) */
export type AircraftInput = z.input<typeof AircraftS>;
