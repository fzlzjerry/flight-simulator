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
* **One exception — another machine's aircraft (multiplayer).** `RigidBody6DOF.place(state, dt)` writes the state its
  owner sent and advances the body's clock (`obs.time`, the effects and the effector caches key on it). Such a body is
  never integrated here; `Aircraft.applyRemote` is its only caller. The headless rule covers `src/net` and `server/`
  too, and nothing in `src/sim` imports the network: the battle reaches it through hooks (`RemoteDriver`,
  `GhostDriver`, `ClaimSink`, `BattleObserver`).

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
  off is flown to by the flight director with negative g (down to −1.5 g, and to no less than α −2° by the lift slope)
  instead of rolling inverted and pulling; entered only from the fine regime, so a lift-plane manoeuvre is not
  interrupted when the nose passes the target. While it pushes, the pointer is where the nose settles (the path plus
  the 1-g α), so the push holds until the path has bent. At 15 km, M0.7 (1-g α ~11°) the −1.5 g push for an aim
  lowered 8° took the F-22 to α −14°, the trailing pointer reached the aim long before the path had bent, the push let
  go and the lift-plane regime rolled the jet inverted; an aim on the horizon rolled the F-22 50°, the F-16 97°;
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
used to ramp from centre: pressing S in a hard turn first unloaded the jet by ~1 g). macOS sends no keyup for a key
released while ⌘ is down, so when ⌘ comes up the input drops the chord's own keys (their leftover auto-repeat is
ignored until pressed again: ⌘F with ⌘ let go first is not the throttle) but keeps the keys held from before ⌘ — the
stick through a missile launch (⌘ tap), the free look through a lock (⌘F). Dropping them all snapped the free look
back to the front, and let go of a held pull until the key's next auto-repeat: the mixer read that as a release and
moved the aim ~9° below the nose for the rest of the pull. A key released while ⌘ was down stays held until it is
pressed again.
Desired Nz / roll rate / β go through the FCS's inverse stick maps; predicted α and G are kept inside limits — the G
limit the FCS enforces now (`Fcs.nzMaxNow`: 4 g with the gear down, narrowed by battle damage), not the clean airframe's,
so a gear-down turn is banked for the lift it will get. The
instructor plans against the FCS's active α limit, optionally capped per aircraft (`mouseAimAlphaMax_deg`, post-stall
flight is left to Full Real); roll acceleration and lead come from the FCS's measured roll authority, and the
roll-rate demand fades near the α limit. On the ground it keeps the wings level and steers the nose wheel toward
the aim heading.

## Input and player settings

`InputManager` turns keyboard and mouse events into held actions and one-shot presses; `GamepadInput` polls the
browser Gamepad API once a frame and hands it the actions of held buttons (a newly pressed one is a press) and its
axes to the app: a deflected roll/pitch/yaw axis becomes that axis's key value (so the Mouse-Aim mixer treats it as a
held key), the throttle lever is taken only when it moves, the head axes set the free-look angle while deflected.
`input/userControls` keeps the player's bindings and settings (menu → Controls) in localStorage and writes them into
`CONTROLS` in place over `config/controls.json`, so everything that reads `CONTROLS` follows a rebind; the input
rebuilds its key tables after one. The menu remembers the last flight's choices and each type's fit and fuel.
Ejection (`Battlespace.eject`, the player's on ⌃E twice) leaves the jet uncontrolled and adds a `Parachute`: the seat's
18 m/s kick, its drag, the canopy opening after 1.6 s below 4.5 km, then ~6 m/s descent drifting with the wind.
The stall warning α is each type's maximum-lift α by Mach (`sim/stallWarning`, from `analysis/performance`), less 3°.

## Interface language

Text is written in English at its source and translated where it leaves for the player (`src/i18n`): `watchDom`
translates the DOM of the menu and panels and keeps doing so with a MutationObserver (remembering each node's
English, so a switch back works); `localizeCanvas` wraps a canvas's fillText/strokeText/measureText (HUD, displays,
replay); the voice speaks `tr(text)` with a local voice of the language. `tr` looks a string up whole (as written or
upper-cased), then by pattern (`zh-*.ts`: phrases with live values or key names in them), then piece by piece across
the HUD's " · " / " — " joins, then a trailing parenthesis; what it does not know passes through (key names, numbers,
designations). The cockpit's own displays and placards stay English, as a real cockpit's are.

