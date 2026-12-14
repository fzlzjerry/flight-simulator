import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { soundParams } from '../src/audio/soundModel';
import { DragChuteView } from '../src/render/aircraft/DragChuteView';
import { WheelRig } from '../src/render/aircraft/WheelRig';
import { buildProceduralAircraft } from '../src/render/aircraft/ProceduralAircraft';
import { FloatingOrigin } from '../src/render/FloatingOrigin';
import { Aircraft } from '../src/sim/Aircraft';
import { newBodyState } from '../src/sim/body/RigidBody6DOF';
import { neutralCommand } from '../src/sim/control';
import { aircraftAeroFeedback } from '../src/sim/feedback/AeroFeedback';
import { Vec3 } from '../src/sim/math/vec3';
import { trimGround, trimLevel } from '../src/sim/trim';
import { DEG } from '../src/sim/units';
import { WindField } from '../src/sim/weather/Wind';
import { allAircraftIds, loadAircraftData } from './helpers/load';
import { DT, fly, trimmedAircraft } from './helpers/sim';

const runway = { north: 0, east: 0, heading: 0 };
const idle = { ...neutralCommand(), throttle: 0, gearDown: true };

function rolling(id: string, speed: number) {
  const ac = new Aircraft(loadAircraftData(id));
  trimGround(ac, runway);
  const s = ac.readState(newBodyState());
  s.quat.rotateInverse(new Vec3(speed, 0, 0), s.vel);
  ac.body.spawn(s);
  ac.observe(0);
  return ac;
}

describe('wind and speed references', () => {
  it.each(allAircraftIds())('%s starts at the requested TAS and drifts with a quartering wind', id => {
    const ac = new Aircraft(loadAircraftData(id));
    const req = { alt: 1000, V: 200, heading: 0.83 };
    const calm = trimLevel(ac, req);
    const { vn, ve } = ac.obs;
    ac.world.wind = new WindField();
    ac.world.wind.registerSource('steady', { velocityAt: (_, out) => out.set(-15, 10, 0) });
    const windy = trimLevel(ac, req);
    expect(windy.converged).toBe(true);
    expect(windy.power).toBeCloseTo(calm.power, 6);
    expect(ac.obs.tas).toBeCloseTo(200, 8);
    expect(ac.obs.vn).toBeCloseTo(vn - 15, 8);
    expect(ac.obs.ve).toBeCloseTo(ve + 10, 8);
  });

  it('starts at rest on the moving surface, not in the air mass, and uses deck speed for steering', () => {
    const ac = new Aircraft(loadAircraftData('f35b'));
    ac.world.terrain.surfaceVelocity = () => [18, 6];
    ac.world.wind = new WindField();
    ac.world.wind.registerSource('wind', { velocityAt: (_, out) => out.set(-4, 6, 0) });
    expect(trimGround(ac, runway).converged).toBe(true);
    expect(ac.obs.surfaceSpeed).toBeCloseTo(0);
    expect(ac.obs.tas).toBeCloseTo(22);
    ac.canopyOpen = true;
    fly(ac, 1, () => ({ ...idle, brakeL: 1, brakeR: 1, yaw: 1 }));
    expect(ac.canopy).toBeGreaterThan(0.2);
    expect(ac.gearCmd.steer).toBeGreaterThan(0.99);
    expect(ac.obs.surfaceSpeed).toBeLessThan(0.1);
  });
});

