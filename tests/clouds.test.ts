import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { CloudField, cloudMaskDistance, tileableFbm } from '../src/render/sky/Clouds';
import { Sky, SUN_ANGULAR_RADIUS } from '../src/render/sky/Sky';
import { airfieldExclusions, enhanceAtmosphere, CURVATURE_GLSL, visualCurvatureDrop } from '../src/render/terrain/TerrainMaterial';
import { RunwayLights } from '../src/render/runway/RunwayLights';
import { AIRFIELDS } from '../src/world/runway';

it('preserves both detail phases across 1.5 km, including negative origins', () => {
  const c = new CloudField(new Sky());
  for (const n of [-1501, -1499, 1499, 1501, 2999, 3001]) {
    c.update(0, n, -n, 0, 0);
    for (const period of [1500, 3000]) {
      const phase = c.uniforms.uCloudDetOff.value.x / period;
      expect(Math.sin(2 * Math.PI * phase)).toBeCloseTo(Math.sin(2 * Math.PI * n / period), 10);
      expect(Math.cos(2 * Math.PI * phase)).toBeCloseTo(Math.cos(2 * Math.PI * n / period), 10);
    }
  }
  expect(c.mesh.scale.y - c.uniforms.uCloudThick.value).toBeCloseTo(visualCurvatureDrop(38000, 0));
  const march = (c as unknown as { marchMesh: THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial> }).marchMesh;
  expect(march.material.fragmentShader).toContain('uCamAlt + pos.y + dot(pos.xz, pos.xz) / 12742000.0');
  expect(march.material.fragmentShader).toContain('alt = cloudAltitude(pos)');
});

it('does not mask the free camera view out to the player', () => {
  expect(cloudMaskDistance(14000, { mode: 'free' })).toBe(0);
  expect(cloudMaskDistance(14000, { mode: 'free', distance: 4 })).toBe(4);
  expect(cloudMaskDistance(20)).toBe(20);
});

it('updates irradiance immediately after a sun jump and antialiases a 0.53 degree disk', () => {
  const sky = new Sky(), cam = new THREE.PerspectiveCamera();
  const renderer = { getRenderTarget: () => null, setRenderTarget() {}, render() {} } as unknown as THREE.WebGLRenderer;
  sky.sunElevation = 1; sky.update(renderer, cam, 1000, 0);
  const noon = sky.sunIrradiance.length();
  sky.sunElevation = -0.5; sky.update(renderer, cam, 1000, 0);
  expect(sky.sunIrradiance.length()).toBeLessThan(noon * 0.05);
  expect(2 * SUN_ANGULAR_RADIUS * 180 / Math.PI).toBeCloseTo(0.53, 10);
  expect((sky.background.material as THREE.ShaderMaterial).fragmentShader).toContain('fwidth(chord)');
});

it('uses runway curvature and log depth on both lighting shader stages', () => {
  const m = new RunwayLights().points.material as THREE.ShaderMaterial;
  expect(m.vertexShader).toContain(CURVATURE_GLSL);
  expect(m.vertexShader).toContain('viewMatrix * curve(modelMatrix');
  for (const stage of ['vertex', 'fragment'] as const) {
    expect(m[`${stage}Shader`]).toContain(`#include <logdepthbuf_pars_${stage}>`);
    expect(m[`${stage}Shader`]).toContain(`#include <logdepthbuf_${stage}>`);
  }
  expect(visualCurvatureDrop(10000, 0)).toBeCloseTo(7.848, 2);
  expect(visualCurvatureDrop(0, 20000)).toBeCloseTo(31.392, 2);
});

it('excludes each rotated airfield and patches only directional light before aerial perspective', () => {
  const exclusions = airfieldExclusions();
  expect(exclusions).toHaveLength(AIRFIELDS.length);
  AIRFIELDS.forEach((f, i) => {
    const b = exclusions[i].bounds, a = exclusions[i].axis;
    expect([b.x, b.y]).toEqual(f.point(f.length / 2));
    expect([b.z, b.w]).toEqual([f.length / 2, f.width / 2]);
    expect(a.y).toBeCloseTo(Math.sin(f.heading));
  });
  const sky = new Sky(), clouds = new CloudField(sky), m = new THREE.MeshStandardMaterial();
  const shader = { fragmentShader: THREE.ShaderLib.standard.fragmentShader, uniforms: {} } as Parameters<typeof m.onBeforeCompile>[0];
  enhanceAtmosphere(m, sky, clouds);
  enhanceAtmosphere(m, sky, clouds);
  m.onBeforeCompile(shader, {} as THREE.WebGLRenderer);
  expect(shader.uniforms.uCloudCov).toBe(clouds.uniforms.uCloudCov);
  expect(shader.fragmentShader.match(/directLight.color \*= localCloud/g)).toHaveLength(1);
  expect(shader.fragmentShader.indexOf('outgoingLight = outgoingLight * localTrans')).toBeLessThan(shader.fragmentShader.indexOf('#include <tonemapping_fragment>'));
});

/** The cloud coverage textures repeat across the sky: their opposite edges must join without a seam. */
describe('cloud coverage textures', () => {
  for (const [name, size, cells, oct, warp] of [
    ['coverage (warped)', 128, 6, 5, 0.12],
    ['detail', 128, 8, 4, 0],
  ] as const) {
    it(`${name} tiles seamlessly and spans 0..1`, () => {
      const d = tileableFbm(size, cells, oct, 7, warp);
      let maxStep = 0,
        maxSeamX = 0,
        maxSeamY = 0,
        lo = 1,
        hi = 0;
      for (let j = 0; j < size; j++)
        for (let i = 0; i < size; i++) {
          const v = d[j * size + i];
          lo = Math.min(lo, v);
          hi = Math.max(hi, v);
          if (i < size - 1) maxStep = Math.max(maxStep, Math.abs(d[j * size + i + 1] - v));
        }
      for (let k = 0; k < size; k++) {
        maxSeamX = Math.max(maxSeamX, Math.abs(d[k * size + size - 1] - d[k * size]));
        maxSeamY = Math.max(maxSeamY, Math.abs(d[(size - 1) * size + k] - d[k]));
      }
      expect(lo).toBeCloseTo(0, 6);
      expect(hi).toBeCloseTo(1, 6);
      // a wrap step is no larger than an ordinary neighbour step (plus a little for the warp)
      expect(maxSeamX).toBeLessThan(maxStep * 1.5);
      expect(maxSeamY).toBeLessThan(maxStep * 1.5);
    });
  }
});
