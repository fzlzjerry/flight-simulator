/**
 * The multiplayer protocol, shared by the game and the relay server (server/room.ts): one WebSocket per player to a
 * room on the relay. Text frames are JSON messages (below); binary frames carry the players' aircraft and missile
 * states (codec.ts), relayed with the sender's slot in front.
 *
 * Who decides what: every machine flies its own aircraft and its own missiles and rounds; a hit on someone else's
 * aircraft is a claim sent to that machine, which checks it against where its aircraft really was and applies the
 * damage (DCS-like). The room's creator (the host) also runs the world: AI aircraft, SAM sites, the ground war.
 * The relay keeps the room: who is in it, the teams, the clock, the score (from the victims' reports), the chat.
 */
import type { DetonationClaim, GunHitClaim, CombatEvent } from '../sim/combat/Battlespace';
import type { DamageSnapshot } from '../sim/combat/Damage';
import type { EquipmentFit, StationSnapshot } from '../sim/stores/Stores';
import type { DecoyKind } from '../sim/combat/Countermeasures';
import type { LaunchMode } from '../sim/combat/Missile';
import type { AirMissionSnapshot } from '../sim/combat/AirMission';
import type { GroundBurstClaim, GroundGunClaim, GroundEvent } from '../sim/combat/GroundCombat';
import type { StructureEvent } from '../sim/combat/AirfieldStructures';
import type { WorldManifest, WorldFrame, BombFrame } from './WorldReplication';
import { NORTHFIELD, SOUTHFIELD } from '../world/runway';

export const PROTOCOL_VERSION = 2;
export const MAX_PLAYERS = 8;
/** each player's entity ids: (slot + 1)·2²⁴ … — the host's world (bots, sites) uses 2²³ … 2²⁴ */
export const SLOT_ID_RANGE = 2 ** 24;
export const WORLD_ID_BASE = 2 ** 23;
export const idBaseFor = (slot: number): number => (slot + 1) * SLOT_ID_RANGE;
/** whose entity an id is: a player's slot, 'world' (the host's), or null (a local-only id) */
export function ownerOfId(id: number): number | 'world' | null {
  if (id >= 1_000_000 && id < 2_000_000) return 'world'; // ground vehicles keep their original range
  if (id >= SLOT_ID_RANGE) { const slot = Math.floor(id / SLOT_ID_RANGE) - 1; return slot < MAX_PLAYERS ? slot : null; }
  return id >= WORLD_ID_BASE ? 'world' : null;
}

export type GameMode = 'ffa' | 'duel' | 'tdm' | 'coop' | 'pvp-ground';
export const GAME_MODES: { id: GameMode; label: string; maxPlayers: number; teams: boolean }[] = [
  { id: 'ffa', label: 'Free-for-all', maxPlayers: 8, teams: false },
  { id: 'duel', label: '1 v 1 duel', maxPlayers: 2, teams: false },
  { id: 'tdm', label: 'Team deathmatch', maxPlayers: 8, teams: true },
  { id: 'coop', label: 'Co-op vs AI', maxPlayers: 8, teams: true },
  { id: 'pvp-ground', label: 'Air & ground battle', maxPlayers: 8, teams: true },
];

/** the room's weather and time of day, as the host's menu sets it (app/weather.ts's shape) */
export interface NetWeather {
  hour: number; clouds: 'clear' | 'few' | 'scattered' | 'broken' | 'overcast'; cloudBase_m: number;
  windSpeed_ms: number; windFrom_deg: number; turbulence: number;
}

export interface RoomSettings {
  mode: GameMode;
  maxPlayers: number;
  /** kills to win (a team's in team modes); 0 = no limit */
  scoreLimit: number;
  /** minutes; 0 = no limit */
  timeLimit_min: number;
  /** seconds after a loss before a new aircraft */
  respawn_s: number;
  /** aircraft types allowed (null: all) */
  aircraft: string[] | null;
  /** air-to-air weapons allowed */
  weapons: 'all' | 'ir' | 'guns';
  /** 'briefed': the other side's aircraft are known hostiles from the start; 'realistic': identified by IFF, eye or attack */
  identification: 'briefed' | 'realistic';
  /** air start altitude (m) */
  altitude_m: number;
  weather: NetWeather;
  /** team modes: AI aircraft the host adds to each team (respawned after the respawn delay) */
  bots: number;
  balanceBots?: boolean;
  /** AI skill and aircraft ('random': any allowed type) */
  botSkill: 'rookie' | 'regular' | 'ace';
  botType: string;
  /** co-op: the mission the players fly together (the host runs it) */
  mission: CoopMission;
}

