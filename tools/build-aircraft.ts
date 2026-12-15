/**
 * Builds data/aircraft/<id>.json for an ESTIMATED aircraft from its spec data/specs/<id>.json:
 *   - aerodynamics: component strip model (tools/aero) → tables; reference point = CG of the reference
 *     loading, placed from the spec's static margin and the estimated neutral point
 *   - mass/inertia: empty mass, fixed masses, fuel tanks; inertia from non-dimensional radii of gyration
 *     (back-computed from the F-16, adjusted per layout in the spec); empty CG/inertia backed out
 *   - engines: generic afterburning-turbofan deck (tools/engine-deck.ts) scaled to the ratings, Mattingly
 *     extension above M 1 with the engine's throttle ratio
 *   - crash/contact points generated from the planform
 *   - FCS, gear, model, targets copied from the spec (FCS schedule tables added)
 * The spec frame is the body frame (x fwd, y right, z down) with the origin at the nose tip.
 *
 *   npx tsx tools/build-aircraft.ts su27 [f22a …]      (no args: every spec)
 */
import { readdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { AircraftS, type AircraftInput, type TableData } from '../src/sim/data/schema';
import { Mat3 } from '../src/sim/math/mat3';
import { Vec3 } from '../src/sim/math/vec3';
import { estimateAero } from './aero/tables';
import { StripModel, type EstimatorSettings } from './aero/model';
import type { DragSettings } from './aero/drag';
import type { PlanformData } from './aero/planform';
import { DECK_ALT_M, DECK_MACH, deckTable } from './engine-deck';
import { formatAircraftJson } from './json-format';
import { applyCombatData } from './combat-data';

type V3 = [number, number, number];
const DEG = Math.PI / 180;
const r4 = (x: number) => Math.round(x * 1e4) / 1e4 + 0;
const r6 = (x: number) => Number(x.toPrecision(6)) + 0;
const v4 = (v: V3 | Vec3): V3 => (v instanceof Vec3 ? [r4(v.x), r4(v.y), r4(v.z)] : [r4(v[0]), r4(v[1]), r4(v[2])]);

export interface EngineSpec {
  id: string;
  pos_m: V3;
  axis: V3;
  deck: { mil_N: number; max_N: number; throttleRatio: number; milThrottleRatio?: number; source: string };
  spool: { timeScale?: number };
  afterburner: { lightOffDelay_s: number };
  tsfc: { dry_kgPerNs: number; ab_kgPerNs: number; machSlope?: number; thetaExp?: number; source: string };
  nozzle: AircraftInput['propulsion']['engines'][number]['nozzle'];
  tvc: AircraftInput['propulsion']['engines'][number]['tvc'];
  rotorH_kgm2s: number;
}

export interface Spec {
  $schema?: string;
  id: string;
  name: string;
  origin: string;
  description: string;
  sources: AircraftInput['sources'];
  geometry: Omit<AircraftInput['geometry'], 'aeroRefPoint_m' | 'contactPoints_m' | 'mac_m'> & {
    planform: PlanformData;
    extraContactPoints_m?: V3[];
    /** contact points measured on the visual model (tools/model-contacts.py) instead of the planform-generated ones */
    contactPointsFile?: string;
  };
  reference: { staticMargin: number; mach: number; cgZ_m: number; source: string };
  mass: {
    empty_kg: number;
    fixed: { id: string; mass_kg: number; pos_m: V3 }[];
    /** fuel tanks; `dx_m` = position relative to the reference CG (x), absolute y/z */
    fuelTanks: { id: string; capacity_kg: number; dx_m: number; y_m: number; z_m: number }[];
    defaultFuelFraction: number;
    /** radii of gyration: Ixx = m(Rx·b/2)², Iyy = m(Ry·L/2)², Izz = m(Rz·(b+L)/4)², Ixz = IxzFrac·Izz */
    gyration: { Rx: number; Ry: number; Rz: number; IxzFrac: number };
    source: string;
  };
  propulsion: { engines: EngineSpec[]; throttle: { abDetent: number; max: number }; stovl?: AircraftInput['propulsion']['stovl'] };
  effectors: AircraftInput['effectors'];
  aeroEstimate: {
    settings?: Partial<EstimatorSettings>;
    drag?: Partial<DragSettings>;
    pitchGroups: string[];
    speedbrake?: { area_m2: number; pos_m: V3; cd: number };
    gearDrag: { dragArea_m2: number; pos_m: V3 };
    source: string;
  };
  /** FCS block; roll-authority shaping tables are generated from `rollShaping` */
  fcs: AircraftInput['fcs'] & { rollShaping?: { qbar: number[]; kq: number[]; alpha_deg: number[]; ka: number[] }; alphaMaxByMach?: { mach: number[]; alpha_deg: number[] } };
  gear: AircraftInput['gear'];
  model?: Omit<NonNullable<AircraftInput['model']>, 'nodes'> & { nodesFile?: string; nodes?: NonNullable<AircraftInput['model']>['nodes'] };
  cockpit?: AircraftInput['cockpit'];
  /** procedural visual model (copied as is) */
  procedural?: AircraftInput['procedural'];
  stores?: AircraftInput['stores'];
  signature?: AircraftInput['signature'];
  sensors?: AircraftInput['sensors'];
  performanceTargets: AircraftInput['performanceTargets'];
  calibration?: { knobs: Record<string, number>; notes?: string };
}

export interface BuildResult {
  data: AircraftInput;
  report: Record<string, number | string>;
}

/** Build the aircraft data object from a spec (knobs override the spec's calibration knobs). */
export function buildAircraft(spec: Spec, knobs: Record<string, number> = {}): BuildResult {
  const g = spec.geometry;
  const pf = g.planform;
  const wingSurf = pf.surfaces.find((s) => s.kind === 'wing');
  if (!wingSurf) throw new Error(`${spec.id}: planform has no wing`);
  // reference geometry from the (theoretical, centre-line) wing
  const cr = wingSurf.rootChord_m,
    ct = wingSurf.tipChord_m,
    semi = wingSurf.span_m + Math.abs(wingSurf.rootLE_m[1]);
  const lam = ct / cr;
  const S = (cr + ct) * wingSurf.span_m; // pair
  const b = 2 * semi;
  const cbar = ((2 / 3) * cr * (1 + lam + lam * lam)) / (1 + lam);
  if (Math.abs(S - g.wingArea_m2) / g.wingArea_m2 > 0.03) throw new Error(`${spec.id}: planform wing area ${S.toFixed(2)} m² ≠ geometry.wingArea_m2 ${g.wingArea_m2}`);
  const all = { ...(spec.calibration?.knobs ?? {}), ...knobs };
  const settings = { ...(spec.aeroEstimate.settings ?? {}) };
  if (all.suction !== undefined) settings.suction = all.suction;

  // ---- neutral point → reference CG ----
  const yMac = ((wingSurf.span_m / 3) * (1 + 2 * lam)) / (1 + lam);
  const xMacLE = wingSurf.rootLE_m[0] - yMac * Math.tan(wingSurf.sweepLE_deg * DEG);
  const trial: V3 = [xMacLE - 0.3 * cbar, 0, spec.reference.cgZ_m];
  const mTrial = new StripModel(pf, { S, b, cbar, ref: trial }, settings);
  const M = spec.reference.mach;
  const cAt = (a: number) => mTrial.evaluate({ alpha: a * DEG, beta: 0, phat: 0, qhat: 0, rhat: 0, mach: M, defl: {} });
  const c0 = cAt(0),
    c4 = cAt(4);
  const dCm = c4.Cm - c0.Cm,
    dCN = -(c4.CZ - c0.CZ);
  const xNp = trial[0] + (dCm / dCN) * cbar; // Cm_ref = Cm_np + CN (x_np − x_ref)/c̄
  const ref: V3 = [xNp + spec.reference.staticMargin * cbar, 0, spec.reference.cgZ_m];

  // ---- aerodynamics ----
  const est = estimateAero({
    planform: pf,
    S,
    b,
    cbar,
    ref,
    settings,
    drag: spec.aeroEstimate.drag,
    effectors: spec.effectors.map((e) => ({ id: e.id, min_deg: e.min_deg, max_deg: e.max_deg })),
    pitchGroups: spec.aeroEstimate.pitchGroups,
    speedbrake: spec.aeroEstimate.speedbrake,
    gear: spec.aeroEstimate.gearDrag,
    knobs: { cd0Scale: all.cd0Scale ?? 1, waveDrag: all.waveDrag ?? 1 },
    source: spec.aeroEstimate.source,
  });
  const aero = est.aero;
  // FCS shaping tables live in the aero table namespace
  const fcs = { ...spec.fcs };
  if (fcs.rollShaping) {
    const rs = fcs.rollShaping;
    aero.tables[`${spec.id}_pmax_qbar`] = { args: ['qbar'], bp: [rs.qbar], data: rs.kq, source: 'est-fcs', estimated: true, notes: 'roll-rate command authority vs dynamic pressure' };
    aero.tables[`${spec.id}_pmax_alpha`] = { args: ['alpha_deg'], bp: [rs.alpha_deg], data: rs.ka, source: 'est-fcs', estimated: true, notes: 'roll-rate command authority vs angle of attack' };
    fcs.roll = { ...fcs.roll, pMaxQbarTable: `${spec.id}_pmax_qbar`, pMaxAlphaTable: `${spec.id}_pmax_alpha` };
    delete fcs.rollShaping;
  }
  if (fcs.alphaMaxByMach) {
    aero.tables[`${spec.id}_alpha_max`] = { args: ['mach'], bp: [fcs.alphaMaxByMach.mach], data: fcs.alphaMaxByMach.alpha_deg, source: fcs.limits.source ?? 'est-fcs', notes: 'α limit vs Mach' };
    fcs.limits = { ...fcs.limits, alphaMaxTable: `${spec.id}_alpha_max` };
    delete fcs.alphaMaxByMach;
  }

  // ---- mass properties at the reference loading (CG = ref) ----
  const ms = spec.mass;
  const fuelRef = ms.fuelTanks.reduce((a, t) => a + t.capacity_kg, 0) * ms.defaultFuelFraction;
  const mFixed = ms.fixed.reduce((a, f) => a + f.mass_kg, 0);
  const mRef = ms.empty_kg + mFixed + fuelRef;
  const cgRef = Vec3.from(ref);
  const tanks = ms.fuelTanks.map((t) => ({ ...t, pos: new Vec3(ref[0] + t.dx_m, t.y_m, t.z_m) }));
  const sumMr = new Vec3();
  for (const f of ms.fixed) sumMr.addScaled(Vec3.from(f.pos_m), f.mass_kg);
  for (const t of tanks) sumMr.addScaled(t.pos, t.capacity_kg * ms.defaultFuelFraction);
  const cgEmpty = cgRef.clone().scale(mRef).sub(sumMr).scale(1 / ms.empty_kg);
  const L = g.length_m;
  const gy = ms.gyration;
  const Iref = { Ixx: mRef * (gy.Rx * b * 0.5) ** 2, Iyy: mRef * (gy.Ry * L * 0.5) ** 2, Izz: mRef * (gy.Rz * (b + L) * 0.25) ** 2 };
  const Ixz = gy.IxzFrac * Iref.Izz;
  const ipk = new Vec3(Iref.Ixx / mRef, Iref.Iyy / mRef, Iref.Izz / mRef); // fuel distributed like the airframe
  const Ie = Mat3.inertia(Iref.Ixx, Iref.Iyy, Iref.Izz, Ixz);
  Ie.addPointMass(-ms.empty_kg, Vec3.sub(cgEmpty, cgRef));
  for (const f of ms.fixed) Ie.addPointMass(-f.mass_kg, Vec3.sub(Vec3.from(f.pos_m), cgRef));
  for (const t of tanks) {
    const mf = t.capacity_kg * ms.defaultFuelFraction;
    Ie.addPointMass(-mf, Vec3.sub(t.pos, cgRef));
    Ie.e[0] -= mf * ipk.x;
    Ie.e[4] -= mf * ipk.y;
    Ie.e[8] -= mf * ipk.z;
  }

  // ---- engines ----
  const engTables: Record<string, TableData> = {};
  const deckKey = (e: EngineSpec) => `${e.deck.mil_N}/${e.deck.max_N}/${all.TR ?? e.deck.throttleRatio}/${e.deck.milThrottleRatio ?? ''}`;
  const shared = new Set(spec.propulsion.engines.map(deckKey)).size === 1;
  const engines: AircraftInput['propulsion']['engines'] = spec.propulsion.engines.map((e) => {
    const TR = all.TR ?? e.deck.throttleRatio;
    const milTR = e.deck.milThrottleRatio ?? TR;
    const sMil = e.deck.mil_N / (12680 * 4.4482216152605);
    const sMax = e.deck.max_N / (20000 * 4.4482216152605);
    const nm = (k: string) => (shared ? `T_${k}` : `T_${k}_${e.id}`);
    const mk = (kind: 'idle' | 'mil' | 'max', scale: number): TableData => ({
      args: ['alt_m', 'mach'],
      bp: [DECK_ALT_M, DECK_MACH],
      data: deckTable(kind, scale, TR, milTR).map(r6),
      units: 'N',
      source: e.deck.source,
      estimated: true,
      notes: `generic afterburning-turbofan deck: TP-1538 F100 installed-thrust shape scaled to MIL ${(e.deck.mil_N / 1000).toFixed(1)} kN / MAX ${(e.deck.max_N / 1000).toFixed(1)} kN; M>1 Mattingly lapse TR ${kind === 'mil' ? milTR : TR}; >50 kft ∝ δ`,
    });
    engTables[nm('idle')] = mk('idle', sMil);
    engTables[nm('mil')] = mk('mil', sMil);
    engTables[nm('max')] = mk('max', sMax);
    const names = { idle: nm('idle'), mil: nm('mil'), max: nm('max') };
    return {
      id: e.id,
      pos_m: e.pos_m,
      axis: e.axis,
      thrust: { model: 'table', idle: names.idle, mil: names.mil, max: names.max, source: e.deck.source, estimated: true },
      spool: { model: 'stevens-lewis', timeScale: e.spool.timeScale ?? 1, milLever: 1 },
      afterburner: { lightOffDelay_s: e.afterburner.lightOffDelay_s, minStage: 0 },
      tsfc: { dry_kgPerNs: e.tsfc.dry_kgPerNs, ab_kgPerNs: e.tsfc.ab_kgPerNs, machSlope: e.tsfc.machSlope ?? 0.3, thetaExp: e.tsfc.thetaExp ?? 0.5, source: e.tsfc.source, estimated: true },
      nozzle: e.nozzle,
      tvc: e.tvc,
      rotorH_kgm2s: e.rotorH_kgm2s,
      source: e.deck.source,
    };
  });

  // ---- contact points (crash detection): measured on the visual model when available (the estimated planform
  // only approximates the airframe), else nose, tail, tips, belly and nozzles of the planform ----
  const fus = est.model.fus;
  const planformContacts = (): V3[] => {
    const c: V3[] = [];
    c.push([fus.xNose, 0, fus.zc(fus.xNose)]);
    c.push([fus.xTail, 0, fus.zc(fus.xTail) + 0.3 * fus.maxHeight]);
    for (const pn of est.model.panels) {
      const tip = pn.span;
      const y = pn.yAt(tip),
        z = pn.zAt(tip);
      const x = pn.xLE(tip) - 0.5 * pn.ct;
      if (pn.n === 2) c.push([x, y, z], [x, -y, z]);
      else c.push([x, pn.rootLE[1], z]);
    }
    for (let i = 1; i < 6; i++) {
      const x = fus.xNose - (i / 6) * fus.length;
      const h = Math.sqrt((fus.area(x) * 4) / Math.PI / Math.max(2 * fus.halfWidth(x), 0.1));
      c.push([x, 0, fus.zc(x) + 0.5 * h]);
    }
    for (const n of pf.nozzles) c.push([n.pos_m[0], n.pos_m[1], n.pos_m[2] + n.radius_m]);
    return c;
  };
  const contacts: V3[] =
    g.contactPointsFile && existsSync(g.contactPointsFile) ? (JSON.parse(readFileSync(g.contactPointsFile, 'utf8')) as { points: V3[] }).points : planformContacts();
  for (const p of g.extraContactPoints_m ?? []) contacts.push(p);

  // ---- model ----
  let model: AircraftInput['model'] = undefined;
  if (spec.model) {
    const { nodesFile, ...rest } = spec.model;
    // the converter's node map, plus the spec's own entries (parts the source model does not animate, e.g. bay doors)
    const nodes = { ...(nodesFile && existsSync(nodesFile) ? JSON.parse(readFileSync(nodesFile, 'utf8')) : {}), ...(spec.model.nodes ?? {}) };
    model = { ...rest, nodes };
  }

  const wingtips: V3[] = (() => {
    const pn = est.model.wing;
    const x = pn.xLE(pn.span) - pn.ct,
      y = pn.yAt(pn.span),
      z = pn.zAt(pn.span);
    return [v4([x, -y, z]), v4([x, y, z])];
  })();

  const data: AircraftInput = {
    $schema: '../schema/aircraft.schema.json',
    id: spec.id,
    name: spec.name,
    origin: spec.origin,
    description: spec.description,
    sources: spec.sources,
    geometry: {
      length_m: g.length_m,
      span_m: g.span_m,
      height_m: g.height_m,
      wingArea_m2: g.wingArea_m2,
      mac_m: r4(cbar),
      aeroRefPoint_m: v4(ref),
      pilotEye_m: g.pilotEye_m,
      contactPoints_m: contacts.map((c) => v4(c)),
      planform: pf,
      source: g.source,
    },
    mass: {
      empty_kg: ms.empty_kg,
      cgEmpty_m: v4(cgEmpty),
      inertiaEmpty_kgm2: { Ixx: r4(Ie.get(0, 0)), Iyy: r4(Ie.get(1, 1)), Izz: r4(Ie.get(2, 2)), Ixz: r4(-Ie.get(0, 2)) },
      fixed: ms.fixed,
      fuelTanks: tanks.map((t) => ({ id: t.id, capacity_kg: t.capacity_kg, pos_m: v4(t.pos), inertiaPerKg_m2: v4(ipk) })),
      defaultFuelFraction: ms.defaultFuelFraction,
      source: ms.source,
      estimated: true,
      notes: `Reference loading (empty + fixed + ${ms.defaultFuelFraction * 100} % fuel = ${mRef.toFixed(0)} kg) has its CG at the aerodynamic reference point (static margin ${(spec.reference.staticMargin * 100).toFixed(1)} % c̄ at M ${spec.reference.mach}, neutral point x ${xNp.toFixed(3)} m). Inertia at the reference loading from radii of gyration Rx ${gy.Rx}, Ry ${gy.Ry}, Rz ${gy.Rz} (Ixx ${Iref.Ixx.toFixed(0)}, Iyy ${Iref.Iyy.toFixed(0)}, Izz ${Iref.Izz.toFixed(0)} kg·m²); fuel distributed like the airframe.`,
    },
    propulsion: { engines, throttle: spec.propulsion.throttle, tables: engTables, ...(spec.propulsion.stovl ? { stovl: spec.propulsion.stovl } : {}) },
    effectors: spec.effectors,
    aero,
    fcs: fcs as AircraftInput['fcs'],
    gear: spec.gear,
    model,
    ...(spec.cockpit ? { cockpit: spec.cockpit } : {}),
    procedural: spec.procedural,
    effects: { wingtips_m: wingtips },
    hud: { units: 'metric' },
    stores: spec.stores,
    signature: spec.signature,
    sensors: spec.sensors,
    performanceTargets: spec.performanceTargets,
    calibration: { knobs: all, notes: spec.calibration?.notes ?? 'estimated aircraft: knobs set by tools/calibrate.ts', tool: 'tools/calibrate.ts' },
  };
  return {
    data: applyCombatData(data),
    report: { S, b, cbar, xNp, xRef: ref[0], mRef, ...est.report },
  };
}

export function loadSpec(id: string): Spec {
  return JSON.parse(readFileSync(`data/specs/${id}.json`, 'utf8')) as Spec;
}

export function writeAircraft(data: AircraftInput): void {
  const parsed = AircraftS.parse(data);
  writeFileSync(`data/aircraft/${parsed.id}.json`, formatAircraftJson(parsed));
}

// ---- CLI ----
if (process.argv[1] && process.argv[1].endsWith('build-aircraft.ts')) {
  const ids = process.argv.slice(2).length ? process.argv.slice(2) : readdirSync('data/specs').filter((f) => f.endsWith('.json')).map((f) => f.replace(/\.json$/, ''));
  for (const id of ids) {
    const t0 = performance.now();
    const { data, report } = buildAircraft(loadSpec(id));
    writeAircraft(data);
    console.log(
      `${id}: S ${(+report.S).toFixed(2)} m², c̄ ${(+report.cbar).toFixed(3)} m, NP x ${(+report.xNp).toFixed(3)} → ref ${(+report.xRef).toFixed(3)}, m_ref ${(+report.mRef).toFixed(0)} kg, CD0(0.5) ${(+report.cd0_M05).toFixed(4)}, wave(1.2) ${(+report.wave_M12).toFixed(4)}, A_max ${(+report.Amax_m2).toFixed(2)} m², CN90 ${(+report.cn90).toFixed(2)}  (${((performance.now() - t0) / 1000).toFixed(1)} s)`,
    );
  }
}
