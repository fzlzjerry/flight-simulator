import * as THREE from 'three';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FlightNavigation } from '../src/control/FlightNavigation';
import { lang, setLang } from '../src/i18n';
import { CockpitShell } from '../src/render/aircraft/CockpitShell';
import { loadAircraftData } from './helpers/load';
import { trimmedAircraft } from './helpers/sim';

const initialLanguage = lang();
afterEach(() => { setLang(initialLanguage); vi.unstubAllGlobals(); });

function cockpit(id: string) {
  const createElement = () => {
    const labels: string[] = [];
    const canvas = { labels, getContext: () => g };
    const g = new Proxy({
      canvas,
      fillText: (text: string) => labels.push(text),
      getImageData: () => ({ data: new Uint8ClampedArray() }),
    }, { get: (obj, key) => Reflect.get(obj, key) ?? (() => {}) });
    return canvas;
  };
  vi.stubGlobal('document', { createElement });
  const data = loadAircraftData(id);
  const shell = new CockpitShell(data);
  const mesh = shell.group.getObjectByName('mfd:sa') as THREE.Mesh<THREE.PlaneGeometry, THREE.MeshBasicMaterial>;
  const labels = (mesh.material.map!.image as ReturnType<typeof createElement>).labels;
  const eye = new THREE.Vector3(...data.geometry.pilotEye_m);
  const camera = new THREE.PerspectiveCamera(65, 16 / 9, 0.05, 100);
  camera.position.copy(eye); camera.up.set(0, 0, -1); camera.lookAt(eye.clone().add(new THREE.Vector3(1, 0, 0)));
  shell.group.add(camera);
  shell.group.rotation.set(0.13, 0.54, -0.2); shell.group.position.set(41, 70, -300);
  shell.group.updateMatrixWorld(true);
  const press = (u: number, v: number) => {
    const vertex = (i: number) => new THREE.Vector3().fromBufferAttribute(mesh.geometry.getAttribute('position'), i);
    const p = vertex(0).lerp(vertex(1), u).lerp(vertex(2).lerp(vertex(3), u), 1 - v);
    mesh.localToWorld(p).project(camera);
    return shell.hitTest(camera, (1 + p.x) * 640, (1 - p.y) * 360, 1280, 720);
  };
  return { shell, labels, press, camera };
}

describe('cockpit flight pages', () => {
  it.each(['f16c', 'su57', 'f35b'])('picks the projected right display and its NAV keys on %s', id => {
    const { shell, press, camera } = cockpit(id);
    expect(shell.page).toBe('sa');
    expect(press(0.5, 0.5)).toBe('page');
    expect(shell.cyclePage()).toBe('nav');
    expect(press(1 / 6, 0.92)).toBe('page');
    expect(press(0.5, 0.92)).toBe('destination');
    expect(press(5 / 6, 0.92)).toBe('autopilot');
    expect(press(1.07, 0.92)).toBeNull();
    expect(shell.cyclePage()).toBe('engine');
    expect(press(5 / 6, 0.92)).toBe('page');
    expect(shell.cyclePage()).toBe('flight');
    expect(shell.cyclePage()).toBe('sa');
    expect(shell.hitTest(camera, 640, 360, 1280, 720)).toBeNull();
    shell.group.visible = false;
    expect(press(0.5, 0.5)).toBeNull();
  });

  it('draws live localized navigation, twin engine and flight data on the same canvas', () => {
    const { shell, labels } = cockpit('su57');
    const { ac } = trimmedAircraft('su57', { alt: 3000, V: 220 });
    const nav = new FlightNavigation();
    setLang('en');
    shell.cyclePage();
    shell.update(ac, null, null, 'metric');
    expect(labels).toContain('SELECT DEST');
    setLang('zh');
    nav.reset('north'); nav.toggleAutopilot(ac);
    shell.setNavigation(nav.status(ac));
    labels.length = 0;
    shell.update(ac, null, null, 'metric');
    expect(labels).toEqual(expect.arrayContaining(['AP ON', '北方机场  03/21', '50.0 KM', '3000 M']));
    labels.length = 0;
    shell.cyclePage();
    shell.update(ac, null, null, 'imperial');
    expect(labels).toEqual(expect.arrayContaining(['PWR 1', 'PWR 2', expect.stringMatching(/^FF .* LB\/MIN$/)]));
    labels.length = 0;
    shell.cyclePage();
    shell.update(ac, null, null, 'imperial');
    expect(labels).toEqual(expect.arrayContaining(['KT', 'FT', '9843', 'AGL 9843 FT']));
    expect(labels.join()).not.toMatch(/NaN|Infinity/);
  });
});
