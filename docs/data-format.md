# Aircraft data format — `data/aircraft/<id>.json`

One JSON file per aircraft; validated by the zod schema in `src/sim/data/schema.ts` at load (browser and tests;
`npm run schema` writes `data/schema/aircraft.schema.json` for editor completion). Every file found in
`data/aircraft/` appears in the aircraft menu — adding an aircraft needs no code changes.

Two ways to produce a file:
* **measured data** — an importer converts published tables (`tools/import-f16-nasa.ts` → `f16c.json`);
* **estimated aircraft** — a compact spec `data/specs/<id>.json` is built into the full file by
  `npx tsx tools/build-aircraft.ts <id>` (aero tables from the planform by the strip model, reference CG from the
  static margin, inertia from gyration radii, engine deck from the ratings); `npx tsx tools/calibrate.ts <id>`
  fits the calibration knobs to the level-A targets and rebuilds. Edit the spec, never the generated file.

## Conventions
* Body frame FRD (x forward, y right, z down), metres, origin = the file's datum (for FlightGear-derived models
  the model origin, so the model transform is a pure axis flip).
* SI units; angles in **degrees** in the file (keys/args end in `_deg`, rates `_degs`), converted at load.
* Effector sign convention is **geometric, per surface** (each effector is one physical surface or nozzle):
  horizontal surfaces (stabilator, aileron, flaperon, elevon, canard) **TE down** positive; vertical surfaces
  (rudder, all-moving vertical tail) **TE left** positive; leading-edge devices (LEF, LEVCON) **LE down** positive;
  speedbrake open positive; TVC nozzle **exit down** (pitch plane) / **exit left** (yaw plane) positive.
  For aft surfaces and nozzles this equals the classic NASA rule "positive deflection → negative moment"
  (stabilator TE down → nose down, rudder TE left → nose left, TVC exit down → nose down); a **canard** TE down
  gives a nose-**up** moment — the aero tables, not the sign convention, carry the moment.
* Aero inputs mix effectors into aerodynamic variables (`aero.inputs`), e.g. `dh_deg = ½(stab_L + stab_R)`,
  `da_deg = ½(ail_R − ail_L)` (positive = right TE down = left roll). Drag that must not change sign with a
  deflection (rudder toe-in/out used as a speedbrake, differential canard…) uses a squared multiplier
  (`mul: ["dvt_deg", "dvt_deg"]`).
* Provenance: `sources[]` lists references; tables/blocks carry `source` and `estimated: true` when not taken
  from published data, plus `notes` describing the estimation method.

