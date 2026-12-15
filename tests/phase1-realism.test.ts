import { describe, expect, it } from 'vitest';
import { Aircraft } from '../src/sim/Aircraft';
import { Battlespace } from '../src/sim/combat/Battlespace';
import { Parachute } from '../src/sim/combat/Parachute';
import { PilotPhysiology } from '../src/sim/PilotPhysiology';
import { defaultWorld } from '../src/sim/World';
import { Vec3 } from '../src/sim/math/vec3';
import { weatherTransmission } from '../src/sim/CloudVisibility';
import { WeatherFront } from '../src/sim/weather/Weather';
import { irToward, rcsToward } from '../src/sim/combat/signature';
import { launchZone } from '../src/sim/combat/LaunchZone';
import { missileMaxLateralAccel, missileMotorState } from '../src/sim/combat/missileFlight';
import { instantTurn, vmaxLevel } from '../src/sim/analysis/performance';
import { buildProceduralAircraft } from '../src/render/aircraft/ProceduralAircraft';
import type { MissileData } from '../src/sim/data/weaponSchema';
import { neutralCommand } from '../src/sim/control';
import { G0, RAD } from '../src/sim/units';
import { loadAircraftData, loadWeapons } from './helpers/load';
import { jet, prepare, run } from './helpers/combat';
import { trimmedAircraft, fly } from './helpers/sim';

const WEAPONS = loadWeapons();

describe('Phase 1 · Sensors, EW, Weather, IR & Guns', () => {
  it('weather fog/rain attenuates optical, IR, and laser transmission across distance', () => {
    const clear = new WeatherFront({ preset: 'manual', hour: 12, cloudBase_m: 3000, coverage: 0, thickness_m: 400, windFrom_deg: 270 });
    const fog = new WeatherFront({ preset: 'fog', hour: 6, cloudBase_m: 200, coverage: 0.9, thickness_m: 500, windFrom_deg: 270 });
    fog.step(120);
    const from = { x: 0, y: 0, z: -300 };
    const to = { x: 4000, y: 0, z: -300 };
    expect(weatherTransmission(clear, from, to, 'visual')).toBeCloseTo(1, 2);
    expect(weatherTransmission(fog, from, to, 'visual')).toBeLessThan(0.25);
    expect(weatherTransmission(fog, from, to, 'laser')).toBeLessThan(0.5);
    expect(weatherTransmission(fog, from, to, 'ir')).toBeLessThan(0.85);
  });

  it('chaff dropped far outside the radar beam/range gate does not blind distant tracks', () => {
    const b = new Battlespace();
    const shooter = jet(b, 'f16c', 0, 0, 0, 0, 6000);
    const bandit = jet(b, 'su27', 1, 35000, 0, Math.PI, 6000);
    const decoyJet = jet(b, 'su27', 1, 8000, 12000, Math.PI / 2, 6000);
    decoyJet.countermeasures.mode = 'chaff';
    decoyJet.countermeasures.trigger(b);
    run(b, 1.5);
    expect(shooter.sensors.tracks.some((t) => t.targetId === bandit.id)).toBe(true);
  });

  it('towed decoy adds real aerodynamic drag and deploys radar decoy interference', () => {
    const b = new Battlespace();
    const own = jet(b, 'f16c', 0, 0, 0, 0, 5000);
    own.ac.loadStores('air-to-air', WEAPONS, { hmd: true, towed: true });
    expect(own.ac.towedDragArea).toBe(0);
    expect(own.defense.toggleTowed(b)).toBe(true);
    run(b, 2.5);
    expect(own.defense.towedState).toBe('ACTIVE');
    expect(own.ac.towedDragArea).toBeGreaterThan(0.03);
    expect(b.decoys.some((d) => d.kind === 'towed' && d.owner === own)).toBe(true);
  });

  it('continuous AB stage, nozzle thermal inertia, and F-35A vs F-22A AB IR hierarchy hold', () => {
    const f22 = new Aircraft(loadAircraftData('f22a'));
    const f35 = new Aircraft(loadAircraftData('f35a'));
    const aft = new Vec3(-1, 0, 0);
    for (const ac of [f22, f35]) {
      ac.spawn({ pos: [0, 0, -5000], V: 250, heading: 0, power: 100 });
      for (let i = 0; i < 120; i++) ac.step(1 / 60, { ...neutralCommand(), throttle: 1.1 });
    }
    expect(f35.engines[0].abStage).toBeGreaterThan(0.8);
    expect(irToward(f35, aft)).toBeGreaterThan(irToward(f22, aft));
    const hotIr = irToward(f35, aft);
    // Chopping throttle to idle decays nozzle heat gradually via thermal inertia (stays far hotter than cold idle 0.2)
    f35.step(1 / 60, { ...neutralCommand(), throttle: 0 });
    expect(f35.engines[0].nozzleHeat).toBeGreaterThan(0.5);
    expect(irToward(f35, aft)).toBeLessThan(hotIr);
    expect(irToward(f35, aft)).toBeGreaterThan(0.8);
  });

  it('F-35B STOVL conversion penalizes frontal RCS and ventral IR signature', () => {
    const f35b = new Aircraft(loadAircraftData('f35b'));
    f35b.spawn({ pos: [0, 0, -1000], V: 80, heading: 0, power: 50 });
    const front = new Vec3(1, 0, 0);
    const below = new Vec3(0, 0, 1);
    const cleanRcs = rcsToward(f35b, front);
    const cleanIr = irToward(f35b, below);
    f35b.lift!.conv = 1;
    expect(rcsToward(f35b, front)).toBeGreaterThan(cleanRcs + 0.4);
    expect(irToward(f35b, below)).toBeGreaterThan(cleanIr * 1.15);
  });

  it('rotary cannon models spin-up delay and barrel thermal accumulation', () => {
    const b = new Battlespace();
    const own = jet(b, 'f16c', 0, 0, 0, 0, 3000);
    const gun = own.ac.stores.gun!;
    const r0 = gun.rounds;
    // First 0.04 s is inside M61A1 0.08 s rotary spin-up window
    own.gun.trigger = true;
    run(b, 0.04);
    expect(gun.rounds).toBe(r0);
    // Holding trigger past spin-up fires rounds and builds barrel heat
    run(b, 0.6);
    expect(gun.rounds).toBeLessThan(r0 - 20);
    expect(own.gun.heat).toBeGreaterThan(0.05);
  });
});

