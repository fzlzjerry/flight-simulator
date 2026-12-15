/**
 * The pilot under sustained acceleration: a fighter pilot in a G-suit, straining (anti-G straining manoeuvre), as they
 * fly. The blood pressure at eye level follows the load factor with a lag (onset ~1.5 s, recovery ~1.5 s), so a short
 * spike costs little and a sustained pull costs vision:
 *  - grey-out (peripheral then central dimming, tunnel vision) from ~6.5 g, deep by 9 g;
 *  - black-out (vision lost, still conscious) from ~8.8 g, complete by ~9.8 g;
 *  - G-LOC after ~2 s of complete black-out (or above ~10 g): ~12 s with the stick let go (absolute incapacitation),
 *    then ~6 s of returning vision and control (relative incapacitation);
 *  - red-out below about −1.5 g (complete by −3 g);
 *  - fatigue: straining at high g tires the pilot, lowering every threshold by up to 1.5 g (about a 9 g turn held for
 *    20–30 s); it recovers over a minute or two of easy flying.
 * Numbers are game estimates in the range of centrifuge findings, not a clinical model.
 */
import { clamp, smoothstep } from './units';

export interface VisionState {
  /** 0…1 grey-out / tunnel vision */
  grey: number;
  /** 0…1 black-out */
  black: number;
  /** 0…1 red-out */
  red: number;
  /** unconscious (the stick is let go) */
  gloc: boolean;
  /** 0…1 returning after G-LOC (1 = just woke) */
  waking: number;
}

const TAU_ON = 1.5, TAU_OFF = 1.5;
const GLOC_S = 12, WAKE_S = 6;

export class PilotPhysiology {
  /** the lagged load factor the pilot's circulation is coping with (g) */
  load = 1;
  /** g of tolerance lost to fatigue (0…1.5) */
  fatigue = 0;
  private blackFor = 0;
  private glocLeft = 0;
  private wakeLeft = 0;
  readonly vision: VisionState = { grey: 0, black: 0, red: 0, gloc: false, waking: 0 };

  /** Positive-G seat recline bonus (e.g. +1.0 G for the F-16C's 30° ACES II reclined seat). */
  constructor(public seatBonusG = 0) {}

  reset(): void {
    this.load = 1; this.fatigue = 0; this.blackFor = this.glocLeft = this.wakeLeft = 0;
    Object.assign(this.vision, { grey: 0, black: 0, red: 0, gloc: false, waking: 0 });
  }

  step(nz: number, dt: number): VisionState {
    if (dt <= 0) return this.vision;
    const tau = Math.abs(nz) > Math.abs(this.load) ? TAU_ON : TAU_OFF;
    this.load += (nz - this.load) * (1 - Math.exp(-dt / tau));
    const b = this.seatBonusG;
    this.fatigue = clamp(this.fatigue + (this.load > 6 + b ? ((this.load - (6 + b)) * dt) / 45 : -dt / 90), 0, 1.5);
    const f = this.fatigue, L = this.load;
    const v = this.vision;
    v.grey = smoothstep(6.5 + b - f, 9 + b - f, L);
    v.black = smoothstep(8.8 + b - f, 9.8 + b - f, L);
    v.red = smoothstep(-1.5, -3, L);
    this.blackFor = v.black >= 0.99 ? this.blackFor + dt : 0;
    if (this.glocLeft > 0) {
      this.glocLeft -= dt;
      if (this.glocLeft <= 0) this.wakeLeft = WAKE_S;
    } else if (this.blackFor > 2 || L > 10.2 + b - f) {
      this.glocLeft = GLOC_S; this.blackFor = 0;
    }
    if (this.wakeLeft > 0) this.wakeLeft = Math.max(0, this.wakeLeft - dt);
    v.gloc = this.glocLeft > 0;
    v.waking = this.wakeLeft / WAKE_S;
    if (v.gloc) { v.black = 1; v.grey = 1; }
    else if (v.waking > 0) { v.black = Math.max(v.black, v.waking); v.grey = Math.max(v.grey, Math.min(1, v.waking * 1.5)); }
    return v;
  }
}
