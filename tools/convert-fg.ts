/**
 * FlightGear aircraft model (model XML + AC3D) → one GLB with the original object names, plus the
 * FlightGear animation hinges and a suggested `model.nodes` mapping for the aircraft data file.
 *
 *   npx tsx tools/convert-fg.ts --id f16c --xml vendor/fgaddon/f16/Models/F-16.xml --out public/models/f16c.glb
 *   npx tsx tools/convert-fg.ts --id su27 --xml vendor/fgaddon/su27/Models/Su-27-Model-Common.xml --out public/models/su27.glb
 *   npx tsx tools/convert-fg.ts --id f22a --xml vendor/fgaddon/f22/Models/F-22-JSBSIM-Model-File.xml --out public/models/f22a.glb
 *   npx tsx tools/convert-fg.ts --id f35a --xml vendor/fgaddon/f35b/Models/F-35B.xml --out public/models/f35a.glb
 *   npx tsx tools/convert-fg.ts --id f35b --xml vendor/fgaddon/f35b/Models/F-35B.xml --out public/models/f35b.glb --nodes data/raw/f35b-model-nodes.json
 *   npx tsx tools/convert-fg.ts --id su57 --xml vendor/fgaddon/t50/Models/T-50.xml --out public/models/su57.glb
 *       [--tex-max 2048] [--hide a,b,…] [--show a,b,…] [--no-default-hide] [--submodels a,b,…]
 *       [--hinges tools/out/<id>-hinges.json] [--nodes tools/out/<id>-nodes.json] [--keypoints tools/out/<id>-keypoints.json]
 *
 * Presets (PRESETS below) select sub-models, hidden objects, object splits, the FG animations behind each logical part
 * (effectors: gain sign derived geometrically per surface; gear/doors/canopy: staged 0..1 entries, optionally one per
 * FG table segment), hinge refits where the FG line misses the mesh (`fit`), and the key points written to
 * <id>-keypoints.json (body axes: nose/tail/tips, nozzles, wheels, eye point, part boxes, FDM ground contacts).
 *
 * Frames. Vertices stay in the AC3D native frame (metres): x aft, y up, z LEFT. FlightGear's model XML
 * frame is x aft, y right, z up; FG loads an .ac as FG(x, y, z) = (x_ac, −z_ac, y_ac), so a point given in
 * the XML maps to the GLB as (x, y, z)_fg → (x, z, −y). This is a proper rotation, so a rotation of θ
 * about an FG axis (right-hand rule, which is FG's convention) is the same θ about the converted axis.
 *
 * Hierarchy. Root node `<id>` → the main .ac's objects (AC3D hierarchy and names preserved; loc/rot become
 * node transforms) + one wrapper node per included sub-model (named like the XML `<model><name>`, holding
 * its `<offsets>` and any constant (property-less) parent animations), containing that model's objects.
 * Duplicate names get `.dupN`. (three.js' GLTFLoader strips `.` from names → `Rudder.001` becomes
 * `Rudder001`; the original is kept in `object.userData.name`.)
 *
 * FlightGear animation nesting: several animations on one object compose with the FIRST listed outermost,
 * all axes given in the unrotated model frame: v' = A1 · A2 · … · An · v.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { acLocalMatrix, isPolygon, isSmooth, isTwoSided, parseAc3d, type AcFile, type AcObject, type Vec3 } from './ac3d';
import { GL_LINEAR, GL_LINEAR_MIPMAP_LINEAR, GL_REPEAT, GlbBuilder, type MaterialDef, type NodeDef, type PrimitiveInput } from './glb-writer';
import { formatAircraftJson } from './json-format';
import { canopySurface } from '../src/render/aircraft/CockpitShell';

// ───────────────────────────── CLI ─────────────────────────────
const argv = process.argv.slice(2);
const opt = (k: string) => {
  const i = argv.indexOf(`--${k}`);
  return i >= 0 ? argv[i + 1] : undefined;
};
const flag = (k: string) => argv.includes(`--${k}`);
const csv = (s?: string) => (s ? s.split(',').map((x) => x.trim()).filter(Boolean) : []);

const ID = opt('id') ?? 'model';
const XML = opt('xml');
if (!XML) {
  console.error('usage: npx tsx tools/convert-fg.ts --id <id> --xml <Models/model.xml> --out <file.glb> [--tex-max 2048] [--hide a,b]');
  process.exit(2);
}
const OUT = resolve(opt('out') ?? `public/models/${ID}.glb`);
const TEX_MAX = Number(opt('tex-max') ?? 2048);
const HINGES_OUT = resolve(opt('hinges') ?? `tools/out/${ID}-hinges.json`);
const NODES_OUT = resolve(opt('nodes') ?? `tools/out/${ID}-nodes.json`);
const KEYPOINTS_OUT = resolve(opt('keypoints') ?? `tools/out/${ID}-keypoints.json`);

// ───────────────────────────── per-aircraft presets ─────────────────────────────
type Sense = 'teDown' | 'teLeft' | 'leDown' | 'openUp' | 'openDown' | 'openOut';
interface AnimRef {
  /** an object the FG animation acts on (the name as written in the FG XML) */
  obj: string;
  /** substring of the animation's property */
  prop: string;
  /** n-th matching animation in file order (default 0) */
  nth?: number;
  /** animation type (default rotate; translate for sliding canopies, spin for fans) */
  type?: 'rotate' | 'translate' | 'spin';
}
interface MappingSpec {
  logical: string;
  drive: string;
  /** effector-style entry: rotation = gain·drive (deg), sign of gain derived from geometry for `sense` */
  sense?: Sense;
  /** |gain| (default 1 deg per deg) */
  gainMag?: number;
  /** GLB nodes; default = the referenced animation's objects (those present in the GLB) */
  nodes?: string[];
  /** FG animation that provides the hinge (default: first property-driven rotate of nodes[0]) */
  anim?: AnimRef;
  /**
   * 0..1 drive (gear/canopy): emit angle_deg + range from the FG factor/offset/clamps. 'stovl': a STOVL part on FG's
   * `mixture` (1 = conventional, the modelled pose; fully converted at the low end of its active range) driven by the
   * conversion state 0..1 (angle_deg at full conversion, no range)
   */
  staged?: 'gear' | 'canopy' | 'stovl';
  /** continuous rotation (FG `spin`, e.g. a fan) at this rate (deg/s) × the drive value; hidden while the drive is 0 */
  spin?: number;
  /** the FG hinge centre may be mirrored to the wrong side: test as-written vs mirrored lines against the forward edge */
  checkMirror?: boolean;
  /**
   * the FG hinge line misses the part. fwdEdge/aftEdge: keep its direction, move it onto the part's forward (aft)
   * edge — the centroid of the vertices within 2 cm of the chordwise extreme (chordwise = +x made perpendicular to the
   * axis). fwdEdgeLine/aftEdgeLine: also refit the direction — a least-squares line through the most forward (aft)
   * vertices of 12 spanwise bins (swept edges whose FG line has the wrong sweep). nearEdge: keep the direction, move
   * the line onto the part edge nearest to it (doors hinged along x, where "forward edge" is meaningless).
   */
  fit?: 'fwdEdge' | 'aftEdge' | 'fwdEdgeLine' | 'aftEdgeLine' | 'nearEdge';
  /** staged with an FG interpolation table: one entry per non-flat table segment (doors that open only in transit…) */
  segments?: boolean;
  /** staged: −1 reverses FG's rotation (only for FG data that is inconsistent between sides; the reason goes in `note`) */
  angleSign?: 1 | -1;
  /** scale entry (nozzle): scale at drive 0 and 1 */
  scale?: [number, number];
  /**
   * single-plane TVC nozzle whose deflection plane is canted (the data's propulsion.engines[].tvc.planeCant_deg, about
   * the body x axis): FG animates it in the pitch plane, so the axis is tilted by this angle about the longitudinal axis
   */
  cantDeg?: number;
  /** free-text note copied into hinges.json mappingNotes */
  note?: string;
}
/** split one AC3D object into two nodes by a coordinate of its polygons (object parent frame = GLB frame for top-level objects) */
interface SplitSpec {
  axis: 'x' | 'y' | 'z';
  at: number;
  /** polygon coordinate compared with `at`: centroid (default), or its smallest / largest vertex */
  by?: 'centroid' | 'min' | 'max';
  /** node names of the part below `at` and at/above `at` */
  below: string;
  above: string;
  reason: string;
}
/** key points written to tools/out/<id>-keypoints.json (body axes x fwd, y right, z down; metres; model origin) */
interface KeypointSpec {
  /** objects excluded from the nose tip (pitot/probe); their foremost point is reported as `probeTip` */
  probe?: string[];
  nozzles: {
    id: string;
    /** objects forming the nozzle (exported or hidden); the exit ring = their vertices within `exitTol` of the aftmost x */
    objects: string[];
    /** only vertices with AC z in [zMin, zMax] (for objects holding both nozzles) */
    zMin?: number;
    zMax?: number;
    exitTol?: number;
    /** mapping entries (logical names) whose hinges are the TVC gimbal / flap hinges */
    tvc?: string[];
    /** rectangular (2-D) exit: `radius` is the equal-area radius √(w·h/π) */
    rect?: boolean;
    note?: string;
  }[];
  wheels: { id: 'nose' | 'left' | 'right'; tyre: string[]; strut?: string; note?: string }[];
  /** FG file holding `<view n="0"><config><x|y|z-offset-m>` (path relative to the aircraft root) */
  eye: string;
  /** FDM files (relative to the aircraft root) with ground reactions */
  fdm: { file: string; kind: 'jsbsim' | 'yasim' }[];
  notes?: string[];
}
interface Preset {
  /** sub-models that belong to the exterior airframe: the XML `<model><name>`, or the file name of `<path>` for unnamed ones */
  submodels: string[];
  /** objects not exported: effects, lights, alternative/variant parts, stores */
  hide: Record<string, string>;
  mapping: MappingSpec[];
  /** GLB asset.copyright (default: the GPL-2.0-or-later text used for the F-16) */
  license?: string;
  /** provenance for sources that are not a git checkout (archive URL + SHA-256), recorded in the GLB and hinges.json */
  source?: string;
  /** objects split into two nodes (e.g. one mesh holding both stabilators) */
  split?: Record<string, SplitSpec>;
  /** also print hinge-gap diagnostics for staged (gear/door/canopy) entries */
  diagStaged?: boolean;
  keypoints?: KeypointSpec;
}

