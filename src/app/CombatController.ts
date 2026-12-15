/**
 * Player combat controller: manages A/A vs A/G mode, ground target selection, internal bay release queues,
 * targeting-pod laser designation, jettison confirmation, and per-frame combat input routing.
 */
import type { Battlespace, AircraftEntity } from '../sim/combat/Battlespace';
import type { ReplayEntity } from '../sim/combat/BattleRecorder';
import { GroundTarget, isRadar, type CcrpSolution, type GroundImpactPrediction, type GuidedLarSolution, type HarmMode } from '../sim/combat/GroundCombat';
import { lineOfSight } from '../sim/combat/Sensors';
import { opticalTransmission } from '../sim/CloudVisibility';
import { Vec3 } from '../sim/math/vec3';
import { DEG } from '../sim/units';
import type { InputManager } from '../input/InputManager';
import { actionKey } from '../input/bindings';
import type { AimState } from '../control/AimState';
import { pilotLook } from '../control/LookCue';
import type { CameraRig } from '../render/camera/CameraRig';
import type { Padlock } from '../render/camera/Padlock';
import type { MissileCamera } from '../render/camera/MissileCamera';
import { isTgpMasked, type TgpPolarity, type TgpZoom } from '../render/camera/TgpRenderer';
import type { Simulation } from '../sim/Simulation';

export type MasterArm = 'arm' | 'safe';
export type MasterMode = 'nav' | 'aa' | 'ag' | 'df';
export type BombDeliveryMode = 'ccip' | 'ccrp';
export type { HarmMode, TgpPolarity, TgpZoom };

export interface PendingGroundRelease {
  stationId: string;
  type: string | undefined;
  targetId: number | null;
  until: number;
}

export interface GroundImpactPreview {
  pos: Vec3;
  time_s: number;
  steps: number;
}

export interface CombatInputContext {
  battle: Battlespace;
  player: AircraftEntity;
  sim: Simulation;
  rig: CameraRig;
  input: InputManager;
  aim: AimState;
  mouseAim: boolean;
  padlock: Padlock;
  missileCamera: MissileCamera;
  menuVisible: boolean;
  panelOpen: boolean;
  combatPanelFrame: boolean;
  gloc: boolean;
  appTime: number;
  notify: (message: string, seconds?: number) => void;
  onParkingBrake: () => void;
}

export class CombatController {
  masterArm: MasterArm = 'arm';
  masterMode: MasterMode = 'aa';
  groundMode = false;
  groundTargetId: number | null = null;
  /** Air-to-ground store type selected in A/G mode (Z cycles). */
  groundWeapon: string | null = null;
  bombMode: BombDeliveryMode = 'ccip';
  harmMode: HarmMode = 'too';
  tgpPolarity: TgpPolarity = 'whot';
  tgpZoom: TgpZoom = 'wide';
  tgpManualLaser = false;
  tgpMasked = false;
  buddyLaseActive = false;
  buddyLaseDonor: string | null = null;
  private buddyLaseId: number | null = null;
  ccrpArmedUntil = -Infinity;
  pendingGround: PendingGroundRelease | null = null;
  laserOn = false;
  /** Bay opened for a ground release closes again shortly after release (battle time). */
  bayClose: { bay: string; at: number } | null = null;
  groundPreviewAt = -Infinity;
  groundPreviewVersion = -1;
  groundPreview: GroundImpactPreview | null = null;
  ccrpCue: CcrpSolution | null = null;
  larCue: GuidedLarSolution | null = null;
  gunGroundImpact: GroundImpactPrediction | null = null;
  jettisonConfirmUntil = 0;
  observedGround: ReplayEntity[] = [];

