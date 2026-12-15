/**
 * Procedural missile models from their data (body with seeker dome or radome, marking bands, boat-tail and nozzle,
 * wiring raceway, fin sets — lattice fins as a frame and grid), built in the
 * body frame of whatever carries them (x forward, y right, z down) and centred on the missile's middle. Geometry is
 * made once per weapon type and shared.
 */
import * as THREE from 'three';
import type { EquipmentData, MissileData } from '../../sim/data/weaponSchema';
import { markShared } from '../dispose';
import { STORE_MODELS, privateModel } from '../privateModels';

const equipmentGeometry = new Map<string, THREE.BufferGeometry>();
const equipmentMaterial = markShared(new THREE.MeshStandardMaterial({ color: 0x959e9e, roughness: 0.6, metalness: 0.15 }));
let podGeometry: THREE.BufferGeometry | null = null, podWindow: THREE.BufferGeometry | null = null;
const podGlass = markShared(new THREE.MeshStandardMaterial({ color: 0x1c2a30, roughness: 0.08, metalness: 0.9 }));
/**
 * A targeting pod of the Sniper kind (2.4 m, Ø 0.3 m), centred: the body with its rounded tail, the seeker head at the
 * nose with its faceted window looking down and ahead, the adapter on top that hangs it from the station.
 */
export function targetingPodMesh(modelKey = 'tgp'): THREE.Object3D {
  const real = STORE_MODELS[modelKey] ? privateModel(STORE_MODELS[modelKey]) : null;
  if (real) {
    const g = new THREE.Group(); g.name = `equipment:${modelKey}`; g.add(real);
    return g;
  }
  if (!podGeometry || !podWindow) {
    const lathe = (profile: [number, number][], segments: number) => {
      const g = new THREE.LatheGeometry(profile.map(([x, r]) => new THREE.Vector2(Math.max(r, 0.005), x)), segments);
      g.rotateZ(-Math.PI / 2); return g;
    };
    const body = lathe([[-1.2, 0.05], [-1.14, 0.12], [-1.02, 0.15], [0.84, 0.15], [0.86, 0.14], [0.88, 0.15], [1.02, 0.15], [1.12, 0.12], [1.19, 0.05]], 18);
    const adapter = new THREE.BoxGeometry(0.95, 0.12, 0.16).translate(-0.1, 0, -0.22);
    const fins = [-1, 1].map((s) => new THREE.BoxGeometry(0.3, 0.01, 0.07).translate(-0.95, s * 0.15, -0.04));
    podGeometry = markShared(merge([body, adapter, ...fins]));
    podWindow = markShared(new THREE.BoxGeometry(0.15, 0.15, 0.012));
  }
  const g = new THREE.Group(); g.name = 'equipment:targeting-pod';
  const body = new THREE.Mesh(podGeometry, equipmentMaterial); body.castShadow = true; g.add(body);
  const window = new THREE.Mesh(podWindow, podGlass); window.position.set(1.06, 0, 0.11); window.rotation.y = 0.7; g.add(window);
  return g;
}

