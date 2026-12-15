/**
 * Weapon data files (`data/weapons/<id>.json`): missiles, guns, equipment and explicitly fictional game bombs. Everything the stores, the missile
 * physics, the seekers and the HUD need; nothing about a weapon type is written in code.
 */
import { z } from 'zod';

const Num = z.number();
const Src = z.string();

/** a fin set (cruciform unless `count` says otherwise): root at `x_m` aft of the nose */
const FinS = z.object({
  /** span of one fin from the body surface (m) */
  span_m: Num,
  rootChord_m: Num,
  tipChord_m: Num,
  /** root-chord leading edge, aft of the nose (m) */
  x_m: Num,
  count: z.number().int().default(4),
  /** lattice (grid) fins: drawn and treated as lattice */
  lattice: z.boolean().optional(),
});

export const MissileS = z.object({
  $schema: z.string().optional(),
  id: z.string(),
  name: z.string(),
  kind: z.literal('missile'),
  /** terminal guidance: infrared, active radar, semi-active radar (needs the launcher's radar lock) */
  seekerType: z.enum(['ir', 'arh', 'sarh']),
  mass_kg: Num,
  length_m: Num,
  diameter_m: Num,
  fins: z.object({ tail: FinS, mid: FinS.optional(), canard: FinS.optional() }),
  /** body colour for the procedural model (hex) */
  colour: z.string().default('#e4e6e8'),
  /** painted marking bands, measured from the nose (MIL-STD-1168 on US missiles: yellow warhead, brown rocket motor) */
  bands: z.array(z.object({ from_m: Num, to_m: Num, colour: z.string() })).optional(),
  bandsSource: z.string().optional(),
  motor: z.object({
    /** thrust phases in order (boost, sustain, a second pulse with its delay …) */
    phases: z.array(z.object({ thrust_N: Num, duration_s: Num, delay_s: Num.default(0) })),
    propellant_kg: Num,
    /** smoke trail density: high for older composite propellants, low for "smokeless" */
    smoke: z.enum(['low', 'high']),
  }),
  aero: z.object({
    /** zero-lift drag coefficient vs Mach, on the body cross-section, [mach, cd0] pairs; × 1.3 coasting (base drag) */
    cd0: z.array(z.tuple([Num, Num])),
    /** normal-force slope (per rad) on the cross-section and its centre of pressure aft of the nose (m) */
    cnAlpha_perRad: Num,
    xcp_m: Num,
    /** fin control: normal force per rad of fin deflection on the cross-section, its position aft of the nose (m) */
    cnDelta_perRad: Num,
    xFin_m: Num,
    finMax_deg: Num,
    /** thrust vectoring (jet vanes) during the burn: deflection limit (deg), 0 = none */
    tvc_deg: Num.default(0),
    /** pitch/yaw damping derivative (per rad of q·d/2V) */
    cmq: Num,
  }),
  /** structural / autopilot load limit (g) */
  maxG: Num,
  /** total time the guidance and power last (s) */
  life_s: Num,
  seeker: z.object({
    /** half-angle of the field of regard (gimbal limit, deg) and of the instantaneous field of view (deg) */
    gimbal_deg: Num,
    fov_deg: Num,
    /** acquisition range: IR — against a military-power fighter from behind; radar — against 5 m² (m) */
    range_m: Num,
    /** gimbal tracking rate limit (deg/s) */
    trackRate_degs: Num,
    /** counter-countermeasures 0..1 (flare / chaff rejection) */
    ccm: Num,
  }),
  guidance: z.object({
    /** proportional navigation constant */
    pn: Num,
    /** long shots: climb this much (deg) above the line of sight beyond `loftRange_m` */
    loft_deg: Num.default(0),
    loftRange_m: Num.default(Infinity),
    /** mid-course updates from the launcher's sensors/network (ARH and 4th-gen IR LOAL) */
    datalink: z.boolean().default(false),
    /** datalink directionality: none, one-way uplink (AIM-120C / AIM-9X Block II), or two-way (AIM-120D / PL-15 / R-77M) */
    datalinkMode: z.enum(['none', 'one-way', 'two-way']).optional(),
    /** midcourse inertial navigation type: none, pure INS, or GNSS-aided INS */
    navigation: z.enum(['none', 'ins', 'gps-ins']).optional(),
  }),
  fuze: z.object({ proximity_m: Num, armTime_s: Num }),
  warhead: z.object({ mass_kg: Num, lethalRadius_m: Num }),
  /** carried externally: drag area (m²) and radar cross-section added (m²) */
  carriage: z.object({ dragArea_m2: Num, rcs_m2: Num }),
  /** launch envelope for the HUD (m): minimum, maximum against a non-manoeuvring head-on target at 10 km altitude */
  envelope: z.object({ rMin_m: Num, rMax_m: Num }),
  source: Src,
  estimated: z.boolean().optional(),
});

