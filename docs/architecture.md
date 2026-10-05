# Architecture

```
 keyboard/mouse ─► input/ ─► control/ (AimState + Instructor | mouse joystick) ─► PilotCommand
                                                                                     │
 ┌────────────────────── src/sim (pure TS, float64, no DOM/three) ───────────────────▼─────────────┐
 │ FCS (per-aircraft data) ─► actuators (position + rate limits) ─► surface/TVC/LEF/flap/brake pos   │
 │   ▲ sensors α β Nz p q r M q̄                                    │                                │
 │ Aircraft.observe() ◄── RigidBody6DOF (RK4) ◄── ΣF, ΣM = aero(tables) + thrust + gear + gravity    │
 │ ISA atmosphere · MassModel (fuel → mass/CG/inertia) · World (terrain height) · Simulation 240 Hz  │
 └──────────────────────────────────────────────────────────────────────────────────────────────────┘
                     │ read-only snapshots (interpolated between the last two steps)
 src/render (three.js, Y-up, floating origin) + src/ui (HUD, debug panel)
```

## Hard rules
* **Only force/moment integration moves the aircraft.** `RigidBody6DOF` keeps position, velocity, attitude and
  angular rate in `#private` fields. The only mutators are `step(dt)` (RK4 integration of ΣF/ΣM) and
  `spawn(ic)` (initial conditions for spawn/respawn/trim). The FCS and the instructor output stick/effector
  *commands*; the camera only reads.
* **Headless physics.** ESLint forbids `three`, DOM globals and render/ui/input imports in `src/sim`,
  `src/world` and `src/control`. All physics and control acceptance tests run in Node (Vitest).
* **Data-driven aircraft.** No aircraft numbers in code; `data/aircraft/*.json` are auto-discovered.

## Frames and units
* World: flat-earth NED (north, east, down), float64, origin at the runway threshold. Gravity
  g0·(R/(R+h))² with the matching potential (used by the energy test).
* Body: FRD (x forward, y right, z down); attitude quaternion body→NED.
* Rendering: three = (east, −down, −north). Body-aligned objects use `Q_nt ⊗ q_nb`. Model axes → body axes via
  the data file (`model.transform.axes`, e.g. FlightGear AC3D `["-x","-z","-y"]`).
* SI + radians internally; data files store angles in degrees (`_deg`), converted at load. English-unit source
  data is converted only inside the import tools.

## Simulation loop
* Fixed step 240 Hz (configurable), RK4; effector positions and engine thrust are zero-order held across a step.
  The renderer interpolates position (lerp) and attitude (slerp) between the last two physics states.
* Per step: FCS (on observables from the previous step) → actuators → engines → RK4 → fuel burn → observables
  (+ crash check against the terrain function).

## Aerodynamics
Coefficient build-up `C = Σ scale · table(args) · Π multipliers` (see `docs/data-format.md`), body-axis and
wind-axis terms mixed freely, moments about the aero reference point transferred to the current CG with r×F.
Outside the tabulated α/β range the coefficients blend smoothly to a ±180° flat-plate model whose centre of
pressure moves aft monotonically with the flow incidence η (angle between the relative wind and the body x axis):
quarter-chord-like at η = 0, planform centroid at 90°, mirrored toward the reversed-flow aerodynamic centre at 180°
— the reversed-flow instability that turns a tumbling airframe back to forward flight. Damping terms use hat rates
with a 1 m/s speed floor (dimensional damping stays finite at low speed).

## Estimated aircraft (Su-27, F-22A, F-35A, Su-57, J-20)
`data/specs/<id>.json` (geometry + planform, static margin, masses and gyration radii, engine ratings, effectors,
FCS, gear, targets) → `tools/build-aircraft.ts` → `data/aircraft/<id>.json` (the runtime never sees the spec).
* Aerodynamics — `tools/aero/`: a component strip model on the planform (Helmbold/DATCOM lift slope with
  compressibility, Polhamus vortex lift, Raymer leading-edge suction, separated-flow normal force, all-moving and
  flapped controls with surface stall, DATCOM downwash/sidewash, fuselage Munk couple and Allen–Perkins crossflow
  evaluated per body segment with its local velocity V + ω×r) plus a Raymer zero-lift drag build-up and
  Sears–Haack wave drag. The same model produces static tables, control increments, rate derivatives and the
  flat-plate parameters. Generic coefficients (damping multipliers on the lifting surfaces, separated-flow
  constants, crossflow coefficient) are fitted once on the F-16 geometry against NASA TP-1538
  (`tools/aero-backtest.ts` → `docs/reports/aero-backtest.md`) and applied identically to every aircraft.
* Reference CG from the spec's static margin and the estimated neutral point; inertia from non-dimensional radii
  of gyration; engines = the F100 TP-1538 deck shape scaled to the ratings, Mattingly lapse above M 1.
* `tools/calibrate.ts`: bounded Nelder–Mead over five physical knobs (zero-lift/wave drag scale, installed thrust,
  throttle ratio, LE suction) against the level-A performance targets, regularized toward the priors.

## Landing gear
Each unit is a spring–damper strut along body +z (stroke limit with a stiff bump stop, damping ramped in over the
first 2 cm of compression) plus a tyre with regularized Coulomb friction (rolling/braking along the wheel,
lateral slip saturating at 0.1 rad, friction circle). Gear forces are evaluated inside the RK4 force function
(only with the gear down and near the ground), so ground contact is integrated like every other force. Brakes
(B, per side), nose-wheel steering (authority fades with ground speed), weight-on-wheels interlock on retraction,
crash rules (sink rate at touchdown, strut overtravel, belly or water contact). `trimGround` finds the static
equilibrium on the wheels (Newton on height and pitch) for runway spawns.

## Flight control (generic FBW, all parameters in data)
* Inner loop: **nonlinear dynamic inversion**. ω̇_des = K(ω_cmd − ω); M_req = Iω̇_des + ω×(Iω+h). The 3×3 control
  effectiveness B of the virtual roll/pitch/yaw channels is computed by finite differences of the same
  aero + thrust (+ gear while on the wheels) model at the current state. The solve works in angular-acceleration
  units (I⁻¹B, I⁻¹e) with Tikhonov damping relative to B plus an absolute effectiveness floor (≈0.1 °/s² per
  degree), so a channel without useful effect (surfaces in fully separated flow) holds still instead of being
  driven stop-to-stop. Saturated channels are clamped and the free channels re-solved on their own axes
  (redistribution); every channel is slew-limited to what its actuators can follow (rate limiting counts as
  saturation). A pitch channel driven against a stop that no longer moves the static pitch moment toward the
  requirement (a canard stalled at full deflection, airframe at large negative α), while the other stop does, slews
  to the other stop — the local linearisation alone kept it at the useless one. The allocation table maps channels to physical effectors (differential stabilators, flaperons,
  all-moving tails, canards, LEVCONs, 2-D/3-D TVC).
