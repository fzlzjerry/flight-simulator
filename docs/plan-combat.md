# Combat plan (Phase 5): weapons, sensors, stealth — single-player now, multiplayer-ready

> Historical design notes. Controls, model proposals and unfinished items below describe the original phase,
> not the current backlog. Use [the combat guide](combat-guide.md), [architecture](architecture.md), and
> [the combat overhaul verification](reports/combat-overhaul.md) for the current game implementation.

Goal: air combat against AI now, with friends later. Same rules as the flight model: every motion (aircraft,
missiles, shells) comes from integrating forces and moments; every aircraft / weapon / sensor parameter lives in
data (`data/aircraft/*.json`, `data/weapons/*.json`), estimated values marked `estimated` with their method.

## Playable implementation
The air combat loop follows the feel of an air-realistic game: per-round energy/drag/turn behaviour, seeker
preparation and acquisition, support-dependent observations and finite memory, spatial module hits, progressive
fires, severe damage with continued flight, separate destruction credit, and visual broken parts. Limited flare/chaff
bursts compete with seeker signals. Combat AI uses these same systems and only defends against detectable threats.
Controls: X weapon, T radar lock, Shift seeker, Space launch (first Space can prepare), Z countermeasures, I extinguisher.

The expanded loop also includes swept SRC/PD/TWS/STT and close-combat radar modes, helmet cueing in cockpit/chase
views, off-axis IR acquisition, multi-target ARH support, finite-ammunition cannons and lead cues, configurable
flare/chaff programs, ECM, MAWS and towed decoys. Equipment varies by aircraft and optional game retrofit.
The menu exposes per-station loadouts, training objectives, quick battles and seeded custom encounters.
See [the current combat guide](combat-guide.md) and [verification results](reports/combat-upgrade.md).

The current missile integrates a game point projectile and bounded steering response; the six-axis fin/autopilot and
PN model below remains the original proposal. Per-round values in `data/combat/missiles.json` are game simulation
estimates, not measured performance data or a one-to-one copy of War Thunder. Cannons now integrate point shells
with drag and gravity and use the existing moving-part damage volumes. The six-axis missile controller remains
future work; this upgrade preserves the current bounded game steering model.

Gameplay references: [War Thunder's air-to-air missile guide](https://old-wiki.warthunder.com/Air-to-air_missiles),
[aircraft damage/credit rules](https://wiki.warthunder.com/mechanics/destroy_rules), and
[severe damage](https://warthunder.com/en/news/8749-development-testing-out-the-severe-damage-mechanic-en).

## Original architecture proposal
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
