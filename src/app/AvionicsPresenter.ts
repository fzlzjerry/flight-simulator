/**
 * Headless avionics view-model builders for HUD, FCR/SA tactical displays, RWR, ground attack,
 * aerial refuelling, and mission cues. Decoupled from App.ts and WebGL for direct unit testing.
 */
import type { Battlespace, AircraftEntity } from '../sim/combat/Battlespace';
import { isRadar } from '../sim/combat/GroundCombat';
import { radarHorizon } from '../sim/combat/Sensors';
import { COMBAT, missileProfile } from '../sim/combat/tuning';
import type { BombData } from '../sim/data/weaponSchema';
import { Vec3 } from '../sim/math/vec3';
import { DEG, clamp } from '../sim/units';
import { RUNWAY } from '../world/runway';
import { withKeys } from '../input/bindings';
import type { CombatPicture, GroundPicture, RefuelPicture } from '../ui/Hud';
import { resolveAvionicsStyle, type HtsEmitter, type RwrPicture, type TacTrack, type TacticalPicture } from '../ui/TacticalDisplays';
import type { CombatController } from './CombatController';

/** Combat events reported on the HUD's notice line. */
const SHOWN_EVENTS = new Set(['hit', 'critical', 'severe', 'kill', 'collision']);

/** Status line for the currently selected air-to-ground weapon and guidance mode. */
export function guidanceStatus(
  battle: Battlespace,
  player: AircraftEntity,
  data: BombData | null,
  combat: CombatController,
): string {
  const g = data?.guidance;
  if (!data || !g) return `UNGUIDED · ${combat.bombMode.toUpperCase()}`;
  const ground = battle.ground;
  const target = ground.targets.find((t) => t.id === combat.groundTargetId && !t.destroyed) ?? null;
  const km = target ? Vec3.sub(target.pos, player.curr.pos).length() / 1000 : 0;
  // A glide store's reach grows with release height and speed; a missile's is its motor's.
  const reach = data.motor ? g.range_m : g.range_m * clamp(player.ac.obs.alt / 9000, 0.35, 1.25) * clamp(player.ac.obs.V / 250, 0.6, 1.4);
  const range = target ? ` · ${km.toFixed(1)} km${km * 1000 <= reach ? ' · IN RANGE' : ' · OUT OF RANGE'}` : '';
  switch (g.type) {
    case 'gps': {
      if (!target) return 'GPS · SELECT TARGET';
      const gnssJammed = battle.gnssJammedAt(target.pos) || battle.gnssJammedAt(player.curr.pos);
      return `${gnssJammed ? 'GPS (GNSS JAM · INS)' : 'GPS'}${range}`;
    }
    case 'laser': {
      const fitted = combat.hasTargetingPod(player);
      if (!target) return fitted ? 'LASER · SELECT TARGET' : 'LASER · NO POD (BUDDY LASE AVAIL)';
      if (combat.laserOn) return `LASER ON${range}`;
      if (combat.buddyLaseActive) return `BUDDY LASE (${combat.buddyLaseDonor})${range}`;
      if (!fitted) return `LASER · NO TARGETING POD${range}`;
      if (combat.tgpMasked) return `TGP MASKED${range}`;
      return `${combat.canDesignate(player, target.pos) ? 'TGP TRACK' : 'TGP NO TRACK'}${range}`;
    }
    case 'arm': {
      const mode = combat.harmMode.toUpperCase();
      if (combat.harmMode === 'sp') {
        const sp = combat.rwrSamTarget(battle, player);
        return sp ? `ARM SP · RWR LOCK ${sp.name}` : 'ARM SP · NO RWR SAM THREAT';
      }
      if (!target || !isRadar(target)) return `ARM ${mode} · SELECT A RADAR`;
      const emitting = ground.emitting(target);
      return `ARM ${mode} · ${emitting ? 'RADAR EMITTING' : combat.harmMode === 'too' ? 'SILENT (INHIBITED)' : 'SILENT (INS PB)'}${range}`;
    }
    case 'tv':
      return target ? `TV${range}` : 'TV · SELECT TARGET';
    case 'tri-mode': {
      if (!target) return 'TRI-MODE · SELECT TARGET';
      const laser = combat.laserOn ? ' · LASER' : combat.buddyLaseActive ? ' · BUDDY' : '';
      return `MMW/IIR${laser}${range}`;
    }
    case 'cruise':
      return target ? `CRUISE${range}` : 'CRUISE · SELECT TARGET';
    case 'antiship':
      return target ? `ANTI-SHIP${range}` : 'ANTI-SHIP · SELECT TARGET';
  }
}

