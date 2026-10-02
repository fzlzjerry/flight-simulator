import { Aircraft } from '../../src/sim/Aircraft';
import { trimLevel, type TrimRequest } from '../../src/sim/trim';
import { neutralCommand, type PilotCommand } from '../../src/sim/control';
import { loadAircraftData } from './load';

export const DT = 1 / 240;

/** Aircraft spawned in trimmed level flight at alt/V. */
export function trimmedAircraft(id: string, req: TrimRequest): { ac: Aircraft; cmd: PilotCommand } {
  const ac = new Aircraft(loadAircraftData(id));
  const r = trimLevel(ac, req);
  if (!r.converged) throw new Error(`trim failed for ${id} at ${JSON.stringify(req)} (residual ${r.residual})`);
  ac.spawn({
    pos: [0, 0, -req.alt],
    V: req.V,
    heading: req.heading ?? 0,
    gamma: req.gamma ?? 0,
    alpha: r.alpha,
    beta: r.beta,
    power: r.power,
    u: r.u,
    gearDown: req.gearDown,
  });
  const cmd = { ...neutralCommand(), throttle: r.lever };
  return { ac, cmd };
}

/** Run for T seconds with a command generator; calls `each` after every step. */
export function fly(ac: Aircraft, T: number, cmd: (t: number) => PilotCommand, each?: (t: number) => void): void {
  const n = Math.round(T / DT);
  for (let i = 0; i < n; i++) {
    const t = i * DT;
    ac.step(DT, cmd(t));
    each?.(t + DT);
    if (ac.crashed) break;
  }
}