const gearAnim = (obj: string, nth = 0): AnimRef => ({ obj, prop: 'position-norm', nth });
const PRESETS: Record<string, Preset> = {
  // FlightGear F-16 (github.com/NikolaiVChr/f16), configured as a USAF Block 50 (GE F110 engine, variant-id 5).
  f16c: {
    submodels: ['GE_nozzle', 'brakeL', 'brakeU', 'outlet'],
    hide: {
      ExternalFlame: 'afterburner flame effect',
      InternalFlame: 'afterburner flame effect',
      FanSpinning: 'engine-running variant of Fan (FG selects one of Fan/FanSpinning)',
      Turbine: 'never shown in FG (select on a non-existent property)',
      GreenPosLight1: 'light (FG select: false)',
      RedPosLight1: 'light (FG select: false)',
      WingGreenPosLight: 'light (FG select: false)',
      WingRedPosLight: 'light (FG select: false)',
      LowFormationLlight: 'formation light (lights-on, non-shader only)',
      FwdFormationLight: 'formation light (lights-on, non-shader only)',
      AftPosLight1: 'formation light (lights-on, non-shader only)',
      AftPosLight2: 'formation light (lights-on, non-shader only)',
      RNLAF_Tailroot: 'RNLAF variant (drag-chute fairing); USAF_Tailroot is used',
      Chute: 'RNLAF variant drag chute',
      LWStation1: 'pylon (shown only with stores)',
      LWStation2: 'pylon (shown only with stores)',
      LWStation3: 'pylon (shown only with stores)',
      RWStation1: 'pylon (shown only with stores)',
      RWStation2: 'pylon (shown only with stores)',
      RWStation3: 'pylon (shown only with stores)',
      InNozzleROpen: 'open-nozzle variant of InNozzleR (FG switches at nozzle-pos-norm 0.5)',
    },
    mapping: [
      { logical: 'stab_L', nodes: ['LeftUpperHorizonTail', 'LeftLowerHorizonTail'], drive: 'stab_L', sense: 'teDown' },
      { logical: 'stab_R', nodes: ['RightUpperHorizonTail', 'RightLowerHorizonTail'], drive: 'stab_R', sense: 'teDown' },
      // The F-16 flaperon is the FG "Flap" pair; the "Aileron" objects are the fixed outboard trailing edge
      // (static in FG: their animations/effect rotations are commented out).
      { logical: 'flaperon_L', nodes: ['LeftUpperFlap', 'LeftLowerFlap'], drive: 'ail_L', sense: 'teDown' },
      { logical: 'flaperon_R', nodes: ['RightUpperFlap', 'RightLowerFlap'], drive: 'ail_R', sense: 'teDown' },
      { logical: 'rudder', anim: { obj: 'Rudder.001', prop: 'rudder' }, drive: 'rudder', sense: 'teLeft' },
      { logical: 'lef_L', nodes: ['LeftUpperLef', 'LeftLowerLef'], drive: 'lef_L', sense: 'leDown' },
      { logical: 'lef_R', nodes: ['RightUpperLef', 'RightLowerLef'], drive: 'lef_R', sense: 'leDown' },
      { logical: 'speedbrake_UL', nodes: ['LeftUpperSpeedbrake', 'LeftUpperSpeedbrake.001'], drive: 'speedbrake', sense: 'openUp', checkMirror: true },
      { logical: 'speedbrake_LL', nodes: ['LeftLowerSpeedbrake', 'LeftLowerSpeedbrake.001'], drive: 'speedbrake', sense: 'openDown', checkMirror: true },
      { logical: 'speedbrake_UR', nodes: ['RightUpperSpeedbrake', 'RightUpperSpeedbrake.001'], drive: 'speedbrake', sense: 'openUp', checkMirror: true },
      { logical: 'speedbrake_LR', nodes: ['RightLowerSpeedbrake', 'RightLowerSpeedbrake.001'], drive: 'speedbrake', sense: 'openDown', checkMirror: true },
      // landing gear, FG file order (entries sharing a node compose earlier-outer)
      { logical: 'gearNoseDoor', anim: gearAnim('ExternalFrontGearDoor'), drive: 'gear', staged: 'gear' },
      { logical: 'gearNose', anim: gearAnim('FrontUpperStrut'), drive: 'gear', staged: 'gear' },
      { logical: 'gearNoseAftStrut', anim: gearAnim('FrontAftStrut', 1), drive: 'gear', staged: 'gear' },
      { logical: 'gearNoseWheelTurn', anim: gearAnim('FrontTire', 1), drive: 'gear', staged: 'gear' },
      { logical: 'gearDoor_R', anim: gearAnim('ExternalRightMainDoor'), drive: 'gear', staged: 'gear' },
      { logical: 'gearMain_R', anim: gearAnim('RightMainStrut'), drive: 'gear', staged: 'gear' },
      { logical: 'gearMainStrut_R', anim: gearAnim('RightLowerMainStrut', 1), drive: 'gear', staged: 'gear' },
      { logical: 'gearMainUpperStrut_R', anim: gearAnim('RightUpperMainStrut', 2), drive: 'gear', staged: 'gear' },
      { logical: 'gearMainWheelTurn_R', anim: gearAnim('RightMainTire', 1), drive: 'gear', staged: 'gear' },
      { logical: 'gearDoor_L', anim: gearAnim('ExternalLeftMainDoor'), drive: 'gear', staged: 'gear' },
      { logical: 'gearMain_L', anim: gearAnim('LeftMainStrut'), drive: 'gear', staged: 'gear' },
      { logical: 'gearMainStrut_L', anim: gearAnim('LeftLowerMainStrut', 1), drive: 'gear', staged: 'gear' },
      { logical: 'gearMainUpperStrut_L', anim: gearAnim('LeftUpperMainStrut', 2), drive: 'gear', staged: 'gear' },
      { logical: 'gearMainWheelTurn_L', anim: gearAnim('LeftMainTire', 1), drive: 'gear', staged: 'gear' },
      { logical: 'canopy', anim: { obj: 'CanopyFrame', prop: 'canopy' }, drive: 'canopy', staged: 'canopy' },
      // GE F110 nozzle: inner liner scales radially 1 → 1.2 with nozzle-pos-norm; 12 outer petals rotate
      // −10°·nozzle-pos-norm about their own hinges (outwards = opening).
      { logical: 'nozzle', nodes: ['InNozzleR'], drive: 'nozzleArea', scale: [1, 1.2] },
      ...Array.from({ length: 12 }, (_, i): MappingSpec => {
        const obj = `NozzlePetal.0${24 + i}`;
        return { logical: `nozzlePetal_${String(i + 1).padStart(2, '0')}`, nodes: [obj], anim: { obj, prop: 'nozzle', nth: 0 }, drive: 'nozzleArea', sense: 'openOut', gainMag: 10 };
      }),
    ],
  },

  // FlightGear Su-27 family (github.com/xcvb85/Su-27, GPL-3.0), Su-27SK airframe. Convert Models/Su-27-Model-Common.xml
  // (Models/Su-27SK.xml only wraps it as a sub-model). Gear in Gear.xml/Gear.ac. Not animated in FG (static here):
  // LEFs (not separate objects), nozzles (HULL_Hull_Upper.002), canopy, main-gear doors.
  su27: {
    license: 'GPL-3.0 (FlightGear Su-27 family, github.com/xcvb85/Su-27; see the source LICENSE)',
    submodels: ['Gear'],
    diagStaged: true,
    hide: {
      'Pylon-under-fuselage-forwd': 'fuselage stores pylon',
      'Pylon-under-fuselage-L': 'fuselage stores pylon',
      'Pylon-under-fuselage-R': 'fuselage stores pylon',
      'Pylon-under-fuselage-Rear': 'fuselage stores pylon',
    },
    mapping: [
      // all-moving stabilators ("elevons": elevator + differential aileron in FG), pure lateral hinge
      { logical: 'stab_L', anim: { obj: 'ELV_Elevon_Left', prop: 'elevator' }, drive: 'stab_L', sense: 'teDown' },
      { logical: 'stab_R', anim: { obj: 'ELV_Elevon_Right', prop: 'elevator' }, drive: 'stab_R', sense: 'teDown' },
      { logical: 'flaperon_L', anim: { obj: 'WNG_Left_Flaperon', prop: 'aileron' }, drive: 'flaperon_L', sense: 'teDown', fit: 'fwdEdgeLine' },
      { logical: 'flaperon_R', anim: { obj: 'WNG_Right_Flaperon', prop: 'aileron' }, drive: 'flaperon_R', sense: 'teDown', fit: 'fwdEdgeLine' },
      // FG rudder lines sit 17 cm inboard of the (vertical, uncanted) rudders with too much sweep
      { logical: 'rudder_L', anim: { obj: 'TF_Left_Rudder', prop: 'rudder' }, drive: 'rudder_L', sense: 'teLeft', fit: 'fwdEdgeLine' },
      { logical: 'rudder_R', anim: { obj: 'TF_Right_Rudder', prop: 'rudder' }, drive: 'rudder_R', sense: 'teLeft', fit: 'fwdEdgeLine' },
      // dorsal speedbrake; FG centre x 8.95 lies 15 cm ahead of the panel (SpeedbrakePushrod stays static as in FG)
      { logical: 'speedbrake', anim: { obj: 'HULL_Speedbrake_Outer', prop: 'speedbrake' }, drive: 'speedbrake', sense: 'openUp', fit: 'fwdEdge' },
      // landing gear (Gear.xml). Steering and strut compression are not mapped (static at 0).
      {
        logical: 'gearNoseDoor',
        anim: gearAnim('HULL_Nose_Door_Rear_Ext'),
        nodes: ['HULL_Nose_Door_Rear_Ext'],
        drive: 'gear',
        staged: 'gear',
        segments: true,
        note: 'HULL_Nose_Door_Rear_Ext lives in Su-27.ac but is animated only in Gear.xml, so FG itself never moves it (closed door, strut through it); mapped here with the Gear.xml hinge',
      },
      {
        logical: 'gearNose',
        anim: gearAnim('UC_Nose_Upper_Strut'),
        nodes: ['UC_Nose_Upper_Strut', 'UC_Nose_LLights', 'UC_Nose_Upright_Brace', 'UC_Nose_Rear_Post', 'UC_Nose_Lower_Strut', 'UC_Nose_Tyres', 'UC_Nose_Hubs', 'UC_Nose_BSArm', 'UC_Nose_WGuard'],
        drive: 'gear',
        staged: 'gear',
        note: 'all nose-gear parts share this retraction rotate (identical centre/axis/table in each part’s own FG animation)',
      },
      { logical: 'gearNoseRearPost', anim: gearAnim('UC_Nose_Rear_Post', 1), drive: 'gear', staged: 'gear', segments: true },
      ...(['L', 'R'] as const).flatMap((s): MappingSpec[] => {
        const side = s === 'L' ? 'Left' : 'Right';
        const leg = ['Upper_St', 'Hub', 'Tyre'].map((p) => `UC_Main_${side}_${p}`);
        const da = ['Upper_DA', 'Lower_DA'].map((p) => `UC_Main_${side}_${p}`);
        return [
          { logical: `gearMain_${s}`, anim: gearAnim(`UC_Main_${side}_Upper_St`, 0), nodes: [...leg, ...da], drive: 'gear', staged: 'gear' },
          { logical: `gearMainRoll_${s}`, anim: gearAnim(`UC_Main_${side}_Upper_St`, 1), nodes: leg, drive: 'gear', staged: 'gear' },
          { logical: `gearMainRollDA_${s}`, anim: gearAnim(`UC_Main_${side}_Upper_DA`, 1), nodes: da, drive: 'gear', staged: 'gear' },
          {
            logical: `gearMainTwist_${s}`,
            anim: gearAnim(`UC_Main_${side}_Upper_St`, 2),
            nodes: [...leg, ...da],
            drive: 'gear',
            staged: 'gear',
            ...(s === 'L' ? { angleSign: -1 as const } : {}),
            note:
              'FG twists the legs about the vertical by −90° (left parts and right strut) / +90° (right hub/tyre/dampers) over gear 0.6→0.5 and hides the gear below 0.55, so the end pose is never seen in FG; with the left data the stowed wheel ends 0.2–0.3 m above the upper wing root. Both sides use the stowing sense (right: the right strut’s −90°; left: its mirror, reversed)',
          },
        ];
      }),
    ],
    keypoints: {
      nozzles: [
        { id: 'left', objects: ['HULL_Hull_Upper.002'], zMin: 0, note: 'static nozzle shell (HULL_Hull_Upper.002, both nozzles in one object; not animated in FG)' },
        { id: 'right', objects: ['HULL_Hull_Upper.002'], zMax: 0, note: 'static nozzle shell (HULL_Hull_Upper.002; not animated in FG)' },
      ],
      wheels: [
        { id: 'nose', tyre: ['UC_Nose_Tyres'], strut: 'gearNose' },
        { id: 'left', tyre: ['UC_Main_Left_Tyre'], strut: 'gearMain_L' },
        { id: 'right', tyre: ['UC_Main_Right_Tyre'], strut: 'gearMain_R' },
      ],
      eye: 'Systems/views.xml',
      fdm: [{ file: 'Su-27.xml', kind: 'jsbsim' }],
    },
  },

  // FlightGear Lockheed-Martin-FA-22A-Raptor (Aircraft-2020 archive; Fabrizio Fracaroli 2010), JSBSim model file.
  // Several FG animations name objects that do not exist in the .ac (FG never moves them): the TVC flaps
  // (*-engine-vector → .ac *-vector) and the main-gear doors (*-main-door-inner/outer → .ac *-main-door-up/down);
  // they are mapped here with the FG hinge, moved onto the part's edge where the FG line misses it.
  f22a: {
    license: 'GPL-2.0 (FlightGear Lockheed-Martin-FA-22A-Raptor, (c) 2010 Fabrizio Fracaroli; terms in the f22-*-set.xml header)',
    source: 'https://mirrors.ibiblio.org/flightgear/ftp/Aircraft-2020/Lockheed-Martin-FA-22A-Raptor.zip (sha256 e1726e414822d6d4585b3ab0eb257fc9d05a145375edf298fdbdc658fa8cc708)',
    submodels: [],
    diagStaged: true,
    hide: { 'pilot-view': 'view-point marker (1-vertex object, no triangles)' },
    mapping: [
      { logical: 'stab_L', anim: { obj: 'left-elevator', prop: 'taileron' }, drive: 'stab_L', sense: 'teDown' },
      { logical: 'stab_R', anim: { obj: 'right-elevator', prop: 'taileron' }, drive: 'stab_R', sense: 'teDown' },
      // the FG two-point hinges of the wing/tail TE surfaces miss this mesh by 0.1-0.6 m: refitted onto the edges
      { logical: 'aileron_L', anim: { obj: 'left-aileron', prop: 'aileron' }, drive: 'ail_L', sense: 'teDown', fit: 'fwdEdgeLine' },
      { logical: 'aileron_R', anim: { obj: 'right-aileron', prop: 'aileron' }, drive: 'ail_R', sense: 'teDown', fit: 'fwdEdgeLine' },
      { logical: 'flaperon_L', anim: { obj: 'left-flap', prop: 'flap' }, drive: 'flaperon_L', sense: 'teDown', fit: 'fwdEdgeLine' },
      { logical: 'flaperon_R', anim: { obj: 'right-flap', prop: 'flap' }, drive: 'flaperon_R', sense: 'teDown', fit: 'fwdEdgeLine' },
      { logical: 'rudder_L', anim: { obj: 'left-rudder', prop: 'rudder' }, drive: 'rudder_L', sense: 'teLeft', fit: 'fwdEdgeLine' },
      { logical: 'rudder_R', anim: { obj: 'right-rudder', prop: 'rudder' }, drive: 'rudder_R', sense: 'teLeft', fit: 'fwdEdgeLine' },
      // FG slats also translate 0.05 m per unit (not mapped; rotation only)
      { logical: 'lef_L', anim: { obj: 'left-slat', prop: 'slat' }, drive: 'lef_L', sense: 'leDown', fit: 'aftEdgeLine' },
      { logical: 'lef_R', anim: { obj: 'right-slat', prop: 'slat' }, drive: 'lef_R', sense: 'leDown', fit: 'aftEdgeLine' },
      // 2-D pitch-vectoring nozzle flaps: upper and lower flap of each nozzle on the same drive, each about its own hinge
      ...(['L', 'R'] as const).flatMap((s): MappingSpec[] => {
        const side = s === 'L' ? 'left' : 'right';
        return (['up', 'down'] as const).map((f): MappingSpec => ({
          logical: `tvcFlap${f === 'up' ? 'U' : 'D'}_${s}`,
          nodes: [`${side}-${f}-vector`],
          anim: { obj: `${side}-${f}-engine-vector`, prop: 'elevator' },
          drive: `tvc_${s}`,
          sense: 'teDown',
          fit: 'fwdEdge',
          note: `FG animates '${side}-${f}-engine-vector' (no such object; the .ac has '${side}-${f}-vector'), so FG never moves this flap`,
        }));
      }),
      // landing gear
      { logical: 'gearNoseDoor_L', anim: gearAnim('left-nosegear-door'), drive: 'gear', staged: 'gear' },
      { logical: 'gearNoseDoor_R', anim: gearAnim('right-nosegear-door'), drive: 'gear', staged: 'gear' },
      {
        logical: 'gearNose',
        anim: gearAnim('nosegear-strut'),
        nodes: ['nosegear-strut', 'nose-shock-absorb', 'nosegear-scissor-1', 'nosegear-scissor-2', 'nose-gear-steer', 'nosewheel', 'landing-lights'],
        drive: 'gear',
        staged: 'gear',
        note: 'centre x −2.989 from the JSBSim model file (the YASim model file says −3.485, which leaves the retracted wheel below the nose doors)',
      },
      ...(['L', 'R'] as const).flatMap((s): MappingSpec[] => {
        const side = s === 'L' ? 'left' : 'right';
        return [
          {
            logical: `gearDoorIn_${s}`,
            nodes: [`${side}-main-door-down`],
            anim: gearAnim(`${side}-main-door-outer`),
            drive: 'gear',
            staged: 'gear',
            note: `FG animates '${side}-main-door-outer' (absent); its hinge runs along the outboard edge of '${side}-main-door-down' (inboard bay door)`,
          },
          {
            logical: `gearDoorOut_${s}`,
            nodes: [`${side}-main-door-up`],
            anim: gearAnim(`${side}-main-door-inner`),
            drive: 'gear',
            staged: 'gear',
            fit: 'nearEdge',
            note: `FG animates '${side}-main-door-inner' (absent; driven by gear[0]); its hinge lies near the outboard edge of '${side}-main-door-up' (outboard bay door)`,
          },
          { logical: `gearMain_${s}`, anim: gearAnim(`${side}-gear-strut`), nodes: [`${side}-gear-strut`, `${side}-main-gear-axl`, `${side}-main-wheel`, `${side}-main-shock-absorb`], drive: 'gear', staged: 'gear' },
        ];
      }),
    ],
    keypoints: {
      nozzles: [
        {
          id: 'left',
          objects: ['left-up-vector', 'left-down-vector'],
          tvc: ['tvcFlapU_L', 'tvcFlapD_L'],
          rect: true,
          exitTol: 0.4,
          note: '2-D nozzle with sawtooth flap trailing edges (tips 0.36 m aft of the corners): exit = TE region of both flaps (exitHeight_m is the outer dimension incl. flap thickness; internal gap between the flaps ≈ 0.40 m); gimbal = mean of the two flap hinges',
        },
        { id: 'right', objects: ['right-up-vector', 'right-down-vector'], tvc: ['tvcFlapU_R', 'tvcFlapD_R'], rect: true, exitTol: 0.4, note: '2-D nozzle (see left)' },
      ],
      wheels: [
        { id: 'nose', tyre: ['nosewheel'], strut: 'gearNose' },
        { id: 'left', tyre: ['left-main-wheel'], strut: 'gearMain_L' },
        { id: 'right', tyre: ['right-main-wheel'], strut: 'gearMain_R' },
      ],
      eye: 'f22-jsbsim-set.xml',
      fdm: [
        { file: 'f22-jsbsim.xml', kind: 'jsbsim' },
        { file: 'f22-yasim.xml', kind: 'yasim' },
      ],
    },
  },

  // FlightGear F-35B (Aircraft-2020 archive; GPL-3.0) used for the F-35A: STOVL parts (lift-fan doors, roll-post
  // doors, auxiliary inlet doors, 3BSM swivel nozzle) stay static in the conventional-flight pose (FG mixture = 1).
  f35a: {
    license: 'GPL-3.0 (FlightGear F-35B by Petar Jedvaj, Detlef Faber, F-GTUX, Stuart Cassie, Gary Brown; see the source License.txt)',
    source: 'https://mirrors.ibiblio.org/flightgear/ftp/Aircraft-2020/F-35B.zip (sha256 55457832dfbb1a4f433140aa75bf0c0c198752d5ec61a0012fdd4ffc1854794f)',
    submodels: ['Engine.xml', 'Gear.xml'],
    diagStaged: true,
    split: {
      elevators: { axis: 'z', at: 0, below: 'elevators_R', above: 'elevators_L', reason: 'one mesh holds both stabilators (FG moves them together); split at the plane of symmetry' },
      antennas: { axis: 'x', at: -7.7, by: 'min', below: 'antennas_noseboom', above: 'antennas', reason: 'flight-test nose boom (with vanes) separated from the antennas mesh' },
    },
    hide: {
      antennas_noseboom: 'flight-test nose boom (not fitted to production F-35s)',
      fan: 'lift fan; FG shows it only in STOVL mode (select: mixture <= 0.99)',
      pylons: 'wing pylons (FG livery option "pylons")',
      'fuel intake': 'F-35B refuelling probe (retracted under "fuel top"; the F-35A has a boom receptacle)',
      'fuel lever': 'F-35B refuelling-probe linkage',
    },
    mapping: [
      { logical: 'stab_L', nodes: ['elevators_L'], anim: { obj: 'elevators', prop: 'elevator' }, drive: 'stab_L', sense: 'teDown' },
      { logical: 'stab_R', nodes: ['elevators_R'], anim: { obj: 'elevators', prop: 'elevator' }, drive: 'stab_R', sense: 'teDown' },
      { logical: 'flaperon_L', anim: { obj: 'flaperonL', prop: 'aileron' }, drive: 'flaperon_L', sense: 'teDown' },
      { logical: 'flaperon_R', anim: { obj: 'flaperonR', prop: 'aileron' }, drive: 'flaperon_R', sense: 'teDown' },
      { logical: 'rudder_L', anim: { obj: 'rudderL', prop: 'rudder' }, drive: 'rudder_L', sense: 'teLeft' },
      { logical: 'rudder_R', anim: { obj: 'rudderR', prop: 'rudder' }, drive: 'rudder_R', sense: 'teLeft' },
      // FG calls the leading-edge flaps "spoilerL/R" (driven by slat-pos-norm); one segment per side
      { logical: 'lef_L', anim: { obj: 'spoilerL', prop: 'slat' }, drive: 'lef_L', sense: 'leDown' },
      { logical: 'lef_R', anim: { obj: 'spoilerR', prop: 'slat' }, drive: 'lef_R', sense: 'leDown' },
      // landing gear (doors in F-35B.xml, legs in Gear.xml); steering and compression not mapped
      { logical: 'gearNoseDoor_L', anim: gearAnim('doorFL'), drive: 'gear', staged: 'gear' },
      { logical: 'gearNoseDoor_R', anim: gearAnim('doorFR'), drive: 'gear', staged: 'gear' },
      { logical: 'gearNose', anim: gearAnim('gear1.F'), nodes: ['gear1.F', 'gear2.F', 'gear3.F', 'wheel.F'], drive: 'gear', staged: 'gear' },
      { logical: 'gearNoseBrace', anim: gearAnim('gear2.F', 1), drive: 'gear', staged: 'gear' },
      ...(['L', 'R'] as const).flatMap((s): MappingSpec[] => [
        { logical: `gearDoorFwd_${s}`, anim: gearAnim(`doorB1${s}`), drive: 'gear', staged: 'gear', segments: true, note: 'FG: closed at gear up and down, open only in transit' },
        { logical: `gearDoorAft_${s}`, anim: gearAnim(`doorB2${s}`), drive: 'gear', staged: 'gear' },
        { logical: `gearMain_${s}`, anim: gearAnim(`gear1.${s}`), nodes: [`gear1.${s}`, `gear2.${s}`, `gear3.${s}`, `gear4.${s}`, `wheel.${s}`], drive: 'gear', staged: 'gear' },
        { logical: `gearMainTwist_${s}`, anim: gearAnim(`gear1.${s}`, 1), nodes: [`gear1.${s}`, `gear3.${s}`, `gear4.${s}`, `wheel.${s}`], drive: 'gear', staged: 'gear' },
        { logical: `gearMainBrace_${s}`, anim: gearAnim(`gear2.${s}`, 1), drive: 'gear', staged: 'gear' },
      ]),
      { logical: 'canopy', anim: { obj: 'canopy', prop: 'canopy' }, nodes: ['canopy', 'arch'], drive: 'canopy', staged: 'canopy' },
    ],
    keypoints: {
      probe: ['antennas_noseboom'],
      nozzles: [{ id: 'center', objects: ['NozzlePetal.009', 'NozzlePetal.013', 'NozzlePetal.014', 'NozzlePetal.015', 'NozzlePetal.016', 'NozzlePetal.017', 'NozzlePetal.018', 'NozzlePetal.019', 'NozzlePetal.020', 'NozzlePetal.021', 'NozzlePetal.022', 'NozzlePetal.023'], note: 'static petals (FG petal animation commented out); 3BSM swivel nozzle straight (FG mixture = 1)' }],
      wheels: [
        { id: 'nose', tyre: ['wheel.F'], strut: 'gearNose' },
        { id: 'left', tyre: ['wheel.L'], strut: 'gearMain_L' },
        { id: 'right', tyre: ['wheel.R'], strut: 'gearMain_R' },
      ],
      eye: 'F-35B-jsbsim-set.xml',
      fdm: [
        { file: 'F-35B-jsbsim.xml', kind: 'jsbsim' },
        { file: 'F-35B-yasim.xml', kind: 'yasim' },
      ],
      notes: [
        'probeTip = tip of the hidden flight-test nose boom (not exported)',
        "span_m / wingtips include the wingtip position-light fairings (object 'lights', 0.11 m beyond the wing skin); the wing structure alone spans 10.84 m",
      ],
    },
  },

  // FlightGear T-50 (PAK FA prototype; Aircraft-2020 archive; GPL-3.0) for the Su-57. All-moving fins and stabs,
  // LEVCONs (FG "lerx", driven by elevator), whole-nozzle pitch/yaw vectoring about one gimbal per engine (only
  // pitch mapped), sliding canopy. Gear.xml is listed twice in T-50.xml (converted once).
  su57: {
    license: 'GPL-3.0 (FlightGear T-50 by Petar Jedvaj, Ummon Karpe, StuartC; see the source License.txt)',
    source: 'https://mirrors.ibiblio.org/flightgear/ftp/Aircraft-2020/T-50.zip (sha256 3db84f8e8b53a2f7c8c69de642e194c3e1067448a45a3cf1360e30fdf1c8197d)',
    submodels: ['Gear', 'LEngine', 'REngine'],
    diagStaged: true,
    split: {
      antenas: { axis: 'x', at: 0.4, by: 'min', below: 'antenas_probe', above: 'antenas', reason: 'nose pitot boom (prototype) separated from the antennas mesh so it can be hidden via model.hide' },
    },
    hide: {
      heat: 'engine-running glow disc in the nozzle (FG select on engines/running + emission animation)',
      pylons: 'stores pylons',
      // the retracted probe's outer fairing ('fuel-probe') is flush with the skin and stays (hiding it opens a hole)
      'fuel-lever': 'refuelling-probe linkage (inside the skin, retracted)',
      'fuel-intake': 'refuelling-probe head (inside the skin, retracted)',
    },
    mapping: [
      { logical: 'stab_L', nodes: ['left-horizontal-stabilizer'], anim: { obj: 'left-horizontal-stabilizer', prop: 'elevator' }, drive: 'stab_L', sense: 'teDown' },
      { logical: 'stab_R', nodes: ['right-horizontal-stabilizer'], anim: { obj: 'right-horizontal-stabilizer', prop: 'elevator' }, drive: 'stab_R', sense: 'teDown' },
      { logical: 'vtail_L', anim: { obj: 'left-vertical-stabilizer', prop: 'rudder' }, drive: 'vtail_L', sense: 'teLeft' },
      { logical: 'vtail_R', anim: { obj: 'right-vertical-stabilizer', prop: 'rudder' }, drive: 'vtail_R', sense: 'teLeft' },
      { logical: 'aileron_L', anim: { obj: 'left-aileron', prop: 'aileron' }, drive: 'ail_L', sense: 'teDown' },
      { logical: 'aileron_R', anim: { obj: 'right-aileron', prop: 'aileron' }, drive: 'ail_R', sense: 'teDown' },
      { logical: 'flaperon_L', anim: { obj: 'left-flap', prop: 'aileron' }, drive: 'flaperon_L', sense: 'teDown' },
      { logical: 'flaperon_R', anim: { obj: 'right-flap', prop: 'aileron' }, drive: 'flaperon_R', sense: 'teDown' },
      { logical: 'lef_L', anim: { obj: 'left-slat', prop: 'flap' }, drive: 'lef_L', sense: 'leDown' },
      { logical: 'lef_R', anim: { obj: 'right-slat', prop: 'flap' }, drive: 'lef_R', sense: 'leDown' },
      { logical: 'levcon_L', anim: { obj: 'left-lerx', prop: 'elevator' }, drive: 'levcon_L', sense: 'leDown' },
      { logical: 'levcon_R', anim: { obj: 'right-lerx', prop: 'elevator' }, drive: 'levcon_R', sense: 'leDown' },
      // whole nozzle (inner cone 'orb' + 16 petals) about the gimbal; the nozzle 'base' is not moved by FG
      { logical: 'tvc_L', anim: { obj: 'orb', prop: 'elevator', nth: 0 }, nodes: ['orb', ...Array.from({ length: 16 }, (_, i) => String(i))], drive: 'tvc_L', sense: 'teDown', cantDeg: -32 },
      { logical: 'tvc_R', anim: { obj: 'orb', prop: 'elevator', nth: 1 }, nodes: ['orb.dup1', ...Array.from({ length: 16 }, (_, i) => `${i}.dup1`)], drive: 'tvc_R', sense: 'teDown', cantDeg: 32 },
      // landing gear (doors in T-50.xml, legs in Gear.xml); front-gear-door-3 and front-post are not animated in FG
      ...(['L', 'R'] as const).flatMap((s): MappingSpec[] => {
        const side = s === 'L' ? 'left' : 'right';
        return [
          { logical: `gearNoseDoorFwd_${s}`, anim: gearAnim(`${side}-front-gear-door-1`), drive: 'gear', staged: 'gear', segments: true, note: 'FG: closed at gear up and down, open only in transit' },
          { logical: `gearNoseDoorAft_${s}`, anim: gearAnim(`${side}-front-gear-door-2`), drive: 'gear', staged: 'gear' },
        ];
      }),
      { logical: 'gearNose', anim: gearAnim('front-strut'), nodes: ['front-strut', 'front-wheel', 'front-tyre'], drive: 'gear', staged: 'gear' },
      ...(['L', 'R'] as const).flatMap((s): MappingSpec[] => {
        const side = s === 'L' ? 'left' : 'right';
        return [
          { logical: `gearDoor_${s}`, anim: gearAnim(`${side}-main-gear-door`), drive: 'gear', staged: 'gear' },
          { logical: `gearMain_${s}`, anim: gearAnim(`${side}-strut`), nodes: [`${side}-strut`, `${side}-wheel`, `${side}-tyre`], drive: 'gear', staged: 'gear' },
        ];
      }),
      { logical: 'canopy', anim: { obj: 'canopy', prop: 'canopy', type: 'translate' }, nodes: ['canopy', 'glass'], drive: 'canopy', staged: 'canopy', note: 'FG slides the canopy 1 m aft/up along its rails (translate)' },
    ],
    keypoints: {
      probe: ['antenas_probe'],
      nozzles: [
        { id: 'left', objects: ['orb', 'base', ...Array.from({ length: 16 }, (_, i) => String(i))], tvc: ['tvc_L'], note: 'axisymmetric nozzle: 16 static petals (no area animation in FG); gimbal = FG TVC centre' },
        { id: 'right', objects: ['orb.dup1', 'base.dup1', ...Array.from({ length: 16 }, (_, i) => `${i}.dup1`)], tvc: ['tvc_R'], note: 'see left' },
      ],
      wheels: [
        { id: 'nose', tyre: ['front-tyre'], strut: 'gearNose' },
        { id: 'left', tyre: ['left-tyre'], strut: 'gearMain_L' },
        { id: 'right', tyre: ['right-tyre'], strut: 'gearMain_R' },
      ],
      eye: 'T-50-jsbsim-set.xml',
      fdm: [
        { file: 'T-50.xml', kind: 'jsbsim' },
        { file: 'T-50-yasim.xml', kind: 'yasim' },
      ],
      notes: ['probeTip = tip of the nose pitot boom, exported as its own node antenas_probe (hide it via model.hide for a production Su-57)'],
    },
  },
};
// FlightGear F-35B as itself: the F-35A preset plus the STOVL parts. Doors open with the lift system's conversion
// state (FG `mixture`: 1 = conventional, ≤ 0.5 = converted); the 3BSM nozzle end (plug and petals) swivels about FG
// x = 4.5 m with the nozzleSwivel effector and yaws in its own frame (nested inside the swivel — FG yaws it about the
// body axis); the lift fan shows and spins while converted.
{
  const base = PRESETS.f35a;
  const hide = Object.fromEntries(Object.entries(base.hide).filter(([k]) => k !== 'fan'));
  const nozzleEnd = ['ReheatL', 'plume', 'FlameModel', 'NozzlePlug', ...['009', '013', '014', '015', '016', '017', '018', '019', '020', '021', '022', '023'].map((n) => `NozzlePetal.${n}`)];
  const doors: [string, string][] = [
    ['liftFanDoor', 'door fan'],
    ['liftFanDoorLower_L', 'door fanL'],
    ['liftFanDoorLower_R', 'door fanR'],
    ['auxInletDoor_L', 'door topL'],
    ['auxInletDoor_R', 'door topR'],
    ['nozzleBayDoor_L', 'door engineL'],
    ['nozzleBayDoor_R', 'door engineR'],
    ['rollPostDoor_L', 'thrusterL'],
    ['rollPostDoor_R', 'thrusterR'],
  ];
  PRESETS.f35b = {
    ...base,
    hide,
    mapping: [
      ...base.mapping,
      { logical: 'nozzleSwivel', nodes: nozzleEnd, anim: { obj: 'NozzlePlug', prop: 'mixture' }, drive: 'nozzleSwivel', sense: 'teDown', note: '3BSM swivel (FG: one rotation about the pivot at x = 4.5 m) driven by the physics swivel angle; exit down for positive' },
      { logical: 'nozzleYaw', nodes: nozzleEnd, anim: { obj: 'NozzlePlug', prop: 'nozzle-yaw' }, drive: 'nozzleYaw', sense: 'teLeft', note: 'nested inside the swivel: the yaw turns the nozzle in its own frame, as the physics does' },
      ...doors.map(([logical, obj]): MappingSpec => ({ logical, anim: { obj, prop: 'mixture' }, drive: 'stovl', staged: 'stovl' })),
      { logical: 'liftFan', anim: { obj: 'fan', prop: 'n2' }, drive: 'liftFan', spin: 900, note: 'FG shows the fan only in STOVL mode; spins with the engine while the clutch is engaged' },
    ],
  };
}
// FG multiplay aliases used in the F-16 XML (f16-base.xml) — documentation for hinges.json
const MP_ALIASES: Record<string, string> = {
  'sim/multiplay/generic/float[0]': 'engines/engine[0]/nozzle-pos-norm',
  'sim/multiplay/generic/float[4]': 'fdm/jsbsim/fcs/dht-right-pos-rad',
  'sim/multiplay/generic/float[5]': 'fdm/jsbsim/fcs/left-flaperon-norm',
  'sim/multiplay/generic/float[6]': 'fdm/jsbsim/fcs/right-flaperon-norm',
  'sim/multiplay/generic/float[7]': 'gear/gear[0]/steering-norm',
};
const preset: Preset = PRESETS[ID] ?? { submodels: [], hide: {}, mapping: [] };
if (!PRESETS[ID]) console.warn(`[convert-fg] no preset for '${ID}': no sub-models, no default hides, generic gear/canopy mapping only`);

