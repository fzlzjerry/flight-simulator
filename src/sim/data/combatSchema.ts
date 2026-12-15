import { z } from 'zod';

/** Gameplay equipment, deliberately separate from measured airframe/aerodynamic data. */
export const DatalinkProtocolS = z.enum(['ifdl', 'madl', 'jids', 'link16', 'tks2']);
export type DatalinkProtocol = z.infer<typeof DatalinkProtocolS>;
export const RadarModeS = z.enum(['src', 'pd', 'tws', 'acm', 'vertical', 'hmd', 'vs']);
export type RadarMode = z.infer<typeof RadarModeS>;
export const RadarNctrS = z.object({
  /** 'full': AESA HRR/ISAR + JEM (all-aspect, TWS & STT); 'basic': MSA JEM (narrow intake/exhaust aspect, STT); 'none': unavailable */
  tier: z.enum(['full', 'basic', 'none']),
  /** Nominal classification range (km) against a fighter-sized target */
  range_km: z.number().positive(),
  /** Integration dwell time (s) for full type recognition */
  dwell_s: z.number().positive(),
  /** Max aspect angle off target nose or tail (deg) for JEM blade modulation (90 = all-aspect HRR/ISAR) */
  aspect_deg: z.number().min(10).max(90),
  /** True when radar can run NCTR passively across TWS/search tracks without STT lock */
  twsCapable: z.boolean().default(false),
});
export type RadarNctrConfig = z.infer<typeof RadarNctrS>;

export const CombatSystemsS = z.object({
  radar: z.object({
    modes: z.array(RadarModeS).min(1),
    sweep_s: z.number().positive(),
    beam_deg: z.number().positive(),
    searchElevation_deg: z.number().positive(),
    memory_s: z.number().positive(),
    acquire_s: z.number().positive(),
    supportChannels: z.number().int().positive(),
    minRange_m: z.number().nonnegative(),
    scanBars: z.array(z.union([z.literal(1), z.literal(3), z.literal(5)])).min(1).optional(),
    velocitySearch: z.boolean().optional(),
    slewRate_degs: z.number().positive().optional(),
    interleavedSearch: z.boolean().optional(),
    nctr: RadarNctrS.optional(),
  }),
  /** Abstract observation difficulty, not measured equipment performance. Omitted values use game defaults. */
  observation: z.object({
    noiseScale: z.number().min(0).max(5).optional(),
    detectionUncertainty: z.number().min(0).max(0.5).optional(),
    rwrError_deg: z.number().min(0).max(15).optional(),
    rwrMemory_s: z.number().min(0).max(5).optional(),
    datalinkMemory_s: z.number().min(0).max(10).optional(),
    interferenceChance: z.number().min(0).max(1).optional(),
  }).optional(),
  hmd: z.enum(['standard', 'optional', 'none']),
  hmdLimit_deg: z.number().min(0).max(120),
  maws: z.object({ range_m: z.number().nonnegative(), coverage_deg: z.number().min(0).max(180), dwell_s: z.number().positive() }),
  jammer: z.enum(['standard', 'pod', 'none']),
  jammerProfile: z.object({
    erp: z.number().positive(),
    technique: z.enum(['noise', 'drfm']),
    coverage: z.enum(['fore-aft', 'forward-aesa', 'omni']),
  }).optional(),
  towed: z.boolean(),
  /** laser designation for guided bombs: an internal electro-optical targeting system, a pod fit (menu), or none */
  targetingPod: z.enum(['internal', 'pod', 'none']).default('none'),
  /** air-to-air refuelling: a boom receptacle or a probe (its tip, body frame m, extended), or none */
  refuelling: z.object({ type: z.enum(['boom', 'probe', 'none']), pos_m: z.tuple([z.number(), z.number(), z.number()]) }).optional(),
  /** network datalink (absent = none): teammates' positions and the hostiles their radar/IRST hold, within range_km */
  datalink: z.object({
    name: z.string(),
    range_km: z.number().positive(),
    protocol: DatalinkProtocolS.default('link16'),
    lpi: z.boolean().default(false),
  }).optional(),
  /** 360° spherical electro-optical Distributed Aperture System (F-35 AN/AAQ-37 DAS, J-20 EODAS) */
  das: z.object({
    name: z.string(),
    range_km: z.number().positive(),
    trackAir: z.boolean().default(true),
  }).optional(),
  /** Directional Infrared Countermeasures laser dazzler turret (Su-57 101KS-O) */
  dircm: z.object({
    name: z.string(),
    range_m: z.number().positive(),
    jamRate: z.number().min(0).max(1),
  }).optional(),
  /** Laser Warning Receiver (detects hostile TGP/IRST rangefinder or DIRCM laser illumination) */
  lwr: z.boolean().default(false),
  countermeasures: z.object({ flares: z.number().int().nonnegative(), chaff: z.number().int().nonnegative() }),
  source: z.string(),
  estimated: z.literal(true),
});
export type CombatSystems = z.infer<typeof CombatSystemsS>;

export const BASIC_COMBAT_SYSTEMS: CombatSystems = {
  radar: { modes: ['pd', 'tws', 'acm', 'vertical', 'hmd'], sweep_s: 2.4, beam_deg: 8, searchElevation_deg: 24, memory_s: 3, acquire_s: 0.3, supportChannels: 2, minRange_m: 150 },
  hmd: 'none', hmdLimit_deg: 0, maws: { range_m: 0, coverage_deg: 0, dwell_s: 0.3 },
  jammer: 'none', towed: false, targetingPod: 'none', lwr: false, countermeasures: { flares: 36, chaff: 36 },
  source: 'Generic game equipment fallback', estimated: true,
};