* Pitch: g command; neutral stick = n = g_local·cosγ — the path held wings level, no bank compensation (as the
  F-16's 1 g at neutral stick: banked, the jet descends unless pulled; the Mouse-Aim instructor keeps its own
  path-hold base, cosγ/cosφ with the compensation capped at 60°);
  PI Nz loop whose gains are scheduled from the current lift slope (critically damped, ωn = wnz, the bandwidth
  limited by the net pitch authority so that a full-stick α swing of ~0.5 rad stays within it — with rate-limited
  canards or thrust vectoring at low q̄ a higher bandwidth sustained a ±2–3 g limit cycle after a stick doublet); Nz fed back at the instantaneous centre of rotation of the pitch-control
  force (removes the non-minimum-phase tail-force response); stick prefilter; predictive G limiter. A large Nz error
  is a large α change (target α from the lift slope, clamped to the α limits): its pitch rate is bounded by the same
  authority- and slew-aware square-root law as the α limiter, so the rotation is stopped in time — with the linear
  loop alone, releasing a 4 g pull at 8–11 km drove the rate-limited stabilator to the stop, reversed it too late and
  left a sustained −2…+2.7 g oscillation (F-16; Su-57, F-22, J-20 similar). A pull through a switched-off α limiter
  (Cobra) is exempt.
* α limiter: an α loop on the flight-path rotation rate (q − α̇) with a square-root approach law sized by the
  NET pitch acceleration available against the airframe's own moment (evaluated now and at the limit) and by the
  time the pitch channel needs to slew to the opposite stop; plus authority ceilings recomputed at 20 Hz — the α
  where full nose-up control can still hold the nose, and where full nose-down control still recovers with a
  margin of ΔCm 0.02 — so unstable airframes are never commanded past their point of no return. F-16-style
  g-dependent α limit by inverting the data's g-reduction schedule. Types with a Mouse-Aim α cap below their α limit
  (F-22, F-35, Su-57, J-20) get the α above the cap with the aft half of the stick only, so a released stick brings
  the nose down (a neutral stick's ~1 g over the top of a loop at 45 m/s otherwise needed, and held, the full limit).
  Sideslip the lateral controls cannot hold (|β − β_cmd| beyond `betaMax`, half of it from 25° to 40° α) lowers the α limit by twice the
  excess — directional stability and rudder power return as α falls.
* Departure protection in roll: the stability-axis roll command fades out between 0.6 and 1.4 × `betaMax` of
  unwanted sideslip (with the rudder at its stop against adverse yaw, β built to 20–50° and the rolling kinematics,
  α̇ = q − p·β, drove α negative: −2.9 g with the stick full aft), and is held to the rate whose inertia coupling,
  (Izz − Ixx)/Iyy · p²·sin α cos α, the full nose-down channel can balance at this α (static moment + 20 % for the
  pitch damping it omits) — a Su-27 rolling at the α limit otherwise overran it by 15–20°. Measurements in
  `docs/reports/handling.md`.
* α limiter switched off (L, aircraft with `alphaLimiterSwitchable`): the aft half of the pilot's stick "pulls
  through" — the α limit opens toward the limiter-off value (Cobra); centred or forward stick restores the normal
  limit, so releasing the stick recovers the aircraft. Where q̄ can reach the G limit, the α at which it would be
  reached joins the α limit (the authority-aware approach then also governs the G onset). Instructor-generated
  stick never pulls through. `postStallEntrySpeed()` is the speed below which the pull-through is fully open
  (q̄ can no longer make the G limit with the broadside normal force): the HUD's Cobra entry speed, and its hint to
  press L after a full aft pull held against the α or G limit in a switchable aircraft. Centred, the stick asks for
  1 g again: after a long pull the jet is slow and that holds the normal α limit, so jets whose normal limit is high
  (F-22 60°, F-35 50°) stay nose-high until the pilot pushes. `alphaLimiterSwitchGameOnly` marks the switch as a
  game feature (F-16, F-35: the real FCS has none); it only changes the menu label.
* Roll: stability-axis roll-rate command, p_max scheduled with q̄ and α. Yaw: β command + turn coordination +
  yaw damping, pedal authority fades with α. Scheduled effectors (LEF, LEVCON, …) come from data.
* On the wheels a ground law takes over (weight filtered 0.1 s / 1 s): feed-forward pitch-rate command with the
  integrator frozen, roll attenuated, pedal = yaw-rate command, gear-down G limit, and a blend to the direct stick
  link below 15–40 m/s.
* Bandwidth separation: actuators ~20 rad/s → NDI 4–8 rad/s → Nz/β loops ~2 rad/s → instructor ~1.3 rad/s (pitch gain
  1.3 with a 0.55 s path-rate lead; it was 0.9, and a 10° correction took up to 3 s to settle).

## STOVL (F-35B)
`sim/propulsion/LiftSystem.ts` (data `propulsion.stovl`): converted, the engine drives a lift fan, the main nozzle
swivels down about its pivot and two roll posts fire; their thrusts enter the force/moment sum like any other thrust,
so the FCS's plant model — and with it the NDI's finite-difference control effectiveness — includes them. Pitch,
roll and yaw in the hover come from virtual effectors (fan↔main thrust split, roll-post split, nozzle yaw) allocated
to the channels like surfaces: at zero airspeed the surfaces' columns vanish and the allocation flies on the lift
system alone, through the transition the two blend by themselves. The hover law (`fcs.stovl`, in `Fcs.update`) is a
translational-rate command: stick = ground velocity by tilting the jet (nozzle aft for the rest of a forward
acceleration, down to brake), pedals = yaw rate with heading hold, climb input = vertical speed by the engine power
(the FCS owns the power then: `status.autoPower`, weighted by `status.autoPowerW`, blends into the engine command in
`Aircraft.step`). Below 80 m/s converted the hover law flies (leaving it above 85 m/s), so letting go of the stick
slows the jet into a hover from the whole semi-jet-borne range; above, the conventional law flies with the main
nozzle on its airspeed schedule. Measured descent limits keep a vertical landing at ≈0.5 m/s at touchdown.
The FCS publishes the hover mode itself (`status.hoverMode`, the hysteresis state — `status.hover` is the blend
weight that follows it over ~1 s): the app switches the meaning of the stick on it, and in hover mode the
conventional law's share of the blend is fed a centred stick (the pilot's stick is a velocity command); blending out,
the hover law holds its last tilt and nozzle angle (the conventional stick is a load-factor command, not a velocity).
Vertical: climb input → vertical speed (up to `vsMax_ms`; down, the sink that 60 % of the thrust margin stops in
`stopDist_m` or a quarter of the height), a climb stopped by a firm thrust reduction and a descent started by a gentle
one (a deep cut would spool back too slowly to stop the sink), the integrator active only near the commanded speed.
In the app K requests the conversion (refused while slow and airborne: the fan would stop), R/F become the climb
input while the lever follows the power the law flies, and at the hand-over to Mouse Aim the aim is set ahead in a
climb-out attitude (8° above the horizon) with a held pitch key ignored until released.