## Weather, night and the pilot

`WindField` (World.wind) gives the mean wind by height (1/7 power law through the boundary layer, veering 20°; growing
toward the tropopause); each Aircraft has its own seeded `Turbulence` (Dryden-form gusts, MIL-F-8785C scales and
intensities). The forces and the air data use the air-relative velocity (`Aircraft.airVelocity`); track and flight path
stay inertial; in still air nothing changes numerically. The menu's weather (app/weather.ts) sets the sun for the time
of day (35° N, equinox), the cloud cover, base and thickness, the wind and turbulence. The sky adds a night-sky floor
(moon- and starlight, airglow) to its LUT and ambient terms, stars and a moon to the background; the app adapts the
exposure to the scene's light (×1 by day to ×1500 on a moonlit night; to brighter light in ~0.5 s, to darker over ~4 s).
`PilotPhysiology` lags the load factor (1.5 s) into grey-out, black-out, G-LOC (stick released ~12 s) and red-out, with
fatigue lowering the thresholds; `VisionOverlay` draws it over the scene and the HUD.

## Airfield aids and systems

`world/ils.ts`: localizer (antenna 300 m beyond the far end, ±2.5°) and 3° glideslope (antenna 300 m past the
threshold) for both ends, and the PAPI geometry (3.5 / 3.17 / 2.83 / 2.5°). With the gear down the HUD draws the
cross-pointers and an approach-α bracket (`fcs.limits.approachAlpha_deg`, default 12°). `RunwayLights` draws edge,
threshold, end, approach and PAPI lights as point sprites with a radiance in sky units (faint by day, glowing at night;
the PAPI's colours from the camera's angle each frame). Engines have a start sequence (`Engine.start`: lit at ~20 %,
idle after ~30 s on the ground, ~12 s windmilling in flight) and shut down on the ground; the canopy (`Aircraft.canopy`)
opens only at a standstill on the ground and is jettisoned by an ejection. GPWS: "Pull up" (sinking toward the terrain
gear up) and "Altitude" (below 150 m in a descent) voice calls.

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
Personal-use models (`render/privateModels.ts`, files tracked in `public/models/private/`, converted by
`tools/sketchfab/convert-private.py`, see `ASSETS.md`): the SAM vehicles, the Shilka, the Ural, the warehouse, the
KC-135R, the carrier and the guided bombs and HARM are loaded on first use and swapped in for their procedural
stand-ins, which stay when a file is absent. The converter writes moving parts as named nodes at their pivots
(`turret`, `antenna`, `missile_i`), which `GroundCombatView` turns with the sim's headings and hides as missiles go;
copies share geometry and materials, and a destroyed vehicle recolours its own clones. The physics measures the same
models (the carrier's deck stations, ramp and islands; the tanker's boom hinge, pods, wing and tail) as plain numbers,
so flight physics is identical even if the files are missing. The tanker's boom, pods, hoses and drogues are always drawn
procedurally, driven by the boom operator and the drogue positions.
Airfields (`world/airfieldLayout.ts`, headless): one layout per runway in its frame — taxiways, pads, aprons, buildings,
props, taxiway lights and the fenced site. The terrain flattens the whole site, `surfaceType` counts the paving as
runway, and `groundHeight` (the game's physics terrain) raises the building roofs (a shelter's arch, a tank's cylinder)
so they are solid without entering the rendered terrain mesh. `render/airfield/AirfieldView.ts` draws it once the camera
is within 25 km: paving and paint with the runway's own ground shader (`groundPaint`), buildings from canvas-textured
procedural geometry merged per material and patched to follow the earth's curvature (`render/curvature.ts`), props from
the personal-use models.
Parked jets (`render/airfield/ParkedAircraft.ts`): each type's model is posed once on its gear (a throwaway live visual,
ground trim) and baked per material into a few static meshes in the body frame; copies stand on the layout's spots.
Night lighting: the facades' emissive window maps and the tower cab glow follow the sun's depression; the apron
floodlights are lamps in `RunwayLights` at mast height.
Ground war presentation (`render/effects/GroundEffects.ts`): one instanced billboard particle system (additive flames
and flashes; smoke and dust lit by the sky uniforms and sorted back to front) driven by the ground events — bursts sized
by the warhead's charge with craters, gun strikes, burning wrecks with smoke columns and cook-offs — and by the
battery's cosmetic fire (howitzer muzzle blasts, Grad ripples).
HUD (Canvas 2D): pitch ladder projected from world directions (bank and view follow from the projection; a direction
behind the camera is dropped in camera space — with the reversed depth buffer its projected depth falls inside [−1, 1]
and the symbol was drawn mirrored through the centre), speed
and altitude tapes with outboard value boxes, heading tape, G/AoA, throttle/fuel, flight-path marker, nose cross,
aim circle; key names in the menu and messages come from `config/controls.json`. The flight-path marker is held
between the tapes (crossed out there), the tapes end at zero. M opens the start menu over the paused flight
(`App.toggleMenu`); `App.start` builds a new aircraft completely before swapping it in. The amber coaching line (STOVL
phases, post-stall manoeuvres) is shown briefly (`ui/CoachLine.ts`): 6 s, then a 1 s fade; a message read in the
last minute stays hidden when it comes back, the key it is about (K, L) shows it again.

