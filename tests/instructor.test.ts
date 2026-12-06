import { describe, expect, it } from 'vitest';
import { trimmedAircraft, fly, DT } from './helpers/sim';
import { allAircraftIds } from './helpers/load';
import { Instructor } from '../src/control/Instructor';
import { AimState } from '../src/control/AimState';
import { Vec3 } from '../src/sim/math/vec3';
import { newBodyState } from '../src/sim/body/RigidBody6DOF';
import { DEG, RAD } from '../src/sim/units';
import { WindField } from '../src/sim/weather/Wind';

describe('steady aim reference in crosswind', () => {
  it.each([-15, -8, 0, 8, 15])('centres the nose, not the ground track, in %s m/s', speed => {
    const { ac, cmd } = trimmedAircraft('f16c', { alt: 300, V: 150 });
    const ins = new Instructor(), aim = new Vec3(Math.cos(ac.obs.pitch), 0, -Math.sin(ac.obs.pitch));
    const wind = new WindField();
    wind.registerSource('uniform', { velocityAt: (_, out) => out.set(0, speed, 0) });
    ac.world.wind = wind;
    fly(ac, 30, () => ({ ...cmd, ...ins.update(aim, ac, DT) }));
    const nose = ac.readState(newBodyState()).quat.rotate(new Vec3(1, 0, 0));
    expect(Math.acos(Math.min(1, nose.dot(aim))) * RAD).toBeLessThan(1);
    if (speed !== 0) expect(Math.abs(ac.obs.track - ac.obs.heading) * RAD).toBeGreaterThan(2);
  });
  it('keeps the ground track for a navigation director', () => {
    const { ac, cmd } = trimmedAircraft('f16c', { alt: 300, V: 150 });
    const ins = new Instructor('track'), aim = new Vec3(Math.cos(ac.obs.pitch), 0, -Math.sin(ac.obs.pitch));
    ac.world.wind = new WindField();
    ac.world.wind.registerSource('uniform', { velocityAt: (_, out) => out.set(0, 15, 0) });
    fly(ac, 30, () => ({ ...cmd, ...ins.update(aim, ac, DT) }));
    expect(Math.abs(Math.sin(ac.obs.track)) * RAD).toBeLessThan(1);
    expect(Math.abs(Math.sin(ac.obs.heading)) * RAD).toBeGreaterThan(4);
  });
});

interface Result {
  t2: number;
  overshoot: number;
  rollReversals: number;
  finalErr: number;
  maxNz: number;
  maxAlphaExcess: number;
  nzLimit: number;
}

/** Closed loop: aircraft + FCS + instructor tracking a fixed world aim direction (heading/elevation offsets in deg). */
function track(id: string, alt: number, V: number, dHdg: number, dElev: number, T: number, throttle: 'cruise' | 'ab'): Result | null {
  let sp: ReturnType<typeof trimmedAircraft>;
  try {
    sp = trimmedAircraft(id, { alt, V });
  } catch {
    return null; // outside this aircraft's level-flight envelope (no trim)
  }
  const { ac, cmd } = sp;
  ac.freezeFuel = true;
  const aim = new AimState();
  aim.reset(dHdg * DEG, dElev * DEG);
  const ins = new Instructor();
  const dir = new Vec3(),
    nose = new Vec3();
  const st = newBodyState();
  const r: Result = { t2: -1, overshoot: 0, rollReversals: 0, finalErr: 180, maxNz: 0, maxAlphaExcess: -90, nzLimit: ac.data.fcs.limits.nzMax };
  let lastSign = 0;
  fly(
    ac,
    T,
    () => {
      const o = ins.update(aim.direction(dir), ac, DT);
      return { ...cmd, throttle: throttle === 'ab' ? 1.1 : cmd.throttle, pitchByInstructor: true, pitch: o.pitch, roll: o.roll, yaw: o.yaw };
    },
    (t) => {
      const o = ac.obs;
      ac.readState(st);
      st.quat.rotate(nose.set(1, 0, 0), nose);
      const err = Math.acos(Math.min(1, nose.dot(aim.direction(dir)))) * RAD;
      r.finalErr = err;
      r.maxNz = Math.max(r.maxNz, o.nz);
      const aLim = Math.min(ac.fcs.alphaLimit(o.mach, true), ac.fcs.alphaLimitForNz(Math.max(o.nz, 1)) * DEG);
      r.maxAlphaExcess = Math.max(r.maxAlphaExcess, (o.alpha - aLim) * RAD);
      if (r.t2 < 0 && err < 2) r.t2 = t;
      if (r.t2 >= 0) {
        r.overshoot = Math.max(r.overshoot, err);
        if (Math.abs(o.p * RAD) > 5) {
          const s = Math.sign(o.p);
          if (lastSign !== 0 && s !== lastSign) r.rollReversals++;
          lastSign = s;
        }
      }
    },
  );
  expect(ac.crashed).toBe(false);
  return r;
}