## Mouse Aim instructor
World-space aim direction (FPS-style yaw/pitch, unbounded pitch for loops). The camera lags the aim (τ ≈ 0.18 s),
so the aim circle moves away from the centre on a flick and recentres. Two regimes, blended by a filtered weight:
* large errors — roll the turn into the lift plane (measured from a pointer = velocity vector offset by
  low-passed α/β), pull for the part already in it (square-root law with lead); the lift-plane roll fades out
  below ~5° off (the plane of a vanishing offset is noise). The plane is that of the turn toward the aim plus the
  share of 1 g the lift carries, the turn direction from the path's heading/elevation errors (the great circle near
  the vertical): a turn held toward a level aim stays level (rolling the lift straight at the target let it spiral
  down 700–900 m in 25 s) and a target behind is a level reversal on its side (the great-circle direction to a target
  near 180° follows tiny attitude deviations, and climbed into an oblique loop that bled the gen-5 jets to their α
  cap); turns toward targets well below the path keep the plain lift plane;
* small errors — a coordinated flight director on the flight path (heading rate → bank, elevation rate → Nz,
  aim offset by the 1-g α), bank capped by the available load factor; tiny lateral residuals by pedal. The aim's own
  heading/elevation rate (mouse motion, filtered 0.15 s) is fed forward — not while the mixer carries the aim with
  the jet, where it would chase the nose with itself. The bank for a small heading error is capped (6° + 5·e: rolling
  moves the nose by α·Δφ and a big bank for a small error limit-cycled at low q̄), but from ~130 to 230 m/s the cap
  opens to the bank whose level turn gives the k·e heading rate (k 0.6 → 1.0/s) plus the aim's own turn rate: at
  M0.9 the 6° + 5·e cap made a 5° step take 5 s and the nose trail an aim moving at 5°/s by 8° (now ~2.8 s and 1–2°);
* push cone — a target mostly below the nose (within ±30° of straight below in the lift plane) and less than ~35°
  off is flown to by the flight director with negative g (down to −1.5 g) instead of rolling inverted and pulling;
  entered only from the fine regime, so a lift-plane manoeuvre is not interrupted when the nose passes the target;
* target behind the pull and less than ~35° off (the nose has swung past it — at low speed the flight path lags the
  nose by the excess α and is still turning toward the target): no lift-plane roll toward it below 15° (fading in up
  to 35°), the pull eases (below the bank's level-turn g if need be), and the flight-path error no longer holds the
  lift-plane regime, so the fine regime finishes the turn on the path. Before, a slow climbing 90° turn kept the
  banked pull going past the target and then rolled the lift plane round toward a target a few degrees away — the
  jet departed;
* past the planning α limit (a post-stall manoeuvre flown with the held pitch keys, a Cobra) the roll demand fades
  to zero and the pointer is the nose itself: the FCS brings the nose down by itself, and the filtered pointer would
  trail α's fast recovery by tens of degrees — the target looked far "below" and the instructor rolled the jet over.
  The aim's frame is righted (`AimState.uprightIfLevel`) when the nose passed the vertical and came back on the same
  side with the jet upright and on the aim (within 30°), and the chase camera turns its up vector round the view axis
  (a lerp toward the opposite vector never moves), so the view is not left upside down after a Cobra;
* loops — the mouse pulling the aim through the vertical: the aim goes over the top ahead of a nose still climbing
  upright, so the righting above waits for the nose (it used to right the frame there: the mouse's "up" turned round,
  the aim bounced back toward the vertical and the instructor rolled the jet at 120–190°/s to chase it). While the aim's
  frame is over the top, and on the way down until the jet is upright again, the mixer flags a loop
  (`Instructor.aimOverTop`): the turn follows the great circle through the vertical — an aim behind and above, or
  behind by heading on the back of the loop, is "keep pulling over", not a level reversal on the jet's side;
* an aim (nearly) straight behind — from the pointer, the nose or the flight path, beyond 135–165° — lies in every lift
  plane once the geometry is steep: the jet pulls on in the plane it is in and rolls once the nose has come round.
  Falling nose-down out of a tail slide with the aim still straight up, the roll command used to flip with the noise
  and the jet corkscrewed down at 110–160°/s.
A (re)started instructor starts in the regime of the current error (it used to start in the lift-plane regime and
roll at full rate toward a sub-degree offset after every spawn). Keyboard and mouse work
together (`control/MouseAimMixer.ts`): the mouse always moves the aim; a held flight key takes over its own stick
axis and the instructor keeps flying the others. While pitch or yaw keys are held the aim is carried along with the
nose's swing (keeping the offset the mouse set), so the instructor never fights them; when the pitch keys are released
the aim moves to where the jet settles (its flight path raised by the 1-g angle of attack, plus the turn the path
still makes while the g unloads) and rides with that point until the g has unloaded, the instructor restarting there
from the keys' stick. With roll keys the aim stays put and the instructor rolls back toward it once they are released.
Released axes continue from the stick the keys left, and a newly held key ramps from the stick already applied (it
used to ramp from centre: pressing S in a hard turn first unloaded the jet by ~1 g).
Desired Nz / roll rate / β go through the FCS's inverse stick maps; predicted α and G are kept inside limits — the G
limit the FCS enforces now (`Fcs.nzMaxNow`: 4 g with the gear down, narrowed by battle damage), not the clean airframe's,
so a gear-down turn is banked for the lift it will get. The
instructor plans against the FCS's active α limit, optionally capped per aircraft (`mouseAimAlphaMax_deg`, post-stall
flight is left to Full Real); roll acceleration and lead come from the FCS's measured roll authority, and the
roll-rate demand fades near the α limit. On the ground it keeps the wings level and steers the nose wheel toward
the aim heading.

