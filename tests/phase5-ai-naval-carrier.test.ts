import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { AiPilot } from '../src/control/AiPilot';
import { Bfm, type BfmInput } from '../src/control/Bfm';
import { Aircraft } from '../src/sim/Aircraft';
import { Carrier, CarrierTerrain } from '../src/sim/Carrier';
import { defaultWorld, flatTerrain } from '../src/sim/World';
import { Battlespace } from '../src/sim/combat/Battlespace';
import { isRadar, isShip } from '../src/sim/combat/GroundCombat';
import { setupGroundMission } from '../src/sim/combat/GroundMission';
import { BattleScenario } from '../src/sim/combat/Scenario';
import type { BombData } from '../src/sim/data/weaponSchema';
import { Vec3 } from '../src/sim/math/vec3';
import { trimGround } from '../src/sim/trim';
import { catalog, jet } from './helpers/combat';
import { loadAircraftData } from './helpers/load';

describe('Phase 5 · Tactical AI upgrade (BVR, defense, BFM, A-G, Buddy Lase, AAR)', () => {
  it('fixes non-MAWS missile defense via RWR signal-strength range (drag → beam → break) and counter-SARH beaming', () => {
    const world = new Battlespace();
    const f16 = jet(world, 'f16c', 0, 0, 0, 0, 6000);
    const bandit = jet(world, 'su27', 1, 32000, 0, Math.PI, 6000);
    const pilot = new AiPilot({ behaviour: 'combat', home: [0, 0], altitude_m: 6000, speed_ms: 250, skill: 'ace' });
    f16.controller = pilot;
    pilot.reset(f16.ac.cmd.throttle);

    // Non-MAWS F-16C has estimatedTime = null on ThreatContact, but RWR gives estRange_m = 32 km
    f16.defense.threats.push({
      id: 77, source: 'rwr', sources: ['rwr'], kind: 'radar', state: 'fresh', lastSeen: 0,
      az: 0, el: 0, direction: new Vec3(1, 0, 0), range: NaN, closing: NaN, age: 3, estimatedTime: null,
    });
    f16.sensors.rwr.push({
      from: bandit, az: 0, locked: true, name: '27', level: 'track', age: 3,
      direction: new Vec3(1, 0, 0), lastSeen: 0, quality: 1, state: 'fresh', estRange_m: 32000,
    });
    world.time = 0.2;
    pilot.command(f16, world, 0.2);
    expect(pilot.combatState).toBe('defend');
    expect(pilot.evade.phase).toBe('drag');

    // Closer (~9 km) with SARH CW illumination from 45° right: switches to 'beam' oriented to the CW illuminator
    const cwDir = new Vec3(Math.SQRT1_2, Math.SQRT1_2, 0);
    f16.sensors.rwr[0].estRange_m = 9000;
    f16.sensors.rwr[0].level = 'illumination';
    f16.sensors.rwr[0].direction.copy(cwDir);
    f16.defense.threats[0].direction.set(1, 0, 0);
    world.time = 0.5;
    pilot.command(f16, world, 0.25);
    expect(pilot.evade.phase).toBe('beam');
    expect(pilot.evade.direction.dot(cwDir)).toBeGreaterThan(0.95);

    // Terminal (~1.4 km): transitions to max-G 'break'
    f16.sensors.rwr[0].estRange_m = 1400;
    f16.sensors.rwr[0].direction.set(1, 0, 0);
    world.time = 0.8;
    pilot.command(f16, world, 0.25);
    expect(pilot.evade.phase).toBe('break');
  });

  it('5th-gen stealth AI holds EMCON radar silence when AWACS/datalink cues a distant hostile and auto-jettisons empty drop tanks', () => {
    const world = new Battlespace();
    const f22 = jet(world, 'f22a', 0, 0, 0, 0, 10000);
    const bandit = jet(world, 'su27', 1, 55000, 0, Math.PI, 10000);
    const pilot = new AiPilot({ behaviour: 'combat', home: [0, 0], altitude_m: 10000, speed_ms: 280, skill: 'ace' });
    f22.controller = pilot;
    pilot.reset(f22.ac.cmd.throttle);

    // Friendly AWACS gives cooperative datalink track of bandit at 55 km (step past 10 s rotodome sweep)
    const awacs = world.addAwacs('e3', 0, -20000, 0, 10500, 0, f22.ac.world, 200, 40000, 'Overlord');
    world.knownHostiles.add(bandit.id);
    for (let i = 0; i < 120; i++) {
      world.time += 0.1;
      awacs.step(0.1);
      world.updateSensors();
      pilot.command(f22, world, 0.1);
    }
    expect(f22.sensors.cooperativeTracks.some((d) => d.targetId === bandit.id)).toBe(true);
    expect(pilot.emconSilent).toBe(true);
    expect(f22.sensors.radarOn).toBe(false);
    expect(pilot.target).toBe(bandit);
    expect(f22.weapons.launchMode).toBe('datalink');

    // Auto-jettison empty external drop tanks on F-16C when defending
    const f16 = jet(world, 'f16c', 0, 0, 2000, 0, 5000);
    f16.ac.loadStores('air-to-air · tanks', catalog);
    expect(f16.ac.stores.jettisonableExternalStores('tanks').length).toBeGreaterThan(0);
    // Empty external fuel tanks
    for (const tk of f16.ac.massModel.tanks) if (tk.external) tk.mass = 0;
    f16.ac.massModel.update();
    const f16Pilot = new AiPilot({ behaviour: 'combat', home: [0, 0], altitude_m: 5000, speed_ms: 250, skill: 'regular' });
    f16.controller = f16Pilot;
    f16Pilot.reset(f16.ac.cmd.throttle);
    f16.defense.threats.push({
      id: 91, source: 'rwr', sources: ['rwr'], kind: 'radar', state: 'fresh', lastSeen: world.time,
      az: 0, el: 0, direction: new Vec3(1, 0, 0), range: 10000, closing: 700, age: 3, estimatedTime: 14,
    });
    f16Pilot.command(f16, world, 0.25);
    expect(f16.ac.stores.jettisonableExternalStores('tanks').length).toBe(0);
  });

  it('flies high-order WVR BFM (Split-S, Rolling Scissors, TVC snap, and gunless missile standoff)', () => {
    const make = (t: number, target: BfmInput['target'], extra: Partial<BfmInput> = {}): BfmInput => ({
      time: t, position: new Vec3(0, 0, -4000), velocity: new Vec3(165, 0, 0), target, skill: 2, agl: 4000, ...extra,
    });
    const enemy = (n: number, e: number, d: number, hdg: number, spd: number) => ({
      id: 9, position: new Vec3(n, e, d), velocity: new Vec3(Math.cos(hdg) * spd, Math.sin(hdg) * spd, 0),
    });

    // High-altitude slow defensive ace → Split-S
    const split = new Bfm().update(make(0, enemy(-1500, 200, -4000, 0, 240), { agl: 4000 }))!;
    expect(split.phase).toBe('split-s');
    expect(split.aim.z).toBeGreaterThan(0.5);

    // Defensive overshoot with vertical separation → Rolling Scissors
    const sc = new Bfm();
    sc.update(make(0, enemy(-800, 150, -4000, 0, 250), { velocity: new Vec3(220, 0, 0) }));
    const rollSc = sc.update(make(1, enemy(220, -180, -4300, 0.3, 240), { velocity: new Vec3(240, 0, 0) }))!;
    expect(rollSc.phase).toBe('rolling-scissors');

    // Low-speed high-off-boresight TVC fighter → tvc-snap with alphaLimiterOff = true
    const snap = new Bfm().update(make(0, enemy(200, 700, -4000, Math.PI, 170), { hasTvc: true, velocity: new Vec3(145, 0, 0) }))!;
    expect(snap.phase).toBe('tvc-snap');
    expect(snap.alphaLimiterOff).toBe(true);

    // Gunless fighter (F-35B without pod / J-20A) holds missile standoff lag inside 900 m
    const gunless = new Bfm().update(make(0, enemy(750, 20, -4000, 0, 200), { hasGun: false, velocity: new Vec3(210, 0, 0) }))!;
    expect(gunless.phase).toBe('lag');
  });

  it('executes wingman Buddy Lase, SEAD HARM release, and autonomous AAR join on a friendly tanker', () => {
    const world = new Battlespace();
    const leader = jet(world, 'f16c', 0, -5000, 0, 0, 5000);
    const wingman = jet(world, 'f16c', 0, 0, 1000, 0, 5000);
    wingman.ac.loadStores('SEAD', catalog);
    wingman.ac.stores.upgrades.tgp = true;
    const pilot = new AiPilot({ behaviour: 'combat', home: [-10000, 0], altitude_m: 5000, speed_ms: 230, skill: 'ace' });
    wingman.controller = pilot;
    pilot.reset(wingman.ac.cmd.throttle);

    const sam = world.addSam('sa11', 1, 20000, 0, Math.PI, catalog['9m317'] as never, wingman.ac.world);
    const radar = sam.parts[0].target;

    // 1) Buddy Lase order → wingman paints laser spot into world.ground.lasers
    expect(pilot.issueOrder(wingman, leader, 'buddyLase', radar.id, 0).accepted).toBe(true);
    world.time = 0.5;
    pilot.command(wingman, world, 0.25);
    expect(pilot.orders.snapshot().status).toBe('LASING');
    expect(world.ground.lasers.has(wingman.id)).toBe(true);
    expect(world.ground.laserTeams.get(wingman.id)).toBe(0);

    // 2) SEAD order → wingman launches AGM-88 HARM at SAM radar inside LAR
    expect(pilot.issueOrder(wingman, leader, 'sead', radar.id, 1).accepted).toBe(true);
    const bombsBefore = world.ground.bombs.length;
    world.time = 1.0;
    pilot.command(wingman, world, 0.25);
    expect(pilot.orders.snapshot().status).toBe('SEAD');
    expect(world.ground.bombs.length).toBeGreaterThan(bombsBefore);

    // 3) Low fuel with friendly KC-135R nearby → autonomous AAR join
    const tanker = world.addTanker(0, 6000, 1000, 5500, 0, 200, wingman.ac.world);
    wingman.ac.massModel.setTotalFuelFraction(0.15);
    world.time = 2.0;
    pilot.command(wingman, world, 0.25);
    expect(pilot.aarTankerId).toBe(tanker.id);
    expect(pilot.orders.snapshot().status).toBe('REFUELLING');
  });
});

