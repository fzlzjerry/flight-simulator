import { describe, expect, it } from 'vitest';
import { RigidBody6DOF, newBodyState, type MassProps } from '../src/sim/body/RigidBody6DOF';
import { Mat3 } from '../src/sim/math/mat3';
import { Vec3 } from '../src/sim/math/vec3';
import { Quat } from '../src/sim/math/quat';

const mp = (m: number, I: Mat3): MassProps => ({ mass: m, inertia: I, inertiaInv: I.invert(), h: new Vec3() });
const dt = 1 / 240;

describe('RigidBody6DOF', () => {
  it('free fall matches the analytic solution (RK4 exact for constant acceleration)', () => {
    const b = new RigidBody6DOF();
    const s = newBodyState();
    s.pos.set(0, 0, -1000);
    s.vel.set(100, 0, 0);
    s.quat.copy(Quat.fromEuler(0.3, 0.2, 0.1));
    b.spawn(s);
    const g = 9.81;
    const m = mp(1000, Mat3.inertia(100, 200, 300, 10));
    for (let i = 0; i < 240 * 10; i++)
      b.step(dt, m, (st, out) => {
        const gd = st.quat.rotateInverse(new Vec3(0, 0, 1));
        out.F.copy(gd.scale(m.mass * g));
        out.M.set(0, 0, 0);
      });
    const r = b.snapshot();
    // initial NED velocity
    const v0 = Quat.fromEuler(0.3, 0.2, 0.1).rotate(new Vec3(100, 0, 0));
    expect(r.pos.x).toBeCloseTo(v0.x * 10, 6);
    expect(r.pos.y).toBeCloseTo(v0.y * 10, 6);
    expect(r.pos.z).toBeCloseTo(-1000 + v0.z * 10 + 0.5 * g * 100, 6);
  });

  it('torque-free tumbling brick conserves angular momentum and kinetic energy', () => {
    const I = Mat3.inertia(2.5, 7.2, 8.1, 0.4);
    const m = mp(10, I);
    const b = new RigidBody6DOF();
    const s = newBodyState();
    s.omega.set(0.2, 3.0, 0.5); // near the intermediate axis → chaotic-looking tumbling (worst case)
    b.spawn(s);
    const H0 = (() => {
      const st = b.snapshot();
      return st.quat.rotate(I.mulVec(st.omega));
    })();
    const E0 = 0.5 * s.omega.dot(I.mulVec(s.omega));
    let maxDE = 0;
    let prevE = E0;
    let maxStepIncrease = 0;
    for (let i = 0; i < 240 * 60; i++) {
      b.step(dt, m, (_st, out) => {
        out.F.set(0, 0, 0);
        out.M.set(0, 0, 0);
      });
      const st = b.snapshot();
      const E = 0.5 * st.omega.dot(I.mulVec(st.omega));
      maxDE = Math.max(maxDE, Math.abs(E - E0) / E0);
      maxStepIncrease = Math.max(maxStepIncrease, (E - prevE) / E0);
      prevE = E;
    }
    const st = b.snapshot();
    const H = st.quat.rotate(I.mulVec(st.omega));
    expect(Vec3.sub(H, H0).length() / H0.length()).toBeLessThan(1e-6);
    expect(maxDE).toBeLessThan(1e-6);
    // this per-step drift bound is what energy.test.ts uses as its numerical tolerance
    expect(maxStepIncrease).toBeLessThan(1e-9);
  });

  it('ballistic flight in uniform gravity conserves translational + potential energy', () => {
    const b = new RigidBody6DOF();
    const s = newBodyState();
    s.vel.set(250, 0, -80);
    s.omega.set(0, 0.2, 0);
    s.pos.set(0, 0, -3000);
    b.spawn(s);
    const m = mp(10000, Mat3.inertia(1e4, 7e4, 8e4, 1e3));
    const g = 9.80665;
    const energy = () => {
      const st = b.snapshot();
      return 0.5 * m.mass * st.vel.lengthSq() + 0.5 * st.omega.dot(m.inertia.mulVec(st.omega)) + m.mass * g * -st.pos.z;
    };
    const E0 = energy();
    let worst = 0;
    for (let i = 0; i < 240 * 30; i++) {
      b.step(dt, m, (st, out) => {
        out.F.copy(st.quat.rotateInverse(new Vec3(0, 0, 1)).scale(m.mass * g));
        out.M.set(0, 0, 0);
      });
      worst = Math.max(worst, Math.abs(energy() - E0) / E0);
    }
    expect(worst).toBeLessThan(1e-9);
  });
});