export interface GroundPictureOptions {
  menuVisible: boolean;
  photoActive: boolean;
  replayActive: boolean;
  appTime?: number;
}

export function buildGroundPicture(
  battle: Battlespace,
  player: AircraftEntity,
  rigPos: Vec3,
  combat: CombatController,
  opts: GroundPictureOptions,
): GroundPicture {
  const all = player.ac.stores.stations.filter((station) => station.bomb);
  const activeType = combat.refreshGroundPreview(battle, player);
  const bombs = activeType ? all.filter((s) => s.bomb?.id === activeType) : [];
  const direction = (position: Vec3) => Vec3.sub(position, rigPos).normalize();
  const targets = battle.ground.targets.map((target) => ({
    id: target.id,
    name: target.name,
    affiliation: target.team === player.team ? ('friendly' as const) : undefined,
    direction: direction(target.pos),
    range: Vec3.sub(target.pos, player.curr.pos).length(),
    destroyed: target.destroyed,
    health: target.health / target.maxHealth,
    selected: target.id === combat.groundTargetId,
  }));
  const home = new Vec3(
    RUNWAY.north0 + RUNWAY.length * 0.5 * Math.cos(RUNWAY.heading),
    RUNWAY.east0 + RUNWAY.length * 0.5 * Math.sin(RUNWAY.heading),
    -RUNWAY.elevation,
  );
  const offset = Vec3.sub(home, player.curr.pos);
  const briefed =
    combat.groundMode && !opts.menuVisible && !opts.photoActive && !opts.replayActive && player.alive
      ? battle.ground.targets.find((t) => t.id === combat.groundTargetId)
      : undefined;
  combat.observedGround = briefed
    ? [{ id: `g:${briefed.id}`, kind: 'ground', label: briefed.name, team: briefed.team, pos: briefed.pos.toArray(), alive: !briefed.destroyed }]
    : [];
  return {
    active: combat.groundMode,
    bombCount: bombs.reduce((n, s) => n + Math.max(1, s.count), 0),
    bombName: bombs[0]?.bomb?.name ?? 'NO BOMBS',
    weaponStatus: guidanceStatus(battle, player, bombs[0]?.bomb ?? null, combat),
    bombMode: combat.bombMode,
    harmMode: combat.harmMode,
    targets,
    selected: targets.find((target) => target.selected) ?? null,
    impact: combat.groundMode && combat.groundPreview ? { direction: direction(combat.groundPreview.pos), time_s: combat.groundPreview.time_s } : null,
    ccrp:
      combat.groundMode && combat.ccrpCue
        ? {
            targetDir: direction(combat.ccrpCue.targetPos),
            ttr_s: combat.ccrpCue.ttr_s,
            tof_s: combat.ccrpCue.tof_s,
            azError_rad: combat.ccrpCue.azError_rad,
            inAutoWindow: combat.ccrpCue.inAutoWindow,
            armed: (opts.appTime ?? -Infinity) <= combat.ccrpArmedUntil,
            loftCue_deg: combat.ccrpCue.loftCue_deg,
          }
        : null,
    lar:
      combat.groundMode && combat.larCue
        ? { rMin_m: combat.larCue.rMin_m, rMax_m: combat.larCue.rMax_m, range_m: combat.larCue.range_m, inLar: combat.larCue.inLar }
        : null,
    gunImpact: combat.groundMode && combat.gunGroundImpact ? { direction: direction(combat.gunGroundImpact.pos), time_s: combat.gunGroundImpact.time_s } : null,
    kills: battle.ground.killsFor(player.id),
    incomingFire: battle.ground.incomingFire(player),
    home: { direction: direction(home), range: Math.hypot(offset.x, offset.y), bearing: ((Math.atan2(offset.y, offset.x) / DEG) + 360) % 360 },
    service: player.service.snapshot(),
  };
}

