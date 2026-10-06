/** World-space wingtip condensation, sampled in simulation time with a stream for each surviving wing. */
import * as THREE from 'three';
import type { FloatingOrigin } from '../FloatingOrigin';
import type { Sky } from '../sky/Sky';
import { WorldCondensationTrail } from './WorldCondensationTrail';
import { tipVortexLifetime } from './laws';
import type { ContrailQuality } from './Contrail';

export class WingtipVortexEffect {
  readonly trails: WorldCondensationTrail[];
  private readonly point = new THREE.Vector3();
  private readonly world = new THREE.Vector3();
  constructor(private readonly tips: THREE.Object3D[], scene: THREE.Object3D, sky: Sky) {
    this.trails = tips.map((_, i) => new WorldCondensationTrail(scene, sky, 192, `vortex${i}`, i * 2.1));
  }
  reset(): void { for (const trail of this.trails) trail.reset(); }
  dispose(): void { for (const trail of this.trails) trail.dispose(); }
  update(strength: number | readonly number[], time: number, origin: FloatingOrigin, camera: THREE.Camera, span: number,
    wind: readonly number[] = [0, 0, 0], speed = 0, quality: ContrailQuality = 'high'): void {
    if (quality === 'off') { this.reset(); return; }
    for (let i = 0; i < this.trails.length; i++) {
      const value = typeof strength === 'number' ? strength : strength[i] ?? 0;
      this.tips[i].getWorldPosition(this.point);
      this.world.set(origin.n - this.point.z, origin.e + this.point.x, origin.d - this.point.y);
      this.trails[i].update(this.world, value, time, wind, {
        spacing: this.point.length() > 8000 ? 0.1 : quality === 'low' ? 0.07 : 0.035, life: tipVortexLifetime(value), width: 0.08 + span * 0.008,
        growth: 0.4, opacity: 0.55, fadeIn: 0.04, drift: 0.08,
      }, origin, camera, speed);
    }
  }
}
