/** Authored game objectives and reinforcement schedules. Controllers still use their own sensor observations. */
import type { AircraftEntity, Battlespace } from './Battlespace';
import { Vec3 } from '../math/vec3';
import { seededSample } from './random';

export type AirMissionId = 'escort' | 'airspace-defense' | 'border-intercept';
export type AirMissionRole = 'escort' | 'raider' | 'fighter';
export interface AirMissionStart { n: number; e: number; alt: number; hdg: number; V: number }
export interface AirMissionSpawn {
  role: AirMissionRole; name: string; team: number; armed: boolean;
  position: [number, number, number]; heading: number; speed_ms: number;
  /** An identity preference only; the combat pilot may use it only after observing/identifying that contact. */
  assignedMissionTargetId?: number;
}
export interface AirMissionMarker {
  id: string; label: string; kind: 'escort-exit' | 'defense-area' | 'border';
  position: [number, number, number]; radius_m: number; heading: number;
}
export interface AirMissionSnapshot {
  id: AirMissionId; state: 'running' | 'complete' | 'failed'; phase: string; progress: string;
  elapsed_s: number; timeRemaining_s: number; wave: number; totalWaves: number; nextWaveIn_s: number | null;
  protectedId: number | null; targetIds: number[]; remainingTargets: number;
  notice: string; noticeSerial: number; markers: AirMissionMarker[];
}
interface MissionActor { entity: AircraftEntity; role: AirMissionRole; wave: number }
interface MissionRules { waveAt: readonly number[]; duration_s: number; }

export const AIR_MISSION_RULES: Readonly<Record<AirMissionId, MissionRules>> = {
  escort: { waveAt: [0, 45], duration_s: 200 },
  'airspace-defense': { waveAt: [0, 40], duration_s: 180 },
  'border-intercept': { waveAt: [0, 30], duration_s: 120 },
};
export const DEFENSE_AREA_GRACE_S = 12;
export function isAirMissionId(id: string): id is AirMissionId { return Object.hasOwn(AIR_MISSION_RULES, id); }

export class AirMission {
  state: AirMissionSnapshot['state'] = 'running';
  phase = 'AWAITING SETUP';
  progress = 'WAITING FOR MISSION AIRCRAFT';
  private elapsed = 0;
  private releasedWaves = 0;
  private outsideFor = 0;
  private readonly actors: MissionActor[] = [];
  private readonly markers: AirMissionMarker[] = [];
  private player: AircraftEntity | null = null;
  private origin = new Vec3();
  private heading = 0;
  private speed = 220;
  private world: Battlespace | null = null;
  private spawn: ((request: AirMissionSpawn) => AircraftEntity) | null = null;
  private announcement = '';
  private noticeUntil = 0;
  private noticeSerial = 0;
  private escort: AircraftEntity | null = null;
  /** multiplayer: the host's report (this machine does not run the mission) */
  private remote: AirMissionSnapshot | null = null;

  constructor(readonly id: AirMissionId, readonly seed = 1) {}

  /** Multiplayer: what the host's mission reports; `snapshot` returns it. */
  applyRemote(s: AirMissionSnapshot): void {
    this.remote = s; this.state = s.state; this.phase = s.phase; this.progress = s.progress;
  }

  /** Set up once for this encounter. A respawn creates a new BattleScenario/AirMission. */
  start(world: Battlespace, player: AircraftEntity, start: AirMissionStart, spawn: (request: AirMissionSpawn) => AircraftEntity): void {
    if (this.player) throw new Error('Air mission is already initialized; start a new encounter to reset it.');
    if (!world.aircraft.includes(player)) throw new Error('Air mission player must belong to the battlespace.');
    if (![start.n, start.e, start.alt, start.hdg, start.V].every(Number.isFinite)) throw new Error('Air mission start must be finite.');
    this.world = world; this.player = player; this.origin.set(start.n, start.e, -Math.max(1500, start.alt));
    this.heading = start.hdg; this.speed = Math.max(200, Math.min(240, start.V)); this.spawn = spawn;
    if (this.id === 'escort') {
      this.markers.push({ id: 'escort-exit', label: 'ESCORT EXIT', kind: 'escort-exit', position: this.position(30000, 0), radius_m: 2500, heading: this.heading });
      this.escort = this.add({ role: 'escort', name: 'Mission aircraft · Escort', team: player.team, armed: false,
        position: this.position(2000, 500), heading: this.heading, speed_ms: this.speed }, 0);
    } else if (this.id === 'airspace-defense') {
      this.markers.push({ id: 'defense-area', label: 'DEFEND AIRSPACE', kind: 'defense-area', position: this.position(0, 0), radius_m: 25000, heading: this.heading });
    } else this.markers.push({ id: 'intercept-border', label: 'DO NOT LET RAIDERS CROSS', kind: 'border', position: this.position(2000, 0), radius_m: 25000, heading: this.heading + Math.PI / 2 });
    this.releaseWave(); this.updateProgress();
  }

