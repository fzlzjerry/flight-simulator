import * as THREE from 'three';
import type { AeroFeedback } from '../../sim/feedback/AeroFeedback';

/** Small, bounded head/airframe vibration. The simulation clock freezes it exactly during pause. */
export class CameraBuffet {
  level = 0;
  private lastTime: number | null = null;
  private readonly euler = new THREE.Euler(0, 0, 0, 'YXZ');
  private readonly offset = new THREE.Quaternion();
  private readonly applied = new THREE.Euler(0, 0, 0, 'YXZ');

  reset(): void { this.level = 0; this.lastTime = null; this.euler.set(0, 0, 0); this.offset.identity(); }

  update(feedback: AeroFeedback, time: number, enabled: boolean): void {
    if (!enabled || !Number.isFinite(time) || !Number.isFinite(feedback.buffet)) { this.reset(); this.lastTime = time; return; }
    if (this.lastTime !== null && time < this.lastTime) this.reset();
    const dt = this.lastTime === null ? 0 : Math.max(0, time - this.lastTime);
    this.lastTime = time;
    if (dt === 0) return;
    const target = Math.max(0, Math.min(1, feedback.buffet));
    this.level += (target - this.level) * (1 - Math.exp(-dt / 0.12));
    const wave = (rate: number, phase: number) => (Math.sin(time * rate * Math.PI * 2 + phase) + 0.35 * Math.sin(time * rate * 0.579 * Math.PI * 2 + phase * 0.7)) / 1.35;
    const rate = Math.max(6, Math.min(18, feedback.rateHz));
    this.euler.set(this.level * 0.006 * wave(rate, 0.2), this.level * 0.003 * wave(rate * 0.81, 2.1), this.level * 0.003 * wave(rate * 0.63, 4));
  }

  /** Apply after CameraRig.applyTo has restored the base orientation each frame. No positional/Doppler shake. */
  applyTo(camera: THREE.PerspectiveCamera, view: string): void {
    const weight = view === 'cockpit' ? 1 : view === 'chase' ? 0.5 : 0;
    if (!weight || this.level <= 1e-6) return;
    this.applied.set(this.euler.x * weight, this.euler.y * weight, this.euler.z * weight, 'YXZ');
    this.offset.setFromEuler(this.applied); camera.quaternion.multiply(this.offset).normalize(); camera.updateMatrixWorld(true);
  }
}
