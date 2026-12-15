/**
 * Live offscreen thermal Targeting Pod (TGP / EOTS) camera renderer.
 * Renders the real 3D scene from the aircraft's chin/EOTS sensor mount into a 256×256
 * WebGLRenderTarget at 20 Hz (only when the EO/TGP viewport is active), converts the
 * frame into monochrome WHOT/BHOT FLIR imagery with thermal hotspots for active targets,
 * and respects airframe masking when the target climbs above the pod's upper gimbal stop.
 */
import * as THREE from 'three';
import type { FloatingOrigin } from '../FloatingOrigin';
import type { Quat } from '../../sim/math/quat';
import { Vec3 } from '../../sim/math/vec3';
import { DEG, clamp } from '../../sim/units';

export type TgpPolarity = 'whot' | 'bhot';
export type TgpZoom = 'wide' | 'narrow' | 'z4';

export interface TgpHotSpot {
  pos: Vec3;
  /** Thermal intensity 0..1 (running engines, radars, fires = 0.7..1.0; buildings = 0.35). */
  heat: number;
  /** Approximate visual radius in meters for thermal bloom scaling. */
  radius_m: number;
}

export interface TgpRenderInput {
  renderer: THREE.WebGLRenderer;
  scene: THREE.Scene;
  origin: FloatingOrigin;
  /** Ownship NED position (m). */
  aircraftPos: Vec3;
  /** Ownship body→NED quaternion. */
  aircraftQuat: Quat;
  /** Pod mount offset in body FRD frame (m). */
  podOffset: Vec3;
  /** World NED target / ground stabilization point (m). */
  targetPos: Vec3;
  zoom: TgpZoom;
  polarity: TgpPolarity;
  masked: boolean;
  hotSpots: readonly TgpHotSpot[];
  /** Own aircraft 3D root, temporarily hidden during the pod pass so the nose never blocks the lens. */
  hideObject?: THREE.Object3D | null;
  /** Additional scene objects to hide during the pod pass (e.g., main-camera cloud composite mesh). */
  hideObjects?: readonly (THREE.Object3D | null | undefined)[];
  /** Monotonic app time (s) for 20 Hz throttling. */
  now: number;
}

const SIZE = 256;
const UPDATE_INTERVAL_S = 0.05; // 20 Hz

/** Vertical field of view (deg) for each TGP/EOTS optical magnification step. */
export function tgpZoomFov(zoom: TgpZoom): number {
  return zoom === 'z4' ? 2.2 : zoom === 'narrow' ? 6.0 : 18.0;
}

/**
 * Returns true when the target lies above the targeting pod / EOTS upper fuselage mask
 * (more than 10° above body horizon) or behind the extreme tail cone.
 */
export function isTgpMasked(aircraftPos: Vec3, aircraftQuat: Quat, targetPos: Vec3): boolean {
  const rel = Vec3.sub(targetPos, aircraftPos);
  const range = rel.length();
  if (range < 1) return false;
  const body = aircraftQuat.rotateInverse(rel.scale(1 / range));
  return body.z <= -Math.sin(10 * DEG);
}

export class TgpRenderer {
  private target: THREE.WebGLRenderTarget | null = null;
  private pixels: Uint8Array | null = null;
  private outCanvas: HTMLCanvasElement | null = null;
  private outCtx: CanvasRenderingContext2D | null = null;
  private imageData: ImageData | null = null;
  private readonly camera = new THREE.PerspectiveCamera(18, 1, 8, 90000);
  private readonly camPos = new THREE.Vector3();
  private readonly lookAt = new THREE.Vector3();
  private readonly spotVec = new THREE.Vector3();
  private lastRender = -Infinity;
  private lastPolarity: TgpPolarity = 'whot';
  private lastZoom: TgpZoom = 'wide';
  private lastMasked = false;

  get canvas(): HTMLCanvasElement | null {
    return this.outCanvas;
  }

  private ensureResources(): boolean {
    if (typeof document === 'undefined') return false;
    if (!this.outCanvas) {
      this.outCanvas = document.createElement('canvas');
      this.outCanvas.width = SIZE;
      this.outCanvas.height = SIZE;
      this.outCtx = this.outCanvas.getContext('2d');
      if (this.outCtx) this.imageData = this.outCtx.createImageData(SIZE, SIZE);
    }
    if (!this.target) {
      this.target = new THREE.WebGLRenderTarget(SIZE, SIZE, {
        minFilter: THREE.LinearFilter,
        magFilter: THREE.LinearFilter,
        depthBuffer: true,
        stencilBuffer: false,
      });
      this.pixels = new Uint8Array(SIZE * SIZE * 4);
    }
    return !!(this.outCtx && this.imageData && this.target && this.pixels);
  }

