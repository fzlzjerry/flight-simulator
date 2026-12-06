# Performance report

Generated 2026-12-06T10:48:48.425Z by `tools/perf-report.ts` from the same 6-DOF model the simulator integrates.

Level **A** = hard acceptance (|error| ≤ tolerance, normally 15 %); **R** = report only (estimated or ill-conditioned public figure).

## F-16C Block 50 (`f16c`)

| target | level | public value | model | error | pass | detail | source |
|---|---|---|---|---|---|---|---|
| vmax_sl | A | 1.2 mach | 1.167 | -2.7 % | ✅ | M1.167 / 397.3 m/s at 0 m | wiki-f16 (Mach 1.2 / 800 kt at sea level) |
| vmax_11km | A | 2 mach | 1.862 | -6.9 % | ✅ | M1.862 / 549.7 m/s at 11000 m | wiki-f16 (Mach 2.05 at 40 000 ft clean) — 11 km taken as Mach 2.0 |
| stall_alpha | A | 35 deg | 35.000 | 0.0 % | ✅ | CLmax 1.880 at α 35.0° (M0.3) | nasa-tp1538 (CLmax near α 35°) |
| sustained_turn_sl | A | 21.5 deg/s | 21.098 | -1.9 % | ✅ | n=9.00 α=11.5° limited by g | hellenic-manual -1-1 charts as read on f-16.net (21.5–21.75°/s at 9 g, M0.69–0.70, 22 000 lb, DI 0) — secondary source |
| instant_turn_sl | R | 24.9 deg/s | 23.878 | -4.1 % | — | n=7.87 α=18.5° limited by g | hellenic-manual charts (forum reading) |
| climb_sl | R | 254 m/s | 304.961 | 20.1 % | — | best at 315 m/s, γ=75.5° | mason-f16 / usaf-f16: 50 000 ft/min, conditions not stated → report only |
| alpha_limit | A | 25.5 deg | 24.360 | -4.5 % | ✅ | full aft stick at M0.40, 3000 m: mean α over 3–5 s | hellenic-manual (Cat I ≈25.5° at 1 g) |

## F-22A Raptor (`f22a`)

| target | level | public value | model | error | pass | detail | source |
|---|---|---|---|---|---|---|---|
| vmax_11km | A | 2 mach | 2.001 | 0.1 % | ✅ | M2.001 / 590.6 m/s at 11000 m | usaf-f22 ("Mach two class") |
| supercruise | A | 1.5 mach | 1.713 | 14.2 % | ✅ | MIL-power max M1.713 at 11000 m | usaf-f22 (supercruise > M 1.5 without afterburner; Wikipedia quotes M 1.76–1.82) |
| climb_sl | R | 300 m/s | 344.947 | 15.0 % | — | best at 345 m/s, γ=89.0° | estimated (no reliable public figure) — report only |
| sustained_turn | R | 15 deg/s | 14.185 | -5.4 % | — | n=6.55 α=11.8° limited by thrust | estimated — report only |
| stall_alpha | R | 35 deg | 38.000 | 8.6 % | — | CLmax 1.622 at α 38.0° (M0.3) | estimated (est-aero) — consistency report only |

## F-35A Lightning II (`f35a`)

| target | level | public value | model | error | pass | detail | source |
|---|---|---|---|---|---|---|---|
| vmax_11km | A | 1.6 mach | 1.626 | 1.6 % | ✅ | M1.626 / 479.8 m/s at 11000 m | f35-com (Mach 1.6) |
| sustained_turn | A | 10.57 deg/s | 11.555 | 9.3 % | ✅ | n=5.40 α=9.7° limited by thrust | dote-fy2012: the sustained-turn KPP was relaxed from 5.3 g to 4.6 g because the F-35A could not meet 5.3 g → capability between 4.6 and 5.3 g; the midpoint 4.95 g at M 0.8 / 15 000 ft = 10.57°/s is taken (combat weight taken as 50 % fuel) |
| alpha_limit | A | 50 deg | 45.391 | -9.2 % | ✅ | full aft stick at M0.40, 3000 m: mean α over 3–5 s | wiki-f35 (50° AoA limit) |
| vmax_sl | R | 1.06 mach | 1.026 | -3.2 % | — | M1.026 / 349.1 m/s at 0 m | M 1.06 at sea level = the 700 KCAS airspeed limit, not a thrust-limited speed → report only |
| climb_sl | R | 230 m/s | 299.954 | 30.4 % | — | best at 300 m/s, γ=89.0° | estimated — report only |
| stall_alpha | R | 35 deg | 35.000 | 0.0 % | — | CLmax 1.849 at α 35.0° (M0.3) | estimated (est-aero) — consistency report only |

## F-35B Lightning II (`f35b`)

| target | level | public value | model | error | pass | detail | source |
|---|---|---|---|---|---|---|---|
| vmax_11km | A | 1.6 mach | 1.600 | 0.0 % | ✅ | M1.600 / 472.4 m/s at 11000 m | f35-com (Mach 1.6) |
| sustained_turn | A | 10.12 deg/s | 11.072 | 9.4 % | ✅ | n=5.18 α=9.5° limited by thrust | dote-fy2012: the F-35B sustained-turn KPP was relaxed from 5.0 g to 4.5 g → capability between 4.5 and 5.0 g; the midpoint 4.75 g at M 0.8 / 15 000 ft = 10.12°/s is taken (combat weight taken as 50 % fuel) |
| alpha_limit | A | 50 deg | 45.266 | -9.5 % | ✅ | full aft stick at M0.40, 3000 m: mean α over 3–5 s | wiki-f35 (50° AoA limit) |
| vmax_sl | R | 1.06 mach | 1.019 | -3.9 % | — | M1.019 / 346.6 m/s at 0 m | M 1.06 at sea level = the 700 KCAS airspeed limit, not a thrust-limited speed → report only |
| climb_sl | R | 230 m/s | 299.954 | 30.4 % | — | best at 300 m/s, γ=89.0° | estimated — report only |
| stall_alpha | R | 35 deg | 35.000 | 0.0 % | — | CLmax 1.847 at α 35.0° (M0.3) | estimated (est-aero) — consistency report only |

