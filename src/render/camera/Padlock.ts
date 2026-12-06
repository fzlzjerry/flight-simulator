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
    const sightline = (c: PadlockContact): Vec3 | null => {
      const o = c.observation, age = o ? f.time - o.time : NaN;
      if (!c.visible || o?.source !== 'visual' || !(age >= 0 && age <= Padlock.MAX_AGE)) return null;
      const line = o.position.clone().addScaled(o.velocity, age).sub(f.eye), d2 = line.lengthSq();
      return Number.isFinite(d2) && d2 > 1e-8 ? line.normalize() : null;
    };
    let wanted: Vec3 | null = null;
    if (pressed) {
      let best = -Infinity;
      for (const contact of f.contacts) {
        const line = sightline(contact);
        if (!line) continue;
        const angle = line.dot(f.look);
        if (contact.id === f.selectedId || angle > best || (angle === best && contact.id < this.targetId!)) {
          this.targetId = contact.id; wanted = line; best = angle;
          if (contact.id === f.selectedId) break;
        }
      }
      this.direction.copy(f.look);
      this.status = this.targetId === null ? 'NO VISUAL CONTACT' : `TARGET VIEW · TN${this.targetId}`;
    } else if (this.targetId !== null) {
      const contact = f.contacts.find((c) => c.id === this.targetId);
      wanted = contact ? sightline(contact) : null;
    }
    if (this.targetId === null) return;
    if (!wanted) { this.targetId = null; this.status = 'VISUAL CONTACT LOST · RELEASE TO REACQUIRE'; return; }
    const k = 1 - Math.exp(-Math.max(0, f.dt) / 0.10);
    Vec3.lerp(this.direction, wanted, k, this.direction);
    if (this.direction.lengthSq() < 1e-8) this.direction.copy(wanted);
    this.direction.normalize();
  }
}
