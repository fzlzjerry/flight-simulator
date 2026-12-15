import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { defaultWorld } from '../src/sim/World';
import { loadAircraftData } from './helpers/load';
import { DT, catalog, jet } from './helpers/combat';
import { Battlespace } from '../src/sim/combat/Battlespace';
import { DATALINK_S } from '../src/sim/combat/Sensors';
import { setupGroundMission } from '../src/sim/combat/GroundMission';
import { isRadar } from '../src/sim/combat/GroundCombat';
import { Vec3 } from '../src/sim/math/vec3';
import type { MissileData } from '../src/sim/data/weaponSchema';
import type { Station } from '../src/sim/stores/Stores';

const world = defaultWorld();
function testJet(b: Battlespace, id: string, team: number, o: { north: number; east: number; alt: number; heading: number; speed?: number }) {
  return jet(b, id, team, o.north, o.east, o.heading, o.alt);
}
const loadAircraft = loadAircraftData;

function stepSensors(b: Battlespace, seconds: number): void {
  const n = Math.ceil(seconds / 0.1);
  for (let i = 0; i < n; i++) {
    b.time += 0.1;
    for (const a of b.awacs) a.step(0.1);
    b.updateSensors(0.1);
    for (const s of b.sams) s.update(b, 0.1);
    b.iads.update(b);
    for (const e of b.aircraft) e.defense.step(0.1, b);
  }
}

