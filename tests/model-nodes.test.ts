import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import { CockpitShell } from '../src/render/aircraft/CockpitShell';
import { tunePbr } from '../src/render/aircraft/AircraftVisual';
import { bombMesh } from '../src/render/weapons/BombMesh';
import type { MaterialDef } from '../tools/glb-writer';
import type { BombData } from '../src/sim/data/weaponSchema';
import ls6 from '../data/weapons/ls6.json';
import { axesToQuaternion } from '../src/render/frames';
import { fromOffsets, placed, tipTrailingEdge } from '../src/render/aircraft/placement';
import { allAircraftIds, loadAircraftData } from './helpers/load';

/**
 * Converted models' node maps (`model.nodes`, hinge lines in model space): taken into the body frame with the
 * model transform, every control surface rotates with the documented sense (docs/data-format.md: horizontal
 * surfaces TE down, leading-edge devices LE down, vertical surfaces TE left for a positive deflection), and every
 * drive is one the visual knows.
 */
const HORIZONTAL = /^(stab|ail|flaperon|elevon|canard)/;
const LEADING = /^(lef|levcon)/;
const VERTICAL = /^(vtail|rudder)/;

for (const id of allAircraftIds()) {
  const data = loadAircraftData(id);
  const m = data.model;
  if (!m) continue;
  describe(`model node map (${id})`, () => {
    const q = axesToQuaternion(m.transform.axes as [string, string, string]);
    const effectors = new Set(data.effectors.map((e) => e.id));
    it('control-surface hinges rotate with the documented sense', () => {
      let checked = 0;
      for (const [name, n] of Object.entries(m.nodes)) {
        if (!effectors.has(n.drive) || !n.hinge || n.scale) continue;
        const [p1, p2] = n.hinge.map((p) => new THREE.Vector3().fromArray(p));
        // body-frame rotation axis of a positive deflection
        const a = p2.sub(p1).applyQuaternion(q).normalize().multiplyScalar(Math.sign(n.gain ?? 1));
        const what = `${name} (${n.drive})`;
        if (HORIZONTAL.test(n.drive)) expect(a.y, what).toBeGreaterThan(0.2);
        else if (LEADING.test(n.drive)) expect(a.y, what).toBeLessThan(-0.2);
        else if (VERTICAL.test(n.drive)) expect(a.z, what).toBeGreaterThan(0.2);
        else continue;
        checked++;
      }
      expect(checked).toBeGreaterThan(0);
    });
    it('thrust-vectoring nozzles swivel in the same (canted) plane and sense as the thrust vector', () => {
      for (const e of data.propulsion.engines) {
        if (!e.tvc?.pitchEffector) continue;
        const c = ((e.tvc.planeCant_deg ?? 0) * Math.PI) / 180;
        // physics: +deflection rotates the thrust (and the nozzle) about e_p = (0, cos c, sin c) → exit down/inboard
        const ep = new THREE.Vector3(0, Math.cos(c), Math.sin(c));
        for (const [name, n] of Object.entries(m.nodes)) {
          if (n.drive !== e.tvc.pitchEffector || !n.hinge || n.scale) continue;
          const [p1, p2] = n.hinge.map((p) => new THREE.Vector3().fromArray(p));
          const a = p2.sub(p1).applyQuaternion(q).normalize().multiplyScalar(Math.sign(n.gain ?? 1));
          expect(a.dot(ep), `${name} (${n.drive})`).toBeGreaterThan(0.98);
        }
      }
    });
    it('every drive is an effector, a gear unit, a weapon bay or a known model drive', () => {
      const units = new Set(data.gear.units.map((u) => u.id));
      for (const [name, n] of Object.entries(m.nodes)) {
        const d = n.drive;
        // the 0..1 drives of AircraftVisual.driveValue; the lift-system ones only with a lift system
        const ok =
          effectors.has(d) ||
          ['gear', 'canopy', 'nozzleArea'].includes(d) ||
          (!!data.propulsion.stovl && ['stovl', 'liftFan'].includes(d)) ||
          (d.startsWith('gearCompression:') && units.has(d.slice(16))) ||
          (d.startsWith('bay:') && !!data.stores?.bays.some((b) => b.id === d.slice(4)));
        expect(ok, `${name}: drive ${d}`).toBe(true);
      }
    });
  });
}

