/** Stateless game randomness: extra contacts and render frames never consume another system's samples. */
export function seededSample(seed: number, domain: string, entityId: number, contactId: number, sampleIndex: number): number {
  let h = seed >>> 0;
  for (let i = 0; i < domain.length; i++) h = Math.imul(h ^ domain.charCodeAt(i), 16777619);
  for (const value of [entityId, contactId, sampleIndex]) {
    h = Math.imul(h ^ value, 0x45d9f3b);
    h = Math.imul(h ^ h >>> 16, 0x45d9f3b);
    h ^= h >>> 16;
  }
  return (h >>> 0) / 4294967296;
}
