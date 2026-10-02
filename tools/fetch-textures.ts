/**
 * Fetches the CC0 terrain textures (Poly Haven, 1k JPG) listed in src/render/terrain/terrainTextures.ts into
 * public/textures/ and verifies each against its pinned SHA-256 (a mismatch aborts). The URLs were taken from
 * the Poly Haven API (https://api.polyhaven.com/files/<asset>), not guessed.
 *
 *   npx tsx tools/fetch-textures.ts
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { TERRAIN_TEXTURES } from '../src/render/terrain/terrainTextures';

const sha = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');

for (const t of TERRAIN_TEXTURES) {
  const out = join('public', t.file);
  if (existsSync(out) && sha(readFileSync(out)) === t.sha256) {
    console.log(`${t.id}: ${out} present and verified`);
    continue;
  }
  const res = await fetch(t.url);
  if (!res.ok) throw new Error(`${t.id}: HTTP ${res.status} for ${t.url}`);
  const buf = new Uint8Array(await res.arrayBuffer());
  const h = sha(buf);
  if (h !== t.sha256) throw new Error(`${t.id}: SHA-256 mismatch (${h} ≠ ${t.sha256})`);
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, buf);
  console.log(`${t.id}: wrote ${out} (${buf.length} bytes, verified)`);
}
