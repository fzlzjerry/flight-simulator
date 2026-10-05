import { describe, expect, it } from 'vitest';
import { Battlespace } from '../src/sim/combat/Battlespace';
import { AiPilot } from '../src/control/AiPilot';
import { BattleScenario } from '../src/sim/combat/Scenario';
import type { CombatEvent } from '../src/sim/combat/Battlespace';
import { Vec3 } from '../src/sim/math/vec3';
import type { MissileData } from '../src/sim/data/weaponSchema';
import { catalog, DT, engagement, jet, prepare, run } from './helpers/combat';

describe('missile endgame', () => {
  it('leads a target in a sustained hard turn instead of trailing it outside the fuze', () => {
    // an AIM-120 against a target held on a level 6 g circle from launch to impact
    const b = new Battlespace(), shooter = jet(b, 'f16c', 0), target = jet(b, 'f16c', 1, 6000, 0, Math.PI / 2);
    const V = 220, R = V * V / (6 * 9.81);
    let th = 0;
    const place = () => {
      th += V / R * DT;
      target.ac.spawn({ pos: [6000 + R * (Math.cos(th) - 1), R * Math.sin(th), -3000], V, heading: Math.PI / 2 + th }); target.resync();
    };
    b.updateSensors(); shooter.sensors.lock = target;
    const m = b.launch(shooter, target, catalog.aim120c as MissileData, shooter.weapons.station!);
    let closest = Infinity;
    for (let i = 0; i < 20 / DT && !m.dead; i++) {
      b.step(DT); place();
      closest = Math.min(closest, Vec3.sub(m.pos, target.curr.pos).length());
    }
    // a lead on the target's velocity alone passed it at 10–15 m, outside the part boxes plus the 9 m fuze
    expect(closest).toBeLessThan(5);
    expect(b.events.some((e) => e.kind === 'hit' && e.target === target.id)).toBe(true);
  });
  for (const across of [false, true]) {
    it(`chaff takes a Doppler radar seeker only when the target flies across its line of sight (${across ? 'across' : 'along'})`, () => {
      const { b, shooter, target } = engagement('arh', 3000, across ? Math.PI / 2 : 0);
      expect(prepare(b, shooter)).toBe(true); shooter.weapons.request(b); b.step(DT);
      const m = b.missiles[0];
      for (let i = 0; i < 12 / DT && Vec3.sub(m.pos, target.curr.pos).length() > 900 && !m.dead; i++) b.step(DT);
      expect(m.dead).toBe(false); target.countermeasures.release(b, 'chaff');
      let captured = false;
      for (let i = 0; i < 0.6 / DT && !m.dead; i++) { b.step(DT); captured ||= m.decoy?.kind === 'chaff'; }
      expect(captured).toBe(across);
    });
  }
});

