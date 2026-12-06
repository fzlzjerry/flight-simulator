import { Group, PerspectiveCamera, Scene } from 'three';
import { expect, it, vi } from 'vitest';
import { BattleView } from '../src/app/BattleView';
import { OnlineWorld } from '../src/app/OnlineWorld';
import { AiPilot } from '../src/control/AiPilot';
import { DEFAULT_SETTINGS } from '../src/net/protocol';
import type { NetSession } from '../src/net/NetSession';
import { FloatingOrigin } from '../src/render/FloatingOrigin';
import type { AircraftVisual } from '../src/render/aircraft/AircraftVisual';
import { AircraftEffects } from '../src/render/effects/AircraftEffects';
import type { Sky } from '../src/render/sky/Sky';
import { Aircraft } from '../src/sim/Aircraft';
import { defaultWorld } from '../src/sim/World';
import { newBodyState } from '../src/sim/body/RigidBody6DOF';
import { Battlespace } from '../src/sim/combat/Battlespace';
import { Vec3 } from '../src/sim/math/vec3';
import { groundHeight } from '../src/world/terrainHeight';
import { loadAircraftData, loadWeapons } from './helpers/load';

const data = loadAircraftData('f16c');
function setup() {
  const world = defaultWorld({ heightAt: groundHeight }), battle = new Battlespace();
  const view = new BattleView(new Scene(), {} as Sky, '/');
  return { world, battle, view };
}

it('keeps individual opponents and wingmen at least 300 m above terrain on a low eastbound custom air start', () => {
  const { world, battle, view } = setup();
  const heading = Math.PI / 2, n = -12000 * Math.cos(heading), e = -12000 * Math.sin(heading);
  const start = { n, e, alt: Math.max(100, groundHeight(n, e) + 300), hdg: heading, V: 220 };
  view.spawnOpponents(battle, { count: 3, type: 'same', behaviour: 'combat', distance_m: 50000 }, [data], data.id, world, start, () => {});
  view.spawnWingmen(battle, 4, data, world, start, () => {});
  const first = battle.aircraft[0].curr.pos;
  expect(groundHeight(first.x, first.y) - start.alt).toBeCloseTo(230.9, 1);
  expect(battle.aircraft.map((a) => a.team)).toEqual([1, 1, 1, 0, 0, 0, 0]);
  for (const { curr } of battle.aircraft) expect(-curr.pos.z - groundHeight(curr.pos.x, curr.pos.y)).toBeGreaterThanOrEqual(300);
});

it('clears live trails and hides flames and vapour throughout replay without hiding the recorded aircraft', () => {
  const { world, battle, view } = setup();
  const bot = battle.add(new Aircraft(data, world), 1, 'Bot', null);
  const root = new Group(), attached = new Group(), trails = new Group(), airframe = new Group();
  root.add(attached, airframe);
  const visual = { root, update: vi.fn(), setPilotAboard: vi.fn() } as unknown as AircraftVisual;
  const effects: AircraftEffects = Object.assign(Object.create(AircraftEffects.prototype), {
    attached, trails, reset: vi.fn(), update: vi.fn(), navLights: {},
  });
  view['views'].set(bot, { visual, effects, state: newBodyState(), loading: false });
  const replay = new Map([[bot.id, { state: bot.curr, gear: 1 }]]);
  const args = [0, new FloatingOrigin(), new PerspectiveCamera(), new Vec3(), null, 0, 0] as const;
  view.update(...args, replay); view.update(...args, replay);
  expect(root.visible).toBe(true);
  expect([attached.visible, trails.visible, airframe.visible]).toEqual([false, false, true]);
  expect(effects.reset).toHaveBeenCalledOnce();
  expect(effects.update).not.toHaveBeenCalled();
  const late = battle.add(new Aircraft(data, world), 1, 'Late bot', null), setVisible = vi.fn();
  view['views'].set(late, { visual, effects: { setVisible } as unknown as AircraftEffects, state: newBodyState(), loading: false });
  view.update(...args, replay);
  expect(setVisible).toHaveBeenCalledWith(false);
  view['views'].delete(late);
  view.update(...args);
  expect(attached.visible && trails.visible).toBe(true);
  expect(effects.update).toHaveBeenCalledOnce();
});

it('redistributes the room AI pool as humans change sides and configures recovery only at owned bases', () => {
  const { world, battle, view } = setup(), weapons = loadWeapons();
  vi.spyOn(view, 'sync').mockImplementation(() => {});
  const game = new OnlineWorld({ world, battle, battleView: view, aircraft: [data], weapons });
  const session = { room: 'ROOM', settings: { ...DEFAULT_SETTINGS, mode: 'tdm', bots: 1, balanceBots: true, weapons: 'guns' },
    match: { state: 'running', round: 1 }, roster: [] } as unknown as NetSession;
  const step = () => { for (let i = 0; i < 4; i++) game.updateBots(session); };
  step();
  expect(battle.aircraft.map((a) => a.team)).toEqual([0, 1]);
  expect(battle.aircraft.every((bot) => !(bot.controller as AiPilot).recovery.configured)).toBe(true);
  session.roster = [0, 1].map((slot) => ({ slot, name: `Pilot ${slot}`, team: 0, ping: 0 }));
  step();
  expect(battle.aircraft.map((a) => a.team)).toEqual([1, 1]);
  game.clear();
  session.settings.mode = 'pvp-ground';
  step();
  expect(battle.aircraft).toHaveLength(2);
  for (const bot of battle.aircraft) {
    const recovery = (bot.controller as AiPilot).recovery;
    expect(recovery.configured).toBe(true);
    expect(recovery.baseTeams).toBe(battle.ground.structures.teams);
    expect(recovery.baseTeams.get(recovery.snapshot().baseId!)).toBe(bot.team);
    expect(recovery.servicePolicy).toEqual({ structures: battle.ground.structures, neutral: 'none', degradeFacilities: true });
    expect(bot.ac.stores.stations.every((s) => !s.store)).toBe(true);
  }
});
