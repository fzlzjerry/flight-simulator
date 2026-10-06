import type { CombatVoiceEvent } from '../audio/CombatAudioModel';

export interface WingmanRadioFrame {
  id: number; name: string; connected: boolean; status: string; reason: string;
  contacts: readonly { id: number; hostile: boolean; fresh: boolean }[];
}
export interface RadioCall { id: number; time: number; name: string; text: string }
interface HeardWingman { status: string; reason: string; contacts: Map<number, number> }

/** Short game radio calls from received reports. No hidden aircraft or missile positions enter this model. */
export class WingmanRadio {
  readonly history: RadioCall[] = [];
  private readonly heard = new Map<number, HeardWingman>();
  private pending: CombatVoiceEvent[] = [];
  private nextId = 1;
  private nextCall = 0;
  private lastTime = -Infinity;

  reset(): void { this.history.length = 0; this.heard.clear(); this.pending.length = 0; this.nextId = 1; this.nextCall = 0; this.lastTime = -Infinity; }
  acknowledge(time: number, id: number, name: string, text: string): void {
    this.push(time, id, name, text, 45, 'order');
  }

  update(time: number, active: boolean, frames: readonly WingmanRadioFrame[]): CombatVoiceEvent[] {
    if (time < this.lastTime) this.reset();
    this.lastTime = time;
    const present = new Set(frames.map((f) => f.id));
    for (const id of this.heard.keys()) if (!present.has(id)) this.heard.delete(id);
    for (const f of frames) {
      if (!f.connected) continue;
      const old = this.heard.get(f.id);
      const fresh = new Set(f.contacts.filter((c) => c.hostile && c.fresh).map((c) => c.id).slice(0, 32));
      // A radar sweep can have several seconds between hits. Do not call every revisit a new contact.
      const contacts = new Map([...(old?.contacts ?? [])].filter(([, seen]) => time - seen <= 20));
      const newContact = [...fresh].find((id) => !contacts.has(id));
      for (const id of fresh) contacts.set(id, time);
      while (contacts.size > 32) contacts.delete(contacts.keys().next().value!);
      if (active && time >= this.nextCall) {
        const changed = old && (old.status !== f.status || old.reason !== f.reason);
        const text = changed ? this.statusCall(f) : null;
        if (text) { this.push(time, f.id, f.name, text, f.status === 'DEFENDING' ? 55 : 35, 'status'); this.nextCall = time + 2; }
        else if (newContact !== undefined) { this.push(time, f.id, f.name, `Hostile contact, track ${newContact}.`, 25, 'contact'); this.nextCall = time + 3; }
      }
      this.heard.set(f.id, { status: f.status, reason: f.reason, contacts });
    }
    this.pending = this.pending.filter((event) => event.expiresAt > time);
    if (!active) return [];
    return this.pending.splice(0).sort((a, b) => b.priority - a.priority);
  }

  latest(time: number): RadioCall | null {
    const last = this.history.at(-1);
    return last && time - last.time < 6 ? last : null;
  }

  private statusCall(f: WingmanRadioFrame): string | null {
    if (f.status === 'DEFENDING') return 'Defending. Under threat.';
    if (f.status === 'SUPPORTING') return 'Supporting our missile.';
    if (f.status === 'WAITING') return /LEADER/.test(f.reason) ? 'Leader contact lost.' : 'Target contact unavailable. Waiting.';
    if (f.status === 'RETURNING') return /FUEL/.test(f.reason) ? 'Low fuel. Returning to base.' : /WEAPON/.test(f.reason) ? 'Weapons empty. Returning to base.' : 'Returning to base.';
    if (f.status === 'FOLLOWING') return 'Rejoining formation.';
    if (f.status === 'COVERING') return 'Covering you.';
    if (f.status === 'HOLDING FIRE') return 'Holding fire.';
    return null;
  }

  private push(time: number, actor: number, name: string, text: string, priority: number, group: string): void {
    const id = this.nextId++;
    this.history.push({ id, time, name, text });
    if (this.history.length > 32) this.history.shift();
    const key = `wingman:${actor}:${group}`;
    this.pending = this.pending.filter((event) => event.group !== key);
    this.pending.push({ key: `${key}:${id}`, group: key, text: `${name}. ${text}`, priority, expiresAt: time + 5 });
    if (this.pending.length > 8) this.pending.shift();
  }
}