/** A pod (a capsule) or a drop tank (a lathe of pointed ogive nose and tail with tail fins), on its pylon. */
export function equipmentMesh(data: EquipmentData, pylon_m?: number): THREE.Object3D {
  const r = data.diameter_m / 2, L = data.length_m;
  const real = STORE_MODELS[data.id] ? privateModel(STORE_MODELS[data.id]) : null;
  if (real) {
    const g = new THREE.Group(); g.name = `equipment:${data.id}`; g.add(real);
    if (pylon_m && pylon_m > 0) addStorePylon(g, L * 0.45, r, pylon_m);
    return g;
  }
  let geometry = equipmentGeometry.get(data.id);
  if (!geometry) {
    if (data.role === 'fuel') {
      // the profile along x: a long ogive nose (35 %), the parallel middle, a shorter tail cone to a small cap
      const pts: THREE.Vector2[] = [];
      for (let i = 0; i <= 24; i++) {
        const x = (i / 24) * L, nose = 0.35 * L, tail = 0.28 * L;
        const radius = x < nose ? r * Math.sqrt(1 - (1 - x / nose) ** 2) : x > L - tail ? r * (0.18 + 0.82 * Math.sqrt(1 - ((x - (L - tail)) / tail) ** 2)) : r;
        pts.push(new THREE.Vector2(Math.max(radius, 0.005), L / 2 - x));
      }
      const body = new THREE.LatheGeometry(pts.reverse(), 18); body.rotateZ(-Math.PI / 2); // laid tail to nose: faces out
      const fins = [0, Math.PI / 2].map((a) => { const f = new THREE.BoxGeometry(L * 0.14, r * 2.6, 0.02); f.rotateX(a); f.translate(-L * 0.4, 0, 0); return f; });
      geometry = merge([body, ...fins]);
    } else {
      geometry = new THREE.CapsuleGeometry(r, Math.max(0.01, L - data.diameter_m), 4, 12);
      geometry.rotateZ(Math.PI / 2);
    }
    equipmentGeometry.set(data.id, markShared(geometry));
  }
  const mesh = new THREE.Mesh(geometry, equipmentMaterial); mesh.name = `equipment:${data.id}`; mesh.castShadow = true;
  if (!pylon_m || pylon_m <= 0) return mesh;
  const g = new THREE.Group(); g.add(mesh);
  addStorePylon(g, L * 0.45, r, pylon_m);
  return g;
}

function addStorePylon(g: THREE.Group, length: number, radius: number, pylon_m: number): void {
  const key = `${length.toFixed(3)}:${pylon_m.toFixed(3)}`;
  let pg = pylonGeometry.get(key);
  if (!pg) pylonGeometry.set(key, (pg = markShared(new THREE.BoxGeometry(length, 0.07, pylon_m))));
  const py = new THREE.Mesh(pg, pylonMaterial); py.name = 'store-pylon';
  py.position.set(0.05 * length, 0, -(radius + pylon_m / 2)); py.castShadow = true; g.add(py);
}

/** An empty mounted external pylon remaining on the wing after releasing its store. */
export function emptyPylonMesh(pylon_m: number, length_m = 1.4): THREE.Object3D {
  const g = new THREE.Group(); g.name = 'empty-pylon';
  addStorePylon(g, Math.max(0.6, length_m), 0.06, Math.max(0.12, pylon_m));
  return g;
}

/** A multi-store adapter rack (TER-9A, BRU-57, BRU-61, LAU-88, Sidekick, MBD3) with optional pylon above it. */
export function rackMesh(rackId: string, pylon_m?: number): THREE.Object3D {
  const g = new THREE.Group(); g.name = `rack:${rackId}`;
  const modelKey = `rack:${rackId}`;
  const real = STORE_MODELS[modelKey] ? privateModel(STORE_MODELS[modelKey]) : null;
  if (real) {
    g.add(real);
  } else {
    const key = `rack-body:${rackId}`;
    let geo = equipmentGeometry.get(key);
    if (!geo) {
      const dims: Record<string, [number, number, number]> = {
        ter: [1.85, 0.24, 0.16],
        bru57: [1.25, 0.56, 0.14],
        bru61: [2.15, 0.42, 0.14],
        lau88: [2.10, 0.54, 0.16],
        sidekick: [1.60, 0.28, 0.10],
        mbd3: [1.80, 0.48, 0.16],
      };
      const [lx, ly, lz] = dims[rackId] ?? [1.5, 0.36, 0.14];
      geo = markShared(new THREE.BoxGeometry(lx, ly, lz));
      equipmentGeometry.set(key, geo);
    }
    const mesh = new THREE.Mesh(geo, pylonMaterial);
    mesh.castShadow = true; mesh.receiveShadow = true;
    g.add(mesh);
  }
  if (pylon_m && pylon_m > 0) addStorePylon(g, 1.35, 0.09, pylon_m);
  return g;
}

