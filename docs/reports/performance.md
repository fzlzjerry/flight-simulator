# Performance report

Generated 2026-10-02T17:18:57.385Z by `tools/perf-report.ts` from the same 6-DOF model the simulator integrates.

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
| alpha_limit | A | 25.5 deg | 25.332 | -0.7 % | ✅ | full aft stick at M0.40, 3000 m: mean α over 3–5 s | hellenic-manual (Cat I ≈25.5° at 1 g) |

## Handling comparison

All at 50 % internal fuel, clean. Roll rate: full stick at 5 km, M0.8. Turns at 5 km. Energy retention: speed after a 180° max-performance turn at full AB entered at M0.8 / 5 km. Acceleration: M0.8 → 1.2 at 10 km, full AB.

| aircraft | max roll rate °/s | sustained turn °/s (5 km, best M) | instantaneous turn °/s (5 km, M0.6) | speed after 180° turn m/s | M0.8→1.2 time s |
|---|---|---|---|---|---|
| F-16C Block 50 | 307 | 13.7 @M0.85 | 15.9 | 199 | 30.1 |
