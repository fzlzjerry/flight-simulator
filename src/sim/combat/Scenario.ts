import type { AircraftEntity, Battlespace, CombatEvent } from './Battlespace';
import { NORTHFIELD, RUNWAY } from '../../world/runway';
import { buildingKey, layoutOf } from '../../world/airfieldLayout';
import { AirMission, isAirMissionId, type AirMissionSnapshot } from './AirMission';
import { isRadar, isShip } from './GroundCombat';

export type ScenarioId = 'free' | 'dogfight' | 'intercept' | 'awacs-bvr' | 'custom' | 'radar-training' | 'hmd-training' | 'missile-training' | 'gun-training' | 'defense-training' | 'datalink-training' | 'launch-modes-training' | 'awareness-training' | 'ground-training' | 'ground-strike' | 'wingman-combat' | 'escort' | 'airspace-defense' | 'border-intercept' | 'sead' | 'iads-sead' | 'naval-strike' | 'convoy-strike' | 'cas' | 'refuel-training' | 'carrier-ops' | 'airfield-strike';
/** `goal` names keys as `{action}` placeholders; the UI writes them with the keys actually bound. */
export interface ScenarioDefinition { id: ScenarioId; name: string; goal: string; distance: number; altitude: number; bearing: number; aspect: 'headon' | 'tail' | 'crossing'; count: number; training: boolean; }
export const SCENARIOS: readonly ScenarioDefinition[] = [
  { id: 'free', name: 'Free flight', goal: 'Fly freely. Add opponents to practise.', distance: 10000, altitude: 3000, bearing: 0, aspect: 'headon', count: 0, training: false },
  { id: 'dogfight', name: 'Dogfight', goal: 'Defeat the opposing aircraft.', distance: 6000, altitude: 3000, bearing: 0, aspect: 'headon', count: 1, training: false },
  { id: 'intercept', name: 'Beyond visual range', goal: 'Find, intercept and defeat the opposing aircraft.', distance: 115000, altitude: 10000, bearing: 0, aspect: 'headon', count: 1, training: false },
  { id: 'awacs-bvr', name: 'AWACS · High-value BVR', goal: 'Your AWACS provides 400 km surveillance and cross-protocol datalink relay. Hunt the opposing AWACS and its fighter escort before they shoot down yours.', distance: 110000, altitude: 10500, bearing: 0, aspect: 'headon', count: 2, training: false },
  { id: 'custom', name: 'Custom encounter', goal: 'Defeat the opposing aircraft with your chosen fit.', distance: 16000, altitude: 5000, bearing: 0, aspect: 'headon', count: 1, training: false },
  { id: 'wingman-combat', name: 'Wingman combat', goal: 'Defeat the opposing flight together. {wingmanMenu} opens wingman orders; select an identified air contact before ordering an attack.', distance: 75000, altitude: 9000, bearing: 0, aspect: 'headon', count: 2, training: false },
  { id: 'escort', name: 'Escort · protect the mission aircraft', goal: 'Keep the unarmed mission aircraft alive until it passes the marked exit. Expect a reinforcement wave. Finish within 200 seconds.', distance: 15000, altitude: 4000, bearing: 0, aspect: 'headon', count: 1, training: false },
  { id: 'airspace-defense', name: 'Airspace defense · two waves', goal: 'Repel both scheduled attack waves within 180 seconds. Stay in the marked defense area; leaving it for 12 seconds fails the mission.', distance: 16000, altitude: 5000, bearing: 0, aspect: 'headon', count: 2, training: false },
  { id: 'border-intercept', name: 'Border intercept · stop the raiders', goal: 'Stop both incoming mission aircraft before either crosses the marked boundary. A second group arrives later; the overall limit is 120 seconds.', distance: 17000, altitude: 4000, bearing: 0, aspect: 'headon', count: 1, training: false },
  { id: 'ground-training', name: 'Training · ground attack', goal: 'A/G mode: put the impact circle on a marked target, then {dropBomb} releases one bomb. {fireGun} fires the cannon. Destroy both targets.', distance: 3500, altitude: 1000, bearing: 0, aspect: 'tail', count: 0, training: true },
  { id: 'sead', name: 'SEAD · open the corridor', goal: 'An SA-11 battery and an SA-15 guard the corridor about 50 km ahead. {groundMode} A/G mode, {weapon} picks the store, {targetNext} the target: an anti-radiation missile at a transmitting radar, or guided bombs. Destroy every SAM radar within 400 seconds and survive.', distance: 50000, altitude: 7000, bearing: 0, aspect: 'headon', count: 0, training: false },
  { id: 'iads-sead', name: 'IADS · Integrated air defense', goal: 'A networked 55Zh6 Nebo-M VHF anti-stealth radar cues an S-400 strategic battery, Pantsir-S1 point defense and silent Igla-S MANPADS 70 km ahead. Suppress the VHF radar and SAM fire-control radars within 500 seconds.', distance: 70000, altitude: 8500, bearing: 0, aspect: 'headon', count: 0, training: false },
  { id: 'naval-strike', name: 'Naval strike · anti-ship & carrier', goal: 'A hostile surface action group (Type 055 DDG + 2× Admiral Gorshkov FFG) steams south 65 km ahead under CAP cover, defended by phased-array SAMs and CIWS. Your carrier group (HMS Queen Elizabeth + Arleigh Burke Aegis DDG) and a KC-135R tanker operate astern. Switch A/G SEA radar, coordinate your wingman ({wingmanMenu}), and sink all hostile warships.', distance: 65000, altitude: 4500, bearing: 0, aspect: 'headon', count: 2, training: false },
  { id: 'convoy-strike', name: 'Strike · stop the convoy', goal: 'Four vehicles drive across your front under an SA-15. {groundMode} A/G mode, {weapon} picks the store: Mavericks, laser or GPS bombs, or the cannon. Destroy three before the convoy gets through.', distance: 30000, altitude: 4500, bearing: 0, aspect: 'headon', count: 0, training: false },
  { id: 'cas', name: 'Close air support · stop the breakthrough', goal: 'A mechanised battalion pushes toward the front about 35 km ahead — tanks, BMPs and BTRs with a Shilka in the column — while a battery of 2S19 howitzers and Grad launchers fires from behind it under ZU-23 gun pits and an SA-15. {groundMode} A/G mode, {weapon} picks the store, {targetNext} the target. A tank needs a direct hit or a Maverick; a near miss only stops a soft truck. The battery is shelling the friendly line the column is driving at. Destroy eight armoured vehicles and four of the guns before the column breaks through or the line is destroyed.', distance: 35000, altitude: 5000, bearing: 0, aspect: 'headon', count: 0, training: false },
  { id: 'ground-strike', name: 'Ground strike · return to base', goal: 'Destroy the marked ground targets, then land and stop on the base runway. {groundMode} switches air/ground weapons; {groundService} requests ground service.', distance: 20000, altitude: 1200, bearing: 30, aspect: 'crossing', count: 1, training: false },
  { id: 'airfield-strike', name: 'Northfield · facility challenge', goal: 'Complete the Northfield facility checklist. Only the hangar, tank and radar objects at this fictional field count.', distance: 50000, altitude: 3000, bearing: 0, aspect: 'headon', count: 0, training: false },
  { id: 'refuel-training', name: 'Training · aerial refuelling', goal: 'Join the tanker 1.5 km ahead and take on 1500 kg. A boom receiver (F-16C, F-22A, F-35A) holds its receptacle steady in the boom envelope and the operator plugs in; a probe receiver (F-35B, Su-57, J-20) flies its probe into a drogue at walking pace and pushes the hose in. The HUD gives the moves to the contact position.', distance: 1500, altitude: 6000, bearing: 0, aspect: 'tail', count: 0, training: true },
  { id: 'carrier-ops', name: 'Carrier qualification · F-35B', goal: 'On the deck of a carrier steaming at 23 kn. Full afterburner, brakes off ({brakes}): roll off the ski-jump. Fly a circuit, come back astern slow, {stovl} STOVL mode, hover beside the deck and slide across (near the ship the hover holds the ship\'s speed), then let down vertically and stop.', distance: 5000, altitude: 300, bearing: 0, aspect: 'tail', count: 0, training: true },
  { id: 'radar-training', name: 'Training · radar', goal: '{targetNext} selects a contact, {lock} locks it. Maintain STT for 3 seconds.', distance: 14000, altitude: 5000, bearing: 10, aspect: 'headon', count: 1, training: true },
  { id: 'hmd-training', name: 'Training · helmet sight', goal: '{seeker}: seeker on. Hold {freeLook}, look at the target until the circle locks, then tap {fireMissile}. Hit 25°+ off the nose.', distance: 2500, altitude: 3000, bearing: 50, aspect: 'tail', count: 1, training: true },
  { id: 'missile-training', name: 'Training · radar missile', goal: 'Acquire with TWS or STT, prepare with {seeker}, then tap {fireMissile} to launch. Support the missile until it hits or goes active.', distance: 14000, altitude: 5000, bearing: 0, aspect: 'headon', count: 1, training: true },
  { id: 'gun-training', name: 'Training · cannon', goal: '{lock} locks for a lead cue. Hold {fireGun} to hit the target.', distance: 700, altitude: 3000, bearing: 0, aspect: 'tail', count: 1, training: true },
  { id: 'defense-training', name: 'Training · missile defense', goal: 'React to a detected threat with countermeasures or defensive equipment, then survive 20 seconds.', distance: 12000, altitude: 4000, bearing: 0, aspect: 'headon', count: 1, training: true },
  { id: 'datalink-training', name: 'Training · datalink', goal: 'Keep your radar silent. Select a wingman contact, choose DATALINK with {launchMode}, prepare and launch. Receive a later cooperative update.', distance: 18000, altitude: 5000, bearing: 0, aspect: 'headon', count: 1, training: true },
  { id: 'launch-modes-training', name: 'Training · launch modes', goal: 'Use {launchMode} to choose an available alternative launch mode. Prepare with {seeker}, satisfy its displayed cue requirements, then launch with {fireMissile}.', distance: 8000, altitude: 3000, bearing: 0, aspect: 'tail', count: 1, training: true },
  { id: 'awareness-training', name: 'Training · contact identity', goal: 'Select an UNKNOWN contact. Keep observing until it is identified, and receive a fresh emitter warning on your RWR.', distance: 20000, altitude: 5000, bearing: 0, aspect: 'headon', count: 1, training: true },
];
export function scenarioDefinition(id: ScenarioId): ScenarioDefinition { return SCENARIOS.find((s) => s.id === id) ?? SCENARIOS[0]; }
export function seededRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => { state = (Math.imul(state, 1664525) + 1013904223) >>> 0; return state / 4294967296; };
}
const qualifyKey = (event: CombatEvent) => event.missile !== undefined ? `missile:${event.missile}` : `${event.weapon}:${event.target}`;
const northLayout = layoutOf(NORTHFIELD);
export const AIRFIELD_STRIKE_KEYS: readonly string[] = northLayout.buildings.flatMap((b, i) =>
  ['hangar', 'tank', 'radar'].includes(b.kind) ? [buildingKey(northLayout, i)] : []);

