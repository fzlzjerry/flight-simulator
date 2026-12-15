import { describe, expect, it } from 'vitest';
import { Battlespace } from '../src/sim/combat/Battlespace';
import { radarRange } from '../src/sim/combat/Sensors';
import { BattleScenario, seededRandom } from '../src/sim/combat/Scenario';
import { Vec3 } from '../src/sim/math/vec3';
import { Quat } from '../src/sim/math/quat';
import { DEG } from '../src/sim/units';
import { AiPilot } from '../src/control/AiPilot';
import { AimState } from '../src/control/AimState';
import { pilotLook } from '../src/control/LookCue';
import { COMBAT } from '../src/sim/combat/tuning';
import { Shell } from '../src/sim/combat/Guns';
import { irToward } from '../src/sim/combat/signature';
import { neutralCommand } from '../src/sim/control';
import { catalog, DT, jet, prepare, run } from './helpers/combat';

const scan = (b: Battlespace, seconds = 2) => { for (let i = 0; i < seconds * 10; i++) b.updateSensors(); };

describe('observed radar tracks and support', () => {
  it('a lock request before the first sweep performs a stable nose acquisition', () => {
    const b = new Battlespace(), own = jet(b, 'f16c', 0), target = jet(b, 'su27', 1, 20000);
    own.sensors.requestLock(); b.updateSensors(); expect(own.sensors.lock).toBeNull();
    scan(b, 0.3); expect(own.sensors.lock?.id).toBe(target.id);
    own.sensors.requestLock(); scan(b, 1); expect(own.sensors.lock).toBeNull();
  });
  it('waits for the beam, coasts from the last observation and expires without following a hidden target', () => {
    const b = new Battlespace(), own = jet(b, 'f16c', 0), target = jet(b, 'su27', 1, 25000, 0, Math.PI);
    b.updateSensors(); expect(own.sensors.track(target.id)).toBeUndefined();
    scan(b); const track = own.sensors.track(target.id)!; expect(track.radar).toBe(true);
    const observed = track.position.clone();
    target.ac.spawn({ pos: [-50000, 0, -3000], V: 220, heading: 0 }); target.resync();
    scan(b, 0.5); expect(track.state).toBe('coasting'); expect(track.position.toArray()).toEqual(observed.toArray());
    scan(b, 3.5); expect(own.sensors.track(target.id)).toBeUndefined();
  });
  it('keeps STT weapon support beyond the search hold range', () => {
    const b = new Battlespace(), own = jet(b, 'f16c', 0), target = jet(b, 'su27', 1, 20000, 0, Math.PI);
    scan(b); own.sensors.lock = target;
    const range = radarRange(own.ac, target, own.curr.pos);
    target.ac.spawn({ pos: [range * 1.2, 0, -3000], V: 220, heading: Math.PI }); target.resync();
    b.updateSensors();
    expect(own.sensors.lock?.id).toBe(target.id);
    expect(own.sensors.guidanceSupport(target.id)?.kind).toBe('stt');
    expect(own.weapons.candidate(b).ready).toBe(true);
  });
  it('SRC and PD have different game clutter behavior', () => {
    const b = new Battlespace(), own = jet(b, 'f16c', 0, 0, 0, 0, 8000), target = jet(b, 'su27', 1, 30000, 0, Math.PI / 2, 3000);
    own.sensors.mode = 'pd'; scan(b); expect(own.sensors.track(target.id)?.radar ?? false).toBe(false);
    own.sensors.mode = 'src'; scan(b, 6); expect(own.sensors.track(target.id)?.radar).toBe(true);
  });
  it('TWS launches at two targets without STT, retains the first missile and enforces channel capacity', () => {
    const b = new Battlespace(), own = jet(b, 'f16c', 0);
    const targets = [0, 1500, -1500].map((east) => jet(b, 'su27', 1, 30000, east, Math.PI));
    own.sensors.mode = 'tws'; scan(b);
    for (const target of targets.slice(0, 2)) {
      own.sensors.selectedId = target.id; expect(prepare(b, own)).toBe(true);
      expect(own.sensors.lock).toBeNull(); expect(own.weapons.request(b)).toBe(true); run(b, 0.05);
    }
    expect(b.missiles.map((m) => m.designatedId)).toEqual(targets.slice(0, 2).map((t) => t.id));
    expect(b.missiles.every((m) => m.guidance === 'midcourse')).toBe(true);
    own.sensors.selectedId = targets[2].id;
    expect(own.weapons.candidate(b).reason).toBe('DATALINK CHANNELS FULL');
    own.sensors.setRadar(false); run(b, 0.1);
    expect(b.missiles.every((m) => m.guidance === 'memory')).toBe(true);
    run(b, 3.5); expect(b.missiles.every((m) => m.linkReleased)).toBe(true);
    own.sensors.setRadar(true); scan(b); own.sensors.selectedId = targets[2].id;
    expect(own.weapons.candidate(b).ready).toBe(true);
    run(b, 0.1); expect(b.missiles.every((m) => m.guidance !== 'midcourse')).toBe(true);
  });
  it('a TWS designation is not SARH illumination; acquisition takes time and STT stops other scans', () => {
    const b = new Battlespace(), own = jet(b, 'su27', 0), first = jet(b, 'f16c', 1, 14000), second = jet(b, 'f16c', 1, 18000, 2000);
    own.weapons.select('r27er'); own.sensors.mode = 'tws'; scan(b);
    own.sensors.selectedId = first.id;
    expect(own.weapons.candidate(b).reason).toBe('STT ILLUMINATION REQUIRED');
    own.sensors.requestLock(); b.updateSensors(); expect(own.sensors.lock).toBeNull();
    scan(b, 0.3); expect(own.sensors.lock?.id).toBe(first.id);
    scan(b, 4); expect(own.sensors.track(second.id)?.radar ?? false).toBe(false);
    expect(own.weapons.candidate(b).ready).toBe(true);
  });
  it('IRST remains passive and cannot replace radar support', () => {
    const b = new Battlespace(), own = jet(b, 'su27', 0), target = jet(b, 'f16c', 1, 8000);
    own.sensors.setRadar(false); own.sensors.source = 'irst'; b.updateSensors(); own.sensors.selectedId = target.id; own.sensors.requestLock();
    expect(own.sensors.irstLockId).toBe(target.id); expect(target.sensors.rwr).toHaveLength(0);
    own.weapons.select('r27er'); expect(own.weapons.candidate(b).ready).toBe(false);
  });
});

