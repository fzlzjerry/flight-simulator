import { describe, expect, it } from 'vitest';
import { Battlespace, type AircraftEntity } from '../src/sim/combat/Battlespace';
import { Tanker, type RefuelPoint } from '../src/sim/combat/Tanker';
import { Vec3 } from '../src/sim/math/vec3';
import { jet } from './helpers/combat';

const DT = 1 / 60;
/**
 * Hold the receiver (kinematically) with its refuelling point at `local` in the tanker frame, moving with it plus `rel`:
 * where the tanker will be after its next step (the battle steps the aircraft, then the tanker).
 */
function hold(t: Tanker, e: AircraftEntity, local: Vec3, rel = new Vec3()) {
  const fit = e.ac.data.avionics!.refuelling!;
  e.curr.quat.copy(t.quat);
  const point = t.toWorld(local).addScaled(t.vel, DT);
  e.curr.pos.copy(point).sub(e.curr.quat.rotate(Vec3.sub(Vec3.from(fit.pos_m), e.ac.massModel.cg)));
  e.curr.vel.copy(e.curr.quat.rotateInverse(t.quat.rotate(rel).add(t.vel)));
}
function setup(id: string, alt = 6000) {
  const b = new Battlespace(), e = jet(b, id, 0, -2000, 0, 0, alt);
  e.ac.massModel.setFuelFraction(0.3);
  const t = b.addTanker(0, 0, 0, alt, 0);
  return { b, e, t };
}
const step = (b: Battlespace, t: Tanker, s: number, each: () => void) => { for (let i = 0; i < Math.round(s / DT); i++) { each(); t.step(DT, b); } };

