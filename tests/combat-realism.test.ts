import { describe, expect, it } from 'vitest';
import { Battlespace } from '../src/sim/combat/Battlespace';
import { Aircraft } from '../src/sim/Aircraft';
import { trimLevel } from '../src/sim/trim';
import { neutralCommand } from '../src/sim/control';
import { Vec3 } from '../src/sim/math/vec3';
import { DEG } from '../src/sim/units';
import { irAtmosphericFactor, radarHorizon, radarRange } from '../src/sim/combat/Sensors';
import { irToward, rcsToward } from '../src/sim/combat/signature';
import { seekerRange } from '../src/sim/combat/seeker';
import { launchZone } from '../src/sim/combat/LaunchZone';
import { isDualPulse } from '../src/sim/combat/missileFlight';
import { missileProfile } from '../src/sim/combat/tuning';
import type { MissileData } from '../src/sim/data/weaponSchema';
import { catalog, DT, jet, prepare, run } from './helpers/combat';
import { loadAircraftData } from './helpers/load';

const scan = (b: Battlespace, seconds = 2) => { for (let i = 0; i < seconds * 10; i++) b.updateSensors(); };

describe('1. AESA vs MSA radar physics, LPI/ESM & IRST', () => {
  it('AESA keeps background TWS tracks alive during STT while legacy MSA halts search', () => {
    const bA = new Battlespace(), f22 = jet(bA, 'f22a', 0), t1 = jet(bA, 'su27', 1, 20000, -2500), t2 = jet(bA, 'su27', 1, 24000, 2500);
    f22.sensors.mode = 'tws'; scan(bA, 2);
    f22.sensors.lock = t1; scan(bA, 4.5);
    expect(f22.sensors.radarType).toBe('aesa');
    expect(f22.sensors.track(t2.id)?.radar).toBe(true);

    const bM = new Battlespace(), su27 = jet(bM, 'su27', 0), m1 = jet(bM, 'f16c', 1, 14000, -1500), m2 = jet(bM, 'f16c', 1, 18000, 2500);
    su27.sensors.mode = 'tws'; scan(bM, 2);
    su27.sensors.lock = m1; scan(bM, 4.5);
    expect(su27.sensors.radarType).toBe('msa');
    expect(su27.sensors.track(m2.id)?.radar ?? false).toBe(false);
  });

  it('planar AESA loses range off-boresight (cos θ)^0.625 while gimbaled MSA keeps constant gain; HPRF head-on beats MPRF tail-chase', () => {
    const b = new Battlespace(), f22 = jet(b, 'f22a', 0), su27 = jet(b, 'su27', 0), tgt = jet(b, 'f16c', 1, 30000, 0, Math.PI);
    const aesa0 = radarRange(f22.ac, tgt, f22.curr.pos, 0, 500, true);
    const aesa55 = radarRange(f22.ac, tgt, f22.curr.pos, 55 * DEG, 500, true);
    const msa0 = radarRange(su27.ac, tgt, su27.curr.pos, 0, 500, true);
    const msa55 = radarRange(su27.ac, tgt, su27.curr.pos, 55 * DEG, 500, true);
    expect(aesa55).toBeLessThan(aesa0 * 0.8);
    expect(msa55).toBeCloseTo(msa0, 4);

    const aesaCold = radarRange(f22.ac, tgt, f22.curr.pos, 0, -150, true);
    const msaCold = radarRange(su27.ac, tgt, su27.curr.pos, 0, -150, true);
    expect(aesaCold).toBeLessThan(aesa0);
    expect(msaCold / msa0).toBeLessThan(aesaCold / aesa0);
  });

  it('enforces the 4/3-Earth refracted radar horizon and ESM LPI intercept tiers', () => {
    expect(radarHorizon(new Vec3(0, 0, -100), new Vec3(120000, 0, -100))).toBe(false);
    expect(radarHorizon(new Vec3(0, 0, -10000), new Vec3(120000, 0, -10000))).toBe(true);

    // F-22A LPI radar vs Su-27 legacy RWR vs F-35A advanced ESM at 95 km
    const b = new Battlespace(), f22 = jet(b, 'f22a', 0, 0, 0, 0, 10000);
    const su27 = jet(b, 'su27', 1, 95000, 0, Math.PI, 10000);
    const f35 = jet(b, 'f35a', 1, 95000, 1500, Math.PI, 10000);
    f22.sensors.mode = 'tws'; scan(b, 3);
    expect(f35.sensors.rwr.some((r) => r.from === f22)).toBe(true);
    expect(su27.sensors.rwr.some((r) => r.from === f22)).toBe(false);
  });

  it('IRST passive ranging degrades radially beyond laser rangefinder reach', () => {
    const b = new Battlespace(), su27 = jet(b, 'su27', 0, 0, 0, 0, 8000);
    su27.sensors.setRadar(false); su27.sensors.source = 'irst';
    const near = jet(b, 'f16c', 1, 6000, 0, 0, 8000);
    const far = jet(b, 'f16c', 1, 22000, 0, 0, 8000);
    far.ac.engines.forEach((e) => e.reset(100));
    far.controller = { command: () => ({ ...neutralCommand(), throttle: far.ac.data.propulsion.throttle.max }) };
    b.step(DT);
    let nearErr = 0, farErr = 0, n = 0;
    for (let i = 0; i < 20; i++) {
      b.updateSensors();
      const tn = su27.sensors.track(near.id)?.irstObservation;
      const tf = su27.sensors.track(far.id)?.irstObservation;
      if (tn && tf) {
        nearErr += Math.abs(tn.position.x - near.curr.pos.x);
        farErr += Math.abs(tf.position.x - far.curr.pos.x);
        n++;
      }
    }
    expect(n).toBeGreaterThan(5);
    expect(farErr / n).toBeGreaterThan((nearErr / n) * 4);
  });
});

