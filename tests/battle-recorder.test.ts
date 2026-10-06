import { describe, expect, it } from 'vitest';
import { BattleRecorder, replayEntities, replayEventsAt, replayFrameAt } from '../src/sim/combat/BattleRecorder';
import { Battlespace } from '../src/sim/combat/Battlespace';
import { jet } from './helpers/combat';
import { Vec3 } from '../src/sim/math/vec3';

describe('post-encounter battle recorder', () => {
  it('records the real fixed-step bridge but never exports live opponent truth', () => {
    const b = new Battlespace(), own = jet(b, 'f16c', 0), enemy = jet(b, 'su27', 1, 3000);
    own.controller = null; b.step(0.1);
    expect(b.recorder.getRecording(false)).toBeNull(); expect(b.recorder.getRecording(true)).toBeNull();
    own.ejected = true; b.step(0.1);
    const saved = b.recorder.getRecording(true)!;
    expect(saved.frames.at(-1)!.entities.some((e) => e.id === `a:${enemy.id}`)).toBe(true);
    b.clear(); expect(b.recorder.getRecording(true)).toBeNull();
  });
  it('caps sampled frames, entities and events, exposes the retained window, and resets on rewind', () => {
    const b = new Battlespace(), own = jet(b, 'f16c', 0); jet(b, 'su27', 1, 3000);
    const recorder = new BattleRecorder({ sampleInterval: 0.5, maxFrames: 3, maxEntities: 1, maxEvents: 2 });
    for (let i = 0; i < 10; i++) {
      b.time = i; b.events.push({ id: i + 1, time: i, kind: 'launch', source: own.id, target: null, weapon: 'fixture', pos: [0, 0, -3000], strength: 1, modules: [] });
      recorder.record(b, own);
    }
    own.ejected = true; recorder.record(b, own);
    const data = recorder.getRecording(true)!;
    expect(data.frames).toHaveLength(3); expect(data.truncated).toBe(true); expect(data.startTime).toBeGreaterThan(0);
    expect(data.frames.every((f) => f.entities.length <= 1)).toBe(true);
    expect(data.events).toHaveLength(2);
    b.time = 0; own.ejected = false; recorder.record(b, own); expect(recorder.getRecording(true)).toBeNull();
  });
  it('starts a fresh window after a large clock jump instead of bridging unrelated timelines', () => {
    const b = new Battlespace(), own = jet(b, 'f16c', 0), recorder = new BattleRecorder();
    recorder.record(b, own); b.time = 100; recorder.record(b, own); own.ejected = true; recorder.record(b, own);
    const data = recorder.getRecording(true)!;
    expect(data.frames).toHaveLength(1); expect(data.startTime).toBe(100); expect(data.endTime).toBe(100);
  });
  it('selects an off-grid terminal frame after native slider decimal normalization', () => {
    const b = new Battlespace(), own = jet(b, 'f16c', 0), recorder = new BattleRecorder();
    for (let t = 0; t <= 22.5; t += 0.5) { b.time = t; recorder.record(b, own); }
    b.time = 22.579166666665706; own.ejected = true; recorder.record(b, own);
    const data = recorder.getRecording(true)!, last = data.frames.at(-1)!;
    const htmlRangeValue = Number('22.5791666666657');
    expect(htmlRangeValue).toBeLessThan(last.time);
    expect(replayFrameAt(data, htmlRangeValue)).toBe(last);
    expect(replayFrameAt(data, htmlRangeValue)!.entities[0].alive).toBe(false);
    expect(replayFrameAt(data, last.time - 0.01)).toBe(data.frames.at(-2));
  });
  it('retains measured contacts without filling them from hidden target motion', () => {
    const b = new Battlespace(), own = jet(b, 'f16c', 0), enemy = jet(b, 'su27', 1, 3000, 0, Math.PI);
    b.updateSensors(); const recorder = new BattleRecorder(); recorder.record(b, own);
    const observed = own.sensors.track(enemy.id)!.position.toArray();
    enemy.curr.pos.set(70000, 90000, -12000); b.time = 1; own.ejected = true; recorder.record(b, own);
    const data = recorder.getRecording(true)!, frame = data.frames.at(-1)!;
    expect(replayEntities(frame, 'full').find((e) => e.id === `a:${enemy.id}`)!.pos).toEqual([70000, 90000, -12000]);
    expect(replayEntities(frame, 'observed').find((e) => e.id === `o:${enemy.id}`)!.pos).toEqual(observed);
    expect(replayFrameAt(data, 0)?.time).toBe(0);
  });
  it('keeps IR hidden impact, target changes and explosion coordinates out of observed replay', () => {
    const b = new Battlespace(), own = jet(b, 'f16c', 0), enemy = jet(b, 'su27', 1, 70000), recorder = new BattleRecorder();
    const base = { time: 0, source: own.id, target: enemy.id, weapon: 'aim9x', pos: [70000, 40000, -9000] as [number, number, number], strength: 1, modules: [] };
    b.events.push({ ...base, id: 1, kind: 'launch' }, { ...base, id: 2, kind: 'hit' }, { ...base, id: 3, kind: 'detonation' });
    recorder.record(b, own); own.ejected = true; b.time = 1; recorder.record(b, own);
    const data = recorder.getRecording(true)!, visible = replayEventsAt(data, 1, 'observed');
    expect(visible).toHaveLength(1); expect(visible[0].text).toBe('PLAYER RELEASE · aim9x');
    expect(visible[0].text).not.toContain(`TN${enemy.id}`); expect(visible[0].pos).toEqual(own.curr.pos.toArray());
    expect(replayEventsAt(data, 1, 'full')).toHaveLength(3);
    expect(replayEntities(data.frames[0], 'observed')).toHaveLength(1);
  });
  it('records real warning and lock-loss edges, and returns a detached export', () => {
    const b = new Battlespace(), own = jet(b, 'f16c', 0), enemy = jet(b, 'su27', 1, 3000), recorder = new BattleRecorder();
    own.sensors.lock = enemy; recorder.record(b, own);
    own.sensors.lock = null; own.defense.threats.push({ id: 77, source: 'rwr', sources: ['rwr'], kind: 'radar', state: 'fresh', lastSeen: 0,
      az: 0.5, el: 0, direction: new Vec3(1, 0, 0), range: NaN, closing: NaN, age: 1, estimatedTime: null });
    b.time = 1; recorder.record(b, own); recorder.record(b, own); own.ejected = true; b.time = 2; recorder.record(b, own);
    const data = recorder.getRecording(true)!;
    expect(data.events.filter((e) => e.kind === 'warning')).toHaveLength(1); expect(data.events.filter((e) => e.kind === 'lock-lost')).toHaveLength(1);
    expect(data.frames.at(-1)!.player!.warnings[0].range).toBeNull();
    data.frames[0].entities[0].pos[0] = -999;
    expect(recorder.getRecording(true)!.frames[0].entities[0].pos[0]).not.toBe(-999);
  });
});