describe('air-to-air refuelling', () => {
  it('reserves the boom for one receiver and releases it after the owner leaves the world', () => {
    const { b, e, t } = setup('f16c'), other = jet(b, 'f16c', 0);
    other.ac.massModel.setFuelFraction(0.3);
    const initial = other.ac.massModel.fuelMass, contact = Tanker.contactPoint('boom');
    step(b, t, 3, () => { hold(t, e, contact); hold(t, other, contact); });
    expect(t.occupancySnapshot()).toEqual({ boom: e.id, left: null, right: null });
    expect(t.links.get(other.id)).toMatchObject({ state: 'busy', rate: 0, reason: 'BUSY' });
    expect(other.ac.massModel.fuelMass).toBe(initial);
    b.aircraft.splice(b.aircraft.indexOf(e), 1);
    step(b, t, 2, () => hold(t, other, contact));
    expect(t.occupancySnapshot().boom).toBe(other.id);
    expect(other.ac.massModel.fuelMass).toBeGreaterThan(initial);
    other.ac.massModel.setFuelFraction(1); step(b, t, DT, () => hold(t, other, contact));
    expect(t.boom.occupiedBy).toBeNull();
  });

  it('locks each basket independently and releases the basket of an ejected receiver', () => {
    const { b, e, t } = setup('j20'), other = jet(b, 'j20', 0), third = jet(b, 'j20', 0);
    for (const owner of [other, third]) owner.ac.massModel.setFuelFraction(0.3);
    const left = Vec3.add(Tanker.PODS.left, Tanker.TRAIL), right = Vec3.add(Tanker.PODS.right, Tanker.TRAIL);
    const meet = () => { hold(t, e, left, new Vec3(1, 0, 0)); hold(t, other, left, new Vec3(1, 0, 0)); hold(t, third, right, new Vec3(1, 0, 0)); };
    step(b, t, 0.1, meet);
    expect(t.occupancySnapshot()).toEqual({ boom: null, left: e.id, right: third.id });
    expect(t.links.get(other.id)).toMatchObject({ state: 'busy', rate: 0 });
    e.ejected = true; step(b, t, 0.1, meet);
    expect(t.occupancySnapshot()).toEqual({ boom: null, left: other.id, right: third.id });
  });

  it('gates replica fuel flow on the received port owner, including revocation', () => {
    const { b, e, t } = setup('f16c'), contact = Tanker.contactPoint('boom');
    const initial = e.ac.massModel.fuelMass, rep = () => { hold(t, e, contact); t.stepReplica(DT, b); };
    t.applyOccupancy({ boom: -1, left: null, right: null });
    rep(); expect(t.links.get(e.id)?.state).toBe('busy');
    t.applyOccupancy({ boom: null, left: null, right: null });
    for (let i = 0; i < 2 / DT; i++) rep();
    expect(e.ac.massModel.fuelMass).toBe(initial); expect(t.boom.occupiedBy).toBeNull();
    t.applyOccupancy({ boom: e.id, left: null, right: null });
    rep(); expect(e.ac.massModel.fuelMass).toBeGreaterThan(initial);
    const released = e.ac.massModel.fuelMass;
    t.applyOccupancy({ boom: null, left: null, right: null });
    rep(); expect(e.ac.massModel.fuelMass).toBe(released);
  });

  it('lets the host reserve a remote receiver’s port without filling its replica', () => {
    const { b, e, t } = setup('f16c'), initial = e.ac.massModel.fuelMass;
    e.driver = { place: () => false };
    step(b, t, 3, () => hold(t, e, Tanker.contactPoint('boom')));
    expect(t.boom.occupiedBy).toBe(e.id); expect(e.ac.massModel.fuelMass).toBe(initial);
    e.ejected = true; step(b, t, DT, () => {});
    expect(t.boom.occupiedBy).toBeNull(); expect(t.links.has(e.id)).toBe(false);
  });
  it('boom: steady in the envelope, the operator plugs in after 1.5 s and fuel flows at ~1400 kg/min; out of limits, it disconnects', () => {
    const { b, e, t } = setup('f16c');
    const contact = Tanker.contactPoint('boom'), fuel0 = e.ac.massModel.fuelMass;
    step(b, t, 1.2, () => hold(t, e, contact));
    expect(t.links.get(e.id)!.state).toBe('approach');
    step(b, t, 0.5, () => hold(t, e, contact));
    const link = t.links.get(e.id)!;
    expect(link.state).toBe('contact');
    step(b, t, 30, () => hold(t, e, contact));
    expect(e.ac.massModel.fuelMass - fuel0).toBeGreaterThan(650);
    expect(e.ac.massModel.fuelMass - fuel0).toBeLessThan(720);
    expect(Math.abs(link.forward) + Math.abs(link.up) + Math.abs(link.right)).toBeLessThan(0.01);
    // 5 m forward of the contact point: past the boom's shortest extension
    step(b, t, 0.2, () => hold(t, e, Vec3.add(contact, new Vec3(5, 0, 0))));
    expect(link.state).toBe('disconnect'); expect(link.reason).toBe('LIMITS DISCONNECT');
  });
  it('drogue: the probe flown into the basket at 1.5 m/s connects; pushed in 2 m it takes fuel; dropping back pulls it out', () => {
    const { b, e, t } = setup('j20');
    const side: RefuelPoint = 'right', trail = Vec3.add(Tanker.PODS[side], Tanker.TRAIL);
    let x = -1.5;
    step(b, t, 2, () => { x += 1.5 * DT; hold(t, e, Vec3.add(trail, new Vec3(Math.min(x, 2), 0, 0)), new Vec3(x < 2 ? 1.5 : 0, 0, 0)); });
    const link = t.links.get(e.id)!;
    expect(link.point).toBe(side);
    expect(link.state).toBe('contact');
    const fuel0 = e.ac.massModel.fuelMass;
    step(b, t, 20, () => hold(t, e, Vec3.add(trail, new Vec3(2, 0, 0))));
    expect(e.ac.massModel.fuelMass - fuel0).toBeCloseTo(300, -1);
    expect(t.drogues.right.connected).toBe(true);
    step(b, t, 0.2, () => hold(t, e, Vec3.add(trail, new Vec3(-1, 0, 0))));
    expect(link.state).toBe('disconnect'); expect(link.reason).toBe('PROBE OUT · DROPPED BACK');
  });
  it('a probe arriving too fast does not connect; a receiver without refuelling gets no link', () => {
    const { b, e, t } = setup('su57');
    const trail = Vec3.add(Tanker.PODS.left, Tanker.TRAIL);
    let x = -2;
    step(b, t, 0.6, () => { x += 6 * DT; hold(t, e, Vec3.add(trail, new Vec3(x, 0, 0)), new Vec3(6, 0, 0)); });
    expect(t.links.get(e.id)!.state).toBe('approach');
    expect(t.links.get(e.id)!.reason).toBe('TOO FAST INTO THE BASKET');
    const s = setup('su27');
    step(s.b, s.t, 1, () => hold(s.t, s.e, Tanker.contactPoint('boom')));
    expect(s.t.links.size).toBe(0);
  });
  it('flying into the tanker wrecks the receiver; the tanker flies its racetrack', () => {
    const { b, e, t } = setup('f16c');
    step(b, t, 0.1, () => hold(t, e, new Vec3(-5, 0, 0)));
    expect(e.ac.damage.destroyed || e.ac.damage.severity === 'critical').toBe(true);
    expect(b.events.some((ev) => ev.kind === 'collision' && ev.target === t.id)).toBe(true);
    const lone = new Battlespace().addTanker(0, 0, 0, 6000, 0, 200);
    const w = new Battlespace();
    for (let i = 0; i < (200 + 150) / DT; i++) lone.step(DT, w);
    expect(Math.cos(lone.heading)).toBeLessThan(-0.99); // turned about
    expect(lone.pos.y).toBeGreaterThan(15000); // a 25° turn at 200 m/s: ~8.8 km radius
  });
});
