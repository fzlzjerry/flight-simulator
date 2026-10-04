# Handling — 2026-10-04

The six fly-by-wire types (F-16C, Su-27, F-22A, F-35A, J-20, Su-57) were measured at 240 Hz with scratch harnesses:
pitch and roll steps, rolling pulls, pedal steps, Mouse-Aim turns and fine tracking, key presses mid-manoeuvre,
and g against bank and Mach. Every change below was checked against the same harnesses before and after.

## Rolling pulls (full aft stick + full roll, limiter on, M0.3–0.8)

Worst case over four conditions, the roll starting with the pull or after 1.5 s of it. α is measured against the
type's normal α limit; "unrecovered" counts cases where rates and sideslip have not settled 4 s after release.

| type | α over the limit | worst \|β\| | lowest g with the stick full aft | unrecovered (of 8) |
|---|---|---|---|---|
| F-16C | −0.2 → −0.9° | 11 → 12° | 0.85 → 0.84 | 0 → 0 |
| Su-27 | **20.4 → 0.6°** | 16 → 5° | 0.81 → 0.78 | **4 → 0** |
| F-22A | 1.6 → −1.5° | **51 → 38°** | **−2.88 → 0.31** | **3 → 0** |
| F-35A | −6.0 → −5.6° | 35 → 22° | **−1.51 → 0.85** | 1 → 0 |
| J-20 | −0.4 → 0.1° | 20 → 18° | **−1.04 → 0.91** | 0 → 0 |
| Su-57 | 2.8 → 3.7° | 14 → 14° | 0.81 → 0.78 | 2 → 1 |

Causes and fixes (`Fcs.ts`):
- **Su-27:** rolling at the α limit, the inertia coupling (Izz − Ixx)/Iyy · p²·sin α cos α pitched the nose past
  what full nose-down stabilator could hold. The roll rate is now held to what the full nose-down channel balances
  at this α, from its static moment plus 20 % for the pitch damping that estimate leaves out. A 1.0 budget cut the
  F-16's 1-g roll at M0.4; 1.4 let the Su-57 saturate.
- **F-22, F-35, J-20 (negative g):** with the rudder at its stop against the roll surfaces' adverse yaw, β built up
  and the rolling kinematics (α̇ = q − p·β) drove α negative. The roll command now fades out between 0.6 and 1.4 ×
  `betaMax` of sideslip the pilot did not command. Starting the fade lower slowed the stealth types' ordinary 1-g
  rolls by half.
- **F-22 at 45–60° α:** with the rudder blanked, β diverged. Sideslip beyond `betaMax` (half of it from 25° to 40°
  α) now lowers the α limit by twice the excess. At ordinary α the F-16's 10–12° of sideslip in a slow rolling pull
  is not a departure, and it keeps its full α limit.

1-g roll performance is unchanged, for example time to 360°:

| type | M0.4 / 3 km | M0.8 / 5 km |
|---|---|---|
| F-16C | 2.21 → 2.17 s | 1.56 → 1.56 s |
| Su-27 | 2.78 → 2.68 s | 1.80 → 1.80 s |
| F-22A | 2.28 → 2.28 s | 1.89 → 1.89 s |
| F-35A | 2.35 → 2.35 s | 2.00 → 2.00 s |
| J-20 | 2.18 → 2.34 s | 1.95 → 1.95 s |
| Su-57 | 2.57 → 2.53 s | 1.76 → 1.76 s |

## Mouse-Aim fine tracking

Two cases: a 5° aim step to the right (time until the nose is within 0.5°), and the aim drifting at 5°/s (steady
lag).

| type | 5° step, M0.9 / 1 km | lag at 5°/s, M0.9 / 1 km | lag at 5°/s, M0.6 / 4 km |
|---|---|---|---|
| F-16C | 5.3 → 2.8 s | 8.2 → 1.8° | 3.9 → 1.8° |
| Su-27 | 5.3 → 2.6 s | 8.1 → 1.6° | 4.4 → 1.3° |
| F-22A | 5.1 → 4.0 s | 7.6 → 1.1° | 3.5 → 2.4° |
| F-35A | 5.2 → 2.7 s | 7.5 → 1.1° | 3.1 → 3.0° |

**Before:** at speed, the small-error bank cap (6° + 5 × heading error) allowed only 31° of bank for a 5° error, a
1°/s turn at M0.9, and nothing fed the aim's own motion forward. Raising the heading gain changed nothing because
the cap bound first.

**Changes (`Instructor.ts`):**
- The aim's rate (mouse motion only; not while the keys or the release settling move the aim with the nose) is fed
  forward.
- From 130 to 230 m/s the cap opens to the bank whose level turn gives the k·e heading rate, plus the aim's own turn
  rate. The gain k rises from 0.6 to 1.0 per second over the same speed band.
- Low-speed large turns are unchanged. With the higher gain at M0.4, a 30° turn overshot 9–11° instead of 5–7°.

**Bots:** they fly the same instructor, so they track better too.

## Pitch

- **Pitch-rate cap on large g-command steps** (the stopping-distance law): it now plans with 80 % of the authority
  and 40 % of the pitch channel's remaining travel, instead of 70 % and half. Half-stick g onset at M0.8–0.9 is
  t90 ≈ 0.69–0.81 s instead of 0.78–0.86 s, and full-stick onset at M0.9 is 14.6 g/s instead of 12.9 g/s.
  Going further overshot a 150° Mouse-Aim reversal and the negative g limit. Half-stick g overshoot on the
  unstable types is now 9–12 % (was 8–9 %). Part of the slower response is physical: α has to build before the
  load factor follows.
- **The negative G limiter** now predicts from the Nz rate like the positive one.
- **Neutral stick** commands n = cos γ with no bank compensation, as the F-16's g-command law does. Banked, the jet
  descends unless the pilot pulls, and inverted it pulls toward the ground. The old path hold made a neutral stick
  pull 1.4 g at 45° bank and 2 g at 60°, then 0 g past 80°. The Mouse-Aim instructor keeps the path-hold base for
  its own planning.
- **α beyond the Mouse-Aim cap** on the F-22, F-35, Su-57 and J-20 comes with the aft half of the stick only. A
  released stick then brings the nose down: over the top of a loop at 45 m/s, a neutral stick's ~1 g otherwise held
  the jet at its 60° limit.

## Keyboard

A key taking over its axis now ramps from the stick already applied. Before, it ramped from centre, so pressing S
in a hard Mouse-Aim turn first unloaded the jet by ~1 g for 0.3–0.7 s (`App.ts`).

## Not changed: J-20 above Mach 1 at altitude

At 9 km the J-20 pulls 7.1 g at M0.9 but only 3.4 g at M1.2 (Su-57 9.0, F-22 8.9). Its estimated aerodynamics give
the canards about a quarter of the Su-57 stabilator's nose-up authority above Mach 1. Its supersonic stability is
also the strongest of the six, because its spec puts the CG at a +1 % static margin. That margin was chosen so that
full nose-down canard recovers it from a zoom-climb stall; at −1 % to −3 % it settles in a deep stall at ~110–116°
α. Moving the CG aft only reaches 3.8–4.4 g at M1.2. Lower down, the dynamic pressure is high enough for the
same α, so the limitation is mostly a high-altitude one.

A proper fix needs a better estimate of the canard's supersonic effectiveness, and there is no public source for
it.
