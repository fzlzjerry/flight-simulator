# Render performance — 2026-10-04

Frame cost of the production build in a 4-aircraft fight (F-16 against Su-27 bots), 1600×900 CSS pixels at device
pixel ratio 2 (3200×1800 rendered, 4× MSAA), Apple M3 Max through ANGLE/Metal.

## Method

- Playwright's Chromium **headless shell** (no window, no focus taken) with `--use-angle=metal`.
- **Identical scene** for both builds: the encounter is paused the moment it spawns and the terrain streams in
  while frozen; then `app.benchmark()` (each frame waits for the GPU with a one-pixel `readPixels`, so CPU and GPU
  time add up) three times, median. "Live" = the same after a fixed-step 6 s fight with the simulation running.
- Builds A/B **interleaved** in alternating order. Single runs vary by ±15 % with machine load; only the interleaved
  comparison is trustworthy. GPU timer queries (`EXT_disjoint_timer_query_webgl2`) were tried and are not reliable
  on this tile-based GPU (a 256×128 pass read 3.5 ms) — subsystem costs below come from switching each one off.

## Result

| view | frozen frame | live frame | live CPU |
|---|---|---|---|
| chase, before → after | 12.46 → 9.78 ms (−21 %) | 15.00 → 12.35 ms (−18 %) | 5.6 → 4.7 ms |
| cockpit, before → after | 10.85 → 8.79 ms (−19 %) | 13.15 → 11.59 ms (−12 %) | 4.2 → 4.3 ms |

Screenshots of both builds differ in 0.00 % (chase) and 0.01 % (cockpit) of pixels by more than 8/255.

## Changes

- **Transparent double-sided materials drawn in one pass** (`forceSinglePass`: canopies, decals, struts, flames,
  vapour, vortices, missile trails). three.js draws them back face then front face and flags `needsUpdate` on each,
  which re-derived the shader program parameters of every such mesh twice per frame (30 materials in a 5-aircraft
  scene). Frozen-scene CPU 2.0 → 1.6 ms, 27 fewer draw calls.
- **Ocean**: the 12 wave trains stop at the first one finer than the pixel footprint. The wavelengths fall strictly
  (ratio 0.53–0.97), so every later train would only add its slope variance — added at once; same result. The sea
  in the spawn view went from 2.6 to 0.9 ms.
- **Terrain shading**: the fine noise and the canopy pattern, faded to their mean beyond 3 km and 1.5 km, are no
  longer evaluated there (same result).
- **Terrain horizon culling**: chunks whose top lies below the curvature horizon are not drawn (~10 % of the chunks
  in view at 3 km, more lower down). Chunk matrices are composed only while shown.
- The ocean is drawn after the other opaque geometry, so GPUs without hidden-surface removal (not Apple's) reject
  sea pixels under land by early depth test.
- The sky-view LUT is re-rendered only when the camera altitude moves by 0.5 % (≥ 10 m) or the sun changes. No
  measurable gain on this GPU; it removes a per-frame pass and render-target switch.

## Tried, no gain

- A segment hint in `Table.locate` (aero tables are 55 % of physics CPU): the breakpoint lists are short and the
  binary search already cheap — reverted.
- Cloud ray-march at 0.35 / 0.25 of the buffer instead of 0.5: −0.2 / −0.1 ms (`CloudField.marchScale` kept at 0.5).
- Shadow map 1024² instead of 2048², no shadow pass, no terrain shadow receiving: ≤ 0.1 ms each.

## What remains (frozen chase scene, 10.0 ms)

| switched off | saves |
|---|---|
| render at pixel ratio 1 instead of 2 | 3.6 ms |
| terrain | 2.8 ms (mostly geometry: ~1 M triangles, ~165 chunk draws in view; 2.1 ms of it at ratio 1) |
| clouds | 1.0 ms |
| ocean | 0.9 ms |
| HUD, bots, shadows | ≤ 0.1 ms each |

Further savings now cost image quality: a coarser terrain LOD (`SPLIT` 2.3 → 2.0 would draw ~25 % fewer chunks) or a
lower default render scale on Retina displays (the adaptive resolution only steps down below ~52 fps). Physics for
5 aircraft is 1.6 ms per 60 Hz frame (Node, `tools/combat-benchmark.ts`).
