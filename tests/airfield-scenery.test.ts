import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import { FloatingOrigin } from '../src/render/FloatingOrigin';
import { AirfieldView } from '../src/render/airfield/AirfieldView';
import * as privateModels from '../src/render/privateModels';
import { RunwayLights } from '../src/render/runway/RunwayLights';
import { RunwayMesh } from '../src/render/runway/RunwayMesh';
import { Sky } from '../src/render/sky/Sky';
import { CloudField } from '../src/render/sky/Clouds';
import { visualCurvatureDrop } from '../src/render/terrain/TerrainMaterial';
import { LAYOUTS, pavedAt } from '../src/world/airfieldLayout';
import { terrainHeightRaw } from '../src/world/terrainHeight';

const sky = new Sky(), clouds = new CloudField(sky);
const renderer = { capabilities: { getMaxAnisotropy: () => 1 } } as THREE.WebGLRenderer;
const labels = new Map<string, THREE.Matrix3>();

beforeAll(() => {
  vi.spyOn(privateModels, 'privateModel').mockReturnValue(null);
  vi.stubGlobal('document', { createElement: () => {
    let matrix = new THREE.Matrix3();
    const stack: THREE.Matrix3[] = [];
    const canvas = { width: 0, captions: [] as string[], dashes: [] as number[][] };
    const context = new Proxy({
      fillStyle: '',
      fillRect(x: number, y: number, w: number, h: number) {
        if (this.fillStyle === '#e8e8e2' && Math.abs(2 * x + w - canvas.width) < 0.001) canvas.dashes.push([y, y + h]);
      },
      getImageData: () => ({ data: new Uint8ClampedArray() }),
      createLinearGradient: () => ({ addColorStop() {} }),
      save() { stack.push(matrix.clone()); },
      restore() { matrix = stack.pop()!; },
      rotate(a: number) { matrix.multiply(new THREE.Matrix3().makeRotation(a)); },
      scale(x: number, y: number) { matrix.multiply(new THREE.Matrix3().makeScale(x, y)); },
      fillText(text: string) { labels.set(text, matrix.clone()); canvas.captions.push(text); },
    }, { get: (o, k) => Reflect.get(o, k) ?? (() => {}) });
    return Object.assign(canvas, { getContext: () => context });
  } });
});
afterAll(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

for (const layout of LAYOUTS) describe(layout.field.id, () => {
  const field = layout.field, origin = new FloatingOrigin();
  const view = new AirfieldView(layout, sky, clouds, 1);
  const update = (wind: number, speed: number, night = 0) => {
    view.update(origin, origin.n, origin.e, 0, wind, speed, night);
    view.group.updateMatrixWorld();
  };

  beforeAll(() => {
    origin.set(...field.point(150), -field.elevation - 3);
    view.enableAtmosphere();
    update(0, 0);
  });

  it('shows the correct non-mirrored number when approaching either end', () => {
    const runway = new RunwayMesh(sky, clouds, renderer, field);
    for (const [end, designation] of field.numbers.entries()) {
      const mesh = runway.group.children[end * 2] as THREE.Mesh;
      const { position, uv } = mesh.geometry.attributes;
      const dir = end ? -1 : 1;
      const right = dir * (position.getX(1) - position.getX(0)) / (uv.getX(1) - uv.getX(0));
      const forward = -dir * (position.getZ(2) - position.getZ(0)) / (uv.getY(2) - uv.getY(0));
      const glyph = labels.get(designation)!.elements;
      expect(glyph[0] * right).toBeGreaterThan(0);
      expect(glyph[4] * forward).toBeGreaterThan(0);
    }
  });

  it('keeps a 20 m gap between 30 m centreline dashes across both texture joins', () => {
    const runway = new RunwayMesh(sky, clouds, renderer, field);
    const [a, middle, b] = runway.group.children.map(o => {
      const mesh = o as THREE.Mesh<THREE.PlaneGeometry, THREE.ShaderMaterial>;
      const image = mesh.material.uniforms.uMap.value.image;
      const scale = field.width / image.width;
      return { dashes: image.dashes as number[][], length: image.height * scale, scale };
    });
    const [start, end] = middle.dashes[0].map(v => v * middle.scale);
    expect(end - start).toBeCloseTo(30);
    expect(a.length - a.dashes.at(-1)![1] * a.scale + start).toBeCloseTo(20);
    expect(b.length - b.dashes.at(-1)![1] * b.scale + middle.length - end).toBeCloseTo(20);
  });

  it('keeps all paving and its paint above the curved grass between vertices', () => {
    const paving = view.group.children.filter(o => o instanceof THREE.Mesh && o.material instanceof THREE.ShaderMaterial) as THREE.Mesh[];
    expect(paving.length).toBeGreaterThanOrEqual(2);
    for (const mesh of paving) {
      const p = mesh.geometry.getAttribute('position');
      let clearance = Infinity;
      for (let i = 0; i < p.count; i++) {
        const j = i % 3 === 2 ? i - 2 : i + 1;
        const sag = visualCurvatureDrop((p.getX(i) - p.getX(j)) / 2, (p.getZ(i) - p.getZ(j)) / 2);
        clearance = Math.min(clearance, (p.getY(i) + p.getY(j)) / 2 - sag);
      }
      expect(clearance).toBeGreaterThan(0.01);
    }
  });

  it('leaves less than 2 cm of tire under the runway near a parked aircraft', () => {
    const runway = new RunwayMesh(sky, clouds, renderer, field);
    const [north, east] = field.point(150);
    const down = -field.elevation - 0.55;
    runway.update(north, east, down);
    const top = runway.group.children[0].position.y - down;
    expect(top - terrainHeightRaw(north, east)).toBeLessThan(0.02);
    expect(top - field.elevation - visualCurvatureDrop(80, field.width / 2)).toBeGreaterThan(0.01);
  });

  it('lets both windsocks hang in calm air and stream downwind in world coordinates', () => {
    const cloths: THREE.Mesh[] = [];
    view.group.traverse(o => {
      if (o instanceof THREE.Mesh && o.geometry instanceof THREE.CylinderGeometry && o.geometry.parameters.height === 3.6) cloths.push(o);
    });
    expect(cloths).toHaveLength(2);
    for (const cloth of cloths) {
      const tip = () => cloth.localToWorld(new THREE.Vector3(0, 0, -3.6)).sub(cloth.localToWorld(new THREE.Vector3()));
      update(0, 0);
      expect(tip().y).toBeLessThan(-3);
      for (const from of [0, Math.PI / 2, Math.PI, 3 * Math.PI / 2]) {
        update(from, 12);
        expect(tip().dot(new THREE.Vector3(-Math.sin(from), 0, Math.cos(from)))).toBeGreaterThan(3.5);
      }
    }
  });

  it('gives each hangar a distinct bay number at its named field', () => {
    const doors: string[][] = [];
    view.group.traverse(o => {
      if (o instanceof THREE.Mesh && o.material.map?.image.captions?.length && o.material.name !== 'runway:distance') {
        doors.push(o.material.map.image.captions);
      }
    });
    expect(doors).toEqual(['01', '02'].map(n => expect.arrayContaining([field.name.toUpperCase(), n])));
  });

  it('batches the markers for both directions, with each number counting thousands of feet still to roll', () => {
    const boards = view.group.children.filter(o => o instanceof THREE.Mesh && o.material.name === 'runway:distance') as THREE.Mesh[];
    expect(boards).toHaveLength(1);
    const { position, normal, uv } = boards[0].geometry.attributes;
    const count = Math.floor(field.length / 304.8);
    expect(position.count).toBe(count * 12);
    for (let i = 0; i < position.count; i += 6) {
      const dir = normal.getZ(i);
      const u = -position.getZ(i);
      const digit = 1 + Math.round(Math.min(uv.getX(i), uv.getX(i + 2)) * count);
      expect(digit * 304.8).toBeCloseTo(dir > 0 ? field.length - u : u, 0);
      for (let k = 0; k < 6; k++) {
        const v = position.getX(i + k);
        expect(Math.abs(v)).toBeGreaterThan(field.width / 2 + 10);
        expect(pavedAt(...field.point(u, v))).toBe(false);
      }
    }
  });

  it('roots a single batch of trees outside the fence and hides it from distant views', () => {
    const trees = view.group.getObjectByName('airfield:trees') as THREE.InstancedMesh;
    expect(trees.count).toBeGreaterThan(100);
    expect(trees.geometry.attributes.position.count * trees.count / 3).toBeLessThan(15000);
    const matrix = new THREE.Matrix4();
    for (let i = 0; i < trees.count; i++) {
      trees.getMatrixAt(i, matrix);
      const [v, y, z] = matrix.elements.slice(12, 15);
      expect(v < layout.site[2] - 50 || v > layout.site[3] + 50).toBe(true);
      expect(y + field.elevation).toBeCloseTo(terrainHeightRaw(...field.point(-z, v)), 4);
    }
    origin.set(...field.point(150), -field.elevation - 12000);
    update(0, 0);
    expect(view.group.visible).toBe(true);
    expect(trees.visible).toBe(false);
    origin.set(...field.point(150), -field.elevation - 3);
    update(0, 0);
    expect(trees.visible).toBe(true);
    expect((trees.material as THREE.Material).customProgramCacheKey()).toContain('local-atmosphere');
  });

  it('switches apron light pools with dusk and keeps the static lamps fixed across origin moves', () => {
    const lights = new RunwayLights(field);
    const positions = lights.points.geometry.getAttribute('position') as THREE.BufferAttribute;
    const lamps = layout.props.filter(p => p.kind === 'floodlight');
    const pave = view.group.children.find(o => o instanceof THREE.Mesh && o.material instanceof THREE.ShaderMaterial) as THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>;
    const spots = pave.material.uniforms.uFloodlights.value as THREE.Vector3[];
    expect(spots).toHaveLength(lamps.length);
    for (const night of [0, 0.5, 1, 0]) {
      origin.set(...field.point(200 + 2000 * night, -300 * night), -field.elevation - 5);
      update(0, 0, night);
      lights.update(origin, origin.n, origin.e, -origin.d, 1);
      const actual: THREE.Vector3[] = [];
      for (let i = 0; i < positions.count; i++) if (positions.getY(i) > 19) {
        actual.push(new THREE.Vector3().fromBufferAttribute(positions, i).add(lights.points.position));
      }
      expect(actual).toHaveLength(2 * lamps.length);
      lamps.forEach((p, i) => {
        const [n, e] = field.point(p.u, p.v - 20);
        expect(spots[i].toArray()).toEqual([n - field.north0, e - field.east0, night]);
        for (const du of [-0.8, 0.8]) {
          const point = origin.place(...field.point(p.u + du, p.v - 0.3), -field.elevation - 20, new THREE.Vector3());
          expect(Math.min(...actual.map(a => a.distanceTo(point)))).toBeLessThan(0.001);
        }
      });
    }
    expect(positions.version).toBe(0);
  });
});
