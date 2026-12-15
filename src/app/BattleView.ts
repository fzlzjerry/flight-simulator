/**
 * The bots on screen: their models (loaded once per type, cloned), effects and where they are for the HUD and the
 * sound. Spawns the opponents the menu asked for around the player's start.
 */
import type * as THREE from 'three';
import { Aircraft } from '../sim/Aircraft';
import type { AircraftData } from '../sim/data/schema';
import type { World } from '../sim/World';
import { trimLevel } from '../sim/trim';
import { copyBodyState, newBodyState, type BodyState } from '../sim/body/RigidBody6DOF';
import type { AircraftEntity, Battlespace } from '../sim/combat/Battlespace';
import type { NctrBlockReason, NctrCategory } from '../sim/combat/Sensors';
import { AiPilot, type AiBehaviour, type AiSkill } from '../control/AiPilot';
import { AircraftVisual } from '../render/aircraft/AircraftVisual';
import { AircraftEffects } from '../render/effects/AircraftEffects';
import type { FloatingOrigin } from '../render/FloatingOrigin';
import type { Sky } from '../render/sky/Sky';
import { Vec3 } from '../sim/math/vec3';
import { seededRandom } from '../sim/combat/Scenario';
import type { AirMissionStart } from '../sim/combat/AirMission';

export interface OpponentChoice {
  count: number;
  /** aircraft id, 'same' (as the player's) or 'random' */
  type: string;
  behaviour: AiBehaviour;
  distance_m?: number;
  bearing_deg?: number;
  aspect?: 'headon' | 'tail' | 'crossing';
  seed?: number;
  skill?: AiSkill;
  /** AI wingmen on the player's team (same aircraft type, default loadout), flying the armed-combat behaviour */
  wingmen?: number;
}

interface BotView {
  visual: AircraftVisual | null;
  effects: AircraftEffects | null;
  state: BodyState;
  loading: boolean;
}

/** a contact the HUD marks */
export interface Contact {
  /** direction from the camera (NED unit vector) */
  dir: Vec3;
  /** range from the player's aircraft (m) */
  range: number;
  label: string;
  hostile: boolean;
  affiliation: 'unknown' | 'friendly' | 'hostile';
  /** the player's radar lock */
  locked: boolean;
  /** closure rate (m/s, + closing) */
  closure: number;
  /** which of the player's sensors hold it: R radar, I IRST, V eyes, N NCTR */
  via: string;
  selected: boolean;
  coasting: boolean;
  /** Non-Cooperative Target Recognition (NCTR) details when radar NCTR mode is active */
  nctrType?: string;
  nctrCategory?: NctrCategory;
  nctrProgress?: number;
  nctrEngines?: number | null;
  nctrBlocked?: NctrBlockReason;
}

export class BattleView {
  private readonly views = new Map<AircraftEntity, BotView>();
  private replaying = false;
  private protectedMissionId: number | null = null;
  readonly contacts: Contact[] = [];
  /** the bots' position lights (the player's rule: off in a fight) */
  navLights = true;
  contrailQuality: 'off' | 'low' | 'high' = 'high';
  /** compiles a new bot's shaders and uploads its textures before it is first drawn (set by the app, which has the renderer) */
  prepare: ((root: THREE.Object3D) => Promise<void>) | null = null;

  constructor(
    private readonly scene: THREE.Scene,
    private readonly sky: Sky,
    private readonly baseUrl: string,
  ) {}