describe('2. Multi-dimensional stealth RCS & Mach skin heating', () => {
  it('models stealth edge-alignment RCS lobes and S/VHF frequency-band degradation while keeping F-22 nose anchor', () => {
    const b = new Battlespace(), f22 = jet(b, 'f22a', 0), su27 = jet(b, 'su27', 1, 1000);
    const nose = new Vec3(1, 0, 0);
    expect(rcsToward(f22.ac, nose, 'x')).toBeCloseTo(1e-4, 6);
    // Edge-alignment specular glint around ~38 deg azimuth
    const lobeDir = new Vec3(Math.cos(38 * DEG), Math.sin(38 * DEG), 0);
    const offLobeDir = new Vec3(Math.cos(15 * DEG), Math.sin(15 * DEG), 0);
    expect(rcsToward(f22.ac, lobeDir, 'x')).toBeGreaterThan(rcsToward(f22.ac, offLobeDir, 'x') * 3);

    // S-band (~7.5x) and VHF (~30x) degrade stealth RAM/shaping dramatically compared to X-band
    expect(rcsToward(f22.ac, nose, 's')).toBeGreaterThan(rcsToward(f22.ac, nose, 'x') * 5);
    expect(rcsToward(f22.ac, nose, 'vhf')).toBeGreaterThan(rcsToward(f22.ac, nose, 's') * 3);
    expect(rcsToward(su27.ac, nose, 's') / rcsToward(su27.ac, nose, 'x')).toBeLessThan(1.5);
  });

  it('penalizes directional open bays (from below >> above), deployed gear, and large control deflections', () => {
    const b = new Battlespace(), f22 = jet(b, 'f22a', 0);
    const nose = new Vec3(1, 0, 0), below = new Vec3(0.15, 0, 0.988).normalize(), above = new Vec3(0.15, 0, -0.988).normalize();
    const cleanNose = rcsToward(f22.ac, nose, 'x');

    // Open main weapon bay
    const bay = f22.ac.stores.bays.find((x) => x.id === 'main')!;
    bay.open = 1;
    expect(f22.ac.stores.rcsAddedToward(below)).toBeGreaterThan(f22.ac.stores.rcsAddedToward(above) * 4);
    bay.open = 0;

    // Gear down penalty
    f22.ac.gearPos = 1;
    const gearDownNose = rcsToward(f22.ac, nose, 'x');
    expect(gearDownNose).toBeGreaterThan(cleanNose * 50);
    f22.ac.gearPos = 0;

    // Large control-surface deflection penalty (stabilators/rudders/speedbrake break stealth edge alignment)
    for (let i = 0; i < f22.ac.data.effectors.length; i++) {
      const kind = f22.ac.data.effectors[i].kind;
      if (kind === 'stabilator' || kind === 'rudder' || kind === 'vtail' || kind === 'speedbrake') f22.ac.effPos[i] = 30 * DEG;
    }
    const deflectedNose = rcsToward(f22.ac, nose, 'x');
    expect(deflectedNose).toBeGreaterThan(cleanNose * 10);
  });

  it('adds supersonic stagnation skin heating above M 0.85, attenuated by IR-suppressed stealth coatings', () => {
    const b = new Battlespace(), f22 = jet(b, 'f22a', 0), su27 = jet(b, 'su27', 1, 1000);
    const nose = new Vec3(1, 0, 0);
    f22.ac.obs.mach = 0.7; su27.ac.obs.mach = 0.7;
    const f22Sub = irToward(f22.ac, nose), su27Sub = irToward(su27.ac, nose);
    f22.ac.obs.mach = 1.85; su27.ac.obs.mach = 1.85;
    const f22Sup = irToward(f22.ac, nose), su27Sup = irToward(su27.ac, nose);
    expect(su27Sup - su27Sub).toBeGreaterThan(0.5);
    expect(f22Sup - f22Sub).toBeGreaterThan(0.2);
    expect(f22Sup - f22Sub).toBeLessThan(su27Sup - su27Sub);
  });
});