describe('helmet cue and off-axis missiles', () => {
  it('free look changes the sight in both views without changing the flight aim', () => {
    const aim = new AimState(); aim.reset(0, 0); const original = aim.direction(); aim.freeLook = true; aim.applyMouse(300, -100, 0.002, false);
    expect(aim.direction().toArray()).toEqual(original.toArray());
    for (const view of ['chase', 'cockpit']) expect(pilotLook(new Quat(), aim, view, true).y).toBeGreaterThan(0.5);
    expect(pilotLook(new Quat(), aim, 'flyby', true).toArray()).toEqual([1, 0, 0]);
  });
  it('acquires and hits an off-axis IR target with radar off through the normal release path', () => {
    const b = new Battlespace(), own = jet(b, 'f16c', 0), target = jet(b, 'f16c', 1, 2200 * Math.cos(50 * DEG), 2200 * Math.sin(50 * DEG));
    own.weapons.select('aim9x'); own.sensors.setRadar(false);
    expect(own.weapons.candidate(b).ready).toBe(false);
    own.sensors.hmdOn = true; own.sensors.lookDirection.copy(target.curr.pos).sub(own.curr.pos).normalize();
    expect(prepare(b, own)).toBe(true); expect(own.weapons.currentSolution.offAxis).toBeGreaterThan(30);
    expect(own.weapons.request(b)).toBe(true); run(b, 12);
    expect(b.events.some((e) => e.kind === 'hit' && e.target === target.id)).toBe(true);
  });
  it('the searching IR seeker follows the helmet line and stops at its limit', () => {
    const b = new Battlespace(), own = jet(b, 'f16c', 0);
    own.weapons.select('aim9x'); own.sensors.setRadar(false); own.sensors.hmdOn = true;
    const look = (deg: number) => own.curr.quat.rotate(new Vec3(Math.cos(deg * DEG), Math.sin(deg * DEG), 0), own.sensors.lookDirection);
    look(40); own.weapons.toggleSeeker(); run(b, 0.2);
    const early = Math.acos(own.weapons.seekerDirection.x) / DEG;
    expect(early).toBeGreaterThan(5); expect(early).toBeLessThan(35);
    for (let i = 0; i < 6; i++) { look(40); run(b, 0.25); }
    expect(own.weapons.seekerDirection.y).toBeGreaterThan(Math.sin(37 * DEG));
    for (let i = 0; i < 8; i++) { look(120); run(b, 0.25); }
    // AIM-9X gimbal 90° > F-16 helmet 85°: the helmet's limit holds it
    expect(Math.acos(own.weapons.seekerDirection.x) / DEG).toBeCloseTo(85, 0);
    own.sensors.hmdOn = false; run(b, 2);
    expect(own.weapons.seekerDirection.x).toBeGreaterThan(Math.cos(1 * DEG));
  });
  it('acquires only once the seeker has actually slewed onto the helmet line', () => {
    const b = new Battlespace(), own = jet(b, 'f16c', 0), target = jet(b, 'f16c', 1, 2200 * Math.cos(60 * DEG), 2200 * Math.sin(60 * DEG));
    own.weapons.select('aim9x'); own.sensors.setRadar(false); own.sensors.hmdOn = true;
    own.weapons.toggleSeeker(); run(b, 1.15);
    expect(own.weapons.warmup).toBe(1);
    // looking at the target only now: the seeker still points ahead, and needs about a second to get there
    own.sensors.lookDirection.copy(target.curr.pos).sub(own.curr.pos).normalize(); run(b, 0.1);
    expect(own.weapons.acquired).toBeNull();
    for (let i = 0; i < 30 && own.weapons.seekerState !== 'locked'; i++) { own.sensors.lookDirection.copy(target.curr.pos).sub(own.curr.pos).normalize(); run(b, 0.1); }
    expect(own.weapons.seekerState).toBe('locked'); expect(own.weapons.acquired?.id).toBe(target.id);
    // the lock holds when the pilot looks ahead again
    own.curr.quat.rotate(new Vec3(1, 0, 0), own.sensors.lookDirection); run(b, 0.5);
    expect(own.weapons.solution(b).ready).toBe(true);
  });
  it('with the helmet sight on, T still locks a contact picked with [ / ]', () => {
    const b = new Battlespace(), own = jet(b, 'f16c', 0), target = jet(b, 'su27', 1, 20000, 4000);
    scan(b); own.sensors.hmdOn = true; own.curr.quat.rotate(new Vec3(0, 1, 0), own.sensors.lookDirection);
    own.sensors.selectedId = target.id; own.sensors.requestLock(); scan(b, 0.5);
    expect(own.sensors.mode).toBe('pd'); expect(own.sensors.lock?.id).toBe(target.id);
  });
  it('respects the individual seeker limit and waits for an internal IR bay', () => {
    const b = new Battlespace(), own = jet(b, 'su27', 0), target = jet(b, 'f16c', 1, 1800 * Math.cos(75 * DEG), 1800 * Math.sin(75 * DEG));
    own.sensors.setRadar(false); own.sensors.hmdOn = true; own.sensors.lookDirection.copy(target.curr.pos).sub(own.curr.pos).normalize(); own.weapons.select('r73');
    expect(prepare(b, own, 2)).toBe(false);
    const c = new Battlespace(), stealth = jet(c, 'j20', 0); jet(c, 'f16c', 1, 2000);
    stealth.weapons.select('pl10'); stealth.sensors.setRadar(false); stealth.weapons.toggleSeeker();
    const station = stealth.weapons.station!, bay = stealth.ac.stores.bays.find((b) => b.id === station.bay)!;
    expect(bay.want).toBe(1); expect(stealth.weapons.candidate(c).reason).toBe('OPEN BAY FOR IR ACQUISITION');
    stealth.weapons.toggleSeeker(); run(c, 1); expect(station.weapon?.id).toBe('pl10'); expect(bay.want).toBe(0);
  });
});

