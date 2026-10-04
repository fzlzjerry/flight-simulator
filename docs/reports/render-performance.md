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

## Ultrawide HiDPI display at 100 Hz — 2026-10-04

Reported: ~50 fps on an M3 Max with a 3440×1440 / 100 Hz ultrawide run in macOS HiDPI mode ("looks like 3440×1440",
backing store 6880×2880). The browser reports a device pixel ratio of 2, so the full-screen window (3440×1300 CSS px)
was drawn at 6880×2600 — four times the pixels the panel can show — with 4× MSAA on top.

Frozen chase scene, same harness as above, at 3440×1300 CSS px (full = CPU + GPU serialised by a one-pixel read):

| drawing buffer | MSAA 4× | no MSAA |
|---|---|---|
| 6880×2600 (ratio 2, 17.9 MP) | 20.6 ms | 13.0 ms |
| 5160×1950 (1.5, 10.1 MP) | 14.2 ms | 9.6 ms |
| 4300×1625 (1.25, 7.0 MP) | 11.6 ms | 8.3 ms |
| 3440×1300 (1, 4.5 MP) | 9.6 ms | 7.1 ms |
| 2580×975 (0.75, 2.5 MP) | 7.6 ms | — |

Main-thread CPU is 1.7–2.1 ms frozen and 4.5–4.8 ms in a live four-aircraft fight at 60 Hz steps (physics 2.1 ms).
At ratio 1: live frame 12.2 ms with MSAA, 9.7 ms without. Subsystem cost at ratio 1 (MSAA / none): terrain 2.7 / 2.1 ms
(553 chunks selected at this 2.65:1 aspect, whose 65° vertical field is ~118° wide), clouds 1.5 / 1.2 ms, shadow pass
0.3–0.5 ms, ocean and sky ≤ 0.3 ms.

On this GPU MSAA costs ~0.4 ms per drawn megapixel. Without it the aircraft edges stair-step visibly at ratio 1
(compared in CSS-scale screenshots, i.e. at panel pixels); ratio 1 with MSAA looks the same as ratio 2.

**Why it settled at ~50 fps:** the old dynamic resolution compared the mean frame interval with 60 Hz constants
(> 19 ms → down, < 17.2 ms → up) and stopped at 0.6 × the device ratio (1.2 here, still 6.4 MP). On a 100 Hz display a
fitting frame arrives every 10 ms, which read as headroom and stepped the ratio back up to 2, which missed every other
vsync (20 ms) — an oscillation between ~1.7 and 2 every two seconds, each step also resetting the cloud history.

**Changes:**
- `ResolutionController`: measures the refresh period while drawing nothing (~0.25 s at start and when the window
  moves to another display), steps down when > 12 % of a second's frames are later than 1.45 periods, and only probes
  upward (8 % steps after 6 quiet seconds) with a back-off that doubles after each failed probe (15 s … 10 min). Floor
  0.75 of a CSS pixel. The settled ratio is remembered per display; a first start aims at ~8 MP. Unit tests drive it
  with a vsync model (`tests/resolution.test.ts`): from ratio 2 on this scene it reaches 1.27 in ~25 s and then
  probes a few times per ten minutes.
- Menu → Graphics: Resolution (Auto, or a fixed size listed in drawing-buffer pixels for the current window) and
  Anti-aliasing (MSAA 4× / off, applies on reload: it is a WebGL context attribute).