/** the missions a room can fly together (the host's machine runs them) */
export type CoopMission = 'dogfight' | 'intercept' | 'custom' | 'wingman-combat' | 'escort' | 'airspace-defense' | 'border-intercept' | 'cas' | 'sead' | 'convoy-strike';
export const COOP_MISSIONS: { id: CoopMission; label: string }[] = [
  { id: 'airspace-defense', label: 'Airspace defense · two waves' },
  { id: 'escort', label: 'Escort · protect the mission aircraft' },
  { id: 'border-intercept', label: 'Border intercept · stop the raiders' },
  { id: 'wingman-combat', label: 'Flight against flight' },
  { id: 'intercept', label: 'Beyond visual range' },
  { id: 'dogfight', label: 'Dogfight' },
  { id: 'custom', label: 'Custom encounter' },
  { id: 'cas', label: 'Close air support' },
  { id: 'sead', label: 'SEAD · open the corridor' },
  { id: 'convoy-strike', label: 'Strike · stop the convoy' },
];

export const DEFAULT_SETTINGS: RoomSettings = {
  mode: 'ffa', maxPlayers: 8, scoreLimit: 10, timeLimit_min: 15, respawn_s: 5, aircraft: null, weapons: 'all',
  identification: 'briefed', altitude_m: 6000,
  weather: { hour: 14.5, clouds: 'scattered', cloudBase_m: 1500, windSpeed_ms: 0, windFrom_deg: 270, turbulence: 0 },
  bots: 0, botSkill: 'regular', botType: 'random', mission: 'airspace-defense',
};

export interface PeerInfo { slot: number; name: string; team: number; ping: number; pendingTeam?: number }
export interface ScoreLine { slot: number; name: string; team: number; kills: number; groundKills: number; deaths: number; teamKills: number; score: number; left?: boolean }
export interface RoundResult { round: number; winner: number | null; scores: ScoreLine[]; teams: number[] }
export interface MatchState {
  state: 'running' | 'ended';
  /** room clock (s) when it ends (null: no time limit) */
  endsAt: number | null;
  /** the winner: a slot (FFA, duel) or a team; null for a draw or while running */
  winner: number | null;
  /** room clock (s) when the next round starts, after an ended one */
  restartAt: number | null;
  round: number;
  lastRound?: RoundResult;
}
/** `killer`/`victim`: a slot, -1 for an AI aircraft (then its name), null for none (a crash) */
export interface KillFeedLine { killer: number | null; victim: number; weapon: string; teamKill: boolean; time: number; killerName?: string; victimName?: string }

/** relayed between the players (the relay does not read them) */
export type NetEvent =
  | { k: 'world-manifest'; manifest: WorldManifest }
  | { k: 'world-state'; frame: WorldFrame }
  | { k: 'ground-burst'; c: GroundBurstClaim }
  | { k: 'ground-gun'; c: GroundGunClaim }
  | { k: 'ground-event'; e: GroundEvent; t: number }
  | { k: 'building'; e: StructureEvent }
  | { k: 'arm-warning'; target: number; bomb: number }
  | { k: 'bombs'; list: BombFrame[]; t: number }
  | { k: 'missile-snapshot'; id: number; source: number; weapon: string; pos: [number, number, number]; vel: [number, number, number]; remaining_s: number; t: number }
  /** an aircraft enters the game (sent again for a player who joins later) */
  | { k: 'spawn'; id: number; type: string; name: string; team: number; human: boolean; stores: StationSnapshot[]; upgrades: EquipmentFit; t: number }
  | { k: 'despawn'; id: number }
  | { k: 'launch'; id: number; owner: number; weapon: string; station: string; mode: LaunchMode; designated: number | null; target: number | null; cue: [number, number, number] | null; t: number; event: Omit<CombatEvent, 'id' | 'time'> }
  | { k: 'decoy'; id: number; owner: number; kind: DecoyKind; pos: [number, number, number]; vel: [number, number, number]; t: number }
  /** an event of the sender's: its missile's burst or expiry, its own aircraft's hits, damage and loss */
  | { k: 'ev'; e: Omit<CombatEvent, 'id' | 'time'>; t: number }
  | { k: 'det'; c: DetonationClaim }
  | { k: 'gun'; c: GunHitClaim }
  | { k: 'damage'; id: number; d: DamageSnapshot }
  | { k: 'stores'; id: number; s: StationSnapshot[]; u: EquipmentFit }
  /** the host's mission, twice a second (the others show it) */
  | { k: 'scenario'; id: string; state: 'running' | 'complete' | 'failed'; progress: string; air: AirMissionSnapshot | null; run: number }
  /** a player's own radar and IRST tracks, once a second, for its team's datalink */
  | { k: 'tracks'; id: number; list: { target: number; pos: [number, number, number]; vel: [number, number, number]; age: number; quality: number; affiliation: 'unknown' | 'friendly' | 'hostile'; radar: boolean }[] };