function routeOutcomes(targets: readonly { arrived: boolean; escaped?: boolean; intercepted?: boolean; destroyed: boolean }[]) {
  let escaped = 0, intercepted = 0, stillAvailable = 0;
  for (const t of targets) {
    if (t.escaped ?? t.arrived) escaped++;
    else if (t.intercepted ?? t.destroyed) intercepted++;
    else if (!t.destroyed) stillAvailable++;
  }
  return { escaped, intercepted, possible: intercepted + stillAvailable };
}

export class BattleScenario {
  private elapsed = 0;
  state: 'running' | 'complete' | 'failed' = 'running';
  progress = '';
  private lockFor = 0;
  private lastEvent = 0;
  private readonly qualified = new Set<string>();
  private trainingTarget?: AircraftEntity;
  private readonly singleTrainingTarget: boolean;
  private warnedAt: number | null = null;
  private initialCM: number | null = null;
  private usedDefense = false;
  private datalinkLaunch: { missile: number; targetId: number; sampleTime: number } | null = null;
  private awarenessTarget: number | null = null;
  private carrierAirborne = false;
  readonly airMission: AirMission | null;
  /** multiplayer co-op: the room's humans fly it together (it fails when every one of them is lost) */
  coop = false;
  /** multiplayer: another machine (the host) runs it; this one shows what it reports */
  remote = false;
  constructor(readonly id: ScenarioId = 'free', readonly seed = 1) {
    this.airMission = isAirMissionId(id) ? new AirMission(id, seed) : null;
    const def = scenarioDefinition(id);
    this.singleTrainingTarget = def.training && def.count === 1;
  }
  get definition(): ScenarioDefinition { return scenarioDefinition(this.id); }
  /** Multiplayer: the host's report of the mission. */
  applyRemote(state: BattleScenario['state'], progress: string, air: AirMissionSnapshot | null): void {
    this.remote = true; this.state = state; this.progress = progress;
    if (this.airMission && air) this.airMission.applyRemote(air);
  }
  step(dt: number, world: Battlespace, player: AircraftEntity | undefined): void {
    if (!player || this.state !== 'running' || this.id === 'free' || this.remote) return;
    this.elapsed += dt;
    const humans = this.coop ? world.humans() : null;
    if (this.airMission) { this.airMission.step(dt, world, player, humans); this.state = this.airMission.state; this.progress = this.airMission.progress; return; }
    if (humans ? !humans.some((h) => h.alive) : !player.alive) { this.state = 'failed'; this.progress = humans ? 'ALL PLAYERS LOST' : 'AIRCRAFT LOST'; return; }
    if (this.id === 'airfield-strike') {
      const down = AIRFIELD_STRIKE_KEYS.filter((key) => world.ground.structures.ruins.keys.has(key)).length;
      this.progress = `NORTHFIELD FACILITIES ${down} / ${AIRFIELD_STRIKE_KEYS.length}`;
      if (down === AIRFIELD_STRIKE_KEYS.length) this.state = 'complete';
      return;
    }
    if (this.id === 'ground-training' || this.id === 'ground-strike') {
      const targets = world.ground.targets.filter((target) => target.team !== player.team);
      const destroyed = targets.filter((target) => target.destroyed).length;
      if (!targets.length) { this.progress = 'NO GROUND OBJECTIVES'; return; }
      this.progress = `GROUND TARGETS ${destroyed} / ${targets.length}`;
      if (destroyed === targets.length) {
        if (this.id === 'ground-training') { this.state = 'complete'; this.progress = 'RANGE COMPLETE'; }
        else if (RUNWAY.contains(player.curr.pos.x, player.curr.pos.y) && player.ac.wow >= 2 && player.curr.vel.length() < 1) {
          this.state = 'complete'; this.progress = 'STRIKE COMPLETE · RECOVERED AT BASE';
        } else this.progress = 'TARGETS DESTROYED · RETURN TO BASE AND STOP';
      }
      return;
    }
    if (this.id === 'sead' || this.id === 'iads-sead') {
      const limit = this.id === 'iads-sead' ? 500 : 400;
      const elapsed = this.coop ? this.elapsed : world.time;
      const radars = world.ground.targets.filter((t) => t.team !== player.team && isRadar(t)), down = radars.filter((t) => t.destroyed).length;
      this.progress = `${this.id === 'iads-sead' ? 'IADS' : 'SAM'} RADARS ${down} / ${radars.length} · ${Math.max(0, limit - elapsed).toFixed(0)} s`;
      if (radars.length && down === radars.length) { this.state = 'complete'; this.progress = 'CORRIDOR OPEN · IADS SUPPRESSED'; }
      else if (elapsed > limit) { this.state = 'failed'; this.progress = 'TIME UP · THE CORRIDOR IS STILL DEFENDED'; }
      return;
    }
    if (this.id === 'naval-strike') {
      const ships = world.ground.targets.filter((t) => t.team !== player.team && isShip(t));
      const sunk = ships.filter((t) => t.destroyed).length;
      this.progress = `HOSTILE WARSHIPS ${sunk} / ${ships.length} SUNK`;
      if (ships.length && sunk === ships.length) { this.state = 'complete'; this.progress = 'ENEMY SURFACE GROUP SUNK'; }
      return;
    }
    if (this.id === 'awacs-bvr') {
      const friendlyAwacs = world.awacs.filter((a) => a.team === player.team);
      const hostileAwacs = world.awacs.filter((a) => a.team !== player.team);
      const hostileFighters = world.aircraft.filter((e) => e.team !== player.team && e.alive).length;
      const enemyAwacsAlive = hostileAwacs.filter((a) => a.alive).length;
      if (friendlyAwacs.length && !friendlyAwacs.some((a) => a.alive)) {
        this.state = 'failed'; this.progress = 'FRIENDLY AWACS LOST'; return;
      }
      this.progress = `HOSTILE AWACS ${enemyAwacsAlive} · ESCORTS ${hostileFighters}`;
      if (enemyAwacsAlive === 0 && hostileFighters === 0) {
        this.state = 'complete'; this.progress = 'HOSTILE AWACS & ESCORTS DEFEATED';
      }
      return;
    }
    if (this.id === 'convoy-strike') {
      const convoy = world.ground.targets.filter((t) => t.team !== player.team && t.name.startsWith('Convoy'));
      const { intercepted, escaped, possible } = routeOutcomes(convoy);
      this.progress = `CONVOY DESTROYED ${intercepted} / 3 · ${escaped} THROUGH`;
      if (intercepted >= 3) { this.state = 'complete'; this.progress = 'CONVOY STOPPED'; }
      else if (possible < 3) { this.state = 'failed'; this.progress = escaped ? 'THE CONVOY GOT THROUGH' : 'TOO FEW CONVOY VEHICLES'; }
      return;
    }
    if (this.id === 'cas') {
      const enemy = world.ground.targets.filter((t) => t.team !== player.team);
      const armour = enemy.filter((t) => t.kind === 'tank' || t.kind === 'ifv' || t.kind === 'apc'), guns = enemy.filter((t) => t.kind === 'spg' || t.kind === 'mlrs');
      const column = routeOutcomes(armour), battery = routeOutcomes(guns);
      const friends = world.ground.targets.filter((t) => t.team === player.team), lost = friends.filter((t) => t.destroyed).length;
      this.progress = `ARMOUR ${column.intercepted} / 8 · GUNS ${battery.intercepted} / 4 · ${column.escaped} THROUGH${friends.length ? ` · FRIENDLY LOSSES ${lost} / ${friends.length}` : ''}`;
      if (friends.length && lost === friends.length) { this.state = 'failed'; this.progress = 'THE FRIENDLY LINE HAS BEEN DESTROYED'; }
      else if (column.intercepted >= 8 && battery.intercepted >= 4) { this.state = 'complete'; this.progress = 'BREAKTHROUGH STOPPED · BATTERY SILENCED'; }
      else if (column.possible < 8) { this.state = 'failed'; this.progress = column.escaped ? 'THE COLUMN BROKE THROUGH' : 'TOO FEW COLUMN VEHICLES'; }
      else if (battery.possible < 4) { this.state = 'failed'; this.progress = 'TOO FEW BATTERY OBJECTIVES'; }
      return;
    }
    if (this.id === 'carrier-ops') {
      const c = world.carrier;
      if (!c) { this.progress = 'NO CARRIER'; return; }
      const onDeck = c.onDeck(player.curr.pos.x, player.curr.pos.y) && player.ac.wow >= 2;
      if (!onDeck) this.carrierAirborne ||= player.ac.wow === 0 && player.ac.obs.agl > 30;
      const [sn, se] = c.velocity, v = player.curr.quat.rotate(player.curr.vel);
      const relative = Math.hypot(v.x - sn, v.y - se);
      this.progress = !this.carrierAirborne ? 'TAKE OFF FROM THE SKI-JUMP' : onDeck ? `ON DECK · ${relative.toFixed(1)} M/S` : 'AIRBORNE · RETURN AND LAND ON THE DECK';
      if (this.carrierAirborne && onDeck && relative < 1) { this.state = 'complete'; this.progress = 'CARRIER QUALIFIED · LANDED ON DECK'; }
      return;
    }
    if (this.id === 'refuel-training') {
      const taken = world.tankers.reduce((sum, t) => sum + (t.links.get(player.id)?.total ?? 0), 0);
      this.progress = `FUEL RECEIVED ${Math.floor(taken)} / 1500 kg`;
      if (taken >= 1500) { this.state = 'complete'; this.progress = 'REFUELLING COMPLETE'; }
      return;
    }
    if (this.singleTrainingTarget) this.trainingTarget ??= world.aircraft.find((e) => e.team !== player.team);
    const targetLost = this.trainingTarget && (!this.trainingTarget.alive || !world.aircraft.includes(this.trainingTarget));
    if (targetLost && !['gun-training', 'hmd-training', 'missile-training'].includes(this.id)) { this.failTraining(); return; }
    if (this.id === 'radar-training') {
      const support = player.sensors.lock ? player.sensors.guidanceSupport(player.sensors.lock.id) : null;
      this.lockFor = this.trainingTarget?.alive && player.sensors.lock?.id === this.trainingTarget.id && support?.kind === 'stt' && support.quality > 0 ? this.lockFor + dt : 0;
      this.progress = `STT ${Math.min(3, this.lockFor).toFixed(1)} / 3 s`;
      if (this.lockFor >= 3) this.state = 'complete';
    }
    if (this.id === 'awareness-training') {
      const selected = player.sensors.selectedId;
      if (this.awarenessTarget === null && selected === this.trainingTarget?.id && (player.sensors.selected || player.sensors.selectedDatalink) && player.sensors.identity(selected).affiliation === 'unknown') this.awarenessTarget = selected;
      const identified = this.awarenessTarget !== null && player.sensors.identity(this.awarenessTarget).affiliation !== 'unknown';
      const received = player.sensors.rwr.some((r) => r.state === 'fresh');
      this.progress = this.awarenessTarget === null ? 'SELECT AN UNKNOWN CONTACT' : !identified ? `TN${this.awarenessTarget} UNKNOWN · KEEP OBSERVING` : !received ? 'IDENTIFIED · WAIT FOR A FRESH RWR CONTACT' : 'CONTACT IDENTIFIED · EMITTER RECEIVED';
      if (identified && received) this.state = 'complete';
    }
    if (this.id === 'datalink-training') this.progress = this.datalinkLaunch ? 'LAUNCHED · WAIT FOR A NEW DONOR OBSERVATION' : 'RADAR SILENT · SELECT DL CONTACT · LAUNCH IN DATALINK MODE';
    if (this.id === 'launch-modes-training') this.progress = 'SELECT AN AVAILABLE ALTERNATIVE MODE · PREPARE · LAUNCH';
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
      if (this.state === 'running' && event.kind === 'kill' && event.target === this.trainingTarget?.id) { this.failTraining(true); return; }
      if (event.source !== player.id) continue;
      if (event.kind === 'launch' && (this.id === 'datalink-training' || this.id === 'launch-modes-training')) {
        const shot = world.shots.find((s) => s.missile === event.missile && s.owner === player.id && s.controlledLaunch);
        const controlled = event.controlledLaunch && shot && shot.mode === event.launchMode;
        if (controlled && this.id === 'launch-modes-training' && shot.mode !== 'normal') { this.state = 'complete'; this.progress = `${shot.mode.toUpperCase()} RELEASE CONFIRMED`; }
        if (controlled && this.id === 'datalink-training' && shot.mode === 'datalink' && !player.sensors.radarOn && shot.designatedId !== null && event.missile !== undefined) {
          const support = player.sensors.guidanceSupport(shot.designatedId, true);
          if (support?.kind === 'datalink') this.datalinkLaunch = { missile: event.missile, targetId: shot.designatedId, sampleTime: player.sensors.time - support.age };
        }
      }
      // keyed by the round itself: a second missile of the same type fired straight ahead does not inherit the first's
      if (event.kind === 'launch' && (this.id === 'hmd-training' ? event.seekerType === 'ir' && (event.offAxis ?? 0) >= 25
        : this.id === 'missile-training' && (event.seekerType === 'sarh' || event.seekerType === 'arh'))) this.qualified.add(qualifyKey(event));
      if (event.kind === 'launch' && this.id === 'hmd-training') {
        const off = Math.round(event.offAxis ?? 0);
        this.progress = off >= 25 ? `LAUNCHED ${off}° OFF THE NOSE — WAIT FOR THE HIT` : `LAUNCHED ${off}° OFF THE NOSE — NEEDS 25°+, TRY AGAIN WITHOUT TURNING TOWARD IT`;
      }
      if (event.kind !== 'hit') continue;
      const valid = this.id === 'gun-training' ? event.weaponKind === 'gun' : ['hmd-training', 'missile-training'].includes(this.id) && this.qualified.has(qualifyKey(event));
      if (valid && event.target === this.trainingTarget?.id) { this.state = 'complete'; this.progress = 'TARGET HIT'; return; }
    }
    if (targetLost && this.state === 'running') { this.failTraining(); return; }
    if (this.id === 'datalink-training' && this.datalinkLaunch) {
      const launch = this.datalinkLaunch, m = world.missiles.find((m) => m.id === launch.missile);
      const support = player.sensors.guidanceSupport(launch.targetId, true);
      if (m?.guidance === 'midcourse' && support?.kind === 'datalink' && player.sensors.time - support.age > launch.sampleTime + 0.001) {
        this.state = 'complete'; this.progress = 'DATALINK LAUNCH · COOPERATIVE UPDATE RECEIVED';
      } else if (!m) { this.datalinkLaunch = null; this.progress = 'ROUND ENDED BEFORE A COOPERATIVE UPDATE · TRY AGAIN'; }
    }
    if (['dogfight', 'intercept', 'custom', 'wingman-combat'].includes(this.id) && !world.aircraft.some((e) => e.team !== player.team && e.alive)) { this.state = 'complete'; this.progress = 'ENCOUNTER WON'; }
  }
  private failTraining(destroyed = false): void {
    this.state = 'failed';
    this.progress = this.trainingTarget?.ac.crashed ? 'TRAINING TARGET CRASHED'
      : destroyed || this.trainingTarget?.ac.damage.destroyed ? 'TRAINING TARGET DESTROYED BEFORE OBJECTIVE MET' : 'TRAINING TARGET LOST BEFORE OBJECTIVE MET';
  }
  snapshot() { return { id: this.id, seed: this.seed, state: this.state, progress: this.progress, airMission: this.airMission?.snapshot() ?? null }; }
}
