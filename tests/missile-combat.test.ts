import { describe, expect, it } from 'vitest';
import { Battlespace } from '../src/sim/combat/Battlespace';
import { COMBAT } from '../src/sim/combat/tuning';
import { boxDistance, sweptBox, sweptHit } from '../src/sim/combat/Missile';
import { neutralCommand } from '../src/sim/control';
import { Vec3 } from '../src/sim/math/vec3';
import { Quat } from '../src/sim/math/quat';
import { Simulation } from '../src/sim/Simulation';
import { AiPilot } from '../src/control/AiPilot';
import { DT, engagement, jet, prepare, run } from './helpers/combat';

describe('air battle missile acquisition and launch', () => {
  for (const type of ['ir', 'arh', 'sarh'] as const) {
    it(`${type}: prepares, locks and hits a moving target through the normal launch path`, () => {
      const { b, shooter, target, weapon } = engagement(type);
      const count = shooter.ac.stores.stations.filter((s) => s.weapon).length;
      expect(shooter.weapons.request(b)).toBe(false);
      expect(shooter.weapons.seekerState).toBe('preparing');
      expect(shooter.weapons.pending).toBeNull(); expect(b.missiles).toHaveLength(0);
      expect(prepare(b, shooter)).toBe(true);
      expect(b.missiles).toHaveLength(0); // readiness does not itself fire
      const before = shooter.ac.massModel.mass;
      expect(shooter.weapons.request(b)).toBe(true);
      b.step(DT);
      expect(b.missiles).toHaveLength(1);
      expect(shooter.ac.stores.stations.filter((s) => s.weapon)).toHaveLength(count - 1);
      expect(before - shooter.ac.massModel.mass).toBeGreaterThanOrEqual(weapon.mass_kg);
      run(b, 14);
      expect(b.events.some((e) => e.kind === 'hit' && e.target === target.id)).toBe(true);
      expect(target.ac.damage.hasDamage).toBe(true); expect(shooter.ac.damage.hasDamage).toBe(false);
      expect(b.missiles).toHaveLength(0);
      expect(b.events.filter((e) => e.kind === 'kill' && e.target === target.id).length).toBeLessThanOrEqual(1);
    });
  }
  it('IR acquires without radar but requires preparation and a stable small seeker field of view', () => {
    const { b, shooter } = engagement('ir', 2800, 0);
    shooter.sensors.radarOn = false; shooter.sensors.lock = null; b.updateSensors();
    expect(shooter.weapons.solution(b).ready).toBe(false);
    expect(prepare(b, shooter)).toBe(true);
    shooter.weapons.cycle(); expect(shooter.weapons.seekerState).toBe('off');
    expect(shooter.weapons.lockProgress).toBe(0);
  });
  it('switching to a different target loses acquisition progress', () => {
    const { b, shooter } = engagement('arh', 10000);
    expect(prepare(b, shooter)).toBe(true);
    const second = jet(b, 'f16c', 1, 11000, 2000, Math.PI);
    b.updateSensors(); shooter.sensors.lock = second; b.step(DT);
    expect(shooter.weapons.lockProgress).toBeLessThan(0.05);
    expect(shooter.weapons.request(b)).toBe(false);
  });
  it('internal bays wait for doors, eject before ignition, consume one store, and close automatically', () => {
    const b = new Battlespace(), shooter = jet(b, 'f22a', 0), target = jet(b, 'f16c', 1, 6000, 0, Math.PI);
    b.updateSensors(); shooter.sensors.lock = target; expect(prepare(b, shooter)).toBe(true);
    const station = shooter.weapons.station!, bay = shooter.ac.stores.bays.find((x) => x.id === station.bay)!;
    expect(shooter.weapons.request(b)).toBe(true); expect(shooter.weapons.request(b)).toBe(false);
    run(b, bay.open_s * 0.5); expect(b.missiles).toHaveLength(0); expect(station.weapon).not.toBeNull();
    for (let i = 0; i < 240 && !b.missiles.length; i++) b.step(DT);
    expect(b.missiles).toHaveLength(1); expect(station.weapon).toBeNull();
    expect(b.missiles[0].motorOn).toBe(false); expect(b.missiles[0].guidance).toBe('ejected');
    run(b, 0.4); expect(b.missiles[0].motorOn).toBe(true);
    run(b, bay.open_s + COMBAT.launch.bayCloseDelay_s);
    expect(bay.open).toBe(0);
  });
  it('a lost lock during bay opening cancels the queued release without consuming ammunition', () => {
    const b = new Battlespace(), shooter = jet(b, 'f22a', 0), target = jet(b, 'f16c', 1, 6000);
    b.updateSensors(); shooter.sensors.lock = target; expect(prepare(b, shooter)).toBe(true);
    const station = shooter.weapons.station!;
    expect(shooter.weapons.request(b)).toBe(true); shooter.sensors.lock = null; run(b, 1);
    expect(shooter.weapons.pending).toBeNull(); expect(station.weapon).not.toBeNull(); expect(b.missiles).toHaveLength(0);
    expect(shooter.ac.stores.bays.every((x) => x.want === 0)).toBe(true);
  });
  it('long-range shots are advisory, not a hard range gate or a guaranteed hit', () => {
    // a target running away, beyond the tail-chase reach
    const { b, shooter } = engagement('arh', 50000, 0);
    expect(prepare(b, shooter)).toBe(true);
    const solution = shooter.weapons.solution(b);
    expect(solution.ready).toBe(true); expect(solution.marginal).toBe(true); expect(solution.range).toBeGreaterThan(solution.rMax);
    expect(shooter.weapons.request(b)).toBe(true);
  });
  it('ground, dead pilot and radar-off launch interlocks still work', () => {
    const { b, shooter } = engagement('arh', 6000);
    expect(prepare(b, shooter)).toBe(true);
    shooter.ac.wow = 1; expect(shooter.weapons.request(b)).toBe(false);
    shooter.ac.wow = 0; shooter.sensors.radarOn = false; expect(shooter.weapons.request(b)).toBe(false);
    shooter.sensors.radarOn = true; shooter.ac.damage.hitModule('cockpit', 1);
    expect(shooter.weapons.request(b)).toBe(false); expect(b.missiles).toHaveLength(0);
  });
});

