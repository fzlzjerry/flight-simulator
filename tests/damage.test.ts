import { describe, expect, it } from 'vitest';
import { Aircraft } from '../src/sim/Aircraft';
import { DamageState } from '../src/sim/combat/Damage';
import { Battlespace } from '../src/sim/combat/Battlespace';
import { allAircraftIds, loadAircraftData } from './helpers/load';
import { Vec3 } from '../src/sim/math/vec3';
import { newBodyState } from '../src/sim/body/RigidBody6DOF';
import { neutralCommand } from '../src/sim/control';
import { jet, run, DT } from './helpers/combat';

describe('spatial aircraft damage', () => {
  it('avionics failure alone is not destruction; one bottle selects exactly one fire', () => {
    const d = new DamageState(loadAircraftData('su57'));
    d.hitModule('avionics', 1);
    expect(d.destroyed).toBe(false); expect(d.radarHealth).toBe(0); expect(d.avionicsDegraded).toBe(true);
    d.module('engine0').fire = 0.4; d.module('fuel').fire = 0.8;
    expect(d.extinguish('missing')).toBe(false); expect(d.extinguishers).toBe(2);
    expect(d.extinguish()).toBe(true); expect(d.module('engine0').fire).toBe(0.4); expect(d.module('fuel').fire).toBe(0);
    d.module('fuel').fire = 1;
    expect(d.extinguish('engine0')).toBe(true); expect(d.module('fuel').fire).toBe(1);
  });
  it('wing lift asymmetry reverses under negative lift; separation sheds mass, inertia and local LEVCON', () => {
    const ac = new Aircraft(loadAircraftData('su57'));
    const delta = (a: number) => {
      ac.spawn({ pos: [0, 0, -3000], V: 180, heading: 0, alpha: a });
      const clean = ac.forces.aeroM.x;
      ac.damage.hitModule('leftWing', 0.5); ac.observe(0);
      return ac.forces.aeroM.x - clean;
    };
    expect(delta(0.12)).toBeLessThan(0); expect(delta(-0.15)).toBeGreaterThan(0);
    const m = ac.massModel.mass, i = ac.massModel.inertia.e[0], fuel = ac.massModel.fuelMass;
    ac.freezeFuel = true; ac.damage.hitModule('leftWing', 1); ac.step(DT, neutralCommand());
    expect(ac.damage.effectorScale('levcon_L')).toBe(0); expect(ac.damage.effectorScale('levcon_R')).toBe(1);
    expect(ac.massModel.mass).toBeLessThan(m); expect(ac.massModel.inertia.e[0]).toBeLessThan(i);
    expect(ac.massModel.cg.y).toBeGreaterThan(0);
    ac.spawn({ pos: [0, 0, -3000], V: 180, heading: 0 });
    expect(ac.massModel.fuelMass).toBeCloseTo(fuel); expect(ac.massModel.mass).toBeCloseTo(m);
  });
  it('hydraulic failure removes physical nozzle vectoring, not just command authority', () => {
    const ac = new Aircraft(loadAircraftData('f22a')); ac.spawn({ pos: [0, 0, -3000], V: 180, heading: 0 });
    const i = ac.effIndex.get(ac.engines[0].data.tvc!.pitchEffector!)!;
    ac.effPos[i] = 0.25; ac.observe(0);
    expect(Math.abs(ac.thrustDirection(0, new Vec3()).z)).toBeGreaterThan(0.1);
    const fz = ac.forces.thrustF.z;
    ac.damage.hitModule('controls', 1); ac.observe(0);
    expect(ac.thrustDirection(0, new Vec3())).toEqual(ac.engines[0].axis);
    expect(ac.forces.thrustF.z).not.toBeCloseTo(fz, 1);
  });
  it('creates valid body-space parts for every aircraft', () => {
    for (const id of allAircraftIds()) {
      const d = new DamageState(loadAircraftData(id));
      expect(d.modules.length).toBeGreaterThanOrEqual(9);
      expect(d.severity).toBe('intact');
      for (const p of d.modules) {
        expect(p.pos.toArray().every(Number.isFinite)).toBe(true);
        expect(p.half.toArray().every((v) => v > 0)).toBe(true);
      }
    }
  });
  it('has no shared health pool: several local hits do not kill an otherwise flyable plane', () => {
    const d = new DamageState(loadAircraftData('su27'));
    for (const part of ['engine0', 'leftWing', 'fuel', 'controls']) d.hitModule(part, 0.4);
    expect(d.health('fuselage')).toBe(1); expect(d.health('cockpit')).toBe(1);
    expect(d.destroyed).toBe(false); expect(d.health('rightWing')).toBe(1);
    expect(d.engineScale(1)).toBe(1);
  });
  it('an engine failure leaves the other engine and controls usable; both engines out is severe, not dead', () => {
    const d = new DamageState(loadAircraftData('su27'));
    d.hitModule('engine0', 1);
    expect(d.engineScale(0)).toBe(0); expect(d.engineScale(1)).toBe(1);
    expect(d.effectorScale('stab_R')).toBe(1); expect(d.destroyed).toBe(false);
    d.hitModule('engine1', 1);
    expect(d.severity).toBe('severe'); expect(d.destroyed).toBe(false);
  });
  it('a blast at the outer left wing removes that wing without damaging the opposite wing or cockpit', () => {
    const d = new DamageState(loadAircraftData('f16c'));
    const wing = d.module('leftWing');
    const hits = d.blast(wing.pos.clone().add(new Vec3(0, -wing.half.y * 0.8, 0)), 1.5, 2);
    expect(hits).toContain('leftWing'); expect(d.module('leftWing').detached).toBe(true);
    expect(d.health('rightWing')).toBe(1); expect(d.health('cockpit')).toBe(1);
    expect(d.severity).toBe('severe'); expect(d.destroyed).toBe(false);
    expect(d.effectorScale('ail_L')).toBe(0); expect(d.effectorScale('ail_R')).toBe(1);
  });
  it('fires develop over time; extinguisher use is finite and never repairs damaged parts', () => {
    const d = new DamageState(loadAircraftData('f16c'));
    d.hitModule('engine0', 0.7);
    expect(d.module('engine0').fire).toBeGreaterThan(0);
    const before = d.health('engine0');
    d.step(2, 1000, 1, 200);
    expect(d.health('engine0')).toBeLessThan(before);
    expect(d.fireFuelRate).toBeGreaterThan(0);
    expect(d.extinguish()).toBe(true); expect(d.extinguishers).toBe(1);
    const health = d.health('engine0'); d.step(2, 1000, 1, 200);
    expect(d.health('engine0')).toBe(health); expect(d.extinguish()).toBe(false);
    d.module('fuel').fire = 1; expect(d.extinguish()).toBe(true);
    d.module('fuel').fire = 1; expect(d.extinguish()).toBe(false);
    d.step(1, 0, 1, 200); expect(d.module('fuel').fire).toBe(0);
    d.reset(); expect(d.severity).toBe('intact'); expect(d.extinguishers).toBe(2);
  });
  it('damage acts through forces, engine output and fuel integration; respawn restores every module', () => {
    const clean = new Aircraft(loadAircraftData('f16c')), hurt = new Aircraft(loadAircraftData('f16c'));
    for (const ac of [clean, hurt]) ac.spawn({ pos: [0, 0, -3000], heading: 0, V: 220, alpha: 0.08, power: 50 });
    hurt.damage.hitModule('leftWing', 0.6); hurt.damage.hitModule('engine0', 0.6); hurt.damage.hitModule('fuel', 0.7);
    const s = newBodyState(); clean.readState(s);
    const a = { F: new Vec3(), M: new Vec3() }, b = { F: new Vec3(), M: new Vec3() };
    clean.computeForces(s, clean.effPos, a, null); hurt.computeForces(s, hurt.effPos, b, null);
    expect(b.F.x).toBeLessThan(a.F.x); expect(b.F.z).toBeGreaterThan(a.F.z);
    expect(b.M.x).not.toBeCloseTo(a.M.x, 2);
    for (let i = 0; i < 240; i++) {
      clean.step(DT, { ...neutralCommand(), throttle: 1 }); hurt.step(DT, { ...neutralCommand(), throttle: 1 });
    }
    expect(hurt.engines[0].thrust).toBeLessThan(clean.engines[0].thrust * 0.6);
    expect(hurt.massModel.fuelMass).toBeLessThan(clean.massModel.fuelMass - 3);
    hurt.spawn({ pos: [0, 0, -3000], V: 220, heading: 0 });
    expect(hurt.damage.severity).toBe('intact'); expect(hurt.damage.leakRate).toBe(0);
  });
  it('damaged controls narrow the roll-rate and g envelope the fly-by-wire delivers (it no longer trims the loss away)', () => {
    const b = new Battlespace(), own = jet(b, 'f16c', 0);
    run(b, 0.1);
    const healthy = { p: own.ac.fcs.pMax(own.ac.obs), n: own.ac.fcs.nzMaxNow(own.ac.obs) };
    own.ac.damage.hitModule('controls', 0.7); run(b, 0.1);
    expect(own.ac.fcs.pMax(own.ac.obs)).toBeLessThan(0.6 * healthy.p);
    expect(own.ac.fcs.nzMaxNow(own.ac.obs)).toBeLessThan(0.65 * healthy.n);
    own.ac.damage.reset(); run(b, 0.1);
    expect(own.ac.fcs.pMax(own.ac.obs)).toBeCloseTo(healthy.p, 6);
  });
  it('severed wings shed their own external stores, leaving the other stations loaded', () => {
    const b = new Battlespace(), e = jet(b, 'f16c', 0);
    e.ac.damage.hitModule('leftWing', 1); b.step(DT);
    expect(e.ac.stores.stations.find((s) => s.id === 'tipL')!.weapon).toBeNull();
    expect(e.ac.stores.stations.find((s) => s.id === 'tipR')!.weapon).not.toBeNull();
  });
  it('critical/severe hits award no immediate kill; a subsequent crash receives one destruction credit', () => {
    const b = new Battlespace(), attacker = jet(b, 'f16c', 0), target = jet(b, 'f16c', 1, 5000);
    target.ac.spawn({ pos: [5000, 0, -25], V: 220, heading: 0, pitch: -0.15, alpha: 0, power: 0 });
    target.resync(); target.ac.damage.hitModule('engine0', 1);
    target.lastDamage = { owner: attacker, weapon: 'aim9x', time: b.time };
    b.step(DT);
    expect(target.alive).toBe(true); expect(attacker.kills).toBe(0);
    expect(b.events.some((e) => e.kind === 'severe')).toBe(true);
    run(b, 3);
    expect(target.ac.crashed).toBe(true); expect(attacker.kills).toBe(1);
    run(b, 1); expect(b.events.filter((e) => e.kind === 'kill')).toHaveLength(1);
  });
});
