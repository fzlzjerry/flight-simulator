import { describe, expect, it } from 'vitest';
import { SonicBoomDetector } from '../src/audio/SonicBoom';
import { Vec3 } from '../src/sim/math/vec3';

/** a jet flying north along y = 0 at `mach`, past a listener 1 km to the side; when (s) and how the boom arrives */
function pass(mach: number, side = 1000) {
  const d = new SonicBoomDetector(), a = 300, v = new Vec3(mach * a, 0, 0), listener = new Vec3(0, side, 0);
  for (let t = 0; t < 60; t += 0.01) {
    const boom = d.update('jet', new Vec3(-10000 + v.x * t, 0, 0), v, a, listener);
    if (boom) return { t, x: -10000 + v.x * t, ...boom };
  }
  return null;
}

describe('sonic booms', () => {
  it('a supersonic pass is heard after the jet has gone by, when its Mach cone reaches the listener', () => {
    const m = 1.5, b = pass(m)!;
    // the cone's half-angle: the jet is side / tan μ beyond the listener's abeam point when the cone arrives
    const mu = Math.asin(1 / m);
    expect(b.x).toBeCloseTo(1000 / Math.tan(mu), -1);
    expect(b.strength).toBeGreaterThan(1.0); expect(b.spacing_s).toBeGreaterThan(0.09);
  });
  it('no boom subsonic; a far pass is weaker with the shocks further apart', () => {
    expect(pass(0.95)).toBeNull();
    const near = pass(1.4, 1000)!, far = pass(1.4, 12000)!;
    expect(far.strength).toBeLessThan(near.strength / 5);
    expect(far.spacing_s).toBeGreaterThan(near.spacing_s * 1.7);
  });
});