  reset(): void {
    this.masterArm = 'arm';
    this.masterMode = this.groundMode ? 'ag' : 'aa';
    this.groundTargetId = null;
    this.groundPreview = null;
    this.ccrpCue = null;
    this.larCue = null;
    this.gunGroundImpact = null;
    this.groundPreviewAt = -Infinity;
    this.groundPreviewVersion = -1;
    this.groundWeapon = null;
    this.bombMode = 'ccip';
    this.harmMode = 'too';
    this.tgpPolarity = 'whot';
    this.tgpZoom = 'wide';
    this.tgpManualLaser = false;
    this.tgpMasked = false;
    this.buddyLaseActive = false;
    this.buddyLaseDonor = null;
    this.buddyLaseId = null;
    this.ccrpArmedUntil = -Infinity;
    this.pendingGround = null;
    this.bayClose = null;
    this.laserOn = false;
    this.jettisonConfirmUntil = 0;
    this.observedGround = [];
  }

  stopActions(player: AircraftEntity | null): void {
    this.observedGround = [];
    this.pendingGround = null;
    this.ccrpArmedUntil = -Infinity;
    this.jettisonConfirmUntil = 0;
    if (!player) return;
    player.gun.stop();
    player.weapons.cancel('');
    player.countermeasures.stop();
  }

  toggleMasterArm(player: AircraftEntity | null, notify: (message: string, seconds?: number) => void): MasterArm {
    this.masterArm = this.masterArm === 'arm' ? 'safe' : 'arm';
    if (this.masterArm === 'safe') this.stopActions(player);
    notify(this.masterArm === 'arm' ? 'MASTER ARM · ARMED' : 'MASTER ARM · SAFE');
    return this.masterArm;
  }

  toggleDogfightMode(player: AircraftEntity | null, notify: (message: string, seconds?: number) => void): MasterMode {
    if (this.masterMode === 'df') {
      this.masterMode = 'aa';
      if (player && (player.sensors.mode === 'acm' || player.sensors.mode === 'vertical')) player.sensors.toggleAcm();
      notify('AIR-TO-AIR MODE');
      return this.masterMode;
    }
    this.groundMode = false;
    this.masterMode = 'df';
    this.pendingGround = null;
    this.ccrpArmedUntil = -Infinity;
    this.groundPreviewAt = -Infinity;
    if (player) {
      // Select best short-range IR missile if carried, engage ACM radar & HMD
      const irStation = player.ac.stores.stations.find((s) => s.weapon?.seekerType === 'ir');
      if (irStation?.weapon) player.weapons.select(irStation.weapon.id);
      if (player.sensors.mode !== 'acm' && player.sensors.mode !== 'vertical') player.sensors.toggleAcm();
      if (player.sensors.hmdAvailable) player.sensors.hmdOn = true;
    }
    notify('DOGFIGHT OVERRIDE · ACM + IR + GUN');
    return this.masterMode;
  }

  toggleBombMode(notify: (message: string, seconds?: number) => void): BombDeliveryMode {
    this.bombMode = this.bombMode === 'ccip' ? 'ccrp' : 'ccip';
    this.ccrpArmedUntil = -Infinity;
    this.groundPreviewAt = -Infinity;
    notify(`BOMB MODE · ${this.bombMode.toUpperCase()}`);
    return this.bombMode;
  }

  cycleHarmMode(notify: (message: string, seconds?: number) => void): HarmMode {
    const order: readonly HarmMode[] = ['too', 'pb', 'sp'];
    this.harmMode = order[(order.indexOf(this.harmMode) + 1) % order.length];
    const desc = this.harmMode === 'too' ? 'TARGET OF OPPORTUNITY' : this.harmMode === 'pb' ? 'PRE-BRIEFED' : 'SELF-PROTECT (RWR)';
    notify(`HARM ${this.harmMode.toUpperCase()} · ${desc}`);
    return this.harmMode;
  }

  toggleTgpPolarity(notify: (message: string, seconds?: number) => void): TgpPolarity {
    this.tgpPolarity = this.tgpPolarity === 'whot' ? 'bhot' : 'whot';
    notify(`TGP · ${this.tgpPolarity.toUpperCase()}`);
    return this.tgpPolarity;
  }