type Fin = MissileData['fins']['tail'];

const cache = new Map<string, { body: THREE.BufferGeometry; fins: THREE.BufferGeometry; material: THREE.MeshStandardMaterial; dome: THREE.BufferGeometry | null }>();
const finMaterial = markShared(new THREE.MeshStandardMaterial({ color: 0xb9bcbf, roughness: 0.55, metalness: 0.2 }));
const pylonMaterial = markShared(new THREE.MeshStandardMaterial({ color: 0x8d9296, roughness: 0.6, metalness: 0.15 }));
/** pylons by size: the stores are rebuilt on every launch */
const pylonGeometry = new Map<string, THREE.BufferGeometry>();

function merge(parts: THREE.BufferGeometry[]): THREE.BufferGeometry {
  // non-indexed concatenation (positions + normals), enough for these simple shapes
  const geos = parts.map((g) => (g.index ? g.toNonIndexed() : g));
  let n = 0;
  for (const g of geos) n += g.getAttribute('position').count;
  const pos = new Float32Array(n * 3),
    nor = new Float32Array(n * 3);
  let o = 0;
  for (const g of geos) {
    if (!g.getAttribute('normal')) g.computeVertexNormals();
    pos.set(g.getAttribute('position').array as Float32Array, o * 3);
    nor.set(g.getAttribute('normal').array as Float32Array, o * 3);
    o += g.getAttribute('position').count;
  }
  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  out.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
  return out;
}

/** one fin's planform in its own plane (x along the body, y outward), extruded thin */
function finPlate(f: Fin, r: number, L: number): THREE.BufferGeometry {
  const x0 = L / 2 - f.x_m; // root leading edge (body x, forward positive)
  const sweep = (f.rootChord_m - f.tipChord_m) * 0.75;
  const s = new THREE.Shape();
  s.moveTo(x0, r);
  s.lineTo(x0 - f.rootChord_m, r);
  s.lineTo(x0 - sweep - f.tipChord_m, r + f.span_m);
  s.lineTo(x0 - sweep, r + f.span_m);
  s.closePath();
  const g = new THREE.ExtrudeGeometry(s, { depth: 0.006, bevelEnabled: false });
  g.translate(0, 0, -0.003);
  return g;
}

/**
 * A lattice fin: a box frame facing the flow (its depth along the body is the chord), outward × across, with a grid
 * of cells — thin bars across at four heights, and three outward bars.
 */
function latticeFin(f: Fin, r: number, L: number): THREE.BufferGeometry {
  const xc = L / 2 - f.x_m - f.rootChord_m / 2;
  const d = f.rootChord_m,
    w = 0.85 * f.span_m,
    t = 0.007;
  const bars: THREE.BufferGeometry[] = [];
  for (const k of [0, 0.33, 0.66, 1]) {
    const b = new THREE.BoxGeometry(d, t, w);
    b.translate(xc, r + k * f.span_m, 0);
    bars.push(b);
  }
  for (const z of [-w / 2, 0, w / 2]) {
    const b = new THREE.BoxGeometry(d, f.span_m, t);
    b.translate(xc, r + f.span_m / 2, z);
    bars.push(b);
  }
  return merge(bars);
}

function finSet(f: Fin | undefined, r: number, L: number, roll0: number): THREE.BufferGeometry[] {
  if (!f) return [];
  const out: THREE.BufferGeometry[] = [];
  for (let i = 0; i < f.count; i++) {
    const g = f.lattice ? latticeFin(f, r, L) : finPlate(f, r, L);
    // the fin plane is x–y (outward along +y); roll it about the body x axis into place
    g.rotateX(roll0 + (i * 2 * Math.PI) / f.count);
    out.push(g);
  }
  return out;
}

