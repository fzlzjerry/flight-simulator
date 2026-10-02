# Test fixtures

`f16-umn-reference.json` — 400 pseudo-random points (α −17.5…86°, β ±29°, all control inputs, body rates)
evaluated with the original University of Minnesota `hifi_F16_AeroData.c` table lookups and the
`nlplant.c` coefficient build-up (Russell 2003), compiled locally with a small harness. Two deliberate
differences from `nlplant.c`, matching this project's model: the dZ/dq term uses ΔCZq_lef (fixes the
original bug), and the CG is at the moment reference point (no CG-shift terms). LEF-related lookups use
α clamped to 45° (edge of the ALPHA2 grid), as the project's tables do. `ail` is normalized by 21.5° as in
`nlplant.c`; the test converts it to the project's δa/20 convention. Used by `tests/f16-data.test.ts`.
