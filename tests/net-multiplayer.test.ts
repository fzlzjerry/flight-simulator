import { describe, expect, it, vi } from 'vitest';
import { Battlespace, type AircraftEntity, type DetonationClaim, type GunHitClaim } from '../src/sim/combat/Battlespace';
import { Vec3 } from '../src/sim/math/vec3';
import { Aircraft } from '../src/sim/Aircraft';
import { trimLevel } from '../src/sim/trim';
import type { MissileData } from '../src/sim/data/weaponSchema';
import { decodeStates, encodeStates, type StateRecord } from '../src/net/codec';
import { NetClock } from '../src/net/clock';
import { idBaseFor, ownerOfId, SLOT_ID_RANGE, WORLD_ID_BASE, type ServerMessage } from '../src/net/protocol';
import { catalog, DT, jet } from './helpers/combat';
import { loadAircraftData } from './helpers/load';
import { Loopback, fly, frames, join, player, seen, type Player } from './helpers/net';

/** an A and a B in one room, flying toward each other */
async function pair(opts: { latency?: number; jitter?: number; separation?: number } = {}) {
  const loop = new Loopback();
  loop.latency = opts.latency ?? 25; loop.jitter = opts.jitter ?? 0;
  const a = player(loop), b = player(loop);
  await join(loop, a, 'Alpha', 'ARENA', { mode: 'ffa' });
  await join(loop, b, 'Bravo', 'ARENA');
  fly(a, 'f16c', 0, 0, 0);
  fly(b, 'f16c', opts.separation ?? 6000, 0, Math.PI);
  frames(loop, [a, b], 1.5);
  return { loop, a, b };
}

describe('wire format', () => {
  it('state frames round-trip (positions to the millimetre, effectors to 1e-4 rad)', () => {
    const r: StateRecord = { kind: 'aircraft', id: idBaseFor(3) + 7, t: 123.456, pos: [81234.5678, -45678.9012, -9876.5432], vel: [250, -3, 4], acc: [1, 2, 3], quat: [0.5, 0.5, 0.5, 0.5], omega: [0.1, 0.2, 0.3],
      eff: [0.1234, -0.3, 0], gear: 1, canopy: 0, engines: [{ power: 87.5, ab: 0.4, running: true, thrust: 76000 }, { power: 20, ab: 0, running: false, thrust: 0 }], conv: 0, chute: 1, chuteInflation: 0.5,
      bays: [1, 0], throttle: 0.83, speedbrake: 0, fuel: 2345.6, flags: 8 | 256, lock: idBaseFor(1) + 2, illuminated: [idBaseFor(1) + 2, idBaseFor(4) + 9] };
    const m: StateRecord = { kind: 'missile', id: idBaseFor(3) + 99, t: 123.456, pos: [1, 2, -3], vel: [900, 0, 0], seeker: [1, 0, 0], age: 3.5, active: true, target: idBaseFor(1) + 2 };
    const bytes = encodeStates([r, m]);
    const withSlot = new Uint8Array(bytes.length + 1); withSlot[0] = 3; withSlot.set(bytes, 1);
    const d = decodeStates(withSlot, true)!;
    expect(d.slot).toBe(3);
    const [ra, rm] = d.records;
    expect(ra.kind).toBe('aircraft'); expect(rm.kind).toBe('missile');
    if (ra.kind !== 'aircraft' || rm.kind !== 'missile') return;
    expect(ra.pos[0]).toBe(81234.5678); expect(ra.t).toBe(123.456);
    expect(ra.eff[0]).toBeCloseTo(0.1234, 4);
    expect(ra.engines[0].running).toBe(true); expect(ra.engines[1].running).toBe(false);
    expect(ra.engines[0].power).toBeCloseTo(87.5, 1);
    expect(ra.illuminated).toEqual(r.illuminated);
    expect(rm.target).toBe(m.target); expect(rm.age).toBeCloseTo(3.5, 5);
    expect(decodeStates(new Uint8Array([2, 99, 1]), true)).toBeNull();
    // an aircraft's state is ~170 bytes: 24 a second is ~4 kB/s
    expect(bytes.length).toBeLessThan(260);
  });
  it('entity ids: every player its own range, the host world below them', () => {
    expect(ownerOfId(idBaseFor(0) + 5)).toBe(0);
    expect(ownerOfId(idBaseFor(7) + SLOT_ID_RANGE - 1)).toBe(7);
    expect(ownerOfId(WORLD_ID_BASE + 3)).toBe('world');
    expect(ownerOfId(1_000_005)).toBe('world'); // ground targets keep their own local range
  });
  it('the clock takes the quickest round trips', () => {
    const c = new NetClock();
    // the room's clock is 5000 ms ahead; legs of 20 ms, one sample delayed by 300 ms on the way back
    c.add(0, 40, 5020); c.add(100, 440, 5120); c.add(200, 240, 5220);
    expect(Math.abs(c.offset - 5000)).toBeLessThan(1);
    expect(c.rtt).toBe(40);
  });
});

