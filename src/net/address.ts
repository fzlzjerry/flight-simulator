/** The same room URL works on Node (LAN) and the Worker (one Durable Object per /room/CODE). */
export function relayUrl(server: string): string {
  let s = server.trim() || 'localhost';
  s = s.replace(/^http:/i, 'ws:').replace(/^https:/i, 'wss:');
  if (!/^wss?:\/\//i.test(s)) s = `ws://${s}`;
  const url = new URL(s);
  if (url.protocol !== 'ws:' && url.protocol !== 'wss:' || url.username || url.password) throw new Error('Not a server address.');
  if (!url.port && url.protocol === 'ws:') url.port = '8787';
  return url.toString();
}
export function roomSocketUrl(server: string, room: string): string {
  const url = new URL(relayUrl(server)); url.pathname = `/room/${room}`; url.search = ''; url.hash = '';
  return url.toString();
}
export function roomsHttpUrl(server: string): string {
  const url = new URL(relayUrl(server)); url.protocol = url.protocol === 'wss:' ? 'https:' : 'http:'; url.pathname = '/rooms'; url.search = ''; url.hash = '';
  return url.toString();
}