describe('Phase 3: AWACS combat entity & layered datalink protocols', () => {
  it('AWACS feeds long-range S-band tracks to silent fighters, warns hostile RWRs, and is targetable/killable', () => {
    const b = new Battlespace();
    const f16 = testJet(b, 'f16c', 0, { north: 0, east: 0, alt: 9000, heading: 0, speed: 240 });
    f16.sensors.setRadar(false);
    const awacs = b.addAwacs('e3', 0, -25000, 5000, 10000, 0, f16.ac.world, 200, 50000, 'Overlord');
    const bandit = testJet(b, 'su27', 1, { north: 180000, east: 0, alt: 9000, heading: Math.PI, speed: 250 });

    stepSensors(b, 12);
    expect(awacs.tracks.some((t) => t.targetId === bandit.id)).toBe(true);
    expect(f16.sensors.datalink.some((d) => d.targetId === bandit.id)).toBe(true);
    expect(bandit.sensors.rwr.some((r) => r.from === awacs && r.name === 'E-3')).toBe(true);

    // Hostile fighter can radar-detect and shoot down the AWACS with an air-to-air missile
    const hunter = testJet(b, 'j20', 1, { north: -15000, east: 5000, alt: 10000, heading: Math.PI, speed: 300 });
    hunter.sensors.setRadar(true);
    stepSensors(b, 3);
    expect(hunter.sensors.tracks.some((t) => t.targetId === awacs.id && t.radar)).toBe(true);

    // Launch a PL-17 VLRAAM directly at the AWACS and verify real damage, kill credit, and radar cutoff
    const pl17 = catalog.pl17 as MissileData;
    const st = { id: 'bay', pos: new Vec3(0, 0, 0.5), launch: 'eject' } as unknown as Station;
    hunter.sensors.lock = awacs.asTarget;
    b.launch(hunter, awacs.asTarget, pl17, st, {
      designatedId: awacs.id,
      cuePosition: awacs.pos.clone(),
      cueVelocity: awacs.vel.clone(),
      source: 'radar',
      cueDirection: Vec3.sub(awacs.pos, hunter.curr.pos).normalize(),
    });
    for (let i = 0; i < Math.round(25 / DT) && awacs.alive; i++) b.step(DT);
    expect(awacs.alive).toBe(false);
    expect(awacs.radarActive).toBe(false);
    expect(hunter.kills).toBeGreaterThanOrEqual(1);
    expect(b.events.some((e) => e.kind === 'kill' && e.target === awacs.id)).toBe(true);
  });

  it('isolates IFDL / MADL / Link 16 without AWACS, bridges them with E-3 AWACS or datalinkFreeBridge', () => {
    const setup = (withAwacs: boolean, freeBridge: boolean) => {
      const b = new Battlespace();
      b.datalinkFreeBridge = freeBridge;
      const f22 = testJet(b, 'f22a', 0, { north: 0, east: 0, alt: 9000, heading: 0, speed: 250 });
      const f16 = testJet(b, 'f16c', 0, { north: -2000, east: 4000, alt: 9000, heading: 0, speed: 250 });
      const bandit = testJet(b, 'su27', 1, { north: 55000, east: 0, alt: 9000, heading: Math.PI, speed: 250 });
      f22.sensors.setRadar(true);
      f16.sensors.setRadar(false);
      if (withAwacs) b.addAwacs('e3', 0, -40000, 0, 10000, 0, f22.ac.world);
      stepSensors(b, 5 + DATALINK_S);
      return { f16, f22, bandit };
    };

    // Default realistic: F-22A (IFDL) does NOT share tracks directly with F-16C (Link 16)
    const isolated = setup(false, false);
    expect(isolated.f16.sensors.teammates).toHaveLength(0);
    expect(isolated.f16.sensors.datalink).toHaveLength(0);

    // With friendly E-3 Sentry AWACS: bridges IFDL <-> Link 16!
    const bridged = setup(true, false);
    expect(bridged.f16.sensors.teammates.some((t) => t.entity === bridged.f22)).toBe(true);
    expect(bridged.f16.sensors.datalink.some((d) => d.targetId === bridged.bandit.id)).toBe(true);

    // With menu free-bridge toggle enabled: shares freely without AWACS!
    const free = setup(false, true);
    expect(free.f16.sensors.teammates.some((t) => t.entity === free.f22)).toBe(true);
    expect(free.f16.sensors.datalink.some((d) => d.targetId === free.bandit.id)).toBe(true);
  });

  it('Su-27SM3 and Su-57M share TKS-2 datalink natively', () => {
    const b = new Battlespace();
    const su57 = testJet(b, 'su57', 0, { north: 0, east: 0, alt: 8000, heading: 0, speed: 250 });
    const su27 = testJet(b, 'su27', 0, { north: -1500, east: 3000, alt: 8000, heading: 0, speed: 250 });
    const bandit = testJet(b, 'f16c', 1, { north: 45000, east: 0, alt: 8000, heading: Math.PI, speed: 250 });
    su57.sensors.setRadar(true);
    su27.sensors.setRadar(false);
    stepSensors(b, 5 + DATALINK_S);
    expect(su27.sensors.teammates.some((t) => t.entity === su57)).toBe(true);
    expect(su27.sensors.datalink.some((d) => d.targetId === bandit.id)).toBe(true);
  });
});