Expected result on this display: Auto settles near ratio 1.1–1.25 with MSAA (≈ the panel's own resolution) at the
display's 100 Hz; turning MSAA off buys ~2 ms more.

Leaving the browser would not change this: the cost is the number of pixels shaded, and Electron is the same
Chromium/ANGLE; a native port would mean rewriting the renderer and every shader.

**Still open — the HUD canvas.** In the headless live scene (ratio 1, 60 Hz rAF), hiding the 2-D HUD canvas took the
frame from 53 to a steady 60 fps, while drawing it at one pixel per CSS pixel instead of two changed almost nothing
(53 → 54). Its JavaScript takes 0.5 ms, so the ~1–1.5 ms is the GPU process rasterising the canvas's draw commands
(text, paths) and compositing the layer every frame. Moving the HUD into the WebGL pass would remove it — a sizeable
rewrite of `ui/Hud.ts`, not done here.

## Desktop app (Electron) vs Chrome — 2026-10-04

Same frozen scene, `app.benchmark()` (CPU + GPU serialised), no window shown in either case: Electron 44 (Chromium
152) in a hidden window, Google Chrome 154 in its new headless mode (the full browser's rendering path).

| window, ratio | Chrome 154 | Electron 44 | Playwright headless shell (older Chromium) |
|---|---|---|---|
| 1600×900, 2 | 8.48 ms | 8.49 / 8.56 ms | 9.85–10.59 ms |
| 1600×900, 1 | 5.90 ms | 5.62 / 5.91 ms | 6.16–6.36 ms |
| 3440×1300, 1 | 8.38 ms | 8.24 ms | — |

The desktop app costs what Chrome does: it is the same engine (WebGL → ANGLE → Metal). The headless shell used for
the earlier measurements in this report runs an older Chromium and reads 12–20 % slower than current Chrome, so those
absolute numbers are pessimistic; the comparisons between builds made with it stand.

A real speed-up would need a different renderer: WebGPU (skipping ANGLE's GL-to-Metal translation, a CPU-side saving;
every GLSL shader to be ported) or a native engine. Neither changes the cost that dominates here, the pixels shaded.

## Exposure and bloom — 2026-10-05

**Exposure** 0.5 → 0.35 (ACES): an 18 % grey card in full sun now maps near mid-grey. At 0.5 light paint (F-22,
Su-27 white), grass and cloud tops clipped. With it the converted textures were normalised to their real paints'
reflectance (`model.paint.albedoScale`, FS 595 values; they averaged near white).

**Bloom** (Graphics → Bloom) needs the scene in a half-float target, tone-mapped by an output pass. Frozen chase scene
(four Su-27s), hidden Electron window, 3440×1300 CSS px at ratio 1, `app.benchmark()`; runs repeat to ±0.4 ms:

| configuration | frame |
|---|---|
| MSAA 4×, no bloom (canvas multisampled, tone mapping in the shaders) | 7.9–8.7 ms (≈ 8.3) |
| MSAA 4×, half-float target + output pass, no glow | 9.3–10.1 ms |
| MSAA 4×, three.js UnrealBloomPass as shipped | 12.3 ms |
| MSAA 4×, bloom as built (`render/Bloom.ts`) | 10.8–11.5 ms (≈ 11.2) |
| no MSAA, no bloom | 7.0–7.6 ms |
| no MSAA, bloom as built | 7.6 ms |

UnrealBloomPass ends by drawing the glow back over its input — here the full-resolution 4× multisampled half-float
target, which also forces a second resolve before the output pass: ~1 ms. `GlowPass` stops at the half-resolution
composite and `BloomOutputPass` adds it while tone mapping. What remains with MSAA is ~1.4 ms for the multisampled
half-float target (twice the bytes per sample of the canvas) and ~1.4 ms for the blur.

**Default off.** +2.9 ms takes a frame that fits the 100 Hz display's 10 ms over it (Auto resolution would pay with
sharpness), and the effect is subtle: compared side by side at dusk with full afterburner, the plumes are slightly
softer. Without MSAA bloom costs ≤ ~0.5 ms (one run against a 7.0–7.6 ms spread: within the noise) — "bloom, MSAA off" (7.6 ms) is cheaper than "MSAA, no bloom" — but the
edges stair-step; a post-process anti-aliasing (FXAA/SMAA) after the output pass would pair with it (not built).

## HUD canvas: rewrite in WebGL? — 2026-10-05

Measured before deciding. An offscreen-rendered Electron window (composites the page like a real window, never
shown), F-16 against four Su-27s at 3440×1300, frame rate uncapped, 5 s per sample, HUD shown and hidden alternately:
21.60 / 21.51 ms and 22.07 / 21.48 ms — the HUD's share is within the run-to-run spread (offscreen rendering runs at
one device pixel per CSS pixel, so it does not reproduce the HiDPI canvas exactly). With the earlier result that
halving the HUD canvas's resolution changed almost nothing, the 2-D HUD's cost is small and mostly per draw call, not
per pixel; a WebGL rewrite of `ui/Hud.ts` and `ui/TacticalDisplays.ts` (~1400 lines of drawing, text rendering
included) is not justified by it. Not done.