  /**
   * Opponents (team 1) around the player's start: `chase` — 10 km ahead, spread 1.5 km abeam, flying at the player;
   * `patrol` — on a 6 km orbit centred 15 km ahead.
   */
  spawnOpponents(
    battle: Battlespace,
    choice: OpponentChoice,
    aircraft: AircraftData[],
    playerType: string,
    world: World,
    start: { n: number; e: number; alt: number; hdg: number; V: number },
    arm: (ac: Aircraft) => void,
  ): void {
    const random = seededRandom(choice.seed ?? 1);
    for (let i = 0; i < choice.count; i++) {
      const id = choice.type === 'same' ? playerType : choice.type === 'random' ? aircraft[Math.floor(random() * aircraft.length)].id : choice.type;
      const data = aircraft.find((a) => a.id === id) ?? aircraft[0];
      const ac = new Aircraft(data, world);
      arm(ac);
      const side = (i % 2 === 0 ? 1 : -1) * Math.ceil(i / 2);
      const ch = Math.cos(start.hdg),
        sh = Math.sin(start.hdg);
      let n: number, e: number, hdg: number, home: [number, number];
      const V = Math.max(start.V, 200);
      if (choice.behaviour !== 'patrol') {
        const bearing = start.hdg + (choice.bearing_deg ?? 0) * Math.PI / 180, distance = choice.distance_m ?? 10000;
        n = start.n + distance * Math.cos(bearing) - 1500 * side * sh;
        e = start.e + distance * Math.sin(bearing) + 1500 * side * ch;
        hdg = start.hdg + (choice.aspect === 'tail' ? 0 : choice.aspect === 'crossing' ? Math.PI / 2 : Math.PI);
        home = [n, e];
      } else {
        home = [start.n + (choice.distance_m ?? 15000) * ch, start.e + (choice.distance_m ?? 15000) * sh];
        const b = (i / Math.max(choice.count, 1)) * 2 * Math.PI;
        n = home[0] + 6000 * Math.cos(b);
        e = home[1] + 6000 * Math.sin(b);
        hdg = b + Math.PI / 2;
      }
      const alt = Math.max(start.alt + 250 * side, world.terrain.heightAt(n, e) + 300);
      const tr = trimLevel(ac, { alt, V, heading: hdg, north: n, east: e });
      ac.spawn({ pos: [n, e, -alt], V, heading: hdg, alpha: tr.alpha, beta: tr.beta, power: tr.power, u: tr.u });
      const pilot = new AiPilot({ behaviour: choice.behaviour, home, orbitRadius_m: 6000, altitude_m: alt, speed_ms: V, heading: hdg, skill: choice.skill });
      pilot.reset(tr.lever);
      battle.add(ac, 1, `${data.name} ${i + 1}`, pilot);
    }
  }

  /**
   * Wingmen (team 0) in a line abreast with the player: 2 km out, alternately right and left, 300 m behind and 150 m
   * apart in height per pair; they fight the opponents (armed-combat behaviour, regular skill).
   */
  spawnWingmen(
    battle: Battlespace,
    count: number,
    data: AircraftData,
    world: World,
    start: { n: number; e: number; alt: number; hdg: number; V: number },
    arm: (ac: Aircraft) => void,
  ): void {
    const ch = Math.cos(start.hdg), sh = Math.sin(start.hdg);
    for (let i = 0; i < count; i++) {
      const side = i % 2 === 0 ? 1 : -1, k = Math.floor(i / 2) + 1;
      const n = start.n - 300 * k * ch - 2000 * k * side * sh,
        e = start.e - 300 * k * sh + 2000 * k * side * ch,
        alt = Math.max(start.alt + 150 * k * side, world.terrain.heightAt(n, e) + 300), V = Math.max(start.V, 200);
      const ac = new Aircraft(data, world);
      arm(ac);
      const tr = trimLevel(ac, { alt, V, heading: start.hdg, north: n, east: e });
      ac.spawn({ pos: [n, e, -alt], V, heading: start.hdg, alpha: tr.alpha, beta: tr.beta, power: tr.power, u: tr.u });
      const pilot = new AiPilot({ behaviour: 'combat', home: [n, e], orbitRadius_m: 6000, altitude_m: alt, speed_ms: V, heading: start.hdg, skill: 'regular' });
      pilot.reset(tr.lever);
      battle.add(ac, 0, `Wingman ${i + 1}`, pilot);
    }
  }

