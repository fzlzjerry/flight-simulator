import type { ThreatContact } from '../sim/combat/Defense';

export type IrSeekerAudioState = 'off' | 'preparing' | 'search' | 'track' | 'locked';
export interface CombatAudioFrame {
  sessionId: number;
  time: number;
  active: boolean;
  irSeeker: { state: IrSeekerAudioState; progress: number } | null;
  threats: readonly Pick<ThreatContact, 'id' | 'sources' | 'kind' | 'state' | 'az' | 'el' | 'estimatedTime'>[];
  rwr: readonly { id: number; level: 'search' | 'track' | 'illumination' | 'jammer'; age: number; state?: 'fresh' | 'memory' }[];
  countermeasures: { flares: number; chaff: number };
  fuelLevel?: 'normal' | 'bingo' | 'critical' | 'empty';
  /** ground-proximity warnings (GPWS): sink toward the terrain with the gear up, and low height in a descent */
  terrain?: { pullUp: boolean; altitude: boolean };
}
export interface CombatVoiceEvent {
  key: string;
  text: string;
  priority: number;
  expiresAt: number;
  /** Later state in this group replaces queued, now-outdated status calls. */
  group?: string;
}
export interface CombatAudioState {
  incoming: boolean;
  rwrLocked: boolean;
  rwrNew: boolean;
  irState: IrSeekerAudioState;
  irProgress: number;
  voice: CombatVoiceEvent[];
}

const quiet = (): CombatAudioState => ({ incoming: false, rwrLocked: false, rwrNew: false, irState: 'off', irProgress: 0, voice: [] });

/** Pure edge detection: display observations in, short-lived sound events out. No world/missile access. */
export class CombatAudioModel {
  private sessionId = -1;
  private lastTime = -Infinity;
  private emitters = new Map<number, { level: CombatAudioFrame['rwr'][number]['level']; seen: number }>();
  private missiles = new Map<number, { kind: 'radar' | 'unknown'; seen: number }>();
  private stocks: CombatAudioFrame['countermeasures'] | null = null;
  private initialStocks: CombatAudioFrame['countermeasures'] | null = null;
  private lastFuelLevel: NonNullable<CombatAudioFrame['fuelLevel']> = 'normal';
  /** when the current pull-up warning was last called (it repeats while it lasts), and the altitude call's state */
  private pullUpCalled = -Infinity;
  private altitudeCalled = false;

  reset(sessionId = -1): void {
    this.sessionId = sessionId; this.lastTime = -Infinity;
    this.lastFuelLevel = 'normal'; this.pullUpCalled = -Infinity; this.altitudeCalled = false;
    this.initialStocks = null; this.suspend();
  }

  /** A pause hides transient events, but the low-stock threshold still belongs to this flight's loadout. */
  suspend(): void {
    this.emitters.clear(); this.missiles.clear(); this.stocks = null;
  }

