import * as THREE from 'three';

/**
 * GPU resource ownership. three.js keeps a geometry's buffers and vertex-array objects, a material's program reference
 * and a texture's upload until `dispose()` is called — dropping the object is not enough. Resources that outlive one
 * object (a loaded model's geometry shared by every aircraft of its type, module-level caches) are marked shared;
 * textures an object drew for itself (canvas textures) are marked owned.
 */
export function markShared<T extends { userData: Record<string, unknown> }>(resource: T): T {
  resource.userData.shared = true;
  return resource;
}

export function markOwned<T extends THREE.Texture>(texture: T): T {
  texture.userData.owned = true;
  return texture;
}

/**
 * Free everything under `root` that it owns: geometries and materials not marked shared, and the owned textures of
 * those materials (any other texture belongs to a model file or a cache).
 */
export function disposeObject(root: THREE.Object3D): void {
  const geometries = new Set<THREE.BufferGeometry>();
  const materials = new Set<THREE.Material>();
  root.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (mesh.geometry && !mesh.geometry.userData.shared) geometries.add(mesh.geometry);
    if (mesh.material) for (const m of Array.isArray(mesh.material) ? mesh.material : [mesh.material]) if (!m.userData.shared) materials.add(m);
  });
  for (const g of geometries) g.dispose();
  for (const m of materials) {
    for (const v of Object.values(m)) if (v instanceof THREE.Texture && v.userData.owned) v.dispose();
    m.dispose();
  }
}