  cycleTgpZoom(notify: (message: string, seconds?: number) => void): TgpZoom {
    const order: readonly TgpZoom[] = ['wide', 'narrow', 'z4'];
    this.tgpZoom = order[(order.indexOf(this.tgpZoom) + 1) % order.length];
    const label = this.tgpZoom === 'wide' ? 'WIDE (1×)' : this.tgpZoom === 'narrow' ? 'NARROW (3×)' : 'ZOOM (8×)';
    notify(`TGP · ${label}`);
    return this.tgpZoom;
  }

  toggleTgpLaser(player: AircraftEntity | null, notify: (message: string, seconds?: number) => void): boolean {
    if (player && !this.hasTargetingPod(player)) {
      this.tgpManualLaser = false;
      notify('NO TARGETING POD FITTED');
      return false;
    }
    this.tgpManualLaser = !this.tgpManualLaser;
    notify(this.tgpManualLaser ? 'TGP LASER · ARMED ON' : 'TGP LASER · STANDBY');
    return this.tgpManualLaser;
  }

  hasTargetingPod(player: AircraftEntity): boolean {
    return player.ac.data.avionics?.targetingPod === 'internal' || player.ac.stores.hasExternalTgp();
  }

  toggleGroundMode(player: AircraftEntity | null, notify: (message: string, seconds?: number) => void): void {
    this.groundMode = !this.groundMode;
    this.masterMode = this.groundMode ? 'ag' : 'aa';
    this.pendingGround = null;
    this.ccrpArmedUntil = -Infinity;
    this.groundPreviewAt = -Infinity;
    this.stopActions(player);
    if (this.groundMode && player?.weapons.seekerOn) player.weapons.toggleSeeker();
    notify(this.groundMode ? `${actionKey('dropBomb')} BOMB · ${actionKey('targetNext')} GROUND TARGET` : 'AIR-TO-AIR MODE');
  }

  selectGroundTarget(battle: Battlespace, direction: number): void {
    const targets = battle.ground.targets.filter((target) => !target.destroyed);
    const current = targets.findIndex((target) => target.id === this.groundTargetId);
    const index = current < 0 ? (direction > 0 ? 0 : targets.length - 1) : (current + direction + targets.length) % targets.length;
    this.groundTargetId = targets[index]?.id ?? null;
  }

  /** Highest-priority currently emitting hostile SAM radar heard on own RWR (for HARM Self-Protect mode). */
  rwrSamTarget(battle: Battlespace, player: AircraftEntity): GroundTarget | null {
    const rank = { illumination: 3, track: 2, search: 1, jammer: 0 } as const;
    const threats = [...player.sensors.rwr]
      .filter((r) => r.state === 'fresh')
      .sort((a, b) => rank[b.level] - rank[a.level]);
    for (const threat of threats) {
      const src = threat.from;
      if ('system' in src && 'parts' in src) {
        const part =
          src.parts.find((pt) => pt.track && !pt.target.destroyed && pt.target.team !== player.team && battle.ground.emitting(pt.target))
          ?? src.parts.find((pt) => pt.search && !pt.target.destroyed && pt.target.team !== player.team && battle.ground.emitting(pt.target));
        if (part) return part.target;
      } else if (src instanceof GroundTarget) {
        if (!src.destroyed && src.team !== player.team && isRadar(src) && battle.ground.emitting(src)) return src;
      }
    }
    return null;
  }

  /** Whether the fitted targeting pod / internal EO sensor can designate this world point. */
  canDesignate(player: AircraftEntity, point: Vec3): boolean {
    if (!this.hasTargetingPod(player)) return false;
    const rel = Vec3.sub(point, player.curr.pos);
    const range = rel.length();
    if (range > 40000 || !lineOfSight(player.ac, player.curr.pos, point) || opticalTransmission(player.ac.world, player.curr.pos, point, 'laser') < 0.25) return false;
    return !isTgpMasked(player.curr.pos, player.curr.quat, point);
  }