describe('ground controls', () => {
  it('limits steering rate, centers on unloading, and clears contact data on respawn', () => {
    const ac = rolling('f16c', 0);
    const cmd = { ...idle, yaw: 1, brakeL: 1, brakeR: 1 };
    ac.step(DT, cmd);
    expect(ac.gear.wheels[0].steer).toBeGreaterThan(0);
    expect(ac.gear.wheels[0].steer).toBeLessThan(DEG);
    expect(ac.gearCmd.brakeL).toBeGreaterThan(0);
    expect(ac.gearCmd.brakeL).toBeLessThan(0.1);
    fly(ac, 1, () => cmd);
    expect(ac.gearCmd.steer).toBeGreaterThan(0.99);
    ac.gear.clearContacts();
    for (let i = 0; i < 240; i++) ac.gear.drive(DT, cmd, 0);
    expect(ac.gearCmd.steer).toBeCloseTo(0, 3);
    ac.spawn({ pos: [0, 0, -1000], V: 180, heading: 0 });
    expect(ac.gearCmd).toEqual({ steer: 0, brakeL: 0, brakeR: 0 });
    for (const w of ac.gear.wheels) expect(w).toMatchObject({ contact: false, normal: 0, compression: 0, steer: 0, treadSpeed: 0 });
  });

  it.each(['brakeL', 'brakeR'] as const)('turns toward %s under differential braking', side => {
    const ac = rolling('f16c', 10);
    fly(ac, 1, () => ({ ...idle, [side]: 1 }));
    expect(ac.obs.r * (side === 'brakeL' ? -1 : 1)).toBeGreaterThan(0.04);
    expect(ac.obs.surfaceSpeed).toBeLessThan(10);
    expect(ac.crashed).toBe(false);
  });

  it('keeps each wheel on its axle through steering and spin; updating the view twice adds no travel', () => {
    const ac = rolling('f16c', 6);
    const { object, nodes } = buildProceduralAircraft(ac.data);
    const parts = Object.values(nodes).filter(n => n.drive === 'gear').map(n => ({
      pivot: object.getObjectByName(n.node as string)!, drive: n.drive,
    }));
    const rig = new WheelRig(ac.data.gear.units, parts);
    const nose = object.getObjectByName('rolling:nose')!;
    const start = nose.getWorldPosition(new THREE.Vector3());
    fly(ac, 0.25, () => ({ ...idle, yaw: 0.6, brakeL: 1 }));
    rig.update(ac.gear);
    rig.update(ac.gear);
    const offset = nose.getWorldPosition(new THREE.Vector3()).sub(start);
    expect(offset.z).toBeCloseTo(-ac.gear.wheels[0].compression, 6);
    expect(Math.hypot(offset.x, offset.y)).toBeLessThan(1e-6);
    expect(nose.rotation.z).toBeCloseTo(ac.gear.steeringAngle!, 6);
    expect(nose.rotation.y).toBeLessThan(-1);
    expect(nose.rotation.y).toBeCloseTo(-ac.gear.wheels[0].rotation, 6);
    expect(ac.gear.wheels[1].rotation).toBeLessThan(ac.gear.wheels[2].rotation);
    const speed = ac.gear.wheels[0].treadSpeed;
    ac.gear.clearContacts();
    ac.gear.drive(DT, idle, 0);
    expect(ac.gear.wheels[0].treadSpeed).toBeGreaterThan(0);
    expect(ac.gear.wheels[0].treadSpeed).toBeLessThan(speed);
  });

  it('requires a rollout, not just wind or one pedal, and spends a manually released chute only once', () => {
    const ac = rolling('su27', 35);
    ac.step(DT, { ...idle, brakeL: 1 });
    expect(ac.chute!.state).toBe('stowed');
    ac.chute!.requestToggle();
    ac.step(DT, idle);
    expect(ac.chute!.state).toBe('deployed');
    ac.chute!.requestToggle();
    ac.step(DT, idle);
    expect(ac.chute!.state).toBe('released');
    ac.step(DT, { ...idle, brakeL: 1, brakeR: 1 });
    expect(ac.chute!.state).toBe('released');
    ac.world.wind = new WindField();
    ac.world.wind.registerSource('headwind', { velocityAt: (_, out) => out.set(-22, 0, 0) });
    trimGround(ac, runway);
    ac.step(DT, { ...idle, brakeL: 1, brakeR: 1 });
    expect(ac.chute!.state).toBe('stowed');
  });

  it('streams downwind, then drops the cloth onto the runway and leaves it there', () => {
    const ac = rolling('su27', 35);
    ac.world.wind = new WindField();
    ac.world.wind.registerSource('crosswind', { velocityAt: (_, out) => out.set(0, 6, 0) });
    const chute = ac.chute!, view = new DragChuteView(chute.data);
    const scene = new THREE.Scene(), root = new THREE.Group(), origin = new FloatingOrigin();
    scene.add(root); root.add(view.group);
    const s = ac.readState(newBodyState());
    const rollout = { mainsDown: true, V: 35, throttleMil: 0, brake: 1 };
    chute.update(DT, rollout); chute.update(1.2, rollout);
    view.update(chute, ac, s, origin, DT);
    expect(view.group.rotation.z).toBeCloseTo(Math.atan2(-6, 35), 2);
    chute.requestToggle(); chute.update(DT, rollout);
    view.update(chute, ac, s, origin, 0);
    const dropped = scene.children[1];
    const start = dropped.position.clone();
    view.update(chute, ac, s, origin, 3);
    expect(dropped.position.x).toBeGreaterThan(start.x + 10);
    expect(dropped.position.z).toBeLessThan(start.z);
    const box = new THREE.Box3().setFromObject(dropped, true);
    expect(box.min.y).toBeCloseTo(0.01, 5);
    expect(box.max.y).toBeLessThan(0.35);
    const stopped = dropped.position.clone();
    view.update(chute, ac, s, origin, 10);
    expect(dropped.position).toEqual(stopped);
    view.dispose();
    expect(scene.children).toHaveLength(1);
  });
});

describe('speedbrake feedback', () => {
  it.each(allAircraftIds())('%s distinguishes speedbrake travel from flaps, roll and yaw', id => {
    const ac = new Aircraft(loadAircraftData(id));
    const cmd = neutralCommand();
    ac.spawn({ pos: [0, 0, -1000], V: 200, heading: 0 });
    const surfaces = ac.fcs.commandsFor([3, 2, -4], { ...cmd, flaps: 0.5 }, ac.obs);
    expect(ac.fcs.speedbrakePosition(surfaces)).toBeCloseTo(0);
    const half = ac.fcs.commandsFor([3, 2, -4], { ...cmd, speedbrake: 0.5 }, ac.obs);
    expect(ac.fcs.speedbrakePosition(half)).toBeCloseTo(0.5);
  });

  it('builds and decays buffet and wind noise with the surface rather than the switch', () => {
    const { ac, cmd } = trimmedAircraft('f16c', { alt: 1000, V: 200 });
    const noise = () => soundParams(ac, { view: 'chase', dist: 15, cosAft: 1, pan: 0, rel: [15, 0, 0], relVel: [0, 0, 0] }).wind;
    const initial = noise();
    fly(ac, 1, () => ({ ...cmd, speedbrake: 1 }));
    expect(ac.speedbrakePos).toBeCloseTo(0.5);
    const extended = noise();
    expect(extended).toBeGreaterThan(initial + 0.05);
    ac.step(DT, cmd);
    expect(noise()).toBeCloseTo(extended, 2);
    expect(aircraftAeroFeedback(ac).wake).toBeCloseTo(0.12, 2);
    fly(ac, 1.5, () => cmd);
    expect(aircraftAeroFeedback(ac).wake).toBeCloseTo(0, 3);
  });
});
