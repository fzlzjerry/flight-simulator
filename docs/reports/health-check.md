# Health check — 2026-10-05

A check of every layer for bugs and improvements. The baseline was clean: `tsc --noEmit` 0 errors, `eslint .` 0
problems, 660 tests passing, `npm audit` 0 vulnerabilities, every shipped model credited in `ASSETS.md`. So what was
left were logic and runtime faults the headless tests do not reach. The render and app layers have almost no tests.

## Method

- **Code audits.** Three read-only audits covered (1) the physics core and the Mouse-Aim control layer, (2) combat
  and the AI, and (3) the app, rendering, UI, audio, input and the desktop app. Every finding was traced through its
  callers. The ones kept below were either confirmed in the code or reproduced; two were dropped or downgraded (see
  *Not changed*).
- **The real app, headless.** The app was run in Playwright's Chromium headless shell (Metal, no window, no focus
  taken) against the dev server. The runs covered:
  - all seven aircraft;
  - aircraft switches and encounter restarts, counting `renderer.info.memory`;
  - a soak of 4 × 80 s of a four-against-three fight;
  - frame cost at the user's display: 3440×1300 CSS px at DPR 2, ratio fixed at 1.36, giving a 4678×1768 buffer;
  - a CPU profile of the physics.
- **Baseline.** "Before" is the same scripts run against a worktree of `bc911c8`, served side by side, so both builds
  ran the same scene.
- **Commits.** Each batch was committed with regression tests that fail on the old code (14 new tests; 674 in all).

## Results

| | before | after |
|---|---|---|
| F-22 + 2 Su-27 bots, average / p95 frame | 24.3 / 26.0 ms | 13.5 / 15.3 ms |
| F-16 alone, average frame | 13.3 ms | 13.5 ms (same: noise) |
| worst frame after Fly with opponents | 264 ms, then 125 ms | 49 ms |
| physics per frame, 7-aircraft fight | 3.2 ms | 2.0 ms |
| GPU geometries after 6 encounter restarts | +76–88 each time | flat (508) |
| test suite | 660 tests, ~36 s | 674 tests, ~31 s |

The headless shell reads 12–20 % slower than current Chrome or Electron (`docs/reports/render-performance.md`).

## Fixed — rendering, app, UI (batch 1)

- **The HUD drew things behind the camera, mirrored through the centre.** With the reversed depth buffer, a point
  behind the camera projects to a depth just below 0, which passed the `|z| ≤ 1` test. The nose cross,
  flight-path marker, ladder, aim circle, seeker circle, gun lead and helmet box all appeared ahead of the jet. This
  happened in reversals, when looking back and in the fly-by view; a stray FPM is visible in the "before"
  screenshots. `Hud.project` now rejects in camera space.
- **GPU memory leaked on every aircraft switch, respawn and launch.**
  - `AircraftVisual.dispose()` only detached the root. The cockpit shell (including its 10 canvas textures), the
    pilot figure, procedural parts, cloned materials and the afterburner and vapour meshes were never freed.
  - Every launch rebuilt the store meshes with a new pylon geometry.
  - three.js keeps a geometry's buffers and vertex arrays until `dispose()`, so garbage collection cannot reclaim
    them.
  - `render/dispose.ts` now frees what an object owns and skips what is marked shared (the model file's geometry, the
    missile caches); pylons are cached.
- **Esc/M while a new aircraft was loading** let the new flight start unpaused behind the menu. Enter in that window
  armed the old jet with the new type's loadout and threw. Input now waits while the model loads, and the spawn choice
  is recorded only after the swap.
- **Audio kept playing in a hidden tab, with warning tones latched on.** Animation frames stop when the tab is
  hidden; the audio context did not. It is now suspended while the page is hidden.
- **Terrain worker race.** A chunk evicted while its worker job was still pending could be requested again. Both
  replies then built meshes, and one was orphaned, visible and frozen to the camera. Pending chunks are no longer
  evicted, and a second reply is ignored. Eviction also no longer frees the index buffer every chunk shares (it was
  re-uploaded on the next frame).
