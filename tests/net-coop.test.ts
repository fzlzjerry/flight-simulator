import { describe, expect, it } from 'vitest';
import { Aircraft } from '../src/sim/Aircraft';
import { trimLevel } from '../src/sim/trim';
import { neutralCommand } from '../src/sim/control';
import { BattleScenario } from '../src/sim/combat/Scenario';
import type { MissileData } from '../src/sim/data/weaponSchema';
import type { AircraftEntity } from '../src/sim/combat/Battlespace';
import { ownerOfId, WORLD_ID_BASE } from '../src/net/protocol';
import { catalog } from './helpers/combat';
import { loadAircraftData } from './helpers/load';
import { Loopback, fly, frames, join, player, seen, type Player } from './helpers/net';

/** an AI aircraft of the host's, flying a fixed command */
function bot(host: Player, type: string, team: number, n: number, e: number, heading: number, alt = 3000): AircraftEntity {
  const ac = new Aircraft(loadAircraftData(type), host.world);
  ac.loadStores(undefined, catalog);
  const tr = trimLevel(ac, { alt, V: 220, north: n, east: e, heading });
  ac.spawn({ pos: [n, e, -alt], V: 220, heading, alpha: tr.alpha, power: tr.power, u: tr.u });
  const cmd = { ...neutralCommand(), throttle: tr.lever };
  return host.battle.add(ac, team, `AI ${type}`, { command: () => cmd });
}

describe('the host\'s AI aircraft', () => {
  it('uses the pending team only for the next sortie, including its initial remote spawn', async () => {
    const loop = new Loopback(), a = player(loop), b = player(loop);
    await join(loop, a, 'Alpha', 'TEAMS', { mode: 'tdm' });
    await join(loop, b, 'Bravo', 'TEAMS');
    fly(a, 'f16c', 0, 0, 0); fly(b, 'f16c', 8000, 0, Math.PI);
    frames(loop, [a, b], 0.3);
    const old = b.jet!;
    const pending = a.session.team;
    b.session.switchTeam(pending);
    frames(loop, [a, b], 0.3);
    expect(b.session.team).toBe(old.team);
    expect(seen(a, old.id)?.team).toBe(old.team);
    b.session.detachPlayer(); b.battle.remove(old);
    expect(b.session.team).toBe(pending);
    const next = fly(b, 'f16c', 15000, 0, 0);
    frames(loop, [a, b], 0.4);
    expect(seen(a, old.id)).toBeNull();
    expect(next.team).toBe(pending);
    expect(seen(a, next.id)?.team).toBe(pending);
  });

  it('get world ids, appear on every machine, and their kills and losses are scored by the room', async () => {
    const loop = new Loopback();
    const a = player(loop), b = player(loop);
    await join(loop, a, 'Alpha', 'TEAMS', { mode: 'tdm' });
    await join(loop, b, 'Bravo', 'TEAMS');
    expect(a.session.team).toBe(0); expect(b.session.team).toBe(1);
    fly(a, 'f16c', 0, 0, 0);
    fly(b, 'f16c', 8000, 0, Math.PI);
    const ai = bot(a, 'su27', 0, 4000, 1500, Math.PI);
    expect(ownerOfId(ai.id)).toBe('world');
    expect(ai.id).toBeGreaterThanOrEqual(WORLD_ID_BASE);
    frames(loop, [a, b], 1.5);
    const aiOnB = seen(b, ai.id)!;
    expect(aiOnB.driver).toBeTruthy(); expect(aiOnB.human).toBe(false); expect(aiOnB.ac.data.id).toBe('su27');
    // the AI's missile at B: a claim through the relay, confirmed on B's machine
    const bOnA = seen(a, b.jet!.id)!;
    a.battle.updateSensors(); ai.sensors.lock = bOnA;
    const st = ai.ac.stores.stations.find((s) => s.weapon?.seekerType === 'ir')!;
    const m = a.battle.launch(ai, bOnA, st.weapon as MissileData, st);
    frames(loop, [a, b], 10, () => undefined);
    expect(m.dead).toBe(true);
    expect(b.battle.events.some((e) => e.kind === 'hit' && e.source === ai.id && e.target === b.jet!.id)).toBe(true);
    // B goes down: the AI's kill counts for its team, the feed names it
    b.jet!.ac.damage.hitModule('cockpit', 1);
    frames(loop, [a, b], 1);
    expect(b.session.feed.at(-1)).toMatchObject({ killer: -1, killerName: 'AI su27', victim: b.session.slot });
    expect(a.session.teamScores[0]).toBe(1);
    // B, flying again, downs the AI: B's kill (the host's machine reports the AI's loss)
    b.battle.remove(b.jet!); b.session.detachPlayer();
    fly(b, 'f16c', 6000, 2000, Math.PI);
    frames(loop, [a, b], 1);
    const claim = { target: ai.id, owner: b.jet!.id, ownerTeam: b.jet!.team, weapon: 'm61a1', time: b.battle.netTime - 0.12, pos: seen(b, ai.id)!.curr.pos.toArray(), local: [0, 0, 0] as [number, number, number], part: 'cockpit', dose: 1 };
    b.battle.claims!.gunHit(claim);
    frames(loop, [a, b], 1);
    expect(ai.alive).toBe(false);
    expect(b.jet!.kills).toBe(1);
    const scoreB = (p: Player) => p.session.scores.find((s) => s.slot === b.session.slot)!;
    expect(scoreB(a).kills).toBe(1); expect(scoreB(b).kills).toBe(1);
    expect(a.session.feed.at(-1)).toMatchObject({ killer: b.session.slot, victim: -1, victimName: 'AI su27' });
    // every machine's scoreboard agrees
    expect(JSON.stringify(a.session.scores)).toBe(JSON.stringify(b.session.scores));
    expect(a.session.teamScores).toEqual(b.session.teamScores);
    expect(a.session.teamScores).toEqual([1, 1]);
    // the host removes the wreck: it leaves every machine
    a.battle.remove(ai);
    frames(loop, [a, b], 0.3);
    expect(seen(b, ai.id)).toBeNull();
  });
});