describe('Phase 1 · Damage, CAT III, Physiology & Ejection Envelope', () => {
  it('nose radome avionics damage degrades and then disables radar, RWR, and ECM', () => {
    const b = new Battlespace();
    const own = jet(b, 'f16c', 0, 0, 0, 0, 6000);
    const foe = jet(b, 'su27', 1, 35000, 0, Math.PI, 6000);
    run(b, 1.5);
    expect(own.sensors.tracks.some((t) => t.targetId === foe.id)).toBe(true);
    own.ac.damage.hitModule('avionics', 0.95);
    own.defense.toggleJammer();
    run(b, 0.5);
    expect(own.ac.damage.radarHealth).toBeLessThanOrEqual(0.15);
    expect(own.sensors.tracks).toHaveLength(0);
    expect(own.sensors.rwr).toHaveLength(0);
    expect(own.defense.jammerActive).toBe(false);
  });

  it('wing and vertical tail damage create asymmetric drag and stability loss', () => {
    const ac = new Aircraft(loadAircraftData('f16c'));
    expect(ac.damage.wingDragArea('left')).toBe(0);
    expect(ac.damage.yawStabilityScale).toBe(1);
    ac.damage.hitModule('leftWing', 0.6);
    ac.damage.hitModule('verticalTail', 0.7);
    expect(ac.damage.wingDragArea('left')).toBeGreaterThan(0.1);
    expect(ac.damage.wingDragArea('right')).toBe(0);
    expect(ac.damage.yawStabilityScale).toBeLessThan(0.7);
  });

  it('F-16C activates CAT III FLCS limits with heavy external stores and respects game-only Cobra lock', () => {
    const ac = new Aircraft(loadAircraftData('f16c'));
    ac.loadStores('JDAM strike', WEAPONS);
    ac.step(1 / 240, { ...neutralCommand(), throttle: 1 });
    expect(ac.fcs.cat3).toBe(true);
    expect(ac.fcs.alphaLimit(0.5, true) * RAD).toBeLessThanOrEqual(18.01);
    ac.fcs.allowGameOnlyLimiterOverride = false;
    expect(ac.fcs.canSwitchLimiterOff).toBe(false);
    // Authentic Cobra-capable jet retains limiter switch-off even when game-only overrides are disabled
    const su27 = new Aircraft(loadAircraftData('su27'));
    su27.fcs.allowGameOnlyLimiterOverride = false;
    expect(su27.fcs.canSwitchLimiterOff).toBe(true);
  });

  it('F-16C reclined seat grants +1G physiology margin and ejection enforces fatal envelopes', () => {
    const standard = new PilotPhysiology(0);
    const f16Seat = new PilotPhysiology(1.0);
    for (let i = 0; i < 400; i++) {
      standard.step(9.0, 0.02);
      f16Seat.step(9.0, 0.02);
    }
    expect(standard.vision.black).toBeGreaterThan(f16Seat.vision.black + 0.3);

    const world = defaultWorld();
    const safe = new Parachute(1, new Vec3(0, 0, -2500), new Vec3(180, 0, 0), new Vec3(0, 0, -1), world);
    const invertedLow = new Parachute(2, new Vec3(0, 0, -30), new Vec3(150, 0, 0), new Vec3(0, 0, 1), world);
    const hyperQ = new Parachute(3, new Vec3(0, 0, -200), new Vec3(400, 0, 0), new Vec3(0, 0, -1), world);
    expect(safe.survived).toBe(true);
    expect(invertedLow.survived).toBe(false);
    expect(hyperQ.survived).toBe(false);
  });
});