## Combat

Combat behaviour uses synthetic game estimates. `data/combat/missiles.json` is the runtime source for all nine
missile profiles; the reference catalogue is not a second flight controller. `missileProfileSchema` validates game
curves, mode compatibility, timings and optional return telemetry. Equipment lives in `data/combat/aircraft.json`.
Functional invariants and seeded scenarios are acceptance criteria, not published real-weapon performance.

* **Observations:** `Sensors` samples the world at the fixed sensor cadence. Radar, IRST and visual observations
  retain separate positions, velocities, times and confidence. Probability and measurement noise use stateless
  `seededSample(seed, domain, receiver, contact, sample)` values; render frames do not consume randomness. Track
  consumers use observations, not `target.curr`. The retained entity reference is an internal association.
* **Identity:** contacts carry `unknown/friendly/hostile` plus an evidence source. Cooperative identification,
  visual observation, observed attacks, an explicit mission briefing or a donor report can establish identity.
  HUD and combat AI consume that result. `Battlespace.knownHostiles` is briefing information, not a global hostile
  query; free flight and contact-identity training start without that briefing.
* **Scan and receivers:** one horizon-stabilised scan defines detection opportunities, transmitted-beam events
  and displayed coverage. Width, cue and 1/3/5 bars control that scan; `scanBounds` also supplies COV. Body limits
  and close-combat acquisition remain separate. VS and jammer contacts contain direction and optional coarse
  closure, never fabricated position/range. RWR uses beam events, noisy bearings and short observation memory.
  `lockStatus` exposes acquisition progress and loss reasons without asking the UI to inspect simulation internals.
* **Network:** `updateDatalink` sends the donor's existing radar/IRST sample, original age, confidence and identity.
  Compatible teammates report periodically. Display correlation removes duplicate own tracks, while a separate
  support cache retains eligible donors. `guidanceSupport(id, true)` explicitly permits cooperative support;
  default calls retain local TWS/STT requirements. Lost donors end support, although an old display contact may
  coast briefly. Local observations can take over a network designation.
* **Preparation and release:** `Weapons` owns selection, mode availability, warmup, acquisition and bay queues
  for both player and AI. NORMAL, BORESIGHT, DATALINK, LOAL and HOJ have separate cue requirements. A request never
  bypasses store, bay or equipment checks. `designatedId` records the intended contact; a direction-only request
  need not have a target entity. The first launch input on an inactive seeker only prepares it. A tracking seeker
  head is gyro-stabilised: it keeps its direction in space while the airframe turns about it (within its gimbal), so
  its track rate goes to the line of sight's own motion. Held in the airframe, a full-rate roll with a radar-locked
  target 20° off the nose swept the AIM-120's head off it at the airframe's rate and the launch waited for a re-lock,
  although the radar never let go.