describe('rooms', () => {
  it('resumes a dropped host slot without retaining its old world revision or replica tracks', async () => {
    const loop = new Loopback();
    const socket = loop.connect(); vi.spyOn(loop, 'connect').mockReturnValueOnce(socket);
    const a = player(loop), b = player(loop);
    await join(loop, a, 'Alpha', 'RETRY', { mode: 'tdm' });
    await join(loop, b, 'Bravo', 'RETRY');
    const jetA = fly(a, 'f16c', 0, 0, 0);
    frames(loop, [a, b], 0.3);
    a.battle.addTanker(0, -60000, -10000, 6000, 0);
    frames(loop, [a, b], 0.3);
    expect(seen(b, jetA.id)).not.toBeNull();
    expect(b.battle.tankers).toHaveLength(1);
    socket.close(); socket.onclose!('connection lost'); a.session.close();
    frames(loop, [b], 0.3);
    expect(b.session.state).toBe('open');
    expect(seen(b, jetA.id)).toBeNull();
    const resumed = player(loop);
    const ready = resumed.session.join('Alpha', 'RETRY', undefined, a.session.resumeToken);
    for (let i = 0; i < 20; i++) { loop.now += 10; loop.deliver(); }
    await ready;
    expect(resumed.session.slot).toBe(a.session.slot);
    expect(resumed.session.isHost).toBe(true);
    const next = fly(resumed, 'su27', 6000, 0, Math.PI);
    frames(loop, [resumed, b], 0.4);
    expect(b.battle.tankers).toEqual([]);
    expect(seen(b, next.id)?.ac.data.id).toBe('su27');
  });

  it('advertises reconnect, retains a welcome token on socket loss and sends leave only on explicit close', async () => {
    const loop = new Loopback();
    const connect = (token?: string) => {
      const socket = loop.connect(), send = vi.spyOn(socket, 'send');
      vi.spyOn(loop, 'connect').mockReturnValueOnce(socket);
      const p = player(loop);
      const ready = p.session.join('Alpha', 'RETRY', undefined, token);
      const hello = JSON.parse(send.mock.calls[0][0] as string);
      expect(hello.reconnect).toBe(true);
      expect(hello.resumeToken).toBe(token);
      const welcome: ServerMessage = { t: 'welcome', slot: 0, host: 0, room: 'RETRY', settings: p.session.settings, roster: [], scores: [], teams: [0, 0],
        match: p.session.match, now: 0, resumeToken: 'test-room-ticket' };
      socket.onmessage!(JSON.stringify(welcome));
      return { p, ready, socket, send };
    };
    const first = connect(); await first.ready;
    first.socket.onclose!('connection lost'); first.p.session.close();
    expect(first.p.session.resumeToken).toBe('test-room-ticket');
    expect(first.send).toHaveBeenCalledTimes(1);
    const next = connect(first.p.session.resumeToken); await next.ready;
    next.p.session.close();
    expect(next.send).toHaveBeenLastCalledWith(JSON.stringify({ t: 'leave' }));
    expect(next.p.session.resumeToken).toBeUndefined();
  });

  it('the creator hosts; a duel takes two; a different build is refused; the room ends with its host', async () => {
    const loop = new Loopback();
    const a = player(loop), b = player(loop), c = player(loop);
    await join(loop, a, 'Alpha', 'DUEL2', { mode: 'duel' });
    expect(a.session.slot).toBe(0); expect(a.session.isHost).toBe(true);
    await join(loop, b, 'Alpha', 'DUEL2');
    expect(b.session.slot).toBe(1); expect(b.session.name).toBe('Alpha-2');
    await expect(join(loop, c, 'Charlie', 'DUEL2')).rejects.toThrow(/FULL/);
    // FFA and duels: a team each
    expect(a.session.team).not.toBe(b.session.team);
    const d = player(loop);
    (d.session as unknown as { deps: { build: string } }).deps.build = 'other';
    await join(loop, d, 'Delta', 'FFA44', { mode: 'ffa' });
    const e = player(loop);
    await expect(join(loop, e, 'Echo', 'FFA44')).rejects.toThrow(/VERSION/);
    let closed = '';
    b.session.onClosed = (reason) => { closed = reason; };
    a.session.close();
    for (let i = 0; i < 10; i++) { loop.now += 10; loop.deliver(); }
    expect(closed).toMatch(/HOST/);
    await expect(join(loop, player(loop), 'Late', 'NOPE9')).rejects.toThrow(/NO SUCH ROOM/);
  });
  it('the network clock agrees within 2 ms', async () => {
    const { loop, a, b } = await pair({ latency: 40 });
    frames(loop, [a, b], 2);
    expect(Math.abs(a.battle.netTime - loop.hub.rooms.get('ARENA')!.now() / 1000)).toBeLessThan(0.03);
    expect(Math.abs(a.battle.netTime - b.battle.netTime)).toBeLessThan(0.002);
  });
});