- **The HUD canvas ignored display changes.** Dragging the window between the Retina display and the ultrawide left
  a 2× (about 20 MP) HUD redrawn every frame, or a blurry one in the other direction.
- **Effects ran on while paused.** Wingtip trails expired, flames flickered and the sea moved. Effects now follow a
  world clock that stops with the flight.
- Smaller fixes:
  - A failed bot model load is reported instead of leaving an unhandled rejection.
  - A new display no longer saves an untested resolution ratio.
  - The resolution controller's stall filter actually works with the 100 ms frame cap.

## Fixed — combat and AI (batch 2)

- **A lock requested on a contact that died stayed pending forever.** `Sensors` cleaned up `selectedId` and the
  IRST lock but not `requestedId`. A bot's `lockPending` then stayed true, so a Su-27 never locked again and fought on
  R-73s alone. The request is now dropped with the contact.
- **One collision raised an event every physics step.** The two wrecks fly on through each other, and a head-on merge
  produced 13 events. Each event played a sound and created four sprites, and the flood pushed real hits and kills out
  of the 256-entry event buffer. A collision now raises one event, only when it does damage.
- **Friendly hits took the kill credit.** Any hit overwrote `lastDamage`, so a bandit grazed by its own wingman after
  the player's missile crippled it gave the credit to that wingman, which counts nothing. A friendly hit no longer
  replaces a hostile's recent one.
- **Unarmed bots never got away.** Once out of missiles and rounds, a bot ran, lost sight of its opponent (its blind
  cone aft) and turned back toward the last sighting. Then it saw the opponent, disengaged, and repeated this for the
  rest of the fight. It now keeps running: about 17 km of separation after 40 s, where it was about 11 km.
- **Helmet-sight training counted the wrong round.** Qualification was keyed by missile type, so a second AIM-9X fired
  straight ahead completed "hit 25°+ off the nose". It is now keyed by the round. Defense training also counted flares
  dispensed before the warning.
- **A damaged engine stayed as hot as an intact one.** The plume was summed over all engines and scaled by the
  healthiest one, and IRST used no damage at all. Each engine's plume is now weighted by its own health; a twin with
  one engine destroyed shows half its plume.
- **No warnings for the own side's launches.** A wingman ahead of the player went defensive on the player's AIM-120,
  and automatic dispensing fired at it. A real pilot knows a friendly launch from radio calls and the datalink.

## Fixed — flight control (batch 3)

- **Mouse Aim planned gear-down turns for the clean 9 g limit.** The FCS holds 4 g with the gear down, so the
  instructor banked to 86° for lift it would not get and lost about 150 m in a 90° turn at 200 m/s. It now plans with
  `Fcs.nzMaxNow`, which also reflects battle damage: 79° of bank, 0–58 m lost.
- **A respawn replayed the last flight's keys.** `MouseAimMixer.reset()` kept the held-key memory, so the first step
  "released" a pull held into the crash and seeded the instructor with it: a 0.95 stick and a g kick at spawn.
- **α̇ jumped when α crossed ±180°**, by about ±1500 rad/s, straight into the FCS's flight-path rate in a tail slide.
  It is now wrapped.
- **Stale FCS state.** Switching from direct back to fbw (debug panel) left the Nz loop's memory 2 g out, which read
  as −38 g/s and kicked the nose up. After a respawn the filtered roll authority and Nz sensing point eased from the
  last flight's values.
- **The debug time scale capped at 3×.** The 12-step budget per frame capped 4× at 3× (1.5× at 30 fps). The budget now
  scales with the time scale.
- **Latent faults no current data reaches.**
  - Multiplier tables of four or more dimensions read only the first three dimensions.
  - A zero-width smoothstep returned NaN.
  - `AimState.pointAt` compared pitch unwrapped. The app wraps pitch every frame in `applyMouse`, so no loop ever
    flipped the view; the method is now right on its own.

## Performance (batch 4)

