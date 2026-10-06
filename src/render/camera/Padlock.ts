import { Vec3 } from '../../sim/math/vec3';
import type { Observation } from '../../sim/combat/Sensors';

export interface PadlockContact { id: number; visible: boolean; observation: Observation | null }
export interface PadlockFrame {
  held: boolean; permitted: boolean; time: number; dt: number;
  selectedId: number | null; eye: Vec3; look: Vec3; contacts: readonly PadlockContact[];
}

/** A view-only aid. It never accesses entity truth, changes aim, or acquires a radar lock. */
export class Padlock {
  static readonly MAX_AGE = 0.25;
  readonly direction = new Vec3(1, 0, 0);
  targetId: number | null = null;
  status = '';
  private wasHeld = false;
  get active(): boolean { return this.targetId !== null; }

  reset(): void { this.targetId = null; this.wasHeld = false; this.status = ''; }

  update(f: PadlockFrame): void {
    const pressed = f.held && !this.wasHeld;
    this.wasHeld = f.held;
    if (!f.held) { this.targetId = null; this.status = ''; return; }
    if (!f.permitted) { this.targetId = null; this.status = 'TARGET VIEW UNAVAILABLE'; return; }
    const fresh = (c: PadlockContact) => c.visible && c.observation?.source === 'visual'
      && f.time >= c.observation.time && f.time - c.observation.time <= Padlock.MAX_AGE;
    if (pressed) {
      const contacts = f.contacts.filter(fresh);
      const selected = contacts.find((c) => c.id === f.selectedId);
      const closestToView = contacts.sort((a, b) => {
        const angle = (c: PadlockContact) => Vec3.sub(c.observation!.position, f.eye).normalize().dot(f.look);
        return angle(b) - angle(a) || a.id - b.id;
      })[0];
      this.targetId = (selected ?? closestToView)?.id ?? null;
      this.direction.copy(f.look);
      this.status = this.targetId === null ? 'NO VISUAL CONTACT' : `TARGET VIEW · TN${this.targetId}`;
    }
    if (this.targetId === null) return;
    const contact = f.contacts.find((c) => c.id === this.targetId && fresh(c));
    if (!contact) { this.targetId = null; this.status = 'VISUAL CONTACT LOST · RELEASE TO REACQUIRE'; return; }
    const o = contact.observation!;
    const wanted = o.position.clone().addScaled(o.velocity, Math.min(Padlock.MAX_AGE, f.time - o.time)).sub(f.eye).normalize();
    const k = 1 - Math.exp(-Math.max(0, f.dt) / 0.10);
    Vec3.lerp(this.direction, wanted, k, this.direction);
    if (this.direction.lengthSq() < 1e-8) this.direction.copy(wanted);
    this.direction.normalize();
  }
}