/**
 * The body as one lathe from the nozzle to the nose, coloured per vertex: the paint, the data's marking bands (US
 * missiles: yellow warhead, brown rocket motor), a slightly darker radome on radar missiles, a dark boat-tail and
 * nozzle. Infrared missiles end in a seeker collar and a glass dome (its own mesh); radar missiles in a tangent ogive.
 */
function bodyLathe(w: MissileData): { body: THREE.BufferGeometry; dome: THREE.BufferGeometry | null } {
  const L = w.length_m,
    r = w.diameter_m / 2;
  const ir = w.seekerType === 'ir';
  const paint = new THREE.Color(w.colour);
  const radome = paint.clone().multiplyScalar(0.86);
  const dark = new THREE.Color(0x2c2e30);
  const nozzleIn = new THREE.Color(0x0c0c0c);
  // profile (radius, distance from the tail) with a colour per point; a repeated x makes a sharp colour edge
  const prof: { r: number; x: number; c: THREE.Color }[] = [];
  const at = (rr: number, x: number, c: THREE.Color) => prof.push({ r: rr, x, c });
  const tailCone = 0.06 * L;
  // nozzle: a recessed dark cone, its lip, then the boat-tail out to the body radius
  at(0.0, 0.04 * L, nozzleIn);
  at(0.55 * r, 0.01 * L, nozzleIn);
  at(0.62 * r, 0, dark);
  at(0.8 * r, 0, dark);
  at(0.9 * r, tailCone * 0.6, dark);
  at(r, tailCone, paint);
  // the cylinder with its marking bands
  const noseL = ir ? 0.55 * w.diameter_m : Math.min(2.6 * w.diameter_m, 0.3 * L);
  const cylEnd = L - noseL;
  const bands = [...(w.bands ?? [])].map((b) => ({ from: L - b.to_m, to: L - b.from_m, c: new THREE.Color(b.colour) })).sort((a, b) => a.from - b.from);
  let x = tailCone;
  for (const b of bands) {
    if (b.from <= x || b.to >= cylEnd) continue;
    at(r, b.from, paint);
    at(r * 1.004, b.from, b.c);
    at(r * 1.004, b.to, b.c);
    at(r, b.to, paint);
    x = b.to;
  }
  at(r, cylEnd, paint);
  let dome: THREE.BufferGeometry | null = null;
  if (ir) {
    // seeker collar tapering to the dome
    at(r, cylEnd, radome);
    at(0.86 * r, L - 0.18 * w.diameter_m, radome);
    const rd = 0.78 * r;
    at(rd, L - 0.18 * w.diameter_m, radome);
    at(0, L - 0.18 * w.diameter_m, radome);
    const g = new THREE.SphereGeometry(rd, 20, 10, 0, Math.PI * 2, 0, Math.PI / 2);
    g.rotateZ(-Math.PI / 2); // pole (+y) → +x
    g.translate(L / 2 - 0.18 * w.diameter_m, 0, 0);
    dome = g;
  } else {
    for (let i = 0; i <= 14; i++) {
      const t = i / 14;
      // tangent ogive: radius vs distance from the base, rounding to a small tip
      const rr = r * Math.sqrt(Math.max(0, 1 - t * t)) * (1 - 0.04 * t);
      at(i === 14 ? 0 : Math.max(rr, 0.04 * r), cylEnd + noseL * t, radome);
    }
  }
  // lathe: points (radius, height) about +y; then +y → +x and centred
  const pts = prof.map((p) => new THREE.Vector2(p.r, p.x));
  const g = new THREE.LatheGeometry(pts, 24);
  const seg = 24 + 1;
  const col = new Float32Array(g.getAttribute('position').count * 3);
  for (let i = 0; i < seg; i++) {
    for (let j = 0; j < prof.length; j++) {
      const c = prof[j].c;
      col.set([c.r, c.g, c.b], (i * prof.length + j) * 3);
    }
  }
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  g.rotateZ(-Math.PI / 2);
  g.translate(-L / 2, 0, 0);
  return { body: g, dome };
}

