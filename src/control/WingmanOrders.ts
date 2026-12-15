/** Player intent only. Orders contain identities, never hidden entity positions or sensor data. */
export type WingmanOrderKind = 'engage' | 'attack' | 'cover' | 'rejoin' | 'holdFire' | 'attackGround' | 'sead' | 'buddyLase';
export type WingmanOrderStatus = 'READY' | 'FOLLOWING' | 'ATTACKING' | 'COVERING' | 'HOLDING FIRE' | 'WAITING' | 'SUPPORTING' | 'DEFENDING' | 'RETURNING' | 'STRIKING' | 'SEAD' | 'LASING' | 'REFUELLING' | 'UNAVAILABLE';
export interface WingmanOrderSnapshot {
  kind: WingmanOrderKind; leaderId: number | null; targetId: number | null; issuedAt: number;
  status: WingmanOrderStatus; reason: string;
}
export interface WingmanOrderReply { accepted: boolean; message: string }

/** Recipient selection stays explicit: a lost selected wingman never turns into an all-flight order. */
export class WingmanRecipients {
  selectedId: number | null = null;
  reset(): void { this.selectedId = null; }
  select(id: number | null): void { if (id === null || Number.isInteger(id) && id > 0) this.selectedId = id; }
  cycle(ids: readonly number[], direction: number): void {
    const choices = [null, ...new Set(ids)];
    const i = choices.indexOf(this.selectedId);
    this.selectedId = choices[(Math.max(0, i) + direction + choices.length) % choices.length];
  }
  pick<T extends { id: number }>(rows: readonly T[]): T[] { return rows.filter((row) => this.selectedId === null || row.id === this.selectedId); }
}

const ORDER_LABELS: Record<WingmanOrderKind, string> = {
  engage: 'FREE ENGAGEMENT',
  attack: 'ATTACK DESIGNATED CONTACT',
  cover: 'COVER LEADER',
  rejoin: 'REJOIN LEADER',
  holdFire: 'HOLD FIRE',
  attackGround: 'ATTACK GROUND / SHIP TARGET',
  sead: 'SUPPRESS ENEMY AIR DEFENCES',
  buddyLase: 'BUDDY-LASE GROUND TARGET',
};

export class WingmanOrders {
  private current: WingmanOrderSnapshot = { kind: 'engage', leaderId: null, targetId: null, issuedAt: 0, status: 'READY', reason: 'FREE ENGAGEMENT' };
  get kind(): WingmanOrderKind { return this.current.kind; }
  get leaderId(): number | null { return this.current.leaderId; }
  get targetId(): number | null { return this.current.targetId; }
  get hasLeader(): boolean { return this.current.leaderId !== null; }
  get permitsNewAttack(): boolean { return this.kind !== 'rejoin' && this.kind !== 'holdFire' && this.kind !== 'buddyLase'; }

  issue(leaderId: number, kind: WingmanOrderKind, targetId: number | null, issuedAt: number): WingmanOrderReply {
    if (!Number.isInteger(leaderId) || leaderId < 1 || !Object.hasOwn(ORDER_LABELS, kind)) return { accepted: false, message: 'INVALID WINGMAN ORDER' };
    if (kind === 'attack' && (!Number.isInteger(targetId) || targetId === null || targetId < 1)) return { accepted: false, message: 'SELECT AN IDENTIFIED HOSTILE CONTACT' };
    const keepTarget = kind === 'attack' || kind === 'attackGround' || kind === 'sead' || kind === 'buddyLase';
    this.current = { kind, leaderId, targetId: keepTarget ? targetId : null, issuedAt: Number.isFinite(issuedAt) ? issuedAt : 0,
      status: 'READY', reason: ORDER_LABELS[kind] };
    return { accepted: true, message: ORDER_LABELS[kind] };
  }

  report(status: WingmanOrderStatus, reason: string): void { this.current.status = status; this.current.reason = reason; }
  reset(): void { this.current = { kind: 'engage', leaderId: null, targetId: null, issuedAt: 0, status: 'READY', reason: 'FREE ENGAGEMENT' }; }
  snapshot(): WingmanOrderSnapshot { return { ...this.current }; }
}