/** Nearest friendly tanker within 30 km and the player's aerial refuelling state. */
export function buildRefuelPicture(battle: Battlespace, player: AircraftEntity): RefuelPicture | null {
  const fit = player.ac.data.avionics?.refuelling;
  if (!fit || fit.type === 'none' || !player.alive) return null;
  const tanker = battle.tankers
    .filter((t) => t.team === player.team && t.alive)
    .sort((a, b) => Vec3.sub(a.pos, player.curr.pos).length() - Vec3.sub(b.pos, player.curr.pos).length())[0];
  const range = tanker ? Vec3.sub(tanker.pos, player.curr.pos).length() : Infinity;
  if (!tanker || range > 30000) return null;
  const link = tanker.links.get(player.id);
  const direction = Vec3.sub(tanker.pos, player.curr.pos).normalize();
  const point = !link ? (fit.type === 'boom' ? 'BOOM' : 'DROGUE') : link.point === 'boom' ? 'BOOM' : link.point === 'left' ? 'DROGUE L' : 'DROGUE R';
  if (!link) return { direction, range, point, status: 'JOIN BEHIND THE TANKER', contact: false, director: '' };
  const near = Math.hypot(link.forward, link.right, link.up) < 60;
  const status =
    link.state === 'contact'
      ? `CONTACT · ${Math.round(link.rate * 60)} kg/min · +${Math.round(link.received)} kg`
      : link.state === 'full'
        ? `FUEL FULL · +${Math.round(link.total)} kg · DISCONNECT`
        : link.state === 'disconnect'
          ? link.reason
          : near
            ? link.reason ||
              (link.point === 'boom'
                ? link.stableFor > 0
                  ? 'STABILISED · STAND BY FOR CONTACT'
                  : 'PRE-CONTACT'
                : 'PRE-CONTACT · FLY THE PROBE INTO THE BASKET')
            : 'CLOSE TO PRE-CONTACT';
  const cue = (v: number, plus: string, minus: string) => (Math.abs(v) < 0.3 ? '' : `${v > 0 ? plus : minus} ${Math.abs(v).toFixed(1)}`);
  const moves = [cue(link.up, 'UP', 'DOWN'), cue(link.forward, 'FWD', 'AFT'), cue(link.right, 'RIGHT', 'LEFT')].filter(Boolean);
  const director = near && link.state !== 'full' ? `${moves.length ? `${moves.join(' · ')} m` : 'ON POSITION'} · CLOSURE ${link.closure.toFixed(1)} m/s` : '';
  return { direction, range, point, status, contact: link.state === 'contact', busy: link.state === 'busy', director };
}

export function buildMissionCue(battle: Battlespace, player: AircraftEntity): { name: string; range: number; bearing: number } | null {
  const marker = battle.scenario.airMission?.snapshot().markers[0];
  if (!marker || battle.scenario.state !== 'running') return null;
  const north = marker.position[0] - player.curr.pos.x;
  const east = marker.position[1] - player.curr.pos.y;
  return { name: marker.label, range: Math.hypot(north, east), bearing: (Math.atan2(east, north) / DEG + 360) % 360 };
}