describe('replication', () => {
  it('another machine\'s aircraft: drawn where it was at the playback time, its clock moving on', async () => {
    const { loop, a, b } = await pair();
    // A turns hard: the replica follows the curve, not a straight line
    a.cmd = { ...a.cmd, pitch: 0.35 };
    const truth: { t: number; pos: Vec3 }[] = [];
    const errors: number[] = [];
    frames(loop, [a, b], 4, () => {
      truth.push({ t: a.battle.netTime, pos: a.jet!.curr.pos.clone() });
      const replica = seen(b, a.jet!.id);
      if (!replica || truth.length < 300) return;
      const t = b.battle.netTime - b.battle.playbackDelay;
      const i = truth.findIndex((s) => s.t >= t);
      if (i <= 0) return;
      const f = (t - truth[i - 1].t) / (truth[i].t - truth[i - 1].t);
      errors.push(Vec3.sub(replica.curr.pos, Vec3.lerp(truth[i - 1].pos, truth[i].pos, f)).length());
    });
    const replica = seen(b, a.jet!.id)!;
    expect(replica.driver).not.toBeNull();
    expect(replica.human).toBe(true);
    expect(Math.max(...truth.slice(-200).map((s, i, all) => i ? Vec3.sub(s.pos, all[i - 1].pos).z : 0).map(Math.abs))).toBeGreaterThan(0.2);
    expect(Math.max(...errors)).toBeLessThan(1);
    // its body clock moves on (effects and caches key on it)
    expect(replica.ac.body.time).toBeGreaterThan(4);
    // a gap of 150 ms in A's states: dead reckoning keeps it within 5 m
    loop.dropFrom.add(a.session.slot);
    const gap: number[] = [];
    frames(loop, [a, b], 0.25, () => {
      truth.push({ t: a.battle.netTime, pos: a.jet!.curr.pos.clone() });
      const t = b.battle.netTime - b.battle.playbackDelay, i = truth.findIndex((s) => s.t >= t);
      if (i > 0) gap.push(Vec3.sub(seen(b, a.jet!.id)!.curr.pos, truth[i].pos).length());
    });
    loop.dropFrom.clear();
    expect(Math.max(...gap)).toBeLessThan(5);
  });
  it('a correction too large to blend is a jump: nothing sweeps across it', async () => {
    const { loop, a, b } = await pair();
    const replica = seen(b, a.jet!.id)!;
    // A teleports 2 km (a respawn in place would look like this)
    const s = a.jet!.ac.body.snapshot(); s.pos.x += 2000; a.jet!.ac.body.spawn(s);
    let jumped = false;
    frames(loop, [a, b], 0.5, () => { if (replica.prev.pos.x === replica.curr.pos.x && replica.curr.pos.x > 2000) jumped = true; });
    expect(jumped).toBe(true);
  });
  it('a stalled peer stops extrapolating after 200 ms and resumes without sweeping a teleport', async () => {
    const { loop, a, b } = await pair();
    loop.dropFrom.add(a.session.slot);
    frames(loop, [a, b], 0.7);
    const replica = seen(b, a.jet!.id)!, held = replica.curr.pos.clone();
    frames(loop, [a, b], 0.5);
    expect(replica.curr.pos.clone().sub(held).length()).toBeLessThan(0.001);
    loop.dropFrom.clear();
    let snapped = false;
    frames(loop, [a, b], 0.5, () => { if (replica.curr.pos.clone().sub(held).length() > 100 && replica.prev.pos.clone().sub(replica.curr.pos).length() === 0) snapped = true; });
    expect(snapped).toBe(true);
  });
  it('a remote aircraft on the runway stands on its wheels here', () => {
    const b = new Battlespace();
    const ac = new Aircraft(loadAircraftData('f16c'));
    ac.loadStores(undefined, catalog);
    const tr = trimLevel(ac, { alt: 2000, V: 200, north: 0, east: 0, heading: 0 });
    ac.spawn({ pos: [0, 0, -2000], V: 200, heading: 0, alpha: tr.alpha, power: tr.power, u: tr.u });
    // the owner's state: parked, gear down, weight on the struts
    const owner = new Aircraft(loadAircraftData('f16c'));
    owner.spawn({ pos: [0, 0, -2], V: 0, heading: 0, power: 0, gearDown: true });
    for (let i = 0; i < 480; i++) owner.step(DT, { ...owner.cmd, gearDown: true, brakeL: 1, brakeR: 1 });
    const state = owner.body.snapshot();
    const driver = { place: (e: AircraftEntity, dt: number) => {
      e.ac.applyRemote({ state, effPos: Array.from(owner.effPos), gear: 1, canopy: 0, canopyJettisoned: false, engines: owner.engines.map((x) => ({ power: x.power, ab: 0, running: true, thrust: x.thrust })),
        conv: 0, chute: null, bays: [], throttle: 0, speedbrake: 0, gearDown: true, crashed: false, fuel: owner.massModel.fuelMass }, dt);
      e.ac.readState(e.curr); return false;
    } };
    const e = b.add(ac, 1, 'remote', null, { id: idBaseFor(2) + 1, driver });
    for (let i = 0; i < 24; i++) b.step(DT);
    expect(e.ac.wow).toBeGreaterThanOrEqual(2);
    expect(e.ac.body.time).toBeCloseTo(24 * DT, 9);
    expect(e.ac.crashed).toBe(false);
  });
});

