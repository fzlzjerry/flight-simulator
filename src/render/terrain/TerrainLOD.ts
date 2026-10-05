/**
 * Chunked quadtree terrain LOD on an infinite grid.
 *  - Chunks are keyed by (level, ix, iy) in absolute world coordinates → stable cache across frames.
 *  - Selection: around the camera, 3×3 root tiles, split while distance < SPLIT × size.
 *  - Generation: worker pool (shared height function), results cached (LRU).
 *  - While children are not ready, their parent stays visible (no holes).
 *  - Positions are re-based on the floating origin every frame (float32 only sees local offsets).
 */
import * as THREE from 'three';
import type { ChunkRequest, ChunkResult } from './terrain.worker';
import { terrainHeightRaw } from '../../world/terrainHeight';
import type { FloatingOrigin } from '../FloatingOrigin';

const ROOT = 409600; // m
const MAX_LEVEL = 10; // 400 m chunks
const RES = 48;
const SPLIT = 2.3;
const R_EARTH = 6371000;

interface Chunk {
  key: string;
  level: number;
  n0: number;
  e0: number;
  size: number;
  mesh: THREE.Mesh | null;
  pending: boolean;
  lastUsed: number;
  minH: number;
  maxH: number;
  baseRadius: number;
}

export class TerrainLOD {
  readonly group = new THREE.Group();
  private readonly chunks = new Map<string, Chunk>();
  private readonly workers: Worker[] = [];
  private nextWorker = 0;
  private readonly queue: ChunkRequest[] = [];
  private inFlight = 0;
  private readonly index: THREE.BufferAttribute;
  private frame = 0;
  private readonly selected: Chunk[] = [];
  maxCached = 900;
  /** stats */
  visibleCount = 0;
  triangles = 0;

  constructor(
    readonly material: THREE.Material,
    workerCount = Math.min(4, Math.max(2, (navigator.hardwareConcurrency || 4) - 2)),
  ) {
    for (let i = 0; i < workerCount; i++) {
      const w = new Worker(new URL('./terrain.worker.ts', import.meta.url), { type: 'module' });
      w.onmessage = (ev: MessageEvent<ChunkResult>) => this.onResult(ev.data);
      this.workers.push(w);
    }
    this.index = TerrainLOD.buildIndex(RES);
    this.group.name = 'terrain';
  }

  private static buildIndex(res: number): THREE.BufferAttribute {
    const v = res + 1;
    const idx: number[] = [];
    for (let j = 0; j < res; j++)
      for (let i = 0; i < res; i++) {
        const a = j * v + i,
          b = a + 1,
          c = a + v,
          d = c + 1;
        idx.push(a, b, c, b, d, c);
      }
    // skirts (both windings): edge order south, north, west, east (each v vertices)
    const base = v * v;
    const edge = (e: number, k: number) => base + e * v + k;
    const border = (e: number, k: number) => (e === 0 ? k : e === 1 ? (v - 1) * v + k : e === 2 ? k * v : k * v + v - 1);
    for (let e = 0; e < 4; e++)
      for (let k = 0; k < res; k++) {
        const a = border(e, k),
          b = border(e, k + 1),
          c = edge(e, k),
          d = edge(e, k + 1);
        idx.push(a, c, b, b, c, d, a, b, c, b, d, c);
      }
    return new THREE.Uint32BufferAttribute(idx, 1);
  }

  /** Queue a chunk for generation this frame (the queue is rebuilt every frame). */
  private request(c: Chunk, priority: number): void {
    if (c.mesh || c.pending) return;
    this.queue.push({ key: c.key, n0: c.n0, e0: c.e0, size: c.size, res: RES, priority } as ChunkRequest & { priority: number });
  }

  private pump(): void {
    const maxInFlight = this.workers.length * 3;
    // nearest / coarsest first so holes fill quickly
    (this.queue as (ChunkRequest & { priority: number })[]).sort((a, b) => a.priority - b.priority);
    while (this.inFlight < maxInFlight && this.queue.length) {
      const r = this.queue.shift()!;
      const c = this.chunks.get(r.key);
      if (!c || c.mesh || c.pending) continue;
      c.pending = true; // in flight
      this.workers[this.nextWorker].postMessage({ key: r.key, n0: r.n0, e0: r.e0, size: r.size, res: r.res });
      this.nextWorker = (this.nextWorker + 1) % this.workers.length;
      this.inFlight++;
    }
  }

