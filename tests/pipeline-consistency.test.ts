import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { AircraftS } from '../src/sim/data/schema';
import { parseWeapon } from '../src/sim/data/weaponSchema';
import { buildAircraft, loadSpec } from '../tools/build-aircraft';
import { buildF16Aircraft } from '../tools/import-f16-nasa';

const SPEC_AIRCRAFT = ['f22a', 'f35a', 'f35b', 'j20', 'su27', 'su57'] as const;

describe('aircraft build pipeline consistency', () => {
  it('rebuilds f16c from tools/import-f16-nasa.ts with zero semantic drift', () => {
    const committed = AircraftS.parse(JSON.parse(readFileSync('data/aircraft/f16c.json', 'utf8')));
    const rebuilt = AircraftS.parse(buildF16Aircraft());
    expect(rebuilt).toEqual(committed);
  });

  for (const id of SPEC_AIRCRAFT) {
    it(
      `rebuilds ${id} from data/specs/${id}.json with zero semantic drift`,
      () => {
        const committed = AircraftS.parse(JSON.parse(readFileSync(`data/aircraft/${id}.json`, 'utf8')));
        const rebuilt = AircraftS.parse(buildAircraft(loadSpec(id)).data);
        expect(rebuilt).toEqual(committed);
      },
      20000,
    );
  }
});

describe('weapon catalogue geometric sanity', () => {
  it('keeps missile CP, fin stations, and fin chords within the airframe length', () => {
    const files = readdirSync('data/weapons').filter((f) => f.endsWith('.json'));
    expect(files.length).toBeGreaterThanOrEqual(29);
    for (const file of files) {
      const weapon = parseWeapon(JSON.parse(readFileSync(`data/weapons/${file}`, 'utf8')));
      if (weapon.kind !== 'missile') continue;
      const L = weapon.length_m;
      expect(weapon.aero.xcp_m, `${weapon.id} xcp_m`).toBeGreaterThan(0);
      expect(weapon.aero.xcp_m, `${weapon.id} xcp_m`).toBeLessThan(L);
      expect(weapon.aero.xFin_m, `${weapon.id} xFin_m`).toBeGreaterThan(0);
      expect(weapon.aero.xFin_m, `${weapon.id} xFin_m`).toBeLessThan(L);
      for (const [part, fin] of Object.entries(weapon.fins)) {
        if (!fin) continue;
        expect(fin.x_m, `${weapon.id} ${part} x_m`).toBeGreaterThanOrEqual(0);
        expect(fin.x_m + fin.rootChord_m, `${weapon.id} ${part} trailing edge`).toBeLessThanOrEqual(L + 0.05);
      }
    }
  });
});
