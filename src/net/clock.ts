/**
 * The room's clock as seen from here: each pong gives the relay's time and the round trip; the offset is taken from the
 * quickest recent round trips (a slow one carries queueing delay on one leg or the other, which the half-RTT rule
 * cannot split).
 */
export class NetClock {
  private readonly samples: { rtt: number; offset: number }[] = [];
  /** ms to add to the local clock for the room's */
  offset = 0;
  /** the quickest recent round trip (ms) */
  rtt = 0;
  synced = false;

  /** a pong: `sent` and `received` on the local clock (ms), `server` on the room's */
  add(sent: number, received: number, server: number): void {
    const rtt = Math.max(0, received - sent);
    this.samples.push({ rtt, offset: server + rtt / 2 - received });
    if (this.samples.length > 12) this.samples.shift();
    const best = [...this.samples].sort((a, b) => a.rtt - b.rtt).slice(0, Math.max(1, Math.floor(this.samples.length / 4)));
    this.offset = best.reduce((s, x) => s + x.offset, 0) / best.length;
    this.rtt = best[0].rtt;
    this.synced = true;
  }

  /** the room's clock (ms) at local time `local` */
  now(local: number): number { return local + this.offset; }
}
