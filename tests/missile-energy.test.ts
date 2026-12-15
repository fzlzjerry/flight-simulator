import { describe, expect, it } from 'vitest';
import { Battlespace } from '../src/sim/combat/Battlespace';
import { missileProfile } from '../src/sim/combat/tuning';
import { Vec3 } from '../src/sim/math/vec3';
import { DEG } from '../src/sim/units';
import type { MissileData } from '../src/sim/data/weaponSchema';
import { catalog, DT, jet } from './helpers/combat';

function projectile(id = 'aim120c', alt = 3000, side = 0) {
  const b = new Battlespace(), owner = jet(b, 'f16c', 0, 0, 0, 0, alt);
  const target = jet(b, 'f16c', 1, Math.sqrt(18000 ** 2 - side ** 2), side, 0, alt);
  b.updateSensors(); owner.sensors.lock = target;
  const data = catalog[id] as MissileData;
  // A flight-only fixture supplies an initial game observation explicitly; no hidden target position fallback.
  const missile = b.launch(owner, target, data, owner.weapons.station!, { cuePosition: target.curr.pos.clone(), cueVelocity: target.curr.quat.rotate(target.curr.vel) });
  return { b, owner, target, missile };
}
function fly(m: ReturnType<typeof projectile>, seconds: number) {
  for (let i = 0; i < seconds / DT; i++) m.missile.step(DT, m.b);
}

describe('missile energy and sensor dynamics', () => {
  it('every missile has an individual finite-impulse profile', () => {
    for (const w of Object.values(catalog)) {
      if (w.kind !== 'missile') continue;
      const p = missileProfile(w);
      expect(p.motor.every(([duration, acceleration]) => duration > 0 && acceleration >= 0), w.id).toBe(true);
      expect(p.drag).toBeGreaterThan(0); expect(p.turnLoss).toBeGreaterThan(0);
      expect(p.motor.reduce((s, [t]) => s + t, 0)).toBeLessThan(p.life_s);
    }
    const a = projectile('aim9x'), b = projectile('r73');
    fly(a, 6); fly(b, 6);
    expect(Math.abs(a.missile.vel.length() - b.missile.vel.length())).toBeGreaterThan(20);
  });
  it('motor cutoff causes coasting drag rather than convergence back to a target speed', () => {
    const c = projectile(); c.b.remove(c.target);
    c.missile.age = 20; c.missile.vel.set(1000, 0, 0);
    expect(c.missile.motorOn).toBe(false);
    fly(c, 6);
    expect(c.missile.vel.length()).toBeLessThan(980);
    expect(c.missile.motorOn).toBe(false);
  });
  it('the same coasting round loses more speed in dense air than at altitude', () => {
    const low = projectile('aim120c', 1000), high = projectile('aim120c', 12000);
    for (const c of [low, high]) { c.b.remove(c.target); c.missile.age = 20; c.missile.vel.set(1000, 0, 0); fly(c, 5); }
    expect(high.missile.vel.length()).toBeGreaterThan(low.missile.vel.length() + 15);
  });
  it('a hard course correction costs more total energy than a nearly straight coast', () => {
    const straight = projectile(), turning = projectile('aim120c', 3000, 9500);
    for (const c of [straight, turning]) { c.missile.age = 20; c.missile.vel.set(900, 0, 0); fly(c, 3); }
    const energy = (c: typeof straight) => c.missile.vel.lengthSq() / 2 - c.missile.pos.z * 9.81;
    expect(energy(turning)).toBeLessThan(energy(straight) - 100);
  });
  it('a target suddenly outside the instantaneous seeker view is lost instead of snapping the gimbal', () => {
    const c = projectile('r73'); c.missile.pos.copy(c.target.curr.pos).add(new Vec3(-1500, 0, 0));
    c.missile.age = 2; c.missile.vel.set(800, 0, 0); c.missile.step(DT, c.b);
    const before = c.missile.seekerDirection.clone();
    c.target.ac.spawn({ pos: [18000, 1200, -3000], V: 220, heading: 0 }); c.target.resync();
    fly(c, 0.2);
    expect(c.missile.guidance).toBe('memory');
    expect(before.dot(c.missile.seekerDirection)).toBeGreaterThan(0.99);
  });
  it('thrust vectoring keeps the full turn rate off the rail while the motor burns; fins alone need airspeed', () => {
    const turned = (tvc: number, coasting: boolean) => {
      const b = new Battlespace(), owner = jet(b, 'f16c', 0), target = jet(b, 'f16c', 1, 1000 * Math.cos(60 * DEG), 1000 * Math.sin(60 * DEG));
      owner.weapons.seekerDirection.copy(owner.curr.quat.rotateInverse(Vec3.sub(target.curr.pos, owner.curr.pos).normalize()));
      const base = catalog.aim9x as MissileData;
      const m = b.launch(owner, target, { ...base, aero: { ...base.aero, tvc_deg: tvc } }, owner.weapons.station!);
      if (coasting) m.age = 10;
      const start = m.vel.clone().normalize();
      for (let i = 0; i < 0.4 / DT; i++) m.step(DT, b);
      return Math.acos(start.dot(m.vel.clone().normalize())) / DEG;
    };
    expect(turned(25, false)).toBeGreaterThan(1.2 * turned(0, false));
    expect(turned(25, true)).toBeCloseTo(turned(0, true), 6);
  });
  it('low-speed bay ejection still ignites along the launcher attitude', () => {
    const b = new Battlespace(), owner = jet(b, 'f35b', 0), target = jet(b, 'f16c', 1, 2500);
    owner.ac.spawn({ pos: [0, 0, -3000], V: 0, heading: 0, alpha: 0, pitch: 0 }); owner.resync();
    b.updateSensors(); owner.sensors.lock = target;
    const station = owner.weapons.station!, data = owner.ac.releaseStore(station.id)!;
    const m = b.launch(owner, target, data, station), initial = m.pos.clone();
    for (let i = 0; i < 240; i++) m.step(DT, b);
    expect(m.motorOn).toBe(true); expect(m.vel.x).toBeGreaterThan(80);
    expect(m.pos.x - initial.x).toBeGreaterThan(25); expect(m.pos.z - initial.z).toBeLessThan(20);
  });
});

