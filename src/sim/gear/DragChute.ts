/**
 * A brake parachute (Su-27, Su-57, J-20): streamed on the runway once the main wheels are down and the wheel brakes go
 * on — as the pilot does after touchdown, and as War Thunder does on the brake key — it inflates over about a second and
 * drags at its attachment point along the airflow. The pilot drops it at taxi speed, or when the throttle goes forward
 * (a go-around); deployed or flown above its limit speed it tears away. It is repacked by the ground crew (a service,
 * a respawn). Once released or torn it is gone for the rest of the sortie.
 */
import type { DragChuteData } from '../data/schema';

export type ChuteState = 'stowed' | 'deployed' | 'released' | 'failed';

/** what the chute reacts to, each physics step */
export interface ChuteInputs {
  /** main wheels on the ground */
  mainsDown: boolean;
  /** wheel brake command 0..1 */
  brake: number;
  /** throttle lever as a fraction of its military (no-afterburner) detent */
  throttleMil: number;
  /** true airspeed (m/s) */
  V: number;
  surfaceSpeed?: number;
}

const INFLATE_S = 1.1;
/** the pilot releases it at taxi speed (m/s) */
const RELEASE_MS = 8;
/** the chute is streamed above this speed (m/s): slower, the brakes alone do */
const MIN_DEPLOY_MS = 15;
/** past this much throttle it is dropped (a go-around) */
const GO_AROUND_THROTTLE = 0.6;

export class DragChute {
  state: ChuteState = 'stowed';
  /** 0 packed … 1 fully inflated */
  inflation = 0;
  /** seconds since it was released or failed (the view lets it fall away) */
  since = 0;
  /** what happened last, for the HUD (cleared when read) */
  event: string | null = null;
  private toggleRequested = false;

  constructor(readonly data: DragChuteData) {}

  /** the drag area it gives now (C_D·S, m²) */
  get dragArea(): number { return this.state === 'deployed' ? this.data.cd * this.data.area_m2 * this.data.count * this.inflation : 0; }

  requestToggle(): void { this.toggleRequested = true; }

  update(dt: number, u: ChuteInputs): void {
    const manual = this.toggleRequested;
    this.toggleRequested = false;
    if (this.state === 'released' || this.state === 'failed') {
      this.since += dt;
      this.inflation = Math.max(0, this.inflation - dt / INFLATE_S);
      if (manual) this.event = 'DRAG CHUTE ALREADY SPENT';
      return;
    }
    const rolling = u.surfaceSpeed ?? u.V;
    if (this.state === 'stowed') {
      if (!manual && u.brake < 0.3) return;
      if (!u.mainsDown || rolling < MIN_DEPLOY_MS || u.V < MIN_DEPLOY_MS || u.throttleMil > GO_AROUND_THROTTLE) {
        if (manual) this.event = 'DRAG CHUTE · ROLL OUT AT IDLE';
        return;
      }
      if (u.V > this.data.maxSpeed_ms) { this.fail('DRAG CHUTE TORN AWAY · OVERSPEED'); return; }
      this.state = 'deployed'; this.inflation = 0; this.event = 'DRAG CHUTE';
      return;
    }
    // deployed
    this.inflation = Math.min(1, this.inflation + dt / INFLATE_S);
    if (u.V > this.data.maxSpeed_ms * 1.1) this.fail('DRAG CHUTE TORN AWAY · OVERSPEED');
    else if (manual || u.throttleMil > GO_AROUND_THROTTLE || rolling < RELEASE_MS || u.V < RELEASE_MS) { this.state = 'released'; this.since = 0; this.event = 'DRAG CHUTE RELEASED'; }
  }

  /** repacked (ground service, respawn) */
  reset(): void { this.state = 'stowed'; this.inflation = 0; this.since = 0; this.event = null; this.toggleRequested = false; }

  private fail(message: string): void { this.state = 'failed'; this.since = 0; this.event = message; }
}
