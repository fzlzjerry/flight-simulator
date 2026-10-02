# Data sources

Legend: **P** public primary/authoritative · **U** secondary / not fully verified · **E** estimated (method in the data file).
Retrieved 2026-10-02.

## F-16C Block 50 (`f16c`) — baseline
| item | value / use | flag | source |
|---|---|---|---|
| Low-speed aerodynamics | ≈50 tables: CX/CZ/Cm(α,β,δh), CY(α,β), Cn/Cl(α,β,δh), LEF, δa=20°, δr=30°, 9 damping derivatives + LEF increments, ΔCnβ/ΔClβ/ΔCm(α), η_δh; α −20…90°, β ±30° | P | Nguyen et al., *NASA TP-1538* (1979), https://ntrs.nasa.gov/citations/19800005879 (mirror https://archive.org/download/NASA_NTRS_Archive_19800005879/NASA_NTRS_Archive_19800005879.pdf) — US Government work |
| Digitization | `.dat` tables from the UMN F-16 simulation (R. S. Russell 2003) | P | https://dept.aem.umn.edu/~balas/darpa_sec/software/F16Simulation.tar.gz (numbers only; verified against its C build-up at 400 points, `tests/f16-data.test.ts`) |
| Cross-checks (numbers only, no code) | Stevens & Lewis lofi tables; JSBSim `aircraft/f16/f16.xml` (CDmach 0.023@M1.1); FlightGear F-16 wave-drag table; MIT `WindLX/pyf16` | U | https://github.com/stanleybak/AeroBenchVVPython (GPL-3), https://github.com/JSBSim-Team/jsbsim (LGPL-2.1), https://github.com/NikolaiVChr/f16 (GPL-2+) |
| Mach effects | wave drag ΔCD(M) (peak ≈0.031 @M1.05), CLα(M) & transonic CLmax reduction, AC aft shift 0.25 c̄, stab/aileron/rudder effectiveness, directional stability, damping vs M | E | DATCOM/Raymer methods; anchors: Brandt et al. static margin −0.02 → +0.23 (U, via forum quote), Brandt-method CD0 0.0167 / ΔCDwave ≈0.026 @M1.05 (NPTEL lecture http://acl.digimat.in/nptel/courses/video/101101083/lec53.pdf), Webb/AGARD CP-242 CD0 ≈0.0175 (via https://archive.aoe.vt.edu/mason/Mason_f/F16S04.pdf), NASA TP-3355 (F-16C M1.6–2.16, plots) |
| Mass & inertia | 20 500 lb, Ix 9 496, Iy 55 814, Iz 63 100, Ixz 982 slug·ft², ref CG 0.35 c̄, rotor 160 slug·ft²/s; Block 50 empty 18 900 lb; internal fuel 7 000 lb; inertia scaled with mass | P/E | TP-1538 Table I; https://en.wikipedia.org/wiki/General_Dynamics_F-16_Fighting_Falcon ; https://www.af.mil/About-Us/Fact-Sheets/Display/Article/104505/f-16-fighting-falcon/ |
| Engine | F110-GE-129 76.3 kN / 131.2 kN, TSFC 0.64 / 1.9 lb/(lbf·h); thrust-vs-alt/Mach shape from TP-1538 Table VI (F100-PW-200 installed, M ≤ 1, ≤ 50 kft) scaled by rating ratio; M > 1 via Mattingly lapse (TR 1.07); S&L power-lag dynamics | P/E | https://en.wikipedia.org/wiki/General_Electric_F110 ; TP-1538 |
| Actuators | stab ±25° 60°/s, flaperon ±21.5° 80°/s, diff. tail δa/4, rudder ±30° 120°/s, τ 0.0495 s; LEF 0–25° 25°/s τ 0.136 s; speedbrake 60° | P | TP-1538 App. A |
| FCS | g command, α limiter (−0.322 g/° from 15°, −1.322 g/° above 20.4°, ≈25° at 1 g), 308°/s roll command, rudder fade 20–30° α, LEF schedule δlef = 1.38·(2s+7.25)/(s+7.25)·α − 9.05 q̄/ps + 1.45; +9 g; −3 g (U) | P | TP-1538 App. A; Hellenic AF manual excerpts https://publicintelligence.net/hellenic-air-force-f-16cd-flight-manuals/ |
| Performance targets | M1.2 at SL; M2.05 at 40 kft; 21.5°/s sustained (SL, M0.7, 9 g, 22 000 lb); 24.9°/s instantaneous @M0.54; 254 m/s climb (conditions unknown → report only); α limit 25.5° | P/U | Wikipedia (Frawley); forum readings of GR1F-16CJ-1-1 charts https://www.f-16.net/forum/viewtopic.php?f=23&t=59982 ; Mason slides |
| Geometry/gear reference points, 3-D model | FlightGear F-16 (Erik Hofman et al.) | P (GPL-2+) | https://github.com/NikolaiVChr/f16 @ ef4f192f06243cf4061c2be794511db0576ac2f9 |

## Su-27 (Su-27S/SK) — Phase 2
Geometry 21.935/14.70/5.932 m, S 62.04 m², AR 3.5, taper 1/3.4, sweep 42°, t/c 3–5 %, HT 12.2 m² (span 9.8 m, 45°),
VT 15.4 m² total (40°), rudders 3.5 m², ventral fins 2.5 m² (**P**, Fomin 1993 https://djvu.online/file/YE69z8ohmua62,
https://russianknights.ru/su-27/). Mass: empty 16 380 kg, normal TO 22 500 kg, fuel 5 270 / 9 400 kg (**P**).
Engines 2×AL-31F 74.5/122.6 kN, BPR ~0.6, TSFC 0.75/1.92 kg/(kgf·h) (**P**). Surfaces: stab +15/−20° (±10° diff),
flaperons +35/−20°, LEF 30°, rudders ±25°, speedbrake 2.6 m² @54° (**P**, Fomin). FCS: g limits vs M/weight,
α limit vs Mach (24°@M0.5 … 8°@M2) (**P**, Su-27SK flight manual 2004 https://files.student-it.ru/previewfile/12285/2);
static instability 3–5 % MAC (**P**, Pogosyan et al. ICAS 2002 https://www.icas.org/icas_archive/ICAS2002/PAPERS/R72.PDF).
Performance: 2 500 km/h @11 km, 1 380 km/h SL, 300 m/s climb, 18 500 m ceiling (**P**); turn 17°/s (conditions unknown, **R**).
Cobra: AoA 90–110°, entry 310–420 km/h IAS (**U**). Inertia, aero: **E**.

## F-22A — Phase 2
18.92/13.56/5.08 m, S 78.0 m², AR 2.36 (**P**, https://www.af.mil/About-Us/Fact-Sheets/Display/Article/104506/f-22-raptor/);
empty 19 660 kg, fuel 8 165 kg (**P**); 2×F119 ~115.6/155.7 kN, BPR 0.30, 2-D pitch TVC ±20° (**P/U**, https://www.rtx.com/en/prattwhitney/products/military-engines/f119);
"Mach 2 class", supercruise > M1.5 (**P**); α 60° demonstrated (**P**, Code One 2000 https://texashistory.unt.edu/ark:/67531/metapth1023854/m1/18/).
Turn/climb/inertia/aero: **E**.

## F-35A — Phase 2
15.7/10.7/4.38 m, S 42.7 m², HT span 6.86 m (**P**, https://www.f35.com); empty 13 290 kg, fuel 8 278 kg (**P**);
F135 124.6/191.3 kN, BPR 0.57, no TVC (**P**); M1.6, M1.06 at SL, 9 g, α 50° (**P**); sustained 4.6 g @M0.8/15 000 ft
(**P**, DOT&E FY2012 https://www.dote.osd.mil/Portals/97/pub/reports/FY2012/dod/2012f35jsf.pdf). Aero/inertia: **E**.

## Su-57 — Phase 2
20.1/14.1/4.6 m, S 78.8 m² (**P/U**, Rosoboronexport/UAC via Wikipedia); empty 18 500 kg, normal 26 700 kg, fuel ~9 700 kg;
2×AL-41F1 86.3/142.2 kN; 3-D TVC via canted single-plane nozzles ±16° (**U**); M2.0, supercruise M1.3 (**U**);
LEVCON, all-moving tails (**P**, ranges **E**). Aero/inertia: **E**.

## J-20 — Phase 2 (least public data)
21.2/13.01/4.69 m, S ≈73 m², empty ~17 000 kg, fuel ~12 000 kg, 2×WS-10C ~142–147 kN AB, M2.0, 20 000 m,
climb 304 m/s, +9/−3 g — all **U** (Wikipedia citing secondary sources). Canard-delta aero, inertia: **E**.

## Estimated aerodynamics (all except F-16): **E**
Component strip model on each planform (`tools/aero/`, methods: DATCOM/Helmbold lift slope, Polhamus vortex lift,
Raymer LE suction and zero-lift drag build-up, Sears–Haack wave drag × E_WD, Allen–Perkins body crossflow, DATCOM
downwash/sidewash), generic coefficients fitted once on the F-16 geometry against TP-1538
(`docs/reports/aero-backtest.md`); per-aircraft calibration knobs fitted to the level-A targets (`calibration` in
each spec). Planform layouts were aligned to the 3-D models' key points where a
model exists (written by `tools/convert-fg.ts` to `tools/out/<id>-keypoints.json`, regenerable, not committed); the J-20 planform follows public three-views and the dimensions above.

## Inertia estimation (all except F-16): **E**
Non-dimensional radii of gyration back-computed from the F-16 (R̄x ≈ 0.26 of span, R̄y ≈ 0.39 of length,
R̄z ≈ 0.51 of (b+L)/2), adjusted for twin-engine layouts, plus fuel as distributed point masses.