* **Flight and capture:** `Missile` uses the shared authored curves in `missileFlight` for speed loss, steering
  budget and climbing cue. `LaunchZone` uses the same speed-loss function for its advisory estimates; it is not an
  outcome guarantee. Onboard candidate capture can change independently of the launch designation. Search,
  supported flight, capture, memory, loss and decoy states are distinct. `playerStatus()` is the presentation
  boundary: IR has no return channel, SARH reports launcher support, and compatible ARH profiles can report
  limited status and observation-based estimated times. Seeker activation alone is not a confirmed capture.
* **Warnings and countermeasures:** `Defense` fuses RWR, MAWS and visual evidence by missile ID, with source lists,
  known/unknown type, fresh/stale state and an optional estimated time. Pure bearing observations have no range or
  countdown; stale observations cannot drive automatic dispensing. Harmless friendly traffic is filtered, but an
  observed dangerous friendly approach is not categorically ignored. Countermeasures have finite inventories and
  lifetimes; game interference can interrupt a radar sample. `missileVisibility` is shared by trail rendering and
  visual spotting so a smoke-class change cannot update only one side.
* **AI and training:** combat AI selects identified observations, keeps a supported assignment, and transitions
  through search/intercept/support/caution/defend/disengage/reengage. It uses reported threat freshness and never
  invents a time from a bearing. `Scenario` keeps exercise state; radar training counts valid STT through short
  memory, and the new datalink/launch-mode exercises require actual controller releases. Datalink training also
  requires a later donor update; identity training requires an unknown selection before identification and a
  fresh receiver report. The menu validates equipment before a scenario starts.
* **Display and sound:** `App` builds observation-only FCR/SA/RWR pictures for `TacticalDisplays` and cockpit MFDs.
  Tab selects FCR/SA when two pages do not fit. `CombatAudioModel` converts observed state transitions into bounded
  sound/voice events; `LocalVoice` uses a local English system voice or reports unavailable. Urgent events have
  priority; pause, hidden pages and new sessions clear old events. IR search and lock sounds are independent of
  whether the current shot passes every launch check.
* **Explosives and armour (`combat/blast.ts`):** a store with `gameplay.charge_kg` damages ground targets by the peak
  overpressure of a surface burst at the scaled distance (Mills' fit to Kingery–Bulmash) against the pressure that wrecks
  the target's protection class (soft 35 kPa, light 150 kPa, heavy 3 MPa, structure 60 kPa, hardened 5 MPa), or by
  fragments for soft and light targets; a shaped charge penetrates any vehicle it strikes; cannon damage is scaled by
  calibre against the class. Stores without a charge (the fictional GB-250) keep the plain hit-point radius. The ZU-23
  (`aaa-gun`) fires with its own profile in `GroundFire` (970 m/s, full gravity, flight-time lead, optical reaction).
* **Artillery (`combat/Artillery.ts`):** a howitzer or rocket launcher with a fire mission (`GroundTarget.fireAt`)
  fires on its cadence (2S19 every 8–12 s; BM-21 forty rockets 0.5 s apart, then a 7-minute reload); each round is a
  ballistic arc fitted to a realistic time of flight to a seeded-scatter aim point, bursting on the terrain through the
  explosive model with no kill credit. Its events are marked `artillery` and stay out of the air-combat event stream.
* **Turrets:** `GroundTarget.turn` slews `aim` toward `aimWant` at the vehicle's traverse rate (AAA fire control, fire
  missions), else a moving column scans about its bow; the converter splits the turret (and the gun on its bore line) at
  the ring's pivot for the view.
* **Airfield buildings (`combat/AirfieldStructures.ts`):** every burst damages the layout's buildings by the explosive
  model against their construction (hardened shelters, ordinary structures, soft tanks, radar and parked jets);
  a ruin enters that world's `AirfieldStructures.ruins`, so `structureTop` returns its rubble height, the view re-merges with rubble
  in its place and the effects set it burning.