describe('Phase 5 · Combat-entity KC-135R tanker & wake turbulence', () => {
  it('exposes tanker in airTargets, produces trailing wake turbulence, and terminates refuelling when killed', () => {
    const world = new Battlespace();
    const tanker = world.addTanker(0, 0, 0, 6000, 0, 200);
    const enemy = jet(world, 'su27', 1, 18000, 0, Math.PI, 6000);
    expect(world.airTargets()).toContain(tanker.asTarget);
    expect(world.hostiles(enemy.team)).toContain(tanker.asTarget);

    // Aerodynamic wake turbulence behind wings vs zero ahead of nose
    const wakeBehind = tanker.wakeAt(new Vec3(-60, 10, -5998));
    const wakeAhead = tanker.wakeAt(new Vec3(80, 0, -6000));
    expect(wakeBehind.length()).toBeGreaterThan(0.5);
    expect(wakeAhead.length()).toBe(0);

    // Fatal combat damage kills the tanker and drops active links
    tanker.links.set(999, {
      point: 'boom', state: 'contact', forward: 0, right: 0, up: 0, closure: 0,
      received: 100, total: 100, rate: 20, reason: '', stableFor: 2, disconnectUntil: 0,
    });
    tanker.damage.hitModule('fuselage', 3.0);
    tanker.damage.hitModule('cockpit', 2.0);
    expect(tanker.alive).toBe(false);
    tanker.step(0.5, world);
    expect(tanker.links.size).toBe(0);
    expect(tanker.vel.z).toBeGreaterThan(0); // descending spiral after kill
  });
});

