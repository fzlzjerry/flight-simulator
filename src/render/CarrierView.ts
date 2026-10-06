/**
 * The carrier (Battlespace.carrier), procedural: a grey hull with a pointed bow, the flight deck (dark, painted with
 * the take-off line along the centre and the vertical-landing spots down the port side), the 12° ski-jump, the two
 * starboard islands with their masts, and a foam wake astern. The geometry matches `Carrier` (its ship frame, the deck
 * 20 m above the sea). No downloaded model.
 */
import * as THREE from 'three';
import { Carrier } from '../sim/Carrier';
import type { FloatingOrigin } from './FloatingOrigin';
import type { Sky } from './sky/Sky';

const L = Carrier.LENGTH, W = Carrier.WIDTH, D = Carrier.DECK;

export class CarrierView {
  private readonly root = new THREE.Group();
  private built: Carrier | null = null;

  constructor(scene: THREE.Scene, _sky: Sky) {
    this.root.name = 'carrier'; this.root.visible = false; scene.add(this.root);
  }

  update(carrier: Carrier | null, origin: FloatingOrigin): void {
    this.root.visible = !!carrier;
    if (!carrier) return;
    if (this.built !== carrier) { this.build(); this.built = carrier; }
    origin.place(carrier.north, carrier.east, 0, this.root.position);
    this.root.rotation.y = -carrier.heading;
  }

  /** root-local frame: forward = −z, starboard = +x, up = +y (the ship's x, y and height) */
  private build(): void {
    this.root.clear();
    const hullMat = new THREE.MeshStandardMaterial({ color: 0x6b7177, roughness: 0.7, metalness: 0.2 });
    const islandMat = new THREE.MeshStandardMaterial({ color: 0x7c8287, roughness: 0.65, metalness: 0.2 });
    const add = (g: THREE.BufferGeometry, m: THREE.Material, x = 0, y = 0, z = 0) => {
      const mesh = new THREE.Mesh(g, m); mesh.position.set(x, y, z); mesh.castShadow = mesh.receiveShadow = true; this.root.add(mesh); return mesh;
    };
    // the hull: the deck's outline, the bow drawn to a point, from 11 m below the waterline to the deck
    const shape = new THREE.Shape();
    shape.moveTo(-W / 2 + 6, -L / 2); shape.lineTo(W / 2 - 6, -L / 2);
    shape.lineTo(W / 2, -L / 2 + 30); shape.lineTo(W / 2, L / 2 - 70); shape.lineTo(6, L / 2 + 8); shape.lineTo(-6, L / 2 + 8);
    shape.lineTo(-W / 2, L / 2 - 70); shape.lineTo(-W / 2, -L / 2 + 30); shape.closePath();
    const hull = new THREE.ExtrudeGeometry(shape, { depth: D + 11 - 0.3, bevelEnabled: false });
    hull.rotateX(-Math.PI / 2); // shape y (forward) → −z, extrusion → +y
    add(hull, hullMat, 0, -11, 0);
    // the flight deck, painted
    const deck = new THREE.PlaneGeometry(W, L - Carrier.RAMP_LENGTH); deck.rotateX(-Math.PI / 2);
    const deckMesh = add(deck, new THREE.MeshStandardMaterial({ map: this.deckTexture(), roughness: 0.9 }), 0, D + 0.02, Carrier.RAMP_LENGTH / 2);
    deckMesh.castShadow = false;
    // the ski-jump: the deck's last 58 m curving up to 6.1 m
    const ramp = new THREE.PlaneGeometry(W, Carrier.RAMP_LENGTH, 1, 16); ramp.rotateX(-Math.PI / 2);
    const pos = ramp.getAttribute('position') as THREE.BufferAttribute;
    for (let i = 0; i < pos.count; i++) {
      const t = (-pos.getZ(i) + Carrier.RAMP_LENGTH / 2) / Carrier.RAMP_LENGTH; // 0 at the ramp's foot, 1 at the lip
      pos.setY(i, Carrier.RAMP_HEIGHT * t * t);
    }
    ramp.computeVertexNormals();
    add(ramp, new THREE.MeshStandardMaterial({ color: 0x3d4145, roughness: 0.9 }), 0, D + 0.02, -(L / 2 - Carrier.RAMP_LENGTH / 2));
    // the islands with a mast and a radar on each
    for (const isl of Carrier.ISLANDS) {
      const w = isl.y1 - isl.y0, len = isl.x1 - isl.x0, cx = (isl.y0 + isl.y1) / 2, cz = -(isl.x0 + isl.x1) / 2;
      add(new THREE.BoxGeometry(w, Carrier.ISLAND_HEIGHT, len), islandMat, cx, D + Carrier.ISLAND_HEIGHT / 2, cz);
      add(new THREE.CylinderGeometry(0.5, 0.8, 12, 8), islandMat, cx, D + Carrier.ISLAND_HEIGHT + 6, cz);
      add(new THREE.BoxGeometry(5, 1.2, 1.2), islandMat, cx, D + Carrier.ISLAND_HEIGHT + 11, cz);
    }
    // the wake: foam spreading behind the stern
    const wake = new THREE.PlaneGeometry(1, 1, 1, 1); wake.rotateX(-Math.PI / 2);
    const wakeMesh = new THREE.Mesh(wake, new THREE.MeshBasicMaterial({ map: this.wakeTexture(), transparent: true, depthWrite: false, opacity: 0.8 }));
    wakeMesh.scale.set(90, 1, 700); wakeMesh.position.set(0, 0.3, L / 2 + 350);
    this.root.add(wakeMesh);
  }

  private deckTexture(): THREE.CanvasTexture {
    const c = document.createElement('canvas'); c.width = 256; c.height = 1024;
    const g = c.getContext('2d')!;
    const px = c.width / W, pz = c.height / (L - Carrier.RAMP_LENGTH);
    g.fillStyle = '#3a3e42'; g.fillRect(0, 0, c.width, c.height);
    // the take-off line along the centre, dashed
    g.fillStyle = '#e8e6dc';
    for (let z = 0; z < c.height; z += 30) g.fillRect(c.width / 2 - 1.5, z, 3, 16);
    // the deck edges and the landing spots (circles with a number) down the port side
    g.strokeStyle = '#e6c84a'; g.lineWidth = 2; g.strokeRect(4, 4, c.width - 8, c.height - 8);
    g.font = 'bold 20px sans-serif'; g.textAlign = 'center'; g.fillStyle = '#e6c84a';
    for (let k = 0; k < 6; k++) {
      const z = (40 + k * 34) * pz, x = 10 * px;
      g.beginPath(); g.arc(x, z, 9 * px, 0, Math.PI * 2); g.stroke();
      g.fillText(String(k + 1), x, z + 7);
    }
    const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8;
    return t;
  }

  private wakeTexture(): THREE.CanvasTexture {
    const c = document.createElement('canvas'); c.width = 64; c.height = 256;
    const g = c.getContext('2d')!;
    const grad = g.createLinearGradient(0, 0, 0, c.height);
    grad.addColorStop(0, 'rgba(255,255,255,0.9)'); grad.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = grad;
    // a V spreading aft
    g.beginPath(); g.moveTo(26, 0); g.lineTo(38, 0); g.lineTo(64, c.height); g.lineTo(0, c.height); g.closePath(); g.fill();
    return new THREE.CanvasTexture(c);
  }
}
