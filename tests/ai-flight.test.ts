import { describe, expect, it } from 'vitest';
import { AiPilot } from '../src/control/AiPilot';
import { Battlespace, type AircraftEntity } from '../src/sim/combat/Battlespace';
import { groundHeight } from '../src/world/terrainHeight';
import { DT, jet } from './helpers/combat';
import { allAircraftIds } from './helpers/load';

function patrol(bot: AircraftEntity, heading: number, radius = 6000) {
  const { x, y, z } = bot.curr.pos;
  const pilot = new AiPilot({
    behaviour: 'patrol', home: [x - radius * Math.sin(heading), y + radius * Math.cos(heading)],
    orbitRadius_m: radius, altitude_m: -z, speed_ms: 220,
  });
  bot.controller = pilot;
  pilot.reset(bot.ac.cmd.throttle);
  return pilot;
}

describe('AI flight paths', () => {
  it.each([
    ['head-on', 'su27', Math.PI, 500],
    ['crossing', 'j20', Math.PI / 2, 400],
    ['converging', 'f16c', Math.PI, 350],
  ] as const)('keeps %s turning patrols upright and outside the traffic buffer', (_, id, heading, offset) => {
    const world = new Battlespace();
    const a = jet(world, id, 0, -1760);
    const b = jet(world, id, 1, -1760 * Math.cos(heading), offset - 1760 * Math.sin(heading), heading);
    patrol(a, 0);
    patrol(b, heading);
    let closest = Infinity, bank = 0;
    for (let i = 0; i < 11 / DT; i++) {
      world.step(DT);
      const p = a.curr.pos, q = b.curr.pos;
      closest = Math.min(closest, Math.hypot(p.x - q.x, p.y - q.y, p.z - q.z));
      bank = Math.max(bank, Math.abs(a.ac.obs.roll), Math.abs(b.ac.obs.roll));
    }
    expect(closest).toBeGreaterThan(AiPilot.TRAFFIC_M);
    expect(bank).toBeLessThan(Math.PI / 2);
    expect(a.curr.pos.x).toBeGreaterThan(0);
  });

  it('does not turn away from traffic already outside the buffer and receding', () => {
    const world = new Battlespace();
    const a = patrol(jet(world, 'f16c', 0), 0);
    const b = patrol(jet(world, 'f16c', 1, -100, 150, Math.PI), Math.PI);
    world.step(DT);
    expect(a.aim.x).toBeCloseTo(1);
    expect(b.aim.x).toBeCloseTo(-1);
  });

  it.each([0, 1])('rejoins from ahead without reversing across the formation on team %i', (team) => {
    const world = new Battlespace();
    const leader = jet(world, 'f16c', team), wing = jet(world, 'f16c', team, 400, -950, 0, 3100);
    const pilot = new AiPilot({ behaviour: 'combat', home: [0, 0], altitude_m: 3100, speed_ms: 220 });
    wing.controller = pilot;
    pilot.reset(wing.ac.cmd.throttle);
    expect(pilot.issueOrder(wing, leader, 'rejoin').accepted).toBe(true);
    let lateral = 0;
    for (let i = 0; i < 48 / DT; i++) {
      world.step(DT);
      lateral = Math.max(lateral, Math.abs(wing.curr.pos.y - leader.curr.pos.y + 950));
    }
    expect(pilot.orders.snapshot().status).toBe('FOLLOWING');
    expect(lateral).toBeLessThan(100);
    expect(Math.abs(wing.curr.pos.x - leader.curr.pos.x + 1000)).toBeLessThan(350);
  });

  it.each(allAircraftIds())('%s clears the inland ridge while turning on a low patrol', (id) => {
    const world = new Battlespace();
    const bot = jet(world, id, 1, -23500, 249000, 0, 850);
    bot.ac.world.terrain = { heightAt: groundHeight };
    patrol(bot, 0, 12000);
    let clearance = Infinity;
    for (let i = 0; i < 32 / DT; i++) {
      world.step(DT);
      const p = bot.curr.pos;
      clearance = Math.min(clearance, -p.z - groundHeight(p.x, p.y));
      if (bot.ac.crashed) break;
    }
    expect(clearance).toBeGreaterThan(150);
    expect(bot.ac.crashed).toBe(false);
    expect(bot.curr.pos.x).toBeGreaterThan(-19000);
  });
});
