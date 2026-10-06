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

/** Deterministic game-scenario regressions. Outcome percentages belong in the report, not fixed acceptance targets. */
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
  return { hit: b.events.some((e) => e.kind === 'hit' && e.missile === m.id), decoyed, endReason: m.endReason,
    transitions: m.transitions.map((t) => ({ ...t })), metrics: { ...m.metrics }, finite: m.pos.toArray().every(Number.isFinite) && m.vel.toArray().every(Number.isFinite) };
}

describe('radar missiles beyond visual range', () => {
  it('records a finite-memory transition after support is removed instead of requiring a predetermined hit', () => {
    const result = shot('f16c', 'aim120c', 'su27', 25, null, { radarOffAt: 2, targetHeading: Math.PI / 2 });
    expect(result.finite).toBe(true);
    expect(result.transitions.some((t) => t.to === 'midcourse')).toBe(true);
    expect(result.transitions.some((t) => t.to === 'memory' || t.to === 'lost')).toBe(true);
    expect(result.endReason).not.toBeNull();
  });

  it('replays the same game shot and transition history for the same seed', () => {
    const a = shot('f16c', 'aim120c', 'f16c', 20, 'regular', { seed: 2 });
    const b = shot('f16c', 'aim120c', 'f16c', 20, 'regular', { seed: 2 });
    expect(a).toEqual(b); expect(a.finite).toBe(true); expect(a.endReason).not.toBeNull();
  });

  it('records complete outcomes for alternate seeds without prescribing a real-weapon performance percentage', () => {
    for (const seed of [1, 3]) {
      const result = shot('f16c', 'aim120c', 'su57', 20, 'regular', { seed });
      expect(result.finite).toBe(true); expect(result.endReason).not.toBeNull();
      expect(result.metrics.maxSpeed_ms).toBeGreaterThan(0);
      expect(result.metrics.terminalSpeed_ms).toBeGreaterThanOrEqual(0);
      expect(result.transitions.length).toBeGreaterThan(0);
    }
  });
});
