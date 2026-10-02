# Aircraft data format — `data/aircraft/<id>.json`

One JSON file per aircraft; validated by the zod schema in `src/sim/data/schema.ts` at load (browser and tests).
Every file found in `data/aircraft/` appears in the aircraft menu — adding an aircraft needs no code changes.

## Conventions
* Body frame FRD (x forward, y right, z down), metres, origin = the file's datum (for FlightGear-derived models
  the model origin, so the model transform is a pure axis flip).
* SI units; angles in **degrees** in the file (keys/args end in `_deg`, rates `_degs`), converted at load.
* Control sign convention (NASA): positive deflection gives a **negative** moment —
  stabilator/flaperon TE down → nose down / left roll; rudder TE left → nose left; LEF LE down; speedbrake open.
* Provenance: `sources[]` lists references; tables/blocks carry `source` and `estimated: true` when not taken
  from published data, plus `notes` describing the estimation method.

## Top-level blocks
| block | content |
|---|---|
| `geometry` | length/span/height, reference wing area & MAC, `aeroRefPoint_m` (moment reference), `pilotEye_m`, `contactPoints_m` (crash detection), optional `planform` (lifting surfaces with control-surface spans, fuselage stations, nozzles, intakes, canopy — used by the estimator and the procedural model) |
| `mass` | empty mass, empty CG, empty inertia (Ixx, Iyy, Izz, Ixz with tensor off-diagonal −Ixz), fixed point masses, fuel tanks (capacity, position, optional distributed inertia per kg), default fuel fraction |
| `propulsion` | engines: thrust point/axis, thrust model (`table`: idle/MIL/MAX tables of (alt_m, mach) in N, or `lapse`: Mattingly mixed-flow turbofan lapse with throttle ratio), Stevens & Lewis spool dynamics, AB light-off delay, TSFC (dry/AB, Mach slope, θ exponent), nozzle area ratios (visual), TVC (`pitchEffector`, `yawEffector`, `planeCant_deg` for canted single-plane nozzles), rotor angular momentum; throttle detent (`abDetent`) and max lever |
| `effectors` | every actuator: id, kind, min/max (deg), rate (deg/s), first-order τ (s) |
| `aero` | `ref` (S, b, c̄), `inputs` (effector → aero variable mixing), `build` (coefficient terms), `tables`, `highAlpha` (data range + flat-plate model), `knobs` |
| `fcs` | limits (nzMax/nzMin, α limit or α-vs-Mach table, g-reduction schedule, limiter switchable?, α with limiter off, β max), pitch (kq, wnz, kalpha, qMax, vMin), roll (kp, pMax + q̄/α schedules), yaw (kr, kβ, β command, pedal fade), `allocation` (channel → effector gains for roll/pitch/yaw/speedbrake/flap), `channelLimits`, `schedules` (LEF, LEVCON, …: linear in α/q̄÷ps/Mach with lead-lag, or tables), TVC blending |
| `gear` | units (attach point, stroke, length, k, c, tyre radius, steering, brakes, friction), retraction time |
| `model` | GLB path, licence, model→body `transform` (`axes`, scale, offset), `nodes` (logical part → node names, hinge line, drive, gain/range/angle/scale), nodes to hide |
| `effects` | wingtip points, vapour surfaces |
| `performanceTargets` | metric (`vmaxLevel`, `stallAlpha`, `sustainedTurnRate`, `instantTurnRate`, `climbRate`, `supercruise`, `alphaLimit`), level (`A` hard ≤ tol, `R` report), condition (mass or fuel fraction, throttle), tolerance, source |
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
* other 0..1 drives (`canopy`, …): `angle_deg × t`;
* `nozzleArea` (0 = MIL-closed … 1 = full-AB open): rotation `gain × t`, or `scale` [at 0, at 1].
Entries sharing nodes nest in file order (earlier entry = outer rotation); all hinges are in the unrotated model frame.