// ───────────────────────────── small math (column-major 4×4, glTF layout) ─────────────────────────────
type M4 = number[];
const I4 = (): M4 => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
function mul(a: M4, b: M4): M4 {
  const o = new Array<number>(16);
  for (let c = 0; c < 4; c++)
    for (let r = 0; r < 4; r++) o[c * 4 + r] = a[r] * b[c * 4] + a[4 + r] * b[c * 4 + 1] + a[8 + r] * b[c * 4 + 2] + a[12 + r] * b[c * 4 + 3];
  return o;
}
const mulAll = (...ms: M4[]) => ms.reduce((a, b) => mul(a, b), I4());
const T = (t: Vec3): M4 => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, t[0], t[1], t[2], 1];
const S = (s: Vec3): M4 => [s[0], 0, 0, 0, 0, s[1], 0, 0, 0, 0, s[2], 0, 0, 0, 0, 1];
const sub3 = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const add3 = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const scl3 = (a: Vec3, k: number): Vec3 => [a[0] * k, a[1] * k, a[2] * k];
const dot3 = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const len3 = (a: Vec3) => Math.hypot(a[0], a[1], a[2]);
const norm3 = (a: Vec3): Vec3 => {
  const l = len3(a);
  return l > 0 ? scl3(a, 1 / l) : [0, 0, 0];
};
const neg3 = (a: Vec3): Vec3 => [-a[0], -a[1], -a[2]];
/** rotation by `rad` about unit-or-not `axis` through the origin, right-hand rule */
function R(axis: Vec3, rad: number): M4 {
  const [x, y, z] = norm3(axis);
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  const t = 1 - c;
  return [t * x * x + c, t * x * y + s * z, t * x * z - s * y, 0, t * x * y - s * z, t * y * y + c, t * y * z + s * x, 0, t * x * z + s * y, t * y * z - s * x, t * z * z + c, 0, 0, 0, 0, 1];
}
const aboutPoint = (m: M4, c: Vec3) => mulAll(T(c), m, T(neg3(c)));
const xp = (m: M4, p: Vec3): Vec3 => [
  m[0] * p[0] + m[4] * p[1] + m[8] * p[2] + m[12],
  m[1] * p[0] + m[5] * p[1] + m[9] * p[2] + m[13],
  m[2] * p[0] + m[6] * p[1] + m[10] * p[2] + m[14],
];
const xd = (m: M4, d: Vec3): Vec3 => [m[0] * d[0] + m[4] * d[1] + m[8] * d[2], m[1] * d[0] + m[5] * d[1] + m[9] * d[2], m[2] * d[0] + m[6] * d[1] + m[10] * d[2]];
function invAffine(m: M4): M4 {
  const [a, b, c, d, e, f, g, h, i] = [m[0], m[4], m[8], m[1], m[5], m[9], m[2], m[6], m[10]]; // rows
  const A = e * i - f * h;
  const B = -(d * i - f * g);
  const C = d * h - e * g;
  const det = a * A + b * B + c * C;
  if (Math.abs(det) < 1e-15) throw new Error('singular matrix');
  const inv3 = [A, -(b * i - c * h), b * f - c * e, B, a * i - c * g, -(a * f - c * d), C, -(a * h - b * g), a * e - b * d].map((x) => x / det); // row-major
  const o: M4 = [inv3[0], inv3[3], inv3[6], 0, inv3[1], inv3[4], inv3[7], 0, inv3[2], inv3[5], inv3[8], 0, 0, 0, 0, 1];
  const t = xd(o, [m[12], m[13], m[14]]);
  o[12] = -t[0];
  o[13] = -t[1];
  o[14] = -t[2];
  return o;
}
const isIdentity = (m: M4) => m.every((v, i) => Math.abs(v - (i % 5 === 0 ? 1 : 0)) < 1e-12);
/** FG model frame → GLB (AC3D) frame and back */
const FG2AC: M4 = [1, 0, 0, 0, 0, 0, -1, 0, 0, 1, 0, 0, 0, 0, 0, 1];
const AC2FG: M4 = [1, 0, 0, 0, 0, 0, 1, 0, 0, -1, 0, 0, 0, 0, 0, 1];
const fgToAc = (p: Vec3): Vec3 => [p[0], p[2], -p[1]];
const r4 = (x: number) => Math.round(x * 1e4) / 1e4 + 0; // + 0 turns -0 into 0
const r6 = (x: number) => Math.round(x * 1e6) / 1e6 + 0;
const rv = (v: Vec3, f = r4): Vec3 => [f(v[0]), f(v[1]), f(v[2])];

/** glTF node transform fields for a local matrix (TRS when it decomposes cleanly, else `matrix`). */
function nodeTransform(m: M4): Pick<NodeDef, 'translation' | 'rotation' | 'scale' | 'matrix'> {
  if (isIdentity(m)) return {};
  const out: Pick<NodeDef, 'translation' | 'rotation' | 'scale' | 'matrix'> = {};
  const t: Vec3 = [m[12], m[13], m[14]];
  const cols: Vec3[] = [
    [m[0], m[1], m[2]],
    [m[4], m[5], m[6]],
    [m[8], m[9], m[10]],
  ];
  const s = cols.map(len3) as Vec3;
  const r = cols.map((c, i) => scl3(c, 1 / s[i]));
  const ortho = Math.abs(dot3(r[0], r[1])) < 1e-6 && Math.abs(dot3(r[0], r[2])) < 1e-6 && Math.abs(dot3(r[1], r[2])) < 1e-6;
  const det = r[0][0] * (r[1][1] * r[2][2] - r[2][1] * r[1][2]) - r[1][0] * (r[0][1] * r[2][2] - r[2][1] * r[0][2]) + r[2][0] * (r[0][1] * r[1][2] - r[1][1] * r[0][2]);
  if (!ortho || det < 0) return { matrix: m.map(r6) };
  if (len3(t) > 0) out.translation = rv(t, r6);
  // rotation matrix (columns r0 r1 r2) → quaternion
  const [m00, m10, m20] = r[0];
  const [m01, m11, m21] = r[1];
  const [m02, m12, m22] = r[2];
  const tr = m00 + m11 + m22;
  let q: [number, number, number, number];
  if (tr > 0) {
    const k = 0.5 / Math.sqrt(tr + 1);
    q = [(m21 - m12) * k, (m02 - m20) * k, (m10 - m01) * k, 0.25 / k];
  } else if (m00 > m11 && m00 > m22) {
    const k = 2 * Math.sqrt(1 + m00 - m11 - m22);
    q = [0.25 * k, (m01 + m10) / k, (m02 + m20) / k, (m21 - m12) / k];
  } else if (m11 > m22) {
    const k = 2 * Math.sqrt(1 + m11 - m00 - m22);
    q = [(m01 + m10) / k, 0.25 * k, (m12 + m21) / k, (m02 - m20) / k];
  } else {
    const k = 2 * Math.sqrt(1 + m22 - m00 - m11);
    q = [(m02 + m20) / k, (m12 + m21) / k, 0.25 * k, (m10 - m01) / k];
  }
  const ql = Math.hypot(...q);
  q = q.map((x) => x / ql) as typeof q;
  if (Math.abs(q[3] - 1) > 1e-12) out.rotation = q.map((x) => r6(x)) as typeof q;
  if (s.some((x) => Math.abs(x - 1) > 1e-9)) out.scale = rv(s, r6);
  return out;
}