describe('drawn surfaces', () => {
  const wing = loadAircraftData('j20').geometry.planform!.surfaces.find((s) => s.kind === 'wing')!;
  it('the aero wing tip trailing edge is where the data puts the wingtip vortex anchors', () => {
    const tips = loadAircraftData('j20').effects!.wingtips_m!;
    for (const [i, side] of [[0, -1], [1, 1]] as const) {
      const t = tipTrailingEdge(wing, side);
      for (let k = 0; k < 3; k++) expect(t[k]).toBeCloseTo(tips[i][k], 3);
    }
  });
  it('drawn geometry replaces the planform fields, then the offset moves the root', () => {
    const d = placed(wing, { wing: { sweepLE_deg: 50, tipChord_m: 1, offset_m: [-1, 0, 0.5] } });
    expect(d.sweepLE_deg).toBe(50);
    expect(d.tipChord_m).toBe(1);
    expect(d.rootChord_m).toBe(wing.rootChord_m);
    expect(d.rootLE_m).toEqual([wing.rootLE_m[0] - 1, wing.rootLE_m[1], wing.rootLE_m[2] + 0.5]);
    expect(placed(wing, fromOffsets({ wing: [-1.3, 0, 0] })).rootLE_m[0]).toBeCloseTo(wing.rootLE_m[0] - 1.3, 9);
    expect(placed(wing, undefined)).toBe(wing);
  });
});