## Rendering
WebGL2, reversed-Z depth (log depth fallback), ACES tone mapping, floating origin (camera = origin each frame).
Sky: single-scattering (Rayleigh, Mie, ozone) sky-view LUT re-rendered per frame; terrain/ocean/runway use the
LUT for aerial perspective and reflections; surface lighting in the same radiometric units (E_sun/π + sky
radiance). Terrain: chunked quadtree LOD on an infinite grid, chunk meshes built in a worker pool from the
shared height function, skirts, visual earth-curvature drop d²/2R in the vertex shader (physics stays flat).
Ocean: camera-centred polar grid; a wind sea of 12 wave trains (spread about the wind, irregular wavelengths,
random phases) whose trains fade out as the pixel footprint approaches their wavelength, the faded slope variance
moving into a Beckmann roughness for the sun glint; Fresnel sky reflection over a dark deep-water colour.
Aircraft: GLB (converted FlightGear models, and the F-22A and J-20 converted from CC BY Sketchfab models by
`tools/sketchfab/f22-nlm.py` / `j20-miopass.py` in Blender; node map + hinge pivots inserted at load, struts riding up
with the physics compression; the F-22's hinges are the fixed axes of its source animation's part motions, its main
bay doors are cut from the belly skin along the drawn outline) or, when a GLB is missing, a procedural model (`ProceduralAircraft.ts`). Where a model draws
a lifting surface elsewhere than the estimated aero planform (`model.drawnSurfaces`, `procedural.surfaceOffsets_m`),
vapour sheets and wingtip vortices follow the drawn surface. With a `procedural` description in the data
file the procedural builder lofts the fuselage, pods and canopy through cross-sections with sharp chines (`loft.ts`: PCHIP along x,
centripetal Catmull–Rom round the section, separate vertices per smooth patch), builds open duct intakes (lip,
converging dark duct) and serrated nozzle flaps, and paints panel lines in body coordinates; otherwise a
superellipse fuselage through the planform stations. Either way the lifting surfaces are NACA-00xx slabs with the
control surfaces split out on their hinge lines under the standard node names, and the gear retracts. The visual
root is the body frame at the data datum (state position − R·CG); stowed gear is hidden.
HUD (Canvas 2D): pitch ladder projected from world directions (bank and view follow from the projection; a direction
behind the camera is dropped in camera space — with the reversed depth buffer its projected depth falls inside [−1, 1]
and the symbol was drawn mirrored through the centre), speed
and altitude tapes with outboard value boxes, heading tape, G/AoA, throttle/fuel, flight-path marker, nose cross,
aim circle; key names in the menu and messages come from `config/controls.json`. The flight-path marker is held
between the tapes (crossed out there), the tapes end at zero. M opens the start menu over the paused flight
(`App.toggleMenu`); `App.start` builds a new aircraft completely before swapping it in. The amber coaching line (STOVL
phases, post-stall manoeuvres) is shown briefly (`ui/CoachLine.ts`): 6 s, then a 1 s fade; a message read in the
last minute stays hidden when it comes back, the key it is about (K, L) shows it again.

## Combat (Phase 5, see `docs/plan-combat.md`)
* `Sensors` owns SRC/PD/TWS/ACM/vertical/HMD search, STT acquisition dwell, sweep geometry and finite track memory.
  `Track` stores observed position, velocity, source times, quality and state. Its separate radar observation feeds
  `guidanceSupport`: visual/IRST updates cannot refresh a radar missile's data. STT maintains a dedicated track
  independently of search range/capacity and stops background scanning. TWS has a per-aircraft datalink channel
  budget. A timed-out ARH link releases its channel; its onboard seeker can still independently observe a target.
* `control/LookCue` supplies a renderer-free pilot view direction shared by both playable cameras. HMD is a cue:
  the seeker still needs range, gimbal, slew, visibility and dwell. Internal IR seekers need an open bay; fly-by
  cannot supply a helmet cue. HUD consumers read cached weapon solutions and observed tracks.