describe('3. Physical S/J burn-through ECM, DRFM & automatic HOJ', () => {
  it('computes physical S/J burn-through scaling with radar ECCM/power and directional jammer coverage', () => {
    const b = new Battlespace(), f22 = jet(b, 'f22a', 0), su27 = jet(b, 'su27', 0, 0, 500), target = jet(b, 'su57', 1, 45000, 0, Math.PI);
    target.defense.jammerRequested = true; run(b, 0.5);
    expect(target.defense.jammerActive).toBe(true);
    expect(target.defense.drfmActive).toBe(true);

    const aspect = new Vec3(1, 0, 0);
    const rcs = rcsToward(target.ac, aspect, 'x');
    const btF22 = target.defense.burnThroughRange({ radarRange_m: f22.ac.data.sensors!.radar!.range_km * 1000, eccm: f22.ac.data.sensors!.radar!.eccm!, targetRcs_m2: rcs, modeGain: 1.45, aspectBody: aspect });
    const btSu27 = target.defense.burnThroughRange({ radarRange_m: su27.ac.data.sensors!.radar!.range_km * 1000, eccm: su27.ac.data.sensors!.radar!.eccm!, targetRcs_m2: rcs, modeGain: 1.45, aspectBody: aspect });
    expect(btF22).toBeGreaterThan(btSu27 * 1.4);

    // Su-57 L402 Himalayas has omni 360 deg coverage, whereas F-22A forward-AESA EA concentrates forward and drops abeam/aft
    expect(target.defense.jammerErpToward(new Vec3(0, 1, 0))).toBeCloseTo(target.defense.jammerErpToward(new Vec3(1, 0, 0)), 4);
    f22.defense.jammerRequested = true; run(b, 0.5);
    expect(f22.defense.jammerErpToward(new Vec3(1, 0, 0))).toBeGreaterThan(f22.defense.jammerErpToward(new Vec3(0, 1, 0)) * 4);
  });

  it('active ARH missile falls back to automatic HOJ when jammed outside burn-through and hands over on burn-through', () => {
    const b = new Battlespace(), shooter = jet(b, 'f16c', 0, 0, 0, 0, 8000), jammer = jet(b, 'su57', 1, 9000, 0, Math.PI, 8000);
    jammer.defense.jammerRequested = true; run(b, 0.5);
    expect(jammer.defense.jammerActive).toBe(true);
    const data = catalog.aim120c as MissileData;
    const station = shooter.ac.stores.stations.find((s) => s.weapon?.id === 'aim120c')!;
    const m = b.launch(shooter, jammer, data, station, {
      cuePosition: jammer.curr.pos.clone(),
      cueVelocity: jammer.curr.quat.rotate(jammer.curr.vel),
      cueDirection: new Vec3(1, 0, 0),
    });
    shooter.sensors.setRadar(false);
    // Start active just outside burn-through so seeker is jammed, then let it close into burn-through
    m.active = true;
    let sawAutoHoj = false, sawBurnThrough = false;
    for (let t = 0; t < 18 && !m.dead; t += DT) {
      b.step(DT);
      if (m.guidance === 'hoj') sawAutoHoj = true;
      if (sawAutoHoj && m.guidance === 'active') { sawBurnThrough = true; break; }
    }
    expect(sawAutoHoj).toBe(true);
    expect(sawBurnThrough).toBe(true);
    expect(m.transitions.some((tr) => tr.reason === 'auto-hoj-jammed')).toBe(true);
    expect(m.transitions.some((tr) => tr.reason === 'burn-through-handover')).toBe(true);
  });
});