  private onResult(r: ChunkResult): void {
    this.inFlight--;
    const c = this.chunks.get(r.key);
    // a chunk already built answers a second request (never evicted while pending, so this is a safeguard)
    if (!c || c.mesh) return;
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(r.positions, 3));
    geo.setAttribute('normal', new THREE.BufferAttribute(r.normals, 3));
    geo.setIndex(this.index);
    geo.computeBoundingSphere();
    const mesh = new THREE.Mesh(geo, this.material);
    mesh.receiveShadow = true;
    // placed (and its matrix composed) only while shown: up to ~900 cached chunks were re-composed every frame
    mesh.matrixAutoUpdate = false;
    mesh.visible = false;
    mesh.userData.chunk = c;
    c.mesh = mesh;
    c.pending = false;
    c.minH = r.minH;
    c.maxH = r.maxH;
    c.baseRadius = geo.boundingSphere!.radius;
    this.group.add(mesh);
  }

  private get(level: number, ix: number, iy: number): Chunk {
    const key = `${level}:${ix}:${iy}`;
    let c = this.chunks.get(key);
    if (!c) {
      const size = ROOT / 2 ** level;
      c = { key, level, n0: iy * size, e0: ix * size, size, mesh: null, pending: false, lastUsed: 0, minH: 0, maxH: 0, baseRadius: 0 };
      this.chunks.set(key, c);
    }
    return c;
  }

  /**
   * Select and display chunks for a camera at NED (camN, camE) and altitude camAlt.
   */
  update(camN: number, camE: number, camAlt: number, origin: FloatingOrigin): void {
    this.frame++;
    this.selected.length = 0;
    this.queue.length = 0;
    const rx = Math.floor(camE / ROOT),
      ry = Math.floor(camN / ROOT);
    const visit = (level: number, ix: number, iy: number): boolean => {
      // returns true if this subtree is fully drawable
      const c = this.get(level, ix, iy);
      c.lastUsed = this.frame;
      const size = c.size;
      const cn = c.n0 + size / 2,
        ce = c.e0 + size / 2;
      const dn = Math.max(Math.abs(camN - cn) - size / 2, 0);
      const de = Math.max(Math.abs(camE - ce) - size / 2, 0);
      const hEst = c.mesh ? Math.min(Math.max(camAlt, c.minH), c.maxH) : terrainHeightRaw(cn, ce);
      const dist = Math.hypot(dn, de, camAlt - hEst);
      if (level < MAX_LEVEL && dist < SPLIT * size) {
        const kids = [
          [ix * 2, iy * 2],
          [ix * 2 + 1, iy * 2],
          [ix * 2, iy * 2 + 1],
          [ix * 2 + 1, iy * 2 + 1],
        ];
        const before = this.selected.length;
        let all = true;
        for (const [kx, ky] of kids) all = visit(level + 1, kx, ky) && all;
        if (all) return true;
        // some descendant is missing: fall back to this chunk if it is ready
        if (c.mesh) {
          this.selected.length = before;
          this.selected.push(c);
          return true;
        }
        this.request(c, level * 1e7 + dist);
        return false;
      }
      if (c.mesh) {
        this.selected.push(c);
        return true;
      }
      this.request(c, level * 1e7 + dist);
      return false;
    };
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) visit(0, rx + dx, ry + dy);
    // sort requests near-first (queue entries were pushed in DFS order; good enough), then pump
    this.pump();

    // visibility + floating origin placement. Chunks wholly below the horizon (their top hidden by the curvature
    // the vertex shader applies: visible only within √(2R·h_cam) + √(2R·h_top)) are not drawn — ~10 % of the
    // chunks in view at 3 km, more lower down
    for (const c of this.chunks.values()) if (c.mesh) c.mesh.visible = false;
    let tris = 0, shown = 0;
    const horizon = Math.sqrt(2 * R_EARTH * Math.max(camAlt, 1));
    for (const c of this.selected) {
      const m = c.mesh!;
      const dn = Math.max(Math.abs(camN - (c.n0 + c.size / 2)) - c.size / 2, 0), de = Math.max(Math.abs(camE - (c.e0 + c.size / 2)) - c.size / 2, 0);
      if (Math.hypot(dn, de) > horizon + Math.sqrt(2 * R_EARTH * Math.max(c.maxH, 0))) continue;
      shown++;
      m.visible = true;
      origin.place(c.n0, c.e0, 0, m.position);
      m.updateMatrix();
      // conservative bounding sphere growth for the curvature drop at the chunk's far edge
      const far = Math.hypot(camN - (c.n0 + c.size / 2), camE - (c.e0 + c.size / 2)) + c.size;
      m.geometry.boundingSphere!.radius = c.baseRadius + (far * far) / (2 * R_EARTH);
      tris += RES * RES * 2;
    }
    this.visibleCount = shown;
    this.triangles = tris;
    if (this.chunks.size > this.maxCached) this.evict();
  }

  private evict(): void {
    // a chunk in a worker stays: dropped, a request for it again would send a second job and two meshes would come back
    const old = [...this.chunks.values()].filter((c) => !c.pending && c.lastUsed < this.frame - 2).sort((a, b) => a.lastUsed - b.lastUsed);
    for (const c of old.slice(0, this.chunks.size - this.maxCached + 100)) {
      if (c.mesh) {
        this.group.remove(c.mesh);
        // the index buffer is every chunk's: disposing it with the geometry re-uploaded it on the next frame
        c.mesh.geometry.setIndex(null);
        c.mesh.geometry.dispose();
      }
      this.chunks.delete(c.key);
    }
  }

  dispose(): void {
    for (const w of this.workers) w.terminate();
  }
}