  /** Release the selected air-to-ground store at the selected target (internal bays open first). */
  releaseGround(
    battle: Battlespace,
    player: AircraftEntity,
    appTime: number,
    notify: (message: string, seconds?: number) => void,
    stationId?: string,
    type = this.groundWeapon ?? undefined,
    targetId = this.groundTargetId,
  ): void {
    if (this.masterArm === 'safe') {
      notify('MASTER ARM SAFE');
      return;
    }
    const target = battle.ground.targets.find((t) => t.id === targetId) ?? null;
    const rwrTarget = this.rwrSamTarget(battle, player);
    const preStation = stationId
      ? (player.ac.stores.stations.find((s) => s.id === stationId) ?? null)
      : battle.ground.selectedBomb(player, type);
    const release = battle.ground.release(player, stationId, type, target, { harmMode: this.harmMode, rwrTarget });
    if (!release.ok && release.reason === 'BAY NOT OPEN') {
      const st = preStation;
      if (st?.bay) {
        player.ac.stores.setBay(st.bay, true);
        this.pendingGround = { stationId: st.id, type, targetId, until: appTime + 4 };
        notify('OPENING BAY');
        return;
      }
    }
    if (release.ok && preStation?.bay) {
      this.bayClose = { bay: preStation.bay, at: battle.time + 2.5 };
    }
    notify(release.ok ? `${release.bomb!.data.name.toUpperCase()} AWAY` : release.reason);
    this.groundPreviewAt = -Infinity;
  }

  /**
   * Each frame: advance bay-open release queues, CCRP auto-release windows, door closure,
   * own targeting-pod laser designation, and friendly wingman Buddy Lasing handoff.
   */
  updateGroundAttack(
    battle: Battlespace,
    player: AircraftEntity,
    appTime: number,
    inhibited: boolean,
    notify: (message: string, seconds?: number) => void,
  ): void {
    if (this.pendingGround) {
      if (!this.groundMode || inhibited || this.masterArm === 'safe') {
        this.pendingGround = null;
      } else {
        const queued = this.pendingGround;
        const st =
          player.ac.stores.stations.find(
            (s) => s.id === queued.stationId && s.bomb && (queued.type === undefined || s.bomb.id === queued.type),
          ) ?? null;
        const bay = st?.bay ? player.ac.stores.bays.find((b) => b.id === st.bay) : null;
        if (bay && bay.open >= 0.99) {
          this.pendingGround = null;
          this.releaseGround(battle, player, appTime, notify, queued.stationId, queued.type, queued.targetId);
          this.bayClose = { bay: bay.id, at: battle.time + 2.5 };
        } else if (appTime > queued.until || !st || !bay) {
          this.pendingGround = null;
          notify('RELEASE CANCELLED');
        }
      }
    }
    if (this.bayClose && battle.time >= this.bayClose.at) {
      player.ac.stores.setBay(this.bayClose.bay, false);
      this.bayClose = null;
    }
    // CCRP automatic release when armed and aircraft reaches the computed release point
    if (appTime <= this.ccrpArmedUntil) {
      if (!this.groundMode || this.bombMode !== 'ccrp' || inhibited || this.masterArm === 'safe') {
        this.ccrpArmedUntil = -Infinity;
      } else {
        const target = battle.ground.targets.find((t) => t.id === this.groundTargetId && !t.destroyed) ?? null;
        const ccrp = target ? battle.ground.predictCcrp(player, target.pos, undefined, this.groundWeapon ?? undefined) : null;
        if (ccrp && ccrp.ttr_s <= 3.5) {
          const st = battle.ground.selectedBomb(player, this.groundWeapon ?? undefined);
          if (st?.bay) {
            const bay = player.ac.stores.bays.find((b) => b.id === st.bay);
            if (bay && bay.want < 1) player.ac.stores.setBay(st.bay, true);
          }
        }
        if (ccrp?.inAutoWindow) {
          this.ccrpArmedUntil = -Infinity;
          this.releaseGround(battle, player, appTime, notify);
        }
      }
    }
    const ground = battle.ground;
    const target = ground.targets.find((t) => t.id === this.groundTargetId);
    const liveTarget = target && !target.destroyed ? target : null;
    this.tgpMasked = !!(liveTarget && this.hasTargetingPod(player) && isTgpMasked(player.curr.pos, player.curr.quat, liveTarget.pos));
    const designating = !!liveTarget && this.canDesignate(player, liveTarget.pos);
    const fallingLaser = ground.bombs.some((b) => b.owner === player && (b.data.guidance?.type === 'laser' || b.data.guidance?.type === 'tri-mode'));
    this.laserOn = designating && (fallingLaser || this.tgpManualLaser);
    if (this.laserOn && liveTarget) ground.setDesignation(player, liveTarget.pos);
    else ground.clearDesignation(player.id);

    // Friendly wingman Buddy Lasing: when own jet has no TGP or is airframe-masked, a TGP-equipped wingman lases the target
    if (this.buddyLaseId !== null) {
      ground.clearDesignation(this.buddyLaseId);
      this.buddyLaseId = null;
    }
    this.buddyLaseActive = false;
    this.buddyLaseDonor = null;
    const activeBomb = ground.selectedBomb(player, this.groundWeapon ?? undefined)?.bomb;
    const wantsLaser = fallingLaser || this.tgpManualLaser || activeBomb?.guidance?.type === 'laser' || activeBomb?.guidance?.type === 'tri-mode';
    if (liveTarget && !this.laserOn && wantsLaser) {
      const donor = battle.aircraft.find(
        (other) => other !== player && other.alive && other.team === player.team && this.hasTargetingPod(other) && this.canDesignate(other, liveTarget.pos),
      );
      if (donor) {
        ground.setDesignation(donor, liveTarget.pos);
        this.buddyLaseActive = true;
        this.buddyLaseDonor = donor.name;
        this.buddyLaseId = donor.id;
      }
    }
  }

