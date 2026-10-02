/**
 * First-order servo actuator with position and rate limits:
 *   δ̇ = clamp((δ_cmd − δ)/τ, −rate, +rate),  δ ∈ [min, max]
 * Values in radians (rates rad/s). Integrated exactly for the first-order part within a step,
 * with the rate limit applied afterwards, so it is stable for any τ/dt ratio.
 */
export class Actuator {
  pos = 0;
  cmd = 0;
  constructor(
    readonly id: string,
    readonly min: number,
    readonly max: number,
    readonly rate: number,
    readonly tau: number,
  ) {}

  reset(pos: number): void {
    this.pos = Math.min(Math.max(pos, this.min), this.max);
    this.cmd = this.pos;
  }

  step(cmd: number, dt: number): number {
    this.cmd = Math.min(Math.max(cmd, this.min), this.max);
    const err = this.cmd - this.pos;
    let d = this.tau > 0 ? err * (1 - Math.exp(-dt / this.tau)) : err;
    const maxD = this.rate * dt;
    if (d > maxD) d = maxD;
    else if (d < -maxD) d = -maxD;
    this.pos = Math.min(Math.max(this.pos + d, this.min), this.max);
    return this.pos;
  }
}
