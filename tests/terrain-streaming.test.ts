import * as THREE from 'three';
import { afterEach, expect, it, vi } from 'vitest';
import { FloatingOrigin } from '../src/render/FloatingOrigin';
import { TerrainLOD } from '../src/render/terrain/TerrainLOD';
import type { ChunkRequest, ChunkResult } from '../src/render/terrain/terrain.worker';

class TileWorker {
  readonly pending: ChunkRequest[] = [];
  onmessage!: (ev: { data: ChunkResult }) => void;
  postMessage(tile: ChunkRequest) { this.pending.push(tile); }
  finish() {
    const { key } = this.pending.shift()!;
    this.onmessage({ data: { key, positions: new Float32Array(3), normals: new Float32Array(3), minH: 15, maxH: 15 } });
  }
  terminate() { this.pending.length = 0; }
}
afterEach(() => vi.unstubAllGlobals());

it('keeps refining the apron between renders, bounded by the in-flight budget and the latest view', () => {
  const worker = new TileWorker();
  vi.stubGlobal('Worker', class { constructor() { return worker; } });
  const lod = new TerrainLOD(new THREE.MeshBasicMaterial(), 1);
  const origin = new FloatingOrigin();
  origin.set(1310, 255, -25);
  lod.update(origin.n, origin.e, -origin.d, origin);
  expect(worker.pending).toHaveLength(3);
  const seen = new Set<string>();
  for (let i = 0; i < 200 && worker.pending.length; ++i) {
    const tile = worker.pending[0];
    expect(seen.has(tile.key)).toBe(false);
    seen.add(tile.key);
    worker.finish();
    expect(worker.pending.length).toBeLessThanOrEqual(3);
  }
  lod.update(origin.n, origin.e, -origin.d, origin);
  const apron = lod.group.children.find(mesh => {
    const c = mesh.userData.chunk;
    return mesh.visible && c.n0 <= 1316 && c.n0 + c.size > 1316 && c.e0 <= 283 && c.e0 + c.size > 283;
  });
  expect(apron?.userData.chunk.level ?? 0).toBeGreaterThanOrEqual(3);
  origin.set(900000, 900000, -100);
  lod.update(origin.n, origin.e, -origin.d, origin);
  worker.finish();
  const next = worker.pending.at(-1)!;
  expect(next.n0).toBeGreaterThan(400000);
  expect(next.e0).toBeGreaterThan(400000);
  lod.dispose();
});
