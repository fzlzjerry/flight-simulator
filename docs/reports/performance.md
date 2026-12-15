# Performance report

Generated 2026-12-14T09:31:24.172Z by `tools/perf-report.ts` from the same 6-DOF model the simulator integrates.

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
| vmax_11km | A | 1.6 mach | 1.612 | 0.7 % | ✅ | M1.612 / 475.7 m/s at 11000 m | f35-com (Mach 1.6) |
| sustained_turn | A | 10.12 deg/s | 10.752 | 6.2 % | ✅ | n=5.03 α=9.2° limited by thrust | dote-fy2012: the F-35B sustained-turn KPP was relaxed from 5.0 g to 4.5 g → capability between 4.5 and 5.0 g; the midpoint 4.75 g at M 0.8 / 15 000 ft = 10.12°/s is taken (combat weight taken as 50 % fuel) |
| alpha_limit | A | 50 deg | 45.245 | -9.5 % | ✅ | full aft stick at M0.40, 3000 m: mean α over 3–5 s | wiki-f35 (50° AoA limit) |
| vmax_sl | R | 1.06 mach | 1.017 | -4.1 % | — | M1.017 / 346.0 m/s at 0 m | M 1.06 at sea level = the 700 KCAS airspeed limit, not a thrust-limited speed → report only |
| climb_sl | R | 230 m/s | 299.534 | 30.2 % | — | best at 300 m/s, γ=86.8° | estimated — report only |
| stall_alpha | R | 35 deg | 35.000 | 0.0 % | — | CLmax 1.842 at α 35.0° (M0.3) | estimated (est-aero) — consistency report only |

## J-20A Mighty Dragon (`j20`)

| target | level | public value | model | error | pass | detail | source |
|---|---|---|---|---|---|---|---|
| vmax_11km | A | 2.2 mach | 2.189 | -0.5 % | ✅ | M2.189 / 646.2 m/s at 11000 m | open-literature J-20A / WS-15 (Mach 2.2 class at altitude) |
| supercruise | A | 1.5 mach | 1.697 | 13.2 % | ✅ | MIL-power max M1.697 at 11000 m | open-literature J-20A / WS-15 supercruise (> M 1.5 dry) |
| climb_sl | A | 304 m/s | 389.941 | 28.3 % | ✅ | best at 390 m/s, γ=89.0° | wiki-j20 (≥304 m/s with baseline WS-10C; WS-15 exceeds this) |
| sustained_turn | R | 14 deg/s | 14.781 | 5.6 % | — | n=6.82 α=12.4° limited by thrust | estimated — report only |
| stall_alpha | R | 35 deg | 35.000 | 0.0 % | — | CLmax 1.615 at α 35.0° (M0.3) | estimated (est-aero) — consistency report only |

## Su-27SM3 Flanker (`su27`)

| target | level | public value | model | error | pass | detail | source |
|---|---|---|---|---|---|---|---|
| vmax_11km | A | 2500 km/h | 2379.820 | -4.8 % | ✅ | M2.240 / 661.1 m/s at 11000 m | wiki-su27 / fomin (2 500 km/h at altitude, M 2.35) |
| climb_sl | A | 300 m/s | 314.952 | 5.0 % | ✅ | best at 315 m/s, γ=89.0° | wiki-su27 (300 m/s; standard assumption 50 % fuel, clean, full AB) |
| alpha_limit | A | 24.7 deg | 25.594 | 3.6 % | ✅ | full aft stick at M0.40, 3000 m: mean α over 3–5 s | su27sk-manual (α limit ≈25° at low Mach, limiter on) |
| vmax_sl | R | 1400 km/h | 1559.567 | 11.4 % | — | M1.273 / 433.2 m/s at 0 m | wiki-su27 (1 380–1 400 km/h at sea level) — the published figure is the 1 400 km/h IAS structural limit, not a thrust-limited speed → report only |
| sustained_turn | R | 17 deg/s | 20.205 | 18.9 % | — | n=7.33 α=11.7° limited by thrust | secondary sources quote 17°/s (conditions unknown, conflicting figures) → report only |
| stall_alpha | R | 33 deg | 35.000 | 6.1 % | — | CLmax 2.177 at α 35.0° (M0.3) | estimated (est-aero) — consistency report only |

## Su-57M Felon (`su57`)

| target | level | public value | model | error | pass | detail | source |
|---|---|---|---|---|---|---|---|
| vmax_11km | A | 2 mach | 2.011 | 0.6 % | ✅ | M2.011 / 593.6 m/s at 11000 m | wiki-su57 (Mach 2.0 at altitude; secondary source) |
| supercruise | A | 1.5 mach | 1.602 | 6.8 % | ✅ | MIL-power max M1.602 at 11000 m | open-literature Su-57M / AL-51F1 (supercruise ≥ M 1.5 dry) |
| climb_sl | R | 330 m/s | 359.945 | 9.1 % | — | best at 360 m/s, γ=89.0° | estimated — report only |
| sustained_turn | R | 15 deg/s | 15.259 | 1.7 % | — | n=7.04 α=11.6° limited by thrust | estimated — report only |
| stall_alpha | R | 35 deg | 35.000 | 0.0 % | — | CLmax 1.548 at α 35.0° (M0.3) | estimated (est-aero) — consistency report only |

## Handling comparison

All at 50 % internal fuel, clean. Roll rate: full stick at 5 km, M0.8. Turns at 5 km. Energy retention: speed after a 180° max-performance turn at full AB entered at M0.8 / 5 km. Acceleration: M0.8 → 1.2 at 10 km, full AB.

| aircraft | max roll rate °/s | sustained turn °/s (5 km, best M) | instantaneous turn °/s (5 km, M0.6) | speed after 180° turn m/s | M0.8→1.2 time s |
|---|---|---|---|---|---|
| F-16C Block 50 | 307 | 13.7 @M0.85 | 15.9 | 252 | 30.1 |
| F-22A Raptor | 240 | 14.7 @M0.95 | 23.3 | 155 | 21.8 |
| F-35A Lightning II | 221 | 11.3 @M0.90 | 19.6 | 125 | 46.7 |
| F-35B Lightning II | 221 | 10.6 @M0.90 | 19.2 | 132 | 56.2 |
| J-20A Mighty Dragon | 230 | 15.1 @M0.90 | 22.7 | 176 | 19.3 |
| Su-27SM3 Flanker | 258 | 15.2 @M0.90 | 22.5 | 177 | 29.1 |
| Su-57M Felon | 268 | 15.8 @M0.90 | 22.2 | 174 | 19.5 |
