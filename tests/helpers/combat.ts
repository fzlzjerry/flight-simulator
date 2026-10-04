import { Aircraft } from '../../src/sim/Aircraft';
import { Battlespace, type AircraftEntity } from '../../src/sim/combat/Battlespace';
import { neutralCommand } from '../../src/sim/control';
import { trimLevel } from '../../src/sim/trim';
import { loadAircraftData, loadWeapons } from './load';
export const DT = 1 / 240;
export const catalog = loadWeapons();
export function jet(b: Battlespace, id: string, team: number, n = 0, e = 0, heading = 0, alt = 3000) {
  const ac = new Aircraft(loadAircraftData(id));
  ac.loadStores(undefined, catalog);
  const tr = trimLevel(ac, { alt, V: 220, north: n, east: e, heading });
  ac.spawn({ pos: [n, e, -alt], V: 220, heading, alpha: tr.alpha, power: tr.power, u: tr.u });
  const cmd = { ...neutralCommand(), throttle: tr.lever };
  return b.add(ac, team, id, { command: () => cmd });
}
export function run(b: Battlespace, seconds: number) { for (let i = 0; i < Math.round(seconds / DT); i++) b.step(DT); }
export function prepare(b: Battlespace, shooter: AircraftEntity, maxSeconds = 6): boolean {
  if (!shooter.weapons.seekerOn) shooter.weapons.toggleSeeker();
  for (let i = 0; i < maxSeconds / DT && !shooter.weapons.solution(b).ready; i++) b.step(DT);
  return shooter.weapons.solution(b).ready;
}
export function engagement(type: 'ir' | 'arh' | 'sarh', range = 3400, heading = Math.PI) {
  const b = new Battlespace();
  const shooter = jet(b, type === 'sarh' || type === 'ir' ? 'su27' : 'f16c', 0);
  const target = jet(b, 'f16c', 1, range, 0, heading);
  b.updateSensors(); shooter.sensors.lock = target;
  const weapon = shooter.ac.stores.stations.find((s) => s.weapon?.seekerType === type)!.weapon!;
  shooter.weapons.selectedId = weapon.id;
  return { b, shooter, target, weapon };
}