const domeMaterial = markShared(new THREE.MeshStandardMaterial({ color: 0x1a1d24, roughness: 0.04, metalness: 0.3, envMapIntensity: 1.6 }));

function parts(w: MissileData) {
  let c = cache.get(w.id);
  if (c) return c;
  const L = w.length_m,
    r = w.diameter_m / 2;
  const { body, dome } = bodyLathe(w);
  // wiring raceway along the top, between the X-arranged fins, from behind the seeker to the tail fins
  const raceway = new THREE.BoxGeometry(0.62 * L, 0.028, 0.014);
  raceway.translate(-0.06 * L, 0, -(r + 0.006));
  const colour = new THREE.Color(w.colour).multiplyScalar(0.94);
  const rc = new Float32Array(raceway.toNonIndexed().getAttribute('position').count * 3);
  for (let i = 0; i < rc.length; i += 3) rc.set([colour.r, colour.g, colour.b], i);
  const rw = raceway.toNonIndexed();
  rw.setAttribute('color', new THREE.BufferAttribute(rc, 3));
  const bodyGeo = mergeColoured([body.index ? body.toNonIndexed() : body, rw]);
  // fins in an X (45°) arrangement: they clear the launch rail and the bay walls
  const fins = merge([...finSet(w.fins.tail, r, L, Math.PI / 4), ...finSet(w.fins.mid, r, L, Math.PI / 4), ...finSet(w.fins.canard, r, L, Math.PI / 4)]);
  const material = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.45, metalness: 0.05 });
  c = { body: markShared(bodyGeo), fins: markShared(fins), material: markShared(material), dome: dome && markShared(dome) };
  cache.set(w.id, c);
  return c;
}

function mergeColoured(parts: THREE.BufferGeometry[]): THREE.BufferGeometry {
  const out = merge(parts);
  let n = 0;
  for (const g of parts) n += g.getAttribute('position').count;
  const col = new Float32Array(n * 3);
  let o = 0;
  for (const g of parts) {
    col.set(g.getAttribute('color').array as Float32Array, o * 3);
    o += g.getAttribute('position').count;
  }
  out.setAttribute('color', new THREE.BufferAttribute(col, 3));
  return out;
}

/** A missile (with its pylon when the station draws one), centred on the station point. */
export function missileMesh(w: MissileData, pylon_m?: number): THREE.Object3D {
  const real = STORE_MODELS[w.id] ? privateModel(STORE_MODELS[w.id]) : null;
  if (real) {
    const g = new THREE.Group(); g.name = `store:${w.id}`; g.add(real);
    if (pylon_m && pylon_m > 0) addStorePylon(g, Math.min(0.55 * w.length_m, 2.2), w.diameter_m / 2, pylon_m);
    return g;
  }
  const p = parts(w);
  const g = new THREE.Group();
  g.name = `store:${w.id}`;
  const body = new THREE.Mesh(p.body, p.material);
  const fins = new THREE.Mesh(p.fins, finMaterial);
  const meshes = [body, fins];
  if (p.dome) meshes.push(new THREE.Mesh(p.dome, domeMaterial));
  for (const m of meshes) {
    m.castShadow = true;
    m.receiveShadow = true;
    g.add(m);
  }
  if (pylon_m && pylon_m > 0) {
    const r = w.diameter_m / 2;
    // the pylon and its launch rail above the missile (z up is negative)
    const length = Math.min(0.55 * w.length_m, 2.2);
    const key = `${length}:${pylon_m}`;
    let geometry = pylonGeometry.get(key);
    if (!geometry) pylonGeometry.set(key, (geometry = markShared(new THREE.BoxGeometry(length, 0.07, pylon_m))));
    const py = new THREE.Mesh(geometry, pylonMaterial);
    py.position.set(0.05 * w.length_m, 0, -(r + pylon_m / 2));
    py.castShadow = true;
    g.add(py);
  }
  return g;
}
