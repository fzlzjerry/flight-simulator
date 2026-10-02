/// <reference lib="webworker" />
/**
 * Terrain chunk generator (Web Worker). Samples the shared, deterministic height function on a
 * (RES+1)² grid plus a one-sample border for normals, and emits positions/normals with skirts.
 * Vertex layout (three axes, local to the chunk's south-west corner): x = east − e0, y = height, z = −(north − n0).
 */
import { terrainHeightRaw } from '../../world/terrainHeight';

export interface ChunkRequest {
  key: string;
  n0: number; // south-west corner, north (m)
  e0: number; // south-west corner, east (m)
  size: number; // m
  res: number; // quads per side
}

export interface ChunkResult {
  key: string;
  positions: Float32Array;
  normals: Float32Array;
  minH: number;
  maxH: number;
}

function build(req: ChunkRequest): ChunkResult {
  const { n0, e0, size, res } = req;
  const step = size / res;
  const g = res + 3; // border of 1 on each side
  const H = new Float64Array(g * g);
  let minH = Infinity,
    maxH = -Infinity;
  for (let j = 0; j < g; j++) {
    const n = n0 + (j - 1) * step;
    for (let i = 0; i < g; i++) {
      const e = e0 + (i - 1) * step;
      const h = terrainHeightRaw(n, e);
      H[j * g + i] = h;
      if (i > 0 && i < g - 1 && j > 0 && j < g - 1) {
        if (h < minH) minH = h;
        if (h > maxH) maxH = h;
      }
    }
  }
  const v = res + 1;
  const skirt = 4 * v;
  const count = v * v + skirt;
  const pos = new Float32Array(count * 3);
  const nor = new Float32Array(count * 3);
  for (let j = 0; j < v; j++) {
    for (let i = 0; i < v; i++) {
      const k = (j + 1) * g + (i + 1);
      const h = H[k];
      // normal from central differences: dh/de, dh/dn
      const dhde = (H[k + 1] - H[k - 1]) / (2 * step);
      const dhdn = (H[k + g] - H[k - g]) / (2 * step);
      // three axes: x = east, y = up, z = −north → tangent slopes: dh/dx = dhde, dh/dz = −dhdn
      let nx = -dhde,
        ny = 1,
        nz = dhdn;
      const l = Math.hypot(nx, ny, nz);
      nx /= l;
      ny /= l;
      nz /= l;
      const o = (j * v + i) * 3;
      pos[o] = i * step;
      pos[o + 1] = h;
      pos[o + 2] = -j * step;
      nor[o] = nx;
      nor[o + 1] = ny;
      nor[o + 2] = nz;
    }
  }
  // skirts: duplicate the border vertices, pushed down
  const drop = Math.max(10, size * 0.04);
  let s = v * v;
  const addSkirt = (i: number, j: number) => {
    const src = (j * v + i) * 3;
    const o = s * 3;
    pos[o] = pos[src];
    pos[o + 1] = pos[src + 1] - drop;
    pos[o + 2] = pos[src + 2];
    nor[o] = nor[src];
    nor[o + 1] = nor[src + 1];
    nor[o + 2] = nor[src + 2];
    s++;
  };
  for (let i = 0; i < v; i++) addSkirt(i, 0); // south edge
  for (let i = 0; i < v; i++) addSkirt(i, v - 1); // north edge
  for (let j = 0; j < v; j++) addSkirt(0, j); // west edge
  for (let j = 0; j < v; j++) addSkirt(v - 1, j); // east edge
  return { key: req.key, positions: pos, normals: nor, minH, maxH };
}

self.onmessage = (ev: MessageEvent<ChunkRequest>) => {
  const r = build(ev.data);
  (self as unknown as Worker).postMessage(r, [r.positions.buffer, r.normals.buffer]);
};
