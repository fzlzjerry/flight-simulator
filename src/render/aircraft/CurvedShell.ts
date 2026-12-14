import * as THREE from 'three';

const hull = /^(fuselage|airframe_\d+|HULL_Hull_Upper|RadarDomeTop-mesh|AirIntake|intake)$/i;
const glazing = /canopy|glass|windshield|windscreen/i;

export function refineCurves(source: THREE.BufferGeometry, glass: boolean): THREE.BufferGeometry {
  const { position, normal, uv } = source.attributes;
  const indices = source.index;
  if (!indices || !position || !normal || Object.keys(source.attributes).some(k => !['position', 'normal', 'uv'].includes(k))) return source;
  const group = source.groups[0];
  if (source.groups.length > 1 || group && (group.start || group.count !== indices.count)) return source;
  const n = position.count;
  const edges = new Map<number, number>();
  const key = (a: number, b: number) => Math.min(a, b) * n + Math.max(a, b);
  const index = indices.array;
  const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3();
  const faces = new Float32Array(index.length);
  const visit = (i: number, j: number, triangle: number) => {
    const k = key(i, j);
    const previous = edges.get(k);
    if (previous === undefined) { edges.set(k, triangle); return; }
    if (previous < 0) { edges.set(k, -1); return; }
    const cosine = faces[previous] * faces[triangle] + faces[previous + 1] * faces[triangle + 1] + faces[previous + 2] * faces[triangle + 2];
    edges.set(k, cosine > 0.82 ? -2 : -1);
  };
  for (let i = 0; i < index.length; i += 3) {
    const x = index[i], y = index[i + 1], z = index[i + 2];
    a.fromBufferAttribute(position, x);
    b.fromBufferAttribute(position, y).sub(a);
    c.fromBufferAttribute(position, z).sub(a);
    b.cross(c).normalize().toArray(faces, i);
    visit(x, y, i); visit(y, z, i); visit(z, x, i);
  }
  const points: number[] = [], normals: number[] = [], coords: number[] = [];
  const splits = new Map<number, number>();
  const na = new THREE.Vector3(), nb = new THREE.Vector3(), bend = new THREE.Vector3();
  for (const [k, state] of edges) {
    if (state !== -2) continue;
    const i = Math.floor(k / n), j = k % n;
    na.fromBufferAttribute(normal, i);
    nb.fromBufferAttribute(normal, j);
    if (na.dot(nb) < 0.64) continue;
    a.fromBufferAttribute(position, i);
    b.fromBufferAttribute(position, j);
    c.subVectors(b, a);
    const ra = c.dot(na), rb = c.dot(nb), length = c.length();
    if (Math.max(Math.abs(ra), Math.abs(rb)) > 0.45 * length || ra * rb > 0) continue;
    bend.copy(nb).multiplyScalar(rb).addScaledVector(na, -ra).multiplyScalar(0.125);
    if (bend.length() < (glass ? 0.0003 : 0.0015)) continue;
    bend.clampLength(0, Math.min(0.055 * length, glass ? 0.014 : 0.023));
    splits.set(k, n + points.length / 3);
    a.lerp(b, 0.5).add(bend);
    na.add(nb).normalize();
    points.push(a.x, a.y, a.z);
    normals.push(na.x, na.y, na.z);
    if (uv) coords.push((uv.getX(i) + uv.getX(j)) / 2, (uv.getY(i) + uv.getY(j)) / 2);
  }
  if (!splits.size) return source;
  const triangles: number[] = [];
  const split = (x: number, y: number, z: number, xy: number, yz?: number) => {
    if (yz === undefined) triangles.push(x, xy, z, xy, y, z);
    else triangles.push(x, xy, z, xy, y, yz, xy, yz, z);
  };
  for (let i = 0; i < index.length; i += 3) {
    const x = index[i], y = index[i + 1], z = index[i + 2];
    const xy = splits.get(key(x, y)), yz = splits.get(key(y, z)), zx = splits.get(key(z, x));
    if (xy && yz && zx) triangles.push(x, xy, zx, xy, y, yz, yz, z, zx, xy, yz, zx);
    else if (xy && !zx) split(x, y, z, xy, yz);
    else if (yz && !xy) split(y, z, x, yz, zx);
    else if (zx) split(z, x, y, zx, xy);
    else triangles.push(x, y, z);
  }
  const result = new THREE.BufferGeometry().setIndex(triangles);
  if (group) result.addGroup(0, triangles.length, group.materialIndex);
  const extend = (name: string, extra: number[]) => {
    const attribute = source.getAttribute(name);
    const values = new Float32Array(n * attribute.itemSize + extra.length);
    for (let i = 0; i < n; i++) {
      values[i * attribute.itemSize] = attribute.getX(i);
      values[i * attribute.itemSize + 1] = attribute.getY(i);
      if (attribute.itemSize === 3) values[i * 3 + 2] = attribute.getZ(i);
    }
    values.set(extra, n * attribute.itemSize);
    result.setAttribute(name, new THREE.BufferAttribute(values, attribute.itemSize));
  };
  extend('position', points);
  extend('normal', normals);
  if (uv) extend('uv', coords);
  result.name = source.name;
  return result;
}

export function refineShell(model: THREE.Object3D, glb: boolean): void {
  model.traverseVisible(o => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh || Array.isArray(mesh.material)) return;
    const label = `${mesh.name} ${mesh.parent?.name}`;
    const glass = glazing.test(label) && (mesh.material.userData.kind === 'glass' || mesh.name === 'proc:canopy');
    if (glass) {
      mesh.renderOrder = 5.5;
      if (!/inside/i.test(label)) mesh.material.opacity = Math.max(mesh.material.opacity, 0.23);
    }
    if (glb && (glass || hull.test(mesh.name))) mesh.geometry = refineCurves(mesh.geometry, glass);
  });
}