describe('Phase 3: 5th-gen sensors (360° DAS, Su-57 cheek/L-band/DIRCM) & high-order EW', () => {
  it('F-35A & J-20 360° DAS/EODAS passively detect targets directly behind (180° aft), unlike F-22A/Su-27', () => {
    const checkRear = (id: string) => {
      const b = new Battlespace();
      const own = testJet(b, id, 0, { north: 0, east: 0, alt: 7000, heading: 0, speed: 250 });
      own.sensors.setRadar(false);
      // Target 14 km directly behind ownship (outside visual 6 km and outside forward IRST cone)
      const aft = testJet(b, 'su27', 1, { north: -14000, east: 0, alt: 7000, heading: 0, speed: 260 });
      stepSensors(b, 1);
      return own.sensors.track(aft.id);
    };
    const f35Track = checkRear('f35a');
    const j20Track = checkRear('j20');
    const f22Track = checkRear('f22a');
    const su27Track = checkRear('su27');
    expect(f35Track?.irst).toBe(true);
    expect(f35Track?.das).toBe(true);
    expect(j20Track?.irst).toBe(true);
    expect(j20Track?.das).toBe(true);
    expect(f22Track).toBeUndefined();
    expect(su27Track).toBeUndefined();
  });

  it('Su-57M cheek AESA arrays track contacts at 95° off-nose and L-band array detects stealth targets early', () => {
    const b = new Battlespace();
    const su57 = testJet(b, 'su57', 0, { north: 0, east: 0, alt: 9000, heading: 0, speed: 260 });
    const f16 = testJet(b, 'f16c', 0, { north: 0, east: -500, alt: 9000, heading: 0, speed: 260 });
    // Target 95° abeam-aft to starboard (beyond ±60° nose array, inside Su-57 ±125° cheek array)
    const beamTarget = testJet(b, 'su27', 1, { north: -3500, east: 40000, alt: 9000, heading: -Math.PI / 2, speed: 260 });
    stepSensors(b, 3);
    expect(su57.sensors.track(beamTarget.id)?.radar).toBe(true);
    expect(f16.sensors.track(beamTarget.id)?.radar ?? false).toBe(false);

    // L-band wing-root array detects clean head-on F-22A (~16 km X-band reach vs ~37 km L-band reach) at 28 km
    const b2 = new Battlespace();
    const su57b = testJet(b2, 'su57', 0, { north: 0, east: 0, alt: 10000, heading: 0, speed: 260 });
    const stealth = testJet(b2, 'f22a', 1, { north: 28000, east: 0, alt: 10000, heading: Math.PI, speed: 260 });
    stepSensors(b2, 4);
    const stTrack = su57b.sensors.track(stealth.id);
    expect(stTrack?.radar).toBe(true);
    expect(stTrack?.lBand).toBe(true);
  });

  it('Su-57M 101KS-O DIRCM dazzles incoming IR missiles inside turret range', () => {
    const b = new Battlespace();
    const su57 = testJet(b, 'su57', 0, { north: 4000, east: 0, alt: 6000, heading: 0, speed: 240 });
    const shooter = testJet(b, 'f16c', 1, { north: 0, east: 0, alt: 6000, heading: 0, speed: 260 });
    const r73 = catalog.r73 as MissileData;
    const st = { id: 'rail', pos: new Vec3(0, 2, 0), launch: 'rail' } as unknown as Station;
    let dazzled = false;
    for (let s = 1; s <= 5 && !dazzled; s++) {
      b.seed = s;
      const m = b.launch(shooter, su57, r73, st, { designatedId: su57.id, cueDirection: new Vec3(1, 0, 0), source: 'nose' });
      for (let k = 0; k < Math.round(4 / DT) && !m.dead; k++) b.step(DT);
      if (m.transitions.some((t) => t.reason === 'dircm-dazzled')) dazzled = true;
    }
    expect(dazzled).toBe(true);
    expect(su57.defense.dircmAvailable).toBe(true);
  });

  it('DRFM deception generates false ghost echoes; SOJ escort jammer screens friendly strikers; LWR alerts on laser ranging', () => {
    // 1. DRFM ghost tracks from jamming F-35A outside burn-through
    const b = new Battlespace();
    const radarJet = testJet(b, 'f16c', 0, { north: 0, east: 0, alt: 9000, heading: 0, speed: 250 });
    const drfmJet = testJet(b, 'f35a', 1, { north: 45000, east: 0, alt: 9000, heading: Math.PI, speed: 250 });
    // Put external stores on F-35A so F-16C still gets a radar hit outside 0.65× burn-through while DRFM injects ghosts
    drfmJet.ac.stores.load(loadAircraft('f35a').stores!.loadouts['beast mode'], catalog);
    drfmJet.defense.jammerRequested = true;
    stepSensors(b, 4);
    expect(drfmJet.defense.drfmActive).toBe(true);
    expect(radarJet.sensors.ghostTracks.length).toBeGreaterThanOrEqual(2);

    // 2. SOJ escort jamming reduces enemy detection of a screened non-jamming friendly
    const runSoj = (escortJamming: boolean) => {
      const bs = new Battlespace();
      const red = testJet(bs, 'su27', 1, { north: 0, east: 0, alt: 8000, heading: 0, speed: 240 });
      const striker = testJet(bs, 'f16c', 0, { north: 68000, east: 0, alt: 8000, heading: Math.PI, speed: 240 });
      const escort = testJet(bs, 'f35a', 0, { north: 52000, east: 1200, alt: 8000, heading: Math.PI, speed: 240 });
      escort.defense.jammerRequested = escortJamming;
      stepSensors(bs, 5);
      return red.sensors.track(striker.id)?.radar ?? false;
    };
    expect(runSoj(false)).toBe(true);
    expect(runSoj(true)).toBe(false);

    // 3. IRST laser rangefinder alerts LWR on 5th-gen target
    const bl = new Battlespace();
    const su27 = testJet(bl, 'su27', 0, { north: 0, east: 0, alt: 6000, heading: 0, speed: 240 });
    const f35 = testJet(bl, 'f35a', 1, { north: 8000, east: 0, alt: 6000, heading: Math.PI, speed: 240 });
    su27.sensors.setRadar(false);
    su27.sensors.setSource('irst');
    su27.sensors.selectedId = f35.id;
    stepSensors(bl, 0.5);
    expect(f35.defense.laserWarning).not.toBeNull();
  });

  it('RWR enforces elevation blind cones and frequency-band filtering (SPO-15 misses VHF Nebo-M; F-35 ESM hears it)', () => {
    const b = new Battlespace();
    b.addSam('nebo', 1, 80000, 0, Math.PI, null, world);
    const su27 = testJet(b, 'su27', 0, { north: 0, east: 0, alt: 9000, heading: 0, speed: 250 });
    const f35 = testJet(b, 'f35a', 0, { north: 0, east: 500, alt: 9000, heading: 0, speed: 250 });
    stepSensors(b, 1);
    expect(su27.sensors.rwr.some((r) => r.band === 'vhf')).toBe(false);
    expect(f35.sensors.rwr.some((r) => r.band === 'vhf' && r.name.includes('Nebo'))).toBe(true);

    // Overhead elevation blind cone (> 55° above F-16C ALR-56M) masks emitter directly above
    const b2 = new Battlespace();
    const lowF16 = testJet(b2, 'f16c', 0, { north: 0, east: 0, alt: 2000, heading: 0, speed: 220 });
    const highRadar = testJet(b2, 'su27', 1, { north: 500, east: 0, alt: 9500, heading: Math.PI, speed: 220 });
    highRadar.sensors.lock = lowF16;
    stepSensors(b2, 0.5);
    expect(lowF16.sensors.rwr.some((r) => r.from === highRadar)).toBe(false);
  });
});

