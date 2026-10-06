/**
 * An air-to-ground store, centred at its station in body FRD coordinates: a bomb (body, tail fins, colour band) or,
 * for `shape: 'missile'` (HARM, Kh-31P, Maverick), a slender body with a pointed nose, mid-body wings and tail fins.
 */
import * as THREE from 'three';
import type { BombData } from '../../sim/data/weaponSchema';
import { markShared } from '../dispose';

const cache = new Map<string, { body: THREE.BufferGeometry; fins: THREE.BufferGeometry; band: THREE.BufferGeometry; paint: THREE.MeshStandardMaterial }>();
const finMaterial = markShared(new THREE.MeshStandardMaterial({ color: 0x34444d, roughness: 0.65, metalness: 0.1 }));
const bandMaterial = markShared(new THREE.MeshStandardMaterial({ color: 0xf09e4b, roughness: 0.65 }));
const pylonMaterial = markShared(new THREE.MeshStandardMaterial({ color: 0x8d9296, roughness: 0.6, metalness: 0.15 }));
const pylons = new Map<string, THREE.BufferGeometry>();

export function bombMesh(data: BombData, pylon_m?: number): THREE.Object3D {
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
  if (pylon_m && pylon_m > 0) {
    const pylonKey = `${length}:${pylon_m}`;
    let geometry = pylons.get(pylonKey);
    if (!geometry) { geometry = markShared(new THREE.BoxGeometry(length * 0.45, 0.08, pylon_m)); pylons.set(pylonKey, geometry); }
    const pylon = new THREE.Mesh(geometry, pylonMaterial); pylon.name = 'bomb-pylon';
    pylon.position.set(0.05 * length, 0, -(radius + pylon_m / 2)); group.add(pylon);
  }
  group.traverse((object) => { if (object instanceof THREE.Mesh) { object.castShadow = true; object.receiveShadow = true; } });
  return group;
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

const missileParts = new Map<string, { body: THREE.BufferGeometry; nose: THREE.BufferGeometry; wing: THREE.BufferGeometry; fin: THREE.BufferGeometry }>();
function addMissile(group: THREE.Group, data: BombData, paint: THREE.MeshStandardMaterial): void {
  const length = data.length_m, radius = data.diameter_m / 2, key = `${length}:${radius}`;
  let parts = missileParts.get(key);
  if (!parts) {
    const noseLength = Math.min(length * 0.16, radius * 5);
    const body = new THREE.CylinderGeometry(radius, radius, length - noseLength, 18); body.rotateZ(-Math.PI / 2); body.translate(-noseLength / 2, 0, 0);
    const nose = new THREE.ConeGeometry(radius, noseLength, 18); nose.rotateZ(-Math.PI / 2); nose.translate(length / 2 - noseLength / 2, 0, 0);
    parts = { body: markShared(body), nose: markShared(nose), wing: markShared(new THREE.BoxGeometry(length * 0.18, radius * 5, 0.015)), fin: markShared(new THREE.BoxGeometry(length * 0.1, radius * 4, 0.015)) };
    missileParts.set(key, parts);
  }
  const body = new THREE.Mesh(parts.body, paint); body.name = 'bomb-body'; group.add(body);
  const nose = new THREE.Mesh(parts.nose, finMaterial); nose.name = 'missile-seeker'; group.add(nose);
  for (const rotation of [Math.PI / 4, -Math.PI / 4]) {
    const wing = new THREE.Mesh(parts.wing, finMaterial); wing.name = 'missile-wing'; wing.position.x = length * 0.02; wing.rotation.x = rotation; group.add(wing);
    const fin = new THREE.Mesh(parts.fin, finMaterial); fin.name = 'bomb-tail'; fin.position.x = -length * 0.44; fin.rotation.x = rotation; group.add(fin);
  }
}
