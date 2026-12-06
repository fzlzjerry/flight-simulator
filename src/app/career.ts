/**
 * The pilot's career, kept in localStorage: sorties, airborne time, air and ground kills, aircraft lost, ejections,
 * ditchings, full-stop landings, mission completions (count and best time) and per-type totals — and the campaign,
 * an ordered run of the game's missions where completing one opens the next.
 */
import type { ScenarioId } from '../sim/combat/Scenario';
import { AIR_MISSION_RULES, DEFENSE_AREA_GRACE_S } from '../sim/combat/AirMission';

export type SortieRule = 'standard' | 'assisted';
export interface MissionRecord { completed: number; best_s: number }
type Missions = Partial<Record<ScenarioId, MissionRecord>>;
type RuleRecords = Partial<Record<SortieRule, MissionRecord>>;
export interface TypeRecord {
  sorties: number; time_s: number; airKills: number; groundKills: number; friendlyKills: number;
  losses: number; ejections: number; ditchings: number; landings: number;
  missions: Missions;
  missionsByRule: Partial<Record<ScenarioId, RuleRecords>>;
}
export interface CareerRecord extends TypeRecord {
  types: Record<string, TypeRecord>;
  /** campaign stages completed (indices into CAMPAIGN) */
  campaign: number[];
  campaignByRule: Partial<Record<number, RuleRecords>>;
}

export interface CampaignStage { scenario: ScenarioId; title: string; briefing: string; aircraft: string }
/** Operation Northern Shield: from shaking down the radar to holding the airspace against two waves */
export const CAMPAIGN: readonly CampaignStage[] = [
  { scenario: 'radar-training', title: 'Shakedown', briefing: 'New jets, new squadron. Prove your radar work before you fly the line.', aircraft: 'f16c' },
  { scenario: 'missile-training', title: 'Live fire', briefing: 'A towed target over the range: one radar missile, supported to the end.', aircraft: 'f16c' },
  { scenario: 'dogfight', title: 'First blood', briefing: 'A Flanker probing the border turns to fight. Close in and win it.', aircraft: 'f16c' },
  { scenario: 'intercept', title: 'Beyond the horizon', briefing: 'An intruder approaches. Defeat the opposing aircraft to complete the intercept.', aircraft: 'f16c' },
  { scenario: 'refuel-training', title: 'Long reach', briefing: 'The next sorties are deep. Take 1500 kg from the tanker before you go.', aircraft: 'f16c' },
  { scenario: 'escort', title: 'Shepherd', briefing: 'Keep the unarmed reconnaissance jet alive through the corridor.', aircraft: 'f16c' },
  { scenario: 'sead', title: 'Open the door', briefing: 'An SA-11 battery and an SA-15 guard the way in. Take their radars down.', aircraft: 'f16c' },
  { scenario: 'convoy-strike', title: 'Cut the supply line', briefing: 'A convoy is moving up under a Tor. Stop it before it gets through.', aircraft: 'f16c' },
  { scenario: 'airspace-defense', title: 'Northern Shield', briefing: `Repel both waves within ${AIR_MISSION_RULES['airspace-defense'].duration_s} seconds. Return to the marked defense area before ${DEFENSE_AREA_GRACE_S} seconds outside it elapse.`, aircraft: 'f16c' },
];

const KEY = 'flightsim.career';
const emptyType = (): TypeRecord => ({ sorties: 0, time_s: 0, airKills: 0, groundKills: 0, friendlyKills: 0, losses: 0, ejections: 0, ditchings: 0, landings: 0, missions: {}, missionsByRule: {} });
export const emptyCareer = (): CareerRecord => ({ ...emptyType(), types: {}, campaign: [], campaignByRule: {} });
const isRecord = (x: unknown): x is Record<string, unknown> => !!x && typeof x === 'object' && !Array.isArray(x);
const nonnegative = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x) && x >= 0;
const isMission = (x: unknown): x is MissionRecord => isRecord(x) && nonnegative(x.completed) && nonnegative(x.best_s);

function readRuleRecords(value: unknown): RuleRecords {
  const rules: RuleRecords = {};
  if (isRecord(value)) for (const rule of ['standard', 'assisted'] as const) {
    const m = value[rule];
    if (isMission(m)) rules[rule] = { completed: m.completed, best_s: m.best_s };
  }
  return rules;
}

function readType(raw: Record<string, unknown>): TypeRecord {
  const t = emptyType();
  for (const k of ['sorties', 'time_s', 'airKills', 'groundKills', 'friendlyKills', 'losses', 'ejections', 'ditchings', 'landings'] as const)
    if (nonnegative(raw[k])) t[k] = raw[k];
  if (isRecord(raw.missions)) t.missions = Object.fromEntries(Object.entries(raw.missions).filter(([, m]) => isMission(m)));
  if (isRecord(raw.missionsByRule)) t.missionsByRule = Object.fromEntries(Object.entries(raw.missionsByRule).map(([id, m]) => [id, readRuleRecords(m)]));
  return t;
}

