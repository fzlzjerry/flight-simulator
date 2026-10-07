/**
 * Texture filtering: the strongest anisotropic filtering the GPU offers (16× on Apple silicon; App sets it once the
 * renderer exists, before any model or the terrain is loaded). Much of what a pilot looks at is seen at a grazing
 * angle — the ground ahead, a runway, the skin of a jet seen along its length — where plain mipmapping blurs the
 * texture to its average.
 */
import type * as THREE from 'three';

export const TEXTURE_QUALITY = { anisotropy: 8 };

const MAPS = ['map', 'normalMap', 'roughnessMap', 'metalnessMap', 'emissiveMap', 'aoMap', 'alphaMap', 'bumpMap'] as const;

/** every map of a (glTF) material filtered at the best anisotropy */
export function filterMaps(material: THREE.Material): void {
  const m = material as unknown as Record<string, THREE.Texture | null | undefined>;
  for (const key of MAPS) {
    const t = m[key];
    if (t?.isTexture) t.anisotropy = TEXTURE_QUALITY.anisotropy;
  }
}