* **Drag chute (`gear/DragChute.ts`):** streamed when braking on the main wheels below its limit speed, inflating over
  ~1 s; torn away above the limit, dropped at taxi speed or on a go-around, repacked by ground service; its C_D·S acts at
  the risers' attachment like the stores' drag.
* **World, damage and debrief:** `Battlespace` steps sensors, launch queues, defence, finite-life decoys,
  projectiles and collision/damage. Part volumes determine hits; the same damage rules apply to friendly aircraft.
  `Guns` owns finite-ammunition projectiles and an observation-driven lead cue. `Damage` tracks independent parts,
  fires and leaks; `Stores` owns inventory, bay movement, mass and drag. Player releases and rejected requests enter
  bounded shot records. Full outcomes appear only in post-encounter debrief; evaluation metrics never feed live
  guidance, AI or HUD. Snapshots contain plain simulation state and seed, not render objects; they are not a
  complete save/restore or multiplayer implementation.

* **Air-to-ground (Phase 8):** guided stores are `kind: 'bomb'` data with a `guidance` block (gps / laser / arm / tv,
  steering budget at a reference speed, seeker field of view, range, PN gain) and an optional `motor`. They are
  stepped by `GroundCombat.guidedStep`: gravity, drag from a Mach-dependent zero-lift coefficient (`storeCd`), the
  motor, and lead pursuit with a lateral limit that scales with (V / V_ref)²; powered long-range stores loft toward a
  point above the target that sinks onto it. `releaseCheck` carries the interlocks (target, radar, seeker range and
  lock); unguided bombs keep the exact damped fall and impact prediction. `App` owns the player's laser: a
  `GroundCombat.lasers` spot exists while a laser store of the player's falls and the pod (or internal sensor)
  can see the target (`designation`: range, line of sight, below the aircraft).
* **SAM sites:** `SamSite` implements `MissileOwner`, the narrow face `Missile` needs of its launcher (position,
  team, `guidanceSupport`, lock, radar state), so a site launches the same `Missile` class as an aircraft. Its parts
  are `GroundTarget`s (damage, rendering and the HUD come with them). `update` runs at the sensor cadence: the
  search sweep (seeded detection probability by range, radar horizon, terrain, notch, jamming), the tracking radar's
  track and break-locks, reaction time and salvo launches. `emissionAt` feeds the RWR; `warnArm` lets a crew go
  silent. `Battlespace.addSam` places a site; `Scenario` and `GroundMission` build the SEAD and convoy missions.

* **AI tactics (Phase 9):** `Bfm` decides the close-in manoeuvre on the observed geometry (ATA, the target's ATA on
  us, aspect, range, closure, its smoothed turn rate) and returns an aim, a speed and a throttle/speedbrake request;
  `AiPilot` flies it before `CloseCombat`'s merge logic, which still handles the pass when BFM has no answer. The
  missile defence picks drag / beam / break by the reported time to go; a bracket, the loft and the crank are in
  `AiPilot` around the intercept and the shot.
* **Drop tanks and refuelling:** a drop tank is `equipment` with `role: 'fuel'`; `Stores.masses` carries its fuel and
  `MassModel.setStores` keeps an external tank per station (fed first by `burn`, filled full when hung, gone with the
  store). `Tanker` is a scripted racetrack flyer in `Battlespace.tankers`: each step it evaluates every receiver's
  refuelling point (`avionics.refuelling`, body frame) in its own frame against the boom envelope or the drogue
  trail, transfers fuel with `MassModel.addFuel`, and checks the receiver's part boxes against its hull.

* **Phase 10:** `FlightRecorder` (in `Battlespace.flight`) keeps 10 minutes of 10 Hz attitudes, gear and missile
  positions; the App's 3D replay interpolates it and hands recorded states to `BattleView.update` (and the player's
  visual), hiding live effects. `PhotoCamera` orbits a subject or flies free while the simulation is paused; pictures
  are the WebGL canvas read straight after the render. `Carrier` + `CarrierTerrain` put a moving deck into the
  terrain: `Terrain.surfaceVelocity` makes gear and airframe friction deck-relative, `Terrain.hoverReference` makes
  the STOVL hover ship-relative. Airframe contact (`Aircraft.computeForces`) is a spring-damper with friction at the
  contact points; `checkCrash` grades it (scrape damage to the nearest module, or a crash). `app/career.ts` keeps the
  career and the campaign in localStorage; `Sortie` tallies one flight.

