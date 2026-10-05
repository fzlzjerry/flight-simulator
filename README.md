# Jet Fighter Flight Simulator

Browser 6-DOF jet-fighter simulator (TypeScript · Three.js · Vite). Physically based flight model driven
entirely by aircraft data files, War-Thunder-style **Mouse Aim** and **Full Real** (mouse joystick) control.

Aircraft: **F-16C Block 50** (NASA TP-1538 wind-tunnel data), **Su-27S** (switchable AoA limiter — Cobra),
**F-22A** (2-D pitch thrust vectoring, supercruise, 60° AoA, switchable limiter), **F-35A**, **F-35B** (STOVL: shaft-driven
lift fan, swivelling main nozzle and roll posts — vertical take-off, hover and vertical landing), **Su-57** (3-D TVC, LEVCONs, all-moving
fins, switchable limiter), **J-20** (canard delta, all-moving fins); the F-16 and F-35s have the limiter switch as a game
override. All but the F-16 are estimated from geometry
and public performance figures (marked `estimated` in the data). Start in the air or on the runway (gear,
brakes, nose-wheel steering, take-off and landing). Afterburner plumes with shock diamonds, wing vapour,
transonic vapour cones and wingtip vortex trails follow the flight state (humidity in the debug panel); the
aircraft cast shadows and reflect the physical sky. A raymarched cumulus layer (coverage, base and thickness in
the debug panel) casts cloud shadows; the plains carry farmland, roads and villages, the sea has wind waves and
sun glint. The cockpit view puts a cockpit of the type's layout around the pilot's eye (live radar, situation and
RWR displays, a stick and throttle that move with the controls); from outside, a pilot sits under a canopy tinted
like the real one, and the paint has the real finish's reflectance and wear. Position lights (red, green, white) show
at dusk and night, and go out when there is a fight.

Air combat uses swept radar observations, helmet cueing, individual missile energy profiles, cannons and spatial
aircraft damage. **5** (or **[ / ]**) selects a contact, **⌘F** requests/releases a lock, **Z** selects a missile,
**Shift** prepares/cages the seeker, and a tap of **left ⌘** launches after a stable lock.
The first tap also prepares an inactive seeker, but never queues an automatic shot. Internal bays open
before release; internal IR missiles also need the bay open to acquire. **7** enables the helmet sight;
hold **C** and look toward a target to cue an off-axis IR shot. Radar search, PD search, TWS, STT and three close-combat
acquisition patterns have different behavior. TWS supports multiple active-radar missiles within the aircraft's
datalink capacity; SARH needs STT illumination until impact. IR acquisition depends on aspect and engine heat.
Coasting and hard turns lose energy, and an advisory range estimate
changes with the engagement: acquiring a lock does not guarantee an intercept.

**Left mouse** fires the fitted cannon with finite ammunition and moving-part collision; a fresh designated
track provides a lead cue. **V** dispenses limited countermeasures, **⌘X** toggles periodic release, **⌘C** automatic
release, and **I** uses a fire extinguisher. **8 / 9** control fitted ECM and towed decoys. Countermeasures compete
with seeker signals. RWR detects radar emissions; only equipped MAWS sensors or visual observation reveal IR threats.
Choose **Opponents → armed combat** for bots that prepare weapons, fire and react to observed threats, and
**Wingmen** (1–3) for AI teammates of your type. Chase/patrol remain flight exercises.

Bottom left: the fire-control radar page (B-scope with track files, target data block, launch zone, own missiles'
time to active / impact) and, on wide screens, a situation page (plan view of own and datalink tracks, teammates,
missiles in flight, incoming missiles). Aircraft with a network datalink (Link 16, IFDL, MADL, JIDS …) share
teammates' positions and the hostiles their radar/IRST hold — awareness only, no missile support. Bottom right: the
RWR (platform codes by lethality: search, track, launch; incoming active radar missiles; status lamps).

Damage is applied to body-space part volumes: cockpit, fuselage, each wing/stabilizer/engine, controls and fuel.
There is no overall aircraft HP pool. The HUD shows a part silhouette, hit/critical/severe/destruction feedback,
fires and leaks. One failed engine or a lost wing can leave the aircraft airborne; destruction is credited separately,
including a later crash after a damaging hit. Severed wings disappear from the model, shed their stores and leave
falling debris. Friendly aircraft can also be damaged. Enter restarts the encounter with fresh modules, ammunition
and countermeasures. Gameplay parameters are in `data/combat/missiles.json` and `config/combat.json`; they are
simulation estimates, not measured weapon performance. Equipment differences and optional game retrofits are in
`data/combat/aircraft.json`; aircraft generation preserves them. F-35B and J-20 have no cannon in the current catalogue.