describe('engine signature', () => {
  it('an exact military throttle never lights the afterburner (IR, plume, sound)', () => {
    // the power level overshoots 50 on its way up and decays back from above: it read as afterburner at MIL
    const b = new Battlespace(), own = jet(b, 'f16c', 0);
    const mil = { ...neutralCommand(), throttle: own.ac.data.propulsion.throttle.abDetent };
    own.controller = { command: () => mil };
    run(b, 6);
    expect(own.ac.engines.every((e) => e.abFraction === 0)).toBe(true);
    expect(irToward(own.ac, new Vec3(-1, 0, 0))).toBeLessThan(1.5);
  });
});

describe('gun sight', () => {
  // a shell fired exactly along the lead cue, against a target held on a level 6 g circle (or straight)
  const miss = (shooterId: string, gLoad: number, range: number) => {
    const b = new Battlespace(), shooter = jet(b, shooterId, 0), target = jet(b, 'f16c', 1, range);
    // This fixture isolates the shell/lead geometry; sensor uncertainty has its own regression scenarios.
    if (shooter.ac.data.avionics) shooter.ac.data.avionics.observation = { ...shooter.ac.data.avionics.observation, noiseScale: 0 };
    const V = 220, R = gLoad ? V * V / (gLoad * 9.81) : 0;
    let th = 0;
    const place = () => {
      th += (gLoad ? V / R : 0) * DT;
      const pos: [number, number, number] = gLoad ? [range + R * Math.sin(th), R * (1 - Math.cos(th)), -3000] : [target.curr.pos.x, 0, -3000];
      target.ac.spawn({ pos, V, heading: th }); target.resync();
    };
    b.updateSensors(); shooter.sensors.lock = target;
    for (let i = 0; i < 2 / DT; i++) {
      b.step(DT); place();
      const d = new Vec3(Math.cos(th), Math.sin(th), 0);
      shooter.ac.spawn({ pos: target.curr.pos.clone().addScaled(d, -range).toArray() as [number, number, number], V, heading: th }); shooter.resync();
    }
    b.step(DT); place();
    expect(shooter.gun.leadValid).toBe(true);
    const q0 = shooter.curr.quat.clone(), world = q0.rotate(shooter.curr.vel);
    Quat.fromTo(new Vec3(1, 0, 0), shooter.gun.leadDirection, shooter.curr.quat); shooter.curr.vel.copy(shooter.curr.quat.rotateInverse(world));
    const shell = new Shell().reset(9999, shooter, { ...shooter.ac.stores.gun!.data!, dispersion_mrad: 0 }, 1);
    shooter.curr.quat.copy(q0); shooter.curr.vel.copy(q0.rotateInverse(world));
    shell.owner = target; // no part-box stop: measure the pass itself (a shell never hits its owner)
    let closest = Infinity;
    for (let i = 0; i < 2 / DT; i++) {
      b.step(DT); place(); shell.step(DT, b);
      const seg = Vec3.sub(shell.pos, shell.prevPos), rel = Vec3.sub(target.curr.pos, shell.prevPos);
      const u = Math.max(0, Math.min(1, rel.dot(seg) / Math.max(seg.lengthSq(), 1e-9)));
      closest = Math.min(closest, Vec3.sub(rel, seg.scale(u)).length());
    }
    return closest;
  };
  it('leads from the muzzle, with shell drag and the target\'s turn, so an exact aim passes through the target', () => {
    // the Su-27's cannon sits in the right wing root: aimed from the CG, the stream passed beside the narrow fuselage
    expect(miss('su27', 0, 600)).toBeLessThan(0.5);
    // a straight-line lead missed a 6 g turn by ~16 m at 600 m
    expect(miss('f16c', 6, 600)).toBeLessThan(1.5);
  });
});

