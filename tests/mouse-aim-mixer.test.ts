import { describe, expect, it } from 'vitest';
import { trimmedAircraft } from './helpers/sim';
import { Instructor } from '../src/control/Instructor';
import { AimState } from '../src/control/AimState';
import { MouseAimMixer, type KeyAxes, type MixedStick } from '../src/control/MouseAimMixer';
import type { Aircraft } from '../src/sim/Aircraft';
import { Vec3 } from '../src/sim/math/vec3';
import { newBodyState } from '../src/sim/body/RigidBody6DOF';
import { RAD } from '../src/sim/units';

/**
 * Mouse Aim with the keyboard mixed in (same frame/step structure as the app: 60 Hz frames, 240 Hz physics): held
 * keys take over their own axis, the mouse keeps aiming, and the instructor flies the rest without fighting them.
 */
const RAMP = 0.18;
type Input = { pitch?: number; roll?: number; yaw?: number; mouse?: [number, number] };
interface Frame {
  t: number;
  ac: Aircraft;
  aim: AimState;
  /** angle between the aim and the nose (deg) */
  offset: number;
  /** aim direction (NED) */
  aimDir: Vec3;
}

function fly(
  id: string,
  T: number,
  input: (t: number) => Input,
  each: (f: Frame) => void,
  opts: { alt?: number; V?: number; limiterOff?: boolean; throttle?: (t: number) => number } = {},
): Aircraft {
  const { ac, cmd } = trimmedAircraft(id, { alt: opts.alt ?? 4000, V: opts.V ?? 230 });
  const limiterOn = !opts.limiterOff;
  ac.freezeFuel = true;
  const aim = new AimState();
  aim.reset(0, 0);
  const mix = new MouseAimMixer(aim, new Instructor());
  const keys: KeyAxes = { pitch: null, roll: null, yaw: null };
  const ramped = { pitch: 0, roll: 0, yaw: 0 };
  const out: MixedStick = { pitch: 0, roll: 0, yaw: 0, pitchByInstructor: true };
  const st = newBodyState();
  const nose = new Vec3(),
    aimDir = new Vec3();
  const frame = 1 / 60;
  for (let t = 0; t < T; t += frame) {
    const k = input(t);
    for (const a of ['pitch', 'roll', 'yaw'] as const) {
      ramped[a] += Math.max(-frame / RAMP, Math.min(frame / RAMP, (k[a] ?? 0) - ramped[a]));
      keys[a] = k[a] !== undefined ? ramped[a] : null;
    }
    if (k.mouse) aim.applyMouse(k.mouse[0], k.mouse[1], 0.0022, false);
    mix.frame(keys, ac, frame);
    for (let i = 0; i < 4; i++) {
      const s = mix.command(keys, ac, frame / 4, limiterOn, out);
      const throttle = opts.throttle ? opts.throttle(t) : cmd.throttle;
      ac.step(frame / 4, { ...cmd, throttle, alphaLimiter: limiterOn, pitch: s.pitch, roll: s.roll, yaw: s.yaw, pitchByInstructor: s.pitchByInstructor });
    }
    ac.readState(st);
    st.quat.rotate(nose.set(1, 0, 0), nose);
    aim.direction(aimDir);
    each({ t: t + frame, ac, aim, offset: Math.acos(Math.min(1, nose.dot(aimDir))) * RAD, aimDir });
  }
  expect(ac.crashed).toBe(false);
  return ac;
}

for (const id of ['f16c', 'j20', 'su57'])
  describe(`Mouse Aim + keyboard (${id})`, () => {
    it('a held pull (S) pitches up without rolling; the aim rides with the nose; no snap back on release', () => {
      let maxRoll = 0,
        maxOffset = 0,
        pitchAtRelease = 0;
      const ac = fly(
        id,
        7,
        (t) => (t > 0.5 && t < 2 ? { pitch: 1 } : {}),
        (f) => {
          maxRoll = Math.max(maxRoll, Math.abs(f.ac.obs.roll * RAD));
          if (f.t > 0.6 && f.t < 2) {
            maxOffset = Math.max(maxOffset, f.offset);
            pitchAtRelease = f.ac.obs.pitch * RAD;
          }
        },
      );
      expect(maxRoll).toBeLessThan(8);
      expect(maxOffset).toBeLessThan(1.5);
      expect(pitchAtRelease).toBeGreaterThan(20);
      // the g unloads onto the climb the pull started instead of diving back to the old aim at 0°
      expect(ac.obs.pitch * RAD).toBeGreaterThan(8);
    });

    it('mouse and keys together: aim moved right while S is held → a tighter right turn, never inverted', () => {
      const turn = (pull: boolean) => {
        let hdg = 0,
          maxRoll = 0;
        fly(
          id,
          4,
          (t) => ({ ...(pull && t > 0.3 && t < 3 ? { pitch: 0.6 } : {}), ...(t > 0.3 && t < 0.6 ? { mouse: [12, 0] as [number, number] } : {}) }),
          (f) => {
            hdg = f.ac.obs.heading * RAD;
            maxRoll = Math.max(maxRoll, Math.abs(f.ac.obs.roll * RAD));
          },
        );
        return { hdg: hdg > 180 ? hdg - 360 : hdg, maxRoll };
      };
      const mouseOnly = turn(false),
        withKey = turn(true);
      expect(mouseOnly.hdg).toBeGreaterThan(8);
      expect(withKey.hdg).toBeGreaterThan(mouseOnly.hdg + 3);
      expect(withKey.maxRoll).toBeLessThan(100);
    });

    it('a held roll (A) rolls without moving the aim; released, the instructor levels the wings again', () => {
      let maxRoll = 0,
        aimDrift = 0;
      const start = new Vec3(1, 0, 0);
      const ac = fly(
        id,
        7,
        (t) => (t > 0.5 && t < 1.1 ? { roll: -1 } : {}),
        (f) => {
          maxRoll = Math.max(maxRoll, Math.abs(f.ac.obs.roll * RAD));
          aimDrift = Math.max(aimDrift, Math.acos(Math.min(1, start.dot(f.aimDir))) * RAD);
        },
      );
      expect(maxRoll).toBeGreaterThan(30);
      expect(aimDrift).toBeLessThan(1e-6);
      expect(Math.abs(ac.obs.roll * RAD)).toBeLessThan(5);
    });
  });