describe('4. AIM-120D, dual-pulse motors & calibrated WVR envelopes', () => {
  it('equips F-22A/F-35A/F-35B with AIM-120D by default and gives longer Rmax/Rne than AIM-120C', () => {
    for (const id of ['f22a', 'f35a', 'f35b']) {
      const b = new Battlespace(), e = jet(b, id, 0);
      expect(e.ac.stores.stations.some((s) => s.weapon?.id === 'aim120d'), id).toBe(true);
    }
    const z120c = launchZone(catalog.aim120c as MissileData, 11000, 350, -300, 300, true);
    const z120d = launchZone(catalog.aim120d as MissileData, 11000, 350, -300, 300, true);
    expect(z120d.rMax).toBeGreaterThan(z120c.rMax * 1.25);
    expect(z120d.rNe).toBeGreaterThan(z120c.rNe * 1.2);
  });

  it('PL-15 and R-77M fire a boost pulse, coast unpowered, then re-ignite a second terminal pulse', () => {
    for (const id of ['pl15', 'r77m']) {
      const data = catalog[id] as MissileData;
      expect(isDualPulse(missileProfile(data)), id).toBe(true);
      const b = new Battlespace(), owner = jet(b, 'j20', 0, 0, 0, 0, 10000), tgt = jet(b, 'f16c', 1, 60000, 0, Math.PI, 10000);
      const station = owner.ac.stores.stations.find((s) => s.weapon !== null)!;
      const m = b.launch(owner, tgt, data, station, { cuePosition: tgt.curr.pos.clone(), cueVelocity: new Vec3(-250, 0, 0) });
      let sawBoost = false, sawCoast = false, sawPulse2 = false;
      for (let t = 0; t < 20; t += DT) {
        m.step(DT, b);
        if (m.motorOn && !sawCoast) sawBoost = true;
        if (sawBoost && !m.motorOn) sawCoast = true;
        if (sawCoast && m.motorOn) { sawPulse2 = true; break; }
      }
      expect({ id, sawBoost, sawCoast, sawPulse2 }).toEqual({ id, sawBoost: true, sawCoast: true, sawPulse2: true });
    }
  });

  it('keeps WVR IR missile envelopes realistically bounded (no 45 km Sidewinder)', () => {
    const z9xLowHead = launchZone(catalog.aim9x as MissileData, 3000, 260, -250, 250, false);
    const z9xLowTail = launchZone(catalog.aim9x as MissileData, 3000, 260, 250, 250, false);
    const z9xHighHead = launchZone(catalog.aim9x as MissileData, 11000, 350, -300, 300, false);
    const zr73LowHead = launchZone(catalog.r73 as MissileData, 3000, 260, -250, 250, false);
    expect(z9xLowTail.rMax).toBeGreaterThan(7000); expect(z9xLowTail.rMax).toBeLessThan(14000);
    expect(z9xLowHead.rMax).toBeLessThan(27000);
    expect(z9xHighHead.rMax).toBeLessThan(35000);
    expect(zr73LowHead.rMax).toBeLessThan(z9xLowHead.rMax);
  });
});