// [alt, V, Δheading°, Δelevation°, T s, throttle, extreme?]
// "extreme" = energy-exhausting manoeuvres (150° reversals, slow turn at 140 m/s): full acceptance on the F-16
// (NASA data, regression anchor); estimated aircraft must stay safe (no crash, G within the limit, α within the
// limit while afterburner energy is available) and their tracking metrics are reported (docs/reports/phase-2.md).
const ACCEPT: [number, number, number, number, number, 'cruise' | 'ab', boolean][] = [
  [5000, 250, 3, 0, 8, 'cruise', false],
  [5000, 250, -2, -2, 8, 'cruise', false],
  [5000, 250, 30, 0, 12, 'cruise', false],
  [5000, 250, 0, 45, 15, 'cruise', false],
  [5000, 250, 0, -45, 15, 'cruise', false],
  [5000, 250, 90, 0, 18, 'cruise', false],
  [5000, 250, -150, 10, 22, 'cruise', true],
  [3000, 350, 90, 0, 18, 'cruise', false],
  [11000, 400, 45, 0, 18, 'cruise', false],
  [5000, 250, 90, 0, 18, 'ab', false],
  [5000, 250, -150, 10, 22, 'ab', true],
  [2000, 140, 60, 10, 18, 'ab', true],
];

for (const id of allAircraftIds())
  describe(`Mouse-Aim instructor (${id}): smooth tracking within limits`, () => {
    for (const [alt, V, dh, de, T, thr, extreme] of ACCEPT) {
      const reportOnly = extreme && id !== 'f16c';
      it(`aim Δhdg ${dh}°, Δelev ${de}° at ${alt} m, ${V} m/s (${thr})${reportOnly ? ' [extreme: safety only]' : ''}`, () => {
        const r = track(id, alt, V, dh, de, T, thr);
        if (!r) {
          console.log(`${id}: ${alt} m / ${V} m/s is outside the level-flight envelope (no trim) — case skipped`);
          return;
        }
        const msg = JSON.stringify(r);
        expect(r.maxNz, msg).toBeLessThanOrEqual(r.nzLimit + 0.2); // G limit
        if (reportOnly) {
          console.log(`REPORT ${id} Δhdg ${dh} Δelev ${de} ${alt} m ${V} m/s ${thr}: ${msg}`);
          if (thr === 'ab') expect(r.maxAlphaExcess, msg).toBeLessThanOrEqual(1);
          return;
        }
        expect(r.t2, msg).toBeGreaterThan(0); // reached within 2°
        expect(r.finalErr, msg).toBeLessThan(2);
        expect(r.overshoot, msg).toBeLessThan(4); // no significant overshoot after arrival
        expect(r.rollReversals, msg).toBeLessThanOrEqual(2); // no roll hunting
        expect(r.maxAlphaExcess, msg).toBeLessThanOrEqual(1); // AoA limit (incl. g-dependent limit) + 1°
      });
    }
  });

