/**
 * Zero-lift drag (Raymer component build-up) and wave drag (Sears–Haack × E_WD with the Raymer transonic
 * fairing). Returned as functions of Mach; the estimator tabulates them.
 */
import { areaDistribution, exposedArea, type Fuselage, type Panel, type PlanformData } from './planform';
import { isa } from '../../src/sim/atmosphere';

export interface DragSettings {
  /** wave-drag efficiency factor E_WD (1.2 very clean … 2.5 poor area ruling) */
  Ewd: number;
  /** drag-divergence Mach (fairing start) */
  Mdd: number;
  /** miscellaneous drag as a fraction of the component friction drag (gaps, antennas, base, inlet spillage) */
  misc: number;
  /** reference altitude for the Reynolds number (m) */
  reAlt_m: number;
  /** component interference factors */
  Qwing: number;
  Qtail: number;
  Qbody: number;
}

export const DEFAULT_DRAG: DragSettings = { Ewd: 1.8, Mdd: 0.9, misc: 0.12, reAlt_m: 6000, Qwing: 1.0, Qtail: 1.05, Qbody: 1.0 };

/** Turbulent flat-plate skin friction (Raymer 12.27) with a smooth-paint cut-off Reynolds number. */
function cf(Re: number, M: number): number {
  return 0.455 / Math.pow(Math.log10(Re), 2.58) / Math.pow(1 + 0.144 * M * M, 0.65);
}

export interface DragModel {
  cd0(M: number): number;
  wave(M: number): number;
  /** Sears–Haack D/q at M 1.2 (m²) and the maximum cross-section (m²), for reports */
  info: { Amax: number; length: number; swet: number; cd0Low: number; waveSH: number };
}

export function dragModel(p: PlanformData, panels: Panel[], fus: Fuselage, S: number, ds: Partial<DragSettings> = {}): DragModel {
  const d = { ...DEFAULT_DRAG, ...ds };
  const atm = isa(d.reAlt_m);
  const nu = atm.mu / atm.rho;
  const items: { swet: number; L: number; ff: (M: number) => number; Q: number }[] = [];
  for (const pn of panels) {
    const sExp = exposedArea(pn, fus);
    const swet = sExp * (1.977 + 0.52 * pn.tc);
    const tanM = pn.tanAt(0.4);
    const cosM = Math.cos(Math.atan(tanM));
    const ff = (M: number) => (1 + (0.6 / 0.4) * pn.tc + 100 * pn.tc ** 4) * 1.34 * Math.pow(Math.max(M, 0.3), 0.18) * Math.pow(cosM, 0.28);
    const Q = pn.kind === 'wing' || pn.kind === 'lex' ? d.Qwing : d.Qtail;
    items.push({ swet, L: pn.mac, ff, Q });
  }
  const f = fus.length / Math.sqrt((4 / Math.PI) * Math.max(fus.maxWidth * fus.maxHeight * 0.85, 1e-6));
  items.push({ swet: fus.wetted, L: fus.length, ff: () => 1 + 60 / f ** 3 + f / 400, Q: d.Qbody });
  const swetTotal = items.reduce((a, i) => a + i.swet, 0);
  const cd0 = (M: number) => {
    const V = Math.max(M, 0.2) * atm.a;
    let s = 0;
    for (const it of items) s += cf(Math.min((V * it.L) / nu, 3e8), M) * it.ff(M) * it.Q * it.swet;
    return (s * (1 + d.misc)) / S;
  };
  // wave drag
  const ad = areaDistribution(p, panels, fus);
  const Amax = Math.max(...ad.S);
  const Lw = ad.length;
  const sh = (9 * Math.PI) / 2 * (Amax / Lw) ** 2; // Sears–Haack D/q (m²)
  const wingLE = Math.atan(panels.find((x) => x.kind === 'wing')!.tanLE) / (Math.PI / 180);
  const sup = (M: number) => (d.Ewd * sh * (1 - 0.386 * Math.pow(Math.max(M - 1.2, 0), 0.57) * (1 - (Math.PI * Math.pow(wingLE, 0.77)) / 100))) / S;
  const Mcr = d.Mdd - 0.08;
  const peak = sup(1.2) * 1.05;
  const wave = (M: number) => {
    if (M <= Mcr) return 0;
    if (M <= d.Mdd) return 0.002 * ((M - Mcr) / (d.Mdd - Mcr)) ** 2;
    if (M <= 1.05) {
      const t = (M - d.Mdd) / (1.05 - d.Mdd);
      return 0.002 + (peak - 0.002) * t * t * (3 - 2 * t);
    }
    if (M <= 1.2) {
      const t = (M - 1.05) / 0.15;
      return peak + (sup(1.2) - peak) * t * t * (3 - 2 * t);
    }
    return sup(M);
  };
  return { cd0, wave, info: { Amax, length: Lw, swet: swetTotal, cd0Low: cd0(0.5), waveSH: sh } };
}
