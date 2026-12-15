/**
 * The host's world in an online game: the co-op mission (its AI aircraft, laid out from the players' start) and the
 * AI aircraft that fill the teams in team modes. Only the host runs this; the others see the AI aircraft as they see
 * the players' (net/NetSession.ts replicates them, their ids in the world's range).
 */
import { Aircraft } from '../sim/Aircraft';
import type { AircraftData } from '../sim/data/schema';
import type { WeaponCatalog } from '../sim/data/weaponSchema';
import type { World } from '../sim/World';
import type { AircraftEntity, Battlespace } from '../sim/combat/Battlespace';
import { BattleScenario, scenarioDefinition, seededRandom } from '../sim/combat/Scenario';
import { isAirMissionId } from '../sim/combat/AirMission';
import { setupGroundMission, setupGroundBattle } from '../sim/combat/GroundMission';
import { trimLevel } from '../sim/trim';
import { AiPilot } from '../control/AiPilot';
import { surfaceHeight } from '../world/terrainHeight';
import { botSeats, COOP_START, spawnPoint, teamsOf, type RoomSettings } from '../net/protocol';
import type { NetSession } from '../net/NetSession';
import type { BattleView } from './BattleView';

/** stores within the room's rule: the type's default, IR missiles only (and the cannon), or the cannon only */
export function roomLoadout(data: AircraftData, weapons: WeaponCatalog, rule: RoomSettings['weapons']): Record<string, string> | undefined {
  if (rule === 'all' || !data.stores) return undefined;
  if (rule === 'guns') return {};
  const map: Record<string, string> = {};
  for (const s of data.stores.stations) {
    const ir = s.types.find((t) => { const w = weapons[t]; return w?.kind === 'missile' && w.seekerType === 'ir'; });
    if (ir) map[s.id] = ir;
  }
  return map;
}

export interface WorldHost {
  readonly battle: Battlespace;
  readonly battleView: BattleView;
  readonly aircraft: AircraftData[];
  readonly world: World;
  readonly weapons: WeaponCatalog;
}

export class OnlineWorld {
  /** team modes: when each team last lost an AI aircraft (network time) */
  private readonly lostAt = [-Infinity, -Infinity];
  private readonly lostSeen = new Set<number>();
  private count = 0;
  private groundRound = '';
  constructor(private readonly host: WorldHost) {}

  private type(settings: RoomSettings, random: () => number): AircraftData {
    const list = this.host.aircraft.filter((a) => !settings.aircraft || settings.aircraft.includes(a.id));
    const pool = list.length ? list : this.host.aircraft;
    return pool.find((a) => a.id === settings.botType) ?? pool[Math.floor(random() * pool.length)];
  }
  private arm(ac: Aircraft, settings: RoomSettings): void {
    if (ac.data.stores) ac.loadStores(roomLoadout(ac.data, this.host.weapons, settings.weapons), this.host.weapons);
  }

  /** the host's AI aircraft leave the game (a new mission, the room left) */
  clear(): void {
    const b = this.host.battle;
    for (const e of [...b.aircraft]) if (e.controller && !e.driver) b.remove(e);
    this.lostSeen.clear(); this.lostAt[0] = this.lostAt[1] = -Infinity;
  }

  /**
   * Co-op: a new run of the room's mission, the host's player having just entered at its start: its AI aircraft (the
   * mission's waves, or opponents for the plain encounters), the briefing, the scenario the others will be shown.
   */
  startMission(session: NetSession, player: AircraftEntity): void {
    const { battle, battleView, aircraft, world } = this.host, settings = session.settings;
    this.clear();
    battle.ground.reset(); battle.sams.length = 0; battle.tankers.length = 0; battle.awacs.length = 0; battle.iads.reset(); battle.carrier = null;
    session.missionRun++;
    const seed = 1 + session.missionRun;
    const scenario = new BattleScenario(settings.mission, seed);
    scenario.coop = true;
    battle.scenario = scenario;
    const alt = Math.max(settings.altitude_m, surfaceHeight(COOP_START.n, COOP_START.e) + 500);
    const start = { n: COOP_START.n, e: COOP_START.e, alt, hdg: COOP_START.heading, V: 250 };
    const random = seededRandom(seed);
    if (settings.mission === 'cas' || settings.mission === 'sead' || settings.mission === 'convoy-strike') {
      setupGroundMission(battle, world.terrain, settings.mission, start, this.host.weapons, world);
    } else if (isAirMissionId(settings.mission)) {
      battleView.setupAirMission(battle, player, aircraft, world, start, (ac) => this.arm(ac, settings), this.type(settings, random).id, settings.botSkill);
    } else {
      const def = scenarioDefinition(settings.mission);
      // as many opponents as there are pilots (at least the encounter's own), at most six
      const count = Math.min(6, Math.max(def.count, session.roster.length));
      battleView.spawnOpponents(battle, { count, type: settings.botType === 'random' ? 'random' : this.type(settings, random).id, behaviour: 'combat', distance_m: def.distance, bearing_deg: 0, aspect: def.aspect, seed, skill: settings.botSkill },
        aircraft, player.ac.data.id, world, { ...start, alt: def.altitude }, (ac) => this.arm(ac, settings));
    }
    for (const e of battle.aircraft) battle.knownHostiles.add(e.id);
    battleView.sync(battle, player);
  }