  /** Scripted mission roles and waves reuse ordinary aircraft/controllers and the existing model registration. */
  setupAirMission(
    battle: Battlespace, player: AircraftEntity, aircraft: AircraftData[], world: World, start: AirMissionStart,
    arm: (ac: Aircraft) => void, opponentType = 'su27', skill: AiSkill = 'regular',
  ): boolean {
    const mission = battle.scenario.airMission;
    if (!mission) return false;
    const random = seededRandom(battle.scenario.seed);
    const opponentId = opponentType === 'same' ? player.ac.data.id : opponentType === 'random' ? aircraft[Math.floor(random() * aircraft.length)]?.id : opponentType;
    const opponent = aircraft.find((data) => data.id === opponentId) ?? aircraft.find((data) => data.id === 'su27') ?? player.ac.data;
    // Every wave uses this same chosen opponent type: its assets are loaded by the first wave and reused later.
    mission.start(battle, player, start, (request) => {
      const data = request.role === 'escort' ? player.ac.data : opponent;
      const ac = new Aircraft(data, world);
      if (request.armed) arm(ac); // target-role mission aircraft remain clean, including an empty cannon.
      const [north, east, down] = request.position;
      const altitude = Math.max(-down, world.terrain.heightAt(north, east) + 800);
      const trim = trimLevel(ac, { alt: altitude, V: request.speed_ms, north, east, heading: request.heading });
      ac.spawn({ pos: [north, east, -altitude], V: request.speed_ms, heading: request.heading, alpha: trim.alpha, beta: trim.beta, power: trim.power, u: trim.u });
      const pilot = new AiPilot({ behaviour: request.role === 'fighter' ? 'combat' : 'target', home: [north, east], altitude_m: altitude,
        speed_ms: request.speed_ms, heading: request.heading, skill, assignedMissionTargetId: request.assignedMissionTargetId,
        allowRecovery: request.role === 'fighter' });
      pilot.reset(trim.lever);
      const entity = battle.add(ac, request.team, request.name, pilot);
      this.sync(battle, player);
      return entity;
    });
    this.protectedMissionId = mission.snapshot().protectedId;
    return true;
  }

  /** models for new bots, cleanup of removed ones */
  sync(battle: Battlespace, player: AircraftEntity | null): void {
    for (const [e, v] of this.views)
      if (!battle.aircraft.includes(e)) {
        v.visual?.dispose();
        v.effects?.dispose();
        this.views.delete(e);
      }
    for (const e of battle.aircraft) {
      if (e === player || this.views.has(e)) continue;
      const v: BotView = { visual: null, effects: null, state: newBodyState(), loading: true };
      this.views.set(e, v);
      const visual = new AircraftVisual(e.ac.data);
      void visual.load(this.baseUrl).then(async () => {
        if (!this.views.has(e)) { visual.dispose(); return; }
        const effects = new AircraftEffects(e.ac, visual, this.sky, this.scene);
        // drawn for the first time unprepared, its shaders compiled and textures uploaded inside one frame: 0.1–2 s
        await this.prepare?.(visual.root);
        if (!this.views.has(e)) { visual.dispose(); effects.dispose(); return; }
        v.visual = visual;
        v.effects = effects;
        effects.setVisible(!this.replaying);
        this.scene.add(visual.root);
        v.loading = false;
      }).catch((error: unknown) => {
        // the bot flies on unseen (its HUD box and sound still work); the error says why
        console.error(`[BattleView] ${e.ac.data.id} model failed to build`, error);
        v.loading = false;
      });
    }
  }

