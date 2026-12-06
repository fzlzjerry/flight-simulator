import type { CombatEvent } from '../combat/Battlespace';
import type { BodyState } from '../body/RigidBody6DOF';
import { Vec3 } from '../math/vec3';

export interface HitCue {
  eventId: number; time: number; side: 'left' | 'right' | 'front' | 'rear' | 'centre';
  modules: string[]; labels: string[]; strength: number;
  sides?: HitCue['side'][]; count?: number;
}

/** Impact location on our aircraft, never the attacker's position or bearing. */
export class HitFeedback {
  private lastEvent = 0;
  private current: HitCue | null = null;
  private burstStart = -Infinity;
  reset(): void { this.lastEvent = 0; this.current = null; }
  update(events: readonly CombatEvent[], ownId: number, state: BodyState, time: number,
    labels: ReadonlyMap<string, string>): HitCue | null {
    for (const event of events) {
      if (event.id <= this.lastEvent) continue;
      this.lastEvent = event.id;
      if (event.target !== ownId || event.kind !== 'hit' || time - event.time > 0.5) continue;
      const local = event.impactBody ? Vec3.from(event.impactBody) : state.quat.rotateInverse(Vec3.from(event.pos).sub(state.pos));
      // Fragments can detonate outside the hull. Module names are still authoritative for the damaged part.
      const side: HitCue['side'] = local.lengthSq() < 0.16 ? 'centre' : Math.abs(local.y) > Math.abs(local.x) * 0.55
        ? local.y < 0 ? 'left' : 'right' : local.x < 0 ? 'rear' : 'front';
      const prior = this.current && event.time >= this.burstStart && event.time - this.burstStart <= 0.4 ? this.current : null;
      if (!prior) this.burstStart = event.time;
      const strength = Math.min(1, Math.max(0.2, event.strength));
      const strongest = !prior || strength >= prior.strength;
      const modules = [...new Set(strongest ? [...event.modules, ...(prior?.modules ?? [])] : [...prior.modules, ...event.modules])].slice(0, 16);
      this.current = { eventId: event.id, time: event.time, side: strongest ? side : prior.side, modules,
        sides: [...new Set([...(prior?.sides ?? []), side])], count: (prior?.count ?? 0) + 1,
        labels: modules.map((id) => labels.get(id) ?? id.replaceAll('-', ' ')), strength: Math.max(strength, prior?.strength ?? 0) };
    }
    return this.at(time);
  }
  at(time: number): HitCue | null { return this.current && time >= this.current.time && time - this.current.time < 2.5 ? this.current : null; }
}
