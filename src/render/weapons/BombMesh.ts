/**
 * An air-to-ground store, centred at its station in body FRD coordinates: a bomb (body, tail fins, colour band) or,
 * for `shape: 'missile'` (HARM, Kh-31P, Maverick), a slender body with a pointed nose, mid-body wings and tail fins.
 */
import * as THREE from 'three';
import type { BombData } from '../../sim/data/weaponSchema';
import { markShared } from '../dispose';
import { STORE_MODELS, privateModel } from '../privateModels';

const cache = new Map<string, { body: THREE.BufferGeometry; fins: THREE.BufferGeometry; band: THREE.BufferGeometry; paint: THREE.MeshStandardMaterial }>();
const finMaterial = markShared(new THREE.MeshStandardMaterial({ color: 0x34444d, roughness: 0.65, metalness: 0.1 }));
const bandMaterial = markShared(new THREE.MeshStandardMaterial({ color: 0xf09e4b, roughness: 0.65 }));
const pylonMaterial = markShared(new THREE.MeshStandardMaterial({ color: 0x8d9296, roughness: 0.6, metalness: 0.15 }));
const pylons = new Map<string, THREE.BufferGeometry>();

export function bombMesh(data: BombData, pylon_m?: number, pose: 'carried' | 'free' = pylon_m && pylon_m > 0 ? 'carried' : 'free'): THREE.Object3D {
  // the real store when its model is here (personal-use, see privateModels): body frame, centred
  const model = STORE_MODELS[data.id] ? privateModel(STORE_MODELS[data.id]) : null;
  if (model) {
    const group = new THREE.Group(); group.name = `store:${data.id}`; group.add(model);
    if (pylon_m && pylon_m > 0) addPylon(group, data.length_m, data.diameter_m / 2, pylon_m);
    return group;
  }
  const key = `${data.id}:${data.length_m}:${data.diameter_m}:${data.colour}`;
  let parts = cache.get(key);
  const length = data.length_m, radius = data.diameter_m / 2;
  if (!parts) {
    const body = new THREE.CapsuleGeometry(radius, Math.max(0.01, length - radius * 2), 6, 20);
    body.rotateZ(-Math.PI / 2);
    const fins = new THREE.BoxGeometry(length * 0.2, data.diameter_m * 2.3, 0.02);
    const band = new THREE.TorusGeometry(radius * 1.01, 0.015, 6, 20);
    band.rotateY(Math.PI / 2);
    parts = { body: markShared(body), fins: markShared(fins), band: markShared(band),
      paint: markShared(new THREE.MeshStandardMaterial({ color: data.colour, roughness: 0.6, metalness: 0.08 })) };
    cache.set(key, parts);
  }
  const group = new THREE.Group(); group.name = `store:${data.id}`;
  if (data.shape === 'missile') addMissile(group, data, parts.paint);
  else addBomb(group, data, parts);
  // the LS-6 / SDB / JSOW glide-wing kits when procedural fallback is used
  if (data.id === 'ls6' || data.id === 'gbu39' || data.id === 'gbu53' || data.id === 'agm154') addGlideWings(group, data, pose === 'free');
  if (pylon_m && pylon_m > 0) addPylon(group, length, radius, pylon_m);
  group.traverse((object) => { if (object instanceof THREE.Mesh) { object.castShadow = true; object.receiveShadow = true; } });
  return group;
}

function addPylon(group: THREE.Group, length: number, radius: number, pylon_m: number): void {
  const pylonKey = `${length}:${pylon_m}`;
  let geometry = pylons.get(pylonKey);
  if (!geometry) { geometry = markShared(new THREE.BoxGeometry(length * 0.45, 0.08, pylon_m)); pylons.set(pylonKey, geometry); }
  const pylon = new THREE.Mesh(geometry, pylonMaterial); pylon.name = 'bomb-pylon';
  pylon.position.set(0.05 * length, 0, -(radius + pylon_m / 2)); group.add(pylon);
}

function addBomb(group: THREE.Group, data: BombData, parts: { body: THREE.BufferGeometry; fins: THREE.BufferGeometry; band: THREE.BufferGeometry; paint: THREE.MeshStandardMaterial }): void {
  const length = data.length_m;
  const body = new THREE.Mesh(parts.body, parts.paint); body.name = 'bomb-body'; group.add(body);
  for (const rotation of [0, Math.PI / 2]) {
    const fin = new THREE.Mesh(parts.fins, finMaterial); fin.name = 'bomb-tail';
    fin.position.x = -length * 0.34; fin.rotation.x = rotation; group.add(fin);
  }
  const band = new THREE.Mesh(parts.band, bandMaterial); band.name = 'game-colour-band'; band.position.x = length * 0.16; group.add(band);
}