describe('converted canopy materials', () => {
  it('preserves glazing authored through texture alpha even with unit base opacity', () => {
    const group = new THREE.Group(), m = new THREE.MeshStandardMaterial({ transparent: true, opacity: 1 });
    m.name = 'CanopyGlass';
    const mesh = new THREE.Mesh(new THREE.BufferGeometry(), m);
    group.add(mesh);
    tunePbr(group);
    expect(mesh.material).toMatchObject({ transparent: true, userData: { kind: 'glass' } });
  });
  it('keeps opaque canopy and windshield pieces painted and separates shared surfaces before tuning', () => {
    const group = new THREE.Group();
    const glaze = new THREE.MeshStandardMaterial({ transparent: true, opacity: 0.28, depthWrite: false });
    const frame = new THREE.Mesh(new THREE.BufferGeometry(), glaze);
    frame.name = 'CanopyFrameInner';
    const window = new THREE.Mesh(new THREE.BufferGeometry(), glaze);
    window.name = 'canopy';
    const body = new THREE.MeshStandardMaterial();
    const windscreen = new THREE.Mesh(new THREE.BufferGeometry(), [body, glaze]);
    windscreen.name = 'windshield';
    const optics = new THREE.Mesh(new THREE.BufferGeometry(), glaze);
    optics.name = 'eots';
    const decal = new THREE.Mesh(new THREE.BufferGeometry(), glaze);
    decal.name = 'FuselageLogoLeft';
    group.add(frame, window, windscreen, optics, decal);
    tunePbr(group);
    expect(frame.material).toMatchObject({ transparent: false, opacity: 1, depthWrite: true, userData: { kind: 'paint' } });
    expect(window.material).toMatchObject({ transparent: true, opacity: 0.28, depthWrite: false, userData: { kind: 'glass' } });
    expect(windscreen.material[0].userData.kind).toBe('paint');
    expect(windscreen.material[1]).toBe(window.material);
    expect(optics.material.userData.kind).toBe('glass');
    expect(decal.material).toMatchObject({ transparent: true, userData: { kind: 'paint' } });
  });

  it('converts a shared AC3D material into separate opaque frame and blended pane primitives', () => {
    const dir = mkdtempSync(join(tmpdir(), 'cockpit-conversion-'));
    try {
      const xml = join(dir, 'fixture-set.xml'), out = join(dir, 'fixture.glb');
      writeFileSync(xml, '<PropertyList><path>fixture.ac</path></PropertyList>');
      const primitive = (name: string) => `OBJECT poly\nname "${name}"\nnumvert 3\n0 0 0\n1 0 0\n0 1 0\nnumsurf 1\nSURF 0x30\nmat 0\nrefs 3\n0 0 0\n1 0 0\n2 0 0\nkids 0`;
      writeFileSync(join(dir, 'fixture.ac'), `AC3Db\nMATERIAL "shared" rgb 1 1 1 amb 0 0 0 emis 0 0 0 spec 0 0 0 shi 0 trans 0.72\nOBJECT world\nkids 2\n${primitive('CanopyFrame')}\n${primitive('canopy')}\n`);
      execFileSync(process.execPath, ['--import', 'tsx', 'tools/convert-fg.ts', '--xml', xml, '--out', out, '--nodes', join(dir, 'nodes.json'), '--hinges', join(dir, 'hinges.json'), '--keypoints', join(dir, 'keypoints.json')], { stdio: 'pipe' });
      const bytes = readFileSync(out);
      const { materials } = JSON.parse(bytes.toString('utf8', 20, 20 + bytes.readUInt32LE(12))) as { materials: MaterialDef[] };
      expect(materials).toHaveLength(2);
      const frame = materials.find(m => m.extras?.canopySurface === 'paint')!;
      expect(frame.alphaMode ?? 'OPAQUE').toBe('OPAQUE');
      expect(frame.pbrMetallicRoughness?.baseColorFactor?.[3]).toBe(1);
      const pane = materials.find(m => m.extras?.canopySurface === 'glass')!;
      expect(pane.alphaMode).toBe('BLEND');
      expect(pane.pbrMetallicRoughness?.baseColorFactor?.[3]).toBeCloseTo(0.28);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});

it('draws the compact carried silhouette with or without a pylon, but keeps the free mesh expanded', () => {
  const span = (model: THREE.Object3D) => {
    const bounds = new THREE.Box3();
    for (const wing of model.children.filter(c => c.name === 'glide-wing')) bounds.expandByObject(wing);
    return bounds.getSize(new THREE.Vector3()).y;
  };
  const data = ls6 as BombData;
  const internal = bombMesh(data, undefined, 'carried');
  expect(internal.getObjectByName('bomb-pylon')).toBeUndefined();
  expect(span(internal)).toBeGreaterThan(0);
  expect(span(bombMesh(data, 0.1))).toEqual(span(internal));
  expect(span(bombMesh(data))).toBeGreaterThan(span(internal) * 2);
});

describe('cockpit displays and glass', () => {
  afterEach(() => { vi.unstubAllGlobals(); });
  const shell = (id: string) => {
    const g = new Proxy({ getImageData: () => ({ data: new Uint8ClampedArray() }) }, {
      get: (target, key) => Reflect.get(target, key) ?? (() => {}),
    });
    vi.stubGlobal('document', { createElement: () => ({ getContext: () => g }) });
    return new CockpitShell(loadAircraftData(id));
  };
  it('pairs the F-35 pages in one bezel; the other layouts retain separate pages and differently sized instruments', () => {
    const width = (s: CockpitShell, name: string) => (s.group.getObjectByName(name) as THREE.Mesh<THREE.PlaneGeometry>).geometry.parameters.width;
    const classic = shell('f16c'), panoramic = shell('f35b'), wide = shell('su57');
    expect(width(panoramic, 'mfd:panoramic-bezel')).toBeGreaterThan(2 * width(panoramic, 'mfd:sa'));
    expect(panoramic.group.getObjectByName('mfd:rwr')!.position.y).toBeLessThan(panoramic.group.getObjectByName('mfd:fcr')!.position.y);
    expect(classic.group.children.filter(m => m.name === 'mfd:bezel')).toHaveLength(2);
    expect(classic.group.getObjectByName('mfd:rwr')!.position.y).toBe(0);
    expect(width(wide, 'mfd:sa')).toBeGreaterThan(width(classic, 'mfd:sa'));
  });
  it('compensates adapted HDR exposure without blacking out the non-HDR display at night', () => {
    const screen = shell('f16c').group.getObjectByName('mfd:sa') as THREE.Mesh<THREE.PlaneGeometry, THREE.MeshBasicMaterial>;
    const gain = (exposure: number, type: THREE.TextureDataType) => {
      const renderer = { toneMappingExposure: exposure, getRenderTarget: () => ({ texture: { type } }) } as THREE.WebGLRenderer;
      screen.onBeforeRender(renderer, new THREE.Scene(), new THREE.Camera(), screen.geometry, screen.material, new THREE.Group());
      return screen.material.color.r;
    };
    const day = gain(0.35, THREE.HalfFloatType);
    const night = gain(525, THREE.HalfFloatType) * 1500;
    expect(night).toBeGreaterThan(day / 2);
    expect(night).toBeLessThan(day);
    expect(gain(525, THREE.UnsignedByteType)).toBeCloseTo(night);
    expect(gain(0.35, THREE.HalfFloatType)).toEqual(day);
  });
  it('tracks the tilted pane in CSS pixels through camera and body transforms and rejects the rear view', () => {
    const id = 'f16c', s = shell(id);
    const eye = new THREE.Vector3().fromArray(loadAircraftData(id).geometry.pilotEye_m);
    const cam = new THREE.PerspectiveCamera(65, 16 / 9, 0.05, 100);
    cam.position.copy(eye); cam.up.set(0, 0, -1); cam.lookAt(eye.clone().add(new THREE.Vector3(1, 0, 0)));
    s.group.add(cam);
    const px = s.projectHudAperture(cam, 1280, 720)!;
    expect(px[0][0]).toBeLessThan(px[1][0]); expect(px[0][1]).toBeLessThan(px[3][1]);
    expect(px[0][0] + px[1][0]).toBeCloseTo(1280);
    expect(px[1][0] - px[0][0]).not.toBeCloseTo(px[2][0] - px[3][0]);
    s.group.position.set(13, -25, 30); s.group.rotation.z = 0.6;
    const smaller = s.projectHudAperture(cam, 640, 360)!;
    smaller.forEach(([x, y], i) => { expect(x * 2).toBeCloseTo(px[i][0]); expect(y * 2).toBeCloseTo(px[i][1]); });
    cam.rotateY(Math.PI);
    expect(s.projectHudAperture(cam, 1280, 720)).toBeNull();
  });
});
