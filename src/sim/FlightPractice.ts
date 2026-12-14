import type { Aircraft } from './Aircraft';
import { newBodyState } from './body/RigidBody6DOF';
import type { AircraftEntity, Battlespace } from './combat/Battlespace';
import type { PilotCommand } from './control';

const RETRY_SECONDS = 10;
const SAMPLE_SECONDS = 0.1;

function solo(b: Battlespace, p: AircraftEntity): boolean {
  const g = b.ground;
  return b.scenario.id === 'free' && b.scenario.state === 'running' && !b.scenario.remote && !b.scenario.coop
    && !b.claims && !b.observer && b.worldAuthority && !b.idBase && !b.worldIdBase
    && b.player === p && b.aircraft.length === 1 && b.aircraft[0] === p && !p.controller && !p.driver
    && !b.carrier && !b.tankers.length && !b.chutes.length && !b.sams.length && !b.decoys.length
    && !b.missiles.length && !b.shells.length && !b.shots.length && !b.events.length
    && !g.targets.length && !g.bombs.length && !g.projectiles.length && !g.shells.length && !g.events.length
    && !p.kills && !p.killRecorded && p.service.state === 'idle' && !p.gun.trigger && !p.gun.firing && !p.weapons.pending;
}

function canResume(ac: Aircraft): boolean {
  return !ac.crashed && !ac.ditched && !ac.damage.hasDamage && !ac.gearDamaged && !ac.gearCollapsed
    && !ac.systems.compressorStall && !ac.systems.electricalLow && !ac.systems.hydraulicLow && !ac.systems.overheat
    && !ac.canopyJettisoned && !ac.canopyOpen && ac.canopy === 0 && (!ac.wow || Math.hypot(ac.obs.vn, ac.obs.ve) >= 10)
    && (!ac.chute || ac.chute.state === 'stowed') && !ac.lift?.conv && !ac.cmd.stovl && ac.obs.fuel > 0
    && ac.engines.every(e => e.running && !e.cutoff && Number.isNaN(e.starting));
}

function checkpoint(ac: Aircraft, t: number) {
  return {
    t, body: ac.readState(newBodyState()), command: { ...ac.cmd }, gear: ac.gearPos,
    effectors: ac.effPos.slice(), channels: ac.fcs.u.slice(), alphaDot: ac.obs.alphaDot,
    h: ac.h.clone(), gust: ac.turbulence.gust.clone(),
    engines: ac.engines.map(({ power, powerCmd, abFraction, thrust, fuelFlow }) => ({ power, powerCmd, abFraction, thrust, fuelFlow })),
  };
}

function resume(ac: Aircraft, s: ReturnType<typeof checkpoint>): void {
  ac.body.spawn(s.body);
  ac.cmd = { ...s.command };
  ac.gearPos = s.gear;
  ac.gear.reset();
  ac.lastTouchdownSink = 0;
  ac.landingEvents.length = 0;
  ac.effPos.set(s.effectors);
  ac.actuators.forEach((a, i) => a.reset(s.effectors[i]));
  ac.engines.forEach((e, i) => {
    e.reset(s.engines[i].power);
    Object.assign(e, s.engines[i]);
  });
  ac.h.copy(s.h);
  ac.turbulence.gust.copy(s.gust);
  ac.obs.alphaDot = s.alphaDot;
  ac.observe(0);
  ac.obs.alphaDot = s.alphaDot;
  ac.fcs.reset([s.channels[0], s.channels[1], s.channels[2]], ac.obs);
}

export class FlightPractice {
  private readonly history: ReturnType<typeof checkpoint>[] = [];
  private readonly wind;
  private readonly payload;
  private next = 0;

  private constructor(private readonly player: AircraftEntity) {
    this.wind = player.ac.world.wind?.settings;
    this.payload = player.ac.massModel.stores;
  }

  static start(b: Battlespace, ac: Aircraft): FlightPractice | null {
    const p = b.player;
    if (!p || p.ac !== ac || !solo(b, p)) return null;
    const { wind, clouds, windNED } = ac.world;
    b.flight.beginPractice(JSON.stringify([
      ac.data.id, p.curr, ac.gearPos, ac.engines.map(e => [e.power, e.running]), ac.massModel.stores,
      ac.massModel.tanks.map(t => t.mass), wind?.settings, windNED, clouds && [clouds.coverage, clouds.base_m, clouds.thickness_m],
      ac.world.weather?.preset, ac.world.weather?.hour, ac.systems.malfunctions,
    ]));
    return new FlightPractice(p);
  }

  private sameFlight(b: Battlespace, ac: Aircraft): boolean {
    return this.player.ac === ac && solo(b, this.player)
      && ac.massModel.stores === this.payload && ac.world.wind?.settings === this.wind;
  }

  capture(b: Battlespace, ac: Aircraft): boolean {
    if (!this.sameFlight(b, ac)) {
      b.flight.beginPractice(null);
      return false;
    }
    if (!this.player.alive) return false;
    if (b.time + 1e-8 < this.next) return true;
    this.next = b.time + SAMPLE_SECONDS;
    while (this.history.length && b.time - this.history[0].t > RETRY_SECONDS + SAMPLE_SECONDS) this.history.shift();
    if (!canResume(ac)) {
      this.history.length = 0;
    } else if (!ac.wow && ac.obs.aglGear > 5 && ac.obs.tas > 40 && ac.engines.every(e => e.power <= 50 || e.powerCmd <= 50 || e.abFraction === 1)) {
      this.history.push(checkpoint(ac, b.time));
    }
    return true;
  }

  retryPoint(b: Battlespace, ac: Aircraft) {
    if (!this.player.alive || !this.sameFlight(b, ac) || !canResume(ac)) return null;
    const s = this.history.findLast(s => b.time - s.t >= RETRY_SECONDS - 1e-8);
    return s && b.time - s.t <= RETRY_SECONDS + 2 * SAMPLE_SECONDS ? s : null;
  }

  retry(b: Battlespace, ac: Aircraft): { command: PilotCommand; seconds: number } | null {
    const s = this.retryPoint(b, ac);
    if (!s) return null;
    resume(ac, s);
    this.player.resync();
    b.flight.retry(s.t, b.time);
    b.flight.record(b);
    b.recorder.reset();
    this.history.length = 0;
    this.next = b.time;
    return { command: ac.cmd, seconds: b.time - s.t };
  }
}