describe('Phase 5 · Surface warships, anti-ship pop-up, CIWS interception & GLB models', () => {
  it('verifies converted warship GLB models exist on disk with valid binary glTF headers', () => {
    for (const file of ['ship-arleigh-burke.glb', 'ship-type055.glb', 'ship-gorshkov.glb']) {
      const full = resolve(process.cwd(), 'public/models/private', file);
      expect(existsSync(full), `missing ${full}`).toBe(true);
      const buf = readFileSync(full);
      expect(buf.byteLength).toBeGreaterThan(100_000);
      expect(buf.subarray(0, 4).toString('ascii')).toBe('glTF');
    }
  });

  it('steams warships along routes, pops up anti-ship missiles, intercepts subsonic AShMs with CIWS, and sinks damaged hulls', () => {
    const world = new Battlespace();
    const env = defaultWorld(flatTerrain(0));
    const shipSite = world.addSam('ddg_055', 1, 10000, 0, Math.PI, catalog['48n6'] as never, env);
    const ship = shipSite.parts[0].target;
    expect(isShip(ship)).toBe(true);
    expect(isRadar(ship)).toBe(true);
    ship.setRoute([[0, 0]], 12);

    // Moving warship syncs SamSite position and shows up on SEA A/G radar
    const shooter = jet(world, 'f16c', 0, -5000, 0, 0, 4000);
    shooter.sensors.agMode = 'sea';
    world.step(1.0);
    expect(ship.pos.x).toBeLessThan(10000);
    expect(shipSite.curr.pos.x).toBeCloseTo(ship.pos.x, 3);
    const seaMap = shooter.sensors.sampleAgRadar(world);
    expect(seaMap?.returns.some((r) => r.id === ship.id && r.kind === 'sea')).toBe(true);

    // Anti-ship sea-skim → terminal pop-up check on AGM-84 Harpoon
    const harpoon = catalog.agm84 as BombData;
    const kh31a = catalog.kh31a as BombData;
    const f16 = jet(world, 'f16c', 0, 6500, 0, 0, 300);
    f16.ac.loadStores('anti-ship · Harpoon', catalog);
    const rel = world.ground.release(f16, undefined, 'agm84', ship);
    expect(rel.ok).toBe(true);
    const m = rel.bomb!;
    // Place missile at 2000 m out (inside terminal pop-up band 1100..2600 m) and verify it climbs toward pop-up altitude
    m.pos.set(ship.pos.x - 2000, ship.pos.y, -22);
    m.vel.set(240, 0, 0);
    ship.ciwsBursts = 0; // disable CIWS temporarily to test pure pop-up trajectory
    for (let i = 0; i < 40; i++) world.ground.step(0.1, [f16], 1);
    expect(-m.pos.z).toBeGreaterThan(45); // popped up cleanly above 22 m sea-skim height

    // CIWS statistical interception: subsonic AGM-84 gets intercepted much more often than Mach 3 Kh-31A
    let subIntercepts = 0;
    let supIntercepts = 0;
    for (let trial = 1; trial <= 40; trial++) {
      for (const [data, speed, isSup] of [[harpoon, 240, false], [kh31a, 960, true]] as const) {
        const w2 = new Battlespace();
        const s2 = w2.addSam('ddg_055', 1, 5000, 0, Math.PI, null, env).parts[0].target;
        const j2 = jet(w2, 'f16c', 0, 0, 0, 0, 300);
        j2.ac.loadStores(isSup ? {} : 'anti-ship · Harpoon', catalog);
        const fake = w2.ground.addTarget({ kind: 'target', north: 5000, east: 0, team: 1 }, env.terrain);
        fake.health = 0;
        // Inject live bomb straight into CIWS envelope (1500 m out)
        const b = w2.ground.bombs;
        w2.ground.release(j2, undefined, 'agm84', s2);
        if (b.length === 0) {
          // For Kh-31A test on Su-27
          const su = jet(w2, 'su27', 0, 0, 0, 0, 300);
          su.ac.loadStores('anti-ship · Kh-31A', catalog);
          w2.ground.release(su, undefined, 'kh31a', s2);
        }
        const missile = b[0]!;
        missile.pos.set(s2.pos.x - 1500, s2.pos.y, -35);
        missile.vel.set(speed, 0, 0);
        void data;
        w2.ground.step(0.25, [j2], trial * 17);
        if (w2.ground.events.some((ev) => ev.reason === 'CIWS INTERCEPT')) {
          if (isSup) supIntercepts++;
          else subIntercepts++;
        }
      }
    }
    expect(subIntercepts).toBeGreaterThan(supIntercepts);
    expect(subIntercepts).toBeGreaterThan(5);

    // Sunk warship starts burning and sinking
    ship.health = 0;
    ship.drive(5);
    expect(ship.destroyed).toBe(true);
    expect(ship.fireLevel).toBeGreaterThan(0.5);
    expect(ship.sinking).toBeGreaterThan(0.1);
  });
});

