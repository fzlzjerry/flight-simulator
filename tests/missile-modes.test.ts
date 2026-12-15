import { describe, expect, it } from 'vitest';
import { Battlespace } from '../src/sim/combat/Battlespace';
import { Vec3 } from '../src/sim/math/vec3';
import { lineOfSight } from '../src/sim/combat/Sensors';
import type { MissileData } from '../src/sim/data/weaponSchema';
import { seekerCandidates } from '../src/sim/combat/seeker';
import { missileProfile } from '../src/sim/combat/tuning';
import { catalog, DT, engagement, jet, prepare, run } from './helpers/combat';

const missile = (id: string) => catalog[id] as MissileData;

describe('explicit game launch modes', () => {
  it('restores the radar source after HOJ or datalink, including a detour through an IR weapon', () => {
    for (const mode of ['hoj', 'datalink'] as const) {
      const { b, shooter } = engagement('arh', 6000);
      expect(prepare(b, shooter)).toBe(true);
      expect(shooter.weapons.setLaunchMode(mode)).toBe(true);
      shooter.weapons.select('aim9x');
      expect(shooter.weapons.launchMode).toBe('normal');
      shooter.weapons.select('aim120c');
      expect(shooter.sensors.source).toBe('radar');
      expect(shooter.weapons.candidate(b).ready).toBe(true);
    }
  });
  it('weapon cycling restores normal radar cueing while IR selection preserves IRST and helmet settings', () => {
    const { b, shooter } = engagement('arh', 6000);
    expect(prepare(b, shooter)).toBe(true);
    shooter.sensors.source = 'irst'; shooter.sensors.hmdOn = true; shooter.sensors.lookDirection.set(0.8, 0.6, 0);
    shooter.weapons.select('aim9x');
    expect(shooter.sensors.source).toBe('irst'); expect(shooter.sensors.hmdOn).toBe(true);
    expect(shooter.sensors.lookDirection.toArray()).toEqual([0.8, 0.6, 0]);
    shooter.weapons.cycle();
    expect(shooter.weapons.station?.weapon?.id).toBe('aim120c'); expect(shooter.sensors.source).toBe('radar');
    shooter.weapons.setLaunchMode('hoj'); shooter.weapons.cycle(); shooter.weapons.cycle();
    expect(shooter.weapons.launchMode).toBe('normal'); expect(shooter.sensors.source).toBe('radar');
    expect(shooter.weapons.candidate(b).ready).toBe(true);
  });
  it('selecting a different radar weapon leaves the emitter source without discarding valid STT support', () => {
    const b = new Battlespace(), shooter = jet(b, 'su27', 0), target = jet(b, 'f16c', 1, 8000);
    shooter.ac.loadStores({ outerL: 'r77', innerL: 'r27er', tipL: 'r73' }, catalog);
    b.updateSensors(); shooter.sensors.lock = target; b.updateSensors();
    expect(shooter.sensors.guidanceSupport(target.id)?.kind).toBe('stt');
    shooter.weapons.select('r77'); shooter.weapons.setLaunchMode('hoj');
    expect(shooter.sensors.source).toBe('emitter');
    shooter.weapons.select('r27er');
    expect(shooter.weapons.launchMode).toBe('normal'); expect(shooter.sensors.source).toBe('radar');
    expect(shooter.weapons.candidate(b)).toMatchObject({ ready: true, support: 'stt' });
  });
  it('requires an explicit second press for target-free boresight fire and never silently changes mode', () => {
    const b = new Battlespace(), owner = jet(b, 'f16c', 0);
    owner.weapons.select('aim120c');
    expect(owner.weapons.setLaunchMode('boresight')).toBe(true);
    const count = owner.weapons.count;
    expect(owner.weapons.request(b)).toBe(false);
    run(b, 1);
    expect(owner.weapons.solution(b).ready).toBe(true);
    expect(b.missiles).toHaveLength(0);
    expect(owner.weapons.request(b)).toBe(true); b.step(DT);
    expect(b.missiles).toHaveLength(1); expect(owner.weapons.count).toBe(count - 1);
    expect(b.missiles[0].designatedId).toBeNull(); expect(b.missiles[0].target).toBeNull();
    expect(b.missiles[0].snapshot().targetEstimate).toBeNull();
    run(b, 0.5); expect(b.missiles[0].guidance).toBe('search');
    expect(owner.weapons.launchMode).toBe('boresight');
  });
  it('keeps a failed conventional request conventional, with inventory unchanged', () => {
    const b = new Battlespace(), owner = jet(b, 'f16c', 0);
    owner.weapons.select('aim120c'); owner.weapons.toggleSeeker(); run(b, 1);
    const count = owner.weapons.count;
    expect(owner.weapons.request(b)).toBe(false);
    expect(owner.weapons.launchMode).toBe('normal'); expect(owner.weapons.count).toBe(count);
    expect(b.missiles).toHaveLength(0);
    owner.weapons.cycleLaunchMode(); expect(owner.weapons.launchMode).toBe('boresight');
    expect(owner.weapons.seekerOn).toBe(false);
  });
  it('prepares internal IR LOAL behind closed doors, then opens and ejects on the explicit release', () => {
    const b = new Battlespace(), owner = jet(b, 'f22a', 0);
    owner.ac.stores.upgrades.hmd = true;
    owner.weapons.select('aim9x'); owner.sensors.hmdOn = true; owner.sensors.lookDirection.set(1, 0, 0);
    expect(owner.weapons.setLaunchMode('loal')).toBe(true);
    owner.weapons.request(b); run(b, 1.5);
    const station = owner.weapons.station!, bay = owner.ac.stores.bays.find((x) => x.id === station.bay)!;
    expect(bay.open).toBe(0); expect(owner.weapons.solution(b).ready).toBe(true);
    expect(owner.weapons.request(b)).toBe(true);
    expect(bay.want).toBe(1); expect(b.missiles).toHaveLength(0);
    for (let i = 0; i < 3 / DT && !b.missiles.length; i++) b.step(DT);
    expect(b.missiles).toHaveLength(1);
    expect(b.missiles[0].launchMode).toBe('loal'); expect(b.missiles[0].motorOn).toBe(false);
    expect(b.missiles[0].playerStatus().tracking).toBe('unknown');
  });
  it('does not offer LOAL to external IR stations or unsupported modes to SARH', () => {
    const { shooter } = engagement('ir');
    expect(shooter.weapons.launchModes).toEqual(['normal']);
    expect(shooter.weapons.setLaunchMode('loal')).toBe(false);
    shooter.weapons.select('r27er');
    expect(shooter.weapons.launchModes).toEqual(['normal']);
    expect(shooter.weapons.setLaunchMode('boresight')).toBe(false);
  });
  it('launches from a teammate observation with the own radar silent and keeps its designation after donor loss', () => {
    const b = new Battlespace(), owner = jet(b, 'f16c', 0), mate = jet(b, 'f16c', 0, 0, 2000), target = jet(b, 'su27', 1, 30000, 0, 0);
    owner.sensors.setRadar(false); run(b, 5);
    owner.sensors.source = 'datalink'; owner.sensors.selectedId = target.id;
    owner.weapons.select('aim120c'); expect(owner.weapons.setLaunchMode('datalink')).toBe(true);
    expect(prepare(b, owner)).toBe(true);
    expect(owner.weapons.solution(b)).toMatchObject({ source: 'datalink', support: 'datalink', designatedId: target.id });
    expect(owner.weapons.request(b)).toBe(true); run(b, 0.15);
    const m = b.missiles[0]; expect(m.guidance).toBe('midcourse'); expect(m.designatedId).toBe(target.id);
    b.remove(mate); run(b, 7);
    expect(owner.weapons.launchMode).toBe('datalink'); expect(m.designatedId).toBe(target.id);
    expect(m.transitions.some((t) => t.to === 'memory')).toBe(true);
  });
  it('uses a bearing-only jammer cue without displaying a range or impact timer', () => {
    const b = new Battlespace(), owner = jet(b, 'f16c', 0), emitter = jet(b, 'su57', 1, 18000, 0, 0);
    owner.sensors.setRadar(false); emitter.defense.jammerRequested = true; run(b, 0.6);
    owner.sensors.source = 'emitter'; owner.sensors.selectedId = emitter.id;
    owner.weapons.select('aim120c'); expect(owner.weapons.setLaunchMode('hoj')).toBe(true);
    expect(prepare(b, owner)).toBe(true);
    expect(owner.weapons.solution(b)).toMatchObject({ source: 'emitter', range: 0, rMax: 0, warning: 'BEARING ONLY' });
    expect(owner.weapons.request(b)).toBe(true); run(b, 0.2);
    const m = b.missiles[0]; expect(m.guidance).toBe('hoj'); expect(m.target).toBeNull();
    expect(m.snapshot().targetEstimate).toBeNull(); expect(m.playerStatus().timeToImpact).toBeNull();
    emitter.defense.jammerRequested = false; run(b, 0.2);
    expect(m.guidance).toBe('memory'); expect(m.target).toBeNull();
  });
});

