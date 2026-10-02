/**
 * Minimal glTF 2.0 binary (GLB) writer — nodes, meshes, PBR materials, embedded textures.
 * No dependencies (three.js' GLTFExporter needs canvas/FileReader and does not run in Node).
 *
 * Layout: one buffer (the GLB BIN chunk); one bufferView per accessor / image, each starting on a
 * 4-byte boundary. Spec: https://registry.khronos.org/glTF/specs/2.0/glTF-2.0.html
 */

export type Vec3 = [number, number, number];
export type Vec4 = [number, number, number, number];

const GL_FLOAT = 5126;
const GL_UNSIGNED_SHORT = 5123;
const GL_UNSIGNED_INT = 5125;
const GL_ARRAY_BUFFER = 34962;
const GL_ELEMENT_ARRAY_BUFFER = 34963;
export const GL_REPEAT = 10497;
export const GL_CLAMP_TO_EDGE = 33071;
export const GL_LINEAR = 9729;
export const GL_LINEAR_MIPMAP_LINEAR = 9987;

export interface NodeDef {
  name?: string;
  translation?: Vec3;
  rotation?: Vec4;
  scale?: Vec3;
  /** column-major 4×4; mutually exclusive with TRS */
  matrix?: number[];
  children?: number[];
  mesh?: number;
  extras?: Record<string, unknown>;
}

export interface PrimitiveInput {
  positions: Float32Array;
  normals?: Float32Array;
  uvs?: Float32Array;
  indices: Uint32Array;
  material?: number;
}

export interface MaterialDef {
  name?: string;
  pbrMetallicRoughness?: {
    baseColorFactor?: Vec4;
    baseColorTexture?: { index: number; texCoord?: number };
    metallicFactor?: number;
    roughnessFactor?: number;
  };
  emissiveFactor?: Vec3;
  alphaMode?: 'OPAQUE' | 'BLEND' | 'MASK';
  alphaCutoff?: number;
  doubleSided?: boolean;
  extras?: Record<string, unknown>;
}

export interface SamplerDef {
  magFilter?: number;
  minFilter?: number;
  wrapS?: number;
  wrapT?: number;
}

interface BufferView {
  buffer: 0;
  byteOffset: number;
  byteLength: number;
  target?: number;
}

interface Accessor {
  bufferView: number;
  componentType: number;
  count: number;
  type: 'SCALAR' | 'VEC2' | 'VEC3' | 'VEC4';
  min?: number[];
  max?: number[];
}

const align4 = (n: number) => (n + 3) & ~3;

export class GlbBuilder {
  readonly nodes: NodeDef[] = [];
  readonly meshes: { name?: string; primitives: Record<string, unknown>[] }[] = [];
  readonly materials: MaterialDef[] = [];
  readonly images: { name?: string; mimeType: string; bufferView: number }[] = [];
  readonly textures: { sampler?: number; source: number; name?: string }[] = [];
  readonly samplers: SamplerDef[] = [];
  private readonly accessors: Accessor[] = [];
  private readonly bufferViews: BufferView[] = [];
  private readonly chunks: Uint8Array[] = [];
  private byteLength = 0;
  private scene: { name?: string; nodes: number[] } = { nodes: [] };
  stats = { triangles: 0, vertices: 0 };

  constructor(private readonly asset: { generator: string; copyright?: string; extras?: Record<string, unknown> }) {}

  private addBufferView(bytes: Uint8Array, target?: number): number {
    const view: BufferView = { buffer: 0, byteOffset: this.byteLength, byteLength: bytes.byteLength };
    if (target !== undefined) view.target = target;
    this.chunks.push(bytes);
    this.byteLength += bytes.byteLength;
    const pad = align4(this.byteLength) - this.byteLength;
    if (pad) {
      this.chunks.push(new Uint8Array(pad));
      this.byteLength += pad;
    }
    this.bufferViews.push(view);
    return this.bufferViews.length - 1;
  }