- **Canopy transmission.** The F-22 model's canopy glass has physical transmission (0.35). A single transmissive
  material makes three.js render every opaque object a second time, at full resolution, into a mipmapped target each
  frame, and compile a second shader program for each of them. That alone took the F-22 frame from 13.5 to 24 ms (791
  draw calls instead of 432). Transmission is now switched off at load. The canopy already gets the same Fresnel
  opacity as every other aircraft, and side-by-side screenshots look the same.
- **Start stalls.**
  - The first frame after Fly compiled 12 programs (264 ms); these were the transmission variants.
  - The bots' first frame compiled their materials and uploaded their textures (125 ms here, up to 2 s inside a
    benchmark).
  - A bot is now compiled (`compileAsync`) and uploaded before it is added to the scene, and the player's textures are
    uploaded during the start.
- **Cockpit only for the player.** Every bot built ten display canvases and per-pixel panel textures nobody sees.
- **Sky environment.** The PMREM is rendered into one reused target. A new texture every 3 s reallocated it and made
  every PBR material re-validate its program.
- **Physics.** The profile showed terrain noise at 27 % of physics time. It was evaluated in every force evaluation
  (ground effect), in every step's crash check (each contact point) and along every sensor line of sight (up to 128
  samples).
  - The terrain now declares an upper bound (`TERRAIN_MAX_M` = 3700 m: plains, hills and mountains at their maximum;
    the highest point found sampling 800 × 800 km is 2886 m). Lines of sight and crash checks above it take no
    samples, and the force model reuses the height within 2 m when more than 50 m clear of the ground.
  - ∂Nz/∂α was asked for three times per step (instructor ×2, FCS), at two force build-ups each; it is now computed
    once.
  - The per-effector damage scales were three regexes inside every force evaluation; they are now computed once per
    step.
  - `MassModel.update` no longer allocates.
- **Smaller changes.** The HUD's notice no longer copies the event list every frame. The frame-statistics sort runs
  twice a second. Frame timing uses the animation frame's vsync timestamp.

## Data, input, platform (batch 5)

- **Radar-missile profiles now follow the catalogue as the IR ones do**: gimbal as catalogued, rejection 0.9 × ccm.
  Commit `2cdaadf` aligned the IR profiles and left the radar ones at older hand values. The changes are:

  | missile | rejection | gimbal |
  |---|---|---|
  | AIM-120C | 0.65 → 0.54 | — |
  | R-77 | 0.40 → 0.45 | 55 → 50° |
  | R-77M | 0.68 → 0.63 | 62 → 60° |
  | PL-15 | 0.72 → 0.63 | 62 → 60° |
  | R-27ER | 0.30 → 0.27 | 52 → 50° |

  The combat tests pass unchanged, and a new test holds all nine missiles to the rule. Lower rejection means chaff
  works somewhat better against the AIM-120C, R-77M, PL-15 and R-27ER, and somewhat worse against the R-77.
- **Towed-decoy kit.** Its 18 kg sat at the body datum, which is the nose tip on the estimated aircraft (the F-35's CG
  is 8.8 m behind it). It now sits at the rearmost nozzle.
- **Trackpad zoom.** Zoom now follows the scroll travel instead of the event count. A trackpad swipe sends dozens of
  events and used to slam the zoom from 0.4 to 4.
- **Desktop app.**
  - `app://` serves files inside `dist/` only; the old prefix test also let through sibling folders named `dist…`.
  - The window can no longer be navigated away, for example by dropping a file on it, and new windows are refused.
  - These changes are syntax-checked, not run here: running Electron would open a window on the user's screen.
- **Start-up failures.** A start-up failure (no WebGL 2, or no readable aircraft file) now shows a message instead of
  a blank page.

## Not changed

- **Releasing ⌘ drops every held key.** macOS sends no keyup for a key released while ⌘ is down, so the input layer
  forgets all keys when ⌘ comes up. Holding S and tapping left ⌘ to fire therefore drops the pull until S
  auto-repeats.
  - Whether macOS resumes a held key's auto-repeat after ⌘ is released decides which fix is right. A grace period
    that keeps keys whose repeat comes back would help if it does, and would hold a released key for a moment longer
    if it does not.
  - This needs a real keyboard to test; a headless browser cannot show it.