  update(frame: CombatAudioFrame): CombatAudioState {
    if (frame.sessionId !== this.sessionId || frame.time < this.lastTime) this.reset(frame.sessionId);
    this.lastTime = frame.time;
    if (!frame.active) { this.suspend(); return quiet(); }
    const out = quiet();
    for (const [id, emitter] of this.emitters) if (frame.time - emitter.seen > 10) this.emitters.delete(id);
    for (const [id, missile] of this.missiles) if (frame.time - missile.seen > 10) this.missiles.delete(id);
    out.irState = frame.irSeeker?.state ?? 'off'; out.irProgress = frame.irSeeker?.progress ?? 0;
    const threats = frame.threats.filter((t) => t.state === 'fresh' && t.sources.some((s) => s !== 'visual'));
    out.incoming = threats.length > 0;
    // A contact's short memory still keeps its identity, but never powers a current warning tone.
    for (const threat of frame.threats) {
      const old = this.missiles.get(threat.id);
      if (threat.state === 'fresh' && threat.sources.some((s) => s !== 'visual') && (!old || old.kind !== threat.kind)) {
        const clock = ((Math.round(threat.az / (Math.PI / 6)) % 12) + 12) % 12 || 12;
        const height = threat.el > 0.2 ? ', high' : threat.el < -0.2 ? ', low' : '';
        out.voice.push({ key: `missile:${threat.id}`, text: `${threat.kind === 'radar' ? 'Radar missile' : 'Missile'}, ${clock} o'clock${height}.`, priority: 100, expiresAt: frame.time + 2 });
      }
      if (old || threat.sources.some((s) => s !== 'visual')) this.missiles.set(threat.id, { kind: threat.kind, seen: frame.time });
    }
    for (const emitter of frame.rwr) {
      const old = this.emitters.get(emitter.id);
      if (emitter.state === 'memory') { if (old) old.seen = frame.time; continue; }
      out.rwrNew ||= !old;
      out.rwrLocked ||= emitter.level === 'track' || emitter.level === 'illumination';
      if (!out.incoming && emitter.level === 'illumination' && old?.level !== 'illumination')
        out.voice.push({ key: `launch:${emitter.id}`, text: 'Missile launch.', priority: 80, expiresAt: frame.time + 2 });
      else if (!out.incoming && emitter.level === 'track' && (!old || old.level === 'search' || old.level === 'jammer'))
        out.voice.push({ key: `track:${emitter.id}`, text: 'Radar lock.', priority: 60, expiresAt: frame.time + 2 });
      this.emitters.set(emitter.id, { level: emitter.level, seen: frame.time });
    }
    this.inventoryEvents(frame, out.voice);
    const fuel = frame.fuelLevel ?? 'normal';
    if (fuel !== this.lastFuelLevel && fuel !== 'normal') {
      const text = fuel === 'empty' ? 'Fuel exhausted. Engine flameout.' : fuel === 'critical' ? 'Fuel critical.' : 'Bingo fuel. Return to base.';
      out.voice.push({ key: `fuel:${fuel}`, group: 'fuel', text, priority: fuel === 'bingo' ? 35 : 75, expiresAt: frame.time + 5 });
    }
    this.lastFuelLevel = fuel;
    // ground proximity: "pull up" repeats every 2.5 s while the jet sinks toward the terrain; "altitude" once per descent
    const terrain = frame.terrain;
    if (terrain?.pullUp) {
      if (frame.time - this.pullUpCalled >= 2.5) {
        this.pullUpCalled = frame.time;
        out.voice.push({ key: `pullup:${Math.round(frame.time * 10)}`, group: 'terrain', text: 'Pull up. Pull up.', priority: 120, expiresAt: frame.time + 2.2 });
      }
    } else this.pullUpCalled = -Infinity;
    if (terrain?.altitude && !terrain.pullUp && !this.altitudeCalled) {
      this.altitudeCalled = true;
      out.voice.push({ key: `altitude:${Math.round(frame.time)}`, group: 'terrain', text: 'Altitude. Altitude.', priority: 90, expiresAt: frame.time + 2 });
    } else if (!terrain?.altitude) this.altitudeCalled = false;
    out.voice.sort((a, b) => b.priority - a.priority);
    return out;
  }

  private inventoryEvents(frame: CombatAudioFrame, events: CombatVoiceEvent[]): void {
    const now = frame.countermeasures;
    this.initialStocks ??= { ...now };
    if (!this.stocks) { this.stocks = { ...now }; return; }
    const low: string[] = [], empty: string[] = [];
    for (const kind of ['flares', 'chaff'] as const) {
      this.initialStocks[kind] = Math.max(this.initialStocks[kind], now[kind]);
      const threshold = Math.max(1, Math.floor(this.initialStocks[kind] * 0.25));
      if (now[kind] === 0 && this.stocks[kind] > 0) empty.push(kind);
      else if (now[kind] > 0 && now[kind] <= threshold && this.stocks[kind] > threshold) low.push(kind);
    }
    if (empty.length || low.length) events.push({ key: `inventory:${empty.join(':')}/${low.join(':')}`, group: 'inventory',
      text: [empty.length ? `${empty.join(' and ')} empty.` : '', low.length ? `${low.join(' and ')} low.` : ''].filter(Boolean).join(' '),
      priority: empty.length ? 50 : 20, expiresAt: frame.time + 4 });
    this.stocks = { ...now };
  }
}

/** Deliberately distinct game cues; search sound is not tied to whether a shot is currently permitted. */
export function irSeekerTone(state: IrSeekerAudioState, progress: number, time: number): { frequency: number; gain: number } {
  if (state === 'off' || state === 'preparing') return { frequency: 400, gain: 0 };
  if (state === 'locked') return { frequency: 880, gain: 0.12 };
  if (state === 'track') return { frequency: 520 + 220 * Math.max(0, Math.min(1, progress)) + 35 * Math.sin(time * 35), gain: 0.065 };
  return { frequency: 350 + 35 * Math.sin(time * 9), gain: time % 0.8 < 0.55 ? 0.025 : 0.01 };
}
