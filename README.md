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

Working engines can leave long condensation trails in cold, moist high air. The trails stay in world space,
drift and fade, freeze while paused and reset on respawn. Each engine and wing is handled independently:
an engine shutdown or lost wing stops its own new trail. **Graphics → Persistent trails** selects High, Low or
Off for engine contrails and wingtip ribbons. High-angle-of-attack, transonic and extended-surface airflow
drive coordinated rumble and subtle camera buffet. **Graphics → Camera buffet** disables the visual vibration;
its initial default respects Reduced Motion. These are sensory effects driven by flight state.

The picture is drawn at a render resolution and put on a canvas that has every device pixel, through contrast-adaptive
sharpening (AMD's CAS, in its upscaling form; **Graphics → Sharpening**: Off, Light, Normal, Strong). The automatic
resolution is driven by the GPU's own time per frame: it lowers the resolution only when the graphics card is what
holds the frame rate back (not for frames late on the simulation or the browser), never below one pixel per CSS pixel,
and climbs back as soon as there is room. Textures use the GPU's strongest anisotropic filtering, the F-22 its source's
2k skin maps, the cloud layer a bicubic upsampling of its ray march; runways and aprons carry ground-anchored surface
detail and the terrain a mid-range layer of the aerial textures out to ~30 km.

Air combat combines noisy, swept sensor observations, helmet cueing, nine game missile profiles, cannons and
spatial aircraft damage. Contacts can be **unknown**, friendly or hostile: the display uses identification evidence
and mission briefings, not an automatic enemy-team colour. Search returns are probabilistic near the game detection
edge; observations and random outcomes repeat with the same seed and inputs.

**5 / ]** selects a contact, **[** selects the previous one, **⌘F** requests/releases a radar lock, **Z** selects a
missile and **⌥Z / Alt+Z** cycles its available launch modes. **Shift** prepares the seeker; a tap of **left ⌘**
launches when the current mode is ready. The first tap on an inactive seeker only prepares it. NORMAL uses the
usual onboard acquisition/support requirements; compatible fits also offer **BORESIGHT**, **DATALINK**, **LOAL**
and **HOJ**. Bay opening and release checks still apply. A launch designation does not guarantee what the onboard
seeker later captures, and friendly aircraft can be damaged.

Radar supports SRC/PD/TWS/STT, close-combat acquisition and **VS** direction/speed contacts. **⌥4 / Alt+4** selects
1/3/5 scan bars. **6** cycles fitted radar/IRST/network/emitter designation sources. A network contact retains its
donor's uncertainty and age; DATALINK mode can use continuing cooperative updates, with local radar taking over
when available. Losing the donor ends support. Direction-only VS or jammer cues do not fabricate range or launch
zones. SARH still requires local STT illumination. **7** toggles the helmet sight; hold **C** to look without steering.
Cloud cover can interrupt visual and IRST observations; clouds do not block radar in this game. Terrain still
obstructs each sensor's line of sight.

The flight and advisory range models share authored game energy curves, with powered/coasting losses, bounded
turn response and a climbing cue where configured. Range displays and available A/T times are estimates; lock,
seeker activation and a successful intercept are different states. IR rounds show **AWAY**, without secret onboard
tracking readouts. The nine profiles cover AIM-9X, R-73, R-74M2, PL-10, AIM-120C, R-77, R-77M, PL-15 and R-27ER.
These are **synthetic game estimates**, not measured real-weapon performance or a real guidance-design model.

**Left mouse** fires the fitted cannon with finite ammunition and moving-part collision. **V** releases limited
countermeasures, **⌘X** toggles periodic release, **⌘C** automatic release and **8 / 9** fitted ECM/towed decoys.
**I** uses a fire extinguisher. Radar/MAWS/visual reports of the same incoming missile merge into one observation.
The HUD shows an approximate remaining time only when a fresh ranged observation supports it; a bearing-only
warning says **TIME UNKNOWN**. RWR search follows actual scan illumination and has measurement error and short
memory. Missile smoke classes affect both rendering and visual spotting.

Bottom left: FCR radar and SA situation pages. Wide windows show both; **Tab** opens a larger situation map on any screen, and closes it on the next press.
Hold **Comma (,)** to follow a fresh visual contact with the camera, preferring the selected contact and otherwise
the one nearest the current view. Mouse steering stays at its previous aim; flight keys remain available. This
does not acquire a radar lock. Losing visual contact ends the view; release and press again to reacquire.
**⌥E / Alt+E** opens **AIR CONTACTS**, with observed contacts, own missile status, wingman assignments and radar
support-channel use. Filter the list, click a contact or use **← / →** to select it and its observation source.
Selection cancels unfinished acquisition; an established STT stays on its **LOCKED** contact until released with
**⌘F**. Bearing-only contacts retain **RANGE UNKNOWN**. Weapons are inhibited while either combat panel is open.

**T** follows your latest missile in flight; **⌥T / Alt+T** cycles your live missiles. **T** or **B** returns to the
previous aircraft view, and the camera returns automatically after a missile disappears. This is an observer camera:
the aircraft keeps flying, mouse steering stays at its previous aim, and keyboard flight controls and defensive
countermeasures remain available. Firing is inhibited while watching. The observer telemetry retains the same
information limits as the aircraft displays, including no hidden IR seeker status.

Choose **Internal fuel** (10–100%) and **Bingo reserve** before flying. Fuel contributes to mass, balance and inertia;
the HUD shows consumption, estimated endurance at the **current** consumption and low/critical/empty warnings,
with local voice calls. Leaks and fire shorten the estimate, and empty tanks cause engine flameout. The F-16C can
also carry drop tanks, and compatible aircraft can take fuel from the training tanker (see below). **⌥W / Alt+W**
opens the live weapons/fuel inventory. **⌥J / Alt+J**, pressed twice within three seconds while airborne, jettisons
external missiles, bombs and drop tanks with their remaining fuel. Internal stores, pods and cannon ammunition stay aboard.

**Ground service:** land and stop on the base runway, reduce throttle to idle, then press **⌥R / Alt+R**.
The crew stops the engines, holds the brakes and spends 30 simulation seconds refuelling toward the departure
quantity, suppressing fire, restoring the departure loadout/countermeasures and repairing serviceable damage.
Movement, throttle, firing or new damage cancels the service; **⌥R / Alt+R** also cancels it. Pause freezes progress.
The aircraft stays in place and the encounter, opponents and scores continue. Destroyed aircraft or detached
structures cannot be restored through ground service. The engines restart at idle when service completes.

**Ground attack:** F-16C and Su-27S offer a `ground-attack` fit with two fictional **GB-250** bombs and defensive
missiles. **⌥G / Alt+G** switches A/A and A/G mode; **Space** drops one bomb in A/G, and **5 / ] / [** selects
briefed ground targets. The green impact cue estimates the current unguided fall over terrain; it is not a lock or
guidance system. The cannon can also damage ground props. Warehouses and vehicles show damage and become ruins
when destroyed; ground kills are separate from air kills. The real stores (Mk 82/83/84-bodied JDAMs and Paveways, KABs,
the LS-6, Maverick, HARM, Kh-31P) carry their explosive charge: the blast overpressure at the scaled distance and the
fragments decide the damage against each target's protection — a truck dies to a near miss at 20–25 m, a BMP within
~13 m, a tank only to a near-direct hit (or a Maverick's shaped charge), a bunker to a heavy direct hit; cannon fire
hurts by calibre (light armour from 25 mm, a tank hardly at all). Bursts throw a fireball, dust and debris and dig a
crater; wrecks burn and smoke for minutes and cook off. The GB-250 game bombs keep their simple rules.
**Training · ground attack** automatically configures a bombing run; **Ground strike · return to base** adds
an air patrol and a destructible air-defence truck. The truck observes nearby aircraft and fires short bursts of
visible, avoidable tracers, with terrain obstruction and a protected base/service area. Destroying it stops new
fire; rounds already airborne continue to their impact or expiry. A near-tracer warning is based on visible
approaching projectiles. The beginner ground range remains unarmed. The strike requires destroying the ground objectives,
then landing and stopping at base. The HUD and
expanded situation map mark the known base and mission coordinates. Ground events are retained in the battle
snapshot; the existing shot-by-shot debrief remains for missiles.

**Career & campaign** (menu): sorties, airborne time, air and ground kills, aircraft lost, ejections, landings and
missions completed are kept in the browser. **Operation Northern Shield** runs nine missions in order (radar, live fire,
dogfight, BVR, refuelling, escort, SEAD, convoy strike, airspace defence); completing one opens the next.

**Photo mode** (**⌥P / Alt+P**): the world pauses, the HUD goes; the camera orbits the jet, any other aircraft or the
tanker (mouse, wheel, **5** next aircraft) or flies free (**B**, then the flight keys). **F2** saves a PNG of the view.
**3D replay** (**⌥B / Alt+B**): the last 10 minutes recorded at 10 Hz (attitudes, gear, missiles with their trails)
played back through the models with the same camera — **P** play/hold, **← / →** 5 s, **− / +** speed (¼× to 4×).

**Sound:** separate volumes for engines & flight, weapons & effects, warning tones, voice and music. The music is
generated (no recordings): a calm pad in the menu and in cruise, a driving layer when hostiles are near or missiles
fly. A supersonic aircraft's Mach cone sweeping over the camera is heard as a sonic boom (the N-wave's double crack,
weaker and duller with distance).

**Airfields:** besides the home base, Northfield (50 km north, runway 03/21) and Southfield (50 km south, 34/16), each
with lights, PAPI, ILS and ground service; a runway start can choose any of them. Each is a whole base: a parallel
taxiway with high-speed exits and hold-short bars, run-up pads with blast deflectors, an apron with marked stands and two
maintenance hangars, six hardened aircraft shelters on spurs, the control tower, operations blocks and fire station, a
fuel farm in its berm, a turning surveillance radar, windsocks, sandbagged gun pits and a perimeter fence, blue taxiway
lights. Taxiways and aprons are pavement for the wheels; the buildings are solid. Jets stand parked on the stands and
before two shelters. At night the offices' windows, the tower cab and the apron floodlights light up. Bombs and shells
bring the buildings down (a hardened shelter needs a 2000 lb direct hit or four 500 lb ones; a parked jet or a fuel tank
goes up in flames): rubble, fire and smoke, and the ruin is what an aircraft then meets.
**Carrier qualification · F-35B:** a Queen Elizabeth-class carrier (284 m, its ~70 m-wide flight deck 22.3 m above the
sea, a ski-jump rising 6.4 m over the last 44 m, two islands) steaming at 23 kn. Take off on full afterburner off the ski-jump; land in STOVL mode — near the ship the hover
holds the ship's speed (HUD: HOVER · SHIP REL) — and stop on the deck. The deck is moving ground for the gear.
**Landing damage:** over the gear's sink limit the gear is damaged (it stays down until serviced); 1.5× over, or a strut
driven through, it collapses. The airframe's belly, tail, wingtips and nose scrape the ground instead of exploding: a
gear-up landing slides to a stop, damaged; over 5 m/s into the ground, or sliding faster than ~100 m/s, it breaks up.
A slow, shallow, wings-level arrival on the water is a survivable ditching.

**Drop tanks:** the F-16C hangs two 370 gal wing tanks (stations 4 and 6, 1120 kg each) and a 300 gal centreline tank
(908 kg) — presets `air-to-air · tanks` and `ferry`; its SEAD and strike presets carry the wing tanks. They are hung
full (the menu's fuel is the internal fuel), feed first, add weight, drag and radar reflection, carry a 7 g carriage
limit (the HUD warns OVER G — the flight controls still give 9 g, the limit is the pilot's), and go with an emergency
jettison, fuel and all. The other types carry no drop tanks in service.

**Air-to-air refuelling** (**Training · aerial refuelling**): a KC-135R tanker on a racetrack
at 6 km and ~720 km/h with a flying boom and a drogue pod under each wing. Boom receivers (F-16C, F-22A, F-35A) hold
the receptacle steady in the boom envelope (22–38° below the tanker, ±12°, 9.5–15.5 m out) and the boom operator plugs
in after 1.5 s; probe receivers (F-35B, Su-57, J-20) fly the probe into a basket at 0.5–3.5 m/s and push the hose in
1.5–7 m. The HUD boxes the tanker and gives the state and the moves to the contact position (UP / FWD / RIGHT in
metres, closure). Fuel flows at 1400 kg/min by boom, 900 kg/min by drogue; flying into the tanker wrecks the jet. The
Su-27S has no refuelling.

**AI tactics:** inside ~3 km the bots fly basic fighter manoeuvres on what they observe — a break into an attacker on
their six and the scissors when it overshoots, high and low yo-yos to manage closure behind a turning target, lead and
lag pursuit, a lead turn before a head-on pass and a two-circle fight after it. Beyond visual range a pair on one
target brackets it (±30°), a long radar shot is lofted, the support is flown on the crank, and an incoming missile
still far off is dragged (turned cold) before the beam and the break. Rookies only break and pursue.

**Precision strike and SEAD:** guided air-to-ground stores carried in service. The F-16C, Su-27S, Su-57, J-20, F-22A
and F-35A/B have strike presets (SEAD, laser strike, JDAM strike, Maverick, strike); internal bays take the bombs that
fit them (GBU-32 / GBU-12 in an F-35, LS-6 in a J-20) and open for the release.
**Z** (weapon) picks the store type in A/G mode; **5 / ] / [** picks the target, and the HUD shows what the store's
guidance has: GPS (coordinates set at release), laser (the F-16C / Su-27S carry a 210 kg targeting pod, the F-35
and Su-57 an internal sensor; the laser fires while the bomb falls and the pod can see the target within 40 km),
anti-radiation (AGM-88 HARM, Kh-31P: homes on a transmitting radar and, if it goes silent, flies on to where it last
heard it) and TV (AGM-65 Maverick, locked before launch, it leads a moving vehicle), with range and IN / OUT OF RANGE.
Guided stores fly with gravity, Mach-dependent drag, a rocket or ramjet motor, and proportional-navigation steering
limited by speed; the long-range ARMs loft.
**SAM sites:** an SA-11 battery (search radar, TELAR with its tracking radar, launcher; 3–35 km, up to 22 km high)
and an SA-15 (one vehicle, 1–12 km). The search radar sweeps; detection respects the radar horizon (4/3 Earth) and
terrain, a Doppler notch (a fighter beaming the radar hides), and jamming. The tracking radar guides semi-active
missiles fired in salvoes; chaff can break its track. Destroying the tracking radar ends guidance. Warned of an
anti-radiation missile, a crew may shut its radars down for 25–45 s. The RWR shows SAM search, lock and launch.
**SEAD · open the corridor** (both systems ~50 km ahead; destroy every SAM radar within 400 s) and
**Strike · stop the convoy** (four vehicles driving across the front under an SA-15; destroy three before they get
through) use these. **Close air support · stop the breakthrough** puts a mechanised battalion on the move ~35 km ahead
(T-72B3, T-90AM and T-80U tanks, BMP-2s, BTR-82As, a Shilka, trucks) with a battery firing behind it (2S19s and BM-21s
in sandbagged and HESCO-walled positions, command bunkers) under ZU-23 gun pits — optically laid 23 mm, 970 m/s — and an
SA-15: destroy eight armoured vehicles and four guns before the column breaks through. The battery really fires: 152 mm
rounds and Grad ripples fly ballistic arcs onto the friendly line the column is driving at, scattered about their aim,
and hurt what they land beside — lose the whole line and the mission fails. Turrets traverse at their real rates: the
column's scan about the bow, the howitzers lay on their target, the ZU-23 and the Shilka swing onto the aircraft they
engage.

The cockpit MFDs use the same picture. Bottom right: RWR emitters and threat directions. **Sound & voice** in the
menu controls volume and local English voice calls, including urgent threats and low/empty countermeasures.
Warning tones and HUD messages remain available when no local English voice is installed. IR preparation,
search, tracking and lock have distinct sounds.

Damage affects individual aircraft parts rather than one health pool. A failed engine or lost wing need not end
a flight; fires, later crashes and pilot ejection are separate events. Recent hits show the affected side of your
airframe and damaged part names, with a brief screen-edge cue and an available local voice call. These describe
the impact on your aircraft, not a hidden attacker's bearing. F-35B and J-20 have no cannon in the current catalogue.
Combat bots use identified observations, retain supported assignments and move through caution, defence,
disengagement and reassessment states. Close combat adds approach, merge, extension and search phases; a lost
contact requires reacquisition. Chase/patrol remain flight exercises.

**Wingman combat** starts a cooperative encounter with one wingman. **⌥C / Alt+C** opens its command card:
**1** rejoin, **2** attack the selected identified air contact, **3** cover me, **4** hold fire, **5** free engagement.
Use **← / →** or the recipient buttons to choose one pilot; **0** selects all wingmen. **6** requests return,
ground service and another take-off. Orders go to the selected available friendly combat pilots. Each pilot
reports its accepted order, assigned contact and actual status; unavailable observations mean waiting. A
**RADIO UNAVAILABLE** row does not reveal live fuel, ammunition or activity. Immediate defence and already
launched missile support take priority. Bots distribute assignments, avoid firing through observed teammates,
and conserve ammunition when a friendly missile is already committed. Formation and cover use their own
observations of the leader. Short, rate-limited radio calls acknowledge orders and report contacts, defence,
lost contact and return status; urgent threat warnings take priority over routine wingman chatter.

Only friendly combat wingmen receive automatic recovery plans. Low fuel, exhausted ammunition or significant damage
can request a return; accepted returns wait for current defence/support, then fly an approach, land, stop for
the existing ground service and attempt another take-off. On successful departure they resume their previous
orders. This uses normal flight and damage physics throughout: an approach may go around or fail, fuel may run
out and detached structures cannot be repaired. It does not respawn the aircraft, and successful recovery is
not guaranteed for every aircraft, position or damage state.

Three air missions add scheduled reinforcements and explicit objectives. **Escort · protect the mission aircraft**
requires the unarmed friendly aircraft to reach its 30 km exit within 200 seconds; its observed marker is labelled
**ESCORT**. **Airspace defense · two waves** requires clearing both waves within 180 seconds while staying in
the 25 km defence area; 12 continuous seconds outside fails the mission. **Border intercept · stop the raiders**
requires destroying both incoming mission aircraft before either crosses the boundary, within 120 seconds;
destroying their fighter escort alone is insufficient. **Tab** shows the briefed exit, area or border. HUD notices
announce reinforcements and results; clearing the first wave alone does not finish a multi-wave objective.
These briefed markers do not reveal unobserved aircraft positions.

The menu offers radar, helmet, missile, cannon and defence training, plus **datalink**, **alternative launch mode**
and **contact identity** exercises. Loadout checks enforce each exercise's equipment requirements. Dogfight,
Beyond visual range and seeded custom encounters support AI wingmen. **Enter** restores the chosen fit and restarts.
After an encounter completes or the player is lost, **Encounter debrief** shows recent releases, rejected launches
and outcomes; full outcomes are withheld during the encounter.

Once the encounter completes, fails or the player is lost, **Open tactical replay** below the debrief opens
**ENCOUNTER REPLAY**, even if no missiles were fired. Use **Play / Pause** or drag the time slider through a
north-up 2D map. **Full battle · retrospective** shows recorded post-encounter truth; **Player observations**
recreates your recorded contacts and warning bearings without filling in missing contacts or hidden weapon
outcomes. **Close** or **Esc** returns to the paused menu. Replay is unavailable while an encounter is running.

Change game missile behaviour in `data/combat/missiles.json`, equipment/observation settings in
`data/combat/aircraft.json`, general rules in `config/combat.json`, and controls in `config/controls.json`.
See [the combat controls and training guide (中文)](docs/combat-guide.md).

### Online battles (multiplayer)

Up to 8 players fly against each other: free-for-all, a 1 v 1 duel, or team deathmatch (blue from the home base's
side, red from Northfield's; the host's machine can fill each side with AI aircraft) — or together against the host's
AI in a co-op mission (airspace defence, escort, border intercept, flight against flight, BVR, dogfight, custom,
CAS, SEAD, convoy strike). **Air & ground battle** adds defended columns and airfields: blue at Southfield, red at
Northfield, starting airborne 10 km ahead of each field. Air kills and destroyed enemy ground targets/buildings score;
the host confirms ground damage and replicates vehicles, SAMs, AAA, artillery and ruins.
Every machine flies its own aircraft and its own missiles and rounds; a hit on someone
else's aircraft is sent to that player's machine, which checks it against where its aircraft really was and applies
the damage, so every machine shows the same damage and credits the same kills. A small relay keeps the room, the score
and the chat.

On a LAN, one machine runs the relay and serves the game:

```
npm run server       # the relay, ws://<this machine>:8787 (the terminal prints the LAN addresses)
npm run dev:lan      # the game for the other machines: http://<this machine>:5174
```

In the menu, **Online battle**: a callsign, the server (`ws://<relay machine's address>:8787`), then **Create room**
(mode, kills to win, time limit, weapons, identification, start altitude, respawn delay; the room flies in the menu's
weather) or a room code and **Join** (**Rooms on this server** lists the open rooms). **Fly online** enters the room's
game at an air start. In flight: hold **Tab** for the score (a tap still turns the situation map), **Enter** to talk
to the team, **⇧Enter** to everyone. After a loss the menu comes back once the respawn delay has passed. The room's
creator hosts it; if the host leaves, the room ends. Online the world cannot pause (P, photo mode and the 3D replay are
off) and online flights do not count toward the career. `npm run dev:lan` also serves the personal-use models in
`public/models/private` to the LAN.

For internet play, each pilot runs their own game copy and enters **`wss://flight-simulator-relay.moraxc.workers.dev`**
in **Online battle → Server**, then creates a room or joins the same room code. This public relay was deployed and
verified with two real game pages on 2026-10-07.
The Cloudflare Worker routes `/room/<CODE>` to one Durable Object; it hosts only the relay, never the game or models.
`npm run relay:dev` runs it locally at `ws://localhost:8788`; `npm run relay:check` prepares a deployment without
uploading it. Account login and deployment are separate: see [relay setup and costs](docs/multiplayer-relay.md).

The desktop app's Online section offers **Start LAN hosting** and displays the addresses friends can enter. It uses
port 8787 when available, otherwise an available port; **Stop LAN hosting** closes its rooms. Friends run their own
game copy (or use the separately enabled Vite LAN server). The desktop relay does not serve game/model files.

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

## Aircraft interiors

In **Quick Fly → Inspect interior**, drag to orbit, scroll to zoom and right-drag to pan. With the
viewer focused, use the arrow keys and **+** / **−**. The cutaway slider takes the aircraft from
intact skin to exposed structure. Switch views to inspect a wing, the cockpit and its instruments,
or the powerplant. In **Landing gear**, select the nose or main gear and scrub through its travel.
**Nose wheel well** looks up through the open doors, before they close again on the Su-57.

All seven aircraft use their own exterior models and cockpit layouts. The internal frames and
powerplant are illustrative game art, not engineering references. The offline viewer loads these
parts on demand; switching aircraft here does not change the flight setup. **Esc** returns to the menu.

## Flight challenges

In **Quick Fly → Flight challenges**, select any of the seven aircraft, a course and **Start challenge**.
The amber ring is next; blue rings preview the route. Follow the flight-path marker through the centre,
not the nose cross. An arrow points back to a gate outside the view. One missed gate is allowed, but
the final gate is mandatory. Each course starts in the air with fixed weather, 35% fuel and no external
load, without changing the setup for regular flights. Autopilot, rewind and random failures are off.

| Challenge | Goal | Points |
|---|---|---|
| Coast sprint | Follow eight turns and gates along the coast in 110 s. | 700 for accuracy, up to 300 for time (full bonus at 72 s or faster). |
| Ridge rhythm | Climb from 840 m to 2,270 m and descend through eight gates in 155 s. | 700 for accuracy, 300 for crossing at 650–780 km/h **true** airspeed (351–421 kt). |
| Dusk arrival | Start on final, gear down. Fly three gates, land on runway 36 and brake to a full stop within 115 s. | 450 for accuracy, 100 for stopping, 150 each for sink rate ≤2 m/s, centreline error ≤3 m and touchdown 150–450 m past the threshold. |

**P** pauses. **Enter** restarts the same course, **Alt+B** opens 3D review and **M** goes back to the
menu. Best completed scores are saved locally per course and aircraft; faster times break ties.

## Solo flight test

Pick an aircraft in **Quick Fly → Flight test & review**, choose a return route and click **Start test flight**.
This uses the selected aircraft, fuel, start and weather, with no other aircraft and a flight-only HUD.
An air start places you 12 km from the selected departure threshold on your chosen inbound heading.
Use **Fly** instead to launch the selected mission. All seven aircraft share the following controls:

| Default key | In the simulator |
|---|---|
| B, then Alt+M | Enter the cockpit and cycle the right display through navigation, engine and flight data. With the pointer released (Esc), click a page or the NAV header's **DEST** and **AP** keys. Click outside the displays to recapture the mouse. |
| Alt+N | Select the departure field, an alternate or no destination. Changing it cancels the planned route and disconnects autopilot. |
| Alt+A | Engage cruise autopilot for the selected leg at current altitude. Control throttle yourself. Steering with the mouse, keys or a stick takes over; holding C to look around does not. |
| Backspace | Retry the last 10 seconds of eligible solo free flight. You take the controls. Fuel, elapsed time, weather, icing and wear do not rewind. Not available online, in campaigns or after a loss. |
| Alt+B, then Tab | Open 3D replay and switch between flight traces, comparison when available, and camera only. Use P to hold and ← / → to seek. |

**Routes.** A via route changes to the homeward leg as you pass the intermediate field. Heading and distance
refer to the current leg; time and arrival fuel estimate the remaining straight legs at current airspeed,
mean wind and fuel flow, excluding turns, descent and approach. Autopilot is for cruise only, not terrain
avoidance or automatic landing. It requires at least 120 m above terrain and 85 m/s equivalent airspeed
and releases within 1.2 km of the final field. Start your descent and take over for the approach.

**Review.** Repeat the same solo start to compare with the previous run, or retry and compare against
the discarded segment. The reference stays in memory. Replay plots true airspeed, altitude, angle of attack,
load factor, throttle and both stick axes. The last runway landing shows sink rate, centreline error,
touchdown location and rollout, with a four-goal score and one practice cue.

**Handling and conditions.** In Settings → Controls, Stabilized Mouse Aim smooths small corrections at
the physics rate without delaying the pointer. It also blends the handover from pitch keys over 250 ms.
Direct skips that blend. Zoom sensitivity
scaling is independent. Full Real, free look and hover retain their own inputs. Sustained overload or
overspeed can accumulate airframe wear. Engine heat, compressor stalls, electrical and hydraulic failures
are optional and offline only. In **Weather & time**, manual weather stays fixed; fog, showers and storms
evolve offline with a 12× solar clock, wet runways and possible icing in cold cloud. These are gameplay
approximations, not aircraft operating limits or real-world training data.

## Controls

| key | action |
|---|---|
| Mouse | Mouse Aim: aim direction · Full Real: virtual stick (offset from centre) |
| \ | toggle Mouse Aim / Full Real (Full Real: a centred stick commands about 1 g as a g-command fly-by-wire does — in a bank you pull to hold altitude) |
| R / F | throttle up / down (beyond 100 % = afterburner) |
| A / D · Q / E | roll · yaw (override the instructor in Mouse Aim) |
| W / S (or ↑ / ↓) | stick forward / back: nose down / up. In Mouse Aim the keys and the mouse work together: a held flight key takes over its own axis (W/S pitch, A/D roll, Q/E yaw) and the instructor flies the others toward the mouse aim; with W/S or Q/E the aim point travels with the nose (the mouse can still move it), so nothing snaps back on release; after A/D the jet rolls back to the mouse aim |
| C (hold) · right mouse | free look (aim stays frozen) · zoom in / out |
| Comma (,) (hold) | follow a fresh visual contact with the camera; release after contact loss to reacquire |
| B | cycle view: chase / cockpit / fly-by |
| T · ⌥T / Alt+T | missile follow / return · next own missile in flight (B also returns) |
| ⌥W / Alt+W · ⌥J / Alt+J | weapons and fuel inventory · press twice within 3 seconds to jettison external ordnance |
| ⌥G / Alt+G · Space | air / ground weapon mode · release one store in A/G (Z picks the store type; a bay opens first) |
| ⌥R / Alt+R | start / cancel 30-second ground service while stopped on the base runway at idle |
| ⌥C / Alt+C | wingman command card; ← / → selects a recipient, 0 selects all, 1–5 issues combat orders, 6 requests return/service/take-off |
| ⌥E / Alt+E | air-contact management; filter, click or use ← / → to select an observed contact |
| G · Y · H | gear · flaps · speedbrake |
| K | STOVL mode (F-35B, below ≈ 460 km/h): doors open, lift fan engages and the nozzle swivels down over 8 s. Slow, it hovers: W/S A/D move (ground speed), R/F climb / descend, mouse or Q/E turn, let go = hold position; descend with F to touch down softly. Vertical take-off: runway start, K, wait for the conversion, hold R. Hold W (or push the throttle) to accelerate out; K again above ≈ 300 km/h returns to conventional flight (refused while hovering — the jet would drop) |
| L | AoA limiter on/off (Su-27, Su-57, F-22; F-16, F-35A/B as a game override — their real FCS has no such switch): with it off, the aft half of the stick pulls through the limit — Cobra: full aft stick (Full Real stick, or hold S / ↓ in Mouse Aim) below the entry speed the HUD shows (≈ 450–560 km/h at low level; faster, the G limit still caps the pull); centring the stick recovers (add afterburner; with the limiter on, the F-22's and F-35's α above 30° also needs the aft half of the stick, so a centred stick brings the nose down); the HUD suggests L after a full aft pull against the limit |
| X | both wheel brakes; holding F at idle on the ground also brakes both wheels |
| `.` · `/` | left / right wheel brake independently; use one side to tighten a taxi turn |
| ⌥X / Alt+X | parking brake on / off when stopped. A runway start sets it; pressing a brake key or advancing past 70% dry throttle releases it |
| Shift+X | deploy the drag chute during rollout or release it (Su-27, Su-57 and J-20). Braking both wheels still deploys it automatically; one pedal alone does not. A released chute needs ground service |
| ` | debug panel (live data, coefficient breakdown, forces, FCS, live tuning, strip chart) |
| P · U | pause · HUD units (metric ↔ imperial) |
| Enter | respawn |
| 5 or ] · [ · ⌘F | next / previous contact in the selected source · request/release lock (TWS selection is separate from STT). Normal starts use TWS and enable a fitted helmet sight (`config/combat.json` `player`); some training scenarios override this |
| O | radar on / off (off: no own radar updates; a fitted active jammer can still reveal its direction) |
| J | weapon bays open / close (F-22, F-35, Su-57, J-20; automatic during launch; closing a queued bay cancels launch) |
| Z · Shift · left ⌘ | select missile · prepare/cage seeker · launch when this mode is ready with a tap of ⌘ (the first also prepares; internal bays open automatically) |
| ⌥Z / Alt+Z | cycle available launch modes: NORMAL / BORESIGHT / DATALINK / LOAL / HOJ |
| left mouse | hold to fire the fitted cannon; the click that captures the mouse does not fire |
| 1 · 2 · 3 · 4 | radar display range · mode · ACM in / out · wide/narrow scan |
| ⌥4 / Alt+4 · Tab | 1/3/5 radar scan bars · expand / close the situation map |
| 6 · 7 · C (hold) | fitted radar/IRST/datalink/emitter designation source · helmet sight · look to cue it without steering the aircraft |
| left ⌘ + W / S / A / D · Home | radar scan centre up / down / left / right (a step per press, held = repeat; stops it following the picked target) · recentre and follow again (PageUp / PageDown also move it up / down). The scan is horizon-stabilised and follows a picked or locked target (TGT on the radar page). In fullscreen (on Fly; Graphics setting) the keyboard is locked so ⌘W reaches the game — hold Esc to leave fullscreen |
| V · ⌘X · ⌘C | dispense flares and chaff (hold for single bursts) · periodic release on/off · automatic release on detected threats on/off |
| 0 · ⌥V | flare/chaff/mixed · single/burst/periodic program |
| 8 · 9 | ECM on/off · deploy/cut towed decoy (fitted equipment only) |
| I | use a fire extinguisher |
| ⌃E (twice within 2 s) | eject: the seat fires up the jet's vertical axis, the canopy opens after 1.6 s (below 4.5 km; a high ejection free-falls to that height) and the camera follows the pilot down; the jet flies on uncontrolled. Enter respawns |
| N | sound on / off (engine, airflow and warnings; volume and local English voice settings in the menu) |
| (menu) | Training, quick battles or custom encounters with 1–4 opponents; per-station weapon/equipment fits; only sensor observations appear as HUD contacts |
| Esc / M | menu during a flight (pauses; pick another aircraft or spawn and Fly), again to go back |
| wheel, + / − | camera distance |

**Menu → Controls** sets the control mode, HUD units, mouse sensitivity and Y inversion, field of view and chase
distance, and rebinds every action: two keys and a gamepad button each (click, then press the new key — chords with
⌘ / ⌥ / ⌃ / ⇧ work; a key taken from another action moves). Choices are kept between sessions (localStorage) over
the defaults in `config/controls.json`; the desktop app, which has no editable config, is set up the same way. The
menu also remembers the last flight's aircraft, encounter, spawn and opponent settings, and each type's loadout and
fuel. The combat keys follow a War Thunder layout (radar 1–6, Z, V, B, left ⌘ for missiles, right mouse zoom). In the
browser ⌘W and ⌘Q cannot be held back, so leaving a flight asks first.

**Gamepads, joysticks, throttles and pedals** (browser Gamepad API; a device appears once one of its buttons is
pressed): assign roll, pitch, yaw, throttle, left/right toe brake and head (look) axes by moving them in **Controls**, with invert and a dead
zone; a stick and a separate throttle work together (an axis remembers its device). A deflected stick axis takes over
its axis as a held key does — in Mouse Aim the aim rides with the nose, in Full Real it is the stick; the throttle lever
spans idle to full afterburner and is taken when it moves, so R / F keep working; the head axes look around while
deflected. Defaults suit a standard (Xbox-layout) pad: left stick pitch/roll, right stick look, LB/RB yaw, RT cannon,
LT missile, A lock, B countermeasures, X weapon, Y view, D-pad throttle and contacts.

**Handling:** keyboard pitch, roll and yaw build from the applied stick at the physics rate. In Full Real, releasing
a key blends back to the current joystick or mouse position. On the ground, the HUD shows speed relative to the
runway or moving deck; at taxi speeds it also shows nose-wheel angle and left/right brake line pressure. Steering
senses nose-wheel contact, with travel limits and high-speed authority from each aircraft's gear data. Steering
rate and brake pressure response are shared simulator estimates, not measured aircraft specifications.
Separate wheel meshes follow tyre spin, steering and strut compression. The F-22A model combines the tyres
and legs in the same meshes, so its struts compress but its tyres do not rotate separately.
Speedbrake indication, wind noise and buffet follow actual actuator travel, including during retraction.

**Language:** English or 简体中文 (menu, top right; the browser's language picks the first time). The menu, panels,
HUD messages, mission text, replay and the voice (a local Chinese system voice when one is installed) follow it;
pilot abbreviations (CAS, AGL, STT, TWS, RWR…) and the cockpit's own displays stay as in a real cockpit.

**Weather & time** (menu): time of day (the sun for 35° N near an equinox — dawn, day, dusk and a moonlit night with
stars, the eye adapting to the light), cloud cover and base, surface wind and its direction, and turbulence. The
wind grows through the boundary layer (×1.9 at 1 km, veering 20°) and toward the tropopause (×1.6 more near 11 km);
air starts preserve the chosen true airspeed (a headwind costs ground speed, a crosswind changes the ground track),
the clouds and parachutes drift with it. Turbulence follows MIL-F-8785C's Dryden form (light / moderate / severe),
each aircraft with its own seeded gusts.

**G effects** (on by default, Controls): the pilot (G-suit, straining) greys out from ~6.5 g, blacks out from ~8.8 g
and loses consciousness after ~2 s of black-out or above ~10 g — ~12 s with the stick let go, then ~6 s of returning
vision; sustained high g tires the pilot and lowers every threshold; red-out below −1.5 g.

**Landing aids:** with the gear down the HUD shows ILS cross-pointers (localizer and 3° glideslope) for the runway
end ahead with its distance, and an approach-α bracket beside the flight-path marker (on speed when the marker sits
in it). The airfield has edge, threshold, end and approach lights and a PAPI each end (white over red = on the path).
Ground proximity calls "Pull up" and "Altitude". **⌥S** starts the engines (about 30 s to idle; an airstart from ~430
km/h relights a flamed-out engine faster) and shuts them down stopped on the ground; **⌥O** opens and closes the
canopy at a standstill. **Runway · cold and dark** starts with the engines off and the canopy open.

The stall warning sounds 3° short of each type's maximum-lift α at the current Mach (from its own aerodynamics: 34–38°
at low Mach, 25–30° transonic); behind an α limiter it stays quiet.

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
Personal-use models, included in the repository: the SAM vehicles, the Shilka, the Ural truck, the warehouse, the KC-135R,
the carrier, the guided bombs and the HARM, the tanks, BMP-2, BTR-82A, 2S19, BM-21, ZU-23, KamAZ Typhoon, the airfield
equipment and a fortification kit come from Sketchfab downloads (mostly game rips) converted by
`tools/sketchfab/convert-private.py` into `public/models/private/`. All 29 converted GLBs are tracked in Git; the
directory name is historical. If a file is missing or fails to load, its procedural stand-in is drawn. Sources,
hashes and licence restrictions are in `ASSETS.md`; original downloads remain in the gitignored `vendor/` cache.