  /** `humans`: co-op (multiplayer) — the room's pilots fly it together; it fails when every one of them is lost */
  step(dt: number, world: Battlespace, player: AircraftEntity, humans: AircraftEntity[] | null = null): void {
    if (this.state !== 'running' || !this.player || !Number.isFinite(dt) || dt <= 0) return;
    if (humans) {
      if (world !== this.world) { this.fail('MISSION ENCOUNTER REPLACED'); return; }
      if (!humans.some((h) => h.alive)) { this.fail('ALL PLAYERS LOST'); return; }
    } else {
      if (world !== this.world || player !== this.player || !world.aircraft.includes(this.player)) { this.fail('MISSION ENCOUNTER REPLACED'); return; }
      if (!player.alive) { this.fail('PLAYER AIRCRAFT LOST'); return; }
    }
    if (this.escort && (!this.escort.alive || !world.aircraft.includes(this.escort))) { this.fail('ESCORT AIRCRAFT LOST'); return; }
    if (this.id === 'border-intercept' && this.actors.some((actor) => actor.role === 'raider' && actor.entity.alive
      && world.aircraft.includes(actor.entity) && this.along(actor.entity.curr.pos) <= 2000)) { this.fail('RAIDER CROSSED THE BOUNDARY'); return; }
    if (this.id === 'airspace-defense') {
      // co-op: abandoned only when every pilot still flying is outside
      const pilots = humans ? humans.filter((h) => h.alive) : [player];
      this.outsideFor = pilots.every((p) => Math.hypot(p.curr.pos.x - this.origin.x, p.curr.pos.y - this.origin.y) > 25000) ? this.outsideFor + dt : 0;
      if (this.outsideFor >= DEFENSE_AREA_GRACE_S) { this.fail('DEFENSE AREA ABANDONED'); return; }
    }
    this.elapsed += dt;
    const rules = AIR_MISSION_RULES[this.id];
    if (this.elapsed > rules.duration_s + 1e-6) { this.fail('MISSION TIME EXPIRED'); return; }
    while (this.releasedWaves < rules.waveAt.length && this.elapsed >= rules.waveAt[this.releasedWaves]) this.releaseWave();
    const allWaves = this.releasedWaves === rules.waveAt.length;
    const remaining = this.primaryActors().filter((a) => a.entity.alive && world.aircraft.includes(a.entity)).length;
    if (this.id === 'escort' && this.escort && allWaves && this.along(this.escort.curr.pos) >= 30000 && Math.abs(this.across(this.escort.curr.pos)) <= 2500) {
      this.finish('ESCORT DELIVERED SAFELY'); return;
    }
    if (this.id !== 'escort' && allWaves && remaining === 0) {
      this.finish(this.id === 'airspace-defense' ? 'ALL REINFORCEMENT WAVES REPELLED' : 'ALL RAIDERS STOPPED BEFORE THE BORDER'); return;
    }
    if (this.elapsed >= rules.duration_s) { this.fail('MISSION TIME EXPIRED'); return; }
    this.updateProgress();
  }

  snapshot(): AirMissionSnapshot {
    if (this.remote) return { ...this.remote, markers: this.remote.markers.map((m) => ({ ...m, position: [...m.position] })) };
    const rules = AIR_MISSION_RULES[this.id];
    const primary = this.primaryActors();
    return { id: this.id, state: this.state, phase: this.phase, progress: this.progress,
      elapsed_s: this.elapsed, timeRemaining_s: Math.max(0, rules.duration_s - this.elapsed), wave: this.releasedWaves, totalWaves: rules.waveAt.length,
      nextWaveIn_s: this.state === 'running' && this.releasedWaves < rules.waveAt.length ? Math.max(0, rules.waveAt[this.releasedWaves] - this.elapsed) : null,
      protectedId: this.escort?.id ?? null, targetIds: primary.map((a) => a.entity.id),
      remainingTargets: primary.filter((a) => a.entity.alive && this.world?.aircraft.includes(a.entity)).length,
      notice: this.elapsed < this.noticeUntil ? this.announcement : '', noticeSerial: this.noticeSerial,
      markers: this.markers.map((m) => ({ ...m, position: [...m.position] })) };
  }

