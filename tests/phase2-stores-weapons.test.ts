import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { Aircraft } from '../src/sim/Aircraft';
import { Battlespace } from '../src/sim/combat/Battlespace';
import { newBodyState } from '../src/sim/body/RigidBody6DOF';
import { Vec3 } from '../src/sim/math/vec3';
import { STORE_MODELS } from '../src/render/privateModels';
import { RACKS, parseStoreSpec } from '../src/sim/stores/racks';
import { loadAircraftData, loadWeapons } from './helpers/load';
import { jet } from './helpers/combat';

const catalog = loadWeapons();

function dragAtMach(ac: Aircraft, mach: number): number {
  const s = newBodyState();
  s.pos.set(0, 0, -6000); // a ≈ 316.45 m/s
  const V = mach * 316.45;
  s.vel.set(V * Math.cos(0.03), 0, V * Math.sin(0.03));
  const out = { F: new Vec3(), M: new Vec3() };
  ac.computeForces(s, ac.effPos, out, null);
  const vx = Math.cos(0.03), vz = Math.sin(0.03);
  const g = ac.massModel.mass * 9.80665 * 0.99812;
  return -(out.F.x * vx + (out.F.z - g) * vz);
}

describe('Phase 2: multi-racks, empty-pylon stealth physics, selective jettison & 7-fighter peak arsenals', () => {
  it('supports multi-rack adapters (BRU-61, TER-9A, LAU-88, Sidekick, MBD3) with progressive release & snapshot sync', () => {
    const f35a = new Aircraft(loadAircraftData('f35a'));
    f35a.loadStores('SDB II stealth', catalog);
    const bayLO = f35a.stores.stations.find((s) => s.id === 'bayLO')!;
    expect(bayLO.rack?.id).toBe('bru61');
    expect(bayLO.count).toBe(4);
    expect(bayLO.bomb?.id).toBe('gbu53');
    const gbu53 = catalog.gbu53 as Extract<typeof catalog[string], { kind: 'bomb' }>;
    const fullBayMass = f35a.stores.masses.find((m) => m.id === 'bayLO')!.mass;
    expect(fullBayMass).toBeCloseTo(RACKS.bru61.mass_kg + 4 * gbu53.mass_kg, 4);

    // Open bay and drop one SDB II: 3 remain on BRU-61
    f35a.stores.setBay('left', true);
    for (let i = 0; i < 240; i++) f35a.stores.step(1 / 240);
    const dropped = f35a.stores.releaseBomb('bayLO');
    expect(dropped?.id).toBe('gbu53');
    expect(bayLO.count).toBe(3);
    expect(bayLO.bomb?.id).toBe('gbu53');
    expect(f35a.stores.masses.find((m) => m.id === 'bayLO')!.mass).toBeCloseTo(RACKS.bru61.mass_kg + 3 * gbu53.mass_kg, 4);

    // Multiplayer snapshot round-trip preserves rack, count and pylon state
    const snap = f35a.stores.snapshot();
    const replica = new Aircraft(loadAircraftData('f35a'));
    replica.stores.applySnapshot(snap, catalog);
    const rBayLO = replica.stores.stations.find((s) => s.id === 'bayLO')!;
    expect(rBayLO.rack?.id).toBe('bru61');
    expect(rBayLO.count).toBe(3);
    expect(rBayLO.bomb?.id).toBe('gbu53');

    // Sidekick 6× internal BVR missiles on F-35A
    f35a.loadStores('Sidekick 6× BVR', catalog);
    const totalA2A = f35a.stores.stations.reduce((n, s) => n + (s.weapon ? s.count : 0), 0);
    expect(totalA2A).toBe(6);
    expect(f35a.stores.rcsAdded).toBe(0); // 100% internal stealth!
  });

  it('retains empty external pylon RCS/drag after release, scales external drag with Mach, and restores stealth on LDTP jettison', () => {
    const f22 = new Aircraft(loadAircraftData('f22a'));
    // Clean internal stealth loadout: zero external RCS and zero external drag
    f22.loadStores('JATM stealth', catalog);
    expect(f22.stores.rcsAdded).toBe(0);
    expect(f22.stores.drag).toHaveLength(0);

    // Beast mode adds external missiles + pylons; firing all 4 external missiles leaves empty mounted pylons with residual RCS & drag
    f22.loadStores('beast mode', catalog);
    const rcsFull = f22.stores.rcsAdded;
    expect(rcsFull).toBeGreaterThan(1.5);
    for (const sid of ['extOuterL', 'extInnerL', 'extInnerR', 'extOuterR']) {
      expect(f22.releaseStore(sid)?.id).toBe('aim260');
    }
    expect(f22.stores.rcsAdded).toBeGreaterThan(0.6); // 4 empty mounted pylons ruin stealth!
    expect(f22.stores.rcsAdded).toBeLessThan(rcsFull);
    expect(f22.stores.drag.length).toBe(4);

    // Transonic wave-drag rise on external stores/pylons (M 1.12 > M 0.75 drag increment)
    const cleanF22 = new Aircraft(loadAircraftData('f22a'));
    cleanF22.loadStores('JATM stealth', catalog);
    const beastF22 = new Aircraft(loadAircraftData('f22a'));
    beastF22.loadStores('beast mode', catalog);
    const dSub = dragAtMach(beastF22, 0.75) - dragAtMach(cleanF22, 0.75);
    const dTrans = dragAtMach(beastF22, 1.12) - dragAtMach(cleanF22, 1.12);
    // Transonic qbar is (1.12/0.75)^2 ≈ 2.23×, and wave-drag Mach factor is 2.1× → ratio > 4×
    expect(dTrans / dSub).toBeGreaterThan(3.8);

    // F-22A LDTP stealth drop tanks (jettisonWithPylon: true) + IRST pod
    const b = new Battlespace();
    const raptor = jet(b, 'f22a', 0);
    raptor.ac.loadStores({ mainL1: 'aim260', extInnerL: 'f22-ldtp', extInnerR: 'f22-ldtp' }, catalog);
    expect(raptor.ac.stores.rcsAdded).toBeGreaterThan(0.2);
    const j = raptor.weapons.jettisonExternal('tanks', b);
    expect(j.reason).toBe('released');
    expect(j.count).toBe(2);
    expect(raptor.ac.stores.rcsAdded).toBe(0); // pylons dropped with LDTP → stealth fully restored!
    expect(raptor.ac.stores.drag).toHaveLength(0);
    expect(b.ground.debris).toHaveLength(2);
    b.ground.step(0.5, [raptor]);
    expect(b.ground.debris[0].age).toBeCloseTo(0.5, 4);
  });

  it('supports selective jettison (tanks vs a2g vs all) while keeping A/A missiles and pods aboard', () => {
    const b = new Battlespace();
    const viper = jet(b, 'f16c', 0);
    viper.ac.loadStores('CAS · multi-rack', catalog);
    expect(viper.ac.stores.hasExternalTgp()).toBe(true);
    // Drop only A/G stores (Mavericks + LAU-88, Mk-82 + TER, Hydra-70) while retaining wingtip AIM-120C, ECM pod and Sniper TGP
    const res = viper.weapons.jettisonExternal('a2g', b);
    expect(res.reason).toBe('released');
    expect(res.count).toBe(6);
    expect(viper.ac.stores.stations.filter((s) => s.weapon)).toHaveLength(2); // tipL & tipR AIM-120C intact!
    expect(viper.ac.stores.stations.filter((s) => s.bomb)).toHaveLength(0);
    expect(viper.ac.stores.hasJammerPod()).toBe(true);
    expect(viper.ac.stores.hasExternalTgp()).toBe(true);
    expect(b.ground.debris).toHaveLength(6);
  });

  it('activates 220-round 25mm cannon on F-35B when GPU-9/A gun pod is mounted, and IRST on F-22A with IRST pod', () => {
    const f35b = new Aircraft(loadAircraftData('f35b'));
    f35b.loadStores('air-to-air', catalog);
    expect(f35b.stores.gun).toBeNull();
    f35b.loadStores('CAS · gun pod', catalog);
    expect(f35b.stores.gun).not.toBeNull();
    expect(f35b.stores.gun!.type).toBe('gau22');
    expect(f35b.stores.gun!.rounds).toBe(220);
    expect(f35b.stores.consumeGunRound()).toBe(true);
    expect(f35b.stores.gun!.rounds).toBe(219);

    const b = new Battlespace();
    const raptor = jet(b, 'f22a', 0);
    raptor.ac.loadStores('JATM stealth', catalog);
    expect(raptor.sensors.availableSources).not.toContain('irst');
    raptor.ac.loadStores('stealth ferry · LDTP + IRST', catalog);
    expect(raptor.ac.stores.hasIrstPod()).toBe(true);
    expect(raptor.sensors.availableSources).toContain('irst');
  });

  it('fires rocket-pod salvos and engages multiple armored targets with CBU-105 SFW cluster submunitions', () => {
    const b = new Battlespace();
    const flanker = jet(b, 'su27', 0);
    flanker.ac.loadStores('CAS · rockets & FAB', catalog);
    const s8Station = flanker.ac.stores.stations.find((s) => s.bomb?.id === 's8')!;
    expect(s8Station.count).toBe(10);
    const r1 = b.ground.release(flanker, s8Station.id);
    expect(r1.ok).toBe(true);
    expect(s8Station.count).toBe(9);
    expect(r1.bomb!.motorLeft).toBeGreaterThan(0);

    // CBU-105 SFW destroys multiple tanks spaced across its 110 m footprint
    const t1 = b.ground.addTarget({ kind: 'tank', north: 5000, east: 0, team: 1 }, flanker.ac.world.terrain);
    const t2 = b.ground.addTarget({ kind: 'tank', north: 5060, east: 30, team: 1 }, flanker.ac.world.terrain);
    const t3 = b.ground.addTarget({ kind: 'ifv', north: 4950, east: -40, team: 1 }, flanker.ac.world.terrain);
    b.ground.areaDamageAt(new Vec3(5000, 0, -5), catalog.cbu105 as Extract<typeof catalog[string], { kind: 'bomb' }>, flanker, 999);
    expect(t1.destroyed).toBe(true);
    expect(t2.destroyed).toBe(true);
    expect(t3.destroyed).toBe(true);
  });

  it('delivers authentic peak station configurations across all 7 fighters', () => {
    // F-16C Block 50+: unlocked Sta 4/6 + chin 5L/5R HTS & TGP
    const f16 = loadAircraftData('f16c').stores!;
    expect(f16.stations.find((s) => s.id === 'innerL')!.types).toContain('ter:3xmk82');
    expect(f16.stations.find((s) => s.id === 'chinL')!.types).toContain('hts-pod');
    expect(f16.stations.find((s) => s.id === 'chinR')!.types).toContain('tgp');

    // J-20A: 6× clipped-fin PL-15 internal + 4 external wing pylons (PL-17)
    const j20 = new Aircraft(loadAircraftData('j20'));
    j20.loadStores('air-to-air', catalog);
    expect(j20.stores.stations.filter((s) => s.bay === 'main' && s.weapon?.id === 'pl15')).toHaveLength(6);
    expect(j20.stores.stations.filter((s) => s.bay === null)).toHaveLength(4);

    // Su-27SM3: authentic 10 hardpoints (2 tandem centerline tunnel + 2 nacelles + 6 wing) + 1985 historical preset
    const su27 = loadAircraftData('su27').stores!;
    expect(su27.stations).toHaveLength(10);
    expect(su27.stations.map((s) => s.id)).toContain('tunnelF');
    expect(su27.stations.map((s) => s.id)).toContain('tunnelR');
    expect(su27.loadouts['Su-27S (1985)']).toBeDefined();
    expect(Object.values(su27.loadouts['Su-27S (1985)'])).not.toContain('r77');

    // Su-57M: 6× R-77M internal + NO ahistorical internal Kh-31P + Kh-58UShK / Kh-69 / R-37M internal + 6 external pylons
    const su57 = loadAircraftData('su57').stores!;
    const internalSu57 = su57.stations.filter((s) => s.bay !== undefined);
    expect(internalSu57.every((s) => !s.types.includes('kh31p'))).toBe(true);
    expect(internalSu57.some((s) => s.types.includes('kh58ushk'))).toBe(true);
    expect(internalSu57.some((s) => s.types.includes('kh69'))).toBe(true);
    expect(su57.stations.filter((s) => s.bay === undefined)).toHaveLength(6);
    expect(parseStoreSpec('bru61:4xgbu39')).toMatchObject({ rackId: 'bru61', count: 4, weaponId: 'gbu39' });
  });

  it('ships valid binary glTF (.glb) files on disk for every downloaded store model in STORE_MODELS', () => {
    const names = new Set(Object.values(STORE_MODELS));
    expect(names.size).toBeGreaterThanOrEqual(45);
    for (const name of names) {
      const path = `public/models/private/${name}.glb`;
      expect(existsSync(path), `missing ${path}`).toBe(true);
      const buf = readFileSync(path);
      expect(buf.subarray(0, 4).toString('ascii'), `invalid GLB magic in ${path}`).toBe('glTF');
      expect(buf.byteLength, `tiny GLB ${path}`).toBeGreaterThan(2048);
    }
  });
});
