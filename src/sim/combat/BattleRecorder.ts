import type { AircraftEntity, Battlespace } from './Battlespace';

export type ReplayPoint = [number, number, number];
export interface ReplayEntity { id: string; kind: 'aircraft' | 'missile'; label: string; team: number; pos: ReplayPoint; alive: boolean; }
export interface ReplayContact { id: number; label: string; affiliation: 'unknown' | 'friendly' | 'hostile'; source: string; pos: ReplayPoint; stale: boolean; }
export interface ReplayWarning { id: number; kind: string; sources: string[]; az: number; el: number; direction: ReplayPoint; stale: boolean; range: number | null; }
export interface ReplayFrame {
  time: number; entities: ReplayEntity[];
  player: { id: number; team: number; pos: ReplayPoint; heading: number; lockId: number | null; contacts: ReplayContact[]; warnings: ReplayWarning[] } | null;
}
export interface ReplayEvent {
  id: string; time: number; kind: string; text: string; playerObserved: boolean; pos: ReplayPoint | null;
  observedText: string | null; observedPos: ReplayPoint | null;
}
export interface BattleRecording {
  version: 1; seed: number; scenario: string; sampleInterval: number; startTime: number; endTime: number;
  truncated: boolean; frames: ReplayFrame[]; events: ReplayEvent[];
}
export interface BattleRecorderOptions { sampleInterval?: number; maxFrames?: number; maxEvents?: number; maxEntities?: number; }
export type ReplayMode = 'full' | 'observed';

export function replayEntities(frame: ReplayFrame, mode: ReplayMode): ReplayEntity[] {
  if (mode === 'full') return frame.entities;
  if (!frame.player) return [];
  const player = frame.player;
  return [{ id: `a:${player.id}`, kind: 'aircraft', label: 'PLAYER', team: player.team, pos: player.pos, alive: true },
    ...player.contacts.map((t): ReplayEntity => ({ id: `o:${t.id}`, kind: 'aircraft', label: `${t.label} ${t.source}${t.stale ? ' MEM' : ''}`,
      team: t.affiliation === 'unknown' ? -1 : t.affiliation === 'friendly' ? player.team : player.team + 1, pos: t.pos, alive: true }))];
}
export function replayEventsAt(recording: BattleRecording, time: number, mode: ReplayMode): { id: string; time: number; kind: string; text: string; pos: ReplayPoint | null }[] {
  return recording.events.filter((e) => e.time <= time && (mode === 'full' || e.playerObserved && e.observedText !== null))
    .map((e) => ({ id: e.id, time: e.time, kind: e.kind, text: mode === 'full' ? e.text : e.observedText!, pos: mode === 'full' ? e.pos : e.observedPos }));
}

