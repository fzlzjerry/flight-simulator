import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { MissileCamera } from '../src/render/camera/MissileCamera';
import { Battlespace } from '../src/sim/combat/Battlespace';
import { Vec3 } from '../src/sim/math/vec3';
import { Quat } from '../src/sim/math/quat';
import type { MissileData } from '../src/sim/data/weaponSchema';
import { catalog, DT, jet } from './helpers/combat';

function fixture() {
  const world = new Battlespace(), owner = jet(world, 'f16c', 0), friend = jet(world, 'f16c', 0, 0, 2000), target = jet(world, 'su27', 1, 3500);
  const launch = (who = owner, weapon = 'aim120c') => world.launch(who, target, catalog[weapon] as MissileData, who.weapons.station!, {
    cuePosition: target.curr.pos.clone(), cueVelocity: target.curr.quat.rotate(target.curr.vel), cueDirection: new Vec3(1, 0, 0),
  });
  return { world, owner, friend, target, launch };
}
function finitePose(camera: MissileCamera) {
  expect([...camera.pos.toArray(), ...camera.fwd.toArray(), ...camera.up.toArray()].every(Number.isFinite)).toBe(true);
  expect(camera.fwd.length()).toBeCloseTo(1, 8); expect(camera.up.length()).toBeCloseTo(1, 8);
  expect(camera.fwd.dot(camera.up)).toBeCloseTo(0, 8);
}

describe('missile observation camera sessions', () => {
  it('enters only the newest live projectile owned by the exact player, without changing array order', () => {
    const { world, owner, friend, target, launch } = fixture();
    const camera = new MissileCamera();
    launch(friend); launch(target);
    expect(camera.enter(world, owner)).toBe(false);
    const older = launch(), latest = launch(), dead = launch(); dead.dead = true;
    const order = world.missiles.map((m) => m.id);
    expect(camera.enter(world, owner)).toBe(true);
    expect(camera.missileId).toBe(latest.id);
    expect(camera.hud).toMatchObject({ index: 1, count: 2, ending: false });
    expect(camera.cycle(world, owner)).toBe(true); expect(camera.missileId).toBe(older.id);
    expect(camera.hud).toMatchObject({ index: 2, count: 2 });
    camera.cycle(world, owner); expect(camera.missileId).toBe(latest.id);
    camera.cycle(world, owner, -1); expect(camera.missileId).toBe(older.id);
    expect(world.missiles.map((m) => m.id)).toEqual(order);
  });
  it('holds the last rendered frame for simulation time, pauses with the world, and does not auto-select another missile', () => {
    const { world, owner, launch } = fixture();
    const other = launch(), selected = launch(), camera = new MissileCamera();
    camera.enter(world, owner);
    const last = { pos: camera.pos.toArray(), fwd: camera.fwd.toArray(), up: camera.up.toArray() };
    selected.dead = true; world.missiles.splice(world.missiles.indexOf(selected), 1);
    expect(camera.update(0.1, world, owner)).toBe(true);
    expect(camera.hud?.ending).toBe(true); expect(camera.missileId).toBe(selected.id);
    for (let i = 0; i < 120; i++) camera.update(0.1, world, owner);
    expect(camera.active).toBe(true);
    expect({ pos: camera.pos.toArray(), fwd: camera.fwd.toArray(), up: camera.up.toArray() }).toEqual(last);
    world.time = 0.99; expect(camera.update(0.01, world, owner)).toBe(true);
    world.time = 1; expect(camera.update(0.01, world, owner)).toBe(false);
    expect(camera.hud).toBeNull(); expect(world.missiles).toContain(other);
  });
  it('can deliberately cycle away from the ending hold, and explicit exit/reset clear the session', () => {
    const { world, owner, launch } = fixture();
    const other = launch(), selected = launch(), camera = new MissileCamera();
    camera.enter(world, owner); selected.dead = true; camera.update(0.01, world, owner);
    expect(camera.cycle(world, owner)).toBe(true); expect(camera.missileId).toBe(other.id); expect(camera.hud?.ending).toBe(false);
    camera.exit(); expect(camera.active).toBe(false); expect(camera.missileId).toBeNull(); expect(camera.hud).toBeNull();
    camera.enter(world, owner); camera.reset(); expect(camera.active).toBe(false); finitePose(camera);
  });
  it('ends immediately when ownership, the world, or the session timeline changes', () => {
    const { world, owner, friend, launch } = fixture();
    launch(); const camera = new MissileCamera();
    camera.enter(world, owner); expect(camera.update(0.1, world, friend)).toBe(false);
    camera.enter(world, owner); expect(camera.update(0.1, new Battlespace(), owner)).toBe(false);
    world.time = 5; camera.enter(world, owner); world.time = 0; expect(camera.update(0.1, world, owner)).toBe(false);
    camera.enter(world, owner); world.aircraft.splice(world.aircraft.indexOf(owner), 1); expect(camera.update(0.1, world, owner)).toBe(false);
  });
});