export function buildCombatPicture(battle: Battlespace, player: AircraftEntity, combat?: CombatController): CombatPicture {
  const w = player.weapons;
  const weapon = w.station?.weapon;
  const solution = w.currentSolution;
  const event = battle.events.findLast(
    (e) => SHOWN_EVENTS.has(e.kind) && (e.source === player.id || e.target === player.id) && battle.time - e.time < COMBAT.events.display_s,
  );
  const inFlight = battle.missiles.filter((m) => m.owner === player).length;
  const profile = weapon ? missileProfile(weapon) : null;
  const hitTarget = battle.airTargets().find((e) => e.id === event?.target);
  const groundHitTarget = battle.ground.targets.find((target) => target.id === event?.target);
  const labels = { hit: 'HIT', critical: 'CRITICAL HIT', severe: 'SEVERE DAMAGE', kill: 'TARGET DESTROYED' } as const;
  const loalIr = w.launchMode === 'loal' && weapon?.seekerType === 'ir' && profile?.navigation !== 'none';
  const hmdLimit = loalIr
    ? Math.max(player.sensors.config.hmdLimit_deg, 150)
    : Math.min(player.sensors.config.hmdLimit_deg, profile?.gimbal_deg ?? player.sensors.config.hmdLimit_deg);
  const nose = player.curr.quat.rotate(new Vec3(1, 0, 0));
  const lookCos = clamp(nose.dot(player.sensors.lookDirection), -1, 1);

  const targetTrack = solution.target ? player.sensors.tracks.find((t) => t.targetId === solution.target!.id) : undefined;
  return {
    masterArm: combat?.masterArm ?? 'arm',
    masterMode: combat?.masterMode ?? (combat?.groundMode ? 'ag' : 'aa'),
    name: weapon?.id.toUpperCase() ?? 'NO MISSILES',
    count: w.count,
    guidance: weapon?.seekerType.toUpperCase() ?? '',
    status: w.pending ? 'OPENING BAY' : w.messageFor > 0 && /AWAY|CANCELLED|TIMEOUT/.test(w.message) ? w.message : solution.reason,
    ready: solution.ready && !w.pending && (combat?.masterArm ?? 'arm') === 'arm',
    target: solution.designatedId !== null && solution.designatedId !== undefined ? `TN${solution.designatedId}` : '',
    flight: inFlight
      ? battle.missiles
          .filter((m) => m.owner === player)
          .slice(-2)
          .map((m) => `${m.data.id.toUpperCase()} ${m.playerStatus().status}`)
          .join(' · ')
      : '',
    incoming: player.defense.threats.length,
    kills: player.kills,
    notice: event
      ? event.kind === 'collision'
        ? 'MID-AIR COLLISION'
        : event.target === player.id
          ? 'AIRCRAFT HIT'
          : hitTarget?.team === player.team || groundHitTarget?.team === player.team
            ? 'FRIENDLY FIRE'
            : event.ejected
              ? 'KILL · PILOT EJECTED'
              : labels[event.kind as keyof typeof labels]
      : '',
    seekerState: w.seekerState,
    seekerProgress: w.warmup < 1 ? w.warmup : w.lockProgress,
    seekerDir: w.seekerOn ? player.curr.quat.rotate(w.seekerDirection) : null,
    seekerFov: profile?.fov_deg ?? 5,
    range: solution.range,
    rMin: profile?.minRange_m ?? 500,
    rMax: solution.rMax,
    rNe: solution.rNe,
    closure: targetTrack?.closure,
    marginal: solution.marginal,
    flares: player.countermeasures.flares,
    chaff: player.countermeasures.chaff,
    cue: solution.cue ?? 'nose',
    offAxis: Math.acos(lookCos) / DEG,
    hmd: !player.sensors.hmdAvailable ? 'none' : player.sensors.hmdOn ? 'on' : 'off',
    hmdDir: player.sensors.hmdOn && player.sensors.hmdAvailable && player.sensors.viewAvailable ? player.sensors.lookDirection : null,
    hmdLimit,
    hmdWithinLimit: lookCos >= Math.cos(hmdLimit * DEG),
    gunRounds: player.ac.stores.gun?.rounds ?? null,
    gunFiring: player.gun.firing,
    gunLead: player.gun.leadValid ? player.gun.leadDirection : null,
    countermeasureMode: player.countermeasures.mode.toUpperCase(),
    countermeasureProgram: `${player.countermeasures.program.toUpperCase()}${player.countermeasures.periodic ? ' RUNNING' : ''}`,
    defense: `ECM ${player.defense.jammerAvailable ? (player.defense.cooling ? 'COOL' : player.defense.jammerActive ? `${player.defense.drfmActive ? 'DRFM ' : ''}${Math.round(player.defense.heat * 100)}%` : 'OFF') : 'N/A'} · TOW ${player.defense.towedState} ${player.defense.towedAvailable ? player.defense.towedRemaining : ''} · AUTO ${player.defense.automatic.toUpperCase()}`,
    warningSource: [...new Set(player.defense.threats.flatMap((t) => t.sources.map((s) => s.toUpperCase())))].join('/'),
    warnings: player.defense.threats,
    defenseAdvice: player.defense.advice,
    launchMode: w.launchMode.toUpperCase(),
    weaponWarning: solution.warning ?? '',
    primaryThreat: player.defense.primaryThreat,
    scenario:
      battle.scenario.id === 'free'
        ? null
        : {
            title: battle.scenario.definition.name,
            goal: withKeys(battle.scenario.definition.goal),
            state: battle.scenario.state,
            progress: battle.scenario.progress,
          },
  };
}