  /** Refresh cached CCIP / CCRP / LAR / A-G gun impact predictions when in A/G mode. */
  refreshGroundPreview(battle: Battlespace, player: AircraftEntity): string | undefined {
    const all = player.ac.stores.stations.filter((station) => station.bomb);
    if (this.groundWeapon && !all.some((s) => s.bomb?.id === this.groundWeapon)) this.groundWeapon = null;
    const activeStation = battle.ground.selectedBomb(player, this.groundWeapon ?? undefined);
    const activeType = activeStation?.bomb?.id ?? this.groundWeapon ?? undefined;
    if (this.groundMode && (battle.time - this.groundPreviewAt >= 0.05 || this.groundPreviewVersion !== player.ac.stores.version)) {
      this.groundPreviewAt = battle.time;
      this.groundPreviewVersion = player.ac.stores.version;
      const target = battle.ground.targets.find((t) => t.id === this.groundTargetId && !t.destroyed) ?? null;
      this.groundPreview = this.bombMode === 'ccip' ? battle.ground.predictImpact(player, undefined, activeType) : null;
      this.ccrpCue = this.bombMode === 'ccrp' && target ? battle.ground.predictCcrp(player, target.pos, undefined, activeType) : null;
      this.larCue = target ? battle.ground.predictLar(player, target.pos, undefined, activeType) : null;
      this.gunGroundImpact = battle.ground.predictGunGroundImpact(player);
    } else if (!this.groundMode) {
      this.ccrpCue = null;
      this.larCue = null;
      this.gunGroundImpact = null;
    }
    return activeType;
  }