/** Session-local retrospective data. The public export stays locked until the encounter ends or the player is lost. */
export class BattleRecorder {
  private readonly interval: number;
  private readonly frameLimit: number;
  private readonly eventLimit: number;
  private readonly entityLimit: number;
  private frames: ReplayFrame[] = [];
  private events: ReplayEvent[] = [];
  private lastTime = -Infinity;
  private nextSample = -Infinity;
  private lastEventId = 0;
  private warningIds = new Set<number>();
  private previousLock: number | null = null;
  private available = false;
  private truncated = false;
  private seed = 1;
  private scenario = 'free';
  private serial = 0;
  constructor(options: BattleRecorderOptions = {}) {
    const bounded = (value: number | undefined, fallback: number, min: number, max: number) => Number.isFinite(value) ? Math.max(min, Math.min(max, value!)) : fallback;
    this.interval = bounded(options.sampleInterval, 0.5, 0.1, 5);
    this.frameLimit = Math.floor(bounded(options.maxFrames, 2400, 2, 10000));
    this.eventLimit = Math.floor(bounded(options.maxEvents, 1000, 1, 5000));
    this.entityLimit = Math.floor(bounded(options.maxEntities, 64, 1, 128));
  }
  reset(): void {
    this.frames = []; this.events = []; this.lastTime = this.nextSample = -Infinity; this.lastEventId = 0;
    this.warningIds.clear(); this.previousLock = null; this.available = this.truncated = false; this.serial = 0;
  }
  record(world: Battlespace, player: AircraftEntity | null | undefined): void {
    if (!Number.isFinite(world.time)) return;
    if (world.time < this.lastTime || this.lastTime !== -Infinity && world.time - this.lastTime > Math.max(5, this.interval * 4)) this.reset();
    const available = !!player && (!player.alive || world.scenario.state !== 'running');
    const justFinished = !this.available && available; this.available = available;
    this.seed = world.seed; this.scenario = world.scenario.id; this.lastTime = world.time;
    for (const event of world.events) {
      if (event.id <= this.lastEventId) continue;
      this.lastEventId = event.id;
      if (!['launch', 'hit', 'kill', 'collision', 'detonation'].includes(event.kind)) continue;
      // A released IR round has no return channel. Its hidden hit/retarget/explosion stays in retrospective truth only.
      const observedText = !player ? null : event.target === player.id
        ? `PLAYER ${event.kind.toUpperCase()}${event.modules.length ? ` · ${event.modules.join(', ')}` : ''}`
        : event.source === player.id && event.kind === 'launch' ? `PLAYER RELEASE · ${event.weapon}` : null;
      this.addEvent({ id: `event:${event.id}`, time: event.time, kind: event.kind,
        text: `${event.kind.toUpperCase()} · ${event.weapon}${event.target === null ? '' : ` · TN${event.target}`}`,
        playerObserved: observedText !== null, pos: [...event.pos], observedText, observedPos: observedText && player ? player.curr.pos.toArray() : null });
    }
    if (player) {
      const active = player.defense.threats.filter((t) => t.state === 'fresh');
      for (const threat of active) if (!this.warningIds.has(threat.id)) this.addEvent({ id: `warning:${++this.serial}`, time: world.time,
        kind: 'warning', text: `PLAYER WARNING · ${threat.sources.join('/').toUpperCase()} · ${threat.kind.toUpperCase()}`, playerObserved: true, pos: player.curr.pos.toArray(),
        observedText: `MISSILE WARNING · ${threat.sources.join('/').toUpperCase()}`, observedPos: player.curr.pos.toArray() });
      this.warningIds = new Set(player.defense.threats.map((t) => t.id));
      const lock = player.sensors.lock?.id ?? null;
      if (this.previousLock !== null && lock !== this.previousLock) this.addEvent({ id: `lock:${++this.serial}`, time: world.time, kind: 'lock-lost',
        text: `PLAYER LOCK LOST · TN${this.previousLock} · ${player.sensors.lockStatus.reason || 'RELEASED'}`, playerObserved: true, pos: player.curr.pos.toArray(),
        observedText: `LOCK LOST · TN${this.previousLock} · ${player.sensors.lockStatus.reason || 'RELEASED'}`, observedPos: player.curr.pos.toArray() });
      this.previousLock = lock;
    }
    if (world.time + 1e-8 < this.nextSample && !justFinished) return;
    this.nextSample = world.time + this.interval;
    const ordered = player ? [player, ...world.aircraft.filter((e) => e !== player)] : world.aircraft;
    const entities: ReplayEntity[] = ordered.slice(0, Math.min(16, this.entityLimit)).map((e) => ({ id: `a:${e.id}`, kind: 'aircraft',
      label: e.name, team: e.team, pos: e.curr.pos.toArray(), alive: e.alive }));
    for (const missile of world.missiles) {
      if (entities.length >= this.entityLimit) break;
      entities.push({ id: `m:${missile.id}`, kind: 'missile', label: missile.data.id.toUpperCase(), team: missile.owner.team, pos: missile.pos.toArray(), alive: !missile.dead });
    }
    const contacts: ReplayContact[] = [];
    if (player) {
      for (const track of player.sensors.tracks.slice(0, 32)) contacts.push({ id: track.targetId, label: `TN${track.targetId}`, affiliation: track.identity.affiliation,
        source: [track.radar ? 'RADAR' : '', track.irst ? 'IRST' : '', track.visual ? 'VISUAL' : ''].filter(Boolean).join('/'), pos: player.sensors.observationPosition(track).toArray(), stale: track.state === 'coasting' });
      for (const track of player.sensors.datalink) if (contacts.length < 32 && !contacts.some((t) => t.id === track.targetId)) contacts.push({ id: track.targetId,
        label: `TN${track.targetId}`, affiliation: track.identity.affiliation, source: 'DATALINK', pos: player.sensors.datalinkPosition(track).toArray(), stale: player.sensors.time - track.time > 1.5 });
    }
    const frame: ReplayFrame = { time: world.time, entities, player: player ? { id: player.id, team: player.team, pos: player.curr.pos.toArray(), heading: player.ac.obs.heading,
      lockId: player.sensors.lock?.id ?? null, contacts, warnings: player.defense.threats.slice(0, 16).map((t) => ({ id: t.id, kind: t.kind, sources: [...t.sources],
        az: t.az, el: t.el, direction: t.direction.toArray(), stale: t.state === 'stale', range: Number.isFinite(t.range) ? t.range : null })) } : null };
    if (this.frames.at(-1)?.time === frame.time) this.frames[this.frames.length - 1] = frame;
    else this.frames.push(frame);
    if (this.frames.length > this.frameLimit) { this.frames.shift(); this.truncated = true; }
    const start = this.frames[0].time; this.events = this.events.filter((e) => e.time >= start);
  }
  private addEvent(event: ReplayEvent): void {
    this.events.push(event); if (this.events.length > this.eventLimit) this.events.shift();
  }
  getRecording(unlocked: boolean): BattleRecording | null {
    if (!unlocked || !this.available || !this.frames.length) return null;
    return structuredClone({ version: 1, seed: this.seed, scenario: this.scenario, sampleInterval: this.interval,
      startTime: this.frames[0].time, endTime: this.frames[this.frames.length - 1].time,
      truncated: this.truncated, frames: this.frames, events: this.events } satisfies BattleRecording);
  }
}

/** Last captured state at/before the selected time. Observed contacts are never interpolated toward hidden truth. */
export function replayFrameAt(recording: BattleRecording, time: number): ReplayFrame | null {
  let lo = 0, hi = recording.frames.length - 1;
  if (hi < 0) return null;
  // Native range controls round decimal serialization. A microsecond is far below the recording cadence.
  while (lo < hi) { const mid = Math.ceil((lo + hi) / 2); if (recording.frames[mid].time <= time + 1e-6) lo = mid; else hi = mid - 1; }
  return recording.frames[lo];
}