describe('5. GNSS/INS midcourse drift & jamming (air-to-air & air-to-ground)', () => {
  it('ARH missiles continue autonomous INS/GPS-INS midcourse after datalink drop, with GPS-INS drifting far less unless GNSS-jammed', () => {
    const flyAutonomous = (weaponId: 'aim120c' | 'aim120d', jam: boolean) => {
      const b = new Battlespace(), owner = jet(b, 'f22a', 0, 0, 0, 0, 9000), tgt = jet(b, 'su27', 1, 32000, 0, Math.PI, 9000);
      if (jam) b.addSam('sa11', 1, 12000, 0, Math.PI, catalog['9m317'] as MissileData, owner.ac.world);
      owner.sensors.setRadar(false);
      const station = owner.ac.stores.stations.find((s) => s.weapon !== null)!;
      const m = b.launch(owner, tgt, catalog[weaponId] as MissileData, station, {
        cuePosition: tgt.curr.pos.clone(),
        cueVelocity: tgt.curr.quat.rotate(tgt.curr.vel),
      });
      run(b, 8);
      return { m, drift: m.insDrift_m, jammed: m.gnssJammed, linkReleased: m.linkReleased, guidance: m.guidance };
    };
    const ins = flyAutonomous('aim120c', false);
    const gpsClear = flyAutonomous('aim120d', false);
    const gpsJammed = flyAutonomous('aim120d', true);
    // Neither dies to the old 3 s cliff
    expect(ins.guidance).toBe('memory'); expect(ins.linkReleased).toBe(true);
    expect(gpsClear.guidance).toBe('memory'); expect(gpsClear.linkReleased).toBe(true);
    // Clear GPS-INS drifts dramatically less than pure INS; GNSS jamming degrades GPS-INS back to INS drift
    expect(gpsClear.drift).toBeLessThan(ins.drift * 0.35);
    expect(gpsJammed.jammed).toBe(true);
    expect(gpsJammed.drift).toBeGreaterThan(gpsClear.drift * 2.5);
  });

  it('A/G GPS bombs accumulate INS drift inside SA-11 GNSS jamming, and winged LS-6 glides much farther than JDAM', () => {
    const striker = (b: Battlespace, id: string, loadout: string, alt: number, V = 250) => {
      const ac = new Aircraft(loadAircraftData(id));
      ac.loadStores(loadout, catalog);
      const tr = trimLevel(ac, { alt, V, heading: 0 });
      ac.spawn({ pos: [0, 0, -alt], V, heading: 0, alpha: tr.alpha, power: tr.power, u: tr.u });
      const cmd = { ...neutralCommand(), throttle: tr.lever };
      return b.add(ac, 0, id, { command: () => cmd });
    };
    // GNSS jamming test on GBU-31
    const bJam = new Battlespace(), f16 = striker(bJam, 'f16c', 'JDAM strike', 8000);
    bJam.addSam('sa11', 1, 10000, 0, Math.PI, catalog['9m317'] as MissileData, f16.ac.world);
    const depot = bJam.ground.addTarget({ kind: 'warehouse', north: 10000, east: 0 }, f16.ac.world.terrain);
    const rel = bJam.ground.release(f16, undefined, 'gbu31', depot);
    expect(rel.ok).toBe(true);
    const bomb = rel.bomb!;
    let maxDrift = 0, wasJammed = false;
    for (let t = 0; t < 60 && !bomb.dead; t += DT) { bJam.step(DT); wasJammed ||= bomb.gnssJammed; maxDrift = Math.max(maxDrift, bomb.insDrift_m); }
    expect(wasJammed).toBe(true);
    expect(maxDrift).toBeGreaterThan(10);

    // Glide range comparison: LS-6 (L/D = 9) vs GBU-31 (L/D = 2.6) from 10 km alt aiming 42 km ahead
    const glideReach = (acId: string, loadout: string, weaponId: string) => {
      const b = new Battlespace(), p = striker(b, acId, loadout, 10000, 260);
      const bay = p.ac.stores.bays.find((x) => x.id === 'main');
      if (bay) { bay.want = 1; bay.open = 1; }
      const t = b.ground.addTarget({ kind: 'warehouse', north: 42000, east: 0 }, p.ac.world.terrain);
      const r = b.ground.release(p, undefined, weaponId, t);
      expect(r.ok, r.reason).toBe(true);
      const store = r.bomb!;
      for (let time = 0; time < 190 && !store.dead; time += DT) b.step(DT);
      return store.pos.x;
    };
    const ls6Dist = glideReach('j20', 'strike', 'ls6');
    const gbu31Dist = glideReach('f16c', 'JDAM strike', 'gbu31');
    expect(ls6Dist).toBeGreaterThan(35000);
    expect(ls6Dist).toBeGreaterThan(gbu31Dist * 1.4);
  });
});