  handleInput(ctx: CombatInputContext): void {
    const { battle, player: p, sim, rig, input, aim, padlock, missileCamera, menuVisible, panelOpen, combatPanelFrame, gloc, appTime, notify, onParkingBrake } = ctx;
    const sensors = p.sensors;
    pilotLook(sim.curr.quat, aim, rig.view, ctx.mouseAim, sensors.lookDirection);
    if (input.isHeld('padlock') && padlock.active && !missileCamera.active && rig.view !== 'flyby') {
      sensors.lookDirection.copy(padlock.direction);
    }
    sensors.viewAvailable = rig.view !== 'flyby' && !missileCamera.active;

    if (!menuVisible && p.alive && input.consume('groundService')) {
      if (p.service.active) p.service.cancel();
      else if (p.service.request()) onParkingBrake();
      notify(p.service.message);
    }
    if (sim.paused || menuVisible || !p.alive || gloc) {
      p.gun.stop();
      return;
    }

    this.updateGroundAttack(battle, p, appTime, panelOpen || menuVisible || missileCamera.active, notify);

    if (panelOpen) {
      p.gun.trigger = false;
      return;
    }

    if (input.consume('masterArm')) this.toggleMasterArm(p, notify);
    if (input.consume('dogfightMode')) this.toggleDogfightMode(p, notify);
    if (input.consume('bombMode')) this.toggleBombMode(notify);
    if (input.consume('harmMode')) this.cycleHarmMode(notify);
    if (input.consume('agRadarMode')) notify(`A/G RADAR · ${sensors.cycleAgMode().toUpperCase()}`);
    if (input.consume('tgpPolarity')) this.toggleTgpPolarity(notify);
    if (input.consume('tgpZoom')) this.cycleTgpZoom(notify);
    if (input.consume('tgpLaser')) this.toggleTgpLaser(p, notify);

    if (input.consume('dropBomb')) {
      if (p.service.active) {
        p.service.cancel('SERVICE CANCELLED — WEAPON REQUEST');
        notify(p.service.message);
      } else if (combatPanelFrame) notify('CLOSE THE COMMAND OR CONTACT PANEL BEFORE FIRING');
      else if (this.masterArm === 'safe') notify('MASTER ARM SAFE');
      else if (!this.groundMode) notify(`${actionKey('groundMode')} SELECT A/G MODE TO RELEASE BOMBS`);
      else if (missileCamera.active) notify(`${actionKey('missileView')} RETURN TO AIRCRAFT BEFORE RELEASE`);
      else if (this.bombMode === 'ccrp' && this.ccrpCue && !this.ccrpCue.inAutoWindow && this.ccrpCue.ttr_s > 0.25 && this.ccrpCue.ttr_s < 25) {
        this.ccrpArmedUntil = appTime + Math.min(25, this.ccrpCue.ttr_s + 2);
        notify(`CCRP AUTO-RELEASE ARMED · TTR ${this.ccrpCue.ttr_s.toFixed(1)}s`);
      } else this.releaseGround(battle, p, appTime, notify);
    }

    if (input.consume('jettisonTanks')) {
      notify(p.weapons.jettisonExternal('tanks', battle).message);
    }

    if (input.consume('jettison')) {
      const external = p.ac.stores.jettisonableExternalStores('all');
      if (this.jettisonConfirmUntil > appTime) {
        this.jettisonConfirmUntil = 0;
        notify(p.weapons.jettisonExternal('all', battle).message);
      } else if (external.length) {
        this.jettisonConfirmUntil = appTime + 3;
        const kinds = new Set(external.map((item) => (item.kind === 'tank' ? 'DROP TANKS' : item.kind === 'bomb' ? 'BOMBS' : item.kind === 'rack' ? 'RACKS' : 'MISSILES')));
        notify(`${actionKey('jettison')} AGAIN WITHIN 3s: DROP ${[...kinds].join(' / ')}`, 3);
      } else notify('NO EXTERNAL STORES TO JETTISON');
    }

    if (combatPanelFrame) {
      p.gun.trigger = false;
      return;
    }

    if (input.consume('radar')) sensors.setRadar(!sensors.radarOn);
    if (input.consume('radarMode')) sensors.cycleMode();
    if (input.consume('radarNctr')) notify(sensors.toggleNctr().message);
    if (input.consume('radarAcm')) {
      sensors.toggleAcm();
      notify(sensors.acmNotice);
    }
    if (input.consume('radarAcmBox')) {
      if (sensors.cycleAcmBox()) notify(sensors.acmNotice);
    }
    if (input.consume('radarRange')) sensors.cycleRange();
    if (input.consume('radarScan')) {
      if (sensors.inAcmMode) {
        if (sensors.cycleAcmBox()) notify(sensors.acmNotice);
      } else {
        sensors.cycleScanPattern();
        notify(sensors.scanPatternNotice);
      }
    }
    if (input.consume('radarBars')) sensors.cycleBars();
    if (input.consume('hmd')) sensors.toggleHmd();
    if (input.consume('sensorSource')) sensors.cycleSource();
    if (input.consume('targetPrevious')) {
      if (this.groundMode) this.selectGroundTarget(battle, -1);
      else sensors.selectNext(-1);
    }
    if (input.consume('targetNext')) {
      if (this.groundMode) this.selectGroundTarget(battle, 1);
      else sensors.selectNext(1);
    }
    if (input.consume('lock')) sensors.requestLock();

    const up = input.takeRepeats('radarElevationUp') - input.takeRepeats('radarElevationDown');
    const right = input.takeRepeats('radarAzimuthRight') - input.takeRepeats('radarAzimuthLeft');
    if (up || right) sensors.slewCue(right * 2 * DEG, up * 1.5 * DEG);
    if (input.consume('radarElevationReset')) sensors.centerCue();

    if (input.consume('bays')) {
      const open = !p.ac.stores.bays.some((b) => b.want > 0);
      if (!open) p.weapons.cancel('LAUNCH CANCELLED');
      for (const b of p.ac.stores.bays) p.ac.stores.setBay(b.id, open);
    }
    if (input.consume('weapon')) {
      if (this.groundMode) {
        const types = [...new Set(p.ac.stores.stations.flatMap((s) => (s.bomb ? [s.bomb.id] : [])))];
        this.groundWeapon = types.length ? types[(types.indexOf(this.groundWeapon ?? '') + 1) % types.length] : null;
        this.groundPreviewAt = -Infinity;
        const st = battle.ground.selectedBomb(p, this.groundWeapon ?? undefined);
        notify(st?.bomb ? st.bomb.name.toUpperCase() : 'NO AIR-TO-GROUND STORES');
      } else p.weapons.cycle();
    }
    if (input.consume('launchMode')) p.weapons.cycleLaunchMode();
    if (input.consume('seeker') && !this.groundMode) p.weapons.toggleSeeker();
    if (input.consume('fireMissile') && !missileCamera.active && !combatPanelFrame) {
      if (p.service.active) {
        p.service.cancel('SERVICE CANCELLED — WEAPON REQUEST');
        notify(p.service.message);
      } else if (this.masterArm === 'safe') notify('MASTER ARM SAFE');
      else if (this.groundMode) notify(`${actionKey('dropBomb')} BOMB · ${actionKey('groundMode')} AIR-TO-AIR MODE`);
      else p.weapons.request(battle);
    }
    p.gun.trigger = this.masterArm === 'arm' && input.isHeld('fireGun') && !missileCamera.active && !combatPanelFrame;
    if (input.consume('countermeasureType')) p.countermeasures.cycleMode();
    if (input.consume('countermeasureProgram')) p.countermeasures.cycleProgram();
    if (input.consume('periodicCountermeasures')) p.countermeasures.togglePeriodic();
    if (input.consume('countermeasures')) p.countermeasures.trigger(battle);
    else if (input.isHeld('countermeasures') && p.countermeasures.program === 'single') p.countermeasures.release(battle);
    if (input.consume('jammer')) p.defense.toggleJammer();
    if (input.consume('towedDecoy')) p.defense.toggleTowed(battle);
    if (input.consume('autoDefense')) p.defense.toggleAutomatic();
    if (input.consume('extinguish')) {
      const damage = p.ac.damage;
      notify(`${damage.extinguish() ? 'EXTINGUISHER DISCHARGED' : 'NO DISCHARGE'} · ${damage.extinguishers} BOTTLES REMAINING`);
    }
  }
}