describe('Phase 5 · HMS Queen Elizabeth sea state, shipboard deck service & naval-strike scenario', () => {
  it('simulates sea-state deck pitch/roll/heave with exact analytical terrain normals and completes shipboard GroundService', () => {
    const carrier = new Carrier(0, -25000, 0, 12, 2);
    const terrain = new CarrierTerrain(flatTerrain(0), carrier);
    carrier.step(3.7);
    expect(Math.abs(carrier.heave) + Math.abs(carrier.pitch) + Math.abs(carrier.roll)).toBeGreaterThan(0.01);

    // Verify CarrierTerrain.normalAt matches numerical height gradient on pitching/rolling deck
    const [n, e] = carrier.toWorld(10, 5);
    const eps = 0.05;
    const dhDn = (terrain.heightAt(n + eps, e) - terrain.heightAt(n - eps, e)) / (2 * eps);
    const dhDe = (terrain.heightAt(n, e + eps) - terrain.heightAt(n, e - eps)) / (2 * eps);
    const normal = terrain.normalAt(n, e);
    expect(normal.x / normal.z).toBeCloseTo(dhDn, 4);
    expect(normal.y / normal.z).toBeCloseTo(dhDe, 4);

    // F-35B parked on steaming HMS Queen Elizabeth completes GroundService refuel/rearm/repair without moving cancel
    const world = new Battlespace();
    const env = defaultWorld(terrain);
    const f35b = new Aircraft(loadAircraftData('f35b'), env);
    f35b.loadStores('JDAM strike', catalog);
    const spot = carrier.spot(180);
    const r = trimGround(f35b, { north: spot.north, east: spot.east, heading: spot.heading, fuelFraction: 0.35, power: 0 });
    f35b.spawn({ pos: [spot.north, spot.east, -r.alt], V: carrier.speed, heading: spot.heading, pitch: r.pitch, alpha: r.pitch, gamma: 0, power: 0, gearDown: true, fuelFraction: 0.35 });
    const ent = world.add(f35b, 0, 'F-35B', null);
    world.carrier = carrier;
    ent.service.configure({ fuelFraction: 0.85, loadout: 'JDAM strike' }, catalog);
    ent.service.configurePolicy({ carrier, neutral: 'team-zero' });
    // Release one bomb so rearm actually restores a store
    const st = f35b.stores.stations.find((s) => s.bomb)!;
    f35b.stores.setBay(st.bay!, true);
    for (let i = 0; i < 120; i++) f35b.stores.step(0.05);
    f35b.stores.releaseBomb(st.id);

    const hold = { ...f35b.cmd, throttle: 0, gearDown: true, brakeL: 1, brakeR: 1 };
    // Let wheels settle on the moving deck for a few physics steps
    for (let i = 0; i < 20; i++) { carrier.step(1 / 240); f35b.step(1 / 240, hold); ent.resync(); }

    const avail = ent.service.snapshot().availability;
    expect(avail.ready, avail.reason).toBe(true);
    expect(avail.reason).toContain('ON CARRIER DECK');
    expect(ent.service.request()).toBe(true);
    // Step carrier + aircraft + service together with brakes held on steaming deck
    const simDt = 1 / 240;
    for (let i = 0; i < 32 / simDt; i++) {
      carrier.step(simDt);
      f35b.step(simDt, hold);
      ent.resync();
      ent.service.step(simDt);
      if (ent.service.state === 'complete') break;
    }
    expect(ent.service.state, ent.service.message).toBe('complete');
    expect(f35b.obs.fuelFraction).toBeGreaterThan(0.8);
  });

  it('spawns and resolves the naval-strike scenario with hostile surface action group and friendly Aegis escort', () => {
    const world = new Battlespace();
    const env = defaultWorld(flatTerrain(0));
    const player = jet(world, 'f35a', 0, -3000, -25000, 0, 4500);
    const scenario = new BattleScenario('naval-strike', 1);
    setupGroundMission(world, env.terrain, 'naval-strike', { n: -3000, e: -25000, hdg: 0 }, catalog, env);

    const hostileShips = world.ground.targets.filter((t) => t.team !== 0 && isShip(t));
    const friendlyShips = world.ground.targets.filter((t) => t.team === 0 && isShip(t));
    expect(hostileShips.length).toBe(3); // 1× Type 055 + 2× Admiral Gorshkov
    expect(friendlyShips.length).toBe(1); // 1× Arleigh Burke Aegis DDG

    scenario.step(0.1, world, player);
    expect(scenario.state).toBe('running');
    expect(scenario.progress).toBe('HOSTILE WARSHIPS 0 / 3 SUNK');

    for (const s of hostileShips) s.health = 0;
    scenario.step(0.1, world, player);
    expect(scenario.state).toBe('complete');
    expect(scenario.progress).toBe('ENEMY SURFACE GROUP SUNK');
  });
});
