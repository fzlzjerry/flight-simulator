import type { AircraftEntity, Battlespace, CombatEvent } from './Battlespace';

export type ScenarioId = 'free' | 'dogfight' | 'intercept' | 'custom' | 'radar-training' | 'hmd-training' | 'missile-training' | 'gun-training' | 'defense-training';
/** `goal` names keys as `{action}` placeholders; the UI writes them with the keys actually bound. */
export interface ScenarioDefinition { id: ScenarioId; name: string; goal: string; distance: number; altitude: number; bearing: number; aspect: 'headon' | 'tail' | 'crossing'; count: number; training: boolean; }
export const SCENARIOS: readonly ScenarioDefinition[] = [
  { id: 'free', name: 'Free flight', goal: 'Fly freely. Add opponents to practise.', distance: 10000, altitude: 3000, bearing: 0, aspect: 'headon', count: 0, training: false },
  { id: 'dogfight', name: 'Dogfight', goal: 'Defeat the opposing aircraft.', distance: 6000, altitude: 3000, bearing: 0, aspect: 'headon', count: 1, training: false },
  { id: 'intercept', name: 'Beyond visual range', goal: 'Find, intercept and defeat the opposing aircraft.', distance: 36000, altitude: 6000, bearing: 0, aspect: 'headon', count: 1, training: false },
  { id: 'custom', name: 'Custom encounter', goal: 'Defeat the opposing aircraft with your chosen fit.', distance: 16000, altitude: 5000, bearing: 0, aspect: 'headon', count: 1, training: false },
  { id: 'radar-training', name: 'Training · radar', goal: '{targetNext} selects a contact, {lock} locks it. Maintain STT for 3 seconds.', distance: 14000, altitude: 5000, bearing: 10, aspect: 'headon', count: 1, training: true },
  { id: 'hmd-training', name: 'Training · helmet sight', goal: '{seeker}: seeker on. Hold {freeLook}, look at the target until the circle locks, then tap {fireMissile}. Hit 25°+ off the nose.', distance: 2500, altitude: 3000, bearing: 50, aspect: 'tail', count: 1, training: true },
  { id: 'missile-training', name: 'Training · radar missile', goal: 'Acquire with TWS or STT, prepare with {seeker}, then tap {fireMissile} to launch. Support the missile until it hits or goes active.', distance: 14000, altitude: 5000, bearing: 0, aspect: 'headon', count: 1, training: true },
  { id: 'gun-training', name: 'Training · cannon', goal: '{lock} locks for a lead cue. Hold {fireGun} to hit the target.', distance: 700, altitude: 3000, bearing: 0, aspect: 'tail', count: 1, training: true },
  { id: 'defense-training', name: 'Training · missile defense', goal: 'React to a detected threat with countermeasures or defensive equipment, then survive 20 seconds.', distance: 12000, altitude: 4000, bearing: 0, aspect: 'headon', count: 1, training: true },
];
export function scenarioDefinition(id: ScenarioId): ScenarioDefinition { return SCENARIOS.find((s) => s.id === id) ?? SCENARIOS[0]; }
export function seededRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => { state = (Math.imul(state, 1664525) + 1013904223) >>> 0; return state / 4294967296; };
}
const qualifyKey = (event: CombatEvent) => event.missile !== undefined ? `missile:${event.missile}` : `${event.weapon}:${event.target}`;

export class BattleScenario {
  state: 'running' | 'complete' | 'failed' = 'running';
  progress = '';
  private lockFor = 0;
  private lastEvent = 0;
  private readonly qualified = new Set<string>();
  private warnedAt: number | null = null;
  private initialCM: number | null = null;
  private usedDefense = false;
  constructor(readonly id: ScenarioId = 'free', readonly seed = 1) {}
  get definition(): ScenarioDefinition { return scenarioDefinition(this.id); }
  step(dt: number, world: Battlespace, player: AircraftEntity | undefined): void {
    if (!player || this.state !== 'running' || this.id === 'free') return;
    if (!player.alive) { this.state = 'failed'; this.progress = 'AIRCRAFT LOST'; return; }
    if (this.id === 'radar-training') {
      this.lockFor = player.sensors.lock && player.sensors.guidanceSupport(player.sensors.lock.id)?.age === 0 ? this.lockFor + dt : 0;
      this.progress = `STT ${Math.min(3, this.lockFor).toFixed(1)} / 3 s`;
      if (this.lockFor >= 3) this.state = 'complete';
    }
    if (this.id === 'defense-training') {
      // countermeasures count from the warning on (a flare dispensed before it is no reaction to the threat)
      if (player.defense.threats.length && this.warnedAt === null) { this.warnedAt = world.time; this.initialCM = player.countermeasures.flares + player.countermeasures.chaff; }
      if (this.warnedAt !== null) {
        this.usedDefense ||= player.countermeasures.flares + player.countermeasures.chaff < (this.initialCM ?? 0) || player.defense.jammerActive || !!player.defense.towed?.alive;
        const survived = world.time - this.warnedAt;
        this.progress = `SURVIVE ${Math.min(20, survived).toFixed(0)} / 20 s · ${this.usedDefense ? 'DEFENSE USED' : 'USE DEFENSE'}`;
        if (survived >= 20 && this.usedDefense) this.state = 'complete';
      }
    }
    for (const event of world.events) {
      if (event.id <= this.lastEvent) continue;
      this.lastEvent = event.id;
      if (event.source !== player.id) continue;
      // keyed by the round itself: a second missile of the same type fired straight ahead does not inherit the first's
      if (event.kind === 'launch' && (this.id === 'hmd-training' ? event.seekerType === 'ir' && (event.offAxis ?? 0) >= 25 : event.seekerType !== 'ir')) this.qualified.add(qualifyKey(event));
      if (event.kind === 'launch' && this.id === 'hmd-training') {
        const off = Math.round(event.offAxis ?? 0);
        this.progress = off >= 25 ? `LAUNCHED ${off}° OFF THE NOSE — WAIT FOR THE HIT` : `LAUNCHED ${off}° OFF THE NOSE — NEEDS 25°+, TRY AGAIN WITHOUT TURNING TOWARD IT`;
      }
      if (event.kind !== 'hit') continue;
      const valid = this.id === 'gun-training' ? event.weaponKind === 'gun' : ['hmd-training', 'missile-training'].includes(this.id) && this.qualified.has(qualifyKey(event));
      if (valid) { this.state = 'complete'; this.progress = 'TARGET HIT'; }
    }
    if (['dogfight', 'intercept', 'custom'].includes(this.id) && !world.aircraft.some((e) => e.team !== player.team && e.alive)) { this.state = 'complete'; this.progress = 'ENCOUNTER WON'; }
  }
  snapshot() { return { id: this.id, seed: this.seed, state: this.state, progress: this.progress }; }
}