The start menu offers **radar, helmet, radar-missile, cannon and defense training**, **Dogfight**, **Beyond visual
range** and seeded custom encounters. Choose a preset or edit every compatible station, including empty/asymmetric
fits and ECM pods; payload mass, drag and radar reflection follow the fit. Invalid fits do not partially apply.
**Enter** restarts the chosen encounter and restores its equipment and ammunition.
See [the combat controls and training guide (中文)](docs/combat-guide.md).

### Desktop app

The game also runs as its own app (Electron), without a browser:

```
npm run desktop        # build and run in a desktop window
npm run desktop:dev    # the dev server's page with live reload (start npm run dev first)
npm run desktop:pack   # → release/Jet Flight Simulator-darwin-arm64/Jet Flight Simulator.app (double-click to play)
```

Electron is Chromium, so a frame costs what it does in Chrome (same scene, measured: 8.2 ms in the app, 8.4 ms in
Chrome 154 at 3440×1300). What the app adds: every key reaches the game — ⌘W (radar cue), ⌘C, ⌘X are not taken by
the browser, so no fullscreen keyboard lock is needed — no browser UI or other tabs, no background throttling, and a
confirm before a flight in progress is closed. The app menu keeps ⌘Q, ⌘H, Ctrl+⌘F (fullscreen), ⌥⌘R (reload) and
⌥⌘I (developer tools).

### Development

```
npm install
npm run dev          # http://localhost:5173
npm test             # headless physics/control acceptance tests (Vitest)
npm run perf-report  # docs/reports/performance.md (targets vs model, handling comparison)
npm run build        # type-check + production bundle
npx tsx tools/build-aircraft.ts [id…]   # rebuild estimated aircraft from data/specs
npx tsx tools/calibrate.ts <id>         # fit calibration knobs to the level-A targets
npx tsx tools/aero-backtest.ts --write  # estimator vs NASA F-16 → docs/reports/aero-backtest.md
npx tsx tools/fetch-textures.ts         # (re)fetch the CC0 terrain textures (SHA-256 verified)
npx tsx tools/j20-hull.ts               # regenerate the J-20 procedural (fallback) model block (then build-aircraft j20)
blender -b --factory-startup --disable-autoexec --python tools/sketchfab/j20-miopass.py -- \
  vendor/sketchfab/j20-miopass/chengdu_j-20_fighter.glb public/models/j20.glb data/raw/j20-model-nodes.json
                                        # re-convert the J-20 model (Sketchfab download, CC BY 4.0; then build-aircraft j20)
blender -b --factory-startup --disable-autoexec --python tools/model-contacts.py -- su27 f22a f35a su57 j20
                                        # crash-detection points from the visual models (then build-aircraft)
```