export function loadCareer(): CareerRecord {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(KEY) ?? 'null');
    if (!isRecord(raw)) return emptyCareer();
    const base: CareerRecord = { ...readType(raw), types: {}, campaign: [], campaignByRule: {} };
    if (isRecord(raw.types)) base.types = Object.fromEntries(Object.entries(raw.types).flatMap(([k, t]) => isRecord(t) ? [[k, readType(t)]] : []));
    if (Array.isArray(raw.campaign)) base.campaign = raw.campaign.filter((n) => Number.isInteger(n) && n >= 0 && n < CAMPAIGN.length);
    const stages = raw.campaignByRule;
    if (isRecord(stages)) for (const i of base.campaign) if (isRecord(stages[i])) base.campaignByRule[i] = readRuleRecords(stages[i]);
    return base;
  } catch { return emptyCareer(); }
}
export function saveCareer(c: CareerRecord): void {
  try { localStorage.setItem(KEY, JSON.stringify(c)); } catch { /* this session only */ }
}

/** the first campaign stage not yet completed (all done: the last) */
export const nextStage = (c: CareerRecord): number => { const i = CAMPAIGN.findIndex((_, k) => !c.campaign.includes(k)); return i < 0 ? CAMPAIGN.length - 1 : i; };
/** a stage is open once every stage before it is done */
export const stageOpen = (c: CareerRecord, i: number): boolean => i === 0 || c.campaign.includes(i - 1);

/** "1 h 23 min", "12 min" */
export function hoursMinutes(s: number): string {
  const m = Math.floor(s / 60), h = Math.floor(m / 60);
  return h ? `${h} h ${m % 60} min` : `${m} min`;
}

/**
 * One sortie's tally while it is flown; `close` adds it to the record. Events are counted once each (kills by
 * event id), the outcome once.
 */
export class Sortie {
  time_s = 0;
  airKills = 0;
  groundKills = 0;
  friendlyKills = 0;
  landed = 0;
  outcome: 'flying' | 'lost' | 'ejected' | 'ditched' = 'flying';
  completed = false;
  private readonly counted = new Set<number>();
  private airborne = false;
  private closed = false;
  constructor(readonly type: string, readonly scenario: ScenarioId, readonly campaignStage: number | null, readonly rule: SortieRule = 'standard') {}

  /** per frame: airborne time, landings (a full stop after flying) */
  fly(dt: number, airborne: boolean, stoppedOnRunway: boolean): void {
    if (airborne) { this.time_s += dt; this.airborne = true; }
    else if (this.airborne && stoppedOnRunway) { this.landed++; this.airborne = false; }
  }
  kill(eventId: number, ground: boolean, friendly = false): void {
    if (this.counted.has(eventId)) return;
    this.counted.add(eventId);
    if (friendly) this.friendlyKills++; else if (ground) this.groundKills++; else this.airKills++;
  }

  close(c: CareerRecord): void {
    if (this.closed) return;
    this.closed = true;
    for (const t of [c, c.types[this.type] ??= emptyType()]) {
      t.sorties++; t.time_s += this.time_s; t.airKills += this.airKills; t.groundKills += this.groundKills;
      t.friendlyKills += this.friendlyKills; t.landings += this.landed;
      if (this.outcome !== 'flying') t.losses++;
      if (this.outcome === 'ejected') t.ejections++;
      if (this.outcome === 'ditched') t.ditchings++;
    }
  }

  /** the mission is complete: counted (with its time) and the campaign stage marked at once, not at the sortie's end */
  complete(c: CareerRecord, missionTime_s: number, rule = this.rule): void {
    if (this.completed || this.scenario === 'free' || !nonnegative(missionTime_s)) return;
    this.completed = true;
    const record = (m?: MissionRecord): MissionRecord => ({ completed: (m?.completed ?? 0) + 1, best_s: Math.min(m?.best_s ?? missionTime_s, missionTime_s) });
    for (const t of [c, c.types[this.type] ??= emptyType()]) {
      t.missions[this.scenario] = record(t.missions[this.scenario]);
      const byRule = t.missionsByRule[this.scenario] ??= {};
      byRule[rule] = record(byRule[rule]);
    }
    if (this.campaignStage !== null && CAMPAIGN[this.campaignStage]?.scenario === this.scenario) {
      if (!c.campaign.includes(this.campaignStage)) c.campaign.push(this.campaignStage);
      const byRule = c.campaignByRule[this.campaignStage] ??= {};
      byRule[rule] = record(byRule[rule]);
    }
  }
}