describe('pilots', () => {
  it('a bot beams an incoming radar missile, then breaks with countermeasures shortly before it arrives', () => {
    const b = new Battlespace(), shooter = jet(b, 'f16c', 0);
    const pilot = new AiPilot({ behaviour: 'combat', home: [14000, 0], altitude_m: 3000, speed_ms: 220, heading: Math.PI });
    const bot = jet(b, 'f16c', 1, 14000, 0, Math.PI); bot.controller = pilot; pilot.reset(bot.ac.cmd.throttle);
    b.updateSensors(); shooter.sensors.lock = bot;
    const m = b.launch(shooter, bot, catalog.aim120c as MissileData, shooter.weapons.station!);
    const chaff = bot.countermeasures.chaff;
    const phases: string[] = [];
    let breakAt = NaN;
    for (let i = 0; i < 30 / DT && !m.dead; i++) {
      b.step(DT);
      if (pilot.combatState !== 'defend') continue;
      if (phases.at(-1) !== pilot.evade.phase) phases.push(pilot.evade.phase);
      if (pilot.evade.phase === 'break' && Number.isNaN(breakAt)) {
        const rel = Vec3.sub(m.pos, bot.curr.pos), closing = -Vec3.sub(m.vel, bot.curr.quat.rotate(bot.curr.vel)).dot(rel) / rel.length();
        breakAt = rel.length() / closing;
      }
    }
    expect(phases).toEqual(['beam', 'break']);
    expect(breakAt).toBeGreaterThan(0.5); expect(breakAt).toBeLessThan(4.5);
    expect(bot.countermeasures.chaff).toBeLessThan(chaff - 4);
  });
  it('a bot pilot ejects from a severely damaged jet: a kill for the attacker, the jet goes down uncontrolled', () => {
    const b = new Battlespace(), attacker = jet(b, 'f16c', 0), bot = jet(b, 'su27', 1, 3000, 0, Math.PI);
    bot.ac.damage.hitModule('leftTail', 1);
    bot.lastDamage = { owner: attacker, weapon: 'aim9x', time: 0 };
    expect(bot.ac.damage.severe).toBe(true);
    run(b, Battlespace.BAILOUT_S * 0.5); expect(bot.alive).toBe(true);
    run(b, Battlespace.BAILOUT_S);
    expect(bot.ejected).toBe(true); expect(bot.alive).toBe(false); expect(bot.ac.crashed).toBe(false);
    expect(attacker.kills).toBe(1);
    expect(b.events.find((e) => e.kind === 'kill' && e.target === bot.id)?.ejected).toBe(true);
    const alt = bot.ac.obs.alt; run(b, 8); expect(bot.ac.obs.alt).toBeLessThan(alt - 100);
    // the player's own jet is never abandoned for them
    const player = jet(b, 'f16c', 0, 0, 3000); player.controller = null;
    player.ac.damage.hitModule('leftTail', 1); run(b, 3); expect(player.ejected).toBe(false);
  });
  it('a friendly hit after a hostile one does not take the hostile kill credit', () => {
    const b = new Battlespace(), attacker = jet(b, 'f16c', 0), bandit = jet(b, 'su27', 1, 3000, 0, Math.PI), mate = jet(b, 'su27', 1, 3000, 400, Math.PI);
    b.recordGunHit(attacker, bandit, 'm61a1', bandit.curr.pos, 'leftWing');
    run(b, 0.5);
    // the bandit's own wingman grazes it, then it goes down
    b.recordGunHit(mate, bandit, 'gsh301', bandit.curr.pos, 'leftWing');
    bandit.ac.damage.hitModule('cockpit', 1);
    run(b, 0.5);
    expect(attacker.kills).toBe(1);
    expect(mate.kills).toBe(0);
    expect(b.events.find((e) => e.kind === 'kill' && e.target === bandit.id)?.source).toBe(attacker.id);
  });
  it('a bot out of missiles and rounds disengages and keeps running once the opponent is out of sight', () => {
    const b = new Battlespace(), player = jet(b, 'f16c', 0, 2500, 0, 0);
    const pilot = new AiPilot({ behaviour: 'combat', home: [0, 0], altitude_m: 3000, speed_ms: 220, heading: 0 });
    const bot = jet(b, 'su27', 1, 0, 0, 0); bot.controller = pilot; pilot.reset(bot.ac.cmd.throttle);
    bot.ac.loadStores({}, catalog); if (bot.ac.stores.gun) bot.ac.stores.gun.rounds = 0;
    const states = new Set<string>();
    for (let i = 0; i < 40 / DT; i++) { b.step(DT); if (i > 1) states.add(pilot.combatState); }
    // it used to turn back toward the last sighting, find it, disengage again — for the rest of the fight
    expect([...states]).toEqual(['disengage']);
    expect(Vec3.sub(bot.curr.pos, player.curr.pos).length()).toBeGreaterThan(15000);
  });
  it('helmet-sight training counts the hit of the round launched 25°+ off the nose, not another of its type', () => {
    const b = new Battlespace(), own = jet(b, 'f16c', 0), target = jet(b, 'su27', 1, 2000, 0, Math.PI);
    const scenario = new BattleScenario('hmd-training', 1);
    const event = (id: number, kind: CombatEvent['kind'], missile: number, offAxis?: number): CombatEvent =>
      ({ id, time: 0, kind, source: own.id, target: target.id, weapon: 'aim9x', pos: [0, 0, 0], strength: 1, modules: [], weaponKind: 'missile', seekerType: 'ir', offAxis, missile });
    // the first round 30° off the nose misses; the second, fired at 3°, hits
    b.events.push(event(1, 'launch', 10, 30), event(2, 'launch', 11, 3), event(3, 'hit', 11));
    scenario.step(0.1, b, own);
    expect(scenario.state).toBe('running');
    b.events.push(event(4, 'hit', 10));
    scenario.step(0.1, b, own);
    expect(scenario.state).toBe('complete');
  });
  it('jets that meet collide; a bot on a collision course turns away', () => {
    for (const [offset, collide] of [[0, true], [60, false]] as const) {
      const b = new Battlespace(), a = jet(b, 'f16c', 0), c = jet(b, 'su27', 1, 1000, 0, Math.PI, 3000 + offset);
      run(b, 4);
      // one event: the wrecks fly on through each other, touching for several steps
      expect(b.events.filter((e) => e.kind === 'collision').length).toBe(collide ? 1 : 0);
      expect(a.alive).toBe(!collide); expect(c.alive).toBe(!collide);
    }
    const b = new Battlespace(), straight = jet(b, 'f16c', 0);
    const pilot = new AiPilot({ behaviour: 'chase', home: [0, 0], altitude_m: 3000, speed_ms: 220 });
    const bot = jet(b, 'su27', 1, 1500, 0, Math.PI); bot.controller = pilot; pilot.reset(bot.ac.cmd.throttle);
    let closest = Infinity;
    for (let i = 0; i < 6 / DT; i++) { b.step(DT); closest = Math.min(closest, Vec3.sub(bot.curr.pos, straight.curr.pos).length()); }
    expect(b.events.some((e) => e.kind === 'collision')).toBe(false); expect(closest).toBeGreaterThan(40);
  });
  it('the RWR warns of a semi-active missile while its launcher illuminates the target', () => {
    const { b, shooter, target } = engagement('sarh', 9000);
    expect(prepare(b, shooter)).toBe(true); shooter.weapons.request(b); run(b, 1);
    expect(target.defense.threats.some((t) => t.source === 'rwr' && Number.isNaN(t.range))).toBe(true);
    shooter.sensors.lock = null; b.updateSensors();
    expect(target.defense.threats.some((t) => t.source === 'rwr')).toBe(false);
  });
});