  /** per frame: interpolated bot states → models and effects; HUD contacts as seen from the camera */
  /** `replay`: recorded states by entity id (the 3D replay) — drawn instead of the live ones, without live effects */
  update(alpha: number, origin: FloatingOrigin, camera: THREE.Camera, camPos: Vec3, player: AircraftEntity | null, time: number, dt: number,
    replay?: Map<number, { state: BodyState; gear: number }>): void {
    this.contacts.length = 0;
    const enteringReplay = !!replay && !this.replaying;
    this.replaying = !!replay;
    for (const [e, v] of this.views) {
      if (enteringReplay) v.effects?.reset();
      v.effects?.setVisible(!replay);
      const rec = replay?.get(e.id);
      if (rec) copyBodyState(rec.state, v.state); else e.interpolated(alpha, v.state);
      if (v.visual) {
        v.visual.root.visible = !replay || !!rec;
        const gear = e.ac.gearPos;
        if (rec) e.ac.gearPos = rec.gear;
        v.visual.update(e.ac, v.state, origin, dt);
        e.ac.gearPos = gear;
        v.visual.setPilotAboard(!e.ejected);
        if (v.effects && !replay) {
          v.effects.navLights.on = this.navLights && e.alive; v.effects.contrailQuality = this.contrailQuality;
          v.effects.update(e.ac, camera, origin, time);
        }
      }
      if (replay) continue;
      if (!e.alive || !player) continue;
      // only what the player's own sensors (radar, IRST, eyes) hold is marked — and what the network datalink reports
      const t = player.sensors.tracks.find((x) => x.target === e);
      if (!t) {
        const dl = player.sensors.datalink.find((x) => x.target === e);
        const mate = player.sensors.teammates.find((x) => x.entity === e);
        if (!dl && !mate) continue;
        const p = dl ? player.sensors.datalinkPosition(dl) : mate!.position.clone().addScaled(mate!.velocity, player.sensors.time - mate!.time);
        const rel = Vec3.sub(p, player.curr.pos), range = rel.length();
        const ownVel = player.curr.quat.rotate(player.curr.vel);
        this.contacts.push({
          dir: new Vec3(p.x - camPos.x, p.y - camPos.y, p.z - camPos.z).normalize(),
          range,
          label: e.id === this.protectedMissionId ? `ESCORT TN${e.id}`
            : dl ? (dl.nctr?.typeCode ? `DL ${dl.nctr.typeCode}` : 'DL')
            : e.name.replace(/^Wingman /, 'W'),
          hostile: dl?.identity.affiliation === 'hostile', affiliation: dl?.identity.affiliation ?? 'friendly', locked: false, selected: player.sensors.source === 'datalink' && player.sensors.selectedId === e.id, coasting: dl ? player.sensors.time - dl.time > 1.5 : false,
          closure: -Vec3.sub(dl ? dl.velocity : mate!.velocity, ownVel).dot(rel) / Math.max(range, 1),
          via: dl?.nctr?.typeCode ? 'DN' : 'D',
          nctrType: dl?.nctr?.typeCode ?? undefined,
          nctrCategory: dl?.nctr?.category ?? undefined,
          nctrProgress: dl?.nctr ? (dl.nctr.typeCode ? 1 : 0.5) : undefined,
          nctrEngines: dl?.nctr?.engines ?? undefined,
        });
        continue;
      }
      const p = player.sensors.observationPosition(t);
      const d = new Vec3(p.x - camPos.x, p.y - camPos.y, p.z - camPos.z);
      const nctr = t.nctr;
      const nctrTag = nctr?.typeCode ?? nctr?.category ?? null;
      const nctrLabel = nctrTag
        ? (t.identity.affiliation === 'unknown' ? `${nctrTag} ?` : nctrTag)
        : null;
      this.contacts.push({
        dir: d.normalize(),
        range: t.range,
        // another player: the callsign once the contact is identified (and the type once seen or NCTR-classified)
        label: e.id === this.protectedMissionId ? `ESCORT TN${e.id}`
          : e.human && (t.visual || t.identity.affiliation !== 'unknown') ? `${e.name}${t.visual ? ` · ${e.ac.data.id.toUpperCase()}` : nctr?.typeCode ? ` · ${nctr.typeCode}` : ''}`
          : t.visual ? e.ac.data.id.toUpperCase() : nctrLabel ?? (t.identity.affiliation === 'friendly' ? 'FRIEND' : t.identity.affiliation === 'hostile' ? 'HOSTILE' : 'UNKNOWN'),
        hostile: t.identity.affiliation === 'hostile', affiliation: t.identity.affiliation,
        locked: player.sensors.lock === e || player.sensors.irstLockId === e.id,
        selected: player.sensors.selectedId === e.id,
        coasting: t.state === 'coasting',
        closure: t.closure,
        via: `${t.radar ? 'R' : ''}${t.irst ? 'I' : ''}${t.visual && !t.radar && !t.irst ? 'V' : ''}${nctr?.typeCode ? 'N' : ''}`,
        nctrType: nctr?.typeCode ?? undefined,
        nctrCategory: nctr?.category ?? undefined,
        nctrProgress: nctr?.progress,
        nctrEngines: nctr?.engines ?? undefined,
        nctrBlocked: nctr?.blockedReason,
      });
    }
    if (!replay && player) {
      const seen = new Set<number>([player.id]);
      for (const e of this.views.keys()) seen.add(e.id);
      const ownVel = player.curr.quat.rotate(player.curr.vel);
      for (const t of player.sensors.tracks) {
        const e = t.target;
        if (seen.has(e.id) || !e.alive) continue;
        seen.add(e.id);
        const p = player.sensors.observationPosition(t);
        const d = new Vec3(p.x - camPos.x, p.y - camPos.y, p.z - camPos.z);
        const nctr = t.nctr;
        const nctrTag = nctr?.typeCode ?? nctr?.category ?? null;
        const nctrLabel = nctrTag
          ? (t.identity.affiliation === 'unknown' ? `${nctrTag} ?` : nctrTag)
          : null;
        this.contacts.push({
          dir: d.normalize(),
          range: t.range,
          label: e.id === this.protectedMissionId ? `ESCORT TN${e.id}`
            : t.visual ? (e.ac.data.id || e.name).toUpperCase() : nctrLabel ?? (t.identity.affiliation === 'friendly' ? 'FRIEND' : t.identity.affiliation === 'hostile' ? 'HOSTILE' : 'UNKNOWN'),
          hostile: t.identity.affiliation === 'hostile', affiliation: t.identity.affiliation,
          locked: player.sensors.lock === e || player.sensors.irstLockId === e.id,
          selected: player.sensors.selectedId === e.id,
          coasting: t.state === 'coasting',
          closure: t.closure,
          via: `${t.radar ? 'R' : ''}${t.irst ? 'I' : ''}${t.visual && !t.radar && !t.irst ? 'V' : ''}${nctr?.typeCode ? 'N' : ''}`,
          nctrType: nctr?.typeCode ?? undefined,
          nctrCategory: nctr?.category ?? undefined,
          nctrProgress: nctr?.progress,
          nctrEngines: nctr?.engines ?? undefined,
          nctrBlocked: nctr?.blockedReason,
        });
      }
      for (const dl of player.sensors.datalink) {
        const e = dl.target;
        if (seen.has(e.id) || !e.alive) continue;
        seen.add(e.id);
        const p = player.sensors.datalinkPosition(dl);
        const rel = Vec3.sub(p, player.curr.pos), range = rel.length();
        this.contacts.push({
          dir: new Vec3(p.x - camPos.x, p.y - camPos.y, p.z - camPos.z).normalize(),
          range, label: e.id === this.protectedMissionId ? `ESCORT TN${e.id}` : dl.nctr?.typeCode ? `DL ${dl.nctr.typeCode}` : 'DL',
          hostile: dl.identity.affiliation === 'hostile', affiliation: dl.identity.affiliation,
          locked: false, selected: player.sensors.source === 'datalink' && player.sensors.selectedId === e.id,
          coasting: player.sensors.time - dl.time > 1.5,
          closure: -Vec3.sub(dl.velocity, ownVel).dot(rel) / Math.max(range, 1), via: dl.nctr?.typeCode ? 'DN' : 'D',
          nctrType: dl.nctr?.typeCode ?? undefined,
          nctrCategory: dl.nctr?.category ?? undefined,
          nctrProgress: dl.nctr ? (dl.nctr.typeCode ? 1 : 0.5) : undefined,
          nctrEngines: dl.nctr?.engines ?? undefined,
        });
      }
      for (const mate of player.sensors.teammates) {
        const e = mate.entity;
        if (seen.has(e.id) || !e.alive) continue;
        seen.add(e.id);
        const p = mate.position.clone().addScaled(mate.velocity, player.sensors.time - mate.time);
        const rel = Vec3.sub(p, player.curr.pos), range = rel.length();
        this.contacts.push({
          dir: new Vec3(p.x - camPos.x, p.y - camPos.y, p.z - camPos.z).normalize(),
          range, label: e.id === this.protectedMissionId ? `ESCORT TN${e.id}` : e.name.toUpperCase(),
          hostile: false, affiliation: 'friendly', locked: false, selected: false, coasting: false,
          closure: -Vec3.sub(mate.velocity, ownVel).dot(rel) / Math.max(range, 1), via: 'D',
        });
      }
    }
  }

  /** drop the bots' world-space trails (contrails, vortices): the 3D replay draws a different moment */
  resetEffects(): void { for (const v of this.views.values()) v.effects?.reset(); }

  /** interpolated state of a bot (for the sound), null before its first frame */
  stateOf(e: AircraftEntity): BodyState | null {
    return this.views.get(e)?.state ?? null;
  }

  clear(): void {
    this.protectedMissionId = null;
    for (const v of this.views.values()) {
      v.visual?.dispose();
      v.effects?.dispose();
    }
    this.views.clear();
    this.contacts.length = 0;
  }
}
