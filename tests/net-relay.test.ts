import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startRelay, type RelayServer } from '../server/node';
import { webSocketTransport } from '../src/app/netTransport';
import { relayUrl } from '../src/app/Online';
import { Battlespace } from '../src/sim/combat/Battlespace';
import { defaultWorld } from '../src/sim/World';
import { NetSession } from '../src/net/NetSession';
import { Aircraft } from '../src/sim/Aircraft';
import { trimLevel } from '../src/sim/trim';
import { neutralCommand } from '../src/sim/control';
import { catalog, DT } from './helpers/combat';
import { loadAircraftData } from './helpers/load';

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('the LAN relay (Node, real WebSockets)', () => {
  let relay: RelayServer;
  beforeAll(async () => { relay = await startRelay(0, '127.0.0.1'); });
  afterAll(async () => { await relay.close(); });

  const session = () => {
    const battle = new Battlespace(), world = defaultWorld();
    const s = new NetSession(webSocketTransport(`ws://127.0.0.1:${relay.port}/`), {
      battle, world, catalog, build: 'test', now: () => performance.now(),
      aircraft: (id) => { try { return loadAircraftData(id); } catch { return undefined; } },
    });
    return { battle, world, s };
  };

  it('server addresses: a bare host gets ws:// and the relay port', () => {
    expect(relayUrl('192.168.1.5')).toBe('ws://192.168.1.5:8787/');
    expect(relayUrl('wss://relay.example.workers.dev')).toBe('wss://relay.example.workers.dev/');
    expect(relayUrl('ws://host:9000')).toBe('ws://host:9000/');
  });

  it('two players: rooms listed, states and spawns through the relay, the room ends with its host', async () => {
    const a = session(), b = session();
    await a.s.join('Alpha', 'LANAB', { mode: 'ffa', maxPlayers: 8, scoreLimit: 5, timeLimit_min: 10, respawn_s: 3, aircraft: null, weapons: 'all', identification: 'briefed', altitude_m: 5000,
      weather: { hour: 12, clouds: 'few', cloudBase_m: 2000, windSpeed_ms: 5, windFrom_deg: 90, turbulence: 0 }, bots: 0, botSkill: 'regular', botType: 'random', mission: 'airspace-defense' });
    await b.s.join('Bravo', 'LANAB');
    const rooms = await (await fetch(`http://127.0.0.1:${relay.port}/rooms`)).json() as { rooms: { code: string; players: number }[] };
    expect(rooms.rooms).toEqual([expect.objectContaining({ code: 'LANAB', players: 2 })]);
    expect(b.s.settings.weather.windFrom_deg).toBe(90);
    // A flies; B sees it within a few hundred ms of real time
    const ac = new Aircraft(loadAircraftData('su27'), a.world);
    ac.loadStores(undefined, catalog);
    const tr = trimLevel(ac, { alt: 5000, V: 230, north: 1000, east: 0, heading: 0 });
    ac.spawn({ pos: [1000, 0, -5000], V: 230, heading: 0, alpha: tr.alpha, power: tr.power, u: tr.u });
    const cmd = { ...neutralCommand(), throttle: tr.lever };
    const jet = a.battle.add(ac, a.s.team, 'Alpha', { command: () => cmd }, { human: true });
    a.s.attachPlayer(jet, 'Alpha');
    for (let frame = 0; frame < 60; frame++) {
      for (const p of [a, b]) { p.s.frame(); for (let k = 0; k < 4; k++) p.battle.step(DT); }
      await wait(16);
    }
    const seen = b.battle.aircraft.find((e) => e.id === jet.id);
    expect(seen?.driver).toBeTruthy();
    expect(seen!.ac.data.id).toBe('su27');
    // (real time and real sockets under a loaded test run: the accuracy is the in-memory tests' to check)
    expect(Math.abs(seen!.curr.pos.x - jet.curr.pos.x)).toBeLessThan(1000);
    expect(seen!.curr.pos.x).toBeGreaterThan(1000);
    expect(b.battle.knownHostiles.has(jet.id)).toBe(true);
    let reason = '';
    b.s.onClosed = (r) => { reason = r; };
    a.s.close();
    for (let i = 0; i < 300 && !reason; i++) await wait(10);
    expect(reason).toMatch(/HOST/);
    expect(relay.hub.rooms.size).toBe(0);
  });
});
