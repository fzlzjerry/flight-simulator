/** The browser's WebSocket as a multiplayer transport (`url`: ws://host:8787/ on a LAN, wss://… for the internet relay). */
import type { Transport } from '../net/transport';

export function webSocketTransport(url: string): Transport {
  const ws = new WebSocket(url);
  ws.binaryType = 'arraybuffer';
  let closed = false, welcomed = false;
  const t: Transport = {
    get ready() { return ws.readyState === WebSocket.OPEN; },
    send: (data) => { if (ws.readyState === WebSocket.OPEN) ws.send(data as string | Uint8Array<ArrayBuffer>); },
    close: () => { closed = true; ws.close(); },
    onopen: null, onmessage: null, onclose: null,
  };
  const close = (reason: string) => { if (!closed) { closed = true; t.onclose?.(reason); } };
  ws.onopen = () => {
    if (closed) return;
    try { t.onopen?.(); } catch (error) { close(error instanceof Error ? error.message : 'CANNOT REACH THE SERVER'); }
  };
  ws.onmessage = (e: MessageEvent) => {
    if (closed) return;
    if (!welcomed) {
      let kind: unknown;
      try { kind = typeof e.data === 'string' && JSON.parse(e.data)?.t; } catch { /* not a handshake */ }
      if (kind !== 'welcome' && kind !== 'refused' && kind !== 'closed') { close('INVALID ROOM HANDSHAKE'); return; }
      welcomed = kind === 'welcome';
      if (!welcomed) closed = true;
    }
    t.onmessage?.(typeof e.data === 'string' ? e.data : new Uint8Array(e.data as ArrayBuffer));
  };
  ws.onclose = (e: CloseEvent) => close(e.reason || (e.code === 1006 ? 'CANNOT REACH THE SERVER' : 'DISCONNECTED'));
  ws.onerror = () => close('CANNOT REACH THE SERVER');
  return t;
}
