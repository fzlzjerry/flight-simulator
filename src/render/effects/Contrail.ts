import * as THREE from 'three';
import type { Aircraft } from '../../sim/Aircraft';
import { isa, newAtmosphereState } from '../../sim/atmosphere';
import { Vec3 } from '../../sim/math/vec3';
import type { FloatingOrigin } from '../FloatingOrigin';
import type { Sky } from '../sky/Sky';
import { contrailStrength } from './laws';
import { WorldCondensationTrail } from './WorldCondensationTrail';

export type ContrailQuality = 'off' | 'low' | 'high';
/** One cold-air exhaust trail per working engine. Persistent samples belong to the world, not the aircraft. */
export class ContrailEffect {
  readonly trails: WorldCondensationTrail[];
  private readonly atmosphere = newAtmosphereState();
  private readonly nozzle = new Vec3();
  private readonly direction = new Vec3();
  private readonly position = new Vec3();
  private readonly local = new THREE.Vector3();
  private readonly cameraPosition = new THREE.Vector3();
  private lastAircraftTime = -Infinity;
  constructor(ac: Aircraft, private readonly parent: THREE.Object3D, scene: THREE.Object3D, sky: Sky) {
    this.trails = ac.engines.map((_, i) => new WorldCondensationTrail(scene, sky, 384, `contrail${i}`, i * 1.7));
  }
  reset(): void { for (const trail of this.trails) trail.reset(); this.lastAircraftTime = -Infinity; }
  dispose(): void { for (const trail of this.trails) trail.dispose(); }
  update(ac: Aircraft, time: number, origin: FloatingOrigin, camera: THREE.Camera, moisture = 0.65, quality: ContrailQuality = 'high'): number {
    if (ac.obs.time < this.lastAircraftTime || quality === 'off') this.reset();
    this.lastAircraftTime = ac.obs.time;
    if (quality === 'off') return 0;
    isa(ac.obs.alt, this.atmosphere); camera.getWorldPosition(this.cameraPosition);
    let level = 0;
    for (let i = 0; i < this.trails.length; i++) {
      const engine = ac.engines[i];
      ac.thrustPointOf(i, this.nozzle); ac.thrustDirection(i, this.direction);
      this.local.set(this.nozzle.x - this.direction.x * 7, this.nozzle.y - this.direction.y * 7, this.nozzle.z - this.direction.z * 7);
      this.parent.localToWorld(this.local);
      const distance = this.local.distanceTo(this.cameraPosition), distant = distance > 16000;
      this.position.set(origin.n - this.local.z, origin.e + this.local.x, origin.d - this.local.y);
      const alive = !ac.crashed && ac.wow === 0 && ac.obs.V > 80 && engine.running && !engine.cutoff && engine.fuelFlow > 0 && ac.damage.engineScale(i) > 0.05;
      const strength = distance > 45000 ? 0 : contrailStrength(ac.obs.alt, this.atmosphere.T, engine.power, moisture, alive) * ac.damage.engineScale(i);
      level = Math.max(level, strength);
      this.trails[i].update(this.position, strength, time, ac.world.windNED, {
        spacing: quality === 'low' || distant ? 0.28 : 0.12, life: 30, width: 0.65, growth: 1.5, opacity: 0.42, fadeIn: 0.35, drift: 0.18,
      }, origin, camera, ac.obs.V);
    }
    return level;
  }
}
