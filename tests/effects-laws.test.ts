import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import { GroundEffects, BurstLightPool } from '../src/render/effects/GroundEffects';
import { AfterburnerEffect } from '../src/render/effects/Afterburner';
import { CombatEffects } from '../src/render/weapons/CombatEffects';
import { FloatingOrigin } from '../src/render/FloatingOrigin';
import { Vec3 } from '../src/sim/math/vec3';
import type { Aircraft } from '../src/sim/Aircraft';
import type { Battlespace } from '../src/sim/combat/Battlespace';
import type { GroundCombat } from '../src/sim/combat/GroundCombat';
import { contrailStrength, humidityAt, plumeParams, tipVortex, tipVortexLifetime, vapourCone, wingVapour } from '../src/render/effects/laws';

/** The visual-effect laws must follow the physical trends (they are approximations, but never backwards). */
describe('visual effect laws', () => {
  it('afterburner plume: no flame dry; brighter/longer with AB; longer at altitude; wider diamond spacing with Mach', () => {
    const dry = plumeParams(0, 50, 1, 0.5, 0.5, 0.6);
    expect(dry.flame).toBe(0);
    const ab = plumeParams(1, 100, 1, 0.5, 0.5, 1);
    expect(ab.flame).toBeGreaterThan(plumeParams(0.5, 75, 1, 0.5, 0.5, 0.8).flame);
    expect(plumeParams(1, 100, 0.2, 0.5, 0.5, 1).length).toBeGreaterThan(ab.length);
    expect(plumeParams(1, 100, 1, 1.6, 0.5, 1).spacing).toBeGreaterThan(ab.spacing);
    // spacing of order one to a few exit diameters at subsonic speeds
    expect(ab.spacing / (2 * ab.rExit)).toBeGreaterThan(0.8);
    expect(ab.spacing / (2 * ab.rExit)).toBeLessThan(3.5);
  });
  it('humidity falls with altitude and vanishes in the stratosphere', () => {
    expect(humidityAt(0.7, 0)).toBeCloseTo(0.7);
    expect(humidityAt(0.7, 6000)).toBeLessThan(humidityAt(0.7, 1000));
    expect(humidityAt(0.7, 14000)).toBe(0);
  });
  it('wing vapour grows with α, q̄ and humidity; none in dry air or supersonic', () => {
    expect(wingVapour(15, 20000, 0.8, 0.6)).toBeGreaterThan(wingVapour(8, 20000, 0.8, 0.6));
    expect(wingVapour(15, 25000, 0.8, 0.6)).toBeGreaterThan(wingVapour(15, 10000, 0.8, 0.6));
    expect(wingVapour(15, 20000, 0.9, 0.6)).toBeGreaterThan(wingVapour(15, 20000, 0.5, 0.6));
    expect(wingVapour(15, 20000, 0, 0.6)).toBe(0);
    expect(wingVapour(15, 20000, 0.8, 1.4)).toBe(0);
  });
  it('vapour cone only in the transonic band', () => {
    expect(vapourCone(0.7, 0.8, 50000)).toBe(0);
    expect(vapourCone(0.96, 0.8, 50000)).toBeGreaterThan(0.5);
    expect(vapourCone(1.2, 0.8, 50000)).toBe(0);
  });
  it('tip vortices grow with load factor, q̄ and humidity', () => {
    expect(tipVortex(7, 20000, 0.8)).toBeGreaterThan(tipVortex(4, 20000, 0.8));
    expect(tipVortex(7, 20000, 0.8)).toBeGreaterThan(tipVortex(7, 8000, 0.8));
    expect(tipVortex(7, 20000, 0.8)).toBeGreaterThan(tipVortex(7, 20000, 0.4));
    expect(tipVortex(1, 20000, 0.8)).toBe(0);
  });
  it('engine contrails require cold high air, moisture and a running engine above low power', () => {
    const high = contrailStrength(11000, 216.65, 60, 0.7, true);
    expect(high).toBeGreaterThan(0.8);
    expect(contrailStrength(1000, 281, 100, 1, true)).toBe(0);
    expect(contrailStrength(11000, 250, 100, 1, true)).toBe(0);
    expect(contrailStrength(11000, 216, 20, 1, true)).toBe(0);
    expect(contrailStrength(11000, 216, 100, 0, true)).toBe(0);
    expect(contrailStrength(11000, 216, 100, 1, false)).toBe(0);
    expect(contrailStrength(11000, 216, 40, 0.7, true)).toBeLessThan(high);
  });
  it('dense wingtip condensation has a longer but bounded visual lifetime', () => {
    expect(tipVortexLifetime(1)).toBeGreaterThan(tipVortexLifetime(0.1));
    expect(tipVortexLifetime(100)).toBe(tipVortexLifetime(1));
  });
});

