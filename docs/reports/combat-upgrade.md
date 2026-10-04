# Combat upgrade verification — 2026-10-04

Implemented on top of the existing uncommitted missile/damage work. No deployment or remote push was performed.

## Behavior and regression checks

The complete suite passes: **32 files, 607 tests**. Lint, TypeScript and the production build pass.

The combat tests cover swept acquisition and expiring observations, SRC/PD clutter differences, dedicated STT
support beyond search range, immediate nose-acquisition requests, passive IRST, two-target TWS launches and channel
limits, permanent channel release after midcourse memory expires, SARH illumination, 50-degree off-axis IR release
and impact, gimbal rejection, internal IR bays, MAWS versus unequipped aircraft, ECM duty/cooldown, finite towed
decoys, countermeasure programs, gun part damage/ammunition, atomic invalid fits and non-omniscient combat AI.

Existing flight physics, handling, stores, damage and missile-energy regressions also pass. Generated aircraft and
weapon JSON Schemas match their Zod sources. Aircraft generation applies the same game equipment profiles as the
checked-in generated aircraft.

## Browser checks

Verified the actual Chrome UI at the normal desktop viewport:

- Per-station ECM selection and the towed-decoy kit were loaded into the running F-16.
- Radar training reached `complete` after a real STT acquisition.
- Helmet sight/limits, radar, weapons, defensive inventory and training text render in chase and cockpit views.
- Radar-missile training: select a 25 km encounter, request lock, prepare, explicitly fire, observe ammunition
  **6 → 5**, `MIDCOURSE`, then **TARGET HIT / COMPLETE** and **KILLS 1**.
- A late firing attempt inside the minimum range displayed `TOO CLOSE` and did not consume ammunition.
- No warning/error entries appeared in the inspected runtime console.

Off-axis interception, multi-target support and defensive signal behavior are verified by headless integration
tests. The browser checks above do not claim exhaustive manual flight testing of every aircraft/loadout.

## CPU cost

Same local machine, five aircraft (F-16/Su-27), fixed seed/initial conditions, one second of simulation warm-up,
300 samples of four 1/240-second physics ticks. Temporary verification tabs were closed for the comparison.

| Scenario | Mean per sample | P95 per sample | Peak live shells |
|---|---:|---:|---:|
| Before upgrade, chase | 1.519 ms | 1.705 ms | 0 |
| After upgrade, chase | 1.492 ms | 1.652 ms | 0 |
| After upgrade, continuous cannon fire | 2.424 ms | 2.923 ms | 1,833 |

The baseline scenario's simulated-frame CPU P95 is within the 15% regression budget. All stress-state positions
remain finite. These are **simulation CPU** measurements, not total browser/GPU frame timings or a universal FPS
guarantee. A matched before/after full GPU-frame comparison was not recorded.

Reproduce the after measurements with `npx tsx tools/combat-benchmark.ts` and
`npx tsx tools/combat-benchmark.ts --stress`; results are written under ignored `tmp/`.

## Model boundary

Missile energy, sensors, ECM, warning coverage, equipment availability and optional retrofits use explicit game
estimates. The current missile is a bounded point-projectile game model. The original six-axis fin/autopilot
proposal is not part of this implementation. The game remains single-player and air-to-air.