For controls and the meaning of the visible cues, see [the combat guide](combat-guide.md).

## Multiplayer (Phase 15)

```
 machine A (Battlespace)            relay (server/room.ts)              machine B (Battlespace)
 own jet ── step ── 24 Hz states ──► room: slots, teams, clock ──► RemoteAircraftTrack → its jet's replica
 own missiles ───── states/events ─►      score, chat, match    ──► GhostMissileTrack → ghost missile
 burst near B's replica ── claim ──►      (to B's slot only)    ──► applyDetonationClaim (rewound) → damage,
                                                                    hit / kill events ──► everyone
```

* **Ownership.** Each machine flies its own aircraft (the full physics, FCS, sensors, weapons) and its own missiles and
  rounds. Another machine's aircraft is an ordinary `AircraftEntity` in `world.aircraft` — everything that looks at
  aircraft (sensors, seekers, fuzes, guns, RWR, HUD, effects) iterates that list — with a `driver` (`RemoteDriver`)
  instead of a controller: each step the driver places its owner's state (`Aircraft.applyRemote`: body, effectors,
  gear, canopy, engines, lift fan, chute, bays, fuel for the CG) and the observables follow. Its sensors, weapons,
  countermeasures, defence and service do not run here; its radar's on/off, lock and the aircraft its last sample
  swept (`SensorSuite.applyRemote`) feed the RWRs here, its jammer flag the radars, its gun trigger cosmetic tracers.
* **Hits.** A local missile's fuze geometry and a local round's sweep run against the replica as against any aircraft;
  `blast` and `Shell.step` send a claim (`ClaimSink`) for a remote target instead of damaging it: the burst point in
  the target's body frame, the radius and power, the network time of the shooter's view. The victim's machine keeps
  ~0.4 s of its own poses (`StateRing`), rewinds to that time, refuses a claim more than the burst radius + the jet's
  length + 20 m off or without line of sight, and applies the damage the shooter saw; its `hit`/`critical`/`severe`/`kill`
  events (the kill credited from `lastDamage`) go to every machine, its damage snapshots to the replicas. Collisions:
  each machine wrecks only its own aircraft.
* **Missiles and decoys of other machines.** A launch event builds a ghost `Missile` (same data, station and options;
  `ghost` set: no guidance, no fuze) that follows its owner's states; the burst or expiry event ends it. It is drawn,
  heard, warned of (`incoming`, MAWS, SARH illumination via the launcher's lock) and followed by the missile camera as
  any missile. A dispensed decoy is created from its release state and flies here by the same deterministic law, so
  the shooter's seeker sees the victim's flares and chaff.
* **Time.** The relay's room clock is the network clock; each machine estimates its offset from ping/pong (the quickest
  quarter of the last 12 round trips) and keeps `Battlespace.netTime` on it (slewed; a stall over 0.5 s — a hidden
  tab — is jumped). Remote aircraft and missiles are played 0.12 s behind it: usually between two received states
  (cubic Hermite on position with both velocities, slerp on attitude), else dead-reckoned for at most 200 ms, then held.
  A path change is blended out over 0.25 s; beyond 30 m it is a jump (`prev = curr`, so no
  fuze or round sweeps across it). Launches, decoys and bursts are replayed at their own moment on that timeline.
* **Wire.** One WebSocket per player. Binary frames: each machine's aircraft (~170 bytes) and missiles (~70 bytes), 24
  a second in one frame (`net/codec.ts`). JSON: relayed events (spawn, despawn, launch, decoy, events, claims, damage,
  stores), chat, the victim's `died` report (the relay's score), room settings. Ids: each slot has its own range
  (`(slot + 1)·2²⁴`), the host's world 2²³ … 2²⁴. Players in a room must have the same data (a content hash in the hello).