/**
 * Air-to-ground missiles without a model file, drawn from their published layouts (body frame: x forward, centred):
 *  - AGM-65 Maverick: 0.305 m body, a hemispherical seeker dome, four long-chord clipped-delta wings over the rear
 *    half (0.72 m span), four small control fins at the tail;
 *  - Kh-31P: 0.36 m body, an ogive radome, four ramjet intake ducts along the body at 45°, small cruciform wings at
 *    mid-body and tail fins (0.91 m span);
 *  - AGM-88 HARM (when its model is absent): an ogive radome, double-delta mid-body wings (1.12 m span), small tail
 *    fins (0.64 m);
 * a generic slender missile otherwise.
 */
interface MissileLayout {
  nose: 'dome' | 'ogive'; noseLength: number;
  /** wings and fins: from (fraction of length from the nose) to, root chord fraction, span (m, tip to tip), tip chord fraction */
  surfaces: { at: number; chord: number; tip: number; span: number; thick: number }[];
  intakes?: { from: number; to: number; r: number };
}
const LAYOUTS: Record<string, MissileLayout> = {
  agm65: { nose: 'dome', noseLength: 0.15, surfaces: [{ at: 0.44, chord: 0.46, tip: 0.18, span: 0.72, thick: 0.012 }, { at: 0.92, chord: 0.07, tip: 0.05, span: 0.72, thick: 0.01 }] },
  kh31p: { nose: 'ogive', noseLength: 0.62, surfaces: [{ at: 0.42, chord: 0.12, tip: 0.06, span: 0.91, thick: 0.012 }, { at: 0.86, chord: 0.11, tip: 0.05, span: 0.91, thick: 0.012 }], intakes: { from: 0.34, to: 0.84, r: 0.075 } },
  agm88: { nose: 'ogive', noseLength: 0.55, surfaces: [{ at: 0.33, chord: 0.2, tip: 0.04, span: 1.12, thick: 0.012 }, { at: 0.9, chord: 0.08, tip: 0.04, span: 0.64, thick: 0.01 }] },
};
const glideSaddleGeo = markShared(new THREE.BoxGeometry(0.7, 0.18, 0.08));
const glideWingGeo = markShared(new THREE.BoxGeometry(0.24, 2.6 / 2, 0.025));

/** a glide-bomb wing kit (LS-6): a saddle on the back, two long straight wings, 2.6 m spread */
function addGlideWings(group: THREE.Group, data: BombData, deployed: boolean): void {
  const r = data.diameter_m / 2, span = 2.6;
  const saddle = new THREE.Mesh(glideSaddleGeo, finMaterial); saddle.position.set(0.05, 0, -r - 0.04); group.add(saddle);
  for (const side of [-1, 1]) {
    const wing = new THREE.Mesh(glideWingGeo, finMaterial); wing.name = 'glide-wing';
    if (deployed) { wing.position.set(0.05, side * (span / 4), -r - 0.1); wing.rotation.x = side * 0.04; }
    else { wing.rotation.z = Math.PI / 2; wing.position.set(0.05 - side * 0.02, side * 0.06, -r - 0.1 - (side > 0 ? 0.03 : 0)); }
    group.add(wing);
  }
}

const missileParts = new Map<string, { body: THREE.BufferGeometry; nose: THREE.BufferGeometry; fins: THREE.BufferGeometry; extra: THREE.BufferGeometry | null }>();
const domeMaterial = markShared(new THREE.MeshStandardMaterial({ color: 0x1a2328, roughness: 0.08, metalness: 0.4 }));

/** a thin trapezoid surface in the x–y plane: root chord at y = r0 from x0 aft, tip at y = r0 + h */
function surface(x0: number, chord: number, tipChord: number, r0: number, h: number, thick: number): THREE.BufferGeometry {
  const shape = new THREE.Shape();
  shape.moveTo(x0, r0); shape.lineTo(x0 - chord, r0); shape.lineTo(x0 - chord, r0 + h); shape.lineTo(x0 - chord + tipChord * 0.9, r0 + h); shape.closePath();
  const g = new THREE.ExtrudeGeometry(shape, { depth: thick, bevelEnabled: false });
  g.translate(0, 0, -thick / 2);
  return g;
}