describe('Mouse Aim + keyboard: Cobra (Su-57, α limiter off)', () => {
  it('a held pull (S) at 450 km/h goes past 80° α; released, the jet recovers wings level and the aim (and camera) are upright', () => {
    let aMax = 0,
      maxTilt = 0;
    const ac = fly(
      'su57',
      12,
      (t) => (t > 0.5 && t < 3 ? { pitch: 1 } : {}),
      (f) => {
        aMax = Math.max(aMax, f.ac.obs.alpha * RAD);
        maxTilt = Math.max(maxTilt, Math.abs(Math.asin(Math.sin(f.ac.obs.roll) * Math.cos(f.ac.obs.pitch)) * RAD));
        if (f.t > 9) expect(Math.cos(f.aim.pitch), `aim frame at ${f.t.toFixed(1)} s`).toBeGreaterThan(0);
      },
      { alt: 1000, V: 125, limiterOff: true, throttle: (t) => (t < 3 ? 0.4 : 1.1) },
    );
    expect(aMax).toBeGreaterThan(80);
    expect(maxTilt).toBeLessThan(30);
    expect(ac.obs.alpha * RAD).toBeLessThan(30);
  });
});

describe('MouseAimMixer.reset', () => {
  it('a respawn forgets the keys of the last flight: the first step does not seed their stick', () => {
    const { ac, cmd } = trimmedAircraft('f16c', { alt: 4000, V: 230 });
    const aim = new AimState();
    aim.reset(0, 0);
    const ins = new Instructor();
    const mix = new MouseAimMixer(aim, ins);
    const out: MixedStick = { pitch: 0, roll: 0, yaw: 0, pitchByInstructor: true };
    // a full pull held on the keys
    for (let i = 0; i < 20; i++) {
      const s = mix.command({ pitch: 1, roll: null, yaw: null }, ac, 1 / 240, true, out);
      ac.step(1 / 240, { ...cmd, pitch: s.pitch, roll: s.roll, yaw: s.yaw, pitchByInstructor: s.pitchByInstructor });
    }
    // respawn: the same aircraft trimmed again, instructor and mixer restarted, no key held
    const again = trimmedAircraft('f16c', { alt: 4000, V: 230 });
    ins.reset();
    mix.reset();
    aim.reset(0, 0);
    const s = mix.command({ pitch: null, roll: null, yaw: null }, again.ac, 1 / 240, true, out);
    // the instructor's own stick for a trimmed jet aimed at its nose: near centre, not the old full pull
    expect(Math.abs(s.pitch)).toBeLessThan(0.3);
  });
});


/**
 * The mouse pulling a loop: the aim kept up to 45° ahead of the nose (as a pilot leads it), carried over the top and
 * round. The aim's frame used to be "righted" while it was over the top ahead of a nose still climbing upright — the
 * mouse's up turned round, the aim bounced back toward the vertical and the instructor rolled the jet at 120–190°/s to
 * chase it (all but the F-16 and F-35B, near the vertical); on the way down the loop was planned as a level reversal.
 */
describe('Mouse Aim: loops and tail slides', () => {
  for (const id of ['f22a', 'f35a', 'j20', 'su27'])
    it(`${id}: a loop pulled with the mouse goes over the top without rolling`, () => {
      let offset = 0,
        pulled = 0,
        maxP = 0,
        maxBeta = 0;
      fly(
        id,
        30,
        () => {
          if (offset > 45 || pulled >= 2 * Math.PI) return {};
          pulled += 5 * 0.0022;
          return { mouse: [0, -5] };
        },
        (f) => {
          offset = f.offset;
          maxP = Math.max(maxP, Math.abs(f.ac.obs.p * RAD));
          maxBeta = Math.max(maxBeta, Math.abs(f.ac.obs.beta * RAD));
        },
        { alt: 3000, V: 250 },
      );
      expect(pulled).toBeGreaterThan(6);
      expect(maxP).toBeLessThan(20);
      expect(maxBeta).toBeLessThan(5);
    });

  it('F-35B: out of speed straight up, it falls through and pulls out without corkscrewing', () => {
    let maxP = 0,
      slid = false;
    fly(
      'f35b',
      40,
      (t) => (t < 1 / 60 ? { mouse: [0, -(88 * Math.PI) / 180 / 0.0022] } : {}),
      (f) => {
        if (f.ac.obs.V < 5) slid = true;
        if (slid) maxP = Math.max(maxP, Math.abs(f.ac.obs.p * RAD));
      },
      { alt: 3000, V: 250 },
    );
    expect(slid).toBe(true);
    // the aim straight up behind a nose falling straight down lies in every lift plane: the roll command flipped with
    // the noise and the jet spun about its nose at 110–160°/s
    expect(maxP).toBeLessThan(50);
  });
});
