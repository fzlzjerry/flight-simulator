# Combat plan (Phase 5): weapons, sensors, stealth — single-player now, multiplayer-ready

Goal: air combat against AI now, with friends later. Same rules as the flight model: every motion (aircraft,
missiles, shells) comes from integrating forces and moments; every aircraft / weapon / sensor parameter lives in
data (`data/aircraft/*.json`, `data/weapons/*.json`), estimated values marked `estimated` with their method.

## Architecture
- `src/sim/combat/` (pure TS, no DOM/three, headless-testable):
  - `Battlespace`: the entities (aircraft, missiles, shells, decoys), stepped in lockstep at the physics rate in a
    fixed order (entity id), teams, an event log (launch, hit, kill) and serialisable snapshots — the hooks a
    later network layer needs (remote entities driven by snapshots, local ones by controllers).
  - `AircraftEntity` = `Aircraft` + a controller + stores + sensors + damage state. Controllers produce the same
    `PilotCommand` the player's input does: `PlayerController` (keyboard/mouse), `AiPilot` (bots), later
    `RemoteController` (network).
  - Missiles: 6-DOF rigid bodies (motor thrust, axial/normal aero, fin moments, damping, autopilot → fins,
    proportional navigation, seekers, proximity fuze). Shells: point masses with drag and gravity.
- Rendering: one `AircraftVisual` (+ effects, + sound voice) per aircraft entity; models loaded once per type and
  cloned. Missiles procedural from their data (body, fins), motor plume and smoke trail.

## Batches
1. **Battlespace and AI aircraft** — entities, lockstep stepping, bots that fly (patrol, chase the player) with
   the same FCS and the Mouse-Aim instructor, terrain avoidance; visuals, effects and sound per bot; HUD contact
   markers; menu option for opponents; snapshot round-trip test.
2. **Stores** — stations (internal bays, pylons, wingtip rails), bays with door effectors (model nodes from the
   FlightGear F-22 / F-35 / T-50 animations), loadouts; store mass and drag through the physics; missiles drawn
   on their stations.
3. **Signatures and sensors** — RCS vs aspect (dBsm table; bays open / external stores add), IR signature
   (engines, afterburner, aspect); radar (search volume, detection range from the radar equation σ^¼, track-while-
   scan, single-target lock, look-down clutter notch for Doppler radars, LPI for AESA), IRST, radar warning
   receiver; radar on/off (emissions); HUD target boxes, radar display (B-scope), RWR display.
4. **Missiles and damage** — AIM-120, AIM-9X, R-77, R-73, PL-15, PL-10 (+ R-27 for older jets): launch from
   stations (bay doors, ejection, motor ignition), guidance (lofting, mid-course datalink, active/IR terminal),
   seekers with gimbal/field-of-view limits and notching, proximity fuze and blast; damage model (structure, engines,
   wings, controls, fuel) acting through forces; explosions, smoke trails, sounds (launch, lock tones, RWR).
5. **Guns, countermeasures, AI combat** — M61A1, GSh-30-1, GAU-22/A (shells with drag, tracers, lead-computing
   sight), flares/chaff, bots that fire and defend (BVR and WVR), a combat mode in the menu.
6. **Rough edges** (ongoing): near-field ocean, cockpit displays (radar on the MFD), …

Later: networking (WebRTC/WebSocket), remote entities from snapshots with interpolation.