## Top-level blocks
| block | content |
|---|---|
| `geometry` | length/span/height, reference wing area & MAC, `aeroRefPoint_m` (moment reference), `pilotEye_m`, `contactPoints_m` (crash detection: for the estimated aircraft measured on the visual model — the airframe's extreme points without the gear, `tools/model-contacts.py`, spec `geometry.contactPointsFile` — otherwise generated from the planform), optional `planform` (lifting surfaces with control-surface spans, fuselage stations, nozzles, intakes, canopy — used by the estimator and the procedural model) |
| `mass` | empty mass, empty CG, empty inertia (Ixx, Iyy, Izz, Ixz with tensor off-diagonal −Ixz), fixed point masses, fuel tanks (capacity, position, optional distributed inertia per kg), default fuel fraction |
| `propulsion` | engines: thrust point/axis, thrust model (`table`: idle/MIL/MAX tables of (alt_m, mach) in N, or `lapse`: Mattingly mixed-flow turbofan lapse with throttle ratio), Stevens & Lewis spool dynamics, AB light-off delay, TSFC (dry/AB, Mach slope, θ exponent), nozzle area ratios (visual), TVC (`pitchEffector`, `yawEffector`, `planeCant_deg` for canted single-plane nozzles, `pivot_m` for a swivelling nozzle whose exit rotates about a pivot), rotor angular momentum; throttle detent (`abDetent`) and max lever; optional `stovl` lift system (see below) |
| `effectors` | every actuator: id, kind, min/max (deg), rate (deg/s), first-order τ (s) |
| `aero` | `ref` (S, b, c̄), `inputs` (effector → aero variable mixing), `build` (coefficient terms), `tables`, `highAlpha` (data range + flat-plate model), `knobs` |
| `fcs` | limits (nzMax/nzMin, α limit or α-vs-Mach table, g-reduction schedule, limiter switchable?, α and pitch-rate limit with the limiter off (`alphaMaxLimiterOff_deg`, `qMaxLimiterOff_degs`), gear-down g limit `nzMaxGearDown`, Mouse-Aim α cap `mouseAimAlphaMax_deg`, β max), pitch (kq, wnz, kalpha, qMax, vMin), roll (kp, pMax + q̄/α schedules), yaw (kr, kβ, β command, pedal fade), `allocation` (channel → effector gains for roll/pitch/yaw/speedbrake/flap), `channelLimits`, `schedules` (LEF, LEVCON, …: linear in α/q̄÷ps/Mach with lead-lag, or tables), TVC blending, optional `stovl` hover law (see below) |
| `gear` | units (attach point = strut top, stroke, uncompressed length to the contact point, k, c, tyre radius, steering limit, brake yes/no, rolling/braking/lateral friction), retraction time, touchdown sink limit `maxSinkRate_ms` (default 4), nose-wheel steering fade `nwsFade_ms` [full authority below, reduced above] and high-speed authority `nwsHighSpeed` |
| `model` | GLB path, licence, model→body `transform` (`axes`, scale, offset), `nodes` (logical part → node names, hinge line, drive, gain/range/angle/scale), nodes to hide, optional `petals` (nozzle petal nodes without authored hinges + opening angle: hinged at load on each petal's forward edge about the ring tangent, driven by the nozzle area), `authoredPbr` (the GLB's materials carry real PBR values: skip the heuristic metal/glass/paint pass made for converted AC3D materials), `drawnSurfaces` (see below). Without `model` (or if the GLB fails to load) a procedural model is built from `geometry.planform` with the same node names |
| `effects` | `wingtips_m` (wingtip vortex trail origins, body frame), `vaporSurfaces` (planform surface ids that grow upper-surface vapour; default: every wing, LEX and LEVCON) |
| `procedural` | visual-only description for the procedural model (aircraft without a licensable 3-D model; see below) |
| `performanceTargets` | metric (`vmaxLevel`, `stallAlpha`, `sustainedTurnRate`, `instantTurnRate`, `climbRate`, `supercruise`, `alphaLimit`), level (`A` hard ≤ tol, `R` report), `compare` (`value`: \|error\| ≤ tol; `atLeast`: a published minimum, any margin above passes), condition (mass or fuel fraction, throttle), tolerance, source |
| `calibration` | knob values used by the model (e.g. `thrustScale`, `waveDrag`) and how they were obtained |

## Aerodynamic build-up
Each coefficient (`CX CY CZ` body axes, `CD CL CYw` wind axes, `Cl Cm Cn` body moments about `aeroRefPoint_m`)
is a list of terms:

```jsonc
{ "table": "dCX_lef", "mul": [ { "var": "dlef_deg", "scale": -0.04, "offset": 1 } ] }   // ΔCX_lef·(1 − δlef/25)
{ "table": "CXq", "mul": ["qhat"] }                                                    // CXq(α)·q̂
{ "table": "dXac_mach", "mul": ["CZ"], "estimated": true }                              // ΔCm = Δx_ac(M)·CZ
{ "id": "gear", "constant": 0.025, "mul": ["gear"] }                                    // ΔCD = 0.025·gear
```
term value = `scale` × (`table(args)` + `constant`, or `constant` alone) × Π multipliers, where a multiplier is
* a variable name: `alpha_deg beta_deg absbeta_deg mach alt_m qbar phat qhat rhat adot_hat hagl_b gear`,
  any aero input declared in `aero.inputs` (e.g. `dh_deg da_deg dr_deg dlef_deg dtef_deg dsb_deg`), or an
  already-evaluated force coefficient `CX CY CZ CL CD CN` (moment terms only);
* `{ "var", "scale", "offset" }` — linear map of a variable;
* `{ "table": id }` — another table (e.g. Mach factors);
* `"knob:<name>"` — a calibration knob from `aero.knobs` (live-tunable in the debug panel).

Tables: `{ args, bp, data, extrapolate?, source, estimated, notes }`, multilinear interpolation, data in C order
(last argument fastest), clamped at the grid edges unless `extrapolate`.

Force coefficients are evaluated first (wind-axis terms rotated into body axes), then moment terms.
Rate-dependent terms (multiplied by `phat/qhat/rhat/adot_hat`) are tracked separately for diagnostics.
Moments are transferred from `aeroRefPoint_m` to the current CG (which moves with fuel) with r × F, so tables
never contain CG-shift terms.

## Model node map
`model.nodes` maps standard logical names (`stab_L/R`, `flaperon_L/R`, `aileron_L/R`, `rudder(_L/R)`,
`vtail_L/R`, `canard_L/R`, `levcon_L/R`, `lef_L/R`, `tef_L/R`, `speedbrake_*`, `nozzle*`, `gear*`, `door*`,
`canopy`) to node names in the GLB (original names; three.js sanitizes names on load, the loader matches
`userData.name`). With `hinge` (two points, model frame) the meshes are re-parented under a pivot on that line
— the GLB file is never modified. Rotation = right-hand rule about p1→p2:
* effector drives: `gain × deflection(deg)`;
* `gear` (0 = up, 1 = down; parts modelled extended): `angle_deg × (1 − t)` with t from `range`;
* other 0..1 drives (`canopy`, `stovl` = the lift system's conversion state, …): `angle_deg × t`;
* `nozzleArea` (0 = MIL-closed … 1 = full-AB open): rotation `gain × t`, or `scale` [at 0, at 1];
* `gearCompression:<gear unit id>` (strut compression in metres, up to the stroke) with `translate_m` (model-frame
  direction, usually up): legs and wheels ride up with the physics strut, so the tyres stay on the ground.
* `spinRate_degs` (a fan): continuous rotation at that rate × the drive value, the part hidden while the drive is 0 —
  `liftFan` (0..1: converted × engine spool) spins the F-35B's lift fan.

Entries sharing nodes nest in file order (earlier entry = outer rotation); all hinges are in the unrotated model frame.
The F-35B's nozzle end swivels with `nozzleSwivel` and, nested inside it, yaws with `nozzleYaw` — so the yaw turns the
nozzle in its own frame, as the physics applies it. STOVL-only effectors (split, roll posts, nozzle yaw) are held
centred by the FCS while fully conventional.
Doors are drawn in both gear states; other `gear` parts are hidden when the gear is fully up.

`model.drawnSurfaces` (visual only): where the model draws a planform surface when that differs from the
estimated aero planform — per surface id, geometry fields replacing the planform's (`rootLE_m`, `rootChord_m`,
`tipChord_m`, `span_m`, `sweepLE_deg`, `dihedral_deg`) and/or an `offset_m` of the root leading edge. Vapour sheets
follow the drawn surfaces; the wingtip vortex anchors (`effects.wingtips_m`) move by the shift of the drawn wing's
tip trailing edge. The procedural model's `surfaceOffsets_m` are the offset-only form of the same thing.

## α limiter switch
`fcs.limits.alphaLimiterSwitchable: true` lets the pilot switch the α limiter off (L). With it off, the aft half
of the pilot's stick travel opens the α limit linearly from the normal schedule to `alphaMaxLimiterOff_deg`, and
the pitch-rate clamp becomes `qMaxLimiterOff_degs`. Centred or forward stick restores the normal limit, so a
released stick recovers the aircraft (the hold/recover authority ceilings that protect the normal limit are not
applied while the limiter is off). The G limit stays protected: where q̄ can produce it at all
(CN_max·q̄·S/W ≳ nz limit) the α at which Nz would reach it joins the α limit. Stick generated by the Mouse-Aim
instructor (`PilotCommand.pitchByInstructor`) never pulls through — in Mouse Aim the pilot pulls through with the
pitch keys. `alphaLimiterSwitchGameOnly: true` says the switch is a game feature the real FCS does not have (F-16,
F-35A/B); the menu labels it "(game)".

## STOVL lift system (`propulsion.stovl`) and hover law (`fcs.stovl`)
Aircraft with a lift system (F-35B) convert with the K key below `convertMaxSpeed_ms` (`conversion_s` either way;
closing is always allowed, and happens by itself well above that speed). Converted, the driving `engine`'s dry thrust
becomes a total vertical lift of `lift_N` × (thrust / its sea-level-static MIL thrust), split by `shares` between the
lift fan (`liftFan_m`, thrust along body −z), the main nozzle (the engine's TVC pitch effector swivels it down, its
exit rotating about `tvc.pivot_m`) and two roll posts (`rollPost_m`, mirrored in y). Controls: `splitEffector` moves
up to `splitGain` of the total between the main nozzle and the fan (pitch, + = more fan, nose up), `rollPostEffector`
shifts the roll-post thrust left/right (+ = more on the left post, right wing down), the engine's TVC yaw effector
turns the swivelled nozzle sideways (live only while converted; the yaw acts in the nozzle frame, before the swivel).
These virtual effectors are stored like degrees (`liftSplit` ±20 = ±20 %, `rollPost` ±100 = ±100 %) and allocated to
the roll/pitch/yaw channels like surfaces — the NDI sees their control power through the plant model. No afterburner
while converted.

`fcs.stovl` (hover law): converted and below `hoverBlend_ms[0]` (left above `[1]`, blended over ~1 s) the stick
commands ground velocity (`vFwdMax_ms`/`vBackMax_ms`/`vLatMax_ms` at full stick, `kVel`, `accelMax_ms2`; centred =
hold position) flown by tilting the jet (`kAtt`; the nose-down tilt shrinks with speed so the wing never pushes down,
the nose-up braking tilt to 6° by 60 m/s), with the main nozzle turned aft for the forward acceleration the tilt leaves
and straight down (to 95°) to hold or brake. Pedals = yaw rate (`yawRateMax_degs`; released, the turn is braked and
the heading where it stops is held with `kHeading`). The `climb` input (R/F) = vertical speed (`vsMax_ms` up; down,
the sink rate that 60 % of the thrust margin stops in `stopDist_m` or a quarter of the height, whichever is more, so
a released input stops the jet within about that; `kVs`, `kiVs`, integrating only near the commanded speed) flown by the engine power: the thrust needed comes
incrementally from what the lift system gives now and the measured vertical acceleration (the wing's share counts),
the spool is commanded ahead of its lagging power, a climb is stopped by a firm thrust reduction (3 m/s²) and a
descent started by a gentle one (1.2 m/s²: thrust cut deep would spool back too slowly), and near the ground the
descent is limited to what 40 % of the thrust margin can stop before the wheels touch with 1.5 s of reaction,
easing to `touchdown_ms`. Outside the hover law the main nozzle follows `swivel` (angle vs true airspeed).

## Procedural model description (`procedural`, visual only)
Used by `ProceduralAircraft.ts` when the aircraft has no GLB (or its GLB fails to load); nothing here reaches the
flight model. Body frame. The J-20's block (its fallback since it has a GLB) is generated by `tools/j20-hull.ts`
(measured sections; edit there, then `build-aircraft j20`).
| field | content |
|---|---|
| `bodies[]` | lofted bodies: `sections` (`x_m`, `pts` = [y, z] points; every section has the same number), `form` (`half`: points from the top centreline round the right side to the bottom centreline, mirrored — the fuselage; `loop`: a closed loop — pods, booms), `creases` (point indices that are sharp chines along the whole body), `mirrored` (also build the y → −y copy), `material` (`paint`, `panel`, `dark`, `metal`). Longitudinally each point follows a PCHIP through its sections; round the section a centripetal Catmull–Rom spline, broken at creases. An aft section with area gets a dark cap |
| `canopy` | `sections` (half sections from the top centreline down to the sill, open at the bottom), `frames_m` (frame bows at these stations); a simple cockpit (tub, headrest, helmet at the pilot eye, HUD glass) is added under it |
| `intakes[]` | `lip` (inlet polygon, right side, [x, y, z] per vertex — swept/slanted lips), `wall_m` (lip thickness), `depth_m` (visible converging dark duct), `aft_m` (outer shell length behind the lip, ending inside the fuselage), `mirrored` |
| `nozzles` | `petals` (external flaps, one saw tooth each), `serration_m`, `exitScale` (exit radius / planform radius); positions and sizes stay those of `geometry.planform.nozzles` |
| `surfaceOffsets_m` | per planform surface id, a visual placement offset — where the estimated aero planform and the reference drawing disagree on a surface's position. The vapour sheets and wingtip vortex anchors follow the drawn surfaces |
| `paint` | `base`, `panel` colours, `metalness`, `roughness`, canopy `glass` tint and `glassOpacity`; paint and panels get procedural panel lines and per-panel tint/roughness variation in body coordinates |

## High-α flat-plate model
`aero.highAlpha`: inside `validAlpha_deg`/`validBeta_deg` only the tables are used (NASA F-16: α −20…90°; the
estimated aircraft −90…90°, so their controls keep working in an inverted stall); beyond them the coefficients
blend over `blend_deg` into a flat plate with normal force `CNmax`, side force `CYmax`, axial `CA0`, rotary damping
`Cmq/Clp/Cnr`, and a centre of pressure `xcp_frac_cbar` = [at η = 0, at η = 90°, optional at η = 180°] (aft of the
reference point in c̄; η = angle between the relative wind and the body x axis). Beyond 90° the CP moves on to the
reversed-flow aerodynamic centre at 180° — the tail-slide instability that turns the jet nose first again. Without
the third value it is the 90° value mirrored (2·x90 − x0; the F-16's 0.58 c̄). The estimator gives it from the
geometry: each horizontal surface at its own ¾ chord (the trailing edges lead; no wing downwash on the tail),
area-weighted, plus the fuselage Munk couple as an equivalent shift for the plate's normal-force slope CNmax
(`StripModel.reversedFlowCentre`; on the F-16 geometry 0.61–0.68 c̄).

## Stores and weapons
`stores` (optional): `stations` (id, `pos_m` of the store's centre in the body frame, `bay` for internal carriage,
`launch` rail / eject / trapeze, allowed weapon `types`, optional drawn `pylon_m`), `bays` (id, `open_s`, and while
fully open `dragArea_m2` and `rcsOpen_m2`), named `loadouts` (station → weapon id) with a `defaultLoadout`, and the
`gun` (type, muzzle position, rounds). An aircraft starts clean; the game loads the default loadout before trimming.
Store masses join the mass model at their stations; external stores (`carriage.dragArea_m2`) and open bays add drag
at their positions. Bay doors in the 3-D model are node-map entries with drive `bay:<id>` (0 closed … 1 open).

`signature` (optional): `rcs_m2` at the front, side, rear, top and bottom aspects (log-interpolated between them),
and `ir` — per engine at military power from behind relative to the reference source (a single-engine fighter at
military power from behind), at idle and full afterburner, and the front / side factors. `sensors` (optional):
`radar` (name, detection `range_km` of `refRcs_m2`, search half-angles, clutter `notch_ms`, `tracks`, `lpi`), `irst`
(name, range of the reference IR source, half-angles), `rwr.sensitivity`.

`data/weapons/<id>.json` (schema `data/schema/weapon.schema.json`): missiles — seeker type (ir / arh / sarh), mass,
length, diameter, fin sets (tail, mid, canard; lattice), motor phases (thrust, duration, delay), aero (cd0 vs Mach,
normal-force slope and centre of pressure, fin control, TVC, damping), load limit, life, seeker (gimbal, field of
view, acquisition range, track rate, counter-countermeasures), guidance (PN constant, loft, datalink), fuze,
warhead, carriage drag and RCS, launch envelope; guns — calibre, rate, muzzle velocity, projectile mass and drag,
dispersion, damage, tracer interval.

The missile catalogue also contains estimated reference fields; it is not the runtime flight model.
`data/combat/missiles.json` is the authoritative set of synthetic game flight curves, acquisition settings,
launch-mode capabilities and return-channel availability. It is validated by `MissileProfileS`; the editor
schema is `data/schema/combat-missiles.schema.json`. Actual flight and advisory launch-zone estimates share
these curves. Their values and report outcomes are not measured real weapon performance.

`avionics.observation` optionally adjusts game observation uncertainty, receiver bearing error, contact memory
and interference. `avionics.radar.scanBars` limits selectable scan rows, and `velocitySearch` can disable the VS
page. Defaults apply to existing aircraft files. Sensor snapshots include identity evidence and source timestamps;
rendering and AI consume these observations rather than treating an entity's true state as a sensor reading.

## Spec files (`data/specs/<id>.json`, estimated aircraft)
| block | content |
|---|---|
| `geometry` | length/span/height, reference wing area, pilot eye, `planform` (frame: origin at the nose tip, x fwd, y right, z down) |
| `reference` | static margin (fraction of c̄, negative = unstable) at a reference Mach and CG height — places the reference CG behind the estimated neutral point |
| `mass` | empty mass, fixed masses, fuel tanks (x relative to the reference CG), gyration radii (Ixx = m(Rx·b/2)², Iyy = m(Ry·L/2)², Izz = m(Rz·(b+L)/4)², Ixz = IxzFrac·Izz) |
| `propulsion` | per engine: position/axis, `deck` (MIL/MAX ratings, throttle ratio), spool time scale, AB light-off, TSFC, nozzle, TVC, rotor momentum; throttle detents |
| `aeroEstimate` | estimator setting overrides (configuration-specific only), drag-build-up settings, which control groups get nonlinear pitch tables, speedbrake and gear drag |
| `effectors`, `fcs`, `gear`, `performanceTargets`, `model`, `procedural` | copied to the aircraft file (`fcs.rollShaping`/`alphaMaxByMach` become tables) |
| `calibration.knobs` | `cd0Scale`, `waveDrag`, `thrustScale` (runtime knobs), `TR` (engine deck), `suction` (aero tables) — written by `tools/calibrate.ts` |