describe('missile profiles follow the weapon catalogue', () => {
  it('seeker gimbal as catalogued, counter-countermeasure rejection 0.9 × ccm (IR and radar alike)', () => {
    let checked = 0;
    for (const w of Object.values(catalog)) {
      if (!('seekerType' in w)) continue;
      checked++;
      const m = w as MissileData, p = missileProfile(m);
      expect(p.gimbal_deg, m.id).toBe(m.seeker.gimbal_deg);
      expect(p.rejection, m.id).toBeCloseTo(Math.floor(0.9 * m.seeker.ccm * 100 + 1e-9) / 100, 6);
    }
    // fourteen air-to-air rounds + six surface-to-air (9M317, 9M331, 48N6, MIM-104, 57E6, 9M342)
    expect(checked).toBe(20);
  });
});


import profiles from '../data/combat/missiles.json';
import { MissileProfileS, parseMissileProfiles } from '../src/sim/combat/missileProfileSchema';
import { gameCurve, gameLoft, gameMotor, gameSpeedChange, gameTurnBudget } from '../src/sim/combat/missileFlight';

describe('authored game flight profiles', () => {
  it('validates every supported round and rejects ambiguous modes and malformed curves', () => {
    const parsed = parseMissileProfiles(profiles);
    expect(Object.keys(parsed).sort()).toEqual(Object.values(catalog).filter((w) => w.kind === 'missile').map((w) => w.id).sort());
    const p = parsed.aim120c;
    expect(MissileProfileS.safeParse({ ...p, modes: ['normal', 'normal'] }).success).toBe(false);
    expect(MissileProfileS.safeParse({ ...p, flight: { ...p.flight, speedTurn: [[1, 1], [0, 0]] } }).success).toBe(false);
    expect(MissileProfileS.safeParse({ ...p, flight: { ...p.flight, coastLoss: -1 } }).success).toBe(false);
    expect(MissileProfileS.safeParse({ ...p, telemetry: 'omniscient' }).success).toBe(false);
    expect(MissileProfileS.safeParse({ ...parsed.r73, modes: ['normal', 'hoj'] }).success).toBe(false);
  });
  it('shares bounded game curves for powered/coasting losses and available steering', () => {
    const p = missileProfile(catalog.aim120c as MissileData), speed = p.flight.speedReference_ms;
    const poweredLoss = gameSpeedChange(p, speed, 3000, 1) - gameMotor(p, 1);
    expect(gameSpeedChange(p, speed, 3000, p.life_s)).toBeLessThan(poweredLoss);
    expect(gameTurnBudget(p, speed * 0.1, 3000, false)).toBeLessThan(gameTurnBudget(p, speed, 3000, false));
    expect(gameTurnBudget(p, speed, 18000, false)).toBeLessThan(gameTurnBudget(p, speed, 3000, false));
    expect(gameCurve([[0, 0.2], [1, 1]], -1)).toBe(0.2);
    expect(gameCurve([[0, 0.2], [1, 1]], 3)).toBe(1);
  });
  it('has distinct climb, cruise and terminal cues without a jump at release', () => {
    const p = missileProfile(catalog.aim120c as MissileData);
    const start = gameLoft(p, p.launchRange_m, 0, true);
    expect(start.phase).toBe('climb'); expect(start.offset).toBe(0);
    const cruise = gameLoft(p, p.launchRange_m, p.flight.climbTime_s, true);
    expect(cruise.phase).toBe('cruise'); expect(cruise.offset).toBe(p.loft_m);
    const terminal = gameLoft(p, p.seekRange_m * p.flight.terminalRangeFraction, 8, true);
    expect(terminal).toEqual({ offset: 0, phase: 'terminal' });
  });
  it('flies an elevated game route and returns toward the estimate, with a slower unpowered arrival', () => {
    const data = catalog.aim120c as MissileData, p = missileProfile(data), b = new Battlespace();
    // High-altitude BVR launch against a stationary point inside subsonic launch reach where lofting operates.
    const owner = jet(b, 'f16c', 0, 0, 0, 0, 10000), target = jet(b, 'f16c', 1, 42000, 0, Math.PI, 10000);
    owner.sensors.setRadar(false); target.curr.vel.set(0, 0, 0);
    const m = b.launch(owner, target, data, owner.weapons.station!, { cuePosition: target.curr.pos.clone(), cueVelocity: new Vec3(), cueDirection: new Vec3(1, 0, 0) });
    const phases: string[] = [];
    let highest = m.launchAltitude, cruiseHeight = 0, closest = Infinity;
    for (let i = 0; i < p.life_s / DT; i++) {
      m.step(DT, b); highest = Math.max(highest, -m.pos.z);
      if (phases.at(-1) !== m.flightPhase) phases.push(m.flightPhase);
      if (m.flightPhase === 'cruise') cruiseHeight = Math.max(cruiseHeight, -m.pos.z);
      closest = Vec3.sub(m.pos, target.curr.pos).length();
      if (closest < p.minRange_m * 0.5) break;
    }
    expect(phases).toEqual(['climb', 'cruise', 'terminal']);
    expect(highest - m.launchAltitude).toBeGreaterThan(p.loft_m * 0.65);
    expect(cruiseHeight - m.launchAltitude).toBeGreaterThan(p.loft_m * 0.6);
    expect(closest).toBeLessThan(p.minRange_m * 0.5);
    expect(-m.pos.z - m.launchAltitude).toBeLessThan(p.loft_m * 0.25);
    expect(m.motorOn).toBe(false);
    expect(m.vel.length()).toBeLessThan(m.metrics.maxSpeed_ms * 0.9);
  });
  it('the actual high-altitude game projectile turns less in an equally commanded short coast', () => {
    const turn = (altitude: number) => {
      const b = new Battlespace(), owner = jet(b, 'f16c', 0, 0, 0, 0, altitude), target = jet(b, 'f16c', 1, 2000, 2000, 0, altitude);
      owner.sensors.setRadar(false);
      const m = b.launch(owner, target, catalog.aim120c as MissileData, owner.weapons.station!, { cuePosition: target.curr.pos.clone(), cueVelocity: new Vec3(), cueDirection: new Vec3(1, 0, 0) });
      m.age = 20; m.vel.set(900, 0, 0);
      for (let i = 0; i < 0.5 / DT; i++) m.step(DT, b);
      return Math.atan2(m.vel.y, m.vel.x);
    };
    const low = turn(3000), high = turn(18000);
    expect(low).toBeGreaterThan(0); expect(high).toBeGreaterThan(0); expect(high).toBeLessThan(low * 0.9);
  });
});