* **Rooms.** `server/room.ts` is pure (socket and clock injected): slots, host (the creator; the room ends when it
  leaves), teams (FFA: one each, team modes balanced), the score, rounds (score/time limits, 15 s break), chat with
  limits. `server/node.ts` serves it on a LAN; tests run it over an in-memory loopback with latency and jitter.
  `server/cloudflare.ts` uses the same module in one SQLite Durable Object per `/room/<CODE>` (`idFromName`), plus a
  directory object serving `/rooms`. It accepts hibernatable sockets (`acceptWebSocket`, `webSocketMessage`,
  `webSocketClose`), checkpoints room state only when membership/settings/scores/rounds change, and keeps the
  connection's slot and rate/chat budget in its socket attachment. Re-instantiation restores the original clock
  origin, host, slots, scores and limits without a new hello. Alarms handle round deadlines and 60-second directory
  leases; no interval keeps idle objects awake. A missing host ends the room, including after restoration. Ordinary
  state/relay frames do not write durable storage. Directory writes are private binding calls, never public routes.
  Incoming frames have UTF-8 byte and rate limits; version and content mismatches are refused on both adapters.
  Startup hashes every raw `data/aircraft/*.json`, `data/combat/*.json`, `data/weapons/*.json` and `config/combat.json`
  in a stable path order (including missile guidance profiles), so parsed-away metadata cannot hide a mismatch.
* **The host's world (Phase 15 part 2).** The host's AI aircraft take ids from the world's range (`worldIdBase`:
  `Battlespace.add` gives one to every controller-flown, non-human aircraft on the host) and are replicated as the
  players' are (`BattleObserver.added`/`removed` announce them); their kills credit nobody on the room's score but count
  for their team (the victim's `died` names the AI and its team), their losses credit the player who downed them (the
  host's `aiLost`). `app/OnlineWorld.ts` keeps each team at the room's number of AI aircraft in team games and, in
  co-op, starts a run of the room's mission when the host enters while none runs: the authored waves
  (`setupAirMission`) or opponents for the plain encounters, laid out ahead of the players' start (`COOP_START`).
  `BattleScenario.coop` and `AirMission.step(…, humans)` make it fail only when every human is lost (the airspace
  defence area: every pilot still flying outside); the host reports the mission twice a second and the others show it
  (`applyRemote`; `snapshot` returns the report). One aircraft each per run: a lost player waits for the next run.
* **Datalink between machines.** Each machine reports its aircraft's own radar and IRST tracks once a second; the
  replica's `SensorSuite.applyRemoteTracks` holds them with their ages on its own (never advanced) clock, so a
  teammate's `updateDatalink` here reads them as it reads a local donor's.
* **Ground world (part 3).** `net/WorldReplication.ts` sends a manifest when the world changes and on late join: target
  specifications and ids, SAMs with their original part ids, tankers, scenario seed and building health. At 10 Hz,
  target poses/turrets/health, SAM emission/track/magazine state, tanker pose/boom/drogues and ruins follow. Replicas are
  concrete objects used by seekers, targeting and RWR; position playback is delayed 120 ms with at most 200 ms of
  extrapolation. `GroundCombat.mode = 'replica'` stops driving, turrets, fire control and ground damage there. The
  shooter's own bombs still fly; replicas of other bombs, AAA rounds and artillery are cosmetic. Reliable events feed
  the normal effects and combat logs. Non-host bomb bursts and cannon strikes go to the host; only its confirmed
  destruction reports update ground scores. AAA against a remote aircraft uses the aircraft owner's gun-claim path;
  host SAM launches build ghost missiles whose owner is the replicated site. ARM releases warn the host's site.
  Ruins are per-world and injected into both terrain and `AirfieldView`, with no process-global destruction state.
  Ground targets keep ids 1,000,000–1,999,999 (host-owned); bombs use their firing client's allocator, while unreplicated
  cannon shells have a separate negative counter. Co-op ground mission resets retain event sequence numbers and
  repair the replicated world without clearing any human aircraft. Ground battle rebuilds its objectives each round.
* **App.** `app/Online.ts` (menu section `ui/NetPanel.ts`, `ui/Scoreboard.ts`, `ui/ChatBox.ts`): online the player's
  aircraft enters at the room's air start (`spawnPoint`) without starting the world over (`spawnOnline`), the
  simulation is `locked` (no pause, no time scale), the clouds drift on the network clock, the menu does not pause.
  Leaving/disconnecting releases pointer lock before returning to the menu. The HUD shows the local clock's RTT;
  relay ticks refresh roster latency for the scoreboard. `net/address.ts` produces identical room and directory URLs
  for LAN and internet. The Electron sandboxed preload exposes only `host()` and `stop()`; the main process checks
  that requests originate in its top-level game frame, then runs the esbuild-bundled Node relay with `ws` included.
  `app://game` to LAN `ws://` was directly verified on macOS Electron 44; no mixed-content exception or IPC socket bridge
  is used. Packaging keeps `main.cjs`, `preload.cjs`, `relay.cjs` and the built game, not server dependencies.

## Sound
`src/audio`: procedural Web Audio plus optional local English speech. `soundModel.ts` (pure, tested headless) turns the physics state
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
  blended by world-space noise; fade 200 m → 1.5 km; forests get their own crown/stand pattern instead.) Phase 14:
  a mid-range layer — the grass photograph at 530 m per tile and the rock one turned 90° at 2270 m, as luminance
  only — from ~0.4–1.5 km out to 15–40 km, where the land had only its procedural albedo. Runway and apron paint
  (`groundPaint`) carries ground-anchored value noise at ~0.3 m, ~2 m and ~15 m, each faded below a pixel; runway
  asphalt is weathered grey (reflectance ≈ 0.09), rubber in soft bands along the main-wheel tracks.
