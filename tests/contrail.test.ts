import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { Aircraft } from '../src/sim/Aircraft';
import { FloatingOrigin } from '../src/render/FloatingOrigin';
import type { Sky } from '../src/render/sky/Sky';
import type { AircraftVisual } from '../src/render/aircraft/AircraftVisual';
import { AircraftEffects } from '../src/render/effects/AircraftEffects';
import { ContrailEffect, type ContrailQuality } from '../src/render/effects/Contrail';
import { WorldCondensationTrail, type CondensationTrailStyle } from '../src/render/effects/WorldCondensationTrail';
import { loadAircraftData } from './helpers/load';

const sky = { sunIntensity: Math.PI, shared: { uSunDir: { value: new THREE.Vector3(0, 1, 0) },
  uSunColor: { value: new THREE.Vector3(1, 1, 1) }, uAmbientUp: { value: new THREE.Vector3(0.5, 0.6, 0.8) } } } as unknown as Sky;
const style: CondensationTrailStyle = { spacing: 0.1, life: 4, width: 0.2, growth: 0.4, opacity: 0.5, fadeIn: 0.1, drift: 0 };
function ribbon(capacity = 64) {
  const scene = new THREE.Scene(), origin = new FloatingOrigin(), camera = new THREE.PerspectiveCamera();
  camera.position.set(20, 30, 40); camera.updateMatrixWorld();
  const trail = new WorldCondensationTrail(scene, sky, capacity, 'fixture');
  const point = new THREE.Vector3();
  const update = (time: number, strength = 1, cfg = style, wind = [0, 0, 0]) => trail.update(point.set(time * 200, 0, 0), strength, time, wind, cfg, origin, camera, 200);
  return { scene, trail, origin, camera, update };
}
function centres(trail: WorldCondensationTrail): number[] {
  const p = trail.mesh.geometry.getAttribute('position'), values: number[] = [];
  for (let i = 0; i < trail.pointCount; i++) values.push((p.getX(i * 2) + p.getX(i * 2 + 1)) / 2,
    (p.getY(i * 2) + p.getY(i * 2 + 1)) / 2, (p.getZ(i * 2) + p.getZ(i * 2 + 1)) / 2);
  return values;
}

describe('persistent condensation geometry', () => {
  it('emits the same fixed-time samples at 30 and 144 rendered frames per second', () => {
    const simulate = (fps: number) => { const f = ribbon(); for (let i = 0; i <= fps * 2; i++) f.update(i / fps); return f; };
    const a = simulate(30), b = simulate(144);
    expect(a.trail.pointCount).toBe(21); expect(b.trail.pointCount).toBe(a.trail.pointCount);
    const ca = centres(a.trail), cb = centres(b.trail);
    ca.forEach((v, i) => expect(v).toBeCloseTo(cb[i], 4)); a.trail.dispose(); b.trail.dispose();
  });
  it('does not append, fade or drift at a paused simulation time', () => {
    const f = ribbon(); for (let i = 0; i <= 10; i++) f.update(i / 10, 1, style, [4, 2, 0]);
    const positions = [...f.trail.mesh.geometry.getAttribute('position').array], alpha = [...f.trail.mesh.geometry.getAttribute('aAlpha').array];
    for (let i = 0; i < 200; i++) f.update(1, 1, style, [4, 2, 0]);
    expect(f.trail.pointCount).toBe(11); expect([...f.trail.mesh.geometry.getAttribute('position').array]).toEqual(positions);
    expect([...f.trail.mesh.geometry.getAttribute('aAlpha').array]).toEqual(alpha); f.trail.dispose();
  });
  it('keeps emission gaps disconnected when condensation restarts', () => {
    const f = ribbon(); for (let i = 0; i <= 4; i++) f.update(i / 10);
    f.update(0.5, 0); f.update(0.6, 0); f.update(0.7); f.update(0.8);
    expect(f.trail.mesh.geometry.drawRange.count / 6).toBe(f.trail.pointCount - 2); f.trail.dispose();
  });
  it('retains world positions across a floating-origin shift', () => {
    const f = ribbon(); for (let i = 0; i <= 5; i++) f.update(i / 10);
    const before = centres(f.trail); f.origin.set(100, -70, 20); f.update(0.5);
    const after = centres(f.trail);
    for (let i = 0; i < before.length; i += 3) {
      expect(after[i] + f.origin.e).toBeCloseTo(before[i], 4);
      expect(after[i + 1] - f.origin.d).toBeCloseTo(before[i + 1], 4);
      expect(after[i + 2] - f.origin.n).toBeCloseTo(before[i + 2], 4);
    }
    f.trail.dispose();
  });
  it('advects old samples with wind and expires them after emission stops', () => {
    const f = ribbon(); for (let i = 0; i <= 5; i++) f.update(i / 10, 1, style, [5, -3, 2]);
    f.update(1, 0, style, [99, 99, 99]);
    const first = centres(f.trail).slice(0, 3);
    expect(first[0]).toBeCloseTo(-3); expect(first[1]).toBeCloseTo(-2); expect(first[2]).toBeCloseTo(-5);
    f.update(5, 0); expect(f.trail.pointCount).toBe(0); expect(f.trail.mesh.visible).toBe(false); f.trail.dispose();
  });
  it('clears geometry on clock rewind or teleport rather than drawing a long joining ribbon', () => {
    const f = ribbon(); for (let i = 0; i <= 10; i++) f.update(i / 10);
    f.trail.update(new THREE.Vector3(20000, 0, 0), 1, 1.1, [0, 0, 0], style, f.origin, f.camera, 200);
    expect(f.trail.pointCount).toBe(1); expect(f.trail.mesh.geometry.drawRange.count).toBe(0);
    f.trail.update(new THREE.Vector3(20020, 0, 0), 1, 0, [0, 0, 0], style, f.origin, f.camera, 200);
    expect(f.trail.pointCount).toBe(1); expect(f.trail.mesh.visible).toBe(false); f.trail.dispose();
  });
  it('holds a fixed allocation and index budget through a long flight', () => {
    const f = ribbon(32), cfg = { ...style, life: 100, spacing: 0.025 };
    const buffer = f.trail.mesh.geometry.getAttribute('position').array;
    for (let i = 0; i <= 300; i++) f.update(i / 10, 1, cfg);
    expect(f.trail.pointCount).toBe(32); expect(f.trail.mesh.geometry.getAttribute('position').array).toBe(buffer);
    expect(f.trail.mesh.geometry.drawRange.count).toBeLessThanOrEqual(31 * 6);
    expect([...buffer].every(Number.isFinite)).toBe(true); f.trail.dispose();
  });
});