describe('onboard capture is independent of a launch designation', () => {
  it('SARH candidates require the illuminator footprint as well as the onboard view, without team filtering', () => {
    const b = new Battlespace(), owner = jet(b, 'su27', 0), outside = jet(b, 'f16c', 1, 10000, 1000), insideFriend = jet(b, 'f16c', 0, 10000, 500);
    const data = missile('r27er'), p = missileProfile(data), from = new Vec3(8000, 0, -3000), nose = new Vec3(1, 0, 0);
    const illumination = { origin: owner.curr.pos, direction: new Vec3(1, 0, 0), halfAngle_deg: 4 };
    const outsideView = Vec3.sub(outside.curr.pos, from).normalize();
    expect(seekerCandidates(data, p, owner, [outside], from, nose, outsideView, illumination)).toHaveLength(0);
    const insideView = Vec3.sub(insideFriend.curr.pos, from).normalize();
    expect(seekerCandidates(data, p, owner, [insideFriend], from, nose, insideView, illumination).map((c) => c.aircraft)).toEqual([insideFriend]);
    expect(seekerCandidates(data, p, owner, [insideFriend], from, nose, insideView, null)).toHaveLength(0);
    owner.ac.world.terrain.heightAt = (x: number) => x > 4500 && x < 5500 ? 5000 : 0;
    owner.ac.world.terrain.maxHeight = 5000;
    expect(lineOfSight(owner.ac, from, insideFriend.curr.pos)).toBe(true);
    expect(seekerCandidates(data, p, owner, [insideFriend], from, nose, insideView, illumination)).toHaveLength(0);
  });
  it('may capture a visible friendly without granting the seeker team knowledge', () => {
    const b = new Battlespace(), owner = jet(b, 'f16c', 0), intended = jet(b, 'f16c', 1, 3000, 1800), crossing = jet(b, 'su27', 0, 3000);
    owner.sensors.setRadar(false);
    const m = b.launch(owner, intended, missile('aim120c'), owner.weapons.station!, {
      mode: 'normal', designatedId: intended.id, cuePosition: new Vec3(3000, 0, -3000), cueVelocity: new Vec3(), cueDirection: new Vec3(1, 0, 0),
    });
    for (let i = 0; i < 0.35 / DT; i++) m.step(DT, b);
    expect(m.target).toBe(crossing); expect(m.designatedId).toBe(intended.id);
    expect(m.metrics.targetChanges).toBe(1);
    expect(m.playerStatus().targetId).toBe(intended.id);
    expect(m.transitions.some((t) => t.reason === 'capture-changed')).toBe(true);
  });
  it('drops a captured decoy hidden behind terrain instead of observing through it', () => {
    const { b, shooter, target, weapon } = engagement('ir', 2500, 0);
    const m = b.launch(shooter, target, weapon, shooter.weapons.station!), d = b.addDecoy(target, 'flare', 1);
    m.decoy = d;
    const wall = (m.pos.x + d.pos.x) / 2;
    shooter.ac.world.terrain.heightAt = (x: number) => Math.abs(x - wall) < 300 ? 5000 : 0;
    shooter.ac.world.terrain.maxHeight = 5000;
    expect(lineOfSight(shooter.ac, m.pos, d.pos)).toBe(false);
    for (let i = 0; i < 0.15 / DT; i++) m.step(DT, b);
    expect(m.decoy).toBeNull(); expect(m.guidance).not.toBe('decoy');
  });
  it('keeps IR and one-way ARH onboard states private while two-way ARH reports live telemetry and suppresses non-closing TTI', () => {
    const ir = engagement('ir', 2500, 0);
    const silent = ir.b.launch(ir.shooter, ir.target, ir.weapon, ir.shooter.weapons.station!);
    silent.guidance = 'lost';
    expect(silent.playerStatus()).toMatchObject({ status: 'AWAY', positionKnown: false, tracking: 'unknown', timeToImpact: null, timeToActive: null });
    // One-way datalink (AIM-120C): never leaks onboard seeker state after pitbull
    const oneWay = engagement('arh', 3000, 0);
    expect(prepare(oneWay.b, oneWay.shooter)).toBe(true); oneWay.shooter.weapons.request(oneWay.b); run(oneWay.b, 0.3);
    const m1 = oneWay.b.missiles[0]; expect(m1.guidance).toBe('active');
    m1.vel.set(100, 0, 0); m1.targetVel.set(900, 0, 0); m1.targetPos.copy(m1.pos).add(new Vec3(1000, 0, 0));
    expect(m1.playerStatus().timeToImpact).toBeNull();
    m1.guidance = 'lost'; expect(m1.active).toBe(true);
    expect(m1.playerStatus()).toMatchObject({ status: 'ACTIVE (EST)', positionKnown: true, tracking: 'unknown', estimated: true, timeToImpact: null });
    // Two-way datalink (AIM-120D): reports live onboard seeker track/lost status
    const b2 = new Battlespace(), shooter2 = jet(b2, 'f22a', 0), tgt2 = jet(b2, 'f16c', 1, 3000, 0, 0);
    b2.updateSensors(); shooter2.sensors.lock = tgt2;
    const m2 = b2.launch(shooter2, tgt2, missile('aim120d'), shooter2.ac.stores.stations.find((s) => s.weapon?.id === 'aim120d')!);
    m2.active = true; m2.guidance = 'lost';
    expect(m2.playerStatus()).toMatchObject({ status: 'ACTIVE LOST', positionKnown: true, tracking: 'lost', timeToImpact: null });
  });
});
