import type { CombatVoiceEvent } from '../audio/CombatAudioModel';

export interface WingmanRadioFrame {
  id: number; name: string; connected: boolean; status: string; reason: string;
  callsign?: RadioCallsign;
  contacts: readonly { id: number; hostile: boolean; fresh: boolean }[];
}
export type RadioCallsign = { kind: 'wingman'; number: number } | { kind: 'ai'; aircraft: string; number: number } | { kind: 'custom'; name: string };
const phrases = {
  defending: 'Defending. Under threat.', engaged: 'Engaged.', splash: 'Splash.', winchester: 'Winchester.',
  supporting: 'Supporting our missile.', leaderLost: 'Leader contact lost.', waiting: 'Target contact unavailable. Waiting.',
  fuelReturn: 'Low fuel. Returning to base.', emptyReturn: 'Weapons empty. Returning to base.', returning: 'Returning to base.',
  following: 'Rejoining formation.', covering: 'Covering you.', holdFire: 'Holding fire.',
};
export type RadioPhrase = keyof typeof phrases | 'contact' | 'order' | 'orderEngage' | 'orderAttack' | 'orderCover' | 'orderRejoin' | 'orderHoldFire' | 'orderReturn';
export interface RadioCall { id: number; time: number; name: string; text: string; callsign?: RadioCallsign; phrase?: RadioPhrase; trackId?: number }
export interface RadioVoiceEvent extends CombatVoiceEvent { callsign?: RadioCallsign; phrase?: RadioPhrase; trackId?: number }
interface WingmanState { status: string; reason: string; pending?: keyof typeof phrases; contacts: Map<number, number> }
function parseCallsign(name: string): RadioCallsign {
  const wingman = /^Wingman (\d+)$/i.exec(name);
  if (wingman) return { kind: 'wingman', number: Number(wingman[1]) };
  const ai = /^AI (.+) (\d+)$/i.exec(name);
  return ai ? { kind: 'ai', aircraft: ai[1], number: Number(ai[2]) } : { kind: 'custom', name };
}

/** Short game radio calls from received reports. No hidden aircraft or missile positions enter this model. */
export class WingmanRadio {
  readonly history: RadioCall[] = [];
  private readonly states = new Map<number, WingmanState>();
  private pending: RadioVoiceEvent[] = [];
  private nextId = 1;
  private nextCall = 0;
  private lastTime = -Infinity;

  reset(): void { this.history.length = 0; this.states.clear(); this.pending.length = 0; this.nextId = 1; this.nextCall = 0; this.lastTime = -Infinity; }
  acknowledge(time: number, id: number, name: string, text: string, phrase: RadioPhrase = 'order', callsign?: RadioCallsign): void {
    this.push(time, id, name, text, 45, 'order', phrase, callsign);
  }

  update(time: number, active: boolean, frames: readonly WingmanRadioFrame[]): RadioVoiceEvent[] {
    if (time < this.lastTime) this.reset();
    this.lastTime = time;
    const present = new Set(frames.map((f) => f.id));
    for (const id of this.states.keys()) if (!present.has(id)) this.states.delete(id);
    type Candidate = { f: WingmanRadioFrame; state: WingmanState; phrase: RadioPhrase; priority: number; track?: number };
    const candidates: Candidate[] = [];
    for (const f of frames) {
      if (!f.connected) continue;
      const old = this.states.get(f.id);
      const state: WingmanState = old ?? { status: '', reason: '', contacts: new Map<number, number>() };
      if (state.status !== f.status || state.reason !== f.reason) {
        const phrase = this.statusCall(f);
        state.pending = active && (old || phrase === 'defending' || phrase === 'engaged') ? phrase : undefined;
        state.status = f.status; state.reason = f.reason;
      }
      this.states.set(f.id, state);
      const fresh = new Set(f.contacts.filter((c) => c.hostile && c.fresh).map((c) => c.id).slice(0, 32));
      // A radar sweep can have several seconds between hits. Do not call every revisit a new contact.
      for (const [id, seen] of state.contacts) {
        if (time - seen > 20) state.contacts.delete(id);
        else if (fresh.has(id)) state.contacts.set(id, time);
      }
      if (!active) { state.pending = undefined; continue; }
      if (state.pending) {
        const priority = state.pending === 'defending' ? 55 : state.pending === 'engaged' ? 50 : ['splash', 'winchester', 'emptyReturn'].includes(state.pending) ? 40 : 35;
        candidates.push({ f, state, phrase: state.pending, priority });
      }
      const track = [...fresh].find((id) => !state.contacts.has(id));
      if (track !== undefined) candidates.push({ f, state, phrase: 'contact', priority: 25, track });
    }
    const best = candidates.sort((a, b) => b.priority - a.priority || a.f.id - b.f.id)[0];
    if (best && time >= this.nextCall) {
      const { f, state, phrase, priority, track } = best;
      if (track !== undefined) {
        state.contacts.set(track, time);
        if (state.contacts.size > 32) state.contacts.delete(state.contacts.keys().next().value!);
        this.push(time, f.id, f.name, `Hostile contact, track ${track}.`, priority, 'contact', 'contact', f.callsign, track);
      } else {
        this.push(time, f.id, f.name, phrases[state.pending!], priority, 'status', phrase, f.callsign);
        state.pending = undefined;
      }
      this.nextCall = time + (track !== undefined ? 3 : 2);
    }
    this.pending = this.pending.filter((event) => event.expiresAt > time);
    if (!active) return [];
    return this.pending.splice(0).sort((a, b) => b.priority - a.priority);
  }

  latest(time: number): RadioCall | null {
    const last = this.history.at(-1);
    return last && time - last.time < 6 ? last : null;
  }

  private statusCall(f: WingmanRadioFrame): keyof typeof phrases | undefined {
    if (f.status === 'DEFENDING') return 'defending';
    if (f.status === 'ATTACKING' || f.status === 'ENGAGED') return 'engaged';
    if (f.status === 'SPLASH') return 'splash';
    if (f.status === 'WINCHESTER') return 'winchester';
    if (f.status === 'SUPPORTING') return 'supporting';
    if (f.status === 'WAITING') return /LEADER/.test(f.reason) ? 'leaderLost' : 'waiting';
    if (f.status === 'RETURNING') return /FUEL/.test(f.reason) ? 'fuelReturn' : /WEAPON/.test(f.reason) ? 'emptyReturn' : 'returning';
    if (f.status === 'FOLLOWING') return 'following';
    if (f.status === 'COVERING') return 'covering';
    if (f.status === 'HOLDING FIRE') return 'holdFire';
  }

  private push(time: number, actor: number, name: string, text: string, priority: number, group: string, phrase: RadioPhrase, callsign = parseCallsign(name), trackId?: number): void {
    const id = this.nextId++;
    this.history.push({ id, time, name, text, phrase, callsign, trackId });
    if (this.history.length > 32) this.history.shift();
    const key = `wingman:${actor}:${group}`;
    this.pending = this.pending.filter((event) => event.group !== key);
    this.pending.push({ key: `${key}:${id}`, group: key, text: `${name}. ${text}`, priority, expiresAt: time + 5, callsign, phrase, trackId });
    if (this.pending.length > 8) this.pending.shift();
  }
}