describe('Phase 1 · Single-Source APN & Full-Scale BVR Missiles', () => {
  it('enforces live propellant mass burn and strict maxG cap across all missiles', () => {
    for (const id of ['aim9x', 'pl10', 'r73', 'aim120d', 'pl15', '9m317']) {
      const w = WEAPONS[id] as MissileData;
      const start = missileMotorState(w, 0.05);
      const end = missileMotorState(w, 60);
      expect(start.mass_kg).toBeLessThanOrEqual(w.mass_kg);
      expect(end.mass_kg).toBeCloseTo(w.mass_kg - w.motor.propellant_kg, 2);
      const maxAccel = missileMaxLateralAccel(w, 1200, 1000, 0.5);
      expect(maxAccel / G0, `${id} maxG cap`).toBeLessThanOrEqual(w.maxG + 1e-6);
    }
  });

  it('reproduces authentic BVR launch zone hierarchy at high-altitude supersonic launch', () => {
    const rMax = (id: string) => launchZone(WEAPONS[id] as MissileData, 12000, 440, -1, 350).rMax;
    const pl15 = rMax('pl15');
    const aim120d = rMax('aim120d');
    const r77m = rMax('r77m');
    const aim120c = rMax('aim120c');
    const r27er = rMax('r27er');
    expect(pl15).toBeGreaterThan(150_000);
    expect(aim120d).toBeGreaterThan(115_000);
    expect(r77m).toBeGreaterThan(115_000);
    expect(aim120c).toBeGreaterThan(70_000);
    expect(r27er).toBeGreaterThan(68_000);
    expect(pl15).toBeGreaterThan(aim120d);
    expect(aim120d).toBeGreaterThan(aim120c);
  });

  it('alternates left/right missile stations symmetrically and supports J-20 closed-door side rail', () => {
    const b = new Battlespace();
    const f16 = jet(b, 'f16c', 0, 0, 0, 0, 6000);
    const foe = jet(b, 'su27', 1, 25000, 0, Math.PI, 6000);
    run(b, 1.5);
    f16.sensors.lock = foe;
    f16.weapons.select('aim120c');
    expect(prepare(b, f16)).toBe(true);
    const first = f16.weapons.station;
    expect(first).not.toBeNull();
    f16.weapons.request(b);
    run(b, 0.3);
    expect(b.missiles).toHaveLength(1);
    const second = f16.weapons.station;
    expect(second).not.toBeNull();
    expect(Math.sign(first!.pos.y)).toBe(-Math.sign(second!.pos.y));

    const b2 = new Battlespace();
    const j20 = jet(b2, 'j20', 0, 0, 0, 0, 5000);
    const near = jet(b2, 'f16c', 1, 2500, 0, 0, 5000);
    j20.weapons.select('pl10');
    const sideBayId = j20.weapons.station!.bay!;
    j20.weapons.toggleSeeker();
    run(b2, 2.5);
    const bay = j20.ac.stores.bays.find((x) => x.id === sideBayId)!;
    // Closed-door swing-out rail: door closes back to stealth while PL-10 stays locked and ready outside
    expect(bay.open).toBeLessThan(0.05);
    expect(j20.weapons.solution(b2).ready).toBe(true);
    expect(near.alive).toBe(true);
  });
});

