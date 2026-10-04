import profiles from '../data/combat/aircraft.json';
import { CombatSystemsS } from '../src/sim/data/combatSchema';
import type { AircraftInput } from '../src/sim/data/schema';

/** The same game equipment fits survive both aircraft generation paths. */
export function applyCombatData(data: AircraftInput): AircraftInput {
  const profile = profiles[data.id as keyof typeof profiles];
  if (profile) data.avionics = CombatSystemsS.parse(profile);
  for (const station of data.stores?.stations ?? []) {
    const podMount = data.id === 'f16c' ? ['midL', 'midR'].includes(station.id) : data.id === 'su27' && ['tipL', 'tipR'].includes(station.id);
    if (podMount && !station.types.includes('ecm-pod')) station.types.push('ecm-pod');
  }
  return data;
}
