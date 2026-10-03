import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { z } from 'zod';
import { AircraftS } from '../src/sim/data/schema';
import { WeaponS } from '../src/sim/data/weaponSchema';

describe('JSON Schema for editors', () => {
  it('data/schema/aircraft.schema.json matches the zod schema (regenerate with npm run schema)', () => {
    const schema = z.toJSONSchema(AircraftS, { io: 'input', unrepresentable: 'any' });
    const file = JSON.parse(readFileSync(resolve(__dirname, '../data/schema/aircraft.schema.json'), 'utf8'));
    expect(file).toEqual(JSON.parse(JSON.stringify({ title: 'Aircraft data file', ...schema })));
  });
  it('data/schema/weapon.schema.json matches the zod schema', () => {
    const schema = z.toJSONSchema(WeaponS, { io: 'input', unrepresentable: 'any' });
    const file = JSON.parse(readFileSync(resolve(__dirname, '../data/schema/weapon.schema.json'), 'utf8'));
    expect(file).toEqual(JSON.parse(JSON.stringify({ title: 'Weapon data file', ...schema })));
  });
});