  update(input: TgpRenderInput): HTMLCanvasElement | null {
    const modeChanged = input.polarity !== this.lastPolarity || input.zoom !== this.lastZoom || input.masked !== this.lastMasked;
    if (!modeChanged && input.now - this.lastRender < UPDATE_INTERVAL_S) {
      return this.outCanvas;
    }
    if (!this.ensureResources()) return null;

    this.lastRender = input.now;
    this.lastPolarity = input.polarity;
    this.lastZoom = input.zoom;
    this.lastMasked = input.masked;

    const ctx = this.outCtx!;
    const img = this.imageData!;
    const out = img.data;

    if (input.masked) {
      // Airframe masked: low-contrast static FLIR noise
      let seed = Math.floor(input.now * 1000) | 1;
      for (let i = 0; i < out.length; i += 4) {
        seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
        const v = 14 + ((seed >>> 24) & 31);
        out[i] = v;
        out[i + 1] = v + 4;
        out[i + 2] = v;
        out[i + 3] = 255;
      }
      ctx.putImageData(img, 0, 0);
      return this.outCanvas;
    }

    // Position the TGP camera at the chin pod / EOTS mount in floating-origin Three.js space
    const worldMount = input.aircraftQuat.rotate(input.podOffset).add(input.aircraftPos);
    input.origin.place(worldMount.x, worldMount.y, worldMount.z, this.camPos);
    input.origin.place(input.targetPos.x, input.targetPos.y, input.targetPos.z, this.lookAt);

    this.camera.fov = tgpZoomFov(input.zoom);
    this.camera.aspect = 1;
    this.camera.position.copy(this.camPos);
    this.camera.up.set(0, 1, 0);
    this.camera.lookAt(this.lookAt);
    this.camera.updateProjectionMatrix();
    this.camera.updateMatrixWorld(true);

    const prevTarget = input.renderer.getRenderTarget();
    const prevAutoShadow = input.renderer.shadowMap.autoUpdate;
    const prevNeedsShadow = input.renderer.shadowMap.needsUpdate;
    const hidden: [THREE.Object3D, boolean][] = [];
    const hideOne = (obj: THREE.Object3D | null | undefined) => {
      if (!obj || hidden.some(([o]) => o === obj)) return;
      hidden.push([obj, obj.visible]);
      obj.visible = false;
    };
    hideOne(input.hideObject);
    if (input.hideObjects) for (const obj of input.hideObjects) hideOne(obj);
    input.renderer.shadowMap.autoUpdate = false;
    input.renderer.shadowMap.needsUpdate = false;
    try {
      input.renderer.setRenderTarget(this.target!);
      input.renderer.clear();
      input.renderer.render(input.scene, this.camera);
      input.renderer.readRenderTargetPixels(this.target!, 0, 0, SIZE, SIZE, this.pixels!);
    } finally {
      input.renderer.setRenderTarget(prevTarget);
      input.renderer.shadowMap.autoUpdate = prevAutoShadow;
      input.renderer.shadowMap.needsUpdate = prevNeedsShadow;
      for (const [obj, vis] of hidden) obj.visible = vis;
    }

    // Convert WebGL bottom-up RGBA into top-down WHOT / BHOT monochrome thermal frame
    const src = this.pixels!;
    const bhot = input.polarity === 'bhot';
    for (let y = 0; y < SIZE; y++) {
      const srcRow = (SIZE - 1 - y) * SIZE * 4;
      const dstRow = y * SIZE * 4;
      const scanline = (y & 1) === 0 ? 1.0 : 0.94;
      for (let x = 0; x < SIZE; x++) {
        const si = srcRow + x * 4;
        const di = dstRow + x * 4;
        // Weight warm/red channels slightly higher for realistic IR ground contrast
        const lum = (0.44 * src[si] + 0.42 * src[si + 1] + 0.14 * src[si + 2]) / 255;
        // Stretch mid-tone terrain contrast and compress sky glare
        const thermal = clamp((lum - 0.12) * 1.38 + 0.16, 0.04, 0.96);
        const mapped = (bhot ? 1 - thermal : thermal) * scanline;
        const v = Math.round(clamp(mapped, 0, 1) * 255);
        out[di] = Math.round(v * 0.94);
        out[di + 1] = v;
        out[di + 2] = Math.round(v * 0.92);
        out[di + 3] = 255;
      }
    }
    ctx.putImageData(img, 0, 0);

    // Project active thermal signatures (vehicles, radars, engines, fires) so they pop cleanly in FLIR
    const halfFovRad = (this.camera.fov * DEG) * 0.5;
    const focalPx = (SIZE * 0.5) / Math.tan(halfFovRad);
    for (const spot of input.hotSpots) {
      input.origin.place(spot.pos.x, spot.pos.y, spot.pos.z, this.spotVec);
      const dist = this.spotVec.distanceTo(this.camPos);
      if (dist < 10 || dist > 60000) continue;
      this.spotVec.project(this.camera);
      if (this.spotVec.z < -1 || this.spotVec.z > 1) continue;
      const px = (this.spotVec.x * 0.5 + 0.5) * SIZE;
      const py = (0.5 - this.spotVec.y * 0.5) * SIZE;
      if (px < -16 || px > SIZE + 16 || py < -16 || py > SIZE + 16) continue;
      const rPx = clamp((spot.radius_m / dist) * focalPx * 1.4, 2.5, 22);
      const alpha = clamp(spot.heat * 0.82, 0.2, 0.9);
      const grad = ctx.createRadialGradient(px, py, rPx * 0.15, px, py, rPx);
      if (bhot) {
        grad.addColorStop(0, `rgba(10, 14, 12, ${alpha})`);
        grad.addColorStop(0.55, `rgba(28, 34, 30, ${alpha * 0.65})`);
        grad.addColorStop(1, 'rgba(28, 34, 30, 0)');
      } else {
        grad.addColorStop(0, `rgba(248, 255, 246, ${alpha})`);
        grad.addColorStop(0.55, `rgba(218, 240, 220, ${alpha * 0.65})`);
        grad.addColorStop(1, 'rgba(218, 240, 220, 0)');
      }
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.arc(px, py, rPx, 0, Math.PI * 2);
      ctx.fill();
    }

    return this.outCanvas;
  }

  dispose(): void {
    this.target?.dispose();
    this.target = null;
    this.pixels = null;
    this.outCanvas = null;
    this.outCtx = null;
    this.imageData = null;
  }
}
