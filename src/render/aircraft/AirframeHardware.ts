import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';

export function coloured(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const c = new THREE.Color(hex);
  const rgb = new Float32Array(g.getAttribute('position').count * 3);
  for (let i = 0; i < rgb.length; i += 3) c.toArray(rgb, i);
  return g.setAttribute('color', new THREE.BufferAttribute(rgb, 3));
}

export function hardware(parts: THREE.BufferGeometry[], name: string, metalness: number, roughness: number) {
  const mesh = new THREE.Mesh(mergeGeometries(parts), new THREE.MeshStandardMaterial({ vertexColors: true, metalness, roughness }));
  mesh.name = name;
  mesh.receiveShadow = true;
  return mesh;
}
