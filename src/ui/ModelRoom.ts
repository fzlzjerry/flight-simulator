import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import type { AircraftData } from '../sim/data/schema';
import { AirframeExhibit, INITIAL_CUT, VIEWS, type CabinFocus, type ExhibitView, type GearFocus } from '../render/aircraft/AirframeExhibit';
import './ModelRoom.css';

const views = Object.keys(VIEWS) as ExhibitView[];

export async function openModelRoom(parent: HTMLElement, aircraft: AircraftData[], selected: string): Promise<void> {
  const dialog = document.createElement('dialog');
  dialog.className = 'model-room';
  dialog.setAttribute('aria-labelledby', 'model-title');
  dialog.innerHTML = `
    <header>
      <h2 id="model-title">Aircraft viewer</h2>
      <select aria-label="Aircraft">${aircraft.map(a => `<option value="${a.id}">${a.name}</option>`).join('')}</select>
      <button class="room-reset" type="button" aria-label="Reset view" title="Reset view">
        <svg viewBox="0 0 24 24"><path d="M4 10a8.2 8.2 0 1 1 1.6 7M4 4v6h6"/></svg>
        <span>Reset view</span>
      </button>
      <button class="room-close" type="button" aria-label="Close" title="Close"><svg viewBox="0 0 24 24"><path d="M5 5l14 14M5 19L19 5"/></svg></button>
    </header>
    <nav aria-label="Model views">
      ${views.map(view => `<button type="button" data-view="${view}">${VIEWS[view]}</button>`).join('')}
    </nav>
    <div class="room-stage">
      <canvas tabindex="0" aria-label="Rotate with arrow keys, zoom with plus or minus"></canvas>
      <div class="room-status" role="status"></div>
    </div>
    <div class="room-tools">
      <div class="room-angle" data-angles="gear">
        <button type="button" data-gear="nose">Nose gear</button>
        <button type="button" data-gear="main">Main gear</button>
        <button type="button" data-gear="well">Nose wheel well</button>
      </div>
      <div class="room-angle" data-angles="cockpit">
        <button type="button" data-cabin="overview">Full cockpit</button>
        <button type="button" data-cabin="seat">Seat and harness</button>
        <button type="button" data-cabin="panel">Flight instruments</button>
      </div>
      <label class="room-slider"><span></span><input type="range" min="0" max="100" step="1"><output></output></label>
      <span class="room-note"></span>
    </div>
    <footer>
      <span>Drag to rotate · Scroll to zoom · Right-drag to pan</span>
      <span class="room-touch">Drag to rotate · Pinch to zoom</span>
      <span>Illustrative game model · Not an engineering reference</span>
    </footer>`;
  parent.appendChild(dialog);
  const select = dialog.querySelector('select')!;
  select.value = selected;
  const canvas = dialog.querySelector('canvas')!, stage = dialog.querySelector<HTMLElement>('.room-stage')!;
  const message = dialog.querySelector<HTMLElement>('.room-status')!;
  const range = dialog.querySelector('input')!;
  const slider = dialog.querySelector<HTMLLabelElement>('.room-slider')!;
  const gears = dialog.querySelector<HTMLElement>('[data-angles="gear"]')!;
  const cabin = dialog.querySelector<HTMLElement>('[data-angles="cockpit"]')!;
  const note = dialog.querySelector<HTMLElement>('.room-note')!;
  const status = (text: string) => { message.hidden = !text; message.textContent = text; };
  const closed = new Promise<void>(resolve => dialog.addEventListener('close', () => resolve(), { once: true }));
  dialog.querySelector<HTMLButtonElement>('.room-close')!.onclick = () => dialog.close();
  dialog.onkeydown = e => e.stopPropagation();
  dialog.showModal();
  let renderer: THREE.WebGLRenderer | undefined, controls: OrbitControls | undefined;
  let env: THREE.WebGLRenderTarget | undefined, observer: ResizeObserver | undefined;
  let exhibit: AirframeExhibit | undefined, version = 0, pending = 0;
  try {
    const output = renderer = new THREE.WebGLRenderer({ canvas, alpha: true, antialias: true });
    output.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
    output.localClippingEnabled = true;
    output.shadowMap.enabled = true;
    output.shadowMap.type = THREE.PCFShadowMap;
    output.shadowMap.autoUpdate = false;
    output.toneMapping = THREE.ACESFilmicToneMapping;
    const scene = new THREE.Scene();
    const room = new RoomEnvironment(), generator = new THREE.PMREMGenerator(output);
    env = generator.fromScene(room, 0.04);
    room.dispose(); generator.dispose();
    scene.environment = env.texture;
    scene.environmentIntensity = 0.45;
    const key = new THREE.DirectionalLight(0xfff1dc, 2.5), rim = new THREE.DirectionalLight(0xc2e2ff, 1.9);
    key.castShadow = true;
    key.shadow.mapSize.set(2048, 2048);
    key.shadow.bias = -0.0002;
    rim.position.set(4, 3, -6);
    scene.add(key, key.target, rim, new THREE.HemisphereLight(0xe2efff, 0xb0b8c6, 0.75));
    const camera = new THREE.PerspectiveCamera(33, 1, 0.015, 300);
    const orbit = controls = new OrbitControls(camera, canvas);
    orbit.zoomSpeed = 1.15;
    orbit.rotateSpeed = 0.8;
    const render = () => {
      if (pending || !exhibit) return;
      pending = requestAnimationFrame(() => {
        pending = 0;
        if (dialog.open && exhibit) output.render(scene, camera);
      });
    };
    orbit.addEventListener('change', render);
    let view: ExhibitView = 'section', gear: GearFocus = 'nose', angle: CabinFocus = 'overview';
    const amounts = { section: INITIAL_CUT, gear: 100, well: 100 };
    const sliderType = () => view === 'gear' ? gear === 'well' ? 'well' : 'gear' : 'section';
    const reframe = () => {
      if (!exhibit) return;
      camera.fov = view === 'cockpit' && angle !== 'overview' ? (angle === 'seat' ? 56 : 52) : 33;
      camera.updateProjectionMatrix();
      const { target, position } = exhibit.framing(camera.aspect, camera.fov, gear, angle);
      const extent = view === 'cockpit' ? 1.58 : view === 'gear' ? 3.4 : view === 'section' ? 14 : 5.8;
      key.target.position.copy(target);
      key.position.set(-4, view === 'gear' ? -6 : 8, 5).setLength(extent * 2).add(target);
      key.shadow.normalBias = 0.0017 * extent;
      Object.assign(key.shadow.camera, { top: extent, right: extent, bottom: -extent, left: -extent, far: extent * 4 });
      key.shadow.camera.updateProjectionMatrix();
      output.shadowMap.needsUpdate = true;
      output.toneMappingExposure = view === 'cockpit' ? 1.21 : view === 'gear' ? 0.59 : 0.82;
      camera.position.copy(position);
      orbit.target.copy(target);
      const distance = position.distanceTo(target);
      orbit.minDistance = Math.max(0.1, distance * 0.045);
      orbit.maxDistance = Math.min(200, distance * 3.5);
      orbit.update();
      render();
    };
    const resize = () => {
      const width = stage.clientWidth, height = stage.clientHeight;
      if (!width || !height) return;
      output.setSize(width, height, false);
      camera.aspect = width / height;
      camera.updateProjectionMatrix();
      reframe();
    };
    observer = new ResizeObserver(resize);
    observer.observe(stage);
    resize();
    const show = () => {
      dialog.querySelectorAll<HTMLElement>('[data-view]').forEach(el => el.setAttribute('aria-pressed', String(view === el.dataset.view)));
      gears.querySelectorAll<HTMLElement>('[data-gear]').forEach(el => el.setAttribute('aria-pressed', String(gear === el.dataset.gear)));
      cabin.querySelectorAll<HTMLElement>('[data-cabin]').forEach(el => el.setAttribute('aria-pressed', String(angle === el.dataset.cabin)));
      gears.hidden = view !== 'gear';
      cabin.hidden = view !== 'cockpit';
      slider.hidden = view !== 'section' && view !== 'gear';
      note.hidden = view !== 'engines' && view !== 'wing';
      note.textContent = view === 'engines' ? 'Fan, casing and exposed rotor sections' : 'Spars, ribs and wingtip';
      slider.querySelector('span')!.textContent = view === 'gear' ? 'Extension' : 'Skin removed';
      range.value = String(amounts[sliderType()]);
      slider.querySelector('output')!.value = `${range.value}%`;
      exhibit?.show(view, Number(range.value));
      reframe();
    };
    const load = async () => {
      const request = ++version;
      exhibit?.dispose();
      exhibit = undefined;
      status('Loading model…');
      canvas.style.visibility = 'hidden';
      try {
        const item = await AirframeExhibit.load(aircraft.find(a => a.id === select.value)!);
        if (request !== version || !dialog.open) { item.dispose(); return; }
        exhibit = item;
        amounts.well = item.wellExtension;
        scene.add(item.visual.root);
        show();
        output.render(scene, camera);
        canvas.style.visibility = '';
        status('');
      } catch (error) {
        if (request !== version || !dialog.open) return;
        console.error(error);
        status('Model unavailable. Choose another aircraft or reopen the viewer.');
      }
    };
    select.onchange = () => void load();
    dialog.querySelector<HTMLButtonElement>('.room-reset')!.onclick = reframe;
    dialog.querySelectorAll<HTMLButtonElement>('[data-view]').forEach(button => {
      button.onclick = () => { view = button.dataset.view as ExhibitView; show(); };
    });
    gears.querySelectorAll<HTMLButtonElement>('[data-gear]').forEach(button => {
      button.onclick = () => { gear = button.dataset.gear as GearFocus; show(); };
    });
    cabin.querySelectorAll<HTMLButtonElement>('[data-cabin]').forEach(button => {
      button.onclick = () => { angle = button.dataset.cabin as CabinFocus; show(); };
    });
    range.oninput = () => {
      if (view !== 'section' && view !== 'gear') return;
      amounts[sliderType()] = Number(range.value);
      slider.querySelector('output')!.value = `${range.value}%`;
      exhibit?.show(view, Number(range.value));
      output.shadowMap.needsUpdate = true;
      render();
    };
    canvas.onkeydown = e => {
      const delta = camera.position.clone().sub(orbit.target);
      const s = new THREE.Spherical().setFromVector3(delta);
      if (e.key === 'ArrowRight') s.theta -= 0.12;
      else if (e.key === 'ArrowLeft') s.theta += 0.12;
      else if (e.key === 'ArrowUp') s.phi -= 0.12;
      else if (e.key === 'ArrowDown') s.phi += 0.12;
      else if (e.key === '=' || e.key === '+') s.radius *= 0.87;
      else if (e.key === '-') s.radius /= 0.87;
      else return;
      e.preventDefault();
      s.phi = THREE.MathUtils.clamp(s.phi, 0.02, Math.PI - 0.02);
      camera.position.setFromSpherical(s).add(orbit.target);
      orbit.update();
    };
    show();
    void load();
    await closed;
    key.shadow.dispose();
  } finally {
    ++version;
    cancelAnimationFrame(pending);
    observer?.disconnect();
    controls?.dispose();
    exhibit?.dispose();
    env?.dispose();
    renderer?.dispose();
    renderer?.forceContextLoss();
    dialog.remove();
  }
}