* `Guns` owns finite-ammunition firing and pooled point projectiles. Rounds inherit aircraft velocity, integrate
  game drag/gravity and sweep moving part boxes. Hit events are rate-limited while damage is applied per round.
  Cannon ammunition contributes to mass through `Stores`. The lead cue takes the sensors' 10 Hz samples of a fresh
  nearby track (and the target's acceleration from their change) and is extrapolated every step: from the muzzle,
  at the shells' drag-slowed time of flight, through the target's turn, above the gravity drop. Rendering uses
  one tracer buffer, muzzle sprites and a tether buffer; pools release old aircraft references on encounter reset.
* `Defense` owns jammer duty/cooldown, observable approach warnings, towed decoys and opt-in automatic dispensing.
  MAWS uses range, coverage, terrain, closing motion and motor visibility; launches by the aircraft's own side are not
  reported (they are known from radio calls and the datalink). Countermeasure type and single/burst/
  periodic programs are separate controls. `data/combat/aircraft.json` contains estimated game equipment profiles;
  both aircraft generation paths apply them through `tools/combat-data.ts`. ECM pods occupy compatible stations.
* `Scenario` owns seeded scenario definitions and running/complete/failed objectives. The menu validates an entire
  fit before applying it; respawn restores the chosen fit and scenario. Snapshots include sensor, defense, gun,
  shell, equipment and scenario state, with no render objects.
* `sim/combat/Weapons` owns selection, seeker preparation, acquisition dwell and queued bay release for player
  and AI. The seeker slews at a bounded rate. Changing target/type, losing support or closing a queued bay cancels
  acquisition/release. A stable lock is necessary; the launch zone is advisory rather than a hard firing gate.
  The first Space on an inactive seeker only prepares it. Only the later explicit launch spends a store.
* `sim/combat/LaunchZone`: Rmax (target holding course) and Rne (target turning away at 6 g and running in
  afterburner) from a straight-line fly-out of the round's own motor phases and drag law at the mean altitude
  (lofted rounds a little higher), cached per missile/altitude/launch speed; the chase against the target's motion is
  closed form (~2 µs). Margins of 0.92/0.90 put it at or inside full fly-outs (AIM-120, PL-15, R-27ER, 3 and 8 km,
  head-on and tail). Off-boresight launches scale it down. The HUD shows `RNE · RMAX`; bots fire inside a skill-set
  fraction of the zone.
* `sim/combat/Missile` integrates a point projectile in NED. Each round has its own finite motor impulse,
  atmospheric drag, transonic penalty, steering lag, turn-energy loss and sensor profile in
  `data/combat/missiles.json`. There is no target-speed controller. This is a game flight model, not the originally
  proposed six-axis fin/autopilot model. Existing real-world reference PN/aero figures are not used as a guidance
  controller. Turn authority is the profile's turn rate, reduced at low airspeed for fins; rounds with thrust
  vectoring in the catalogue (`aero.tvc_deg`) keep the full rate off the rail while the motor burns. The
  WeaponControl seeker, before launch, follows its cue (helmet line, designated track or boresight) until it acquires.
  Guidance aims at the predicted intercept — target position + velocity·t + ½·acceleration·t², t the time to go at
  the closing speed — with the acceleration estimated from successive seeker looks at the same object (low-passed over
  0.25 s, at most 12 g). Without it a sustained max-g turn kept every round 10–15 m behind, outside the fuze; a
  reversal or a break in the last ~2 s still beats the prediction.
  Sensor FOV, gimbal rate, target signature, terrain and look-down clutter constrain observations.
  ARH needs radar updates until autonomous acquisition; SARH needs continuous launcher support. Without an
  observation (a datalink lost, a notch, a decoy gone) the missile flies on toward the estimate run forward — an
  inertial midcourse — and its seeker searches there, so a target that flew on is found again (it used to stop
  steering after `memory_s`, freeze its seeker and fly straight).
* `Countermeasures` creates bounded, finite-life flare/chaff/towed entities with limited inventories. A seeker has to
  observe a sufficiently strong competing signal for a dwell time before it follows a decoy. Flares compete with
  aspect/engine/fire heat, including afterburner; chaff competes with radar acquisition. Decoys confer no immunity.
  An IR seeker's margin is `1 + irRejection·rejection·min(1, separation/discrimination_ms)`, the separation by motion,
  so a flare that has slowed away from the target is easier to reject. A radar seeker separates chaff by Doppler: the
  margin is `radarRejection_dB·rejection·min(1, Δv_radial/radarDiscrimination_ms)` dB (45 dB × 0.54 = 24 dB for the
  AIM-120C at 60 m/s of radial-speed difference), so chaff works on a target holding the beam — the cloud, slowing to
  the air mass across the line of sight, stays in the target's Doppler cell — and hardly on one flying along the line
  of sight, unless the target is stealthy (the cloud's ~100 m² against a J-20's ~0.5 m² abeam is 23 dB). Each cloud
  gets its own repeatable factor on the margin, log-uniform within ±`chaffSpread_log10`/2 decades, so a cloud near the
  balance takes some rounds and not others; a radar seeker taken by chaff goes back to the target once it can tell
  them apart again. The bots hold the beam with a repeatable per-missile error by skill (`ai.skill.beamError_deg`:
  30° / 18° / 9°). Against a jet without a missile warner (F-16, Su-27) the first warning is the seeker going active a
  few seconds out — too late to reach the beam — while the fifth-generation jets see the launch and notch. Before,
  with 30 dB at 100 m/s, chaff took every seeker off any fighter under ~10 m² at any aspect: a radar missile at a
  defending F-16 or Su-57 missed every time, 15 to 55 km (`config/combat.json` countermeasures). The dwell runs on while any decoy qualifies (it used to restart whenever
  the best one changed, so the two flares of a pair, or a stream, often never completed it). Infrared seekers come in
  two kinds (`imaging` in the profile): a non-imaging one (the original R-73: a cooled single-band seeker without
  dedicated IRCCM, ±45°) tracks the brightness centroid of its field of view, so a flare that wins the dwell takes it, and it goes back to a target still in view only once the flare
  has burned down below it; an imaging one (AIM-9X Block II and PL-10 focal-plane arrays, the R-74M2's Karfagen-760)
  never follows a flare — while a fresh flare inside its 2°
  track gate around the target's image outshines the target by the margin it coasts on the predicted track, and
  takes the target up again once they separate. Flares alone therefore do not beat it against a jet flying on; a
  hard turn during the coast can leave its view empty. For every missile, IR and radar, profile `rejection` is
  0.9 × the catalogue's `seeker.ccm` and the gimbal is the catalogue's (a test holds them to it); the IR profiles' wider
  fields of view (5–7° against the catalogue's 3–4°) allow for the seekers' 20 Hz update. IR missiles are silent to RWR. Active radar seekers warn a suitable
  receiver, and so does a semi-active round while its launcher holds STT on the receiver; MAWS and visual contacts
  also give a rough range and closing speed, the RWR a bearing only. Visual AI awareness is limited by range, line
  of sight, viewing direction and motor visibility; a bot pilot's eyes cover all round but a 30° cone aft for
  aircraft and 120° either side of the nose for missiles (the player's follow the view).
* `Battlespace` steps aircraft, sensors, acquisition/launch queues, defense, decoys, missiles and shells. Swept local-space part boxes
  include target motion and fuze arming time; a contact fuze fires on entering a part box, the proximity fuze at the
  closest approach within the catalogue `fuze.proximity_m` of one (firing on entering that radius burst every round
  at it, where the blast dose is a fraction); terrain intercepts the flight segment. Blast falloff is evaluated
  separately at each module. Friendlies use the same collision/damage rules. The bounded event stream distinguishes
  hits, critical damage, severe damage and destruction. A subsequent crash/fire can award the last damaging attacker
  one kill. A bot's pilot ejects 1.5 s into severe damage (a wing or stabilizer gone, every engine or the controls
  dead): the jet is out of the fight (`alive` false), the kill is credited, and it flies on idle and uncontrolled
  until it hits the ground (a crippled jet used to fly on for a minute or more uncredited). The player is never
  ejected. Mid-air collisions sweep each part box of one jet against the other's and wreck both (one event: the wrecks
  fly on through each other). Friendly fire never adds a kill, and a friendly's hit does not take the credit from a
  hostile's recent one.
* `sim/combat/Damage` holds spatial modules, not a whole-aircraft health pool. Different engines and control
  surfaces lose effectiveness independently, and damaged controls, wings and stabilizers narrow the roll-rate and
  g envelope the FCS delivers (its spare authority used to trim the loss away). Damaged wings reduce lift and add
  roll imbalance; skin adds drag;
  leaks/fires consume fuel. Fires progress in simulation time and finite extinguishers suppress them without
  repairing parts. One lost engine or wing need not prevent continued flight. Cockpit/central-fuselage destruction,
  both wings lost, or a crash end the aircraft. Respawn resets modules, fire and consumables.
* `DamageVisual` applies body-space wing cuts to the visible and shadow materials, including fused GLB meshes;
  detached stabilizer nodes are hidden. Wing stores disappear through the same authoritative stores/mass path.
  `CombatEffects` renders interpolated missiles, decoys, localized engine/fuel fire and smoke, brief blast flashes,
  and falling debris. Simulation time freezes all combat effects during pause. Respawn clears their owned resources.
* `App`, `Hud` and `AudioEngine` connect the configurable combat actions (see `docs/combat-guide.md`); display the seeker
  acquisition ring, advisory range, inventories and a coloured module silhouette; and distinguish hit severity and
  radar threats. In-flight IR seeker state is not telemetered back to the player as an omniscient status readout.
* `sim/combat/Battlespace`: every aircraft in one world, stepped in lockstep at the physics rate in id order (the
  Simulation steps the player's aircraft, then the battlespace the rest), each with a team and a controller that
  produces its `PilotCommand`; serialisable snapshots for a later network layer.
* `control/AiPilot`: bots fly with the same Mouse-Aim instructor and FCS as the player — patrol (an orbit at their
  altitude and cruise speed) or chase (nearest hostile: lead pursuit, closing fast from afar, matching speed and
  easing to lag pursuit when close and overtaking), never aiming below a climb that clears the terrain under the next
  6 s of flight path and 2 km ahead by 300 m. Throttle by a PI loop on airspeed, afterburner only far below it.
  Combat bots remember where their opponent was last seen for 25 s and turn back toward it after a merge (they used
  to resume their patrol orbit); the gun stays cold on head-on passes (closure above ~300 m/s). Missile defence has
  two phases for the most urgent reported missile: with time in hand it turns the threat onto the beam and descends
  (chaff now and then against a radar seeker), and at ~2.4 s to go it breaks hard across the missile's path with a
  countermeasure pair every dispenser cycle (afterburner only against radar). Time to go comes from range for a MAWS
  or visual contact, from the warning's age for an RWR one. Being locked alone no longer sends it defensive. Skill
  (`config/combat.json` `ai.skill`: rookie/regular/ace) sets reaction time, a repeatable per-missile break-timing
  error, shot pacing, how deep into the launch zone it waits, gun discipline and chaff rate. Traffic within 150 m of
  its path in the next 4 s overrides attack and defence (it turns away, vertically when head-on). A bot with no missiles
  or rounds left disengages, and keeps running from the last sighting once the opponent is out of view (it used to turn
  back toward it, see it, and disengage again). A lock request on a contact that is gone is dropped (left pending, it
  blocked every later lock).
* `sim/stores/Stores`: what an aircraft carries (weapons on stations, bay doors moving at their own rate, gun
  rounds); store masses in the mass model, external-store and open-bay drag applied where they are (the asymmetric
  launch of a wingtip missile rolls the jet until the FCS trims it). Missiles are drawn procedurally from their data
  (`render/weapons/MissileMesh`); internal ones only while their bay is open.
* Signatures and sensors (`sim/combat/signature`, `Sensors`): radar cross-section interpolated in log space between
  six aspects (+ stores and open bays), IR intensity from engine power (idle … military … afterburner) and each engine's
  health (a twin with one engine destroyed shows half its plume) brightest from behind; a running engine is a source even at idle, where its net thrust is negative at speed. Each aircraft's radar sees a target out to R_ref·(σ/σ_ref)^¼ inside its search volume, loses it looking down
  when the target's ground-relative radial speed is under the clutter notch, holds a limited number of tracks and one
  lock; IRST range ∝ √I; eyes 6 km; terrain masks the line of sight. RWRs hear a radar painting them out to their
  emission range scaled by sensitivity (searching LPI radars: reduced range), with terrain masking. 10 Hz. The HUD boxes only
  what the player's sensors hold (lock: a diamond with range and closure), datalink tracks and teammates included,
  and rings incoming missiles round the screen centre by bearing; RWR tones (new emitter: three beeps, lock:
  warble). Brackets select contacts, ⌘F requests/releases a lock, O switches radar emission off. The player starts each
  flight with the radar in TWS and the helmet sight on where fitted (`config/combat.json` `player`).
* Radar scan (`Sensors.update`): the search scan is stabilised — bars referenced to the horizon, azimuth to the
  heading (`stabilised()`), so a bank or a climb does not tilt it; gimbal limits stay in body axes and the ACM modes
  stay boresighted. The scan centre (cue: `cueAz`, `elevation`) moves by hand (`slewCue`, ⌘W/A/S/D a step per key-down
  and auto-repeat — macOS sends no keyup under ⌘, so a ⌘ chord cannot be held) and the scan band, cue ± width, is
  clipped to the azimuth limit. With `follow` the cue slews (≤ 90°/s) onto the lock, else the bugged track; slewing by
  hand stops it, a new pick or recentring (Home) resumes it.
* Network datalink (`Sensors.updateDatalink`, avionics `datalink` in `data/combat/aircraft.json`: Link 16, IFDL,
  MADL, JIDS …; the Su-27S has none): every second, teammates fitted with one and within both sets' range report
  their own position and the hostiles their radar or IRST hold; hostiles this aircraft's own radar/IRST hold are
  left out (correlated). Awareness only — a datalink track gives no lock and no missile support.
* Tactical displays (`ui/TacticalDisplays.ts`, fed by `App.tacticalPicture` / `rwrPicture`): the fire-control
  radar page (mode, range, azimuth and bars; antenna azimuth and elevation carets with the scanned band; altitude
  coverage at half range; search bricks, track files with velocity vector and altitude, the bugged target ringed, the
  STT lock in a diamond, IRST triangles, datalink half-domes; a two-line target data block — track number, aspect,
  heading, Mach, closure, altitude, range; the launch zone Rmin–Rne–Rmax with the target's range caret; own missiles
  as crosses with time to active / to impact, from each missile's own target estimate, and datalink channels); the
  situation page (heading-up plan view on its own range: own and datalink tracks, teammates, own missiles with a line
  to their target, incoming missiles plotted or as bearing spokes, the radar's coverage) beside it when the screen
  is wide enough; the RWR (platform codes with the airborne hat, placed by lethality — search, track, missile
  guidance; lock circled, launch flashing, the most lethal in a diamond, new emitters flashing; active radar missiles
  as M at the centre, MAWS plumes as chevrons on the rim, jammer strobes; symbol separation; status lamps; a threat
  list with relative bearings).
* `app/BattleView`: the bots' models (each model file loaded and prepared once, cloned per aircraft with its own
  materials), effects and sound voices; HUD contacts (box and range on screen, an arrow on a circle off screen).
  Opponents are chosen in the menu (number, aircraft, geometry, seed and behavior) and start over with the player;
  up to three AI wingmen (team 0, the player's type, armed combat) fly in line abreast 2 km out.
  Combat AI prepares and acquires through the same sensor/bay interlocks, dispenses finite countermeasures and
  defends against detected threats. Its combat navigation uses its own observed tracks, never a global
  hostile-position query. Search/intercept/support/defend/disengage states share the player's equipment constraints.
  It cannot react to an unseen IR lock. Chase/patrol/straight training targets do not shoot.

## Sound
`src/audio`: procedural Web Audio, no recordings. `soundModel.ts` (pure, tested headless) turns the physics state
and where the camera is into numbers. Per engine: **jet mixing noise**, the roar — jet velocity from the momentum
thrust over the scheduled exit area, V_j ≈ √(T / (ρ_j·A)) (ρ_j 0.55 dry, 0.25 lit), a spectrum peaking at Strouhal 0.2
(f = 0.2·V_j / D_j: ~180 Hz at military power, ~200 Hz in afterburner for an F100-class engine), level ∝ V_j³·√A
(afterburner ~10 dB over military), narrow and low in the rear arc (pink between the peak and 4× it, ≈ 7 dB/octave
like Tam's large-scale similarity spectrum), broader to the side and front; **turbomachinery whine**, narrowband
noise at the fan blade-passing frequency (~4.5 kHz at 100 % for a 100 kN engine, scaling with spool and size) with a
faint tone in it, heard mostly ahead of the intake; afterburner rumble and crackle. Airflow noise from dynamic
pressure (a low-mid rush through the canopy, rushing air outside), the cockpit's air-conditioning hiss, buffet past
~60 % of the α limit, wheels rolling, gear hydraulics, events (touchdown thump and tyre chirp, gear lock, afterburner
light-off) and warning tones (stall, over-G, pull up). `AudioEngine.ts` builds the graph: each aircraft's voices →
cockpit muffling (engines below ~350 Hz, 7 dB down) → air absorption → a delay line driven by the retarded-time
propagation delay |r − vτ| = cτ (a fly-by hears the moving-source Doppler shift, f/(1 − v_r/c); the camera's velocity
is smoothed over 0.25 s, a per-frame difference made the chase view's own jet wobble ±40 cents) → stereo pan →
distance gain → compressor → limiter (−4 dBFS: nothing clips). Noise buffers are 8 s, started at different points per
voice. The context starts on a user gesture (Fly, a click) and is suspended while the page is hidden (no frames
would update the voices, and a warning tone would sound on); N mutes. Earlier versions synthesised the whine with
sawtooth/triangle oscillators and the roar from low-passed white noise: tones 15–30 dB above the noise and a hiss
centred at 1–4 kHz — the sound of a vacuum cleaner more than a jet.

## Clouds, land cover, cockpit (Phase 4)
* **Clouds** (`render/sky/Clouds.ts`): a fair-weather cumulus layer (base 1.7 km, up to 1.1 km thick, coverage
  adjustable in the debug panel) defined by two tileable fbm coverage textures made on the CPU at start-up (a
  warped 24 km field for cloud groups, a 1.5 km field for detail). Each cloud is a heightfield: flat base, domed
  top whose height follows the smooth coverage, broad turrets from the detail field. A camera-following slab box
  (front faces from outside, back faces from inside the layer) marches each view ray at half resolution into an
  offscreen target (linear, premultiplied); the slab in the scene composites it (bilinear upsampling, depth-tested
  against the scene, tone mapping on the way to the canvas). Steps of ≥ 12 m / 1.2 % of the distance, long strides
  through clear air sized by the coverage deficit, mip bias from the pixel footprint. The light leaving a cloud
  comes from its first few mean free paths (1/σ ≈ 36 m), so where a ray enters a cloud the surface is located within
  the last step by bisection and the skin behind it is marched in fine steps (≤ 6 m + 0.06 % of the distance) — with
  the coarse step alone each pixel's colour hinged on where its single sample landed (speckled edges, the jitter
  pattern on the bases). The march is accumulated over frames: each frame jitters the rays within the pixel
  (Halton 2,3) and the step phase (golden ratio), writes the transmittance-weighted cloud distance next to the colour
  (two render targets), and a resolve pass blends it with the previous result reprojected through that distance and
  the camera's motion (weight 0.9), the history clamped to the current 3×3 neighbourhood so moving edges and revealed
  sky leave no trail; a resize or a camera jump > 500 m restarts it. Lighting: sun through the cloud above
  the sample plus two probes along the sun ray (turrets shade each other), a two-lobe transmittance standing in for
  multiple scattering, forward/back Henyey–Greenstein phase, sky light from above, ground bounce from below; then
  the terrain's aerial perspective. The same coverage gives cloud shadows on terrain, runway and ocean
  (`CLOUD_SHADOW_GLSL`) and dims the aircraft's sun light under a cloud (`shadowAt`). The composite writes the depth
  of the cloud itself (the march's distance, nearest of the 2×2 texels, the slab face where this frame's sample
  missed), so terrain and sea occlude clouds where they really are — testing at the slab face let distant terrain
  cut clouds near the horizon. One distance per pixel: a mountain top inside a cloud is wholly in front of or
  behind it. The player's aircraft is kept in front of the cloud it flies in (the depth is never nearer than the
  aircraft), as a single mean distance would otherwise hide it completely in dense cloud.
* **Land cover** (terrain shader, `LANDCOVER_GLSL`): farmland on the plains (away from the coast, the airfield,
  slopes and high ground) on a rotated field grid per 2.6 km district — strips cut into fields with a crop colour
  each, within-field variation, crop rows near the camera, hedgerows or tracks between fields — wandering paved
  roads along district edges, and villages (buildings on a 24 m grid with sun-direction shadows, yard trees,
  streets) in some districts. Lines are antialiased against the pixel footprint; each pattern fades to its mean
  colour once it is a few pixels across.
* **Cockpit view** (`render/aircraft/CockpitShell.ts`, built for the player's aircraft only — a bot's would be ten
  display canvases nobody sees): a cockpit around `pilotEye_m`, its type details from the
  data file's `cockpit` block (side or centre stick, windscreen bow or none, panel colour — the turquoise of Soviet
  panels on the Su-27). An extruded glareshield hood shades a leaning instrument panel (grain, screws, engraved
  outlines); two MFDs show the live FCR and SA pages and a small scope the RWR (`TacticalDisplays.drawPage`, the
  pictures the HUD uses, redrawn at 12 Hz), with a data-entry display, standby attitude indicator and caution
  lights; HUD body, frame and two combiner glasses; side consoles with switch panels; throttle and stick that move
  with the pilot's commands; ejection seat; sills, the rear arch, the windscreen bow where the type has one; the
  canopy glazing as a multiplied filter (gold where the canopy is coated). The exterior model stays visible with
  front faces only, so the fuselage seen from inside drops out while wings, tails and effects remain; canopy
  glazing, pilot figures and partial interiors are hidden from the seat, and six clipping planes (a box in the body
  frame, intersection mode) cut the exterior model away inside the tub — interiors fused into an airframe mesh (the
  F-16's) cannot be hidden by name. The HUD clips its symbology above the
  glareshield in this view.
* **Pilot figure** (`render/aircraft/PilotFigure.ts`): models without a pilot of their own (all but the J-20) get
  one under the canopy for the outside views — helmet in the type's colour (`cockpit.helmet`: HGU-55/P grey, the
  F-35's dark Gen III HMD, white ZSh-7), smoked visor, oxygen mask and hose, torso in a harness, arms to the
  throttle and the stick, and a headrest and seat back where the model has no seat. Hidden from the seat, and gone
  once a bot's pilot ejects.

## Effects, shadows, image-based lighting (Phase 3)
* Effects (`src/render/effects/`, visual only — nothing feeds back into the sim). Strength laws are pure functions
  in `laws.ts` (tested for their physical trends):
  * **Afterburner plume** per engine, parented at the nozzle exit and aligned with the actual (vectored) exhaust
    direction (`Aircraft.thrustDirection`). The fragment shader intersects the view ray with the plume's bounding
    cylinder and integrates (20 steps) a blue potential core, shock diamonds and a turbulent orange outer flame,
    so it reads correctly from any angle including straight up the axis. Diamond spacing ≈ 1.22·D·√(M_j² − 1)
    with M_j from the nozzle pressure ratio (static NPR × ram); the plume lengthens and widens as ambient pressure
    falls. Radiance is in the sky's units relative to E_TOA/π, tone-mapped, blended additively.
  * **Wing / LEX vapour** sheets over the planform's upper surfaces (strength from α, q̄, humidity, Mach),
    **transonic vapour cone** around the fuselage (M ≈ 0.88–1.03), **wingtip vortex trails** (Nz, q̄, humidity):
    trail points are kept in world NED (float64) and the camera-facing ribbon is rebuilt relative to the
    floating origin every frame. Condensation needs humidity: sea-level relative humidity (debug panel) falling
    with altitude. Droplets are lit with the sky's sun (Henyey–Greenstein forward lobe) and ambient terms.
  * **Navigation lights** (`NavLights.ts`): red left, green right (at the drawn wingtips, just outboard and above
    them), white at the tail (`effects.tailLight_m`, else behind the nozzles), each only in its own sector (red/green
    ahead to 110° aft on their side, white within 70° of astern). A light is a camera-facing additive glow quad whose
    luminance is its intensity (120 cd wingtips, 60 cd tail) spread over the quad, in the scene's radiometric units: it
    vanishes against daylight and shows at dusk and night; far away it is held at ~1.6 px (dimmed to the same
    intensity). On in free flight and training, off when hostiles are present (lights out). A `THREE.Sprite` failed
    the reversed-Z depth test, hence a quad turned with `lookAt`.
  * Effect shaders are compiled when an aircraft loads (no hitch the first time an effect appears).
* **Shadows**: the sun's shadow camera is a tight orthographic box re-centred on the aircraft every frame
  (≈ 1 cm texels); the aircraft is the only caster. Aircraft materials self-shadow; the terrain and runway
  ShaderMaterials receive through `shadowGlsl.ts` (`lights: true` + the r186 shadow chunks), multiplying only
  their direct sun term. three r186's PCF lookup adds the bias without regard to a reversed depth buffer, so the
  bias sign is flipped when reversed-Z is in use; and its frustum test only checks z ≤ 1, so with reversed-Z a
  point beyond the shadow camera's far plane (z < 0) counted as shadowed — a dark square on the ground under an
  aircraft above the shadow box. `shadowGlsl.ts` patches the chunk to 0 ≤ z ≤ 1.
* **Image-based lighting**: `SkyEnvironment` renders the sky LUT (sky above, sunlit ground albedo below, no sun
  disk) into a 64 px cube map and PMREM-filters it into `scene.environment`, refreshed on altitude/sun changes or
  every 3 s; it replaces the hemisphere fill light for the aircraft. Converted models get a PBR pass (painted
  skin near-dielectric semi-matte, exhaust hardware metal, glazing smooth glass).
* **Aircraft materials**: the converted FlightGear textures are near white on average, so `model.paint.albedoScale`
  brings each skin to the reflectance of its real paint (FS 595 greys for the US types), with the paint's roughness;
  the Sketchfab conversions bake that into their textures (`authoredPbr`; the F-22's paint made a matte dielectric). A shader hook on the paint adds panel-to-panel tone and
  roughness variation and faint streaks along the airflow (body x in model space), so large flat areas are not
  uniform. Glazing gets the type's tint (`model.canopy.tint`: gold ITO coatings on the F-16, F-22, F-35, Su-57)
  and a Fresnel opacity — transparent head on, a mirror at grazing angles. Physical transmission is switched off at load
  (the F-22 file's canopy has 0.35): one transmissive material makes three.js draw every opaque object again into a
  full-resolution mipmapped target each frame — an F-22 frame at 3440×1300 cost 24 ms instead of 13.5. `DamageVisual` clones materials and
  chains its own hook after these (a three.js `Material.clone` drops `onBeforeCompile`).
* **Exposure**: ACES with exposure 0.35 — an 18 % grey card in full sun maps near mid-grey, so light paint,
  grass and cloud tops keep their detail (0.5 washed them out).
* **Bloom** (Graphics → Bloom, off by default; `render/Bloom.ts`): the scene renders linear into a half-float
  target (4× MSAA when anti-aliasing is on), UnrealBloomPass's bright-pass and mip blur pick out radiance above 9
  (≈ 2× a sunlit white surface: afterburner cores, the sun, explosions, glints), and the output pass adds the
  half-resolution glow while tone mapping. Unreal's own last step — drawing the glow back over the scene target —
  re-rendered the full-resolution multisampled target and forced a second resolve (~1 ms at 3440×1300); it is
  skipped. The cockpit displays are drawn brighter under bloom (they are tone-mapped with the scene then).
* **Terrain detail**: four CC0 aerial textures (Poly Haven; grass, rock, sand, snow) modulate the procedural
  albedo near the camera as texture/mean (the 1×1 mip), weighted by the same biome mixes as the albedo, at two
  scales (one rotated) to break tiling, fading out by ~5 km. Texture coordinates use the origin reduced modulo
  each tile size in double precision on the CPU (no float32 jitter far from the world origin). (Phase 4: the tile
  is also sampled rotated 90° and shifted — an integer-period transform, seamless with the origin offset — and
  blended by world-space noise; fade 200 m → 1.5 km; forests get their own crown/stand pattern instead.)
* **Performance**: aircraft data files are separate chunks fetched in parallel at start-up (main bundle
  1.25 MB / 361 kB gzip); a dynamic-resolution fallback lowers the drawing-buffer scale (down to 0.6×) when frames
  stay above ~19 ms and restores it when they are back at the refresh rate; `app.benchmark(n)` measures full
  frames including GPU completion. A bot's model is compiled (`compileAsync`, its hidden effect meshes included) and
  its textures uploaded before it is added to the scene; the player's in `start()` — the first frames used to compile
  and upload inside one frame (0.1–2 s). The sky's prefiltered environment is re-rendered into the same target.
  GPU resources are freed with their owner (`render/dispose.ts`: everything under an aircraft's root except what is
  marked shared — the model file's geometry, the missile caches); a switch or an encounter restart used to leave
  50–90 geometries behind each time. In the physics, the terrain height is bounded (`Terrain.maxHeight`: line-of-sight
  and crash checks above it take no samples) and reused within 2 m for the force model in flight; ∂Nz/∂α and the
  per-effector damage scales are computed once per step (a 7-jet fight: 3.2 → 2.0 ms of physics per frame).