## Controls
| key | action |
|---|---|
| Mouse | Mouse Aim: aim direction · Full Real: virtual stick (offset from centre) |
| \ | toggle Mouse Aim / Full Real (Full Real: a centred stick commands about 1 g as a g-command fly-by-wire does — in a bank you pull to hold altitude) |
| R / F | throttle up / down (beyond 100 % = afterburner) |
| A / D · Q / E | roll · yaw (override the instructor in Mouse Aim) |
| W / S (or ↑ / ↓) | stick forward / back: nose down / up. In Mouse Aim the keys and the mouse work together: a held flight key takes over its own axis (W/S pitch, A/D roll, Q/E yaw) and the instructor flies the others toward the mouse aim; with W/S or Q/E the aim point travels with the nose (the mouse can still move it), so nothing snaps back on release; after A/D the jet rolls back to the mouse aim |
| C (hold) · right mouse | free look (aim stays frozen) · zoom in / out |
| B | cycle view: chase / cockpit / fly-by |
| G · Y · H | gear · flaps · speedbrake |
| K | STOVL mode (F-35B, below ≈ 460 km/h): doors open, lift fan engages and the nozzle swivels down over 8 s. Slow, it hovers: W/S A/D move (ground speed), R/F climb / descend, mouse or Q/E turn, let go = hold position; descend with F to touch down softly. Vertical take-off: runway start, K, wait for the conversion, hold R. Hold W (or push the throttle) to accelerate out; K again above ≈ 300 km/h returns to conventional flight (refused while hovering — the jet would drop) |
| L | AoA limiter on/off (Su-27, Su-57, F-22; F-16, F-35A/B as a game override — their real FCS has no such switch): with it off, the aft half of the stick pulls through the limit — Cobra: full aft stick (Full Real stick, or hold S / ↓ in Mouse Aim) below the entry speed the HUD shows (≈ 450–560 km/h at low level; faster, the G limit still caps the pull); centring the stick recovers (add afterburner; with the limiter on, the F-22's and F-35's α above 30° also needs the aft half of the stick, so a centred stick brings the nose down); the HUD suggests L after a full aft pull against the limit |
| X | wheel brakes (runway start: the parking brake releases above 70 % throttle or with X) |
| ` | debug panel (live data, coefficient breakdown, forces, FCS, live tuning, strip chart) |
| P · U | pause · HUD units (metric ↔ imperial) |
| Enter | respawn |
| 5 or ] · [ · ⌘F | next / previous radar or IRST contact · request/release lock (TWS selection is separate from STT). Each flight starts with the radar in TWS and the helmet sight on where one is fitted (`config/combat.json` `player`) |
| O | radar on / off (off: no radar tracks, and nobody's RWR hears you) |
| J | weapon bays open / close (F-22, F-35, Su-57, J-20; automatic during launch; closing a queued bay cancels launch) |
| Z · Shift · left ⌘ | select missile · prepare/cage seeker · launch after LOCK with a tap of ⌘ (the first also prepares; internal bays open automatically) |
| left mouse | hold to fire the fitted cannon; the click that captures the mouse does not fire |
| 1 · 2 · 3 · 4 | radar display range · mode · ACM in / out · wide/narrow scan |
| 6 · 7 · C (hold) | radar/IRST designation source · helmet sight · look to cue it without steering the aircraft |
| left ⌘ + W / S / A / D · Home | radar scan centre up / down / left / right (a step per press, held = repeat; stops it following the picked target) · recentre and follow again (PageUp / PageDown also move it up / down). The scan is horizon-stabilised and follows a picked or locked target (TGT on the radar page). In fullscreen (on Fly; Graphics setting) the keyboard is locked so ⌘W reaches the game — hold Esc to leave fullscreen |
| V · ⌘X · ⌘C | dispense flares and chaff (hold for single bursts) · periodic release on/off · automatic release on detected threats on/off |
| 0 · ⌥V | flare/chaff/mixed · single/burst/periodic program |
| 8 · 9 | ECM on/off · deploy/cut towed decoy (fitted equipment only) |
| I | use a fire extinguisher |
| N | sound on / off (procedural engine, airflow, buffet, wheels, warnings; volume in `config/controls.json`) |
| (menu) | Training, quick battles or custom encounters with 1–4 opponents; per-station weapon/equipment fits; only sensor observations appear as HUD contacts |
| Esc / M | menu during a flight (pauses; pick another aircraft or spawn and Fly), again to go back |
| wheel, + / − | camera distance |

Key bindings, mouse sensitivity, joystick dead zone/expo and HUD units live in `config/controls.json`. The combat
keys follow a War Thunder layout (radar 1–6, Z, V, B, left ⌘ for missiles, right mouse zoom). In the browser ⌘W and
⌘Q cannot be held back, so leaving a flight asks first; bindings accept modifiers (`"Meta+KeyX"`).

## Layout
* `src/sim/` — flight model (pure TypeScript, float64, no DOM/three): 6-DOF RK4 rigid body, ISA, data-driven
  aero build-up, turbofan with spool/AB/TVC, actuators, generic NDI fly-by-wire, trim, performance analysis.
  The motion state is private: only force/moment integration (`step`) and initial conditions (`spawn`) change it.
* `src/control/` — Mouse-Aim aim state and instructor (headless, tested).
* `src/world/` — deterministic terrain height function + runway (shared by physics, terrain worker, renderer).
* `src/render/` — three.js: floating origin, sky (single-scattering LUT + image-based lighting), terrain LOD
  (workers, CC0 detail textures), ocean, runway, aircraft visual (GLB + node map + hinge pivots, procedural
  builder), effects (afterburner, vapour, vortices), shadows, camera rig.
* `src/ui/` — HUD (Canvas 2D), debug panel (lil-gui), start menu. `src/app/` — wiring and main loop.
* `data/aircraft/<id>.json` — **one file per aircraft** (geometry, mass/inertia, engines, aero tables, FCS,
  effector limits, gear, model path + node mapping, performance targets). New aircraft = new JSON (+ GLB).
* `data/specs/<id>.json` — compact specs of the estimated aircraft, built into `data/aircraft` by the tools.
* `tools/` — data importers/converters/reports (`import-f16-nasa.ts`, `build-aircraft.ts` + `aero/` estimator,
  `calibrate.ts`, `aero-backtest.ts`, `convert-fg.ts`, `perf-report.ts`, …).
* `docs/` — architecture, data format, data sources, phase reports.

See `docs/architecture.md`, `docs/data-format.md`, `docs/data-sources.md`, `ASSETS.md`.

3-D models: F-16C, Su-27, F-35A, F-35B (lift-fan, inlet, nozzle-bay and roll-post doors, swivelling
3BSM nozzle and lift fan animated), Su-57 from FlightGear (GPL); F-22A: "F22 Raptor FREE" by NLM
(https://sketchfab.com/NLM-Group), CC BY 4.0; J-20: "Chengdu J-20 fighter" by miopass (https://sketchfab.com/miopass),
CC BY 4.0 — both converted and modified for this project; details and licence obligations in `ASSETS.md`.
