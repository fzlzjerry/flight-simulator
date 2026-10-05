/**
 * The bots on screen: their models (loaded once per type, cloned), effects and where they are for the HUD and the
 * sound. Spawns the opponents the menu asked for around the player's start.
 */
import type * as THREE from 'three';
import { Aircraft } from '../sim/Aircraft';
import type { AircraftData } from '../sim/data/schema';
import type { World } from '../sim/World';
import { trimLevel } from '../sim/trim';
import { newBodyState, type BodyState } from '../sim/body/RigidBody6DOF';
import type { AircraftEntity, Battlespace } from '../sim/combat/Battlespace';
import { AiPilot, type AiBehaviour, type AiSkill } from '../control/AiPilot';
import { AircraftVisual } from '../render/aircraft/AircraftVisual';
import { AircraftEffects } from '../render/effects/AircraftEffects';
import type { FloatingOrigin } from '../render/FloatingOrigin';
import type { Sky } from '../render/sky/Sky';
import { Vec3 } from '../sim/math/vec3';
import { seededRandom } from '../sim/combat/Scenario';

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
  /** the player's radar lock */
  locked: boolean;
  /** closure rate (m/s, + closing) */
  closure: number;
  /** which of the player's sensors hold it: R radar, I IRST, V eyes */
  via: string;
  selected: boolean;
  coasting: boolean;
}

export class BattleView {
  private readonly views = new Map<AircraftEntity, BotView>();
  readonly contacts: Contact[] = [];
  /** the bots' position lights (the player's rule: off in a fight) */
  navLights = true;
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
      const alt = start.alt + 250 * side;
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
        alt = start.alt + 150 * k * side, V = Math.max(start.V, 200);
      const ac = new Aircraft(data, world);
      arm(ac);
      const tr = trimLevel(ac, { alt, V, heading: start.hdg, north: n, east: e });
      ac.spawn({ pos: [n, e, -alt], V, heading: start.hdg, alpha: tr.alpha, beta: tr.beta, power: tr.power, u: tr.u });
      const pilot = new AiPilot({ behaviour: 'combat', home: [n, e], orbitRadius_m: 6000, altitude_m: alt, speed_ms: V, heading: start.hdg, skill: 'regular' });
      pilot.reset(tr.lever);
      battle.add(ac, 0, `Wingman ${i + 1}`, pilot);
    }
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
  update(alpha: number, origin: FloatingOrigin, camera: THREE.Camera, camPos: Vec3, player: AircraftEntity | null, time: number, dt: number): void {
    this.contacts.length = 0;
    for (const [e, v] of this.views) {
      e.interpolated(alpha, v.state);
      if (v.visual) {
        v.visual.update(e.ac, v.state, origin, dt);
        v.visual.setPilotAboard(!e.ejected);
        if (v.effects) v.effects.navLights.on = this.navLights && e.alive;
        v.effects?.update(e.ac, camera, origin, time);
      }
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
          range, label: dl ? 'DL' : e.name.replace(/^Wingman /, 'W'), hostile: e.team !== player.team, locked: false, selected: false, coasting: false,
          closure: -Vec3.sub(dl ? dl.velocity : mate!.velocity, ownVel).dot(rel) / Math.max(range, 1), via: 'D',
        });
        continue;
      }
      const p = player.sensors.observationPosition(t);
      const d = new Vec3(p.x - camPos.x, p.y - camPos.y, p.z - camPos.z);
      this.contacts.push({
        dir: d.normalize(),
        range: t.range,
        label: t.visual ? e.ac.data.id.toUpperCase() : e.team === player.team ? 'FRIEND' : 'CONTACT',
        hostile: e.team !== player.team,
        locked: player.sensors.lock === e || player.sensors.irstLockId === e.id,
        selected: player.sensors.selectedId === e.id,
        coasting: t.state === 'coasting',
        closure: t.closure,
        via: `${t.radar ? 'R' : ''}${t.irst ? 'I' : ''}${t.visual && !t.radar && !t.irst ? 'V' : ''}`,
      });
    }
  }

  /** interpolated state of a bot (for the sound), null before its first frame */
  stateOf(e: AircraftEntity): BodyState | null {
    return this.views.get(e)?.state ?? null;
  }

  clear(): void {
    for (const v of this.views.values()) {
      v.visual?.dispose();
      v.effects?.dispose();
    }
    this.views.clear();
    this.contacts.length = 0;
  }
}