export interface TacticalPictureOptions {
  unifiedHud?: boolean;
  tgpCanvas?: CanvasImageSource | null;
}

/** Radar B-scope and SA situation display view model. */
export function buildTacticalPicture(
  battle: Battlespace,
  player: AircraftEntity,
  combat: CombatController,
  opts?: TacticalPictureOptions,
): TacticalPicture {
  const s = player.sensors;
  const me = player.curr;
  const o = player.ac.obs;
  const radarData = player.ac.data.sensors?.radar;
  const ownVel = me.quat.rotate(me.vel);
  const rel = new Vec3();
  const stab = { az: 0, el: 0 };

  const geometry = (pos: Vec3, vel: Vec3) => {
    Vec3.sub(pos, me.pos, rel);
    const range = Math.max(rel.length(), 1);
    s.stabilised(rel.clone().scale(1 / range), stab);
    const u = rel.clone().scale(1 / range);
    const sp = Math.hypot(vel.x, vel.y);
    const h = sp > 1 ? new Vec3(vel.x / sp, vel.y / sp, 0) : new Vec3(1, 0, 0);
    const uh = Math.hypot(u.x, u.y) > 1e-6 ? new Vec3(u.x, u.y, 0).normalize() : h;
    const aspect = Math.acos(Math.max(-1, Math.min(1, h.dot(uh))));
    const side: 'L' | 'R' = -uh.x * -h.y + -uh.y * h.x >= 0 ? 'R' : 'L';
    return {
      az: stab.az,
      el: stab.el,
      range,
      dn: rel.x,
      de: rel.y,
      alt: -pos.z,
      course: Math.atan2(vel.y, vel.x),
      speed: sp,
      aspect,
      side,
      closure: -Vec3.sub(vel, ownVel).dot(u),
    };
  };

  const missiles = battle.missiles
    .filter((m) => m.owner === player)
    .map((m) => {
      const status = m.playerStatus();
      const g = status.positionKnown ? geometry(m.pos, m.vel) : { az: NaN, range: NaN, dn: NaN, de: NaN };
      return {
        az: g.az,
        range: g.range,
        dn: g.dn,
        de: g.de,
        positionKnown: status.positionKnown,
        targetId: status.targetId,
        weapon: m.data.id.replace(/^aim/, '').toUpperCase(),
        state: status.status,
        tta: status.timeToActive ?? NaN,
        tti: status.timeToImpact ?? NaN,
      };
    });

  const tofFor = (id: number) => {
    const ms = missiles.filter((m) => m.targetId === id && Number.isFinite(m.tti)).sort((a, b) => a.tti - b.tti)[0];
    if (!ms) return undefined;
    return Number.isFinite(ms.tta) && ms.tta > 0 ? `A${Math.ceil(ms.tta)}` : `T${Math.ceil(ms.tti)}`;
  };

  const tracks: TacTrack[] = s.tracks
    .filter((t) => t.radar || t.irst)
    .map((t) => {
      const link = s.source === 'datalink' && s.selectedId === t.targetId ? s.selectedDatalink : null;
      const identity = link?.identity ?? t.identity;
      return {
        id: t.targetId,
        ...geometry(link ? s.datalinkPosition(link) : s.observationPosition(t), link?.velocity ?? t.velocity),
        radar: t.radar,
        irst: t.irst,
        datalink: !!link,
        das: t.das,
        lBand: t.lBand,
        nctr: t.nctr ?? (link?.nctr ? { progress: link.nctr.typeCode ? 1 : 0.5, category: link.nctr.category, typeCode: link.nctr.typeCode, modelName: null, engines: link.nctr.engines, confidence: link.quality, updatedAt: link.time } : undefined),
        donor: link?.donor.name,
        locked: s.lock === t.target || s.irstLockId === t.targetId,
        selected: s.selectedId === t.targetId,
        hostile: identity.affiliation === 'hostile',
        affiliation: identity.affiliation,
        quality: link?.quality ?? t.quality,
        coasting: link ? s.time - link.time > 1.5 : t.state === 'coasting',
        tof: tofFor(t.targetId),
      };
    });

  for (const d of s.datalink) {
    const age = s.time - d.time;
    tracks.push({
      id: d.targetId,
      ...geometry(s.datalinkPosition(d), d.velocity),
      radar: false,
      irst: false,
      datalink: true,
      locked: false,
      selected: s.source === 'datalink' && s.selectedId === d.targetId,
      hostile: d.identity.affiliation === 'hostile',
      affiliation: d.identity.affiliation,
      quality: d.quality,
      coasting: age > 1.5,
      nctr: d.nctr ? { progress: d.nctr.typeCode ? 1 : 0.5, category: d.nctr.category, typeCode: d.nctr.typeCode, modelName: null, engines: d.nctr.engines, confidence: d.quality, updatedAt: d.time } : undefined,
      donor: d.donor.name,
      tof: tofFor(d.targetId),
    });
  }

  const friends = s.teammates.map((t) => {
    const pos = t.position.clone().addScaled(t.velocity, s.time - t.time);
    const g = geometry(pos, t.velocity);
    return {
      id: t.entity.id,
      name: t.entity.name,
      az: g.az,
      range: g.range,
      dn: g.dn,
      de: g.de,
      alt: g.alt,
      course: g.course,
      speed: g.speed,
      datalink: true,
    };
  });

  const threats = player.defense.threats.map((t) => ({
    az: s.stabilised(t.direction, { az: 0, el: 0 }).az,
    dn: t.direction.x * (Number.isFinite(t.range) ? t.range : 0),
    de: t.direction.y * (Number.isFinite(t.range) ? t.range : 0),
    range: t.range,
    source: t.source,
    kind: t.kind,
    stale: t.state === 'stale',
  }));

  const sol = player.weapons.currentSolution;
  const weapon = player.weapons.station?.weapon;
  const target = sol.target ? tracks.find((t) => t.id === sol.target!.id) : undefined;
  const dlz =
    weapon && sol.target && sol.rMax > 0
      ? { weapon: weapon.id, rMin: missileProfile(weapon).minRange_m, rNe: sol.rNe, rMax: sol.rMax, range: sol.range, closure: target?.closure ?? 0 }
      : null;

  let radar: TacticalPicture['radar'] = null;
  if (radarData) {
    const cfg = s.config.radar;
    const sub = { src: 'SRC', pd: 'RWS', tws: 'TWS', acm: s.acmWide ? 'HUD' : 'BORE', vertical: 'VERT', hmd: 'ACQ', vs: 'VS' }[s.mode];
    const mode = s.lock ? 'STT' : s.mode === 'acm' || s.mode === 'vertical' ? 'ACM' : s.mode === 'hmd' ? 'HMD' : 'CRM';
    const half = s.rangeScale / 2;
    const bounds = s.scanBounds;
    const cover = (a: number) => -me.pos.z + half * Math.tan(Math.max(-1.4, Math.min(1.4, a)));
    radar = {
      name: radarData.name,
      on: s.radarOn,
      lpi: !!radarData.lpi,
      radarType: s.radarType,
      nctrOn: s.nctrOn,
      nctrTier: s.nctrConfig?.tier ?? 'none',
      acmBox: s.acmBox,
      scanPattern: s.scanPattern,
      spotlightBox: s.spotlightBox,
      burnThrough_m: s.lastBurnThrough_m,
      jammed: s.jammedIds.size > 0,
      mode,
      submode: s.lock ? (s.mode === 'tws' ? 'TWS' : '') : sub,
      source: s.source,
      scale: s.rangeScale,
      az: radarData.az_deg * DEG,
      scanWidth: s.scanWidth,
      bars: s.effectiveBars,
      scanAz: s.scanAz,
      scanEl: s.scanEl,
      elevation: s.elevation,
      searchEl: bounds.elMax - bounds.elMin,
      cueAz: s.mode === 'acm' || s.mode === 'vertical' || s.mode === 'hmd' ? 0 : s.cueAz,
      follow: s.follow && (s.lock || s.selected) ? 'TGT' : !s.follow ? 'MAN' : '',
      scanLo: s.scanLo,
      scanHi: s.scanHi,
      coverTop: cover(bounds.elMax),
      coverBottom: Math.max(0, cover(bounds.elMin)),
      channels: new Set(battle.missiles.filter((m) => m.owner === player && m.supporting).map((m) => m.designatedId)).size,
      maxChannels: cfg.supportChannels,
      lockStatus: s.lockStatus,
    };
  }

  // F-16C AN/ASQ-213 HTS pod: passive triangulation of emitting hostile SAM radars up to 160 km
  let htsEmitters: HtsEmitter[] | undefined;
  if (player.ac.stores.hasHtsPod()) {
    htsEmitters = [];
    for (const site of battle.sams) {
      if (site.team === player.team || site.system.passiveIr) continue;
      for (const pt of site.parts) {
        const samRadar = pt.target;
        if ((!pt.search && !pt.track) || samRadar.destroyed || !battle.ground.emitting(samRadar)) continue;
        Vec3.sub(samRadar.pos, me.pos, rel);
        const range = rel.length();
        if (range > 160000 || !radarHorizon(me.pos, samRadar.pos)) continue;
        s.stabilised(rel.clone().scale(1 / Math.max(range, 1)), stab);
        const firing = battle.missiles.some((m) => m.owner === site && !m.dead);
        htsEmitters.push({
          id: samRadar.id,
          code: site.system.rwr || 'SA',
          az: stab.az,
          range,
          dn: rel.x,
          de: rel.y,
          level: firing ? 'launch' : site.channels.length > 0 ? 'track' : 'search',
          selected: samRadar.id === combat.groundTargetId,
        });
      }
    }
  }

  const agRadar = combat.groundMode ? s.sampleAgRadar(battle, combat.groundTargetId) : null;

  return {
    style: resolveAvionicsStyle(player.ac.data.id, !!opts?.unifiedHud),
    own: { heading: o.heading, alt: -me.pos.z, speed: o.V, mach: o.mach, pitch: o.pitch },
    radar,
    agRadar,
    htsEmitters,
    tracks,
    friends,
    missiles,
    threats,
    dlz,
    bearings: s.bearingContacts.map((c) => ({ ...c, ...s.stabilised(c.direction, { az: 0, el: 0 }), selected: c.targetId === s.selectedId })),
    datalink: { name: s.config.datalink?.name ?? null, members: s.teammates.length },
    ghosts: s.ghostTracks.map((gh) => {
      const g = geometry(gh.position, gh.velocity);
      return { az: g.az, el: g.el, range: g.range, dn: g.dn, de: g.de };
    }),
    groundObservation: combat.groundMode
      ? (() => {
          const t = battle.ground.targets.find((x) => x.id === combat.groundTargetId) ?? null;
          const st = battle.ground.selectedBomb(player, combat.groundWeapon ?? undefined);
          const fitted = combat.hasTargetingPod(player);
          const eoSight = !!t && !t.destroyed && combat.canDesignate(player, t.pos);
          const range_m = t ? Vec3.sub(t.pos, player.curr.pos).length() : undefined;
          const coords = t ? `N ${(t.pos.x / 1000).toFixed(2)}  E ${(t.pos.y / 1000).toFixed(2)} km` : undefined;
          return {
            label: t ? t.name : null,
            source: eoSight ? ('eo' as const) : ('briefing' as const),
            affiliation: !t ? undefined : t.team === player.team ? ('friendly' as const) : ('hostile' as const),
            status: guidanceStatus(battle, player, st?.bomb ?? null, combat),
            tgpCanvas: fitted ? (opts?.tgpCanvas ?? null) : null,
            polarity: fitted ? combat.tgpPolarity : undefined,
            zoom: fitted ? combat.tgpZoom : undefined,
            laserOn: combat.laserOn,
            buddyLase: combat.buddyLaseDonor,
            masked: combat.tgpMasked,
            range_m,
            coords,
            bombMode: combat.bombMode,
            harmMode: st?.bomb?.guidance?.type === 'arm' ? combat.harmMode : undefined,
            lar: combat.larCue
              ? { rMin_m: combat.larCue.rMin_m, rMax_m: combat.larCue.rMax_m, range_m: combat.larCue.range_m, inLar: combat.larCue.inLar }
              : null,
          };
        })()
      : undefined,
    landmarks: [
      {
        name: 'BASE',
        kind: 'base' as const,
        dn: RUNWAY.north0 + (RUNWAY.length / 2) * Math.cos(RUNWAY.heading) - me.pos.x,
        de: RUNWAY.east0 + (RUNWAY.length / 2) * Math.sin(RUNWAY.heading) - me.pos.y,
        destroyed: false,
        selected: false,
      },
      ...battle.ground.targets.map((t) => ({
        name: t.name,
        kind: 'ground' as const,
        dn: t.pos.x - me.pos.x,
        de: t.pos.y - me.pos.y,
        destroyed: t.destroyed,
        selected: t.id === combat.groundTargetId,
      })),
      ...(battle.scenario.airMission?.snapshot().markers ?? []).map((marker) => ({
        name: marker.label,
        kind: 'mission' as const,
        dn: marker.position[0] - me.pos.x,
        de: marker.position[1] - me.pos.y,
        radius: marker.radius_m,
        heading: marker.heading,
        boundary: marker.kind === 'border',
        destroyed: false,
        selected: false,
      })),
    ],
  };
}

