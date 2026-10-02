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
Outside the tabulated α/β range the coefficients blend smoothly to a ±180° flat-plate model. Damping terms use
hat rates with a 1 m/s speed floor (dimensional damping stays finite at low speed).

## Flight control (generic FBW, all parameters in data)
* Inner loop: **nonlinear dynamic inversion**. ω̇_des = K(ω_cmd − ω); M_req = Iω̇_des + ω×(Iω+h). The 3×3 control
  effectiveness of the virtual roll/pitch/yaw channels is computed by finite differences of the same aero+thrust
  model at the current state; Δu = B⁻¹(M_req − M(u)) (Tikhonov-damped). The allocation table maps channels to
  physical effectors (differential stabilators, flaperons, all-moving tails, canards, TVC).
* Pitch: g command; neutral stick = flight-path hold (n = g_local·cosγ / cosφ, bank compensation ≤ 60°);
  PI Nz loop whose gains are scheduled from the current lift slope (critically damped, ωn = wnz); stick
  prefilter; predictive G limiter; α limiter as an α loop with a square-root approach law sized by the available
  pitch acceleration (no limit cycles at low q̄); F-16-style g-dependent α limit by inverting the data's
  g-reduction schedule.
* Roll: stability-axis roll-rate command, p_max scheduled with q̄ and α. Yaw: β command + turn coordination +
  yaw damping, pedal authority fades with α. Scheduled effectors (LEF, …) come from data.
* Bandwidth separation: actuators ~20 rad/s → NDI 4–8 rad/s → Nz/β loops ~2 rad/s → instructor ≤ 1 rad/s.

## Mouse Aim instructor
World-space aim direction (FPS-style yaw/pitch, unbounded pitch for loops). The camera lags the aim (τ ≈ 0.18 s),
so the aim circle moves away from the centre on a flick and recentres. Two regimes, blended by a filtered weight:
* large errors — roll the target into the lift plane (measured from a pointer = velocity vector offset by
  low-passed α/β), pull for the part already in it (square-root law with lead);
* small errors — a coordinated flight director on the flight path (heading rate → bank, elevation rate → Nz,
  aim offset by the 1-g α), bank capped by the available load factor; tiny lateral residuals by pedal.
Desired Nz / roll rate / β go through the FCS's inverse stick maps; predicted α and G are kept inside limits.

## Rendering
WebGL2, reversed-Z depth (log depth fallback), ACES tone mapping, floating origin (camera = origin each frame).
Sky: single-scattering (Rayleigh, Mie, ozone) sky-view LUT re-rendered per frame; terrain/ocean/runway use the
LUT for aerial perspective and reflections; surface lighting in the same radiometric units (E_sun/π + sky
radiance). Terrain: chunked quadtree LOD on an infinite grid, chunk meshes built in a worker pool from the
shared height function, skirts, visual earth-curvature drop d²/2R in the vertex shader (physics stays flat).
Ocean: camera-centred polar grid, analytic waves faded by pixel footprint, Fresnel sky reflection, sun glint.
