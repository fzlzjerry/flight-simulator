import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { AircraftVisual } from '../src/render/aircraft/AircraftVisual';
import { CockpitShell } from '../src/render/aircraft/CockpitShell';
import { refineCurves } from '../src/render/aircraft/CurvedShell';
import { ATLAS, PATTERNS } from '../src/render/aircraft/SkinDrawing';
import { allAircraftIds, loadAircraftData } from './helpers/load';
import { trimmedAircraft } from './helpers/sim';

describe('curvature-aware tessellation', () => {
  it('leaves sharp corners, flat faces and unpaired edges intact', () => {
    const box = new THREE.BoxGeometry();
    expect(refineCurves(box, false)).toBe(box);
    const single = new THREE.BufferGeometry();
    single.setAttribute('position', new THREE.Float32BufferAttribute([0, 0, 0, 1, 0, 0, 0, 1, 0], 3));
    single.setAttribute('normal', new THREE.Float32BufferAttribute([-0.2, 0, 0.98, 0.2, 0, 0.98, 0, 0, 1], 3));
    single.setIndex([0, 1, 2]);
    expect(refineCurves(single, true)).toBe(single);
  });

  it('bows a shared curved edge once, keeping the original vertices, UVs and winding', () => {
    const shell = new THREE.CylinderGeometry(0.45, 0.45, 0.9, 16, 2, true);
    const count = shell.attributes.position.count;
    const refined = refineCurves(shell, true);
    const { position, normal, uv } = refined.attributes;
    expect(position.count).toBeGreaterThan(count);
    expect(shell.attributes.position.count).toBe(count);
    expect(uv.count).toBe(position.count);
    expect(normal.count).toBe(position.count);
    const p = (i: number) => new THREE.Vector3().fromBufferAttribute(position, i);
    for (let i = count; i < position.count; i++) {
      const v = p(i);
      expect(Math.hypot(v.x, v.z)).toBeCloseTo(0.45, 3);
      expect(new THREE.Vector3().fromBufferAttribute(normal, i).length()).toBeCloseTo(1, 6);
    }
    const faces = refined.index!.array;
    for (let i = 0; i < faces.length; i += 3) {
      const a = p(faces[i]), b = p(faces[i + 1]), c = p(faces[i + 2]);
      expect(b.sub(a).cross(c.sub(a)).dot(new THREE.Vector3(a.x, 0, a.z))).toBeGreaterThan(0);
    }
  });
});

describe('close-up player models', () => {
  beforeAll(() => {
    const context = new Proxy({ getImageData: () => ({ data: new Uint8ClampedArray() }) }, {
      get: (o, k) => Reflect.get(o, k) ?? (() => {}),
    });
    vi.stubGlobal('document', { createElement: () => ({ getContext: () => context }) });
    vi.stubGlobal('window', { innerHeight: 900 });
    vi.stubGlobal('self', globalThis);
    vi.stubGlobal('createImageBitmap', async () => ({ width: 1, height: 1 }));
    vi.spyOn(GLTFLoader.prototype, 'loadAsync').mockImplementation(function (this: GLTFLoader, url) {
      const bytes = readFileSync(resolve('public', url));
      return this.parseAsync(Uint8Array.from(bytes).buffer, '');
    });
  });
  afterAll(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

  it.each(['f16c', 'j20', 'f35b'])('%s keeps the panel batched while the stick, pedals and lamps follow the aircraft', id => {
    const shell = new CockpitShell(loadAircraftData(id));
    const { ac } = trimmedAircraft(id, { alt: 3000, V: 210 });
    const parts = shell.group.children;
    const pedals = parts.filter(o => o.name === 'cockpit:pedal');
    const lamps = parts.filter(o => o.name === 'cockpit:annunciator') as THREE.Mesh<THREE.PlaneGeometry, THREE.MeshBasicMaterial>[];
    expect(parts.filter(o => o.name === 'cockpit:instrument-hardware')).toHaveLength(1);
    expect(pedals).toHaveLength(2);
    expect(lamps).toHaveLength(2);
    const x = pedals[0].position.x;
    shell.resetPages(true);
    shell.update(ac, null, null, 'metric');
    const initial = lamps[0].material.map!.version;
    Object.assign(ac.cmd, { yaw: 0.8, brakeL: 1, brakeR: 0, roll: 1 });
    shell.cyclePage();
    shell.update(ac, null, null, 'metric');
    expect(pedals[0].position.x).toBeLessThan(x);
    expect(pedals[1].position.x).toBeGreaterThan(x);
    expect(pedals[0].rotation.y).toBeLessThan(pedals[1].rotation.y);
    expect(shell.group.getObjectByName('cockpit:trim-hat')!.parent!.rotation.x).toBeCloseTo(0.18);
    expect(lamps[0].material.map!.version).toBeGreaterThan(initial);
    const unchanged = lamps[0].material.map!.version;
    shell.cyclePage();
    shell.update(ac, null, null, 'metric');
    expect(lamps[0].material.map!.version).toBe(unchanged);
  });

  it.each(allAircraftIds())('%s uses a single aligned skin without modifying the source model', async id => {
    const data = loadAircraftData(id);
    const player = new AircraftVisual(data), original = new AircraftVisual(data);
    await original.load('');
    await player.load('', { cockpit: true });
    expect(player.source).toBe('glb');
    expect(PATTERNS[id].wing[0]).toBeLessThan(PATTERNS[id].wing[1]);
    const textures = new Set<THREE.CanvasTexture>();
    let panes = 0, curved = 0;
    player.modelFrame.traverseVisible(o => {
      if (!(o instanceof THREE.Mesh) || Array.isArray(o.material)) return;
      const source = original.modelFrame.getObjectByName(o.name);
      if (!(source instanceof THREE.Mesh) || Array.isArray(source.material)) return;
      const material = o.material as THREE.MeshStandardMaterial;
      if (material.userData.kind === 'glass' && /canopy|glass|windshield/i.test(o.name)) {
        expect(o.renderOrder).toBeGreaterThan(5);
        expect(o.renderOrder).toBeLessThan(6);
        panes++;
      }
      if (o.geometry !== source.geometry && /fuselage|airframe|hull_upper|radardometop/i.test(o.name)) {
        expect(o.geometry.userData.shared).toBeFalsy();
        expect(o.geometry.attributes.position.count).toBeGreaterThan(source.geometry.attributes.position.count);
        expect(o.geometry.attributes.position.count).toBeLessThan(3 * source.geometry.attributes.position.count);
        curved++;
      }
      if (!material.customProgramCacheKey().includes('airframe-skin')) return;
      expect(source.material.customProgramCacheKey()).not.toContain('airframe-skin');
      expect(material.transparent).toBe(false);
      const shader = { ...THREE.ShaderLib.standard, uniforms: {} } as THREE.WebGLProgramParametersWithUniforms;
      material.onBeforeCompile(shader, {} as THREE.WebGLRenderer);
      expect(shader.uniforms.uSkinBind.value.elements).toEqual(o.matrixWorld.elements);
      expect(shader.fragmentShader).toContain('skinDetail');
      textures.add(shader.uniforms.uSkinAtlas.value);
    });
    expect(curved).toBeGreaterThan(0);
    expect(panes).toBeGreaterThan(0);
    expect(textures.size).toBe(1);
    const [atlas] = textures;
    expect(atlas.image).toMatchObject({ width: ATLAS.width, height: ATLAS.height });
    const dispose = vi.spyOn(atlas, 'dispose');
    player.dispose();
    expect(dispose).toHaveBeenCalledOnce();
    original.dispose();
  });
});
