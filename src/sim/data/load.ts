import { AircraftS, type AircraftData } from './schema';

/** Validate a parsed aircraft JSON object; throws with a readable message listing every issue. */
export function parseAircraft(json: unknown, name = 'aircraft'): AircraftData {
  const r = AircraftS.safeParse(json);
  if (!r.success) {
    const msg = r.error.issues.map((i) => `  ${i.path.join('.')}: ${i.message}`).join('\n');
    throw new Error(`Invalid aircraft data '${name}':\n${msg}`);
  }
  return r.data;
}
