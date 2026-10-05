import { describe, expect, it } from 'vitest';
import { Battlespace, type AircraftEntity } from '../src/sim/combat/Battlespace';
import { AiPilot, type AiSkill } from '../src/control/AiPilot';
import { Aircraft } from '../src/sim/Aircraft';
import { trimLevel } from '../src/sim/trim';
import { neutralCommand } from '../src/sim/control';
import { loadAircraftData } from './helpers/load';
import { catalog, DT } from './helpers/combat';
import type { MissileData } from '../src/sim/data/weaponSchema';
import type { Missile } from '../src/sim/combat/Missile';

/**
 * Radar missiles at beyond-visual range against fighters that defend (beam, chaff, break) and ones that do not. The
 * chaff used to win every time against a fighter smaller than ~10 m² — at any aspect, from 15 to 55 km, for every seeker —
 * and a missile it took, or one that lost its datalink, flew straight on and never found the target again.
 */
const ALT = 8000, V = 280;
function put(b: Battlespace, id: string, team: number, n: number, e: number, hdg: number, loadout?: Record<string, string>): AircraftEntity {
  const ac = new Aircraft(loadAircraftData(id));
  ac.loadStores(loadout, catalog);
  const tr = trimLevel(ac, { alt: ALT, V, north: n, east: e, heading: hdg });
  ac.spawn({ pos: [n, e, -ALT], V, heading: hdg, alpha: tr.alpha, power: tr.power, u: tr.u });
  const cmd = { ...neutralCommand(), throttle: tr.lever };
  return b.add(ac, team, id, { command: () => cmd });
}

/** one shot at `km`; the target a gun-only bot of `skill` (defends, fires nothing back), or straight and level */
function shot(shooterId: string, missileId: string, targetId: string, km: number, skill: AiSkill | null, opts: { seed?: number; radarOffAt?: number; targetHeading?: number } = {}) {
  const b = new Battlespace();
  const shooter = put(b, shooterId, 0, 0, 0, 0);
  (b as unknown as { nextId: number }).nextId += (opts.seed ?? 0) * 13;
  const target = put(b, targetId, 1, km * 1000, 0, opts.targetHeading ?? Math.PI, skill ? {} : undefined);
  if (skill) {
    const pilot = new AiPilot({ behaviour: 'combat', home: [km * 1000, 0], altitude_m: ALT, speed_ms: V, heading: Math.PI, skill });
    target.controller = pilot; pilot.reset(target.ac.cmd.throttle);
  }
  for (let i = 0; i < 20; i++) b.updateSensors();
  shooter.sensors.lock = target;
  const station = shooter.ac.stores.stations.find((s) => s.weapon?.id === missileId)!;
  const m: Missile = b.launch(shooter, target, station.weapon as MissileData, station);
  let decoyed = false;
  for (let t = 0; t < 120 && !m.dead && !target.ac.crashed; t += DT) {
    if (opts.radarOffAt !== undefined && t >= opts.radarOffAt) shooter.sensors.setRadar(false);
    b.step(DT);
    if (!shooter.sensors.lock && shooter.sensors.track(target.id)?.radar && opts.radarOffAt === undefined) shooter.sensors.lock = target;
    decoyed ||= m.guidance === 'decoy';
  }
  return { hit: b.events.some((e) => e.kind === 'hit' && e.missile === m.id), decoyed };
}

describe('radar missiles beyond visual range', () => {
  it('a datalink lost early: the missile flies on to where the target should be and its own seeker finds it', () => {
    // the target crosses at 25 km, flying straight; the shooter's radar goes off 2 s after the launch
    expect(shot('f16c', 'aim120c', 'su27', 25, null, { radarOffAt: 2, targetHeading: Math.PI / 2 }).hit).toBe(true);
  });

  it('a defending fighter without a missile warner learns of the shot only when the seeker goes active: mostly hit', () => {
    let hits = 0;
    for (let seed = 0; seed < 4; seed++) if (shot('f16c', 'aim120c', 'f16c', 20, 'regular', { seed }).hit) hits++;
    expect(hits).toBeGreaterThanOrEqual(3);
  });

  it('a Su-57 that sees the launch beams and chaffs: some rounds are taken, some are not', () => {
    let hits = 0, decoyed = 0;
    for (let seed = 0; seed < 6; seed++) {
      const r = shot('f16c', 'aim120c', 'su57', 20, 'regular', { seed });
      if (r.hit) hits++;
      if (r.decoyed) decoyed++;
    }
    expect(decoyed).toBeGreaterThan(0);
    expect(hits).toBeGreaterThan(0);
    expect(hits).toBeLessThan(6);
  });
});