/**
 * Slow climbing turns (aim flicked 90° aside and 10° up at 180–220 m/s, cruise thrust): the flight path lags the
 * nose by a large excess α, so the nose swings past the aim before the path arrives. The instructor used to keep
 * the banked pull going and then roll the lift plane round toward a target a few degrees away — the jet departed
 * (errors of 30–60°). The overshoot bound is wider than the acceptance cases' 4°: here the nose must lead the
 * path, and it comes back as the path catches up (the brisker pitch gains put the worst case, the F-22 at 8000 m,
 * at 13°).
 */
for (const id of allAircraftIds())
  describe(`Mouse-Aim instructor (${id}): slow climbing turn`, () => {
    for (const [alt, V] of [
      [6000, 180],
      [8000, 220],
    ] as const)
      it(`aim 90° left, 10° up at ${alt} m, ${V} m/s: arrives without departing`, () => {
        const r = track(id, alt, V, -90, 10, 18, 'cruise');
        if (!r) return;
        const msg = JSON.stringify(r);
        expect(r.t2, msg).toBeGreaterThan(0);
        expect(r.finalErr, msg).toBeLessThan(2);
        expect(r.overshoot, msg).toBeLessThan(15);
        expect(r.rollReversals, msg).toBeLessThanOrEqual(2);
      });
  });

/**
 * Regressions of "the instructor fights the pilot": a freshly started instructor in straight level flight must
 * not roll (it used to start in the lift-plane regime and roll at full rate toward a sub-degree offset), and an aim
 * point moved moderately below the nose is pushed to without banking (it used to roll inverted and pull).
 */
for (const id of allAircraftIds())
  describe(`Mouse-Aim instructor (${id}): no unprompted rolling`, () => {
    for (const [dElev, label] of [
      [0, 'level flight, aim ahead: wings stay level'],
      [-10, 'aim 10° below: pushes without banking'],
      [-25, 'aim 25° below: pushes without banking'],
    ] as const)
      it(label, () => {
        const { ac, cmd } = trimmedAircraft(id, { alt: 3000, V: 250 });
        ac.freezeFuel = true;
        const aim = new AimState();
        aim.reset(0, dElev * DEG);
        const ins = new Instructor();
        const dir = new Vec3(),
          nose = new Vec3();
        const st = newBodyState();
        let maxRoll = 0,
          err = 90;
        fly(
          ac,
          dElev === 0 ? 20 : 10,
          () => {
            const o = ins.update(aim.direction(dir), ac, DT);
            return { ...cmd, pitchByInstructor: true, pitch: o.pitch, roll: o.roll, yaw: o.yaw };
          },
          () => {
            maxRoll = Math.max(maxRoll, Math.abs(ac.obs.roll * RAD));
            ac.readState(st);
            st.quat.rotate(nose.set(1, 0, 0), nose);
            err = Math.acos(Math.min(1, nose.dot(aim.direction(dir)))) * RAD;
          },
        );
        expect(maxRoll).toBeLessThan(dElev === 0 ? 2 : 12);
        expect(err).toBeLessThan(2);
      });
  });

/**
 * Turns toward a level aim: the lift plane carries gravity too. Rolling the lift straight at the target let a held
 * turn spiral down (700–900 m in 25 s), and a target behind was reached by an oblique loop that climbed 650–1000 m,
 * bled the gen-5 jets below 90 m/s at their α cap and never finished the turn.
 */
