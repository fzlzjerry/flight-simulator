import { afterEach, describe, expect, it } from 'vitest';
import { AirfieldStructures } from '../src/sim/combat/AirfieldStructures';
import { LAYOUTS, buildingKey, structureTop } from '../src/world/airfieldLayout';
import { Vec3 } from '../src/sim/math/vec3';

const home = LAYOUTS[0];
const find = (kind: string) => home.buildings.findIndex((b) => b.kind === kind);
/** a burst on (or `off` m beside, toward the runway) the building's roof */
const at = (i: number, off = 0, onRoof = true) => {
  const b = home.buildings[i], [n, e] = home.field.point((b.u0 + b.u1) / 2, b.v0 - off);
  return new Vec3(n, e, -(home.field.elevation + (onRoof && off === 0 ? b.height : 0)));
};

describe('airfield buildings under fire', () => {
  const s = new AirfieldStructures();
  afterEach(() => s.reset());

  it('a 2000 lb bomb on the tower brings it down to rubble, which the physics then meets', () => {
    const i = find('tower'), b = home.buildings[i], [n, e] = home.field.point((b.u0 + b.u1) / 2, (b.v0 + b.v1) / 2);
    expect(structureTop(n, e, s.ruins)).toBeCloseTo(home.field.elevation + b.height, 5);
    const down = s.burst(at(i), 470, 'blast-frag', 1);
    expect(down).toContain(buildingKey(home, i));
    expect(s.ruins.keys.has(buildingKey(home, i))).toBe(true);
    expect(structureTop(n, e, s.ruins)!).toBeLessThan(home.field.elevation + 3.1);
    expect(s.events.map((ev) => ev.key)).toContain(buildingKey(home, i)); // (the offices beside it go too)
  });

  it('a 500 lb near miss 30 m off a hangar damages it without bringing it down', () => {
    const i = find('hangar');
    s.burst(at(i, 30, false), 100, 'blast-frag', 1);
    expect(s.ruins.keys.has(buildingKey(home, i))).toBe(false);
    expect(s.strength(buildingKey(home, i))).toBeLessThanOrEqual(1);
  });

  it('a hardened shelter takes four 500 lb direct hits, or one 2000 lb', () => {
    const i = find('has'), key = buildingKey(home, i);
    for (let k = 0; k < 3; k++) s.burst(at(i), 100, 'blast-frag', k);
    expect(s.ruins.keys.has(key)).toBe(false);
    s.burst(at(i), 100, 'blast-frag', 4);
    expect(s.ruins.keys.has(key)).toBe(true);
    s.reset();
    expect(s.ruins.keys.size).toBe(0);
    s.burst(at(i), 470, 'blast-frag', 5);
    expect(s.ruins.keys.has(key)).toBe(true);
  });
});