export const GunS = z.object({
  $schema: z.string().optional(),
  id: z.string(),
  name: z.string(),
  kind: z.literal('gun'),
  calibre_mm: Num,
  rate_rpm: Num,
  muzzleVelocity_ms: Num,
  projectileMass_kg: Num,
  /** projectile drag coefficient (on its cross-section) */
  cd: Num,
  /** dispersion (mrad, one sigma) */
  dispersion_mrad: Num,
  /** damage per hit (relative: 1 = one 20 mm high-explosive round) */
  damage: Num,
  /** every n-th round a tracer */
  tracerEvery: z.number().int(),
  source: Src,
  estimated: z.boolean().optional(),
});

export const EquipmentS = z.object({
  $schema: z.string().optional(), id: z.string(), name: z.string(), kind: z.literal('equipment'),
  /** jammer pod, external fuel tank, external gun pod (e.g. F-35B GPU-9/A), HTS sensor pod, IRST pod, or targeting pod */
  role: z.enum(['jammer', 'fuel', 'gun-pod', 'hts', 'irst-pod', 'tgp']),
  mass_kg: z.number().positive(), length_m: z.number().positive(), diameter_m: z.number().positive(),
  carriage: z.object({ dragArea_m2: z.number().nonnegative(), rcs_m2: z.number().nonnegative() }),
  fuel_kg: z.number().positive().optional(),
  /** the carriage load-factor limit it imposes on the aircraft (g) */
  limit_g: z.number().positive().optional(),
  /** jettisoning this store drops its stealth pylon too, restoring clean RCS & drag (e.g. F-22A LDTP) */
  jettisonWithPylon: z.boolean().optional(),
  /** for role === 'gun-pod': weapon catalogue gun id and ammunition capacity mounted inside the pod */
  gun: z.object({ type: z.string(), rounds: z.number().int().positive() }).optional(),
  /** optional jammer pod capability metadata */
  ecm: z.object({ power: z.number().positive().optional(), drfm: z.boolean().optional() }).optional(),
  source: z.string(), estimated: z.boolean().optional(),
});

/**
 * An air-to-ground store released through the ground-attack system: a falling bomb (the fictional game bomb), a guided
 * bomb (GPS to the coordinates given at release, laser while a pod marks the target) or an air-to-ground missile with a
 * motor (anti-radiation: home on a transmitting radar; TV/imaging: locked on the target at launch). Game estimates; no
 * explosive composition is represented.
 */
