import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { loadAircraftData } from './helpers/load';
import { AeroModel, newCoefficients } from '../src/sim/aero/AeroModel';
import { DEG } from '../src/sim/units';

interface RefPoint {
  alpha: number;
  beta: number;
  el: number;
  ail: number;
  rud: number;
  lef: number;
  vt: number;
  P: number;
  Q: number;
  R: number;
  CX: number;
  CY: number;
  CZ: number;
  Cl: number;
  Cm: number;
  Cn: number;
}

const ref: RefPoint[] = JSON.parse(readFileSync(resolve(__dirname, 'fixtures/f16-umn-reference.json'), 'utf8'));

describe('F-16 aero data import vs original UMN/NASA C build-up', () => {
  const data = loadAircraftData('f16c');
  const aero = new AeroModel(data.aero);
  const set = (n: string, v: number) => (aero.vars[aero.index(n)] = v);
  const out = newCoefficients();
  const B = 30,
    C = 11.32; // ft — only ratios matter for the hat rates

  it(`matches all ${ref.length} reference points to 1e-9`, () => {
    let worst = 0;
    for (const p of ref) {
      set('mach', 0.15); // all estimated Mach factors are 1 at M ≤ 0.2
      set('alt_m', 1000);
      set('qbar', 1000);
      set('phat', (p.P * B) / (2 * p.vt));
      set('qhat', (p.Q * C) / (2 * p.vt));
      set('rhat', (p.R * B) / (2 * p.vt));
      set('adot_hat', 0);
      set('hagl_b', 10);
      set('gear', 0);
      set('dh_deg', p.el);
      set('da_deg', (p.ail * 20) / 21.5); // nlplant normalizes by 21.5°, the data (and this project) by 20°
      set('dr_deg', p.rud);
      set('dlef_deg', p.lef);
      set('dtef_deg', 0);
      set('dsb_deg', 0);
      aero.evaluate(p.alpha * DEG, p.beta * DEG, out);
      for (const k of ['CX', 'CY', 'CZ', 'Cl', 'Cm', 'Cn'] as const) {
        const err = Math.abs(out[k] - p[k]);
        worst = Math.max(worst, err);
        expect(err, `${k} at α=${p.alpha} β=${p.beta} el=${p.el} ail=${p.ail} rud=${p.rud} lef=${p.lef}`).toBeLessThan(1e-9);
      }
    }
    expect(worst).toBeLessThan(1e-9);
  });
});