describe('Phase 3: Strategic SAMs, VHF Nebo-M, Silent MANPADS, Pantsir-S1 & IadsNetwork', () => {
  it('S-400 engages multiple simultaneous targets across independent fire-control channels', () => {
    const b = new Battlespace();
    const s400 = b.addSam('s400', 1, 0, 0, 0, catalog['48n6'] as MissileData, world);
    testJet(b, 'su27', 0, { north: 55000, east: -8000, alt: 9000, heading: Math.PI, speed: 260 });
    testJet(b, 'su27', 0, { north: 58000, east: 0, alt: 9000, heading: Math.PI, speed: 260 });
    testJet(b, 'su27', 0, { north: 61000, east: 8000, alt: 9000, heading: Math.PI, speed: 260 });
    stepSensors(b, 14);
    expect(s400.channels.length).toBeGreaterThanOrEqual(3);
  });

  it('Nebo-M VHF radar detects stealth F-22A and cues an EMCON pop-up S-400 via IadsNetwork; ARM triggers blinking & scoot', () => {
    const b = new Battlespace();
    const nebo = b.addSam('nebo', 1, 0, -3000, 0, null, world);
    const s300 = b.addSam('s300', 1, 0, 3000, 0, catalog['48n6'] as MissileData, world);
    const pantsir = b.addSam('pantsir', 1, 2000, 0, 0, catalog['57e6'] as MissileData, world);
    // Stealth F-22A starts at 120 km: inside Nebo-M VHF anti-stealth reach (~137 km) yet outside S-300 pop-up kill zone (115 km)!
    const f22 = testJet(b, 'f22a', 0, { north: 120000, east: 0, alt: 10500, heading: Math.PI, speed: 280 });
    stepSensors(b, 12);
    expect(nebo.searchContacts().some((c) => c.target === f22)).toBe(true);
    expect(b.iads.handoffCount).toBeGreaterThan(0);
    // Outside S-300 pop-up ambush zone → S-300 holds its search radar dark!
    expect(s300.iadsAmbushHold).toBe(true);
    expect(s300.searchRadarOn).toBe(false);

    // Move F-22A inside S-300 kill zone (85 km) → IADS releases ambush hold and S-300 pops up!
    f22.curr.pos.set(85000, 0, -10500);
    stepSensors(b, 12);
    expect(s300.iadsAmbushHold).toBe(false);
    expect(s300.searchRadarOn).toBe(true);

    // Mobile Pantsir-S1 executes shoot-and-scoot relocation when warned of an ARM
    const beforePos = pantsir.parts[0].target.pos.clone();
    pantsir.setAmbushHold(false);
    pantsir.triggerScoot(b, 1);
    for (let i = 0; i < 60; i++) b.ground.step(0.1, b.aircraft, b.seed);
    expect(pantsir.scootCount).toBe(1);
    expect(Vec3.sub(pantsir.parts[0].target.pos, beforePos).length()).toBeGreaterThan(20);
  });

  it('Igla-S MANPADS engages low-flying aircraft with 9M342 IR missiles while emitting ZERO RWR warning', () => {
    const b = new Battlespace();
    const manpads = b.addSam('manpads', 1, 2600, 0, Math.PI, catalog['9m342'] as MissileData, world);
    const f16 = testJet(b, 'f16c', 0, { north: 0, east: 0, alt: 900, heading: 0, speed: 210 });
    expect(manpads.isEmitting(manpads.parts[0].target)).toBe(false);
    expect(isRadar(manpads.parts[0].target)).toBe(false);
    stepSensors(b, 6);
    expect(f16.sensors.rwr).toHaveLength(0);
    expect(b.missiles.some((m) => m.owner === manpads && m.data.id === '9m342')).toBe(true);
  });

  it('setupGroundMission("iads-sead") populates Nebo-M, S-400, Pantsir-S1, and MANPADS with valid radar targets', () => {
    const b = new Battlespace();
    setupGroundMission(b, world.terrain, 'iads-sead', { n: 0, e: 0, hdg: 0 }, catalog, world);
    expect(b.sams.map((s) => s.system.id).sort()).toEqual(['manpads', 'nebo', 'pantsir', 's400']);
    const radars = b.ground.targets.filter(isRadar);
    expect(radars.length).toBe(3); // Nebo-M + S-400 92N6E + Pantsir-S1 (MANPADS excluded!)
  });
});

describe('Phase 3: Downloaded & converted 3D GLB assets', () => {
  const expectedModels = [
    'awacs-e3', 'awacs-kj2000',
    'sam-s400-tel', 'sam-s400-radar', 'sam-s300-tel', 'sam-patriot-tel',
    'sam-nebo-vhf', 'sam-pantsir', 'sam-manpads',
  ];

  it('all 9 Phase 3 Sketchfab GLB models exist in public/models/private with valid glTF binary headers', () => {
    const root = path.resolve(process.cwd(), 'public/models/private');
    for (const name of expectedModels) {
      const full = path.join(root, `${name}.glb`);
      expect(fs.existsSync(full), `${name}.glb missing`).toBe(true);
      const buf = fs.readFileSync(full);
      expect(buf.byteLength, `${name}.glb too small`).toBeGreaterThan(50_000);
      expect(buf.readUInt32LE(0), `${name}.glb magic`).toBe(0x46546c67); // 'glTF'
    }
  });
});
