import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { AirfieldLayout } from '../../world/airfieldLayout';
import { terrainHeightRaw } from '../../world/terrainHeight';

function tinted(shape: THREE.BufferGeometry, color: number): THREE.BufferGeometry {
  const g = shape.index ? shape.toNonIndexed() : shape;
  const p = g.getAttribute('position'), tint = new THREE.Color(color);
  const colors = new THREE.BufferAttribute(new Float32Array(3 * p.count), 3);
  for (let i = 0; i < p.count; i++) {
    const light = 0.48 + 0.042 * p.getY(i);
    colors.setXYZ(i, tint.r * light, tint.g * light, tint.b * light);
  }
  return g.setAttribute('color', colors);
}

function treeShape(id: string): THREE.BufferGeometry {
  const trunk = tinted(new THREE.CylinderGeometry(0.18, 0.38, 11, 5, 1, true).translate(0, 4, 0), 0x65513c);
  if (id === 'north') return mergeGeometries([
    trunk,
    tinted(new THREE.ConeGeometry(3.8, 11, 7).translate(0, 7.5, 0), 0x435b42),
    tinted(new THREE.ConeGeometry(2.9, 11, 7).translate(0, 12.2, 0), 0x536c4c),
  ]);
  const south = id === 'south';
  const crown = (x: number, y: number, z: number, color: number) =>
    tinted(new THREE.IcosahedronGeometry(1).scale(south ? 5 : 3.8, south ? 3.2 : 5.2, 4.5).translate(x, y, z), color);
  return mergeGeometries([
    trunk,
    crown(-1.5, 7, -0.6, south ? 0x61643a : 0x496334),
    crown(1.4, south ? 9 : 11, 0.6, south ? 0x7a7c48 : 0x627c3c),
  ]);
}

export function fieldTrees({ field, site }: AirfieldLayout, material: THREE.Material): THREE.InstancedMesh {
  let seed = field.length + field.elevation;
  const random = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
  const clusters = 8, perCluster = 16;
  const trees = new THREE.InstancedMesh(treeShape(field.id), material, 2 * clusters * perCluster);
  trees.name = 'airfield:trees';
  trees.receiveShadow = trees.castShadow = true;
  const tree = new THREE.Object3D(), color = new THREE.Color();
  let index = 0;
  for (const side of [-1, 1]) for (let k = 0; k < clusters; k++) {
    const u = (k + 0.3 + random() * 0.4) * field.length / clusters;
    const v = (side < 0 ? site[2] : site[3]) + side * (120 + 360 * random());
    const slope = random() - 0.5, spacing = 6 + random() * 10;
    for (let i = 0; i < perCluster; i++) {
      const du = (i + random() - perCluster / 2) * spacing;
      const across = v + slope * du + (random() - 0.5) * 58;
      const height = terrainHeightRaw(...field.point(u + du, across));
      tree.position.set(across, height - field.elevation, -(u + du));
      tree.rotation.y = random() * Math.PI * 2;
      const size = 0.64 + 0.68 * random();
      tree.scale.set(size, size * (0.8 + 0.45 * random()), size);
      tree.updateMatrix();
      trees.setMatrixAt(index, tree.matrix);
      trees.setColorAt(index++, color.setRGB(0.77 + 0.46 * random(), 0.8 + 0.35 * random(), 0.8 + 0.3 * random()));
    }
  }
  return trees;
}