describe('6. Full-envelope 4th-gen IR LOAL (external & internal)', () => {
  it('enables LOAL on external AIM-9X (F-16C) while keeping 3rd-gen R-73 (Su-27) normal-only, and allows over-the-shoulder LOAL', () => {
    const b = new Battlespace(), f16 = jet(b, 'f16c', 0), su27 = jet(b, 'su27', 0, 0, 500);
    f16.weapons.select('aim9x');
    expect(f16.weapons.launchModes).toEqual(['normal', 'loal']);
    expect(f16.weapons.setLaunchMode('loal')).toBe(true);

    su27.weapons.select('r73');
    expect(su27.weapons.launchModes).toEqual(['normal']);
    expect(su27.weapons.setLaunchMode('loal')).toBe(false);

    // Over-the-shoulder LOAL cue at 120 deg off-nose via wingman datalink (beyond 90 deg seeker gimbal, within 150 deg LOAL limit)
    const mate = jet(b, 'f16c', 0, -10000, 4330, 0);
    const behind = jet(b, 'su27', 1, -2500, 4330, Math.PI);
    f16.sensors.setRadar(false); f16.sensors.hmdOn = false;
    scan(b, 3);
    f16.sensors.source = 'datalink'; f16.sensors.selectedId = behind.id;
    expect(mate.sensors.track(behind.id)?.radar).toBe(true);
    expect(f16.weapons.candidate(b, undefined, behind, behind.id).ready).toBe(true);
  });

  it('launches AIM-9X LOAL beyond IR seeker range via radar/IRST cue, flies midcourse with zero RWR, and hands over to IIR', () => {
    const b = new Battlespace(), f16 = jet(b, 'f16c', 0, 0, 0, 0, 5000), tgt = jet(b, 'su27', 1, 10500, 0, Math.PI, 5000);
    scan(b, 2);
    f16.sensors.lock = tgt; scan(b, 0.5);
    f16.weapons.select('aim9x');
    // Beyond normal head-on IR seeker range (~5 km at 5 km alt) -> normal fails, LOAL succeeds!
    expect(f16.weapons.candidate(b).ready).toBe(false);
    expect(f16.weapons.setLaunchMode('loal')).toBe(true);
    expect(prepare(b, f16)).toBe(true);
    expect(f16.weapons.request(b)).toBe(true);
    b.step(DT);
    const m = b.missiles[0];
    expect(m.launchMode).toBe('loal');
    run(b, 0.3);
    expect(m.guidance).toBe('midcourse');
    expect(b.incoming(tgt)).toHaveLength(0); // IR LOAL never radiates RF!

    let handedOver = false;
    for (let t = 0; t < 18 && !m.dead; t += DT) {
      b.step(DT);
      expect(b.incoming(tgt)).toHaveLength(0);
      if (m.guidance === 'infrared') { handedOver = true; break; }
    }
    expect(handedOver).toBe(true);
    expect(m.transitions.some((tr) => tr.from === 'midcourse' && tr.to === 'infrared')).toBe(true);
  });

  it('F-22A launches AIM-9X over-the-shoulder at 120 deg via HMD LOAL from internal side bay, whips around, and acquires target', () => {
    const b = new Battlespace(), f22 = jet(b, 'f22a', 0, 0, 0, 0, 4000);
    f22.ac.stores.upgrades.hmd = true;
    f22.sensors.setRadar(false); f22.sensors.hmdOn = true;
    // Target 120 deg off right shoulder at 2.4 km, moving same direction (staying in aft-right hemisphere)
    const tgt = jet(b, 'su27', 1, 2400 * Math.cos(120 * DEG), 2400 * Math.sin(120 * DEG), 0, 4000);
    const cue = Vec3.sub(tgt.curr.pos, f22.curr.pos).normalize();
    f22.sensors.lookDirection.copy(cue);
    f22.weapons.select('aim9x');
    expect(f22.weapons.setLaunchMode('loal')).toBe(true);
    expect(prepare(b, f22)).toBe(true);
    expect(f22.weapons.solution(b).ready).toBe(true);
    expect(f22.weapons.request(b)).toBe(true);
    // Simulate pilot releasing freeLook while F-22 side bay opens (0.4 s): latched cue must still send missile over-the-shoulder!
    f22.sensors.lookDirection.set(1, 0, 0);
    for (let i = 0; i < 2 / DT && b.missiles.length === 0; i++) b.step(DT);
    expect(b.missiles).toHaveLength(1);
    const m = b.missiles[0];
    // Launch cueDirection must preserve the ~120 deg over-the-shoulder bearing, not clamp to 85 deg
    const initialOffAxis = Math.acos(m.initialDirection.x) / DEG;
    expect(initialOffAxis).toBeGreaterThan(105);
    let acquired = false;
    for (let t = 0; t < 10 && !m.dead; t += DT) {
      b.step(DT);
      if (m.guidance === 'infrared' && m.target === tgt) { acquired = true; break; }
    }
    expect(acquired).toBe(true);
  });
});