function engineTrails() {
  const ac = new Aircraft(loadAircraftData('f22a')); ac.spawn({ pos: [0, 0, -11000], V: 250, heading: 0, power: 60 });
  const parent = new THREE.Group(), scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(), origin = new FloatingOrigin();
  const effect = new ContrailEffect(ac, parent, scene, sky);
  const update = (time: number, quality: ContrailQuality = 'high') => {
    ac.obs.time = time; parent.position.z = -time * 250; parent.updateMatrixWorld();
    return effect.update(ac, time, origin, camera, 0.7, quality);
  };
  return { ac, effect, scene, parent, camera, origin, update };
}
describe('per-engine contrails and one-sided wing damage', () => {
  it('emits from each running engine and stops only the engine that was cut', () => {
    const f = engineTrails(); for (let i = 0; i <= 30; i++) expect(f.update(i / 30)).toBeGreaterThan(0);
    const counts = f.effect.trails.map((t) => t.pointCount); f.ac.engines[0].cutoff = true;
    for (let i = 31; i <= 60; i++) f.update(i / 30);
    expect(f.effect.trails[0].pointCount).toBe(counts[0]); expect(f.effect.trails[1].pointCount).toBeGreaterThan(counts[1]); f.effect.dispose();
  });
  it('suppresses low-altitude emission and resets on respawn or quality off', () => {
    const f = engineTrails(); f.ac.obs.alt = 1000; expect(f.update(0)).toBe(0); expect(f.effect.trails.every((t) => t.pointCount === 0)).toBe(true);
    f.ac.obs.alt = 11000; for (let i = 1; i <= 20; i++) f.update(i / 10);
    f.ac.obs.time = 0; f.effect.update(f.ac, 3, f.origin, f.camera, 0.7);
    expect(f.effect.trails.every((t) => t.pointCount <= 1)).toBe(true);
    f.update(4, 'off'); expect(f.effect.trails.every((t) => t.pointCount === 0 && !t.mesh.visible)).toBe(true); f.effect.dispose();
  });
  it('low quality emits fewer samples without changing the engine activation law', () => {
    const high = engineTrails(), low = engineTrails();
    for (let i = 0; i <= 120; i++) expect(low.update(i / 30, 'low')).toBe(high.update(i / 30, 'high'));
    expect(low.effect.trails[0].pointCount).toBeLessThan(high.effect.trails[0].pointCount); high.effect.dispose(); low.effect.dispose();
  });
  it('keeps the healthy wing vapour and vortex visible when the other wing is detached', () => {
    const ac = new Aircraft(loadAircraftData('f16c')); ac.spawn({ pos: [0, 0, -1000], V: 250, heading: 0 });
    ac.damage.hitModule('leftWing', 1);
    Object.assign(ac.obs, { nz: 7, alpha: Math.PI / 10, qbar: 25000, mach: 0.6 });
    const root = new THREE.Group(), left = new THREE.Object3D(), right = new THREE.Object3D();
    left.position.y = -5; right.position.y = 5; root.add(left, right);
    const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(), origin = new FloatingOrigin();
    const visual = { root, anchors: { wingtip0: left, wingtip1: right } } as unknown as AircraftVisual;
    const fx = new AircraftEffects(ac, visual, sky, scene); fx.navLights.on = false;
    for (let i = 0; i <= 20; i++) { ac.obs.time = i / 20; root.position.z = -i * 12.5; root.updateMatrixWorld(); fx.update(ac, camera, origin, i / 20); }
    expect(scene.getObjectByName('vortex0')!.visible).toBe(false); expect(scene.getObjectByName('vortex1')!.visible).toBe(true);
    const sheets = root.children.filter((m) => m.name.startsWith('vapour:'));
    expect(sheets.filter((m) => m.name.endsWith('_L')).every((m) => !m.visible)).toBe(true);
    expect(sheets.filter((m) => m.name.endsWith('_R')).some((m) => m.visible)).toBe(true);
    expect(fx.level.tipVortex).toBeGreaterThan(0);
    fx.contrailQuality = 'off'; fx.update(ac, camera, origin, 1.1);
    expect(scene.getObjectByName('vortex1')!.visible).toBe(false); expect(fx.level.tipVortex).toBe(0);
    fx.reset();
    expect(scene.getObjectByName('vortex1')!.visible).toBe(false); fx.dispose(); expect(scene.children).toHaveLength(0);
  });
});