for (const id of allAircraftIds())
  describe(`Mouse-Aim instructor (${id}): level turns`, () => {
    const pathAndAlt = (ac: ReturnType<typeof trimmedAircraft>['ac'], st: ReturnType<typeof newBodyState>, v: Vec3) => {
      ac.readState(st);
      st.quat.rotate(st.vel, v).normalize();
    };
    it('180° reversal toward a level aim: a level turn on its side, completed', () => {
      const { ac, cmd } = trimmedAircraft(id, { alt: 3000, V: 250 });
      ac.freezeFuel = true;
      const aim = new Vec3(Math.cos(179 * DEG), Math.sin(179 * DEG), 0);
      const ins = new Instructor(), st = newBodyState(), v = new Vec3();
      let climb = 0, err = 180;
      fly(ac, 20, () => {
        const o = ins.update(aim, ac, DT);
        return { ...cmd, pitchByInstructor: true, pitch: o.pitch, roll: o.roll, yaw: o.yaw };
      }, () => {
        climb = Math.max(climb, ac.obs.alt - 3000);
        pathAndAlt(ac, st, v); err = Math.acos(Math.min(1, v.dot(aim))) * RAD;
      });
      expect(ac.crashed).toBe(false);
      expect(climb).toBeLessThan(250);
      expect(err).toBeLessThan(15);
    });
    it('a turn held 60° ahead of the path at full afterburner does not spiral down', () => {
      const { ac, cmd } = trimmedAircraft(id, { alt: 3000, V: 250 });
      ac.freezeFuel = true;
      const ins = new Instructor(), aim = new Vec3();
      fly(ac, 20, () => {
        const h = ac.obs.track + 60 * DEG;
        const o = ins.update(aim.set(Math.cos(h), Math.sin(h), 0), ac, DT);
        return { ...cmd, throttle: ac.data.propulsion.throttle.max, pitchByInstructor: true, pitch: o.pitch, roll: o.roll, yaw: o.yaw };
      });
      expect(ac.crashed).toBe(false);
      expect(ac.obs.alt - 3000).toBeGreaterThan(-450);
    });
  });

describe('AimState.uprightIfLevel (the frame righted after the nose passed the vertical and came back)', () => {
  it('flips an over-the-top aim back to the upright frame when the jet is upright and the aim is not near the vertical', () => {
    const aim = new AimState();
    aim.yaw = -140 * DEG;
    aim.pitch = 162 * DEG;
    const before = aim.direction();
    aim.uprightIfLevel(-1); // jet inverted (top of a loop): unchanged
    expect(aim.pitch * RAD).toBeCloseTo(162, 9);
    aim.uprightIfLevel(1);
    expect(aim.pitch * RAD).toBeCloseTo(18, 9);
    expect(aim.yaw * RAD).toBeCloseTo(40, 9);
    const after = aim.direction();
    expect(after.x).toBeCloseTo(before.x, 9);
    expect(after.y).toBeCloseTo(before.y, 9);
    expect(after.z).toBeCloseTo(before.z, 9);
    expect(Math.cos(aim.pitch)).toBeGreaterThan(0);
    // still near the vertical (80° up): left alone
    aim.yaw = 0;
    aim.pitch = 100 * DEG;
    aim.uprightIfLevel(1);
    expect(aim.pitch * RAD).toBeCloseTo(100, 9);
  });
  it('leaves an aim the mouse pulled over the top ahead of the climbing nose alone (a loop, not a Cobra)', () => {
    const aim = new AimState();
    aim.yaw = 0;
    aim.pitch = 112 * DEG;
    // the jet still upright at 64° nose-up: the aim 48° ahead of it
    aim.uprightIfLevel(0.44, 48 * DEG);
    expect(aim.pitch * RAD).toBeCloseTo(112, 9);
    // the same aim with the nose on it (after a Cobra) is righted
    aim.uprightIfLevel(0.44, 5 * DEG);
    expect(aim.pitch * RAD).toBeCloseTo(68, 9);
  });
});

