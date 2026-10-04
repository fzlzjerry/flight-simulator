/**
 * Procedural missile models from their data (body, nose, fin sets — lattice fins as a frame and grid), built in the
 * body frame of whatever carries them (x forward, y right, z down) and centred on the missile's middle. Geometry is
 * made once per weapon type and shared.
 */
import * as THREE from 'three';
import type { EquipmentData, MissileData } from '../../sim/data/weaponSchema';

const equipmentGeometry = new Map<string, THREE.BufferGeometry>();
const equipmentMaterial = new THREE.MeshStandardMaterial({ color: 0x959e9e, roughness: 0.6, metalness: 0.15 });
export function equipmentMesh(data: EquipmentData): THREE.Object3D {
  let geometry = equipmentGeometry.get(data.id);
  if (!geometry) {
    geometry = new THREE.CapsuleGeometry(data.diameter_m / 2, Math.max(0.01, data.length_m - data.diameter_m), 4, 12);
    geometry.rotateZ(Math.PI / 2); equipmentGeometry.set(data.id, geometry);
  }
  const mesh = new THREE.Mesh(geometry, equipmentMaterial); mesh.name = `equipment:${data.id}`; mesh.castShadow = true; return mesh;
}

type Fin = MissileData['fins']['tail'];

const cache = new Map<string, { body: THREE.BufferGeometry; fins: THREE.BufferGeometry; material: THREE.MeshStandardMaterial }>();
const finMaterial = new THREE.MeshStandardMaterial({ color: 0xb9bcbf, roughness: 0.55, metalness: 0.2 });
const pylonMaterial = new THREE.MeshStandardMaterial({ color: 0x8d9296, roughness: 0.6, metalness: 0.15 });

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

function parts(w: MissileData) {
  let c = cache.get(w.id);
  if (c) return c;
  const L = w.length_m,
    r = w.diameter_m / 2;
  const noseL = Math.min(2.6 * w.diameter_m, 0.3 * L);
  // body: cylinder along x from the tail to the nose base; ogive nose (lathe)
  const body = new THREE.CylinderGeometry(r, r * 0.92, L - noseL, 20, 1, false);
  body.rotateZ(-Math.PI / 2); // y → x
  body.translate(-noseL / 2, 0, 0);
  const pts: THREE.Vector2[] = [];
  for (let i = 0; i <= 12; i++) {
    const t = i / 12;
    // tangent ogive profile: radius vs distance from the tip
    pts.push(new THREE.Vector2(r * Math.sqrt(Math.max(0, 1 - (1 - t) * (1 - t))), noseL * t));
  }
  const nose = new THREE.LatheGeometry(pts, 20);
  // the lathe turns about +y with the tip at y = 0: +y onto −x puts the base behind the tip; then the tip forward
  nose.rotateZ(Math.PI / 2);
  nose.translate(L / 2, 0, 0);
  const bodyGeo = merge([body, nose]);
  // fins in an X (45°) arrangement: they clear the launch rail and the bay walls
  const fins = merge([...finSet(w.fins.tail, r, L, Math.PI / 4), ...finSet(w.fins.mid, r, L, Math.PI / 4), ...finSet(w.fins.canard, r, L, Math.PI / 4)]);
  const material = new THREE.MeshStandardMaterial({ color: new THREE.Color(w.colour), roughness: 0.5, metalness: 0.1 });
  c = { body: bodyGeo, fins, material };
  cache.set(w.id, c);
  return c;
}

/** A missile (with its pylon when the station draws one), centred on the station point. */
export function missileMesh(w: MissileData, pylon_m?: number): THREE.Object3D {
  const p = parts(w);
  const g = new THREE.Group();
  g.name = `store:${w.id}`;
  const body = new THREE.Mesh(p.body, p.material);
  const fins = new THREE.Mesh(p.fins, finMaterial);
  for (const m of [body, fins]) {
    m.castShadow = true;
    m.receiveShadow = true;
    g.add(m);
  }
  if (pylon_m && pylon_m > 0) {
    const r = w.diameter_m / 2;
    // the pylon and its launch rail above the missile (z up is negative)
    const py = new THREE.Mesh(new THREE.BoxGeometry(Math.min(0.55 * w.length_m, 2.2), 0.07, pylon_m), pylonMaterial);
    py.position.set(0.05 * w.length_m, 0, -(r + pylon_m / 2));
    py.castShadow = true;
    g.add(py);
  }
  return g;
}
