/**
 * The carrier (Battlespace.carrier): the Queen Elizabeth model (personal use, see privateModels) once it has loaded,
 * else a procedural ship built from the same measured tables the physics uses (`Carrier.STATIONS`, `RAMP`, `ISLANDS`):
 * the deck as a ribbon between its edges rising over the ski-jump, the hull's sides down to the waterline and below,
 * the two islands with masts. A foam wake trails astern either way.
 * Root frame: forward = −z, starboard = +x, up = +y, origin amidships at the waterline (the model's own frame).
 */
import * as THREE from 'three';
import { Carrier } from '../sim/Carrier';
import type { FloatingOrigin } from './FloatingOrigin';
import type { Sky } from './sky/Sky';
import { privateModel, privateModelMissing } from './privateModels';
import { disposeObject } from './dispose';
import { visualCurvatureDrop } from './terrain/TerrainMaterial';

const D = Carrier.DECK;

export function wakeDimensions(speed: number) {
  const strength = Math.min(1.6, Math.abs(speed) / 12);
  return { length: 700 * strength, width: 90 * Math.sqrt(strength), opacity: 0.8 * Math.min(1, strength) };
}

export class CarrierView {
  private readonly root = new THREE.Group();
  private readonly wakeRoot = new THREE.Group();
  private readonly procedural = new THREE.Group();
  private model: THREE.Object3D | null = null;
  private built = false;
  private wake!: THREE.Mesh<THREE.PlaneGeometry, THREE.MeshBasicMaterial>;

  constructor(scene: THREE.Scene, _sky: Sky) {
    this.root.name = 'carrier'; this.root.visible = false; scene.add(this.root);
    this.wakeRoot.name = 'carrier-wake'; this.wakeRoot.visible = false; scene.add(this.wakeRoot);
  }

  update(carrier: Carrier | null, origin: FloatingOrigin): void {
    this.root.visible = !!carrier;
    this.wakeRoot.visible = !!carrier;
    if (!carrier) return;
    if (!this.built) { this.build(); this.built = true; }
    if (!this.model && !privateModelMissing('queen-elizabeth')) {
      const m = privateModel('queen-elizabeth');
      if (m) { this.model = m; this.root.add(m); this.procedural.visible = false; }
    }
    origin.place(carrier.north, carrier.east, -carrier.heave, this.root.position);
    this.root.position.y -= visualCurvatureDrop(this.root.position.x, this.root.position.z);
    this.root.rotation.order = 'YXZ';
    this.root.rotation.set(carrier.pitch, -carrier.heading, carrier.roll);
    origin.place(carrier.north, carrier.east, 0, this.wakeRoot.position);
    this.wakeRoot.position.y -= visualCurvatureDrop(this.wakeRoot.position.x, this.wakeRoot.position.z);
    this.wakeRoot.rotation.set(0, -carrier.heading, 0);
    const wake = wakeDimensions(carrier.speed);
    this.wake.visible = wake.opacity > 0;
    this.wake.scale.set(wake.width, 1, wake.length);
    this.wake.position.set(0, 0.3, -Carrier.STATIONS[0][0] + wake.length / 2);
    this.wake.material.opacity = wake.opacity;
  }

  private build(): void {
    const g = this.procedural; g.name = 'carrier-procedural';
    for (const c of [...g.children]) { g.remove(c); disposeObject(c); }
    const hullMat = new THREE.MeshStandardMaterial({ color: 0x6b7177, roughness: 0.7, metalness: 0.2, side: THREE.DoubleSide });
    const deckMat = new THREE.MeshStandardMaterial({ color: 0x3c4044, roughness: 0.92 });
    const islandMat = new THREE.MeshStandardMaterial({ color: 0x7c8287, roughness: 0.65, metalness: 0.2 });
    const S = Carrier.STATIONS;
    // the deck ribbon and the hull's sides: per station its port and starboard edges (ship x → −z, ship y → x)
    const deck: number[] = [], sides: number[] = [];
    const v = (x: number, y: number, h: number) => [y, h, -x];
    for (let i = 0; i < S.length - 1; i++) {
      const [x0, p0, s0] = S[i], [x1, p1, s1] = S[i + 1];
      const h0 = D + Carrier.rise(x0), h1 = D + Carrier.rise(x1);
      deck.push(...v(x0, p0, h0), ...v(x0, s0, h0), ...v(x1, s1, h1), ...v(x0, p0, h0), ...v(x1, s1, h1), ...v(x1, p1, h1));
      // the hull narrows to ~60 % of the deck's width at the keel, 7.7 m below the waterline
      for (const [ya, yb] of [[p0, p1], [s0, s1]] as const) {
        const ka = ya * 0.6, kb = yb * 0.6;
        sides.push(...v(x0, ya, h0 - 0.3), ...v(x1, yb, h1 - 0.3), ...v(x1, kb, -7.7), ...v(x0, ya, h0 - 0.3), ...v(x1, kb, -7.7), ...v(x0, ka, -7.7));
      }
    }
    const mesh = (pos: number[], mat: THREE.Material) => {
      const geo = new THREE.BufferGeometry(); geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); geo.computeVertexNormals();
      const m = new THREE.Mesh(geo, mat); m.castShadow = m.receiveShadow = true; g.add(m); return m;
    };
    mesh(deck, deckMat); mesh(sides, hullMat);
    for (const isl of Carrier.ISLANDS) {
      const w = isl.y1 - isl.y0, len = isl.x1 - isl.x0;
      const box = new THREE.Mesh(new THREE.BoxGeometry(w, isl.h, len), islandMat);
      box.position.set((isl.y0 + isl.y1) / 2, D + isl.h / 2, -(isl.x0 + isl.x1) / 2); box.castShadow = box.receiveShadow = true; g.add(box);
      const mast = new THREE.Mesh(new THREE.CylinderGeometry(0.5, 0.8, 10, 8), islandMat);
      mast.position.set((isl.y0 + isl.y1) / 2, D + isl.h + 5, -(isl.x0 + isl.x1) / 2); g.add(mast);
    }
    this.root.add(g);
    // the wake: foam spreading astern from the stern
    const wake = new THREE.PlaneGeometry(1, 1); wake.rotateX(-Math.PI / 2);
    this.wake = new THREE.Mesh(wake, new THREE.MeshBasicMaterial({ map: this.wakeTexture(), transparent: true, depthWrite: false }));
    this.wakeRoot.add(this.wake);
  }

  private wakeTexture(): THREE.CanvasTexture {
    const c = document.createElement('canvas'); c.width = 64; c.height = 256;
    const g = c.getContext('2d')!;
    const grad = g.createLinearGradient(0, 0, 0, c.height);
    grad.addColorStop(0, 'rgba(255,255,255,0.9)'); grad.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = grad;
    g.beginPath(); g.moveTo(26, 0); g.lineTo(38, 0); g.lineTo(64, c.height); g.lineTo(0, c.height); g.closePath(); g.fill();
    return new THREE.CanvasTexture(c);
  }
}
