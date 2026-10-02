/** Writes data/schema/aircraft.schema.json (JSON Schema generated from the zod schema) for editor support. */
import { writeFileSync, mkdirSync } from 'node:fs';
import { z } from 'zod';
import { AircraftS } from '../src/sim/data/schema';

mkdirSync('data/schema', { recursive: true });
const schema = z.toJSONSchema(AircraftS, { io: 'input', unrepresentable: 'any' });
writeFileSync('data/schema/aircraft.schema.json', JSON.stringify({ title: 'Aircraft data file', ...schema }, null, 2) + '\n');
console.log('wrote data/schema/aircraft.schema.json');
