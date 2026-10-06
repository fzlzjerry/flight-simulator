/** Writes data/schema/{aircraft,weapon}.schema.json (JSON Schema generated from the zod schemas) for editor support. */
import { writeFileSync, mkdirSync } from 'node:fs';
import { z } from 'zod';
import { AircraftS } from '../src/sim/data/schema';
import { WeaponS } from '../src/sim/data/weaponSchema';
import { MissileProfileS } from '../src/sim/combat/missileProfileSchema';

mkdirSync('data/schema', { recursive: true });
for (const [file, title, s] of [
  ['aircraft', 'Aircraft data file', AircraftS],
  ['weapon', 'Weapon data file', WeaponS],
  ['combat-missiles', 'Synthetic game missile profiles', z.record(z.string(), MissileProfileS)],
] as const) {
  const schema = z.toJSONSchema(s, { io: 'input', unrepresentable: 'any' });
  writeFileSync(`data/schema/${file}.schema.json`, JSON.stringify({ title, ...schema }, null, 2) + '\n');
  console.log(`wrote data/schema/${file}.schema.json`);
}
