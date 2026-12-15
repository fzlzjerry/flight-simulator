/**
 * Personal-use models in public/models/private/ (tracked in Git, see ASSETS.md): game rips and CC-BY models converted by
 * tools/sketchfab/convert-private.py — the SAM vehicles, the Shilka, the Ural truck, the warehouse, the KC-135R, the
 * carrier and the guided bombs. Each file is loaded once, on first request; while it loads, or when it is absent,
 * callers keep their procedural stand-ins. Copies share geometry, materials and textures
 * (all marked shared); a caller that recolours a copy (a destroyed vehicle) clones the materials it changes.
 *
 * Frames (see the converter): vehicles, buildings, the ship and the tanker in three.js's own frame — x right, y up,
 * z aft — standing on y = 0 (the ship: y = 0 its waterline; the tanker: its origin on the fuselage axis at mid-length);
 * stores in the aircraft body frame — x forward, y right, z down — centred.
 */
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { markShared } from './dispose';
import { filterMaps } from './textureQuality';

const loaded = new Map<string, THREE.Object3D | null>();
let version = 0;
/** counts finished loads (a view built before a model arrived can rebuild) */
export const privateModelsVersion = (): number => version;
const pending = new Map<string, Promise<THREE.Object3D | null>>();
let base = '/';

/** where public/ is served from (import.meta.env.BASE_URL) */
export function setPrivateModelBase(url: string): void { base = url.endsWith('/') ? url : `${url}/`; }

export function loadPrivateModel(name: string): Promise<THREE.Object3D | null> {
  let p = pending.get(name);
  if (!p) {
    p = new GLTFLoader().loadAsync(`${base}models/private/${name}.glb`).then((gltf) => {
      gltf.scene.traverse((o) => {
        const mesh = o as THREE.Mesh;
        if (!mesh.isMesh) return;
        markShared(mesh.geometry);
        mesh.castShadow = mesh.receiveShadow = true;
        for (const m of Array.isArray(mesh.material) ? mesh.material : [mesh.material]) {
          markShared(m);
          filterMaps(m);
          const map = (m as THREE.MeshStandardMaterial).map;
          if (map) markShared(map);
        }
      });
      gltf.scene.name = `private:${name}`;
      loaded.set(name, gltf.scene); version++;
      return gltf.scene;
    }).catch(() => { loaded.set(name, null); return null; });
    pending.set(name, p);
  }
  return p;
}

/** a copy of the model if it has loaded (else null, and the load is started) */
export function privateModel(name: string): THREE.Object3D | null {
  if (!loaded.has(name)) { void loadPrivateModel(name); return null; }
  const t = loaded.get(name);
  return t ? t.clone(true) : null;
}

/** the model has been looked for and is not there (the procedural stand-in stays for good) */
export function privateModelMissing(name: string): boolean { return loaded.has(name) && loaded.get(name) === null; }

/**
 * Stores drawn from downloaded 3-D models (store id → public/models/private/<name>.glb):
 * Sketchfab CC BY 4.0 / personal-use models (tools/sketchfab/convert-private.py) and FlightGear GPL stores
 * (tools/convert-fg-stores.ts) — see ASSETS.md for full provenance and licences.
 */
export const STORE_MODELS: Record<string, string> = {
  // Air-to-air missiles
  aim9x: 'aim-9x',
  aim120c: 'aim-120',
  aim120d: 'aim-120',
  aim260: 'aim-260',
  pl10: 'pl-10',
  pl15: 'pl-15',
  pl17: 'pl-17',
  r73: 'r-73',
  r74m2: 'r-73',
  r77: 'r-77',
  r77m: 'r-77',
  r27er: 'r-27et',
  r27et: 'r-27et',
  r37m: 'r-37m',
  // Air-to-ground bombs, glide weapons, cluster & rockets
  gbu12: 'gbu-12',
  gbu31: 'gbu-31',
  gbu32: 'gbu-32',
  gbu38: 'gbu-38',
  gbu39: 'gbu-39',
  gbu53: 'gbu-53',
  gbu54: 'gbu-54',
  mk82: 'mk-82',
  mk84: 'mk-84',
  cbu105: 'cbu-105',
  hydra70: 'lau-68',
  kab500l: 'kab-500l',
  kab500s: 'kab-500kr',
  kab250lg: 'fab-250',
  fab250: 'fab-250',
  fab500: 'fab-500',
  rbk500: 'fab-500',
  s8: 'b-8m1',
  s13: 'b-8m1',
  lt2: 'kab-500l',
  // Air-to-ground, ARM, standoff cruise & anti-ship missiles
  agm65: 'agm-65',
  agm84: 'agm-84',
  agm88: 'agm-88',
  agm88g: 'agm-88g',
  agm154: 'agm-154',
  agm158: 'agm-158',
  jsm: 'jsm',
  kh29t: 'kh-29t',
  kh31p: 'kh-31p',
  kh31a: 'kh-31p',
  kh35u: 'agm-84',
  kh38m: 'kh-29t',
  kh58ushk: 'kh-58ushk',
  kh69: 'kh-69',
  ld10: 'ld-10',
  yj83k: 'agm-84',
  // Pods, drop tanks & multi-rack adapters
  'ecm-pod': 'ecm-pod',
  sorbtsiya: 'sorbtsiya',
  'hts-pod': 'hts-pod',
  tgp: 'sniper-tgp',
  '101ks-n': 'pod-101ks-n',
  'f22-irst-pod': 'irst-pod',
  gpu9a: 'gpu-9a',
  tank300: 'tank-300',
  tank370: 'tank-370',
  'f22-ldtp': 'tank-600',
  'j20-tank': 'tank-jf17',
  'su57-tank': 'tank-600',
  'rack:ter': 'rack-ter',
  'rack:bru57': 'rack-bru57',
};
const CORE_PRELOAD = ['aim-120', 'aim-9x', 'gbu-12', 'gbu-31', 'gbu-32', 'kab-500l', 'kab-500kr', 'agm-88'];
export function preloadPrivateModels(): void { for (const name of CORE_PRELOAD) void loadPrivateModel(name); }

/** a named node of a copy */
export function node(root: THREE.Object3D, name: string): THREE.Object3D | null { return root.getObjectByName(name) ?? null; }

/** the copy's materials cloned (its own, to recolour) — returns them */
export function ownMaterials(root: THREE.Object3D): THREE.MeshStandardMaterial[] {
  const out: THREE.MeshStandardMaterial[] = [];
  root.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh) return;
    const own = (m: THREE.Material) => { const c = m.clone() as THREE.MeshStandardMaterial; c.userData.shared = false; c.userData.baseColor = c.color.getHex(); out.push(c); return c; };
    mesh.material = Array.isArray(mesh.material) ? mesh.material.map(own) : own(mesh.material);
  });
  return out;
}
