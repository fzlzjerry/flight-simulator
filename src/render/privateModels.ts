/**
 * Personal-use models in public/models/private/ (gitignored, see ASSETS.md): game rips and CC-BY models converted by
 * tools/sketchfab/convert-private.py — the SAM vehicles, the Shilka, the Ural truck, the warehouse, the KC-135R, the
 * carrier and the guided bombs. Each file is loaded once, on first request; while it loads, or when it is absent (a
 * fresh checkout has none), callers keep their procedural stand-ins. Copies share geometry, materials and textures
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

/** the guided stores drawn from a model (store id → model), loaded at start so the first loadout shows them */
export const STORE_MODELS: Record<string, string> = { gbu12: 'gbu-12', gbu31: 'gbu-31', gbu32: 'gbu-32', kab500l: 'kab-500l', kab500s: 'kab-500kr', agm88: 'agm-88' };
export function preloadPrivateModels(): void { for (const name of Object.values(STORE_MODELS)) void loadPrivateModel(name); }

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