describe('AimState.pointAt (aim riding with the nose while the keys fly the jet)', () => {
  it('keeps yaw/pitch continuous over the top of a loop', () => {
    const aim = new AimState();
    aim.reset(0, 80 * DEG);
    const d = new Vec3();
    // pitch the nose up through the vertical in a loop (heading 0, elevation 80° → 100° → 170°)
    for (const el of [85, 89.9, 90.1, 100, 140, 170]) {
      const e = el * DEG;
      // direction of an elevation beyond 90° in the vertical plane of heading 0: back over the top
      d.set(Math.cos(e), 0, -Math.sin(e));
      aim.pointAt(d);
      expect(aim.pitch * RAD).toBeCloseTo(el, 6);
      expect(Math.abs(aim.yaw)).toBeLessThan(1e-9);
      const back = aim.direction(new Vec3());
      expect(back.x).toBeCloseTo(d.x, 9);
      expect(back.z).toBeCloseTo(d.z, 9);
    }
  });

  it('stays continuous through the bottom of the loop (pitch 270°) and on into a second one', () => {
    const aim = new AimState();
    aim.reset(0, 170 * DEG);
    const d = new Vec3();
    for (const el of [200, 240, 265, 269.9, 270.1, 280, 330, 380, 450.1]) {
      const e = el * DEG;
      d.set(Math.cos(e), 0, -Math.sin(e));
      aim.pointAt(d);
      expect(aim.pitch * RAD).toBeCloseTo(el, 6);
      expect(Math.abs(aim.yaw)).toBeLessThan(1e-9);
    }
  });
});

describe('Instructor plans with the limits the FCS enforces now', () => {
  it('a gear-down turn banks for the 4 g the FCS allows, holding its height', () => {
    const { ac, cmd } = trimmedAircraft('f16c', { alt: 1500, V: 200 });
    ac.freezeFuel = true;
    const aim = new AimState();
    const ins = new Instructor();
    const dir = new Vec3();
    const fly1 = (T: number, sample: () => void) =>
      fly(ac, T, () => { const o = ins.update(aim.direction(dir), ac, DT); return { ...cmd, throttle: 1, gearDown: true, pitchByInstructor: true, pitch: o.pitch, roll: o.roll, yaw: o.yaw }; }, sample);
    // gear down and locked straight ahead, then a 90° turn
    aim.reset(0, 0);
    fly1(10, () => {});
    expect(ac.gearPos).toBe(1);
    const alt0 = ac.obs.alt;
    let minAlt = alt0;
    aim.reset(90 * DEG, 0);
    fly1(25, () => { minAlt = Math.min(minAlt, ac.obs.alt); });
    // planned for the clean 9 g it rolled to 86° and lost ~150 m: the lift the FCS delivers is the gear-down 4 g
    expect(alt0 - minAlt).toBeLessThan(80);
    expect(ac.crashed).toBe(false);
  });
});


describe('Instructor: a push at altitude (low q̄) stays wings level', () => {
  // 15 km, M0.7: the 1-g α is ~11°. A −1.5 g push for an aim lowered 8° took the F-22 to α −14°, the nose fell far
  // below the aim before the path had bent, and the jet rolled inverted chasing it; an aim on the horizon (8–10° under
  // a nose trimmed at that α) rolled the F-22 50°, the F-16 97°
  for (const id of allAircraftIds())
    for (const [label, lower] of [['aim lowered 8°', 8], ['aim lowered 15°', 15], ['aim on the horizon', -1]] as const)
      it(`${id}: ${label}`, () => {
        let sp: ReturnType<typeof trimmedAircraft>;
        try {
          sp = trimmedAircraft(id, { alt: 15000, V: 207 });
        } catch {
          return; // no level flight there
        }
        const { ac, cmd } = sp;
        ac.freezeFuel = true;
        const aim = new AimState();
        aim.reset(0, lower < 0 ? 0 : ac.obs.alpha - lower * DEG);
        const ins = new Instructor(), dir = new Vec3();
        let maxRoll = 0, minAlpha = 90;
        fly(ac, 20, () => {
          const o = ins.update(aim.direction(dir), ac, DT);
          return { ...cmd, pitchByInstructor: true, pitch: o.pitch, roll: o.roll, yaw: o.yaw };
        }, (t) => {
          maxRoll = Math.max(maxRoll, Math.abs(ac.obs.roll) * RAD);
          // the push itself (the F-16, near its ceiling at M0.7, hunts in pitch afterwards)
          if (t < 4) minAlpha = Math.min(minAlpha, ac.obs.alpha * RAD);
        });
        expect(ac.crashed).toBe(false);
        expect(maxRoll).toBeLessThan(10);
        expect(minAlpha).toBeGreaterThan(-5);
      });
});