describe('render-only effects', () => {
  const sky = { uSunColor: { value: new THREE.Vector3(1, 1, 1) }, uAmbientUp: { value: new THREE.Vector3(0.2, 0.3, 0.4) }, uSunDir: { value: new THREE.Vector3(0, 1, 0) } };
  const origin = new FloatingOrigin();
  const emptyGround = { events: [] } as unknown as GroundCombat;

  beforeEach(() => {
    const ctx = { beginPath() {}, arc() {}, fill() {}, fillRect() {}, moveTo() {}, lineTo() {}, stroke() {},
      createRadialGradient: () => ({ addColorStop() {} }) };
    vi.stubGlobal('document', { createElement: () => ({ getContext: () => ctx }) });
  });
  afterEach(() => vi.unstubAllGlobals());

  it('keeps projected coverage under overload, then blends along the rotated view axis', () => {
    const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(110, 1, 0.1, 2000);
    camera.lookAt(1, 0, 0);
    const fx = new GroundEffects(scene, sky, () => 1, () => 0);
    const puff = (e: number, n: number, size: number) => fx['spawn']({ e, n, d: 0, size, life: 4, age: 1, rot: 0, tex: 0, c0: [1, 1, 1] });
    for (let i = 0; i < 3198; i++) puff(80, 0, 1);
    puff(120, 0, 10); puff(10, 8, 1); puff(11, 0, 1);
    puff(15, 60, 5); puff(-10, 0, 10);
    fx.update(emptyGround, 0, origin, [0, 0]);
    Reflect.apply(scene.onBeforeRender, scene, [null, scene, camera, null]);
    const smoke = scene.getObjectByName('ground-fx-smoke') as THREE.InstancedMesh;
    expect(smoke.count).toBe(3200);
    const pos = smoke.geometry.getAttribute('iPosSize');
    expect(pos.getX(0)).toBe(120);
    expect(pos.getX(1)).toBe(80);
    expect(pos.getX(3198)).toBe(11);
    expect(pos.getX(3199)).toBe(10);
    camera.lookAt(-1, 0, 0);
    Reflect.apply(scene.onBeforeRender, scene, [null, scene, camera, null]);
    expect(smoke.count).toBe(1);
    expect(pos.getX(0)).toBe(-10);
    expect(fx.hasSoftParticles).toBe(true);
    fx.clear(); expect(fx.hasSoftParticles).toBe(false);
  });

  it('binds only separate, current full-size opaque depth from the same camera and single-sample pass', () => {
    const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera();
    const fx = new GroundEffects(scene, sky, () => 1, () => 0);
    const mesh = scene.getObjectByName('ground-fx-smoke') as THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>;
    const src = new THREE.WebGLRenderTarget(60, 40, { depthTexture: new THREE.DepthTexture(60, 40) });
    const dst = new THREE.WebGLRenderTarget(60, 40);
    let active = dst;
    const renderer = { getRenderTarget: () => active, getCurrentViewport: (v: THREE.Vector4) => v.copy(dst.viewport),
      capabilities: { reversedDepthBuffer: false } } as unknown as THREE.WebGLRenderer;
    const bound = () => {
      mesh.onBeforeRender(renderer, scene, camera, mesh.geometry, mesh.material, new THREE.Group());
      return mesh.material.uniforms.uDepth.value;
    };
    expect(bound()).toBe(null);
    fx.setSoftDepthSource(src, camera);
    expect(bound()).toBe(src.depthTexture);
    active = src; expect(bound()).toBe(null);
    active = dst; dst.depthTexture = src.depthTexture; expect(bound()).toBe(null);
    dst.depthTexture = null; dst.samples = 4; expect(bound()).toBe(null);
    dst.samples = 0; src.samples = 4; expect(bound()).toBe(null);
    src.samples = 0; dst.viewport.z--; expect(bound()).toBe(null);
    dst.viewport.z++; camera.fov++; camera.updateProjectionMatrix(); expect(bound()).toBe(null);
    fx.setSoftDepthSource(src, camera); expect(bound()).toBe(src.depthTexture);
    fx.update(emptyGround, 0, origin, [0, 0]); expect(bound()).toBe(null);
  });

  it('hiding the combat group preserves emitter visibility on subsequent updates; only smoke receives sky light', () => {
    const scene = new THREE.Scene(), fx = new CombatEffects(scene, sky);
    const v = new Vec3();
    const world = { time: 0, shells: [], missiles: [], aircraft: [], events: [],
      decoys: [{ kind: 'flare', signal: 1, prevPos: v, pos: v }] };
    const update = () => fx.update(world as unknown as Battlespace, 0, origin);
    fx.setVisible(false);
    update();
    const group = scene.getObjectByName('combat-effects')!;
    const trail = group.getObjectByName('missile-trail') as THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>;
    const flame = group.getObjectByName('decoy:flare') as THREE.Sprite;
    expect(trail.visible).toBe(false);
    expect(flame.visible).toBe(true);
    expect(trail.material.uniforms.uAmbientUp).toBe(sky.uAmbientUp);
    expect(trail.material.uniforms.uSunColor).toBe(sky.uSunColor);
    expect(flame.material.blending).toBe(THREE.AdditiveBlending);
    world.time = 0.1; update();
    expect(group.visible).toBe(false);
    expect(trail.visible).toBe(true);
    world.decoys.length = 0; update(); fx.setVisible(true);
    expect(flame.visible).toBe(false);
    expect(trail.visible).toBe(true);
  });

  it('allocates at most two reusable no-shadow burst lights and none out of range or disabled', () => {
    const group = new THREE.Group(), pool = new BurstLightPool(group);
    const offer = (d: number) => pool.offer(new THREE.Vector3(0, 0, d), 120);
    offer(10); expect(group.children).toHaveLength(0);
    pool.setEnabled(true); offer(250); expect(group.children).toHaveLength(0);
    offer(80); offer(30); offer(40); offer(100);
    expect(group.children.map((o) => o.position.z)).toEqual([40, 30]);
    expect(group.children.every((o) => !o.castShadow && o.visible)).toBe(true);
    const slot = group.children[0];
    pool.clear(); offer(2); expect(group.children[0]).toBe(slot);
    expect(group.children[1].visible).toBe(false);
    pool.setEnabled(false); offer(3); expect(slot.visible).toBe(false);
  });

  it('reuses one nozzle light across burning engines and suppresses it at range or dry thrust', () => {
    const parent = new THREE.Group(), camera = new THREE.PerspectiveCamera();
    const engine = { abFraction: 1, power: 100, thrust: 1, data: { nozzle: { areaRatio: { idle: 0.6, mil: 0.8, maxAB: 1 }, radius_m: 0.5 } } };
    const ac = { obs: { alt: 0, mach: 0.5 }, engines: [engine, engine],
      thrustDirection: (_i: number, out: Vec3) => out.set(1, 0, 0), thrustPointOf: (i: number, out: Vec3) => out.set(0, i, 0) } as unknown as Aircraft;
    const fx = new AfterburnerEffect(ac, parent, () => 1);
    const update = () => fx.update(ac, camera, 1);
    update(); expect(parent.getObjectByName('nozzle-local-light')).toBeUndefined();
    fx.setLocalLightsEnabled(true); update();
    const lights = parent.getObjectsByProperty('type', 'PointLight');
    expect(lights).toHaveLength(1);
    const [light] = lights;
    expect(light.visible && !light.castShadow).toBe(true);
    camera.position.z = 150; update(); expect(light.visible).toBe(false);
    camera.position.z = 0; update(); expect(light.visible).toBe(true);
    engine.abFraction = 0; update(); expect(light.visible).toBe(false);
    fx.setLocalLightsEnabled(false); engine.abFraction = 1; update(); expect(light.visible).toBe(false);
    fx.dispose(); expect(light.parent).toBe(null);
  });
});