  /** team modes, once a frame: each team kept at the room's number of AI aircraft (a lost one replaced after the delay) */
  updateBots(session: NetSession): void {
    const settings = session.settings, b = this.host.battle;
    if (!teamsOf(settings.mode) || settings.mode === 'coop' || session.match.state !== 'running') return;
    this.ensureGround(session);
    for (const e of b.aircraft) if (e.controller && !e.driver && !e.alive && !this.lostSeen.has(e.id)) {
      this.lostSeen.add(e.id); if (e.team === 0 || e.team === 1) this.lostAt[e.team] = b.netTime;
    }
    for (const team of [0, 1]) {
      const alive = b.aircraft.filter((e) => e.controller && !e.driver && e.alive && e.team === team);
      const seats = botSeats(settings, session.roster, team);
      if (alive.length > seats) {
        const surplus = alive[alive.length - 1];
        if (surplus.controller instanceof AiPilot) surplus.controller.recovery.reset();
        b.remove(surplus);
        this.host.battleView.sync(b, b.player);
        break;
      }
      if (alive.length === seats || b.netTime - this.lostAt[team] < settings.respawn_s) continue;
      this.spawnBot(session, team, alive.length);
      break; // one a frame: their models load in turn
    }
  }

  ensureGround(session: NetSession): void {
    if (session.settings.mode !== 'pvp-ground') return;
    const key = `${session.room}:${session.match.round}`;
    if (this.groundRound === key && this.host.battle.ground.targets.length) return;
    this.groundRound = key;
    setupGroundBattle(this.host.battle, this.host.world, this.host.weapons);
  }

  private spawnBot(session: NetSession, team: number, index: number): void {
    const { battle, world } = this.host, settings = session.settings;
    const random = seededRandom(++this.count * 7919);
    const data = this.type(settings, random);
    const ac = new Aircraft(data, world);
    this.arm(ac, settings);
    // beside the team's players in its line abreast
    const humans = session.roster.filter((p) => p.team === team).length;
    const p = spawnPoint(settings, team, 0, humans + index);
    const alt = Math.max(p.alt, surfaceHeight(p.n, p.e) + 300);
    const tr = trimLevel(ac, { alt, V: p.V, heading: p.heading, north: p.n, east: p.e });
    ac.spawn({ pos: [p.n, p.e, -alt], V: p.V, heading: p.heading, alpha: tr.alpha, beta: tr.beta, power: tr.power, u: tr.u });
    const pilot = new AiPilot({ behaviour: 'combat', home: [p.n, p.e], orbitRadius_m: 8000, altitude_m: alt, speed_ms: p.V, heading: p.heading, skill: settings.botSkill });
    pilot.reset(tr.lever);
    const bot = battle.add(ac, team, `AI ${data.name.split(' ')[0]} ${this.count}`, pilot);
    const { structures } = battle.ground;
    if ([...structures.teams.values()].includes(team)) {
      pilot.recovery.baseTeams = structures.teams;
      pilot.recovery.servicePolicy = { structures, neutral: 'none', degradeFacilities: true };
      pilot.configureRecovery(bot, { loadout: roomLoadout(data, this.host.weapons, settings.weapons) }, this.host.weapons);
    }
    // briefed: the AI knows every aircraft's side as the players do
    if (settings.identification === 'briefed') for (const e of battle.aircraft) battle.knownHostiles.add(e.id);
    this.host.battleView.sync(battle, battle.player);
  }
}