describe('weapons across machines', () => {
  it('hydrates a late joiner from one silent in-flight snapshot without any binary stream', async () => {
    const { loop, a, b } = await pair();
    const m = b.battle.launch(b.jet!, null, catalog.aim120c as MissileData, b.jet!.weapons.station!);
    frames(loop, [a, b], 0.3);
    m.age = m.profile.life_s - 1;
    loop.dropFrom.add(b.session.slot);
    const c = player(loop);
    await join(loop, c, 'Charlie', 'ARENA');
    const socket = loop.hub.rooms.get('ARENA')!.peers[c.session.slot]!.socket;
    const send = vi.spyOn(socket, 'send');
    b.session.frame();
    frames(loop, [c], 0.4);
    const message = send.mock.calls.flatMap(([raw]) => typeof raw === 'string' ? [JSON.parse(raw) as ServerMessage] : [])
      .find((msg) => msg.t === 'relay' && msg.list.some((ev) => ev.k === 'missile-snapshot'));
    if (message?.t !== 'relay') throw new Error('missing snapshot batch');
    const snapshot = message.list.find((ev) => ev.k === 'missile-snapshot')!;
    expect(snapshot).toMatchObject({ id: m.id, source: b.jet!.id, pos: m.pos.toArray(), vel: m.vel.toArray(), weapon: m.data.id, remaining_s: 1 });
    const replay = () => socket.send(JSON.stringify({ ...message, list: [snapshot] }));
    replay();
    frames(loop, [c], 0.2);
    const ghosts = c.battle.missiles.filter((x) => x.id === m.id);
    expect(ghosts).toHaveLength(1);
    expect(ghosts[0].owner.id).toBe(b.jet!.id);
    expect(ghosts[0].age).toBeGreaterThanOrEqual(m.age);
    expect(ghosts[0].vel.toArray()).toEqual(m.vel.toArray());
    expect(c.battle.events.some((e) => e.kind === 'launch' && e.missile === m.id)).toBe(false);
    expect(c.battle.shots).toEqual([]);
    frames(loop, [c], 1);
    replay();
    frames(loop, [c], 0.2);
    expect(c.battle.missiles).toEqual([]);
  });

  it('A\'s AIM-120 at B: B is warned by the ghost, confirms the burst on its own jet, and every machine sees the same damage', async () => {
    const { loop, a, b } = await pair({ latency: 30, jitter: 10, separation: 9000 });
    const bOnA = seen(a, b.jet!.id)!;
    a.battle.updateSensors(); a.jet!.sensors.lock = bOnA;
    const m = a.battle.launch(a.jet!, bOnA, catalog.aim120c as MissileData, a.jet!.weapons.station!);
    let warned = false, ghostSeen = false;
    frames(loop, [a, b], 15, () => {
      if (b.battle.incoming(b.jet!).length) warned = true;
      if (b.battle.missiles.some((x) => x.id === m.id && x.ghost)) ghostSeen = true;
    });
    frames(loop, [a, b], 1);
    expect(m.dead).toBe(true);
    expect(ghostSeen).toBe(true);
    expect(warned).toBe(true);
    // the burst was decided on B's machine, from where B's jet really was
    const hitOnB = b.battle.events.find((e) => e.kind === 'hit' && e.target === b.jet!.id && e.source === a.jet!.id);
    expect(hitOnB).toBeTruthy();
    expect(b.jet!.ac.damage.modules.some((x) => x.health < 1)).toBe(true);
    // A's copy follows B's report
    // (a fire works on between reports, which come once a second while it burns)
    const own = b.jet!.ac.damage.snapshot().modules, copy = bOnA.ac.damage.snapshot().modules;
    for (const [i, mod] of own.entries()) { expect(copy[i].detached).toBe(mod.detached); expect(Math.abs(copy[i].health - mod.health)).toBeLessThan(0.03); }
    expect(a.battle.events.some((e) => e.kind === 'hit' && e.net && e.target === b.jet!.id)).toBe(true);
    expect(a.battle.shots.find((s) => s.missile === m.id)).toMatchObject({ awaitingConfirm: false, result: 'hit', impacts: [b.jet!.id] });
    // the ghost is gone on B too
    expect(b.battle.missiles.some((x) => x.id === m.id)).toBe(false);
  });
  it('a kill is the victim machine\'s to report: credited to the shooter on every machine and on the room\'s score', async () => {
    const { loop, a, b } = await pair();
    const bOnA = seen(a, b.jet!.id)!;
    // a hit from A (a claim through the relay), then B's cockpit goes
    const claim: DetonationClaim = { target: b.jet!.id, owner: a.jet!.id, ownerTeam: a.jet!.team, weapon: 'aim9x', missile: a.battle.newId(), time: b.battle.netTime - 0.1,
      pos: b.jet!.curr.pos.toArray(), local: b.jet!.ac.massModel.cg.toArray(), radius: 8, power: 0.3 };
    a.battle.claims!.detonation(claim);
    frames(loop, [a, b], 0.5);
    expect(b.jet!.lastDamage?.owner.id).toBe(a.jet!.id);
    b.jet!.ac.damage.hitModule('cockpit', 1);
    frames(loop, [a, b], 1);
    expect(b.jet!.alive).toBe(false);
    expect(a.jet!.kills).toBe(1);
    expect(a.battle.events.some((e) => e.kind === 'kill' && e.source === a.jet!.id && e.target === bOnA.id)).toBe(true);
    const score = a.session.scores.find((s) => s.slot === a.session.slot)!;
    expect(score.kills).toBe(1);
    expect(b.session.scores.find((s) => s.slot === b.session.slot)!.deaths).toBe(1);
    expect(a.session.feed.at(-1)).toMatchObject({ killer: a.session.slot, victim: b.session.slot, weapon: 'aim9x' });
  });
  it('a claim far from where the jet really was is refused; a cannon hit near it is taken', async () => {
    const { loop, a, b } = await pair();
    const before = b.jet!.ac.damage.version;
    const far: GunHitClaim = { target: b.jet!.id, owner: a.jet!.id, ownerTeam: a.jet!.team, weapon: 'm61a1', time: b.battle.netTime - 0.12,
      pos: Vec3.from(b.jet!.curr.pos.toArray()).add(new Vec3(200, 0, 0)).toArray(), local: [0, 0, 0], part: 'fuselage', dose: 0.2 };
    a.battle.claims!.gunHit(far);
    frames(loop, [a, b], 0.3);
    expect(b.jet!.ac.damage.version).toBe(before);
    expect(b.session.refusedClaims).toBe(1);
    const near = { ...far, pos: b.jet!.curr.pos.toArray(), time: b.battle.netTime - 0.05 };
    a.battle.claims!.gunHit(near);
    frames(loop, [a, b], 0.3);
    expect(b.jet!.ac.damage.health('fuselage')).toBeLessThan(1);
    expect(b.battle.events.some((e) => e.kind === 'hit' && e.weaponKind === 'gun' && e.source === a.jet!.id)).toBe(true);
  });
  it('a lock on another machine\'s jet is a track on its RWR; flares released there fly here too', async () => {
    const { loop, a, b } = await pair({ separation: 5000 });
    const aOnB = seen(b, a.jet!.id)!;
    b.battle.updateSensors(); b.jet!.sensors.lock = aOnB;
    frames(loop, [a, b], 1);
    expect(b.jet!.sensors.lock).toBe(aOnB);
    expect(a.jet!.sensors.rwr.some((r) => r.from.id === b.jet!.id && r.level === 'track')).toBe(true);
    // flares: the same decoys, released where A released them
    a.jet!.countermeasures.release(a.battle, 'flare');
    const ids = a.battle.decoys.filter((d) => d.owner === a.jet).map((d) => d.id);
    const onA = new Map<number, Vec3[]>(), onB = new Map<number, Vec3[]>();
    frames(loop, [a, b], 1, () => {
      for (const d of a.battle.decoys) if (ids.includes(d.id)) (onA.get(d.id) ?? onA.set(d.id, []).get(d.id)!).push(d.pos.clone());
      for (const d of b.battle.decoys) if (ids.includes(d.id)) (onB.get(d.id) ?? onB.set(d.id, []).get(d.id)!).push(d.pos.clone());
    });
    expect(ids.length).toBeGreaterThan(0);
    for (const id of ids) {
      const pa = onA.get(id)!, pb = onB.get(id)!;
      expect(pb?.length).toBeGreaterThan(10);
      // the same flight, the same age apart: each machine steps it from the same release
      for (let k = 0; k < Math.min(pa.length, pb.length); k += 20) expect(Vec3.sub(pa[k], pb[k]).length()).toBeLessThan(2);
    }
  });
  it('a burst near another machine\'s jet is sent as a claim, never applied to its copy here', () => {
    const b = new Battlespace();
    const shooter = jet(b, 'f16c', 0);
    const claims: DetonationClaim[] = [];
    b.claims = { detonation: (c) => claims.push(c), gunHit: () => undefined };
    const ac = new Aircraft(loadAircraftData('f16c'));
    const tr = trimLevel(ac, { alt: 3000, V: 220, north: 2500, east: 0, heading: Math.PI });
    ac.spawn({ pos: [2500, 0, -3000], V: 220, heading: Math.PI, alpha: tr.alpha, power: tr.power, u: tr.u });
    const pose = ac.body.snapshot();
    const remote = b.add(ac, 1, 'remote', null, { id: idBaseFor(1) + 1, driver: { place: (e, dt) => {
      pose.pos.x -= 220 * dt; e.ac.body.place(pose, dt); e.ac.observe(dt); e.ac.readState(e.curr); return false;
    } } });
    const version = remote.ac.damage.version;
    b.updateSensors(); shooter.sensors.lock = remote;
    const m = b.launch(shooter, remote, catalog.aim9x as MissileData, shooter.ac.stores.stations.find((s) => s.weapon?.id === 'aim9x')!);
    for (let i = 0; i < 10 / DT && !m.dead; i++) b.step(DT);
    expect(m.dead).toBe(true);
    expect(claims.length).toBe(1);
    expect(claims[0].target).toBe(remote.id);
    expect(remote.ac.damage.version).toBe(version);
    expect(b.events.some((e) => e.kind === 'hit' && e.target === remote.id)).toBe(false);
    expect(Vec3.from(claims[0].local).length()).toBeLessThan(20);
    const shot = b.shots.find((s) => s.missile === m.id)!;
    expect(shot).toMatchObject({ missileId: m.id, result: 'awaiting', awaitingConfirm: true, impacts: [] });
    for (let i = 0; i <= Battlespace.CONFIRM_TIMEOUT_S / DT; i++) b.step(DT);
    expect(shot).toMatchObject({ result: 'unconfirmed', awaitingConfirm: false, impacts: [] });
    const report = { kind: 'hit' as const, source: shooter.id, target: remote.id, missile: m.id, weapon: m.data.id, pos: claims[0].pos, modules: ['cockpit'], strength: 1 };
    b.injectEvent({ ...report, missile: m.id + 1 });
    b.injectEvent({ ...report, target: shooter.id });
    expect(shot.result).toBe('unconfirmed');
    b.injectEvent(report); b.injectEvent(report);
    expect(shot).toMatchObject({ result: 'hit', awaitingConfirm: false, impacts: [remote.id] });
  });
  it('ids never collide between machines', async () => {
    const { loop, a, b } = await pair();
    const p = (x: Player) => x;
    for (const x of [a, b]) x.jet!.gun.trigger = true;
    frames(loop, [p(a), p(b)], 0.5);
    for (const x of [a, b]) x.jet!.countermeasures.release(x.battle, 'mixed');
    frames(loop, [a, b], 0.5);
    const local = (x: Player) => new Set([...x.battle.aircraft.filter((e) => !e.driver).map((e) => e.id), ...x.battle.decoys.filter((d) => !d.owner.driver).map((d) => d.id)]);
    const la = local(a), lb = local(b);
    for (const id of la) expect(lb.has(id)).toBe(false);
    for (const id of la) expect(ownerOfId(id)).toBe(a.session.slot);
    for (const id of lb) expect(ownerOfId(id)).toBe(b.session.slot);
    // cosmetic rounds: the other machine's tracers, never a hit
    expect(b.battle.shells.some((s) => s.cosmetic)).toBe(true);
  });
});