/** RWR emitters and threat directions view model. */
export function buildRwrPicture(player: AircraftEntity, unifiedHud = false): RwrPicture | null {
  const rwr = player.ac.data.sensors?.rwr;
  if (!rwr) return null;
  const code = (id: string) => (/\d+/.exec(id)?.[0] ?? id.slice(0, 2)).toUpperCase();
  return {
    name: rwr.name ?? 'RWR',
    style: resolveAvionicsStyle(player.ac.data.id, unifiedHud),
    emitters: player.sensors.rwr.map((r) => ({
      id: r.from.id,
      az: r.az,
      code: 'system' in r.from ? r.from.system.rwr : !('ac' in r.from) ? 'AA' : r.level === 'jammer' && !r.from.ac.data.sensors?.radar ? 'J' : code(r.from.ac.data.id),
      category: 'parts' in r.from ? (r.from.system.rwr === 'EW' ? 'ew' : 'sam') : 'system' in r.from ? 'awacs' : 'air',
      level: r.level === 'illumination' ? 'launch' : r.level === 'track' ? 'track' : r.level === 'jammer' ? 'jammer' : 'search',
      isNew: r.age < 3,
      stale: r.state === 'memory',
      estRange_m: r.estRange_m,
    })),
    missiles: player.defense.threats
      .filter((t) => t.source !== 'visual')
      .map((t) => ({ id: t.id, az: t.az, kind: t.kind, stale: t.state === 'stale', estimatedTime: t.estimatedTime })),
    lwr: player.defense.laserWarning ? { az: player.defense.laserWarning.az, source: player.defense.laserWarning.source } : null,
    dircm: player.defense.dircmActive,
  };
}
