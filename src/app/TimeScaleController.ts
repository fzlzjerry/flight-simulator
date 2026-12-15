/**
 * Cruise time-scale controller (1× / 2× / 4×) with automatic combat/safety snap-back to 1×.
 * Prepared for real-scale 100–200+ km BVR sorties while respecting multiplayer/course locks
 * and leaving manual DebugPanel slow-motion overrides intact when inactive.
 */
import type { Simulation } from '../sim/Simulation';
import type { Battlespace, AircraftEntity } from '../sim/combat/Battlespace';
import { Vec3 } from '../sim/math/vec3';

export const CRUISE_TIME_SCALES = [1, 2, 4] as const;
export type CruiseTimeScale = (typeof CRUISE_TIME_SCALES)[number];

export interface TimeScaleGuardContext {
  sim: Simulation;
  battle: Battlespace;
  player: AircraftEntity | null;
  menuVisible: boolean;
  photoActive: boolean;
  replayActive: boolean;
  /** Proximity threshold (m) below which hostile contacts drop cruise acceleration back to 1×. */
  closeEngagement_m?: number;
}

export interface TimeScaleSyncResult {
  scale: number;
  droppedReason: string | null;
}

export class TimeScaleController {
  private requested: CruiseTimeScale = 1;
  /** True while this controller owns `sim.timeScale` (so DebugPanel slow-mo is untouched at 1×). */
  private managed = false;

  get targetScale(): CruiseTimeScale {
    return this.requested;
  }

  get active(): boolean {
    return this.managed && this.requested > 1;
  }

  set(scale: CruiseTimeScale, sim?: Simulation | null): CruiseTimeScale {
    this.requested = scale;
    this.managed = scale > 1;
    if (sim && !sim.locked && !sim.course) sim.timeScale = scale;
    return this.requested;
  }

  cycle(sim?: Simulation | null): CruiseTimeScale {
    const idx = CRUISE_TIME_SCALES.indexOf(this.requested);
    return this.set(CRUISE_TIME_SCALES[(idx + 1) % CRUISE_TIME_SCALES.length], sim);
  }

  step(direction: -1 | 1, sim?: Simulation | null): CruiseTimeScale {
    const idx = CRUISE_TIME_SCALES.indexOf(this.requested);
    const next = Math.max(0, Math.min(CRUISE_TIME_SCALES.length - 1, idx + direction));
    return this.set(CRUISE_TIME_SCALES[next], sim);
  }

  reset(sim?: Simulation | null): void {
    const wasManaged = this.managed;
    this.requested = 1;
    this.managed = false;
    if (wasManaged && sim) sim.timeScale = 1;
  }

  /**
   * Evaluate guard conditions once per frame and synchronize `sim.timeScale`.
   * If cruise acceleration (`> 1×`) is interrupted by combat or flight safety, it permanently
   * drops back to `1×` until the pilot explicitly re-engages it.
   */
  sync(ctx: TimeScaleGuardContext): TimeScaleSyncResult {
    const { sim } = ctx;
    if (this.requested <= 1) {
      if (this.managed) {
        sim.timeScale = 1;
        this.managed = false;
      }
      return { scale: sim.locked || sim.course ? 1 : sim.timeScale, droppedReason: null };
    }

    const reason = this.inhibitReason(ctx);
    if (reason) {
      this.requested = 1;
      this.managed = false;
      sim.timeScale = 1;
      return { scale: 1, droppedReason: reason };
    }

    if (sim.paused || ctx.menuVisible || ctx.photoActive || ctx.replayActive) {
      sim.timeScale = 1;
      return { scale: 1, droppedReason: null };
    }

    sim.timeScale = this.requested;
    this.managed = true;
    return { scale: this.requested, droppedReason: null };
  }

  /** Returns a short HUD reason if cruise acceleration must be aborted, or null when safe. */
  inhibitReason(ctx: TimeScaleGuardContext): string | null {
    const { sim, battle, player } = ctx;
    if (sim.locked) return 'ONLINE GAME';
    if (sim.course) return 'FLIGHT COURSE';
    if (!player || !player.alive || player.ejected || player.ac.crashed) return 'AIRCRAFT LOST';
    if (player.ac.wow > 0) return 'ON GROUND';
    if (player.ac.lift && player.ac.lift.conv > 0.05) return 'STOVL MODE';
    if (player.defense.threats.some((t) => t.state === 'fresh')) return 'THREAT WARNING';
    if (player.sensors.rwr.some((r) => r.level !== 'search' && r.state === 'fresh')) return 'RWR LOCK / LAUNCH';
    if (battle.ground.incomingFire(player)) return 'INCOMING AAA FIRE';
    if (player.gun.trigger || player.weapons.pending) return 'WEAPON ACTIVE';
    if (player.ac.obs.agl < 300 && player.ac.obs.vs < -10) return 'LOW ALTITUDE';

    const closeRange = ctx.closeEngagement_m ?? 18000;
    const closeSq = closeRange * closeRange;
    const pos = player.curr.pos;

    for (const track of player.sensors.tracks) {
      if (track.identity.affiliation !== 'hostile' || track.state !== 'tracking') continue;
      const dx = track.position.x - pos.x, dy = track.position.y - pos.y, dz = track.position.z - pos.z;
      if (dx * dx + dy * dy + dz * dz <= closeSq) return 'CLOSE CONTACT';
    }
    for (const link of player.sensors.datalink) {
      if (player.sensors.identity(link.targetId).affiliation !== 'hostile') continue;
      if (player.sensors.time - link.time > 2.5) continue;
      const dx = link.position.x - pos.x, dy = link.position.y - pos.y, dz = link.position.z - pos.z;
      if (dx * dx + dy * dy + dz * dz <= closeSq) return 'CLOSE CONTACT';
    }
    for (const tanker of battle.tankers) {
      if (tanker.team !== player.team) continue;
      if (Vec3.sub(tanker.pos, pos).lengthSq() <= 500 * 500) return 'AERIAL REFUELLING';
    }
    return null;
  }
}