* **Output stage** (`render/OutputStage.ts`, Phase 14): the scene is drawn into an 8-bit target at the render
  ratio (4× MSAA there; flagged as an XR target so three.js tone-maps and sRGB-encodes into it as for the canvas,
  with an explicit RGBA8 format so nothing is encoded twice), and one pass puts it on the canvas, which always has
  every device pixel (DPR ≤ 2): AMD CAS in its upscaling form — the four source texels round each canvas pixel
  sharpened against their own neighbours, then interpolated (Graphics → Sharpening, 0 … 1). The canvas has no MSAA
  of its own. With bloom the composer path is used as before (its own HDR target, bilinear output).
* **Dynamic resolution** (`ResolutionController`, `GpuTimer`): where `EXT_disjoint_timer_query_webgl2` exists the
  GPU time of each frame (sky, clouds, scene, output pass) drives the render ratio: the 30 % quantile of each
  half-second window, smoothed over windows, against the refresh period — above 88 % for a second (one window above
  130 %) it steps down to where it would take 78 %, below 70 % for two seconds it steps up the same way (a band about
  as wide on either side of the target, so noise does not walk the ratio down); a step down that did not save a third of
  what the pixel count promised is undone and not retried for 30 s (a timer can include the GPU waiting on the
  CPU). Frames late for other reasons leave the ratio alone. The automatic floor is one pixel per CSS pixel (a fixed
  choice may go to 0.5). Without the timer, the interval-based control below applies with the same floor.
* **Performance**: aircraft data files are separate chunks fetched in parallel at start-up (main bundle
  1.25 MB / 361 kB gzip); without a GPU timer the dynamic resolution steps down when more than 12 % of a second's
  frames are late and probes back up after quiet seconds; `app.benchmark(n)` measures full
  frames including GPU completion. A bot's model is compiled (`compileAsync`, its hidden effect meshes included) and
  its textures uploaded before it is added to the scene; the player's in `start()` — the first frames used to compile
  and upload inside one frame (0.1–2 s). The sky's prefiltered environment is re-rendered into the same target.
  GPU resources are freed with their owner (`render/dispose.ts`: everything under an aircraft's root except what is
  marked shared — the model file's geometry, the missile caches); a switch or an encounter restart used to leave
  50–90 geometries behind each time. In the physics, the terrain height is bounded (`Terrain.maxHeight`: line-of-sight
  and crash checks above it take no samples) and reused within 2 m for the force model in flight; ∂Nz/∂α and the
  per-effector damage scales are computed once per step (a 7-jet fight: 3.2 → 2.0 ms of physics per frame).