describe('defensive equipment', () => {
  it('respects separate inventories and stops an exhausted periodic program', () => {
    const b = new Battlespace(), own = jet(b, 'f16c', 0), cm = own.countermeasures;
    const chaff = cm.chaff, flares0 = cm.flares; cm.mode = 'flare'; cm.trigger(b); expect(cm.chaff).toBe(chaff); expect(cm.flares).toBe(flares0 - 2);
    run(b, 0.5); cm.program = 'burst'; cm.trigger(b); run(b, 1); expect(cm.flares).toBe(flares0 - 8);
    cm.program = 'periodic'; cm.flares = 0; cm.trigger(b); run(b, 0.1); expect(cm.periodic).toBe(false);
  });
  it('MAWS detects a rear IR approach; an unequipped jet does not receive that warning', () => {
    for (const id of ['f16c', 'f35a']) {
      const b = new Battlespace(), shooter = jet(b, 'f16c', 1), receiver = jet(b, id, 0, 2200);
      shooter.weapons.select('aim9x'); expect(prepare(b, shooter)).toBe(true); shooter.weapons.request(b); run(b, 0.7);
      expect(b.incoming(receiver)).toHaveLength(0);
      expect(receiver.defense.threats.some((t) => t.source === 'maws')).toBe(id === 'f35a');
    }
  });
  it('ECM degrades distant radar acquisition, burns through nearby and cools after its duty limit', () => {
    const b = new Battlespace(), own = jet(b, 'f35a', 0); own.defense.toggleJammer();
    expect(own.defense.radarFactor(25000)).toBeLessThan(0.5); expect(own.defense.radarFactor(2000)).toBe(1);
    for (let i = 0; i < 202; i++) own.defense.step(0.1, b);
    expect(own.defense.cooling).toBe(true); expect(own.defense.jammerActive).toBe(false);
    own.defense.jammerRequested = false;
    for (let i = 0; i < 130; i++) own.defense.step(0.1, b);
    expect(own.defense.heat).toBe(0); expect(own.defense.cooling).toBe(false);
  });
  it('towed decoys require an installed kit, take time to deploy and have finite replacements', () => {
    const b = new Battlespace(), own = jet(b, 'f16c', 0);
    expect(own.defense.toggleTowed(b)).toBe(false);
    own.ac.loadStores(undefined, catalog, { hmd: false, towed: true });
    expect(own.defense.toggleTowed(b)).toBe(true); expect(own.defense.towed?.signal).toBe(0);
    run(b, 2.2); expect(own.defense.towed?.signal).toBeGreaterThan(0); expect(Vec3.sub(own.curr.pos, own.defense.towed!.pos).length()).toBeGreaterThan(70);
    own.defense.toggleTowed(b); expect(own.defense.towedRemaining).toBe(1);
    own.defense.toggleTowed(b); expect(own.defense.towedRemaining).toBe(0); own.defense.toggleTowed(b);
    expect(own.defense.toggleTowed(b)).toBe(false);
  });
  it('automatic dispensing defaults off and cannot react to an unobserved missile', () => {
    const b = new Battlespace(), own = jet(b, 'f16c', 0), initial = own.countermeasures.flares;
    expect(own.defense.automatic).toBe('off'); own.defense.automatic = 'auto'; run(b, 1);
    expect(own.countermeasures.flares).toBe(initial);
  });
});