- **WebGL context loss.** three.js r186 handles it itself: it calls `preventDefault` on loss and re-initialises on
  restore, after which resources upload again on use.
- **Test-only helpers.** `Battlespace.incoming()`/`visibleMissiles()`, `Missile.sweptHit` and
  `SensorSuite.cycleLock` are used only by tests, as query helpers. They are kept.
- **Weapon candidate search.** `candidate()` runs several times per step per armed aircraft. After the terrain bound
  it is 0.7 % of physics time, so it is not worth caching.

## Still worth doing

- **Split `src/app/App.ts` (1239 lines).** A flight-session object should own start, spawn, menu and pause; the start
  race above came from that state being spread across the class. The tactical and RWR picture builders and the audio
  listener code could also move out.
- **Combat snapshots.** They omit bay doors, seekers and pending launches, the missiles' target estimates and the
  kill-credit state. A network or replay layer would need them.
- **F-16 frame cost.** The F-16 alone at the auto ratio on the ultrawide is about 13.5 ms here (about 11–12 ms in
  Chrome), so the dynamic resolution settles a little below 1.36 at 100 Hz. Where that time goes is in
  `render-performance.md`; this check found no further waste there.

## Follow-up (2026-10-06): radar missile hit rate

> Historical results for the previous game model. The old test file covered only a subset of this table.
> See [the combat overhaul verification](combat-overhaul.md) for reproducible baseline/current runs and the
> updated rules. These percentages are not current acceptance targets or real weapon performance figures.

The radar-profile alignment above made it worse. Lowering the AIM-120C's rejection from 0.65 to 0.54 turned its hits
on a defending F-16 bot into misses. The cause, though, was in the chaff model, measured by a sweep of hundreds of shots
(4 missiles × 7 targets × 4 behaviours × 15–55 km):

- **Chaff always won against small targets.** Against non-manoeuvring targets every missile hit inside its launch
  zone. Against defending bots, chaff took every seeker off any fighter under ~10 m², at any aspect and range, 100 % of
  the time. Doppler rejection was capped at 30 dB × rejection (16 dB for the AIM-120C). A cloud ~12–17 dB brighter
  than an F-16 or Su-57 therefore won even head-on, where a pulse-Doppler seeker should filter out a cloud at rest.
- **A deceived missile never got back.** A missile taken by chaff stayed on the cloud.
- **A missile out of contact flew straight.** One that lost its datalink or the target (a notch) stopped steering after
  3 s, froze its seeker and flew straight.

Changes:

- **Doppler rejection.** 45 dB × rejection at 60 m/s of radial-speed difference; the beam is still where chaff works.
- **Chaff variation.** A repeatable per-cloud factor (±0.6 decades), so near-balance clouds take some rounds and not
  others.
- **Re-acquisition.** A radar seeker goes back to the target once it can separate it again.
- **Inertial coast and seeker search.** Out of contact, the missile flies toward the target's predicted position and
  its seeker searches there.
- **Bot beam error.** Bots hold the beam with a per-missile error by skill (30° / 18° / 9°).

Results against defending bots (regular / ace, 20 and 40 km, 8 shots per cell):

| shot | hits |
|---|---|
| AIM-120C → F-16 (no missile warner: warned only at seeker activation) | 100 % |
| AIM-120C → Su-57 | 50–60 % |
| R-77M → Su-57 | 100 % (better seeker) |
| PL-15 → J-20 | 75 % (regular, 20 km), 0–12 % otherwise |
| AIM-120C → J-20 | 0–12 % (23 dB below the cloud abeam) |
| R-27ER → Su-57 | 0 % (semi-active, notched) |

Before these changes every cell except those against the Su-27 was 0 %. The results are pinned in
`tests/radar-missile-pk.test.ts`.
