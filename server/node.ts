/**
 * The relay for LAN games: `npm run server` (port 8787, or PORT / --port). Players connect with a WebSocket to
 * ws://<this machine>:8787/; GET /rooms lists the open rooms. The rooms themselves are server/room.ts.
 */
import { createServer } from 'node:http';
import { networkInterfaces } from 'node:os';
import { WebSocketServer, type WebSocket } from 'ws';
import { Hub } from './room';

export interface RelayServer { port: number; close(): Promise<void>; hub: Hub }

/** Start a relay on `port` (0: any free port). */
export function startRelay(port = 8787, host = '0.0.0.0'): Promise<RelayServer> {
  const hub = new Hub();
  const http = createServer((req, res) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    if (req.url?.startsWith('/rooms')) {
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ rooms: hub.list() }));
      return;
    }
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.end('Jet flight simulator relay. Connect the game to ws://<this address>:' + (http.address() as { port: number } | null)?.port + '/\n');
  });
  const wss = new WebSocketServer({ server: http, maxPayload: 64 * 1024 });
  wss.on('error', () => {}); // the HTTP server's error below rejects a failed bind (e.g. a busy LAN port)
  wss.on('connection', (ws: WebSocket) => {
    const connection = hub.connect({
      send: (data) => { if (ws.readyState === ws.OPEN) ws.send(data); },
      close: (code, reason) => ws.close(code, reason),
    });
    ws.on('message', (data, isBinary) => {
      const bytes = Array.isArray(data) ? Buffer.concat(data) : Buffer.isBuffer(data) ? data : Buffer.from(data);
      connection.message(isBinary ? new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength) : bytes.toString('utf8'));
    });
    ws.on('close', () => connection.close());
    ws.on('error', () => connection.close());
  });
  const timer = setInterval(() => hub.tick(), 1000);
  return new Promise((resolve, reject) => {
    http.once('error', (error) => { clearInterval(timer); wss.close(); reject(error); });
    http.listen(port, host, () => {
      const actual = (http.address() as { port: number }).port;
      resolve({
        port: actual, hub,
        close: () => new Promise<void>((done) => {
          clearInterval(timer);
          for (const room of hub.rooms.values()) room.close('THE SERVER IS SHUTTING DOWN');
          const force = setTimeout(() => { for (const socket of wss.clients) socket.terminate(); }, 1000);
          wss.close(() => { clearTimeout(force); http.close(() => done()); });
        }),
      });
    });
  });
}

/** this machine's LAN addresses (what the other players type in) */
export function lanAddresses(): string[] {
  return Object.values(networkInterfaces()).flat().filter((a) => a && a.family === 'IPv4' && !a.internal).map((a) => a!.address);
}

const isMain = (() => {
  try { return import.meta.url === new URL(`file://${process.argv[1]}`).href; } catch { return false; }
})();
if (isMain) {
  const arg = process.argv.indexOf('--port');
  const port = Number(arg >= 0 ? process.argv[arg + 1] : process.env.PORT ?? 8787);
  void startRelay(port).then((relay) => {
    console.log(`Relay listening on port ${relay.port}`);
    for (const ip of lanAddresses()) console.log(`  players on the LAN: server ws://${ip}:${relay.port}`);
    console.log(`  this machine:       server ws://localhost:${relay.port}`);
  }).catch((error: unknown) => { console.error(error instanceof Error ? error.message : error); process.exitCode = 1; });
}
