/**
 * The pilot's career, kept in localStorage: sorties, airborne time, air and ground kills, aircraft lost, ejections,
 * ditchings, full-stop landings, mission completions (count and best time) and per-type totals — and the campaign,
 * an ordered run of the game's missions where completing one opens the next.
 */
import type { ScenarioId } from '../sim/combat/Scenario';

export interface TypeRecord { sorties: number; time_s: number; airKills: number; groundKills: number }
export interface CareerRecord {
  sorties: number; time_s: number; airKills: number; groundKills: number;
  losses: number; ejections: number; ditchings: number; landings: number;
  missions: Partial<Record<ScenarioId, { completed: number; best_s: number }>>;
  types: Record<string, TypeRecord>;
  /** campaign stages completed (indices into CAMPAIGN) */
  campaign: number[];
}

export interface CampaignStage { scenario: ScenarioId; title: string; briefing: string; aircraft: string }
/** Operation Northern Shield: from shaking down the radar to holding the airspace against two waves */
export const CAMPAIGN: readonly CampaignStage[] = [
  { scenario: 'radar-training', title: 'Shakedown', briefing: 'New jets, new squadron. Prove your radar work before you fly the line.', aircraft: 'f16c' },
  { scenario: 'missile-training', title: 'Live fire', briefing: 'A towed target over the range: one radar missile, supported to the end.', aircraft: 'f16c' },
  { scenario: 'dogfight', title: 'First blood', briefing: 'A Flanker probing the border turns to fight. Close in and win it.', aircraft: 'f16c' },
  { scenario: 'intercept', title: 'Beyond the horizon', briefing: 'An intruder at 36 km. Find it, identify it, shoot first.', aircraft: 'f16c' },
  { scenario: 'refuel-training', title: 'Long reach', briefing: 'The next sorties are deep. Take 1500 kg from the tanker before you go.', aircraft: 'f16c' },
  { scenario: 'escort', title: 'Shepherd', briefing: 'Keep the unarmed reconnaissance jet alive through the corridor.', aircraft: 'f16c' },
  { scenario: 'sead', title: 'Open the door', briefing: 'An SA-11 battery and an SA-15 guard the way in. Take their radars down.', aircraft: 'f16c' },
  { scenario: 'convoy-strike', title: 'Cut the supply line', briefing: 'A convoy is moving up under a Tor. Stop it before it gets through.', aircraft: 'f16c' },
  { scenario: 'airspace-defense', title: 'Northern Shield', briefing: 'They answer with two waves. Hold the line for three minutes.', aircraft: 'f16c' },
];

const KEY = 'flightsim.career';
export const emptyCareer = (): CareerRecord => ({ sorties: 0, time_s: 0, airKills: 0, groundKills: 0, losses: 0, ejections: 0, ditchings: 0, landings: 0, missions: {}, types: {}, campaign: [] });

export function loadCareer(): CareerRecord {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? 'null') as Partial<CareerRecord> | null;
    if (!raw || typeof raw !== 'object') return emptyCareer();
    const base = emptyCareer();
    for (const k of ['sorties', 'time_s', 'airKills', 'groundKills', 'losses', 'ejections', 'ditchings', 'landings'] as const)
      if (typeof raw[k] === 'number' && Number.isFinite(raw[k])) base[k] = raw[k];
    if (raw.missions && typeof raw.missions === 'object') base.missions = raw.missions;
    if (raw.types && typeof raw.types === 'object') base.types = raw.types;
    if (Array.isArray(raw.campaign)) base.campaign = raw.campaign.filter((n) => Number.isInteger(n) && n >= 0 && n < CAMPAIGN.length);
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
  landed = 0;
  outcome: 'flying' | 'lost' | 'ejected' | 'ditched' = 'flying';
  completed = false;
  private readonly counted = new Set<number>();
  private airborne = false;
  constructor(readonly type: string, readonly scenario: ScenarioId, readonly campaignStage: number | null) {}

  /** per frame: airborne time, landings (a full stop after flying) */
  fly(dt: number, airborne: boolean, stoppedOnRunway: boolean): void {
    if (airborne) { this.time_s += dt; this.airborne = true; }
    else if (this.airborne && stoppedOnRunway) { this.landed++; this.airborne = false; }
  }
  kill(eventId: number, ground: boolean): void {
    if (this.counted.has(eventId)) return;
    this.counted.add(eventId);
    if (ground) this.groundKills++; else this.airKills++;
  }

  close(c: CareerRecord): void {
    c.sorties++; c.time_s += this.time_s; c.airKills += this.airKills; c.groundKills += this.groundKills; c.landings += this.landed;
    if (this.outcome === 'lost') c.losses++;
    if (this.outcome === 'ejected') { c.ejections++; c.losses++; }
    if (this.outcome === 'ditched') { c.ditchings++; c.losses++; }
    const t = (c.types[this.type] ??= { sorties: 0, time_s: 0, airKills: 0, groundKills: 0 });
    t.sorties++; t.time_s += this.time_s; t.airKills += this.airKills; t.groundKills += this.groundKills;
  }

  /** the mission is complete: counted (with its time) and the campaign stage marked at once, not at the sortie's end */
  complete(c: CareerRecord, missionTime_s: number): void {
    if (this.completed || this.scenario === 'free') return;
    this.completed = true;
    const m = (c.missions[this.scenario] ??= { completed: 0, best_s: missionTime_s });
    m.completed++; m.best_s = typeof m.best_s === 'number' ? Math.min(m.best_s, missionTime_s) : missionTime_s;
    if (this.campaignStage !== null && !c.campaign.includes(this.campaignStage)) c.campaign.push(this.campaignStage);
  }
}
