/**
 * A connection to the relay: text (JSON) and binary messages each way. The session never sees the socket itself — the
 * browser's WebSocket is app/netTransport.ts, the tests use an in-memory loopback.
 */
export interface Transport {
  /** open: messages can be sent now (else `onopen` will be called) */
  readonly ready: boolean;
  send(data: string | Uint8Array): void;
  close(): void;
  onopen: (() => void) | null;
  onmessage: ((data: string | Uint8Array) => void) | null;
  onclose: ((reason: string) => void) | null;
}