  private addAccessor(data: Float32Array | Uint16Array | Uint32Array, type: Accessor['type'], target: number, minMax = false): number {
    const bytes = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
    const bv = this.addBufferView(bytes, target);
    const comps = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4 }[type];
    const acc: Accessor = {
      bufferView: bv,
      componentType: data instanceof Float32Array ? GL_FLOAT : data instanceof Uint16Array ? GL_UNSIGNED_SHORT : GL_UNSIGNED_INT,
      count: data.length / comps,
      type,
    };
    if (minMax) {
      const mn = new Array<number>(comps).fill(Infinity);
      const mx = new Array<number>(comps).fill(-Infinity);
      for (let i = 0; i < data.length; i += comps)
        for (let c = 0; c < comps; c++) {
          const v = data[i + c];
          if (v < mn[c]) mn[c] = v;
          if (v > mx[c]) mx[c] = v;
        }
      acc.min = mn;
      acc.max = mx;
    }
    this.accessors.push(acc);
    return this.accessors.length - 1;
  }

  addNode(n: NodeDef): number {
    this.nodes.push(n);
    return this.nodes.length - 1;
  }

  addMesh(name: string | undefined, prims: PrimitiveInput[]): number {
    const primitives = prims.map((p) => {
      const nVert = p.positions.length / 3;
      const attributes: Record<string, number> = { POSITION: this.addAccessor(p.positions, 'VEC3', GL_ARRAY_BUFFER, true) };
      if (p.normals) attributes.NORMAL = this.addAccessor(p.normals, 'VEC3', GL_ARRAY_BUFFER);
      if (p.uvs) attributes.TEXCOORD_0 = this.addAccessor(p.uvs, 'VEC2', GL_ARRAY_BUFFER);
      // 65535 is the primitive-restart value and is not allowed as an index in glTF
      const idx = nVert < 65535 ? Uint16Array.from(p.indices) : p.indices;
      const prim: Record<string, unknown> = { attributes, indices: this.addAccessor(idx, 'SCALAR', GL_ELEMENT_ARRAY_BUFFER, true), mode: 4 };
      if (p.material !== undefined) prim.material = p.material;
      this.stats.triangles += p.indices.length / 3;
      this.stats.vertices += nVert;
      return prim;
    });
    this.meshes.push(name ? { name, primitives } : { primitives });
    return this.meshes.length - 1;
  }

  addMaterial(m: MaterialDef): number {
    this.materials.push(m);
    return this.materials.length - 1;
  }

  addSampler(s: SamplerDef): number {
    this.samplers.push(s);
    return this.samplers.length - 1;
  }

  addImage(name: string | undefined, mimeType: 'image/png' | 'image/jpeg', data: Uint8Array): number {
    const bufferView = this.addBufferView(data);
    this.images.push(name ? { name, mimeType, bufferView } : { mimeType, bufferView });
    return this.images.length - 1;
  }

  addTexture(source: number, sampler?: number, name?: string): number {
    const t: { sampler?: number; source: number; name?: string } = { source };
    if (sampler !== undefined) t.sampler = sampler;
    if (name) t.name = name;
    this.textures.push(t);
    return this.textures.length - 1;
  }

  setScene(nodes: number[], name?: string): void {
    this.scene = name ? { name, nodes } : { nodes };
  }

  /** The glTF JSON document (for inspection/tests). */
  json(): Record<string, unknown> {
    const j: Record<string, unknown> = {
      asset: { version: '2.0', ...this.asset },
      scene: 0,
      scenes: [this.scene],
      nodes: this.nodes,
    };
    const put = (k: string, v: unknown[]) => {
      if (v.length) j[k] = v;
    };
    put('meshes', this.meshes);
    put('materials', this.materials);
    put('textures', this.textures);
    put('images', this.images);
    put('samplers', this.samplers);
    put('accessors', this.accessors);
    put('bufferViews', this.bufferViews);
    if (this.byteLength) j.buffers = [{ byteLength: this.byteLength }];
    return j;
  }

  toGlb(): Uint8Array {
    const enc = new TextEncoder();
    let jsonBytes = enc.encode(JSON.stringify(this.json()));
    const jsonPadded = align4(jsonBytes.byteLength);
    if (jsonPadded !== jsonBytes.byteLength) {
      const p = new Uint8Array(jsonPadded).fill(0x20); // JSON chunk is padded with spaces
      p.set(jsonBytes);
      jsonBytes = p;
    }
    const binLen = this.byteLength; // already 4-byte aligned (zero padded)
    const total = 12 + 8 + jsonBytes.byteLength + (binLen ? 8 + binLen : 0);
    const out = new Uint8Array(total);
    const dv = new DataView(out.buffer);
    dv.setUint32(0, 0x46546c67, true); // 'glTF'
    dv.setUint32(4, 2, true);
    dv.setUint32(8, total, true);
    dv.setUint32(12, jsonBytes.byteLength, true);
    dv.setUint32(16, 0x4e4f534a, true); // 'JSON'
    out.set(jsonBytes, 20);
    if (binLen) {
      let o = 20 + jsonBytes.byteLength;
      dv.setUint32(o, binLen, true);
      dv.setUint32(o + 4, 0x004e4942, true); // 'BIN\0'
      o += 8;
      for (const c of this.chunks) {
        out.set(c, o);
        o += c.byteLength;
      }
    }
    return out;
  }
}