// ───────────────────────────── minimal XML (FlightGear PropertyList) ─────────────────────────────
interface XNode {
  tag: string;
  attrs: Record<string, string>;
  kids: XNode[];
  text: string;
}
const decodeXml = (s: string) =>
  s.replace(/&(lt|gt|amp|quot|apos|#\d+|#x[0-9a-f]+);/gi, (_, e: string) =>
    e === 'lt' ? '<' : e === 'gt' ? '>' : e === 'amp' ? '&' : e === 'quot' ? '"' : e === 'apos' ? "'" : String.fromCodePoint(e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : Number(e.slice(1))),
  );
function parseXml(src: string, file: string): XNode {
  const root = parseXmlDoc(src, file);
  const pl = root.kids.find((k) => k.tag === 'PropertyList');
  if (!pl) throw new Error(`${file}: no <PropertyList>`);
  return pl;
}
/** whole document (`#document` node) — also for non-PropertyList files (JSBSim `<fdm_config>`, YASim `<airplane>`) */
function parseXmlDoc(src: string, file: string): XNode {
  const s = src
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<!\[CDATA\[[\s\S]*?\]\]>/g, '')
    .replace(/<\?[\s\S]*?\?>/g, '')
    .replace(/<!DOCTYPE[^>]*>/gi, '');
  const root: XNode = { tag: '#document', attrs: {}, kids: [], text: '' };
  const stack = [root];
  const re = /<(\/?)([A-Za-z_][\w.:-]*)((?:\s+[\w.:-]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>|([^<]+)/g;
  for (let m = re.exec(s); m; m = re.exec(s)) {
    const top = stack[stack.length - 1];
    if (m[5] !== undefined) {
      top.text += m[5];
      continue;
    }
    const [, close, tag, attrStr, selfClose] = m;
    if (close) {
      if (top.tag !== tag) throw new Error(`${file}: </${tag}> closes <${top.tag}>`);
      stack.pop();
      continue;
    }
    const attrs: Record<string, string> = {};
    for (const a of attrStr.matchAll(/([\w.:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) attrs[a[1]] = decodeXml(a[2] ?? a[3] ?? '');
    const node: XNode = { tag, attrs, kids: [], text: '' };
    top.kids.push(node);
    if (!selfClose) stack.push(node);
  }
  if (stack.length !== 1) throw new Error(`${file}: unclosed <${stack[stack.length - 1].tag}>`);
  const fix = (n: XNode) => {
    n.text = decodeXml(n.text).trim();
    n.kids.forEach(fix);
  };
  fix(root);
  return root;
}
const kid = (n: XNode | undefined, tag: string) => n?.kids.find((k) => k.tag === tag);
const kidsOf = (n: XNode | undefined, tag: string) => n?.kids.filter((k) => k.tag === tag) ?? [];
const at = (n: XNode | undefined, path: string) => path.split('/').reduce<XNode | undefined>((a, t) => kid(a, t), n);
const txt = (n: XNode | undefined, path: string) => at(n, path)?.text;
function numAt(n: XNode | undefined, path: string): number | undefined {
  const t = txt(n, path);
  if (t === undefined || t === '') return undefined;
  const v = Number(t);
  return Number.isFinite(v) ? v : undefined;
}
const compactXml = (n: XNode): string =>
  n.kids.length ? `${n.tag}(${n.kids.map(compactXml).join(', ')})` : n.text !== '' ? `${n.tag}=${n.text}` : n.tag;

function loadPropertyList(file: string): XNode {
  const pl = parseXml(readFileSync(file, 'utf8'), file);
  const inc = pl.attrs.include;
  if (inc) {
    const base = loadPropertyList(resolve(dirname(file), inc));
    return { ...pl, kids: [...base.kids, ...pl.kids] };
  }
  return pl;
}

// ───────────────────────────── locating files ─────────────────────────────
const XML_PATH = resolve(XML);
const MODEL_DIR = dirname(XML_PATH);
function findAircraftRoot(dir: string): string {
  for (let d = dir; d !== dirname(d); d = dirname(d)) if (readdirSync(d).some((f) => f.endsWith('-set.xml'))) return d;
  return dirname(dir);
}
const AC_ROOT = findAircraftRoot(MODEL_DIR);
/** FG path ("Aircraft/<dir>/…", or relative to the referencing file) → local file, or null */
function resolveFgPath(p: string, curDir: string): string | null {
  const m = /^\/?Aircraft\/[^/]+\/(.+)$/.exec(p);
  const cands = m ? [join(AC_ROOT, m[1])] : [resolve(curDir, p), join(AC_ROOT, p)];
  return cands.find((c) => existsSync(c) && statSync(c).isFile()) ?? null;
}
const rel = (p: string) => relative(process.cwd(), p);

// ───────────────────────────── model parts (main .ac + sub-models) ─────────────────────────────
interface Part {
  /** '' = main model, else the sub-model's <name> (unnamed sub-models: the file name of <path> without extension) */
  name: string;
  /** what the preset's `submodels` list matched: <name>, or the file name of <path> ('' = main model) */
  key: string;
  xmlFile: string | null;
  xml: XNode | null;
  acFile: string;
  ac: AcFile;
  /** part FG frame → main FG frame */
  placeFg: M4;
  /** part AC frame → main AC (GLB) frame = FG2AC · placeFg · AC2FG */
  placeAc: M4;
  notes: string[];
}

const mainXml = loadPropertyList(XML_PATH);
const mainAcPath = txt(mainXml, 'path');
if (!mainAcPath) throw new Error(`${XML}: no <path>`);
const parts: Part[] = [];
const warnings: string[] = [];
const warn = (s: string) => {
  warnings.push(s);
  console.warn(`[convert-fg] ${s}`);
};
function loadAc(file: string): AcFile {
  const ac = parseAc3d(readFileSync(file, 'utf8'), rel(file));
  for (const w of ac.warnings.slice(0, 5)) warn(w);
  if (ac.warnings.length > 5) warn(`${rel(file)}: ${ac.warnings.length - 5} more parser warnings`);
  return ac;
}
{
  const f = resolveFgPath(mainAcPath, MODEL_DIR);
  if (!f) throw new Error(`main model ${mainAcPath} not found`);
  // the main model's own <offsets> apply to everything (sub-models and animations too) — identity for the F-16
  const off = kid(mainXml, 'offsets');
  if (off && off.kids.length) warn(`main <offsets> ignored (it moves the whole model uniformly): ${compactXml(off)}`);
  parts.push({ name: '', key: '', xmlFile: XML_PATH, xml: mainXml, acFile: f, ac: loadAc(f), placeFg: I4(), placeAc: I4(), notes: [] });
}

/** FG `<offsets>` → matrix (OSG: pitch about y, then roll about x, then heading about z, then translate) */
function offsetsMatrix(off: XNode | undefined): M4 {
  if (!off) return I4();
  const d = Math.PI / 180;
  const rot = mulAll(R([0, 0, 1], (numAt(off, 'heading-deg') ?? 0) * d), R([1, 0, 0], (numAt(off, 'roll-deg') ?? 0) * d), R([0, 1, 0], (numAt(off, 'pitch-deg') ?? 0) * d));
  return mul(T([numAt(off, 'x-m') ?? 0, numAt(off, 'y-m') ?? 0, numAt(off, 'z-m') ?? 0]), rot);
}

/** Axis of a rotate/translate animation: two-point or centre+direction form (FG frame). */
function animAxis(a: XNode): { center: Vec3; dir: Vec3; p1: Vec3; p2: Vec3; twoPoint: boolean } | null {
  const ax = kid(a, 'axis');
  if (ax && kid(ax, 'x1-m')) {
    const p1: Vec3 = [numAt(ax, 'x1-m') ?? 0, numAt(ax, 'y1-m') ?? 0, numAt(ax, 'z1-m') ?? 0];
    const p2: Vec3 = [numAt(ax, 'x2-m') ?? 0, numAt(ax, 'y2-m') ?? 0, numAt(ax, 'z2-m') ?? 0];
    return { center: scl3(add3(p1, p2), 0.5), dir: norm3(sub3(p2, p1)), p1, p2, twoPoint: true };
  }
  const dir: Vec3 = [numAt(ax, 'x') ?? 0, numAt(ax, 'y') ?? 0, numAt(ax, 'z') ?? 0];
  if (len3(dir) === 0) return null;
  const center: Vec3 = [numAt(a, 'center/x-m') ?? 0, numAt(a, 'center/y-m') ?? 0, numAt(a, 'center/z-m') ?? 0];
  const u = norm3(dir);
  return { center, dir: u, p1: center, p2: add3(center, u), twoPoint: false };
}

/** Constant transform of a property-less, expression-less animation (FG frame), or null if not constant. */
function staticAnimMatrix(a: XNode): M4 | null {
  const type = txt(a, 'type');
  if (txt(a, 'property') || kid(a, 'expression') || kid(a, 'interpolation')) return null;
  const factor = numAt(a, 'factor') ?? 1;
  if (type === 'translate') {
    const ax = animAxis(a);
    if (!ax) return null;
    const v = (numAt(a, 'offset-m') ?? 0) + factor * (numAt(a, 'starting-position-m') ?? 0);
    return T(scl3(ax.dir, v));
  }
  if (type === 'rotate') {
    const ax = animAxis(a);
    if (!ax) return null;
    const deg = (numAt(a, 'offset-deg') ?? 0) + factor * (numAt(a, 'starting-position-deg') ?? 0);
    return aboutPoint(R(ax.dir, (deg * Math.PI) / 180), ax.center);
  }
  if (type === 'scale') {
    const off = numAt(a, 'offset') ?? 0;
    const sc: Vec3 = [numAt(a, 'x-offset') ?? off, numAt(a, 'y-offset') ?? off, numAt(a, 'z-offset') ?? off];
    if (sc.some((x) => x === 0)) warn(`static scale animation with a zero component: ${compactXml(a)}`);
    return aboutPoint(S(sc), [numAt(a, 'center/x-m') ?? 0, numAt(a, 'center/y-m') ?? 0, numAt(a, 'center/z-m') ?? 0]);
  }
  return null;
}
const animObjects = (a: XNode) => kidsOf(a, 'object-name').map((o) => o.text);

const skippedModels: { name: string; path: string; reason: string }[] = [];
const includedModels = new Set<string>();
for (const m of kidsOf(mainXml, 'model')) {
  const xmlName = txt(m, 'name') ?? '';
  const path = txt(m, 'path') ?? '';
  // unnamed sub-models (e.g. the F-35B's Engine.xml/Gear.xml) are selected by the file name of their <path>
  const key = xmlName || basename(path);
  if (!preset.submodels.includes(key)) {
    skippedModels.push({ name: xmlName, path, reason: txt(m, 'usage') === 'interior' ? 'interior' : 'not part of the exterior airframe preset' });
    continue;
  }
  // FG loads a <model> listed twice twice (overlapping copies, e.g. the T-50's Gear): convert it once
  const sig = `${key}|${path}|${kid(m, 'offsets') ? compactXml(kid(m, 'offsets')!) : ''}`;
  if (includedModels.has(sig)) {
    skippedModels.push({ name: xmlName, path, reason: 'duplicate <model> entry (same name, path and offsets) — FG loads it twice; converted once' });
    continue;
  }
  includedModels.add(sig);
  const name = xmlName || basename(path).replace(/\.[^.]+$/, '');
  const xmlFile = resolveFgPath(path, MODEL_DIR);
  if (!xmlFile) {
    warn(`sub-model ${name}: ${path} not found`);
    continue;
  }
  let subXml: XNode | null = null;
  let acFile = xmlFile;
  if (xmlFile.endsWith('.xml')) {
    subXml = loadPropertyList(xmlFile);
    const p = txt(subXml, 'path');
    const f = p ? resolveFgPath(p, dirname(xmlFile)) : null;
    if (!f) {
      warn(`sub-model ${name}: its <path> ${p} not found`);
      continue;
    }
    acFile = f;
    if (kidsOf(subXml, 'model').length) warn(`sub-model ${name}: nested <model>s not converted`);
  }
  const notes: string[] = [];
  // parent animations on the sub-model with no property are constant transforms: compose them in FG
  // order (first listed = outermost) outside the <offsets> alignment node
  let place = I4();
  for (const a of kidsOf(mainXml, 'animation')) {
    if (!xmlName || !animObjects(a).includes(xmlName)) continue; // FG can only address named sub-models
    const type = txt(a, 'type') ?? '';
    if (['select', 'noshadow', 'range', 'material'].includes(type)) continue;
    const mtx = staticAnimMatrix(a);
    if (mtx) {
      place = mul(place, mtx);
      notes.push(`constant ${type} from ${basename(XML_PATH)} applied: ${compactXml(a)}`);
    } else warn(`sub-model ${name}: property-driven parent animation not converted: ${compactXml(a)}`);
  }
  const subOff = subXml ? kid(subXml, 'offsets') : undefined;
  const placeFg = mulAll(place, offsetsMatrix(kid(m, 'offsets')), offsetsMatrix(subOff));
  parts.push({ name, key, xmlFile: subXml ? xmlFile : null, xml: subXml, acFile, ac: loadAc(acFile), placeFg, placeAc: mulAll(FG2AC, placeFg, AC2FG), notes });
}
for (const n of preset.submodels) if (!parts.some((p) => p.key === n)) warn(`preset sub-model '${n}' not found in ${basename(XML_PATH)}`);

// ───────────────────────────── animations & effect rotations → hinges ─────────────────────────────
interface AnimRec {
  file: string;
  part: string;
  order: number;
  type: string;
  objects: string[];
  property: string | null;
  propertyAlias?: string;
  expression: boolean;
  factor: number;
  offset: number;
  min: number | null;
  max: number | null;
  interpolation: [number, number][] | null;
  condition: string | null;
  /** as written, in the part's FG frame */
  fg: { center?: Vec3; axis?: Vec3; p1?: Vec3; p2?: Vec3 };
  /** hinge line (rotate) or direction (translate) in the GLB frame */
  p1?: Vec3;
  p2?: Vec3;
  direction?: Vec3;
  constant: boolean;
}
interface EffectRec {
  file: string;
  objects: string[];
  property: string | null;
  fg: { p1: Vec3; p2: Vec3 };
  p1: Vec3;
  p2: Vec3;
}
interface SelectRec {
  file: string;
  objects: string[];
  condition: string | null;
}
const anims: AnimRec[] = [];
const effects: EffectRec[] = [];
const selects: SelectRec[] = [];
for (const part of parts) {
  if (!part.xml || !part.xmlFile) continue;
  const file = rel(part.xmlFile);
  const toGlb = (p: Vec3) => fgToAc(xp(part.placeFg, p));
  let order = 0;
  for (const a of kidsOf(part.xml, 'animation')) {
    const type = txt(a, 'type') ?? '';
    const objects = animObjects(a);
    if (type === 'select') {
      selects.push({ file, objects, condition: kid(a, 'condition') ? compactXml(kid(a, 'condition')!) : null });
      continue;
    }
    if (type !== 'rotate' && type !== 'translate' && type !== 'spin') continue;
    const unit = type === 'translate' ? 'm' : 'deg';
    const property = txt(a, 'property') ?? null;
    const interp = kid(a, 'interpolation');
    const rec: AnimRec = {
      file,
      part: part.name,
      order: order++,
      type,
      objects,
      property,
      expression: !!kid(a, 'expression'),
      factor: numAt(a, 'factor') ?? 1,
      offset: numAt(a, `offset-${unit}`) ?? 0,
      min: numAt(a, `min-${unit}`) ?? null,
      max: numAt(a, `max-${unit}`) ?? null,
      interpolation: interp ? kidsOf(interp, 'entry').map((e) => [numAt(e, 'ind') ?? 0, numAt(e, 'dep') ?? 0]) : null,
      condition: kid(a, 'condition') ? compactXml(kid(a, 'condition')!) : null,
      fg: {},
      constant: !property && !kid(a, 'expression'),
    };
    if (property && MP_ALIASES[property]) rec.propertyAlias = MP_ALIASES[property];
    const ax = animAxis(a);
    if (!ax) warn(`${file}: ${type} of ${objects.join(',')} has no usable axis`);
    else if (type === 'rotate' || type === 'spin') {
      rec.fg = ax.twoPoint ? { p1: ax.p1, p2: ax.p2 } : { center: ax.center, axis: rv(ax.dir, r6) };
      rec.p1 = rv(toGlb(ax.p1), r6);
      rec.p2 = rv(toGlb(ax.p2), r6);
    } else {
      rec.fg = ax.twoPoint ? { p1: ax.p1, p2: ax.p2 } : { axis: rv(ax.dir, r6) };
      rec.direction = rv(norm3(fgToAc(xd(part.placeFg, ax.dir))), r6);
    }
    anims.push(rec);
  }
  for (const e of kidsOf(part.xml, 'effect')) {
    const p = kid(e, 'parameters');
    if (!p || numAt(p, 'rotation-x1') === undefined) continue;
    const g = (k: string) => numAt(p, k) ?? 0;
    const p1: Vec3 = [g('rotation-x1'), g('rotation-y1'), g('rotation-z1')];
    const p2: Vec3 = [g('rotation-x2'), g('rotation-y2'), g('rotation-z2')];
    effects.push({ file, objects: animObjects(e), property: txt(p, 'rotation-rad/use') ?? txt(p, 'rotation-rad') ?? null, fg: { p1, p2 }, p1: rv(toGlb(p1), r6), p2: rv(toGlb(p2), r6) });
  }
}

// ───────────────────────────── scene graph ─────────────────────────────
interface SNode {
  name: string;
  local: M4;
  world: M4;
  obj: AcObject | null;
  part: Part;
  kids: SNode[];
  parent: SNode | null;
}
const hide = new Map<string, string>(flag('no-default-hide') ? [] : Object.entries(preset.hide));
for (const h of csv(opt('hide'))) hide.set(h, 'command line --hide');
for (const s of csv(opt('show'))) hide.delete(s);
const hidden: { name: string; reason: string; part: string }[] = [];
/** GLB-frame vertices of hidden objects (for key points such as a removed probe) */
const hiddenGeom = new Map<string, Vec3[]>();
const splitDone: { name: string; into: string[]; reason: string }[] = [];

/** world (GLB) matrix of a node under construction: product of the locals up the parent chain */
function chainWorld(n: SNode | null): M4 {
  let m = I4();
  for (let p = n; p; p = p.parent) m = mul(p.local, m);
  return m;
}
function recordHidden(o: AcObject, parent: SNode, name: string) {
  const out: Vec3[] = hiddenGeom.get(name) ?? [];
  const visit = (x: AcObject, pw: M4) => {
    const w = mul(pw, acLocalMatrix(x));
    for (let i = 0; i < x.vertices.length; i += 3) out.push(xp(w, [x.vertices[i], x.vertices[i + 1], x.vertices[i + 2]]));
    x.kids.forEach((k) => visit(k, w));
  };
  visit(o, chainWorld(parent));
  hiddenGeom.set(name, out);
}
/** split an object's polygons by a coordinate (object parent frame); vertex arrays are compacted per half */
function splitObject(o: AcObject, sp: SplitSpec): AcObject[] {
  const m = acLocalMatrix(o);
  const V = o.vertices;
  const k = 'xyz'.indexOf(sp.axis);
  const halves: AcObject['surfaces'][] = [[], []];
  for (const s of o.surfaces) {
    const vals = s.refs.map((r) => xp(m, [V[r * 3], V[r * 3 + 1], V[r * 3 + 2]])[k]);
    const v = sp.by === 'min' ? Math.min(...vals) : sp.by === 'max' ? Math.max(...vals) : vals.reduce((a, b) => a + b, 0) / vals.length;
    halves[v < sp.at ? 0 : 1].push(s);
  }
  const out: AcObject[] = [];
  halves.forEach((surfs, i) => {
    if (!surfs.length) return;
    const remap = new Map<number, number>();
    const verts: number[] = [];
    const ns = surfs.map((s) => ({
      ...s,
      refs: s.refs.map((r) => {
        let j = remap.get(r);
        if (j === undefined) {
          j = verts.length / 3;
          remap.set(r, j);
          verts.push(V[r * 3], V[r * 3 + 1], V[r * 3 + 2]);
        }
        return j;
      }),
    }));
    out.push({ ...o, name: i === 0 ? sp.below : sp.above, vertices: verts, surfaces: ns, kids: [] });
  });
  if (o.kids.length) {
    if (out.length) out[out.length - 1].kids = o.kids;
    warn(`split ${o.name}: its ${o.kids.length} child object(s) stay with '${out[out.length - 1]?.name}'`);
  }
  return out;
}

function buildNodes(o: AcObject, part: Part, parent: SNode, isHalf = false): SNode[] {
  const name = o.name ?? `${o.type}`;
  if (hide.has(name)) {
    hidden.push({ name, reason: hide.get(name)!, part: part.name || basename(part.acFile) });
    recordHidden(o, parent, name);
    return [];
  }
  const sp = isHalf ? undefined : preset.split?.[name];
  if (sp) {
    const halves = splitObject(o, sp);
    splitDone.push({ name, into: halves.map((h) => h.name ?? ''), reason: sp.reason });
    return halves.flatMap((h) => buildNodes(h, part, parent, true));
  }
  const n = buildNode(o, part, parent);
  return n ? [n] : [];
}
function buildNode(o: AcObject, part: Part, parent: SNode): SNode | null {
  const name = o.name ?? `${o.type}`;
  if (o.hidden) warn(`${name}: AC3D 'hidden' flag ignored (exported)`);
  if (o.rot && o.rot.some((v, i) => Math.abs(v - (i % 4 === 0 ? 1 : 0)) > 1e-9))
    warn(`${name}: 'rot' read as row-major R with v_parent = R·v + loc (OpenSceneGraph convention) — verify orientation`);
  const n: SNode = { name, local: acLocalMatrix(o), world: I4(), obj: o, part, kids: [], parent };
  for (const k of o.kids) n.kids.push(...buildNodes(k, part, n));
  if (o.kids.length && !n.kids.length && !o.surfaces.length) {
    // a group whose children were all hidden carries nothing
    hidden.push({ name, reason: 'empty after hiding its children', part: part.name || basename(part.acFile) });
    return null;
  }
  return n;
}
const root: SNode = { name: ID, local: I4(), world: I4(), obj: null, part: parts[0], kids: [], parent: null };
for (const part of parts) {
  let host = root;
  const wl = acLocalMatrix(part.ac.world);
  if (part.name) {
    host = { name: part.name, local: mul(part.placeAc, wl), world: I4(), obj: null, part, kids: [], parent: root };
    root.kids.push(host);
  } else if (!isIdentity(wl)) {
    host = { name: part.ac.world.name ?? 'world', local: wl, world: I4(), obj: null, part, kids: [], parent: root };
    root.kids.push(host);
  }
  if (part.ac.world.vertices.length) warn(`${rel(part.acFile)}: geometry on the world object ignored`);
  for (const k of part.ac.world.kids) host.kids.push(...buildNodes(k, part, host));
}
for (const s of Object.keys(preset.split ?? {})) if (!splitDone.some((x) => x.name === s)) warn(`split: no object named '${s}'`);
for (const h of hide.keys()) if (!hidden.some((x) => x.name === h)) warn(`hide: no object named '${h}'`);
// unique names
{
  const seen = new Map<string, number>();
  const visit = (n: SNode) => {
    const k = seen.get(n.name) ?? 0;
    seen.set(n.name, k + 1);
    if (k > 0) {
      warn(`duplicate node name '${n.name}' → '${n.name}.dup${k}'`);
      n.name = `${n.name}.dup${k}`;
    }
    n.kids.forEach(visit);
  };
  visit(root);
}
const allNodes: SNode[] = [];
(function collect(n: SNode) {
  allNodes.push(n);
  n.kids.forEach(collect);
})(root);
const byName = new Map(allNodes.map((n) => [n.name, n]));
function updateWorld(n: SNode, pw: M4) {
  n.world = mul(pw, n.local);
  for (const k of n.kids) updateWorld(k, n.world);
}
/** world-space vertices of a node and its descendants */
function worldVerts(n: SNode): Vec3[] {
  const out: Vec3[] = [];
  const visit = (m: SNode) => {
    const v = m.obj?.vertices ?? [];
    for (let i = 0; i < v.length; i += 3) out.push(xp(m.world, [v[i], v[i + 1], v[i + 2]]));
    m.kids.forEach(visit);
  };
  visit(n);
  return out;
}

// ───────────────────────────── mapping (model.nodes) ─────────────────────────────
interface NodeMap {
  node: string[];
  hinge?: [Vec3, Vec3];
  drive: string;
  gain: number;
  range?: [number, number];
  angle_deg?: number;
  spinRate_degs?: number;
  translate_m?: Vec3;
  scale?: [number, number];
}
const mapping: Record<string, NodeMap> = {};
const mapNotes: Record<string, string[]> = {};
const baked: { node: string; angle_deg: number; hinge: [Vec3, Vec3]; reason: string }[] = [];
const note = (k: string, s: string) => (mapNotes[k] ??= []).push(s);
/** extra entries (table segments) emitted for a logical name, kept next to it in the output */
const segmentKeys: Record<string, string[]> = {};

const propertyAnims = (obj: string, prop: string | undefined, type: 'rotate' | 'translate' | 'spin') =>
  anims.filter((a) => a.type === type && !a.constant && a.objects.includes(obj) && (prop === undefined || (a.property ?? '').includes(prop) || (a.propertyAlias ?? '').includes(prop)));
const propertyRotates = (obj: string, prop?: string) => propertyAnims(obj, prop, 'rotate');
function findAnim(ref: AnimRef): AnimRec | undefined {
  return propertyAnims(ref.obj, ref.prop, ref.type ?? 'rotate')[ref.nth ?? 0];
}
const presentNodes = (names: string[], logical: string) =>
  names.filter((n) => {
    if (byName.has(n)) return true;
    if (!hide.has(n)) note(logical, `object '${n}' (FG) not in the GLB`);
    return false;
  });
/**
 * FG value of an animation at property value p: interpolation table (FG sorts the entries by <ind> and ignores
 * factor/offset/min/max when a table is present), else clamp(offset + factor·p, min, max)
 */
function animValue(a: AnimRec, p: number): number {
  if (a.interpolation && a.interpolation.length) {
    const t = [...a.interpolation].sort((x, y) => x[0] - y[0]);
    if (p <= t[0][0]) return t[0][1];
    if (p >= t[t.length - 1][0]) return t[t.length - 1][1];
    let i = 1;
    while (t[i][0] < p) i++;
    const [x0, y0] = t[i - 1];
    const [x1, y1] = t[i];
    return y0 + ((y1 - y0) * (p - x0)) / (x1 - x0);
  }
  let v = a.offset + a.factor * p;
  if (a.min !== null) v = Math.max(v, a.min);
  if (a.max !== null) v = Math.min(v, a.max);
  return v;
}
/** sub-interval of p∈[0,1] over which the animation value changes */
function activeRange(a: AnimRec): [number, number] {
  const N = 20000;
  const v0 = animValue(a, 0);
  const v1 = animValue(a, 1);
  let lo = 0;
  let hi = 1;
  for (let i = 0; i <= N; i++)
    if (Math.abs(animValue(a, i / N) - v0) > 1e-9) {
      lo = (i - 1) / N;
      break;
    }
  for (let i = N; i >= 0; i--)
    if (Math.abs(animValue(a, i / N) - v1) > 1e-9) {
      hi = (i + 1) / N;
      break;
    }
  // refine linear clamped segments analytically
  if (!a.interpolation && a.factor !== 0) {
    const cross = (y: number) => (y - a.offset) / a.factor;
    const ends = [a.min, a.max].filter((x): x is number => x !== null).map(cross);
    for (const e of ends) {
      if (Math.abs(e - lo) <= 2 / N) lo = e;
      if (Math.abs(e - hi) <= 2 / N) hi = e;
    }
  }
  return [r4(Math.max(0, lo)), r4(Math.min(1, hi))];
}

/** perpendicular offset of p from the line (p1, u) */
const perp = (p: Vec3, p1: Vec3, u: Vec3): Vec3 => {
  const r = sub3(p, p1);
  return sub3(r, scl3(u, dot3(r, u)));
};
const rotAbout = (p: Vec3, p1: Vec3, u: Vec3, deg: number) => xp(aboutPoint(R(u, (deg * Math.PI) / 180), p1), p);

interface HingeEval {
  /** nearest vertex distance (m) */
  gap: number;
  /** RMS distance of the closest 10 % of the vertices (≥ 3) — ≈0 when the line runs along the hinge edge */
  edgeRms: number;
  /** fraction of vertices more than 2 cm on the wrong side of the hinge (ahead of a TE surface / behind a LEF) */
  wrongSide: number;
}
function evalHinge(verts: Vec3[], p1: Vec3, p2: Vec3, moving: 'aft' | 'fwd'): HingeEval {
  const u = norm3(sub3(p2, p1));
  const d = verts.map((v) => perp(v, p1, u));
  const dist = d.map(len3).sort((a, b) => a - b);
  const k = Math.min(dist.length, Math.max(3, Math.ceil(dist.length * 0.1)));
  const near = dist.slice(0, k);
  const wrong = d.filter((p) => (moving === 'aft' ? p[0] < -0.02 : p[0] > 0.02)).length;
  return { gap: dist[0], edgeRms: Math.sqrt(near.reduce((s, x) => s + x * x, 0) / k), wrongSide: wrong / d.length };
}

const diag: string[] = [];
/**
 * Keep the FG axis direction, move the line onto the part's forward (aft) edge: through the centroid of the
 * vertices within 2 cm of the chordwise extreme (chordwise = +x (aft) made perpendicular to the axis).
 */
function fitHinge(L: string, verts: Vec3[], p1: Vec3, p2: Vec3, fit: NonNullable<MappingSpec['fit']>, moving: 'aft' | 'fwd'): [Vec3, Vec3] {
  const u0 = norm3(sub3(p2, p1));
  const w = norm3(sub3([1, 0, 0], scl3(u0, u0[0])));
  const fwd = fit === 'fwdEdge' || fit === 'fwdEdgeLine';
  const proj = verts.map((v) => dot3(v, w));
  let c: Vec3;
  let u = u0;
  let what: string;
  if (fit === 'nearEdge') {
    // the part edge the FG line almost follows (e.g. a door hinged along x): vertices within 3 cm of the nearest one
    const dist = verts.map((v) => len3(perp(v, p1, u0)));
    const dmin = Math.min(...dist);
    const edge = verts.filter((_, i) => dist[i] <= dmin + 0.03);
    c = scl3(edge.reduce((s, v) => add3(s, v), [0, 0, 0] as Vec3), 1 / edge.length);
    what = `moved parallel to the FG axis onto the part edge nearest to it (centroid of ${edge.length} vertices)`;
  } else if (fit === 'fwdEdge' || fit === 'aftEdge') {
    const ext = fwd ? Math.min(...proj) : Math.max(...proj);
    const edge = verts.filter((_, i) => Math.abs(proj[i] - ext) <= 0.02);
    c = scl3(edge.reduce((s, v) => add3(s, v), [0, 0, 0] as Vec3), 1 / edge.length);
    what = `moved parallel to the FG axis onto the part's ${fwd ? 'forward' : 'aft'} edge (centroid of ${edge.length} edge vertices)`;
  } else {
    // swept edge: the forward (aft) convex-hull chain of the planform in the (span, x) plane — span measured
    // perpendicular to x — from root to tip; each hull point = mean of the vertices stacked on it (mid-thickness);
    // a least-squares line through those points
    const n = norm3(sub3(u0, [u0[0], 0, 0]));
    const P = verts.map((v) => ({ s: dot3(v, n), x: v[0] })).sort((a, b) => a.s - b.s || (fwd ? a.x - b.x : b.x - a.x));
    const chain: { s: number; x: number }[] = [];
    for (const q of P) {
      // monotone chain: keep the min-x (fwd) / max-x (aft) side
      while (chain.length >= 2) {
        const a = chain[chain.length - 2];
        const b = chain[chain.length - 1];
        const cr = (b.s - a.s) * (q.x - a.x) - (b.x - a.x) * (q.s - a.s);
        if (fwd ? cr <= 0 : cr >= 0) chain.pop();
        else break;
      }
      chain.push(q);
    }
    // a station's chord stacked at one span (root/tip ribs) is a vertical step of the chain: keep its fwd/aft end only
    for (let i = chain.length - 1; i > 0; i--)
      if (Math.abs(chain[i].s - chain[i - 1].s) < 0.01) chain.splice(fwd === chain[i].x < chain[i - 1].x ? i - 1 : i, 1);
    const pts: Vec3[] = [];
    for (const h of chain) {
      const sel = verts.filter((v) => Math.abs(dot3(v, n) - h.s) <= 0.01 && Math.abs(v[0] - h.x) <= 0.01);
      const p = scl3(sel.reduce((a, v) => add3(a, v), [0, 0, 0] as Vec3), 1 / sel.length);
      if (!pts.some((q) => len3(sub3(q, p)) < 0.005)) pts.push(p);
    }
    if (pts.length < 2) warn(`${L}: edge-line fit found ${pts.length} edge point(s)`);
    c = scl3(pts.reduce((a, v) => add3(a, v), [0, 0, 0] as Vec3), 1 / pts.length);
    // principal direction of the bin points (power iteration on the scatter matrix, seeded with the FG axis)
    const d = pts.map((p) => sub3(p, c));
    for (let it = 0; it < 50; it++) {
      const nu = d.reduce((a, q) => add3(a, scl3(q, dot3(q, u))), [0, 0, 0] as Vec3);
      if (len3(nu) < 1e-12) break;
      u = norm3(nu);
    }
    if (dot3(u, u0) < 0) u = neg3(u);
    const ang = (Math.acos(Math.min(1, Math.abs(dot3(u, u0)))) * 180) / Math.PI;
    what = `refitted through the part's ${fwd ? 'forward' : 'aft'} edge (${pts.length} hull points; axis turned ${ang.toFixed(1)}° from FG's)`;
  }
  const before = evalHinge(verts, p1, p2, moving);
  const q1 = add3(c, scl3(u, dot3(sub3(p1, c), u)));
  const q2 = add3(q1, scl3(u, len3(sub3(p2, p1))));
  const after = evalHinge(verts, q1, q2, moving);
  const shift = Math.max(len3(perp(q1, p1, u0)), len3(perp(q2, p1, u0)));
  const msg = `hinge line ${what}, up to ${(shift * 100).toFixed(1)} cm from FG's: hinge gap ${(before.gap * 100).toFixed(1)} → ${(after.gap * 100).toFixed(1)} cm, near-edge RMS ${(before.edgeRms * 100).toFixed(1)} → ${(after.edgeRms * 100).toFixed(1)} cm, wrong side ${(before.wrongSide * 100).toFixed(0)} → ${(after.wrongSide * 100).toFixed(0)} %`;
  note(L, msg);
  diag.push(`${L}: ${msg}`);
  return [rv(q1, r6), rv(q2, r6)];
}
/** hinge diagnostics of a staged (gear/door/canopy) entry — pose independent (rotation keeps distances to the line) */
function stagedDiag(L: string, nodes: string[], p1: Vec3, p2: Vec3) {
  if (!preset.diagStaged) return;
  const e = evalHinge(
    nodes.flatMap((n) => worldVerts(byName.get(n)!)),
    p1,
    p2,
    'aft',
  );
  diag.push(`${L}: staged hinge gap ${(e.gap * 100).toFixed(1)} cm, near-edge RMS ${(e.edgeRms * 100).toFixed(1)} cm`);
}
function mapEffector(spec: MappingSpec) {
  const L = spec.logical;
  const ref: AnimRef | undefined = spec.anim ?? (spec.nodes ? { obj: spec.nodes[0], prop: '' } : undefined);
  const a = ref ? findAnim(ref) : undefined;
  if (!a || !a.p1 || !a.p2) {
    warn(`${L}: no FG rotate animation found for ${JSON.stringify(ref)}`);
    return;
  }
  const nodes = presentNodes(spec.nodes ?? a.objects, L);
  if (!nodes.length) return warn(`${L}: none of the nodes exist`);
  const verts = nodes.flatMap((n) => worldVerts(byName.get(n)!));
  let p1 = a.p1;
  let p2 = a.p2;
  note(L, `hinge from ${a.file} rotate #${a.order} (${a.property}${a.propertyAlias ? ' = ' + a.propertyAlias : ''}, factor ${a.factor})`);
  // other nodes' own animations should share the hinge
  for (const n of nodes.slice(1)) {
    const b = propertyRotates(n)[0];
    if (b && b.p1 && b.p2 && b !== a) {
      const u = norm3(sub3(a.p2, a.p1));
      const off = Math.max(len3(perp(b.p1, a.p1, u)), len3(perp(b.p2, a.p1, u)));
      if (off > 0.005 || Math.abs(Math.abs(dot3(u, norm3(sub3(b.p2, b.p1)))) - 1) > 1e-4) note(L, `${n}: own FG hinge (${b.file}) differs by up to ${off.toFixed(3)} m`);
    }
  }
  if (spec.checkMirror && a.fg.center && a.fg.axis) {
    // FG line as written vs. centre mirrored to the object's side (y → −y in FG) vs. fully mirrored line
    const part = parts.find((p) => p.name === a.part)!;
    const toGlb = (p: Vec3) => fgToAc(xp(part.placeFg, p));
    const c = a.fg.center;
    const ax = a.fg.axis;
    const cands: { label: string; p1: Vec3; p2: Vec3 }[] = [
      { label: 'as written', p1: a.p1, p2: a.p2 },
      { label: 'centre-y-mirrored', p1: toGlb([c[0], -c[1], c[2]]), p2: toGlb(add3([c[0], -c[1], c[2]], ax)) },
      { label: 'y-mirrored', p1: toGlb([c[0], -c[1], c[2]]), p2: toGlb(add3([c[0], -c[1], c[2]], [ax[0], -ax[1], ax[2]])) },
    ];
    const ev = cands.map((k) => ({ ...k, e: evalHinge(verts, k.p1, k.p2, 'aft') }));
    const best = ev.reduce((x, y) => (y.e.edgeRms < x.e.edgeRms - 1e-4 ? y : x));
    diag.push(`${L}: hinge-edge RMS distance — ` + ev.map((k) => `${k.label} ${(k.e.edgeRms * 100).toFixed(1)} cm`).join(', ') + ` → using '${best.label}'`);
    if (best.label !== 'as written')
      note(L, `FG hinge centre (${a.fg.center.join(', ')}) lies on the opposite side of the aircraft; using the ${best.label} line (hinge-edge RMS ${(best.e.edgeRms * 100).toFixed(1)} cm vs ${(ev[0].e.edgeRms * 100).toFixed(1)} cm as written)`);
    p1 = rv(best.p1, r6);
    p2 = rv(best.p2, r6);
  }
  if (spec.fit) [p1, p2] = fitHinge(L, verts, p1, p2, spec.fit, spec.sense === 'leDown' ? 'fwd' : 'aft');
  if (spec.cantDeg) {
    // body rotation +c about +x (forward) = model rotation −c about the model x axis (aft)
    const c = (-spec.cantDeg * Math.PI) / 180;
    const d = sub3(p2, p1);
    p2 = rv(add3(p1, [d[0], d[1] * Math.cos(c) - d[2] * Math.sin(c), d[1] * Math.sin(c) + d[2] * Math.cos(c)]), r6);
    note(L, `axis tilted ${spec.cantDeg}° about the longitudinal axis: the nozzle deflects in its canted plane (physics tvc.planeCant_deg)`);
  }
  const u = norm3(sub3(p2, p1));
  // gain sign: rotate the farthest vertex on the moving edge +5° about p1→p2 (right-hand rule)
  const le = spec.sense === 'leDown';
  let test: Vec3 | null = null;
  let best = -1;
  for (const v of verts) {
    const d = perp(v, p1, u);
    const side = le ? -d[0] : d[0];
    if (side <= 0) continue;
    const l = len3(d);
    if (l > best) {
      best = l;
      test = v;
    }
  }
  if (!test) return warn(`${L}: no vertex on the ${le ? 'leading' : 'trailing'} side of the hinge`);
  const moved = rotAbout(test, p1, u, 5);
  const dv = sub3(moved, test);
  let ok: boolean;
  if (spec.sense === 'teDown' || spec.sense === 'leDown' || spec.sense === 'openDown') ok = dv[1] < 0;
  else if (spec.sense === 'openUp') ok = dv[1] > 0;
  else if (spec.sense === 'teLeft') ok = dv[2] > 0;
  else {
    // openOut: away from the nozzle centre line (x axis through the vertex centroid)
    const cy = verts.reduce((s, v) => s + v[1], 0) / verts.length;
    const cz = verts.reduce((s, v) => s + v[2], 0) / verts.length;
    const nz = nozzleAxis ?? { y: cy, z: cz };
    ok = dv[1] * (test[1] - nz.y) + dv[2] * (test[2] - nz.z) > 0;
  }
  const gain = (ok ? 1 : -1) * (spec.gainMag ?? 1);
  // what does FG do for a positive property value? (same handedness in both frames)
  const fgSign = a.interpolation?.length ? Math.sign(animValue(a, 1) - animValue(a, 0)) || 1 : Math.sign(a.factor || 1);
  const fgMoved = rotAbout(test, a.p1, norm3(sub3(a.p2, a.p1)), 5 * fgSign);
  const fgDv = sub3(fgMoved, test);
  const e = evalHinge(verts, p1, p2, le ? 'fwd' : 'aft');
  diag.push(
    `${L}: gain ${gain > 0 ? '+' : ''}${gain}; test vertex ${rv(test, (x) => Math.round(x * 1000) / 1000).join(', ')} (${best.toFixed(2)} m from hinge) moves ${rv(dv, (x) => Math.round(x * 1e4) / 1e4).join(', ')} for +5°; ` +
      `FG +property moves it ${fgDv[1] > 0 ? 'up' : 'down'}/${fgDv[2] > 0 ? 'left' : 'right'}; hinge gap ${(e.gap * 100).toFixed(1)} cm, near-edge RMS ${(e.edgeRms * 100).toFixed(1)} cm, ${(e.wrongSide * 100).toFixed(0)}% of vertices on the wrong side`,
  );
  mapping[L] = { node: nodes, hinge: [p1, p2], drive: spec.drive, gain };
  if (spec.note) note(L, spec.note);
}

/** continuously spinning part (FG `spin`): its axis, a rate per unit drive; the visual hides it while the drive is 0 */
function mapSpin(spec: MappingSpec) {
  const L = spec.logical;
  const a = spec.anim ? findAnim({ ...spec.anim, type: 'spin' }) : undefined;
  if (!a || !a.p1 || !a.p2) return warn(`${L}: FG spin animation not found ${JSON.stringify(spec.anim)}`);
  const nodes = presentNodes(spec.nodes ?? a.objects, L);
  if (!nodes.length) return warn(`${L}: none of the nodes exist`);
  mapping[L] = { node: nodes, hinge: [a.p1, a.p2], drive: spec.drive, gain: 1, spinRate_degs: spec.spin };
  note(L, `spin axis from ${a.file} spin #${a.order} (${a.property}); ${spec.spin}°/s at drive 1`);
  if (spec.note) note(L, spec.note);
}

function mapStaged(spec: MappingSpec) {
  const L = spec.logical;
  const a = spec.anim ? findAnim(spec.anim) : undefined;
  if (a && a.type === 'translate' && a.direction) return mapStagedTranslate(spec, a);
  if (!a || !a.p1 || !a.p2) return warn(`${L}: FG animation not found ${JSON.stringify(spec.anim)}`);
  const nodes = presentNodes(spec.nodes ?? a.objects, L);
  if (!nodes.length) return warn(`${L}: none of the nodes exist`);
  // pose the GLB should show: gear extended (1), canopy closed (0), STOVL parts conventional (FG mixture 1)
  const stovl = spec.staged === 'stovl';
  const vModel = spec.staged === 'gear' || stovl ? 1 : 0;
  const range = activeRange(a);
  const vOther = stovl ? range[0] : 1 - vModel;
  const aModel = animValue(a, vModel);
  const aOther = animValue(a, vOther);
  // hinge: as written in FG, or moved onto the part's edge (before any baking: the .ac pose is FG's zero rotation)
  const hinge: [Vec3, Vec3] = spec.fit
    ? fitHinge(L, nodes.flatMap((n) => worldVerts(byName.get(n)!)), a.p1, a.p2, spec.fit, 'aft')
    : [a.p1, a.p2];
  if (spec.segments && a.interpolation && a.interpolation.length > 1) {
    note(L, `${a.file} rotate #${a.order}: ${a.property} → table ${a.interpolation.map(([i, d]) => `${i}→${d}°`).join(', ')}`);
    if (spec.note) note(L, spec.note);
    return mapSegments(spec, a, nodes, vModel, aModel, hinge);
  }
  note(
    L,
    a.interpolation?.length
      ? `${a.file} rotate #${a.order}: ${a.property} → table ${a.interpolation.map(([i, d]) => `${i}→${d}°`).join(', ')}; p=1 → ${r4(animValue(a, 1))}°, p=0 → ${r4(animValue(a, 0))}°`
      : `${a.file} rotate #${a.order}: ${a.property} → clamp(${a.offset} + ${a.factor}·p, ${a.min ?? '-∞'}, ${a.max ?? '∞'}) deg; p=1 → ${r4(animValue(a, 1))}°, p=0 → ${r4(animValue(a, 0))}°`,
  );
  if (Math.abs(aModel) > 1e-9) {
    // the .ac is modelled in the other pose: bake FG's value at the model pose into the node transforms
    bakeRotation(L, hinge, nodes, aModel, vModel);
    note(L, `baked ${r4(aModel)}° (FG value at p=${vModel}) into the node transform so the GLB shows the ${spec.staged === 'gear' ? 'gear-down' : 'closed'} pose`);
  }
  if (spec.angleSign === -1 && Math.abs(aModel) > 1e-9) warn(`${L}: angleSign with a baked model pose is not supported`);
  const out: NodeMap = { node: nodes, hinge, drive: spec.drive, gain: 1, ...(stovl ? {} : { range }), angle_deg: r4((spec.angleSign ?? 1) * (aOther - aModel)) };
  if (stovl) note(L, `STOVL part: FG p=${vModel} (conventional, modelled) → p=${vOther} (converted) = ${r4(aOther - aModel)}° at conversion 1`);
  mapping[L] = out;
  if (spec.angleSign === -1) note(L, `rotation reversed relative to FG (${r4(aOther - aModel)}° → ${r4(-(aOther - aModel))}°)`);
  if (spec.note) note(L, spec.note);
  stagedDiag(L, nodes, hinge[0], hinge[1]);
}

/** bake a rotation (deg about hinge[0]→hinge[1]) into the top-most listed nodes so the GLB shows FG's value at the model pose */
function bakeRotation(L: string, hinge: [Vec3, Vec3], nodes: string[], deg: number, vModel: number) {
  const bake = aboutPoint(R(sub3(hinge[1], hinge[0]), (deg * Math.PI) / 180), hinge[0]);
  const inList = new Set(nodes.map((n) => byName.get(n)!));
  for (const n of nodes) {
    const sn = byName.get(n)!;
    let up = sn.parent;
    while (up && !inList.has(up)) up = up.parent;
    if (up) continue; // moves with its baked ancestor
    updateWorld(root, I4());
    const pw = sn.parent ? sn.parent.world : I4();
    sn.local = mul(invAffine(pw), mul(bake, sn.world));
    baked.push({ node: n, angle_deg: r4(deg), hinge, reason: `${L}: .ac is modelled at FG p=${1 - vModel}; GLB shows FG p=${vModel}` });
  }
}

/**
 * Piecewise-linear FG table → one entry per non-flat segment, all on the same hinge. Rotations about one line add,
 * and the loader nests entries sharing nodes, so Σ_i angle_i·(1 − t_i) (gear) / Σ_i angle_i·t_i (other 0..1 drives)
 * reproduces the table exactly — including doors that are closed at both ends and open only in transit.
 */
function mapSegments(spec: MappingSpec, a: AnimRec, nodes: string[], vModel: number, aModel: number, hinge: [Vec3, Vec3]) {
  const L = spec.logical;
  if (Math.abs(aModel) > 1e-9) {
    bakeRotation(L, hinge, nodes, aModel, vModel);
    note(L, `baked ${r4(aModel)}° (FG value at p=${vModel}) into the node transform so the GLB shows the ${spec.staged === 'gear' ? 'gear-down' : 'closed'} pose`);
  }
  const g = [...new Set([0, 1, ...a.interpolation!.map(([i]) => i).filter((i) => i > 0 && i < 1)])].sort((x, y) => x - y);
  const keys: string[] = [];
  for (let i = 0; i + 1 < g.length; i++) {
    const d = animValue(a, g[i + 1]) - animValue(a, g[i]);
    if (Math.abs(d) < 1e-9) continue;
    const key = keys.length === 0 ? L : `${L}_${keys.length + 1}`;
    keys.push(key);
    mapping[key] = { node: nodes, hinge, drive: spec.drive, gain: 1, range: [r4(g[i]), r4(g[i + 1])], angle_deg: r4(spec.staged === 'gear' ? -d : d) };
  }
  if (keys.length > 1) {
    segmentKeys[L] = keys.slice(1);
    note(L, `${keys.length} table segments → entries ${keys.join(', ')} on one hinge (their rotations add up to the FG table)`);
  }
  stagedDiag(L, nodes, hinge[0], hinge[1]);
}

/** sliding part (FG translate, e.g. the T-50 canopy): translate_m = FG travel between the model pose and the other end */
function mapStagedTranslate(spec: MappingSpec, a: AnimRec) {
  const L = spec.logical;
  const nodes = presentNodes(spec.nodes ?? a.objects, L);
  if (!nodes.length) return warn(`${L}: none of the nodes exist`);
  if (spec.staged !== 'canopy') return warn(`${L}: translate entries are only supported for 0..1 drives that rise from the model pose (canopy)`);
  const v0 = animValue(a, 0);
  const v1 = animValue(a, 1);
  if (Math.abs(v0) > 1e-9) warn(`${L}: the .ac is not modelled at FG p=0 (offset ${r4(v0)} m) — not baked`);
  note(L, `${a.file} translate #${a.order}: ${a.property} → ${r4(v0)} m at p=0, ${r4(v1)} m at p=1 along ${a.direction!.join(', ')} (GLB frame)`);
  if (spec.note) note(L, spec.note);
  mapping[L] = { node: nodes, drive: spec.drive, gain: 1, translate_m: rv(scl3(a.direction!, v1 - v0)) };
}

let nozzleAxis: { y: number; z: number } | null = null;
function mapScale(spec: MappingSpec) {
  const L = spec.logical;
  const nodes = presentNodes(spec.nodes ?? [], L);
  if (!nodes.length) return warn(`${L}: none of the nodes exist`);
  // nozzle centre line: centroid of the node's vertices, along +x
  const v = nodes.flatMap((n) => worldVerts(byName.get(n)!));
  const c = v.reduce((s, p) => add3(s, p), [0, 0, 0] as Vec3).map((x) => x / v.length) as Vec3;
  const xs = v.map((p) => p[0]);
  const p1: Vec3 = rv([Math.min(...xs), c[1], c[2]]);
  const p2: Vec3 = rv([Math.max(...xs), c[1], c[2]]);
  nozzleAxis = { y: c[1], z: c[2] };
  mapping[L] = { node: nodes, hinge: [p1, p2], drive: spec.drive, gain: 1, scale: spec.scale };
  note(L, 'FG scales y/z only (radially) about the nozzle axis; hinge = nozzle centre line (fwd → aft end)');
}

// ───────────────────────────── geometry ─────────────────────────────
interface TexInfo {
  src: string;
  image: number;
  texture: number;
  width: number;
  height: number;
  mime: string;
  bytes: number;
  alpha: 'opaque' | 'blend';
}
const glb = new GlbBuilder({ generator: 'flight-simulator tools/convert-fg.ts', copyright: preset.license ?? 'GPL-2.0-or-later (FlightGear aircraft model; see the source COPYING/LICENSE)' });
const sampler = glb.addSampler({ magFilter: GL_LINEAR, minFilter: GL_LINEAR_MIPMAP_LINEAR, wrapS: GL_REPEAT, wrapT: GL_REPEAT });
const texCache = new Map<string, TexInfo | null>();

function findTexture(tex: string, acDir: string): string | null {
  const cands = [resolve(acDir, tex), resolve(MODEL_DIR, tex), join(AC_ROOT, tex)];
  const hit = cands.find((c) => existsSync(c));
  if (hit) return hit;
  // FG also searches the model dir and Effects/ sub-directories
  const base = basename(tex);
  const search = (d: string, depth: number): string | null => {
    if (!existsSync(d) || depth > 4) return null;
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const p = join(d, e.name);
      if (e.isFile() && e.name === base) return p;
      if (e.isDirectory()) {
        const r = search(p, depth + 1);
        if (r) return r;
      }
    }
    return null;
  };
  return search(join(acDir, 'Effects'), 0) ?? search(join(MODEL_DIR, 'Effects'), 0);
}
function magick(args: string[]): Buffer {
  return execFileSync('magick', args, { maxBuffer: 256 << 20 });
}
function loadTexture(tex: string, acDir: string): TexInfo | null {
  const key = `${acDir}|${tex}`;
  if (texCache.has(key)) return texCache.get(key)!;
  const src = findTexture(tex, acDir);
  let info: TexInfo | null = null;
  if (!src) warn(`texture '${tex}' (from ${rel(acDir)}) not found → untextured`);
  else {
    const [w, h, ch] = magick(['identify', '-format', '%w %h %[channels]', `${src}[0]`]).toString().trim().split(' ');
    let alpha: TexInfo['alpha'] = 'opaque';
    if (/a/.test(ch ?? '')) {
      // fraction of pixels that are not (nearly) opaque
      let total = 0;
      let trans = 0;
      const hist = magick([`${src}[0]`, '-alpha', 'extract', '-depth', '8', '-format', '%c', 'histogram:info:-']).toString();
      for (const line of hist.split('\n')) {
        const m = /^\s*(\d+):\s*\((\d+)/.exec(line);
        if (!m) continue;
        total += Number(m[1]);
        if (Number(m[2]) < 248) trans += Number(m[1]);
      }
      if (total && trans / total > 0.001) alpha = 'blend';
    }
    const W = Number(w);
    const H = Number(h);
    const k = Math.min(1, TEX_MAX / Math.max(W, H));
    const resize = k < 1 ? ['-resize', `${TEX_MAX}x${TEX_MAX}>`] : [];
    const jpeg = alpha === 'opaque';
    const bytes = jpeg
      ? magick([`${src}[0]`, '-alpha', 'off', ...resize, '-strip', '-sampling-factor', '4:2:0', '-quality', '90', 'jpg:-'])
      : magick([`${src}[0]`, ...resize, '-strip', '-define', 'png:compression-level=9', '-define', 'png:exclude-chunks=date,time', 'png32:-']);
    const mime = jpeg ? 'image/jpeg' : 'image/png';
    const name = basename(src).replace(/\.[^.]+$/, jpeg ? '.jpg' : '.png');
    const image = glb.addImage(name, mime, new Uint8Array(bytes));
    info = { src, image, texture: glb.addTexture(image, sampler, name), width: Math.round(W * k), height: Math.round(H * k), mime, bytes: bytes.length, alpha };
  }
  texCache.set(key, info);
  return info;
}

const matCache = new Map<string, number>();
function getMaterial(part: Part, matIndex: number, tex: TexInfo | null, twoSided: boolean, surface?: 'glass' | 'paint'): number {
  const key = `${part.acFile}|${matIndex}|${tex?.texture ?? -1}|${twoSided}|${surface ?? ''}`;
  const hit = matCache.get(key);
  if (hit !== undefined) return hit;
  const m = part.ac.materials[matIndex] ?? { name: `mat${matIndex}`, rgb: [0.8, 0.8, 0.8], amb: [0.2, 0.2, 0.2], emis: [0, 0, 0], spec: [0, 0, 0], shi: 0, trans: 0 };
  if (!part.ac.materials[matIndex]) warn(`${rel(part.acFile)}: material index ${matIndex} out of range`);
  const trans = surface !== 'paint' && m.trans >= 0.01 ? m.trans : 0;
  const blend = surface !== 'paint' && (trans > 0 || tex?.alpha === 'blend');
  const def: MaterialDef = {
    name: m.name + (tex ? '' : ' (untextured)') + (twoSided ? ' (2-sided)' : ''),
    pbrMetallicRoughness: {
      baseColorFactor: [r4(m.rgb[0]), r4(m.rgb[1]), r4(m.rgb[2]), r4(1 - trans)],
      metallicFactor: 0.3,
      roughnessFactor: r4(0.85 - 0.6 * Math.min(1, Math.max(0, m.shi / 128))),
    },
  };
  if (surface) def.extras = { canopySurface: surface };
  if (tex) def.pbrMetallicRoughness!.baseColorTexture = { index: tex.texture };
  if (m.emis.some((x) => x > 0)) def.emissiveFactor = [r4(m.emis[0]), r4(m.emis[1]), r4(m.emis[2])];
  if (blend) def.alphaMode = 'BLEND';
  if (blend || twoSided) def.doubleSided = true;
  const i = glb.addMaterial(def);
  matCache.set(key, i);
  return i;
}

let skippedLines = 0;
let degenerate = 0;
/** informational conversion notes (printed in the summary, stored in hinges.json) */
const convNotes: string[] = [];
/** AC3D object → glTF primitives (one per material × two-sided variant); crease-angle smoothing per object */
function buildPrimitives(o: AcObject, part: Part): PrimitiveInput[] {
  const V = o.vertices;
  const nv = V.length / 3;
  const surfs = o.surfaces.filter((s) => {
    if (!isPolygon(s)) {
      skippedLines++;
      return false;
    }
    if (s.refs.length < 3 || s.refs.some((r) => r < 0 || r >= nv)) {
      degenerate++;
      return false;
    }
    return true;
  });
  if (!surfs.length) return [];
  const pos = (i: number): Vec3 => [V[i * 3], V[i * 3 + 1], V[i * 3 + 2]];
  // face normals (Newell); area-weighted vector + unit vector
  const fw: Vec3[] = [];
  const fu: (Vec3 | null)[] = [];
  for (const s of surfs) {
    const p0 = pos(s.refs[0]);
    let n: Vec3 = [0, 0, 0];
    for (let i = 0; i < s.refs.length; i++) {
      const a = sub3(pos(s.refs[i]), p0);
      const b = sub3(pos(s.refs[(i + 1) % s.refs.length]), p0);
      n = add3(n, [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]);
    }
    fw.push(n);
    fu.push(len3(n) > 1e-12 ? norm3(n) : null);
  }
  // smooth surfaces adjacent to each vertex
  const adj: number[][] = Array.from({ length: nv }, () => []);
  surfs.forEach((s, si) => {
    if (isSmooth(s) && fu[si]) for (const r of new Set(s.refs)) adj[r].push(si);
  });
  const cosCrease = Math.cos(((o.crease ?? 61) * Math.PI) / 180);
  // a texture on a fully transparent material (AC3D trans 1, e.g. FG glass driven by an effect) can never show
  const surface = (i: number, textureBlend = false) => {
    const m = part.ac.materials[i];
    const trans = (m?.trans ?? 0) >= 0.01 ? m.trans : 0;
    return canopySurface(o.name ?? '', m?.name ?? '', 1 - trans, trans > 0 || textureBlend);
  };
  const visible = surfs.some((s) => (part.ac.materials[s.mat]?.trans ?? 0) < 0.999 || surface(s.mat) === 'paint');
  if (o.texture && !visible) convNotes.push(`${o.name}: texture '${o.texture}' dropped (all materials fully transparent)`);
  const tex = o.texture && visible ? loadTexture(o.texture, dirname(part.acFile)) : null;
  const groups = new Map<string, { mat: number; pos: number[]; nrm: number[]; uv: number[]; idx: number[]; map: Map<string, number> }>();
  surfs.forEach((s, si) => {
    const mat = getMaterial(part, s.mat, tex, isTwoSided(s), surface(s.mat, tex?.alpha === 'blend'));
    const gk = String(mat);
    let g = groups.get(gk);
    if (!g) groups.set(gk, (g = { mat, pos: [], nrm: [], uv: [], idx: [], map: new Map() }));
    const fn = fu[si] ?? ([0, 1, 0] as Vec3);
    const corner: number[] = [];
    for (let k = 0; k < s.refs.length; k++) {
      const r = s.refs[k];
      let n: Vec3 = fn;
      if (isSmooth(s) && fu[si]) {
        let acc: Vec3 = [0, 0, 0];
        for (const fj of adj[r]) if (dot3(fu[fj]!, fn) >= cosCrease - 1e-9) acc = add3(acc, fw[fj]);
        if (len3(acc) > 1e-12) n = norm3(acc);
      }
      let u = 0;
      let v = 0;
      if (tex) {
        u = o.texoff[0] + s.uvs[k * 2] * o.texrep[0];
        v = 1 - (o.texoff[1] + s.uvs[k * 2 + 1] * o.texrep[1]);
      }
      const key = `${r}|${u.toFixed(6)}|${v.toFixed(6)}|${n[0].toFixed(5)}|${n[1].toFixed(5)}|${n[2].toFixed(5)}`;
      let vi = g.map.get(key);
      if (vi === undefined) {
        vi = g.pos.length / 3;
        g.map.set(key, vi);
        g.pos.push(...pos(r));
        g.nrm.push(...n);
        if (tex) g.uv.push(u, v);
      }
      corner.push(vi);
    }
    for (let k = 1; k + 1 < corner.length; k++) {
      const a = corner[0];
      const b = corner[k];
      const c = corner[k + 1];
      if (a === b || b === c || a === c) {
        degenerate++;
        continue;
      }
      g.idx.push(a, b, c);
    }
  });
  const prims: PrimitiveInput[] = [];
  for (const g of groups.values()) {
    if (!g.idx.length) continue;
    prims.push({
      positions: new Float32Array(g.pos),
      normals: new Float32Array(g.nrm),
      uvs: tex ? new Float32Array(g.uv) : undefined,
      indices: new Uint32Array(g.idx),
      material: g.mat,
    });
  }
  return prims;
}

// ───────────────────────────── run ─────────────────────────────
updateWorld(root, I4());
// scale entries first (nozzle centre line is used by the petal gain test)
for (const spec of preset.mapping.filter((s) => s.scale)) mapScale(spec);
for (const spec of preset.mapping) {
  if (spec.scale) continue;
  if (spec.spin) mapSpin(spec);
  else if (spec.staged) mapStaged(spec);
  else mapEffector(spec);
}
if (!PRESETS[ID]) {
  // generic: every gear position / canopy rotate in file order
  let k = 0;
  for (const a of anims)
    if (a.type === 'rotate' && /gear\/gear(\[\d+\])?\/position-norm|canopy\/position-norm/.test(a.property ?? '')) {
      const canopy = (a.property ?? '').includes('canopy');
      mapStaged({ logical: canopy ? `canopy${k ? '_' + k : ''}` : `gear_${k++}`, anim: { obj: a.objects[0], prop: a.property!, nth: propertyRotates(a.objects[0], a.property!).indexOf(a) }, drive: canopy ? 'canopy' : 'gear', staged: canopy ? 'canopy' : 'gear' });
    }
}
// keep the preset order in the output (table-segment entries right after their first segment)
const orderedMapping: Record<string, NodeMap> = {};
for (const s of preset.mapping)
  if (mapping[s.logical]) {
    orderedMapping[s.logical] = mapping[s.logical];
    for (const k of segmentKeys[s.logical] ?? []) orderedMapping[k] = mapping[k];
  }
for (const [k, v] of Object.entries(mapping)) orderedMapping[k] ??= v;
updateWorld(root, I4());

// glTF nodes
const t0 = Date.now();
let meshCount = 0;
function emit(n: SNode): number {
  const def: NodeDef = { name: n.name, ...nodeTransform(n.local) };
  if (n.obj && n.obj.surfaces.length) {
    const prims = buildPrimitives(n.obj, n.part);
    if (prims.length) {
      def.mesh = glb.addMesh(`${n.name}-mesh`, prims);
      meshCount++;
    }
  }
  const children = n.kids.map(emit);
  if (children.length) def.children = children;
  return glb.addNode(def);
}
const gitRaw = (...a: string[]) => {
  try {
    return execFileSync('git', ['-C', AC_ROOT, ...a], { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim();
  } catch {
    return ''; // not a git checkout
  }
};
// only a checkout of the aircraft itself counts: an unpacked zip inside this project's (git-ignored) vendor/
// would otherwise report the project's own HEAD and remote
const isOwnCheckout = (() => {
  const top = gitRaw('rev-parse', '--show-toplevel');
  try {
    return top !== '' && realpathSync(top) === realpathSync(AC_ROOT);
  } catch {
    return false;
  }
})();
const git = (...a: string[]) => (isOwnCheckout ? gitRaw(...a) : '');
const commit = git('rev-parse', 'HEAD');
const remote = git('remote', 'get-url', 'origin');
const rootIndex = emit(root);
glb.nodes[rootIndex].extras = {
  frame: 'AC3D native, metres: x aft, y up, z left (FlightGear XML (x,y,z) → (x, z, -y))',
  source: `FlightGear model ${basename(XML_PATH)}${remote ? ` from ${remote}` : ''}${commit ? ` @ ${commit}` : ''}${!remote && preset.source ? ` from ${preset.source}` : ''}`,
};
glb.setScene([rootIndex], ID);
const bytes = glb.toGlb();
mkdirSync(dirname(OUT), { recursive: true });
writeFileSync(OUT, bytes);

// bounding box (GLB frame) of everything exported
const bb = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
for (const v of worldVerts(root))
  for (let k = 0; k < 3; k++) {
    bb[k] = Math.min(bb[k], v[k]);
    bb[k + 3] = Math.max(bb[k + 3], v[k]);
  }

// nozzle placement check: petals' forward edge vs the main model's nozzle ring
const nozzleCheck: string[] = [];
{
  const ring = byName.get('NozzleRing');
  const petals = byName.get('Petals-R');
  if (ring && petals) {
    const rv0 = worldVerts(ring);
    const pv = worldVerts(petals);
    const cen = (vs: Vec3[]) => vs.reduce((s, p) => add3(s, p), [0, 0, 0] as Vec3).map((x) => x / vs.length) as Vec3;
    const rc = cen(rv0);
    const pc = cen(pv);
    nozzleCheck.push(
      `NozzleRing x ${Math.min(...rv0.map((p) => p[0])).toFixed(3)}…${Math.max(...rv0.map((p) => p[0])).toFixed(3)}, centre y/z ${rc[1].toFixed(3)}/${rc[2].toFixed(3)}; ` +
        `GE petals x ${Math.min(...pv.map((p) => p[0])).toFixed(3)}…${Math.max(...pv.map((p) => p[0])).toFixed(3)}, centre y/z ${pc[1].toFixed(3)}/${pc[2].toFixed(3)}, ` +
        `radius ${Math.max(...pv.map((p) => Math.hypot(p[1] - pc[1], p[2] - pc[2]))).toFixed(3)} m`,
    );
  }
}

// ───────────────────────────── JSON outputs ─────────────────────────────
mkdirSync(dirname(HINGES_OUT), { recursive: true });
const hingesDoc = {
  generator: 'tools/convert-fg.ts',
  id: ID,
  source: { xml: rel(XML_PATH), aircraftRoot: rel(AC_ROOT), commit: commit || undefined, archive: !remote ? preset.source : undefined },
  frame: 'GLB = AC3D native (m): x aft, y up, z left. FG XML (x aft, y right, z up) point (x, y, z) → GLB (x, z, -y). Rotations: right-hand rule about p1→p2, positive FG factor·property = positive rotation.',
  nesting: 'FG composes several animations on one object with the FIRST listed outermost: v_world = A1·A2·…·An·v, all axes in the unrotated model frame.',
  submodels: parts
    .filter((p) => p.name)
    .map((p) => ({ name: p.name, xml: p.xmlFile ? rel(p.xmlFile) : null, ac: rel(p.acFile), glbMatrix: p.placeAc.map(r6), notes: p.notes })),
  skippedSubmodels: skippedModels,
  ...(splitDone.length ? { split: splitDone } : {}),
  hidden,
  baked,
  conversionNotes: convNotes,
  mappingNotes: mapNotes,
  diagnostics: [...diag, ...nozzleCheck],
  animations: anims,
  effectRotations: effects.map((e) => ({ ...e, note: 'vertex-shader rotation (FG ALS wings effect), angle = 0.5·rotation-rad about p2−p1 with the LEFT-hand rule' })),
  selects,
};
writeFileSync(HINGES_OUT, formatAircraftJson(hingesDoc));
writeFileSync(NODES_OUT, formatAircraftJson(orderedMapping));
const keypointsSummary = preset.keypoints ? writeKeypoints(preset.keypoints) : null;

// ───────────────────────────── key points (body axes) ─────────────────────────────
/**
 * Geometric key points for aligning the physics data with the model, in BODY axes (x fwd, y right, z down),
 * metres, model origin: body = (−x, −z, −y) of the GLB (AC3D) frame, i.e. model.transform.axes ["-x","-z","-y"].
 */
function writeKeypoints(kp: KeypointSpec): string {
  const r3 = (x: number) => Math.round(x * 1000) / 1000 + 0;
  const body = (p: Vec3): Vec3 => [r3(-p[0]), r3(-p[2]), r3(-p[1])];
  const notes: string[] = [];
  const vertsOf = (names: string[]): Vec3[] =>
    names.flatMap((n) => {
      const sn = byName.get(n);
      if (sn) return worldVerts(sn);
      const h = hiddenGeom.get(n);
      if (h) return h;
      warn(`keypoints: no object '${n}'`);
      return [];
    });
  const excluded = new Set(kp.probe ?? []);
  const all: Vec3[] = [];
  (function walk(n: SNode) {
    if (excluded.has(n.name)) return;
    const v = n.obj?.vertices ?? [];
    for (let i = 0; i < v.length; i += 3) all.push(xp(n.world, [v[i], v[i + 1], v[i + 2]]));
    n.kids.forEach(walk);
  })(root);
  const argExt = (vs: Vec3[], k: number, sign: 1 | -1) => vs.reduce((b, v) => (sign * v[k] > sign * b[k] ? v : b), vs[0]);
  const bboxBody = (vs: Vec3[]) => {
    const min = [Infinity, Infinity, Infinity];
    const max = [-Infinity, -Infinity, -Infinity];
    for (const v of vs) {
      const p = body(v);
      for (let k = 0; k < 3; k++) {
        if (p[k] < min[k]) min[k] = p[k];
        if (p[k] > max[k]) max[k] = p[k];
      }
    }
    return { min, max };
  };
  const nose = argExt(all, 0, -1);
  const tail = argExt(all, 0, 1);
  const probeVerts = vertsOf(kp.probe ?? []);
  const probeTip = probeVerts.length ? argExt(probeVerts, 0, -1) : null;
  // tips: centroid of the vertices within 2 cm of the extreme (the tip chord when the tip is a flat rib)
  const tipOf = (vs: Vec3[], k: number, sign: 1 | -1): Vec3 => {
    const e = argExt(vs, k, sign)[k];
    const sel = vs.filter((v) => Math.abs(v[k] - e) <= 0.02);
    return scl3(sel.reduce((a, v) => add3(a, v), [0, 0, 0] as Vec3), 1 / sel.length);
  };
  const left = tipOf(all, 2, 1);
  const right = tipOf(all, 2, -1);
  const finL = tipOf(all.filter((v) => v[2] > 0.3), 1, 1);
  const finR = tipOf(all.filter((v) => v[2] < -0.3), 1, 1);
  const lineOf = (L: string): [Vec3, Vec3] | null => orderedMapping[L]?.hinge ?? null;
  const closestOnLine = (p: Vec3, [a, b]: [Vec3, Vec3]): Vec3 => {
    const u = norm3(sub3(b, a));
    return add3(a, scl3(u, dot3(sub3(p, a), u)));
  };
  // nozzles
  const nozzles = kp.nozzles.map((nz) => {
    let vs = vertsOf(nz.objects);
    if (nz.zMin !== undefined) vs = vs.filter((v) => v[2] >= nz.zMin!);
    if (nz.zMax !== undefined) vs = vs.filter((v) => v[2] <= nz.zMax!);
    const xmax = Math.max(...vs.map((v) => v[0]));
    const ring = vs.filter((v) => v[0] >= xmax - (nz.exitTol ?? 0.03));
    const ys = ring.map((v) => v[1]);
    const zs = ring.map((v) => v[2]);
    const c: Vec3 = [ring.reduce((s, v) => s + v[0], 0) / ring.length, (Math.min(...ys) + Math.max(...ys)) / 2, (Math.min(...zs) + Math.max(...zs)) / 2];
    const h = Math.max(...ys) - Math.min(...ys);
    const wdt = Math.max(...zs) - Math.min(...zs);
    const radius = nz.rect ? Math.sqrt((h * wdt) / Math.PI) : Math.max(...ring.map((v) => Math.hypot(v[1] - c[1], v[2] - c[2])));
    const out: Record<string, unknown> = {
      id: nz.id,
      ...(nz.rect ? { shape: 'rectangular (radius = equal-area radius)' } : {}),
      exitCenter: body(c),
      radius: r3(radius),
      exitHeight_m: r3(Math.max(...ys) - Math.min(...ys)),
      exitWidth_m: r3(Math.max(...zs) - Math.min(...zs)),
      ringVertices: ring.length,
      objects: nz.objects,
    };
    if (nz.tvc?.length) {
      const pts = nz.tvc.map((L) => {
        const h = lineOf(L);
        if (!h) {
          warn(`keypoints: nozzle ${nz.id}: no mapping '${L}'`);
          return null;
        }
        return { logical: L, point: closestOnLine(c, h), axis: norm3(sub3(h[1], h[0])) };
      }).filter((x): x is { logical: string; point: Vec3; axis: Vec3 } => !!x);
      if (pts.length) {
        out.gimbal = body(scl3(pts.reduce((s, p) => add3(s, p.point), [0, 0, 0] as Vec3), 1 / pts.length));
        out.tvcHinges = pts.map((p) => ({ logical: p.logical, point: body(p.point), axisBody: [r3(-p.axis[0]), r3(-p.axis[2]), r3(-p.axis[1])] }));
      }
    }
    if (nz.note) out.note = nz.note;
    return out;
  });
  // wheels (GLB pose = gear extended)
  const wheels = kp.wheels.map((w) => {
    const vs = vertsOf(w.tyre);
    const mn = [0, 1, 2].map((k) => Math.min(...vs.map((v) => v[k])));
    const mx = [0, 1, 2].map((k) => Math.max(...vs.map((v) => v[k])));
    const axle: Vec3 = [(mn[0] + mx[0]) / 2, (mn[1] + mx[1]) / 2, (mn[2] + mx[2]) / 2];
    const rV = (mx[1] - mn[1]) / 2;
    const rX = (mx[0] - mn[0]) / 2;
    if (Math.abs(rV - rX) > 0.05 * rV) notes.push(`${w.id} wheel: tyre height/2 ${r3(rV)} m vs length/2 ${r3(rX)} m — tyre not upright or objects include more than the tyre`);
    const out: Record<string, unknown> = { id: w.id, contactPoint: body([axle[0], mn[1], axle[2]]), tyreRadius: r3(rV), tyreWidth_m: r3(mx[2] - mn[2]), axle: body(axle), objects: w.tyre };
    if (w.strut) {
      const h = lineOf(w.strut);
      if (h) out.strutTop = body(closestOnLine(axle, h));
      out.strutTopFrom = `retraction hinge of '${w.strut}' (point on it nearest the axle)`;
    }
    if (w.note) out.note = w.note;
    return out;
  });
  // pilot eye: FG view 0 (x-offset right, y-offset up, z-offset aft; model origin)
  let eye: Vec3 | null = null;
  {
    const f = join(AC_ROOT, kp.eye);
    const doc = parseXmlDoc(readFileSync(f, 'utf8'), f);
    const views: XNode[] = [];
    (function find(n: XNode) {
      if (n.tag === 'view' && at(n, 'config/y-offset-m')) views.push(n);
      n.kids.forEach(find);
    })(doc);
    const v = views.find((x) => (x.attrs.n ?? '0') === '0') ?? views[0];
    if (v) {
      const off = (k: string) => numAt(v, `config/${k}-offset-m`) ?? 0;
      eye = fgToAc([off('z'), off('x'), off('y')]);
      notes.push(`eye: ${kp.eye} view n=${v.attrs.n ?? '?'} offsets x ${off('x')} (right), y ${off('y')} (up), z ${off('z')} (aft) m`);
    } else warn(`keypoints: no <view> with config offsets in ${kp.eye}`);
  }
  // parts: every mapped entry
  const partsOut: Record<string, unknown> = {};
  for (const [L, m] of Object.entries(orderedMapping)) {
    const vs = vertsOf(m.node);
    if (!vs.length) continue;
    const e: Record<string, unknown> = { bbox: bboxBody(vs) };
    if (m.hinge) e.hingeBody = [body(m.hinge[0]), body(m.hinge[1])];
    e.drive = m.drive;
    partsOut[L] = e;
  }
  // FDM ground reactions, compared with the model's wheels
  const fgGround = kp.fdm.flatMap((f) => fdmGround(join(AC_ROOT, f.file), f.kind, notes));
  for (const g of fgGround) {
    if (g.type !== undefined && g.type !== 'BOGEY') continue;
    const p = g.point as Vec3;
    const near = wheels
      .map((w) => ({ id: w.id as string, d: len3(sub3(w.contactPoint as Vec3, p)), dv: sub3(p, w.contactPoint as Vec3) }))
      .sort((a, b) => a.d - b.d)[0];
    if (near) g.vsModel = `${r3(near.d)} m from the model's ${near.id} contact point (Δ body ${near.dv.map(r3).join(', ')})`;
  }
  const bbAll = bboxBody(all);
  const doc = {
    generator: 'tools/convert-fg.ts',
    id: ID,
    frame: 'BODY axes x forward, y right, z down; metres; origin = model origin; body = (−x, −z, −y) of the GLB/AC3D frame (x aft, y up, z left)',
    axes: ['-x', '-z', '-y'],
    scale: 1,
    bbox: bbAll,
    length_m: r3(tail[0] - nose[0]),
    ...(probeTip ? { lengthWithProbe_m: r3(tail[0] - Math.min(nose[0], probeTip[0])) } : {}),
    span_m: r3(left[2] - right[2]),
    height_m: r3(bbAll.max[2] - bbAll.min[2]),
    noseTip: body(nose),
    ...(probeTip ? { probeTip: body(probeTip), probeObjects: kp.probe } : {}),
    tailEnd: body(tail),
    wingtips: [body(left), body(right)],
    finTips: [body(finL), body(finR)],
    nozzles,
    wheels,
    eye: eye ? body(eye) : null,
    parts: partsOut,
    fgGround,
    notes: [
      'wingtips / finTips: [left, right] (body y < 0 first); centroid of the vertices within 2 cm of the extreme span / height (the tip chord), exported geometry, gear extended, controls neutral; noseTip / tailEnd / probeTip: single extreme vertices',
      'contactPoint: (axle x, lowest tyre point, axle y) — the bottom of the uncompressed tyre in the GLB pose; tyreRadius = half the tyre height',
      ...notes,
      ...(kp.notes ?? []),
    ],
  };
  mkdirSync(dirname(KEYPOINTS_OUT), { recursive: true });
  writeFileSync(KEYPOINTS_OUT, formatAircraftJson(doc));
  return `keypoints → ${rel(KEYPOINTS_OUT)}: length ${doc.length_m} m${probeTip ? ` (${doc.lengthWithProbe_m} m with probe)` : ''}, span ${doc.span_m} m, height ${doc.height_m} m`;
}

/** JSBSim `<ground_reactions>` / YASim `<gear>` → body axes relative to the model origin */
function fdmGround(file: string, kind: 'jsbsim' | 'yasim', notes: string[]): Record<string, unknown>[] {
  if (!existsSync(file)) {
    warn(`keypoints: FDM ${rel(file)} not found`);
    return [];
  }
  const doc = parseXmlDoc(readFileSync(file, 'utf8'), file);
  const r3 = (x: number) => Math.round(x * 1000) / 1000 + 0;
  const r1 = (x: number) => Math.round(x * 10) / 10 + 0;
  const src = relative(AC_ROOT, file);
  const out: Record<string, unknown>[] = [];
  if (kind === 'jsbsim') {
    const fdm = doc.kids.find((k) => k.tag === 'fdm_config');
    const units: Record<string, number> = { IN: 0.0254, FT: 0.3048, M: 1, CM: 0.01, MM: 0.001 };
    const len = (u: string | undefined) => units[(u ?? 'IN').toUpperCase()] ?? NaN;
    const loc = (n: XNode | undefined): Vec3 => {
      const k = len(n?.attrs.unit);
      return [(numAt(n, 'x') ?? 0) * k, (numAt(n, 'y') ?? 0) * k, (numAt(n, 'z') ?? 0) * k];
    };
    const vrpNode = kidsOf(at(fdm, 'metrics'), 'location').find((l) => l.attrs.name === 'VRP');
    const vrp = vrpNode ? loc(vrpNode) : ([0, 0, 0] as Vec3);
    const force = (n: XNode | undefined) => {
      const u = (n?.attrs.unit ?? 'LBS/FT').toUpperCase();
      const v = Number(n?.text);
      if (!n || !Number.isFinite(v)) return undefined;
      return u.startsWith('LBS/FT') ? v * 14.593903 : u.startsWith('N/M') ? v : NaN;
    };
    notes.push(
      `fgGround ${src}: JSBSim structural frame (x aft, y right, z up; ${vrpNode?.attrs.unit ?? 'IN'}) → model = structural − VRP (${vrp.map(r3).join(', ')} m) → body (−x, y, −z); spring/damping converted from lbf/ft, lbf/ft/s to N/m, N·s/m`,
    );
    for (const c of kidsOf(at(fdm, 'ground_reactions'), 'contact')) {
      const p = sub3(loc(kid(c, 'location')), vrp);
      const e: Record<string, unknown> = { source: `JSBSim ${src}`, name: c.attrs.name, type: c.attrs.type, point: [r3(-p[0]), r3(p[1]), r3(-p[2])] };
      const s = force(kid(c, 'spring_coeff'));
      const d = force(kid(c, 'damping_coeff'));
      if (s !== undefined) e.spring_Npm = r1(s);
      if (d !== undefined) e.damping_Nspm = r1(d);
      const dr = force(kid(c, 'damping_coeff_rebound'));
      if (dr !== undefined) e.dampingRebound_Nspm = r1(dr);
      for (const [k, t] of [['staticFriction', 'static_friction'], ['dynamicFriction', 'dynamic_friction'], ['rollingFriction', 'rolling_friction'], ['maxSteer_deg', 'max_steer']] as const) {
        const v = numAt(c, t);
        if (v !== undefined) e[k] = v;
      }
      if (txt(c, 'brake_group')) e.brakeGroup = txt(c, 'brake_group');
      if (txt(c, 'retractable')) e.retractable = txt(c, 'retractable') === '1';
      out.push(e);
    }
  } else {
    const ap = doc.kids.find((k) => k.tag === 'airplane');
    notes.push(`fgGround ${src}: YASim (x forward, y left, z up, metres, model origin) → body (x, −y, −z); spring/damp are YASim's dimensionless scale factors; the point is the bottom of the uncompressed gear`);
    for (const g of kidsOf(ap, 'gear')) {
      const n = (k: string) => (g.attrs[k] !== undefined ? Number(g.attrs[k]) : undefined);
      const e: Record<string, unknown> = { source: `YASim ${src}`, point: [r3(n('x') ?? 0), r3(-(n('y') ?? 0)), r3(-(n('z') ?? 0))] };
      for (const k of ['compression', 'spring', 'damp', 'sfric', 'dfric', 'skid', 'castering', 'upx', 'upy', 'upz']) if (n(k) !== undefined) e[k] = n(k);
      const ctl = kidsOf(g, 'control-input').map((ci) => `${ci.attrs.control}${ci.attrs.axis ? ` ← ${ci.attrs.axis}` : ''}${ci.attrs.src0 !== undefined ? ` [${ci.attrs.src0},${ci.attrs.src1}]→[${ci.attrs.dst0},${ci.attrs.dst1}]` : ''}`);
      if (ctl.length) e.controls = ctl;
      out.push(e);
    }
  }
  return out;
}

// ───────────────────────────── summary ─────────────────────────────
const f2 = (x: number) => x.toFixed(2);
console.log(`\n=== ${ID}: ${rel(OUT)} (${(bytes.length / 1048576).toFixed(2)} MB, built in ${Date.now() - t0} ms)`);
console.log(`source ${rel(XML_PATH)}${commit ? ` @ ${commit.slice(0, 12)}` : ''}; parts: ${parts.map((p) => (p.name || 'main') + '=' + basename(p.acFile)).join(', ')}`);
console.log(`nodes ${glb.nodes.length}, meshes ${meshCount}, primitives ${glb.meshes.reduce((s, m) => s + m.primitives.length, 0)}, triangles ${glb.stats.triangles}, vertices ${glb.stats.vertices}`);
console.log(`materials ${glb.materials.length} (${glb.materials.filter((m) => m.alphaMode === 'BLEND').length} BLEND)`);
for (const t of new Set(texCache.values()))
  if (t) console.log(`texture ${rel(t.src)} → ${t.width}×${t.height} ${t.mime} ${(t.bytes / 1024).toFixed(0)} KB${t.alpha === 'blend' ? ' (alpha)' : ''}`);
console.log(`hidden (not exported): ${hidden.map((h) => h.name).join(', ') || '—'}`);
console.log(`skipped sub-models: ${skippedModels.map((m) => m.name || basename(m.path)).join(', ')}`);
if (skippedLines || degenerate) console.log(`skipped ${skippedLines} line surfaces, ${degenerate} degenerate polygons/triangles`);
console.log(`bbox (GLB frame) x ${f2(bb[0])}…${f2(bb[3])} (${f2(bb[3] - bb[0])} m), y ${f2(bb[1])}…${f2(bb[4])} (${f2(bb[4] - bb[1])} m), z ${f2(bb[2])}…${f2(bb[5])} (${f2(bb[5] - bb[2])} m)`);
for (const b of baked) console.log(`baked: ${b.node} ${b.angle_deg}° (${b.reason})`);
for (const n of convNotes) console.log(`note: ${n}`);
for (const d of [...nozzleCheck, ...diag]) console.log(`check: ${d}`);
console.log(`\nmapping → ${rel(NODES_OUT)} (${Object.keys(orderedMapping).length} entries); hinges → ${rel(HINGES_OUT)} (${anims.length} animations, ${effects.length} effect rotations)`);
for (const [k, v] of Object.entries(orderedMapping))
  console.log(
    `  ${k.padEnd(22)} ${v.drive.padEnd(10)} gain ${String(v.gain).padStart(3)}` +
      (v.angle_deg !== undefined ? ` angle ${String(v.angle_deg).padStart(5)}° range [${v.range}]` : '') +
      (v.translate_m ? ` translate [${v.translate_m}] m` : '') +
      (v.scale ? ` scale [${v.scale}]` : '') +
      `  ${v.node.join(', ')}`,
  );
if (keypointsSummary) console.log(`\n${keypointsSummary}`);
if (warnings.length) console.log(`\n${warnings.length} warning(s) (see above)`);