export type ClientMessage =
  | { t: 'hello'; v: number; build: string; name: string; room: string; create?: RoomSettings; reconnect?: boolean; resumeToken?: string }
  | { t: 'leave' }
  /** `rtt`: the last measured round trip (ms), for the roster */
  | { t: 'ping'; c: number; rtt?: number }
  /** to a slot, the host, or everyone else */
  | { t: 'relay'; to?: number | 'host'; list: NetEvent[] }
  | { t: 'chat'; text: string; team: boolean }
  /** the sender's aircraft is lost: who gets the kill (an entity id; its name and team for an AI aircraft), and with what */
  | { t: 'died'; killer: number | null; weapon: string; killerName?: string; killerTeam?: number }
  /** the host: one of its AI aircraft is lost (a kill for the player who downed it) */
  | { t: 'aiLost'; killer: number | null; weapon: string; name: string; team: number }
  /** Only the host confirms a ground target or assigned airfield building destroyed. */
  | { t: 'groundLost'; killer: number; weapon: string; name: string; team: number; target: string; run: number }
  | { t: 'settings'; settings: RoomSettings }
  | { t: 'team'; team: number };

export type ServerMessage =
  | { t: 'welcome'; slot: number; room: string; host: number; settings: RoomSettings; roster: PeerInfo[]; scores: ScoreLine[]; teams: number[]; match: MatchState; now: number; resumeToken?: string }
  | { t: 'refused'; reason: string }
  | { t: 'pong'; c: number; s: number }
  | { t: 'roster'; roster: PeerInfo[]; scores: ScoreLine[]; host: number; joined?: number; left?: number }
  | { t: 'relay'; from: number; list: NetEvent[] }
  | { t: 'chat'; from: number; name: string; text: string; team: boolean }
  /** `teams`: the team totals (players' and AI kills) in team modes */
  | { t: 'score'; scores: ScoreLine[]; teams: number[]; feed?: KillFeedLine }
  | { t: 'match'; match: MatchState; scores: ScoreLine[]; teams: number[] }
  | { t: 'settings'; settings: RoomSettings }
  | { t: 'closed'; reason: string };

/** binary frames */
export const BIN_STATE = 1;
/** limits the relay enforces */
export const LIMITS = { messageBytes: 64 * 1024, messagesPerSecond: 200, chatChars: 200, chatInterval_s: 0.4, nameChars: 16 };

export function validRoomCode(code: string): boolean { return /^[A-Z2-9]{4,6}$/.test(code); }
export function randomRoomCode(random = Math.random): string {
  const letters = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let s = '';
  for (let i = 0; i < 5; i++) s += letters[Math.floor(random() * letters.length)];
  return s;
}
/** a player's name as the room shows it: printable, trimmed, at most 16 characters */
export function cleanName(name: string): string {
  // eslint-disable-next-line no-control-regex
  return name.replace(/[\u0000-\u001f\u007f<>]/g, '').trim().slice(0, LIMITS.nameChars) || 'Pilot';
}
export function teamsOf(mode: GameMode): boolean { return GAME_MODES.find((m) => m.id === mode)?.teams ?? false; }
export function botSeats(settings: RoomSettings, roster: readonly PeerInfo[], team: number): number {
  if (!settings.balanceBots || (settings.mode !== 'tdm' && settings.mode !== 'pvp-ground')) return settings.bots;
  if (team !== 0 && team !== 1) return 0;
  const counts = [0, 0];
  for (const peer of roster) if (peer.team === 0 || peer.team === 1) counts[peer.team]++;
  const blue = Math.max(0, Math.min(2 * settings.bots, Math.round(settings.bots + (counts[1] - counts[0]) / 2)));
  return team === 0 ? blue : 2 * settings.bots - blue;
}
/** settings checked and bounded (what a room accepts from its host) */
export function cleanSettings(s: Partial<RoomSettings> | undefined): RoomSettings {
  const d = DEFAULT_SETTINGS, mode = GAME_MODES.find((m) => m.id === s?.mode) ?? GAME_MODES[0];
  const num = (v: unknown, lo: number, hi: number, fallback: number) => typeof v === 'number' && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : fallback;
  const w = s?.weather;
  return {
    mode: mode.id,
    maxPlayers: Math.round(num(s?.maxPlayers, 2, mode.maxPlayers, mode.maxPlayers)),
    scoreLimit: Math.round(num(s?.scoreLimit, 0, 999, d.scoreLimit)),
    timeLimit_min: num(s?.timeLimit_min, 0, 240, d.timeLimit_min),
    bots: Math.round(num(s?.bots, 0, 4, d.bots)),
    ...(s?.balanceBots === true ? { balanceBots: true } : {}),
    botSkill: s?.botSkill === 'rookie' || s?.botSkill === 'ace' ? s.botSkill : 'regular',
    botType: typeof s?.botType === 'string' && /^[a-z0-9-]{1,16}$/.test(s.botType) ? s.botType : 'random',
    mission: COOP_MISSIONS.find((m) => m.id === s?.mission)?.id ?? d.mission,
    respawn_s: num(s?.respawn_s, 0, 120, d.respawn_s),
    aircraft: Array.isArray(s?.aircraft) ? s.aircraft.filter((a): a is string => typeof a === 'string').slice(0, 32) : null,
    weapons: s?.weapons === 'ir' || s?.weapons === 'guns' ? s.weapons : 'all',
    identification: s?.identification === 'realistic' ? 'realistic' : 'briefed',
    altitude_m: num(s?.altitude_m, 300, 15000, d.altitude_m),
    weather: {
      hour: num(w?.hour, 0, 24, d.weather.hour),
      clouds: (['clear', 'few', 'scattered', 'broken', 'overcast'] as const).find((c) => c === w?.clouds) ?? d.weather.clouds,
      cloudBase_m: num(w?.cloudBase_m, 200, 8000, d.weather.cloudBase_m),
      windSpeed_ms: num(w?.windSpeed_ms, 0, 40, d.weather.windSpeed_ms),
      windFrom_deg: num(w?.windFrom_deg, 0, 360, d.weather.windFrom_deg),
      turbulence: Math.round(num(w?.turbulence, 0, 3, d.weather.turbulence)),
    },
  };
}

