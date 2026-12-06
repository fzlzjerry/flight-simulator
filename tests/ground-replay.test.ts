import { describe, expect, it } from 'vitest';
import { Battlespace } from '../src/sim/combat/Battlespace';
import { replayEntities, replayEventsAt, type ReplayEntity } from '../src/sim/combat/BattleRecorder';
import { GameBomb } from '../src/sim/combat/GroundCombat';
import { Vec3 } from '../src/sim/math/vec3';
import { catalog, jet } from './helpers/combat';

describe('ground mission replay', () => {
  it('records tracks, impacts, convoy outcomes and structure keys without revealing those outcomes in observed mode', () => {
    const b = new Battlespace(), player = jet(b, 'f16c', 0);
    b.player = player;
    const target = b.ground.addTarget({ kind: 'vehicle', north: 500, east: 0 }, player.ac.world.terrain);
    const data = Object.values(catalog).find((w) => w.kind === 'bomb')!;
    if (data.kind !== 'bomb') throw new Error('test store missing');
    const bomb = new GameBomb(701, player, data, new Vec3(55, 10, -400), new Vec3());
    b.ground.bombs.push(bomb);
    const track: ReplayEntity = { id: 'measured-track', kind: 'ground', label: 'Contact', pos: [490, 10, 0], team: -1, alive: true };
    b.flight.groundObservations = b.recorder.groundObservations = () => [track];
    b.ground.events.push({ id: 1, time: 0, kind: 'release', source: player.id, target: null, bomb: bomb.id, weapon: data.id, pos: bomb.pos.toArray(), damage: 0 });
    const record = (t: number) => { b.time = b.ground.time = t; b.recorder.record(b, player); b.flight.record(b); };
    record(0); bomb.pos.x += 20; record(0.5);
    b.ground.bombs.length = 0;
    target.health = 0;
    b.ground.events.push({ id: 2, time: 0.8, kind: 'detonation', source: player.id, target: target.id, bomb: bomb.id, weapon: data.id, pos: target.pos.toArray(), damage: 0 });
    b.ground.structures.events.push({ key: 'north:12', time: 0.8, field: 'north', index: 12, kind: 'hangar', pos: [1000, 0, 0] });
    player.ejected = true; record(1);
    track.pos[0] = 123456;
    const tape = b.recorder.getRecording(true)!;
    for (const events of [b.flight.groundEvents, tape.events]) {
      expect(events.filter((e) => e.kind === 'bomb-detonation')).toMatchObject([{ time: 0.8, bombId: 701, playerObserved: false }]);
      expect(events.find((e) => e.kind === 'building-destroyed')?.buildingKey).toBe('north:12');
      expect(events.some((e) => e.kind === 'ground-intercepted')).toBe(true);
    }
    for (const [mode, first] of [['full', 55], ['observed', 490]] as const) {
      const key = mode === 'full' ? `b:${bomb.id}` : track.id;
      expect(b.flight.groundAt(0, mode).find((e) => e.id === key)?.pos[0]).toBe(first);
      expect(replayEntities(tape.frames[0], mode).find((e) => e.id === key)?.pos[0]).toBe(first);
    }
    expect(b.flight.groundAt(0.5).find((e) => e.id === 'b:701')?.pos[0]).toBe(75);
    expect(replayEntities(tape.frames.at(-1)!, 'full').find((e) => e.id === `g:${target.id}`)?.status).toBe('intercepted');
    expect(replayEventsAt(tape, 1, 'observed').map((e) => e.kind)).toEqual(['bomb-release']);
    b.clear(); expect(b.flight.groundEvents).toEqual([]); expect(b.flight.groundAt(1)).toEqual([]);
  });
});