describe('missile observation camera pose and HUD', () => {
  it('interpolates the missile and keeps the boom close at high speed instead of lagging world translation', () => {
    const { world, owner, launch } = fixture(), missile = launch(), camera = new MissileCamera();
    missile.quat.set(1, 0, 0, 0); missile.prevQuat.copy(missile.quat);
    camera.enter(world, owner);
    const initialOffset = Vec3.sub(camera.pos, missile.pos);
    missile.prevPos.set(800, 0, -3000); missile.pos.set(1000, 0, -3000); missile.vel.set(1200, 0, 0);
    const state = { position: missile.pos.toArray(), previous: missile.prevPos.toArray(), velocity: missile.vel.toArray(), attitude: missile.quat.toEuler(), time: world.time };
    camera.update(1 / 60, world, owner, 0.5);
    const interpolated = new Vec3(900, 0, -3000);
    expect(Vec3.sub(camera.pos, interpolated).sub(initialOffset).length()).toBeLessThan(1e-6);
    expect(Vec3.sub(camera.pos, interpolated).length()).toBeLessThan(30);
    expect({ position: missile.pos.toArray(), previous: missile.prevPos.toArray(), velocity: missile.vel.toArray(), attitude: missile.quat.toEuler(), time: world.time }).toEqual(state);
    finitePose(camera);
  });
  it('smooths a turn, stays finite near vertical flight and supplies a valid three camera basis', () => {
    const { world, owner, launch } = fixture(), missile = launch(), camera = new MissileCamera();
    missile.quat.set(1, 0, 0, 0); missile.prevQuat.copy(missile.quat); camera.enter(world, owner);
    const before = camera.fwd.clone();
    Quat.fromTo(new Vec3(1, 0, 0), new Vec3(0, 1, 0), missile.quat); missile.prevQuat.copy(missile.quat);
    camera.update(1 / 60, world, owner);
    expect(camera.fwd.dot(before)).toBeGreaterThan(0.8); expect(camera.fwd.dot(new Vec3(0, 1, 0))).toBeLessThan(0.9);
    missile.pos.set(1e8, -1e8, -5000); missile.prevPos.copy(missile.pos);
    Quat.fromTo(new Vec3(1, 0, 0), new Vec3(1e-10, 0, -1).normalize(), missile.quat); missile.prevQuat.copy(missile.quat);
    for (let i = 0; i < 120; i++) camera.update(1 / 60, world, owner);
    finitePose(camera);
    const view = new THREE.PerspectiveCamera(); camera.applyTo(view);
    expect(view.quaternion.toArray().every(Number.isFinite)).toBe(true); expect(view.quaternion.length()).toBeCloseTo(1, 8);
    expect(view.position.toArray()).toEqual([0, 0, 0]);
  });
  it('handles a zero-speed invalid attitude without changing or propagating it into the camera', () => {
    const { world, owner, launch } = fixture(), missile = launch(), camera = new MissileCamera();
    missile.vel.set(0, 0, 0); missile.quat.set(NaN, NaN, NaN, NaN); missile.prevQuat.copy(missile.quat);
    expect(camera.enter(world, owner)).toBe(true); camera.update(0.1, world, owner); finitePose(camera);
    expect(Number.isNaN(missile.quat.w)).toBe(true); expect(camera.hud?.speed_ms).toBe(0); expect(camera.hud?.mach).toBe(0);
  });
  it('keeps non-returning IR target details private and reads radar range from its observation, not target truth', () => {
    const { world, owner, target, launch } = fixture(), ir = launch(owner, 'aim9x'), camera = new MissileCamera();
    ir.guidance = 'lost'; ir.flightPhase = 'terminal';
    camera.enter(world, owner);
    expect(camera.hud).toMatchObject({ status: 'AWAY', phase: 'IN FLIGHT', targetRange_m: null, rangeEstimated: false });
    const radar = launch();
    for (let i = 0; i < 0.2 / DT; i++) radar.step(DT, world);
    expect(radar.hasObservation).toBe(true); expect(radar.guidance).toBe('active');
    camera.enter(world, owner);
    const observed = Vec3.sub(radar.targetPos, radar.pos).length();
    expect(camera.hud?.targetRange_m).toBeCloseTo(observed, 8); expect(camera.hud?.rangeEstimated).toBe(true);
    target.curr.pos.add(new Vec3(100000, 100000, 0));
    camera.update(0, world, owner);
    expect(camera.hud?.targetRange_m).toBeCloseTo(observed, 8);
    radar.guidance = 'lost'; camera.update(0, world, owner);
    expect(camera.hud?.targetRange_m).toBeNull();
  });
});
