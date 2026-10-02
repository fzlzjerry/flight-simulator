# Jet Fighter Flight Simulator

Browser 6-DOF jet-fighter simulator (TypeScript · Three.js · Vite). Physically based flight model driven
entirely by aircraft data files, War-Thunder-style **Mouse Aim** and **Full Real** (mouse joystick) control.

```
npm install
npm run dev          # http://localhost:5173
npm test             # headless physics/control acceptance tests (Vitest)
npm run perf-report  # docs/reports/performance.md (targets vs model, handling comparison)
npm run build        # type-check + production bundle
```

## Controls
| key | action |
|---|---|
| Mouse | Mouse Aim: aim direction · Full Real: virtual stick (offset from centre) |
| Tab | toggle Mouse Aim / Full Real |
| W / S | throttle (beyond 100 % = afterburner) |
| A / D · Q / E | roll · yaw (override the instructor in Mouse Aim) |
| C (hold) | free look (aim stays frozen) |
| V | cycle view: chase / cockpit / fly-by |
| G · F · H | gear · flaps · speedbrake |
| L | AoA limiter on/off (only aircraft that allow it) |
| B | wheel brakes (Phase 2) |
| ` | debug panel (live data, coefficient breakdown, forces, FCS, live tuning, strip chart) |
| P · R · U | pause · respawn · HUD units (metric ↔ imperial) |
| wheel, + / − | camera distance |

Key bindings, mouse sensitivity, joystick dead zone/expo and HUD units live in `config/controls.json`.

## Layout
* `src/sim/` — flight model (pure TypeScript, float64, no DOM/three): 6-DOF RK4 rigid body, ISA, data-driven
  aero build-up, turbofan with spool/AB/TVC, actuators, generic NDI fly-by-wire, trim, performance analysis.
  The motion state is private: only force/moment integration (`step`) and initial conditions (`spawn`) change it.
* `src/control/` — Mouse-Aim aim state and instructor (headless, tested).
* `src/world/` — deterministic terrain height function + runway (shared by physics, terrain worker, renderer).
* `src/render/` — three.js: floating origin, sky (single-scattering LUT), terrain LOD (workers), ocean, runway,
  aircraft visual (GLB + node map + hinge pivots), camera rig.
* `src/ui/` — HUD (Canvas 2D), debug panel (lil-gui), start menu. `src/app/` — wiring and main loop.
* `data/aircraft/<id>.json` — **one file per aircraft** (geometry, mass/inertia, engines, aero tables, FCS,
  effector limits, gear, model path + node mapping, performance targets). New aircraft = new JSON (+ GLB).
* `tools/` — data importers/converters/reports (`import-f16-nasa.ts`, `convert-fg.ts`, `perf-report.ts`, …).
* `docs/` — architecture, data format, data sources, phase reports.

See `docs/architecture.md`, `docs/data-format.md`, `docs/data-sources.md`, `ASSETS.md`.