## J-20 Mighty Dragon (`j20`)

| target | level | public value | model | error | pass | detail | source |
|---|---|---|---|---|---|---|---|
| vmax_11km | A | 2 mach | 1.992 | -0.4 % | ✅ | M1.992 / 588.0 m/s at 11000 m | wiki-j20 (Mach 2.0, secondary source) |
| climb_sl | A | 304 m/s | 329.950 | 8.5 % | ✅ | best at 330 m/s, γ=89.0° | wiki-j20 (304 m/s, secondary source; standard assumption 50 % fuel, clean, full AB) |
| sustained_turn | R | 14 deg/s | 12.516 | -10.6 % | — | n=5.80 α=10.6° limited by thrust | estimated — report only |
| stall_alpha | R | 35 deg | 35.000 | 0.0 % | — | CLmax 1.565 at α 35.0° (M0.3) | estimated (est-aero) — consistency report only |

## Su-27S Flanker-B (`su27`)

| target | level | public value | model | error | pass | detail | source |
|---|---|---|---|---|---|---|---|
| vmax_11km | A | 2500 km/h | 2348.995 | -6.0 % | ✅ | M2.211 / 652.5 m/s at 11000 m | wiki-su27 / fomin (2 500 km/h at altitude, M 2.35) |
| climb_sl | A | 300 m/s | 321.659 | 7.2 % | ✅ | best at 330 m/s, γ=77.1° | wiki-su27 (300 m/s; standard assumption 50 % fuel, clean, full AB) |
| alpha_limit | A | 24.7 deg | 25.592 | 3.6 % | ✅ | full aft stick at M0.40, 3000 m: mean α over 3–5 s | su27sk-manual (α limit ≈25° at low Mach, limiter on) |
| vmax_sl | R | 1380 km/h | 1569.214 | 13.7 % | — | M1.281 / 435.9 m/s at 0 m | wiki-su27 (1 380–1 400 km/h at sea level) — the published figure is the 1 400 km/h IAS structural limit, not a thrust-limited speed → report only |
| sustained_turn | R | 17 deg/s | 20.220 | 18.9 % | — | n=7.33 α=11.7° limited by thrust | secondary sources quote 17°/s (conditions unknown, conflicting figures) → report only |
| stall_alpha | R | 33 deg | 35.000 | 6.1 % | — | CLmax 2.178 at α 35.0° (M0.3) | estimated (est-aero) — consistency report only |

## Su-57 Felon (`su57`)

| target | level | public value | model | error | pass | detail | source |
|---|---|---|---|---|---|---|---|
| vmax_11km | A | 2 mach | 1.848 | -7.6 % | ✅ | M1.848 / 545.5 m/s at 11000 m | wiki-su57 (Mach 2.0 at altitude; secondary source) |
| supercruise | A | 1.3 mach | 1.301 | 0.1 % | ✅ | MIL-power max M1.301 at 11000 m | wiki-su57 (supercruise ≈ M 1.3 with AL-41F1; secondary source) |
| climb_sl | R | 330 m/s | 329.950 | -0.0 % | — | best at 330 m/s, γ=89.0° | estimated — report only |
| sustained_turn | R | 15 deg/s | 13.570 | -9.5 % | — | n=6.27 α=10.2° limited by thrust | estimated — report only |
| stall_alpha | R | 35 deg | 35.000 | 0.0 % | — | CLmax 1.548 at α 35.0° (M0.3) | estimated (est-aero) — consistency report only |

## Handling comparison

All at 50 % internal fuel, clean. Roll rate: full stick at 5 km, M0.8. Turns at 5 km. Energy retention: speed after a 180° max-performance turn at full AB entered at M0.8 / 5 km. Acceleration: M0.8 → 1.2 at 10 km, full AB.

| aircraft | max roll rate °/s | sustained turn °/s (5 km, best M) | instantaneous turn °/s (5 km, M0.6) | speed after 180° turn m/s | M0.8→1.2 time s |
|---|---|---|---|---|---|
| F-16C Block 50 | 307 | 13.7 @M0.85 | 15.9 | 252 | 30.1 |
| F-22A Raptor | 240 | 14.7 @M0.95 | 23.3 | 155 | 21.8 |
| F-35A Lightning II | 221 | 11.3 @M0.90 | 19.6 | 125 | 46.7 |
| F-35B Lightning II | 221 | 10.8 @M0.90 | 19.2 | 137 | 54.3 |
| J-20 Mighty Dragon | 230 | 12.8 @M0.90 | 19.7 | 163 | 26.1 |
| Su-27S Flanker-B | 258 | 15.3 @M0.90 | 22.5 | 201 | 27.7 |
| Su-57 Felon | 268 | 14.0 @M0.90 | 21.9 | 155 | 26.1 |
