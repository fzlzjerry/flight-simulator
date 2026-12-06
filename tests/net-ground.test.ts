import { describe, expect, it } from 'vitest';
import { Loopback, player, join, fly, frames, seen } from './helpers/net';
import { catalog, DT } from './helpers/combat';
import { Vec3 } from '../src/sim/math/vec3';
import { AirfieldStructures } from '../src/sim/combat/AirfieldStructures';
import { GameGroundProjectile } from '../src/sim/combat/GroundFire';
import { setupGroundBattle, setupGroundMission } from '../src/sim/combat/GroundMission';
import { BattleScenario } from '../src/sim/combat/Scenario';
import { LAYOUTS, buildingKey, structureTop } from '../src/world/airfieldLayout';
import { cleanSettings, ownerOfId, spawnPoint } from '../src/net/protocol';
import type { MissileData } from '../src/sim/data/weaponSchema';

async function pair(mode: 'coop' | 'pvp-ground' = 'pvp-ground') {
  const loop = new Loopback(); loop.latency = 50; loop.jitter = 10;
  const a = player(loop), b = player(loop);
  await join(loop, a, 'Alpha', 'EARTH', { mode, scoreLimit: 0, timeLimit_min: 0 });
  await join(loop, b, 'Bravo', 'EARTH');
  fly(a, 'f16c', -50000, 0, 0, 7000);
  fly(b, 'f16c', 0, 2000, 0, 7000);
  return { loop, a, b };
}

