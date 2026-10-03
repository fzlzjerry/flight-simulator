/**
 * The HUD's amber coaching line, shown briefly: a message is drawn for `hold_s`, then fades out over `fade_s`; a line
 * that goes away (or is replaced by one already read) fades too. A message that comes back within `memory_s` of last
 * being visible resumes where it was (one already read stays hidden), so lines that toggle at a speed threshold do
 * not keep popping up; after that it is shown afresh. `renew` (the pilot pressed the key the line is about) always
 * shows it again. Messages are compared with their numbers masked: a live value inside one does not restart it.
 */
export class CoachLine {
  /** what to draw, and its opacity 0..1 */
  text = '';
  alpha = 0;
  private clock = 0;
  private key = '';
  /** per message: seconds shown so far, clock when last visible */
  private readonly seen = new Map<string, { shown: number; last: number }>();

  constructor(
    private readonly hold_s = 6,
    private readonly fade_s = 1,
    private readonly memory_s = 60,
  ) {}

  update(msg: string, dt: number, renew = false): void {
    this.clock += dt;
    let a = 0;
    if (msg) {
      const key = msg.replace(/\d+(?:[.,]\d+)?/g, '#');
      let s = this.seen.get(key);
      if (!s || renew || (key !== this.key && this.clock - s.last > this.memory_s)) {
        s = { shown: 0, last: this.clock };
        this.seen.set(key, s);
      }
      this.key = key;
      a = Math.min(Math.max(1 - (s.shown - this.hold_s) / this.fade_s, 0), 1);
      if (a > 0) s.last = this.clock;
      s.shown += dt;
    } else this.key = '';
    if (a > 0) {
      this.text = msg;
      this.alpha = a;
    } else {
      // nothing new to show: whatever is on screen fades out
      this.alpha = Math.max(this.alpha - dt / this.fade_s, 0);
      if (this.alpha === 0) this.text = '';
    }
  }

  /** forget what has been shown (a new flight) */
  reset(): void {
    this.seen.clear();
    this.key = '';
    this.text = '';
    this.alpha = 0;
  }
}