describe('7. FPA imaging IR seekers & IR propagation physics', () => {
  it('uncaps afterburner IR lock range, models altitude Beer-Lambert attenuation, cloud opacity, look-down clutter, and solar glare', () => {
    const b = new Battlespace(), target = jet(b, 'f16c', 1, 5000, 0, 0, 5000);
    const from5km = new Vec3(0, 0, -5000);
    const w9x = catalog.aim9x as MissileData, p9x = missileProfile(w9x);
    const wr73 = catalog.r73 as MissileData, pr73 = missileProfile(wr73);

    // Mil vs full AB tail aspect (uncapped above 2.5)
    const milRange = seekerRange(w9x, p9x, target, from5km);
    target.ac.engines.forEach((e) => e.reset(100));
    target.controller = { command: () => ({ ...neutralCommand(), throttle: target.ac.data.propulsion.throttle.max }) };
    b.step(DT);
    const abRange = seekerRange(w9x, p9x, target, from5km);
    expect(abRange).toBeGreaterThan(milRange * 1.75);

    // Altitude attenuation: 12 km dry air >> sea level humid air
    expect(irAtmosphericFactor(new Vec3(0, 0, -12000), new Vec3(5000, 0, -12000)))
      .toBeGreaterThan(irAtmosphericFactor(new Vec3(0, 0, -200), new Vec3(5000, 0, -200)) * 1.5);

    // Dense cloud layer blocks IR missile seeker
    target.ac.world.clouds = { base_m: 4000, thickness_m: 2000, coverage: 1 };
    expect(seekerRange(w9x, p9x, target, from5km)).toBe(0);
    target.ac.world.clouds = undefined;

    // Look-down ground clutter degrades legacy R-73 more than FPA AIM-9X
    target.ac.spawn({ pos: [5000, 0, -500], V: 220, heading: 0 }); target.resync();
    const levelFrom = new Vec3(0, 0, -500), highFrom = new Vec3(0, 0, -3000);
    const r73Ratio = seekerRange(wr73, pr73, target, highFrom) / seekerRange(wr73, pr73, target, levelFrom);
    const aim9xRatio = seekerRange(w9x, p9x, target, highFrom) / seekerRange(w9x, p9x, target, levelFrom);
    expect(r73Ratio).toBeLessThan(aim9xRatio);

    // Solar glare: sun directly behind target blinds legacy R-73 while dual-band FPA AIM-9X keeps reduced lock
    target.ac.spawn({ pos: [4000, 0, -5000], V: 220, heading: 0 }); target.resync();
    const sunFrom = new Vec3(0, 0, -3000);
    const los = Vec3.sub(target.curr.pos, sunFrom).normalize();
    target.ac.world.sunDirection = [los.x, los.y, los.z];
    expect(seekerRange(wr73, pr73, target, sunFrom)).toBe(0);
    expect(seekerRange(w9x, p9x, target, sunFrom)).toBeGreaterThan(0);
    target.ac.world.sunDirection = undefined;
  });

  it('FPA imaging ignores single flares against an afterburning jet, but saturates into memory under idle + dense flare salvo (never decoy)', () => {
    const scenario = (afterburner: boolean, bursts: number) => {
      const b = new Battlespace(), shooter = jet(b, 'f16c', 0), target = jet(b, 'f16c', 1, 2200, 0, 0);
      if (afterburner) {
        target.ac.engines.forEach((e) => e.reset(100));
        target.controller = { command: () => ({ ...neutralCommand(), throttle: target.ac.data.propulsion.throttle.max }) };
      } else {
        target.ac.engines.forEach((e) => e.reset(0));
        target.controller = { command: () => ({ ...neutralCommand(), throttle: 0 }) };
      }
      b.updateSensors(); shooter.weapons.select('aim9x');
      expect(prepare(b, shooter)).toBe(true); shooter.weapons.request(b); b.step(DT);
      const m = b.missiles[0];
      for (let i = 0; i < 8 / DT && Vec3.sub(m.pos, target.curr.pos).length() > 1100 && !m.dead; i++) b.step(DT);
      for (let k = 0; k < bursts; k++) {
        target.countermeasures.cooldown = 0;
        target.countermeasures.release(b, 'flare');
      }
      let obscured = false, decoyed = false;
      for (let i = 0; i < 0.5 / DT && !m.dead; i++) {
        b.step(DT);
        if (m.transitions.some((t) => t.reason === 'image-obscured')) obscured = true;
        if (m.guidance === 'decoy') decoyed = true;
      }
      return { obscured, decoyed };
    };
    const abSingle = scenario(true, 1);
    const idleSalvo = scenario(false, 3);
    expect(abSingle.obscured).toBe(false);
    expect(abSingle.decoyed).toBe(false);
    expect(idleSalvo.obscured).toBe(true);
    expect(idleSalvo.decoyed).toBe(false);
  });
});
