import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { intakeDuct, loftBody, loftShell, mirrorY, pchip, type LoftSection } from '../src/render/aircraft/loft';
import { keyLabel } from '../src/input/bindings';

/** Signed volume of a closed mesh (positive when wound outward). */
function volume(geo: THREE.BufferGeometry): number {
  const p = geo.getAttribute('position');
  const idx = geo.getIndex();
  const a = new THREE.Vector3(),
    b = new THREE.Vector3(),
    c = new THREE.Vector3();
  let v = 0;
  const n = idx ? idx.count : p.count;
  for (let i = 0; i < n; i += 3) {
    a.fromBufferAttribute(p, idx ? idx.getX(i) : i);
    b.fromBufferAttribute(p, idx ? idx.getX(i + 1) : i + 1);
    c.fromBufferAttribute(p, idx ? idx.getX(i + 2) : i + 2);
    v += a.dot(b.cross(c)) / 6;
  }
  return v;
}

/** A diamond-section body 4 m long, 1 m wide, 0.6 m tall, pointed at both ends ('half' form, chine at index 1). */
const diamond = (w: number, h: number) => [
  [0, -h / 2],
  [w / 2, 0],
  [0, h / 2],
] as [number, number][];
const secs: LoftSection[] = [
  { x_m: 0, pts: diamond(0, 0) },
  { x_m: -1, pts: diamond(1, 0.6) },
  { x_m: -3, pts: diamond(1, 0.6) },
  { x_m: -4, pts: diamond(0, 0) },
];

describe('lofted bodies', () => {
  it('pchip passes through its points and stays monotone between them', () => {
    const f = pchip([0, -1, -3, -4], [0, 1, 1, 0]);
    expect(f(-1)).toBeCloseTo(1, 9);
    expect(f(-2)).toBeCloseTo(1, 9); // flat segment stays flat (no overshoot)
    expect(f(-0.5)).toBeGreaterThan(0);
    expect(f(-0.5)).toBeLessThanOrEqual(1);
  });

  it('a closed body is wound outward and has the volume of its sections', () => {
    const { surface, cap } = loftBody(secs, 'half', [1], { S: 4, dx: 0.05 });
    expect(cap).toBeNull(); // pointed tail: no end cap
    const v = volume(surface);
    // diamond area 0.5·w·h = 0.3 m² over 2 m + two 1 m cones of ≈ ⅓·0.3 (the PCHIP taper is a little fuller)
    expect(v).toBeGreaterThan(0.3 * 2 + 2 * (0.3 / 3) * 0.9);
    expect(v).toBeLessThan(0.3 * 4);
    const box = new THREE.Box3().setFromBufferAttribute(surface.getAttribute('position') as THREE.BufferAttribute);
    expect(box.max.x).toBeCloseTo(0, 6);
    expect(box.min.x).toBeCloseTo(-4, 6);
    expect(box.max.y).toBeCloseTo(0.5, 3);
    expect(box.min.y).toBeCloseTo(-0.5, 3);
  });

  it('creases split the vertices (sharp chine normals), smooth points do not', () => {
    const { surface } = loftBody(secs, 'half', [1], { S: 4, dx: 0.5 });
    const p = surface.getAttribute('position');
    const n = surface.getAttribute('normal');
    // vertices at the chine (y = ±0.5 in the parallel middle part) appear twice with different normals
    const chine: THREE.Vector3[] = [];
    for (let i = 0; i < p.count; i++)
      if (Math.abs(p.getX(i) + 2) < 1e-6 && Math.abs(Math.abs(p.getY(i)) - 0.5) < 1e-6) chine.push(new THREE.Vector3().fromBufferAttribute(n, i));
    expect(chine.length).toBe(4); // two chines × two patches
    // the upper and lower facets' normals at the same chine differ by the facet angle
    const right = chine.filter((v) => v.y > 0);
    expect(right.length).toBe(2);
    expect(right[0].angleTo(right[1])).toBeGreaterThan(0.5);
  });

  it('an aft section with area gets an aft-facing cap; mirroring keeps the winding outward', () => {
    const cut: LoftSection[] = [secs[0], secs[1], { x_m: -3, pts: diamond(1, 0.6) }];
    const { surface, cap } = loftBody(cut, 'loop', [], { S: 4 });
    expect(cap).not.toBeNull();
    const cn = cap!.getAttribute('normal');
    for (let i = 0; i < cn.count; i++) expect(cn.getX(i)).toBeLessThan(-0.99);
    void surface;
    const pod: LoftSection[] = secs.map((s) => ({ x_m: s.x_m, pts: [[1 + 0.5 * (s.pts[1][0] * 2), s.pts[0][1]], [1 + s.pts[1][0], 0], [1, s.pts[2][1]], [1 - s.pts[1][0], 0]] as [number, number][] }));
    const g = loftBody(pod, 'loop', [], { S: 3 }).surface;
    expect(volume(g)).toBeGreaterThan(0);
    expect(volume(mirrorY(g))).toBeCloseTo(volume(g), 6);
  });

  it('an open shell (canopy) faces away from its sill', () => {
    const can: LoftSection[] = [
      { x_m: 0, pts: [[0, -0.1], [0, -0.1], [0, -0.1]] },
      { x_m: -1, pts: [[0, -0.6], [0.3, -0.45], [0.45, 0]] },
      { x_m: -2, pts: [[0, -0.1], [0, -0.1], [0, -0.1]] },
    ];
    const g = loftShell(can, { S: 4, dx: 0.1 });
    const p = g.getAttribute('position');
    const n = g.getAttribute('normal');
    // at the apex the normal points up (−z, body frame)
    let best = -1,
      zmin = Infinity;
    for (let i = 0; i < p.count; i++)
      if (p.getZ(i) < zmin) {
        zmin = p.getZ(i);
        best = i;
      }
    expect(n.getZ(best)).toBeLessThan(-0.9);
  });

  it('a duct intake is open: lip ring faces forward, the inner duct faces its axis', () => {
    const lip: [number, number, number][] = [
      [-5.6, 1.0, 0],
      [-5.4, 1.7, 0],
      [-5.8, 1.45, 1],
      [-6.0, 1.0, 1],
    ];
    const { outer, inner } = intakeDuct(lip, 0.06, 1.8, 3);
    const op = outer.getAttribute('position');
    const on = outer.getAttribute('normal');
    // outer-shell faces at the top (z ≈ −0.06) point up
    let up = 0;
    for (let i = 0; i < op.count; i++) if (op.getZ(i) < -0.05 && Math.abs(on.getZ(i)) > 0.9) up += on.getZ(i) < 0 ? 1 : -1;
    expect(up).toBeGreaterThan(0);
    const ip = inner.getAttribute('position');
    const inn = inner.getAttribute('normal');
    // inner-duct floor (z ≈ 1) faces up into the duct
    let floor = 0;
    for (let i = 0; i < ip.count; i++) if (ip.getZ(i) > 0.95 && Math.abs(inn.getZ(i)) > 0.9) floor += inn.getZ(i) < 0 ? 1 : -1;
    expect(floor).toBeGreaterThan(0);
  });
});

describe('key labels', () => {
  it('names KeyboardEvent codes the way the menu shows them', () => {
    expect(keyLabel('KeyR')).toBe('R');
    expect(keyLabel('Digit3')).toBe('3');
    expect(keyLabel('Backquote')).toBe('`');
    expect(keyLabel('ArrowUp')).toBe('↑');
    expect(keyLabel('Enter')).toBe('Enter');
  });
});