/** a short hash of the game's data (aircraft, weapons, combat tuning): players in a room must fly the same numbers */
export function contentHash(...parts: unknown[]): string {
  let h = 0x811c9dc5;
  for (const part of parts) {
    const s = JSON.stringify(part) ?? '';
    for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193); }
  }
  return (h >>> 0).toString(16).padStart(8, '0') + `-v${PROTOCOL_VERSION}`;
}

/** where a player's aircraft enters the room: an air start over the arena between the home base and Northfield */
export interface SpawnPoint { n: number; e: number; alt: number; heading: number; V: number }
export const ARENA = { n: 25000, e: 0 };
/** co-op: the players' start, the mission laid out ahead of it (north) */
export const COOP_START = { n: 10000, e: 0, heading: 0 };
export function spawnPoint(settings: RoomSettings, team: number, slot: number, teamIndex: number): SpawnPoint {
  const V = 250, alt = settings.altitude_m + (slot % 2 ? 300 : -300) * Math.min(1, settings.altitude_m / 3000);
  if (settings.mode === 'coop') {
    // a loose line abreast on the mission's start, the first player in the middle
    const side = teamIndex % 2 ? 1 : -1, k = Math.ceil(teamIndex / 2);
    return { n: COOP_START.n - 300 * k, e: COOP_START.e + side * 1500 * k, alt: settings.altitude_m + side * 150 * k, heading: COOP_START.heading, V };
  }
  if (settings.mode === 'duel') {
    const side = slot % 2 ? 1 : -1;
    return { n: ARENA.n + side * 12000, e: ARENA.e, alt, heading: side > 0 ? Math.PI : 0, V };
  }
  if (settings.mode === 'pvp-ground') {
    const field = team === 0 ? SOUTHFIELD : NORTHFIELD, other = team === 0 ? NORTHFIELD : SOUTHFIELD;
    const [n, e] = field.point(field.length / 2), [on, oe] = other.point(other.length / 2);
    const heading = Math.atan2(oe - e, on - n), across = (teamIndex % 2 ? 1 : -1) * Math.ceil(teamIndex / 2) * 1000;
    return { n: n + Math.cos(heading) * 10000 - Math.sin(heading) * across, e: e + Math.sin(heading) * 10000 + Math.cos(heading) * across, heading, alt, V };
  }
  if (teamsOf(settings.mode)) {
    // blue from the home base's side, red from Northfield's: line abreast 1 km apart, facing the other side
    const side = team === 0 ? -1 : 1, abreast = (teamIndex % 2 ? 1 : -1) * Math.ceil(teamIndex / 2) * 1000;
    return { n: ARENA.n + side * 25000, e: ARENA.e + abreast, alt, heading: side > 0 ? Math.PI : 0, V };
  }
  const a = (slot / MAX_PLAYERS) * 2 * Math.PI;
  return { n: ARENA.n + 12000 * Math.cos(a), e: ARENA.e + 12000 * Math.sin(a), alt, heading: a + Math.PI, V };
}