describe('air battle seeker support and collision', () => {
  it('ARH transitions to independent active guidance; RWR hears the active seeker, not its hidden midcourse state', () => {
    const { b, shooter, target } = engagement('arh', 16000);
    expect(prepare(b, shooter)).toBe(true); shooter.weapons.request(b); run(b, 0.2);
    const m = b.missiles[0]; expect(m.guidance).toBe('midcourse'); expect(b.incoming(target)).toHaveLength(0);
    for (let i = 0; i < 20 * 240 && !m.active && !m.dead; i++) b.step(DT);
    expect(m.active).toBe(true); expect(b.incoming(target)).toContain(m);
    shooter.sensors.radarOn = false; shooter.sensors.lock = null; run(b, 0.2);
    expect(m.guidance).toBe('active');
  });
  it('SARH loses support and uses finite memory without following hidden target updates', () => {
    const { b, shooter, target } = engagement('sarh', 12000);
    expect(prepare(b, shooter)).toBe(true); shooter.weapons.request(b); run(b, 0.2);
    const m = b.missiles[0]; expect(m.guidance).toBe('illuminated');
    shooter.sensors.radarOn = false; shooter.sensors.lock = null; run(b, 0.1);
    expect(m.guidance).toBe('memory');
    const before = m.targetPos.clone();
    target.ac.spawn({ pos: [20000, 12000, -3000], V: 220, heading: 1 }); target.resync();
    run(b, m.profile.memory_s + 0.3);
    expect(m.guidance).toBe('lost'); expect(m.targetPos.clone().sub(before).length()).toBeLessThan(1000);
  });
  it('IR never produces the old omniscient missile warning', () => {
    const { b, shooter, target } = engagement('ir', 2200, 0);
    expect(prepare(b, shooter)).toBe(true); shooter.weapons.request(b); run(b, 0.3);
    expect(b.missiles[0].guidance).toBe('infrared'); expect(b.incoming(target)).toHaveLength(0);
  });
  it('an active seeker pointing away no longer triggers a phantom RWR warning', () => {
    const { b, shooter, target } = engagement('arh', 6000);
    expect(prepare(b, shooter)).toBe(true); shooter.weapons.request(b); run(b, 0.2);
    const m = b.missiles[0]; expect(m.active).toBe(true); expect(b.incoming(target)).toContain(m);
    Quat.fromTo(new Vec3(1, 0, 0), Vec3.sub(m.pos, target.curr.pos).normalize(), m.quat);
    expect(b.incoming(target)).toHaveLength(0);
  });
  it('swept part boxes catch crossings between frames and exclude a pass outside the wing', () => {
    expect(sweptHit(new Vec3(), new Vec3(100, 0, 0), new Vec3(50, 50, 0), new Vec3(50, -50, 0), 2)).not.toBeNull();
    expect(sweptBox(new Vec3(-30, 0, 0), new Vec3(30, 0, 0), new Vec3(), new Vec3(2, 1, 0.5))).toBeCloseTo(28 / 60);
    expect(sweptBox(new Vec3(-30, 2, 0), new Vec3(30, 2, 0), new Vec3(), new Vec3(2, 1, 0.5))).toBeNull();
  });
  it('the proximity fuze fires within the catalogue distance of the airframe, not beyond it', () => {
    const pass = (clearance: number) => {
      const { b, shooter, target, weapon } = engagement('ir', 3000);
      const m = b.launch(shooter, target, weapon, shooter.weapons.station!);
      m.age = 6; // armed, motor out
      // fly head-on over the highest part box (the fin) with the given clearance
      const top = target.ac.damage.modules.reduce((a, p) => (p.pos.z - p.half.z < a.pos.z - a.half.z ? p : a));
      const local = new Vec3(top.pos.x + 25, top.pos.y, top.pos.z - top.half.z - clearance).sub(target.ac.massModel.cg);
      m.pos.copy(target.curr.quat.rotate(local).add(target.curr.pos)); m.prevPos.copy(m.pos);
      m.vel.copy(target.curr.quat.rotate(new Vec3(-800, 0, 0)));
      const find = () => b.events.find((e) => e.kind === 'detonation' && e.target === target.id);
      for (let i = 0; i < 0.1 / DT && !find(); i++) b.step(DT);
      const burst = find();
      const at = burst ? target.curr.quat.rotateInverse(Vec3.sub(Vec3.from(burst.pos), target.curr.pos)).add(target.ac.massModel.cg) : null;
      return { fuze: weapon.fuze.proximity_m, detonated: !!burst, burst: at ? Math.min(...target.ac.damage.modules.map((p) => boxDistance(at, p.pos, p.half))) : Infinity };
    };
    const { fuze } = pass(0);
    const near = pass(fuze - 1);
    expect(near.detonated).toBe(true);
    // the burst comes at the closest approach (where the blast dose is full), not on entering the fuze radius
    expect(near.burst).toBeLessThan(fuze - 0.5);
    expect(pass(fuze + 2).detonated).toBe(false);
  });
  it('unarmed rounds do not explode on aircraft, and a target-free round respects its lifetime deadline', () => {
    const { b, shooter, target } = engagement('arh', 6000);
    expect(prepare(b, shooter)).toBe(true); shooter.weapons.request(b); b.step(DT);
    const m = b.missiles[0]; m.pos.copy(target.curr.pos); b.step(DT);
    expect(target.ac.damage.hasDamage).toBe(false); b.remove(target); m.pos.z = -100000;
    // Keep this a lifetime check: a long downward game route can legitimately meet terrain before the deadline.
    m.age = m.profile.life_s - 0.2; run(b, 1);
    expect(b.missiles).toHaveLength(0); expect(b.events.some((e) => e.kind === 'expired')).toBe(true);
    expect(m.endReason).toBe('expired');
  });
  it('terrain blocks a missile before an aircraft beyond the ridge', () => {
    const { b, shooter } = engagement('arh', 5000);
    expect(prepare(b, shooter)).toBe(true); shooter.weapons.request(b); b.step(DT);
    const barrier = b.missiles[0].pos.x + 300;
    shooter.ac.world.terrain = { heightAt: (n) => n >= barrier ? 10000 : 0 };
    run(b, 3);
    expect(b.missiles).toHaveLength(0); expect(b.events.some((e) => e.kind === 'detonation')).toBe(true);
    expect(b.events.some((e) => e.kind === 'hit')).toBe(false);
  });
  it('pause freezes acquisition and countermeasures; reset clears all ordnance and events', () => {
    const { b, shooter } = engagement('arh'); shooter.controller = null;
    const sim = new Simulation(shooter.ac); sim.battle = b; shooter.weapons.toggleSeeker();
    shooter.countermeasures.release(b); const initial = b.snapshot();
    sim.paused = true; sim.advance(1, neutralCommand); expect(b.snapshot()).toEqual(initial);
    expect(JSON.parse(JSON.stringify(initial))).toEqual(initial);
    b.clear(); expect(b.aircraft).toHaveLength(0); expect(b.decoys).toHaveLength(0); expect(b.events).toHaveLength(0);
  });
  it('a combat AI with a semi-active missile holds its lock request until STT and fires', () => {
    // it re-requested every physics step while the request was pending, which cancelled it: no STT, no R-27ER shot ever
    const b = new Battlespace(), shooter = jet(b, 'su27', 0), target = jet(b, 'f16c', 1, 14000, 0, Math.PI);
    shooter.sensors.missionHostiles.add(target.id);
    target.controller = null;
    const pilot = new AiPilot({ behaviour: 'combat', home: [0, 0], altitude_m: 3000, speed_ms: 220 });
    pilot.reset(shooter.ac.cmd.throttle); shooter.controller = pilot;
    let locked = false;
    for (let i = 0; i < (COMBAT.ai.skill.regular.firstShot_s + 3) / DT; i++) { b.step(DT); locked ||= shooter.sensors.lock === target; }
    expect(locked).toBe(true);
    expect(b.events.some((e) => e.kind === 'launch' && e.weapon === 'r27er')).toBe(true);
  });
  it('combat AI prepares and fires through the same launch path; patrol remains a non-shooting exercise', () => {
    for (const behaviour of ['combat', 'patrol'] as const) {
      const { b, shooter, target } = engagement('arh', 10000); target.controller = null;
      shooter.sensors.missionHostiles.add(target.id);
      const pilot = new AiPilot({ behaviour, home: [0, 0], altitude_m: 3000, speed_ms: 220 });
      pilot.reset(shooter.ac.cmd.throttle); shooter.controller = pilot;
      run(b, COMBAT.ai.skill.regular.firstShot_s + 2);
      expect(b.events.some((e) => e.kind === 'launch')).toBe(behaviour === 'combat');
    }
  });
});