describe('datalink between players', () => {
  it('a teammate\'s radar track reaches a silent teammate\'s datalink picture', async () => {
    const loop = new Loopback();
    const a = player(loop), b = player(loop), c = player(loop);
    await join(loop, a, 'Alpha', 'LINKS', { mode: 'tdm' });
    await join(loop, b, 'Bravo', 'LINKS');
    await join(loop, c, 'Charlie', 'LINKS');
    expect(a.session.team).toBe(0); expect(b.session.team).toBe(1); expect(c.session.team).toBe(0);
    fly(a, 'f16c', 0, 0, 0, 5000);
    fly(c, 'f16c', -2000, 3000, 0, 5000);
    fly(b, 'su27', 30000, 0, Math.PI, 5000);
    frames(loop, [a, b, c], 1);
    c.jet!.sensors.setRadar(false);
    frames(loop, [a, b, c], 3);
    // A's radar holds B; C's own sensors do not
    expect(a.jet!.sensors.tracks.some((t) => t.targetId === b.jet!.id && t.radar)).toBe(true);
    expect(c.jet!.sensors.tracks.some((t) => t.targetId === b.jet!.id && (t.radar || t.irst))).toBe(false);
    const link = c.jet!.sensors.datalink.find((t) => t.targetId === b.jet!.id);
    expect(link?.donor.id).toBe(a.jet!.id);
    // the donor's observation, aged by the time it took: within a few hundred metres of where B is
    expect(c.jet!.sensors.datalinkPosition(link!).clone().sub(seen(c, b.jet!.id)!.curr.pos).length()).toBeLessThan(800);
    expect(c.jet!.sensors.teammates.some((m) => m.entity.id === a.jet!.id)).toBe(true);
  });
});

describe('co-op', () => {
  it('the host runs the mission; it fails only when every player is lost; the others see its reports', async () => {
    const loop = new Loopback();
    const a = player(loop), b = player(loop);
    await join(loop, a, 'Alpha', 'COOPA', { mode: 'coop', mission: 'airspace-defense' });
    await join(loop, b, 'Bravo', 'COOPA');
    expect(a.session.team).toBe(0); expect(b.session.team).toBe(0);
    fly(a, 'f16c', 0, 0, 0, 5000);
    fly(b, 'f16c', 0, 1500, 0, 5000);
    const scenario = new BattleScenario('airspace-defense', 7);
    scenario.coop = true;
    a.battle.scenario = scenario;
    scenario.airMission!.start(a.battle, a.jet!, { n: 0, e: 0, alt: 5000, hdg: 0, V: 220 }, (r) => {
      const e = bot(a, 'su27', r.team, r.position[0], r.position[1], r.heading, -r.position[2]);
      return e;
    });
    frames(loop, [a, b], 1.5);
    // the attackers are the host's, on every machine
    const attackers = a.battle.aircraft.filter((e) => e.controller && e.team === 1);
    expect(attackers.length).toBe(2);
    for (const e of attackers) expect(seen(b, e.id)?.driver).toBeTruthy();
    expect(b.battle.scenario.id).toBe('airspace-defense');
    expect(b.battle.scenario.airMission!.snapshot().markers[0].kind).toBe('defense-area');
    // the host's own jet is lost: the mission goes on
    a.jet!.ac.damage.hitModule('cockpit', 1);
    frames(loop, [a, b], 1);
    expect(a.battle.scenario.state).toBe('running');
    // ... until the last player is lost
    b.jet!.ac.damage.hitModule('cockpit', 1);
    frames(loop, [a, b], 1.5);
    expect(a.battle.scenario.state).toBe('failed');
    expect(a.battle.scenario.progress).toBe('ALL PLAYERS LOST');
    expect(b.battle.scenario.state).toBe('failed');
    expect(b.battle.scenario.progress).toBe('ALL PLAYERS LOST');
  });
});