function addMissile(group: THREE.Group, data: BombData, paint: THREE.MeshStandardMaterial): void {
  const L = data.length_m, r = data.diameter_m / 2, key = `${data.id}:${L}:${r}`;
  const lay: MissileLayout = LAYOUTS[data.id] ?? { nose: 'ogive', noseLength: Math.min(L * 0.16, r * 5), surfaces: [{ at: 0.48, chord: 0.18, tip: 0.08, span: r * 10, thick: 0.015 }, { at: 0.92, chord: 0.1, tip: 0.05, span: r * 8, thick: 0.015 }] };
  let parts = missileParts.get(key);
  if (!parts) {
    const nl = lay.noseLength;
    // the body: a lathe from the nose shoulder to a slight boat-tail
    const prof: THREE.Vector2[] = [];
    const tail = L / 2, shoulder = L / 2 - nl;
    for (const [x, rr] of [[shoulder, r], [-tail + L * 0.05, r], [-tail, r * 0.84]] as const) prof.push(new THREE.Vector2(rr, x));
    // rear to front (the lathe's +y, turned to +x below)
    const body = new THREE.LatheGeometry([new THREE.Vector2(0.001, -tail), ...prof.reverse(), new THREE.Vector2(0.001, shoulder)], 20);
    body.rotateZ(-Math.PI / 2);
    // the nose: a glass hemisphere (an imaging seeker) or an ogive radome
    let nose: THREE.BufferGeometry;
    if (lay.nose === 'dome') { nose = new THREE.SphereGeometry(r * 0.98, 20, 10, 0, Math.PI * 2, 0, Math.PI / 2); nose.rotateZ(-Math.PI / 2); nose.translate(shoulder, 0, 0); }
    else {
      const pts: THREE.Vector2[] = [];
      for (let i = 0; i <= 14; i++) { const t = i / 14; pts.push(new THREE.Vector2(Math.max(r * Math.sqrt(1 - t * t) ** 0.85, 0.002), shoulder + nl * t)); }
      nose = new THREE.LatheGeometry(pts, 20); nose.rotateZ(-Math.PI / 2);
    }
    // the wings and fins, cruciform (×)
    const fins: THREE.BufferGeometry[] = [];
    for (const sfc of lay.surfaces) {
      const x0 = L / 2 - sfc.at * L + (sfc.chord * L) / 2;
      for (let k = 0; k < 4; k++) {
        const g = surface(x0, sfc.chord * L, sfc.tip * L, r * 0.9, Math.max(sfc.span / 2 - r * 0.9, 0.02), sfc.thick);
        g.rotateX(Math.PI / 4 + (k * Math.PI) / 2);
        fins.push(g);
      }
    }
    // ramjet intakes: four ducts between the wings, a scoop at the front of each
    let extra: THREE.BufferGeometry | null = null;
    if (lay.intakes) {
      const ducts: THREE.BufferGeometry[] = [];
      const len = (lay.intakes.to - lay.intakes.from) * L, cx = L / 2 - (lay.intakes.from + lay.intakes.to) / 2 * L;
      for (let k = 0; k < 4; k++) {
        const a = (k * Math.PI) / 2, rr = r + lay.intakes.r * 0.7;
        const d = new THREE.CylinderGeometry(lay.intakes.r, lay.intakes.r * 0.8, len, 10, 1, false); d.rotateZ(Math.PI / 2);
        d.translate(cx, Math.cos(a) * rr, Math.sin(a) * rr); ducts.push(d);
      }
      extra = merge(ducts);
    }
    parts = { body: markShared(body), nose: markShared(nose), fins: markShared(merge(fins)), extra: extra && markShared(extra) };
    missileParts.set(key, parts);
  }
  const body = new THREE.Mesh(parts.body, paint); body.name = 'bomb-body'; group.add(body);
  const nose = new THREE.Mesh(parts.nose, lay.nose === 'dome' ? domeMaterial : finMaterial); nose.name = 'missile-seeker'; group.add(nose);
  const fins = new THREE.Mesh(parts.fins, finMaterial); fins.name = 'missile-wings'; group.add(fins);
  if (parts.extra) { const ducts = new THREE.Mesh(parts.extra, paint); ducts.name = 'ramjet-intakes'; group.add(ducts); }
}

/** non-indexed concatenation (positions and normals) */
function merge(parts: THREE.BufferGeometry[]): THREE.BufferGeometry {
  const geos = parts.map((g) => (g.index ? g.toNonIndexed() : g));
  let n = 0;
  for (const g of geos) { if (!g.getAttribute('normal')) g.computeVertexNormals(); n += g.getAttribute('position').count; }
  const pos = new Float32Array(n * 3), nor = new Float32Array(n * 3);
  let o = 0;
  for (const g of geos) {
    pos.set(g.getAttribute('position').array as Float32Array, o * 3); nor.set(g.getAttribute('normal').array as Float32Array, o * 3);
    o += g.getAttribute('position').count;
  }
  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.BufferAttribute(pos, 3)); out.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
  return out;
}
