import { describe, expect, it } from 'vitest';
import { Vec3 } from '../src/sim/math/vec3';
import { Quat } from '../src/sim/math/quat';
import { Mat3, solve3 } from '../src/sim/math/mat3';
import { DEG, wrapPi } from '../src/sim/units';

describe('Quat', () => {
  it('round-trips aerospace Euler angles', () => {
    for (const [psi, theta, phi] of [
      [10, 20, 30],
      [-170, 80, -45],
      [90, -60, 179],
      [0, 0, 0],
    ]) {
      const q = Quat.fromEuler(psi * DEG, theta * DEG, phi * DEG);
      const e = q.toEuler();
      expect(e.psi / DEG).toBeCloseTo(psi, 9);
      expect(e.theta / DEG).toBeCloseTo(theta, 9);
      expect(e.phi / DEG).toBeCloseTo(phi, 9);
    }
  });

  it('rotates body x-axis to the heading/pitch direction in NED', () => {
    const q = Quat.fromEuler(90 * DEG, 30 * DEG, 0);
    const v = q.rotate(new Vec3(1, 0, 0));
    // heading east, pitched up 30°: NED = (0, cos30, -sin30)
    expect(v.x).toBeCloseTo(0, 12);
    expect(v.y).toBeCloseTo(Math.cos(30 * DEG), 12);
    expect(v.z).toBeCloseTo(-Math.sin(30 * DEG), 12);
  });

  it('rotate and rotateInverse are inverse', () => {
    const q = Quat.fromEuler(0.3, -0.7, 2.1);
    const v = new Vec3(1.5, -2, 0.25);
    const w = q.rotateInverse(q.rotate(v));
    expect(w.x).toBeCloseTo(v.x, 12);
    expect(w.y).toBeCloseTo(v.y, 12);
    expect(w.z).toBeCloseTo(v.z, 12);
  });

  it('positive roll puts the right wing down (body +y gets +D component)', () => {
    const q = Quat.fromEuler(0, 0, 30 * DEG);
    const v = q.rotate(new Vec3(0, 1, 0));
    expect(v.z).toBeGreaterThan(0);
  });

  it('fromTo maps vectors', () => {
    const a = new Vec3(1, 2, 3).normalize();
    const b = new Vec3(-2, 0.5, 1).normalize();
    const r = Quat.fromTo(a, b).rotate(a);
    expect(r.x).toBeCloseTo(b.x, 10);
    expect(r.y).toBeCloseTo(b.y, 10);
    expect(r.z).toBeCloseTo(b.z, 10);
  });
});

describe('Mat3', () => {
  it('inverts an inertia tensor', () => {
    const I = Mat3.inertia(12875, 75674, 85552, 1331);
    const inv = I.invert();
    const v = new Vec3(1, 2, 3);
    const r = inv.mulVec(I.mulVec(v));
    expect(r.x).toBeCloseTo(1, 10);
    expect(r.y).toBeCloseTo(2, 10);
    expect(r.z).toBeCloseTo(3, 10);
  });

  it('solve3 solves a linear system', () => {
    const x = solve3([2, 1, 0, 1, 3, 1, 0, 1, 4], [3, 5, 5])!;
    expect(x[0]).toBeCloseTo(1, 12);
    expect(x[1]).toBeCloseTo(1, 12);
    expect(x[2]).toBeCloseTo(1, 12);
  });
});

describe('wrapPi', () => {
  it('wraps', () => {
    expect(wrapPi(3 * Math.PI)).toBeCloseTo(Math.PI, 12);
    expect(wrapPi(-3.5 * Math.PI)).toBeCloseTo(0.5 * Math.PI, 12);
  });
});