describe('Phase 1 · 7-Fighter Aero, Engines, FCS, LEVCON & J-20A Upgrades', () => {
  it('Su-27SM3 fixes unintended M1.697 dry supercruise while reaching M2.3+ in AB with 9G and 96 CM', () => {
    const data = loadAircraftData('su27');
    const ac = new Aircraft(data);
    expect(vmaxLevel(ac, 11000, 50).mach).toBeLessThan(1.06);
    expect(vmaxLevel(ac, 11000, 100).mach).toBeGreaterThan(2.2);
    expect(data.fcs.limits.nzMax).toBe(9);
    expect(data.avionics!.countermeasures.flares + data.avionics!.countermeasures.chaff).toBe(96);
  });

  it('J-20A has WS-15 supercruise, sidestick, differential canard roll, 3D animated bay doors, strong supersonic pull, and no deep-stall lock', () => {
    const data = loadAircraftData('j20');
    const ac = new Aircraft(data);
    expect(data.cockpit?.stick).toBe('side');
    expect(data.fcs.allocation.roll.canard_R).toBeGreaterThan(0);
    expect(data.fcs.allocation.roll.canard_L).toBeLessThan(0);
    expect(data.fcs.limits.alphaMax_deg).toBeGreaterThanOrEqual(35);
    expect(vmaxLevel(ac, 11000, 50).mach).toBeGreaterThan(1.55);
    expect(instantTurn(ac, 9000, 1.2).n).toBeGreaterThan(6.5);

    const proc = buildProceduralAircraft(data);
    const drives = Object.values(proc.nodes).map((n) => n.drive);
    expect(drives).toContain('bay:main');
    expect(drives).toContain('bay:sideL');
    expect(drives).toContain('bay:sideR');

    // Zoom-climb pitch-up and release at 6 km recovers cleanly without settling in a 116° deep stall
    const { ac: z, cmd } = trimmedAircraft('j20', { alt: 6000, V: 220 });
    fly(z, 20, (t) => ({ ...cmd, throttle: t < 6 ? 1.1 : 0.85, pitch: t < 2 ? 0.8 : 0 }));
    expect(z.crashed).toBe(false);
    expect(Math.abs(z.obs.alpha * RAD)).toBeLessThan(20);
  });

  it('Su-57M upgrades to AL-51F1 supercruise and actively allocates LEVCONs in pitch and roll', () => {
    const data = loadAircraftData('su57');
    const ac = new Aircraft(data);
    expect(data.fcs.allocation.pitch.levcon_L).toBeGreaterThan(0);
    expect(data.fcs.allocation.pitch.levcon_R).toBeGreaterThan(0);
    expect(data.fcs.allocation.roll.levcon_L).toBeGreaterThan(0);
    expect(data.fcs.allocation.roll.levcon_R).toBeLessThan(0);
    expect(vmaxLevel(ac, 11000, 50).mach).toBeGreaterThan(1.5);
    expect(vmaxLevel(ac, 11000, 100).mach).toBeGreaterThan(1.95);
  });

  it('F-35B is independently calibrated from F-35A and F-16C/F-22A carry authentic CM inventories', () => {
    const f35a = loadAircraftData('f35a');
    const f35b = loadAircraftData('f35b');
    expect(f35b.calibration?.knobs).not.toEqual(f35a.calibration?.knobs);
    const f16 = loadAircraftData('f16c');
    const f22 = loadAircraftData('f22a');
    expect(f16.avionics!.countermeasures.flares + f16.avionics!.countermeasures.chaff).toBe(120);
    expect(f22.avionics!.countermeasures.flares + f22.avionics!.countermeasures.chaff).toBe(300);
  });
});
