/**
 * Navigation (position) lights: red on the left wingtip, green on the right, white at the tail — steady, each shown
 * only in its own sector (red and green from dead ahead to 110° aft on their side, white within 70° of dead astern),
 * at ~120 cd (LED units; the rules' minimum is 40 cd forward, 20 cd aft — the rear light here 60 cd).
 *
 * A light is an additive glow quad turned to face the camera (a THREE.Sprite failed the reversed-Z depth test) whose
 * luminance is its intensity spread over the sprite's area, in the scene's
 * radiometric units — so it disappears against a daylit sky and stands out at dusk and at night like the real thing.
 * Far away the sprite is held at ~2 pixels across (and dimmed to keep the same intensity): a distant light stays a
 * point instead of vanishing below a pixel.
 */
import * as THREE from 'three';
import { markShared } from '../dispose';

/** scene radiance unit (a white surface under the top-of-atmosphere sun is sunIntensity/π ≈ 7 units ≈ 40 700 cd/m²) */
const NITS_PER_UNIT = 5800;
/** glow sprite: physical radius at the lamp (m), minimum on-screen radius (CSS px) */
const R0 = 0.16;
const MIN_PX = 1.6;

function glowTexture(): { texture: THREE.Texture; mean: number } {
  const n = 64;
  const data = new Uint8Array(n * n * 4);
  let sum = 0;
  for (let j = 0; j < n; j++) {
    for (let i = 0; i < n; i++) {
      const x = (i + 0.5) / n * 2 - 1, y = (j + 0.5) / n * 2 - 1;
      const r2 = x * x + y * y;
      // a bright core and a wide soft halo (the glare a point light makes in the eye), zero at the edge
      const v = Math.max(0, Math.exp(-r2 * 30) * 0.75 + Math.exp(-r2 * 5) * 0.25 - 0.0067 * 0.25);
      sum += v;
      const k = (j * n + i) * 4;
      data[k] = data[k + 1] = data[k + 2] = 255;
      data[k + 3] = Math.round(255 * Math.min(1, v));
    }
  }
  const texture = new THREE.DataTexture(data, n, n, THREE.RGBAFormat);
  texture.needsUpdate = true;
  texture.magFilter = THREE.LinearFilter;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.generateMipmaps = true;
  return { texture, mean: sum / (n * n) };
}

let glow: { texture: THREE.Texture; mean: number } | null = null;
const QUAD = markShared(new THREE.PlaneGeometry(1, 1));

interface Light {
  sprite: THREE.Mesh<THREE.PlaneGeometry, THREE.MeshBasicMaterial>;
  colour: THREE.Color;
  candela: number;
  /** sector test on the body-frame direction from the light to the eye */
  sector: (d: THREE.Vector3) => number;
}

/** smooth 0 → 1 as `x` rises through `edge` (± 3°) */
const ramp = (x: number, edge: number) => THREE.MathUtils.clamp((x - edge) / 0.05 + 0.5, 0, 1);

export class NavLights {
  /** lights on (free flight, training) or off (in a fight: lights out) */
  on = true;
  private readonly lights: Light[] = [];
  private readonly eye = new THREE.Vector3();
  private readonly w = new THREE.Vector3();
  private readonly inv = new THREE.Matrix4();

  constructor(parent: THREE.Object3D, wingtips: THREE.Vector3[], tail: THREE.Vector3) {
    glow ??= glowTexture();
    const add = (p: THREE.Vector3, rgb: [number, number, number], candela: number, sector: Light['sector']) => {
      const material = new THREE.MeshBasicMaterial({ map: glow!.texture, blending: THREE.AdditiveBlending, depthWrite: false, transparent: true });
      const sprite = new THREE.Mesh(QUAD, material);
      sprite.name = 'navLight';
      sprite.position.copy(p);
      sprite.renderOrder = 11;
      parent.add(sprite);
      this.lights.push({ sprite, colour: new THREE.Color(...rgb), candela, sector });
    };
    // body frame: x forward, y right, z down; angles from dead ahead in the horizontal plane
    const fromAhead = (d: THREE.Vector3) => Math.atan2(Math.abs(d.y), d.x);
    for (const tip of wingtips) {
      const left = tip.y < 0;
      // just outboard of and above the tip edge (the anchor is inside the skin, and a tip rail's missile sits there)
      const p = tip.clone().add(new THREE.Vector3(0, left ? -0.1 : 0.1, -0.15));
      add(p, left ? [1, 0.06, 0.03] : [0.05, 1, 0.35], 120, (d) => ramp(left ? -d.y : d.y, -0.02) * (1 - ramp(fromAhead(d), THREE.MathUtils.degToRad(110))));
    }
    add(tail, [1, 0.95, 0.85], 60, (d) => 1 - ramp(Math.atan2(Math.hypot(d.y, d.z), -d.x), THREE.MathUtils.degToRad(70)));
  }

  update(camera: THREE.PerspectiveCamera, parent: THREE.Object3D): void {
    for (const l of this.lights) l.sprite.visible = this.on;
    if (!this.on) return;
    camera.getWorldPosition(this.eye);
    parent.updateWorldMatrix(true, false);
    this.inv.copy(parent.matrixWorld).invert();
    const eyeBody = this.w.copy(this.eye).applyMatrix4(this.inv);
    const pxAngle = (2 * Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2)) / Math.max(window.innerHeight, 1);
    for (const l of this.lights) {
      const d = eyeBody.clone().sub(l.sprite.position);
      const dist = d.length();
      d.divideScalar(Math.max(dist, 1e-6));
      const k = l.sector(d);
      const r = Math.max(R0, MIN_PX * dist * pxAngle);
      l.sprite.scale.setScalar(2 * r);
      l.sprite.lookAt(this.eye);
      // mean luminance over the quad = I / (2r)²; the texture's mean coverage turns that into its peak
      const nits = (l.candela * k) / (4 * r * r * glow!.mean);
      l.sprite.material.color.copy(l.colour).multiplyScalar(nits / NITS_PER_UNIT);
      l.sprite.visible = k > 0;
    }
  }

  dispose(): void {
    for (const l of this.lights) {
      l.sprite.removeFromParent();
      l.sprite.material.dispose();
    }
  }
}
