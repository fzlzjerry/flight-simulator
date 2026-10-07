/** The browser's WebSocket as a multiplayer transport (`url`: ws://host:8787/ on a LAN, wss://… for the internet relay). */
import type { Transport } from '../net/transport';

export function webSocketTransport(url: string): Transport {
  const ws = new WebSocket(url);
  ws.binaryType = 'arraybuffer';
  const t: Transport = {
    get ready() { return ws.readyState === WebSocket.OPEN; },
    send: (data) => { if (ws.readyState === WebSocket.OPEN) ws.send(data as string | Uint8Array<ArrayBuffer>); },
    close: () => ws.close(),
    onopen: null, onmessage: null, onclose: null,
  };
  ws.onopen = () => t.onopen?.();
  ws.onmessage = (e: MessageEvent) => t.onmessage?.(typeof e.data === 'string' ? e.data : new Uint8Array(e.data as ArrayBuffer));
  let closed = false;
  const close = (reason: string) => { if (!closed) { closed = true; t.onclose?.(reason); } };
  ws.onclose = (e: CloseEvent) => close(e.reason || (e.code === 1006 ? 'CANNOT REACH THE SERVER' : 'DISCONNECTED'));
  ws.onerror = () => close('CANNOT REACH THE SERVER');
  return t;
}