  private primaryActors(): MissionActor[] { return this.actors.filter((actor) => actor.role === (this.id === 'border-intercept' ? 'raider' : 'fighter')); }
  private position(along: number, across: number, altitudeOffset = 0): [number, number, number] {
    const c = Math.cos(this.heading), s = Math.sin(this.heading);
    return [this.origin.x + along * c - across * s, this.origin.y + along * s + across * c, this.origin.z - altitudeOffset];
  }
  private along(position: Vec3): number { return (position.x - this.origin.x) * Math.cos(this.heading) + (position.y - this.origin.y) * Math.sin(this.heading); }
  private across(position: Vec3): number { return -(position.x - this.origin.x) * Math.sin(this.heading) + (position.y - this.origin.y) * Math.cos(this.heading); }

  private add(request: AirMissionSpawn, wave: number): AircraftEntity {
    const entity = this.spawn!(request);
    if (entity === this.player || !this.world!.aircraft.includes(entity)) throw new Error('Mission spawner must register a new aircraft in the same battlespace.');
    this.actors.push({ entity, role: request.role, wave });
    // This is explicit scenario briefing evidence; positions still require each receiver's observations.
    this.world!.knownHostiles.add(entity.id); this.world!.knownHostiles.add(this.player!.id);
    return entity;
  }

  private releaseWave(): void {
    const wave = this.releasedWaves++, team = this.player!.team === 0 ? 1 : 0;
    const jitter = (seededSample(this.seed, 'mission-wave', wave, 0, 0) - 0.5) * 800;
    if (this.id === 'escort') {
      this.add({ role: 'fighter', name: `Mission attacker · Wave ${wave + 1}`, team, armed: true,
        position: this.position(wave ? 24000 : 15000, (wave ? -6500 : 6500) + jitter, 300), heading: this.heading + Math.PI,
        speed_ms: this.speed, assignedMissionTargetId: this.escort!.id }, wave + 1);
    } else if (this.id === 'airspace-defense') {
      for (const side of [-1, 1]) this.add({ role: 'fighter', name: `${wave ? 'Reinforcement' : 'Mission attacker'} ${side < 0 ? 'A' : 'B'} · Wave ${wave + 1}`,
        team, armed: true, position: this.position(wave ? 12000 : 16000, side * (wave ? 8500 : 4000) + jitter, side * 200), heading: this.heading + Math.PI, speed_ms: this.speed }, wave + 1);
    } else {
      this.add({ role: 'raider', name: `Mission aircraft · Raider ${wave + 1}`, team, armed: false,
        position: this.position(wave ? 21000 : 17000, (wave ? -1800 : 1800) + jitter), heading: this.heading + Math.PI, speed_ms: 200 }, wave + 1);
      if (wave === 0) this.add({ role: 'fighter', name: 'Mission fighter · Raider escort', team, armed: true,
        position: this.position(19000, 4000 + jitter, 300), heading: this.heading + Math.PI, speed_ms: this.speed }, wave + 1);
    }
    this.announcement = wave ? `REINFORCEMENTS · WAVE ${wave + 1}/${AIR_MISSION_RULES[this.id].waveAt.length}` : 'MISSION AIRCRAFT INBOUND';
    this.noticeSerial++; this.noticeUntil = this.elapsed + 6;
  }

  private updateProgress(): void {
    const snapshot = this.snapshot(), waiting = snapshot.remainingTargets === 0 && snapshot.nextWaveIn_s !== null;
    if (this.id === 'escort') {
      const travelled = this.escort ? Math.max(0, Math.min(30, this.along(this.escort.curr.pos) / 1000)) : 0;
      this.phase = 'ESCORT ROUTE'; this.progress = `ESCORT ${travelled.toFixed(1)} / 30 km · WAVE ${snapshot.wave}/${snapshot.totalWaves}`;
    } else if (waiting) {
      this.phase = 'AWAITING REINFORCEMENTS'; this.progress = `FIRST GROUP CLEARED · NEXT WAVE IN ${Math.ceil(snapshot.nextWaveIn_s!)}s`;
    } else {
      this.phase = this.id === 'airspace-defense' ? 'DEFEND AIRSPACE' : 'INTERCEPT RAIDERS';
      this.progress = `${this.id === 'airspace-defense' ? 'HOSTILES' : 'RAIDERS'} ${snapshot.remainingTargets} REMAIN · WAVE ${snapshot.wave}/${snapshot.totalWaves} · ${Math.ceil(snapshot.timeRemaining_s)}s`;
    }
    if (this.outsideFor > 0) this.progress = `RETURN TO DEFENSE AREA · ${Math.ceil(DEFENSE_AREA_GRACE_S - this.outsideFor)}s GRACE`;
  }
  private finish(message: string): void { this.state = 'complete'; this.phase = 'COMPLETE'; this.progress = message; this.announcement = message; this.noticeSerial++; this.noticeUntil = this.elapsed + 6; }
  private fail(message: string): void { this.state = 'failed'; this.phase = 'FAILED'; this.progress = message; this.announcement = message; this.noticeSerial++; this.noticeUntil = this.elapsed + 6; }
}
