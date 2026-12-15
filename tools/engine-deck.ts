/**
 * Generic afterburning low-bypass turbofan deck. Shape (altitude × Mach, M ≤ 1, ≤ 50 kft) from the installed
 * F100-PW-200 thrust of NASA TP-1538 Table VI (as tabulated in Stevens & Lewis), scaled to an engine's
 * ratings; M > 1 extended with Mattingly's mixed-flow turbofan lapse (throttle ratio TR); above 50 kft ∝ δ.
 * Used by tools/import-f16-nasa.ts (F110 scaling) and tools/build-aircraft.ts (estimated engines).
 */
import { isa } from '../src/sim/atmosphere';
import { LBF } from '../src/sim/units';

// rows = Mach 0 … 1.0 (step 0.2), cols = altitude 0 … 50 kft (step 10 kft), lbf
export const F100_IDLE = [
  [1060, 670, 880, 1140, 1500, 1860],
  [635, 425, 690, 1010, 1330, 1700],
  [60, 25, 345, 755, 1130, 1525],
  [-1020, -170, -300, 350, 910, 1360],
  [-2700, -1900, -1300, -247, 600, 1100],
  [-3600, -1400, -595, -342, -200, 700],
];
export const F100_MIL = [
  [12680, 9150, 6200, 3950, 2450, 1400],
  [12680, 9150, 6313, 4040, 2470, 1400],
  [12610, 9312, 6610, 4290, 2600, 1560],
  [12640, 9839, 7090, 4660, 2840, 1660],
  [12390, 10176, 7750, 5320, 3250, 1930],
  [11680, 9848, 8050, 6100, 3800, 2310],
];
export const F100_MAX = [
  [20000, 15000, 10800, 7000, 4000, 2500],
  [21420, 15700, 11225, 7323, 4435, 2600],
  [22700, 16860, 12250, 8154, 5000, 2835],
  [24240, 18910, 13760, 9285, 5700, 3215],
  [26070, 21075, 15975, 11115, 6860, 3950],
  [28886, 23319, 18300, 13484, 8642, 5057],
];
export const DECK_ALT_M = [0, 3048, 6096, 9144, 12192, 15240, 18288, 21336];
export const DECK_MACH = [0, 0.2, 0.4, 0.6, 0.8, 1.0, 1.2, 1.4, 1.6, 1.8, 2.0, 2.2, 2.5];

/** Mattingly thrust lapse α = δ0 (θ0 ≤ TR) or δ0·[1 − k(θ0 − TR)/θ0]. */
export function mattinglyLapse(alt: number, M: number, k: number, TR: number): number {
  const a = isa(alt);
  const m2 = 1 + 0.2 * M * M;
  const t0 = a.theta * m2,
    d0 = a.delta * Math.pow(m2, 3.5);
  return t0 <= TR ? d0 : d0 * Math.max(0, 1 - (k * (t0 - TR)) / t0);
}

/** Thrust table data (N, C order [alt][mach]) for one power setting.
 * `milTR` separates dry-MIL supersonic thermal lapse from wet-MAX `TR`: conventional non-supercruise turbofans
 * have fixed turbine-inlet temperature in MIL (`milTR ≈ 0.90–0.94`), whereas dedicated supercruise cores
 * (F119, WS-15, AL-51F1) sustain higher dry `milTR` (`≈ 1.07–1.12`). */
export function deckTable(kind: 'idle' | 'mil' | 'max', scale: number, TR: number, milTR = TR): number[] {
  const src = kind === 'idle' ? F100_IDLE : kind === 'mil' ? F100_MIL : F100_MAX;
  const out: number[] = [];
  const base = (ia: number, im: number) => src[im][ia] * scale * LBF; // ia ≤ 5, im ≤ 5
  for (let ia = 0; ia < DECK_ALT_M.length; ia++) {
    for (let im = 0; im < DECK_MACH.length; im++) {
      const M = DECK_MACH[im];
      const altIdx = Math.min(ia, 5);
      const altM = DECK_ALT_M[altIdx];
      let v: number;
      if (M <= 1.0) v = base(altIdx, im);
      else if (kind === 'idle') v = base(altIdx, 5) + ((M - 1) * (base(altIdx, 5) - base(altIdx, 4))) / 0.2;
      else {
        const k = kind === 'mil' ? 3.8 : 3.5;
        const trUse = kind === 'mil' ? Math.max(milTR, 0.96) : TR;
        const denom = mattinglyLapse(altM, 1.0, k, trUse);
        const lapse = denom > 1e-6 ? mattinglyLapse(altM, M, k, trUse) / denom : 0;
        // Non-supercruise dry turbofans (milTR < 1.0) lose net thrust rapidly above M 1.0 as compressor exit temperature rises
        const dryDecay = kind === 'mil' && milTR < 1.0 ? Math.exp(-28 * (1.0 - milTR) * (M - 1.0)) : 1.0;
        v = base(altIdx, 5) * lapse * dryDecay;
      }
      if (ia > 5) v *= isa(DECK_ALT_M[ia]).delta / isa(DECK_ALT_M[5]).delta; // isothermal stratosphere: ∝ pressure
      out.push(v);
    }
  }
  return out;
}