export const BombS = z.object({
  $schema: z.string().optional(), id: z.string(), name: z.string(), kind: z.literal('bomb'),
  mass_kg: z.number().positive(), length_m: z.number().positive(), diameter_m: z.number().positive(),
  colour: z.string().default('#476f8a'),
  /** how it is drawn: a bomb body with tail fins, or a missile with mid-body wings */
  shape: z.enum(['bomb', 'missile']).default('bomb'),
  guidance: z.object({
    type: z.enum(['gps', 'laser', 'arm', 'tv', 'tri-mode', 'antiship', 'cruise']),
    /** lateral acceleration it can pull (m/s²) at the reference speed; fins lose it with the square of speed */
    maxAccel_ms2: z.number().positive(),
    refSpeed_ms: z.number().positive(),
    /** seeker field of view half-angle (deg): laser spot, emitter, TV picture, MMW/radar */
    seekerFov_deg: z.number().positive().optional(),
    /** advisory release range (m) */
    range_m: z.number().positive(),
    /** proportional navigation constant */
    pn: z.number().positive().default(3),
    /** nominal circular error probable (m) under GNSS/laser guidance */
    cep_m: z.number().nonnegative().optional(),
    /** pure-INS fallback drift rate (m/s of flight) when GNSS is denied or emitter goes silent */
    insDrift_ms: z.number().nonnegative().optional(),
    /** aerodynamic lift-to-drag glide ratio for winged glide bombs (e.g. LS-6, GBU-39/53, AGM-154) */
    glideRatio: z.number().positive().optional(),
    /** target cruise altitude AGL (m) for low-altitude standoff cruise / sea-skimming anti-ship missiles */
    cruiseAlt_m: z.number().positive().optional(),
  }).optional(),
  /** a rocket motor (air-to-ground missiles, cruise missiles, unguided rockets): thrust along the body for a burn time */
  motor: z.object({ thrust_N: z.number().positive(), duration_s: z.number().positive() }).optional(),
  /** multi-round unguided rocket pod (e.g. LAU-131 Hydra-70, B-8M1 S-8, B-13L S-13) */
  salvo: z.object({
    rounds: z.number().int().positive(),
    cooldown_s: z.number().positive().default(0.14),
    spread_mrad: z.number().nonnegative().default(8),
  }).optional(),
  /** cluster dispenser / sensor-fuzed submunitions (e.g. CBU-105 SFW, RBK-500) */
  cluster: z.object({
    submunitions: z.number().int().positive(),
    patternRadius_m: z.number().positive(),
    subCharge_kg: z.number().positive(),
    antiArmor: z.boolean().default(false),
  }).optional(),
  /** unguided forward-firing rocket (fires along aircraft boresight with rocket motor) */
  rocket: z.boolean().optional(),
  /** Synthetic velocity damping per second and maximum simulated lifetime. */
  fall: z.object({ drag: z.number().nonnegative(), life_s: z.number().positive() }),
  /**
   * Game hit-test radius and health points; with `charge_kg` (the warhead's TNT equivalent) the explosive model takes
   * over the damage (blast.ts) — a `shaped` charge also penetrates any armoured vehicle it strikes.
   */
  gameplay: z.object({
    hitRadius_m: z.number().positive(), damage: z.number().positive(),
    charge_kg: z.number().positive().optional(), warhead: z.enum(['blast-frag', 'shaped']).default('blast-frag'),
  }),
  carriage: z.object({ dragArea_m2: z.number().nonnegative(), rcs_m2: z.number().nonnegative() }),
  source: z.string(), estimated: z.literal(true), fictional: z.literal(true).optional(),
});
export const WeaponS = z.discriminatedUnion('kind', [MissileS, GunS, EquipmentS, BombS]);

export type MissileData = z.output<typeof MissileS>;
export type GunData = z.output<typeof GunS>;
export type EquipmentData = z.output<typeof EquipmentS>;
export type BombData = z.output<typeof BombS>;
export type WeaponData = z.output<typeof WeaponS>;
export type WeaponCatalog = Record<string, WeaponData>;

export function parseWeapon(raw: unknown, where = '?'): WeaponData {
  const r = WeaponS.safeParse(raw);
  if (!r.success) throw new Error(`weapon data ${where}: ${r.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`);
  return r.data;
}