describe('gun, loadout and scenario integration', () => {
  it('fires actual rounds, damages moving parts and stops on release with no shot backlog', () => {
    // The trimmed shooter's boresight is above its level flight path: place the target in the gun cone.
    const b = new Battlespace(), own = jet(b, 'f16c', 0), target = jet(b, 'su27', 1, 600, 0, 0, 3011);
    const ammo = own.ac.stores.gun!.rounds, mass = own.ac.massModel.mass;
    own.gun.trigger = true; run(b, 1.5); own.gun.stop();
    expect(own.ac.stores.gun!.rounds).toBeLessThan(ammo); expect(own.ac.massModel.mass).toBeLessThan(mass);
    const remaining = own.ac.stores.gun!.rounds; run(b, 2);
    expect(own.ac.stores.gun!.rounds).toBe(remaining); expect(target.ac.damage.hasDamage).toBe(true);
    expect(b.events.some((e) => e.kind === 'hit' && e.weaponKind === 'gun')).toBe(true);
    run(b, COMBAT.guns.life_s); expect(b.shells).toHaveLength(0);
  });
  it('invalid loadouts are atomic and compatible ECM pods contribute mass and drag', () => {
    const b = new Battlespace(), own = jet(b, 'f16c', 0), before = own.ac.stores.stations.map((s) => s.store?.id);
    expect(() => own.ac.loadStores({ tipL: 'aim9x', missing: 'aim120c' }, catalog)).toThrow();
    expect(own.ac.stores.stations.map((s) => s.store?.id)).toEqual(before);
    own.ac.loadStores({ midL: 'ecm-pod', tipR: 'aim9x' }, catalog);
    expect(own.defense.jammerAvailable).toBe(true); expect(own.ac.stores.drag.length).toBe(2);
    expect(own.ac.stores.masses.find((m) => m.id === 'midL')?.mass).toBe(120);
  });
  it('combat AI does not chase hidden entities', () => {
    const b = new Battlespace(), own = jet(b, 'f16c', 0); jet(b, 'f16c', 1, -50000);
    own.sensors.setRadar(false); scan(b);
    const ai = new AiPilot({ behaviour: 'combat', home: [0, 0], altitude_m: 3000, speed_ms: 220 }); ai.command(own, b, DT);
    expect(ai.target).toBeNull(); expect(ai.combatState).toBe('search');
  });
  it('training progresses from actual STT time and reset clears all new state', () => {
    const b = new Battlespace(), own = jet(b, 'f16c', 0), target = jet(b, 'su27', 1, 10000);
    own.controller = null; b.scenario = new BattleScenario('radar-training', 42);
    own.sensors.lock = target; run(b, 3.5); expect(b.scenario.state).toBe('complete');
    const snapshot = b.snapshot(); expect(JSON.parse(JSON.stringify(snapshot))).toEqual(snapshot);
    b.clear(); expect(b.shells).toHaveLength(0); expect(b.scenario.id).toBe('free');
    const a = seededRandom(42), c = seededRandom(42); expect(Array.from({ length: 10 }, a)).toEqual(Array.from({ length: 10 }, c));
  });
});

describe('missile seeker under manoeuvre', () => {
  it('a radar-locked AIM-120 keeps its seeker lock through full-rate rolls with the target 20° off the nose', () => {
    // the head is held in space while the airframe rolls about it: held in the airframe, the roll swept it off the target
    // and the launch waited for a re-lock although the radar never let go
    const b = new Battlespace(), own = jet(b, 'f22a', 0, 0, 0, 0, 6000), target = jet(b, 'su27', 1, 14000 * Math.cos(20 * DEG), 14000 * Math.sin(20 * DEG), Math.PI, 6000);
    scan(b); own.sensors.lock = target;
    own.weapons.select('aim120c');
    expect(prepare(b, own)).toBe(true);
    const level = own.controller!.command(own, b, DT);
    own.controller = { command: () => ({ ...level, roll: 1 }) };
    let dropped = 0;
    for (let i = 0; i < 4 / DT; i++) { b.step(DT); if (own.weapons.seekerState !== 'locked') dropped += DT; }
    expect(Math.abs(own.ac.obs.p)).toBeGreaterThan(90 * DEG);
    expect(own.sensors.lock).toBe(target);
    expect(dropped).toBe(0);
    expect(own.weapons.currentSolution.ready).toBe(true);
  });
});