describe('replicated ground world', () => {
  it('replicates a completed route even when the vehicle is destroyed after escaping', async () => {
    const { loop, a, b } = await pair();
    const target = a.battle.ground.addTarget({ kind: 'vehicle', team: 1, north: 500, east: 0, route: [[501, 0]], speed_ms: 10 }, a.world.terrain);
    frames(loop, [a, b], 0.6);
    expect(target.escaped).toBe(true);
    expect(b.battle.ground.targets.find((t) => t.id === target.id)?.escaped).toBe(true);
    target.health = 0;
    const c = player(loop); await join(loop, c, 'Visitor', 'EARTH');
    frames(loop, [a, b, c], 0.5);
    for (const p of [b, c]) expect(p.battle.ground.targets.find((t) => t.id === target.id)).toMatchObject({ escaped: true, intercepted: false, destroyed: true });
  });
  it('replicates all tanker port holders and releases through manifests and regular frames', async () => {
    const { loop, a, b } = await pair();
    const tanker = a.battle.addTanker(0, -60000, -10000, 6000, 0);
    frames(loop, [a, b], 0.5);
    const holders = { boom: a.jet!.id, left: b.jet!.id, right: a.battle.newId() };
    tanker.applyOccupancy(holders);
    a.session.worldReplication.resend(b.session.slot);
    a.session.frame();
    frames(loop, [b], 0.4);
    expect(b.battle.tankers[0].occupancySnapshot()).toEqual(holders);
    frames(loop, [a, b], 0.7);
    expect(b.battle.tankers[0].occupancySnapshot()).toEqual({ boom: null, left: null, right: null });
  });

  it('ruins and solid roofs belong to one world, never a module global', () => {
    const a = new AirfieldStructures(), b = new AirfieldStructures();
    const layout = LAYOUTS[0], i = layout.buildings.findIndex((b) => b.kind === 'tower'), building = layout.buildings[i];
    const [n, e] = layout.field.point((building.u0 + building.u1) / 2, (building.v0 + building.v1) / 2), key = buildingKey(layout, i);
    a.burst(new Vec3(n, e, -(layout.field.elevation + building.height)), 470, 'blast-frag', 1);
    expect(a.ruins.keys.has(key)).toBe(true); expect(b.ruins.keys.has(key)).toBe(false);
    expect(structureTop(n, e, a.ruins)).toBeLessThan(structureTop(n, e, b.ruins)!);
    b.reset(); expect(a.ruins.keys.has(key)).toBe(true);
  });

  it('interpolates a convoy within 2 m; late join receives current damage, SAM part ids, tanker and ruins', async () => {
    const { loop, a, b } = await pair();
    const target = a.battle.ground.addTarget({ kind: 'vehicle', north: 10000, east: 2000, team: 0, route: [[10000, 10000]], speed_ms: 15 }, a.world.terrain);
    const site = a.battle.addSam('sa15', 0, 60000, 1000, 0, catalog['9m331'] as MissileData, a.world);
    const tanker = a.battle.addTanker(0, -60000, -10000, 6000, 0);
    const history: { time: number; pos: Vec3 }[] = [];
    frames(loop, [a, b], 5, () => history.push({ time: a.battle.netTime, pos: target.pos.clone() }));
    const past = history.reduce((best, h) => Math.abs(h.time - (b.battle.netTime - 0.12)) < Math.abs(best.time - (b.battle.netTime - 0.12)) ? h : best);
    const copy = b.battle.ground.targets.find((t) => t.id === target.id)!;
    expect(copy.pos.clone().sub(past.pos).length()).toBeLessThan(2);
    expect(copy).not.toBe(target); expect(b.battle.ground.mode).toBe('replica');
    expect(b.battle.sams[0].parts.map((p) => p.target.id)).toEqual(site.parts.map((p) => p.target.id));
    expect(ownerOfId(site.id)).toBe('world'); expect(ownerOfId(tanker.id)).toBe('world');
    expect(b.battle.tankers[0].pos.clone().sub(tanker.pos).length()).toBeLessThan(40);
    target.health = 0;
    const key = buildingKey(LAYOUTS[1], 0);
    a.battle.ground.structures.apply({ health: [[key, 0]], teams: [['north', 1]] });
    const c = player(loop); await join(loop, c, 'Charlie', 'EARTH');
    frames(loop, [a, b, c], 0.8);
    expect(c.battle.ground.targets.find((t) => t.id === target.id)?.destroyed).toBe(true);
    expect(c.battle.ground.structures.ruins.keys.has(key)).toBe(true);
    expect(c.battle.sams[0].parts[0].target.id).toBe(site.parts[0].target.id);
    expect(c.battle.tankers).toHaveLength(1);
  });

  it('a cannon hit changes no replica health until the host confirms, and a 200 m miss is refused', async () => {
    const { loop, a, b } = await pair();
    const target = a.battle.ground.addTarget({ kind: 'vehicle', north: 8000, east: 2000, team: 0 }, a.world.terrain);
    frames(loop, [a, b], 1);
    const remote = b.battle.ground.targets.find((t) => t.id === target.id)!;
    b.battle.ground.resolveDamage({ target: remote, pos: remote.pos.clone().add(new Vec3(200, 0, 0)), fraction: 1 }, b.jet!, 'm61a1', 100, 30);
    frames(loop, [a, b], 0.3);
    expect(target.health).toBe(target.maxHealth); expect(a.session.worldReplication.refusedClaims).toBe(1);
    b.battle.ground.resolveDamage({ target: remote, pos: remote.pos.clone(), fraction: 1 }, b.jet!, 'm61a1', 100, 30);
    expect(remote.health).toBe(remote.maxHealth); expect(target.health).toBe(target.maxHealth);
    frames(loop, [a, b], 0.4);
    expect(target.destroyed).toBe(true); expect(remote.destroyed).toBe(true);
    expect(b.session.scores.find((s) => s.slot === b.session.slot)?.groundKills).toBe(1);
    expect(a.session.teamScores).toEqual([0, 1]); expect(a.session.scores).toEqual(b.session.scores);
    expect(b.battle.ground.killsFor(b.jet!.id)).toBe(1);
  });

  it('Bravo flies a HARM against the host SA-11; the host confirms its radar loss and credits Bravo', async () => {
    const { loop, a, b } = await pair('coop');
    b.jet!.ac.loadStores('SEAD', catalog);
    const site = a.battle.addSam('sa11', 1, 45000, 2000, Math.PI, catalog['9m317'] as MissileData, a.world);
    frames(loop, [a, b], 1.5);
    const radar = site.parts.find((p) => p.search)!.target, remote = b.battle.ground.targets.find((t) => t.id === radar.id)!;
    expect(b.battle.ground.emitting(remote)).toBe(true);
    const release = b.battle.ground.release(b.jet!, undefined, 'agm88', remote);
    expect(release.ok, release.reason).toBe(true);
    let ghost = false, confirmedBeforeCopy = false;
    for (let t = 0; t < 150 && !remote.destroyed; t += 0.5) {
      frames(loop, [a, b], 0.5, () => {
        ghost ||= a.battle.ground.bombs.some((bomb) => bomb.id === release.bomb!.id && bomb.ghost);
        confirmedBeforeCopy ||= radar.destroyed && !remote.destroyed;
      });
    }
    frames(loop, [a, b], 0.5);
    expect(ghost).toBe(true); expect(radar.destroyed).toBe(true); expect(remote.destroyed).toBe(true);
    expect(confirmedBeforeCopy).toBe(true);
    expect(b.session.scores.find((s) => s.slot === b.session.slot)!.groundKills).toBeGreaterThanOrEqual(1);
    expect(b.session.feed.some((f) => f.killer === b.session.slot && f.victimName?.includes('radar'))).toBe(true);
    expect(a.session.worldReplication.refusedClaims).toBe(0);
  }, 30000);

  it('host AAA sends an air hit claim, leaving the remote copy untouched until its pilot confirms', async () => {
    const { loop, a, b } = await pair();
    const source = a.battle.ground.addTarget({ kind: 'aaa', north: -10000, east: 2000, team: 0 }, a.world.terrain);
    frames(loop, [a, b], 1);
    const target = seen(a, b.jet!.id)!, part = target.ac.damage.module('cockpit');
    const start = target.curr.quat.rotate(part.pos.clone().add(new Vec3(0, 0, -part.half.z - 1)).sub(target.ac.massModel.cg)).add(target.curr.pos);
    const velocity = target.curr.quat.rotate(new Vec3(0, 0, 800)).add(target.curr.quat.rotate(target.curr.vel));
    const projectile = new GameGroundProjectile(3_900_000, source, target.id, start, velocity);
    a.battle.ground.projectiles.push(projectile);
    a.battle.step(DT);
    expect(projectile.dead).toBe(true); expect(target.ac.damage.health('cockpit')).toBe(1);
    frames(loop, [a, b], 0.5);
    expect(b.jet!.ac.damage.health('cockpit')).toBeLessThan(1);
    expect(b.jet!.lastDamage?.owner.id).toBe(source.id);
    expect(b.battle.events.some((e) => e.kind === 'hit' && e.source === source.id && e.weapon === 'game-aa')).toBe(true);
    expect(target.ac.damage.health('cockpit')).toBeCloseTo(b.jet!.ac.damage.health('cockpit'), 4);
  });

  it('host SAM missiles are ghosts on Bravo, trigger RWR illumination, and damage through claims', async () => {
    const { loop, a, b } = await pair();
    b.battle.remove(b.jet!); b.session.detachPlayer(); fly(b, 'f16c', -20000, 2000, 0, 4000);
    const site = a.battle.addSam('sa11', 0, 10000, 2000, Math.PI, catalog['9m317'] as MissileData, a.world);
    let ghost = false, incoming = false, rwr = false;
    for (let t = 0; t < 100 && !b.battle.events.some((e) => e.kind === 'hit' && e.source === site.id); t += 0.5) {
      frames(loop, [a, b], 0.5);
      ghost ||= b.battle.missiles.some((m) => !!m.ghost && m.owner.id === site.id);
      incoming ||= b.jet!.sensors.rwr.some((r) => r.from.id === site.id && r.level === 'illumination');
      rwr ||= b.jet!.sensors.rwr.some((r) => r.from.id === site.id);
    }
    expect(ghost).toBe(true); expect(incoming).toBe(true); expect(rwr).toBe(true);
    expect(b.battle.events.some((e) => e.kind === 'hit' && e.source === site.id)).toBe(true);
    expect(b.jet!.lastDamage?.owner.id).toBe(site.id);
  }, 30000);

  it('team 1 bombs a team 0 airfield building: host-confirmed ruin and a scored destruction', async () => {
    const { loop, a, b } = await pair();
    setupGroundBattle(a.battle, a.world, catalog);
    const layout = LAYOUTS.find((l) => l.field.id === 'south')!, index = layout.buildings.findIndex((s) => s.kind === 'tower'), building = layout.buildings[index];
    const [n, e] = layout.field.point((building.u0 + building.u1) / 2, (building.v0 + building.v1) / 2), key = buildingKey(layout, index);
    frames(loop, [a, b], 1);
    b.jet!.ac.loadStores('JDAM strike', catalog);
    const target = b.battle.ground.targets[0], bomb = b.battle.ground.release(b.jet!, undefined, 'gbu31', target).bomb!;
    // Place an actually released store on the roof to isolate terminal impact and authority.
    bomb.age = 1; bomb.pos.set(n, e, -(layout.field.elevation + building.height + 0.1)); bomb.vel.set(0, 0, 100);
    b.world.terrain.heightAt = (north, east) => structureTop(north, east, b.battle.ground.structures.ruins) ?? 0;
    b.battle.step(DT);
    expect(b.battle.ground.structures.ruins.keys.has(key)).toBe(false);
    expect(a.battle.ground.structures.ruins.keys.has(key)).toBe(false);
    frames(loop, [a, b], 0.6);
    expect(a.battle.ground.structures.ruins.keys.has(key)).toBe(true); expect(b.battle.ground.structures.ruins.keys.has(key)).toBe(true);
    expect(b.session.scores.find((s) => s.slot === 1)!.groundKills).toBeGreaterThan(0);
    expect(a.session.scores).toEqual(b.session.scores);
    expect(a.battle.ground.structures.events.filter((e) => e.key === key)).toHaveLength(1);
    const p0 = spawnPoint(cleanSettings({ mode: 'pvp-ground' }), 0, 0, 0), p1 = spawnPoint(cleanSettings({ mode: 'pvp-ground' }), 1, 1, 0);
    expect(p0.n).toBeCloseTo(-40000); expect(p1.n).toBeCloseTo(40000);
  });

  it.each(['sead', 'convoy-strike', 'cas'] as const)('co-op %s survives the host aircraft loss and replicates mission progress', async (mission) => {
    const { loop, a, b } = await pair('coop');
    a.battle.scenario = new BattleScenario(mission, 7); a.battle.scenario.coop = true;
    setupGroundMission(a.battle, a.world.terrain, mission, { n: 10000, e: 0, hdg: 0 }, catalog, a.world);
    frames(loop, [a, b], 1);
    a.jet!.ac.damage.hitModule('cockpit', 1);
    frames(loop, [a, b], 0.8);
    expect(a.battle.scenario.state).toBe('running'); expect(b.battle.scenario.id).toBe(mission);
    expect(b.battle.ground.targets.length).toBe(a.battle.ground.targets.length);
    b.jet!.ac.damage.hitModule('cockpit', 1);
    frames(loop, [a, b], 0.8);
    expect(a.battle.scenario.progress).toBe('ALL PLAYERS LOST'); expect(b.battle.scenario.state).toBe('failed');
  });

  it('a later mission repairs the replicated world and starts its ground clock independently of the room clock', async () => {
    const { loop, a, b } = await pair('coop');
    setupGroundBattle(a.battle, a.world, catalog);
    frames(loop, [a, b], 0.6);
    const key = buildingKey(LAYOUTS[2], 0);
    a.battle.ground.structures.apply({ health: [[key, 0]], teams: [['south', 0]] });
    frames(loop, [a, b], 0.4);
    expect(b.battle.ground.structures.ruins.keys.has(key)).toBe(true);
    a.battle.time = 500;
    a.battle.ground.reset(); a.battle.sams.length = 0;
    a.battle.scenario = new BattleScenario('sead', 2); a.battle.scenario.coop = true; a.session.missionRun++;
    setupGroundMission(a.battle, a.world.terrain, 'sead', { n: 10000, e: 0, hdg: 0 }, catalog, a.world);
    frames(loop, [a, b], 0.8);
    expect(b.battle.ground.structures.ruins.keys.size).toBe(0);
    expect(b.battle.ground.targets).toHaveLength(a.battle.ground.targets.length);
    expect(a.battle.scenario.state).toBe('running'); expect(b.battle.scenario.id).toBe('sead');
  });

  it('10,000 local shells do not consume replicated ids, and player respawns keep a new identity', async () => {
    const { loop, a, b } = await pair();
    const before = a.battle.newId(), shells = new Set<number>(), gun = a.jet!.ac.stores.gun!.data!;
    for (let i = 0; i < 10000; i++) {
      a.battle.fireShell(a.jet!, gun, i);
      const shell = a.battle.shells.pop()!;
      expect(shell.id).toBeLessThan(0); shells.add(shell.id);
    }
    expect(shells.size).toBe(10000); expect(a.battle.newId()).toBe(before + 1);
    const old = a.jet!.id;
    a.session.detachPlayer(); a.battle.remove(a.jet!); fly(a, 'f16c', -50000, 0, 0);
    frames(loop, [a, b], 0.6);
    expect(a.jet!.id).not.toBe(old); expect(seen(b, old)).toBeNull(); expect(seen(b, a.jet!.id)).not.toBeNull();
  });
});
